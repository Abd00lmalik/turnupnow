# TurnUp — deposit-backed events on Stellar

> Guests stake **XLM or USDC**, show up, and get their deposit back the moment they check in. No-shows fund the event. Everything is enforced by a Soroban smart contract on Stellar — never by this website.

**Tags:** `stellar` · `soroban` · `rust` · `react` · `typescript` · `web3` · `events` · `rsvp` · `xlm` · `usdc` · `freighter` · `blockchain` · `hackathon` · `smart-contracts` · `stellar-hacks`

[![Stellar Testnet](https://img.shields.io/badge/network-Stellar%20Testnet-7c8cf8)](https://stellar.expert/explorer/testnet)
[![Contract](https://img.shields.io/badge/contract-verified%20on--chain-34d399)](https://stellar.expert/explorer/testnet/contract/CBVVTYYDMKQIRL64MXZ4NK5KMP57PKF72HKWYNXNR2OYYHY3ZYDIMXNL)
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
| Reserve | One wallet approval: `approve` + escrow happen in a **single transaction**. | Watch spots fill on-chain. |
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

    Note over G,C: Reserve — ONE transaction, ONE approval
    G->>T: approve(turnup, deposit)  [op 1]
    G->>C: reserve(event)             [op 2]
    C->>T: transfer_from(guest → contract, deposit)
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
| `create_event` | organizer | Validate schedule (`now < cutoff ≤ check-in open < end`), capacity 1–500, positive deposit, valid policy; escrow the bond via SAC `transfer_from`. |
| `reserve` | guest | One-per-wallet, capacity, cutoff enforced on-chain; pulls the deposit in the same transaction. |
| `offer_transfer` / `revoke_transfer_offer` / `accept_transfer` | holder / receiver | Free spot transfer; deposit liability and ticket nonce move with it; ambiguity (two offers to one wallet) is rejected. |
| `activate_checkin` | organizer (identity checked) | Opens the check-in window. |
| `check_in` | guest | The guest scanned the event QR: verifies status/window/**secret**/reservation state, then refunds the deposit in the same transaction; replays revert. |
| `cancel_event` | organizer | Refunds every active reservation; bond split among them (remainder to earliest). |
| `settle` | **anyone** | Permissionless after end time: organizer-failure, zero-attendance and no-show paths as described above. |
| `rotate_checkin_secret` | organizer | Revokes printed/leaked QR codes while the event is live. |
| `update_details` | organizer | Descriptive edits only; financial fields immutable (and locked after the first reservation). |
| Reads: `get_event`, `list_events`, `get_reservation`, `events_by_organizer`, `events_by_holder`, `incoming_offer`, `event_count`, `get_event_qr` | anyone | Display-safe views; `get_event_qr` issues the check-in payload `turnup://checkin/<id>/<secret>` (the original product's model: the QR is displayed at the venue and its secret is verified at check-in). |

**Security posture:** every state change requires `require_auth()` plus explicit identity checks where semantically required; Soroban execution is atomic and sequential per ledger entry so capacity/escrow cannot race; there is no reentrancy surface (synchronous, revert-on-fail calls); accounting uses checked i128 math and deterministic `Vec` ordering for splits; historical reservations permanently block re-reserving; TTLs are extended on every write.

**Tests:** 12 unit/integration suites in `contracts/turnup/src/test.rs` — full lifecycle, every guard, all three policies with remainder math, bond distribution, transfers, wrong-secret and rotation rejection, replay rejection, permissionless settlement, read pagination, and the QR payload format.

```bash
cd contracts/turnup && cargo test          # 12 passed
cargo build --target wasm32v1-none --release
```

## Assets: real XLM and real USDC

- **XLM** — native asset via its Stellar Asset Contract; the SAC address is **derived at runtime** from the network passphrase (verified live: `symbol() = native`, `decimals() = 7`).
- **USDC** — Circle's official native USDC (`GBBD47IF…FLA5` on Testnet, `GA5ZSEJY…` on Mainnet); the SAC address is derived the same way (verified live: `symbol() = USDC`, `decimals() = 7`).
- Amounts are integers in the asset's smallest unit, exactly as stored; the UI reads `decimals()` from each token contract itself — nothing is hardcoded, so any future SAC asset works.
- Deposits and bonds are pulled via the SAC **allowance flow** (`approve` then `transfer_from` with the contract itself as spender) — the frontend batches approve + action into **one transaction**, so the user signs once and the approval is capped at the exact deposit.

## Wallet (no mocks, no demo balances)

- **Freighter** — the reference Stellar wallet — via the official `@stellar/freighter-api` client, exactly like the original app's single-wallet (Adena) connect dialog: extension detection, explicit `requestAccess`, the site-permission flow, live network validation (`getNetwork`), and signing, with honest states for *not installed / rejected / no account / wrong network* and a clear install link (freighter.app). No fallback wallet of any kind.
- The native XLM balance is read from Horizon; a wallet with zero XLM shows zero. Deposits are shown in each event's own asset (XLM or USDC) straight from the contract.

## Deployed contract (Testnet) & verified transactions

| | |
| --- | --- |
| Contract id | `CBVVTYYDMKQIRL64MXZ4NK5KMP57PKF72HKWYNXNR2OYYHY3ZYDIMXNL` |
| Network | Stellar Testnet (`Test SDF Network ; September 2015`) |
| RPC | `https://soroban-testnet.stellar.org` |
| Deployer | `GCOET5UT5R7LRKC7BTKHVLJZXSIFUOMMNINWKVQVBBNFBGDFFU6UM3AD` (throwaway Testnet key, created via Friendbot) |
| Deploy link | [lab.stellar.org/r/testnet/contract/CBVVTYYD…](https://lab.stellar.org/r/testnet/contract/CBVVTYYDMKQIRL64MXZ4NK5KMP57PKF72HKWYNXNR2OYYHY3ZYDIMXNL) |

The full product lifecycle was verified **against this deployment** by `scripts/testnet-smoke.sh` — **20/20 checks pass**, covering: bond escrow, the `get_event_qr` payload format, deposit escrow, duplicate-reservation rejection, check-in window enforcement, non-organizer activation rejection, no-reservation check-in rejection, wrong-secret QR rejection (#24), instant guest check-in refund, replay rejection, non-organizer rotation rejection, QR rotation (payload follows), stale-QR rejection (#24), permissionless settlement, no-show deposit distribution, and bond return. Transactions from the verified lifecycle run, in run order:

- `4134cacac…` — [organizer bond allowance (`approve`)](https://stellar.expert/explorer/testnet/tx/4134cacacd7b7fe8dd33441299af50648f46df9cbc625f6257c6f4869ee32c17)
- `7ba45c29…` — [create event with escrowed 2 XLM bond + check-in secret](https://stellar.expert/explorer/testnet/tx/7ba45c29b1606d9451848c18eade70c057e51f66f4b1dc64a5adc5dd0f098c77)
- `4362706d…` — [guest deposit allowance (`approve`)](https://stellar.expert/explorer/testnet/tx/4362706d992add92c68cd2806f76ae9f0bbea8f806d59186f7d718f8addf746f)
- `4548f4a8…` — [guest reserve: 1 XLM escrowed](https://stellar.expert/explorer/testnet/tx/4548f4a8766cac4b3edd157ce25d15e67e784c37d7a242d19757fda3658719a4)
- `029b8c7e…` — [activate check-in](https://stellar.expert/explorer/testnet/tx/029b8c7e4b12c8af39ac94debc55623eefc65809d0943198b0b653256d05f5dd)
- `cc687b47…` — [guest checks in by scanning the event QR; the deposit refunds in the same transaction](https://stellar.expert/explorer/testnet/tx/cc687b479c3a23af3edf254293740765be6e33c6b65186258e70536955a25a7b)
- `24d878c6…` — [organizer rotates the check-in secret (stale QR revoked)](https://stellar.expert/explorer/testnet/tx/24d878c60cdf99ab10a00a259d2823ee5154787e50fecab2f1a3aa270fd10a2e)
- `f603339b…` — [permissionless settlement: no-show deposit to the attendee, bond returned](https://stellar.expert/explorer/testnet/tx/f603339bc2371de78116c5290d27a9c8ace1d2191fa1da41d408340bc4c7f516)

## Repository layout

```
├── contracts/turnup/        # Soroban contract (Rust) + tests
│   ├── Cargo.toml
│   └── src/{lib.rs, test.rs}
├── web/                     # The app — the ORIGINAL TurnUp frontend, copied
│                            #   bit-for-bit from the Gno.land repository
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
├── scripts/testnet-smoke.sh # full-lifecycle verification against Testnet
├── docs/MIGRATION.md         # what changed from the Gno.land version, and why
└── .env.example              # every variable, documented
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

# 3. Verify the deployed contract yourself (full lifecycle, 20 checks)
#    (generate throwaway testnet keys, fund them via friendbot, export them)
cd web
bash ../scripts/testnet-smoke.sh
```

Requirements: Rust 1.85+ with the `wasm32v1-none` target, `stellar-cli` ≥ 22 (for deploys and the smoke script), Node 18+.

## Environment variables

See [.env.example](.env.example) for the complete, documented list. Summary: everything is public configuration (network passphrase, RPC/Horizon/friendbot/explorer endpoints, contract id, USDC issuer); **there are no secrets anywhere in this frontend by design**. The app works with zero configuration against the live Testnet deployment; `VITE_TURNUP_CONTRACT_ID` is the only value you must change to point it at your own contract.

## Testing

| Layer | What | Status |
| --- | --- | --- |
| Contract unit/integration | 12 suites: lifecycle, guards, policies + remainder math, bond splits, transfers, replay/nounce, permissionless settle, pagination | ✅ `cargo test` — 12 passed |
| Contract build | `wasm32v1-none` release build | ✅ 73 KB optimized wasm |
| Frontend | 20 suites / 169 tests (vitest, jsdom): hooks, wallet adapter, create/explore/detail/manage/scan journeys, formatting, categorization, preview data + `tsc --strict` + production build | ✅ all green |
| **Live Testnet** | `scripts/testnet-smoke.sh` full product lifecycle against the deployed contract | ✅ **20/20** (with real tx hashes above) |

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
- Organizer editability is limited to descriptive fields (`update_details`); event deletion does not exist by design (financial events are immutable history).

## Credits

TurnUp was originally built as a Gno.land event-deposit product (repository: `Abd00lmalik/turnup`) and has been fully rebuilt, redesigned and redeployed natively on Stellar for **Stellar Hacks: Full Orbit**. The strongest product ideas — deposit-backed RSVPs, instant check-in refunds, permissionless settlement, organizer failure protection — were ported deliberately, with every one of the old platform's failure modes redesigned away (see [docs/MIGRATION.md](docs/MIGRATION.md)).

MIT licensed. Built by [Abd00lmalik](https://github.com/Abd00lmalik).
