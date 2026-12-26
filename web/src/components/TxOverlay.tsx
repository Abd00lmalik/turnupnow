/**
 * The transaction lifecycle overlay. There is no path through this UI that
 * can end in an infinite spinner: every stage is explicit, the hash and
 * explorer link appear the moment they are known, and terminal stages are
 * either success, reverted (with the on-chain reason) or a user error —
 * with an honest "still confirming" outcome if polling exceeds the
 * deadline.
 */
import { useEffect } from "react";
import { useTx } from "../lib/tx";
import { explorerTx } from "../lib/stellar/config";
import { Button } from "./ui";

const STAGE_COPY: Record<string, { icon: string; label: string; spinning: boolean }> = {
  building: { icon: "⟳", label: "Loading account…", spinning: false },
  preparing: { icon: "⟳", label: "Checking the rules on-chain…", spinning: true },
  "awaiting-approval": { icon: "🔔", label: "Approve in your wallet…", spinning: false },
  submitting: { icon: "⟳", label: "Broadcasting to Stellar…", spinning: true },
  confirming: { icon: "⟳", label: "Confirming on-chain…", spinning: true },
  success: { icon: "✓", label: "Confirmed on-chain", spinning: false },
  reverted: { icon: "✕", label: "Reverted on-chain", spinning: false },
  error: { icon: "✕", label: "Not sent", spinning: false },
};

export function TxOverlay() {
  const { current, dismiss } = useTx();

  useEffect(() => {
    if (current && (current.stage === "success" || current.stage === "error") && current.stage === "success") {
      const t = setTimeout(dismiss, 6500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [current, dismiss]);

  if (!current) return null;
  const copy = STAGE_COPY[current.stage] ?? STAGE_COPY.building;
  const terminal = ["success", "reverted", "error"].includes(current.stage);

  return (
    <div className="tx-scrim" role="dialog" aria-modal="true" aria-label="Transaction status">
      <div className="tx-card">
        <div className="tx-stage">
          <div className={`tx-icon${copy.spinning ? " spin" : ""}`}>{copy.icon}</div>
          <div>
            <div className="tx-title">{current.title}</div>
            <div className="tx-detail">
              {current.stage === "error" && current.error
                ? current.error
                : current.stage === "reverted" && current.error
                  ? current.error
                  : current.detail ?? copy.label}
              {current.stage === "confirming" && !current.error ? " (safe to keep this open)" : null}
            </div>
          </div>
        </div>
        {current.hash ? (
          <div className="tx-link">
            <a href={explorerTx(current.hash)} target="_blank" rel="noreferrer">
              View transaction {current.hash.slice(0, 12)}… ↗
            </a>
          </div>
        ) : null}
        <div className="tx-actions">
          {terminal ? (
            <Button variant="ghost" size="small" onClick={dismiss}>
              {current.stage === "success" ? "Done" : "Close"}
            </Button>
          ) : (
            <span className="fine" style={{ alignSelf: "center" }}>
              This dialog closes itself when a definitive status is reached.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
