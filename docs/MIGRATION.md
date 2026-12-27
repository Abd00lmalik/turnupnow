# Migration notes — TurnUp: Gno.land → Stellar

This document records what was carried over, what was deliberately changed,
and why, when rebuilding TurnUp natively for Stellar (Soroban). The audit
base is the Gno.land repository (`Abd00lmalik/turnup`, main @ `967dbd0`):
the `r/turnup` realm (types, events, reservations, check-in, settlement,
views), the React frontend and `handoff.md`'s complete bug history.

## What was carried over deliberately (the strongest product ideas)

| Product rule (Gno version) | Stellar version |
| --- | --- |
| Deposit-backed RSVPs; exact deposit held by the contract | Same, via a nested SAC `transfer` escrow (XLM or USDC) inside the same single operation. |
| One reservation per wallet per event (including historical states) | Same (`get_reservation` existence blocks re-reserving). |
| Capacity enforced on-chain | Same (500-seat practical cap documented). |
| First reservation locks the financial configuration | Same (`locked` flag; financial fields immutable by construction). |
| Check-in refunds the deposit **instantly, in the same transaction** | Same — a core product idea, preserved exactly. |
| No-show deposits distributed by immutable policy: attendees / organizer / beneficiary, remainder to earliest, deterministic | Same, byte-for-byte rule parity. |
| Organizer bond, distributed to depositors on cancel; back to organizer on completed settlement | Same. |
| **Organizer-failure protection** (check-in never activated ⇒ all refunded + bond split) | Same. |
| **Zero-attendance protection** (activated but nobody checked in ⇒ all refunded, policy overridden) | Same. |
| Participant-triggered settlement after the end — nobody can hold funds hostage, and only a wallet that actually reserved a spot can trigger it | Same rule, plus the app surfaces the settlement card to exactly the wallets the contract's participant gate accepts (`is_settlement_eligible`). |
| Free spot transfers: offer → receiver accepts, deposit liability moves, ambiguity rejected | Same, plus a new on-chain `incoming_offer` read so receivers can *discover* offers. |
| Event check-in QR (one shared code per event, organizer-managed secret, guests scan it at the venue) | Same, exactly: `create_event` takes the secret, `get_event_qr` issues `turnup://checkin/<id>/<secret>`, `check_in(event, secret)` verifies it on-chain, and `rotate_checkin_secret` revokes stale QRs. |
| Event discovery: Open → Check-in live → Ended, 5 nearest + "Show more" | Same UX, rebuilt with a paginated `list_events` read. |
| Landing page is fully static (always paints, never reads the chain) | Same resilience rule. |

## What was deliberately changed, and why

### 0. The frontend: copied bit-for-bit, only the chain layer swapped

Per the owner's direction ("copy the original frontend, this is a migration,
not a rebranding"), the React frontend in `web/src` is the ORIGINAL TurnUp
frontend copied directly from the Gno.land repository — every page, route,
component, style token, Tailwind class, logo asset, animation, empty/loading
state and user journey, verified pixel-for-pixel against the original build
(98.6% exact pixels on the 1440px hero, 91.6% exact across the full page,
with the only differences being the chain-word strings). Only the blockchain
layer was swapped underneath it:

