# Settlement automation — how ended events get paid out

Soroban contracts **cannot execute themselves on a timer**: there is no
wake-on-timestamp primitive on Stellar. TurnUp therefore settles events
through three redundant layers, none of which requires trust in a central
operator, holds funds, or can change a settlement outcome.

```mermaid
flowchart LR
    E["Event end_time passes"] --> C["Contract guard:<br/>settle(caller, id)<br/>requires now >= end_time"]
    C --> P1["Frontend opportunistic card<br/>(any page viewer, one click)"]
    C --> P2["Keeper poller<br/>(optional cron, permissionless)"]
    C --> P3["Anyone with stellar-cli<br/>(permissionless by design)"]
    P1 --> S["Contract computes the outcome<br/>from on-chain state only"]
    P2 --> S
    P3 --> S
    S --> OUT["refunds / forfeits / bond split<br/>+ status = SETTLED"]
    S --> DUP["second settle -> AlreadyTerminal<br/>(idempotent, no double payout)"]
```

## Layer 1 — the permissionless contract entry point (primary)

`settle(caller, event_id)` in `contracts/turnup/src/lib.rs` may be called by
**any account** once `ledger timestamp >= end_time`. This is the root
guarantee: no organizer can hold guest deposits hostage by forgetting (or
refusing) to settle, and no automation is *required* for funds to move —
only for convenience.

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
  outcome parameters.

## Layer 2 — frontend opportunistic settlement

Any connected wallet viewing an event that has ended (but is not settled)
sees a **“Settle this event now”** card on the event page — guest and
organizer alike. The organizer's manage page offers the same action. When
someone lands on the page after the end time, settlement is one click away,
which in practice settles events without any infrastructure. The 20-second
live-polling on these pages means the card appears without a refresh, and
the chain-effect rescue pattern resolves the transaction even when the
wallet never calls back.

## Layer 3 — the optional keeper (`scripts/settlement-keeper.sh`)

A stateless poller for unattended settlement. Deployment, operation,
security and cost:

**Deployment.** Any always-on machine with `stellar-cli`:

```bash
export TURNUP_CONTRACT_ID="C…"          # the deployed TurnUp contract
export TURNUP_KEEPER_SECRET="S…"        # dedicated throwaway account
export TURNUP_NETWORK="testnet"         # or "public"
./scripts/settlement-keeper.sh              # foreground loop
# or one pass per cron tick:
*/5 * * * * cd /srv/turnup && ./scripts/settlement-keeper.sh --once
```

**Operation.** Each pass reads `event_count` and `list_events` for the newest
window of events, then submits one `settle` per event that is due. Events
settled by someone else (a guest, the frontend card, another keeper) are
simply skipped — the contract rejects the redundant call with
`AlreadyTerminal` and nothing is double-paid. Ledger timestamps, not the
keeper's clock, decide due-ness on-chain; the keeper's clock only decides
what it *tries*.

**Security.** The keeper signs nothing but its own `settle` transactions.

- It holds no custody: deposits and bonds live in the contract.
- It has no admin rights: the contract exposes no admin functions, no
  upgrade hooks and no withdrawal paths to any key.
- It cannot change outcomes: `settle` takes no outcome arguments; the
  outcome is computed by the contract from its own state.
- It cannot settle early: `SettleTooEarly` (#28) rejects any attempt before
  the end time.
- A leaked keeper key can, at worst, settle ended events (the intended
  effect) and burn its own XLM on fees. Use a dedicated, low-balance,
  throwaway account — never a user key.
- No user signing keys ever touch the keeper; the product's transactions
  are signed in the user's own wallet (Freighter).

**Cost.** Reads are free. Each settled event is one Soroban transaction
whose resource cost grows with the number of holders (refund transfers
dominate). On Testnet this is effectively free; on Pubnet budget roughly
0.01–0.1 XLM per settlement for realistic events (≤ 500 holders, the
contract's capacity cap). A 5-minute cron is a good cadence — settlement
latency is bounded by the cron interval, not by fees.

## What was verified on Testnet

`scripts/testnet-verify-fixes.sh` drives the live contract through:

- organizer **never activating check-in** → settlement by an unrelated
  wallet refunded every holder **and split the bond among them** (the
  organizer recovered nothing), contract balance back to zero;
- settlement attempted twice → `AlreadyTerminal`, balances unchanged;
- settlement submitted by an unrelated wallet (permissionless proof);
- uneven bond split with the remainder to the earliest holder, reconciled
  to the stroop.

See `README.md` for the deployment id, transaction hashes and results.
