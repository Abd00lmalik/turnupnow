/**
 * Marketing landing page — the product story, on-chain credentials, and the
 * door into the app. Fully static: no chain reads, so it always paints.
 */
import { Link } from "react-router-dom";
import { NETWORK_NAME } from "../lib/stellar/config";
import { Button } from "../components/ui";

export function Landing() {
  return (
    <div className="shell">
      <section className="hero">
        <span className="hero-eyebrow">
          <span className="dot" style={{ width: 7, height: 7 }} /> Live on {NETWORK_NAME} · Soroban smart contract
        </span>
        <h1>
          Show up.
          <br />
          <span className="grad">Get your deposit back.</span>
        </h1>
        <p className="lead">
          TurnUp is event RSVP with skin in the game. Guests lock a real deposit
          in XLM or USDC, check in with a unique on-chain ticket, and get
          refunded the moment they arrive. No-shows fund the people who did
          show up.
        </p>
        <div className="hero-cta">
          <Link to="/app/explore">
            <Button>Browse events →</Button>
          </Link>
          <Link to="/app/create">
            <Button variant="ghost">Host an event</Button>
          </Link>
        </div>
        <div className="hero-meta">
          <span>
            <strong>Instant</strong> refunds at check-in
          </span>
          <span>
            <strong>0</strong> platform custody — deposits live in the contract
          </span>
          <span>
            <strong>Permissionless</strong> settlement, no hostage-taking
          </span>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div className="kicker">How it works</div>
          <h2>Three honest steps</h2>
        </div>
        <div className="steps">
          <div className="card">
            <div className="step-num">1</div>
            <h3>Reserve with a deposit</h3>
            <p className="muted">
              Pick an event and lock the deposit in <strong>XLM</strong> or{" "}
              <strong>USDC</strong>. The escrow is executed by a Soroban
              contract on Stellar — capacity, one-ticket-per-wallet and exact
              amounts are enforced on-chain, never by the website.
            </p>
          </div>
          <div className="card">
            <div className="step-num">2</div>
            <h3>Show up, scan, get paid</h3>
            <p className="muted">
              Your ticket is a unique QR bound to your on-chain reservation.
              The organizer scans it at the door and your deposit refunds{" "}
              <strong>in the same transaction</strong>. A replayed or forged
              QR simply reverts.
            </p>
          </div>
          <div className="card">
            <div className="step-num">3</div>
            <h3>No-shows fund the event</h3>
            <p className="muted">
              When the event settles — permissionlessly, by anyone — the
              no-show deposits go to the attendees, the organizer, or a
              beneficiary, exactly as the organizer chose at creation. If the
              organizer disappears, everyone is refunded.
            </p>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-head">
          <div className="kicker">Built on Stellar</div>
          <h2>Real money rails, not IOUs</h2>
        </div>
        <div className="steps">
          <div className="card">
            <h3>Native assets</h3>
            <p className="muted">
              Deposits are real <span className="asset-chip">XLM</span>
              <span className="asset-chip">USDC</span> held by the contract
              through the Stellar Asset Contract. Balances, decimals and
              refunds all come from the chain itself.
            </p>
          </div>
          <div className="card">
            <h3>Your keys, your wallet</h3>
            <p className="muted">
              Freighter first-class, plus every Stellar wallet you already
              use. TurnUp has no accounts, no passwords, and cannot move a
              thing without your explicit signature.
            </p>
          </div>
          <div className="card">
            <h3>Visible receipts</h3>
            <p className="muted">
              Every action is a Stellar transaction with a public hash, shown
              in the app with an explorer link the moment it is known — and
              tracked until it is definitive.
            </p>
          </div>
        </div>
      </section>

      <section className="section" style={{ textAlign: "center" }}>
        <h2 style={{ maxWidth: "22ch", margin: "0 auto 0.5rem" }}>
          Stop chasing RSVPs that ghost.
        </h2>
        <p className="muted" style={{ maxWidth: "46ch", margin: "0 auto 1.4rem" }}>
          Make attendance the cheapest option. Host your next event with
          deposits that pay people back for being real.
        </p>
        <Link to="/app/create">
          <Button>Create your event</Button>
        </Link>
      </section>

      <footer className="footer">
        <div style={{ display: "flex", justifyContent: "space-between", gap: "1rem", flexWrap: "wrap" }}>
          <span>
            TurnUp — deposit-backed events on Stellar · MIT licensed
          </span>
          <span>
            <Link to="/app/explore">Open the app</Link> ·{" "}
            <a href="https://github.com/Abd00lmalik/turnupnow" target="_blank" rel="noreferrer">
              Source on GitHub
            </a>
          </span>
        </div>
      </footer>
    </div>
  );
}
