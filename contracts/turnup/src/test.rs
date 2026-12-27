#![cfg(test)]

//! Unit tests for the TurnUp Soroban contract.
//!
//! These mirror the audited Gno.land predecessor's test coverage
//! (full lifecycle, guards, policies, remainders) plus the new
//! Stellar-specific rules: SAC-token escrow, the event check-in QR
//! (organizer-managed secret, guest-scanned — exactly as in the
//! predecessor), instant check-in refunds, secret rotation and
//! participant-gated settlement (any reservation holder, checked-in guest
//! or past transferor may settle an ended event; nobody else).
//!
//! `mock_all_auths` covers the Soroban authorization framework
//! (envelope signatures); every organizer-only function is additionally
//! guarded by an explicit identity check in the contract, which these
//! tests exercise directly. Generated clients panic on contract errors
//! for plain calls, and `try_` variants surface them as
//! `Err(Ok(Error::X))` — so failure assertions use that shape.

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger, Register};
use soroban_sdk::String as SString;

extern crate alloc;
use alloc::format;

const DEPOSIT: i128 = 7; // odd on purpose: exercises remainder distribution
const BOND: i128 = 3; //   odd on purpose: exercises bond remainder
const T0: u64 = 1_760_000_000;
const CUTOFF: u64 = T0 + 3600;
const CHECKIN_OPEN: u64 = T0 + 7200;
const END: u64 = T0 + 10_800;
const EVENT_TIME: u64 = T0 + 9_800;
/// The organizer-chosen event check-in secret (mirrors the Gno.land
/// predecessor's CreateEvent ... secret argument). >= 8 chars.
const SECRET: &str = "tu-checkin-secret-01";
/// A rotated replacement secret.
const SECRET2: &str = "tu-checkin-secret-02";

fn set_time(env: &Env, ts: u64) {
    env.ledger().with_mut(|li| li.timestamp = ts);
}

/// Register a SAC token; returns (sac address, token client, admin client).
fn make_token<'a>(
    env: &'a Env,
    admin: &Address,
) -> (Address, token::TokenClient<'a>, token::StellarAssetClient<'a>) {
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let sac_addr = sac.address();
    let token = token::TokenClient::new(env, &sac_addr);
    let admin_client = token::StellarAssetClient::new(env, &sac_addr);
    (sac_addr, token, admin_client)
}

struct Ctx<'a> {
    env: &'a Env,
    contract_id: Address,
    client: TurnUpClient<'a>,
    sac_addr: Address,
    token: token::TokenClient<'a>,
    admin: token::StellarAssetClient<'a>,
    organizer: Address,
    g1: Address,
    g2: Address,
    g3: Address,
    outsider: Address,
}

fn setup<'a>(env: &'a Env) -> Ctx<'a> {
    env.mock_all_auths();
    set_time(env, T0);

    let sac_admin = Address::generate(env);
    let (sac_addr, token, admin) = make_token(env, &sac_admin);

    let organizer = Address::generate(env);
    let g1 = Address::generate(env);
    let g2 = Address::generate(env);
    let g3 = Address::generate(env);
    let outsider = Address::generate(env);

    // Fund participants so escrow and refunds are observable balances.
    admin.mint(&organizer, &(BOND + 100 * DEPOSIT));
    admin.mint(&g1, &(10 * DEPOSIT));
    admin.mint(&g2, &(10 * DEPOSIT));
    admin.mint(&g3, &(10 * DEPOSIT));
    admin.mint(&outsider, &(10 * DEPOSIT));

    let contract_id = TurnUp.register(env, None, ());
    let client = TurnUpClient::new(env, &contract_id);

    Ctx {
        env,
        contract_id,
        client,
        sac_addr,
        token,
        admin,
        organizer,
        g1,
        g2,
        g3,
        outsider,
    }
}

/// Create a standard event: deposit `DEPOSIT`, bond `BOND`, owned by
/// `organizer`, capacity `cap`, policy `POLICY_ATTENDEES`.
fn create_default_event(ctx: &Ctx<'_>, organizer: &Address, cap: u32) -> u32 {
    let env = ctx.env;
    let name = SString::from_str(env, "Kano Dev Meetup");
    let desc = SString::from_str(env, "Builders night");
    let loc = SString::from_str(env, "Ado Bayero Mall, Kano");
    let online = SString::from_str(env, "");
    let beneficiary: Option<Address> = None;
    // The contract pulls the bond via nested transfer (no allowance), so no
    // external approve is needed - one signature, one op.
    ctx.client.create_event(
        organizer,
        &name,
        &desc,
        &EVENT_TIME,
        &loc,
        &online,
        &ctx.sac_addr,
        &DEPOSIT,
        &cap,
        &CUTOFF,
        &CHECKIN_OPEN,
        &END,
        &POLICY_ATTENDEES,
        &beneficiary,
        &BOND,
        &SString::from_str(env, SECRET),
    )
}

fn create_event_with(
    ctx: &Ctx<'_>,
    organizer: &Address,
    policy: u32,
    beneficiary: Option<Address>,
    bond: i128,
) -> u32 {
    let env = ctx.env;
    let name = SString::from_str(env, "Custom event");
    let desc = SString::from_str(env, "Custom description");
    let loc = SString::from_str(env, "Lagos Island");
    let online = SString::from_str(env, "");
    // No external approve: create_event pulls the bond via nested transfer.
    ctx.client.create_event(
        organizer,
        &name,
        &desc,
        &EVENT_TIME,
        &loc,
        &online,
        &ctx.sac_addr,
        &DEPOSIT,
        &5,
        &CUTOFF,
        &CHECKIN_OPEN,
        &END,
        &policy,
        &beneficiary,
        &bond,
        &SString::from_str(env, SECRET),
    )
}