| Original module (Gno) | Stellar replacement (same exported shapes) |
| --- | --- |
| `lib/gno/constants.ts` | `lib/stellar/constants.ts` (same EventStatus/Outcome/ReservationState/Policy values; unit constants per asset) |
| `lib/gno/views.ts` | `lib/stellar/views.ts` — same function signatures (`fetchEventsLive`, `fetchRecentEventsLive`, `fetchEventLive`, `fetchOrganizerEventIdsLive`, `fetchReservationLive`, `fetchMyReservationsLive`, `fetchIncomingOfferLive`, `fetchEventQRLive`) backed by Soroban reads |
| `lib/gno/tx.ts` (`submitRealmTx` + per-action builders + `generateCheckInSecret`) | `lib/stellar/tx.ts` (`submitContractTx` + the same builders + the same secret generator; build → prepare → Freighter sign → send → poll-to-hash) |
| `lib/gno/qr.ts` | `lib/stellar/qr.ts` — identical `turnup://checkin/<id>/<secret>` codec |
| `lib/wallet/adena.ts` | `lib/wallet/freighter.ts` — same adapter contract (installed/detect/connect/pollAccount/session errors/silent-error) |
| `lib/config.ts` (RPC, chain, realm path) | `lib/config.ts` (Soroban RPC, network passphrase, contract id, USDC issuer; Geoapify unchanged) |
| Amounts in ugnot (`depositUgnot`) | Amounts in the event asset's smallest unit (`depositStroops` + `depositAsset`), formatted per asset |
| `g1…` addresses | `G…` Stellar strkeys (`looksLikeAddress` updated) |

Hooks (`useEvents`, `useMutations` incl. the chain-effect rescue and the
created-event discovery watchdog), pages and components are the original
files; only their chain-layer imports and the chain-word display strings
(Adena→Freighter, Gno.land→Stellar, GNOT→the event's asset) changed. The
explicitly opt-in, clearly labeled Preview mode was carried over unchanged.

### 1. Payments: ugnot → XLM + USDC via the Stellar Asset Contract

- Gno: deposits attached to the realm call in ugnot.
- Stellar: deposits are pulled through the asset's **Stellar Asset Contract**
  via a **nested `transfer`** inside the same invocation — the SAC's internal
  `require_auth` rides the user's single signature, so every wallet action
  stays **one operation, one approval**. (The public Soroban RPC simulates
  one operation per transaction, and Soroban's root-authorization rule
  forbids contracts from granting allowances on a user's behalf, so the
  allowance flow is deliberately not used.) Amounts are integer
  smallest-units; decimals are read from each token contract at runtime
  (`decimals()`), never hardcoded, so the app is asset-agnostic by
  construction.
- The XLM and USDC SAC addresses are **derived at runtime** from the network
  passphrase + issuer (verified live on Testnet), rather than trusted from
  constants.

### 2. Check-in: the original shared-QR model, kept deliberately

- Gno: one shared per-event secret embedded in a QR; guests self-check-in by
  proving knowledge of it; rotation revokes leaks. Realm state being public,
  the secret was a shared gate, not a private credential (documented as such
  in the old `docs/security.md`).
- Stellar: **the same model, unchanged** (the owner explicitly directed that
  the original journey be preserved). `create_event` takes the organizer's
  8-64-char secret, the public `get_event_qr` view issues
  `turnup://checkin/<eventID>/<secret>` (the predecessor's exact format),
  the guest scans the QR at the venue and calls
  `check_in(event, secret)` — which verifies the secret on-chain, refunds
  the deposit in the same transaction, and permanently marks the reservation
  checked-in, so replays revert. `rotate_checkin_secret` (organizer-only,
  while the event is live) revokes printed or leaked QR codes — verified
  live on Testnet: a pre-rotation payload reverts with error #24. Check-in
  additionally requires holding an ACTIVE reservation, so the secret alone
  moves no money.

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
| Shared QR secret revocation complexity | Rotation is one organizer call; stale QRs revert with a mapped on-chain error (#24). |
| Wallet allow/connect edge cases | Explicit states for every failure mode; permission flow surfaced in-app. |

## Verification parity

The Gno version's filetests (deposit/check-in/refund, no-show settlement,
QR isolation) map 1:1 onto `contracts/turnup/src/test.rs` (12 suites) and
the live Testnet smoke run (`scripts/testnet-smoke.sh`, 19/19, single-
operation transactions throughout), which additionally exercises the
two-token nested-transfer pull, the event-QR check-in model (secret issue
→ scan → verify → rotate → stale-QR rejection) and participant-triggered settlement
against the real network. The frontend carries its own vitest suites (20
files / 169 tests) migrated with it.
