# Migration notes — TurnUp: Gno.land → Stellar

This document records what was carried over, what was deliberately changed,
and why, when rebuilding TurnUp natively for Stellar (Soroban). The audit
base is the Gno.land repository (`Abd00lmalik/turnup`, main @ `967dbd0`):
the `r/turnup` realm (types, events, reservations, check-in, settlement,
views), the React frontend and `handoff.md`'s complete bug history.

## What was carried over deliberately (the strongest product ideas)

| Product rule (Gno version) | Stellar version |
| --- | --- |
| Deposit-backed RSVPs; exact deposit held by the contract | Same, via SAC `transfer_from` escrow (XLM or USDC). |
| One reservation per wallet per event (including historical states) | Same (`get_reservation` existence blocks re-reserving). |
| Capacity enforced on-chain | Same (500-seat practical cap documented). |
| First reservation locks the financial configuration | Same (`locked` flag; financial fields immutable by construction). |
| Check-in refunds the deposit **instantly, in the same transaction** | Same — a core product idea, preserved exactly. |
| No-show deposits distributed by immutable policy: attendees / organizer / beneficiary, remainder to earliest, deterministic | Same, byte-for-byte rule parity. |
| Organizer bond, distributed to depositors on cancel; back to organizer on completed settlement | Same. |
| **Organizer-failure protection** (check-in never activated ⇒ all refunded + bond split) | Same. |
| **Zero-attendance protection** (activated but nobody checked in ⇒ all refunded, policy overridden) | Same. |
| Permissionless settlement after the end — nobody can hold funds hostage | Same, plus the app surfaces the button to *anyone* on the event page. |
| Free spot transfers: offer → receiver accepts, deposit liability moves, ambiguity rejected | Same, plus a new on-chain `incoming_offer` read so receivers can *discover* offers. |
| Guest-side cancel before cutoff | Added in the Stellar version (the Gno contract had no guest cancel; the spot now frees instead of being lost). |
| Event discovery: Open → Check-in live → Ended, 5 nearest + "Show more" | Same UX, rebuilt with a paginated `list_events` read. |
| Landing page is fully static (always paints, never reads the chain) | Same resilience rule. |

## What was deliberately changed, and why

### 1. Payments: ugnot → XLM + USDC via the Stellar Asset Contract

- Gno: deposits attached to the realm call in ugnot.
- Stellar: deposits are pulled through the asset's **Stellar Asset Contract**
  (`transfer_from`) with the **allowance flow** — the frontend batches
  `approve` + `reserve` into **one transaction**, so the user still signs
  once. Amounts are integer smallest-units; decimals are read from each
  token contract at runtime (`decimals()`), never hardcoded, so the app is
  asset-agnostic by construction.
- The XLM and USDC SAC addresses are **derived at runtime** from the network
  passphrase + issuer (verified live on Testnet), rather than trusted from
  constants.

### 2. Check-in: shared QR secret → per-ticket nonces (the "no secret" rule)

- Gno: one shared per-event secret embedded in a QR; guests self-check-in by
  proving knowledge of it; rotation revokes leaks. Realm state being public,
  the secret was a shared gate, not a private credential (documented as such
  in the old `docs/security.md`).
- Stellar: **there is no secret anywhere**. Each reservation gets a unique
  on-chain **nonce**; the ticket QR carries only public data
  (`turnup://ticket/<event>/<nonce>/<address>`). The organizer's console
  scans it and calls `check_in(event, attendee, nonce)`; the contract
  verifies the nonce against the reservation, refunds the deposit in the
  same transaction, and permanently marks the reservation checked-in — so
  replay and cross-event/cross-attendee ticket collisions revert. A leaked
  ticket is like a leaked paper ticket: possession is presentation, and only
  the organizer's own wallet can submit check-ins.

### 3. Transaction lifecycle: the "infinite spinner" class of bugs, redesigned away

The old app's worst production failures (all in `handoff.md`):

