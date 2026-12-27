import { useLayoutEffect, useRef, useState } from "react";
import {
  ROADMAP_MILESTONES,
  type RoadmapMilestone,
} from "@/features/roadmap/roadmapData";

/**
 * TrailMap — the illustrated winding-path roadmap.
 *
 * Layout model (fully responsive, one code path for every breakpoint):
 *  - Milestone NODES are real DOM elements laid out by CSS
 *    (mobile: a left rail; md+: nodes alternate at ~27% / ~73% while the
 *    cards occupy the opposite side of the map).
 *  - After layout, the node centres are MEASURED and one decorative SVG
 *    trail is generated through them (smooth cubic S-curves), so the
 *    path always connects the real landmarks at any viewport — no fixed
 *    row heights, no horizontal overflow, no misalignment.
 *
 * The SVG is aria-hidden decoration; every milestone's content lives in
 * the semantic DOM (see RoadmapPage).
 */

interface Point {
  x: number;
  y: number;
}

interface Geometry {
  w: number;
  h: number;
  points: Point[];
}

/** Smooth trail through an ordered list of points (vertical control points,
 *  plus a gentle lateral bow when two consecutive points share an x). */
function trailThrough(points: Point[], bowPx: number): string {
  if (points.length === 0) return "";
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dy = b.y - a.y;
    const straight = Math.abs(b.x - a.x) < 8;
    const bow = (i % 2 === 1 ? 1 : -1) * bowPx;
    const c1x = straight ? a.x + bow : a.x;
    const c2x = straight ? b.x - bow : b.x;
    d += ` C ${c1x} ${a.y + dy * 0.5}, ${c2x} ${b.y - dy * 0.5}, ${b.x} ${b.y}`;
  }
  return d;
}

/** Collect live node centres via ResizeObserver (re-measured on any
 *  layout change — resize, rotation, font load). jsdom-safe: without
 *  ResizeObserver the trail simply stays empty. */
function useTrailGeometry(
  mapRef: React.RefObject<HTMLDivElement | null>,
  nodeRefs: React.RefObject<(HTMLDivElement | null)[]>,
  nodeCount: number,
): Geometry | null {
  const [geometry, setGeometry] = useState<Geometry | null>(null);

  const measure = () => {
    const map = mapRef.current;
    if (!map) return;
    const rect = map.getBoundingClientRect();
    const points: Point[] = [];
    for (const n of nodeRefs.current) {
      if (!n) continue;
      const r = n.getBoundingClientRect();
      points.push({
        x: r.left - rect.left + r.width / 2,
        y: r.top - rect.top + r.height / 2,
      });
    }
    if (points.length !== nodeCount) return;
    setGeometry((prev) => {
      const same =
        prev &&
        prev.w === rect.width &&
        prev.h === rect.height &&
        prev.points.length === points.length &&
        prev.points.every(
          (p, i) =>
            Math.abs(p.x - points[i].x) < 0.5 && Math.abs(p.y - points[i].y) < 0.5,
        );
      return same ? prev : { w: rect.width, h: rect.height, points };
    });
  };

  useLayoutEffect(() => {
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(mapRef.current!);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeCount]);

  return geometry;
}

/* ---- tiny decorative drawings (map props: sun, trees, sparkles) ---- */

function Sun({ x, y }: Point) {
  return (
    <g transform={`translate(${x} ${y})`} opacity="0.85">
      <circle r="7" fill="none" stroke="var(--color-accent)" strokeWidth="2" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
        <line
          key={deg}
          x1="0"
          y1="-11"
          x2="0"
          y2="-14"
          stroke="var(--color-accent)"
          strokeWidth="2"
          strokeLinecap="round"
          transform={`rotate(${deg})`}
        />
      ))}
    </g>
  );
}

function Tree({ x, y, s = 1 }: Point & { s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} opacity="0.55">
      <path
        d="M0 4L-7 4M0 6L0 12"
        stroke="var(--color-ink-muted)"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M0 4L-6 -6M0 4L6 -6M0 0L-4.5 -8M0 0L4.5 -8"
        stroke="var(--color-success-strong)"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    </g>
  );
}

