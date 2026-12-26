/**
 * ScVal encoding/decoding helpers shared by every contract call.
 * Amounts are integers in the asset's smallest units ("stroops"),
 * exactly as the contract stores them — display conversion happens
 * in `format.ts` using the decimals read from the token contract.
 */
import { Address, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

export const scU32 = (n: number) => nativeToScVal(n, { type: "u32" });
export const scU64 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: "u64" });
export const scI128 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: "i128" });
export const scStr = (s: string) => nativeToScVal(s);
export const scBool = (b: boolean) => nativeToScVal(b);
export const scAddress = (a: string) => Address.fromString(a).toScVal();

/** Option<Address>: Some -> the value itself, None -> scvVoid (Soroban encoding). */
export const scAddressOption = (a: string | null | undefined) =>
  a ? Address.fromString(a).toScVal() : xdr.ScVal.scvVoid();

export { scValToNative };
