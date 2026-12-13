"use client";
// Mounts Atri's audio capture once for the whole app and hands it to the engine.
import { useEffect } from "react";
import { currentSong, setSongVolume, setVizInput, useBrowserAudio } from "@/atri/lib/browserAudio";
import { engine, levelsRef } from "@/lib/player";

export default function PlayerHost() {
  const { active, start } = useBrowserAudio(levelsRef);
  useEffect(() => {
    const cap = { start: () => start(), setInput: setVizInput, song: currentSong, setVolume: setSongVolume };
    engine.attach(cap);
    return () => engine.detach(cap);
  }, [start]);
  useEffect(() => {
    engine.setCaptureActive(active);
  }, [active]);
  return null;
}