function Sparkle({ x, y, s = 1 }: Point & { s?: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`} opacity="0.8">
      <path
        d="M0-5.2L1.4-1.4 5.2 0 1.4 1.4 0 5.2-1.4 1.4-5.2 0-1.4-1.4Z"
        fill="var(--color-accent)"
      />
    </g>
  );
}

/* ---- milestone node: the landmark on the trail ---- */

function NodeIcon({ milestone }: { milestone: RoadmapMilestone }) {
  const common = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 2.1,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  switch (milestone.id) {
    case "foundation":
      return <FoundationIcon />;
    case "ticketing":
      return (
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <path
            d="M6 10c1.8 0 2.8-1 2.8-2.8h14.4c0 1.8 1 2.8 2.8 2.8v12c-1.8 0-2.8 1-2.8 2.8H8.8c0-1.8-1-2.8-2.8-2.8V10Z"
            {...common}
          />
          <path d="M19.5 9.5v13" strokeDasharray="2 2.6" {...common} />
          <path d="M12 13.2l1 1 1.8-1.9" {...common} />
          <path d="M12 18.2l1 1 1.8-1.9" {...common} />
        </svg>
      );
    case "event-management":
      return (
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <rect x="7" y="7" width="18" height="21" rx="3" {...common} />
          <rect x="11.5" y="4.5" width="9" height="5" rx="1.8" {...common} />
          <path d="M11.5 14.5h9M11.5 18.5h9M11.5 22.5h5.5" {...common} />
        </svg>
      );
    case "discovery-community":
      return (
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <circle cx="16" cy="16" r="11" {...common} />
          <path d="M19.6 12.4l-2.3 6.6-6.9 2.3 2.3-6.6 6.9-2.3Z" {...common} />
          <circle cx="16" cy="16" r="1.2" fill="currentColor" />
        </svg>
      );
    case "event-economy":
      return (
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <circle cx="12.5" cy="12" r="6.5" {...common} />
          <circle cx="20" cy="20" r="6.5" {...common} />
          <path d="M9.8 12h5.4M12.5 9.3v5.4" {...common} />
          <path d="M25.5 5.5l.8 1.7 1.7.8-1.7.8-.8 1.7-.8-1.7-1.7-.8 1.7-.8.8-1.7Z" {...common} />
        </svg>
      );
    case "mainnet":
      return (
        <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
          <path d="M9 27V5" {...common} />
          <path d="M9 6.5h14.5L20 11l3.5 4.5H9" {...common} />
          <path d="M25.8 21.5l.6 1.3 1.3.6-1.3.6-.6 1.3-.6-1.3-1.3-.6 1.3-.6.6-1.3Z" {...common} />
        </svg>
      );
    default:
      return null;
  }
}

/** The trailhead landmark: the TurnUp pin (mirrors the logo's pin+check). */
function FoundationIcon() {
  return (
    <svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true">
      <path
        d="M16 4.5c5.2 0 9.4 4.1 9.4 9.1 0 6.1-6.1 12.3-9.4 12.3s-9.4-6.2-9.4-12.3c0-5 4.2-9.1 9.4-9.1Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
      />
      <path
        d="M11.2 14.2l3.6 3.6 6.4-6.9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/* ---- the map ---- */

export function TrailMap({
  renderCard,
}: {
  /** Renders the milestone card (DOM, semantic) for row i. */
  renderCard: (milestone: RoadmapMilestone, index: number) => React.ReactNode;
}) {
  const mapRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<(HTMLDivElement | null)[]>([]);

  const geometry = useTrailGeometry(
    mapRef,
    nodeRefs,
    ROADMAP_MILESTONES.length,
  );

  const n = ROADMAP_MILESTONES.length;
  const trail = geometry ? trailThrough(geometry.points, 18) : "";
  const desktop = geometry ? geometry.w >= 768 : false;

  return (
    <div ref={mapRef} className="relative">
      {/* The trail (decorative; never carries information alone). */}
      {geometry && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          viewBox={`0 0 ${geometry.w} ${geometry.h}`}
          preserveAspectRatio="none"
        >
          {/* soft trail bed under the dotted route */}
          <path
            d={trail}
            fill="none"
            stroke="var(--color-border)"
            strokeWidth="11"
            strokeLinecap="round"
          />
          {/* the route itself — dotted like a map trail */}
          <path
            d={trail}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray="0.1 12"
          />

          {/* map decorations: sun at the trailhead, trees along the way,
              sparkles around the destination (desktop positions only, so
              they never crowd the narrow mobile rail) */}
          {desktop && geometry.points.length === n && (
            <>
              <Sun
                x={geometry.points[0].x - 74}
                y={geometry.points[0].y - 84}
              />
              {geometry.points.slice(1, -1).map((p, i) => (
                <Tree
                  key={i}
                  x={p.x > geometry!.w / 2 ? p.x + 96 : p.x - 96}
                  y={p.y - 64}
                  s={i % 2 === 0 ? 1 : 0.8}
                />
              ))}
            </>
          )}
          {geometry.points.length === n && (
            <>
              <Sparkle
                x={geometry.points[n - 1].x + (desktop ? 52 : 22)}
                y={geometry.points[n - 1].y - (desktop ? 58 : 62)}
              />
              <Sparkle
                x={geometry.points[n - 1].x + (desktop ? 78 : 40)}
                y={geometry.points[n - 1].y - (desktop ? 32 : 38)}
                s={0.66}
              />
            </>
          )}
        </svg>
      )}

      {/* The landmarks + cards (semantic, in reading order). */}
      <ol className="relative m-0 list-none p-0">
        {ROADMAP_MILESTONES.map((m, i) => {
          const nodeOnLeft = i % 2 === 0; // alternate sides on md+
          const isDestination = m.destination === true;
          return (
            <li
              key={m.id}
              className="relative grid grid-cols-[64px_1fr] items-center gap-x-4 py-5 md:block md:py-16"
            >
              {/* landmark node — measured anchor for the trail */}
              <div
                ref={(el) => {
                  nodeRefs.current[i] = el;
                }}
                className={[
                  "relative z-10 justify-self-center",
                  // md+: lift out of the flow onto the winding line
                  nodeOnLeft ? "md:left-[27%]" : "md:left-[73%]",
                  "md:absolute md:top-1/2 md:-translate-x-1/2 md:-translate-y-1/2",
                ].join(" ")}
              >
                {/* starburst ring for the destination landmark */}
                {isDestination && (
                  <span
                    aria-hidden="true"
                    className="absolute left-1/2 top-1/2 -z-10 -translate-x-1/2 -translate-y-1/2"
                  >
                    <svg viewBox="0 0 96 96" width="96" height="96">
                      <circle
                        cx="48"
                        cy="48"
                        r="40"
                        fill="none"
                        stroke="var(--color-accent)"
                        strokeWidth="1.5"
                        strokeDasharray="1 12"
                        strokeLinecap="round"
                      />
                    </svg>
                  </span>
                )}
                <span
                  className={[
                    "flex items-center justify-center rounded-full shadow-card ring-4 ring-cream",
                    m.status === "available"
                      ? "bg-accent-strong text-white"
                      : isDestination
                        ? "bg-ink text-cream"
                        : "bg-surface text-accent-strong border border-border-strong",
                    isDestination ? "h-[68px] w-[68px]" : "h-14 w-14",
                  ].join(" ")}
                >
                  <NodeIcon milestone={m} />
                </span>
                {m.origin && (
                  <span
                    className="absolute -right-2 -top-2 h-4 w-4 animate-[pulse-dot_2.4s_ease-in-out_infinite] rounded-full border-2 border-cream bg-success"
                    aria-hidden="true"
                  />
                )}
              </div>

              {/* the milestone card, on the side opposite its node */}
              <div
                className={[
                  "relative z-10",
                  nodeOnLeft
                    ? "md:ml-auto md:w-[42%]"
                    : "md:mr-auto md:w-[42%]",
                ].join(" ")}
              >
                {renderCard(m, i)}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
