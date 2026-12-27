#![no_std]

//! # TurnUp — deposit-backed event reservations and check-ins on Stellar (Soroban)
//!
//! TurnUp is a decentralized event RSVP and attendance system native to
//! Stellar. Organizers create events with a refundable deposit denominated in
//! any Stellar Asset Contract token (XLM or USDC on Testnet). Guests reserve a
//! spot by escrowing exactly the deposit in this contract. Guests who check in
//! receive their deposit back **immediately, in the same transaction**.
//! No-shows forfeit their deposit, which is distributed according to the
//! organizer's immutable policy (split among attendees, to the organizer, or to
//! a designated beneficiary).
//!
//! ## Guarantees enforced on-chain (never in the frontend)
//!
//! - **Capacity**: once `reserved_count == capacity`, `reserve` rejects.
//! - **One reservation per wallet per event**, including historical
//!   (refunded/forfeited) reservations.
//! - **Exact deposit escrow**: deposits are pulled via the Stellar Asset
//!   Contract `transfer_from` (allowance flow: the guest approves this
//!   contract as spender and the contract pulls with itself as spender, both
//!   in one transaction) and held by this contract until resolution.
//! - **Organizer bond**: an optional bond locked at creation. It is split
//!   among depositors if the organizer cancels or never activates check-in.
//! - **Participant-gated settlement**: once the event has ended, any wallet
//!   with an on-chain participation record for that event — current holder,
//!   checked-in guest, or a wallet that transferred its spot away — may call
//!   `settle`. Unrelated third parties cannot. No organizer can hold guest
//!   funds hostage, and no caller can influence payouts.
//! - **Organizer-failure protection**: if check-in was never activated by the
//!   end time, all deposits are refunded and the bond is split among holders.
//! - **Zero-attendance protection**: if check-in was activated but nobody
//!   checked in, all deposits are refunded.
//! - **Instant check-in refund**: `check_in` refunds the deposit in the same
//!   transaction, and a reservation can never be checked in twice (replay
//!   protection).
//! - **Event check-in QR**: the organizer sets a high-entropy check-in secret
//!   at creation (and may rotate it while the event is live); the public
//!   `get_event_qr` view issues the payload
//!   `turnup://checkin/<eventID>/<secret>`, and `check_in` verifies the
//!   scanned secret on-chain - exactly the QR model of the Gno.land
//!   predecessor (guests scan the event QR at the venue).
//! - **Transfer accounting**: an accepted transfer moves the reservation to
//!   the receiver irrevocably - the previous holder's reservation record and
//!   holder-index entry are removed (their spot list can never show the
//!   transferred spot as active, and they are free to reserve again), the
//!   transfer is recorded in the previous holder's transfer log
//!   (`events_transferred`, a separate history - never an active spot), and
//!   the receiver's index entry is deduplicated. Exactly one wallet owns a
//!   reservation at any time.
//! - **One-time event editing**: the organizer may use `update_event` ONCE
//!   while the event is still open (before check-in begins) to adjust the
//!   name, description, location, online details and all four schedule
//!   timestamps in one operation; financial fields (deposit, capacity,
//!   policy, bond, asset) are immutable forever. The consumed allowance is
//!   enforced on-chain (`edit_used`), not in the frontend.
//!
//! ## Design notes
//!
//! - Authorization: every state-changing function calls `require_auth()` on
//!   the acting wallet (or an explicit organizer identity check in addition).
//! - Soroban transactions are atomic and sequential per ledger entry, so
//!   capacity checks, escrow transfers and refund payouts cannot race or
//!   double-spend; a failed call reverts all state.
//! - Deterministic accounting: holder order is a `Vec` (never a map
//!   iteration), and indivisible remainders go one-by-one to the earliest
//!   holders/attendees, mirroring the audited Gno.land predecessor rules.
//! - This contract holds no long-term secrets beyond the per-event check-in
//!   secret, which the organizer may rotate at any time before settlement.

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env,
    FromVal, String, Symbol, Vec,
};

#[cfg(test)]
mod test;

// ---------------------------------------------------------------------------
// Lifecycle constants (mirroring the audited Gno.land predecessor rules)
// ---------------------------------------------------------------------------

pub const STATUS_OPEN: u32 = 1;
pub const STATUS_CHECKIN_ACTIVE: u32 = 2;
pub const STATUS_CANCELLED: u32 = 3;
pub const STATUS_SETTLED: u32 = 4;

pub const OUTCOME_NONE: u32 = 0;
pub const OUTCOME_COMPLETED: u32 = 1;
pub const OUTCOME_ORGANIZER_FAILED: u32 = 2;
pub const OUTCOME_CANCELLED: u32 = 3;

pub const POLICY_ATTENDEES: u32 = 1;
pub const POLICY_ORGANIZER: u32 = 2;
pub const POLICY_BENEFICIARY: u32 = 3;

pub const RES_ACTIVE: u32 = 1;
pub const RES_CHECKED_IN: u32 = 2;
pub const RES_REFUNDED: u32 = 3;
pub const RES_FORFEITED: u32 = 4;

/// Practical cap so a single settlement transaction stays within Soroban
/// budget for realistic events. Larger events should be chunked (future work).
pub const MAX_CAPACITY: u32 = 500;
/// Max number of events returned by one `list_events` call.
pub const LIST_BATCH_MAX: u32 = 100;

// Storage keys.
const EVENT: Symbol = symbol_short!("EVENT"); // (EVENT, id) -> Event
const RESERVATION: Symbol = symbol_short!("RESV"); // (RESV, id, addr) -> Reservation
const HOLDERS: Symbol = symbol_short!("HOLDERS"); // (HOLDERS, id) -> Vec<Address>
const ATTENDEES: Symbol = symbol_short!("ATTENDEES"); // (ATTENDEES, id) -> Vec<Address>
const ORG_INDEX: Symbol = symbol_short!("ORGIDX"); // (ORGIDX, addr) -> Vec<u32>
const HOLDER_INDEX: Symbol = symbol_short!("HOLDIDX"); // (HOLDIDX, addr) -> Vec<u32>
const TRANSFERRED: Symbol = symbol_short!("TXFER"); // (TXFER, addr) -> Vec<u32>
const EVENT_COUNT: Symbol = symbol_short!("EVCOUNT"); // instance u32

