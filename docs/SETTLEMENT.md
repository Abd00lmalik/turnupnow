# Settlement — how ended events get paid out

Soroban contracts **cannot execute themselves on a timer**: there is no
wake-on-timestamp primitive on Stellar. TurnUp settles ended events
through **participant-triggered settlement**: once an event has ended and
is eligible, any wallet that actually reserved a spot for that event may
call `settle`. Nobody else can, nobody has to run any infrastructure, and
no caller can influence a single stroop of the outcome.

```mermaid
flowchart LR
    E["Event end_time passes"] --> C["Contract guard:<br/>settle(caller, id)<br/>requires now >= end_time"]
    C --> G{"Participant gate:<br/>is the caller in the contract's<br/>participation records?"}
    G -->|no| X["SettlementCallerIneligible (#39)<br/>nothing moves"]
    G -->|yes| P1["Frontend settlement card<br/>(the participant's event page)"]
    G -->|yes| P2["Any participant with stellar-cli"]
    P1 --> S["Contract computes the outcome<br/>from on-chain state only"]
    P2 --> S
    S --> OUT["refunds / forfeits / bond split<br/>+ status = SETTLED"]
    S --> DUP["second settle -> AlreadyTerminal<br/>(idempotent, no double payout)"]
```

## Layer 1 — the participant-gated contract entry point (primary)

`settle(caller, event_id)` in `contracts/turnup/src/lib.rs` may be called
once `ledger timestamp >= end_time` by an **eligible participant** only.
Eligibility is decided exclusively by the contract's authoritative records
for THAT event — never by anything the caller supplies:

- any wallet that holds or held a reservation for the event (active,
  checked-in, refunded or forfeited — every state keeps the record),
- any wallet that once held a spot and transferred it away (the
  `events_transferred` history log),
- and, as the single strictly-necessary exception, the organizer of an
  event **nobody ever reserved** (see below).

This is the root guarantee in both directions:

- **No organizer can hold guest deposits hostage** — every participant can
  settle, so settlement never depends on the organizer remembering (or
  bothering) to act.
- **No unrelated wallet can trigger settlement** — a third party with no
  stake in the event gets `SettlementCallerIneligible` (#39) and moves
  nothing.

The organizer fallback exists for one corner: an event with zero
reservations has no participant to settle it, and its only funds are the
organizer's own bond — without the fallback that bond would be locked
forever once the cancel window passed (`locked == false` is exactly "no
reservation was ever made"). On such an event no guest funds exist, and
the only possible payout is the organizer's own bond going back to the
organizer — the identical outcome `cancel_event` would have produced.

Idempotency and determinism:

- A second settlement is rejected with `AlreadyTerminal` (#27) — money can
  never be distributed twice.
- The outcome is computed **only from authoritative on-chain state**:
  - status still `OPEN` at the end → `ORGANIZER_FAILED`: every active
    reservation is refunded **and the organizer bond is split among the
    holders** (remainder to the earliest, deterministic);
  - check-in was activated but nobody attended → `COMPLETED` with the
    zero-attendance override: all deposits refunded, bond back to the
    organizer;
  - otherwise → no-show deposits are forfeited and distributed per the
    immutable policy (attendees/organizer/beneficiary), bond back to the
    organizer.
- The caller has **zero influence** on any of this: `settle` takes no
    outcome parameters, and which participant happens to call it changes
    nothing (the earliest-acquisition bond rule, the attendees list and
    the policy are all read from contract state).

The companion read `is_settlement_eligible(event_id, wallet)` returns
exactly what the gate inside `settle` checks, so the frontend never
offers a settlement the contract would reject.

## Layer 2 — the frontend settlement card

The event page shows the **"Settle this event now"** card to a connected
wallet only when `is_settlement_eligible` is true for that wallet and the
event has ended without being settled — so the card appears precisely for
the wallets that can act (a current holder, a checked-in guest, a past
transferor, or the organizer of a never-reserved event). The organizer's
manage page offers the same action when the contract's records make them
eligible, and explains the participant rule otherwise. The 20-second
live-polling on these pages means the card appears without a refresh, and
the chain-effect rescue pattern resolves the transaction even when the
wallet never calls back.

There is no keeper, cron job or other external service involved in
settlement, and none is needed: every participant of an ended event is a
potential settler, the card is one click away for exactly those wallets,
and the contract stays the only authority.

## Security model

- **No custody**: deposits and bonds live in the contract; the frontend
  and any caller only submit transactions.
- **No admin rights**: the contract exposes no admin functions, no
  upgrade hooks and no withdrawal paths to any key.
- **No outcome influence**: `settle` takes no outcome arguments; the
  outcome is computed by the contract from its own state, and the caller
  cannot redirect a single stroop by choosing to settle (or not).
- **No third-party griefing**: unrelated wallets cannot settle (error
  #39), and even for eligible participants a second settlement is
  impossible (#27).
- **No early settlement**: `SettleTooEarly` (#28) rejects any attempt
  before the end time.
- **No fund lockage**: the participant set for any event with guest funds
  is non-empty by construction (guest funds come from reservations), and
  the organizer fallback covers the zero-reservation corner.

## Cost

Reads are free. Each settled event is one Soroban transaction whose
resource cost grows with the number of holders (refund transfers
dominate); the caller (a participant, or the organizer of an empty event)
pays its own fee. On Testnet this is effectively free; on Pubnet budget
roughly 0.01–0.1 XLM per settlement for realistic events (≤ 500 holders,
the contract's capacity cap).

## What is verified on Testnet

`scripts/testnet-verify-fixes.sh` drives the live contract through:

- organizer **never activating check-in** → settlement by a participant
  refunded every holder **and split the bond among them** (the organizer
  recovered nothing), contract balance back to zero;
- settlement attempted twice (by participants) → `AlreadyTerminal`,
  balances unchanged;
- an **unrelated wallet's** settlement attempt rejected by the live
  contract with `SettlementCallerIneligible` (#39; the failing invoke
  executes the real contract in simulation and moves nothing) while a
  participant's succeeds;
- the `is_settlement_eligible` read returning the participant gate
  exactly (true for a reservation holder, false for an outsider);
- uneven bond split with the remainder to the earliest holder,
  reconciled to the stroop.

See `README.md` for the deployment id, transaction hashes and results.
