/**
 * TurnUp transaction lifecycle — the replacement for the old Gno app's
 * #1 failure mode ("succeeded on-chain but the UI spun forever").
 *
 * One explicit state machine drives every on-chain write:
 *
 *   building → preparing → awaiting wallet approval → submitting
 *           → confirming (hash known) → success | reverted | error
 *
 * Design rules (see MIGRATION.md):
 *   1. The transaction HASH returned by sendTransaction is the source of
 *      truth — captured the instant the wallet accepts it, shown with an
 *      explorer link, and polled until a definitive status.
 *   2. Success NEVER gates on follow-up reads: confirmation is decided by
 *      getTransaction(hash), then queries are invalidated to refresh.
 *   3. If polling exceeds the deadline the outcome is surfaced honestly as
 *      "still confirming" with the hash — never a spinner, never a fake
 *      failure, and no automatic resubmission (exactly one tx per intent).
 *   4. Contract rejections surface as mapped, human-readable errors BEFORE
 *      the wallet is even opened (simulation happens in prepare).
 */
import {
  Account,
  Contract,
  Horizon,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { HORIZON_URL, NETWORK_PASSPHRASE } from "./config";
import { server } from "./read";
import { scValToNative } from "./scval";

export type TxStage =
  | "building"
  | "preparing"
  | "awaiting-approval"
  | "submitting"
  | "confirming"
  | "success"
  | "reverted"
  | "error";

export type TxProgress = (stage: TxStage, detail?: string) => void;

export interface TxRequest {
  /** The connected wallet's public key (source account). */
  walletAddress: string;
  /** TurnUp contract method to invoke. */
  method: string;
  /** Encoded ScVal arguments. */
  args: xdr.ScVal[];
  /**
   * Optional operations prepended before the contract call — used for the
   * SAC `approve` operation that authorizes the contract to pull a
   * deposit/bond, so deposit + action happen in ONE signed transaction.
   */
  preOps?: xdr.Operation[];
  /** Human label shown while approving, e.g. "Reserve your spot". */
  approvalLabel: string;
}

export interface TxOutcome {
  hash: string;
  /** Decoded return value (if any). */
  value?: unknown;
}

export class WalletRejectedError extends Error {
  constructor(message = "You rejected the request in your wallet.") {
    super(message);
    this.name = "WalletRejectedError";
  }
}

export class StillConfirmingError extends Error {
  hash: string;
  constructor(hash: string) {
    super("The transaction is still confirming on the network.");
    this.name = "StillConfirmingError";
    this.hash = hash;
  }
}

export class RevertedError extends Error {
  hash: string;
  constructor(message: string, hash: string) {
    super(message);
    this.name = "RevertedError";
    this.hash = hash;
  }
}

export class NotFundedError extends Error {
  constructor(address: string) {
    super(`Account ${address.slice(0, 18)}… is not funded on this network.`);
    this.name = "NotFundedError";
  }
}

/** How long we poll for confirmation before surfacing "still confirming". */
const CONFIRM_DEADLINE_MS = 90_000;
const POLL_INTERVAL_MS = 2_500;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pull `Error(Contract, #N)` out of any stringified RPC/xdr error. */
export function extractContractErrorCode(e: unknown): number | null {
  const text = typeof e === "string" ? e : JSON.stringify(String(e?.toString?.() ?? ""));
  const m = text.match(/Error\(Contract,\s*#(\d+)\)/);
  if (m) return Number(m[1]);
  const m2 = text.match(/#(\d+)/);
  return m2 ? Number(m2[1]) : null;
}

/**
 * Build → simulate/prepare → sign (wallet) → send → poll to definitive status.
 * `sign` receives the prepared XDR and resolves to the signed XDR (or
 * rejects if the user declined).
 */
export async function submitContractTx(
  req: TxRequest,
  sign: (preparedXdr: string, approvalLabel: string) => Promise<string>,
  onProgress: TxProgress = () => {},
): Promise<TxOutcome> {
  // 1. Load the real account (throws if not funded).
  onProgress("building", "Loading your account…");
  let account: Account;
  try {
    account = await server.getAccount(req.walletAddress);
  } catch {
    throw new NotFundedError(req.walletAddress);
  }

  // 2. Build: [optional approve op] + contract call op, one transaction.
  const builder = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  }).setTimeout(0);
  for (const op of req.preOps ?? []) builder.addOperation(op);
  builder.addOperation(
    new Contract(import.meta.env.VITE_TURNUP_CONTRACT_ID as string).call(
      req.method,
      ...req.args,
    ),
  );
  const raw = builder.build();

  // 3. Simulate + attach Soroban resources and auth entries. A contract
  //    rejection surfaces HERE, before the wallet popup.
  onProgress("preparing", "Checking on-chain rules…");
  const prepared = await server.prepareTransaction(raw);

  // 4. Wallet approval — the only step the user must explicitly authorize.
  onProgress("awaiting-approval", req.approvalLabel);
  const preparedXdr = prepared.toXDR();
  const signedXdr = await sign(preparedXdr, req.approvalLabel);
  const signed = new Transaction(signedXdr, NETWORK_PASSPHRASE);

  // 5. Submit — the hash is the source of truth from here on.
  onProgress("submitting", "Broadcasting…");
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") {
    const msg = extractContractErrorCode(sent)
      ? describeContractError(extractContractErrorCode(sent))
      : "The network rejected the transaction.";
    throw new Error(msg);
  }
  const hash = sent.hash;

  // 6. Poll to a definitive status.
  onProgress("confirming", hash);
  const deadline = Date.now() + CONFIRM_DEADLINE_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const res = await server.getTransaction(hash);
    if (res.status === "SUCCESS") {
      const value =
        res.returnValue !== undefined ? scValToNative(res.returnValue) : undefined;
      return { hash, value };
    }
    if (res.status === "FAILED") {
      // Best-effort error extraction from the on-chain result.
      let msg = "The transaction was reverted on-chain.";
      try {
        const text = JSON.stringify((res as unknown as { resultXdr?: { toString(): string } }).resultXdr?.toString() ?? "");
        const code = extractContractErrorCode(text);
        if (code !== null) msg = describeContractError(code);
      } catch {
        /* keep the generic message */
      }
      throw new RevertedError(msg, hash);
    }
    // NOT_FOUND: keep polling.
  }
  throw new StillConfirmingError(hash);
}

