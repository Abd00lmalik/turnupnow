/**
 * Frontend display models.
 *
 * These are populated EXCLUSIVELY from the contract's read-only views
 * (`contracts/turnup/src/lib.rs`).
 *
 * No financial value is ever derived client-side; amounts and states shown
 * here mirror what the contract records. Amounts are integers in the
 * event's deposit asset, in its smallest on-chain unit ("stroops"),
 * exactly as the contract stores them.
 */

import type {
  AssetCode,
  EventOutcomeValue,
  EventStatusValue,
  PolicyValue,
  ReservationStateValue,
} from "@/lib/stellar/constants";

export interface EventInfo {
  /** Contract event ID (u32). */
  id: number;
  name: string;
  description: string;
  /** Organizer G… address. */
  organizer: string;
  /** Display start time, unix seconds. */
  eventTime: number;
  location: string;
  onlineDetails: string;
  /** Exact deposit required, integer smallest units of `depositAsset`. */
  depositStroops: number;
  /** The deposit asset an organizer picked for this event. */
  depositAsset: AssetCode;
  /** The raw on-chain SAC contract address (custom tokens display raw). */
  depositAssetSac: string;
  capacity: number;
  reservedCount: number;
  attendeesCount: number;
  /** All unix seconds. */
  reservationCutoff: number;
  checkInOpen: number;
  endTime: number;
  policy: PolicyValue;
  beneficiary: string;
  /** Organizer bond, smallest units (0 = none). */
  bondStroops: number;
  status: EventStatusValue;
  outcome: EventOutcomeValue;
  locked: boolean;
  /** The organizer's one-time edit allowance: false until update_event
   *  succeeds once on-chain, true forever after. */
  editsUsed: boolean;
}

export interface MyReservationInfo {
  eventId: number;
  /** ReservationState value from the contract. */
  state: ReservationStateValue;
  /** Deposit attached while ACTIVE; 0 otherwise. */
  depositStroops: number;
  holder: string;
  /** Pending transfer offer target, if any. */
  offeredTo?: string;
  createdAt: number;
  checkedInAt?: number;
}

/** Form input for the create-event journey, mirrored into the create_event
 *  contract call. Amounts are smallest units of the chosen asset. */
export interface CreateEventInput {
  name: string;
  description: string;
  eventTime: number;
  location: string;
  onlineDetails: string;
  /** The deposit asset picked by the organizer (XLM or USDC). */
  asset: AssetCode;
  depositStroops: number;
  capacity: number;
  reservationCutoff: number;
  checkInOpen: number;
  endTime: number;
  policy: PolicyValue;
  beneficiary: string;
  bondStroops: number;
}