/// The guest scans the event's check-in QR and checks themselves in with
/// the event's current secret (the predecessor's CheckIn(eventID, secret)).
fn check_in_ok(ctx: &Ctx<'_>, event: &u32, attendee: &Address) {
    ctx.client
        .check_in(attendee, event, &SString::from_str(ctx.env, SECRET));
}

/// Reserve a spot (the contract pulls the deposit via nested transfer; the
/// frontend sends a single-operation transaction).
fn reserve_ok(ctx: &Ctx<'_>, guest: &Address, event: &u32) {
    ctx.client.reserve(guest, event)
}

// ---------------------------------------------------------------------------
// Creation, bond escrow, validation
// ---------------------------------------------------------------------------

#[test]
fn create_event_escrows_bond_and_validates() {
    let env = Env::default();
    let ctx = setup(&env);
    let env = ctx.env;

    let org_before = ctx.token.balance(&ctx.organizer);
    let contract_before = ctx.token.balance(&ctx.contract_id);
    let id = create_default_event(&ctx, &ctx.organizer, 10);
    assert_eq!(id, 1);
    assert_eq!(ctx.client.event_count(), 1);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before - BOND);
    assert_eq!(ctx.token.balance(&ctx.contract_id), contract_before + BOND);

    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_OPEN);
    assert_eq!(view.locked, false);
    assert_eq!(view.reserved_count, 0);
    assert_eq!(view.deposit_amount, DEPOSIT);
    assert_eq!(view.bond_amount, BOND);
    assert_eq!(view.capacity, 10);
    assert_eq!(view.organizer, ctx.organizer.clone());

    // Validation failures.
    let empty = SString::from_str(env, "");
    let name = SString::from_str(env, "X");
    let desc = SString::from_str(env, "");
    let loc = SString::from_str(env, "Lagos");
    let online = SString::from_str(env, "");
    let beneficiary: Option<Address> = None;
    let secret = SString::from_str(env, SECRET);
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &empty, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &DEPOSIT, &10, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::NameRequired))
    );
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &empty, &empty,
            &ctx.sac_addr, &DEPOSIT, &10, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::VenueOrOnlineRequired))
    );
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &0, &10, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::DepositMustBePositive))
    );
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &DEPOSIT, &0, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::CapacityInvalid))
    );
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &DEPOSIT, &10, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_BENEFICIARY, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::BeneficiaryInvalid))
    );
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &DEPOSIT, &10, &T0, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &secret,
        ),
        Err(Ok(Error::CutoffMustBeFuture))
    );
    // Short check-in secrets are rejected (min 8 chars, as in the
    // predecessor realm).
    let short_secret = SString::from_str(env, "short");
    assert_eq!(
        ctx.client.try_create_event(
            &ctx.organizer, &name, &desc, &EVENT_TIME, &loc, &online,
            &ctx.sac_addr, &DEPOSIT, &10, &CUTOFF, &CHECKIN_OPEN, &END,
            &POLICY_ATTENDEES, &beneficiary, &BOND, &short_secret,
        ),
        Err(Ok(Error::CheckinSecretInvalid))
    );
    assert_eq!(
        ctx.client.try_get_event(&99),
        Err(Ok(Error::EventNotFound))
    );

    // The event QR payload is issued in the predecessor's exact format.
    let qr = ctx.client.get_event_qr(&id);
    assert_eq!(
        qr,
        SString::from_str(env, &format!("turnup://checkin/{}/{}", id, SECRET))
    );
}

// ---------------------------------------------------------------------------
// Reservations
// ---------------------------------------------------------------------------

#[test]
fn reserve_escrows_deposit_and_enforces_rules() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 2);

    let g1_before = ctx.token.balance(&ctx.g1);
    reserve_ok(&ctx, &ctx.g1, &id);
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before - DEPOSIT);
    assert_eq!(ctx.token.balance(&ctx.contract_id), BOND + DEPOSIT);

    let view = ctx.client.get_event(&id);
    assert_eq!(view.reserved_count, 1);
    assert_eq!(view.locked, true);

    let res = ctx.client.get_reservation(&id, &ctx.g1);
    assert_eq!(res.state, RES_ACTIVE);
    assert_eq!(res.deposit_amount, DEPOSIT);

    // Duplicate rejected before capacity fills (capacity is checked first,
    // so a duplicate on a FULL event surfaces as EventFull — as in the
    // audited predecessor, where the capacity guard precedes the duplicate
    // guard).
    assert_eq!(
        ctx.client.try_reserve(&ctx.g1, &id),
        Err(Ok(Error::AlreadyReserved))
    );

    // Second guest fills capacity.
    reserve_ok(&ctx, &ctx.g2, &id);

    assert_eq!(
        ctx.client.try_reserve(&ctx.g3, &id),
        Err(Ok(Error::EventFull))
    );
    assert_eq!(
        ctx.client.try_reserve(&ctx.g1, &id),
        Err(Ok(Error::EventFull))
    );

    // Cutoff passes: no more reservations.
    set_time(ctx.env, CUTOFF + 1);
    assert_eq!(
        ctx.client.try_reserve(&ctx.g3, &id),
        Err(Ok(Error::CutoffPassed))
    );
}

// ---------------------------------------------------------------------------
// Check-in (guest-scanned event QR, organizer-managed secret)
// ---------------------------------------------------------------------------

