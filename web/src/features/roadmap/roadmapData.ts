/**
 * TurnUp product roadmap — the single source of truth for /roadmap.
 *
 * This module is the ONLY place milestone copy lives. The page renders
 * whatever is declared here, so updating the public roadmap is a data
 * edit, not a layout job.
 *
 * Honesty rules for this file:
 *  - `available` means the capability ships in this repository TODAY.
 *    Verify against the actual code before assigning it — never mark a
 *    feature complete merely because documentation mentions it.
 *  - No dates, percentages or delivery commitments. Direction only.
 *  - Features under future milestones are PLANS, never claims. Each
 *    milestone card carries its own "not shipped today" line.
 *  - Today TurnUp is a deposit-backed RESERVATION platform; ticket
 *    sales, waitlists, promo codes and similar features are roadmap
 *    items, not existing functionality.
 */

export type RoadmapStatus =
  | "available"
  | "in-progress"
  | "planned"
  | "future-vision";

export interface RoadmapStatusMeta {
  /** Label shown to users. */
  label: string;
  /** One-line explanation used in the "how to read this map" legend. */
  description: string;
}

/** Canonical status order for the legend. */
export const ROADMAP_STATUSES: Record<RoadmapStatus, RoadmapStatusMeta> = {
  available: {
    label: "Available",
    description: "Shipped and live in the app today.",
  },
  "in-progress": {
    label: "In progress",
    description: "Being actively built right now.",
  },
  planned: {
    label: "Planned",
    description: "Committed future work — not started yet.",
  },
  "future-vision": {
    label: "Future vision",
    description: "A direction to explore after the planned milestones.",
  },
};

export interface RoadmapFeature {
  /** Short feature name. */
  title: string;
  /** Optional one-line detail. */
  detail?: string;
}

export interface RoadmapMilestone {
  id: string;
  /** Small label above the title, e.g. "Milestone 1". */
  kicker: string;
  title: string;
  status: RoadmapStatus;
  /** 1–2 sentences summarising the milestone. */
  summary: string;
  /** Explicit honesty line — keeps plans from reading as features. */
  notShippedNote: string;
  features: RoadmapFeature[];
  /** Marks the trailhead ("where TurnUp stands today"). */
  origin?: boolean;
  /** Marks the final destination of the map. */
  destination?: boolean;
}

export const ROADMAP_MILESTONES: RoadmapMilestone[] = [
  {
    id: "foundation",
    kicker: "The starting point",
    title: "The foundation",
    status: "available",
    origin: true,
    summary:
      "TurnUp today: an event reservation platform on Stellar. Organizers create events, attendees lock a refundable deposit to reserve, and everyone plays by the same on-chain rules.",
    notShippedNote:
      "Live on Stellar Testnet — every capability below is verified in the repository, not just described in docs.",
    features: [
      {
        title: "On-chain event creation and reservations",
        detail: "Organizers set deposit, capacity and schedule; spots are claimed on-chain.",
      },
      {
        title: "Refundable deposits in supported Stellar assets",
        detail: "XLM or USDC, escrowed by the Soroban contract — never by the website.",
      },
      {
        title: "QR-based event check-in",
        detail: "One shared event QR at the venue; the organizer can rotate the secret anytime.",
      },
      {
        title: "No-show handling and settlement",
        detail: "Three policies, deterministic payouts, participant-triggered settlement.",
      },
      {
        title: "Attendee and organizer experiences",
        detail: "Explore, My Spots, event management, scanner and dashboard views.",
      },
    ],
  },
  {
    id: "ticketing",
    kicker: "Milestone 1",
    title: "Ticketing arrives",
    status: "planned",
    summary:
      "TurnUp evolves beyond refundable reservations into a platform that also sells real event tickets. The deposit model stays; ticket payments join it as a first-class citizen.",
    notShippedNote:
      "Planned expansion — ticket sales are not available today. TurnUp currently takes refundable deposits only.",
    features: [
      { title: "Free and paid tickets" },
      {
        title: "Multiple ticket categories",
        detail: "Such as Early Bird, Regular and VIP.",
      },
      { title: "Ticket quantity limits" },
      { title: "Sales opening and closing dates" },
      { title: "Ticket purchase and ownership records" },
      {
        title: "A clear line between deposits and payments",
        detail: "Refundable reservation deposits stay separate from ticket payments.",
      },
    ],
  },
  {
    id: "event-management",
    kicker: "Milestone 2",
    title: "Better event management",
    status: "planned",
    summary:
      "The tooling organizers need to run larger events with confidence: promotion, waitlists, analytics and a team around the door.",
    notShippedNote:
      "Planned — none of these organizer tools exist in the current app.",
    features: [
      { title: "Discount and promotional codes" },
      { title: "Event waitlists" },
      { title: "Custom attendee checkout questions" },
      { title: "Improved attendee management" },
      { title: "Event sales and attendance analytics" },
      {
        title: "Delegated check-in staff",
        detail: "Scanner permissions for the door team.",
      },
      { title: "Organizer profiles" },
    ],
  },
  {
    id: "discovery-community",
    kicker: "Milestone 3",
    title: "Discovery and community",
    status: "future-vision",
    summary:
      "An audience that finds events — and the people who run them — on its own. Attendance becomes something you can show.",
    notShippedNote:
      "Future direction — exploratory, not committed to a release order.",
    features: [
      { title: "Improved event discovery and categories" },
      { title: "Organizer following" },
      { title: "Coming-soon events" },
      { title: "Event notifications and reminders" },
      { title: "Shareable ticket and event assets" },
      { title: "Attendance history and participation badges" },
    ],
  },
  {
    id: "event-economy",
    kicker: "Milestone 4",
    title: "A richer event economy",
    status: "future-vision",
    summary:
      "New ways for groups to attend and for organizers to grow: shared reservations, split costs, and rewards for the people who fill the room.",
    notShippedNote:
      "Future direction — possibilities, not promises; nothing here is implemented.",
    features: [
      { title: "Group reservations" },
      { title: "Split payments" },
      { title: "Promoter and referral commissions" },
      { title: "Multi-day event passes" },
      { title: "Ticket add-ons" },
      { title: "Loyalty and attendance rewards" },
      { title: "Community activities and event-based incentives" },
    ],
  },
  {
    id: "mainnet",
    kicker: "Milestone 5",
    title: "Stellar Mainnet",
    status: "planned",
    destination: true,
    summary:
      "The destination: TurnUp moves from Testnet development to a production blockchain environment, with real value guarded by an audited contract.",
    notShippedNote:
      "Planned — no mainnet deployment or security audit has happened yet. TurnUp runs on Stellar Testnet today.",
    features: [
      { title: "Smart contract security review and an independent audit" },
      { title: "Thorough testing of deposits, refunds, ticket payments and settlement" },
      { title: "Mainnet deployment of the Soroban contracts" },
      { title: "Production asset and network configuration" },
      { title: "Wallet and transaction reliability testing" },
      { title: "Production monitoring and incident response preparation" },
      { title: "Mainnet launch" },
    ],
  },
];

/** The honest line every roadmap page carries. */
export const ROADMAP_DISCLAIMER =
  "This map is direction, not a delivery schedule. No dates, no percentages, no promises — milestones may change as TurnUp grows.";
