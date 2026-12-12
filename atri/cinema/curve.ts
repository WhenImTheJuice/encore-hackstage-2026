// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE FILM'S CLOCKWORK: easing, keyed tracks, envelopes.
 *
 * A film is a function of one number, its time. Everything it shows is read
 * from tracks of keys at that time, so a frame can be computed for ANY t
 * (scrubbing, a skip that resolves forward, a dropped frame) without the film
 * remembering how it got there. The only things with memory are the birds and
 * the score, and both are told the time rather than counting it themselves.
 */

export type Ease = (x: number) => number

export const clamp = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x)
export const lerp = (a: number, b: number, k: number) => a + (b - a) * k
export const mix3 = (a: readonly number[], b: readonly number[], k: number): [number, number, number] =>
  [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)]

export const linear: Ease = x => x
export const smooth: Ease = x => x * x * (3 - 2 * x)
export const smoother: Ease = x => x * x * x * (x * (x * 6 - 15) + 10)
export const inQuad: Ease = x => x * x
export const outQuad: Ease = x => 1 - (1 - x) * (1 - x)
export const inCubic: Ease = x => x * x * x
export const outCubic: Ease = x => 1 - Math.pow(1 - x, 3)
export const inOutCubic: Ease = x => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
export const outExpo: Ease = x => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))
export const inExpo: Ease = x => (x <= 0 ? 0 : Math.pow(2, 10 * x - 10))
export const inOutSine: Ease = x => -(Math.cos(Math.PI * x) - 1) / 2
/** a camera move: slow out, long glide, slow in (a dolly on a real track) */
export const dolly: Ease = x => {
  const k = 2.2
  const a = Math.pow(x, k), b = Math.pow(1 - x, k)
  return a / (a + b)
}

/** 0 before a, 1 after b, eased between */
export const span = (t: number, a: number, b: number, e: Ease = smooth) => e(clamp((t - a) / Math.max(1e-6, b - a)))
/** up over [a, b], held, down over [c, d] */
export const env = (t: number, a: number, b: number, c: number, d: number, e: Ease = smooth) =>
  Math.min(span(t, a, b, e), 1 - span(t, c, d, e))
/** a hit: instant rise at t0, exponential fall at `rate` per second */
export const hit = (t: number, t0: number, rate: number) => (t < t0 ? 0 : Math.exp(-(t - t0) * rate))

/** A keyed track: [time, value, ease into this key]. Values are numbers or tuples. */
export type Key<V> = [number, V, Ease?]

export function track(keys: Key<number>[]): (t: number) => number {
  const K = keys.slice().sort((a, b) => a[0] - b[0])
  return (t: number) => {
    if (t <= K[0][0]) return K[0][1]
    for (let i = 1; i < K.length; i++) {
      const [t1, v1, e] = K[i]
      if (t <= t1) {
        const [t0, v0] = K[i - 1]
        return lerp(v0, v1, (e || smooth)(clamp((t - t0) / Math.max(1e-6, t1 - t0))))
      }
    }
    return K[K.length - 1][1]
  }
}

export function track3(keys: Key<readonly number[]>[]): (t: number) => [number, number, number] {
  const K = keys.slice().sort((a, b) => a[0] - b[0])
  return (t: number) => {
    if (t <= K[0][0]) return [K[0][1][0], K[0][1][1], K[0][1][2]]
    for (let i = 1; i < K.length; i++) {
      const [t1, v1, e] = K[i]
      if (t <= t1) {
        const [t0, v0] = K[i - 1]
        return mix3(v0, v1, (e || smooth)(clamp((t - t0) / Math.max(1e-6, t1 - t0))))
      }
    }
    const l = K[K.length - 1][1]
    return [l[0], l[1], l[2]]
  }
}

/* SMOOTH NOISE for a hand on the camera: a sum of incommensurate sines is
   cheap, deterministic in t (so a scrub shows the same shake) and has no
   periodicity anyone will notice in forty seconds. */
export function wobble(t: number, seed: number): number {
  return (Math.sin(t * 0.91 + seed * 1.7) * 0.5
    + Math.sin(t * 1.73 + seed * 4.1) * 0.3
    + Math.sin(t * 3.11 + seed * 2.3) * 0.2)
}

/** a seeded random number generator (mulberry32), so a film is the same film every time */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** '#rrggbb' -> 0..1 floats */
export function hex3(h: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((h || '').trim())
  const n = m ? parseInt(m[1], 16) : 0xffb07a
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
