// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * Drawing core shared by every cosmetic painter: colour parsing and mixing,
 * seeded randomness, smooth noise, offscreen canvases and a small LRU for
 * pre-rendered sprites. No React here; the arcade games may import it.
 *
 * Painters receive a `Paint` context in CSS pixels. `dpr` is the backing
 * scale already applied to ctx, so a painter that calls setTransform must
 * multiply by it (see `setXf`).
 */
import type { Music } from '../music'

export type RGBA = [number, number, number, number]

export interface Paint {
  ctx: CanvasRenderingContext2D
  /** box size in css px */
  w: number
  h: number
  /** seconds (shared clock) */
  t: number
  /** backing pixels per css px (the transform ctx already carries) */
  dpr: number
  /** 0..1 beat pulse (1 on the beat, decays) */
  beat: number
  /** 0..1 musical energy */
  energy: number
  /** seed for per-instance variation */
  seed: number
  /** richer drive (a Theater show fills these; everything else may leave them out) */
  bass?: number; mid?: number; high?: number; drop?: number; build?: number
  /** how loud the picture gets with the music: ~0.35 a background, 1 a show */
  react?: number
  /** a clock that runs faster with the music (integrated, so it never jumps) */
  flow?: number
  /** her centre in box fractions (bursts and shockwaves start there) */
  focus?: [number, number]
  /** a section's hue shift, degrees */
  hue?: number
  /** everything the sphere hears (cosmetics/music.ts); absent = no music */
  m?: Music
}

export const TAU = Math.PI * 2

export const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const fract = (v: number) => v - Math.floor(v)
export const smooth = (t: number) => t * t * (3 - 2 * t)
export const smoothstep = (a: number, b: number, v: number) => smooth(clamp((v - a) / (b - a)))
export const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
export const mod = (v: number, m: number) => ((v % m) + m) % m

// ---------------------------------------------------------------------------
// colour
// ---------------------------------------------------------------------------

const colorCache = new Map<string, RGBA>()

/** Parse #rgb, #rgba, #rrggbb, #rrggbbaa (anything else -> fallback). */
export function parse(c: unknown, fallback: RGBA = [255, 255, 255, 1]): RGBA {
  if (typeof c !== 'string') return fallback
  const hit = colorCache.get(c)
  if (hit) return hit
  let s = c.trim()
  if (s[0] !== '#') {
    // rgb()/rgba() strings: what shade()/mix() return, so painters can chain
    // them (rgba(shade(x, -0.3))) instead of silently falling back to white
    const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(s)
    if (!m) return fallback
    const r: RGBA = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]]
    if (colorCache.size > 4000) colorCache.clear()
    colorCache.set(c, r)
    return r
  }
  s = s.slice(1)
  if (!/^[0-9a-fA-F]+$/.test(s)) return fallback
  let r: RGBA
  if (s.length === 3 || s.length === 4) {
    const v = s.split('').map(ch => parseInt(ch + ch, 16))
    r = [v[0], v[1], v[2], s.length === 4 ? v[3] / 255 : 1]
  } else if (s.length === 6 || s.length === 8) {
    r = [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16),
      s.length === 8 ? parseInt(s.slice(6, 8), 16) / 255 : 1]
  } else return fallback
  if (colorCache.size > 4000) colorCache.clear()
  colorCache.set(c, r)
  return r
}

export const css = (c: RGBA, a = 1) =>
  `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${+(c[3] * a).toFixed(4)})`

/** A colour string with its alpha multiplied by `a`. */
export const rgba = (c: unknown, a = 1) => css(parse(c), a)

export function mixRGBA(a: RGBA, b: RGBA, t: number): RGBA {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t)]
}
export const mix = (a: unknown, b: unknown, t: number, alpha = 1) => css(mixRGBA(parse(a), parse(b), t), alpha)

/** Lighten (amt > 0, toward white) or darken (amt < 0, toward black). */
export function shadeRGBA(c: RGBA, amt: number): RGBA {
  const to = amt >= 0 ? 255 : 0
  const k = Math.abs(amt)
  return [lerp(c[0], to, k), lerp(c[1], to, k), lerp(c[2], to, k), c[3]]
}
export const shade = (c: unknown, amt: number, alpha = 1) => css(shadeRGBA(parse(c), amt), alpha)

/** Sample an evenly spaced list of colours at t in 0..1. */
export function ramp(colors: unknown[], t: number): RGBA {
  const list = Array.isArray(colors) && colors.length ? colors : ['#ffffff']
  if (list.length === 1) return parse(list[0])
  const x = clamp(t) * (list.length - 1)
  const i = Math.min(list.length - 2, Math.floor(x))
  return mixRGBA(parse(list[i]), parse(list[i + 1]), x - i)
}

export function luminance(c: RGBA) {
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255
}

/** Rotate a colour's hue by `deg` (used for section colour shifts). */
export function hueShift(c: RGBA, deg: number): RGBA {
  if (!deg) return c
  const a = (deg * Math.PI) / 180
  const cos = Math.cos(a), sin = Math.sin(a)
  const [r, g, b] = c
  const m = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ]
  return [
    clamp(m[0] * r + m[1] * g + m[2] * b, 0, 255),
    clamp(m[3] * r + m[4] * g + m[5] * b, 0, 255),
    clamp(m[6] * r + m[7] * g + m[8] * b, 0, 255),
    c[3],
  ]
}

