/**
 * Event detail — one page for everyone, with role-aware actions:
 *   - Guest: reserve (approve + escrow in one tx), cancel, ticket QR,
 *     transfer offers.
 *   - Organizer: activate check-in, check-in console, cancel, settle.
 *   - Anyone: watch the full state, even after settlement.
 */
import { useMemo, useState } from "react";
import { useParams, Link } from "react-router-dom";
import { useEvent, useReservation, useIncomingOffer, useDecimals, useAssetCode, useBalances, STATUS, OUTCOME, POLICY } from "../lib/data";
import { useWallet } from "../wallet/WalletContext";
import { useTx } from "../lib/tx";
import {
  actionReserve,
  actionCancelReservation,
  actionOfferTransfer,
  actionRevokeOffer,
  actionAcceptTransfer,
  actionActivateCheckin,
  actionCancelEvent,
  actionSettle,
} from "../lib/actions";
import { formatAmount, formatDateTime, shortAddress, timeLeft } from "../lib/format";
import { useNow } from "../lib/useNow";
import { QrTicket } from "../components/QrTicket";
import { CheckInConsole } from "../components/CheckInConsole";
import { ConnectPanel } from "../components/ConnectPanel";
import { StatusBadge } from "../components/EventCard";
import { Button, EmptyState, KV, Panel, Skeleton } from "../components/ui";
import { explorerAccount } from "../lib/stellar/config";

