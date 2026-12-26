import { QR_PAYLOAD_PREFIX } from "@/lib/stellar/constants";

/**
 * QR payload parsing - the contract-issued format is
 * `turnup://checkin/<eventID>/<secret>` (see get_event_qr). Shared by the
 * scanner and any manual entry field. Identical to the Gno.land
 * predecessor's format.
 */

export interface CheckInPayload {
  eventId: number;
  secret: string;
}

/** Parse "turnup://checkin/1/secret" (or a bare "1/secret") → payload. */
export function parseCheckInPayload(raw: string): CheckInPayload | null {
  const value = raw.trim();
  const stripped = value.startsWith(QR_PAYLOAD_PREFIX)
    ? value.slice(QR_PAYLOAD_PREFIX.length)
    : value;
  const parts = stripped.split("/");
  if (parts.length === 2 && Number.isInteger(Number(parts[0])) && parts[1] !== "") {
    const eventId = Number(parts[0]);
    if (eventId > 0) return { eventId, secret: parts[1] };
  }
  return null;
}

/** Build the payload string (used by tests and debug tooling). */
export function buildCheckInPayload(eventId: number, secret: string): string {
  return `${QR_PAYLOAD_PREFIX}${eventId}/${secret}`;
}
