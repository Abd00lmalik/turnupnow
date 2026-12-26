#![cfg(test)]

//! Unit tests for the TurnUp Soroban contract.
//!
//! These mirror the audited Gno.land predecessor's test coverage
//! (full lifecycle, guards, policies, remainders) plus the new
//! Stellar-specific rules: SAC-token escrow, the event check-in QR
//! (organizer-managed secret, guest-scanned — exactly as in the
//! predecessor), instant check-in refunds, secret rotation and
//! permissionless settlement.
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
const LEDGER_EXP: u32 = 1_000_000; // allowance expiration ledger (test)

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
    // Organizer approves this contract as spender for the bond.
    ctx.token.approve(organizer, &ctx.contract_id, &BOND, &LEDGER_EXP);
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
    if bond > 0 {
        ctx.token.approve(organizer, &ctx.contract_id, &bond, &LEDGER_EXP);
    }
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

/// Approve the contract as spender for the deposit, then reserve (mirrors the
/// single-transaction flow the frontend builds: approve + reserve in one tx).
fn reserve_ok(ctx: &Ctx<'_>, guest: &Address, event: &u32) {
    ctx.token.approve(guest, &ctx.contract_id, &DEPOSIT, &LEDGER_EXP);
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
    ctx.client.settle(&ctx.outsider, &id);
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

    // Check-in never activated -> organizer failure. Permissionless: the
    // outsider settles.
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.outsider, &id);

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
    ctx.client.settle(&ctx.g2, &id);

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
    ctx.client.settle(&ctx.outsider, &id);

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
    ctx.client.settle(&ctx.g2, &id);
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
    ctx.client.settle(&ctx.outsider, &id2);
    assert_eq!(ctx.token.balance(&ctx.organizer), org_before2 + DEPOSIT);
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

#[test]
fn update_details_guards() {
    let env = Env::default();
    let ctx = setup(&env);
    let env = ctx.env;
    let id = create_default_event(&ctx, &ctx.organizer, 5);

    // Not the organizer.
    let name = SString::from_str(env, "Renamed");
    let desc = SString::from_str(env, "New description");
    let loc = SString::from_str(env, "New venue");
    let online = SString::from_str(env, "");
    assert_eq!(
        ctx.client
            .try_update_details(&ctx.outsider, &id, &name, &desc, &loc, &online, &EVENT_TIME),
        Err(Ok(Error::OnlyOrganizer))
    );

    ctx.client
        .update_details(&ctx.organizer, &id, &name, &desc, &loc, &online, &EVENT_TIME);
    let view = ctx.client.get_event(&id);
    assert_eq!(view.name, SString::from_str(env, "Renamed"));
    assert_eq!(view.description, SString::from_str(env, "New description"));

    // Empty name rejected.
    let empty = SString::from_str(env, "");
    assert_eq!(
        ctx.client
            .try_update_details(&ctx.organizer, &id, &empty, &desc, &loc, &online, &EVENT_TIME),
        Err(Ok(Error::NameRequired))
    );

    // Terminal events cannot be updated.
    set_time(ctx.env, END + 1);
    ctx.client.settle(&ctx.outsider, &id);
    assert_eq!(
        ctx.client
            .try_update_details(&ctx.organizer, &id, &name, &desc, &loc, &online, &EVENT_TIME),
        Err(Ok(Error::NotOrganizerOrTerminal))
    );
}
