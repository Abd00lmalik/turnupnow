/**
 * Event card for the discovery feed with live status badge and deposit chip.
 */
import { Link } from "react-router-dom";
import type { EventRecord } from "../lib/data";
import { STATUS } from "../lib/data";
import { formatDateTime, timeLeft } from "../lib/format";
import { useAssetCode, useDecimals } from "../lib/data";
import { formatAmount } from "../lib/format";
import { useNow } from "../lib/useNow";

export function StatusBadge({ event }: { event: EventRecord }) {
  const now = useNow();
  if (event.status === STATUS.CHECKIN_ACTIVE && now < event.endTime) {
    return (
      <span className="badge live">
        <span className="pulse" /> Check-in live
      </span>
    );
  }
  if (event.status === STATUS.CANCELLED) return <span className="badge cancelled">Cancelled</span>;
  if (event.status === STATUS.SETTLED) return <span className="badge settled">Settled</span>;
  if (event.status === STATUS.OPEN) {
    if (now > event.reservationCutoff) return <span className="badge ended">Cutoff passed</span>;
    if (event.reservedCount >= event.capacity) return <span className="badge ended">Full</span>;
    if (now > event.endTime) return <span className="badge ended">Ended</span>;
    return <span className="badge open">Open · {timeLeft(event.reservationCutoff, now)} left</span>;
  }
  return <span className="badge ended">Ended</span>;
}

export function EventCard({ event }: { event: EventRecord }) {
  const code = useAssetCode(event.depositAsset);
  const decimals = useDecimals(event.depositAsset);
  const now = useNow();
  const fill = Math.min(100, Math.round((event.reservedCount / Math.max(1, event.capacity)) * 100));

  return (
    <Link to={`/app/event/${event.id}`} style={{ textDecoration: "none", color: "inherit", display: "block" }}>
      <div className="card hover" style={{ height: "100%" }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem" }}>
          <StatusBadge event={event} />
          <span className="deposit-chip">
            {formatAmount(event.depositAmount, decimals)} <span className="code">{code}</span>
          </span>
        </div>
        <h3 className="ev-title">{event.name}</h3>
        <div className="ev-meta">
          <span>📍 {event.location || event.onlineDetails}</span>
          <span>🕒 {formatDateTime(event.eventTime)}</span>
        </div>
        <div className="progress" aria-hidden>
          <span style={{ width: `${fill}%` }} />
        </div>
        <div className="fine" style={{ marginTop: "0.45rem" }}>
          {event.reservedCount}/{event.capacity} spots reserved ·{" "}
          {now < event.endTime ? `ends ${formatDateTime(event.endTime)}` : "ended"}
        </div>
      </div>
    </Link>
  );
}
