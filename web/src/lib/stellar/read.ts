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
import { CONTRACT_ID, NETWORK_PASSPHRASE, RPC_URL } from "./config";

export const server = new rpc.Server(RPC_URL);

/** A stable throwaway source account for simulations (never signed). */
const READ_ADDRESS = Keypair.random().publicKey();

export async function readContract<T = unknown>(
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_ADDRESS, "0"), {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(CONTRACT_ID).call(method, ...args))
    .setTimeout(0)
    .build();

  const sim = await server.simulateTransaction(tx);
  const anySim = sim as unknown as { error?: unknown; result?: { retval?: xdr.ScVal } };
  if (anySim.error) {
    throw new Error(String(anySim.error));
  }
  if (!anySim.result || !anySim.result.retval) {
    throw new Error("Simulation returned no result");
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { scValToNative } = await import("./scval");
  return scValToNative(anySim.result.retval) as T;
}

/**
 * Read a view function from an arbitrary contract (used for SAC token
 * metadata and balances).
 */
export async function readForeignContract<T = unknown>(
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const tx = new TransactionBuilder(new Account(READ_ADDRESS, "0"), {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(0)
    .build();
  const sim = await server.simulateTransaction(tx);
  const anySim = sim as unknown as { error?: unknown; result?: { retval?: xdr.ScVal } };
  if (anySim.error) throw new Error(String(anySim.error));
  if (!anySim.result?.retval) throw new Error("Simulation returned no result");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { scValToNative } = await import("./scval");
  return scValToNative(anySim.result.retval) as T;
}

/** Latest ledger sequence (used to pick allowance expirations). */
export async function latestLedger(): Promise<number> {
  const res = await server.getLatestLedger();
  return res.sequence;
}
