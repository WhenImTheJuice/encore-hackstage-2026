"use client";
// Camera QR reader for ticket codes: native BarcodeDetector, jsqr fallback. Needs https or localhost.
import jsQR from "jsqr";
import { useEffect, useRef, useState } from "react";
import { useCopy } from "@/lib/store";

/** Accepts a bare code or a URL carrying ?ticket= / ?ticketCode= / ?code=. */
export function parseTicket(raw: string): string | null {
  const text = raw.trim();
  try {
    const u = new URL(text);
    const c = u.searchParams.get("ticket") ?? u.searchParams.get("ticketCode") ?? u.searchParams.get("code");
    return c && /^[A-Za-z0-9_-]{4,64}$/.test(c) ? c.toUpperCase() : null;
  } catch {
    return /^[A-Za-z0-9_-]{4,64}$/.test(text) ? text.toUpperCase() : null;
  }
}

export const canScan = () => typeof window !== "undefined" && window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);

export function QrScanner({ onCode }: { onCode: (code: string) => void }) {
  const t = useCopy();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const done = useRef(false);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let alive = true;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    const detector = BD ? new BD({ formats: ["qr_code"] }) : null;

    const found = (raw: string) => {
      const code = parseTicket(raw);
      if (code && !done.current) {
        done.current = true;
        onCode(code);
      }
    };
    const tick = async () => {
      if (!alive) return;
      const v = video.current;
      if (v && v.readyState >= 2) {
        try {
          if (detector) {
            const r = await detector.detect(v);
            if (r[0]?.rawValue) found(r[0].rawValue);
          } else if (ctx) {
            canvas.width = v.videoWidth;
            canvas.height = v.videoHeight;
            ctx.drawImage(v, 0, 0);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const r = jsQR(img.data, img.width, img.height);
            if (r?.data) found(r.data);
          }
        } catch {}
      }
      raf = requestAnimationFrame(() => void tick());
    };
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        if (!alive) return s.getTracks().forEach((x) => x.stop());
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          void video.current.play();
        }
        raf = requestAnimationFrame(() => void tick());
      })
      .catch(() => setFailed(true));
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, [onCode]);

  return (
    <div className="scanner">
      {failed ? <p className="subhead">{t.fan.noCamera}</p> : <video ref={video} playsInline muted />}
      <span className="scanner-frame" aria-hidden />
      <p className="subhead" style={{ marginTop: 12, textAlign: "center" }}>
        {t.fan.scanHint}
      </p>
    </div>
  );
}
