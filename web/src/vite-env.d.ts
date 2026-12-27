/// <reference types="vite/client" />

/**
 * Vite build-time environment (see web/src/lib/config.ts for defaults and
 * web/.env.example / .env.example for the documented template). All values
 * are PUBLIC by design — the frontend holds no secrets: it talks to public
 * Stellar endpoints, reads a public contract, and signs through the user's
 * own wallet extension.
 */
interface ImportMetaEnv {
  /** Soroban RPC endpoint (contract reads + transaction submission). */
  readonly VITE_STELLAR_RPC_URL?: string;
  /** Horizon endpoint (account existence checks, XLM balances). */
  readonly VITE_STELLAR_HORIZON_URL?: string;
  /** Testnet faucet for the in-app "Fund account" helper. */
  readonly VITE_STELLAR_FRIENDBOT_URL?: string;
  /** Stellar network passphrase (default: Test SDF Network ; September 2015). */
  readonly VITE_STELLAR_NETWORK_PASSPHRASE?: string;
  /** Human-readable network name for the wallet connection check. */
  readonly VITE_CHAIN_ID?: string;
  /** Deployed TurnUp Soroban contract id (C...) the app talks to. */
  readonly VITE_TURNUP_CONTRACT_ID?: string;
  /** Stellar explorer base URL for transaction/account links. */
  readonly VITE_STELLAR_EXPLORER_URL?: string;
  /** Circle's official USDC issuer account for the selected network. */
  readonly VITE_USDC_ISSUER?: string;
  /** Optional explicit Stellar Asset Contract ids (derived when unset). */
  readonly VITE_XLM_SAC_CONTRACT_ID?: string;
  readonly VITE_USDC_SAC_CONTRACT_ID?: string;
  /** Browser-side Geoapify key for location autocomplete (manual input without it). */
  readonly VITE_GEOAPIFY_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
