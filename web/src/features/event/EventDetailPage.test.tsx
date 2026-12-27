import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventDetailPage } from "@/features/event/EventDetailPage";
import { ToastProvider } from "@/components/ui/Toast";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import { EventStatus } from "@/lib/stellar/constants";

/**
 * The reservation journey: the modal confirms in the wallet, the
 * pending transaction locks the confirm button (no duplicate
 * submissions), and success/failure is reported from the transaction
 * outcome - never a fabricated success.
 */

const GUEST = "GDYYOR2S7FXO2XUHRTTS7XMIAZCYTYHZIW3TEUHU6HRKT67FRBFESLB7";

const appState = {
  wallet: { status: "connected" as const, address: GUEST },
};
vi.mock("@/lib/wallet/WalletProvider", () => ({ useApp: () => appState }));

/* mutation hooks mocked at their page-facing surface */
const reserveMutate = vi.fn();
let reservePending = false;
/* mutation hooks mocked at their page-facing surface; describeTxError is
   the real classifier so outcome copy stays honest in these tests too */
vi.mock("@/hooks/useMutations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useMutations")>();
  return {
    ...actual,
    useReserve: () => ({
      mutate: reserveMutate,
      isPending: reservePending,
    }),
    useAcceptTransfer: () => ({ isPending: false, mutate: vi.fn() }),
    useOfferTransfer: () => ({ isPending: false, mutate: vi.fn() }),
    useRevokeTransferOffer: () => ({ isPending: false, mutate: vi.fn() }),
  };
});

beforeEach(() => {
  reserveMutate.mockClear();
  reservePending = false;
});

/* data hooks mocked with one open, reserveable event */
const event: EventInfo = {
  id: 5,
  name: "Stellar Builders Meetup",
  description: "",
  organizer: "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN",
  eventTime: 1_900_000_000,
  location: "Lisbon",
  onlineDetails: "",
  depositStroops: 5_000_000,
  depositAsset: "XLM",
  depositAssetSac: "C" + "A".repeat(55),
  capacity: 20,
  reservedCount: 7,
  attendeesCount: 0,
  reservationCutoff: 1_899_900_000,
  checkInOpen: 1_899_999_000,
  endTime: 1_900_005_000,
  policy: 1,
  beneficiary: "",
  bondStroops: 0,
  status: EventStatus.Open,
  outcome: 0,
  locked: true,
  editsUsed: false,
};

vi.mock("@/hooks/useEvents", () => ({
  useEvent: () => ({ data: event, isLoading: false, isError: false }),
  useMySpots: () => ({ pairs: [] as { reservation: MyReservationInfo; event: EventInfo }[] }),
  useIncomingOffer: () => ({ data: null }),
  useSettlementEligible: () => ({ data: false }),
}));

function ui() {
  return (
    <ToastProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/app/events/5"]}>
          <Routes>
            <Route path="/app/events/:eventId" element={<EventDetailPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>
  );
}

function openReserveModal() {
  fireEvent.click(screen.getByRole("button", { name: /reserve spot/i }));
  return screen.findByRole("dialog");
}

describe("EventDetailPage reserve modal", () => {
  it("opens the modal and submits the reserve transaction", async () => {
    render(ui());

    const dialog = await openReserveModal();
    expect(dialog).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /lock 0.5 xlm/i }));
    expect(reserveMutate).toHaveBeenCalledTimes(1);
    expect(reserveMutate.mock.calls[0][0]).toEqual({
      eventId: 5,
      depositStroops: 5_000_000,
      asset: "XLM",
    });
  });

  it("prevents duplicate submissions while the transaction is pending", async () => {
    /* the pending state is read at render time: render with the
       transaction already in flight */
    reservePending = true;
    render(ui());

    await openReserveModal();

    const confirm = screen.getByRole("button", { name: /confirming on-chain/i });
    expect(confirm).toHaveAttribute("aria-busy", "true");
    expect(confirm).toBeDisabled();

    /* a disabled button cannot submit a second transaction */
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(reserveMutate).not.toHaveBeenCalled();
  });

  it("closes the modal with a confirmed-on-chain toast when the tx commits", async () => {
    render(ui());

    await openReserveModal();
    const { getByRole, queryByRole, findByText } = screen;

    fireEvent.click(getByRole("button", { name: /lock 0.5 xlm/i }));
    /* invoke the success callback the mutation mock captured */
    const onSuccess = reserveMutate.mock.calls[0][1].onSuccess as () => void;
    onSuccess();

    await findByText(/confirmed on-chain/i);
    await waitFor(() =>
      expect(queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });

  it("closes the modal and surfaces the contract message when execution fails", async () => {
    render(ui());

    await openReserveModal();
    const { getByRole, queryByRole, findByText } = screen;

    fireEvent.click(getByRole("button", { name: /lock 0.5 xlm/i }));
    const onError = reserveMutate.mock.calls[0][1].onError as (
      e: Error,
    ) => void;
    onError(new Error("turnup: the event is full"));

    await findByText(/turnup: the event is full/i);
    await waitFor(() =>
      expect(queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
});
