import { useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { ReservationCard } from "@/components/app/ReservationCard";
import {
  SectionErrorState,
  StaleDataNotice,
  queryErrorMessage,
} from "@/components/app/QueryStates";
import { useApp } from "@/lib/wallet/WalletProvider";
import {
  useMyReservations,
  useMySpots,
  useTransferredEventIds,
  useEvents,
} from "@/hooks/useEvents";
import { byStatusPriority } from "@/lib/events/prioritize";
import { ReservationState } from "@/lib/stellar/constants";
import { formatDateTime } from "@/lib/format";
import { useNow } from "@/hooks/useNow";

/** My Spots - every reservation this wallet holds or held, plus the spots
 *  it gave away through accepted transfers (a separate history section:
 *  a transferred spot is owned by its receiver and never shows here as
 *  active - the contract's events_by_holder / events_transferred indexes
 *  are the source of truth). */
export function MySpotsPage() {
  const navigate = useNavigate();
  const { wallet } = useApp();
  const reservations = useMyReservations();
  const { pairs, isLoading } = useMySpots();
  const transferredIds = useTransferredEventIds();
  const events = useEvents();
  const nowSec = useNow(1_000) / 1000;

  /* Same priority rule as discovery (see lib/events/prioritize): open
     events first, then check-in-live, then ended - most recent first
     within each status. */
  const orderedPairs = useMemo(() => {
    if (!pairs) return undefined;
    return byStatusPriority(
      pairs.map((p) => p.event),
      nowSec,
    ).map((event) => pairs.find((p) => p.event.id === event.id)!);
  }, [pairs, nowSec]);

  /* Transferred-away spots: event ids from the contract's transfer log,
     resolved against the loaded event list. Ids whose event cannot be
     resolved (windowed discovery) are simply not shown - the next window
     growth picks them up. */
  const transferredSpots = useMemo(() => {
    if (!transferredIds.data || !events.data) return [];
    return transferredIds.data
      .map((id) => events.data.find((e) => e.id === id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e))
      .sort((a, b) => b.eventTime - a.eventTime);
  }, [transferredIds.data, events.data]);

  if (!wallet.address) {
    return (
      <div className="mx-auto max-w-lg pt-10">
        <EmptyState
          title="Wallet not connected"
          description="Connect a wallet to see your reservations and deposit states."
          action={
            <Button onClick={() => navigate("/app/profile")}>
              Go to profile
            </Button>
          }
        />
      </div>
    );
  }

  const active = (orderedPairs ?? []).filter(
    (p) => p.reservation.state === ReservationState.Active,
  );
  const past = (orderedPairs ?? []).filter(
    (p) => p.reservation.state !== ReservationState.Active,
  );
  const showTransferred = transferredSpots.length > 0;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">
          My spots
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          One wallet, guest side: reserved spots and deposit history.
        </p>
      </div>

      {/* First load failure with nothing to show: retryable error. A
          failed background refresh keeps the list below. */}
      {reservations.isError && !reservations.data ? (
        <SectionErrorState
          description={queryErrorMessage(reservations.error)}
          onRetry={() => void reservations.refetch()}
        />
      ) : isLoading ? (
        <div className="space-y-4">
          <SkeletonCard />
          <SkeletonCard />
        </div>
      ) : pairs && pairs.length > 0 ? (
        <>
          {reservations.isError && (
            <StaleDataNotice onRetry={() => void reservations.refetch()} />
          )}
          <section aria-labelledby="active-spots">
            <h2
              id="active-spots"
              className="font-display text-base font-bold text-ink"
            >
              Active spots{" "}
              <span className="num text-ink-muted">({active.length})</span>
            </h2>
            {active.length > 0 ? (
              <div className="mt-3 space-y-3">
                {active.map((p) => (
                  <ReservationCard
                    key={`${p.event.id}-${p.reservation.state}`}
                    reservation={p.reservation}
                    event={p.event}
                  />
                ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-ink-muted">
                No active reservations right now.
              </p>
            )}
          </section>

          {past.length > 0 && (
            <section aria-labelledby="past-spots">
              <h2
                id="past-spots"
                className="font-display text-base font-bold text-ink"
              >
                Past spots{" "}
                <span className="num text-ink-muted">({past.length})</span>
              </h2>
              <div className="mt-3 space-y-3">
                {past.map((p) => (
                  <ReservationCard
                    key={`${p.event.id}-${p.reservation.state}`}
                    reservation={p.reservation}
                    event={p.event}
                  />
                ))}
              </div>
            </section>
          )}

          {showTransferred && (
            <TransferredSection events={transferredSpots} navigate={navigate} />
          )}
        </>
      ) : showTransferred ? (
        <TransferredSection events={transferredSpots} navigate={navigate} />
      ) : (
        <EmptyState
          title="No reservations yet"
          description="When you reserve a spot it appears here with its deposit state."
          action={
            <Button onClick={() => navigate("/app/explore")}>
              Explore events
            </Button>
          }
        />
      )}
    </div>
  );
}

/** History of spots this wallet transferred away: read-only rows with a
 *  link to the event. Never an active reservation of this wallet. */
function TransferredSection({
  events,
  navigate,
}: {
  events: import("@/lib/types").EventInfo[];
  navigate: ReturnType<typeof useNavigate>;
}) {
  return (
    <section aria-labelledby="transferred-spots">
      <h2
        id="transferred-spots"
        className="font-display text-base font-bold text-ink"
      >
        Transferred spots{" "}
        <span className="num text-ink-muted">({events.length})</span>
      </h2>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">
        Spots you gave away. The current owner holds the deposit rights;
        these are history and can never be checked in or transferred by you.
      </p>
      <div className="mt-3 space-y-3">
        {events.map((event) => (
          <Card
            key={`transferred-${event.id}`}
            className="flex flex-wrap items-center justify-between gap-3 border-dashed p-4"
          >
            <div className="min-w-0">
              <p className="font-display text-[15px] font-bold text-ink">
                {event.name}
              </p>
              <p className="num mt-0.5 text-[13px] text-ink-muted">
                {formatDateTime(event.eventTime)}
              </p>
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => navigate(`/app/events/${event.id}`)}
            >
              View event
            </Button>
          </Card>
        ))}
      </div>
    </section>
  );
}
