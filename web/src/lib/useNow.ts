/**
 * A ticking clock hook — one interval shared by every status-dependent
 * view, so event groups ("Open", "Check-in live", "Ended") and countdowns
 * move without a manual refresh.
 */
import { useEffect, useState } from "react";

export function useNow(intervalMs = 15_000): number {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const t = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return nowSec;
}
