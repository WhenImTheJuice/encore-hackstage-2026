"use client";
// The real visualiser everywhere sound plays: Atri's sphere, sized to its box.
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { usePlayer } from "@/lib/player";

const SphereInner = dynamic(() => import("./SphereInner"), { ssr: false });

/** Share of the box her body takes at rest: the loudest reaction still fits inside. */
const BODY = 0.5;

export const SPHERE_COLORS = { pink: "#FF4FCB", green: "#74F94D", white: "#F2F2F7" } as const;

export function SphereViz({
  tone = "pink",
  playing,
  className = "",
  scale = 1,
  body = BODY,
}: {
  tone?: keyof typeof SPHERE_COLORS;
  /** this sphere's sound is the one playing */
  playing: boolean;
  className?: string;
  scale?: number;
  /** share of the box her body takes at rest (big screens can afford more) */
  body?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(0);
  const [mountedSize, setMountedSize] = useState(0);
  const p = usePlayer();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      const r = e.contentRect;
      // Her spikes + glow reach ~2x her body when the music hits, so the body takes ~half the box.
      const next = Math.max(0, Math.round((Math.min(r.width, r.height) * scale * body) / 8) * 8);
      setSize(next);
      if (next >= 32) setMountedSize(next);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [scale, body]);
  return (
    <div ref={box} className={`sphere-box ${className}`} aria-hidden>
      {mountedSize >= 32 && (
        <SphereInner
          size={mountedSize}
          color={SPHERE_COLORS[tone]}
          active={playing && p.playing && p.live && size >= 32}
          paused={size < 32}
        />
      )}
    </div>
  );
}
