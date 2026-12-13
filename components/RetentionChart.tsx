"use client";
// Listeners still there at every second of the 15 s hook (backend: RetentionChart).
import { useId, useMemo, useState } from "react";
import { useAppState } from "@/lib/store";

const W = 600;
const H = 200;
const L = 36;
const B = 24;
const T = 12;

function monotone(pts: [number, number][]) {
  const n = pts.length;
  if (n < 2) return "";
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx[i] = pts[i + 1][0] - pts[i][0];
    m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
  }
  const t: number[] = [m[0]];
  for (let i = 1; i < n - 1; i++) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (m[i - 1] + m[i]) / 2;
  t[n - 1] = m[n - 2];
  for (let i = 0; i < n - 1; i++) {
    if (m[i] === 0) {
      t[i] = 0;
      t[i + 1] = 0;
      continue;
    }
    const a = t[i] / m[i];
    const b = t[i + 1] / m[i];
    const h = a * a + b * b;
    if (h > 9) {
      const k = 3 / Math.sqrt(h);
      t[i] = k * a * m[i];
      t[i + 1] = k * b * m[i];
    }
  }
  let d = `M${pts[0][0]},${pts[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const h = dx[i] / 3;
    d += ` C${x0 + h},${y0 + t[i] * h} ${x1 - h},${y1 - t[i + 1] * h} ${x1},${y1}`;
  }
  return d;
}

export function RetentionChart({ curve, peak }: { curve: number[]; peak: number }) {
  const { lang } = useAppState();
  const uid = `ret-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const fillId = `${uid}-fill`;
  const lineId = `${uid}-line`;
  const [hover, setHover] = useState<number | null>(null);
  const x = (s: number) => L + (s / 15) * (W - L - 8);
  const y = (v: number) => T + (1 - v / 100) * (H - T - B);
  const pts = useMemo(() => curve.map((v, s) => [x(s), y(v)] as [number, number]), [curve]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = monotone(pts);
  const area = `${line} L${x(15)},${y(0)} L${x(0)},${y(0)} Z`;

  const onInspect = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const s = Math.round(((px - L) / (W - L - 8)) * 15);
    setHover(Math.max(0, Math.min(15, s)));
  };

  const hoverVal = hover !== null ? (curve[Math.min(curve.length - 1, hover)] ?? 0) : 0;

  return (
    <div className="chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        onPointerMove={onInspect}
        onPointerDown={onInspect}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={lang === "ro" ? "Retenție 0–15 s" : "Retention 0–15 s"}
      >
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#ff4fcb" stopOpacity=".38" />
            <stop offset="1" stopColor="#ff4fcb" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={lineId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#ff6ad4" />
            <stop offset="1" stopColor="#ff4fcb" />
          </linearGradient>
        </defs>
        {[100, 50, 0].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - 8} y1={y(v)} y2={y(v)} stroke="rgba(255,255,255,.08)" />
            <text x={L - 8} y={y(v) + 4} textAnchor="end">{`${v}%`}</text>
          </g>
        ))}
        {[0, 5, 10, 15].map((s) => (
          <text key={s} x={x(s)} y={H - 4} textAnchor="middle">{`${s}s`}</text>
        ))}
        <line x1={x(10)} x2={x(10)} y1={T} y2={y(0)} stroke="rgba(116,249,77,.55)" strokeDasharray="3 4" />
        <path d={area} fill={`url(#${fillId})`} />
        <path d={line} fill="none" stroke={`url(#${lineId})`} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        {peak > 0 && peak < curve.length && (
          <>
            <circle cx={x(peak)} cy={y(curve[peak])} r="9" fill="rgba(255,79,203,.18)" />
            <circle cx={x(peak)} cy={y(curve[peak])} r="4.5" fill="#fff" stroke="#ff4fcb" strokeWidth="2.5" />
          </>
        )}
        {hover !== null && (
          <g>
            <line x1={x(hover)} x2={x(hover)} y1={T} y2={y(0)} stroke="rgba(255,255,255,.35)" />
            <circle cx={x(hover)} cy={y(hoverVal)} r="4" fill="#fff" />
          </g>
        )}
      </svg>
      {hover !== null && (
        <span className="chart-tip num" style={{ left: `clamp(42px, ${(x(hover) / W) * 100}%, calc(100% - 42px))` }}>
          {`${hover}s · ${hoverVal}%`}
        </span>
      )}
    </div>
  );
}