#[test]
fn checkin_refunds_instantly_and_blocks_replay() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);
    let g1_before = ctx.token.balance(&ctx.g1);

    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);

    // Before the window: cannot activate.
    assert_eq!(
        ctx.client.try_activate_checkin(&ctx.organizer, &id),
        Err(Ok(Error::CheckinNotOpenYet))
    );
    // Not the organizer (explicit identity guard).
    assert_eq!(
        ctx.client.try_activate_checkin(&ctx.outsider, &id),
        Err(Ok(Error::OnlyOrganizer))
    );

    // A second, still-open event (created at T0, before any time travel).
    let id2 = create_default_event(&ctx, &ctx.organizer, 1);
    reserve_ok(&ctx, &ctx.g3, &id2);

    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_CHECKIN_ACTIVE);

    // Check-in is not active for a fresh (open) event.
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.g3, &id2, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::CheckinNotActive))
    );

    // A wallet without a reservation cannot check in even with the right
    // secret.
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.outsider, &id, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::NoReservation))
    );

    // Wrong secret (a stale or forged QR payload).
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.g2, &id, &SString::from_str(&env, "tu-wrong-secret-xx")),
        Err(Ok(Error::InvalidCheckinSecret))
    );

    // Legit check-in: the guest scanned the event QR and refunds instantly.
    check_in_ok(&ctx, &id, &ctx.g1);
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    let res = ctx.client.get_reservation(&id, &ctx.g1);
    assert_eq!(res.state, RES_CHECKED_IN);
    assert!(res.checkedin_at > 0);

    // Replay: already checked in (state transition blocks a second refund).
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.g1, &id, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::ReservationNotActive))
    );

    // Check-in closes at the end.
    set_time(ctx.env, END);
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.g2, &id, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::EventEnded))
    );
}

#[test]
fn rotate_secret_invalidates_qr_and_guards() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);
    reserve_ok(&ctx, &ctx.g1, &id);

    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);

    // Short replacement secrets are rejected.
    assert_eq!(
        ctx.client
            .try_rotate_checkin_secret(&ctx.organizer, &id, &SString::from_str(&env, "short")),
        Err(Ok(Error::CheckinSecretInvalid))
    );
    // Not the organizer.
    assert_eq!(
        ctx.client
            .try_rotate_checkin_secret(&ctx.outsider, &id, &SString::from_str(&env, SECRET2)),
        Err(Ok(Error::OnlyOrganizer))
    );

    // Rotation is allowed while check-in is active and updates the QR.
    ctx.client.rotate_checkin_secret(
        &ctx.organizer,
        &id,
        &SString::from_str(&env, SECRET2),
    );
    assert_eq!(
        ctx.client.get_event_qr(&id),
        SString::from_str(&env, &format!("turnup://checkin/{}/{}", id, SECRET2))
    );

    // The old (stale) QR payload no longer checks anyone in.
    assert_eq!(
        ctx.client
            .try_check_in(&ctx.g1, &id, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::InvalidCheckinSecret))
    );
    // The new payload does.
    ctx.client
        .check_in(&ctx.g1, &id, &SString::from_str(&env, SECRET2));
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, RES_CHECKED_IN);

    // Rotation is impossible on terminal events.
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g1, &id); // a participant settles
    assert_eq!(
        ctx.client
            .try_rotate_checkin_secret(&ctx.organizer, &id, &SString::from_str(&env, SECRET)),
        Err(Ok(Error::NotOrganizerOrTerminal))
    );
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

#[test]
fn transfers_offer_accept_revoke_ambiguity() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);

    // Cannot transfer to a wallet that already holds a reservation.
    assert_eq!(
        ctx.client.try_offer_transfer(&ctx.g1, &id, &ctx.g2),
        Err(Ok(Error::TransferTargetHasReservation))
    );
    // Self transfer rejected.
    assert_eq!(
        ctx.client.try_offer_transfer(&ctx.g1, &id, &ctx.g1),
        Err(Ok(Error::TransferToSelf))
    );

    // Offer to g3, then revoke.
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g3);
    assert_eq!(
        ctx.client.get_reservation(&id, &ctx.g1).offered_to,
        Some(ctx.g3.clone())
    );
    ctx.client.revoke_transfer_offer(&ctx.g1, &id);
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).offered_to, None);
    assert_eq!(
        ctx.client.try_revoke_transfer_offer(&ctx.g1, &id),
        Err(Ok(Error::NoPendingOffer))
    );

    // Fresh event: two holders offer to the same wallet -> ambiguity.
    let id2 = create_default_event(&ctx, &ctx.organizer, 5);
    reserve_ok(&ctx, &ctx.g1, &id2);
    reserve_ok(&ctx, &ctx.g2, &id2);
    ctx.client.offer_transfer(&ctx.g1, &id2, &ctx.g3);
    ctx.client.offer_transfer(&ctx.g2, &id2, &ctx.g3);
    assert_eq!(
        ctx.client.try_accept_transfer(&ctx.g3, &id2),
        Err(Ok(Error::AmbiguousOffer))
    );
    // g1 revokes -> unambiguous.
    ctx.client.revoke_transfer_offer(&ctx.g1, &id2);
    // The receiver can discover the incoming offer on-chain.
    assert_eq!(
        ctx.client.incoming_offer(&id2, &ctx.g3),
        Some(ctx.g2.clone())
    );
    assert_eq!(ctx.client.incoming_offer(&id2, &ctx.outsider), None);
    ctx.client.accept_transfer(&ctx.g3, &id2);
    // After acceptance no offer remains.
    assert_eq!(ctx.client.incoming_offer(&id2, &ctx.g3), None);

    // Ownership moved with the deposit liability (g1 revoked, so g3
    // inherited g2's reservation).
    let res = ctx.client.get_reservation(&id2, &ctx.g3);
    assert_eq!(res.state, RES_ACTIVE);
    assert_eq!(res.deposit_amount, DEPOSIT);
    // The old holder (g2, whose offer was accepted) lost all rights
    // (zero-sentinel); g1 (whose offer was revoked) still holds an active
    // reservation.
    assert_eq!(ctx.client.get_reservation(&id2, &ctx.g2).state, 0);
    assert_eq!(ctx.client.get_reservation(&id2, &ctx.g1).state, RES_ACTIVE);
    // Holder index updated for the receiver.
    assert!(ctx.client.events_by_holder(&ctx.g3).contains(&id2));

    // The receiver can check in by scanning the event QR like anyone else.
    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id2);
    check_in_ok(&ctx, &id2, &ctx.g3);
    assert_eq!(ctx.client.get_reservation(&id2, &ctx.g3).state, RES_CHECKED_IN);

    // Transfers close after the cutoff (reset the clock so id3's cutoff is
    // in the future).
    set_time(ctx.env, T0);
    let id3 = create_default_event(&ctx, &ctx.organizer, 1);
    reserve_ok(&ctx, &ctx.g2, &id3);
    set_time(ctx.env, CUTOFF + 1);
    assert_eq!(
        ctx.client.try_offer_transfer(&ctx.g2, &id3, &ctx.g3),
        Err(Ok(Error::CutoffPassed))
    );
}

