/**
 * Guest dashboard: every reservation this wallet has ever held, with the
 * ticket QR, transfer controls, accept-offer handling and honest historical
 * states (checked-in / refunded / forfeited). Live-refreshed.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "../wallet/WalletContext";
import { useMyEventIds, useEvent, useReservation, useDecimals, useAssetCode, STATUS } from "../lib/data";
import { useTx } from "../lib/tx";
import { actionAcceptTransfer, actionCancelReservation, actionRevokeOffer } from "../lib/actions";
import { formatAmount, formatDateTime, shortAddress } from "../lib/format";
import { QrTicket } from "../components/QrTicket";
import { ConnectPanel } from "../components/ConnectPanel";
import { StatusBadge } from "../components/EventCard";
import { Button, EmptyState, KV, Panel, Skeleton } from "../components/ui";

function TicketRow({ eventId, walletAddress }: { eventId: number; walletAddress: string }) {
  const { data: event } = useEvent(eventId);
  const { data: reservation } = useReservation(eventId, walletAddress);
  const decimals = useDecimals(event?.depositAsset);
  const code = useAssetCode(event?.depositAsset);
  const tx = useTx();
  const [showQr, setShowQr] = useState(false);

  if (!event || !reservation || reservation.state === 0) return null;

  const stateLabel =
    reservation.state === 1
      ? "Active"
      : reservation.state === 2
        ? "Checked in ✓"
        : reservation.state === 3
          ? "Refunded"
          : "Forfeited (no-show)";

  return (
    <Panel>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "0.6rem", flexWrap: "wrap" }}>
        <div>
          <div style={{ fontWeight: 650, marginBottom: "0.25rem" }}>
            <Link to={`/app/event/${event.id}`}>{event.name}</Link>
          </div>
          <div className="fine">
            {formatDateTime(event.eventTime)} · {event.location || event.onlineDetails || "—"}
          </div>
        </div>
        <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
          <StatusBadge event={event} />
          <span className="badge">{stateLabel}</span>
        </div>
      </div>

      <div style={{ marginTop: "0.6rem" }}>
        <KV k="Deposit" v={`${formatAmount(reservation.depositAmount, decimals)} ${code}`} />
      </div>

      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", marginTop: "0.6rem" }}>
        {reservation.state === 1 ? (
          <>
            <Button size="small" variant="ghost" onClick={() => setShowQr((s) => !s)}>
              {showQr ? "Hide ticket" : "Show ticket"}
            </Button>
            <Button
              size="small"
              variant="ghost"
              disabled={tx.busy || event.status !== STATUS.OPEN}
              onClick={() =>
                void tx.run({
                  title: "Cancel reservation",
                  request: actionCancelReservation(event.id),
                  successMessage: "Cancelled — deposit refunded.",
                })
              }
            >
              Cancel & refund
            </Button>
            {reservation.offeredTo ? (
              <>
                <span className="fine" style={{ alignSelf: "center" }}>
                  Offered to {shortAddress(reservation.offeredTo)}
                </span>
                <Button
                  size="small"
                  variant="danger"
                  disabled={tx.busy}
                  onClick={() =>
                    void tx.run({
                      title: "Revoke offer",
                      request: actionRevokeOffer(event.id),
                      successMessage: "Offer revoked.",
                    })
                  }
                >
                  Revoke offer
                </Button>
              </>
            ) : null}
          </>
        ) : null}
      </div>

      {showQr && reservation.state === 1 ? (
        <div style={{ marginTop: "1rem" }}>
          <QrTicket eventId={event.id} nonce={reservation.nonce} attendee={walletAddress} />
        </div>
      ) : null}
    </Panel>
  );
}

export function MyTickets() {
  const wallet = useWallet();
  const { data: eventIds, isLoading } = useMyEventIds(wallet.address);

  if (wallet.status !== "connected") {
    return (
      <div style={{ maxWidth: "40rem" }}>
        <h2>My tickets</h2>
        <ConnectPanel />
      </div>
    );
  }

  return (
    <div>
      <h2>My tickets</h2>
      {isLoading ? (
        <div className="grid cols-2">
          <Skeleton />
          <Skeleton />
        </div>
      ) : !eventIds || eventIds.length === 0 ? (
        <EmptyState>
          No reservations yet. <Link to="/app/explore">Browse events →</Link>
        </EmptyState>
      ) : (
        <div className="grid cols-2">
          {eventIds.map((id) => (
            <TicketRow key={id} eventId={id} walletAddress={wallet.address!} />
          ))}
        </div>
      )}
    </div>
  );
}
