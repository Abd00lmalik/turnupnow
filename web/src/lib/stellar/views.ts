/**
 * Live read layer - the Stellar replacement for the Gno read layer, keeping
 * the EXACT function signatures the original frontend consumes (hooks and
 * components are unchanged; only this implementation moved to Soroban RPC).
 *
 * Every read goes through the contract's public, read-only views:
 * event_count + list_events for discovery, get_event for event display data,
 * get_reservation for the wallet's own reservation, events_by_holder +
 * incoming_offer for the guest views, get_event_qr for the check-in QR. No
 * read in this file touches the contract's internal storage layout.
 *
 * Soroban encodes contract structs as positional ScVecs (without field
 * names), so the decoders below decode each view's fields by their
 * contract-declared order (contracts/turnup/src/lib.rs). All
 * unknown-value conventions mirror the contract's zero-value conventions:
 * get_event errors with EventNotFound for unknown events, get_reservation
 * returns the zero sentinel (state == 0) for unknown reservations.
 */

import { readContract, readContractBounded } from "@/lib/stellar/read";
import { assetBySac } from "@/lib/stellar/assets";
import type { AssetCode } from "@/lib/stellar/constants";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import {
  EventOutcome,
  EventStatus,
  Policy,
  ReservationState,
} from "@/lib/stellar/constants";
import { scAddress, scU32 } from "@/lib/stellar/scval";

/* ---- low-level decoders ----
 *
 * stellar-sdk 17 decodes a contract struct into a keyed object (Rust
 * field names, snake_case) with u64/i128 as bigint and Option::None as
 * null; older/other shapes may be positional arrays. These helpers accept
 * BOTH shapes and coerce fields to the display types defensively. */

function field<T>(v: T | undefined, what: string): T {
  if (v === undefined) throw new Error(`turnup: missing value for ${what}`);
  return v;
}