// ---------------------------------------------------------------------------
// Cancel event
// ---------------------------------------------------------------------------

#[test]
fn cancel_event_refunds_all_and_splits_bond() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);
    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);

    // Not the organizer.
    assert_eq!(
        ctx.client.try_cancel_event(&ctx.outsider, &id),
        Err(Ok(Error::OnlyOrganizer))
    );

    ctx.client.cancel_event(&ctx.organizer, &id);

    // Deposits refunded; bond BOND=3 split 2/1 with the remainder to the
    // earliest holder (g1 reserved first). The organizer forfeited the bond.
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + 2);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + 1);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_CANCELLED);
    assert_eq!(view.outcome, OUTCOME_CANCELLED);

    // Terminal: no further fund movement.
    assert_eq!(
        ctx.client.try_cancel_event(&ctx.organizer, &id),
        Err(Ok(Error::AlreadyTerminal))
    );
    set_time(ctx.env, END + 1);
    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::AlreadyTerminal))
    );

    // Cancel after the end is impossible for a live event (reset the
    // clock so id2's cutoff is in the future).
    set_time(ctx.env, T0);
    let id2 = create_default_event(&ctx, &ctx.organizer, 1);
    set_time(ctx.env, END + 1);
    assert_eq!(
        ctx.client.try_cancel_event(&ctx.organizer, &id2),
        Err(Ok(Error::CancelTooLate))
    );
}

// ---------------------------------------------------------------------------
// Settlement
// ---------------------------------------------------------------------------

#[test]
fn settle_organizer_failed_refunds_and_bond_to_holders() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);
    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);

    // Too early.
    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::SettleTooEarly))
    );

    // Check-in never activated -> organizer failure. Participant-gated:
    // g1 (a holder) settles; the payout rules are unchanged by the caller.
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g1, &id);

    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + 2);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + 1);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);

    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_SETTLED);
    assert_eq!(view.outcome, OUTCOME_ORGANIZER_FAILED);

    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::AlreadyTerminal))
    );
}

#[test]
fn settle_zero_attendance_refunds_all() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    let g1_before = ctx.token.balance(&ctx.g1);
    let org_before = ctx.token.balance(&ctx.organizer);
    reserve_ok(&ctx, &ctx.g1, &id);

    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);

    // Nobody checks in.
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g1, &id); // settled by the (only) participant

    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    // Zero attendance: bond returns to the organizer.
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before + BOND);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.outcome, OUTCOME_COMPLETED);
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, RES_REFUNDED);
}

#[test]
fn settle_no_shows_distribute_by_policy_with_remainder() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);

    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);
    reserve_ok(&ctx, &ctx.g3, &id);

    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    check_in_ok(&ctx, &id, &ctx.g1);
    check_in_ok(&ctx, &id, &ctx.g2);

    // g1 and g2 were refunded at check-in already.
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before);

    // g3 no-shows: forfeits DEPOSIT=7, split among 2 attendees:
    // per=3, remainder=1 to the earliest (g1 checked in first).
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g3, &id); // settled by the no-show (still a participant)

    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + 4);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + 3);
    // The bond returns to the organizer on a completed settlement.
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before + BOND);
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g3).state, RES_FORFEITED);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.outcome, OUTCOME_COMPLETED);
}

