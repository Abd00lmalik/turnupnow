/**
 * Display formatting for chain values.
 *
 * IMPORTANT: these functions only *display* what the contract already
 * decided (statuses, amounts in smallest units, unix seconds). No
 * financial rule is ever computed here.
 */

import {
  STROOPS_PER_UNIT,
  type AssetCode,
} from "@/lib/stellar/constants";

/**
 * Format an integer smallest-unit amount as a display-unit string for its
 * asset. 5 XLM (50_000_000) -> "5"   2.5 USDC (2_500_000) -> "2.5"
 * 1.2345 XLM -> "1.2345"
 */
export function formatAmount(stroops: number, asset: AssetCode): string {
  const per = STROOPS_PER_UNIT[asset];
  const units = stroops / per;
  if (Number.isInteger(units)) return units.toLocaleString("en-US");
  /* Trim to at most the asset's decimals without trailing zeros. */
  const maxDecimals = Math.min(
    12,
    Math.round(Math.log10(per)),
  );
  const fixed = units.toFixed(maxDecimals).replace(/0+$/, "").replace(/\.$/, "");
  return Number(fixed).toLocaleString("en-US", {
    maximumFractionDigits: maxDecimals,
  });
}

/** Smallest-unit amount with explicit unit, e.g. "5 XLM" / "2.5 USDC". */
export function formatAmountUnit(stroops: number, asset: AssetCode): string {
  return `${formatAmount(stroops, asset)} ${asset}`;
}

/** Short local date + time for a unix-seconds timestamp. */
export function formatDateTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** Date-only short format. */
export function formatDate(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** Time-only short format. */
export function formatTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

export interface CountdownParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
  total: number; // remaining ms (negative = past)
}

/** Countdown parts between now (ms) and a unix-seconds target. */
export function countdownParts(unixSecTarget: number, nowMs: number): CountdownParts {
  const diff = unixSecTarget * 1000 - nowMs;
  const clamped = Math.max(0, diff);
  return {
    days: Math.floor(clamped / 86_400_000),
    hours: Math.floor(clamped / 3_600_000) % 24,
    minutes: Math.floor(clamped / 60_000) % 60,
    seconds: Math.floor(clamped / 1_000) % 60,
    total: diff,
  };
}

/** GABCD… shortened address for tight UI spots. */
export function shortAddress(addr: string, lead = 6, tail = 4): string {
  if (!addr) return "";
  if (addr.length <= lead + tail + 1) return addr;
  return `${addr.slice(0, lead)}…${addr.slice(-tail)}`;
}

/** Copy helper with a best-effort legacy fallback. Returns success. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement("textarea");
      el.value = text;
      el.setAttribute("readonly", "");
      el.style.position = "fixed";
      el.style.opacity = "0";
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(el);
      return ok;
    } catch {
      return false;
    }
  }
}

/** Structural check for a G… strkey Stellar address (full validation is
 *  on-chain). */
export function looksLikeAddress(a: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(a);
}
