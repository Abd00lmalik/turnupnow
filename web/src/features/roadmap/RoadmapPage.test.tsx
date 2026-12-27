import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { RoadmapPage } from "@/features/roadmap/RoadmapPage";
import {
  ROADMAP_MILESTONES,
  ROADMAP_STATUSES,
} from "@/features/roadmap/roadmapData";

/**
 * Roadmap page honesty contract:
 *  - every milestone from the data module renders with its status label;
 *  - statuses come from the shared status vocabulary (no invented labels);
 *  - the "not shipped today" line appears on every non-available milestone
 *    and every future milestone carries planned/vision language — the page
 *    must never read future work as existing functionality;
 *  - the origin (foundation) is Available and the destination is Mainnet.
 */

const MILESTONE_TITLES = ROADMAP_MILESTONES.map((m) => m.title);

describe("RoadmapPage", () => {
  it("renders every milestone with its declared status label", () => {
    render(
      <MemoryRouter>
        <RoadmapPage />
      </MemoryRouter>,
    );

    for (const m of ROADMAP_MILESTONES) {
      expect(screen.getByText(m.title)).toBeTruthy();
      const expectedLabel = ROADMAP_STATUSES[m.status].label;
      // Status labels repeat across cards; assert at least the right count.
      const labels = screen.getAllByText(expectedLabel);
      expect(labels.length).toBeGreaterThanOrEqual(
        ROADMAP_MILESTONES.filter((x) => x.status === m.status).length,
      );
    }

    // The legend explains the full status vocabulary.
    for (const meta of Object.values(ROADMAP_STATUSES)) {
      expect(
        screen.getAllByText(meta.label, { exact: false }).length,
      ).toBeGreaterThan(0);
    }
  });

  it("marks only the foundation as Available and never marks future work complete", () => {
    const available = ROADMAP_MILESTONES.filter((m) => m.status === "available");
    expect(available.length).toBe(1);
    expect(available[0].origin).toBe(true);

    const mainnet = ROADMAP_MILESTONES.find((m) => m.destination);
    expect(mainnet).toBeDefined();
    expect(mainnet!.status).toBe("planned");
  });

  it("carries an explicit honesty line on every milestone", () => {
    for (const m of ROADMAP_MILESTONES) {
      expect(m.notShippedNote.length).toBeGreaterThan(10);
      if (m.status !== "available") {
        expect(
          /not|planned|future/i.test(m.notShippedNote),
        ).toBe(true);
      }
    }
  });

  it("never claims dates, percentages or launch times", () => {
    for (const m of ROADMAP_MILESTONES) {
      const blob = `${m.summary} ${m.notShippedNote} ${m.features
        .map((f) => `${f.title} ${f.detail ?? ""}`)
        .join(" ")}`;
      expect(/\b(19|20)\d{2}\b|\d+%|Q[1-4]\b/.test(blob)).toBe(false);
    }
  });

  it("lists every roadmap milestone the product committed to", () => {
    expect(MILESTONE_TITLES).toEqual([
      "The foundation",
      "Ticketing arrives",
      "Better event management",
      "Discovery and community",
      "A richer event economy",
      "Stellar Mainnet",
    ]);
  });

  it("links the page back into the app and the landing site", () => {
    render(
      <MemoryRouter>
        <RoadmapPage />
      </MemoryRouter>,
    );
    expect(screen.getAllByText("Open app").length).toBeGreaterThan(0);
    expect(screen.getByText("Explore live events")).toBeTruthy();
    expect(screen.getAllByText("Create an event").length).toBeGreaterThan(0);
  });
});
