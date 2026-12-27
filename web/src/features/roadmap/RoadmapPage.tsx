import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Reveal } from "@/components/landing/Reveal";
import { LandingHeader } from "@/features/landing/LandingHeader";
import { Footer } from "@/features/landing/sections/Footer";
import { TrailMap } from "@/features/roadmap/TrailMap";
import {
  ROADMAP_DISCLAIMER,
  ROADMAP_STATUSES,
  type RoadmapMilestone,
  type RoadmapStatus,
} from "@/features/roadmap/roadmapData";

/**
 * /roadmap - the illustrated product journey.
 *
 * Editorial "trail map" of where TurnUp is and where it is going:
 * a winding path connects six landmark milestones from the foundation
 * (live today) to the Stellar Mainnet. Content lives entirely in
 * roadmapData.ts; statuses are checked against the repository, and the
 * page never claims shipped work that is only planned.
 */

/* Badge tone per status - the legend swatches use the same colors. */
const STATUS_TONE: Record<RoadmapStatus, BadgeTone> = {
  available: "success",
  "in-progress": "warning",
  planned: "accent",
  "future-vision": "neutral",
};

/* Solid swatch color per status for the legend. */
const STATUS_SWATCH: Record<RoadmapStatus, string> = {
  available: "bg-success",
  "in-progress": "bg-warning",
  planned: "bg-accent-strong",
  "future-vision": "bg-ink-muted",
};

