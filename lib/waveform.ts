"use client";
// Browser-side waveform peak extraction (zero backend work): fetches the signed audio URL,
// decodes via Web Audio API, computes normalized RMS peaks in [0.08, 1], and caches by trackId:version.
import { hashString, rng } from "@/lib/util";

const peakCache = new Map<string, number[]>();
const inflight = new Map<string, Promise<number[]>>();

const MIN_PEAK = 0.08;
const MAX_PEAK = 1;

/** Deterministic studio-like fallback waveform when audio cannot be decoded in the browser. */
export function fallbackPeaks(cacheKey: string, bars = 160): number[] {
  const count = Math.max(8, Math.floor(bars));
  const next = rng(hashString(cacheKey || "encore"));
  const raw = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const pos = i / Math.max(1, count - 1);
    // Gentle song-like envelope (intro -> body -> outro) modulated by deterministic texture.
    const env = Math.sin(pos * Math.PI) * 0.65 + 0.35;
    const wave = 0.5 + 0.5 * Math.sin(pos * Math.PI * 10 + next() * 1.4);
    const jitter = 0.25 + next() * 0.75;
    raw[i] = env * (0.45 * wave + 0.55 * jitter);
  }
  // Light 3-point smoothing so adjacent bars read naturally.
  const out = new Array<number>(count);
  let maxVal = 0.0001;
  for (let i = 0; i < count; i++) {
    const prev = raw[Math.max(0, i - 1)];
    const cur = raw[i];
    const nxt = raw[Math.min(count - 1, i + 1)];
    const v = prev * 0.2 + cur * 0.6 + nxt * 0.2;
    out[i] = v;
    if (v > maxVal) maxVal = v;
  }
  return out.map((v) => Number((MIN_PEAK + (v / maxVal) * (MAX_PEAK - MIN_PEAK)).toFixed(3)));
}

function computeRmsPeaks(buffer: AudioBuffer, bars: number): number[] {
  const count = Math.max(8, Math.floor(bars));
  const channels = Math.min(2, buffer.numberOfChannels);
  const totalSamples = buffer.length;
  if (channels === 0 || totalSamples === 0) return new Array<number>(count).fill(MIN_PEAK);

  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c++) data.push(buffer.getChannelData(c));

  const rms = new Float32Array(count);
  const bucketSize = totalSamples / count;
  let maxRms = 0;

  for (let i = 0; i < count; i++) {
    const start = Math.floor(i * bucketSize);
    const end = Math.min(totalSamples, Math.max(start + 1, Math.floor((i + 1) * bucketSize)));
    const span = end - start;
    // Stride through huge buckets (>2048 samples) for snappy decoding on 10-minute masters.
    const stride = span > 2048 ? Math.floor(span / 1024) : 1;
    let sumSq = 0;
    let samples = 0;
    for (let s = start; s < end; s += stride) {
      let mixed = 0;
      for (let c = 0; c < channels; c++) mixed += data[c][s];
      mixed /= channels;
      sumSq += mixed * mixed;
      samples++;
    }
    const v = samples > 0 ? Math.sqrt(sumSq / samples) : 0;
    rms[i] = v;
    if (v > maxRms) maxRms = v;
  }

  if (maxRms <= 1e-6) return new Array<number>(count).fill(MIN_PEAK);
  const peaks = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const norm = Math.min(1, rms[i] / maxRms);
    peaks[i] = Number((MIN_PEAK + norm * (MAX_PEAK - MIN_PEAK)).toFixed(3));
  }
  return peaks;
}

export async function decodePeaks(audioUrl: string, cacheKey: string, bars = 160): Promise<number[]> {
  const count = Math.max(8, Math.floor(bars));
  const key = `${cacheKey}:${count}`;
  const cached = peakCache.get(key);
  if (cached) return cached;

  if (typeof window === "undefined" || !audioUrl) {
    return fallbackPeaks(cacheKey, count);
  }

  const running = inflight.get(key);
  if (running) return running;

  const work = (async (): Promise<number[]> => {
    let ctx: AudioContext | null = null;
    try {
      const res = await fetch(audioUrl, { credentials: "same-origin" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arrayBuf = await res.arrayBuffer();
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) throw new Error("no AudioContext");
      ctx = new AudioCtx();
      const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
      const peaks = computeRmsPeaks(decoded, count);
      peakCache.set(key, peaks);
      return peaks;
    } catch {
      const fb = fallbackPeaks(cacheKey, count);
      peakCache.set(key, fb);
      return fb;
    } finally {
      inflight.delete(key);
      if (ctx) {
        try {
          await ctx.close();
        } catch {
          // ignore close errors
        }
      }
    }
  })();

  inflight.set(key, work);
  return work;
}
