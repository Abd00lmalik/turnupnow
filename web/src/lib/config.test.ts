import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * The app must run on the deployed contract out of the box: every config
 * value carries a working built-in default, so a production build with
 * NO environment variables (e.g. a bare Vercel project) reads live data
 * from Stellar Testnet.
 */
describe("runtime config defaults", () => {
  afterEach(() => {
    vi.resetModules();
    vi.unstubAllEnvs();
  });

  it("defaults to the deployed Testnet contract with no env at all", async () => {
    vi.resetModules();
    const { RPC_URL, CHAIN_ID, CONTRACT_ID, NETWORK_PASSPHRASE, USDC_ISSUER } =
      await import("@/lib/config");

    expect(RPC_URL).toBe("https://soroban-testnet.stellar.org");
    expect(CHAIN_ID).toBe("testnet");
    expect(NETWORK_PASSPHRASE).toBe("Test SDF Network ; September 2015");
    expect(USDC_ISSUER).toBe(
      "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    );
    expect(CONTRACT_ID).toMatch(/^C[A-Z2-7]{55}$/);
  });

  it("a custom VITE_TURNUP_CONTRACT_ID overrides the default", async () => {
    vi.resetModules();
    const custom = "C" + "B".repeat(55);
    vi.stubEnv("VITE_TURNUP_CONTRACT_ID", custom);
    const { CONTRACT_ID } = await import("@/lib/config");

    expect(CONTRACT_ID).toBe(custom);
  });

  it("a custom VITE_STELLAR_RPC_URL overrides the default RPC", async () => {
    vi.resetModules();
    vi.stubEnv("VITE_STELLAR_RPC_URL", "https://rpc.example.org");
    const { RPC_URL } = await import("@/lib/config");

    expect(RPC_URL).toBe("https://rpc.example.org");
  });
});