function MilestoneCard({ milestone }: { milestone: RoadmapMilestone }) {
  const status = ROADMAP_STATUSES[milestone.status];
  const twoColumns = milestone.features.length >= 6;

  return (
    <Card
      className={[
        "relative h-full p-5 sm:p-6",
        milestone.destination === true &&
          "border-accent-strong/40 bg-gradient-to-br from-surface to-accent-soft/50 shadow-pop",
        milestone.origin === true && "shadow-pop",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <p className="font-display text-xs font-bold uppercase tracking-[0.14em] text-accent-strong">
        {milestone.kicker}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 className="font-display text-xl font-bold tracking-tight text-ink sm:text-2xl">
          {milestone.title}
        </h3>
        <Badge tone={STATUS_TONE[milestone.status]} dot>
          {status.label}
        </Badge>
      </div>
      <p className="mt-2.5 text-sm leading-relaxed text-ink-muted sm:text-[15px]">
        {milestone.summary}
      </p>

      <ul
        className={[
          "mt-4 grid list-none gap-x-6 gap-y-2.5 p-0",
          twoColumns && "lg:grid-cols-2",
        ].join(" ")}
      >
        {milestone.features.map((f) => (
          <li key={f.title} className="flex items-start gap-2.5">
            {milestone.status === "available" ? (
              <svg
                viewBox="0 0 16 16"
                width="15"
                height="15"
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-success-strong"
              >
                <path
                  d="M3.5 8.5l3 3 6-6.5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            ) : (
              <span
                aria-hidden="true"
                className={[
                  "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                  milestone.status === "planned"
                    ? "bg-accent-strong"
                    : "bg-border-strong",
                ].join(" ")}
              />
            )}
            <span className="text-[13px] leading-snug text-ink sm:text-sm">
              {f.title}
              {f.detail && (
                <span className="block text-[12px] leading-snug text-ink-muted sm:text-[13px]">
                  {f.detail}
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>

      <p
        className={[
          "mt-4 border-t pt-3 text-[12px] leading-relaxed sm:text-[13px]",
          milestone.status === "available"
            ? "border-success/30 text-success-strong"
            : "border-border text-ink-muted",
        ].join(" ")}
      >
        {milestone.notShippedNote}
      </p>
    </Card>
  );
}

function Legend() {
  const statuses = Object.entries(ROADMAP_STATUSES) as [
    RoadmapStatus,
    (typeof ROADMAP_STATUSES)[RoadmapStatus],
  ][];
  return (
    <Card className="mx-auto max-w-2xl p-5 sm:p-6">
      <h2 className="font-display text-sm font-bold uppercase tracking-[0.14em] text-ink">
        How to read this map
      </h2>
      <p className="mt-1.5 text-[13px] leading-relaxed text-ink-muted">
        Every landmark carries a status. Only capabilities that actually
        ship in the app are marked <strong className="font-semibold text-success-strong">Available</strong> —
        everything else is direction.
      </p>
      <dl className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {statuses.map(([key, meta]) => (
          <div key={key} className="flex items-start gap-2.5">
            <span
              aria-hidden="true"
              className={[
                "mt-1 h-2.5 w-2.5 shrink-0 rounded-full",
                STATUS_SWATCH[key],
              ].join(" ")}
            />
            <div>
              <dt className="font-display text-[13px] font-bold text-ink">
                {meta.label}
              </dt>
              <dd className="text-[12px] leading-snug text-ink-muted">
                {meta.description}
              </dd>
            </div>
          </div>
        ))}
      </dl>
    </Card>
  );
}

export function RoadmapPage() {
  const navigate = useNavigate();

  return (
    <div className="min-h-dvh bg-cream">
      <LandingHeader />
      <main id="main-content">
        {/* ---- hero: the journey in one breath ---- */}
        <section className="relative overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-accent-soft/60 to-transparent"
          />
          <div className="relative mx-auto max-w-6xl px-4 pb-10 pt-14 text-center sm:px-6 sm:pb-14 sm:pt-20">
            <Reveal>
              <p className="mx-auto inline-flex items-center gap-2 rounded-full border border-border-strong bg-surface px-4 py-1.5 text-[13px] font-medium text-ink-muted shadow-card">
                <span
                  className="inline-block h-2 w-2 rounded-full bg-accent animate-[pulse-dot_2.4s_ease-in-out_infinite]"
                  aria-hidden="true"
                />
                Product roadmap
              </p>
            </Reveal>
            <Reveal delay={80}>
              <h1 className="mx-auto mt-6 max-w-3xl font-display text-4xl font-extrabold leading-[1.08] tracking-tight text-ink sm:text-6xl">
                The road{" "}
                <span className="relative inline-block text-accent-strong">
                  ahead
                  <svg
                    viewBox="0 0 120 12"
                    className="absolute -bottom-1 left-0 w-full"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 9c25-6 65-8 114-3"
                      fill="none"
                      stroke="#EA7137"
                      strokeWidth="3.2"
                      strokeLinecap="round"
                      className="[stroke-dasharray:130] animate-[draw-line_900ms_cubic-bezier(0.22,1,0.36,1)_600ms_both]"
                    />
                  </svg>
                </span>
              </h1>
            </Reveal>
            <Reveal delay={160}>
              <p className="mx-auto mt-6 max-w-2xl text-base leading-relaxed text-ink-muted sm:text-lg">
                TurnUp today is an event reservation platform on Stellar:
                reserve a spot by locking a refundable XLM or USDC deposit,
                scan the event QR when you arrive, and the smart contract
                returns your deposit on the spot. The map below traces how
                that grows into a complete events platform — all the way to
                the Stellar Mainnet.
              </p>
            </Reveal>
          </div>
        </section>

        {/* ---- the map ---- */}
        <section className="mx-auto max-w-6xl px-4 pb-4 pt-6 sm:px-6 sm:pt-8">
          <Reveal>
            <Legend />
          </Reveal>
          <div className="mt-10 sm:mt-14">
            <TrailMap
              /* Cards render statically (no scroll-reveal): the roadmap is a
                 map people scan top-to-bottom, print and screenshot whole;
                 its content must never depend on IntersectionObserver. */
              renderCard={(m) => <MilestoneCard milestone={m} />}
            />
          </div>
          <p className="mx-auto mt-10 max-w-2xl text-center text-[13px] leading-relaxed text-ink-muted">
            {ROADMAP_DISCLAIMER}
          </p>
        </section>

        {/* ---- CTA: the trail is walkable today ---- */}
        <section className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <Reveal>
            <Card className="flex flex-col items-center gap-5 bg-gradient-to-br from-surface to-accent-soft/70 p-8 text-center shadow-pop sm:p-10">
              <h2 className="max-w-xl font-display text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">
                Every mile ahead starts from a trail you can walk today
              </h2>
              <p className="max-w-xl text-[15px] leading-relaxed text-ink-muted">
                The reservation model is live on Stellar Testnet:{" "}
                deposit-backed RSVPs, QR check-ins with instant refunds, and{" "}
                on-chain no-show handling. No dates on the milestones above —{" "}
                but the first flag on the map is already planted.
              </p>
              <div className="flex w-full flex-col items-center justify-center gap-3 sm:w-auto sm:flex-row">
                <Button size="lg" onClick={() => navigate("/app/explore")}>
                  Explore live events
                </Button>
                <Button
                  size="lg"
                  variant="secondary"
                  onClick={() => navigate("/app/create")}
                >
                  Create an event
                </Button>
              </div>
            </Card>
          </Reveal>
        </section>
      </main>
      <Footer />
    </div>
  );
}
