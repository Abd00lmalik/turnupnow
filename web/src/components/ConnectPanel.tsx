/**
 * Wallet connection panel — real wallets only. Shows the honest state for
 * every failure mode: not installed, locked, rejected, wrong network.
 */
import { useWallet } from "../wallet/WalletContext";
import { Button } from "./ui";

export function ConnectPanel({ compact = false }: { compact?: boolean }) {
  const wallet = useWallet();

  if (wallet.status === "connected" && wallet.address) return null;

  return (
    <div className="panel" style={compact ? { padding: "0.9rem 1rem" } : undefined}>
      {wallet.status === "connecting" ? (
        <div className="fine" style={{ color: "var(--accent)" }}>
          {wallet.detail ?? "Connecting…"}
        </div>
      ) : null}
      {wallet.status !== "connecting" && (
        <>
          <div style={{ fontWeight: 600, marginBottom: "0.4rem" }}>Connect a wallet to continue</div>
          <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
            <Button size="small" onClick={() => void wallet.connectFreighter()}>
              Connect Freighter
            </Button>
            <Button size="small" variant="ghost" onClick={() => void wallet.connectWithModal()}>
              Other wallets…
            </Button>
          </div>
          {wallet.status === "not-installed" ||
          wallet.status === "locked" ||
          wallet.status === "wrong-network" ||
          wallet.status === "rejected" ? (
            <div className="fine" style={{ marginTop: "0.6rem", color: "var(--warn)" }}>
              {wallet.detail}
            </div>
          ) : (
            <div className="fine" style={{ marginTop: "0.6rem" }}>
              Your keys stay in your wallet. TurnUp never sees them, and every
              action asks for your explicit approval.
            </div>
          )}
        </>
      )}
    </div>
  );
}