#[test]
fn settle_policy_beneficiary_and_organizer() {
    let env = Env::default();
    let ctx = setup(&env);

    // Beneficiary policy, no bond.
    let ben: Option<Address> = Some(ctx.outsider.clone());
    let id = create_event_with(&ctx, &ctx.organizer, POLICY_BENEFICIARY, ben, 0);

    let g1_before = ctx.token.balance(&ctx.g1);
    let ben_before = ctx.token.balance(&ctx.outsider);
    reserve_ok(&ctx, &ctx.g1, &id);

    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    check_in_ok(&ctx, &id, &ctx.g1); // refunded instantly
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g1, &id); // participant settles
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    assert_eq!(ctx.token.balance(&ctx.outsider), ben_before);

    // Organizer policy: two guests; one checks in, the other no-shows. (A
    // single missing guest would be zero attendance and refund instead.)
    set_time(ctx.env, T0);
    let no_ben: Option<Address> = None;
    let id2 = create_event_with(&ctx, &ctx.organizer, POLICY_ORGANIZER, no_ben, 0);
    reserve_ok(&ctx, &ctx.g1, &id2);
    reserve_ok(&ctx, &ctx.g2, &id2);
    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id2);
    check_in_ok(&ctx, &id2, &ctx.g1);
    let org_before2 = ctx.token.balance(&ctx.organizer);
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g2, &id2); // participant settles
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before2 + DEPOSIT);
}

// ---------------------------------------------------------------------------
// Participant-gated settlement
// ---------------------------------------------------------------------------

/// Only wallets with an on-chain participation record for the event may
/// settle it. Unrelated wallets AND the organizer (without a reservation of
/// their own) are rejected with SettlementCallerIneligible and nothing
/// moves; a participant's settle runs the unchanged payout rules; a second
/// settle by another participant is terminal and distributes nothing twice.
#[test]
fn settle_is_participant_gated() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    reserve_ok(&ctx, &ctx.g1, &id);
    reserve_ok(&ctx, &ctx.g2, &id);

    set_time(ctx.env, END + 1);

    // The eligibility read mirrors the gate inside settle exactly.
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.g1));
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.g2));
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.outsider));
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.organizer));
    assert!(!ctx.client.is_settlement_eligible(&999, &ctx.g1)); // unknown event

    // Unrelated wallets and the reservation-less organizer cannot settle,
    // and no funds move on the rejected attempts.
    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);
    let contract_before = ctx.token.balance(&ctx.contract_id);
    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::SettlementCallerIneligible))
    );
    assert_eq!(
        ctx.client.try_settle(&ctx.organizer, &id),
        Err(Ok(Error::SettlementCallerIneligible))
    );
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);
    assert_eq!(ctx.token.balance(&ctx.contract_id), contract_before);

    // Any participant may settle; the caller influences nothing (g2
    // settles, yet the earliest holder g1 still receives the bond
    // remainder per the unchanged first-acquisition rule).
    ctx.client.settle(&ctx.g2, &id);
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + DEPOSIT + 2);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + DEPOSIT + 1);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);

    // Settled events are terminal for every wallet: nothing double-pays.
    assert_eq!(
        ctx.client.try_settle(&ctx.g1, &id),
        Err(Ok(Error::AlreadyTerminal))
    );
    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::AlreadyTerminal))
    );
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + DEPOSIT + 2);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + DEPOSIT + 1);
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);
}

/// A wallet that gave its spot away through an accepted transfer is still
/// a participant of record and may trigger settlement. Triggering is all
/// it can do: the transferor receives nothing (its funds left with the
/// transfer), while the current holder gets every payout the rules owe.
#[test]
fn settle_by_previous_transferor() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    // g1 reserves, then hands the spot to g2 through an accepted transfer.
    reserve_ok(&ctx, &ctx.g1, &id);
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g2);
    ctx.client.accept_transfer(&ctx.g2, &id);

    // g1 holds nothing for this event anymore, but the contract's
    // participation records (the transferred log) keep its eligibility.
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, 0);
    assert!(ctx.client.events_transferred(&ctx.g1).contains(&id));
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.g1));
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.g2));
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.g3));

    set_time(ctx.env, END + 1);
    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);

    // g1 (which transferred its spot away) settles.
    ctx.client.settle(&ctx.g1, &id);

    assert_eq!(ctx.token.balance(&ctx.g1), g1_before); // trigger only
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + DEPOSIT + BOND);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);
    assert_eq!(ctx.client.get_event(&id).outcome, OUTCOME_ORGANIZER_FAILED);
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);
}

/// The organizer may settle when - and only when - they are also an
/// eligible participant. Here they hold a reservation in their own event,
/// so they settle it and the normal completed-event payout rules run.
#[test]
fn organizer_participant_can_settle() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    // The organizer joins their own event as a guest; g1 no-shows.
    reserve_ok(&ctx, &ctx.organizer, &id);
    reserve_ok(&ctx, &ctx.g1, &id);
    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    check_in_ok(&ctx, &id, &ctx.organizer);

    // Eligibility comes from the reservation record, not organizer status.
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.organizer));
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.g1));
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.g2));

    set_time(ctx.env, END + 1);
    let org_before = ctx.token.balance(&ctx.organizer);
    let g1_before = ctx.token.balance(&ctx.g1);

    ctx.client.settle(&ctx.organizer, &id);

    // g1 no-showed: its forfeited deposit (POLICY_ATTENDEES) goes to the
    // only attendee - the organizer; the bond returns to the organizer.
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before + DEPOSIT + BOND);
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_SETTLED);
    assert_eq!(view.outcome, OUTCOME_COMPLETED);
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);
}

