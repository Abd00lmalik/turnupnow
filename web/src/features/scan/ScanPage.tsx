import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import jsQR from "jsqr";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useToast } from "@/components/ui/Toast";
import { LogoMark } from "@/design/Logo";
import { useApp } from "@/lib/wallet/WalletProvider";
import { useCheckIn, describeTxError } from "@/hooks/useMutations";
import { parseCheckInPayload } from "@/lib/stellar/qr";
import {
  validateScan,
  type ScanVerdict,
} from "@/lib/scan/validate";
import type { EventInfo } from "@/lib/types";
import { formatDateTime } from "@/lib/format";

/**
 * Scan to check in - universal QR validation.
 *
 * The scanner reads the contract-issued QR payload
 * (turnup://checkin/<eventID>/<secret>) with the device camera via jsQR;
 * decoding is fully local. A decoded code is then VERIFIED against the
 * chain before anything is signed: which event, its state, the connected
 * wallet's reservation ownership, whether check-in is open, and whether
 * the secret is current. Only an all-green result reaches the check-in
 * transaction - and the contract independently re-verifies every guard,
 * because the QR alone proves nothing.
 *
 * The camera never auto-submits a transaction: a validated, eligible scan
 * shows the result and a "Check in now" confirmation.
 */

/** The scanner's local verdicts: the chain-based ScanVerdict plus the
 *  camera-level "this is not a TurnUp code at all" case. */
type Verdict = ScanVerdict | { kind: "invalid-qr" };

