/**
 * TurnUp ticket QR codec.
 *
 * Each reservation has a UNIQUE ticket QR encoding only public data:
 *   turnup://ticket/<eventId>/<nonce>/<attendeeAddress>
 *
 * - Per-event + per-attendee uniqueness comes from the on-chain nonce.
 * - Replay protection is on-chain: `check_in` verifies the nonce against
 *   the reservation and marks it checked-in; a second use reverts.
 * - No secrets: the payload carries no key of any kind. Possession of the
 *   QR works like possession of a paper ticket.
 */

export interface TicketPayload {
  eventId: number;
  nonce: string;
  attendee: string;
}

const PREFIX = "turnup://ticket/";

export function buildTicketPayload(p: TicketPayload): string {
  return `${PREFIX}${p.eventId}/${p.nonce}/${p.attendee}`;
}

export function parseTicketPayload(raw: string): TicketPayload | null {
  const s = raw.trim();
  if (!s.startsWith(PREFIX)) return null;
  const rest = s.slice(PREFIX.length);
  const parts = rest.split("/");
  if (parts.length !== 3) return null;
  const [id, nonce, attendee] = parts;
  const eventId = Number(id);
  if (!Number.isInteger(eventId) || eventId <= 0) return null;
  if (!nonce || !/^G[A-Z2-7]{10,}$/.test(attendee)) return null;
  return { eventId, nonce, attendee };
}
