import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Input } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonCard } from "@/components/ui/Skeleton";
import { QRDisplay } from "@/components/app/QRDisplay";
import { CountdownTimer } from "@/components/app/CountdownTimer";
import { StatCard } from "@/components/app/StatCard";
import { EventStatusBadge } from "@/components/ui/StatusBadge";
import { useApp } from "@/lib/wallet/WalletProvider";
import { useEvent, useEventQR, useSettlementEligible } from "@/hooks/useEvents";
import {
  useActivateCheckIn,
  useCancelEvent,
  useRotateSecret,
  useSettleEvent,
  useUpdateEvent,
  describeTxError,
} from "@/hooks/useMutations";
import { useNow } from "@/hooks/useNow";
import { EventStatus } from "@/lib/stellar/constants";
import { formatDateTime, formatAmount } from "@/lib/format";

/**
 * Manage event - organizer controls mapped 1:1 to contract entry points:
 * ActivateCheckIn, RotateCheckInSecret, GetEventQR, CancelEvent, Settle,
 * and the organizer's ONE-TIME UpdateEvent (descriptive fields + the four
 * schedule timestamps, allowance enforced on-chain).
 */
export function ManageEventPage() {
  const { eventId } = useParams();
  const id = Number(eventId);
  const navigate = useNavigate();
  const { toast } = useToast();
  const { wallet } = useApp();
  const { data: event, isLoading } = useEvent(id);
  const qrQuery = useEventQR(id);
  const nowSec = useNow(1_000) / 1000;

  const [cancelOpen, setCancelOpen] = useState(false);
  const [rotateOpen, setRotateOpen] = useState(false);
  const [newSecret, setNewSecret] = useState("");
  const [editOpen, setEditOpen] = useState(false);

  const activate = useActivateCheckIn();
  const rotate = useRotateSecret();
  const cancel = useCancelEvent();
  const settle = useSettleEvent();
  const update = useUpdateEvent();

  /* May the connected organizer trigger settlement? The contract's
     participant gate decides: a reservation record (the organizer joined
     their own event) or - with no guest funds at stake - an event nobody
     ever reserved. */
  const settlementEligibility = useSettlementEligible(id);

  /* Transaction outcomes carry precise copy: a pending or silent wallet
     is NOT a failure (the tx may still land) - the toast tone says so. */
  const notifyError = (err: unknown) => {
    const { tone, title, description } = describeTxError(err);
    toast({ tone, title, description });
  };

  if (isLoading) {
    return (
      <div className="mx-auto max-w-2xl space-y-4">
        <SkeletonCard />
        <SkeletonCard />
      </div>
    );
  }

  if (!event) {
    return (
      <div className="mx-auto max-w-lg pt-10">
        <EmptyState
          title="Event not found"
          action={<Button onClick={() => navigate("/app/explore")}>Back to Explore</Button>}
        />
      </div>
    );
  }

  const isOrganizer = wallet.address === event.organizer;
  if (!isOrganizer) {
    return (
      <div className="mx-auto max-w-lg pt-10">
        <EmptyState
          title="Organizer access only"
          description="This event is managed by another wallet."
          action={
            <Button onClick={() => navigate(`/app/events/${id}`)}>
              View as guest
            </Button>
          }
        />
      </div>
    );
  }

  const open = event.status === EventStatus.Open;
  const live = event.status === EventStatus.CheckInActive;
  const ended = nowSec >= event.endTime;
  const inWindow = nowSec >= event.checkInOpen && !ended;
  const qrPayload = qrQuery.data ?? "";
  const canEdit = open && !event.editsUsed && !update.isPending;

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[12px] font-semibold uppercase tracking-wider text-accent-strong">
            Organizer view
          </p>
          <h1 className="mt-1 font-display text-2xl font-extrabold tracking-tight text-ink">
            {event.name}
          </h1>
        </div>
        <EventStatusBadge status={event.status} outcome={event.outcome} className="shrink-0" />
      </div>

      {/* ---- one-time edit allowance + entry point ---- */}
      <Card className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-ink">
              Edit event
            </h2>
            <p className="mt-0.5 text-sm text-ink-muted">
              Every organizer gets ONE update: name, description, location and
              all four schedule times in a single operation.
            </p>
          </div>
          {event.editsUsed ? (
            <Badge tone="neutral">Edit used</Badge>
          ) : open ? (
            <Badge tone="accent" dot>
              1 edit remaining
            </Badge>
          ) : (
            <Badge tone="neutral">Locked</Badge>
          )}
        </div>
        {event.editsUsed ? (
          <p className="text-[13px] leading-relaxed text-ink-muted">
            The one-time edit for this event was used. The name, description,
            location and schedule are now final - exactly as the contract
            enforces.
          </p>
        ) : open ? (
          <p className="text-[13px] leading-relaxed text-ink-muted">
            You can adjust these fields once, before check-in begins, even if
            reservations exist. The deposit, capacity, policy and bond can
            never change.
          </p>
        ) : (
          <p className="text-[13px] leading-relaxed text-ink-muted">
            Editing closes once check-in begins (or the event reaches a
            terminal state).
          </p>
        )}
        {canEdit && (
          <Button onClick={() => setEditOpen(true)}>Edit event</Button>
        )}
      </Card>

      {/* ---- stats ---- */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard
          label="Reserved"
          valueText={`${event.reservedCount}/${event.capacity}`}
        />
        <StatCard label="Checked in" valueText={String(event.attendeesCount)} />
        <StatCard label="Deposit" valueStroops={event.depositStroops} asset={event.depositAsset} tone="accent" />
        <StatCard label="Bond" valueStroops={event.bondStroops} asset={event.depositAsset} tone="warning" />
      </div>

      {/* ---- check-in control ---- */}
      {(open || live) && (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-ink">
                Check-in QR
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted">
                One shared QR for every reservation holder.
              </p>
            </div>
            {open ? (
              <div className="text-right">
                {inWindow ? (
                  <Button
                    loading={activate.isPending}
                    onClick={() =>
                      activate.mutate(id, {
                        onSuccess: () =>
                          toast({ tone: "success", title: "Check-in is live" }),
                        onError: notifyError,
                      })
                    }
                  >
                    Activate check-in
                  </Button>
                ) : (
                  <div className="text-[13px] text-ink-muted">
                    Opens {formatDateTime(event.checkInOpen)}
                    <CountdownTimer target={event.checkInOpen} label="· in" className="block" />
                  </div>
                )}
              </div>
            ) : (
              <Badge tone="accent" dot>
                Live
              </Badge>
            )}
          </div>

          {qrPayload && (
            <div className="flex flex-col items-center gap-2 rounded-xl bg-cream p-5">
              <QRDisplay
                payload={qrPayload}
                eventId={id}
                size={200}
                caption={
                  live
                    ? "Display this at the door or in the meeting room. Guests scan it with TurnUp."
                    : "Save or share this QR now. It becomes scannable for guests once check-in is active during the event window."
                }
              />
              {live && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setRotateOpen(true)}
                >
                  Rotate secret (revoke this QR)
                </Button>
              )}
            </div>
          )}
          {open && !inWindow && !qrPayload && (
            <p className="text-[13px] leading-relaxed text-ink-muted">
              The check-in QR is issued with the event; it can be viewed
              once the chain returns it for this event.
            </p>
          )}
        </Card>
      )}

      {/* ---- terminal actions ---- */}
      <Card className="space-y-4 p-5">
        <h2 className="font-display text-base font-bold text-ink">Event actions</h2>

        {ended && (open || live) && (
          <div className="rounded-lg bg-warning-soft p-4">
            <p className="text-sm font-semibold text-warning-strong">
              This event has ended but is not settled yet.
            </p>
            {settlementEligibility.data === true ? (
              <>
                <p className="mt-1 text-[13px] leading-relaxed text-warning-strong/90">
                  Settlement pays out refunds, forfeits and the bond. The
                  contract's records make you eligible to settle this event, so
                  you can trigger it yourself - no guest has to.
                </p>
                <Button
                  className="mt-3"
                  loading={settle.isPending}
                  onClick={() =>
                    settle.mutate(id, {
                      onSuccess: () =>
                        toast({ tone: "success", title: "Event settled", description: "All payouts are done." }),
                      onError: notifyError,
                    })
                  }
                >
                  Settle now
                </Button>
              </>
            ) : (
              <p className="mt-1 text-[13px] leading-relaxed text-warning-strong/90">
                Settlement pays out refunds, forfeits and the bond. Only a
                participant can trigger it - a wallet that reserved a spot
                for this event. Any of your guests can do it from the event
                page.
              </p>
            )}
          </div>
        )}

        {(open || live) && !ended && (
          <div className="rounded-lg border border-border-strong p-4">
            <p className="text-sm font-semibold text-ink">Need to cancel?</p>
            <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">
              Cancelling refunds every outstanding deposit in the same
              transaction and splits your bond among active holders. It cannot
              be undone.
            </p>
            <Button
              className="mt-3"
              variant="destructive"
              onClick={() => setCancelOpen(true)}
            >
              Cancel event
            </Button>
          </div>
        )}

        {event.status === EventStatus.Cancelled && (
          <p className="text-sm text-ink-muted">
            This event was cancelled: every outstanding deposit was refunded.
          </p>
        )}
        {event.status === EventStatus.Settled && (
          <p className="text-sm text-ink-muted">
            This event is settled; all payouts are final.
          </p>
        )}
      </Card>

      {/* ---- edit modal (one-time allowance) ---- */}
      {event && (
        <EditEventModal
          key={`edit-${event.id}-${event.editsUsed}`}
          event={event}
          open={editOpen}
          onClose={() => setEditOpen(false)}
        />
      )}

      {/* ---- rotate secret modal ---- */}
      <Modal
        open={rotateOpen}
        onClose={() => setRotateOpen(false)}
        title="Rotate check-in secret"
        description="The current QR stops working immediately. A new one is generated."
        footer={
          <>
            <Button variant="secondary" onClick={() => setRotateOpen(false)}>
              Keep current QR
            </Button>
            <Button
              loading={rotate.isPending}
              disabled={newSecret.trim().length < 8}
              onClick={() =>
                rotate.mutate(
                  { eventId: id, newSecret: newSecret.trim() },
                  {
                    onSuccess: () => {
                      setRotateOpen(false);
                      setNewSecret("");
                      toast({ tone: "success", title: "Secret rotated", description: "Old QR is revoked." });
                    },
                    onError: (e) => {
                      setRotateOpen(false);
                      notifyError(e);
                    },
                  },
                )
              }
            >
              Rotate secret
            </Button>
          </>
        }
      >
        <Input
          label="New secret"
          placeholder="at least 8 characters"
          value={newSecret}
          onChange={(e) => setNewSecret(e.target.value)}
          error={
            newSecret.length > 0 && newSecret.trim().length < 8
              ? "The secret must be at least 8 characters"
              : undefined
          }
          hint="Use when a QR photo circulates too widely."
        />
      </Modal>

      {/* ---- cancel confirm modal ---- */}
      <Modal
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Cancel this event?"
        description="Every outstanding deposit is refunded in the same transaction."
        persistent
        footer={
          <>
            <Button variant="secondary" onClick={() => setCancelOpen(false)}>
              Keep event
            </Button>
            <Button
              variant="destructive"
              loading={cancel.isPending}
              onClick={() =>
                cancel.mutate(id, {
                  onSuccess: () => {
                    setCancelOpen(false);
                    toast({ tone: "info", title: "Event cancelled", description: "Deposits refunded on-chain." });
                  },
                  onError: (e) => {
                    setCancelOpen(false);
                    notifyError(e);
                  },
                })
              }
            >
              Cancel event
            </Button>
          </>
        }
      >
        <ul className="space-y-2.5 text-sm leading-relaxed text-ink-muted">
          <li>
            <span className="num font-semibold text-ink">
              {event.reservedCount - event.attendeesCount}
            </span>{" "}
            active reservation{event.reservedCount - event.attendeesCount === 1 ? "" : "s"}{" "}
            will be refunded immediately.
          </li>
          <li>
            Your{" "}
            <span className="num font-semibold text-ink">
              {formatAmount(event.bondStroops, event.depositAsset)}{" "}
              {event.depositAsset}
            </span>{" "}
            bond is split equally among them.
          </li>
          <li>Checked-in guests already have their refunds; nothing changes for them.</li>
        </ul>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* One-time Edit Event modal                                            */
