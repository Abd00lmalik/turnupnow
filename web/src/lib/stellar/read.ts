/**
 * Read-only contract access via Soroban RPC simulation.
 * Reads never sign, never broadcast, and use an arbitrary source account
 * (simulation does not require a funded account).
 */
import {
  Account,
  Contract,
  Keypair,
  rpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from "@/lib/config";

export const server = new rpc.Server(RPC_URL);

/** A stable throwaway source account for simulations (never signed). */
const READ_ADDRESS = Keypair.random().publicKey();

/** Simulate one contract call and return the RAW ScVal (for positional
 *  struct decoding - see lib/stellar/views.ts). */
export async function readContractRaw(
  method: string,
  args: xdr.ScVal[] = [],
): Promise<xdr.ScVal> {
  const tx = new TransactionBuilder(new Account(READ_ADDRESS, "0"), {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(CONTRACT_ID).call(method, ...args))
    .setTimeout(0)
    .build();

  const sim = await server.simulateTransaction(tx);
  const anySim = sim as unknown as {
    error?: unknown;
    result?: { retval?: xdr.ScVal };
  };
  if (anySim.error) {
    throw new Error(String(anySim.error));
  }
  if (!anySim.result || !anySim.result.retval) {
    throw new Error("Simulation returned no result");
  }
  return anySim.result.retval;
}

export async function readContract<T = unknown>(
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const { scValToNative } = await import("@/lib/stellar/scval");
  return scValToNative(await readContractRaw(method, args)) as T;
}

/** Latest ledger sequence (used to pick allowance expirations). */
export async function latestLedger(): Promise<number> {
  const res = await server.getLatestLedger();
  return res.sequence;
}

/** Bounded read: rejects after `timeoutMs` so a stalled RPC can never
 *  freeze the UI (the same integrity rule the Gno read layer enforced). */
export async function readContractBounded<T = unknown>(
  method: string,
  args: xdr.ScVal[] = [],
  timeoutMs = 15_000,
): Promise<T> {
  return Promise.race([
    readContract<T>(method, args),
    new Promise<never>((_resolve, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(
              "The Stellar network did not answer in time. This is usually temporary - retrying normally works.",
            ),
          ),
        timeoutMs,
      ),
    ),
  ]);
}
