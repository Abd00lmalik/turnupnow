/**
 * Runtime configuration. Static analysis of the Vite environment with safe
 * defaults for Stellar Testnet. All values are compile-time constants.
 *
 * Every variable has a working built-in default, so a production build
 * (e.g. Vercel with no environment variables at all) runs against the
 * deployed contract out of the box. Setting a variable overrides its
 * default. There are no secrets here by design: an RPC endpoint, a public
 * contract id and public asset issuers.
 */

/** Soroban RPC endpoint - contract reads and transaction submission. */
export const RPC_URL =
  import.meta.env.VITE_STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org";

/** Horizon endpoint - account existence checks and XLM balances. */
export const HORIZON_URL =
  import.meta.env.VITE_STELLAR_HORIZON_URL ??
  "https://horizon-testnet.stellar.org";

/** Testnet faucet for the "Fund account" helper. */
export const FRIENDBOT_URL =
  import.meta.env.VITE_STELLAR_FRIENDBOT_URL ??
  "https://friendbot-testnet.stellar.org";

/** Network passphrase (default: Stellar Testnet). */
export const NETWORK_PASSPHRASE =
  import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE ??
  "Test SDF Network ; September 2015";

/** Human-readable network name for the wallet connection check. */
export const CHAIN_ID =
  import.meta.env.VITE_CHAIN_ID ??
  (NETWORK_PASSPHRASE.startsWith("Test") ? "testnet" : "public");

/**
 * Deployed TurnUp Soroban contract id (C...). Defaults to the live Testnet
 * deployment (transfer accounting + one-time event editing + participant-
 * gated settlement, verified on-chain against contract error codes #37/#38/
 * #39 and exact balance reconciliation); set VITE_TURNUP_CONTRACT_ID to
 * point at your own deployment.
 */
export const CONTRACT_ID =
  import.meta.env.VITE_TURNUP_CONTRACT_ID ??
  "CCBD2ISWC2IDFD33RX43DDRVGSBXP2YBYUONDMTY674ED352MELAQEGC";

/** Stellar explorer base (public). */
export const EXPLORER_URL =
  import.meta.env.VITE_STELLAR_EXPLORER_URL ??
  "https://stellar.expert/explorer/testnet";

/**
 * Circle's official USDC issuer (code USDC):
 *  - Testnet: GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
 *  - Mainnet: GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
 * Override with VITE_USDC_ISSUER for custom deployments.
 */
export const USDC_ISSUER =
  import.meta.env.VITE_USDC_ISSUER ??
  (NETWORK_PASSPHRASE.startsWith("Test")
    ? "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5"
    : "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN");

/**
 * Geoapify key (location autocomplete in the create form). Browser-side
 * BY DESIGN: create it in the Geoapify dashboard, restrict it to your
 * HTTP referrers there and stay in the free daily quota. Empty =
 * autocomplete is unavailable and the location field stays manual.
 */
export const GEOAPIFY_API_KEY: string =
  import.meta.env.VITE_GEOAPIFY_API_KEY ?? "";
