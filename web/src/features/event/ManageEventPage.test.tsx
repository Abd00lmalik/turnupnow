import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ManageEventPage } from "@/features/event/ManageEventPage";
import { ToastProvider } from "@/components/ui/Toast";
import { PreviewProvider } from "@/lib/preview/PreviewProvider";
import type { EventInfo } from "@/lib/types";
import { EventStatus } from "@/lib/stellar/constants";

/**
 * Organizer QR management (live): the manage page re-exposes the
 * contract-issued check-in QR, and rotating the secret goes through a real
 * transaction (wallet -> committed) whose success invalidates the QR
 * query so the page shows the NEW payload - the old QR is revoked with
 * clear feedback. Non-organizers never reach these controls.
 */

const ORG = "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN";
const OTHER = "GDYYOR2S7FXO2XUHRTTS7XMIAZCYTYHZIW3TEUHU6HRKT67FRBFESLB7";

const appState = { refresh: vi.fn(),
  wallet: { status: "connected" as const, address: ORG } };
vi.mock("@/lib/wallet/WalletProvider", () => ({ useApp: () => appState }));

/* The wallet tx surface is mocked; error classes are real. Hoisted because
   useMutations imports the wallet module statically, so the mock
   factory runs before the test body - the fns must exist by then. */
const { submitContractTx } = vi.hoisted(() => ({
  submitContractTx: vi.fn(),
}));
vi.mock("@/lib/stellar/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/tx")>();
  return { ...actual, submitContractTx };
});

/* Contract read layer mocked at its views; the QR view returns the old
   secret first and the rotated secret after the invalidation. */
const fetchEventLive = vi.fn();
const fetchEventQRLive = vi.fn();
const fetchMyReservationsLive = vi.fn();
const fetchSettlementEligibleLive = vi.fn(async (..._a: unknown[]) => false);
vi.mock("@/lib/stellar/views", () => ({
  fetchEventLive: (...a: unknown[]) => fetchEventLive(...a),
  fetchEventQRLive: (...a: unknown[]) => fetchEventQRLive(...a),
  fetchMyReservationsLive: (...a: unknown[]) => fetchMyReservationsLive(...a),
  fetchSettlementEligibleLive: (...a: unknown[]) => fetchSettlementEligibleLive(...a),
}));

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(
      async (payload: string) => `data:image/png;base64,${btoa(payload)}`,
    ),
  },
}));

const NOW = Math.floor(Date.now() / 1000);
const OLD_PAYLOAD = "turnup://checkin/7/tu-oldsecret1";
const NEW_PAYLOAD = "turnup://checkin/7/tu-newsecret1";

const event: EventInfo = {
  id: 7,
  name: "Stellar Builders Meetup",
  description: "",
  organizer: ORG,
  eventTime: NOW + 3_600,
  location: "Lisbon",
  onlineDetails: "",
  depositStroops: 5_000_000,
  depositAsset: "XLM",
  depositAssetSac: "C" + "A".repeat(55),
  capacity: 20,
  reservedCount: 8,
  attendeesCount: 2,
  reservationCutoff: NOW - 3_600,
  checkInOpen: NOW - 1_800,
  endTime: NOW + 7_200,
  policy: 1,
  beneficiary: "",
  bondStroops: 0,
  status: EventStatus.CheckInActive,
  outcome: 0,
  locked: true,
  editsUsed: false,
};