export function EventDetail() {
  const { id } = useParams();
  const eventId = Number(id);
  const wallet = useWallet();
  const tx = useTx();
  const now = useNow();
  const { data: event, isLoading, isError } = useEvent(Number.isInteger(eventId) && eventId > 0 ? eventId : null);
  const { data: reservation } = useReservation(
    Number.isInteger(eventId) && eventId > 0 ? eventId : null,
    wallet.address,
  );
  const { data: incomingOffer } = useIncomingOffer(
    Number.isInteger(eventId) && eventId > 0 ? eventId : null,
    wallet.address,
  );
  const { data: balances } = useBalances(wallet.address);
  const code = useAssetCode(event?.depositAsset);
  const decimals = useDecimals(event?.depositAsset);

  const [offerTo, setOfferTo] = useState("");
  const myReservation = reservation && reservation.state > 0 ? reservation : null;

  const balanceEntry = useMemo(
    () => balances?.find((b) => b.code === code) ?? null,
    [balances, code],
  );

  if (!Number.isInteger(eventId) || eventId <= 0) {
    return <EmptyState>That event link looks wrong.</EmptyState>;
  }
  if (isLoading) return <Skeleton />;
  if (isError || !event) {
    return <EmptyState>Event #{eventId} could not be loaded (it may not exist).</EmptyState>;
  }

  const isOrganizer = wallet.address === event.organizer;
  const canReserve =
    wallet.status === "connected" &&
    !myReservation &&
    event.status === STATUS.OPEN &&
    now <= event.reservationCutoff &&
    event.reservedCount < event.capacity;

  const doReserve = async () => {
    await tx.run({
      title: "Reserve your spot",
      request: await actionReserve(
        wallet.address!,
        event!.id,
        event!.depositAsset,
        event!.depositAmount,
      ),
      successMessage: "Reserved — your deposit is escrowed in the contract.",
    });
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
      <div className="card">
        <div style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap" }}>
          <StatusBadge event={event} />
          <span className="fine">Event #{event.id}</span>
        </div>
        <h2 style={{ margin: "0.6rem 0 0.3rem" }}>{event.name}</h2>
        <p className="muted">{event.description || "No description."}</p>

        <div className="grid cols-2" style={{ marginTop: "0.6rem" }}>
          <Panel>
            <KV k="Deposit" v={`${formatAmount(event.depositAmount, decimals)} ${code}`} />
            <KV k="Capacity" v={`${event.reservedCount}/${event.capacity} reserved`} />
            <KV k="Checked in" v={String(event.checkedinCount)} />
            <KV k="Organizer bond" v={`${formatAmount(event.bondAmount, decimals)} ${code}`} />
            <KV
              k="No-show policy"
              v={
                event.policy === POLICY.ATTENDEES
                  ? "Split among attendees"
                  : event.policy === POLICY.ORGANIZER
                    ? "To the organizer"
                    : `To beneficiary ${shortAddress(event.beneficiary ?? "?")}`
              }
            />
          </Panel>
          <Panel>
            <KV k="Starts" v={formatDateTime(event.eventTime)} />
            <KV k="Reserve until" v={formatDateTime(event.reservationCutoff)} />
            <KV k="Check-in opens" v={formatDateTime(event.checkinOpen)} />
            <KV k="Ends" v={formatDateTime(event.endTime)} />
            <KV
              k="Location"
              v={event.location || "—"}
            />
            {event.onlineDetails ? <KV k="Online" v={event.onlineDetails} /> : null}
            <KV
              k="Organizer"
              v={
                <a href={explorerAccount(event.organizer)} target="_blank" rel="noreferrer">
                  {shortAddress(event.organizer)}
                </a>
              }
            />
          </Panel>
        </div>

        {event.status === STATUS.SETTLED ? (
          <div className="fine" style={{ marginTop: "0.7rem" }}>
            Settled.{" "}
            {event.outcome === OUTCOME.COMPLETED
              ? "No-show deposits were distributed per the policy."
              : event.outcome === OUTCOME.ORGANIZER_FAILED
                ? "Check-in was never activated — every guest was refunded and the bond compensated depositors."
                : ""}
          </div>
        ) : null}
      </div>

      {/* ---- guest actions ---- */}
      {wallet.status !== "connected" ? <ConnectPanel /> : null}

      {wallet.status === "connected" && canReserve ? (
        <Panel>
          <div style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
            <div>
              <div style={{ fontWeight: 600 }}>
                Reserve with {formatAmount(event.depositAmount, decimals)} {code}
              </div>
              <div className="fine">
                One wallet approval: you authorize the escrow, the contract
                pulls exactly the deposit. Refunded the moment you check in.
                {balanceEntry ? (
                  <>
                    {" "}
                    Your balance:{" "}
                    {formatAmount(balanceEntry.balance, balanceEntry.decimals)}{" "}
                    {balanceEntry.code}.
                  </>
                ) : null}
              </div>
            </div>
            <Button
              disabled={tx.busy}
              onClick={() => void doReserve()}
            >
              Reserve spot
            </Button>
          </div>
        </Panel>
      ) : null}

      {myReservation ? (
        <Panel>
          <h3>Your reservation</h3>
          <KV k="State" v={
            myReservation.state === 1 ? "Active" :
            myReservation.state === 2 ? "Checked in" :
            myReservation.state === 3 ? "Refunded" : "Forfeited (no-show)"
          } />
          <KV k="Deposit" v={`${formatAmount(myReservation.depositAmount, decimals)} ${code}`} />
          {myReservation.offeredTo ? (
            <KV k="Offered to" v={shortAddress(myReservation.offeredTo)} />
          ) : null}

          {myReservation.state === 1 ? (
            <div style={{ marginTop: "0.8rem", display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
              <Button
                size="small"
                variant="ghost"
                disabled={tx.busy || now > event.reservationCutoff || event.status !== STATUS.OPEN}
                onClick={() =>
                  void tx.run({
                    title: "Cancel reservation",
                    request: actionCancelReservation(event.id),
                    successMessage: "Cancelled — your deposit is back in your wallet.",
                  })
                }
              >
                Cancel & refund
              </Button>
            </div>
          ) : null}

          {myReservation.state === 1 && event.status === STATUS.OPEN && now <= event.reservationCutoff ? (
            <div className="field" style={{ marginTop: "1rem", maxWidth: "30rem" }}>
              <label>Transfer your spot</label>
              <div style={{ display: "flex", gap: "0.5rem" }}>
                <input
                  className="input"
                  placeholder="Receiver's G… address"
                  value={offerTo}
                  onChange={(e) => setOfferTo(e.target.value)}
                />
                <Button
                  size="small"
                  disabled={tx.busy || offerTo.trim().length < 10}
                  onClick={() =>
                    void tx.run({
                      title: "Offer your spot",
                      request: actionOfferTransfer(event.id, offerTo.trim()),
                      successMessage: "Offer created — the receiver must accept it.",
                    }).then(() => setOfferTo(""))
                  }
                >
                  Offer
                </Button>
              </div>
              <span className="hint">
                The deposit stays escrowed; the receiver inherits your spot and
                your ticket.
              </span>
              {myReservation.offeredTo ? (
                <Button
                  size="small"
                  variant="danger"
                  disabled={tx.busy}
                  style={{ marginTop: "0.4rem" }}
                  onClick={() =>
                    void tx.run({
                      title: "Revoke offer",
                      request: actionRevokeOffer(event.id),
                      successMessage: "Offer revoked.",
                    })
                  }
                >
                  Revoke pending offer
                </Button>
              ) : null}
            </div>
          ) : null}

          {myReservation.state === 1 && myReservation.offeredTo === wallet.address ? null : null}
          {myReservation.state === 1 || myReservation.state === 2 ? (
            <div style={{ marginTop: "1.2rem" }}>
              <QrTicket
                eventId={event.id}
                nonce={myReservation.nonce}
                attendee={wallet.address ?? ""}
              />
            </div>
          ) : null}
        </Panel>
      ) : null}

      {/* ---- accept an incoming transfer offer ---- */}
      {wallet.status === "connected" && incomingOffer && !myReservation ? (
        <Panel>
          <div style={{ display: "flex", justifyContent: "space-between", gap: "0.8rem", flexWrap: "wrap", alignItems: "center" }}>
            <div>
              <div style={{ fontWeight: 600 }}>A spot is being offered to you</div>
              <div className="fine">
                {shortAddress(incomingOffer)} is transferring their reservation
                — deposit liability included. Accepting is free.
              </div>
            </div>
            <Button
              disabled={tx.busy || event.status !== STATUS.OPEN || now > event.reservationCutoff}
              onClick={() =>
                void tx.run({
                  title: "Accept offered spot",
                  request: actionAcceptTransfer(event.id),
                  successMessage: "The spot is yours — the ticket QR is now on this page.",
                })
              }
            >
              Accept spot
            </Button>
          </div>
        </Panel>
      ) : null}

      {/* ---- organizer console ---- */}
      {isOrganizer ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <Panel>
            <h3>Organizer controls</h3>
            <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap" }}>
              <Button
                size="small"
                disabled={tx.busy || event.status !== STATUS.OPEN || now < event.checkinOpen || now >= event.endTime}
                onClick={() =>
                  void tx.run({
                    title: "Activate check-in",
                    request: actionActivateCheckin(event.id),
                    successMessage: "Check-in is live.",
                  })
                }
              >
                Activate check-in
              </Button>
              <Button
                size="small"
                variant="danger"
                disabled={tx.busy || (event.status !== STATUS.OPEN && event.status !== STATUS.CHECKIN_ACTIVE) || now >= event.endTime}
                onClick={() =>
                  void tx.run({
                    title: "Cancel event",
                    request: actionCancelEvent(event.id),
                    successMessage: "Event cancelled — every guest refunded, bond split among them.",
                  })
                }
              >
                Cancel event
              </Button>
              <Button
                size="small"
                variant="ghost"
                disabled={tx.busy || (event.status !== STATUS.OPEN && event.status !== STATUS.CHECKIN_ACTIVE) || now < event.endTime}
                onClick={() =>
                  void tx.run({
                    title: "Settle event",
                    request: actionSettle(event.id),
                    successMessage: "Settled — no-show deposits distributed per policy.",
                  })
                }
              >
                Settle (permissionless)
              </Button>
            </div>
            <div className="fine" style={{ marginTop: "0.5rem" }}>
              Anyone can call settlement once the event has ended — you can
              never hold guest funds hostage, and that is the point.
            </div>
          </Panel>
          {event.status === STATUS.CHECKIN_ACTIVE && now < event.endTime ? (
            <CheckInConsole eventId={event.id} />
          ) : (
            <div className="fine">
              The check-in console appears here while check-in is live.
              {event.status === STATUS.OPEN && now < event.checkinOpen
                ? ` It opens ${formatDateTime(event.checkinOpen)} (${timeLeft(event.checkinOpen, now)}).`
                : ""}
            </div>
          )}
        </div>
      ) : null}

      <div className="fine">
        <Link to="/app/explore">← Back to explore</Link>
      </div>
    </div>
  );
}
