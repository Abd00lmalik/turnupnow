import { act, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useCreateEvent,
  useDiscoverCreatedEvent,
  useReserve,
  useCheckIn,
  useActivateCheckIn,
  describeTxError,
  RECOVERY_GRACE_MS,
} from "@/hooks/useMutations";
import { Policy } from "@/lib/stellar/constants";
import type { EventInfo, MyReservationInfo } from "@/lib/types";
import { WalletSilentError } from "@/lib/wallet/freighter";

/**
 * Live-mode mutation semantics: wallet approval is not success. The
 * mutations resolve when the transaction is COMMITTED (the submit
 * pipeline's send+confirm evidence, mocked here at its seam); only after
 * a committed CreateEvent does the bounded discovery pass run, and its
 * failure NEVER turns the committed creation into an error - it resolves
 * created-unlisted with the confirmed tx hash instead.
 */

const ORG = "GAA56Z4KZIJNNYETCIICMLK7DFWKXWHT72QGCO44WMPDDMOEWRBFCTQN";

/* wallet context under test */
const appState = {
  wallet: { status: "connected" as const, address: ORG },
  refresh: vi.fn(),
};
vi.mock("@/lib/wallet/WalletProvider", () => ({
  useApp: () => appState,
}));

/* Transaction layer: submission surface mocked at its seam, builders and
   error classes real (the hooks build real ContractCall objects through
   the real tx* builders, and submitContractTx is the mocked boundary). */
vi.mock("@/lib/stellar/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/stellar/tx")>();
  return {
    ...actual,
    submitContractTx: vi.fn(),
    confirmTransaction: vi.fn(),
  };
});

/* Read layer mocked at its three views */
const fetchOrganizerEventIdsLive = vi.fn();
const fetchEventLive = vi.fn();
const fetchReservationLive = vi.fn();
vi.mock("@/lib/stellar/views", () => ({
  fetchOrganizerEventIdsLive: (...a: unknown[]) => fetchOrganizerEventIdsLive(...a),
  fetchEventLive: (...a: unknown[]) => fetchEventLive(...a),
  fetchReservationLive: (...a: unknown[]) => fetchReservationLive(...a),
}));

import { submitContractTx, confirmTransaction, TxExecutionError } from "@/lib/stellar/tx";

const mockSubmit = vi.mocked(submitContractTx);
const mockConfirm = vi.mocked(confirmTransaction);

const HASH = "7ac3017c0200ff2e2e7c0706880f8ff34ea3cc3f1b9f4383d0367e7a6f2f0e6b";

/** The submit pipeline's committed evidence (send + confirm succeeded). */
const COMMITTED = { confirmed: true, hash: HASH, height: 1_700_123 };

const createInput = {
  name: "Stellar Builders Meetup",
  description: "",
  eventTime: 1_900_000_000,
  location: "Lisbon",
  onlineDetails: "",
  asset: "XLM" as const,
  depositStroops: 50_000_000,
  capacity: 20,
  reservationCutoff: 1_899_900_000,
  checkInOpen: 1_899_999_000,
  endTime: 1_900_005_000,
  policy: Policy.Attendees,
  beneficiary: "",
  bondStroops: 0,
};

function eventView(id: number): EventInfo {
  return {
    id,
    name: createInput.name,
    description: "",
    organizer: ORG,
    eventTime: createInput.eventTime,
    location: createInput.location,
    onlineDetails: "",
    depositStroops: createInput.depositStroops,
    depositAsset: "XLM",
    depositAssetSac: "C" + "A".repeat(55),
    capacity: createInput.capacity,
    reservedCount: 0,
    attendeesCount: 0,
    reservationCutoff: createInput.reservationCutoff,
    checkInOpen: createInput.checkInOpen,
    endTime: createInput.endTime,
    policy: Policy.Attendees,
    beneficiary: "",
    bondStroops: 0,
    status: 1,
    outcome: 0,
    locked: false,
    editsUsed: false,
  };
}

