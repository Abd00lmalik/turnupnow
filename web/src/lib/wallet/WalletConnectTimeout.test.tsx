import { act, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { AppProvider, CONNECT_TIMEOUT_MS } from "@/lib/wallet/WalletProvider";
/* Pre-load the adapter module so the provider's dynamic import resolves
   immediately (the timeout race must be set up at t=0 under fake timers). */
import "@/lib/wallet/freighter";

/**
 * The wallet connect flow is BOUNDED: a hung Freighter prompt (locked
 * wallet, restarted extension) can no longer leave the button stuck at
 * "Connecting" forever - the state returns to disconnected with an
 * actionable message.
 */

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

vi.mock("@stellar/stellar-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@stellar/stellar-sdk")>();
  return {
    ...actual,
    Horizon: {
      Server: vi.fn(() => ({
        loadAccount: async () => ({
          balances: [{ asset_type: "native", balance: "1.2345" }],
        }),
      })),
    },
  };
});

const ADDR = "G" + "A".repeat(55);

function Shell() {
  /* AppProvider consumes the query client, so the probe renders inside a
     QueryClientProvider (the app nests it the same way). */
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={qc}>
      <AppProvider>
        <ConnectProbe />
      </AppProvider>
    </QueryClientProvider>
  );
}

import { useApp } from "@/lib/wallet/WalletProvider";
function ConnectProbe() {
  const { wallet, connect } = useApp();
  return (
    <div>
      <p data-testid="status">{wallet.status}</p>
      <p data-testid="error">{wallet.error ?? ""}</p>
      <button type="button" onClick={() => void connect()}>
        connect
      </button>
    </div>
  );
}

describe("WalletProvider connect timeout", () => {
  it("returns to disconnected with a message when Freighter never answers", async () => {
    vi.useFakeTimers();
    try {
      /* Freighter present but the approval request never resolves. */
      freighterApi.isConnected.mockResolvedValue({ isConnected: true });
      freighterApi.requestAccess.mockImplementation(() => new Promise(() => {}));

      render(<Shell />);
      act(() => {
        screen.getByRole("button", { name: "connect" }).click();
      });

      /* while waiting, the status is connecting */
      expect(screen.getByTestId("status").textContent).toBe("connecting");

      /* after the bound (CONNECT_TIMEOUT_MS) the flow gives up honestly */
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + 1_000);
      });

      expect(screen.getByTestId("status").textContent).toBe("disconnected");
      expect(screen.getByTestId("error").textContent).toMatch(/did not answer in time/i);
    } finally {
      vi.useRealTimers();
      vi.resetModules();
    }
  });

  it("still connects normally when Freighter answers (no regression)", async () => {
    freighterApi.isConnected.mockResolvedValue({ isConnected: true });
    freighterApi.requestAccess.mockResolvedValue({ address: ADDR, error: undefined });
    freighterApi.isAllowed.mockResolvedValue({ isAllowed: true });
    freighterApi.setAllowed.mockResolvedValue({ error: undefined });
    freighterApi.getAddress.mockResolvedValue({ address: ADDR, error: undefined });
    freighterApi.getNetwork.mockResolvedValue({
      network: "testnet",
      networkPassphrase: "Test SDF Network ; September 2015",
      error: undefined,
    });

    render(<Shell />);
    act(() => {
      screen.getByRole("button", { name: "connect" }).click();
    });

    await waitFor(() =>
      expect(screen.getByTestId("status").textContent).toBe("connected"),
    );
  });
});
