import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventDetailPage } from "@/features/event/EventDetailPage";
import { ToastProvider } from "@/components/ui/Toast";
import { PreviewProvider } from "@/lib/preview/PreviewProvider";
import type { EventInfo } from "@/lib/types";
import { EventStatus, EventOutcome } from "@/lib/stellar/constants";

/**
 * Event detail reliability: failed reads offer Retry (never an endless
 * skeleton), invalid route ids are rejected up front, the venue shows a
 * Google Maps preview + directions link, and an ended-but-unsettled
 * event is described honestly.
 */

const GUEST = "g1" + "b".repeat(38);
vi.mock("@/lib/wallet/WalletProvider", () => ({
  useApp: () => ({ wallet: { status: "connected" as const, address: GUEST } }),
}));
vi.mock("@/hooks/useMutations", () => ({
  useReserve: () => ({ isPending: false, mutate: vi.fn() }),
  useAcceptTransfer: () => ({ isPending: false, mutate: vi.fn() }),
  useOfferTransfer: () => ({ isPending: false, mutate: vi.fn() }),
  useRevokeTransferOffer: () => ({ isPending: false, mutate: vi.fn() }),
  useSettleEvent: () => ({ isPending: false, mutate: settleMutate }),
  looksLikeAddress: (a: string) => /^G[A-Z2-7]{55}$/.test(a),
}));

const { settleMutate } = vi.hoisted(() => ({ settleMutate: vi.fn() }));

const NOW = Math.floor(Date.now() / 1000);
const event = (over: Partial<EventInfo>): EventInfo => ({
  id: 12,
  name: "Kano Meetup",
  description: "desc",
  organizer: "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN",
  eventTime: NOW + 86_400,
  location: "Bayero University Kano, Gwarzo Rd, Kano 7006, Nigeria",
  onlineDetails: "",
  depositStroops: 5_000_000,
  depositAsset: "XLM",
  depositAssetSac: "C" + "A".repeat(55),
  capacity: 20,
  reservedCount: 5,
  attendeesCount: 0,
  reservationCutoff: NOW + 43_200,
  checkInOpen: NOW + 86_400 - 3_600,
  endTime: NOW + 90_000,
  policy: 1,
  beneficiary: "",
  bondStroops: 0,
  status: EventStatus.Open,
  outcome: EventOutcome.None,
  locked: true,
  editsUsed: false,
  ...over,
});

let eventQuery: {
  data: EventInfo | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: ReturnType<typeof vi.fn>;
};
let spots: unknown[] = [];
/* The contract's participant gate, as the useSettlementEligible hook would
   deliver it: true when the connected wallet has an on-chain participation
   record for the event, false when not, undefined while unreadable. */
let settleEligibility: boolean | undefined;
vi.mock("@/hooks/useEvents", () => ({
  useEvent: () => eventQuery,
  useMySpots: () => ({ pairs: spots }),
  useIncomingOffer: () => ({ data: null }),
  useSettlementEligible: () => ({ data: settleEligibility }),
}));

function ui(path: string) {
  return (
    <PreviewProvider>
      <ToastProvider>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/app/events/:eventId" element={<EventDetailPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>
      </ToastProvider>
    </PreviewProvider>
  );
}

beforeEach(() => {
  settleMutate.mockClear();
  spots = [];
  settleEligibility = false;
  eventQuery = {
    data: event({}),
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  };
});

