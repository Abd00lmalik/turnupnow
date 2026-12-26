/**
 * Discovery feed: Open → Check-in live → Ended, the 5 most relevant in
 * each group with "Show more" (mirrors the original product's feed), plus
 * an honest error card that self-heals through live refetching.
 */
import { useState } from "react";
import { useCategorizedEvents } from "../lib/data";
import { EventCard } from "../components/EventCard";
import { Button, EmptyState, Skeleton } from "../components/ui";

function Group({
  title,
  events,
  emptyText,
}: {
  title: string;
  events: import("../lib/data").EventRecord[];
  emptyText: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? events : events.slice(0, 5);
  return (
    <>
      <div className="group-head">
        <h2>{title}</h2>
        <span className="count">{events.length} total</span>
      </div>
      {shown.length === 0 ? (
        <EmptyState>{emptyText}</EmptyState>
      ) : (
        <div className="grid cols-2">
          {shown.map((e) => (
            <EventCard key={e.id} event={e} />
          ))}
        </div>
      )}
      {events.length > 5 ? (
        <div className="group-head">
          <span className="spacer" />
          <Button variant="ghost" size="small" onClick={() => setShowAll((s) => !s)}>
            {showAll ? "Show less" : `Show ${events.length - 5} more`}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function Explore() {
  const { categorized, isLoading, isError, error } = useCategorizedEvents();

  return (
    <div>
      <div style={{ marginBottom: "0.6rem" }}>
        <h2 style={{ margin: 0 }}>Explore events</h2>
        <span className="muted fine">
          Live list from the Soroban contract — refreshes automatically every 20 seconds.
        </span>
      </div>

      {isError ? (
        <EmptyState>
          Could not reach the network right now. This card retries automatically.{" "}
          <span className="fine">{String((error as Error)?.message ?? "")}</span>
        </EmptyState>
      ) : isLoading ? (
        <div className="grid cols-2">
          <Skeleton />
          <Skeleton />
          <Skeleton />
          <Skeleton />
        </div>
      ) : (
        <>
          <Group
            title="Open for reservations"
            events={categorized.open}
            emptyText="No open events right now — host one!"
          />
          <Group
            title="Check-in live"
            events={categorized.live}
            emptyText="No events are checking in right now."
          />
          <Group
            title="Ended"
            events={categorized.ended}
            emptyText="No ended events yet."
          />
        </>
      )}
    </div>
  );
}
