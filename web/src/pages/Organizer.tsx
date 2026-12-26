/**
 * Organizer dashboard: every event this wallet created, with check-in
 * status, attendance counters and the one-click permissionless settle.
 */
import { Link } from "react-router-dom";
import { useWallet } from "../wallet/WalletContext";
import { useOrganizerEventIds, useEvent, STATUS, OUTCOME } from "../lib/data";
import { useTx } from "../lib/tx";
import { actionActivateCheckin, actionSettle } from "../lib/actions";
import { formatDateTime } from "../lib/format";
import { useNow } from "../lib/useNow";
import { StatusBadge } from "../components/EventCard";
import { ConnectPanel } from "../components/ConnectPanel";
import { Button, EmptyState, KV, Panel, Skeleton } from "../components/ui";

function OrganizerRow({ eventId }: { eventId: number }) {
  const { data: event } = useEvent(eventId);
  const tx = useTx();
  const now = useNow();

  if (!event) return null;
  const ended = now >= event.endTime;

  return (
    <Panel>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap" }}>
        <div>
          <div style={{ fontWeight: 650, marginBottom: "0.25rem" }}>
            <Link to={`/app/event/${event.id}`}>{event.name}</Link>
          </div>
          <div className="fine">{formatDateTime(event.eventTime)}</div>
        </div>
        <StatusBadge event={event} />
      </div>

      <div style={{ marginTop: "0.6rem" }}>
        <KV k="Reserved" v={`${event.reservedCount}/${event.capacity}`} />
        <KV k="Checked in" v={String(event.checkedinCount)} />
        {event.status === STATUS.SETTLED ? (
          <KV
            k="Outcome"
            v={
              event.outcome === OUTCOME.COMPLETED
                ? "Completed"
                : event.outcome === OUTCOME.ORGANIZER_FAILED
                  ? "Organizer failed (all refunded)"
                  : "Cancelled (all refunded)"
            }
          />
        ) : null}
      </div>

      {event.status !== STATUS.SETTLED && event.status !== STATUS.CANCELLED ? (
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.7rem" }}>
          <Button
            size="small"
            disabled={tx.busy || event.status !== STATUS.OPEN || now < event.checkinOpen || ended}
            onClick={() =>
              void tx.run({
                title: "Activate check-in",
                request: actionActivateCheckin(event.id),
                successMessage: "Check-in is live.",
              })
            }
          >
            Activate check-in
          </Button>
          {ended ? (
            <Button
              size="small"
              variant="ghost"
              disabled={tx.busy}
              onClick={() =>
                void tx.run({
                  title: "Settle event",
                  request: actionSettle(event.id),
                  successMessage: "Settled — deposits resolved per policy.",
                })
              }
            >
              Settle now
            </Button>
          ) : null}
          <Link to={`/app/event/${event.id}`} style={{ alignSelf: "center" }} className="nav-link">
            Open console →
          </Link>
        </div>
      ) : null}
    </Panel>
  );
}

export function Organizer() {
  const wallet = useWallet();
  const { data: eventIds, isLoading } = useOrganizerEventIds(wallet.address);

  if (wallet.status !== "connected") {
    return (
      <div style={{ maxWidth: "40rem" }}>
        <h2>Organizer dashboard</h2>
        <ConnectPanel />
      </div>
    );
  }

  return (
    <div>
      <h2>Organizer dashboard</h2>
      <p className="muted fine">
        Events you created with this wallet. Check-in consoles live on each
        event page.
      </p>
      {isLoading ? (
        <div className="grid cols-2">
          <Skeleton />
          <Skeleton />
        </div>
      ) : !eventIds || eventIds.length === 0 ? (
        <EmptyState>
          You have not created any events yet. <Link to="/app/create">Create one →</Link>
        </EmptyState>
      ) : (
        <div className="grid cols-2">
          {eventIds.map((id) => (
            <OrganizerRow key={id} eventId={id} />
          ))}
        </div>
      )}
    </div>
  );
}
