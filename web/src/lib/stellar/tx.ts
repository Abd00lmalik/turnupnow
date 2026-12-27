/**
 * Live transaction layer - maps every UI action to its contract entry
 * point with arguments exactly as `contracts/turnup` declares them. This
 * is the Stellar replacement for the Gno.land predecessor's realm-call
 * layer, keeping the same public shapes the hooks consume (TxResult +
 * per-action builders + generateCheckInSecret).
 *
 * No financial rules are computed here; amounts come from contract reads
 * (event.depositStroops).
 *
 * The pipeline per action (one transaction, one operation, one approval):
 *   build (the contract call) -> prepare (on-chain simulation;
 *   a contract rejection surfaces its real reason BEFORE the wallet opens)
 *   -> sign in Freighter -> send to Soroban RPC -> poll to a definitive
 *   status (hash is the source of truth).
 */

import {
  Account,
  Contract,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import {
  CONTRACT_ID,
  NETWORK_PASSPHRASE,
} from "@/lib/config";
import { server } from "@/lib/stellar/read";
import { assetById } from "@/lib/stellar/assets";
import {
  scAddress,
  scAddressOption,
  scI128,
  scStr,
  scU32,
  scU64,
} from "@/lib/stellar/scval";
import type { AssetCode } from "@/lib/stellar/constants";
import {
  signWithFreighter,
  WalletError,
  WalletMissingError,
  WalletSilentError,
} from "@/lib/wallet/freighter";

/** One contract invocation, as the app builds it. Mirrors the Gno.land
 *  predecessor's RealmCall: target function, argument list. Escrowed
 *  funds (deposit or
 *  bond) are pulled by the contract itself via a nested SAC transfer covered
 *  by the user's single signature — no allowance operation is needed because
 *  the Soroban RPC simulates one operation per transaction. */
export interface ContractCall {
  /** Contract function name. */
  func: string;
  /** Encoded ScVal arguments (built lazily; some need a ledger read). */
  args: () => Promise<xdr.ScVal[]>;
  /** Human label for the wallet approval. */
  approvalLabel?: string;
}

export interface TxResult {
  /** Included in a committed ledger AND executed successfully. */
  confirmed: boolean;
  hash: string;
  /** Inclusion ledger (0 when unknown). */
  height: number;
}

/** The transaction was included but the contract rejected it. */
export class TxExecutionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TxExecutionError";
  }
}

/**
 * The transaction was submitted but not observed as included within the
 * confirmation budget. It may still land; the UI must say so honestly and
 * must never claim success or definite failure.
 */
export class TxPendingError extends Error {
  constructor(message = "Still confirming on-chain. Check again in a moment.") {
    super(message);
    this.name = "TxPendingError";
  }
}

