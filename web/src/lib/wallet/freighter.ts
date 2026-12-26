/**
 * Freighter wallet adapter - the Stellar replacement for the original
 * Adena adapter, wrapping the official `@stellar/freighter-api` client
 * with the SAME adapter contract the app was built against
 * (installed / connect / pollAccount / change events / sign+submit).
 *
 * Freighter is the reference browser-extension wallet for Stellar
 * (https://freighter.app). Addresses are G… strkeys; transactions are
 * Soroban contract calls on the configured network.
 */

import {
  isConnected as freighterIsConnected,
  requestAccess as freighterRequestAccess,
  getAddress as freighterGetAddress,
  getNetwork as freighterGetNetwork,
  isAllowed as freighterIsAllowed,
  setAllowed as freighterSetAllowed,
  signTransaction as freighterSignTransaction,
} from "@stellar/freighter-api";
import { HORIZON_URL, CHAIN_ID, NETWORK_PASSPHRASE } from "@/lib/config";
import { Horizon } from "@stellar/stellar-sdk";

/* ------------------------------------------------------------------ */
/* Detection & account                                                 */
/* ------------------------------------------------------------------ */

export function freighterInstalled(): boolean {
  return typeof window !== "undefined";
}

/**
 * Detect whether a Freighter wallet is present in this browser. The
 * extension answers `isConnected` once injected; a slow injection gets a
 * short grace period before being reported as "not installed".
 */
export async function detectFreighter(timeoutMs = 1_200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await freighterIsConnected();
      if (res.isConnected) return true;
      /* isConnected answers { isConnected: false } both when no wallet
         exists and while the extension is still loading; keep polling
         inside the grace window. */
    } catch {
      /* API absent: keep polling. */
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  try {
    const res = await freighterIsConnected();
    return res.isConnected;
  } catch {
    return false;
  }
}

/** User-facing error texts for Freighter's documented error codes. */
const CODE_MESSAGES: Record<string, string> = {
  "-32603": "Freighter is not installed. Get it at https://freighter.app, the standard wallet for Stellar.",
  "4000": "The request was rejected in your wallet.",
  "4001": "Freighter could not process the request.",
};

export interface FreighterErrorShape {
  code?: number;
  message?: string;
}

/** A Freighter error with its machine code, mapped to a friendly message. */
export class WalletError extends Error {
  readonly code: number;
  constructor(e: FreighterErrorShape | undefined) {
    const friendly =
      (e?.code !== undefined ? CODE_MESSAGES[String(e.code)] : undefined) ??
      e?.message ??
      "The wallet returned an error.";
    super(friendly);
    this.name = "WalletError";
    this.code = e?.code ?? 0;
  }
}

/** Thrown when no Freighter extension is available in this browser. */
export class WalletMissingError extends Error {
  constructor() {
    super(
      "Freighter wallet is not installed. Get it at https://freighter.app, the standard wallet for Stellar.",
    );
    this.name = "WalletMissingError";
  }
}

/** Thrown when Freighter reports a network other than the app's. */
export class WalletChainMismatchError extends Error {
  constructor(actual: string, expected: string) {
    super(
      `Your Freighter is on "${actual}" but TurnUp runs on "${expected}". Switch the network inside your wallet and try again.`,
    );
    this.name = "WalletChainMismatchError";
  }
}

/** True when an error means the wallet session is over (extension removed,
 *  site permission revoked, locked wallet, account gone, wrong network).
 *  Transient errors (busy prompt, network hiccup) return false and are
 *  retried by the poll loop. */
export function isSessionEndingError(err: unknown): boolean {
  if (err instanceof WalletMissingError) return true;
  if (err instanceof WalletChainMismatchError) return true;
  return err instanceof WalletError && err.code === -32603;
}

/** Account summary as used by the app: address, balance, network. */
export interface FreighterAccountSummary {
  address: string;
  /** Native XLM balance, integer stroops. */
  balanceStroops?: number;
  networkName: string;
}

/** The network name the app expects ("testnet" | "public"). */
function expectedNetwork(): string {
  return NETWORK_PASSPHRASE.startsWith("Test")
    ? "testnet"
    : NETWORK_PASSPHRASE.startsWith("Pub")
      ? "public"
      : CHAIN_ID;
}

function assertNetwork(networkPassphrase: string | undefined, network: string | undefined): void {
  if (networkPassphrase && networkPassphrase !== NETWORK_PASSPHRASE) {
    throw new WalletChainMismatchError(network ?? networkPassphrase, expectedNetwork());
  }
}

/** Native XLM balance via Horizon (integer stroops). */
async function readXlmBalance(address: string): Promise<number | undefined> {
  try {
    const horizon = new Horizon.Server(HORIZON_URL);
    const account = await horizon.loadAccount(address);
    const xlm = account.balances.find(
      (b) => b.asset_type === "native",
    );
    if (!xlm) return undefined;
    const stroops = BigInt(Math.round(Number(xlm.balance) * 10_000_000));
    return Number(stroops);
  } catch {
    return undefined;
  }
}

