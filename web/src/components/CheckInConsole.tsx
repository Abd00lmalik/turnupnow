/**
 * Organizer check-in console: scans the guest's unique ticket QR with the
 * camera (BarcodeDetector where available, jsQR fallback), accepts manual
 * paste, and submits the on-chain check-in through the transaction
 * pipeline. The on-chain nonce check makes replay and forgery impossible
 * regardless of what this UI does.
 */
import { useEffect, useRef, useState } from "react";
import jsQR from "jsqr";
import { parseTicketPayload, type TicketPayload } from "../lib/ticket";
import { shortAddress } from "../lib/format";
import { useTx } from "../lib/tx";
import { actionCheckIn } from "../lib/actions";
import { Button } from "./ui";

interface ScanResult {
  ok: boolean;
  text: string;
  payload?: TicketPayload;
}

export function CheckInConsole({ eventId }: { eventId: number }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const [results, setResults] = useState<ScanResult[]>([]);
  const busyRef = useRef(false);

  const record = (r: ScanResult) => {
    setResults((prev) => [r, ...prev].slice(0, 12));
  };

  const handlePayload = (p: TicketPayload) => {
    if (p.eventId !== eventId) {
      record({ ok: false, text: `Wrong event — this ticket is for event #${p.eventId}` });
      return;
    }
    record({ ok: true, text: `Guest ${shortAddress(p.attendee)}`, payload: p });
  };

  const tryScan = (text: string): boolean => {
    const p = parseTicketPayload(text);
    if (!p) return false;
    handlePayload(p);
    return true;
  };

  // Camera scanning loop.
  useEffect(() => {
    if (!scanning) return undefined;
    let stopped = false;
    let raf = 0;
    const canvas = document.createElement("canvas");

    (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        const detectorCtor = (
          window as unknown as {
            BarcodeDetector?: new (opts?: { formats?: string[] }) => {
              detect: (s: HTMLVideoElement) => Promise<{ rawValue: string }[]>;
            };
          }
        ).BarcodeDetector;
        const detector = detectorCtor ? new detectorCtor({ formats: ["qr_code"] }) : null;

        const tick = async () => {
          if (stopped) return;
          const video = videoRef.current;
          if (video && video.readyState === video.HAVE_ENOUGH_DATA && !busyRef.current) {
            try {
              if (detector) {
                const codes = await detector.detect(video);
                for (const c of codes) {
                  if (tryScan(c.rawValue)) {
                    busyRef.current = true;
                    setTimeout(() => (busyRef.current = false), 2500);
                    break;
                  }
                }
              } else {
                canvas.width = video.videoWidth;
                canvas.height = video.videoHeight;
                const ctx = canvas.getContext("2d", { willReadFrequently: true });
                if (ctx) {
                  ctx.drawImage(video, 0, 0);
                  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
                  const code = jsQR(img.data, img.width, img.height);
                  if (code?.data && tryScan(code.data)) {
                    busyRef.current = true;
                    setTimeout(() => (busyRef.current = false), 2500);
                  }
                }
              }
            } catch {
              /* keep scanning */
            }
          }
          raf = requestAnimationFrame(() => void tick());
        };
        void tick();
      } catch {
        setCameraError("Camera unavailable — use manual entry below.");
      }
    })();

    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning, eventId]);

  return (
    <div className="panel">
      <h3>Check-in console</h3>
      <p className="fine" style={{ marginBottom: "0.9rem" }}>
        Scan each guest's ticket QR. Every check-in refunds the guest's deposit
        instantly and can never be replayed — the chain verifies the ticket's
        nonce against the reservation.
      </p>

      <Button
        variant={scanning ? "danger" : "primary"}
        size="small"
        onClick={() => {
          setCameraError(null);
          setScanning((s) => !s);
        }}
      >
        {scanning ? "Stop camera" : "Start camera"}
      </Button>

      <div style={{ marginTop: "0.9rem", display: scanning ? "block" : "none" }}>
        <video
          ref={videoRef}
          muted
          playsInline
          style={{
            width: "100%",
            maxWidth: "380px",
            borderRadius: "12px",
            border: "1px solid var(--line-strong)",
          }}
        />
        {cameraError ? (
          <div className="fine" style={{ color: "var(--danger)" }}>
            {cameraError}
          </div>
        ) : null}
      </div>

      <div className="field" style={{ marginTop: "1rem" }}>
        <label htmlFor={`manual-${eventId}`}>Manual ticket code</label>
        <div style={{ display: "flex", gap: "0.5rem" }}>
          <input
            id={`manual-${eventId}`}
            className="input"
            placeholder="turnup://ticket/1/7/GAB…"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
          />
          <Button
            size="small"
            onClick={() => {
              if (!manual.trim()) return;
              if (!tryScan(manual.trim())) {
                record({ ok: false, text: "That does not look like a TurnUp ticket code." });
              }
              setManual("");
            }}
          >
            Add
          </Button>
        </div>
      </div>

      {results.length > 0 ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem", marginTop: "0.4rem" }}>
          {results.map((r, i) => (
            <ScannedRow key={`${i}-${r.payload?.attendee ?? ""}`} result={r} />
          ))}
        </div>
      ) : (
        <div className="fine">Scanned tickets appear here, ready to submit.</div>
      )}
    </div>
  );
}

function ScannedRow({ result }: { result: ScanResult }) {
  const { run, busy } = useTx();
  return (
    <div className="card" style={{ padding: "0.7rem 0.9rem" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          gap: "0.6rem",
          alignItems: "center",
        }}
      >
        <span
          style={{
            fontSize: "0.88rem",
            color: result.ok ? "var(--text)" : "var(--danger)",
            overflowWrap: "anywhere",
          }}
        >
          {result.ok ? "✓ " : "✕ "}
          {result.text}
        </span>
        {result.payload ? (
          <Button
            size="small"
            disabled={busy}
            onClick={async () => {
              await run({
                title: `Check in ${shortAddress(result.payload!.attendee)}`,
                request: actionCheckIn(
                  result.payload!.eventId,
                  result.payload!.attendee,
                  result.payload!.nonce,
                ),
                successMessage: "Guest checked in — their deposit was refunded instantly.",
              });
            }}
          >
            Check in
          </Button>
        ) : null}
      </div>
    </div>
  );
}
