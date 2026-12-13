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

/** Extracts a ?claim= token from a DJ demo-ticket QR URL. */
export function parseClaim(raw: string): string | null {
  const text = raw.trim();
  try {
    const u = new URL(text);
    const token = u.searchParams.get("claim")?.trim();
    return token && /^[A-Za-z0-9._-]{8,512}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

export const canScan = () => typeof window !== "undefined" && window.isSecureContext && Boolean(navigator.mediaDevices?.getUserMedia);

export function QrScanner({
  onCode,
  onClaim,
}: {
  onCode: (code: string) => void | Promise<unknown>;
  onClaim?: (token: string) => void | Promise<unknown>;
}) {
  const t = useCopy();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const done = useRef(false);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const onClaimRef = useRef(onClaim);
  onClaimRef.current = onClaim;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let raf = 0;
    let cooldown: ReturnType<typeof setTimeout> | null = null;
    let alive = true;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    type Detector = { detect: (src: CanvasImageSource) => Promise<{ rawValue: string }[]> };
    const BD = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
    const detector = BD ? new BD({ formats: ["qr_code"] }) : null;

    const scheduleReset = () => {
      if (cooldown) clearTimeout(cooldown);
      cooldown = setTimeout(() => {
        if (alive) done.current = false;
      }, 1800);
    };

    const found = (raw: string) => {
      if (done.current) return;
      const claim = parseClaim(raw);
      if (claim && onClaimRef.current) {
        done.current = true;
        void Promise.resolve(onClaimRef.current(claim))
          .catch(() => {})
          .finally(scheduleReset);
        return;
      }
      const code = parseTicket(raw);
      if (code) {
        done.current = true;
        void Promise.resolve(onCodeRef.current(code))
          .catch(() => {})
          .finally(scheduleReset);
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
      if (cooldown) clearTimeout(cooldown);
      stream?.getTracks().forEach((x) => x.stop());
    };
  }, []);

  return (
    <div className="scanner">
      {failed ? (
        <p className="subhead">{t.fan.noCamera}</p>
      ) : (
        <>
          <div className="scanner-view">
            <video ref={video} playsInline muted />
            <span className="scanner-frame" aria-hidden />
          </div>
          <p className="subhead" style={{ marginTop: 12, textAlign: "center" }}>
            {t.fan.scanHint}
          </p>
        </>
      )}
    </div>
  );
}