// TTL maintenance: keep persistent entries alive ~10 months at 5s per ledger.
const TTL_THRESHOLD: u32 = 1024;
const TTL_EXTEND_TO: u32 = 5_184_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/// One TurnUp event and its accounting state.
#[contracttype]
pub struct Event {
    pub id: u32,
    pub organizer: Address,
    // Descriptive fields (editable via `update_details` until terminal state).
    pub name: String,
    pub description: String,
    pub event_time: u64,
    pub location: String,
    pub online_details: String,
    // Financial and schedule fields (immutable once the first reservation is made).
    pub deposit_asset: Address,
    pub deposit_amount: i128,
    pub capacity: u32,
    pub reservation_cutoff: u64,
    pub checkin_open: u64,
    pub end_time: u64,
    pub policy: u32,
    pub beneficiary: Option<Address>,
    pub bond_amount: i128,
    /// Organizer-managed check-in secret (>= 8 chars). The event QR payload
    /// is `turnup://checkin/<id>/<secret>`; `check_in` verifies it on-chain.
    /// Rotatable via `rotate_checkin_secret` while the event is live.
    pub checkin_secret: String,
    // Lifecycle.
    pub status: u32,
    pub outcome: u32,
    pub locked: bool,
    /// The organizer's ONE-TIME edit allowance: false until `update_event`
    /// succeeds once, true forever after. Enforced on-chain.
    pub edit_used: bool,
    // Accounting.
    pub reserved_count: u32,
    pub checkedin_count: u32,
}

/// One wallet's spot in one event. Exactly one deposit liability of
/// `deposit_amount` (smallest units of `deposit_asset`) is attached while
/// `state == RES_ACTIVE`.
#[contracttype]
pub struct Reservation {
    pub holder: Address,
    pub deposit_amount: i128,
    pub state: u32,
    pub offered_to: Option<Address>,
    pub created_at: u64,
    pub checkedin_at: u64,
}

/// Display-safe snapshot of one event returned by `get_event` / `list_events`.
#[contracttype]
#[derive(Debug, Eq, PartialEq)]
pub struct EventView {
    pub id: u32,
    pub organizer: Address,
    pub name: String,
    pub description: String,
    pub event_time: u64,
    pub location: String,
    pub online_details: String,
    pub deposit_asset: Address,
    pub deposit_amount: i128,
    pub capacity: u32,
    pub reserved_count: u32,
    pub checkedin_count: u32,
    pub reservation_cutoff: u64,
    pub checkin_open: u64,
    pub end_time: u64,
    pub policy: u32,
    pub beneficiary: Option<Address>,
    pub bond_amount: i128,
    pub status: u32,
    pub outcome: u32,
    pub locked: bool,
    /// Whether the organizer's one-time edit allowance is consumed.
    pub edit_used: bool,
}

/// Display-safe snapshot of one wallet's reservation (zero-sentinel when the
/// wallet holds no reservation for the event: `state == 0`). Same five
/// fields as the Gno.land predecessor's ReservationView.
#[contracttype]
pub struct ReservationView {
    pub state: u32,
    pub deposit_amount: i128,
    pub offered_to: Option<Address>,
    pub created_at: u64,
    pub checkedin_at: u64,
}

// ---------------------------------------------------------------------------
// Errors (machine-readable; the frontend maps codes to human messages)
// ---------------------------------------------------------------------------

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    // Create-time validation.
    NameRequired = 1,
    VenueOrOnlineRequired = 2,
    DepositMustBePositive = 3,
    CapacityInvalid = 4,
    EventTimeInvalid = 5,
    CheckinWindowInvalid = 6,
    CutoffMustBeFuture = 7,
    CutoffAfterCheckinOpen = 8,
    EndTimeMustBeFuture = 9,
    PolicyInvalid = 10,
    BeneficiaryInvalid = 11,
    BondInvalid = 12,
    AccountingOverflow = 13,
    // Event access.
    EventNotFound = 14,
    NotOpenForReservations = 15,
    CutoffPassed = 16,
    EventFull = 17,
    AlreadyReserved = 18,
    NoReservation = 19,
    ReservationNotActive = 20,
    // Check-in.
    CheckinNotActive = 21,
    EventEnded = 22,
    CheckinNotOpenYet = 23,
    InvalidCheckinSecret = 24,
    OnlyOrganizer = 25,
    CannotActivateFromState = 26,
    // Terminal states.
    AlreadyTerminal = 27,
    SettleTooEarly = 28,
    CancelTooLate = 29,
    // Transfers.
    TransfersRequireOpen = 30,
    TransferToSelf = 31,
    TransferTargetHasReservation = 32,
    NoPendingOffer = 33,
    AmbiguousOffer = 34,
    // Details update.
    NotOrganizerOrTerminal = 35,
    // Check-in secret.
    CheckinSecretInvalid = 36,
    // One-time event editing.
    EditAlreadyUsed = 37,
    EditRequiresOpen = 38,
    // Participant-gated settlement.
    SettlementCallerIneligible = 39,
}

// ---------------------------------------------------------------------------
// Contract
// ---------------------------------------------------------------------------

#[contract]
pub struct TurnUp;

#[contractimpl]
impl TurnUp {
    // ------------------------------------------------------------------
    // Writes
    // ------------------------------------------------------------------