let hooks: {
  create: ReturnType<typeof useCreateEvent>;
  discover: ReturnType<typeof useDiscoverCreatedEvent>;
  reserve: ReturnType<typeof useReserve>;
  checkIn: ReturnType<typeof useCheckIn>;
  activate: ReturnType<typeof useActivateCheckIn>;
};

function Probe() {
  hooks = {
    create: useCreateEvent(),
    discover: useDiscoverCreatedEvent(),
    reserve: useReserve(),
    checkIn: useCheckIn(),
    activate: useActivateCheckIn(),
  };
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  /* Default: every submission confirms (send + poll succeeded). */
  mockSubmit.mockResolvedValue(COMMITTED);
  mockConfirm.mockResolvedValue({ status: "committed", height: 1_700_000 });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Probe />
    </QueryClientProvider>,
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useCreateEvent (live)", () => {
  it("commits, discovers the new event ID and resolves ready with it", async () => {
    fetchOrganizerEventIdsLive
      .mockResolvedValueOnce([1, 2]) /* pre-submit snapshot */
      .mockResolvedValueOnce([1, 2, 7]) /* after the tx: the new event */
      .mockResolvedValue([1, 2, 7]);
    fetchEventLive.mockResolvedValue(eventView(7));

    const promise = hooks.create.mutateAsync(createInput);
    await vi.advanceTimersByTimeAsync(0);
    await expect(promise).resolves.toEqual({
      kind: "ready",
      eventId: 7,
      txHash: HASH,
    });

    /* the submit used the correct contract call shape */
    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ func: "create_event" }),
    );
    expect(fetchEventLive).toHaveBeenCalledWith(7);
  });

  it("tolerates delayed RPC state visibility with bounded polling", async () => {
    fetchOrganizerEventIdsLive
      .mockResolvedValueOnce([1]) /* snapshot */
      .mockResolvedValueOnce([1]) /* first poll: not indexed yet */
      .mockResolvedValueOnce([1]) /* second poll: still not there */
      .mockResolvedValue([1, 9]);
    fetchEventLive.mockResolvedValue(eventView(9));

    const promise = hooks.create.mutateAsync(createInput);
    /* advance through two 2s retry intervals */
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(promise).resolves.toEqual({
      kind: "ready",
      eventId: 9,
      txHash: HASH,
    });
  });

  it("keeps the committed transaction when discovery exceeds its budget (created-unlisted, never an error, never resubmitted)", async () => {
    /* The owner-reported freeze: the tx confirmed, but a degraded RPC
       could not list the event. The mutation must still RESOLVE (with the
       confirmed tx hash) so the success screen - not an endless
       "Creating on-chain..." - takes over. */
    fetchOrganizerEventIdsLive.mockResolvedValue([1, 2]);

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).resolves.toEqual({
      kind: "created-unlisted",
      txHash: HASH,
    });
    /* the 15s discovery budget exhausts after ~7 failing reads */
    await vi.advanceTimersByTimeAsync(30_000);
    await expectation;
    /* exactly one create_event transaction was ever signed */
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it("treats a failed pre-submit snapshot as UNKNOWN, not empty - and only accepts a positive match", async () => {
    /* Degraded RPC also failed the BEFORE snapshot. Old behavior: the
       empty snapshot made every older event look "fresh" and the latest
       one could be returned - showing the WRONG event's QR. Now: only an
       event that positively matches the submitted parameters is
       accepted. */
    fetchOrganizerEventIdsLive
      .mockRejectedValueOnce(new Error("timeout")) /* snapshot read fails */
      .mockResolvedValue([3, 5]); /* both older events, "fresh" now */
    fetchEventLive.mockImplementation(async (id: number) =>
      id === 5 ? eventView(5) : { ...eventView(3), name: "An older event", eventTime: 1 },
    );

    const promise = hooks.create.mutateAsync(createInput);
    await vi.advanceTimersByTimeAsync(0);
    const result = await promise;

    expect(result).toEqual({ kind: "ready", eventId: 5, txHash: HASH });
    /* the non-matching older event was checked but never accepted */
    expect(fetchEventLive).toHaveBeenCalledWith(3);
  });

  it("resolves created-unlisted when the snapshot failed and NOTHING matches yet", async () => {
    fetchOrganizerEventIdsLive
      .mockRejectedValueOnce(new Error("timeout")) /* snapshot fails */
      .mockResolvedValue([3]); /* only an older, different event */
    fetchEventLive.mockResolvedValue({ ...eventView(3), name: "An older event", eventTime: 1 });

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).resolves.toEqual({
      kind: "created-unlisted",
      txHash: HASH,
    });
    await vi.advanceTimersByTimeAsync(30_000);
    await expectation;
  });

  it("rejects when the wallet approval is rejected, without any chain reads", async () => {
    const { WalletError } = await import("@/lib/wallet/freighter");
    mockSubmit.mockRejectedValue(
      new WalletError({ code: 4000, message: "The request was rejected in your wallet." }),
    );

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).rejects.toThrow(/rejected in your wallet/i);
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
    /* only the pre-submit snapshot read happened - no confirmation,
       no event discovery, nothing after the rejection */
    expect(fetchOrganizerEventIdsLive).toHaveBeenCalledTimes(1);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(fetchEventLive).not.toHaveBeenCalled();
  });

  it("rejects when the transaction is included but execution failed", async () => {
    mockSubmit.mockRejectedValue(
      new TxExecutionError("The reservation cutoff must be in the future."),
    );

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).rejects.toThrow(
      "The reservation cutoff must be in the future.",
    );
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });

  it("ends in an honest UNKNOWN outcome when the wallet never reports back", async () => {
    /* The wallet signing bound lives inside the adapter (raced there);
       here it surfaces as WalletSilentError. The UNKNOWN outcome earns
       one read-only recovery pass (nothing was ever created) before the
       honest error surfaces. */
    mockSubmit.mockReset().mockRejectedValue(new WalletSilentError());
    fetchOrganizerEventIdsLive.mockReset().mockResolvedValue([1, 2]);

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).rejects.toThrow(/did not report back/i);
    /* the recovery pass exhausts its 8s budget without a match */
    await vi.advanceTimersByTimeAsync(10_000);
    await expectation;
    /* Nothing was resubmitted and no success was claimed. */
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(fetchEventLive).not.toHaveBeenCalled();
  });

  it("rescues the created event from the chain while the wallet never reports back (owner-reported freeze)", async () => {
    /* The exact production failure: the wallet approved, broadcast and
       then never called back - event #45 IS on-chain - while the app sat
       on "Creating on-chain…". The parallel chain watchdog must resolve
       "ready" from the chain's own evidence, without ever waiting for
       (or resubmitting through) the wallet. */
    mockSubmit.mockReset().mockReturnValue(new Promise(() => {})); /* never settles */
    fetchOrganizerEventIdsLive.mockReset()
      .mockResolvedValueOnce([1, 2]) /* pre-submit snapshot */
      .mockResolvedValue([1, 2, 45]); /* the creation landed on-chain */
    fetchEventLive.mockReset().mockResolvedValue(eventView(45));

    const promise = hooks.create.mutateAsync(createInput);
    /* the watchdog starts after its grace period and finds the event */
    await vi.advanceTimersByTimeAsync(RECOVERY_GRACE_MS + 5_000);
    await expect(promise).resolves.toEqual({
      kind: "ready",
      eventId: 45,
      txHash: "", /* the wallet never reported a hash */
    });
    /* exactly one create_event transaction was ever signed */
    expect(mockSubmit).toHaveBeenCalledTimes(1);
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("recovers the event with a read-only pass right after the wallet reports silence", async () => {
    /* Same freeze, but the wallet DOES answer - with silence
       (WalletSilentError). The post-error recovery pass finds the
       just-created event and still shows the QR flow. */
    mockSubmit.mockReset().mockRejectedValue(new WalletSilentError());
    fetchOrganizerEventIdsLive.mockReset()
      .mockResolvedValueOnce([1, 2])
      .mockResolvedValue([1, 2, 45]);
    fetchEventLive.mockReset().mockResolvedValue(eventView(45));

    const promise = hooks.create.mutateAsync(createInput);
    await vi.advanceTimersByTimeAsync(0);
    await expect(promise).resolves.toEqual({
      kind: "ready",
      eventId: 45,
      txHash: "",
    });
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });

  it("never recovers into an older identical event when the pre-submit snapshot failed", async () => {
    /* Without a snapshot a fresh event cannot be told apart from an
       older identical one (duplicate events are real on-chain), so BOTH
       recoveries stay disabled: the honest UNKNOWN error wins over a
       potentially wrong QR. */
    mockSubmit.mockReset().mockRejectedValue(new WalletSilentError());
    fetchOrganizerEventIdsLive.mockReset()
      .mockRejectedValueOnce(new Error("timeout")) /* snapshot failed */
      .mockResolvedValue([1, 2, 45]); /* would match - must be ignored */
    fetchEventLive.mockReset().mockResolvedValue(eventView(45));

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).rejects.toThrow(/did not report back/i);
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
    /* the older-looking event was never even read */
    expect(fetchEventLive).not.toHaveBeenCalled();
  });

  it("surfaces a committed-but-failed execution from the submit evidence", async () => {
    mockSubmit.mockRejectedValue(
      new TxExecutionError("The event is full."),
    );

    const promise = hooks.create.mutateAsync(createInput);
    const expectation = expect(promise).rejects.toThrow("The event is full.");
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });
});

