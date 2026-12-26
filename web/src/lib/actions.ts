/**
 * Action wrappers — each one describes a TurnUp contract call as a
 * TxRequest for the lifecycle pipeline. Deposit and bond actions append the
 * SAC `approve` operation so escrow + action are ONE signed transaction.
 */
import { buildApproveOp, type TxRequest } from "./stellar/write";
import { scAddress, scAddressOption, scI128, scStr, scU32, scU64 } from "./stellar/scval";

export interface CreateEventInput {
  name: string;
  description: string;
  eventTime: number; // unix seconds
  location: string;
  onlineDetails: string;
  sac: string; // deposit asset SAC contract id
  depositAmount: bigint; // smallest units
  capacity: number;
  reservationCutoff: number;
  checkinOpen: number;
  endTime: number;
  policy: number;
  beneficiary: string | null;
  bondAmount: bigint;
}

/** Create the event; escrow the bond in the same signed transaction. */
export async function actionCreateEvent(
  walletAddress: string,
  input: CreateEventInput,
): Promise<Omit<TxRequest, "walletAddress">> {
  const preOps = [];
  if (input.bondAmount > 0n) {
    preOps.push(await buildApproveOp(walletAddress, input.sac, input.bondAmount));
  }
  return {
    method: "create_event",
    args: [
      scStr(input.name),
      scStr(input.description),
      scU64(input.eventTime),
      scStr(input.location),
      scStr(input.onlineDetails),
      scAddress(input.sac),
      scI128(input.depositAmount),
      scU32(input.capacity),
      scU64(input.reservationCutoff),
      scU64(input.checkinOpen),
      scU64(input.endTime),
      scU32(input.policy),
      scAddressOption(input.beneficiary),
      scI128(input.bondAmount),
    ],
    preOps,
    approvalLabel: `Create "${input.name}"${input.bondAmount > 0n ? " and lock your bond" : ""}`,
  };
}

/** RSVP: approve the exact deposit, then reserve — one wallet approval. */
export async function actionReserve(
  walletAddress: string,
  eventId: number,
  sac: string,
  depositAmount: bigint,
): Promise<Omit<TxRequest, "walletAddress">> {
  const approve = await buildApproveOp(walletAddress, sac, depositAmount);
  return {
    method: "reserve",
    args: [scU32(eventId)],
    preOps: [approve],
    approvalLabel: "Reserve your spot and escrow the deposit",
  };
}

export function actionCancelReservation(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "cancel_reservation",
    args: [scU32(eventId)],
    approvalLabel: "Cancel your reservation (deposit will be refunded)",
  };
}

export function actionOfferTransfer(
  eventId: number,
  toWallet: string,
): Omit<TxRequest, "walletAddress"> {
  return {
    method: "offer_transfer",
    args: [scU32(eventId), scAddress(toWallet)],
    approvalLabel: "Offer your spot to the given wallet",
  };
}

export function actionRevokeOffer(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "revoke_transfer_offer",
    args: [scU32(eventId)],
    approvalLabel: "Revoke your transfer offer",
  };
}

export function actionAcceptTransfer(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "accept_transfer",
    args: [scU32(eventId)],
    approvalLabel: "Accept the transferred spot",
  };
}

export function actionActivateCheckin(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "activate_checkin",
    args: [scU32(eventId)],
    approvalLabel: "Open check-in for the event",
  };
}

export function actionCheckIn(
  eventId: number,
  attendee: string,
  nonce: string,
): Omit<TxRequest, "walletAddress"> {
  return {
    method: "check_in",
    args: [scU32(eventId), scAddress(attendee), scU64(BigInt(nonce))],
    approvalLabel: "Check this guest in (their deposit refunds instantly)",
  };
}

export function actionCancelEvent(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "cancel_event",
    args: [scU32(eventId)],
    approvalLabel: "Cancel the event and refund every guest",
  };
}

export function actionSettle(eventId: number): Omit<TxRequest, "walletAddress"> {
  return {
    method: "settle",
    args: [scU32(eventId)],
    approvalLabel: "Settle the event (no-shows pay out per policy)",
  };
}

export function actionUpdateDetails(
  eventId: number,
  name: string,
  description: string,
  location: string,
  onlineDetails: string,
  eventTime: number,
): Omit<TxRequest, "walletAddress"> {
  return {
    method: "update_details",
    args: [
      scU32(eventId),
      scStr(name),
      scStr(description),
      scStr(location),
      scStr(onlineDetails),
      scU64(eventTime),
    ],
    approvalLabel: "Update the event details",
  };
}