/** Evenly spaced colour stops on a canvas gradient. */
export function addStops(g: CanvasGradient, colors: unknown[], alpha = 1) {
  const list = Array.isArray(colors) && colors.length ? colors : ['#ffffff']
  if (list.length === 1) { g.addColorStop(0, rgba(list[0], alpha)); g.addColorStop(1, rgba(list[0], alpha)); return g }
  list.forEach((c, i) => g.addColorStop(i / (list.length - 1), rgba(c, alpha)))
  return g
}

// ---------------------------------------------------------------------------
// randomness and noise
// ---------------------------------------------------------------------------

export function hashStr(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) }
  return h >>> 0
}

/** mulberry32: small, fast, good enough for layout. */
export function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Integer hash to 0..1 (stateless per-index randomness). */
export function h1(n: number) {
  let x = Math.imul((n | 0) ^ 0x9e3779b9, 0x85ebca6b)
  x ^= x >>> 13
  x = Math.imul(x, 0xc2b2ae35)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}

// 3D simplex noise (Gustavson), returns about -1..1.
const GRAD3 = new Float32Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1])
const PERM = new Uint8Array(512)
{
  const r = rng(1337)
  const p = Array.from({ length: 256 }, (_, i) => i)
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [p[i], p[j]] = [p[j], p[i]] }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255]
}
const F3 = 1 / 3, G3 = 1 / 6

export function noise3(x: number, y: number, z: number): number {
  const s = (x + y + z) * F3
  const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s)
  const t = (i + j + k) * G3
  const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t)
  let i1, j1, k1, i2, j2, k2
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0 }
    else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1 }
    else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1 }
  } else {
    if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1 }
    else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1 }
    else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0 }
  }
  const x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3
  const x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3
  const x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3
  const ii = i & 255, jj = j & 255, kk = k & 255
  let n = 0
  let t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0
  if (t0 > 0) { const g = (PERM[ii + PERM[jj + PERM[kk]]] % 12) * 3; t0 *= t0; n += t0 * t0 * (GRAD3[g] * x0 + GRAD3[g + 1] * y0 + GRAD3[g + 2] * z0) }
  let t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1
  if (t1 > 0) { const g = (PERM[ii + i1 + PERM[jj + j1 + PERM[kk + k1]]] % 12) * 3; t1 *= t1; n += t1 * t1 * (GRAD3[g] * x1 + GRAD3[g + 1] * y1 + GRAD3[g + 2] * z1) }
  let t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2
  if (t2 > 0) { const g = (PERM[ii + i2 + PERM[jj + j2 + PERM[kk + k2]]] % 12) * 3; t2 *= t2; n += t2 * t2 * (GRAD3[g] * x2 + GRAD3[g + 1] * y2 + GRAD3[g + 2] * z2) }
  let t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3
  if (t3 > 0) { const g = (PERM[ii + 1 + PERM[jj + 1 + PERM[kk + 1]]] % 12) * 3; t3 *= t3; n += t3 * t3 * (GRAD3[g] * x3 + GRAD3[g + 1] * y3 + GRAD3[g + 2] * z3) }
  return 32 * n
}

export const noise2 = (x: number, y: number) => noise3(x, y, 0.5)

export function fbm3(x: number, y: number, z: number, oct = 4) {
  let a = 0.5, f = 1, s = 0, n = 0
  for (let i = 0; i < oct; i++) { s += a * noise3(x * f, y * f, z * f); n += a; a *= 0.5; f *= 2.03 }
  return s / n
}

/** Smooth 1D noise (for ridges, flicker). */
export function noise1(x: number, seed = 0) {
  const i = Math.floor(x), f = x - i
  const a = h1(i + seed * 7919), b = h1(i + 1 + seed * 7919)
  return lerp(a, b, smooth(f)) * 2 - 1
}

// ---------------------------------------------------------------------------
// canvases and caches
// ---------------------------------------------------------------------------

export type AnyCanvas = HTMLCanvasElement | OffscreenCanvas
export type AnyCtx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.ceil(w))
  c.height = Math.max(1, Math.ceil(h))
  return c
}

/** A tiny LRU for pre-rendered sprites and textures. */
export class Lru<V> {
  private m = new Map<string, V>()
  constructor(private cap = 200) {}
  get(k: string): V | undefined {
    const v = this.m.get(k)
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v) }
    return v
  }
  set(k: string, v: V) {
    this.m.set(k, v)
    if (this.m.size > this.cap) this.m.delete(this.m.keys().next().value as string)
  }
  use(k: string, make: () => V): V {
    let v = this.get(k)
    if (v === undefined) { v = make(); this.set(k, v) }
    return v
  }
}

export const sprites = new Lru<HTMLCanvasElement>(420)

/**
 * A soft radial glow sprite: `core` fraction is solid, then it fades.
 * Drawn at 64 px; scale with drawImage.
 */
