/**
 * App navigation with the real wallet state pill.
 */
import { Link, NavLink } from "react-router-dom";
import { useWallet } from "../wallet/WalletContext";
import { shortAddress } from "../lib/format";

export function Nav() {
  const wallet = useWallet();

  return (
    <header className="nav">
      <div className="shell nav-inner">
        <Link to="/app" className="brand">
          <span className="brand-mark">T</span>
          TurnUp
        </Link>
        <nav className="nav-links">
          <NavLink to="/app" end className="nav-link" style={({ isActive }) => ({ })}>
            Explore
          </NavLink>
          <NavLink to="/app/create" className="nav-link">
            Create
          </NavLink>
          <NavLink to="/app/tickets" className="nav-link">
            My tickets
          </NavLink>
          <NavLink to="/app/organizer" className="nav-link">
            Organizer
          </NavLink>
          <NavLink to="/app/profile" className="nav-link">
            {wallet.status === "connected" && wallet.address ? (
              <span className="wallet-pill">
                <span className="dot" />
                {shortAddress(wallet.address)}
              </span>
            ) : (
              <span className="wallet-pill">
                <span className="dot idle" />
                Connect wallet
              </span>
            )}
          </NavLink>
        </nav>
      </div>
    </header>
  );
}
