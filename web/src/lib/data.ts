/**
 * Data layer: TanStack Query hooks over the contract's read functions.
 * Every UI view derives from these caches; writes invalidate them.
 */
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { readContract, readForeignContract } from "./stellar/read";
import { scAddress, scU32 } from "./stellar/scval";
import { SUPPORTED_ASSETS } from "./stellar/config";
import { useNow } from "./useNow";

/* ------------------------------------------------------------------ types */

export interface EventRecord {
  id: number;
  organizer: string;
  name: string;
  description: string;
  eventTime: number;
  location: string;
  onlineDetails: string;
  depositAsset: string; // SAC contract id
  depositAmount: bigint;
  capacity: number;
  reservedCount: number;
  checkedinCount: number;
  reservationCutoff: number;
  checkinOpen: number;
  endTime: number;
  policy: number;
  beneficiary: string | null;
  bondAmount: bigint;
  status: number;
  outcome: number;
  locked: boolean;
}

export interface ReservationRecord {
  state: number; // 0 none, 1 active, 2 checked-in, 3 refunded, 4 forfeited
  depositAmount: bigint;
  offeredTo: string | null;
  createdAt: number;
  checkedinAt: number;
  nonce: string;
}

export interface BalanceEntry {
  asset: "XLM" | "USDC";
  code: string;
  balance: bigint;
  decimals: number;
}

export const STATUS = {
  OPEN: 1,
  CHECKIN_ACTIVE: 2,
  CANCELLED: 3,
  SETTLED: 4,
} as const;

export const OUTCOME = {
  NONE: 0,
  COMPLETED: 1,
  ORGANIZER_FAILED: 2,
  CANCELLED: 3,
} as const;

export const POLICY = {
  ATTENDEES: 1,
  ORGANIZER: 2,
  BENEFICIARY: 3,
} as const;

/* ------------------------------------------------------- raw view mapping */

