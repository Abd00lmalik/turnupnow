import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CreateEventPage } from "@/features/create/CreateEventPage";
import { ToastProvider } from "@/components/ui/Toast";
import type { EventInfo } from "@/lib/types";
import { scValToNative } from "@/lib/stellar/scval";

/**
 * The live creation journey: the form submits a real transaction, the
 * mutation resolves once the transaction is committed on-chain (the submit
 * pipeline's send+confirm evidence, mocked at its seam) and the new event
 * is discovered by a positive match - then the success screen shows the
 * event name and the contract-issued check-in QR (save / share / copy)
 * without any navigation. A rejected wallet approval or failed execution
 * keeps the form and surfaces the wallet's / contract's message. A
 * committed-but-unlisted event keeps the confirmed result with a
 * read-only retry - never a failure and never a second transaction.
 */

const ORG = "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN";

const appState = {
  refresh: vi.fn(),
  wallet: { status: "connected" as const, address: ORG },
};
vi.mock("@/lib/wallet/WalletProvider", () => ({
  useApp: () => appState,
}));

/* Transaction layer: submission surface mocked at its seam, builders and
   error classes real. Hoisted because useMutations imports the tx module
   dynamically, so the mock factory runs before the test body. */
const { submitContractTx } = vi.hoisted(() => ({
  submitContractTx: vi.fn(),
}));
vi.mock("@/lib/stellar/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/tx")>();
  return { ...actual, submitContractTx };
});

/* Read layer mocked at its views; the created event view is built from the
   ACTUAL create_event call arguments (decoded from the built ScVals) so
   discovery matches exactly (name, time, capacity, deposit). */
const fetchOrganizerEventIdsLive = vi.fn();
const fetchEventLive = vi.fn();
const fetchEventQRLive = vi.fn();
vi.mock("@/lib/stellar/views", () => ({
  fetchOrganizerEventIdsLive: (...a: unknown[]) => fetchOrganizerEventIdsLive(...a),
  fetchEventLive: (...a: unknown[]) => fetchEventLive(...a),
  fetchEventQRLive: (...a: unknown[]) => fetchEventQRLive(...a),
}));

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(
      async (payload: string) => `data:image/png;base64,${btoa(payload)}`,
    ),
  },
}));

const HASH = "7ac3017c0200ff2e2e7c0706880f8ff34ea3cc3f1b9f4383d0367e7a6f2f0e6b";
const QR_PAYLOAD = "turnup://checkin/7/tu-livedemosecr";
const FORM_NAME = "Stellar Builders Meetup";

/** Build the event view the contract would return, from the submitted
 *  create_event arguments (decoded from the built ScVals). */
async function eventViewFromCall(id: number): Promise<EventInfo> {
  const call = submitContractTx.mock.calls.at(-1)![0] as {
    args: () => Promise<unknown[]>;
  };
  const a = (await call.args()).map((v) =>
    scValToNative(v as never),
  ) as unknown[];
  return {
    id,
    name: String(a[1]),
    description: String(a[2]),
    organizer: String(a[0]),
    eventTime: Number(a[3]),
    location: String(a[4]),
    onlineDetails: String(a[5]),
    depositStroops: Number(a[7]),
    depositAsset: "XLM",
    depositAssetSac: String(a[6]),
    capacity: Number(a[8]),
    reservedCount: 0,
    attendeesCount: 0,
    reservationCutoff: Number(a[9]),
    checkInOpen: Number(a[10]),
    endTime: Number(a[11]),
    policy: Number(a[12]) as EventInfo["policy"],
    beneficiary: a[13] ? String(a[13]) : "",
    bondStroops: Number(a[14] ?? 0),
    status: 0,
    outcome: 0,
    locked: false,
    editsUsed: false,
  };
}

function ui(withProbe = false) {
  function PathProbe() {
    path = useLocation().pathname;
    return null;
  }
  return (
    <ToastProvider>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: 1 } } })
        }
      >
        <MemoryRouter initialEntries={["/app/create"]}>
          {withProbe && <PathProbe />}
          <CreateEventPage />
        </MemoryRouter>
      </QueryClientProvider>
    </ToastProvider>
  );
}