/* ------------------------------------------------------------------ */

/** datetime-local value -> unix seconds (local timezone). */
function localInputToUnix(value: string): number {
  if (!value) return 0;
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : 0;
}

/** unix seconds -> datetime-local value (local timezone). */
function unixToLocalInput(sec: number): string {
  const d = new Date(sec * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface EditFields {
  name: string;
  description: string;
  location: string;
  onlineDetails: string;
  eventTime: string;
  reservationCutoff: string;
  checkInOpen: string;
  endTime: string;
}

function fieldsFromEvent(ev: import("@/lib/types").EventInfo): EditFields {
  return {
    name: ev.name,
    description: ev.description,
    location: ev.location,
    onlineDetails: ev.onlineDetails,
    eventTime: unixToLocalInput(ev.eventTime),
    reservationCutoff: unixToLocalInput(ev.reservationCutoff),
    checkInOpen: unixToLocalInput(ev.checkInOpen),
    endTime: unixToLocalInput(ev.endTime),
  };
}

/**
 * The organizer's ONE-TIME edit: current values prefilled, live
 * validation (identical rules to creation), a change summary before
 * signing, and the wallet's own approval as the final confirmation. The
 * contract enforces the allowance independently; after this succeeds the
 * button disappears and the badge reads "Edit used".
 */
function EditEventModal({
  event,
  open,
  onClose,
}: {
  event: import("@/lib/types").EventInfo;
  open: boolean;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const update = useUpdateEvent();
  const [fields, setFields] = useState<EditFields>(() =>
    fieldsFromEvent(event),
  );

  const set = (key: keyof EditFields) => (value: string) =>
    setFields((f) => ({ ...f, [key]: value }));

  /* Client-side pre-validation mirrors the contract exactly (the
     contract re-validates and reverts on violation). */
  const nowSec = Date.now() / 1000;
  const eventTime = localInputToUnix(fields.eventTime);
  const cutoff = localInputToUnix(fields.reservationCutoff);
  const checkinOpen = localInputToUnix(fields.checkInOpen);
  const endTime = localInputToUnix(fields.endTime);

  const errors: Partial<Record<keyof EditFields, string>> = {};
  if (!fields.name.trim()) errors.name = "The event name is required.";
  if (!fields.location.trim() && !fields.onlineDetails.trim())
    errors.location = "A physical location or online details are required.";
  if (eventTime === 0 || eventTime > endTime)
    errors.eventTime = "The event time must be positive and not after the end time.";
  if (checkinOpen === 0 || endTime <= checkinOpen)
    errors.checkInOpen = "Check-in must open before the event ends.";
  if (cutoff <= nowSec)
    errors.reservationCutoff = "The reservation cutoff must be in the future.";
  if (cutoff > checkinOpen)
    errors.reservationCutoff = "The cutoff must not be after the check-in opening time.";
  if (endTime <= nowSec)
    errors.endTime = "The end time must be in the future.";
  const valid = Object.keys(errors).length === 0;

  /* What changed (for the pre-sign summary). Datetime inputs have minute
     precision, so the CURRENT values are baselined through the same
     round-trip - a merely-prefilled form never counts as a change, and
     untouched timestamps are submitted EXACTLY as stored on-chain. */
  const roundtrip = (sec: number) => localInputToUnix(unixToLocalInput(sec));
  const changes: Array<{ label: string; from: string; to: string }> = [];
  const prev = fieldsFromEvent(event);
  const fmt = (sec: number) => formatDateTime(sec);
  if (fields.name.trim() !== prev.name.trim())
    changes.push({ label: "Name", from: event.name, to: fields.name.trim() });
  if (fields.description.trim() !== prev.description.trim())
    changes.push({ label: "Description", from: event.description, to: fields.description.trim() });
  if (fields.location.trim() !== prev.location.trim())
    changes.push({ label: "Location", from: event.location, to: fields.location.trim() });
  if (fields.onlineDetails.trim() !== prev.onlineDetails.trim())
    changes.push({ label: "Online details", from: event.onlineDetails, to: fields.onlineDetails.trim() });
  if (eventTime !== roundtrip(event.eventTime))
    changes.push({ label: "Event time", from: fmt(event.eventTime), to: fmt(eventTime) });
  if (cutoff !== roundtrip(event.reservationCutoff))
    changes.push({ label: "Reservation cutoff", from: fmt(event.reservationCutoff), to: fmt(cutoff) });
  if (checkinOpen !== roundtrip(event.checkInOpen))
    changes.push({ label: "Check-in opens", from: fmt(event.checkInOpen), to: fmt(checkinOpen) });
  if (endTime !== roundtrip(event.endTime))
    changes.push({ label: "End time", from: fmt(event.endTime), to: fmt(endTime) });

  /* Untouched timestamps submit their original on-chain value (never a
     minute-truncated accidental change). */
  const submitEventTime =
    fields.eventTime === prev.eventTime ? event.eventTime : eventTime;
  const submitCutoff =
    fields.reservationCutoff === prev.reservationCutoff
      ? event.reservationCutoff
      : cutoff;
  const submitCheckinOpen =
    fields.checkInOpen === prev.checkInOpen ? event.checkInOpen : checkinOpen;
  const submitEndTime =
    fields.endTime === prev.endTime ? event.endTime : endTime;

  const submit = () => {
    update.mutate(
      {
        eventId: event.id,
        name: fields.name.trim(),
        description: fields.description.trim(),
        location: fields.location.trim(),
        onlineDetails: fields.onlineDetails.trim(),
        eventTime: submitEventTime,
        reservationCutoff: submitCutoff,
        checkInOpen: submitCheckinOpen,
        endTime: submitEndTime,
      },
      {
        onSuccess: () => {
          onClose();
          toast({
            tone: "success",
            title: "Event updated",
            description:
              "The new schedule is live on-chain. Your one edit is now used.",
          });
        },
        onError: (e) => {
          onClose();
          const { tone, title, description } = describeTxError(e);
          toast({ tone, title, description });
        },
      },
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Edit event (your one update)"
      description="One operation, then the event is final. Financial fields never change."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Keep as is
          </Button>
          <Button
            disabled={!valid || changes.length === 0}
            loading={update.isPending}
            onClick={submit}
          >
            {update.isPending
              ? "Confirming on-chain…"
              : "Sign update (uses your one edit)"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="rounded-lg bg-warning-soft px-3 py-2 text-[13px] leading-relaxed text-warning-strong">
          This is your only edit. After it confirms, the name, description,
          location and all four schedule times are locked forever - the
          contract rejects any further update.
        </p>

        <Input
          label="Event name"
          value={fields.name}
          onChange={(e) => set("name")(e.target.value)}
          error={errors.name}
        />
        <Textarea
          label="Description"
          rows={3}
          value={fields.description}
          onChange={(e) => set("description")(e.target.value)}
        />
        <Input
          label="Location"
          value={fields.location}
          onChange={(e) => set("location")(e.target.value)}
          error={errors.location}
        />
        <Input
          label="Online details"
          value={fields.onlineDetails}
          onChange={(e) => set("onlineDetails")(e.target.value)}
          hint="Meeting link or platform (optional for physical events)."
        />
        <div className="grid gap-3 sm:grid-cols-2">
          <Input
            label="Event time"
            type="datetime-local"
            value={fields.eventTime}
            onChange={(e) => set("eventTime")(e.target.value)}
            error={errors.eventTime}
          />
          <Input
            label="Reservation cutoff"
            type="datetime-local"
            value={fields.reservationCutoff}
            onChange={(e) => set("reservationCutoff")(e.target.value)}
            error={errors.reservationCutoff}
          />
          <Input
            label="Check-in opens"
            type="datetime-local"
            value={fields.checkInOpen}
            onChange={(e) => set("checkInOpen")(e.target.value)}
            error={errors.checkInOpen}
          />
          <Input
            label="Event ends"
            type="datetime-local"
            value={fields.endTime}
            onChange={(e) => set("endTime")(e.target.value)}
            error={errors.endTime}
          />
        </div>

        {changes.length > 0 && (
          <div className="rounded-xl border border-border bg-cream p-3">
            <p className="font-display text-[13px] font-bold text-ink">
              Changes to confirm
            </p>
            <ul className="mt-2 space-y-1.5 text-[13px] leading-relaxed text-ink-muted">
              {changes.map((c) => (
                <li key={c.label}>
                  <span className="font-semibold text-ink">{c.label}: </span>
                  {c.from === "" ? "—" : c.from}
                  <span className="mx-1.5 font-bold text-accent-strong">→</span>
                  <span className="font-semibold text-ink">{c.to}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {changes.length === 0 && (
          <p className="text-[13px] text-ink-muted">
            No changes yet - adjust a field to enable the update.
          </p>
        )}
      </div>
    </Modal>
  );
}