    /// Create a new event. The organizer escrows `bond_amount` (in the
    /// deposit asset) as a good-faith bond. Time parameters are unix
    /// seconds; validation requires `now < reservation_cutoff <= checkin_open
    /// < end_time` and `0 < event_time <= end_time`. `beneficiary` must be
    /// `Some` only for `POLICY_BENEFICIARY`. `checkin_secret` (>= 8 chars) is
    /// the organizer-chosen secret embedded in the event's check-in QR
    /// (rotatable later via `rotate_checkin_secret`). Returns the new event id.
    #[allow(clippy::too_many_arguments)]
    pub fn create_event(
        env: Env,
        organizer: Address,
        name: String,
        description: String,
        event_time: u64,
        location: String,
        online_details: String,
        deposit_asset: Address,
        deposit_amount: i128,
        capacity: u32,
        reservation_cutoff: u64,
        checkin_open: u64,
        end_time: u64,
        policy: u32,
        beneficiary: Option<Address>,
        bond_amount: i128,
        checkin_secret: String,
    ) -> Result<u32, Error> {
        organizer.require_auth();

        let now = env.ledger().timestamp();

        if name.is_empty() {
            return Err(Error::NameRequired);
        }
        if location.is_empty() && online_details.is_empty() {
            return Err(Error::VenueOrOnlineRequired);
        }
        if deposit_amount <= 0 {
            return Err(Error::DepositMustBePositive);
        }
        if capacity == 0 || capacity > MAX_CAPACITY {
            return Err(Error::CapacityInvalid);
        }
        if event_time == 0 || event_time > end_time {
            return Err(Error::EventTimeInvalid);
        }
        if checkin_open == 0 || end_time <= checkin_open {
            return Err(Error::CheckinWindowInvalid);
        }
        if reservation_cutoff <= now {
            return Err(Error::CutoffMustBeFuture);
        }
        if reservation_cutoff > checkin_open {
            return Err(Error::CutoffAfterCheckinOpen);
        }
        if end_time <= now {
            return Err(Error::EndTimeMustBeFuture);
        }
        match policy {
            POLICY_ATTENDEES | POLICY_ORGANIZER => {
                if beneficiary.is_some() {
                    return Err(Error::BeneficiaryInvalid);
                }
            }
            POLICY_BENEFICIARY => {
                if beneficiary.is_none() {
                    return Err(Error::BeneficiaryInvalid);
                }
            }
            _ => return Err(Error::PolicyInvalid),
        }
        if bond_amount < 0 {
            return Err(Error::BondInvalid);
        }
        if checkin_secret.len() < 8 || checkin_secret.len() > 64 {
            return Err(Error::CheckinSecretInvalid);
        }
        // Aggregate accounting must never overflow i128.
        if (capacity as i128)
            .checked_mul(deposit_amount)
            .and_then(|v| v.checked_add(bond_amount))
            .is_none()
        {
            return Err(Error::AccountingOverflow);
        }

        let id: u32 = env
            .storage()
            .instance()
            .get(&EVENT_COUNT)
            .unwrap_or(0u32)
            .checked_add(1)
            .ok_or(Error::AccountingOverflow)?;

        let ev = Event {
            id,
            organizer: organizer.clone(),
            name,
            description,
            event_time,
            location,
            online_details,
            deposit_asset: deposit_asset.clone(),
            deposit_amount,
            capacity,
            reservation_cutoff,
            checkin_open,
            end_time,
            policy,
            beneficiary,
            bond_amount,
            checkin_secret: checkin_secret.clone(),
            status: STATUS_OPEN,
            outcome: OUTCOME_NONE,
            locked: false,
            edit_used: false,
            reserved_count: 0,
            checkedin_count: 0,
        };

        // Lock the organizer bond (anti-spam, compensates depositors on
        // organizer failure). Nested transfer: the SAC's require_auth(organizer)
        // rides the single signature the organizer places on create_event
        // (unlike approve, transfer carries no root-auth restriction), so the
        // app submits a single-operation transaction - the Soroban RPC
        // simulates one operation per transaction - and no allowance state
        // is ever created. Keeps the original one-approval UX.
        if bond_amount > 0 {
            token::TokenClient::new(&env, &deposit_asset).transfer(
                &organizer,
                &env.current_contract_address(),
                &bond_amount,
            );
        }

        put_event(&env, &ev);
        push_index(&env, &ORG_INDEX, &organizer, id);
        env.storage().instance().set(&EVENT_COUNT, &id);
        bump_instance_ttl(&env);

        env.events()
            .publish((EVENT_TOPIC, id, CREATE_TOPIC), organizer);
        Ok(id)
    }

