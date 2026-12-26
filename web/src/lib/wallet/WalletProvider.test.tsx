import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACCOUNT_POLL_MS,
  AppProvider,
  useApp,
  type AppContextApi,
} from "@/lib/wallet/WalletProvider";

/**
 * The wallet connection is Freighter-only:
 *  - when Freighter is unavailable the app NEVER connects anything in its
 *    place (no simulated wallet, no fabricated address) and reports a clear
 *    install message;
 *  - when Freighter is present the connection uses the actual account after
 *    the explicit approval prompt;
 *  - rejected prompts, missing accounts, network mismatches and account
 *    changes are all handled.
 *
 * `@stellar/freighter-api` is mocked at the exact surface the adapter reads
 * (isConnected / requestAccess / isAllowed / setAllowed / getAddress /
 * getNetwork), and Horizon is mocked for the XLM balance read.
 */

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    Horizon: {
      Server: vi.fn(() => ({
        loadAccount: async () => ({
          balances: [{ asset_type: "native", balance: "2.5" }],
        }),
      })),
    },
  };
});

const freighterApi = vi.hoisted(() => ({
  isConnected: vi.fn(),
  requestAccess: vi.fn(),
  isAllowed: vi.fn(),
  setAllowed: vi.fn(),
  getAddress: vi.fn(),
  getNetwork: vi.fn(),
  signTransaction: vi.fn(),
}));

vi.mock("@stellar/freighter-api", () => ({
  isConnected: (...a: unknown[]) => freighterApi.isConnected(...a),
  requestAccess: (...a: unknown[]) => freighterApi.requestAccess(...a),
  isAllowed: (...a: unknown[]) => freighterApi.isAllowed(...a),
  setAllowed: (...a: unknown[]) => freighterApi.setAllowed(...a),
  getAddress: (...a: unknown[]) => freighterApi.getAddress(...a),
  getNetwork: (...a: unknown[]) => freighterApi.getNetwork(...a),
  signTransaction: (...a: unknown[]) => freighterApi.signTransaction(...a),
}));

/* A present wallet: connected, allowed, on Testnet, with a 2.5 XLM
   balance (the Horizon mock above). */
const ADDR_A = "G" + "A".repeat(55);
const ADDR_B = "G" + "B".repeat(55);
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";

function installPresentWallet(overrides: Partial<typeof freighterApi> = {}) {
  freighterApi.isConnected.mockResolvedValue({ isConnected: true });
  freighterApi.requestAccess.mockResolvedValue({ address: ADDR_A, error: undefined });
  freighterApi.isAllowed.mockResolvedValue({ isAllowed: true });
  freighterApi.setAllowed.mockResolvedValue({ error: undefined });
  freighterApi.getAddress.mockResolvedValue({ address: ADDR_A, error: undefined });
  freighterApi.getNetwork.mockResolvedValue({
    network: "testnet",
    networkPassphrase: TESTNET_PASSPHRASE,
    error: undefined,
  });
  Object.assign(freighterApi, overrides);
}

function resetFreighterMock() {
  freighterApi.isConnected.mockReset();
  freighterApi.requestAccess.mockReset();
  freighterApi.isAllowed.mockReset();
  freighterApi.setAllowed.mockReset();
  freighterApi.getAddress.mockReset();
  freighterApi.getNetwork.mockReset();
}

/* --------------------------------------------------------------- */
/* Probe                                                           */
/* --------------------------------------------------------------- */

let api: AppContextApi;

function Probe() {
  api = useApp();
  return null;
}

function renderProvider(provider = AppProvider) {
  const P = provider;
  /* AppProvider consumes the query client (wallet-scoped cache
     invalidation on account switches), so the probe renders inside a
     fresh QueryClientProvider per test. */
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={qc}>
      <P>
        <Probe />
      </P>
    </QueryClientProvider>,
  );
  return qc;
}

/* --------------------------------------------------------------- */

