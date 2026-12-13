"use client";
// Procedural artwork: every track gets a stable gradient + motif from its seed.
import { useEffect, useState, type CSSProperties } from "react";
import { rng } from "@/lib/util";

export const PALETTES: [string, string, string][] = [
  ["#ff4fcb", "#7a1fa2", "#1a0420"],
  ["#74f94d", "#0e7a3c", "#031a0c"],
  ["#ff7a4d", "#ff4fcb", "#2a0614"],
  ["#4dc3ff", "#3b2bd9", "#06081f"],
  ["#ffc94d", "#ff5a5a", "#2a0b0b"],
  ["#b06bff", "#ff4fcb", "#140626"],
  ["#4dffd2", "#1b6fd1", "#04141c"],
  ["#a6ff4d", "#ffe14d", "#1c1d04"],
  ["#ff4f7b", "#ffb04d", "#22060d"],
  ["#9aa7ff", "#ff4fcb", "#0b0b22"],
];

export function palette(seed: number) {
  return PALETTES[seed % PALETTES.length];
}

type Motif = "triangle" | "sun" | "waves" | "rings" | "bars" | "none";
const MOTIFS: Motif[] = ["triangle", "sun", "waves", "rings", "bars", "none"];

export function coverStyle(seed: number): CSSProperties {
  const r = rng(seed);
  const [a, b, c] = palette(seed);
  const x1 = Math.round(10 + r() * 50);
  const y1 = Math.round(5 + r() * 40);
  const x2 = Math.round(50 + r() * 45);
  const y2 = Math.round(55 + r() * 45);
  return {
    background: `radial-gradient(110% 85% at ${x1}% ${y1}%, ${a} 0%, transparent 62%),
      radial-gradient(95% 95% at ${x2}% ${y2}%, ${b} 0%, transparent 66%),
      linear-gradient(140deg, ${c}, #000)`,
  };
}

// Integer-only math so server and browser render identical SVG (no hydration drift).
function bars(seed: number) {
  const r = rng(seed + 50);
  return Array.from({ length: 9 }, () => 12 + Math.floor(r() * 34));
}

export function Cover({
  seed,
  size,
  radius,
  className = "",
  style,
  src,
}: {
  seed: number;
  size?: number | string;
  radius?: number;
  className?: string;
  style?: CSSProperties;
  /** A real picture (artist upload / platform artwork) replaces the generated art. */
  src?: string | null;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [src]);

  const r = rng(seed + 11);
  if (src && !broken)
    return (
      <div className={`cover has-img ${className}`} style={{ width: size, height: size, borderRadius: radius, ...coverStyle(seed), ...style }} aria-hidden>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" draggable={false} loading="lazy" onError={() => setBroken(true)} />
      </div>
    );
  const motif = MOTIFS[Math.floor(r() * MOTIFS.length)];
  const tilt = Math.round(r() * 30 - 15);
  return (
    <div
      className={`cover ${className}`}
      style={{ width: size, height: size, borderRadius: radius, ...coverStyle(seed), ...style }}
      aria-hidden
    >
      {motif !== "none" && (
        <svg className="motif" viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice">
          {motif === "triangle" && (
            <path d="M24 30h52c3 0 5 3.4 3.4 6L53.4 79c-1.6 2.6-5.2 2.6-6.8 0L20.6 36c-1.6-2.6.4-6 3.4-6Z" fill="rgba(255,255,255,.16)" transform={`rotate(${tilt} 50 50)`} />
          )}
          {motif === "sun" && (
            <>
              <circle cx="50" cy="62" r="20" fill="rgba(255,255,255,.2)" />
              <rect x="0" y="62" width="100" height="38" fill="rgba(0,0,0,.28)" />
              {[68, 74, 80, 87].map((y, i) => (
                <rect key={y} x={30 - i * 6} y={y} width={40 + i * 12} height="1.4" rx=".7" fill="rgba(255,255,255,.16)" />
              ))}
            </>
          )}
          {motif === "waves" &&
            [40, 52, 64].map((y, i) => (
              <path key={y} d={`M-5 ${y} Q 12 ${y - 9} 30 ${y} T 65 ${y} T 105 ${y}`} fill="none" stroke={`rgba(255,255,255,${0.26 - i * 0.06})`} strokeWidth="2.2" />
            ))}
          {motif === "rings" &&
            [12, 22, 32, 42].map((rr, i) => (
              <circle key={rr} cx="50" cy="50" r={rr} fill="none" stroke={`rgba(255,255,255,${0.24 - i * 0.045})`} strokeWidth="1.4" />
            ))}
          {motif === "bars" &&
            bars(seed).map((h, i) => <rect key={i} x={19 + i * 7} y={70 - h} width="3.6" height={h} rx="1.8" fill="rgba(255,255,255,.22)" />)}
        </svg>
      )}
      <div className="cover-grain" />
    </div>
  );
}
