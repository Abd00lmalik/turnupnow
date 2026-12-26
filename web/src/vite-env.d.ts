/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Stellar network passphrase the app targets (default: Testnet). */
  readonly VITE_STELLAR_NETWORK_PASSPHRASE: string;
  /** Soroban RPC endpoint used for all contract reads and tx submission. */
  readonly VITE_STELLAR_RPC_URL: string;
  /** Horizon endpoint used for account existence checks and balances. */
  readonly VITE_STELLAR_HORIZON_URL: string;
  /** Testnet faucet used by the "Fund account" button. */
  readonly VITE_STELLAR_FRIENDBOT_URL: string;
  /** Deployed TurnUp Soroban contract ID (C...). */
  readonly VITE_TURNUP_CONTRACT_ID: string;
  /** Stellar explorer base URL used to link transactions and accounts. */
  readonly VITE_STELLAR_EXPLORER_URL: string;
  /** Native XLM Stellar Asset Contract (SAC) id - default constant provided. */
  readonly VITE_XLM_SAC_CONTRACT_ID: string;
  /** Testnet USDC SAC contract id - default constant provided. */
  readonly VITE_USDC_SAC_CONTRACT_ID: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
