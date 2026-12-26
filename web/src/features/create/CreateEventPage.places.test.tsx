import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CreateEventPage } from "@/features/create/CreateEventPage";
import { ToastProvider } from "@/components/ui/Toast";
import { scValToNative } from "@/lib/stellar/scval";

/**
 * The Geoapify location journey in the create form: the organizer
 * types a venue, Geoapify suggestions appear, selecting one populates the
 * complete formatted address, and the SAVED event carries that address.
 * Manual entry remains available as the fallback when the API is not
 * configured or fails.
 */

const ORG = "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN";
const appState = { refresh: vi.fn(),
  wallet: { status: "connected" as const, address: ORG } };
vi.mock("@/lib/wallet/WalletProvider", () => ({ useApp: () => appState }));

/* Transaction layer: submission surface mocked at its seam, builders
   real. Hoisted because the mock factory runs before the test body. */
const { submitContractTx } = vi.hoisted(() => ({
  submitContractTx: vi.fn(),
}));
vi.mock("@/lib/stellar/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/tx")>();
  return { ...actual, submitContractTx };
});

const fetchOrganizerEventIdsLive = vi.fn();
const fetchEventLive = vi.fn();
const fetchEventQRLive = vi.fn();
vi.mock("@/lib/stellar/views", () => ({
  fetchOrganizerEventIdsLive: (...a: unknown[]) => fetchOrganizerEventIdsLive(...a),
  fetchEventLive: (...a: unknown[]) => fetchEventLive(...a),
  fetchEventQRLive: (...a: unknown[]) => fetchEventQRLive(...a),
}));

/* Geoapify surface: configured with one Kano venue by default. */
const fetchPlaceSuggestions = vi.fn();
const resolveSelectedPlace = vi.fn();
vi.mock("@/lib/places/geoapify", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/places/geoapify")>();
  return {
    ...actual,
    placesConfigured: () => true,
    fetchPlaceSuggestions: (...a: unknown[]) => fetchPlaceSuggestions(...a),
    resolveSelectedPlace: (...a: unknown[]) => resolveSelectedPlace(...a),
  };
});

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async (payload: string) => `data:image/png;base64,${btoa(payload)}`),
  },
}));

const FULL_ADDRESS = "Bayero University Kano, Gwarzo Rd, Kano 7006, Nigeria";

function ui() {
  return (
    <ToastProvider>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/app/create"]}>
          <CreateEventPage />
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>
  );
}

beforeEach(() => {
  submitContractTx
    .mockReset()
    .mockResolvedValue({ confirmed: true, hash: "7ac3017c0200ff2e2e7c0706880f8ff34ea3cc3f1b9f4383d0367e7a6f2f0e6b", height: 1_700_000 });
  fetchOrganizerEventIdsLive
    .mockResolvedValueOnce([1, 2])
    .mockResolvedValue([1, 2, 7]);
  fetchEventLive.mockReset().mockImplementation(async (id: number) => {
    if (id !== 7) return undefined;
    /* Build the view the contract would return FROM the submitted call
       args (decoded from the built ScVals), so the post-commit discovery
       positively matches (name, time, capacity, deposit) exactly like
       the live flow. */
    const call = submitContractTx.mock.calls.at(-1)?.[0] as
      | { args: () => Promise<unknown[]> }
      | undefined;
    const raw = (await call?.args?.()) ?? [];
    const a = raw.map((v) =>
      typeof v === "object" && v !== null && "value" in (v as object)
        ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
          scValToNative(v as never)
        : v,
    ) as unknown[];
    return {
      id: 7,
      name: String(a[1] ?? "Stellar Builders Meetup"),
      description: String(a[2] ?? ""),
      organizer: ORG,
      eventTime: Number(a[3] ?? 0),
      location: String(a[4] ?? ""),
      onlineDetails: String(a[5] ?? ""),
      depositStroops: Number(a[7] ?? 0),
      depositAsset: "XLM",
      depositAssetSac: String(a[6] ?? "C" + "A".repeat(55)),
      capacity: Number(a[8] ?? 0),
      reservedCount: 0,
      attendeesCount: 0,
      reservationCutoff: Number(a[9] ?? 0),
      checkInOpen: Number(a[10] ?? 0),
      endTime: Number(a[11] ?? 0),
      policy: Number(a[12] ?? 1),
      beneficiary: a[13] ? String(a[13]) : "",
      bondStroops: Number(a[14] ?? 0),
      status: 1,
      outcome: 0,
      locked: false,
    };
  });
  fetchEventQRLive.mockReset().mockResolvedValue("turnup://checkin/7/tu-places1");
  fetchPlaceSuggestions.mockReset().mockResolvedValue([
    {
      text: "Bayero University Kano, Gwarzo Rd",
      mainText: "Bayero University Kano",
      secondaryText: "Gwarzo Rd, Kano 7006, Nigeria",
      placeId: "place-buk",
    },
  ]);
  resolveSelectedPlace.mockReset().mockResolvedValue({
    name: "Bayero University Kano",
    formattedAddress: "Gwarzo Rd, Kano 7006, Nigeria",
    placeId: "place-buk",
    lat: 11.9784,
    lng: 8.4761,
  });
});