/** How long the send+confirm poll may run before surfacing TxPendingError. */
export const TX_CONFIRM_TIMEOUT_MS = 90_000;
export const TX_CONFIRM_INTERVAL_MS = 2_500;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Pull `Error(Contract, #N)` out of any stringified RPC/xdr error. */
export function extractContractErrorCode(e: unknown): number | null {
  const text =
    typeof e === "string" ? e : String((e as { toString?: () => string })?.toString?.() ?? e);
  const m = text.match(/Error\(Contract,\s*#(\d+)\)/);
  if (m) return Number(m[1]);
  const m2 = text.match(/#(\d+)/);
  return m2 ? Number(m2[1]) : null;
}

/** User-facing error strings for contract error codes (see contracts/turnup
 *  src/lib.rs; the text mirrors the original product's messages). */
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
  24: "The check-in code does not match this event.",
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
  36: "The check-in secret must be between 8 and 64 characters.",
  37: "The one-time edit for this event was already used.",
  38: "The event can no longer be edited (check-in has begun).",
  39: "Only a wallet that reserved a spot for this event can settle it.",
};

export function describeContractError(code: number | null): string {
  if (code === null) return "The contract rejected the transaction.";
  return CONTRACT_ERRORS[code] ?? `The contract rejected the transaction (error #${code}).`;
}

/** Map a prepare/simulate failure to the contract's own message when it
 *  carries one (a definite, nothing-landed rejection). */
function prepareFailure(e: unknown): Error {
  const code = extractContractErrorCode(e);
  if (code !== null) return new TxExecutionError(describeContractError(code));
  return new TxExecutionError(
    "The transaction could not be prepared on the network. Check the details and try again.",
  );
}

/** The connected Freighter address (the tx source; throws when none). */
async function currentAddress(): Promise<string> {
  const { getAddress } = await import("@stellar/freighter-api");
  const { address, error } = await getAddress();
  if (error) {
    /* code -32603 means the extension is gone; anything else is the
       wallet's own error. */
    throw error.code === -32603
      ? new WalletMissingError()
      : new WalletError(error);
  }
  if (!address) {
    throw new WalletError({ message: "No account found in Freighter. Create or restore one, then reconnect." });
  }
  return address;
}

/**
 * Execute + confirm one contract call: build -> prepare (the contract's
 * own rejection surfaces here, before the wallet opens) -> sign in the
 * wallet -> send -> poll the hash to a definitive status.
 *
 * Outcomes (the same honesty rules as the original pipeline):
 *  - committed + executed  -> resolves {confirmed: true, hash, height}
 *  - committed + failed    -> throws TxExecutionError (mapped contract reason)
 *  - not observed in time  -> throws TxPendingError (may still land;
 *                            callers must not claim success)
 * A rejection inside the wallet propagates as WalletError; a wallet that
 * never answers within its bound propagates WalletSilentError (UNKNOWN -
 * never a reason to resubmit).
 */
export async function submitContractTx(call: ContractCall): Promise<TxResult> {
  /* 1. The connected account (throws with a clear message when absent). */
  const address = await currentAddress();

  /* 2. Build: [optional SAC approve] + the contract call, one transaction. */
  let account: Account;
  try {
    account = await server.getAccount(address);
  } catch {
    throw new TxExecutionError(
      `Account ${address.slice(0, 8)}… is not funded on this network. Fund it (e.g. with the Testnet faucet) and try again.`,
    );
  }

  /* 2. Build the single-operation transaction: the contract call. */
  const builder = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  }).setTimeout(0);

  builder.addOperation(
    new Contract(CONTRACT_ID).call(call.func, ...(await call.args())),
  );
  const raw = builder.build();

  /* 3. Prepare (simulate): on-chain validation failures surface the real
     contract message BEFORE the wallet is opened. */
  let prepared: Transaction;
  try {
    prepared = await server.prepareTransaction(raw);
  } catch (e) {
    throw prepareFailure(e);
  }

  /* 4. Wallet approval - the only step the user explicitly authorizes. */
  let signedXdr: string;
  try {
    signedXdr = await signWithFreighter(prepared.toXDR(), address);
  } catch (err) {
    if (err instanceof WalletSilentError) throw err;
    if (err instanceof WalletError && err.code === 4000) throw err;
    throw err instanceof WalletError
      ? err
      : new WalletError({ message: err instanceof Error ? err.message : String(err) });
  }
  const signed = new Transaction(signedXdr, NETWORK_PASSPHRASE);

  /* 5. Send - the hash is the source of truth from here on. */
  let hash: string;
  try {
    const sent = await server.sendTransaction(signed);
    if (sent.status === "ERROR" || !sent.hash) {
      const code = extractContractErrorCode(sent);
      throw new TxExecutionError(
        code !== null
          ? describeContractError(code)
          : "The network rejected the transaction. Nothing was changed on-chain.",
      );
    }
    hash = sent.hash;
  } catch (e) {
    if (e instanceof TxExecutionError) throw e;
    throw new TxPendingError(
      "The transaction was signed but could not be submitted to the network. It may still go through - check the event page in a moment before retrying.",
    );
  }

  /* 6. Poll to a definitive status. */
  const deadline = Date.now() + TX_CONFIRM_TIMEOUT_MS;
  for (;;) {
    await sleep(TX_CONFIRM_INTERVAL_MS);
    let res: Awaited<ReturnType<typeof server.getTransaction>>;
    try {
      res = await server.getTransaction(hash);
    } catch {
      /* transient RPC error - keep polling inside the budget */
      if (Date.now() >= deadline) {
        throw new TxPendingError(
          "The transaction is still confirming on-chain. It may take a moment - check the event page again shortly.",
        );
      }
      continue;
    }
    if (res.status === "SUCCESS") {
      return { confirmed: true, hash, height: res.ledger ?? 0 };
    }
    if (res.status === "FAILED") {
      /* Best-effort error extraction from the on-chain result. */
      let msg = "The transaction failed on-chain.";
      try {
        const text = JSON.stringify(
          (res as unknown as { resultXdr?: { toString(): string } }).resultXdr?.toString() ?? "",
        );
        const code = extractContractErrorCode(text);
        if (code !== null) msg = describeContractError(code);
      } catch {
        /* keep the generic message */
      }
      throw new TxExecutionError(msg);
    }
    /* NOT_FOUND: keep polling. */
    if (Date.now() >= deadline) {
      throw new TxPendingError(
        "The transaction is still confirming on-chain. It may take a moment - check the event page again shortly.",
      );
    }
  }
}

