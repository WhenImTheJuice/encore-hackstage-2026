// Small platform marks (simple shapes, brand colours) for links and the embed dock.
import type { Platform } from "@/lib/encore";

const COLOR: Record<Platform, string> = { youtube: "#ff0033", soundcloud: "#ff5500", spotify: "#1ed760", apple_music: "#fa2d48" };

export function PlatformGlyph({ p, size = 18 }: { p: Platform; size?: number }) {
  const c = COLOR[p];
  return (
    <svg className="pf" width={size} height={size} viewBox="0 0 24 24" aria-hidden>
      {p === "youtube" && (
        <>
          <rect x="1.5" y="5" width="21" height="14" rx="4.2" fill={c} />
          <path d="M10 9v6l5.2-3z" fill="#fff" />
        </>
      )}
      {p === "spotify" && (
        <>
          <circle cx="12" cy="12" r="10.5" fill={c} />
          <path d="M6.6 9.4c3.7-1.1 7.9-.8 11 1M7.3 12.4c3-.8 6.4-.5 9 .9M8 15.2c2.4-.6 4.9-.4 6.9.8" stroke="#000" strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </>
      )}
      {p === "soundcloud" && (
        <>
          <path d="M9 17.5V9.2c.9-.6 2-1 3.2-1 3 0 5.4 2.2 5.8 5.1a3 3 0 0 1 3.5 2.9 2.9 2.9 0 0 1-2.9 2.8H9.4" fill={c} />
          {[2.5, 4.6, 6.7].map((x, i) => (
            <rect key={x} x={x} y={12 - i * 1.3} width="1.3" height={5.5 + i * 1.3} rx=".65" fill={c} />
          ))}
        </>
      )}
      {p === "apple_music" && (
        <>
          <rect x="2" y="2" width="20" height="20" rx="5.5" fill={c} />
          <path d="M15.6 6.2v8.3a2.2 2.2 0 1 1-1.3-2V8.9l-4.6 1v6.1a2.2 2.2 0 1 1-1.3-2V8.4z" fill="#fff" />
        </>
      )}
    </svg>
  );
}