let path = "";

/** Step through the form to the submit button and press it. */
async function fillAndSubmit() {
  /* step 1: identity */
  fireEvent.change(screen.getByLabelText(/event name/i), {
    target: { value: FORM_NAME },
  });
  fireEvent.change(screen.getByLabelText(/^location$/i), {
    target: { value: "Lisbon" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  /* step 2: schedule (defaults are valid) */
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));

  /* step 3: rules (defaults are valid) */
  fireEvent.click(await screen.findByRole("button", { name: /create event/i }));

  /* The confirmed screen appears either immediately (ready) or after the
     bounded discovery budget (~15s with failing reads, created-unlisted). */
  return screen.findByText(/^Event confirmed on-chain$/, undefined, { timeout: 22_000 });
}

beforeEach(() => {
  submitContractTx
    .mockReset()
    .mockResolvedValue({ confirmed: true, hash: HASH, height: 1_700_000 });
  fetchOrganizerEventIdsLive
    .mockReset()
    .mockResolvedValueOnce([1, 2]) /* pre-submit snapshot */
    .mockResolvedValue([1, 2, 7]); /* after the tx: the new event */
  fetchEventLive.mockReset().mockImplementation(async (id: number) =>
    id === 7 ? await eventViewFromCall(7) : undefined,
  );
  fetchEventQRLive.mockReset().mockResolvedValue(QR_PAYLOAD);
});

afterEach(() => {
  delete (navigator as { share?: unknown }).share;
});

describe("CreateEventPage success screen (live journey)", () => {
  it("shows the created event with its organizer check-in QR immediately", async () => {
    render(ui());

    const banner = await fillAndSubmit();
    expect(banner).toBeInTheDocument();

    /* exactly one create_event submission was confirmed before any
       success was shown */
    expect(submitContractTx).toHaveBeenCalledTimes(1);
    expect(submitContractTx).toHaveBeenCalledWith(
      expect.objectContaining({ func: "create_event" }),
    );

    /* the event name is shown on the success screen */
    expect(screen.getByText(FORM_NAME)).toBeInTheDocument();

    /* the contract-issued QR payload is rendered with its actions */
    expect(await screen.findByText(QR_PAYLOAD)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save QR" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Share code" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy code" })).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: /check-in qr code/i }),
    ).toBeInTheDocument();

    /* the QR notes when it activates */
    expect(
      screen.getByText(/activates for guests once you start check-in/i),
    ).toBeInTheDocument();
  });

  it("links to the newly created event's page", async () => {
    render(ui(true));

    await fillAndSubmit();

    /* the new event's ID comes from on-chain discovery, not the form */
    const payload = await screen.findByText(QR_PAYLOAD);
    expect(payload).toBeInTheDocument();
    expect(fetchEventLive).toHaveBeenCalledWith(7);

    fireEvent.click(screen.getByRole("button", { name: /view event page/i }));
    await waitFor(() => expect(path).toBe("/app/events/7"));
  });

  it("resets to a blank form for another event", async () => {
    render(ui());

    await fillAndSubmit();

    fireEvent.click(screen.getByRole("button", { name: /create another/i }));
    await waitFor(() =>
      expect(screen.getByLabelText(/event name/i)).toHaveValue(""),
    );
    expect(screen.getByText("Create an event")).toBeInTheDocument();
  });
});

describe("CreateEventPage when the chain is slow to list the confirmed event (created-unlisted)", () => {
  /* The owner-reported freeze: the create_event transaction committed, but
     the degraded RPC could not list the event afterwards. The confirmed
     transaction must be preserved - success screen with a READ-ONLY retry
     - and no second transaction may ever be signed. */
  it("keeps the confirmed result, shows the tx hash and a read-only Find-my-event retry", async () => {
    /* every organizer read times out during the outage */
    fetchOrganizerEventIdsLive.mockReset().mockRejectedValue(new Error("timeout"));
    fetchEventLive.mockReset().mockResolvedValue(undefined);
    fetchEventQRLive.mockReset().mockRejectedValue(new Error("timeout"));

    render(ui());

    await fillAndSubmit();

    /* the confirmed screen (NOT an endless "Creating on-chain...") */
    expect(screen.getByText(FORM_NAME)).toBeInTheDocument();
    expect(screen.getByText(/network is just slow to list it/i)).toBeInTheDocument();
    expect(screen.getByText(/do not need to create it again/i)).toBeInTheDocument();
    /* the committed transaction hash is shown for transparency */
    expect(screen.getByText(HASH)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /find my event/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /go to dashboard/i }),
    ).toBeInTheDocument();
    /* no QR is claimed while the event is unlisted */
    expect(screen.queryByText(QR_PAYLOAD)).not.toBeInTheDocument();
  }, 20_000);

  it("Find my event resolves the ID and shows the QR - without a second transaction", async () => {
    fetchOrganizerEventIdsLive.mockReset().mockRejectedValue(new Error("timeout"));
    fetchEventLive.mockReset().mockResolvedValue(undefined);
    fetchEventQRLive.mockReset().mockRejectedValue(new Error("timeout"));

    render(ui());

    await fillAndSubmit();

    /* the outage lifts: reads work again */
    fetchOrganizerEventIdsLive.mockReset().mockResolvedValue([1, 2, 7]);
    fetchEventLive.mockImplementation(async (id: number) =>
      id === 7 ? await eventViewFromCall(7) : undefined,
    );
    fetchEventQRLive.mockReset().mockResolvedValue(QR_PAYLOAD);

    fireEvent.click(screen.getByRole("button", { name: /find my event/i }));

    /* the full QR screen takes over */
    expect(await screen.findByText(QR_PAYLOAD, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Save QR" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/save it or share it with attendees/i)).toBeInTheDocument();

    /* exactly ONE create_event transaction was ever signed - the retry is
       read-only and cannot duplicate the owner's event */
    expect(submitContractTx).toHaveBeenCalledTimes(1);
    expect(submitContractTx).toHaveBeenCalledWith(
      expect.objectContaining({ func: "create_event" }),
    );
  }, 25_000);

  it("surfaces an honest still-not-listed notice when the outage persists", async () => {
    fetchOrganizerEventIdsLive.mockReset().mockRejectedValue(new Error("timeout"));
    fetchEventLive.mockReset().mockResolvedValue(undefined);
    fetchEventQRLive.mockReset().mockRejectedValue(new Error("timeout"));

    render(ui());

    await fillAndSubmit();

    fireEvent.click(screen.getByRole("button", { name: /find my event/i }));

    await waitFor(
      () => expect(screen.getByText(/still catching up/i)).toBeInTheDocument(),
      { timeout: 12_000 },
    );
    /* the confirmed screen is still there - retryable, never a failure */
    expect(screen.getByText(HASH)).toBeInTheDocument();
    expect(submitContractTx).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe("CreateEventPage QR loading resilience", () => {
  it("recovers the check-in QR with the Retry button when its read fails", async () => {
    fetchEventQRLive.mockReset().mockRejectedValue(new Error("timeout"));

    render(ui());

    await fillAndSubmit();

    /* the QR read failed into its recoverable error state (after React
       Query's single retry) */
    expect(
      await screen.findByText(/could not be loaded here/i, undefined, { timeout: 4000 }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Retry" }),
    ).toBeInTheDocument();

    /* the read recovers on the explicit retry */
    fetchEventQRLive.mockReset().mockResolvedValue(QR_PAYLOAD);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText(QR_PAYLOAD, undefined, { timeout: 4000 })).toBeInTheDocument();
  }, 15_000);
});

describe("CreateEventPage when the wallet approves but never reports back (owner-reported freeze)", () => {
  /* Production evidence (Dec 13): the wallet approved and broadcast -
     event #45 exists on-chain with the exact submitted parameters - but
     its bridge never resolved the page's request, so the app sat on
     "Creating on-chain…" and the organizer QR never appeared. The chain
     watchdog must find the event read-only and reach the QR screen
     without any resubmission. */
  it("shows the waiting hint, then checks the chain itself and reaches the check-in QR", async () => {
    submitContractTx.mockReset().mockReturnValue(new Promise(() => {})); /* never settles */
    fetchOrganizerEventIdsLive.mockReset()
      .mockResolvedValueOnce([1, 2]) /* pre-submit snapshot */
      .mockResolvedValue([1, 2, 45]); /* the creation landed on-chain */
    fetchEventLive.mockReset().mockImplementation(async (id: number) =>
      id === 45 ? await eventViewFromCall(45) : undefined,
    );
    fetchEventQRLive.mockReset().mockResolvedValue(QR_PAYLOAD);

    render(ui());

    fireEvent.change(screen.getByLabelText(/event name/i), {
      target: { value: "DevFest" },
    });
    fireEvent.change(screen.getByLabelText(/^location$/i), {
      target: { value: "Kano" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: /create event/i }));

    /* the reassurance hint replaces the bare spinner while the
       watchdog rescue is in flight */
    expect(
      await screen.findByText(/taking longer than usual/i, undefined, {
        timeout: 20_000,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/do not create the event again/i),
    ).toBeInTheDocument();

    /* the watchdog resolves "ready" from the chain and the full QR
       screen takes over - no endless "Creating on-chain…" */
    expect(
      await screen.findByText(QR_PAYLOAD, undefined, { timeout: 15_000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("DevFest")).toBeInTheDocument();
    expect(
      screen.queryByText(/taking longer than usual/i),
    ).not.toBeInTheDocument();

    /* exactly ONE create_event transaction was ever signed - the rescue
       is read-only and cannot duplicate the owner's event */
    expect(submitContractTx).toHaveBeenCalledTimes(1);
    expect(submitContractTx).toHaveBeenCalledWith(
      expect.objectContaining({ func: "create_event" }),
    );
  }, 60_000);
});

describe("CreateEventPage failures stay honest (live)", () => {
  it("keeps the form and surfaces the wallet's rejection message", async () => {
    const { WalletError } = await import("@/lib/wallet/freighter");
    submitContractTx.mockRejectedValue(
      new WalletError({ code: 4000, message: "The request was rejected in your wallet." }),
    );

    render(ui());

    fireEvent.change(screen.getByLabelText(/event name/i), {
      target: { value: "Live Event" },
    });
    fireEvent.change(screen.getByLabelText(/^location$/i), {
      target: { value: "Lisbon" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: /create event/i }));

    await waitFor(() =>
      expect(screen.getByText(/rejected in your wallet/i)).toBeInTheDocument(),
    );
    /* the form is still there - no success screen */
    expect(
      screen.queryByText(/organizer check-in qr - one shared code/i),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Create an event")).toBeInTheDocument();
  });

  it("keeps the form and surfaces the contract's rejection when execution fails", async () => {
    const { TxExecutionError } = await import("@/lib/stellar/tx");
    submitContractTx.mockRejectedValue(
      new TxExecutionError("The check-in window must open before the event ends."),
    );

    render(ui());

    fireEvent.change(screen.getByLabelText(/event name/i), {
      target: { value: "Live Event" },
    });
    fireEvent.change(screen.getByLabelText(/^location$/i), {
      target: { value: "Lisbon" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: /create event/i }));

    await waitFor(() =>
      expect(
        screen.getByText(/the check-in window must open before the event ends/i),
      ).toBeInTheDocument(),
    );
    expect(
      screen.queryByText(/^Event confirmed on-chain$/),
    ).not.toBeInTheDocument();
    /* no success screen appeared and no QR was ever claimed */
    expect(fetchEventLive).not.toHaveBeenCalled();
  });
});
