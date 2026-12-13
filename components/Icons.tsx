// Filled transport glyphs drawn to match SF Symbols proportions, plus the app mark.
import { useId, type SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;

export const PlayGlyph = (p: P) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...p}>
    <path d="M7.5 5.2v13.6c0 .9 1 1.45 1.75.97l10.4-6.8a1.15 1.15 0 0 0 0-1.94l-10.4-6.8A1.15 1.15 0 0 0 7.5 5.2Z" />
  </svg>
);

export const PauseGlyph = (p: P) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...p}>
    <rect x="5.5" y="4.5" width="4.6" height="15" rx="1.4" />
    <rect x="13.9" y="4.5" width="4.6" height="15" rx="1.4" />
  </svg>
);

export const NextGlyph = (p: P) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...p}>
    <path d="M2.5 7.1v9.8c0 .8.9 1.3 1.6.85l7.1-4.9a1 1 0 0 0 0-1.7l-7.1-4.9c-.7-.45-1.6.05-1.6.85Z" />
    <path d="M12 7.1v9.8c0 .8.9 1.3 1.6.85l7.1-4.9a1 1 0 0 0 0-1.7l-7.1-4.9c-.7-.45-1.6.05-1.6.85Z" />
  </svg>
);

export const HeartGlyph = ({ filled, ...p }: P & { filled?: boolean }) => (
  <svg viewBox="0 0 24 24" aria-hidden {...p}>
    <path
      d="M12 20.4c-.3 0-.6-.1-.8-.3C6.2 15.9 2.8 12.9 2.8 9.2c0-2.8 2.1-4.9 4.8-4.9 1.8 0 3.3.9 4.4 2.5 1.1-1.6 2.6-2.5 4.4-2.5 2.7 0 4.8 2.1 4.8 4.9 0 3.7-3.4 6.7-8.4 10.9-.2.2-.5.3-.8.3Z"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={filled ? 0 : 1.9}
      strokeLinejoin="round"
    />
  </svg>
);

/** App mark: a dark app-icon tile holding an inverted triangle (festival motif). */
export function Mark({ size = 28 }: { size?: number }) {
  const uid = `mk-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const bgId = `${uid}-bg`;
  const glowId = `${uid}-glow`;
  const triId = `${uid}-tri`;
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a2a2c" />
          <stop offset="1" stopColor="#060606" />
        </linearGradient>
        <radialGradient id={glowId} cx="0.85" cy="0.1" r="0.8">
          <stop offset="0" stopColor="#ff4fcb" stopOpacity="0.85" />
          <stop offset="1" stopColor="#ff4fcb" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={triId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#a6ff8a" />
          <stop offset="1" stopColor="#4fe13a" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill={`url(#${bgId})`} />
      <rect width="32" height="32" rx="8" fill={`url(#${glowId})`} />
      <path
        d="M9.2 10.2h13.6c1 0 1.6 1.1 1.1 1.95l-6.8 11.1c-.5.8-1.7.8-2.2 0l-6.8-11.1c-.5-.85.1-1.95 1.1-1.95Z"
        fill={`url(#${triId})`}
      />
      <rect x="0.25" y="0.25" width="31.5" height="31.5" rx="7.75" fill="none" stroke="rgba(255,255,255,.14)" strokeWidth=".5" />
    </svg>
  );
}

/** Small inverted triangle used as a separator on the lineup poster. */
export const Tri = ({ color = "currentColor", size = 14 }: { color?: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden>
    <path d="M4.6 5h14.8c1.1 0 1.8 1.2 1.2 2.1l-7.4 12.1c-.55.9-1.85.9-2.4 0L3.4 7.1C2.8 6.2 3.5 5 4.6 5Z" fill={color} />
  </svg>
);