export function ScanPage() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { wallet } = useApp();
  const checkIn = useCheckIn();

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef(0);
  const handledRef = useRef<string | null>(null);

  const [cameraState, setCameraState] = useState<
    "idle" | "starting" | "running" | "denied" | "unavailable"
  >("idle");
  const [manualPayload, setManualPayload] = useState("");
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [validating, setValidating] = useState(false);

  /* ---- validation ---- */

  /** Verify one decoded payload against the chain and show the verdict. */
  const runValidation = useCallback(
    async (eventId: number, secret: string) => {
      if (!wallet.address) return;
      setValidating(true);
      try {
        const views = await import("@/lib/stellar/views");
        const v = await validateScan(
          { eventId, secret },
          wallet.address,
          {
            fetchEvent: views.fetchEventLive,
            fetchReservation: views.fetchReservationLive,
            fetchTransferredIds: views.fetchTransferredEventIdsLive,
            fetchCurrentQr: views.fetchEventQRLive,
            now: () => Date.now() / 1000,
          },
        );
        setVerdict(v);
      } catch {
        setVerdict(null);
        toast({
          tone: "warning",
          title: "Could not verify this code",
          description:
            "The Stellar network did not answer in time. Scan or enter it again.",
        });
      } finally {
        setValidating(false);
      }
    },
    [wallet.address, toast],
  );

  /** A freshly handled payload (camera path); pauses on a verdict until
   *  the user explicitly scans another. */
  const handleDecoded = useCallback(
    (raw: string) => {
      if (verdict || validating || checkIn.isPending) return;
      if (handledRef.current === raw) return;
      handledRef.current = raw;

      const parsed = parseCheckInPayload(raw);
      if (!parsed) {
        setVerdict({ kind: "invalid-qr" });
        return;
      }
      void runValidation(parsed.eventId, parsed.secret);
    },
    [verdict, validating, checkIn.isPending, runValidation],
  );

  /** Dismiss the verdict and resume scanning from scratch. */
  const clearVerdict = useCallback(() => {
    handledRef.current = null;
    setVerdict(null);
  }, []);

  /** Submit the check-in for an all-green verdict. */
  const startCheckIn = useCallback(
    (payload: { eventId: number; secret: string }) => {
      checkIn.mutate(payload, {
        onSuccess: () => {
          toast({ tone: "success", title: "Checked in" });
        },
        onError: (err) => {
          /* Precise outcome copy: pending / silent wallet is NOT a
             failure. A definite failure keeps the verdict banner with
             the contract's own message. */
          const { tone, title, description } = describeTxError(err);
          if (tone === "error") {
            toast({ tone, title, description });
            clearVerdict();
          } else {
            toast({ tone, title, description });
          }
        },
      });
    },
    [checkIn, toast, clearVerdict],
  );

  /* ---- camera lifecycle ---- */
  useEffect(() => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraState("unavailable");
      return;
    }
    let cancelled = false;

    const start = async () => {
      setCameraState("starting");
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraState("running");
      } catch (err) {
        if (cancelled) return;
        setCameraState(
          err instanceof DOMException && err.name === "NotAllowedError"
            ? "denied"
            : "unavailable",
        );
      }
    };
    void start();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  /* ---- decode loop ---- */
  useEffect(() => {
    if (cameraState !== "running") return;
    let running = true;

    const tick = () => {
      if (!running) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w && h) {
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, w, h);
            const image = ctx.getImageData(0, 0, w, h);
            const code = jsQR(image.data, w, h, {
              inversionAttempts: "attemptBoth",
            });
            /* The loop only feeds the validator; while a verdict is on
               screen (or a check-in is signing) no new code is processed,
               so nothing can race the user's decision. */
            if (code?.data) {
              handleDecoded(code.data);
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);

    return () => {
      running = false;
      cancelAnimationFrame(rafRef.current);
    };
  }, [cameraState, handleDecoded]);

  const manualParsed = parseCheckInPayload(manualPayload);

  if (!wallet.address) {
    return (
      <div className="mx-auto max-w-lg pt-10 text-center">
        <LogoMark size={44} className="mx-auto text-accent" />
        <h1 className="mt-5 font-display text-2xl font-extrabold text-ink">
          Connect your wallet first
        </h1>
        <p className="mt-2 text-sm text-ink-muted">
          Check-in signs a transaction with the wallet holding the reservation.
        </p>
        <Button className="mt-6" onClick={() => navigate("/app/profile")}>
          Go to profile
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md space-y-5">
      <div>
        <h1 className="font-display text-2xl font-extrabold tracking-tight text-ink">
          Scan to check in
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Point the camera at the event QR. The code is verified against the
          chain before anything is signed.
        </p>
      </div>

      {/* ---- verdict banner ---- */}
      {verdict && (
        <VerdictCard
          verdict={verdict}
          checking={checkIn.isPending}
          succeeded={checkIn.isSuccess}
          onScanAnother={clearVerdict}
          onCheckIn={() =>
            verdict.kind === "ready" &&
            startCheckIn({ eventId: verdict.event.id, secret: verdict.secret })
          }
          onViewEvent={(id) => navigate(`/app/events/${id}`)}
        />
      )}

      {/* ---- success state: the deposit came back with the check-in ---- */}
      {verdict?.kind === "ready" && checkIn.isSuccess && (
        <Card className="border-transparent bg-success-soft p-4">
          <p className="font-display text-[15px] font-bold text-success-strong">
            Checked in: deposit refunded
          </p>
          <p className="mt-1 text-[13px] leading-relaxed text-success-strong/90">
            Your deposit returned in the same transaction. Enjoy the event!
          </p>
          <Button
            className="mt-3"
            size="sm"
            variant="secondary"
            onClick={() => navigate("/app/my-spots")}
          >
            View my spots
          </Button>
        </Card>
      )}

      {/* ---- camera ---- */}
      <div className="relative overflow-hidden rounded-2xl border border-border bg-[#292929] shadow-card">
        <div className="aspect-square w-full">
          <video
            ref={videoRef}
            className="h-full w-full object-cover"
            playsInline
            muted
            aria-label="Camera preview for QR scanning"
          />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
        </div>
        {/* framing guide */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <div className="relative h-56 w-56 rounded-2xl border-2 border-white/70">
            {[
              "left-[-2px] top-[-2px] border-l-4 border-t-4 rounded-tl-2xl",
              "right-[-2px] top-[-2px] border-r-4 border-t-4 rounded-tr-2xl",
              "left-[-2px] bottom-[-2px] border-l-4 border-b-4 rounded-bl-2xl",
              "right-[-2px] bottom-[-2px] border-r-4 border-b-4 rounded-br-2xl",
            ].map((pos) => (
              <span
                key={pos}
                className={`absolute h-8 w-8 border-accent ${pos}`}
              />
            ))}
          </div>
        </div>
        {(cameraState !== "running" || validating) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-cream/95 p-6 text-center">
            {validating ? (
              <p className="text-sm font-semibold text-ink-muted">
                Verifying against the chain…
              </p>
            ) : cameraState === "starting" ? (
              <p className="text-sm font-semibold text-ink-muted">
                Starting camera…
              </p>
            ) : cameraState === "denied" ? (
              <>
                <p className="text-sm font-semibold text-ink">
                  Camera permission denied
                </p>
                <p className="text-[13px] leading-relaxed text-ink-muted">
                  Allow camera access in your browser settings, or enter the
                  code manually below.
                </p>
              </>
            ) : cameraState === "unavailable" ? (
              <>
                <p className="text-sm font-semibold text-ink">
                  Camera unavailable
                </p>
                <p className="text-[13px] leading-relaxed text-ink-muted">
                  This device or context does not expose a camera. Use the
                  manual code below.
                </p>
              </>
            ) : null}
          </div>
        )}
      </div>

      {/* ---- manual fallback ---- */}
      <Card className="p-5">
        <h2 className="font-display text-base font-bold text-ink">
          Enter the code manually
        </h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-muted">
          Ask the organizer for the check-in code. It looks like{" "}
          <code className="num rounded bg-cream px-1.5 py-0.5 text-[12px]">
            turnup://checkin/1/secret
          </code>
          .
        </p>
        <div className="mt-3 space-y-3">
          <Input
            label="Check-in code"
            placeholder="turnup://checkin/…"
            value={manualPayload}
            onChange={(e) => setManualPayload(e.target.value)}
            error={
              manualPayload.trim() && !manualParsed
                ? "Unrecognized code. Expected turnup://checkin/<eventID>/<secret>"
                : undefined
            }
          />
          <Button
            disabled={!manualParsed}
            loading={validating}
            onClick={() => manualParsed && runValidation(manualParsed.eventId, manualParsed.secret)}
          >
            Validate code
          </Button>
        </div>
      </Card>

      <p className="text-center text-[12px] leading-relaxed text-ink-muted">
        The QR alone proves nothing; the contract independently verifies your
        reservation and the check-in window.
      </p>
    </div>
  );
}