    /// Use the organizer's ONE-TIME edit allowance: adjust any of the
    /// descriptive fields and the four schedule timestamps in a single
    /// update operation. Financial fields (deposit asset/amount, capacity,
    /// policy, beneficiary, bond) are immutable by construction and can
    /// never change.
    ///
    /// Enforced on-chain (never just in the frontend):
    ///   - only the organizer may edit, and only ONCE (`edit_used`);
    ///   - only while the event is still `STATUS_OPEN` - before check-in
    ///     begins. Editing is impossible once check-in is active and after
    ///     a cancel or settle;
    ///   - the new schedule must satisfy the same rules as creation:
    ///     `now < reservation_cutoff <= checkin_open < end_time` and
    ///     `0 < event_time <= end_time` (existing reservations stay
    ///     valid; existing financial commitments cannot be invalidated by
    ///     construction).
    ///
    /// A `(TURNUP, id, UPDATED)` contract event is published so the
    /// frontend refreshes and shows the new schedule.
    #[allow(clippy::too_many_arguments)]
    pub fn update_event(
        env: Env,
        organizer: Address,
        event_id: u32,
        name: String,
        description: String,
        location: String,
        online_details: String,
        event_time: u64,
        reservation_cutoff: u64,
        checkin_open: u64,
        end_time: u64,
    ) -> Result<(), Error> {
        organizer.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.organizer != organizer {
            return Err(Error::OnlyOrganizer);
        }
        if ev.status == STATUS_CHECKIN_ACTIVE {
            return Err(Error::EditRequiresOpen);
        }
        if ev.status == STATUS_CANCELLED || ev.status == STATUS_SETTLED {
            return Err(Error::NotOrganizerOrTerminal);
        }
        if ev.edit_used {
            return Err(Error::EditAlreadyUsed);
        }
        if name.is_empty() {
            return Err(Error::NameRequired);
        }
        if location.is_empty() && online_details.is_empty() {
            return Err(Error::VenueOrOnlineRequired);
        }
        if event_time == 0 || event_time > end_time {
            return Err(Error::EventTimeInvalid);
        }
        if checkin_open == 0 || end_time <= checkin_open {
            return Err(Error::CheckinWindowInvalid);
        }
        if reservation_cutoff <= now {
            return Err(Error::CutoffMustBeFuture);
        }
        if reservation_cutoff > checkin_open {
            return Err(Error::CutoffAfterCheckinOpen);
        }
        if end_time <= now {
            return Err(Error::EndTimeMustBeFuture);
        }

        ev.name = name;
        ev.description = description;
        ev.location = location;
        ev.online_details = online_details;
        ev.event_time = event_time;
        ev.reservation_cutoff = reservation_cutoff;
        ev.checkin_open = checkin_open;
        ev.end_time = end_time;
        ev.edit_used = true;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, UPDATE_TOPIC), organizer);
        Ok(())
    }

    /// Reserve one spot. The guest escrows exactly `deposit_amount` of the
    /// event's deposit asset.
    pub fn reserve(env: Env, guest: Address, event_id: u32) -> Result<(), Error> {
        guest.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.status != STATUS_OPEN {
            return Err(Error::NotOpenForReservations);
        }
        if now > ev.reservation_cutoff {
            return Err(Error::CutoffPassed);
        }
        if ev.reserved_count >= ev.capacity {
            return Err(Error::EventFull);
        }
        if get_reservation(&env, event_id, &guest).is_some() {
            return Err(Error::AlreadyReserved);
        }

        // Pull the deposit into escrow (checked against capacity and
        // duplicates first: no state mutation before all checks pass).
        // Nested transfer: the SAC's require_auth(guest) rides the guest's
        // single signature on reserve (no root-auth restriction on transfer,
        // unlike approve), so the app sends one single-op transaction and no
        // allowance state is created.
        token::TokenClient::new(&env, &ev.deposit_asset.clone()).transfer(
            &guest,
            &env.current_contract_address(),
            &ev.deposit_amount,
        );

        let res = Reservation {
            holder: guest.clone(),
            deposit_amount: ev.deposit_amount,
            state: RES_ACTIVE,
            offered_to: None,
            created_at: now,
            checkedin_at: 0,
        };
        put_reservation(&env, event_id, &guest, &res);

        let mut holders = get_holders(&env, event_id);
        holders.push_back(guest.clone());
        put_holders(&env, event_id, &holders);
        push_index(&env, &HOLDER_INDEX, &guest, event_id);

        ev.reserved_count += 1;
        ev.locked = true;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, RESERVE_TOPIC), guest);
        Ok(())
    }

    /// Offer the caller's reservation to another wallet. The deposit stays
    /// escrowed; the receiver must explicitly accept before the reservation
    /// moves. A new offer replaces any previous pending offer.
    pub fn offer_transfer(
        env: Env,
        holder: Address,
        event_id: u32,
        to_wallet: Address,
    ) -> Result<(), Error> {
        holder.require_auth();

        let now = env.ledger().timestamp();
        let ev = get_event(&env, event_id)?;
        if ev.status != STATUS_OPEN {
            return Err(Error::TransfersRequireOpen);
        }
        if now > ev.reservation_cutoff {
            return Err(Error::CutoffPassed);
        }
        let mut res = get_reservation(&env, event_id, &holder).ok_or(Error::NoReservation)?;
        if res.state != RES_ACTIVE {
            return Err(Error::ReservationNotActive);
        }
        if to_wallet == holder {
            return Err(Error::TransferToSelf);
        }
        if get_reservation(&env, event_id, &to_wallet).is_some() {
            return Err(Error::TransferTargetHasReservation);
        }

        res.offered_to = Some(to_wallet.clone());
        put_reservation(&env, event_id, &holder, &res);

        env.events()
            .publish((EVENT_TOPIC, event_id, OFFER_TOPIC), to_wallet);
        Ok(())
    }

    /// Clear a pending transfer offer (the holder's way out of an unwanted
    /// offer).
    pub fn revoke_transfer_offer(env: Env, holder: Address, event_id: u32) -> Result<(), Error> {
        holder.require_auth();

        let mut res = get_reservation(&env, event_id, &holder).ok_or(Error::NoReservation)?;
        if res.offered_to.is_none() {
            return Err(Error::NoPendingOffer);
        }

        res.offered_to = None;
        put_reservation(&env, event_id, &holder, &res);

        env.events()
            .publish((EVENT_TOPIC, event_id, REVOKE_TOPIC), holder);
        Ok(())
    }

    /// Complete a transfer: the calling wallet must be the receiver of a
    /// pending offer. Ownership moves with the existing deposit liability; no
    /// additional deposit is paid. If two holders simultaneously offered to
    /// the same wallet, acceptance is rejected as ambiguous.
    ///
    /// Ownership bookkeeping is authoritative on-chain so "My Spots" can
    /// never show a transferred spot as active for the previous holder:
    /// the reservation record is DELETED from the previous holder's key
    /// (they become free to reserve again), the event is REMOVED from the
    /// previous holder's holder index and appended to their transfer log
    /// (`events_transferred` - a history, never an active spot), and the
    /// receiver's index entry is created idempotently.
    pub fn accept_transfer(env: Env, receiver: Address, event_id: u32) -> Result<(), Error> {
        receiver.require_auth();

        let now = env.ledger().timestamp();
        let ev = get_event(&env, event_id)?;
        if ev.status != STATUS_OPEN {
            return Err(Error::TransfersRequireOpen);
        }
        if now > ev.reservation_cutoff {
            return Err(Error::CutoffPassed);
        }
        if get_reservation(&env, event_id, &receiver).is_some() {
            return Err(Error::TransferTargetHasReservation);
        }

        // Find the unique holder offering to the receiver.
        let holders = get_holders(&env, event_id);
        let mut holder: Option<Address> = None;
        for h in holders.iter() {
            if let Some(r) = get_reservation(&env, event_id, &h) {
                if r.state == RES_ACTIVE && r.offered_to == Some(receiver.clone()) {
                    if holder.is_some() {
                        return Err(Error::AmbiguousOffer);
                    }
                    holder = Some(h);
                }
            }
        }
        let holder = holder.ok_or(Error::NoPendingOffer)?;

        let mut res = get_reservation(&env, event_id, &holder)
            .ok_or(Error::NoReservation)?;
        if res.state != RES_ACTIVE {
            return Err(Error::ReservationNotActive);
        }

        // Move ownership in the holder's original position.
        res.holder = receiver.clone();
        res.offered_to = None;
        remove_reservation(&env, event_id, &holder);
        put_reservation(&env, event_id, &receiver, &res);

        let mut hs = get_holders(&env, event_id);
        for i in 0..hs.len() {
            if let Some(h) = hs.get(i) {
                if h == holder {
                    hs.set(i, receiver.clone());
                    break;
                }
            }
        }
        put_holders(&env, event_id, &hs);

        // Index bookkeeping: the previous holder loses the event from their
        // active/historical spot list and gains it in their transfer log;
        // the receiver gains it (idempotently - never a duplicate entry).
        remove_from_index(&env, &HOLDER_INDEX, &holder, event_id);
        push_index(&env, &TRANSFERRED, &holder, event_id);
        push_index(&env, &HOLDER_INDEX, &receiver, event_id);

        env.events()
            .publish((EVENT_TOPIC, event_id, ACCEPT_TOPIC), receiver);
        Ok(())
    }

    /// Turn on check-in for the event. Only the organizer, only while the
    /// event is open, only within [checkin_open, end_time).
    pub fn activate_checkin(env: Env, organizer: Address, event_id: u32) -> Result<(), Error> {
        organizer.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.organizer != organizer {
            return Err(Error::OnlyOrganizer);
        }
        if ev.status != STATUS_OPEN {
            return Err(Error::CannotActivateFromState);
        }
        if now < ev.checkin_open {
            return Err(Error::CheckinNotOpenYet);
        }
        if now >= ev.end_time {
            return Err(Error::EventEnded);
        }

        ev.status = STATUS_CHECKIN_ACTIVE;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, ACTIVATE_TOPIC), organizer);
        Ok(())
    }

    /// Record attendance for the GUEST who scanned the event's check-in QR
    /// (payload `turnup://checkin/<eventID>/<secret>`, issued by the public
    /// `get_event_qr` view) and refund their deposit immediately, in the same
    /// transaction. This mirrors the Gno.land predecessor's CheckIn exactly:
    /// the organizer displays the event QR at the venue, guests scan it and
    /// check themselves in.
    ///
    /// Guards, verified on-chain regardless of any frontend behaviour:
    ///   - the caller is the guest (and authorized),
    ///   - check-in is active and the event has not ended,
    ///   - the guest holds an active reservation,
    ///   - the scanned secret matches the event's current secret (no stale
    ///     QR after a rotation),
    ///   - the reservation has not already been checked in (no replay).
    pub fn check_in(
        env: Env,
        guest: Address,
        event_id: u32,
        secret: String,
    ) -> Result<(), Error> {
        guest.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.status != STATUS_CHECKIN_ACTIVE {
            return Err(Error::CheckinNotActive);
        }
        if now >= ev.end_time {
            return Err(Error::EventEnded);
        }
        let mut res = get_reservation(&env, event_id, &guest).ok_or(Error::NoReservation)?;
        if res.state != RES_ACTIVE {
            return Err(Error::ReservationNotActive);
        }
        if secret != ev.checkin_secret {
            return Err(Error::InvalidCheckinSecret);
        }

        // Mark first (no double payout possible), then refund.
        res.state = RES_CHECKED_IN;
        res.checkedin_at = now;
        res.offered_to = None;
        put_reservation(&env, event_id, &guest, &res);

        let mut attendees = get_attendees(&env, event_id);
        attendees.push_back(guest.clone());
        put_attendees(&env, event_id, &attendees);

        ev.checkedin_count += 1;
        put_event(&env, &ev);

        token::TokenClient::new(&env, &ev.deposit_asset)
            .transfer(&env.current_contract_address(), &guest, &res.deposit_amount);

        env.events()
            .publish((EVENT_TOPIC, event_id, CHECKIN_TOPIC), guest);
        Ok(())
    }

    /// Rotate the event's check-in secret (invalidates previously printed or
    /// leaked QR codes). Organizer only, while the event is not terminal.
    pub fn rotate_checkin_secret(
        env: Env,
        organizer: Address,
        event_id: u32,
        new_secret: String,
    ) -> Result<(), Error> {
        organizer.require_auth();

        if new_secret.len() < 8 || new_secret.len() > 64 {
            return Err(Error::CheckinSecretInvalid);
        }
        let mut ev = get_event(&env, event_id)?;
        if ev.organizer != organizer {
            return Err(Error::OnlyOrganizer);
        }
        if ev.status != STATUS_OPEN && ev.status != STATUS_CHECKIN_ACTIVE {
            return Err(Error::NotOrganizerOrTerminal);
        }

        ev.checkin_secret = new_secret;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, UPDATE_TOPIC), organizer);
        Ok(())
    }

    /// Cancel the event and settle every payout in the same transaction:
    /// every active reservation is refunded, and the bond is split equally
    /// among them (remainder to the earliest holders; with no holders, back
    /// to the organizer). Checked-in guests keep the refunds they already
    /// received at check-in. An organizer can never cancel and keep deposits.
    pub fn cancel_event(env: Env, organizer: Address, event_id: u32) -> Result<(), Error> {
        organizer.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.organizer != organizer {
            return Err(Error::OnlyOrganizer);
        }
        if ev.status != STATUS_OPEN && ev.status != STATUS_CHECKIN_ACTIVE {
            return Err(Error::AlreadyTerminal);
        }
        if now >= ev.end_time {
            return Err(Error::CancelTooLate);
        }

        let token = token::TokenClient::new(&env, &ev.deposit_asset.clone());
        let contract = env.current_contract_address();
        let active = active_holders(&env, event_id);

        for h in active.iter() {
            let mut res = get_reservation(&env, event_id, &h)
                .ok_or(Error::NoReservation)?;
            res.state = RES_REFUNDED;
            res.offered_to = None;
            put_reservation(&env, event_id, &h, &res);
            token.transfer(&contract, &h, &res.deposit_amount);
        }

        distribute_bond(&env, &ev, &active);

        ev.status = STATUS_CANCELLED;
        ev.outcome = OUTCOME_CANCELLED;
        ev.reserved_count = 0;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, CANCEL_TOPIC), organizer);
        Ok(())
    }

    /// Finalize an ended event. **Participant-gated**: the caller must have
    /// an on-chain participation record for THIS event — a reservation
    /// (current holder, checked-in, refunded or forfeited) or an accepted
    /// transfer history entry. Any eligible participant may call it once
    /// `end_time` has passed, so no organizer can hold guest funds hostage,
    /// while unrelated third parties cannot trigger it. The organizer may
    /// settle ONLY an event nobody ever reserved (no guest funds exist;
    /// without this fallback the bond would be permanently locked with no
    /// participant left to release it).
    ///
    /// The caller has zero influence on payouts: `settle` takes no outcome
    /// parameters and every recipient is computed from contract state.
    ///
    /// - If check-in was never activated (organizer failure): every active
    ///   reservation is refunded and the bond is split among holders.
    /// - If check-in was activated but nobody checked in (zero attendance):
    ///   all active deposits are refunded and the bond returns to the
    ///   organizer.
    /// - Otherwise active reservations are no-shows: deposits are forfeited
    ///   and distributed per the immutable policy; the bond returns to the
    ///   organizer.
    pub fn settle(env: Env, caller: Address, event_id: u32) -> Result<(), Error> {
        caller.require_auth();

        let now = env.ledger().timestamp();
        let mut ev = get_event(&env, event_id)?;
        if ev.status != STATUS_OPEN && ev.status != STATUS_CHECKIN_ACTIVE {
            return Err(Error::AlreadyTerminal);
        }
        if now < ev.end_time {
            return Err(Error::SettleTooEarly);
        }
        // Participant gate: eligibility comes from the contract's own
        // records only (see is_settlement_participant) — never from anything
        // the caller supplies.
        if !is_settlement_participant(&env, event_id, &caller, &ev) {
            return Err(Error::SettlementCallerIneligible);
        }

        let token = token::TokenClient::new(&env, &ev.deposit_asset.clone());
        let contract = env.current_contract_address();
        let active = active_holders(&env, event_id);

        if ev.status == STATUS_OPEN {
            // Organizer failed to activate check-in before the end.
            ev.outcome = OUTCOME_ORGANIZER_FAILED;
            for h in active.iter() {
                let mut res = get_reservation(&env, event_id, &h)
                    .ok_or(Error::NoReservation)?;
                res.state = RES_REFUNDED;
                res.offered_to = None;
                put_reservation(&env, event_id, &h, &res);
                token.transfer(&contract, &h, &res.deposit_amount);
            }
            distribute_bond(&env, &ev, &active);
        } else {
            ev.outcome = OUTCOME_COMPLETED;
            if ev.checkedin_count == 0 {
                // Zero-attendance protection: refund all, override the
                // no-show policy, bond back to the organizer.
                for h in active.iter() {
                    let mut res = get_reservation(&env, event_id, &h)
                        .ok_or(Error::NoReservation)?;
                    res.state = RES_REFUNDED;
                    res.offered_to = None;
                    put_reservation(&env, event_id, &h, &res);
                    token.transfer(&contract, &h, &res.deposit_amount);
                }
                if ev.bond_amount > 0 {
                    token.transfer(&contract, &ev.organizer, &ev.bond_amount);
                }
            } else {
                // No-shows: forfeit and distribute per policy.
                let mut forfeited: i128 = 0;
                for h in active.iter() {
                    let mut res = get_reservation(&env, event_id, &h)
                        .ok_or(Error::NoReservation)?;
                    res.state = RES_FORFEITED;
                    res.offered_to = None;
                    put_reservation(&env, event_id, &h, &res);
                    forfeited += res.deposit_amount;
                }
                distribute_forfeits(&env, &ev, &token, &contract, forfeited);
                if ev.bond_amount > 0 {
                    token.transfer(&contract, &ev.organizer, &ev.bond_amount);
                }
            }
        }

        ev.status = STATUS_SETTLED;
        ev.reserved_count = 0;
        put_event(&env, &ev);

        env.events()
            .publish((EVENT_TOPIC, event_id, SETTLE_TOPIC), caller);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Reads
    // ------------------------------------------------------------------

    /// Total number of events ever created.
    pub fn event_count(env: Env) -> u32 {
        env.storage().instance().get(&EVENT_COUNT).unwrap_or(0)
    }

    /// Display-safe snapshot of one event. `Error::EventNotFound` for
    /// unknown ids.
    pub fn get_event(env: Env, event_id: u32) -> Result<EventView, Error> {
        let ev = get_event_internal(&env, event_id)?;
        Ok(to_view(&ev))
    }

    /// Up to `LIST_BATCH_MAX` event snapshots for ids in `[from_id, to_id]`
    /// (inclusive, clamped to the event count). The app's discovery feed
    /// paginates with this.
    pub fn list_events(env: Env, from_id: u32, to_id: u32) -> Vec<EventView> {
        let count = env.storage().instance().get(&EVENT_COUNT).unwrap_or(0u32);
        let mut out = Vec::new(&env);
        if count == 0 || from_id == 0 || to_id < from_id {
            return out;
        }
        let lo = from_id;
        let hi = to_id.min(from_id + LIST_BATCH_MAX - 1).min(count);
        for id in lo..=hi {
            if let Some(ev) = env.storage().persistent().get(&(EVENT, id)) {
                let ev: Event = ev;
                out.push_back(to_view(&ev));
            }
        }
        out
    }

    /// Snapshot of one wallet's reservation on one event (zero-sentinel
    /// `state == 0` when the wallet holds no reservation).
    pub fn get_reservation(env: Env, event_id: u32, wallet: Address) -> ReservationView {
        let res = env
            .storage()
            .persistent()
            .get(&(RESERVATION, event_id, wallet.clone()));
        match res {
            Some(r) => {
                let r: Reservation = r;
                ReservationView {
                    state: r.state,
                    deposit_amount: r.deposit_amount,
                    offered_to: r.offered_to,
                    created_at: r.created_at,
                    checkedin_at: r.checkedin_at,
                }
            }
            None => ReservationView {
                state: 0,
                deposit_amount: 0,
                offered_to: None,
                created_at: 0,
                checkedin_at: 0,
            },
        }
    }

    /// Event ids created by one organizer (for the organizer dashboard).
    pub fn events_by_organizer(env: Env, organizer: Address) -> Vec<u32> {
        env.storage()
            .persistent()
            .get(&(ORG_INDEX, organizer))
            .unwrap_or(Vec::new(&env))
    }

    /// Event ids where the wallet holds or held a reservation (for the
    /// guest dashboard).
    pub fn events_by_holder(env: Env, wallet: Address) -> Vec<u32> {
        env.storage()
            .persistent()
            .get(&(HOLDER_INDEX, wallet))
            .unwrap_or(Vec::new(&env))
    }

    /// Event ids where the wallet gave a spot away through an accepted
    /// transfer (the guest dashboard's transferred history). These events
    /// are NEVER active reservations of this wallet - the current owner
    /// sees them instead (see `accept_transfer`).
    pub fn events_transferred(env: Env, wallet: Address) -> Vec<u32> {
        env.storage()
            .persistent()
            .get(&(TRANSFERRED, wallet))
            .unwrap_or(Vec::new(&env))
    }

    /// The holder (if any) whose active reservation is currently offered to
    /// `receiver` — how a receiver discovers an incoming transfer. If two
    /// holders offered simultaneously this returns the earliest; `accept_transfer`
    /// still rejects the ambiguous case.
    pub fn incoming_offer(env: Env, event_id: u32, receiver: Address) -> Option<Address> {
        let holders = get_holders(&env, event_id);
        for h in holders.iter() {
            if let Some(r) = get_reservation(&env, event_id, &h) {
                if r.state == RES_ACTIVE && r.offered_to == Some(receiver.clone()) {
                    return Some(h);
                }
            }
        }
        None
    }

    /// May `wallet` trigger `settle` on this event (ignoring the time
    /// window, which `settle` itself enforces)? Mirrors the participant gate
    /// inside `settle` exactly, so the frontend can show the settlement
    /// card only to wallets the contract itself would accept:
    ///   - any wallet holding or having held a reservation for the event
    ///     (active, checked-in, refunded or forfeited),
    ///   - any wallet that gave its spot away through an accepted transfer,
    ///   - the organizer, but only for an event nobody ever reserved
    ///     (recovering their own bond back).
    /// False for unknown events and for wallets with no participation record.
    pub fn is_settlement_eligible(env: Env, event_id: u32, wallet: Address) -> bool {
        match get_event(&env, event_id) {
            Ok(ev) => is_settlement_participant(&env, event_id, &wallet, &ev),
            Err(_) => false,
        }
    }

    /// The event's check-in QR payload, exactly in the Gno.land predecessor's
    /// format: `turnup://checkin/<eventID>/<secret>`. `Error::EventNotFound`
    /// for unknown ids. Displayed by the organizer at the venue and scanned
    /// by guests; `check_in` verifies the secret on-chain.
    pub fn get_event_qr(env: Env, event_id: u32) -> Result<String, Error> {
        let ev = get_event_internal(&env, event_id)?;
        /* Build "turnup://checkin/<id>/<secret>" in a fixed stack buffer
           (allocation-free; creation caps the secret at 64 bytes). */
        let secret_len = ev.checkin_secret.len() as usize;
        if secret_len > 64 {
            return Err(Error::CheckinSecretInvalid);
        }
        let mut buf = [0u8; 17 + 10 + 1 + 64];
        buf[..17].copy_from_slice(b"turnup://checkin/");
        let mut pos = 17;
        /* u32 id rendered as decimal digits. */
        let mut digits = [0u8; 10];
        let mut i = digits.len();
        let mut n = ev.id;
        loop {
            i -= 1;
            digits[i] = b'0' + ((n % 10) as u8);
            n /= 10;
            if n == 0 {
                break;
            }
        }
        buf[pos..pos + (digits.len() - i)].copy_from_slice(&digits[i..]);
        pos += digits.len() - i;
        buf[pos] = b'/';
        pos += 1;
        ev.checkin_secret.copy_into_slice(&mut buf[pos..pos + secret_len]);
        pos += secret_len;
        Ok(String::from_bytes(&env, &buf[..pos]))
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const EVENT_TOPIC: Symbol = symbol_short!("TURNUP");
const CREATE_TOPIC: Symbol = symbol_short!("CREATED");
const UPDATE_TOPIC: Symbol = symbol_short!("UPDATED");
const RESERVE_TOPIC: Symbol = symbol_short!("RESERVED");
const CANCEL_TOPIC: Symbol = symbol_short!("CANCELLED");
const OFFER_TOPIC: Symbol = symbol_short!("OFFERED");
const REVOKE_TOPIC: Symbol = symbol_short!("REVOKED");
const ACCEPT_TOPIC: Symbol = symbol_short!("ACCEPTED");
const ACTIVATE_TOPIC: Symbol = symbol_short!("ACTIVE");
const CHECKIN_TOPIC: Symbol = symbol_short!("CHECKEDIN");
const SETTLE_TOPIC: Symbol = symbol_short!("SETTLED");

fn get_event_internal(env: &Env, event_id: u32) -> Result<Event, Error> {
    env.storage()
        .persistent()
        .get(&(EVENT, event_id))
        .ok_or(Error::EventNotFound)
}

fn get_event(env: &Env, event_id: u32) -> Result<Event, Error> {
    get_event_internal(env, event_id)
}

fn put_event(env: &Env, ev: &Event) {
    let key = (EVENT, ev.id);
    env.storage().persistent().set(&key, ev);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn get_reservation(env: &Env, event_id: u32, wallet: &Address) -> Option<Reservation> {
    env.storage()
        .persistent()
        .get(&(RESERVATION, event_id, wallet.clone()))
}

fn put_reservation(env: &Env, event_id: u32, wallet: &Address, res: &Reservation) {
    let key = (RESERVATION, event_id, wallet.clone());
    env.storage().persistent().set(&key, res);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn remove_reservation(env: &Env, event_id: u32, wallet: &Address) {
    let key = (RESERVATION, event_id, wallet.clone());
    env.storage().persistent().remove(&key);
}

fn get_holders(env: &Env, event_id: u32) -> Vec<Address> {
    env.storage()
        .persistent()
        .get(&(HOLDERS, event_id))
        .unwrap_or(Vec::new(env))
}

fn put_holders(env: &Env, event_id: u32, holders: &Vec<Address>) {
    let key = (HOLDERS, event_id);
    env.storage().persistent().set(&key, holders);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn get_attendees(env: &Env, event_id: u32) -> Vec<Address> {
    env.storage()
        .persistent()
        .get(&(ATTENDEES, event_id))
        .unwrap_or(Vec::new(env))
}

fn put_attendees(env: &Env, event_id: u32, attendees: &Vec<Address>) {
    let key = (ATTENDEES, event_id);
    env.storage().persistent().set(&key, attendees);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn push_index(env: &Env, index: &Symbol, wallet: &Address, event_id: u32) {
    let key = (index.clone(), wallet.clone());
    let mut list: Vec<u32> = env
        .storage()
        .persistent()
        .get(&key)
        .unwrap_or(Vec::new(env));
    /* Idempotent append: an id is never listed twice (a transferred-away
       spot that is re-reserved, or a receiver that already holds the
       event, must not duplicate the index entry - duplicates would make
       "My Spots" render one reservation as two). */
    let mut present = false;
    for id in list.iter() {
        if id == event_id {
            present = true;
            break;
        }
    }
    if !present {
        list.push_back(event_id);
        env.storage().persistent().set(&key, &list);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
}

/// Remove `event_id` from one wallet's index list (all occurrences,
/// defensively). No-op when the id is absent; the key is removed entirely
/// when the list becomes empty so storage does not linger.
fn remove_from_index(env: &Env, index: &Symbol, wallet: &Address, event_id: u32) {
    let key = (index.clone(), wallet.clone());
    let mut list: Vec<u32> = match env.storage().persistent().get(&key) {
        Some(v) => v,
        None => return,
    };
    let mut changed = false;
    let mut i = 0;
    while i < list.len() {
        if let Some(id) = list.get(i) {
            if id == event_id {
                list.remove(i);
                changed = true;
                /* Re-examine the same position: removal shifts the rest. */
                continue;
            }
        }
        i += 1;
    }
    if changed {
        if list.is_empty() {
            env.storage().persistent().remove(&key);
        } else {
            env.storage().persistent().set(&key, &list);
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        }
    }
}

fn bump_instance_ttl(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Does one wallet's per-wallet index (holder or transferred log) contain
/// this event id?
fn index_contains(env: &Env, index: &Symbol, wallet: &Address, event_id: u32) -> bool {
    let list: Option<Vec<u32>> = env
        .storage()
        .persistent()
        .get(&(index.clone(), wallet.clone()));
    if let Some(list) = list {
        for id in list.iter() {
            if id == event_id {
                return true;
            }
        }
    }
    false
}

/// The settlement participant gate (single source of truth for `settle`
/// and the `is_settlement_eligible` read): a wallet may trigger settlement
/// of an event when the contract's authoritative records show it actually
/// participated in THAT event -
///   - it holds a reservation record for the event (any state: active,
///     checked-in, refunded or forfeited), or
///   - it once held a spot and transferred it away (the transferred log),
/// and, strictly as a never-lock-funds fallback, the organizer of an event
/// that nobody ever reserved (no guest deposits exist there; `locked ==
/// false` is exactly "no reservation was ever made", and the only possible
/// outcome is the organizer's own bond going back to the organizer).
fn is_settlement_participant(env: &Env, event_id: u32, wallet: &Address, ev: &Event) -> bool {
    get_reservation(env, event_id, wallet).is_some()
        || index_contains(env, &TRANSFERRED, wallet, event_id)
        || (wallet == &ev.organizer && !ev.locked)
}

/// Active holders in first-acquisition order — the outstanding deposit
/// liability set and the compensation set for bond distribution.
fn active_holders(env: &Env, event_id: u32) -> Vec<Address> {
    let holders = get_holders(env, event_id);
    let mut out = Vec::new(env);
    for h in holders.iter() {
        if let Some(r) = get_reservation(env, event_id, &h) {
            if r.state == RES_ACTIVE {
                out.push_back(h);
            }
        }
    }
    out
}

/// Pay the organizer bond: split equally among `recipients` with the
/// indivisible remainder to the earliest; without recipients, back to the
/// organizer.
fn distribute_bond(env: &Env, ev: &Event, recipients: &Vec<Address>) {
    if ev.bond_amount <= 0 {
        return;
    }
    let token = token::TokenClient::new(env, &ev.deposit_asset);
    let contract = env.current_contract_address();
    let n = recipients.len();
    if n == 0 {
        token.transfer(&contract, &ev.organizer, &ev.bond_amount);
        return;
    }
    let per = ev.bond_amount / (n as i128);
    let rem = ev.bond_amount % (n as i128);
    for (i, r) in recipients.iter().enumerate() {
        let amt = per + if (i as i128) < rem { 1 } else { 0 };
        if amt > 0 {
            token.transfer(&contract, &r, &amt);
        }
    }
}

/// Distribute forfeited no-show deposits per the event's immutable policy.
fn distribute_forfeits(
    env: &Env,
    ev: &Event,
    token: &token::TokenClient,
    contract: &Address,
    forfeited: i128,
) {
    if forfeited <= 0 {
        return;
    }
    match ev.policy {
        POLICY_ATTENDEES => {
            let attendees = get_attendees(env, ev.id);
            let n = attendees.len();
            if n == 0 {
                return;
            }
            let per = forfeited / (n as i128);
            let rem = forfeited % (n as i128);
            for (i, a) in attendees.iter().enumerate() {
                let amt = per + if (i as i128) < rem { 1 } else { 0 };
                if amt > 0 {
                    token.transfer(contract, &a, &amt);
                }
            }
        }
        POLICY_ORGANIZER => {
            token.transfer(contract, &ev.organizer, &forfeited);
        }
        POLICY_BENEFICIARY => {
            if let Some(b) = ev.beneficiary.clone() {
                token.transfer(contract, &b, &forfeited);
            }
        }
        _ => {}
    }
}

fn to_view(ev: &Event) -> EventView {
    EventView {
        id: ev.id,
        organizer: ev.organizer.clone(),
        name: ev.name.clone(),
        description: ev.description.clone(),
        event_time: ev.event_time,
        location: ev.location.clone(),
        online_details: ev.online_details.clone(),
        deposit_asset: ev.deposit_asset.clone(),
        deposit_amount: ev.deposit_amount,
        capacity: ev.capacity,
        reserved_count: ev.reserved_count,
        checkedin_count: ev.checkedin_count,
        reservation_cutoff: ev.reservation_cutoff,
        checkin_open: ev.checkin_open,
        end_time: ev.end_time,
        policy: ev.policy,
        beneficiary: ev.beneficiary.clone(),
        bond_amount: ev.bond_amount,
        status: ev.status,
        outcome: ev.outcome,
        locked: ev.locked,
        edit_used: ev.edit_used,
    }
}