describe("wallet connection (Freighter only, never a simulated fallback)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetFreighterMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("never connects anything in Freighter's place when the extension is unavailable - stays disconnected with an install message", async () => {
    freighterApi.isConnected.mockResolvedValue({ isConnected: false });

    renderProvider();

    await act(async () => {
      await api.connect();
    });

    expect(api.wallet.status).toBe("disconnected");
    /* Nothing was ever presented as connected: */
    expect(api.wallet.address).toBeUndefined();
    expect(api.wallet.balanceStroops).toBeUndefined();
    /* The user gets a clear message pointing to the install page: */
    expect(api.wallet.error).toMatch(/not installed/i);
    expect(api.wallet.error).toMatch(/freighter\.app/);
  });

  it("connects the actual Freighter account after the explicit approval prompt", async () => {
    installPresentWallet();

    renderProvider();
    await act(async () => {
      await api.connect();
    });

    /* The approval prompt ran: */
    expect(freighterApi.requestAccess).toHaveBeenCalled();
    /* The real account is used - address and balance are the wallet's own
       values, never fabricated: */
    expect(api.wallet.status).toBe("connected");
    expect(api.wallet.address).toBe(ADDR_A);
    expect(api.wallet.balanceStroops).toBe(25_000_000);
    expect(api.wallet.networkName).toBe("testnet");
    expect(api.wallet.error).toBeUndefined();
  });

  it("stays disconnected when the approval prompt is rejected", async () => {
    installPresentWallet({
      requestAccess: vi.fn().mockResolvedValue({
        address: undefined,
        error: { code: 4000, message: "You rejected the request." },
      }),
    });

    renderProvider();
    await act(async () => {
      await api.connect();
    });

    expect(api.wallet.status).toBe("disconnected");
    expect(api.wallet.address).toBeUndefined();
    expect(api.wallet.error).toMatch(/rejected/i);
  });

  it("stays disconnected when Freighter reports no account", async () => {
    installPresentWallet({
      getAddress: vi.fn().mockResolvedValue({ address: "", error: undefined }),
    });

    renderProvider();
    await act(async () => {
      await api.connect();
    });

    expect(api.wallet.status).toBe("disconnected");
    expect(api.wallet.address).toBeUndefined();
    expect(api.wallet.error).toMatch(/no account/i);
  });

  it("stays disconnected with a network-switch message on a network mismatch", async () => {
    installPresentWallet({
      getNetwork: vi.fn().mockResolvedValue({
        network: "mainnet",
        networkPassphrase: "Public Global Stellar Network ; September 2015",
        error: undefined,
      }),
    });

    renderProvider();
    await act(async () => {
      await api.connect();
    });

    expect(api.wallet.status).toBe("disconnected");
    expect(api.wallet.address).toBeUndefined();
    expect(api.wallet.error).toMatch(/switch the network/i);
  });

  it("stays disconnected when the wallet call fails with a transport error", async () => {
    installPresentWallet({
      requestAccess: vi.fn().mockImplementation(() => {
        throw new Error("Extension transport unavailable");
      }),
    });

    renderProvider();
    await act(async () => {
      await api.connect();
    });

    expect(api.wallet.status).toBe("disconnected");
    expect(api.wallet.address).toBeUndefined();
    expect(api.wallet.error).toMatch(/transport unavailable/i);
  });

  it("ignores repeated Connect clicks while a prompt is open (one request at a time)", async () => {
    let release: (() => void) | null = null;
    installPresentWallet({
      requestAccess: vi.fn(
        () =>
          new Promise((resolve) => {
            release = () => resolve({ address: ADDR_A, error: undefined });
          }),
      ),
    });

    renderProvider();
    let first: Promise<void> | null = null;
    await act(async () => {
      first = api.connect();
      /* let the first click reach the (never-resolving) prompt */
      await vi.waitFor(() =>
        expect(freighterApi.requestAccess).toHaveBeenCalledTimes(1),
      );
    });

    /* A second click while the first prompt is still open must be a
       no-op - no second request, no second popup. */
    await act(async () => {
      await api.connect();
    });
    expect(freighterApi.requestAccess).toHaveBeenCalledTimes(1);

    await act(async () => {
      release?.();
      await first;
    });
    expect(api.wallet.status).toBe("connected");
  });
});

describe("account change handling while connected", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    resetFreighterMock();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("follows an account switch inside Freighter", async () => {
    vi.useFakeTimers();
    installPresentWallet();

    renderProvider();
    await act(async () => {
      await api.connect();
    });
    expect(api.wallet.address).toBe(ADDR_A);

    /* The user switches account inside the wallet: */
    freighterApi.getAddress.mockResolvedValue({ address: ADDR_B, error: undefined });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCOUNT_POLL_MS + 100);
    });

    expect(api.wallet.status).toBe("connected");
    expect(api.wallet.address).toBe(ADDR_B);
  });

  it("disconnects with a clear message when the wallet disappears mid-session", async () => {
    vi.useFakeTimers();
    installPresentWallet();

    renderProvider();
    await act(async () => {
      await api.connect();
    });
    expect(api.wallet.status).toBe("connected");

    /* The extension is removed / the site permission is revoked: */
    freighterApi.isConnected.mockResolvedValue({ isConnected: false });
    freighterApi.getAddress.mockResolvedValue({ address: "", error: undefined });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCOUNT_POLL_MS + 100);
    });

    expect(api.wallet.status).toBe("disconnected");
    expect(api.wallet.address).toBeUndefined();
  });

  it("ignores transient poll errors and stays connected", async () => {
    vi.useFakeTimers();
    installPresentWallet();

    renderProvider();
    await act(async () => {
      await api.connect();
    });
    expect(api.wallet.status).toBe("connected");

    /* Busy prompt / hiccup: must not end the session. */
    freighterApi.getAddress.mockImplementationOnce(() => {
      throw new Error("network hiccup");
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ACCOUNT_POLL_MS + 100);
    });

    expect(api.wallet.status).toBe("connected");
    expect(api.wallet.address).toBe(ADDR_A);
    expect(api.wallet.error).toBeUndefined();
  });
});
