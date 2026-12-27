import { describe, expect, it, vi } from "vitest";
import { validateScan, type ScanGate } from "@/lib/scan/validate";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import {
  EventStatus,
  EventOutcome,
  ReservationState,
  type ReservationStateValue,
} from "@/lib/stellar/constants";

/**
 * The universal QR validation, per scenario. Each gate is faked; the
 * verdicts must match the product spec exactly (A-G plus the stale-QR
 * and already-checked-in refinements).
 */

const WALLET = "GDYYOR2S7FXO2XUHRTTS7XMIAZCYTYHZIW3TEUHU6HRKT67FRBFESLB7";
const NOW = 1_800_000_000;
const SECRET = "tu-secret123";
const PAYLOAD = { eventId: 7, secret: SECRET };

const ev = (over: Partial<EventInfo> = {}): EventInfo => ({
  id: 7,
  name: "Kano Dev Meetup",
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
  status: EventStatus.CheckInActive,
  outcome: EventOutcome.None,
  locked: true,
  editsUsed: false,
  ...over,
});

const res = (state: ReservationStateValue): MyReservationInfo => ({
  eventId: 7,
  state,
  depositStroops: state === ReservationState.Active ? 5_000_000 : 0,
  holder: WALLET,
  createdAt: NOW - 120,
});

function gate(over: Partial<ScanGate> = {}): ScanGate {
  return {
    fetchEvent: vi.fn().mockResolvedValue(ev()),
    fetchReservation: vi.fn().mockResolvedValue(res(ReservationState.Active)),
    fetchTransferredIds: vi.fn().mockResolvedValue([]),
    fetchCurrentQr: vi
      .fn()
      .mockResolvedValue(`turnup://checkin/7/${SECRET}`),
    now: () => NOW,
    ...over,
  };
}

describe("validateScan", () => {
  it("Scenario C: eligible reservation + open check-in + current secret => ready", async () => {
    const v = await validateScan(PAYLOAD, WALLET, gate());
    expect(v).toEqual({ kind: "ready", event: ev(), secret: SECRET });
  });

  it("Scenario E: an id that is not on the chain is unknown", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({ fetchEvent: vi.fn().mockResolvedValue(undefined) }),
    );
    expect(v).toEqual({ kind: "unknown-event", eventId: 7 });
  });

  it("Scenario F: cancelled and settled events are terminal", async () => {
    const cancelled = await validateScan(
      PAYLOAD,
      WALLET,
      gate({ fetchEvent: vi.fn().mockResolvedValue(ev({ status: EventStatus.Cancelled })) }),
    );
    expect(cancelled.kind).toBe("terminal");
    const settled = await validateScan(
      PAYLOAD,
      WALLET,
      gate({ fetchEvent: vi.fn().mockResolvedValue(ev({ status: EventStatus.Settled })) }),
    );
    expect(settled.kind).toBe("terminal");
  });

  it("Scenario D: past end time and unsettled => ended (even with a reservation)", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchEvent: vi.fn().mockResolvedValue(
          ev({ endTime: NOW - 1, status: EventStatus.CheckInActive }),
        ),
      }),
    );
    expect(v.kind).toBe("event-ended");
  });

  it("Scenario A: no reservation and no transfer history => no-reservation", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchReservation: vi.fn().mockResolvedValue(null),
      }),
    );
    expect(v.kind).toBe("no-reservation");
  });

  it("Scenario G: no reservation but the spot was transferred away => transferred-away", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchReservation: vi.fn().mockResolvedValue(null),
        fetchTransferredIds: vi.fn().mockResolvedValue([7, 9]),
      }),
    );
    expect(v.kind).toBe("transferred-away");
  });

  it("an already-checked-in wallet is told so, with no transaction offered", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchReservation: vi
          .fn()
          .mockResolvedValue(res(ReservationState.CheckedIn)),
      }),
    );
    expect(v.kind).toBe("already-checked-in");
  });

  it("a refunded reservation reports inactive", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchReservation: vi
          .fn()
          .mockResolvedValue(res(ReservationState.Refunded)),
      }),
    );
    expect(v.kind).toBe("reservation-inactive");
  });

  it("Scenario B: reserved but check-in not activated => checkin-not-open", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchEvent: vi.fn().mockResolvedValue(ev({ status: EventStatus.Open })),
      }),
    );
    expect(v.kind).toBe("checkin-not-open");
  });

  it("a rotated secret (stale printed QR) is detected via the current payload", async () => {
    const v = await validateScan(
      PAYLOAD,
      WALLET,
      gate({
        fetchCurrentQr: vi
          .fn()
          .mockResolvedValue("turnup://checkin/7/tu-NEWsecret999"),
      }),
    );
    expect(v.kind).toBe("stale-qr");
  });

  it("reads exactly what the verdict needs, in order (event first)", async () => {
    const g = gate();
    await validateScan(PAYLOAD, WALLET, g);
    expect(g.fetchEvent).toHaveBeenCalledWith(7);
    expect(g.fetchReservation).toHaveBeenCalledWith(7, WALLET);
    expect(g.fetchCurrentQr).toHaveBeenCalledWith(7);
    /* the transfer log is only consulted when the wallet holds NO
       reservation - the ready path never pays for it */
    expect(g.fetchTransferredIds).not.toHaveBeenCalled();
  });
});