/** Outcome of watching a submitted transaction by hash (read-only retry
 *  helper, same contract as the original confirmTransaction). */
export type TxOutcome =
  | { status: "committed"; height: number }
  | { status: "failed"; message: string }
  | { status: "pending" };

export async function confirmTransaction(
  hash: string,
  opts: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<TxOutcome> {
  const timeoutMs = opts.timeoutMs ?? TX_CONFIRM_TIMEOUT_MS;
  const intervalMs = opts.intervalMs ?? TX_CONFIRM_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    let res: Awaited<ReturnType<typeof server.getTransaction>> | null = null;
    try {
      res = await server.getTransaction(hash);
    } catch {
      res = null; /* not visible yet - retry */
    }

    if (res) {
      if (res.status === "SUCCESS") {
        return { status: "committed", height: res.ledger ?? 0 };
      }
      if (res.status === "FAILED") {
        let msg = "The transaction failed on-chain.";
        try {
          const text = JSON.stringify(
            (res as unknown as { resultXdr?: { toString(): string } }).resultXdr?.toString() ?? "",
          );
          const code = extractContractErrorCode(text);
          if (code !== null) msg = describeContractError(code);
        } catch {
          /* keep the generic message */
        }
        return { status: "failed", message: msg };
      }
    }

    if (Date.now() >= deadline) return { status: "pending" };
    await sleep(intervalMs);
  }
}

/* ---- callers (argument shapes mirror the contract signatures) ---- */

/** Reserve: the guest escrows exactly the deposit (from contract data),
 *  in the event's deposit asset; the contract pulls it via nested transfer
 *  in one signed operation. The deposit/asset parameters are kept for
 *  interface parity with the predecessor's RealmCall shape (the contract,
 *  not the app, is the source of truth for the amount actually moved). */
export function txReserve(
  from: string,
  eventId: number,
  _depositStroops: number,
  _asset: AssetCode,
): ContractCall {
  return {
    func: "reserve",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Reserve your spot",
  };
}

export function txOfferTransfer(
  from: string,
  eventId: number,
  toWallet: string,
): ContractCall {
  return {
    func: "offer_transfer",
    args: async () => [scAddress(from), scU32(eventId), scAddress(toWallet)],
    approvalLabel: "Offer your spot",
  };
}

export function txRevokeTransferOffer(
  from: string,
  eventId: number,
): ContractCall {
  return {
    func: "revoke_transfer_offer",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Revoke the offer",
  };
}