/// An event nobody ever reserved has no participant to settle it. The
/// organizer - the only wallet with anything at stake, their own bond -
/// may settle it and recover the bond; nobody else may. Without this
/// strictly-necessary fallback the bond would be locked forever once the
/// cancel window passed (guest funds never exist on such an event).
#[test]
fn settle_never_reserved_event_returns_bond_to_organizer() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    // No reservations at all: only the organizer is eligible (bond
    // recovery); every other wallet is rejected.
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.g1));
    assert!(!ctx.client.is_settlement_eligible(&id, &ctx.outsider));
    assert!(ctx.client.is_settlement_eligible(&id, &ctx.organizer));

    set_time(ctx.env, END + 1);
    let org_before = ctx.token.balance(&ctx.organizer);
    let contract_before = ctx.token.balance(&ctx.contract_id);

    assert_eq!(
        ctx.client.try_settle(&ctx.outsider, &id),
        Err(Ok(Error::SettlementCallerIneligible))
    );
    assert_eq!(
        ctx.client.try_settle(&ctx.g1, &id),
        Err(Ok(Error::SettlementCallerIneligible))
    );
    assert_eq!(ctx.token.balance(&ctx.contract_id), contract_before);

    ctx.client.settle(&ctx.organizer, &id);

    assert_eq!(ctx.token.balance(&ctx.organizer), org_before + BOND);
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.status, STATUS_SETTLED);
    assert_eq!(view.outcome, OUTCOME_ORGANIZER_FAILED);

    // Idempotent: the recovered bond is not paid twice.
    assert_eq!(
        ctx.client.try_settle(&ctx.organizer, &id),
        Err(Ok(Error::AlreadyTerminal))
    );
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before + BOND);
}

// ---------------------------------------------------------------------------
// Discovery reads & details update
// ---------------------------------------------------------------------------

#[test]
fn list_events_pagination_and_indexes() {
    let env = Env::default();
    let ctx = setup(&env);
    for _ in 0..3 {
        create_default_event(&ctx, &ctx.organizer, 5);
    }
    assert_eq!(ctx.client.event_count(), 3);

    let all = ctx.client.list_events(&1, &3);
    assert_eq!(all.len(), 3);
    assert_eq!(all.get(1).unwrap().id, 2);

    // Clamped to existing ids.
    let partial = ctx.client.list_events(&1, &999);
    assert_eq!(partial.len(), 3);
    let none = ctx.client.list_events(&10, &20);
    assert_eq!(none.len(), 0);

    // Organizer index.
    let owned = ctx.client.events_by_organizer(&ctx.organizer);
    assert_eq!(owned.len(), 3);
    assert!(owned.contains(&1));

    // Holder index.
    reserve_ok(&ctx, &ctx.g1, &1);
    let held = ctx.client.events_by_holder(&ctx.g1);
    assert_eq!(held.len(), 1);
    assert!(held.contains(&1));
}

// ---------------------------------------------------------------------------
// One-time event editing (update_event)
// ---------------------------------------------------------------------------

/// Valid new schedule for update_event: everything shifted by +100s.
const NEW_EVENT_TIME: u64 = EVENT_TIME + 100;
const NEW_CUTOFF: u64 = CUTOFF + 100;
const NEW_CHECKIN_OPEN: u64 = CHECKIN_OPEN + 100;
const NEW_END: u64 = END + 100;

#[test]
fn update_event_uses_one_time_allowance() {
    let env = Env::default();
    let ctx = setup(&env);
    let env = ctx.env;
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    // Allowance is initially available.
    assert_eq!(ctx.client.get_event(&id).edit_used, false);

    // Not the organizer.
    let name = SString::from_str(env, "Renamed");
    let desc = SString::from_str(env, "New description");
    let loc = SString::from_str(env, "New venue");
    let online = SString::from_str(env, "");
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.outsider, &id, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::OnlyOrganizer))
    );

    // The organizer's ONE update changes descriptive fields and all four
    // schedule timestamps at once.
    ctx.client.update_event(
        &ctx.organizer, &id, &name, &desc, &loc, &online,
        &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
    );
    let view = ctx.client.get_event(&id);
    assert_eq!(view.name, SString::from_str(env, "Renamed"));
    assert_eq!(view.description, SString::from_str(env, "New description"));
    assert_eq!(view.location, SString::from_str(env, "New venue"));
    assert_eq!(view.event_time, NEW_EVENT_TIME);
    assert_eq!(view.reservation_cutoff, NEW_CUTOFF);
    assert_eq!(view.checkin_open, NEW_CHECKIN_OPEN);
    assert_eq!(view.end_time, NEW_END);
    assert_eq!(view.edit_used, true);

    // The allowance is consumed: every further edit is rejected - even an
    // identical, valid one.
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::EditAlreadyUsed))
    );
    // Also rejected before any state change: a validation failure must not
    // consume the allowance.
    let id2 = create_default_event(&ctx, &ctx.organizer, 5);
    let empty = SString::from_str(env, "");
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id2, &empty, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::NameRequired))
    );
    assert_eq!(ctx.client.get_event(&id2).edit_used, false);
}