function ui() {
  return (
    <PreviewProvider>
      <ToastProvider>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={["/app/events/7/manage"]}>
            <Routes>
              <Route path="/app/events/:eventId/manage" element={<ManageEventPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ToastProvider>
    </PreviewProvider>
  );
}

beforeEach(() => {
  submitContractTx
    .mockReset()
    .mockResolvedValue({ confirmed: true, hash: "7ac3017c0200ff2e2e7c0706880f8ff34ea3cc3f1b9f4383d0367e7a6f2f0e6b", height: 1_700_000 });
  fetchEventLive.mockReset().mockResolvedValue(event);
  fetchMyReservationsLive.mockReset().mockResolvedValue([]);
  fetchEventQRLive
    .mockReset()
    .mockResolvedValueOnce(OLD_PAYLOAD) /* initial read */
    .mockResolvedValue(NEW_PAYLOAD); /* after the rotation */
});

describe("ManageEventPage organizer QR (live)", () => {
  it("re-exposes the contract-issued check-in QR with save/share actions", async () => {
    render(ui());

    expect(await screen.findByText(OLD_PAYLOAD)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save QR" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share code" })).toBeInTheDocument();
    expect(
      screen.getByText(/rotate secret \(revoke this qr\)/i),
    ).toBeInTheDocument();
  });

  it("rotates the secret through a real transaction and shows the new QR", async () => {
    render(ui());

    await screen.findByText(OLD_PAYLOAD);
    fireEvent.click(
      screen.getByRole("button", { name: /rotate secret \(revoke this qr\)/i }),
    );

    /* the modal explains the revocation and enforces the secret length */
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/stops working immediately/i);
    const rotate = screen.getByRole("button", { name: "Rotate secret" });
    expect(rotate).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/new secret/i), {
      target: { value: "short" },
    });
    expect(screen.getByRole("button", { name: "Rotate secret" })).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/new secret/i), {
      target: { value: "tu-newsecret1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));

    /* the contract entry point received the organizer's new secret */
    await waitFor(() =>
      expect(submitContractTx).toHaveBeenCalledWith(
        expect.objectContaining({
          func: "rotate_checkin_secret",
        }),
      ),
    );
    /* exactly one submission was confirmed before success was shown */
    expect(submitContractTx).toHaveBeenCalledTimes(1);

    /* success feedback: the old QR is revoked... */
    expect(
      await screen.findByText(/Old QR is revoked/i),
    ).toBeInTheDocument();
    /* ...and the page now shows the NEW payload after the refresh */
    await screen.findByText(NEW_PAYLOAD);
    expect(screen.queryByText(OLD_PAYLOAD)).not.toBeInTheDocument();
  });

  it("surfaces the contract's rejection when rotation is not allowed", async () => {
    const { TxExecutionError } = await import("@/lib/stellar/tx");
    submitContractTx.mockRejectedValue(
      new TxExecutionError(
        "The event is terminal and cannot be updated.",
      ),
    );

    render(ui());

    await screen.findByText(OLD_PAYLOAD);
    fireEvent.click(
      screen.getByRole("button", { name: /rotate secret \(revoke this qr\)/i }),
    );
    fireEvent.change(screen.getByLabelText(/new secret/i), {
      target: { value: "tu-newsecret1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));

    expect(
      await screen.findByText(/terminal and cannot be updated/i),
    ).toBeInTheDocument();
    /* the modal closed without any success claim */
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(/Old QR is revoked/i)).not.toBeInTheDocument();
  });

  it("never shows organizer controls to another wallet", async () => {
    appState.wallet.address = OTHER;
    try {
      render(ui());

      expect(
        await screen.findByText(/organizer access only/i),
      ).toBeInTheDocument();
      expect(screen.queryByText(OLD_PAYLOAD)).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /rotate secret/i }),
      ).not.toBeInTheDocument();
    } finally {
      appState.wallet.address = ORG;
    }
  });
});

describe("ManageEventPage one-time edit (live)", () => {
  const openEvent: EventInfo = {
    ...event,
    status: EventStatus.Open,
    endTime: NOW + 172_800,
    reservationCutoff: NOW + 43_200,
    checkInOpen: NOW + 86_400,
  };

  it("shows the remaining allowance and opens the pre-filled edit modal", async () => {
    fetchEventLive.mockReset().mockResolvedValue(openEvent);
    render(ui());

    expect(await screen.findByText("1 edit remaining")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit event" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(/your only edit/i);
    /* current values pre-filled */
    expect(screen.getByLabelText(/event name/i)).toHaveValue(openEvent.name);
    /* nothing changed yet: the sign button stays disabled */
    expect(
      screen.getByRole("button", { name: /sign update/i }),
    ).toBeDisabled();
  });

  it("submits update_event once with the changed fields and confirms", async () => {
    fetchEventLive.mockReset().mockResolvedValue(openEvent);
    render(ui());

    expect(await screen.findByText("1 edit remaining"));
    fireEvent.click(screen.getByRole("button", { name: "Edit event" }));
    await screen.findByRole("dialog");

    fireEvent.change(screen.getByLabelText(/event name/i), {
      target: { value: "Stellar Builders Meetup v2" },
    });
    const signBtn = screen.getByRole("button", { name: /sign update/i });
    expect(signBtn).toBeEnabled();

    fireEvent.click(signBtn);

    await waitFor(() =>
      expect(submitContractTx).toHaveBeenCalledWith(
        expect.objectContaining({ func: "update_event" }),
      ),
    );
    expect(submitContractTx).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(/new schedule is live on-chain/i),
    ).toBeInTheDocument();
  });

  it("an event whose allowance is consumed shows Edit used and no button", async () => {
    fetchEventLive.mockReset().mockResolvedValue({ ...openEvent, editsUsed: true });
    render(ui());

    expect(await screen.findByText("Edit used")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit event" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText(/now final/i)).toBeInTheDocument();
  });

  it("a live (check-in active) event locks editing before the contract is asked", async () => {
    fetchEventLive.mockReset().mockResolvedValue(event); // CheckInActive
    render(ui());

    expect(await screen.findByText("Locked")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit event" }),
    ).not.toBeInTheDocument();
    expect(submitContractTx).not.toHaveBeenCalled();
  });
});
