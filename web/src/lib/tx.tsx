/**
 * Transaction lifecycle provider — one overlay, one state machine, zero
 * infinite spinners. Every on-chain action in the app goes through
 * `runTx`:
 *
 *   building → preparing → awaiting wallet approval → submitting
 *           → confirming (hash + explorer link) → success / reverted / error
 *
 * After a definitive outcome the query cache is invalidated so the UI
 * reflects the new chain state without a manual refresh. If the app is
 * closed mid-flight, the last hash is persisted and re-polled on the next
 * launch (state recovery), so no outcome is ever lost.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { NETWORK_NAME } from "./stellar/config";
import {
  StillConfirmingError,
  WalletRejectedError,
  describeContractError,
  extractContractErrorCode,
  submitContractTx,
  type TxStage,
} from "./stellar/write";
import type { TxRequest } from "./stellar/write";
import { useWallet } from "../wallet/WalletContext";
import { explorerTx } from "./stellar/config";

const LAST_TX_KEY = "turnupnow:last-tx";

export interface TxStatus {
  id: number;
  title: string;
  stage: TxStage;
  detail: string | null;
  hash: string | null;
  error: string | null;
}

interface TxApi {
  current: TxStatus | null;
  busy: boolean;
  run: (opts: {
    title: string;
    request: Omit<TxRequest, "walletAddress">;
    successMessage?: string;
  }) => Promise<{ hash: string } | null>;
  dismiss: () => void;
}

const TxContext = createContext<TxApi | null>(null);

export function TxProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<TxStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const idRef = useRef(0);
  const queryClient = useQueryClient();
  const wallet = useWallet();

  const patch = useCallback((patch: Partial<TxStatus>) => {
    setCurrent((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const run = useCallback<TxApi["run"]>(
    async ({ title, request, successMessage }) => {
      if (busy) return null;
      if (wallet.status !== "connected" || !wallet.address) {
        setCurrent({
          id: ++idRef.current,
          title,
          stage: "error",
          detail: null,
          hash: null,
          error: "Connect a wallet first.",
        });
        return null;
      }
      setBusy(true);
      const id = ++idRef.current;
      setCurrent({
        id,
        title,
        stage: "building",
        detail: "Loading your account…",
        hash: null,
        error: null,
      });
      try {
        const outcome = await submitContractTx(
          { ...request, walletAddress: wallet.address },
          (xdr, label) => wallet.sign(xdr, label),
          (stage, detail) => {
            setCurrent((prev) =>
              prev && prev.id === id ? { ...prev, stage, detail: detail ?? prev.detail } : prev,
            );
          },
        );
        // Persist the hash briefly for state recovery.
        try {
          localStorage.setItem(
            LAST_TX_KEY,
            JSON.stringify({ hash: outcome.hash, title, at: Date.now() }),
          );
        } catch { /* ignore */ }

        // Confirm BEFORE any refresh: success never gates on reads.
        setCurrent((prev) =>
          prev && prev.id === id
            ? {
                ...prev,
                stage: "success",
                hash: outcome.hash,
                detail: successMessage ?? "Confirmed on-chain.",
                error: null,
              }
            : prev,
        );
        // Refresh every query so the UI reflects the new chain state.
        void queryClient.invalidateQueries();
        return { hash: outcome.hash };
      } catch (e) {
        const err = e as Error & { hash?: string; name?: string };
        const stage: TxStage = err instanceof StillConfirmingError ? "confirming" : "error";
        const isRejection =
          err instanceof WalletRejectedError || err.name === "WalletRejectedError";
        let message: string;
        if (err instanceof StillConfirmingError) {
          message = `Still confirming. It is safe to close this — check ${NETWORK_NAME} in a moment.`;
        } else if (isRejection) {
          message = err.message;
        } else {
          const code = extractContractErrorCode(err.message ?? String(err));
          const raw = err.message ?? String(err);
          message = code !== null ? describeContractError(code) : raw;
        }
        setCurrent((prev) =>
          prev && prev.id === id
            ? {
                ...prev,
                stage,
                hash: err.hash ?? null,
                error: message,
                detail: null,
              }
            : prev,
        );
        return null;
      } finally {
        setBusy(false);
      }
    },
    [busy, queryClient, wallet],
  );

  const dismiss = useCallback(() => setCurrent(null), []);

  // State recovery: re-poll a persisted in-flight tx on load.
  const recovered = useRef(false);
  useEffect(() => {
    if (recovered.current) return;
    recovered.current = true;
    (async () => {
      try {
        const raw = localStorage.getItem(LAST_TX_KEY);
        if (!raw) return;
        const last = JSON.parse(raw) as { hash: string; title: string; at: number };
        if (Date.now() - last.at > 30 * 60_000) {
          localStorage.removeItem(LAST_TX_KEY);
          return;
        }
        const { server } = await import("./stellar/read");
        const res = await server.getTransaction(last.hash);
        if (res.status === "NOT_FOUND") return; // too old / other network
        localStorage.removeItem(LAST_TX_KEY);
        setCurrent({
          id: ++idRef.current,
          title: last.title,
          stage: res.status === "SUCCESS" ? "success" : "reverted",
          detail:
            res.status === "SUCCESS"
              ? "Your last transaction confirmed on-chain."
              : "The transaction was reverted on-chain.",
          hash: last.hash,
          error: res.status === "FAILED" ? "The transaction was reverted on-chain." : null,
        });
        void queryClient.invalidateQueries();
      } catch {
        /* recovery is best-effort */
      }
    })();
  }, [queryClient]);

  const api = useMemo<TxApi>(
    () => ({ current, busy, run, dismiss }),
    [current, busy, run, dismiss],
  );
  return <TxContext.Provider value={api}>{children}</TxContext.Provider>;
}

export function useTx(): TxApi {
  const ctx = useContext(TxContext);
  if (!ctx) throw new Error("useTx must be used inside <TxProvider>");
  return ctx;
}

export { explorerTx };
