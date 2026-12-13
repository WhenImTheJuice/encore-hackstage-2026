"use client";
// Atri's sphere (hackathon-visualiser), loaded only in the browser.
import { useMemo } from "react";
import Sphere from "@/atri/components/Sphere";
import { DEFAULT_FX, DEFAULT_VIZ, sphereFloats } from "@/atri/lib/theme";
import { levelsRef } from "@/lib/player";

// Atri is tuned for a full-screen stage; inside a card she must stay inside it even on the loudest hit.
// No per-song auto boost, smaller mountains/swell/punch, and her colour stays the brand tone.
const ENCORE_VIZ = {
  ...DEFAULT_VIZ,
  auto: false,
  sensitivity: 0.6,
  terrain: 0.35,
  beat: 0.5,
  growth: 0.3,
  punch: 0.4,
  dance: 0.3,
  glow: 0.8,
  fxImpact: false,
  fxFullness: false,
  fxHarmonyColor: false,
  fxTimbreColor: false,
};

const ENCORE_FX = {
  ...DEFAULT_FX,
  lightBleed: false,
};

export default function SphereInner({
  size,
  color,
  active,
  paused = false,
}: {
  size: number;
  color: string;
  active: boolean;
  paused?: boolean;
}) {
  const sc = useMemo(() => sphereFloats(color), [color]);
  return (
    <Sphere
      mode="idle"
      size={size}
      colorA={sc.a}
      colorB={sc.b}
      colorHex={color}
      audioActive={active}
      audioRef={levelsRef}
      viz={ENCORE_VIZ}
      fx={ENCORE_FX}
      design="plasma"
      quality="auto"
      autonomous
      idleWhenBlurred={!active}
      paused={paused}
    />
  );
}