describe("EventDetailPage reliability", () => {
  it("offers Retry when the event read fails - never an endless skeleton", () => {
    eventQuery.data = undefined;
    eventQuery.isError = true;
    eventQuery.error = new Error("aborted: The operation was aborted");

    render(ui("/app/events/12"));

    expect(screen.getByText(/this event could not be loaded/i)).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    expect(eventQuery.refetch).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid event id up front (no undefined route fetch)", () => {
    render(ui("/app/events/NaN"));
    expect(screen.getByText(/invalid event address/i)).toBeInTheDocument();
  });

  it("shows a not-found state for an unknown-but-valid id", () => {
    eventQuery.data = undefined;
    eventQuery.isError = false;
    render(ui("/app/events/999"));
    expect(screen.getByText(/event not found/i)).toBeInTheDocument();
  });

  it("renders a Google Maps preview and a directions link for the venue", () => {
    render(ui("/app/events/12"));

    const map = screen.getByTitle(/map preview: bayero university/i);
    expect(map).toHaveAttribute(
      "src",
      `https://maps.google.com/maps?q=${encodeURIComponent(
        "Bayero University Kano, Gwarzo Rd, Kano 7006, Nigeria",
      )}&output=embed`,
    );

    const directions = screen.getByRole("link", { name: /get directions/i });
    expect(directions).toHaveAttribute(
      "href",
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        "Bayero University Kano, Gwarzo Rd, Kano 7006, Nigeria",
      )}`,
    );
  });

  it("describes an ended-but-unsettled event as awaiting settlement, never settled", () => {
    eventQuery.data = event({
      status: EventStatus.Open,
      endTime: NOW - 3_600,
      reservationCutoff: NOW - 86_400,
    });
    render(ui("/app/events/12"));

    expect(screen.getByText(/awaiting settlement/i)).toBeInTheDocument();
    expect(screen.queryByText(/^settled/i)).not.toBeInTheDocument();
  });

  it("offers settlement to an eligible participant once the event has ended", () => {
    /* an ended-but-unsettled event the connected wallet PARTICIPATED in:
       the contract's participant gate recognises the wallet, so the card
       and its button render (settlement is participant-triggered) */
    eventQuery.data = event({
      status: EventStatus.CheckInActive,
      endTime: NOW - 3_600,
      reservationCutoff: NOW - 86_400,
    });
    settleEligibility = true;
    render(ui("/app/events/12"));

    expect(
      screen.getByRole("button", { name: /settle this event now/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/you reserved a spot for this event|recognizes your participation/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /settle this event now/i }));
    expect(settleMutate).toHaveBeenCalledWith(12, expect.objectContaining({
      onSuccess: expect.any(Function),
      onError: expect.any(Function),
    }));
  });

  it("offers no settlement to a wallet that is not a participant of the event", () => {
    /* same ended-but-unsettled event, but the connected wallet never
       reserved a spot for it (and transferred nothing away): the
       participant gate keeps the settlement card away entirely */
    eventQuery.data = event({
      status: EventStatus.CheckInActive,
      endTime: NOW - 3_600,
      reservationCutoff: NOW - 86_400,
    });
    settleEligibility = false;
    render(ui("/app/events/12"));

    expect(
      screen.queryByRole("button", { name: /settle this event now/i }),
    ).not.toBeInTheDocument();
    expect(settleMutate).not.toHaveBeenCalled();

    /* an unreadable eligibility read (undefined) must behave the same:
       never offer a settlement the contract would reject */
    settleEligibility = undefined;
    cleanup();
    render(ui("/app/events/12"));
    expect(
      screen.queryByRole("button", { name: /settle this event now/i }),
    ).not.toBeInTheDocument();
  });

  it("offers no settlement while the event is still running", () => {
    eventQuery.data = event({}); /* live event, ends in the future */
    render(ui("/app/events/12"));

    expect(
      screen.queryByRole("button", { name: /settle this event now/i }),
    ).not.toBeInTheDocument();
    expect(settleMutate).not.toHaveBeenCalled();
  });

  it("shows the settlement outcome for a settled event", () => {
    eventQuery.data = event({
      status: EventStatus.Settled,
      outcome: EventOutcome.Completed,
      attendeesCount: 3,
      endTime: NOW - 86_400,
      reservationCutoff: NOW - 172_800,
    });
    render(ui("/app/events/12"));

    expect(screen.getByText(/settled · 3 checked in/i)).toBeInTheDocument();
  });
});

describe("EventDetailPage during lifecycle transitions (no blanking)", () => {
  it("keeps the loaded event on screen when a background refresh fails - only a notice, never a blank page", () => {
    /* The reported bug: the event page went blank exactly when its
       scheduled time arrived (a focus/interval refetch hit a degraded
       RPC). Loaded data must survive the failed refetch. */
    eventQuery.data = event({ status: EventStatus.CheckInActive });
    eventQuery.isError = true;
    eventQuery.error = new Error("The operation was aborted due to timeout");

    render(ui("/app/events/12"));

    /* the content is still there... */
    expect(screen.getByText("Kano Meetup")).toBeInTheDocument();
    expect(screen.getByText(/check-in is live/i)).toBeInTheDocument();
    /* ...with the honest stale notice, */
    expect(screen.getByText(/live refresh paused/i)).toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry" });
    fireEvent.click(retry);
    expect(eventQuery.refetch).toHaveBeenCalled();
  });

  it("shows the check-in interface for an active reservation once the contract activates check-in", () => {
    eventQuery.data = event({ status: EventStatus.CheckInActive });
    spots = [
      {
        reservation: {
          eventId: 12,
          state: 1 /* ReservationState.Active */,
          depositStroops: 5_000_000,
          depositAsset: "XLM",
          depositAssetSac: "C" + "A".repeat(55),
          holder: GUEST,
          createdAt: 1,
        },
        event: event({ status: EventStatus.CheckInActive }),
      },
    ];
    render(ui("/app/events/12"));

    expect(screen.getByText(/check-in is live/i)).toBeInTheDocument();
    expect(screen.getByText(/scan the event qr/i)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /scan to check in/i }),
    ).toBeInTheDocument();
  });
});