#[test]
fn update_event_validates_schedule() {
    let env = Env::default();
    let ctx = setup(&env);
    let env = ctx.env;
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    let name = SString::from_str(env, "Renamed");
    let desc = SString::from_str(env, "d");
    let loc = SString::from_str(env, "v");
    let online = SString::from_str(env, "");
    let upd = |et: &u64, c: &u64, co: &u64, e: &u64| {
        ctx.client.try_update_event(
            &ctx.organizer, &id, &name, &desc, &loc, &online, et, c, co, e,
        )
    };

    // No venue at all.
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id, &name, &desc,
            &SString::from_str(env, ""), &SString::from_str(env, ""),
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::VenueOrOnlineRequired))
    );
    // event_time == 0 and event_time > end_time.
    assert_eq!(upd(&0, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END), Err(Ok(Error::EventTimeInvalid)));
    assert_eq!(
        upd(&(NEW_END + 1), &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END),
        Err(Ok(Error::EventTimeInvalid))
    );
    // end_time <= checkin_open and checkin_open == 0.
    assert_eq!(
        upd(&NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_END, &NEW_END),
        Err(Ok(Error::CheckinWindowInvalid))
    );
    assert_eq!(
        upd(&NEW_EVENT_TIME, &NEW_CUTOFF, &0, &NEW_END),
        Err(Ok(Error::CheckinWindowInvalid))
    );
    // Cutoff not in the future / after check-in open. (An end time at or
    // before `now` is unreachable here by construction: the cutoff must be
    // in the future AND <= check-in_open < end_time, so a stale end time is
    // always rejected earlier as CutoffMustBeFuture - the stricter rule.)
    assert_eq!(upd(&NEW_EVENT_TIME, &T0, &NEW_CHECKIN_OPEN, &NEW_END), Err(Ok(Error::CutoffMustBeFuture)));
    assert_eq!(
        upd(&NEW_EVENT_TIME, &(NEW_CHECKIN_OPEN + 1), &NEW_CHECKIN_OPEN, &NEW_END),
        Err(Ok(Error::CutoffAfterCheckinOpen))
    );

    // None of the rejected updates consumed the allowance.
    assert_eq!(ctx.client.get_event(&id).edit_used, false);

    // A successful update is possible after the reservations exist (the
    // edit is allowed while the event is open, even with holders).
    reserve_ok(&ctx, &ctx.g1, &id);
    ctx.client.update_event(
        &ctx.organizer, &id, &name, &desc, &loc, &online,
        &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
    );
    // Existing reservations remain active and valid under the new schedule.
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, RES_ACTIVE);
}

#[test]
fn update_event_blocked_after_lifecycle_advances() {
    let env = Env::default();
    let ctx = setup(&env);
    let env = ctx.env;
    let name = SString::from_str(env, "Renamed");
    let desc = SString::from_str(env, "d");
    let loc = SString::from_str(env, "v");
    let online = SString::from_str(env, "");

    // Once check-in has begun, editing is impossible.
    let id = create_default_event(&ctx, &ctx.organizer, 5);
    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::EditRequiresOpen))
    );

    // Cancelled and settled events are terminal.
    set_time(ctx.env, T0);
    let id2 = create_default_event(&ctx, &ctx.organizer, 5);
    ctx.client.cancel_event(&ctx.organizer, &id2);
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id2, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::NotOrganizerOrTerminal))
    );

    let id3 = create_default_event(&ctx, &ctx.organizer, 5);
    set_time(ctx.env, END + 1);
    // Nobody ever reserved id3: the organizer is the only eligible settler
    // (the never-lock-funds fallback returns their own bond).
    ctx.client.settle(&ctx.organizer, &id3);
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &id3, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::NotOrganizerOrTerminal))
    );

    // Unknown event.
    assert_eq!(
        ctx.client.try_update_event(
            &ctx.organizer, &999, &name, &desc, &loc, &online,
            &NEW_EVENT_TIME, &NEW_CUTOFF, &NEW_CHECKIN_OPEN, &NEW_END,
        ),
        Err(Ok(Error::EventNotFound))
    );
}

// ---------------------------------------------------------------------------
// Spot-transfer accounting (the reported My Spots duplication defect)
// ---------------------------------------------------------------------------

/// The exact reported reproduction: A joins, transfers to B, B accepts,
/// A reserves again, then A opens My Spots. On-chain, A must hold exactly
/// ONE active spot (the new one) and the transferred spot must belong to
/// B only - no duplicated index entries, no phantom active spots.
#[test]
fn transfer_then_reserve_shows_exactly_one_active_spot_per_wallet() {
    let env = Env::default();
    let ctx = setup(&env);

    let id = create_default_event(&ctx, &ctx.organizer, 3);
    reserve_ok(&ctx, &ctx.g1, &id); // A = g1
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g2); // offer to B = g2
    ctx.client.accept_transfer(&ctx.g2, &id); // B accepts

    // After the accepted transfer the previous holder has NO active spot:
    // no reservation record and no holder-index entry for this event.
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, 0);
    let g1_ids = ctx.client.events_by_holder(&ctx.g1);
    assert_eq!(g1_ids.len(), 0);
    // ...but a transferred history entry exists (never an active spot).
    let tlog = ctx.client.events_transferred(&ctx.g1);
    assert_eq!(tlog.len(), 1);
    assert!(tlog.contains(&id));

    // B owns the reservation (exactly one current owner).
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g2).state, RES_ACTIVE);
    assert!(ctx.client.events_by_holder(&ctx.g2).contains(&id));
    assert_eq!(ctx.client.events_transferred(&ctx.g2).len(), 0);

    // A reserves another spot in the same event (allowed: A holds nothing).
    reserve_ok(&ctx, &ctx.g1, &id);

    // THE BUG (previously): A's holder index kept the stale entry, so the
    // re-reserve duplicated it and My Spots rendered TWO active spots.
    // Now: exactly one index entry per event per wallet.
    let g1_ids = ctx.client.events_by_holder(&ctx.g1);
    assert_eq!(g1_ids.len(), 1);
    assert!(g1_ids.contains(&id));
    // The reservation under that single entry is A's NEW spot, active.
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g1).state, RES_ACTIVE);
    // B still owns the other spot.
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g2).state, RES_ACTIVE);

    // Accounting reconciles: 2 reservations, 2 escrowed deposits, bond.
    let view = ctx.client.get_event(&id);
    assert_eq!(view.reserved_count, 2);
    assert_eq!(
        ctx.token.balance(&ctx.contract_id),
        2 * DEPOSIT + BOND
    );

    // The new spot remains transferable (A can offer it), and the
    // transferred spot is transferable only by B, its current owner.
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g3);
    ctx.client.revoke_transfer_offer(&ctx.g1, &id);
    ctx.client.offer_transfer(&ctx.g2, &id, &ctx.outsider);
    ctx.client.revoke_transfer_offer(&ctx.g2, &id);

    // Settlement pays every holder exactly what they are owed: deposits
    // back to both, bond split in first-acquisition order [g2, g1].
    // g1 is a participant (it transferred its first spot away, then
    // reserved a new one), so the participant gate accepts it.
    let g1_before = ctx.token.balance(&ctx.g1);
    let g2_before = ctx.token.balance(&ctx.g2);
    let org_before = ctx.token.balance(&ctx.organizer);
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.g1, &id); // participant-gated
    assert_eq!(ctx.token.balance(&ctx.g1), g1_before + DEPOSIT + 1);
    assert_eq!(ctx.token.balance(&ctx.g2), g2_before + DEPOSIT + 2);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before);
    // Nothing remains locked in the contract.
    assert_eq!(ctx.token.balance(&ctx.contract_id), 0);
}

