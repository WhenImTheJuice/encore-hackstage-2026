"use client";
// One global player for the whole app. Playback goes through Atri's own capture
// (atri/lib/browserAudio.ts, 'file' input): the <audio> element it creates feeds the
// AudioWorklet analyser that drives the sphere, and is heard. Every hook is the signed
// media URL + a media fragment (#t=start,end), swapped into that same element so the
// analyser stays connected between tracks. The capture is attached by <PlayerHost/>.
import { useEffect, useState, useSyncExternalStore, type MutableRefObject } from "react";
import type { AudioLevels } from "@/atri/lib/ws";

export const levelsRef: MutableRefObject<AudioLevels> = {
  current: {
    level: 0, bass: 0, mid: 0, treble: 0, beat: 0, beatEnergy: 0, voice: 0,
    punchBass: 0, punchMid: 0, punchTreble: 0, punchLevel: 0, dynamics: 0,
  } as AudioLevels,
};

type StartResult = { ok: boolean; error?: string; code?: string };
type VizInput = { kind: "file"; url: string; name: string; loop?: boolean; volume?: number };
export interface Capture {
  start: () => Promise<StartResult>;
  setInput: (i: VizInput) => void;
  song: () => HTMLAudioElement | null;
}

export interface Src {
  url: string;
  startS: number;
  endS: number;
}
export interface PlayerMeta {
  title: string;
  subtitle?: string;
  cover?: number;
  coverUrl?: string | null;
  masked?: boolean;
  /** Full song (library / artist page): the capsule shows a real timeline. */
  full?: boolean;
  href?: string;
}
export interface Snap {
  key: string | null;
  playing: boolean;
  loading: boolean;
  meta: PlayerMeta | null;
  duration: number;
  endedKey: string | null;
  error: string | null;
  /** true while Atri's analyser is hearing the element (sphere reacts) */
  live: boolean;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** AudioWorklet (Atri's analyser) only exists on https / localhost. Phones on the LAN use plain http. */
const canWorklet = () => typeof window !== "undefined" && window.isSecureContext && "AudioWorkletNode" in window;

class Engine {
  private cap: Capture | null = null;
  private capActive = false;
  private el: HTMLAudioElement | null = null;
  private plain: HTMLAudioElement | null = null; // fallback when AudioWorklet is unavailable
  private plainCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private raf = 0;
  private src: Src | null = null;
  private pending: (() => void) | null = null;
  private subs = new Set<() => void>();
  snap: Snap = { key: null, playing: false, loading: false, meta: null, duration: 15, endedKey: null, error: null, live: false };

  subscribe = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };
  private emit(p: Partial<Snap>) {
    this.snap = { ...this.snap, ...p };
    this.subs.forEach((f) => f());
  }

  attach(c: Capture) {
    this.cap = c;
    const p = this.pending;
    this.pending = null;
    p?.();
  }
  setCaptureActive(active: boolean) {
    this.capActive = active;
    if (this.el === this.plain) return;
    this.emit({ live: active && this.el !== null });
    if (!active && this.el && this.el !== this.plain) {
      this.unbind();
      if (this.snap.playing) this.emit({ playing: false });
    }
  }

  private handlers: [string, () => void][] = [
    ["playing", () => this.emit({ playing: true, loading: false, error: null })],
    [
      "pause",
      () => {
        const done = Boolean(this.src && this.el && this.el.currentTime >= this.src.endS - 0.3);
        this.emit({ playing: false, loading: false, endedKey: done ? this.snap.key : this.snap.endedKey });
      },
    ],
    ["waiting", () => this.emit({ loading: true })],
    [
      "timeupdate",
      () => {
        if (this.src && this.el && this.el.currentTime >= this.src.endS) this.el.pause();
      },
    ],
    ["ended", () => this.emit({ playing: false, loading: false, endedKey: this.snap.key })],
    ["error", () => this.emit({ playing: false, loading: false, error: "media" })],
  ];
  private bind(el: HTMLAudioElement) {
    if (this.el === el) return;
    this.unbind();
    this.el = el;
    for (const [ev, fn] of this.handlers) el.addEventListener(ev, fn);
    this.emit({ live: el === this.plain ? this.analyser !== null : this.capActive });
  }
  private unbind() {
    if (!this.el) return;
    for (const [ev, fn] of this.handlers) this.el.removeEventListener(ev, fn);
    this.el = null;
  }

  /** Call from a tap/click (starts the audio context on iOS). */
  play(key: string, src: Src, meta: PlayerMeta, from?: number) {
    const el = this.el;
    if (this.snap.key === key && el && this.src) {
      if (from !== undefined) el.currentTime = this.src.startS + from;
      else if (el.currentTime >= this.src.endS - 0.25) el.currentTime = this.src.startS;
      void el.play().catch(() => {});
      return;
    }
    this.src = src;
    const url = `${src.url}#t=${src.startS.toFixed(2)},${src.endS.toFixed(2)}`;
    this.emit({ key, meta, loading: true, playing: false, endedKey: null, error: null, duration: Math.max(1, src.endS - src.startS) });
    if (!canWorklet()) {
      this.playPlain(url);
      return;
    }
    if (!this.cap) {
      this.pending = () => this.play(key, src, meta, from);
      return;
    }
    const song = this.cap.song();
    if (this.capActive && song) {
      this.bind(song);
      song.src = url;
      try {
        song.currentTime = src.startS;
      } catch {}
      void song.play().catch(() => this.emit({ loading: false }));
      return;
    }
    this.cap.setInput({ kind: "file", url, name: key, loop: false, volume: 1 });
    void this.cap.start().then((r) => {
      if (this.snap.key !== key) return;
      const s = this.cap?.song();
      if (r.ok && s) {
        this.bind(s);
        if (!s.paused) this.emit({ playing: true, loading: false });
        return;
      }
      this.playPlain(url);
    });
  }

  /** Plain <audio> + a Web Audio analyser that feeds the sphere's levels (no worklet needed). */
  private playPlain(url: string) {
    const plain = (this.plain ??= new Audio());
    plain.preload = "auto";
    if (!this.plainCtx) {
      try {
        const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        const ctx = new Ctx();
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        an.smoothingTimeConstant = 0.55;
        ctx.createMediaElementSource(plain).connect(an);
        an.connect(ctx.destination);
        this.plainCtx = ctx;
        this.analyser = an;
      } catch {
        /* no Web Audio: sound still plays, the sphere idles */
      }
    }
    void this.plainCtx?.resume().catch(() => {});
    this.bind(plain);
    plain.src = url;
    void plain.play().catch(() => this.emit({ loading: false }));
    this.levels();
  }

  /** Bass / mid / treble / beat from the analyser into the shared levels the sphere reads. */
  private levels() {
    if (this.raf || !this.analyser || !this.plainCtx) return;
    const an = this.analyser;
    const data = new Uint8Array(an.frequencyBinCount);
    const hz = this.plainCtx.sampleRate / an.fftSize;
    const band = (lo: number, hi: number) => {
      const a = Math.max(1, Math.floor(lo / hz));
      const b = Math.min(data.length - 1, Math.ceil(hi / hz));
      let sum = 0;
      for (let i = a; i <= b; i++) sum += data[i];
      return sum / ((b - a + 1) * 255);
    };
    let slow = 0;
    let lastBeat = 0;
    let beats = 0;
    let accum = 0;
    const tick = () => {
      const L = levelsRef.current;
      const on = this.el === this.plain && this.snap.playing;
      if (on) {
        an.getByteFrequencyData(data);
        // Raw FFT bands run much hotter than Atri's normalised analyser: compress to its range.
        // Phones (no AudioWorklet): gentle curve; the sphere's own Encore settings keep it inside its box.
        const soft = (x: number) => 0.8 * Math.pow(x, 1.2);
        const bass = soft(band(20, 250));
        const mid = soft(band(250, 2000));
        const treble = soft(band(2000, 8000));
        const now = performance.now();
        slow += (bass - slow) * 0.05;
        if (bass > 0.12 && bass > slow * 1.3 && now - lastBeat > 240) {
          lastBeat = now;
          beats++;
          accum += bass;
          L.beatHit = Math.min(0.7, bass * 1.4);
        }
        L.bass = bass;
        L.mid = mid;
        L.treble = treble;
        L.level = Math.min(0.8, bass * 0.5 + mid * 0.35 + treble * 0.15);
        L.beat = beats;
        L.beatAccum = accum;
        L.beatEnergy = Math.max(0, (L.beatEnergy ?? 0) * 0.9, now - lastBeat < 60 ? bass : 0);
        L.punchBass = Math.max(0, bass - slow);
        L.punchLevel = L.punchBass;
        L.dynamics = Math.min(1, Math.abs(bass - slow) * 2);
      } else {
        L.bass *= 0.9;
        L.mid *= 0.9;
        L.treble *= 0.9;
        L.level *= 0.9;
        L.beatEnergy = (L.beatEnergy ?? 0) * 0.9;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  time(): number {
    if (!this.el || !this.src) return 0;
    return clamp(this.el.currentTime - this.src.startS, 0, this.snap.duration);
  }
  pause() {
    this.el?.pause();
  }
  resume() {
    if (!this.el || !this.src) return;
    if (this.el.currentTime >= this.src.endS - 0.25) this.el.currentTime = this.src.startS;
    void this.el.play().catch(() => {});
  }
  toggle() {
    if (this.snap.playing) this.pause();
    else this.resume();
  }
  stop() {
    this.pending = null;
    this.el?.pause();
    this.src = null;
    this.emit({ key: null, meta: null, playing: false, loading: false, endedKey: null, error: null });
  }
}

export const engine = new Engine();

const serverSnap = engine.snap;
export function usePlayer(): Snap {
  return useSyncExternalStore(engine.subscribe, () => engine.snap, () => serverSnap);
}

/** Seconds into the current hook, refreshed every frame while playing. */
export function usePlayTime(key: string | null): number {
  const snap = usePlayer();
  const [t, setT] = useState(0);
  const active = key !== null && snap.key === key;
  useEffect(() => {
    if (!active) {
      setT(0);
      return;
    }
    setT(engine.time());
    if (!snap.playing) return;
    let raf = 0;
    const loop = () => {
      setT(engine.time());
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [active, snap.playing, snap.key, snap.endedKey]);
  return active ? t : 0;
}

export function fmt(s: number) {
  const v = Math.max(0, Math.floor(s));
  return `${Math.floor(v / 60)}:${String(v % 60).padStart(2, "0")}`;
}

export function buzz(pattern: number | number[]) {
  try {
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    if (navigator.vibrate && (ua?.hasBeenActive ?? true)) navigator.vibrate(pattern);
  } catch {}
}