export function txAcceptTransfer(from: string, eventId: number): ContractCall {
  return {
    func: "accept_transfer",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Accept the transferred spot",
  };
}

/** CheckIn: the guest scanned the event QR's secret; the refund rides in
 *  the same committed transaction. */
export function txCheckIn(
  from: string,
  eventId: number,
  secret: string,
): ContractCall {
  return {
    func: "check_in",
    args: async () => [scAddress(from), scU32(eventId), scStr(secret)],
    approvalLabel: "Check in and get your deposit back",
  };
}

export function txActivateCheckIn(
  from: string,
  eventId: number,
): ContractCall {
  return {
    func: "activate_checkin",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Open check-in for your event",
  };
}

export function txRotateCheckInSecret(
  from: string,
  eventId: number,
  newSecret: string,
): ContractCall {
  return {
    func: "rotate_checkin_secret",
    args: async () => [scAddress(from), scU32(eventId), scStr(newSecret)],
    approvalLabel: "Rotate the check-in code",
  };
}

export function txCancelEvent(from: string, eventId: number): ContractCall {
  return {
    func: "cancel_event",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Cancel the event and refund everyone",
  };
}

/** The organizer's ONE-TIME event update (update_event): descriptive fields
 *  plus all four schedule timestamps in a single operation. Financial fields
 *  are immutable on-chain and are intentionally absent. */
export interface UpdateEventArgs {
  eventId: number;
  name: string;
  description: string;
  location: string;
  onlineDetails: string;
  eventTime: number;
  reservationCutoff: number;
  checkInOpen: number;
  endTime: number;
}

export function txUpdateEvent(
  from: string,
  a: UpdateEventArgs,
): ContractCall {
  return {
    func: "update_event",
    args: async () => [
      scAddress(from),
      scU32(a.eventId),
      scStr(a.name),
      scStr(a.description),
      scStr(a.location),
      scStr(a.onlineDetails),
      scU64(a.eventTime),
      scU64(a.reservationCutoff),
      scU64(a.checkInOpen),
      scU64(a.endTime),
    ],
    approvalLabel: "Update your event (uses your one edit)",
  };
}

export function txSettle(from: string, eventId: number): ContractCall {
  return {
    func: "settle",
    args: async () => [scAddress(from), scU32(eventId)],
    approvalLabel: "Settle the event",
  };
}

export interface CreateEventArgs {
  name: string;
  description: string;
  eventTime: number;
  location: string;
  onlineDetails: string;
  asset: AssetCode;
  depositStroops: number;
  capacity: number;
  reservationCutoff: number;
  checkInOpen: number;
  endTime: number;
  policy: number;
  beneficiary: string;
  bondStroops: number;
  /** Organizer-chosen shared QR secret (>= 8 chars, generated client-side). */
  checkInSecret: string;
}

/** CreateEvent; the optional bond is escrowed by the contract itself via a
 *  nested transfer covered by the same single signature. */
export function txCreateEvent(from: string, a: CreateEventArgs): ContractCall {
  const info = assetById(a.asset);
  return {
    func: "create_event",
    args: async () => [
      scAddress(from),
      scStr(a.name),
      scStr(a.description),
      scU64(a.eventTime),
      scStr(a.location),
      scStr(a.onlineDetails),
      scAddress(info.sac),
      scI128(a.depositStroops),
      scU32(a.capacity),
      scU64(a.reservationCutoff),
      scU64(a.checkInOpen),
      scU64(a.endTime),
      scU32(a.policy),
      scAddressOption(a.beneficiary || null),
      scI128(a.bondStroops),
      scStr(a.checkInSecret),
    ],
    approvalLabel: "Create your event",
  };
}

/** Generate a high-entropy shared QR secret (the contract only checks
 *  length 8-64). Identical generator to the original product. */
export function generateCheckInSecret(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return (
    "tu-" +
    Array.from(bytes, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 22)
  );
}