/// An accepted transfer permanently strips the previous holder's ability to
/// use or transfer THAT reservation, while leaving them free to reserve a
/// new spot if capacity permits.
#[test]
fn accepted_transfer_strips_previous_holder_rights() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    reserve_ok(&ctx, &ctx.g1, &id);
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g2);
    ctx.client.accept_transfer(&ctx.g2, &id);

    // The previous holder cannot offer, revoke or re-accept that spot.
    assert_eq!(
        ctx.client.try_offer_transfer(&ctx.g1, &id, &ctx.g3),
        Err(Ok(Error::NoReservation))
    );
    assert_eq!(
        ctx.client.try_revoke_transfer_offer(&ctx.g1, &id),
        Err(Ok(Error::NoReservation))
    );
    assert_eq!(
        ctx.client.try_accept_transfer(&ctx.g1, &id),
        Err(Ok(Error::NoPendingOffer))
    );
    // Check-in with the old holder is impossible once check-in opens.
    set_time(ctx.env, CHECKIN_OPEN);
    ctx.client.activate_checkin(&ctx.organizer, &id);
    assert_eq!(
        ctx.client.try_check_in(&ctx.g1, &id, &SString::from_str(ctx.env, SECRET)),
        Err(Ok(Error::NoReservation))
    );
    // The current owner checks in normally and is refunded.
    check_in_ok(&ctx, &id, &ctx.g2);
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g2).state, RES_CHECKED_IN);

    // ...and the previous holder may make a NEW reservation afterwards
    // (fresh event: check-in already activated on the first one; reset the
    // clock so the new event's cutoff is in the future).
    set_time(ctx.env, T0);
    let id2 = create_default_event(&ctx, &ctx.organizer, 5);
    reserve_ok(&ctx, &ctx.g1, &id2);
    assert_eq!(ctx.client.get_reservation(&id2, &ctx.g1).state, RES_ACTIVE);
    // Still exactly one holder-index entry for the new event.
    let g1_ids = ctx.client.events_by_holder(&ctx.g1);
    assert_eq!(g1_ids.len(), 1);
    assert!(g1_ids.contains(&id2));
}

/// Transfers are never double-counted in the receiver's index either: a
/// wallet that received a transfer, transferred it away and received another
/// spot for the same event still sees exactly one entry.
#[test]
fn transfer_roundtrip_never_duplicates_holder_index() {
    let env = Env::default();
    let ctx = setup(&env);
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    reserve_ok(&ctx, &ctx.g1, &id);
    ctx.client.offer_transfer(&ctx.g1, &id, &ctx.g2);
    ctx.client.accept_transfer(&ctx.g2, &id); // g2 owns it now

    // g2 passes it on to g3; g2's entry is cleaned out.
    ctx.client.offer_transfer(&ctx.g2, &id, &ctx.g3);
    ctx.client.accept_transfer(&ctx.g3, &id);
    assert_eq!(ctx.client.events_by_holder(&ctx.g2).len(), 0);
    assert!(ctx.client.events_transferred(&ctx.g2).contains(&id));
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g3).state, RES_ACTIVE);

    // A wallet holding a reservation can neither be offered a second spot
    // for the same event, nor accept a pending offer after reserving.
    // g3's spot is offered to g2 first (g2 currently holds nothing).
    ctx.client.offer_transfer(&ctx.g3, &id, &ctx.g2);
    // ...then g2 acquires a spot by reserving - and the pending acceptance
    // must now fail: one wallet can never hold two spots for one event.
    reserve_ok(&ctx, &ctx.g2, &id);
    assert_eq!(
        ctx.client.try_accept_transfer(&ctx.g2, &id),
        Err(Ok(Error::TransferTargetHasReservation))
    );
    ctx.client.revoke_transfer_offer(&ctx.g3, &id);
    assert_eq!(ctx.client.events_by_holder(&ctx.g2).len(), 1);
    assert_eq!(ctx.client.get_reservation(&id, &ctx.g2).state, RES_ACTIVE);
    // A direct offer to a wallet that already holds a reservation is
    // rejected at offer time as well.
    assert_eq!(
        ctx.client.try_offer_transfer(&ctx.g3, &id, &ctx.g2),
        Err(Ok(Error::TransferTargetHasReservation))
    );
}
