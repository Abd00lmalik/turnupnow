import type { EventInfo } from "@/lib/types";
import { EventStatus, EventOutcome, Policy, type AssetCode, type PolicyValue } from "@/lib/stellar/constants";
import { XLM_SAC_ID, USDC_SAC_ID } from "@/lib/stellar/assets";

/**
 * LANDING SHOWCASE (owner-approved rule change, 2026-12-13).
 *
 * The marketing landing page's "What's on TurnUp" section renders THIS
 * curated static dataset ONLY - it never reads the chain, so it always
 * paints instantly and never depends on the chain being reachable (the
 * section previously showed a loading/error state whenever the RPC
 * was down, which is what the owner wanted gone).
 *
 * The events are REALISTIC ILLUSTRATIONS (real-sounding names and
 * venues) - they are not real on-chain events, and the section says
 * so once, plainly, in its copy. They are never navigable and never
 * mixed with live data; the "Browse all events" link opens the app,
 * where everything is the real chain state (live-only rule unchanged).
 *
 * ids stay in the 900-range (never a real contract id) and the schedule
 * is relative to "now", so the dates always look upcoming.
 */

const HOUR = 3_600;
const DAY = 24 * HOUR;

export function showcaseEvents(): EventInfo[] {
  const now = Math.floor(Date.now() / 1000);

  const ev = (
    id: number,
    name: string,
    description: string,
    location: string,
    dayOffset: number,
    hourOfDay: number,
    durationHrs: number,
    depositStroops: number,
    depositAsset: AssetCode,
    capacity: number,
    reservedCount: number,
    policy: PolicyValue,
  ): EventInfo => {
    /* Anchor each event to a calendar day at a plausible local hour,
       regardless of when "now" is. */
    const day = (now + dayOffset * DAY) | 0;
    const midnight = day - (day % DAY);
    const eventTime = midnight + hourOfDay * HOUR;
    return {
      id,
      name,
      description,
      organizer: "GSHOWCASE0000000000000000000000000000000000000000000000",
      eventTime,
      location,
      onlineDetails: "",
      depositStroops,
      depositAsset,
      depositAssetSac: depositAsset === "XLM" ? XLM_SAC_ID : USDC_SAC_ID,
      capacity,
      reservedCount,
      attendeesCount: 0,
      reservationCutoff: eventTime - 2 * DAY,
      checkInOpen: eventTime - HOUR,
      endTime: eventTime + durationHrs * HOUR,
      policy,
      beneficiary: "",
      bondStroops: 0,
      status: EventStatus.Open,
      outcome: EventOutcome.None,
      locked: reservedCount > 0,
      editsUsed: false,
    };
  };

  return [
    ev(
      911,
      "Kano Developers Meetup - Building on Stellar",
      "Monthly gathering of the Kano builder community: this session covers writing your first Soroban contract, wallet UX on testnet, and open Q&A with tea and small chops.",
      "Bayero University Kano, Computer Science Block, Gwarzo Rd",
      2, 17, 3, 20_000_000, "XLM", 30, 12, Policy.Attendees,
    ),
    ev(
      912,
      "Lagos Founders Breakfast - Fintech Edition",
      "Early-morning session for fintech founders and operators in Lagos. Three lightning talks, structured matchmaking, and honest lessons from the trenches. Deposit holds your seat; it refunds when you show up.",
      "Co-Creation Hub (CcHUB), 294 Herbert Macaulay Way, Yaba, Lagos",
      5, 8, 2, 1_500_000, "USDC", 30, 25, Policy.Attendees,
    ),
    ev(
      913,
      "Abuja Crypto Payments 101 Workshop",
      "Hands-on workshop for developers integrating stablecoin payments: testnet wallets, one smart-contract escrow pattern, and a live settlement demo. Bring a laptop; slots are limited.",
      "NAF Conference Centre, Ahmadu Bello Way, Kado, Abuja",
      9, 10, 4, 3_000_000, "USDC", 8, 8, Policy.Organizer,
    ),
    ev(
      914,
      "Kano Board Game & Chess Night",
      "Casual evening of strategy games at the mall food court. All levels welcome - beginners get a 10-minute crash course. Your 1 XLM deposit reserves a table seat and comes back at check-in.",
      "Ado Bayero Mall Food Court, Zoo Road, Kano",
      3, 18, 3, 10_000_000, "XLM", 16, 11, Policy.Attendees,
    ),
    ev(
      915,
      "Port Harcourt Weekend Photowalk",
      "Early-morning photowalk through the park and waterfront: golden-hour shots, a coffee stop, and a friendly critique circle at the end. All cameras welcome - phones included.",
      "Port Harcourt Pleasure Park, Aba Road Expressway, Port Harcourt",
      6, 7, 3, 1_000_000, "USDC", 20, 9, Policy.Attendees,
    ),
    ev(
      916,
      "Ibadan Afrobeats Dance Class - Beginners Welcome",
      "One beginner-friendly session, one routine, zero judgment. Learn the moves before the next wedding season; your deposit refunds the moment you check in at the door.",
      "Kakanfo Inn Conference Centre, Obafemi Awolowo Way, Bodija, Ibadan",
      4, 16, 2, 15_000_000, "XLM", 15, 14, Policy.Organizer,
    ),
  ];
}