/** Step 1 with a Google-selected location, then continue to review. */
async function selectGoogleLocation() {
  fireEvent.change(screen.getByLabelText(/event name/i), {
    target: { value: "Stellar Builders Meetup" },
  });

  const location = screen.getByLabelText(/^location$/i);
  fireEvent.change(location, { target: { value: "Bayero Uni" } });
  /* the suggestion appears after the debounce */
  const suggestion = await screen.findByText(
    "Bayero University Kano",
    {},
    { timeout: 3000 },
  );
  fireEvent.click(suggestion);

  /* the field now holds the complete formatted address */
  await waitFor(() =>
    expect(screen.getByLabelText(/^location$/i)).toHaveValue(FULL_ADDRESS),
  );

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

describe("CreateEventPage Google Maps location journey", () => {
  it("shows Google suggestions and populates the complete formatted address on selection", async () => {
    render(ui());
    await selectGoogleLocation();

    /* the review summary shows the selected address + the maps link */
    expect(screen.getByText(FULL_ADDRESS)).toBeInTheDocument();
    const mapsLink = screen.getByRole("link", { name: /open in google maps/i });
    expect(mapsLink).toHaveAttribute(
      "href",
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        "Gwarzo Rd, Kano 7006, Nigeria",
      )}`,
    );
  });

  it("saves the complete formatted address with the event (the create_event contract call)", async () => {
    render(ui());
    await selectGoogleLocation();

    fireEvent.click(await screen.findByRole("button", { name: /create event/i }));
    await screen.findByText(/^Event confirmed on-chain$/, {}, { timeout: 4000 });

    const call = submitContractTx.mock.calls.at(-1)![0] as {
      args: () => Promise<unknown[]>;
    };
    const raw = await call.args();
    expect(String(scValToNative(raw[4] as never))).toBe(FULL_ADDRESS);
  });

  it("keeps manual location entry working when the Google API fails", async () => {
    fetchPlaceSuggestions.mockRejectedValue(new Error("api down"));
    render(ui());

    fireEvent.change(screen.getByLabelText(/event name/i), {
      target: { value: "Manual Meetup" },
    });
    fireEvent.change(screen.getByLabelText(/^location$/i), {
      target: { value: "My own venue street 5" },
    });

    /* the field degrades gracefully - the manual value is kept */
    expect(screen.getByLabelText(/^location$/i)).toHaveValue("My own venue street 5");

    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: /create event/i }));
    await screen.findByText(/^Event confirmed on-chain$/, {}, { timeout: 4000 });

    const call = submitContractTx.mock.calls.at(-1)![0] as {
      args: () => Promise<unknown[]>;
    };
    const raw = await call.args();
    expect(String(scValToNative(raw[4] as never))).toBe("My own venue street 5");
  });
});