describe("useDiscoverCreatedEvent (read-only retry)", () => {
  it("finds the confirmed event by positive match WITHOUT any transaction", async () => {
    /* The retry after a created-unlisted outcome must be READ-ONLY: no
       signing, no broadcast - otherwise a degraded RPC would duplicate the
       owner's event. */
    fetchOrganizerEventIdsLive.mockResolvedValue([1, 2, 7]);
    fetchEventLive.mockResolvedValue(eventView(7));

    await act(async () => {
      const promise = hooks.discover.mutateAsync({ organizer: ORG, input: createInput });
      await vi.advanceTimersByTimeAsync(0);
      await expect(promise).resolves.toBe(7);
    });

    expect(mockSubmit).not.toHaveBeenCalled();
    expect(mockConfirm).not.toHaveBeenCalled();
  });

  it("rejects honestly when the chain still has not listed the event", async () => {
    fetchOrganizerEventIdsLive.mockRejectedValue(new Error("timeout"));

    await act(async () => {
      const promise = hooks.discover.mutateAsync({ organizer: ORG, input: createInput });
      const expectation = expect(promise).rejects.toThrow(/still hasn't listed/i);
      await vi.advanceTimersByTimeAsync(20_000);
      await expectation;
    });
    /* still nothing was signed */
    expect(mockSubmit).not.toHaveBeenCalled();
  });
});

describe("useReserve (live)", () => {
  it("commits and resolves immediately with the correct contract call shape", async () => {
    await act(async () => {
      const promise = hooks.reserve.mutateAsync({
        eventId: 5,
        depositStroops: 50_000_000,
        asset: "XLM",
      });
      await vi.advanceTimersByTimeAsync(0);
      await promise;
    });

    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ func: "reserve" }),
    );
    /* single-op pull: no allowance field anymore — the contract pulls the
       deposit via a nested transfer under the same signature */
    expect("allowance" in mockSubmit.mock.calls[0][0]).toBe(false);
  });

  it("resolves immediately on commit evidence even while chain reads fail (the display catches up later)", async () => {
    /* A degraded RPC must never delay or fail a committed transaction:
       the success is decided by the submit evidence alone. The read-only
       rescue snapshot may fail (it simply disarms the rescue). */
    mockSubmit.mockResolvedValue(COMMITTED);
    fetchReservationLive.mockRejectedValue(new Error("timeout"));

    await act(async () => {
      const promise = hooks.reserve.mutateAsync({
        eventId: 5,
        depositStroops: 50_000_000,
        asset: "XLM",
      });
      await vi.advanceTimersByTimeAsync(0);
      await promise;
    });

    /* the (at most one) rescue snapshot never blocks or fails the flow,
       and no extra confirmation round-trip is needed */
    expect(fetchReservationLive.mock.calls.length).toBeLessThanOrEqual(1);
    expect(mockConfirm).not.toHaveBeenCalled();
    expect(appState.refresh).toHaveBeenCalled();
  });

  it("rejects when execution failed (e.g. full event) and surfaces the contract message", async () => {
    mockSubmit.mockRejectedValue(new TxExecutionError("The event is full."));

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    const expectation = expect(promise).rejects.toThrow("The event is full.");
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });
});