- *Mutation success gated on post-commit reads* — during RPC degradation the
  app polled a dead read path for ~3 minutes and reported **failure for
  transactions that had committed**, or stayed on "Creating on-chain…"
  forever.
- *Silent mobile wallet callbacks* — the wallet never resolved, but the tx
  landed; users resubmitted and produced real duplicate events (41/42).
- Mitigations (chain watchdogs, snapshot-diff discovery, created-unlisted
  screens) were **surface patches over the real flaw**: the outcome was
  inferred from *reads*, not from the transaction itself.

Stellar redesign:

- `sendTransaction` returns the **hash immediately** — the hash is the
  source of truth, captured and shown (with explorer link) the moment the
  wallet accepts, then polled (`getTransaction`) to a **definitive** status.
- Success **never** gates on follow-up reads; after confirmation the query
  cache is invalidated and the UI refreshes itself.
- Every action runs one explicit state machine
  (`building → preparing → awaiting approval → submitting → confirming →
  success/reverted/error`) with no terminal state that can spin, and an
  honest "still confirming" outcome (with the hash) if the poll deadline is
  hit — never a fake failure, never a resubmission (exactly one tx per
  intent; duplicate-creation is structurally impossible because the button
  is single-flight).
- If the app is closed mid-flight, the last hash is persisted and re-polled
  on next launch, so no outcome is ever lost.
- Contract rejections are **mapped to human messages before the wallet even
  opens** (simulation happens in `prepareTransaction`), so guests learn "the
  event is full" from the chain, not from a lost approval.

### 4. Frontend: rebuilt, not ported

- New stack: React 18 + Vite + TypeScript strict + TanStack Query v5 +
  `@stellar/stellar-sdk` v17 + `@creit.tech/stellar-wallets-kit` +
  `@stellar/freighter-api` + `qrcode`/`jsqr`. Zero Gno/Adena/gno-js-client
  code remains; the read-layer discipline from the old `views.ts`
  (display-safe snapshots, live refresh windows, keep-data-on-error) was
  reimplemented natively.
- Wallet layer is real-only: extension detection, permission flow, network
  validation, explicit approval, honest locked/not-installed/rejected/wrong-
  network states, real public key display. No mocks, no demo balances.
- Discovery keeps the old product's grouping rule and adds a paginated,
  batched read (`list_events(1..100)`) so the feed is a handful of RPC
  round-trips regardless of event count.

### 5. Contract platform properties

- Soroban execution is atomic and sequential per ledger entry: capacity
  checks and escrow cannot race; there is no reentrancy surface; failures
  revert everything. The old platform's "no state mutation before all
  checks pass" discipline was kept anyway (checks-effects-interactions).
- i128 checked math for aggregate accounting; deterministic `Vec` ordering
  for every split and its remainder.
- No admin keys, no upgrade authority, no privileged functions at all in
  the contract.
- Storage uses per-entry keys (one ledger entry per event/reservation/index)
  with explicit TTL extension on writes, instead of the realm's single big
  state tree.

## Known Gno bugs explicitly not ported

| Old bug | Status in the Stellar version |
| --- | --- |
| Infinite loading after on-chain success | Structurally redesigned (hash-as-truth pipeline). |
| Duplicate event creation on resubmission | Single-flight actions; one tx per intent. |
| Reads lying about emptiness during outages | Error states keep prior data and self-heal via a 20s live refresh; discovery is honest about failures. |
| Page blanking exactly at event start | Status is derived on-chain (`CheckInActive`), never from frontend clocks. |
| Shared QR secret revocation complexity | No secrets exist; nothing to revoke. |
| Wallet allow/connect edge cases | Explicit states for every failure mode; permission flow surfaced in-app. |

## Verification parity

The Gno version's filetests (deposit/check-in/refund, no-show settlement,
QR isolation) map 1:1 onto `contracts/turnup/src/test.rs` (12 suites) and
the live Testnet smoke run (`scripts/testnet-smoke.sh`, 15/15), which
additionally exercises the two-token allowance flow, nonce replay
protection and permissionless settlement against the real network.
