/**
 * Contract-facing domain constants - mirrored 1:1 from the TurnUp Soroban
 * contract (`contracts/turnup/src/lib.rs`). The frontend never invents
 * states; it only renders what the contract reports. If these values ever
 * change in the contract, this file must change with them.
 */

/** Event lifecycle status (mirrors the Gno.land predecessor's Event.Status). */
export const EventStatus = {
  None: 0,
  Open: 1,
  CheckInActive: 2,
  Cancelled: 3,
  Settled: 4,
} as const;
export type EventStatusValue = (typeof EventStatus)[keyof typeof EventStatus];

/** Terminal outcome (Event.Outcome). */
export const EventOutcome = {
  None: 0,
  Completed: 1,
  OrganizerFailed: 2,
  Cancelled: 3,
} as const;
export type EventOutcomeValue =
  (typeof EventOutcome)[keyof typeof EventOutcome];

/** Reservation state (Reservation.Status). */
export const ReservationState = {
  None: 0,
  Active: 1,
  CheckedIn: 2,
  Refunded: 3,
  Forfeited: 4,
} as const;
export type ReservationStateValue =
  (typeof ReservationState)[keyof typeof ReservationState];

/** No-show deposit distribution policy (Event.Policy). */
export const Policy = {
  Attendees: 1,
  Organizer: 2,
  Beneficiary: 3,
} as const;
export type PolicyValue = (typeof Policy)[keyof typeof Policy];

/** Deposit assets the app offers. Amounts on-chain are integers in the
 *  asset's smallest unit ("stroops"), exactly as the contract stores them. */
export type AssetCode = "XLM" | "USDC";

/** Smallest-unit counts per display unit, per asset (display only; the
 *  contract always works in integer smallest units). */
export const STROOPS_PER_UNIT: Record<AssetCode, number> = {
  XLM: 10_000_000, // 1 XLM  = 10^7 stroops
  USDC: 1_000_000, // 1 USDC = 10^6 stroops (6 decimals)
};

/** The event QR payload format issued by the contract's get_event_qr view:
 * turnup://checkin/<eventID>/<secret> - identical to the Gno.land
 * predecessor's GetEventQR. */
export const QR_PAYLOAD_PREFIX = "turnup://checkin/";