export function glowSprite(color: unknown, core = 0.15): HTMLCanvasElement {
  const key = `glow|${color}|${core}`
  return sprites.use(key, () => {
    const c = makeCanvas(64, 64)
    const g = c.getContext('2d')!
    const col = parse(color)
    const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32)
    rg.addColorStop(0, css(col, 1))
    rg.addColorStop(core, css(col, 0.85))
    rg.addColorStop(0.45, css(col, 0.28))
    rg.addColorStop(0.75, css(col, 0.07))
    rg.addColorStop(1, css(col, 0))
    g.fillStyle = rg
    g.fillRect(0, 0, 64, 64)
    return c
  })
}

/** Draw a glow sprite centred at (x, y) with radius r. */
export function glow(ctx: CanvasRenderingContext2D, color: unknown, x: number, y: number, r: number, a = 1, core = 0.15) {
  if (r <= 0 || a <= 0) return
  const s = glowSprite(color, core)
  const pa = ctx.globalAlpha
  ctx.globalAlpha = pa * a
  ctx.drawImage(s, x - r, y - r, r * 2, r * 2)
  ctx.globalAlpha = pa
}

/** setTransform in CSS px on a ctx whose base scale is dpr. */
export function setXf(p: Paint, a: number, b: number, c: number, d: number, e: number, f: number) {
  const k = p.dpr
  p.ctx.setTransform(a * k, b * k, c * k, d * k, e * k, f * k)
}
export function resetXf(p: Paint) {
  p.ctx.setTransform(p.dpr, 0, 0, p.dpr, 0, 0)
}

/** Canvas composite op for a Blend name. */
export function blendOp(b: string | undefined): GlobalCompositeOperation {
  switch (b) {
    case 'screen': return 'screen'
    case 'lighter': return 'lighter'
    case 'multiply': return 'multiply'
    case 'overlay': return 'overlay'
    case 'soft-light': return 'soft-light'
    default: return 'source-over'
  }
}

/** A 4-point sparkle path centred at 0,0 with radius r (thin waist). */
/** the CSS font stack for a design's font key (nameplates, titles, text layers) */
export function fontFor(k: string | undefined): string {
  switch (k) {
    case 'display': return "'Archivo Variable', 'Geist Variable', system-ui, sans-serif"
    case 'serif': return "'Newsreader Variable', Georgia, serif"
    case 'mono': return "'IBM Plex Mono', ui-monospace, monospace"
    case 'pixel': return "'Pixelify Sans', 'Silkscreen', monospace"
    case 'arcade': return "'Silkscreen', 'Pixelify Sans', monospace"
    default: return "'Geist Variable', system-ui, sans-serif"
  }
}

export function sparklePath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, waist = 0.18) {
  const k = r * waist
  ctx.moveTo(x, y - r)
  ctx.quadraticCurveTo(x + k, y - k, x + r, y)
  ctx.quadraticCurveTo(x + k, y + k, x, y + r)
  ctx.quadraticCurveTo(x - k, y + k, x - r, y)
  ctx.quadraticCurveTo(x - k, y - k, x, y - r)
  ctx.closePath()
}

/** 5-point star path. */
export function starPath(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, inner = 0.45, rot = -Math.PI / 2) {
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 ? r * inner : r
    const a = rot + (i * Math.PI) / 5
    const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py)
  }
  ctx.closePath()
}

/** Heart path, (x, y) centre, s = half width. */
export function heartPath(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  ctx.moveTo(x, y + s * 0.95)
  ctx.bezierCurveTo(x - s * 1.25, y + s * 0.1, x - s * 1.05, y - s * 1.0, x, y - s * 0.42)
  ctx.bezierCurveTo(x + s * 1.05, y - s * 1.0, x + s * 1.25, y + s * 0.1, x, y + s * 0.95)
  ctx.closePath()
}

/** Sakura petal: a teardrop with a notch at the wide end, pointing up. */
export function petalPath(ctx: CanvasRenderingContext2D, x: number, y: number, s: number) {
  ctx.moveTo(x, y + s)
  ctx.bezierCurveTo(x - s * 0.95, y + s * 0.35, x - s * 0.72, y - s * 0.78, x - s * 0.2, y - s * 0.92)
  ctx.lineTo(x, y - s * 0.62)
  ctx.lineTo(x + s * 0.2, y - s * 0.92)
  ctx.bezierCurveTo(x + s * 0.72, y - s * 0.78, x + s * 0.95, y + s * 0.35, x, y + s)
  ctx.closePath()
}

/** Rounded rect path. */
export function rrect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/** Synthetic beat for previews: 0..1 pulse at `bpm`, decaying. */
export function previewBeat(t: number, bpm = 118) {
  const ph = fract((t * bpm) / 60)
  return Math.exp(-ph * 5.5)
}

/** Synthetic energy for previews: a slow build and drop cycle (16 s). */
export function previewEnergy(t: number) {
  const ph = fract(t / 16)
  return ph < 0.5 ? 0.35 + ph * 0.7 : ph < 0.53 ? 1 : 0.95 - (ph - 0.53) * 1.2
}
