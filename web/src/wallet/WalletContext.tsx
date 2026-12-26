/**
 * Wallet integration — real wallets only, no mocks, no demo balances.
 *
 *  - Freighter (the reference Stellar wallet) via the official
 *    `@stellar/freighter-api` client: detection (`isConnected`), the
 *    site-permission flow (`isAllowed` / `setAllowedStatus`), explicit
 *    `requestAccess`, live network validation (`getNetwork`), and signing.
 *  - All other compatible wallets (Rabet, xBull, Lobstr, MetaMask, ...)
 *    via the Stellar Wallets Kit's authentication modal.
 *
 * The app shows three honest states — idle / connecting / connected — and
 * explicit "locked", "not installed" and "wrong network" conditions with
 * the user's REAL public key once connected.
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
import {
  isConnected as freighterIsConnected,
  requestAccess as freighterRequestAccess,
  getAddress as freighterGetAddress,
  signTransaction as freighterSignTransaction,
  getNetwork as freighterGetNetwork,
  isAllowed as freighterIsAllowed,
  setAllowed as freighterSetAllowed,
} from "@stellar/freighter-api";
import {
  StellarWalletsKit,
  KitEventType,
} from "@creit.tech/stellar-wallets-kit";
import { defaultModules } from "@creit.tech/stellar-wallets-kit/modules/utils";
import { NETWORK_PASSPHRASE } from "../lib/stellar/config";

export type WalletKind = "freighter" | "kit";

export type WalletStatus =
  | "idle" // nothing connected
  | "connecting" // a connect flow is in progress
  | "connected" // real public key available
  | "locked" // extension detected but locked/refused
  | "not-installed" // no compatible extension found
  | "wrong-network" // connected but on a different network
  | "rejected"; // the user declined the connection

export interface WalletState {
  status: WalletStatus;
  kind: WalletKind | null;
  address: string | null;
  detail: string | null;
}

interface WalletApi extends WalletState {
  connectFreighter: () => Promise<void>;
  connectWithModal: () => Promise<void>;
  disconnect: () => Promise<void>;
  sign: (preparedXdr: string, label: string) => Promise<string>;
}

const STORAGE_KEY = "turnupnow:wallet";
const WalletContext = createContext<WalletApi | null>(null);

// Initialize the kit once (module scope, browser only).
const kitReady = (() => {
  try {
    StellarWalletsKit.init({
      modules: defaultModules(),
      network: NETWORK_PASSPHRASE as unknown as never,
    });
    return true;
  } catch {
    return false;
  }
})();

/** Freighter's error codes worth special copy. */
function freighterErrorDetail(e: { code?: number; message?: string } | undefined): string {
  if (!e) return "Freighter did not respond.";
  if (e.code === 4000) return "You rejected the request in Freighter.";
  if (e.code === -32603) return "Freighter is not installed.";
  return e.message || "Freighter returned an error.";
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>({
    status: "idle",
    kind: null,
    address: null,
    detail: null,
  });
  // The most recent approved address while in a non-connected status
  // (used for the wrong-network state, which still knows the key).
  const pendingAddress = useRef<string | null>(null);

  const persist = useCallback((kind: WalletKind, address: string) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ kind, address }));
    } catch { /* storage unavailable */ }
  }, []);

  const clearPersisted = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch { /* ignore */ }
  }, []);

  // Restore a previous session on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw) as { kind: WalletKind; address: string };
        if (saved.kind === "freighter") {
          const conn = await freighterIsConnected();
          if (!conn.isConnected || conn.error) {
            clearPersisted();
            return;
          }
          const { address, error } = await freighterGetAddress();
          if (error || !address) {
            clearPersisted();
            return;
          }
          const net = await freighterGetNetwork();
          if (!cancelled && net.networkPassphrase !== NETWORK_PASSPHRASE) {
            setState({
              status: "wrong-network",
              kind: "freighter",
              address,
              detail: `Freighter is on ${net.network ?? "another network"}; this app runs on ${
                NETWORK_PASSPHRASE.includes("Test") ? "Testnet" : "Mainnet"
              }. Switch the network in your wallet.`,
            });
            return;
          }
          if (!cancelled) {
            setState({ status: "connected", kind: "freighter", address, detail: null });
          }
        } else if (saved.kind === "kit" && kitReady) {
          const address = await StellarWalletsKit.getAddress()
            .then((r) => r.address)
            .catch(() => null);
          if (!cancelled && address) {
            setState({ status: "connected", kind: "kit", address, detail: null });
          } else if (!cancelled) {
            clearPersisted();
          }
        }
      } catch {
        /* session restore is best-effort */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [clearPersisted]);

  const connectFreighter = useCallback(async () => {
    setState({ status: "connecting", kind: "freighter", address: null, detail: "Opening Freighter…" });
    const conn = await freighterIsConnected();
    if (!conn.isConnected) {
      setState({
        status: "not-installed",
        kind: "freighter",
        address: null,
        detail: "Install the Freighter extension (freighter.app) and unlock it, then try again.",
      });
      return;
    }
    const access = await freighterRequestAccess();
    if (access.error || !access.address) {
      setState({
        status: access.error?.code === 4000 ? "rejected" : "locked",
        kind: "freighter",
        address: null,
        detail: freighterErrorDetail(access.error),
      });
      return;
    }
    // Site permission flow: ask Freighter to allow this site if needed.
    const allowed = await freighterIsAllowed();
    if (!allowed.isAllowed) {
      const after = await freighterSetAllowed();
      if (after.error && after.error.code === 4000) {
        setState({
          status: "rejected",
          kind: "freighter",
          address: null,
          detail: "You declined to allow this site in Freighter.",
        });
        return;
      }
    }
    const net = await freighterGetNetwork();
    if (net.error || net.networkPassphrase !== NETWORK_PASSPHRASE) {
      setState({
        status: "wrong-network",
        kind: "freighter",
        address: access.address,
        detail: `Freighter is on ${net.network ?? "another network"}. Switch it to ${
          NETWORK_PASSPHRASE.includes("Test") ? "Testnet" : "Mainnet"
        } and reconnect.`,
      });
      return;
    }
    persist("freighter", access.address);
    setState({ status: "connected", kind: "freighter", address: access.address, detail: null });
  }, [persist]);

  const connectWithModal = useCallback(async () => {
    if (!kitReady) {
      setState({
        status: "not-installed",
        kind: null,
        address: null,
        detail: "No compatible wallet could be detected in this browser.",
      });
      return;
    }
    setState({ status: "connecting", kind: "kit", address: null, detail: "Pick a wallet…" });
    try {
      const { address } = await StellarWalletsKit.authModal();
      persist("kit", address);
      setState({ status: "connected", kind: "kit", address, detail: null });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const rejected = /reject|cancel|denied|close/i.test(msg);
      setState({
        status: rejected ? "rejected" : "not-installed",
        kind: "kit",
        address: null,
        detail: rejected ? "You closed the wallet picker." : msg,
      });
    }
  }, [persist]);

  const disconnect = useCallback(async () => {
    if (state.kind === "kit") {
      try {
        await StellarWalletsKit.disconnect();
      } catch { /* ignore */ }
    }
    clearPersisted();
    pendingAddress.current = null;
    setState({ status: "idle", kind: null, address: null, detail: null });
  }, [clearPersisted, state.kind]);

  /** Sign with whichever wallet is connected — always a real user approval. */
  const sign = useCallback(
    async (preparedXdr: string, label: string): Promise<string> => {
      if (state.status !== "connected" || !state.address || !state.kind) {
        throw new Error("Connect a wallet first.");
      }
      if (state.kind === "freighter") {
        const res = await freighterSignTransaction(preparedXdr, {
          networkPassphrase: NETWORK_PASSPHRASE,
          address: state.address,
        });
        if (res.error || !res.signedTxXdr) {
          throw Object.assign(
            new Error(freighterErrorDetail(res.error)),
            { name: res.error?.code === 4000 ? "WalletRejectedError" : "Error" },
          );
        }
        return res.signedTxXdr;
      }
      const res = await StellarWalletsKit.signTransaction(preparedXdr, {
        networkPassphrase: NETWORK_PASSPHRASE,
        address: state.address,
      });
      if (!res.signedTxXdr) {
        throw new Error("The wallet did not return a signature.");
      }
      return res.signedTxXdr;
    },
    [state.address, state.kind, state.status],
  );

  // React to wallet-side account switches/disconnects while connected.
  useEffect(() => {
    if (state.kind !== "kit" || !kitReady) return;
    const off = StellarWalletsKit.on(KitEventType.DISCONNECT, () => {
      clearPersisted();
      setState({ status: "idle", kind: null, address: null, detail: null });
    });
    return () => {
      off();
    };
  }, [clearPersisted, state.kind]);

  const api = useMemo<WalletApi>(
    () => ({ ...state, connectFreighter, connectWithModal, disconnect, sign }),
    [state, connectFreighter, connectWithModal, disconnect, sign],
  );

  return <WalletContext.Provider value={api}>{children}</WalletContext.Provider>;
}

export function useWallet(): WalletApi {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}
