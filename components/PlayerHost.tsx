"use client";
// Mounts Atri's audio capture once for the whole app and hands it to the engine.
import { useEffect } from "react";
import { currentSong, setVizInput, useBrowserAudio } from "@/atri/lib/browserAudio";
import { engine, levelsRef } from "@/lib/player";

export default function PlayerHost() {
  const audio = useBrowserAudio(levelsRef);
  useEffect(() => {
    engine.attach({ start: () => audio.start(), setInput: setVizInput, song: currentSong });
  }, [audio]);
  useEffect(() => {
    engine.setCaptureActive(audio.active);
  }, [audio.active]);
  return null;
}
