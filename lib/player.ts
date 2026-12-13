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
  setVolume?: (v: number) => void;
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
  volume: number;
  muted: boolean;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** AudioWorklet (Atri's analyser) only exists on https / localhost. Phones on the LAN use plain http. */
const canWorklet = () => typeof window !== "undefined" && window.isSecureContext && "AudioWorkletNode" in window;

type AutoplayAudio = HTMLAudioElement & { __autoplayBlocked?: boolean };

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
  private seekClean: (() => void) | null = null;
  private playGen = 0;
  private userPaused = false;
  private lastVolume = 1;
  private subs = new Set<() => void>();
  private timeSubs = new Set<() => void>();
  snap: Snap = {
    key: null,
    playing: false,
    loading: false,
    meta: null,
    duration: 15,
    endedKey: null,
    error: null,
    live: false,
    volume: 1,
    muted: false,
  };

  subscribe = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };
  subscribeTime = (f: () => void) => {
    this.timeSubs.add(f);
    return () => {
      this.timeSubs.delete(f);
    };
  };
  private notifyTime() {
    this.timeSubs.forEach((f) => f());
  }
  private emit(p: Partial<Snap>) {
    this.snap = { ...this.snap, ...p };
    this.subs.forEach((f) => f());
  }

  private effectiveVolume(): number {
    return this.snap.muted ? 0 : this.snap.volume;
  }

  private applyVolume() {
    const v = this.effectiveVolume();
    if (this.el && this.el === this.plain) {
      this.plain.volume = v;
      this.plain.muted = this.snap.muted;
      return;
    }
    if (this.cap?.setVolume) {
      this.cap.setVolume(v);
      if (this.el) {
        this.el.volume = 1;
        this.el.muted = false;
      }
    } else if (this.el) {
      this.el.volume = v;
      this.el.muted = this.snap.muted;
    }
  }

  private clearPendingSeek() {
    this.seekClean?.();
    this.seekClean = null;
  }

  private seekTo(el: HTMLAudioElement, target: number, endS: number, force: boolean) {
    this.clearPendingSeek();
    const needsSeek = () =>
      force ? Math.abs(el.currentTime - target) > 0.15 : el.currentTime < target - 0.15 || el.currentTime >= endS;

    const apply = () => {
      if (this.el !== el) {
        this.clearPendingSeek();
        return;
      }
      if (el.readyState < 1) return;
      try {
        if (needsSeek()) el.currentTime = target;
        this.clearPendingSeek();
        this.notifyTime();
      } catch {}
    };

    if (el.readyState >= 1) {
      apply();
      if (!this.seekClean) return;
    }
    el.addEventListener("loadedmetadata", apply);
    el.addEventListener("canplay", apply);
    this.seekClean = () => {
      el.removeEventListener("loadedmetadata", apply);
      el.removeEventListener("canplay", apply);
    };
  }

  private startPlay(el: HTMLAudioElement, stopOnAutoplayBlock: boolean) {
    this.userPaused = false;
    (el as AutoplayAudio).__autoplayBlocked = false;
    const myGen = this.playGen;
    void el.play().then(
      () => {
        if (this.el !== el || this.playGen !== myGen) return;
        if (!el.paused) {
          this.emit({ playing: true, loading: false, error: null });
          if (el === this.plain) this.levels();
        }
      },
      (err: unknown) => {
        if (this.el !== el || this.playGen !== myGen) return;
        const name = (err as { name?: string } | null)?.name;
        if (name === "AbortError") return;
        if (name === "NotAllowedError") {
          if (stopOnAutoplayBlock) this.stop();
          else this.emit({ playing: false, loading: false });
          return;
        }
        this.emit({ playing: false, loading: false });
      },
    );
  }

  attach(c: Capture) {
    this.cap = c;
    this.applyVolume();
    const p = this.pending;
    this.pending = null;
    p?.();
  }
  detach(c?: Capture) {
    if (c && this.cap !== c) return;
    this.cap = null;
    this.capActive = false;
    if (this.el && this.el !== this.plain) {
      this.unbind();
      if (this.snap.playing || this.snap.live) this.emit({ playing: false, loading: false, live: false });
    }
  }
  setCaptureActive(active: boolean) {
    this.capActive = active;
    if (this.el === this.plain) return;
    if (active) {
      const s = this.cap?.song();
      if (s && this.el !== s && this.snap.key && this.src) {
        this.bind(s);
        this.applyVolume();
      }
      this.emit({ live: this.el !== null });
      return;
    }
    this.emit({ live: false });
    if (this.el && this.el !== this.plain) {
      this.unbind();
      if (this.snap.playing || this.snap.loading) this.emit({ playing: false, loading: false });
    }
  }

  private handlers: [string, () => void][] = [
    [
      "playing",
      () => {
        this.userPaused = false;
        this.emit({ playing: true, loading: false, error: null });
        if (this.el === this.plain) this.levels();
      },
    ],
    [
      "pause",
      () => {
        const done = !this.userPaused && Boolean(this.src && this.el && this.el.currentTime >= this.src.endS - 0.3);
        this.emit({ playing: false, loading: false, endedKey: done ? this.snap.key : this.snap.endedKey });
      },
    ],
    ["waiting", () => this.emit({ loading: true })],
    [
      "timeupdate",
      () => {
        if (this.src && this.el && this.el.currentTime >= this.src.endS) {
          this.userPaused = false;
          this.el.pause();
        }
      },
    ],
    ["seeked", () => this.notifyTime()],
    ["ended", () => this.emit({ playing: false, loading: false, endedKey: this.snap.key })],
    ["error", () => this.emit({ playing: false, loading: false, error: "media" })],
    [
      "encore:autoplay-blocked",
      () => {
        this.stop();
      },
    ],
  ];
  private bind(el: HTMLAudioElement) {
    if (this.el === el) return;
    this.unbind();
    this.el = el;
    for (const [ev, fn] of this.handlers) el.addEventListener(ev, fn);
    this.emit({ live: el === this.plain ? this.analyser !== null : this.capActive });
  }
  private unbind() {
    this.clearPendingSeek();
    if (!this.el) return;
    for (const [ev, fn] of this.handlers) this.el.removeEventListener(ev, fn);
    this.el = null;
  }

  /** Call from a tap/click (starts the audio context on iOS). */
  play(key: string, src: Src, meta: PlayerMeta, from?: number) {
    const duration = Math.max(1, src.endS - src.startS);
    const offset = from !== undefined ? clamp(from, 0, Math.max(0, duration - 0.1)) : 0;
    const targetStart = src.startS + offset;
    const el = this.el;
    if (this.snap.key === key && el && this.src) {
      this.userPaused = false;
      this.emit({ endedKey: null, error: null });
      if (from !== undefined) this.seekTo(el, targetStart, this.src.endS, true);
      else if (el.currentTime >= this.src.endS - 0.25) this.seekTo(el, this.src.startS, this.src.endS, true);
      this.applyVolume();
      this.startPlay(el, false);
      return;
    }
    this.userPaused = false;
    const playGen = ++this.playGen;
    this.src = src;
    const url = `${src.url}#t=${targetStart.toFixed(2)},${src.endS.toFixed(2)}`;
    this.emit({ key, meta, loading: true, playing: false, endedKey: null, error: null, duration });
    if (!canWorklet()) {
      this.playPlain(url, targetStart, src.endS, from !== undefined);
      return;
    }
    if (!this.cap) {
      this.pending = () => this.play(key, src, meta, from);
      return;
    }
    const song = this.cap.song();
    if (this.capActive && song) {
      this.bind(song);
      this.applyVolume();
      song.src = url;
      this.seekTo(song, targetStart, src.endS, from !== undefined);
      this.startPlay(song, true);
      return;
    }
    this.cap.setInput({ kind: "file", url, name: key, loop: false, volume: this.effectiveVolume() });
    void this.cap.start().then((r) => {
      const s = this.cap?.song() as AutoplayAudio | null;
      if (this.playGen !== playGen || this.snap.key !== key) {
        s?.pause();
        return;
      }
      if (r.ok && s) {
        if (s.__autoplayBlocked) {
          this.stop();
          return;
        }
        this.bind(s);
        this.applyVolume();
        this.seekTo(s, targetStart, src.endS, from !== undefined);
        if (!s.paused) {
          this.emit({ playing: true, loading: false, error: null });
        } else {
          this.startPlay(s, true);
        }
        return;
      }
      this.playPlain(url, targetStart, src.endS, from !== undefined);
    });
  }

  /** Plain <audio> + a Web Audio analyser that feeds the sphere's levels (no worklet needed). */
  private playPlain(url: string, targetStart: number, endS: number, explicitFrom: boolean) {
    if (!this.plain) {
      this.plain = new Audio();
      this.plain.crossOrigin = "anonymous";
      this.plain.preload = "auto";
    }
    const plain = this.plain;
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
    this.applyVolume();
    plain.src = url;
    this.seekTo(plain, targetStart, endS, explicitFrom);
    this.startPlay(plain, true);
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
        if (L.level < 0.002 && L.bass < 0.002 && L.mid < 0.002 && L.treble < 0.002) {
          L.bass = 0;
          L.mid = 0;
          L.treble = 0;
          L.level = 0;
          L.beatEnergy = 0;
          L.punchBass = 0;
          L.punchLevel = 0;
          L.dynamics = 0;
          this.raf = 0;
          return;
        }
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  time(): number {
    if (!this.el || !this.src) return 0;
    if (!this.el.paused && this.el.currentTime >= this.src.endS) {
      this.userPaused = false;
      this.el.pause();
    }
    return clamp(this.el.currentTime - this.src.startS, 0, this.snap.duration);
  }
  seek(relS: number) {
    if (!this.el || !this.src) return;
    const rel = clamp(Number.isFinite(relS) ? relS : 0, 0, this.snap.duration);
    const target = this.src.startS + rel;
    this.seekTo(this.el, target, this.src.endS, true);
    if (this.snap.endedKey && rel < this.snap.duration - 0.1) {
      this.emit({ endedKey: null });
    }
    this.notifyTime();
  }
  setVolume(v: number) {
    const vol = clamp(Number.isFinite(v) ? v : 1, 0, 1);
    if (vol > 0) this.lastVolume = vol;
    this.emit({ volume: vol, muted: vol === 0 });
    this.applyVolume();
  }
  toggleMute() {
    if (this.snap.muted) {
      const vol = this.snap.volume > 0 ? this.snap.volume : this.lastVolume > 0 ? this.lastVolume : 1;
      this.emit({ muted: false, volume: vol });
    } else {
      if (this.snap.volume > 0) this.lastVolume = this.snap.volume;
      this.emit({ muted: true });
    }
    this.applyVolume();
  }
  replayCurrent() {
    if (!this.src || !this.snap.key) return;
    this.userPaused = false;
    this.emit({ endedKey: null, error: null });
    if (this.el) {
      this.seekTo(this.el, this.src.startS, this.src.endS, true);
      this.applyVolume();
      this.startPlay(this.el, false);
      this.notifyTime();
      return;
    }
    if (this.snap.meta) {
      this.play(this.snap.key, this.src, this.snap.meta, 0);
    }
  }
  pause() {
    this.userPaused = true;
    this.el?.pause();
  }
  resume() {
    if (!this.el || !this.src) return;
    this.userPaused = false;
    if (this.el.currentTime >= this.src.endS - 0.25) {
      this.seekTo(this.el, this.src.startS, this.src.endS, true);
      this.emit({ endedKey: null });
    }
    this.applyVolume();
    this.startPlay(this.el, false);
  }
  toggle() {
    if (this.snap.playing) this.pause();
    else this.resume();
  }
  stop() {
    this.playGen++;
    this.pending = null;
    this.clearPendingSeek();
    this.userPaused = true;
    this.el?.pause();
    this.cap?.song()?.pause();
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.src = null;
    this.userPaused = false;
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
    const sync = () => setT(engine.time());
    sync();
    const unsub = engine.subscribeTime(sync);
    if (!snap.playing) return unsub;
    let raf = 0;
    const loop = () => {
      setT(engine.time());
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      unsub();
      cancelAnimationFrame(raf);
    };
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
