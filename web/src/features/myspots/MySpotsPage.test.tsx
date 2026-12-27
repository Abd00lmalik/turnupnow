import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MySpotsPage } from "@/features/myspots/MySpotsPage";
import { ToastProvider } from "@/components/ui/Toast";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import {
  EventStatus,
  EventOutcome,
  ReservationState,
  type ReservationStateValue,
} from "@/lib/stellar/constants";

/**
 * My Spots ownership correctness: the active list comes only from
 * events_by_holder + get_reservation (the authoritative on-chain
 * indexes), and spots the wallet transferred away appear in a separate
 * history section - never as active reservations. This is the exact
 * regression surface of the reported duplicate-spots defect.
 */

const GUEST = "GDYYOR2S7FXO2XUHRTTS7XMIAZCYTYHZIW3TEUHU6HRKT67FRBFESLB7";
const appState = { wallet: { status: "connected" as const, address: GUEST } };
vi.mock("@/lib/wallet/WalletProvider", () => ({ useApp: () => appState }));

const useMyReservations = vi.fn();
const useMySpots = vi.fn();
const useTransferredEventIds = vi.fn();
const useEvents = vi.fn();
vi.mock("@/hooks/useEvents", () => ({
  useMyReservations: () => useMyReservations(),
  useMySpots: () => useMySpots(),
  useTransferredEventIds: () => useTransferredEventIds(),
  useEvents: () => useEvents(),
}));

const NOW = Math.floor(Date.now() / 1000);
const ev = (id: number, over: Partial<EventInfo> = {}): EventInfo => ({
  id,
  name: `Event ${id}`,
  description: "",
  organizer: "G" + "A".repeat(55),
  eventTime: NOW + 3_600,
  location: "Kano",
  onlineDetails: "",
  depositStroops: 5_000_000,
  depositAsset: "XLM",
  depositAssetSac: "C" + "A".repeat(55),
  capacity: 20,
  reservedCount: 5,
  attendeesCount: 0,
  reservationCutoff: NOW - 60,
  checkInOpen: NOW - 3_600,
  endTime: NOW + 3_600,
  policy: 1,
  beneficiary: "",
  bondStroops: 0,
  status: EventStatus.Open,
  outcome: EventOutcome.None,
  locked: true,
  editsUsed: false,
  ...over,
});

const res = (eventId: number, state: ReservationStateValue): MyReservationInfo => ({
  eventId,
  state,
  depositStroops: state === ReservationState.Active ? 5_000_000 : 0,
  holder: GUEST,
  createdAt: NOW - 120,
});

function ui() {
  return (
    <ToastProvider>
      <MemoryRouter initialEntries={["/app/my-spots"]}>
        <Routes>
          <Route path="/app/my-spots" element={<MySpotsPage />} />
          <Route path="/app/events/:eventId" element={<div>event page</div>} />
          <Route path="/app/explore" element={<div>explore</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );
}

beforeEach(() => {
  useMyReservations.mockReset().mockReturnValue({
    data: [],
    isError: false,
    refetch: vi.fn(),
  });
  useMySpots.mockReset().mockReturnValue({ pairs: [], isLoading: false });
  useTransferredEventIds.mockReset().mockReturnValue({ data: [] });
  useEvents.mockReset().mockReturnValue({ data: [] });
});

describe("MySpotsPage ownership sections", () => {
  it("lists active spots and keeps transferred spots in a separate history section", () => {
    const heldEvent = ev(21);
    const goneEvent = ev(35, { name: "Transferred Away Meetup" });
    useMySpots.mockReturnValue({
      pairs: [{ reservation: res(21, ReservationState.Active), event: heldEvent }],
      isLoading: false,
    });
    useTransferredEventIds.mockReturnValue({ data: [35] });
    useEvents.mockReturnValue({ data: [heldEvent, goneEvent] });

    render(ui());

    expect(
      screen.getByRole("heading", { name: "Active spots (1)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Event 21")).toBeInTheDocument();

    expect(
      screen.getByRole("heading", { name: "Transferred spots (1)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Transferred Away Meetup")).toBeInTheDocument();
    /* the transferred event never leaks into the active list */
    expect(
      screen.queryByRole("heading", { name: "Active spots (2)" }),
    ).not.toBeInTheDocument();
  });

  it("a wallet with no reservations but transferred history still sees the history - no phantom active spots", () => {
    const goneEvent = ev(35, { name: "Gone Meetup" });
    useMySpots.mockReturnValue({ pairs: [], isLoading: false });
    useTransferredEventIds.mockReturnValue({ data: [35] });
    useEvents.mockReturnValue({ data: [goneEvent] });

    render(ui());

    expect(
      screen.getByRole("heading", { name: "Transferred spots (1)" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Gone Meetup")).toBeInTheDocument();
    /* no "active" claim anywhere: the empty list is honest */
    expect(
      screen.queryByRole("heading", { name: /Active spots \(1\)/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText(/No active reservations/i),
    ).not.toBeInTheDocument();
  });

  it("explains the transfer rules under the history rows", () => {
    useMySpots.mockReturnValue({ pairs: [], isLoading: false });
    useTransferredEventIds.mockReturnValue({ data: [35] });
    useEvents.mockReturnValue({ data: [ev(35)] });

    render(ui());

    expect(
      screen.getByText(/never be checked in or transferred by you/i),
    ).toBeInTheDocument();
  });
});
