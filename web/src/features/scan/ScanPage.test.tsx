import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ScanPage } from "@/features/scan/ScanPage";
import { ToastProvider } from "@/components/ui/Toast";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import {
  EventStatus,
  EventOutcome,
  ReservationState,
} from "@/lib/stellar/constants";

/**
 * The attendee check-in journey (manual entry, no camera in jsdom):
 * entering the organizer's QR payload now VALIDATES the code against the
 * chain first (event state, reservation ownership, check-in window,
 * secret freshness). Only an all-green result offers "Check in now",
 * and only clicking it submits the transaction. Every scenario carries
 * the exact product copy.
 */

const GUEST = "GDYYOR2S7FXO2XUHRTTS7XMIAZCYTYHZIW3TEUHU6HRKT67FRBFESLB7";

const appState = {
  wallet: { status: "connected" as const, address: GUEST },
};
vi.mock("@/lib/wallet/WalletProvider", () => ({ useApp: () => appState }));

const checkInMutate = vi.fn();
let checkInSuccess = false;
vi.mock("@/hooks/useMutations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/hooks/useMutations")>();
  return {
    ...actual,
    useCheckIn: () => ({
      mutate: checkInMutate,
      isPending: false,
      isSuccess: checkInSuccess,
    }),
  };
});

/* The chain read layer, mocked at its views: the scanner's validation
   consumes exactly these four reads. */
const fetchEventLive = vi.fn();
const fetchReservationLive = vi.fn();
const fetchTransferredEventIdsLive = vi.fn();
const fetchEventQRLive = vi.fn();
vi.mock("@/lib/stellar/views", () => ({
  fetchEventLive: (...a: unknown[]) => fetchEventLive(...a),
  fetchReservationLive: (...a: unknown[]) => fetchReservationLive(...a),
  fetchTransferredEventIdsLive: (...a: unknown[]) =>
    fetchTransferredEventIdsLive(...a),
  fetchEventQRLive: (...a: unknown[]) => fetchEventQRLive(...a),
}));

/* jsdom exposes no camera: the manual fallback is the testable path. */
vi.mock("jsqr", () => ({ default: vi.fn() }));

const NOW = Math.floor(Date.now() / 1000);
const SECRET = "tu-secret123";

const event = (over: Partial<EventInfo> = {}): EventInfo => ({
  id: 7,
  name: "Kano Dev Meetup",
  description: "d",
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
  status: EventStatus.CheckInActive,
  outcome: EventOutcome.None,
  locked: true,
  editsUsed: false,
  ...over,
});

const activeReservation = (): MyReservationInfo => ({
  eventId: 7,
  state: ReservationState.Active,
  depositStroops: 5_000_000,
  holder: GUEST,
  createdAt: NOW - 120,
});

