/**
 * Universal QR-scan validation (scan-then-verify, never blind check-in).
 *
 * The scanner decodes a payload LOCALLY, then this module asks the chain
 * everything that matters - which event, what state, who owns the spot,
 * whether check-in is open - and returns one verdict per scan. Only the
 * "ready" verdict may proceed to a check-in transaction; the contract
 * still re-verifies everything independently (the QR is never trusted as
 * proof of anything).
 *
 * Verdict order (first match wins):
 *   1. unknown-event  - the id is not on this contract/network
 *   2. terminal       - cancelled or settled: check-in is closed
 *   3. event-ended    - past end time and not yet settled
 *   4. wallet has no active reservation:
 *        a. transferred-away - this wallet gave the spot to someone else
 *        b. no-reservation   - never reserved (or history-only)
 *        c. already-checked-in / reservation-inactive
 *   5. checkin-not-open - reserved, but the organizer has not opened
 *      check-in (or the window has not reached check-in open time)
 *   6. stale-qr        - the organizer rotated the secret after this QR
 *                        was printed; the scan would be rejected anyway
 *   7. ready           - proceed to the check-in transaction
 */

import type { EventInfo, MyReservationInfo } from "@/lib/types";
import { EventStatus, ReservationState } from "@/lib/stellar/constants";
import type { CheckInPayload } from "@/lib/stellar/qr";

/** Everything the validator needs from the outside (injected so tests
 *  and preview mode can provide fakes; the live page wires the real
 *  contract reads). */
export interface ScanGate {
  /** Fresh event snapshot from the contract. undefined = unknown id. */
  fetchEvent(eventId: number): Promise<EventInfo | undefined>;
  /** The connected wallet's reservation on the event (null = none). */
  fetchReservation(
    eventId: number,
    wallet: string,
  ): Promise<MyReservationInfo | null>;
  /** Event ids whose spot this wallet transferred away (history log). */
  fetchTransferredIds(wallet: string): Promise<number[]>;
  /** The event's CURRENT check-in QR payload (to detect rotated secrets). */
  fetchCurrentQr(eventId: number): Promise<string>;
  /** Wall-clock now, unix seconds (live: Date.now()/1000). */
  now(): number;
}

export type ScanVerdict =
  | { kind: "unknown-event"; eventId: number }
  | { kind: "terminal"; event: EventInfo }
  | { kind: "event-ended"; event: EventInfo }
  | { kind: "transferred-away"; event: EventInfo }
  | { kind: "no-reservation"; event: EventInfo }
  | { kind: "already-checked-in"; event: EventInfo }
  | { kind: "reservation-inactive"; event: EventInfo }
  | { kind: "checkin-not-open"; event: EventInfo }
  | { kind: "stale-qr"; event: EventInfo }
  | { kind: "ready"; event: EventInfo; secret: string };

/** Classify one decoded payload for one wallet. The payload was already
 *  syntactically parsed (turnup://checkin/<id>/<secret>); a syntactically
 *  invalid code never reaches this function (the caller reports the
 *  invalid-QR copy directly). */
export async function validateScan(
  payload: CheckInPayload,
  wallet: string,
  gate: ScanGate,
): Promise<ScanVerdict> {
  const event = await gate.fetchEvent(payload.eventId);
  if (!event) {
    return { kind: "unknown-event", eventId: payload.eventId };
  }

  /* Terminal states first: cancelled or settled events never check in. */
  if (
    event.status === EventStatus.Cancelled ||
    event.status === EventStatus.Settled
  ) {
    return { kind: "terminal", event };
  }

  /* Past the end time (not yet settled): check-in is closed. */
  if (gate.now() >= event.endTime) {
    return { kind: "event-ended", event };
  }

  /* Reservation ownership is verified against contract state, never
     against the QR payload. */
  const reservation = await gate.fetchReservation(event.id, wallet);
  if (!reservation || reservation.state === ReservationState.None) {
    const transferred = await gate.fetchTransferredIds(wallet);
    return transferred.includes(event.id)
      ? { kind: "transferred-away", event }
      : { kind: "no-reservation", event };
  }
  if (reservation.state === ReservationState.CheckedIn) {
    return { kind: "already-checked-in", event };
  }
  if (reservation.state !== ReservationState.Active) {
    return { kind: "reservation-inactive", event };
  }

  /* The organizer must have activated check-in; the scheduled window
     must have been reached. */
  if (event.status !== EventStatus.CheckInActive) {
    return { kind: "checkin-not-open", event };
  }

  /* A rotated secret makes the printed QR stale: the contract would
     reject it as InvalidCheckinSecret, so say so upfront with the
     meaning ("ask for the new code"), not the error code. */
  const currentQr = await gate.fetchCurrentQr(event.id);
  if (currentQr && !currentQr.endsWith(`/${payload.secret}`)) {
    return { kind: "stale-qr", event };
  }

  return { kind: "ready", event, secret: payload.secret };
}