/**
 * Build the SAC `approve` operation for the allowance flow (deposit or
 * bond). The user signs it in the SAME transaction as the action, so
 * reserve/create remain single-approval actions.
 */
export async function buildApproveOp(
  userAddress: string,
  sacContractId: string,
  amountStroops: bigint,
): Promise<xdr.Operation> {
  const { latestLedger } = await import("./read");
  const { scAddress, scI128, scU32 } = await import("./scval");
  const sequence = await latestLedger();
  // Generous one-hour window; the allowance is consumed immediately.
  const expiration = sequence + 720;
  return new Contract(sacContractId).call(
    "approve",
    scAddress(userAddress), // from (the user signs)
    scAddress(import.meta.env.VITE_TURNUP_CONTRACT_ID as string), // spender: the TurnUp contract
    scI128(amountStroops),
    scU32(expiration),
  );
}

/** True when the account exists on the network (funded). */
export async function accountExists(address: string): Promise<boolean> {
  const horizon = new Horizon.Server(HORIZON_URL);
  try {
    await horizon.loadAccount(address);
    return true;
  } catch {
    return false;
  }
}

/** User-facing error strings for contract error codes (see contracts lib.rs). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const CONTRACT_ERRORS: Record<number, string> = {
  1: "The event name must not be empty.",
  2: "A physical location or online meeting details are required.",
  3: "The deposit must be a positive amount.",
  4: "Capacity must be between 1 and 500.",
  5: "The event time must be positive and not after the end time.",
  6: "The check-in window must open before the event ends.",
  7: "The reservation cutoff must be in the future.",
  8: "The reservation cutoff must not be after the check-in opening time.",
  9: "The end time must be in the future.",
  10: "Unknown no-show distribution policy.",
  11: "A beneficiary is required (and only allowed) for the beneficiary policy.",
  12: "The bond amount is invalid.",
  13: "The event's accounting limits were exceeded.",
  14: "Event not found.",
  15: "The event is not open for reservations.",
  16: "The reservation deadline has passed.",
  17: "The event is full.",
  18: "This wallet already holds a reservation for the event.",
  19: "You hold no reservation for this event.",
  20: "The reservation is not active (already checked in, refunded or forfeited).",
  21: "Check-in is not active for this event.",
  22: "The event has ended; check-in is closed.",
  23: "The check-in window has not opened yet.",
  24: "That ticket does not match this reservation.",
  25: "Only the organizer can do this.",
  26: "Check-in cannot be activated from the current event state.",
  27: "The event is already settled or cancelled.",
  28: "The event has not ended yet.",
  29: "The event has already ended; settle it instead.",
  30: "Transfers require an open event.",
  31: "A reservation cannot be transferred to its current holder.",
  32: "The receiving wallet already holds a reservation for the event.",
  33: "There is no pending transfer offer.",
  34: "Multiple holders offered to this wallet; ask one of them to revoke.",
  35: "The event is terminal and cannot be updated.",
};

export function describeContractError(code: number | null): string {
  if (code === null) return "The contract rejected the transaction.";
  return CONTRACT_ERRORS[code] ?? `The contract rejected the transaction (error #${code}).`;
}