function ui() {
  return (
    <ToastProvider>
      <MemoryRouter initialEntries={["/app/scan"]}>
        <Routes>
          <Route path="/app/scan" element={<ScanPage />} />
          <Route path="/app/my-spots" element={<div>my spots page</div>} />
          <Route path="/app/events/:eventId" element={<div>event page</div>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>
  );
}

function enterCode(code: string) {
  fireEvent.change(screen.getByLabelText(/check-in code/i), {
    target: { value: code },
  });
  fireEvent.click(screen.getByRole("button", { name: "Validate code" }));
}

function readyScenario() {
  fetchEventLive.mockResolvedValue(event());
  fetchReservationLive.mockResolvedValue(activeReservation());
  fetchTransferredEventIdsLive.mockResolvedValue([]);
  fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
}

beforeEach(() => {
  checkInMutate.mockClear();
  checkInSuccess = false;
  fetchEventLive.mockReset();
  fetchReservationLive.mockReset();
  fetchTransferredEventIdsLive.mockReset();
  fetchEventQRLive.mockReset();
});

describe("ScanPage check-in (validate, then act)", () => {
  it("validates an eligible code, then submits the check-in only after confirmation", async () => {
    readyScenario();
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(await screen.findByText(/Ready to check in/i)).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled(); // nothing signed yet

    fireEvent.click(screen.getByRole("button", { name: "Check in now" }));
    expect(checkInMutate).toHaveBeenCalledTimes(1);
    expect(checkInMutate.mock.calls[0][0]).toEqual({
      eventId: 7,
      secret: SECRET,
    });
  });

  it("shows the deposit-refunded success banner on confirmation", async () => {
    readyScenario();
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);
    fireEvent.click(await screen.findByRole("button", { name: "Check in now" }));
    const onSuccess = checkInMutate.mock.calls.at(-1)![1].onSuccess as () => void;
    checkInSuccess = true; /* the committed check-in is chain-visible */
    onSuccess();

    expect(
      await screen.findByText("Checked in: deposit refunded"),
    ).toBeInTheDocument();
    expect(screen.getByText(/View my spots/i)).toBeInTheDocument();
  });

  it("Scenario A: a code for an unreserved event never offers check-in", async () => {
    fetchEventLive.mockResolvedValue(event());
    fetchReservationLive.mockResolvedValue(null);
    fetchTransferredEventIdsLive.mockResolvedValue([]);
    fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText(
        "This QR code belongs to an event you haven't reserved a spot for.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Check in now" }),
    ).not.toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("Scenario B: a reserved event whose check-in is not open shows the scheduled time", async () => {
    fetchEventLive.mockResolvedValue(
      event({ status: EventStatus.Open, checkInOpen: NOW + 1_800 }),
    );
    fetchReservationLive.mockResolvedValue(activeReservation());
    fetchTransferredEventIdsLive.mockResolvedValue([]);
    fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText("Check-in is not open yet"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You have a reservation for this event/i),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("Scenario D: an ended event is reported as ended, never checkable", async () => {
    fetchEventLive.mockResolvedValue(
      event({ status: EventStatus.CheckInActive, endTime: NOW - 60 }),
    );
    fetchReservationLive.mockResolvedValue(activeReservation());
    fetchTransferredEventIdsLive.mockResolvedValue([]);
    fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText("This event has ended"),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("Scenario F: a settled event shows its terminal status and blocks check-in", async () => {
    fetchEventLive.mockResolvedValue(
      event({
        status: EventStatus.Settled,
        outcome: EventOutcome.Completed,
        endTime: NOW - 60,
      }),
    );
    fetchReservationLive.mockResolvedValue(null);
    fetchTransferredEventIdsLive.mockResolvedValue([]);
    fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText("This event is already settled"),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("Scenario G: a transferred-away reservation is rejected with the current-owner rule", async () => {
    fetchEventLive.mockResolvedValue(event());
    fetchReservationLive.mockResolvedValue(null); // no longer the owner
    fetchTransferredEventIdsLive.mockResolvedValue([7]); // ...it was given away
    fetchEventQRLive.mockResolvedValue(`turnup://checkin/7/${SECRET}`);
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText("You no longer hold this spot"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Only the current owner can check in/i),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("Scenario E: an unknown event id is reported as an unrecognized TurnUp code", async () => {
    fetchEventLive.mockResolvedValue(undefined);
    render(ui());

    enterCode("turnup://checkin/999/tu-secret123");

    expect(
      await screen.findByText("Invalid QR code"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/not recognized as a TurnUp event/i),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("a rotated secret surfaces as a stale-QR explanation before any transaction", async () => {
    readyScenario();
    fetchEventQRLive.mockResolvedValue("turnup://checkin/7/tu-NEWsecret999");
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);

    expect(
      await screen.findByText("This QR code is out of date"),
    ).toBeInTheDocument();
    expect(checkInMutate).not.toHaveBeenCalled();
  });

  it("a definite check-in failure lets the user scan again", async () => {
    readyScenario();
    render(ui());

    enterCode(`turnup://checkin/7/${SECRET}`);
    fireEvent.click(await screen.findByRole("button", { name: "Check in now" }));
    const onError = checkInMutate.mock.calls.at(-1)![1].onError as (
      e: Error,
    ) => void;
    onError(
      Object.assign(new Error("The check-in code does not match this event."), {
        name: "TxExecutionError",
      }),
    );

    /* The verdict cleared: the same code can be re-entered (corrected). */
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Check in now" }),
      ).not.toBeInTheDocument(),
    );
    enterCode(`turnup://checkin/7/${SECRET}`);
    fireEvent.click(
      await screen.findByRole("button", { name: "Check in now" }),
    );
    expect(checkInMutate).toHaveBeenCalledTimes(2);
    expect(checkInMutate.mock.calls[1][0]).toEqual({
      eventId: 7,
      secret: SECRET,
    });
  });

  it("rejects malformed manual codes before any validation or transaction", () => {
    render(ui());

    expect(screen.getByRole("button", { name: "Validate code" })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/check-in code/i), {
      target: { value: "https://random.example/qr" },
    });
    expect(screen.getByRole("button", { name: "Validate code" })).toBeDisabled();
    expect(fetchEventLive).not.toHaveBeenCalled();
    expect(checkInMutate).not.toHaveBeenCalled();
  });
});
