/**
 * Profile — the user's REAL identity on-chain: public key, network,
 * balances read from the SACs, friendbot funding for fresh Testnet
 * accounts, explorer link and disconnect.
 */
import { useEffect, useState } from "react";
import { useWallet } from "../wallet/WalletContext";
import { useBalances } from "../lib/data";
import {
  FRIENDBOT_URL,
  NETWORK_NAME,
  explorerAccount,
} from "../lib/stellar/config";
import { formatAmount, shortAddress } from "../lib/format";
import { useQueryClient } from "@tanstack/react-query";
import { ConnectPanel } from "../components/ConnectPanel";
import { Button, EmptyState, KV, Panel } from "../components/ui";

export function Profile() {
  const wallet = useWallet();
  const { data: balances, isLoading } = useBalances(wallet.address);
  const queryClient = useQueryClient();
  const [funding, setFunding] = useState(false);
  const [funded, setFunded] = useState<boolean | null>(null);

  // Try loading the account from Horizon to decide whether the
  // friendbot button is relevant (Testnet only).
  useEffect(() => {
    let cancelled = false;
    setFunded(null);
    if (wallet.status === "connected" && wallet.address) {
      (async () => {
        const { accountExists } = await import("../lib/stellar/write");
        const exists = await accountExists(wallet.address!);
        if (!cancelled) setFunded(exists);
      })().catch(() => {
        if (!cancelled) setFunded(null);
      });
    }
    return () => {
      cancelled = true;
    };
  }, [wallet.status, wallet.address]);

  const fund = async () => {
    if (!wallet.address) return;
    setFunding(true);
    try {
      await fetch(`${FRIENDBOT_URL}/?addr=${wallet.address}`);
      setFunded(true);
      await queryClient.invalidateQueries();
    } catch {
      /* friendbot hiccup; user can retry */
    } finally {
      setFunding(false);
    }
  };

  if (wallet.status !== "connected") {
    return (
      <div style={{ maxWidth: "40rem" }}>
        <h2>Profile</h2>
        <ConnectPanel />
      </div>
    );
  }

  return (
    <div style={{ maxWidth: "44rem" }}>
      <h2>Profile</h2>
      <div className="grid cols-2">
        <Panel>
          <h3>Wallet</h3>
          <KV k="Kind" v={wallet.kind === "freighter" ? "Freighter" : "Stellar Wallets Kit"} />
          <KV k="Network" v={NETWORK_NAME} />
          <KV
            k="Public key"
            v={
              <a href={explorerAccount(wallet.address ?? "")} target="_blank" rel="noreferrer" className="mono">
                {shortAddress(wallet.address ?? "")}
              </a>
            }
          />
          <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.8rem", flexWrap: "wrap" }}>
            <Button
              size="small"
              variant="ghost"
              onClick={() => void navigator.clipboard.writeText(wallet.address ?? "")}
            >
              Copy full key
            </Button>
            <Button size="small" variant="danger" onClick={() => void wallet.disconnect()}>
              Disconnect
            </Button>
          </div>
        </Panel>
        <Panel>
          <h3>Balances (real, from the chain)</h3>
          {isLoading ? (
            <div className="fine">Reading…</div>
          ) : (
            (balances ?? []).map((b) => (
              <KV key={b.asset} k={b.code} v={formatAmount(b.balance, b.decimals)} />
            ))
          )}
          {funded === false ? (
            <div style={{ marginTop: "0.8rem" }}>
              <div className="fine" style={{ marginBottom: "0.4rem", color: "var(--warn)" }}>
                This account is not funded on {NETWORK_NAME} yet.
              </div>
              <Button size="small" disabled={funding} onClick={() => void fund()}>
                {funding ? "Funding…" : "Fund with Friendbot (Testnet)"}
              </Button>
            </div>
          ) : null}
        </Panel>
      </div>
      <EmptyState>
        TurnUp holds no user data. Everything above is read from the Stellar
        network; nothing here is a mock or a demo value.
      </EmptyState>
    </div>
  );
}
