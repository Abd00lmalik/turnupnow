# TurnUp — deposit-backed events on Stellar

> Guests stake **XLM or USDC**, show up, and get their deposit back the moment they check in. No-shows fund the event. Everything is enforced by a Soroban smart contract on Stellar — never by this website.

**Tags:** `stellar` · `soroban` · `rust` · `react` · `typescript` · `web3` · `events` · `rsvp` · `xlm` · `usdc` · `freighter` · `blockchain` · `hackathon` · `smart-contracts` · `stellar-hacks`

[![Stellar Testnet](https://img.shields.io/badge/network-Stellar%20Testnet-7c8cf8)](https://stellar.expert/explorer/testnet)
[![Contract](https://img.shields.io/badge/contract-verified%20on--chain-34d399)](https://stellar.expert/explorer/testnet/contract/CDHCWPZFB4CY45TTQRWAZGJGD3ABV7PZNPI6RQRBLLKNDKR6TZZII2CF)
[![License: MIT](https://img.shields.io/badge/license-MIT-8fa0bf)](LICENSE)
[![CI](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml/badge.svg)](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml)

---

## The problem

Event RSVPs are cheap to break. "Free" tickets have a **no-show rate of 30–50%**: hosts overbook, venues pay for empty seats, and the people who *did* intend to come often can't get in. Meanwhile every centralized RSVP platform keeps both the money and the authority — it decides who gets refunds, holds the deposits, and can disappear with both.

TurnUp is the radical-but-simple fix pioneered by its Gno.land predecessor, rebuilt natively for **Stellar** with real money rails — **carrying the original frontend over bit-for-bit** (pages, components, styling, branding) and swapping only the blockchain layer:

1. **A reservation costs a deposit** — real XLM or USDC, escrowed by a smart contract.
2. **Showing up is instantly rewarded** — checking in refunds the deposit *in the same transaction*.
3. **Not showing up has a price** — the no-show's deposit goes to the attendees, the organizer, or a beneficiary, exactly as chosen at event creation.
4. **Nobody can hold the money hostage** — settlement is permissionless and every protection (capacity, one-ticket-per-wallet, organizer failure, zero attendance, refunds) lives on-chain, not in the UI.

## How it works (the product)

| Step | Guest | Organizer |
| --- | --- | --- |
| Create | — | Pick deposit (XLM/USDC), capacity, schedule, no-show policy; lock an organizer **bond**. |
| Reserve | One wallet approval: the contract escrows the deposit in a **single signed operation**. | Watch spots fill on-chain. |
| Transfer | Offer a spot to any wallet; the receiver accepts and inherits the ticket. | — |
| Check-in | Scan the event's check-in QR at the venue — your deposit refunds **instantly**, replays are impossible. | Display the event QR; rotate the code any time. |
| Settle | Get outcome receipts. | Bond returns; no-show deposits pay out per policy. **Anyone** can call settlement after the event ends. |

### No-show policies (immutable, chosen at creation)

- **Split among attendees** — forfeited deposits are divided between everyone who checked in (remainder to the earliest, deterministic).
- **To the organizer** — the host earns the no-show stakes.
- **To a beneficiary** — route forfeits to any Stellar address (a venue, a charity, a pool).

### Protections that live in the contract

- **Organizer bond** — locked at creation, split among depositors if the organizer cancels or never activates check-in.
- **Organizer-failure protection** — no check-in activation by end time ⇒ every deposit refunded + bond split among holders.
- **Zero-attendance protection** — check-in activated but nobody scanned ⇒ all deposits refunded, policy overridden.
- **Instant check-in refund, anti-replay** — a reservation can be checked in exactly once; a stale or forged QR reverts.
- **Event check-in QR** — the organizer sets a high-entropy check-in secret at creation and may rotate it while the event is live; the contract's public `get_event_qr` view issues `turnup://checkin/<eventID>/<secret>`, guests scan it at the venue, and `check_in` verifies the secret on-chain — the original TurnUp QR model, unchanged.

### One-time event editing (new)

Creating an event no longer freezes the schedule forever: the organizer has **exactly one** update (`update_event`) they can spend while the event is still open — even after reservations exist — covering the name, description, location, online details and **all four schedule timestamps** (event time, reservation cutoff, check-in opening, end time) in a single operation. Financial commitments (deposit, capacity, policy, bond, asset) are immutable by construction. The allowance is enforced by the contract (`edit_used`; a second attempt reverts with `EditAlreadyUsed` #37), surfaced in the UI ("1 edit remaining" → "Edit used"), and the edit publishes a contract event so the frontend refreshes immediately.

### Spot transfers with authoritative ownership (fixed)

Transferring a spot used to leave a stale entry in the previous holder's index, so reserving again made "My Spots" render one reservation as two active spots. The contract now rewrites the bookkeeping atomically at acceptance: the reservation record **moves to the receiver**, the previous holder's index entry is **removed** (they are free to reserve again), and the transfer is recorded in a separate `events_transferred` log that My Spots shows as a distinct history section — never as an active spot. Exactly one wallet owns a reservation at any time, and the previous holder permanently loses the ability to check in or transfer that spot. Covered by the exact reproduction test (`transfer_then_reserve_shows_exactly_one_active_spot_per_wallet`) and verified on Testnet.

### Universal QR validation (new)

The scanner never blindly submits a check-in. Every scanned code is verified against the chain first: which event, its state (cancelled/settled/ended), the connected wallet's reservation ownership (including transferred-away spots), whether check-in has been opened, and whether the secret is current. Each outcome gets its own copy — "This QR code belongs to an event you haven't reserved a spot for.", "You have a reservation for this event, but check-in is not open yet." (with the scheduled time), "You transferred your reservation … Only the current owner can check in.", "This QR code is out of date" — and only an all-green verdict reaches a "Check in now" confirmation. The QR is never trusted as proof: the contract re-verifies every guard on-chain.

### Settlement automation (new)

Events settle without anyone having to remember: settlement is **permissionless** (any wallet, after the end time), the event page offers a one-click **"Settle this event now"** card to every visitor, and an optional stateless **keeper** (`scripts/settlement-keeper.sh`) polls and settles due events — with no custody, no admin rights and no way to alter outcomes. Organizer no-show is decided by on-chain state only (check-in never activated): every holder is refunded **and the bond is split among them**, deterministically, with nothing left locked. See [docs/SETTLEMENT.md](docs/SETTLEMENT.md) for the architecture, security model and costs.

## Architecture

```mermaid
flowchart LR
    subgraph Browser["User's browser (React + Vite + TypeScript)"]
        UI["TurnUp app (the original frontend)<br/>Home · Explore · My Spots · Dashboard · Create<br/>Event · Manage · Scan · Profile"]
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
    Open --> Settled: settle (permissionless — anyone)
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

    Note over G,T: Settlement — permissionless after the end
    G->>C: settle(event)
    C->>T: no-show deposits → attendees / organizer / beneficiary
    C->>T: organizer bond returned
```

### The transaction pipeline (why there are no infinite spinners)

The old Gno.land app's worst production bug was "transaction succeeded on-chain, but the UI spun forever." TurnUp's pipeline is designed so that failure mode cannot exist:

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
| `settle` | **anyone** | Permissionless after end time: organizer-failure, zero-attendance and no-show paths as described above. |
| `rotate_checkin_secret` | organizer | Revokes printed/leaked QR codes while the event is live. |
| `update_event` | organizer | **ONE-TIME** edit: name, description, location and all four schedule timestamps in a single operation, only while the event is open; financial fields are immutable forever. A second attempt reverts with `EditAlreadyUsed` (#37). |
| Reads: `get_event`, `list_events`, `get_reservation`, `events_by_organizer`, `events_by_holder`, `events_transferred`, `incoming_offer`, `event_count`, `get_event_qr` | anyone | Display-safe views; `get_event_qr` issues the check-in payload `turnup://checkin/<id>/<secret>` (the original product's model: the QR is displayed at the venue and its secret is verified at check-in). |

**Security posture:** every state change requires `require_auth()` plus explicit identity checks where semantically required; Soroban execution is atomic and sequential per ledger entry so capacity/escrow cannot race; there is no reentrancy surface (synchronous, revert-on-fail calls); accounting uses checked i128 math and deterministic `Vec` ordering for splits; historical reservations permanently block re-reserving; TTLs are extended on every write.

**Tests:** 17 unit/integration suites in `contracts/turnup/src/test.rs` — full lifecycle, every guard, all three policies with remainder math, bond distribution, the exact transfer-then-re-reserve reproduction (one active spot per wallet, transfer history log), accepted-transfer rights stripping, one-time editing (allowance, validation, lifecycle), wrong-secret and rotation rejection, replay rejection, permissionless settlement by unrelated wallets, idempotent double-settle with exact balance reconciliation, read pagination, and the QR payload format.

```bash
cd contracts/turnup && cargo test          # 17 passed
cargo build --target wasm32v1-none --release
```

## Assets: real XLM and real USDC

- **XLM** — native asset via its Stellar Asset Contract; the SAC address is **derived at runtime** from the network passphrase (verified live: `symbol() = native`, `decimals() = 7`).
- **USDC** — Circle's official native USDC (`GBBD47IF…FLA5` on Testnet, `GA5ZSEJY…` on Mainnet); the SAC address is derived the same way (verified live: `symbol() = USDC`, `decimals() = 7`).
- Amounts are integers in the asset's smallest unit, exactly as stored; the UI reads `decimals()` from each token contract itself — nothing is hardcoded, so any future SAC asset works.
- Deposits and bonds are pulled via a **nested SAC `transfer`** inside the same invocation (the user's single signature covers the SAC's internal `require_auth`) — one operation per wallet action, no allowance state is ever created. The public Soroban RPC simulates **one operation per transaction**, so the app never batches a separate `approve` operation (and Soroban's root-authorization rule forbids contracts from creating allowances on a user's behalf anyway).

## Wallet (no mocks, no demo balances)

- **Freighter** — the reference Stellar wallet — via the official `@stellar/freighter-api` client, exactly like the original app's single-wallet (Adena) connect dialog: extension detection, explicit `requestAccess`, the site-permission flow, live network validation (`getNetwork`), and signing, with honest states for *not installed / rejected / no account / wrong network* and a clear install link (freighter.app). No fallback wallet of any kind.
- The native XLM balance is read from Horizon; a wallet with zero XLM shows zero. Deposits are shown in each event's own asset (XLM or USDC) straight from the contract.

## Deployed contract (Testnet) & verified transactions

| | |
| --- | --- |
| Contract id | `CDHCWPZFB4CY45TTQRWAZGJGD3ABV7PZNPI6RQRBLLKNDKR6TZZII2CF` |
| Network | Stellar Testnet (`Test SDF Network ; September 2015`) |
| RPC | `https://soroban-testnet.stellar.org` |
| Deployer | `GCGXE7TJSZ7UWF6DR6QYDK4M3VTJZGBINLWQQJV5FYD3UXFBGS3E55SG` (the project's dedicated Testnet wallet) |
| Deploy link | [lab.stellar.org/r/testnet/contract/CDHCWPZ…](https://lab.stellar.org/r/testnet/contract/CDHCWPZFB4CY45TTQRWAZGJGD3ABV7PZNPI6RQRBLLKNDKR6TZZII2CF) |

The full product lifecycle is verified by `scripts/testnet-smoke.sh` (create → QR → reserve → check-in with instant refund → replay rejection → rotation → permissionless settlement), and the three product fixes are verified end-to-end by **`scripts/testnet-verify-fixes.sh` — 30/30 checks pass** against this deployment, with per-stroop balance reconciliation and a final contract balance of exactly **zero**. What that run proves on-chain:

- **One-time editing**: `update_event` applied once (name + description + all four timestamps), `edit_used` flipped on-chain, a second attempt reverted with `EditAlreadyUsed` (#37) — and the *edited* schedule was enforced (check-in opened at the new time, not the original one).
- **Transfer accounting** (the reported duplicate-spots defect): after g1 transferred to g2 and g2 accepted, g1's holder index listed the event **0 times**, g1's transfer log recorded it, and after re-reserving, the index listed it **exactly once**; `reserved_count` reconciled at 2; the re-reserved spot stayed transferable.
- **Check-in security**: the contract-issued QR format, instant refund in the same transaction (+9,971,973 stroops after the wallet's fee), replay rejection (#20), forged/rotated-secret rejection (#24).
- **Organizer no-show settlement** (the reported undistributed-bond defect): with check-in never activated, an *unrelated* wallet settled; every holder received deposit + bond share (20,000,000 stroops each); the organizer's balance did not move by a single stroop; outcome `ORGANIZER_FAILED`; a second settle was rejected (#27).
- **Completed settlement**: the no-show's deposit went to the attendee, the bond returned to the organizer, outcome `COMPLETED`, and the contract ended with **0 stroops** — nothing locked, nothing lost.

Real transactions from that run, in order (`stellar.expert` links):

- [`502e5452…` — create event #5 (transfer + one-time-edit scenario; 2 XLM bond escrowed)](https://stellar.expert/explorer/testnet/tx/502e54524362d298e420187a294e1bcc45ea853850a326df391e9b81f580fbc0)
- [`8c24e8fe…` — create event #6 (the organizer will never activate check-in)](https://stellar.expert/explorer/testnet/tx/8c24e8fea471e677aa67faaba20fd750f077a041006fe6cfa712883fe5dee368)
- [`35aac07a…` — update_event: the organizer's ONE edit (all 7 fields, schedule shifted)](https://stellar.expert/explorer/testnet/tx/35aac07a1c7d20fba30c0ed3b02223877eddd35e35659c2db335f561ab06fecf)
- [`7da4c753…` — g1 reserves a spot (1 XLM escrowed)](https://stellar.expert/explorer/testnet/tx/7da4c753c78389140bb20d278a8a9d7d82b086d69363f2a67bf2c70b1fc58cb4)
- [`413d4b8c…` — g1 offers the spot to g2](https://stellar.expert/explorer/testnet/tx/413d4b8c7764401526519b5748aaf2a79761f7a9c3b5d8ab7cc986852c7aa7e5)
- [`2e46f148…` — g2 accepts: ownership moves, g1's index entry is removed atomically](https://stellar.expert/explorer/testnet/tx/2e46f14827063180d33d2078c96bd8452d7c6216a05e4712e745244a8c377894)
- [`594c63db…` — g1 re-reserves a NEW spot in the same event (the exact reported reproduction)](https://stellar.expert/explorer/testnet/tx/594c63dbb6556b391ff9f82351d2d607fbe2f47efa0ffa96ea77d734854666ac)
- [`bc5528a4…` — second wallet reserves on the no-show event #6](https://stellar.expert/explorer/testnet/tx/bc5528a4b4cf37d5db48f426d07ed9368afd2d70538ed658468cc3daea5a4ae4)
- [`09ddd60d…` — organizer activates check-in on event #5 (at the EDITED time)](https://stellar.expert/explorer/testnet/tx/09ddd60ddeac246b2b8e59c7fef416877d1b861b563e5c25b41a40a33ffc5fcd)
- [`5e5e9590…` — g2 checks in by scanning the event QR; the deposit refunds in the same transaction](https://stellar.expert/explorer/testnet/tx/5e5e95902e8641f31a96498aadd0bf45da758785ff05526e7f5965bbb66dc3ca)
- [`90cca9fe…` — PERMISSIONLESS settle of the no-show event #6 by an unrelated wallet: refunds + bond split among holders; the organizer received nothing](https://stellar.expert/explorer/testnet/tx/90cca9fea7bc71fd6a0c17b2d15095e04b62d198b3919cc047c3e2e366130760)
- [`473ae47c…` — PERMISSIONLESS settle of event #5: no-show deposit to the attendee, bond back to the organizer; contract balance → 0](https://stellar.expert/explorer/testnet/tx/473ae47cb3ce69d4c489aebd6cdf5c41ab920faf109a72faa555f6292d146dc7)

## Repository layout

```
├── contracts/turnup/        # Soroban contract (Rust) + tests
│   ├── Cargo.toml
│   └── src/{lib.rs, test.rs}
├── web/                     # The app — the TurnUp frontend (Stellar-native)
│   ├── src/
│   │   ├── features/        # landing sections, home, explore, event detail,
│   │   │                    #   manage, create, my spots, dashboard, profile,
│   │   │                    #   scan (QR scanner), design system
│   │   ├── components/      # app shell, event/reservation cards, QR display,
│   │   │                    #   connect-wallet dialog, ui kit (Tailwind 4)
│   │   ├── hooks/           # useEvents (discovery + windows), useMutations
│   │   │                    #   (every on-chain action + chain-effect rescue)
│   │   ├── lib/
│   │   │   ├── stellar/     # THE swapped layer: constants, scval codec,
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
├── scripts/settlement-keeper.sh     # optional permissionless settlement poller
├── docs/SETTLEMENT.md               # settlement automation architecture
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
| Contract unit/integration | 17 suites: lifecycle, guards, policies + remainder math, bond splits, the transfer-then-re-reserve reproduction, rights stripping, one-time editing, replay/nounce, permissionless + idempotent settle with exact reconciliation, pagination | ✅ `cargo test` — 17 passed |
| Contract build | `wasm32v1-none` release build | ✅ 79 KB optimized wasm |
| Frontend | 22 suites / 196 tests (vitest, jsdom): hooks, wallet adapter, create/explore/detail/manage/scan journeys, the QR-validation scenarios A–G + stale-QR, the one-time-edit modal, My Spots ownership sections, formatting, categorization, preview data + `tsc --strict` + production build | ✅ all green |
| **Live Testnet** | `scripts/testnet-smoke.sh` full product lifecycle, plus `scripts/testnet-verify-fixes.sh` — the transfer-accounting / one-time-edit / organizer-no-show-bond scenarios with per-stroop balance reconciliation | ✅ **all checks pass** (real tx hashes below) |

## Deploying to Vercel (user-managed)

The frontend is a static Vite SPA — no server, no API keys:

1. **Import** this repository on Vercel ("Add New → Project").
2. **Keep every default** — Root Directory stays the repo root. The root [vercel.json](vercel.json) takes care of the rest: it installs and builds `web/`, serves `web/dist`, and applies the SPA fallback. (No more "vite: command not found" — that error happens when the root directory is misconfigured.)
3. **Environment variables**: none required (defaults point at the deployed Testnet contract). Optionally add any `VITE_*` overrides from [.env.example](.env.example) — set them for Production *and* Preview, then redeploy.
4. Deploy.
5. After deploy, verify: open `/` (landing paints), then `/app/explore` (live events load from the chain), connect Freighter, and run one RSVP on Testnet end to end.

Prefer dashboard settings? Setting Root Directory to `web` also works — `web/vercel.json` covers that setup. The two configs never conflict: Vercel only reads the `vercel.json` that sits in the active root directory.

## Honest limitations (what is NOT done or is mocked)

- **Nothing is mocked** in the sense the project rules care about: no fake balances, no fake transactions, no demo wallets. Every number in the UI comes from the live chain.
- Testnet-only by default; a Mainnet deployment requires a new contract deployment + env changes and has **not** been exercised.
- The contract has **no upgrade path by design** (immutability first); a v2 would be a new deployment.
- Settlement executes all payouts in a single transaction, so capacity is capped at 500 (practical Soroban budget); chunked settlement is future work for stadium-scale events.
- USDC on **Testnet** uses Circle's testnet issuer, whose distribution is faucet/allowlist-gated; the app displays true on-chain balances (zero without a trustline). Adding a trustline from inside the app is not implemented — use your wallet.
- Camera scanning uses `jsQR` with a manual paste path (exactly as in the original); on browsers without camera access the manual path is the only option.
- Organizer editability is a **one-time** full schedule update (`update_event`: name, description, location + the four timestamps, only before check-in begins); event deletion does not exist by design (financial events are immutable history).

## Credits

TurnUp was originally built as a Gno.land event-deposit product (repository: `Abd00lmalik/turnup`) and has been fully rebuilt, redesigned and redeployed natively on Stellar for **Stellar Hacks: Full Orbit**. The strongest product ideas — deposit-backed RSVPs, instant check-in refunds, permissionless settlement, organizer failure protection — were ported deliberately, with every one of the old platform's failure modes redesigned away (see [docs/MIGRATION.md](docs/MIGRATION.md)).

MIT licensed. Built by [Abd00lmalik](https://github.com/Abd00lmalik).
