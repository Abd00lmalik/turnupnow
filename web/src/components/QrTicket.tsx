/**
 * The guest's unique ticket QR — generated client-side from public data
 * (event id, reservation nonce, attendee address), renderable, saveable
 * and shareable. No secrets are involved at any point.
 */
import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { buildTicketPayload } from "../lib/ticket";
import { Button } from "./ui";

export function QrTicket({
  eventId,
  nonce,
  attendee,
  label = "Your ticket",
}: {
  eventId: number;
  nonce: string;
  attendee: string;
  label?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const payload = buildTicketPayload({ eventId, nonce, attendee });

  useEffect(() => {
    let cancelled = false;
    const el = canvasRef.current;
    if (!el) return;
    QRCode.toCanvas(
      el,
      payload,
      { width: 220, margin: 1, color: { dark: "#0a0e17", light: "#ffffff" } },
      (err) => {
        if (!err && !cancelled) {
          try {
            setDataUrl(el.toDataURL("image/png"));
          } catch {
            /* canvas export blocked */
          }
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const save = () => {
    if (!dataUrl) return;
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `turnup-ticket-event-${eventId}.png`;
    a.click();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  };

  return (
    <div className="qr-wrap">
      <div className="fine" style={{ letterSpacing: "0.08em", textTransform: "uppercase" }}>
        {label}
      </div>
      <div className="qr-frame">
        <canvas ref={canvasRef} />
      </div>
      <div className="ticket-code">{payload}</div>
      <div className="qr-actions">
        <Button size="small" variant="ghost" onClick={save} disabled={!dataUrl}>
          Save PNG
        </Button>
        <Button size="small" variant="ghost" onClick={copy}>
          {copied ? "Copied ✓" : "Copy code"}
        </Button>
      </div>
      <div className="fine" style={{ maxWidth: "26rem", textAlign: "center" }}>
        Show this at the door. It contains no secrets — only the on-chain
        reservation it points to.
      </div>
    </div>
  );
}