describe("useCheckIn (live)", () => {
  it("commits and resolves immediately once the wallet reports the commit", async () => {
    await act(async () => {
      const promise = hooks.checkIn.mutateAsync({ eventId: 5, secret: "s3cret" });
      await vi.advanceTimersByTimeAsync(0);
      await promise;
    });

    expect(mockSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ func: "check_in" }),
    );
    /* the deposit refund happened in the committed transaction itself;
       the display refresh is separate. The rescue machinery may have
       taken its single read-only pre-submit snapshot - that is the
       chain-as-source-of-truth arming read, never a blocker. */
    expect(fetchReservationLive.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("rejects when the contract rejects the check-in (duplicate/invalid secret)", async () => {
    mockSubmit.mockRejectedValue(
      new TxExecutionError("The check-in code does not match this event."),
    );

    const promise = hooks.checkIn.mutateAsync({ eventId: 5, secret: "wrong" });
    const expectation = expect(promise).rejects.toThrow(
      "The check-in code does not match this event.",
    );
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });
});

describe("chain-effect rescue (the silent-wallet freeze)", () => {
  const reservation = (state: number): MyReservationInfo => ({
    eventId: 5,
    state: state as MyReservationInfo["state"],
    depositStroops: 50_000_000,
    holder: ORG,
    createdAt: 1,
  });

  beforeEach(() => {
    fetchReservationLive.mockReset();
    fetchEventLive.mockReset();
  });

  it("resolves Reserve as soon as the chain shows the spot while the wallet stays silent", async () => {
    /* The owner-reported freeze: the user approved, the transaction
       committed, but the wallet never called back. The chain watchdog
       proves the effect and stops the loading state. */
    mockSubmit.mockImplementation(() => new Promise(() => {}));
    fetchReservationLive
      .mockResolvedValueOnce(null) /* pre-submit: no reservation */
      .mockResolvedValue(reservation(1)); /* the rescue probe sees it */

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    await vi.advanceTimersByTimeAsync(0);
    const expectation = expect(promise).resolves.toEqual({
      confirmed: true,
      hash: "",
      height: 0,
    });
    /* after the grace period the read-only probe pass runs */
    await vi.advanceTimersByTimeAsync(RECOVERY_GRACE_MS + 3_000);
    await expectation;
    expect(appState.refresh).toHaveBeenCalled();
  });

  it("rescues ActivateCheckIn from a silent wallet when the status flips on-chain", async () => {
    mockSubmit.mockImplementation(() => new Promise(() => {}));
    fetchEventLive
      .mockResolvedValueOnce(eventView(5)) /* before: still open */
      .mockResolvedValue({ ...eventView(5), status: 2 }); /* probe: live */

    const promise = hooks.activate.mutateAsync(5);
    await vi.advanceTimersByTimeAsync(0);
    const expectation = expect(promise).resolves.toEqual({
      confirmed: true,
      hash: "",
      height: 0,
    });
    await vi.advanceTimersByTimeAsync(RECOVERY_GRACE_MS + 3_000);
    await expectation;
  });

  it("never rescues into a false success when the pre-submit snapshot failed (honest UNKNOWN wins)", async () => {
    /* Snapshot read failed (degraded RPC): a reservation observed later
       cannot be attributed to THIS transaction - the rescue must stay
       disarmed and the unknown outcome surfaces as-is. */
    fetchReservationLive.mockRejectedValue(new Error("rpc down"));
    mockSubmit.mockRejectedValue(new WalletSilentError());

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    const expectation = expect(promise).rejects.toBeInstanceOf(WalletSilentError);
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });

  it("never rescues when the effect already existed before the transaction", async () => {
    /* The wallet holds a reservation from an earlier session: a probe
       pass would see it immediately, but the armed snapshot disarms -
       a pre-existing effect is not this transaction's success. */
    fetchReservationLive.mockResolvedValue(reservation(1));
    mockSubmit.mockRejectedValue(new WalletSilentError());

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    const expectation = expect(promise).rejects.toBeInstanceOf(WalletSilentError);
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });

  it("rescues an UNKNOWN wallet outcome through the post-error probe pass", async () => {
    /* The wallet answered with a timeout (UNKNOWN): one read-only pass
       finds the effect and the action resolves instead of erroring. */
    fetchReservationLive
      .mockResolvedValueOnce(null) /* before: no reservation */
      .mockResolvedValue(reservation(1));
    mockSubmit.mockRejectedValue(new WalletSilentError());

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    const expectation = expect(promise).resolves.toEqual({
      confirmed: true,
      hash: "",
      height: 0,
    });
    await vi.advanceTimersByTimeAsync(0);
    await expectation;
  });

  it("rescues CheckIn when the reservation state flips to CheckedIn on-chain", async () => {
    mockSubmit.mockImplementation(() => new Promise(() => {}));
    fetchReservationLive
      .mockResolvedValueOnce(reservation(1)) /* before: active */
      .mockResolvedValue(reservation(2)); /* probe: checked in */

    const promise = hooks.checkIn.mutateAsync({ eventId: 5, secret: "s3cret" });
    await vi.advanceTimersByTimeAsync(0);
    const expectation = expect(promise).resolves.toEqual({
      confirmed: true,
      hash: "",
      height: 0,
    });
    await vi.advanceTimersByTimeAsync(RECOVERY_GRACE_MS + 3_000);
    await expectation;
  });

  it("does not resubmit anything during a rescue (read-only by construction)", async () => {
    mockSubmit.mockImplementation(() => new Promise(() => {}));
    fetchReservationLive
      .mockResolvedValueOnce(null)
      .mockResolvedValue(reservation(1));

    const promise = hooks.reserve.mutateAsync({
      eventId: 5,
      depositStroops: 50_000_000,
      asset: "XLM",
    });
    await vi.advanceTimersByTimeAsync(RECOVERY_GRACE_MS + 10_000);
    await expect(promise).resolves.toEqual({
      confirmed: true,
      hash: "",
      height: 0,
    });
    /* exactly one wallet submission ever happened - the rescue never
       signs or broadcasts a second transaction */
    expect(mockSubmit).toHaveBeenCalledTimes(1);
  });
});

describe("describeTxError (shared outcome copy)", () => {
  it("never phrases a pending transaction as a failure", () => {
    const outcome = describeTxError(new TxExecutionError("x")).tone;
    /* sanity: the import works */
    expect(["error", "warning", "info"]).toContain(outcome);
    const { TxPendingError: TPE } = {
      TxPendingError: class extends Error {
        constructor(m?: string) {
          super(m);
          this.name = "TxPendingError";
        }
      },
    };
    const pending = describeTxError(new TPE());
    expect(pending.tone).not.toBe("error");
    expect(pending.title).toMatch(/confirming/i);
  });

  it("never phrases a silent wallet as a failure", async () => {
    const outcome = describeTxError(new WalletSilentError());
    expect(outcome.tone).toBe("warning");
    expect(outcome.description).toMatch(/do not repeat/i);
  });

  it("surfaces an on-chain execution failure as an error with the contract message", async () => {
    const outcome = describeTxError(new TxExecutionError("The event is full."));
    expect(outcome.tone).toBe("error");
    expect(outcome.description).toBe("The event is full.");
  });

  it("maps a wallet network timeout to a warning, not a failure", () => {
    const outcome = describeTxError(new Error("The wallet network timed out"));
    expect(outcome.tone).toBe("warning");
    expect(outcome.description).toMatch(/check the event page/i);
  });

  it("falls back to a generic error for unknown failures", () => {
    const outcome = describeTxError(new Error("boom"));
    expect(outcome.tone).toBe("error");
    expect(outcome.description).toBe("boom");
  });
});