/* ---- verdict rendering ---- */

const VIEW_EVENT = (id: number, onViewEvent: (id: number) => void) => (
  <Button size="sm" variant="secondary" onClick={() => onViewEvent(id)}>
    View event
  </Button>
);

function VerdictCard({
  verdict,
  checking,
  succeeded,
  onScanAnother,
  onCheckIn,
  onViewEvent,
}: {
  verdict: Verdict;
  checking: boolean;
  succeeded: boolean;
  onScanAnother: () => void;
  onCheckIn: () => void;
  onViewEvent: (id: number) => void;
}) {
  const tone =
    verdict.kind === "ready"
      ? succeeded
        ? "success"
        : "warning"
      : verdict.kind === "already-checked-in"
        ? "success"
        : verdict.kind === "checkin-not-open" ||
            verdict.kind === "transferred-away" ||
            verdict.kind === "stale-qr"
          ? "warning"
          : "error";
  const cls =
    tone === "success"
      ? "border-transparent bg-success-soft"
      : tone === "warning"
        ? "border-transparent bg-warning-soft"
        : "border-transparent bg-error-soft";
  const titleCls =
    tone === "success"
      ? "text-success-strong"
      : tone === "warning"
        ? "text-warning-strong"
        : "text-error-strong";

  const { title, description, event } = verdictCopy(verdict);

  return (
    <Card className={`${cls} p-4`}>
      <p className={`font-display text-[15px] font-bold ${titleCls}`}>{title}</p>
      {description && (
        <p className={`mt-1 text-[13px] leading-relaxed ${titleCls}/90`}>
          {description}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {verdict.kind === "ready" && !succeeded && (
          <Button size="sm" loading={checking} onClick={onCheckIn}>
            Check in now
          </Button>
        )}
        {event && VIEW_EVENT(event.id, onViewEvent)}
        <Button size="sm" variant="secondary" onClick={onScanAnother}>
          {verdict.kind === "ready" ? "Scan something else" : "Scan another"}
        </Button>
      </div>
    </Card>
  );
}

/** Exact copy per scenario (the labels are the product spec). */
function verdictCopy(verdict: Verdict): {
  title: string;
  description?: string;
  event?: EventInfo;
} {
  switch (verdict.kind) {
    case "invalid-qr":
      return {
        title: "Invalid QR code",
        description: "This code is not recognized as a TurnUp event.",
      };
    case "unknown-event":
      return {
        title: "Invalid QR code",
        description:
          "This code is not recognized as a TurnUp event on this network.",
      };
    case "terminal":
      return {
        title:
          verdict.event.status === 3
            ? "This event was cancelled"
            : "This event is already settled",
        description: "Check-in is closed for this event.",
        event: verdict.event,
      };
    case "event-ended":
      return {
        title: "This event has ended",
        description: "Check-in is closed for this event.",
        event: verdict.event,
      };
    case "transferred-away":
      return {
        title: "You no longer hold this spot",
        description:
          "You transferred your reservation for this event to another wallet. Only the current owner can check in.",
        event: verdict.event,
      };
    case "no-reservation":
      return {
        title: "No reservation for this event",
        description:
          "This QR code belongs to an event you haven't reserved a spot for.",
        event: verdict.event,
      };
    case "already-checked-in":
      return {
        title: "Already checked in",
        description:
          "Your reservation was checked in and the deposit refunded in the same transaction. Nothing left to do.",
        event: verdict.event,
      };
    case "reservation-inactive":
      return {
        title: "This reservation is no longer active",
        description:
          "It was already refunded or settled. Check My Spots for the outcome.",
        event: verdict.event,
      };
    case "checkin-not-open":
      return {
        title: "Check-in is not open yet",
        description: `You have a reservation for this event, but check-in has not started. Check-in opens ${formatDateTime(verdict.event.checkInOpen)} (the organizer opens it at the venue).`,
        event: verdict.event,
      };
    case "stale-qr":
      return {
        title: "This QR code is out of date",
        description:
          "The organizer rotated the check-in code after this QR was issued. Ask for the current code and scan again.",
        event: verdict.event,
      };
    case "ready":
      return {
        title: `Ready to check in: ${verdict.event.name}`,
        description: `Your deposit is refunded in the same transaction once you confirm.`,
        event: verdict.event,
      };
  }
}