const n = (v: unknown): number => Number(v);
const big = (v: unknown): bigint => BigInt(v as bigint | number | string);
const addr = (v: unknown): string => String(v);
const addrOpt = (v: unknown): string | null => (v == null ? null : String(v));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapEvent(raw: any): EventRecord {
  return {
    id: n(raw.id),
    organizer: addr(raw.organizer),
    name: String(raw.name),
    description: String(raw.description),
    eventTime: n(raw.event_time),
    location: String(raw.location),
    onlineDetails: String(raw.online_details),
    depositAsset: addr(raw.deposit_asset),
    depositAmount: big(raw.deposit_amount),
    capacity: n(raw.capacity),
    reservedCount: n(raw.reserved_count),
    checkedinCount: n(raw.checkedin_count),
    reservationCutoff: n(raw.reservation_cutoff),
    checkinOpen: n(raw.checkin_open),
    endTime: n(raw.end_time),
    policy: n(raw.policy),
    beneficiary: addrOpt(raw.beneficiary),
    bondAmount: big(raw.bond_amount),
    status: n(raw.status),
    outcome: n(raw.outcome),
    locked: Boolean(raw.locked),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapReservation(raw: any): ReservationRecord {
  if (!raw || n(raw.state) === 0) {
    return { state: 0, depositAmount: 0n, offeredTo: null, createdAt: 0, checkedinAt: 0, nonce: "0" };
  }
  return {
    state: n(raw.state),
    depositAmount: big(raw.deposit_amount),
    offeredTo: addrOpt(raw.offered_to),
    createdAt: n(raw.created_at),
    checkedinAt: n(raw.checkedin_at),
    nonce: big(raw.nonce).toString(),
  };
}

/* ---------------------------------------------------------------- queries */

const STALE_MS = 15_000;
const REFRESH_MS = 20_000;

async function fetchAllEvents(): Promise<EventRecord[]> {
  const count = n(await readContract<unknown>("event_count"));
  if (count === 0) return [];
  const records: EventRecord[] = [];
  // Fetch in batches of 50 (the contract caps a single batch at 100).
  for (let from = 1; from <= count; from += 50) {
    const to = Math.min(from + 49, count);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const batch = await readContract<any[]>("list_events", [scU32(from), scU32(to)]);
    for (const raw of batch) records.push(mapEvent(raw));
  }
  return records;
}

/** Discovery feed: every event, live-refreshed. */
export function useEvents() {
  return useQuery({
    queryKey: ["events"],
    queryFn: fetchAllEvents,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

export function useEvent(eventId: number | null) {
  return useQuery({
    queryKey: ["event", eventId],
    queryFn: async () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mapEvent(await readContract<any>("get_event", [scU32(eventId!)])),
    enabled: eventId != null && eventId > 0,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
    retry: 1,
  });
}

export function useReservation(eventId: number | null, wallet: string | null) {
  return useQuery({
    queryKey: ["reservation", eventId, wallet],
    queryFn: async () =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      mapReservation(
        await readContract<any>("get_reservation", [scU32(eventId!), scAddress(wallet!)]),
      ),
    enabled: eventId != null && eventId > 0 && !!wallet,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

/** Guest dashboard: event ids where the wallet holds/held a reservation. */
export function useMyEventIds(wallet: string | null) {
  return useQuery({
    queryKey: ["my-events", wallet],
    queryFn: async () => {
      const raw = await readContract<unknown[]>("events_by_holder", [scAddress(wallet!)]);
      return raw.map(n);
    },
    enabled: !!wallet,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

/** Who (if anyone) is currently offering a spot to this wallet on the event. */
export function useIncomingOffer(eventId: number | null, wallet: string | null) {
  return useQuery({
    queryKey: ["incoming-offer", eventId, wallet],
    queryFn: async () => {
      const raw = await readContract<unknown>("incoming_offer", [
        scU32(eventId!),
        scAddress(wallet!),
      ]);
      return raw == null ? null : addr(raw);
    },
    enabled: eventId != null && eventId > 0 && !!wallet,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

/** Organizer dashboard: event ids created by the wallet. */
export function useOrganizerEventIds(wallet: string | null) {
  return useQuery({
    queryKey: ["org-events", wallet],
    queryFn: async () => {
      const raw = await readContract<unknown[]>("events_by_organizer", [scAddress(wallet!)]);
      return raw.map(n);
    },
    enabled: !!wallet,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

/** Token decimals for a SAC contract id (read from the token, cached). */
export function useDecimals(sac: string | null | undefined, fallback = 7): number {
  const { data } = useQuery({
    queryKey: ["asset-decimals", sac],
    queryFn: async () => n(await readForeignContract<unknown>(sac!, "decimals", [])),
    enabled: !!sac,
    staleTime: Infinity,
    retry: 1,
  });
  return typeof data === "number" ? data : fallback;
}

/** Token symbol for a SAC contract id (read from the token, cached). */
export function useAssetCode(sac: string | null | undefined, fallback = "?"): string {
  const { data } = useQuery({
    queryKey: ["asset-symbol", sac],
    queryFn: async () => String(await readForeignContract<unknown>(sac!, "symbol", [])),
    enabled: !!sac,
    staleTime: Infinity,
    retry: 1,
  });
  // The XLM SAC reports "native".
  return data === "native" ? "XLM" : data ?? fallback;
}

/** Real balances of XLM and USDC for the connected wallet (no mocks). */
export function useBalances(wallet: string | null) {
  return useQuery<BalanceEntry[]>({
    queryKey: ["balances", wallet],
    queryFn: async () => {
      const entries = await Promise.all(
        SUPPORTED_ASSETS.map(async (a) => {
          const bal = await readForeignContract<unknown>(a.sac, "balance", [
            scAddress(wallet!),
          ])
            .then(big)
            .catch(() => 0n);
          const dec = await readForeignContract<unknown>(a.sac, "decimals", [])
            .then((d) => n(d))
            .catch(() => 7);
          return { asset: a.id, code: a.code, balance: bal, decimals: dec };
        }),
      );
      return entries;
    },
    enabled: !!wallet,
    staleTime: STALE_MS,
    refetchInterval: REFRESH_MS,
  });
}

/* ------------------------------------------------------------ derivation */

export interface Categorized {
  open: EventRecord[];
  live: EventRecord[];
  ended: EventRecord[];
}

/**
 * Discovery categorisation (mirrors the original product's feed):
 *   - Open: accepting reservations (now <= cutoff, not full, not terminal)
 *   - Check-in live: check-in activated and the event has not ended
 *   - Ended: past end time, settled or cancelled
 * Each group is sorted most-relevant-first; the UI shows the 5 nearest
 * plus "Show more".
 */
export function categorizeEvents(events: EventRecord[], nowSec: number): Categorized {
  const open: EventRecord[] = [];
  const live: EventRecord[] = [];
  const ended: EventRecord[] = [];
  for (const e of events) {
    if (e.status === STATUS.CHECKIN_ACTIVE && nowSec < e.endTime) {
      live.push(e);
    } else if (
      e.status === STATUS.OPEN &&
      nowSec <= e.reservationCutoff &&
      e.reservedCount < e.capacity
    ) {
      open.push(e);
    } else {
      ended.push(e);
    }
  }
  open.sort((a, b) => a.eventTime - b.eventTime); // soonest first
  live.sort((a, b) => b.eventTime - a.eventTime);
  ended.sort((a, b) => b.endTime - a.endTime); // most recently ended first
  return { open, live, ended };
}

export function useCategorizedEvents() {
  const query = useEvents();
  const nowSec = useNow();
  const categorized = useMemo<Categorized>(
    () => (query.data ? categorizeEvents(query.data, nowSec) : { open: [], live: [], ended: [] }),
    [query.data, nowSec],
  );
  return { ...query, categorized };
}
