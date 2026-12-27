# TurnUp — deposit-backed event reservations on Stellar

> Guests stake **XLM or USDC**, show up, and get their deposit back the moment they check in. No-shows fund the event. Everything is enforced by a Soroban smart contract on Stellar — never by this website.

**Tags:** `stellar` · `soroban` · `rust` · `react` · `typescript` · `web3` · `events` · `rsvp` · `xlm` · `usdc` · `freighter` · `blockchain` · `hackathon` · `smart-contracts` · `stellar-hacks`

[![Stellar Testnet](https://img.shields.io/badge/network-Stellar%20Testnet-7c8cf8)](https://stellar.expert/explorer/testnet)
[![Contract](https://img.shields.io/badge/contract-verified%20on--chain-34d399)](https://stellar.expert/explorer/testnet/contract/CCBD2ISWC2IDFD33RX43DDRVGSBXP2YBYUONDMTY674ED352MELAQEGC)
[![License: MIT](https://img.shields.io/badge/license-MIT-8fa0bf)](LICENSE)
[![CI](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml/badge.svg)](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml)

---

## What is TurnUp?

TurnUp is an **event reservation platform built on Stellar** that uses refundable on-chain deposits to encourage attendance and provide transparent no-show handling.

- **Organizers create events** — deposit amount, capacity, schedule and a no-show policy, all locked at creation.
- **Attendees reserve spots by locking a refundable deposit** — real XLM or USDC, escrowed by the Soroban smart contract in a single wallet approval.
- **Attendees get their deposit back when they check in** — the refund executes in the same transaction as the check-in.
- **Check-in is validated by the event's QR system** — one shared event QR at the venue, whose secret the contract verifies on-chain.
- **No-shows are handled according to the event's configured policy** — forfeited deposits go to the attendees, the organizer or a beneficiary, exactly as chosen at creation.

The money and the rules both live on-chain: the website is only a window. The contract has no admin keys, no upgrade path and no custody of anything beyond the escrow it must enforce.

**Honest positioning:** TurnUp is **not yet a conventional ticket-selling platform**. Today it takes *refundable reservation deposits*, not ticket payments — there are no paid ticket tiers, discount codes or waitlists in the shipped product. Ticketing is the first milestone of the [product roadmap](#roadmap).

## The problem

Event RSVPs are cheap to break. "Free" tickets have a **no-show rate of 30–50%**: hosts overbook, venues pay for empty seats, and the people who *did* intend to come often can't get in. Meanwhile every centralized RSVP platform keeps both the money and the authority — it decides who gets refunds, holds the deposits, and can disappear with both.

TurnUp is the radical-but-simple fix, rebuilt natively for **Stellar** with real money rails:

1. **A reservation costs a deposit** — real XLM or USDC, escrowed by a smart contract.
2. **Showing up is instantly rewarded** — checking in refunds the deposit *in the same transaction*.
3. **Not showing up has a price** — the no-show's deposit goes to the attendees, the organizer, or a beneficiary, exactly as chosen at event creation.
4. **Nobody can hold the money hostage** — settlement is triggered by any wallet that reserved a spot for the event, and every protection (capacity, one-ticket-per-wallet, organizer failure, zero attendance, refunds) lives on-chain, not in the UI.

## How it works

The actual user journey, end to end:

1. **An organizer creates an event.** They pick the deposit (XLM or USDC), capacity, schedule, and the no-show policy — and lock an organizer **bond** as their own skin in the game.
2. **An attendee reserves a spot and locks the required deposit.** One wallet approval: the contract escrows the deposit in a single signed operation. No allowance, no approve step.
3. **The attendee attends the event.**
4. **The event QR system validates their check-in.** The organizer displays the event's QR at the venue; the guest scans it (or pastes its payload) and the contract verifies the event's secret on-chain.
5. **The deposit is returned according to the smart contract's rules.** The refund happens *in the same transaction* as the check-in — no claims, no forms, no waiting. Replays are impossible.
6. **No-shows are handled according to the event's configured policy.** After the event ends, settlement — triggerable by any participant — pays out forfeited deposits and returns the bond.

### At a glance

| Step | Guest | Organizer |
| --- | --- | --- |
| Create | — | Pick deposit (XLM/USDC), capacity, schedule, no-show policy; lock an organizer **bond**. |
| Reserve | One wallet approval: the contract escrows the deposit in a **single signed operation**. | Watch spots fill on-chain. |
| Transfer | Offer a spot to any wallet; the receiver accepts and inherits the ticket. | — |
| Check-in | Scan the event's check-in QR at the venue — your deposit refunds **instantly**, replays are impossible. | Display the event QR; rotate the code any time. |
| Settle | Get outcome receipts. | Bond returns; no-show deposits pay out per policy. **Any participant** can call settlement after the event ends. |

### No-show policies (immutable, chosen at creation)

- **Split among attendees** — forfeited deposits are divided between everyone who checked in (remainder to the earliest, deterministic).
- **To the organizer** — the host earns the no-show stakes.
- **To a beneficiary** — route forfeits to any Stellar address (a venue, a charity, a pool).

### Protections that live in the contract

- **Organizer bond** — locked at creation, split among depositors if the organizer cancels or never activates check-in.
- **Organizer-failure protection** — no check-in activation by end time ⇒ every deposit refunded + bond split among holders.
- **Zero-attendance protection** — check-in activated but nobody scanned ⇒ all deposits refunded, policy overridden.
- **Instant check-in refund, anti-replay** — a reservation can be checked in exactly once; a stale or forged QR reverts.
- **Event check-in QR** — the organizer sets a high-entropy check-in secret at creation and may rotate it while the event is live; the contract's public `get_event_qr` view issues `turnup://checkin/<eventID>/<secret>`, guests scan it at the venue, and `check_in` verifies the secret on-chain.

## Current features

Only functionality that exists and works in this repository is listed here — and everything below is covered by the test suites in [Testing](#testing).

- **On-chain event creation and reservations** — `create_event` / `reserve` with capacity, one-per-wallet and cutoff enforced on-chain; deposits and bonds pulled via a nested SAC `transfer` inside the same invocation.
- **Refundable deposits in XLM and USDC** — both supported Stellar assets, decimals read live from each token contract; nothing hardcoded.
- **QR-based event check-in** — shared event QR issued by `get_event_qr`, on-chain secret verification, instant same-transaction refund, replay rejection, and organizer rotation of the secret (`rotate_checkin_secret`).
- **Universal scanner validation** — every scanned code is checked against the chain before submission (event state, reservation ownership including transferred spots, check-in window, secret freshness), each outcome with its own copy; only an all-green verdict reaches "Check in now".
- **Spot transfers with authoritative ownership** — offer / accept / revoke; an accepted transfer moves the reservation to the receiver irrevocably and removes the previous holder's active-spot entry atomically.
- **One-time event editing** — the organizer has exactly one `update_event` (name, description, location and all four schedule timestamps) while the event is open; financial fields are immutable forever. A second attempt reverts with `EditAlreadyUsed` (#37).
- **Participant-triggered settlement** — once the event has ended, any wallet with a reservation record or accepted-transfer history may call `settle`; no keeper, cron or external service. Idempotent, caller cannot influence payouts.
- **No-show handling and organizer protections** — the three policies above plus bond distribution, organizer-failure and zero-attendance paths, all deterministic.
- **Wallet layer** — Freighter via the official `@stellar/freighter-api` client: extension detection, explicit access request, live network validation, honest states for *not installed / rejected / no account / wrong network*, and a Fund-with-Friendbot helper on Testnet.
- **Attendee and organizer experiences** — Home, Explore, My Spots, Dashboard, Create, Event detail, Manage, Scan and Profile pages, plus a living design system page.

## Roadmap

TurnUp starts from the reservation model above and grows into a more complete event management and ticketing platform. The full illustrated journey lives on the **[product roadmap page](https://turnupnow.vercel.app/roadmap)** (or run the app locally and open `/roadmap`). Summary of the milestones and their current statuses:

| Milestone | What it adds | Status |
| --- | --- | --- |
| **The foundation** | On-chain creation & reservations, refundable XLM/USDC deposits, QR check-in, no-show handling and settlement, attendee + organizer apps | **Available** — live on Stellar Testnet |
| **1 · Ticketing arrives** | Free and paid tickets, categories (Early Bird / Regular / VIP), quantity limits, sales windows, purchase records — deposits stay separate from payments | Planned |
| **2 · Better event management** | Discount codes, waitlists, checkout questions, attendee management, analytics, delegated check-in staff, organizer profiles | Planned |
| **3 · Discovery and community** | Better discovery and categories, organizer following, coming-soon events, notifications, shareable assets, participation badges | Future vision |
| **4 · A richer event economy** | Group reservations, split payments, promoter commissions, multi-day passes, add-ons, loyalty rewards, community incentives | Future vision |
| **5 · Stellar Mainnet** | Security review and independent audit, full testing of deposits/refunds/ticket payments/settlement, mainnet contract deployment, production configuration, monitoring — launch | Planned |

No dates or delivery commitments are attached to any milestone; statuses change only when the code changes.

## Architecture

```mermaid
flowchart LR
    subgraph Browser["User's browser (React + Vite + TypeScript)"]
        UI["TurnUp app<br/>Home · Explore · My Spots · Dashboard · Create<br/>Event · Manage · Scan · Profile"]
        TX["Transaction lifecycle engine<br/>(build → prepare → wallet → send → poll → confirm)"]
        WAL["Wallet layer<br/>Freighter (official client)"]
        UI --> TX --> WAL
    end
    subgraph Stellar["Stellar network (Testnet)"]
        RPC["Soroban RPC<br/>simulate · prepare · send · getTransaction"]
        H["Horizon<br/>account existence"]
        S["TurnUp contract<br/>(Soroban, Rust)"]
        XLM["XLM Stellar Asset Contract"]
        USDC["USDC SAC<br/>(Circle issuer)"]
    end
    WAL -->|sign| RPC
    TX <-->|reads / submissions| RPC
    TX <--> H
    RPC --> S
    S <-->|transfer_from / transfer / balance / decimals| XLM
    S <-->|transfer_from / transfer / balance / decimals| USDC
```

### Event lifecycle (all states enforced on-chain)

```mermaid
stateDiagram-v2
    [*] --> Open: create_event<br/>(organizer bond escrowed)
    Open --> CheckInActive: activate_checkin<br/>(organizer, in window)
    Open --> Cancelled: cancel_event<br/>(refunds + bond split)
    CheckInActive --> Cancelled: cancel_event<br/>(refunds + bond split)
    Open --> Settled: settle — organizer failure<br/>(all refunded + bond split)
    CheckInActive --> Settled: settle — zero attendance<br/>(all refunded, bond back)
    CheckInActive --> Settled: settle — completed<br/>(no-shows pay per policy)
    Open --> Settled: settle (participant-gated)
    Cancelled --> [*]
    Settled --> [*]
```

### One reservation, end to end

```mermaid
sequenceDiagram
    autonumber
    participant G as Guest (wallet)
    participant C as TurnUp contract
    participant T as XLM/USDC SAC
    participant O as Organizer (wallet)

    Note over G,C: Reserve — ONE transaction, ONE operation, ONE approval
    G->>C: reserve(event)
    C->>T: transfer(guest → contract, deposit)  [nested, covered by the same signature]
    C-->>G: reservation ACTIVE

    Note over G,T: Check-in — the guest scans the event QR
    G->>C: check_in(event, secret)
    C->>T: transfer(contract → guest, deposit)
    Note over C: reservation marked CHECKED_IN — replays revert
    Note over O,C: rotate_checkin_secret revokes printed/stale QR codes

    Note over G,T: Settlement — participant-triggered after the end
    G->>C: settle(event)
    C->>T: no-show deposits → attendees / organizer / beneficiary
    C->>T: organizer bond returned
```

### The transaction pipeline (why there are no infinite spinners)

A classic failure mode of wallet apps is "transaction succeeded on-chain, but the UI spun forever." TurnUp's pipeline is designed so that failure mode cannot exist:

```mermaid
stateDiagram-v2
    [*] --> Building: load real account
    Building --> Preparing: simulate + attach fees/auth
    Preparing --> Error: contract says no<br/>(mapped human message,<br/>wallet never opens)
    Preparing --> AwaitingApproval: ask the wallet
    AwaitingApproval --> Error: user declined
    AwaitingApproval --> Submitting: signed
    Submitting --> Confirming: HASH captured<br/>(explorer link shown)
    Confirming --> Success: getTransaction = SUCCESS<br/>→ cache invalidated → UI refreshes
    Confirming --> Reverted: on-chain failure<br/>(reason surfaced)
    Confirming --> StillConfirming: poll deadline hit —<br/>honest outcome + hash, no fake failure
    Success --> [*]
    Reverted --> [*]
    Error --> [*]
```

## The Soroban contract

`contracts/turnup/` — a single Rust contract (soroban-sdk 26), no admin keys, no upgrade authority, no custody tricks.

| Function | Who | What |
| --- | --- | --- |
| `create_event` | organizer | Validate schedule (`now < cutoff ≤ check-in open < end`), capacity 1–500, positive deposit, valid policy; escrow the bond via a nested SAC `transfer`. |
| `reserve` | guest | One-per-wallet, capacity, cutoff enforced on-chain; pulls the deposit in the same transaction. |
| `offer_transfer` / `revoke_transfer_offer` / `accept_transfer` | holder / receiver | Free spot transfer; deposit liability and ticket nonce move with it; ambiguity (two offers to one wallet) is rejected. |
| `activate_checkin` | organizer (identity checked) | Opens the check-in window. |
| `check_in` | guest | The guest scanned the event QR: verifies status/window/**secret**/reservation state, then refunds the deposit in the same transaction; replays revert. |
| `cancel_event` | organizer | Refunds every active reservation; bond split among them (remainder to earliest). |
| `settle` | **event participants** | Participant-gated after end time: any wallet with a reservation record or accepted-transfer history for the event (the organizer only for a never-reserved event — bond recovery). Organizer-failure, zero-attendance and no-show paths unchanged; callers cannot influence payouts. |
| `rotate_checkin_secret` | organizer | Revokes printed/leaked QR codes while the event is live. |
| `update_event` | organizer | **ONE-TIME** edit: name, description, location and all four schedule timestamps in a single operation, only while the event is open; financial fields are immutable forever. A second attempt reverts with `EditAlreadyUsed` (#37). |
| Reads: `get_event`, `list_events`, `get_reservation`, `events_by_organizer`, `events_by_holder`, `events_transferred`, `incoming_offer`, `is_settlement_eligible`, `event_count`, `get_event_qr` | anyone | Display-safe views; `get_event_qr` issues the check-in payload `turnup://checkin/<id>/<secret>` (the QR is displayed at the venue and its secret is verified at check-in). |

**Security posture:** every state change requires `require_auth()` plus explicit identity checks where semantically required; Soroban execution is atomic and sequential per ledger entry so capacity/escrow cannot race; there is no reentrancy surface (synchronous, revert-on-fail calls); accounting uses checked i128 math and deterministic `Vec` ordering for splits; historical reservations permanently block re-reserving; TTLs are extended on every write.

**Tests:** 21 unit/integration suites in `contracts/turnup/src/test.rs` — full lifecycle, every guard, all three policies with remainder math, bond distribution, the exact transfer-then-re-reserve reproduction (one active spot per wallet, transfer history log), accepted-transfer rights stripping, one-time editing (allowance, validation, lifecycle), wrong-secret and rotation rejection, replay rejection, participant-gated settlement (non-participants and the reservation-less organizer rejected with #39, settlement by a previous transferor, settlement by an organizer who is also a participant, bond recovery for a never-reserved event, `is_settlement_eligible` mirroring the gate), idempotent double-settle with exact balance reconciliation, read pagination, and the QR payload format.

```bash
cd contracts/turnup && cargo test          # 21 passed
cargo build --target wasm32v1-none --release
```

## Assets: real XLM and real USDC

- **XLM** — native asset via its Stellar Asset Contract; the SAC address is **derived at runtime** from the network passphrase (verified live: `symbol() = native`, `decimals() = 7`).
- **USDC** — Circle's official native USDC (`GBBD47IF…FLA5` on Testnet, `GA5ZSEJY…` on Mainnet); the SAC address is derived the same way (verified live: `symbol() = USDC`, `decimals() = 7`).
- Amounts are integers in the asset's smallest unit, exactly as stored; the UI reads `decimals()` from each token contract itself — nothing is hardcoded, so any future SAC asset works.
- Deposits and bonds are pulled via a **nested SAC `transfer`** inside the same invocation (the user's single signature covers the SAC's internal `require_auth`) — one operation per wallet action, no allowance state is ever created. The public Soroban RPC simulates **one operation per transaction**, so the app never batches a separate `approve` operation (and Soroban's root-authorization rule forbids contracts from creating allowances on a user's behalf anyway).

## Wallet (no mocks, no demo balances)

- **Freighter** — the reference Stellar wallet — via the official `@stellar/freighter-api` client: extension detection, explicit `requestAccess`, the site-permission flow, live network validation (`getNetwork`), and signing, with honest states for *not installed / rejected / no account / wrong network* and a clear install link (freighter.app). No fallback wallet of any kind.
- The native XLM balance is read from Horizon; a wallet with zero XLM shows zero. Deposits are shown in each event's own asset (XLM or USDC) straight from the contract.

## Deployed contract (Testnet) & verified transactions

| | |
| --- | --- |
| Contract id | `CCBD2ISWC2IDFD33RX43DDRVGSBXP2YBYUONDMTY674ED352MELAQEGC` |
| Network | Stellar Testnet (`Test SDF Network ; September 2015`) |
| RPC | `https://soroban-testnet.stellar.org` |
| Deployer | `GCGXE7TJSZ7UWF6DR6QYDK4M3VTJZGBINLWQQJV5FYD3UXFBGS3E55SG` (the project's dedicated Testnet wallet) |
| Deploy link | [lab.stellar.org/r/testnet/contract/CCBD2ISWC…](https://lab.stellar.org/r/testnet/contract/CCBD2ISWC2IDFD33RX43DDRVGSBXP2YBYUONDMTY674ED352MELAQEGC) |

The full product lifecycle is verified by `scripts/testnet-smoke.sh` (create → QR → reserve → check-in with instant refund → replay rejection → rotation → participant-triggered settlement), and the product fixes — transfer accounting, one-time editing and participant-gated settlement — are verified end-to-end by **`scripts/testnet-verify-fixes.sh` — 38/38 checks pass** against this deployment, with per-stroop balance reconciliation and a final contract balance of exactly **zero**. What that run proves on-chain:

- **One-time editing**: `update_event` applied once (name + description + all four timestamps), `edit_used` flipped on-chain, a second attempt reverted with `EditAlreadyUsed` (#37) — and the *edited* schedule was enforced (check-in opened at the new time, not the original one).
- **Transfer accounting** (the reported duplicate-spots defect): after g1 transferred to g2 and g2 accepted, g1's holder index listed the event **0 times**, g1's transfer log recorded it, and after re-reserving, the index listed it **exactly once**; `reserved_count` reconciled at 2; the re-reserved spot stayed transferable.
- **Check-in security**: the contract-issued QR format, instant refund in the same transaction (+9,971,973 stroops after the wallet's fee), replay rejection (#20), forged/rotated-secret rejection (#24).
- **Organizer no-show settlement** (the reported undistributed-bond defect): with check-in never activated, a *participant* (the no-show wallet itself) settled; every holder received deposit + bond share (20,000,000 stroops each); the organizer's balance did not move by a single stroop; outcome `ORGANIZER_FAILED`; a second settle was rejected (#27).
- **Completed settlement**: the no-show's deposit went to the attendee, the bond returned to the organizer, outcome `COMPLETED`, and the contract ended with **0 stroops** — nothing locked, nothing lost.
- **Participant gate**: `is_settlement_eligible` accepted a holder/attendee and refused the reservation-less organizer and an unrelated wallet; both non-participants' `settle` attempts were rejected with `SettlementCallerIneligible` (#39) while moving nothing (the failing invokes execute the live contract in simulation); the attendee then settled the completed event itself.

Real transactions from that run, in order (`stellar.expert` links):

- [`a6c5c446…` — contract wasm uploaded to Testnet](https://stellar.expert/explorer/testnet/tx/a6c5c4467636251568745589d371a8ee4135ea122df22a0d8d8bffce854dc5d0)
- [`e9439d7b…` — the `CCBD2ISWC…` contract instance created](https://stellar.expert/explorer/testnet/tx/e9439d7bdd181700e9fef12fe22a65300eae86248d57806f345e1a7e67ee8e6b)
- [`09435ba8…` — create event #3 (transfer + one-time-edit scenario; 2 XLM bond escrowed)](https://stellar.expert/explorer/testnet/tx/09435ba8980cd428d894b667d62892379261f61a2b139eae411b376fcb986168)
- [`ad2454a9…` — create event #4 (the organizer will never activate check-in)](https://stellar.expert/explorer/testnet/tx/ad2454a9df1888f631437cecb33550876c03491dbacccc8df3e6b7ce1d910591)
- [`3b1d25ea…` — update_event: the organizer's ONE edit (all 7 fields, schedule shifted)](https://stellar.expert/explorer/testnet/tx/3b1d25ea9fcdc124c9381158bba33c432c3c00328c0bc7931c977cc020feb5e2)
- [`b2b4543a…` — g1 reserves a spot (1 XLM escrowed)](https://stellar.expert/explorer/testnet/tx/b2b4543a6096369627544ed2d7560eaa6c5ec9d4f2124b6105e126641574f427)
- [`7eb48eba…` — g1 offers the spot to g2](https://stellar.expert/explorer/testnet/tx/7eb48ebafcc9012c67ba7c83ffe4355544ec0b06e4de441b823196d1f24eb97f)
- [`3c27a7e7…` — g2 accepts: ownership moves, g1's index entry is removed atomically](https://stellar.expert/explorer/testnet/tx/3c27a7e702fed4161d9e605cde62cc8f3be83275aad2b76cfb257e47f0a3d243)
- [`4682e08b…` — g1 re-reserves a NEW spot in the same event (the exact reported reproduction)](https://stellar.expert/explorer/testnet/tx/4682e08ba58117db6d34e27877cc480cfed883f9e8b63dca68b80ffa3af6c3f4e)
- [`64549b91…` — g1 reserves on the no-organizer event #4](https://stellar.expert/explorer/testnet/tx/64549b919a57d8c372fc746dbe54b99c69660b5412508e80170fd460df17b617)
- [`aaaa8634…` — the no-show wallet reserves on event #4 (making it an eligible participant)](https://stellar.expert/explorer/testnet/tx/aaaa8634c04dbeb95857ce67e2bf7c0b9ab52b3782c49a2281c4faa9dbb3a663)
- [`fa5f13d8…` — organizer activates check-in on event #3 (at the EDITED time)](https://stellar.expert/explorer/testnet/tx/fa5f13d857f5814d081dcec84d64311e915a8c66410f5f717de1d790fb94d406)
- [`c8369008…` — g2 checks in by scanning the event QR; the deposit refunds in the same transaction](https://stellar.expert/explorer/testnet/tx/c8369008f25c0d4f65dd448366da91166da13073871792f5cb1fe04c6a4d5acc)
- [`48f0eaeb…` — PARTICIPANT settle of the no-show event #4 (by the no-show wallet, one of its holders): refunds + bond split among holders; the organizer received nothing](https://stellar.expert/explorer/testnet/tx/48f0eaeba90d7031ccd378ba848fe2fa61690eeffa52b7286b02cbb40540b65d)
- [`61d2fa56…` — PARTICIPANT settle of event #3 by the attendee g2: no-show deposit to the attendee, bond back to the organizer; contract balance → 0](https://stellar.expert/explorer/testnet/tx/61d2fa5657a7ff672e0690d2a90954e69692c44b4bc559c8c9a01c50212d2c5)

## Repository layout

```
├── contracts/turnup/        # Soroban contract (Rust) + tests
│   ├── Cargo.toml
│   └── src/{lib.rs, test.rs}
├── web/                     # The app — the TurnUp frontend (Stellar-native)
│   ├── src/
│   │   ├── features/        # landing sections, home, explore, event detail,
│   │   │                    #   manage, create, my spots, dashboard, profile,
│   │   │                    #   scan (QR scanner), roadmap, design system
│   │   ├── components/      # app shell, event/reservation cards, QR display,
│   │   │                    #   connect-wallet dialog, ui kit (Tailwind 4)
│   │   ├── hooks/           # useEvents (discovery + windows), useMutations
│   │   │                    #   (every on-chain action + chain-effect rescue)
│   │   ├── lib/
│   │   │   ├── stellar/     # THE chain layer: constants, scval codec,
│   │   │   │                #   reads, views, transaction pipeline, QR codec
│   │   │   ├── wallet/      # WalletProvider + the Freighter adapter
│   │   │   ├── preview/     # opt-in, clearly-labeled design preview
│   │   │   ├── places/      # Geoapify autocomplete
│   │   │   └── format.ts    # dates + per-asset amounts
│   │   └── styles/          # design tokens + base (Tailwind 4 + tokens.css)
│   └── vercel.json          # SPA rewrites (used when Root Directory = web)
├── vercel.json              # deploy config: builds web/ from the repo root, serves web/dist + SPA fallback
├── scripts/testnet-smoke.sh        # full-lifecycle verification against Testnet
├── scripts/testnet-verify-fixes.sh  # on-chain verification of the transfer/
│                                   #   one-time-edit/no-show-bond fixes
├── docs/SETTLEMENT.md               # participant-triggered settlement architecture
├── docs/MIGRATION.md                # what changed from the Gno.land version, and why
└── .env.example                     # every variable, documented
```

## Local setup

```bash
# 1. Contract (optional — the app ships pointed at the deployed Testnet contract)
cd contracts/turnup
cargo test
cargo build --target wasm32v1-none --release
# deploy your own if you like:
#   stellar contract deploy --wasm target/wasm32v1-none/release/turnup.wasm \
#     --source-account <SECRET> --network testnet

# 2. Web app
cd web
npm install
npm run dev        # http://localhost:5173
npm run build      # tsc + vite production build

# 3. Verify the deployed contract yourself
#    (generate throwaway testnet keys, fund them via friendbot, export them)
cd web
bash ../scripts/testnet-smoke.sh            # full lifecycle: 20 checks
bash ../scripts/testnet-verify-fixes.sh     # the transfer/edit/no-show-bond fixes
```

Requirements: Rust 1.85+ with the `wasm32v1-none` target, `stellar-cli` ≥ 22 (for deploys and the smoke script), Node 18+.

## Environment variables

See [.env.example](.env.example) for the complete, documented list. Summary: everything is public configuration (network passphrase, RPC/Horizon/friendbot/explorer endpoints, contract id, USDC issuer); **there are no secrets anywhere in this frontend by design**. The app works with zero configuration against the live Testnet deployment; `VITE_TURNUP_CONTRACT_ID` is the only value you must change to point it at your own contract.

## Testing

| Layer | What | Status |
| --- | --- | --- |
| Contract unit/integration | 21 suites: lifecycle, guards, policies + remainder math, bond splits, the transfer-then-re-reserve reproduction, rights stripping, one-time editing, replay/nounce, participant-gated settle (outsider/organizer rejection #39, transferor settler, organizer-participant, empty-event bond recovery) + idempotent double-settle with exact reconciliation, pagination | ✅ `cargo test` — 21 passed |
| Contract build | `wasm32v1-none` release build | ✅ 79 KB optimized wasm |
| Frontend | 23 suites / 203 tests (vitest, jsdom): hooks, wallet adapter, create/explore/detail/manage/scan journeys, the QR-validation scenarios A–G + stale-QR, the one-time-edit modal, the participant-gated settlement card, My Spots ownership sections, the product roadmap page (milestone/status honesty contract), formatting, categorization, preview data + `tsc --strict` + production build | ✅ all green |
| **Live Testnet** | `scripts/testnet-smoke.sh` full product lifecycle, plus `scripts/testnet-verify-fixes.sh` — the transfer-accounting / one-time-edit / organizer-no-show-bond scenarios with per-stroop balance reconciliation | ✅ **all checks pass** (real tx hashes above) |

## Deploying to Vercel (user-managed)

The frontend is a static Vite SPA — no server, no API keys:

1. **Import** this repository on Vercel ("Add New → Project").
2. **Keep every default** — Root Directory stays the repo root. The root [vercel.json](vercel.json) takes care of the rest: it installs and builds `web/`, serves `web/dist`, and applies the SPA fallback. (No more "vite: command not found" — that error happens when the root directory is misconfigured.)
3. **Environment variables**: none required (defaults point at the deployed Testnet contract). Optionally add any `VITE_*` overrides from [.env.example](.env.example) — set them for Production *and* Preview, then redeploy.
4. Deploy.
5. After deploy, verify: open `/` (landing paints), then `/app/explore` (live events load from the chain), connect Freighter, and run one RSVP on Testnet end to end.

Prefer dashboard settings? Setting Root Directory to `web` also works — `web/vercel.json` covers that setup. The two configs never conflict: Vercel only reads the `vercel.json` that sits in the active root directory.

## Documentation and resources

Project docs:

- [docs/SETTLEMENT.md](docs/SETTLEMENT.md) — the participant-triggered settlement architecture, security model and costs.
- [docs/MIGRATION.md](docs/MIGRATION.md) — what changed from the original Gno.land version during the Stellar port, and why.
- [The product roadmap](https://turnupnow.vercel.app/roadmap) — where TurnUp goes next, milestone by milestone.

Official Stellar and Soroban references used by this codebase:

- [Stellar docs — fundamentals, networks, assets](https://developers.stellar.org/docs/learn/fundamentals/networks) — network passphrases ("Test SDF Network ; September 2015") and asset fundamentals.
- [Soroban docs (smart contracts)](https://developers.stellar.org/docs/data/smart-contracts) — contract authoring, the token interface and the Stellar Asset Contract.
- [Soroban RPC](https://developers.stellar.org/docs/data/rpc) — `simulateTransaction` / `sendTransaction` / `getTransaction`, the endpoints this frontend talks to.
- [Freighter](https://freighter.app/) — the reference Stellar wallet this app connects to, via the official [`@stellar/freighter-api`](https://www.npmjs.com/package/@stellar/freighter-api) client.
- [stellar.expert](https://stellar.expert/explorer/testnet) — the explorer used for on-chain verification links throughout this README.
- [Circle's USDC on Stellar](https://developers.circle.com/stablecoins/quickstarts/setup-usdc-trustline-stellar) — the official issuer accounts the app registers as the USDC deposit asset.

## Honest limitations (what is NOT done or is mocked)

- **Nothing is mocked** in the sense the project rules care about: no fake balances, no fake transactions, no demo wallets. Every number in the UI comes from the live chain.
- Testnet-only by default; a Mainnet deployment requires a new contract deployment + env changes and has **not** been exercised.
- **No ticket sales yet** — TurnUp today takes refundable reservation deposits only. Ticketing, discounts, waitlists and the other roadmap items do not exist in this codebase (see the [Roadmap](#roadmap)).
- The contract has **no upgrade path by design** (immutability first); a v2 would be a new deployment.
- Settlement executes all payouts in a single transaction, so capacity is capped at 500 (practical Soroban budget); chunked settlement is future work for stadium-scale events.
- Settlement is participant-triggered by design (no keeper/cron service exists): an ended event is settled by any of its participants. If literally every participant of an ended event never acts, the event stays unsettled — no funds are lost and any participant (or, for never-reserved events, the organizer) can still settle at any time.
- USDC on **Testnet** uses Circle's testnet issuer, whose distribution is faucet/allowlist-gated; the app displays true on-chain balances (zero without a trustline). Adding a trustline from inside the app is not implemented — use your wallet.
- Camera scanning uses `jsQR` with a manual paste path; on browsers without camera access the manual path is the only option.
- Organizer editability is a **one-time** full schedule update (`update_event`: name, description, location + the four timestamps, only before check-in begins); event deletion does not exist by design (financial events are immutable history).

## Credits

TurnUp was originally built as a Gno.land event-deposit product (repository: `Abd00lmalik/turnup`) and has been fully rebuilt natively on Stellar for **Stellar Hacks: Full Orbit**. The strongest product ideas — deposit-backed RSVPs, instant check-in refunds, participant-triggered settlement, organizer failure protection — were ported deliberately, with every one of the old platform's failure modes redesigned away (see [docs/MIGRATION.md](docs/MIGRATION.md) for the full migration notes).

MIT licensed. Built by [Abd00lmalik](https://github.com/Abd00lmalik).
