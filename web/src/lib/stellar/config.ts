/**
 * TurnUp — Stellar network configuration.
 *
 * All values are PUBLIC, build-time configuration (VITE_* env vars).
 * There are no secrets in this frontend by design: it talks to a public
 * Soroban RPC, reads a public contract, and signs through the user's own
 * wallet extension. See the repo root `.env.example` for documentation.
 */
import { Asset, Networks, Address, hash, xdr } from "@stellar/stellar-sdk";

const readEnv = (key: string, fallback: string): string => {
  const v = (import.meta.env as Record<string, string | undefined>)[key];
  return v && v.length > 0 ? v : fallback;
};

/** Network passphrase (default: Stellar Testnet). */
export const NETWORK_PASSPHRASE = readEnv(
  "VITE_STELLAR_NETWORK_PASSPHRASE",
  Networks.TESTNET,
);

/** Soroban RPC endpoint — contract reads and transaction submission. */
export const RPC_URL = readEnv("VITE_STELLAR_RPC_URL", "https://soroban-testnet.stellar.org");

/** Horizon endpoint — account existence checks. */
export const HORIZON_URL = readEnv("VITE_STELLAR_HORIZON_URL", "https://horizon-testnet.stellar.org");

/** Testnet faucet for the "Fund account" button. */
export const FRIENDBOT_URL = readEnv("VITE_STELLAR_FRIENDBOT_URL", "https://friendbot-testnet.stellar.org");

/**
 * Deployed TurnUp Soroban contract id (C...). Set VITE_TURNUP_CONTRACT_ID to
 * override; the default points to the live Testnet deployment verified by
 * `scripts/testnet-smoke.sh` (see README "Deployed contract").
 */
export const CONTRACT_ID = readEnv(
  "VITE_TURNUP_CONTRACT_ID",
  "CB7XDBRS37PECF3HO5K3V5XHIDRIYIQRJGYXHOPNYWYBBZSQS7HBZOQH",
);

/** Stellar explorer base (public). */
export const EXPLORER_URL = readEnv(
  "VITE_STELLAR_EXPLORER_URL",
  "https://stellar.expert/explorer/testnet",
);

export const IS_TESTNET = NETWORK_PASSPHRASE === Networks.TESTNET;
export const NETWORK_NAME = IS_TESTNET
  ? "Stellar Testnet"
  : NETWORK_PASSPHRASE === Networks.PUBLIC
    ? "Stellar Mainnet"
    : "Stellar (custom network)";

/**
 * Circle's official USDC issuer. Native USDC on Stellar (code USDC):
 *  - Testnet: GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
 *  - Mainnet: GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
 * Override with VITE_USDC_ISSUER for custom deployments.
 */
export const USDC_ISSUER = readEnv(
  "VITE_USDC_ISSUER",
  IS_TESTNET
    ? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
    : "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
);

/**
 * Derive the Stellar Asset Contract (SAC) address for a classic asset.
 * SAC ids are deterministic per network: sha256 of the networkId +
 * "contract id from asset" preimage. Verified live on Testnet (see
 * README "Assets").
 */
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

/** The native XLM Stellar Asset Contract, derived at runtime. */
export const XLM_SAC_ID = readEnv("VITE_XLM_SAC_CONTRACT_ID", "") || sacIdFromAsset(Asset.native());

/** Circle's native USDC SAC on the current network, derived at runtime. */
export const USDC_SAC_ID =
  readEnv("VITE_USDC_SAC_CONTRACT_ID", "") ||
  sacIdFromAsset(new Asset("USDC", USDC_ISSUER));

export interface AssetInfo {
  /** Short id used by the UI. */
  id: "XLM" | "USDC";
  /** SAC contract address (C...). */
  sac: string;
  /** Display name. */
  name: string;
  code: string;
}

export const SUPPORTED_ASSETS: AssetInfo[] = [
  { id: "XLM", sac: XLM_SAC_ID, name: "Stellar Lumens", code: "XLM" },
  { id: "USDC", sac: USDC_SAC_ID, name: "USD Coin (Circle)", code: "USDC" },
];

export function explorerTx(hashStr: string): string {
  return `${EXPLORER_URL}/tx/${hashStr}`;
}
export function explorerAccount(address: string): string {
  return `${EXPLORER_URL}/account/${address}`;
}

/** Guard: the app cannot function without a contract id. */
export const HAS_CONTRACT = CONTRACT_ID.length > 0;