function num(v: unknown, what: string): number {
  field(v, what);
  if (typeof v === "number") return v;
  if (typeof v === "bigint") {
    const n = Number(v);
    if (!Number.isSafeInteger(n)) {
      throw new Error(`turnup: value for ${what} exceeds the safe range`);
    }
    return n;
  }
  if (typeof v === "string" && v !== "" && Number.isFinite(Number(v))) {
    return Number(v);
  }
  throw new Error(`turnup: unexpected value for ${what}`);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function bool(v: unknown): boolean {
  return v === true;
}

function address(v: unknown): string {
  return typeof v === "string" && v ? v : "";
}

/** Option<Address>: null (None) = undefined. */
function optionAddress(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

/** The contract's EventView fields, in declaration order (lib.rs). */
const EVENT_VIEW_KEYS = [
  "id",
  "organizer",
  "name",
  "description",
  "event_time",
  "location",
  "online_details",
  "deposit_asset",
  "deposit_amount",
  "capacity",
  "reserved_count",
  "checkedin_count",
  "reservation_cutoff",
  "checkin_open",
  "end_time",
  "policy",
  "beneficiary",
  "bond_amount",
  "status",
  "outcome",
  "locked",
  "edit_used",
] as const;

/** The contract's ReservationView fields, in declaration order. */
const RESERVATION_VIEW_KEYS = [
  "state",
  "deposit_amount",
  "offered_to",
  "created_at",
  "checkedin_at",
] as const;

/** One decoded struct's fields, positional: keyed objects (the SDK's
 *  shape) are mapped through the contract's field order; positional arrays
 *  pass through unchanged. */
function structFields(
  native: unknown,
  keys: readonly string[],
  what: string,
): unknown[] {
  if (Array.isArray(native)) return native;
  if (native && typeof native === "object") {
    const obj = native as Record<string, unknown>;
    if (keys.every((k) => k in obj)) {
      return keys.map((k) => obj[k]);
    }
  }
  throw new Error(`turnup: query did not return a ${what} struct`);
}

/** Escape a wallet address defensively before it crosses into a call. */
function safeAddr(a: string): string {
  if (!/^G[A-Z2-7]{55}$/.test(a)) throw new Error("turnup: invalid address");
  return a;
}

/* ---- event reads ---- */

/** Map the contract's EventView (keyed or positional) to the display model. */
export function parseEvent(native: unknown): EventInfo {
  const f = structFields(native, EVENT_VIEW_KEYS, "event");
  const depositAssetSac = address(f[7]);
  const known = assetBySac(depositAssetSac);
  return {
    id: num(f[0], "id"),
    name: str(f[2]),
    description: str(f[3]),
    organizer: address(f[1]),
    eventTime: num(f[4], "eventTime"),
    location: str(f[5]),
    onlineDetails: str(f[6]),
    depositStroops: num(f[8], "deposit"),
    depositAsset: (known?.id ?? "XLM") as AssetCode,
    /** The raw on-chain SAC address (custom deployments may use other tokens). */
    depositAssetSac,
    capacity: num(f[9], "capacity"),
    reservedCount: num(f[10], "reservedCount"),
    attendeesCount: num(f[11], "attendeesCount"),
    reservationCutoff: num(f[12], "reservationCutoff"),
    checkInOpen: num(f[13], "checkInOpen"),
    endTime: num(f[14], "endTime"),
    policy: num(f[15], "policy") as EventInfo["policy"],
    beneficiary: optionAddress(f[16]) ?? "",
    bondStroops: num(f[17], "bond"),
    status: num(f[18], "status") as EventInfo["status"],
    outcome: num(f[19], "outcome") as EventInfo["outcome"],
    locked: bool(f[20]),
    editsUsed: bool(f[21]),
  };
}

/** One decoded EventView -> display model; null on any decode error. */
export function parseEventView(native: unknown): EventInfo | null {
  try {
    const ev = parseEvent(native);
    /* get_event errors with EventNotFound for unknown ids, but a zero id in
       any payload means "unknown" - never render it. */
    return ev.id === 0 ? null : ev;
  } catch {
    return null;
  }
}

/** How many events one list_events call may return (contract constant). */
const LIST_BATCH_MAX = 100;

async function fetchEventCount(): Promise<number> {
  const native = await readContract("event_count");
  return num(native, "event_count");
}

/** Read the events with ids [fromId..toId] (inclusive) in batched
 *  list_events calls (decoded to natives first). */
async function fetchEventRange(
  fromId: number,
  toId: number,
): Promise<EventInfo[]> {
  const chunks: Array<[number, number]> = [];
  for (let lo = fromId; lo <= toId; lo += LIST_BATCH_MAX) {
    chunks.push([lo, Math.min(lo + LIST_BATCH_MAX - 1, toId)]);
  }

  /* Batch REQUEST failures are counted separately from decode failures:
     event_count answered, so the RPC was up a moment ago - if EVERY batch
     request then fails, the RPC went dark mid-read. That must surface as
     an error, not as an empty event list pretending the chain has nothing
     on. */
  let requestFailures = 0;
  const batches = await Promise.all(
    chunks.map(([lo, hi]) =>
      readContractBounded("list_events", [scU32(lo), scU32(hi)])
        .then((native) =>
          Array.isArray(native)
            ? (native as unknown[]).map(parseEventView)
            : ([] as Array<EventInfo | null>),
        )
        .catch(() => {
          requestFailures += 1;
          return [] as Array<EventInfo | null>;
        }),
    ),
  );

  if (chunks.length > 0 && requestFailures === chunks.length) {
    throw new Error(
      "The Stellar network did not answer in time. This is usually temporary - retrying normally works.",
    );
  }

  return batches
    .flat()
    .filter((e): e is EventInfo => e !== null);
}

export async function fetchEventsLive(): Promise<EventInfo[]> {
  const total = await fetchEventCount();
  if (total === 0) return [];
  const events = await fetchEventRange(1, total);
  return events.sort((a, b) => a.eventTime - b.eventTime);
}

/* ---- windowed discovery (efficient pagination) ---- */

/** What one windowed discovery read produced. */
export interface RecentEvents {
  /** The newest `count` events, newest first (ids are creation order). */
  events: EventInfo[];
  /** How many events exist on the chain in total (event_count). */
  totalKnown: number;
}

/**
 * Read only the newest slice of the event history: event_count plus
 * batched list_events reads of just the last `count` ids. Discovery
 * listings (Home, Explore) paginate five at a time and must not fetch the
 * entire history up front; the window grows on Show More. Because event
 * ids are assigned in creation order and never reused, "newest" = the
 * highest ids, so the window is exact. A read where EVERY batch request
 * fails after event_count answered surfaces as an error (same integrity
 * rule as fetchEventsLive), never as an empty list.
 */
export async function fetchRecentEventsLive(
  count: number,
): Promise<RecentEvents> {
  const totalKnown = await fetchEventCount();
  if (totalKnown === 0) return { events: [], totalKnown };
  const fromId = Math.max(1, totalKnown - count + 1);
  const events = await fetchEventRange(fromId, totalKnown);
  return {
    events: events.sort((a, b) => b.id - a.id), /* newest first */
    totalKnown,
  };
}

export async function fetchEventLive(
  eventId: number,
): Promise<EventInfo | undefined> {
  try {
    const native = await readContractBounded("get_event", [scU32(eventId)]);
    return parseEventView(native) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The IDs of every event a wallet organized (events_by_organizer view), in
 * creation order. Used to discover a just-created event after its
 * transaction commits: diff against the pre-submission snapshot.
 */
export async function fetchOrganizerEventIdsLive(
  organizer: string,
): Promise<number[]> {
  const addr = safeAddr(organizer);
  const native = await readContractBounded("events_by_organizer", [
    scAddress(addr),
  ]);
  return (Array.isArray(native) ? native : []).map((v) =>
    num(v, "organizer event id"),
  );
}

/* ---- wallet reads ---- */

/**
 * Map ReservationView's decoded fields to the display model; null when the
 * contract returned the zero sentinel (state == 0 => no reservation for
 * the wallet). Fields, in order: state, deposit_amount, offered_to,
 * created_at, checkedin_at (see the contract's ReservationView).
 */
export function parseReservationView(
  eventId: number,
  wallet: string,
  native: unknown,
): MyReservationInfo | null {
  const f = structFields(native, RESERVATION_VIEW_KEYS, "reservation");
  const stateNum = num(f[0], "state");
  if (stateNum === ReservationState.None) return null;
  /* Held-deposit semantics: only an ACTIVE reservation reports an
     outstanding deposit; historical states report 0 (the display layer
     enriches them with the event's locked amount). */
  const storedDeposit = num(f[1], "deposit");
  return {
    eventId,
    state: stateNum as MyReservationInfo["state"],
    depositStroops:
      stateNum === ReservationState.Active ? storedDeposit : 0,
    holder: wallet,
    offeredTo: optionAddress(f[2]) || undefined,
    createdAt: num(f[3], "createdAt"),
    checkedInAt: num(f[4], "checkedInAt") || undefined,
  };
}

/** The wallet's reservation on one event. */
export async function fetchReservationLive(
  eventId: number,
  wallet: string,
): Promise<MyReservationInfo | null> {
  const addr = safeAddr(wallet);
  const native = await readContractBounded("get_reservation", [
    scU32(eventId),
    scAddress(addr),
  ]);
  return parseReservationView(eventId, addr, native);
}

/** The wallet's reservations across all events (events_by_holder + one
 *  get_reservation read per event; an unreadable reservation is skipped,
 *  never fatal). */
export async function fetchMyReservationsLive(
  wallet: string,
): Promise<MyReservationInfo[]> {
  const addr = safeAddr(wallet);
  const ids = await fetchOrganizerIdsOrHolderIds(addr);

  const BATCH = 8;
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    chunks.push(ids.slice(i, i + BATCH));
  }

  const batches = await Promise.all(
    chunks.map((chunkIds) =>
      Promise.all(
        chunkIds.map((id) =>
          readContractBounded("get_reservation", [
            scU32(id),
            scAddress(addr),
          ])
            .then((raw) => parseReservationView(id, addr, raw))
            .catch(() => null),
        ),
      ),
    ),
  );

  const reservations: MyReservationInfo[] = [];
  for (const parsed of batches.flat()) {
    if (parsed) reservations.push(parsed);
  }
  return reservations;
}

/** events_by_holder gives the wallet's event ids directly. */
async function fetchOrganizerIdsOrHolderIds(wallet: string): Promise<number[]> {
  const native = await readContractBounded("events_by_holder", [
    scAddress(wallet),
  ]);
  return (Array.isArray(native) ? native : []).map((v) =>
    num(v, "holder event id"),
  );
}

/**
 * The event ids of every spot this wallet gave away through an accepted
 * transfer (events_transferred view). These are HISTORY - never active
 * reservations of this wallet - so My Spots renders them separately from
 * the active list and the QR validator can tell "no reservation" and
 * "transferred away" apart.
 */
export async function fetchTransferredEventIdsLive(
  wallet: string,
): Promise<number[]> {
  const addr = safeAddr(wallet);
  const native = await readContractBounded("events_transferred", [
    scAddress(addr),
  ]);
  return (Array.isArray(native) ? native : []).map((v) =>
    num(v, "transferred event id"),
  );
}

/**
 * The holder whose active reservation is currently offered TO the connected
 * wallet (the transfer-accept flow), or null. The contract's
 * incoming_offer view does this in one read.
 */
export async function fetchIncomingOfferLive(
  eventId: number,
  wallet: string,
): Promise<string | null> {
  const me = safeAddr(wallet);
  const native = await readContractBounded("incoming_offer", [
    scU32(eventId),
    scAddress(me),
  ]);
  return typeof native === "string" && native ? native : null;
}

/**
 * May this wallet trigger `settle` on this event (the participant gate,
 * straight from the contract's `is_settlement_eligible` view)? True for
 * wallets with an on-chain participation record for the event - a current
 * or past reservation, or an accepted-transfer history entry - and for
 * the organizer of an event nobody ever reserved. The time window itself
 * is enforced by `settle`, not by this read.
 */
export async function fetchSettlementEligibleLive(
  eventId: number,
  wallet: string,
): Promise<boolean> {
  const addr = safeAddr(wallet);
  const native = await readContractBounded("is_settlement_eligible", [
    scU32(eventId),
    scAddress(addr),
  ]);
  return native === true;
}

/** The event QR payload - straight from the contract's public get_event_qr. */
export async function fetchEventQRLive(eventId: number): Promise<string> {
  const native = await readContractBounded("get_event_qr", [scU32(eventId)]);
  return str(native);
}

export { EventStatus, EventOutcome, Policy };