/** Read the current Freighter account without prompting; null when absent. */
async function currentAccountSummary(): Promise<FreighterAccountSummary | null> {
  const conn = await freighterIsConnected();
  if (!conn.isConnected) throw new WalletMissingError();

  const { address, error } = await freighterGetAddress();
  if (error) throw new WalletError(error);
  if (!address) return null;

  const net = await freighterGetNetwork();
  if (net.error) throw new WalletError(net.error);
  assertNetwork(net.networkPassphrase, net.network);

  const balanceStroops = await readXlmBalance(address);
  return {
    address,
    balanceStroops,
    networkName: net.network ?? expectedNetwork(),
  };
}

/**
 * Connect the real Freighter wallet: extension check -> explicit approval
 * (requestAccess) -> site permission (setAllowed when needed) -> actual
 * account + network check. Every failure mode (not installed, rejected
 * prompt, locked wallet, missing account, wrong network) leaves the app
 * disconnected with a user-facing message. Nothing is ever simulated.
 */
export async function freighterConnect(): Promise<FreighterAccountSummary> {
  const conn = await freighterIsConnected();
  if (!conn.isConnected) throw new WalletMissingError();

  const access = await freighterRequestAccess();
  if (access.error || !access.address) throw new WalletError(access.error);

  const allowed = await freighterIsAllowed();
  if (!allowed.isAllowed) {
    const after = await freighterSetAllowed();
    if (after.error && after.error.code !== 4000) {
      /* 4000 here means the user dismissed the allow prompt - surface as
         a rejection; other errors are the wallet's own. */
      throw new WalletError(after.error);
    }
    if (after.error) {
      throw new WalletError({ code: 4000, message: "You declined to allow this site in Freighter." });
    }
  }

  const summary = await currentAccountSummary();
  if (!summary) throw new Error("Freighter returned no account.");
  return summary;
}

/** Re-read the connected account for change detection (account switches,
 *  locks, removals). Returns null when the wallet reports no account.
 *  Throws session-ending errors the caller can act on. */
export async function freighterPollAccount(): Promise<FreighterAccountSummary | null> {
  return currentAccountSummary();
}

/**
 * Subscribe to account changes while connected. The freighter-api client
 * exposes no push events; the WalletProvider's poll interval is the
 * backstop, so these are no-op unsubscribers by design (the original
 * Adena adapter followed the same contract when events were unavailable).
 */
export function freighterOnAccountChanged(_cb: (address: string) => void): () => void {
  return () => {};
}

/** Subscribe to network changes (same contract as above). */
export function freighterOnNetworkChanged(_cb: (network: string) => void): () => void {
  return () => {};
}

/* ------------------------------------------------------------------ */
/* Contract calls                                                      */
/* ------------------------------------------------------------------ */

/** One contract invocation, exactly as the app builds them (see
 *  lib/stellar/tx.ts): the target function, its ScVal arguments, and the
 *  optional SAC allowance the SAME transaction must grant first (deposit
 *  or bond escrow - approve + call in one signed transaction). */
export interface ContractCall {
  func: string;
  args: () => Promise<import("@stellar/stellar-sdk").xdr.ScVal[]>;
  /** Optional SAC approve pre-operation: [sac contract, amount stroops]. */
  allowance?: { sac: string; amount: number };
  /** Human label shown by the wallet on the approval prompt. */
  approvalLabel?: string;
}

/**
 * Everything the submit pipeline reported about one broadcast.
 * Freighter only SIGNS; the app sends and confirms through Soroban RPC,
 * so commit evidence (hash + ledger) is always first-class here.
 */
export interface WalletBroadcastResult {
  /** Transaction hash (hex, "" when unknown). */
  hash: string;
  /** Inclusion ledger, 0 when unknown. */
  height: number;
  /** commit = the app observed inclusion and execution success. */
  broadcast: "commit" | "sync" | "unknown";
  /** The signed XDR - consumed by the app's send+confirm step. */
  signedXdr: string;
}

/**
 * Sign one prepared transaction through Freighter. Bounded: a stalled
 * extension must never hang the flow - on expiry the outcome is UNKNOWN
 * (WalletSilentError), never a claimed success or failure.
 */
export const WALLET_TX_TIMEOUT_MS = 150_000;

/** Thrown when the wallet never answers inside the bound. The transaction
 *  may still have been signed or even broadcast by the user later;
 *  callers must report an UNKNOWN state and must never auto-resubmit. */
export class WalletSilentError extends Error {
  constructor() {
    super(
      "The wallet did not report back in time. The approval may still be " +
        "processing - check the event page in a moment before " +
        "trying again.",
    );
    this.name = "WalletSilentError";
  }
}

function rejectAfter<T>(ms: number, make: () => T): Promise<never> {
  return new Promise((_resolve, reject) => {
    setTimeout(() => reject(make()), ms);
  });
}

/** Sign one prepared transaction XDR with the connected Freighter account. */
export async function signWithFreighter(
  preparedXdr: string,
  address: string,
): Promise<string> {
  const signP = freighterSignTransaction(preparedXdr, {
    networkPassphrase: NETWORK_PASSPHRASE,
    address,
  });
  signP.catch(() => {});

  const res = await Promise.race([
    signP,
    rejectAfter(WALLET_TX_TIMEOUT_MS, () => new WalletSilentError()),
  ]);

  if (res.error || !res.signedTxXdr) {
    throw new WalletError(res.error);
  }
  return res.signedTxXdr;
}
