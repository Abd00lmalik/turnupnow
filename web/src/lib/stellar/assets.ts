/**
 * Deposit-asset metadata. On-chain, every event's deposit is denominated in
 * a Stellar Asset Contract (SAC) token address; this module maps those
 * addresses to the app's display assets (XLM, USDC) and their decimals.
 *
 * SAC ids are deterministic per network (sha256 over the "contract id from
 * asset" preimage). The two standard networks' ids are pinned as defaults
 * (constants above, verified against the derivation); a custom network
 * passphrase (private deployment) derives them at runtime instead. A
 * different asset address on-chain simply displays its raw address.
 */
import { Asset, hash, Address, xdr } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE, USDC_ISSUER } from "@/lib/config";
import type { AssetCode } from "@/lib/stellar/constants";

const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

/** Pinned SAC ids for the standard networks (deterministic per network). */
const KNOWN_SAC_IDS: Record<string, { xlm: string; usdc: string }> = {
  [TESTNET_PASSPHRASE]: {
    xlm: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    usdc: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
  },
  [MAINNET_PASSPHRASE]: {
    xlm: "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA",
    usdc: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
  },
};

/** Derive the SAC contract address for a classic asset (custom networks). */
export function sacIdFromAsset(asset: Asset): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(NETWORK_PASSPHRASE)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAsset(
        asset.toXdrObject(),
      ),
    }),
  );
  return Address.contract(hash(preimage.toXDR("raw"))).toString();
}

const usdcAsset = new Asset("USDC", USDC_ISSUER);

/** The native XLM SAC for the configured network. */
export const XLM_SAC_ID =
  (import.meta.env.VITE_XLM_SAC_CONTRACT_ID as string | undefined) ||
  KNOWN_SAC_IDS[NETWORK_PASSPHRASE]?.xlm ||
  sacIdFromAsset(Asset.native());

/** Circle's native USDC SAC on the configured network. */
export const USDC_SAC_ID =
  (import.meta.env.VITE_USDC_SAC_CONTRACT_ID as string | undefined) ||
  KNOWN_SAC_IDS[NETWORK_PASSPHRASE]?.usdc ||
  sacIdFromAsset(usdcAsset);

export interface AssetInfo {
  /** Short id used by the UI and the create form. */
  id: AssetCode;
  /** SAC contract address (C...) - matches the contract's deposit_asset. */
  sac: string;
  /** Display name. */
  name: string;
  code: string;
}

/** The assets an organizer can pick a deposit in. */
export const SUPPORTED_ASSETS: AssetInfo[] = [
  { id: "XLM", sac: XLM_SAC_ID, name: "Stellar Lumens", code: "XLM" },
  { id: "USDC", sac: USDC_SAC_ID, name: "USD Coin (Circle)", code: "USDC" },
];

/** Asset info by short id (throws on unknown - a UI programming error). */
export function assetById(id: AssetCode): AssetInfo {
  const found = SUPPORTED_ASSETS.find((a) => a.id === id);
  if (!found) throw new Error(`turnup: unknown asset ${id}`);
  return found;
}

/** Map an on-chain SAC address to the display asset; unknown -> null. */
export function assetBySac(sac: string): AssetInfo | null {
  return SUPPORTED_ASSETS.find((a) => a.sac === sac) ?? null;
}
