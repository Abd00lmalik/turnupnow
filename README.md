# TurnUp — deposit-backed events on Stellar

> Guests stake **XLM or USDC**, show up, and get their deposit back the moment they check in. No-shows fund the event. Everything is enforced by a Soroban smart contract on Stellar — never by this website.

**Tags:** `stellar` · `soroban` · `rust` · `react` · `typescript` · `web3` · `events` · `rsvp` · `xlm` · `usdc` · `freighter` · `blockchain` · `hackathon` · `smart-contracts` · `stellar-hacks`

[![Stellar Testnet](https://img.shields.io/badge/network-Stellar%20Testnet-7c8cf8)](https://stellar.expert/explorer/testnet)
[![Contract](https://img.shields.io/badge/contract-verified%20on--chain-34d399)](https://stellar.expert/explorer/testnet/contract/CB7XDBRS37PECF3HO5K3V5XHIDRIYIQRJGYXHOPNYWYBBZSQS7HBZOQH)
[![License: MIT](https://img.shields.io/badge/license-MIT-8fa0bf)](LICENSE)
[![CI](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml/badge.svg)](https://github.com/Abd00lmalik/turnupnow/actions/workflows/ci.yml)

---

## The problem

Event RSVPs are cheap to break. "Free" tickets have a **no-show rate of 30–50%**: hosts overbook, venues pay for empty seats, and the people who *did* intend to come often can't get in. Meanwhile every centralized RSVP platform keeps both the money and the authority — it decides who gets refunds, holds the deposits, and can disappear with both.

TurnUp is the radical-but-simple fix that was pioneered by its Gno.land predecessor, rebuilt natively for **Stellar** with real money rails:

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
| Check-in | Show the unique ticket QR. | Scan it from the console — the guest's deposit refunds **instantly**, replays are impossible. |
| Settle | Get outcome receipts. | Bond returns; no-show deposits pay out per policy. **Anyone** can call settlement after the event ends. |

### No-show policies (immutable, chosen at creation)

- **Split among attendees** — forfeited deposits are divided between everyone who checked in (remainder to the earliest, deterministic).
- **To the organizer** — the host earns the no-show stakes.
- **To a beneficiary** — route forfeits to any Stellar address (a venue, a charity, a pool).

### Protections that live in the contract

- **Organizer bond** — locked at creation, split among depositors if the organizer cancels or never activates check-in.
- **Organizer-failure protection** — no check-in activation by end time ⇒ every deposit refunded + bond split among holders.
- **Zero-attendance protection** — check-in activated but nobody scanned ⇒ all deposits refunded, policy overridden.
- **Instant check-in refund, anti-replay** — a reservation can be checked in exactly once; a stale or forged ticket reverts.
- **Ticket nonces** — every reservation has a unique on-chain nonce; QR payloads carry only public data (event id + nonce + address), never a secret.

## Architecture

```mermaid
flowchart LR
    subgraph Browser["User's browser (React + Vite + TypeScript)"]
        UI["TurnUp app<br/>Explore · Event · Create · Tickets · Organizer · Profile"]
        TX["Transaction lifecycle engine<br/>(build → prepare → wallet → send → poll → confirm)"]
        WAL["Wallet layer<br/>Freighter (official client)<br/>+ Stellar Wallets Kit (Rabet, xBull, Lobstr, MetaMask…)"]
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
    C-->>G: unique ticket nonce

    Note over O,T: Check-in — deposit refunds instantly
    O->>C: check_in(event, guest, ticket_nonce)
    C->>T: transfer(contract → guest, deposit)
    Note over C: reservation marked CHECKED_IN — replays revert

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
| `reserve` | guest | One-per-wallet, capacity, cutoff enforced on-chain; pulls the deposit; returns the unique ticket nonce. |
| `cancel_reservation` | guest | Before cutoff: refund + free the spot. |
| `offer_transfer` / `revoke_transfer_offer` / `accept_transfer` | holder / receiver | Free spot transfer; deposit liability and ticket nonce move with it; ambiguity (two offers to one wallet) is rejected. |
| `activate_checkin` | organizer (identity checked) | Opens the check-in window. |
| `check_in` | organizer console | Verifies status/window/**ticket nonce**/reservation state; refunds the deposit in the same transaction; replays revert. |
| `cancel_event` | organizer | Refunds every active reservation; bond split among them (remainder to earliest). |
| `settle` | **anyone** | Permissionless after end time: organizer-failure, zero-attendance and no-show paths as described above. |
| `update_details` | organizer | Descriptive edits only; financial fields immutable (and locked after the first reservation). |
| Reads: `get_event`, `list_events`, `get_reservation`, `events_by_organizer`, `events_by_holder`, `incoming_offer`, `event_count` | anyone | Display-safe views (no secrets exist on-chain by design). |

**Security posture:** every state change requires `require_auth()` plus explicit identity checks where semantically required; Soroban execution is atomic and sequential per ledger entry so capacity/escrow cannot race; there is no reentrancy surface (synchronous, revert-on-fail calls); accounting uses checked i128 math and deterministic `Vec` ordering for splits; historical reservations permanently block re-reserving; TTLs are extended on every write.

**Tests:** 12 unit/integration suites in `contracts/turnup/src/test.rs` — full lifecycle, every guard, all three policies with remainder math, bond distribution, transfers, replay/nounce rejection, permissionless settlement, read pagination.

```bash
cd contracts/turnup && cargo test          # 12 passed
cargo build --target wasm32v1-none --release
```

## Assets: real XLM and real USDC

- **XLM** — native asset via its Stellar Asset Contract; the SAC address is **derived at runtime** from the network passphrase (verified live: `symbol() = native`, `decimals() = 7`).
- **USDC** — Circle's official native USDC (`GBBD47IF…FLA5` on Testnet, `GA5ZSEJY…` on Mainnet); the SAC address is derived the same way (verified live: `symbol() = USDC`, `decimals() = 7`).
- Amounts are integers in the asset's smallest unit, exactly as stored; the UI reads `decimals()` from each token contract itself — nothing is hardcoded, so any future SAC asset works.
- Deposits and bonds are pulled via the SAC **allowance flow** (`approve` then `transfer_from` with the contract itself as spender) — the frontend batches approve + action into **one transaction**, so the user signs once and the approval is capped at the exact deposit.

## Wallets (no mocks, no demo balances)

- **Freighter** first-class via the official `@stellar/freighter-api` client: extension detection, the site-permission flow, explicit `requestAccess`, live network validation (`getNetwork`), and signing — with honest states for *locked / not installed / rejected / wrong network*.
- **Every other compatible wallet** through the **Stellar Wallets Kit** modal (Rabet, xBull, Lobstr, MetaMask, Hana, and more).
- Balances are read from the actual SACs; a wallet with zero XLM shows zero. New Testnet accounts get an in-app **Friendbot** funding button.

## Deployed contract (Testnet) & verified transactions

| | |
| --- | --- |
| Contract id | `CB7XDBRS37PECF3HO5K3V5XHIDRIYIQRJGYXHOPNYWYBBZSQS7HBZOQH` |
| Network | Stellar Testnet (`Test SDF Network ; September 2015`) |
| RPC | `https://soroban-testnet.stellar.org` |
| Deployer | `GDZL7SQHH53MZGCQ2EDYPZI25KGER7WW7C4367C6GMKYTOJXLONMSLTP` (throwaway Testnet key, created via Friendbot) |
| Deploy link | [lab.stellar.org/r/testnet/contract/CB7XDBRS…](https://lab.stellar.org/r/testnet/contract/CB7XDBRS37PECF3HO5K3V5XHIDRIYIQRJGYXHOPNYWYBBZSQS7HBZOQH) |

The full product lifecycle was verified **against this deployment** by `scripts/testnet-smoke.sh` — **15/15 checks pass**, covering: bond escrow, deposit escrow, unique ticket nonces, duplicate-reservation rejection, check-in window enforcement, non-organizer rejection, wrong-nonce rejection (#24), instant check-in refund, replay rejection, permissionless settlement, no-show deposit distribution, and bond return. Transactions from the verified lifecycle run, in run order:

- `4857ca1e…` — [contract deployment](https://stellar.expert/explorer/testnet/tx/4857ca1e63cff2716241e52fee70c776ef96c1bd1d12a2c5adf7718d91031d36)
- `ba2a3ee7…` — [organizer bond allowance (`approve`)](https://stellar.expert/explorer/testnet/tx/ba2a3ee7ad775689f70b9c8c50d4122a18a9e7bf290306a8b471ef409d24be07)
- `e7b91ea3…` — [create event with escrowed 2 XLM bond](https://stellar.expert/explorer/testnet/tx/e7b91ea34fb2eb9c189ffb90594dfaaea20e942d9c698c5624505addca723d91)
- `cb7085e4…` / `a8b6fdff…` — [guest deposit allowance + reserve (unique ticket nonce issued)](https://stellar.expert/explorer/testnet/tx/a8b6fdff5300d0971976b95ae7dc03669b4a28ac06e7814073ca04f0e53e2dd9)
- `4498376c…` — [activate check-in](https://stellar.expert/explorer/testnet/tx/4498376c7edef81b5b91e73a4d81882c5031abc214f463f9ecdf4502566c253b)
- `3cfb18f4…` — [check-in: the guest's deposit refunded in the same transaction](https://stellar.expert/explorer/testnet/tx/3cfb18f4d2a2be0d347aca691d8315eb6fccf79fa549ece3c69fd6d193bbc7d2)

## Repository layout

```
├── contracts/turnup/        # Soroban contract (Rust) + tests
│   ├── Cargo.toml
│   └── src/{lib.rs, test.rs}
├── web/                    # The app (React 18 + Vite + TypeScript)
│   ├── src/
│   │   ├── lib/
│   │   │   ├── stellar/    # config, scval codec, reads, write pipeline
│   │   │   ├── tx.tsx     # the transaction lifecycle provider/overlay
│   │   │   ├── data.ts    # TanStack Query layer over contract reads
│   │   │   ├── actions.ts # every on-chain action, typed
│   │   │   ├── ticket.ts  # QR payload codec (unique, secret-free)
│   │   │   └── format.ts  # dates + per-asset amounts
│   │   ├── wallet/        # Freighter + Stellar Wallets Kit integration
│   │   ├── components/     # event card, QR ticket, check-in console, tx overlay…
│   │   └── pages/          # Landing, Explore, EventDetail, Create, Tickets, Organizer, Profile
│   └── vercel.json         # SPA rewrites (used when Root Directory = web)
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

# 3. Verify the deployed contract yourself (full lifecycle, 15 checks)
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
| Frontend | `tsc --strict` + production build | ✅ clean |
| **Live Testnet** | `scripts/testnet-smoke.sh` full product lifecycle against the deployed contract | ✅ **15/15** (with real tx hashes above) |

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
- Camera scanning uses `BarcodeDetector` where available with a `jsQR` fallback and a manual paste path; on browsers without camera access the manual path is the only option.
- Organizer editability is limited to descriptive fields (`update_details`); event deletion does not exist by design (financial events are immutable history).

## Credits

TurnUp was originally built as a Gno.land event-deposit product (repository: `Abd00lmalik/turnup`) and has been fully rebuilt, redesigned and redeployed natively on Stellar for **Stellar Hacks: Full Orbit**. The strongest product ideas — deposit-backed RSVPs, instant check-in refunds, permissionless settlement, organizer failure protection — were ported deliberately, with every one of the old platform's failure modes redesigned away (see [docs/MIGRATION.md](docs/MIGRATION.md)).

MIT licensed. Built by [Abd00lmalik](https://github.com/Abd00lmalik).
