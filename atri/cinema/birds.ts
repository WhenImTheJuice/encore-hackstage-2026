// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE BIRDS ON FILM: the atlas they are drawn from and the sprites a frame
 * hands the GPU.
 *
 * A bird is a sprite from an atlas of eight wing beats (a brambling seen from
 * above: a finch's stub of a beak, a forked tail, wings that sweep back as
 * they spread), in two rows: sharp, and out of focus for the ones the lens
 * cannot hold (much nearer or much further than her). Each one is placed by
 * the camera, turned to the way it is flying on the screen, foreshortened
 * when it flies at or away from the lens, lit by her light (from behind, the
 * near side of the flock is a silhouette with a rim, the far side catches the
 * light full on) and hazed by the air between it and the camera.
 */
import { SPRITE_FLOATS, SHAPE, type Engine } from '../cosmetics/gl/engine'
import type { Camera } from './camera'
import type { Murmur } from './murmur'
import { clamp } from './curve'

const FRAMES = 8
const CELL = 96

let atlasCanvas: HTMLCanvasElement | null = null

/** the atlas: 8 wing beats across, sharp above and soft below (white: the sprite tints it) */
export function birdAtlas(): HTMLCanvasElement {
  if (atlasCanvas) return atlasCanvas
  const c = document.createElement('canvas')
  c.width = CELL * FRAMES; c.height = CELL * 2
  const g = c.getContext('2d')!
  const draw = (cx: number, cy: number, phase: number) => {
    const s = CELL * 0.47
    // the down-stroke spreads the wings; at the top of the beat they are raised and seen short from above
    const open = 0.5 + 0.5 * Math.cos(phase)
    const span = 0.24 + 0.76 * open
    const sweep = 0.06 + 0.16 * (1 - open)
    g.save()
    g.translate(cx, cy)
    g.fillStyle = '#fff'
    // the body: a short, round finch's body along +x, the head, a stub of a beak
    g.beginPath(); g.ellipse(0.02 * s, 0, 0.27 * s, 0.085 * s, 0, 0, Math.PI * 2); g.fill()
    g.beginPath(); g.arc(0.24 * s, 0, 0.075 * s, 0, Math.PI * 2); g.fill()
    g.beginPath(); g.moveTo(0.3 * s, -0.03 * s); g.lineTo(0.37 * s, 0); g.lineTo(0.3 * s, 0.03 * s); g.fill()
    // the tail: a short notched fan
    g.beginPath()
    g.moveTo(-0.2 * s, -0.035 * s); g.lineTo(-0.4 * s, -0.09 * s); g.lineTo(-0.34 * s, 0); g.lineTo(-0.4 * s, 0.09 * s); g.lineTo(-0.2 * s, 0.035 * s)
    g.closePath(); g.fill()
    // the wings: broad at the shoulder, tapering to a swept point, the trailing edge scalloped by the primaries
    for (const side of [-1, 1]) {
      const tipY = side * span * s
      const tipX = (-0.04 - sweep) * s
      g.beginPath()
      g.moveTo(0.12 * s, side * 0.05 * s)
      g.bezierCurveTo(0.17 * s, side * 0.32 * span * s, 0.08 * s + tipX * 0.2, tipY * 0.86, tipX, tipY)
      const n = 4
      for (let k = 1; k <= n; k++) {
        const u = k / n
        const bx = tipX + (-0.1 * s - tipX) * u - 0.05 * s * Math.sin(u * Math.PI)
        const by = tipY * (1 - u * 0.9)
        g.quadraticCurveTo(bx + 0.035 * s, by + side * 0.03 * s * (1 - u), bx, by - side * 0.035 * s)
      }
      g.lineTo(-0.08 * s, side * 0.05 * s)
      g.closePath()
      g.fill()
    }
    g.restore()
  }
  for (let row = 0; row < 2; row++) {
    for (let f = 0; f < FRAMES; f++) {
      g.save()
      if (row === 1) g.filter = 'blur(3px)'
      draw(f * CELL + CELL / 2, row * CELL + CELL / 2, (f / FRAMES) * Math.PI * 2)
      g.restore()
    }
  }
  atlasCanvas = c
  return c
}

export interface BirdLight {
  /** the silhouette's ink, her light's colour (and how bright it is at her), the haze colour */
  ink: [number, number, number]
  light: [number, number, number]
  lightI: number
  haze: [number, number, number]
  /** haze per world unit of distance (0 none) */
  hazeK: number
  /** the brambling's orange, shown when a bird banks */
  breast: [number, number, number]
  /** daylight on the birds' backs (0 at night) */
  sky: number
}

export interface BirdOpts {
  /** world wingspan of an average bird */
  span: number
  /** lens: the distance in focus and the aperture (world units; 0 = everything sharp) */
  focus: number
  aperture: number
  /** 0..1 for the whole flock */
  alpha: number
  /** fade a bird out past this distance from her (the ones that have flown away), and over how far */
  far: number
  farFade: number
}

export class BirdSprites {
  back: Float32Array
  front: Float32Array
  nBack = 0
  nFront = 0
  /** how much flock there is near the lens (for the wing sound) and where it is across the screen (-1..1) */
  near = 0
  pan = 0
  constructor(n: number) {
    this.back = new Float32Array(n * SPRITE_FLOATS)
    this.front = new Float32Array(n * SPRITE_FLOATS)
  }

  /**
   * Place every bird for this frame. `split` is the depth (from the camera) of her plane: nearer birds go to
   * the front layer (over her), the rest to the back. split = -Infinity: everything in the back.
   */
  pack(m: Murmur, cam: Camera, dpr: number, L: BirdLight, o: BirdOpts, split: number) {
    const { px, py, pz, vx, vy, vz, bank, flap, size, tone } = m
    const W = cam.W, H = cam.H
    const camLen = Math.hypot(cam.pos[0], cam.pos[1], cam.pos[2]) || 1
    const cnx = cam.pos[0] / camLen, cny = cam.pos[1] / camLen, cnz = cam.pos[2] / camLen
    const r = cam.r, u = cam.u, F = cam.F
    let nb = 0, nf = 0
    let nearSum = 0, panSum = 0
    const B = this.back, Fr = this.front
    const invF = o.focus > 0 ? 1 / o.focus : 0
    for (let i = 0; i < m.n; i++) {
      const x = px[i], y = py[i], z = pz[i]
      const P = cam.project(x, y, z, 0.25)
      if (!P) continue
      const k = P.k
      let span = o.span * size[i] * k
      // off the screen (with room for its size)
      if (P.x < -span || P.x > W + span || P.y < -span || P.y > H + span) continue
      const dHer = Math.hypot(x, y, z)
      let a = o.alpha
      if (dHer > o.far) a *= clamp(1 - (dHer - o.far) / o.farFade)
      if (a <= 0.003) continue
      // the way it flies, on the screen, and how much of its flight is across the lens
      const sxv = (vx[i] * r[0] + vy[i] * r[1] + vz[i] * r[2])
      const syv = (vx[i] * u[0] + vy[i] * u[1] + vz[i] * u[2])
      const vl = Math.hypot(vx[i], vy[i], vz[i]) + 1e-4
      const across = Math.hypot(sxv, syv) / vl
      const ang = Math.atan2(-syv, sxv)
      // the lens: out of focus nearer and further than her
      const blur = o.aperture > 0 ? o.aperture * F * Math.abs(1 / P.z - invF) : 0
      let row = 0
      if (blur > 1.6) { row = 1; const s0 = span; span = span + blur * 1.4; a *= clamp((s0 * s0) / (span * span) * 1.6, 0.16, 1) }
      // a speck smaller than a pixel and a half would shimmer: hold it there and let it fade instead
      if (span < 1.6) { a *= span / 1.6; span = 1.6 }
      // the light comes from her: the birds beyond her show the lit side, the ones between her and the lens
      // are seen against it, dark, with only the rim lit
      const bx = x / (dHer + 1e-3), by = y / (dHer + 1e-3), bz = z / (dHer + 1e-3)
      const side = clamp(-(bx * cnx + by * cny + bz * cnz) * 0.5 + 0.5)
      const reach = L.lightI / (1 + dHer * dHer * 0.06)
      const lit = Math.min(1, reach) * (0.06 + 0.94 * side * side)
      let cr = L.ink[0] + (L.light[0] * 1.25 - L.ink[0]) * lit
      let cg = L.ink[1] + (L.light[1] * 1.25 - L.ink[1]) * lit
      let cb = L.ink[2] + (L.light[2] * 1.25 - L.ink[2]) * lit
      // daylight on their backs (they are birds, not holes in the sky)
      cr += L.sky * 0.025; cg += L.sky * 0.025; cb += L.sky * 0.03
      // a banking brambling shows its breast, but only where there is light to see it by
      const bk = bank[i] * Math.max(lit, L.sky * 0.22) * (0.5 + 0.5 * tone[i])
      cr += (L.breast[0] - cr) * bk * 0.5; cg += (L.breast[1] - cg) * bk * 0.5; cb += (L.breast[2] - cb) * bk * 0.5
      // the air between it and the lens
      if (L.hazeK > 0) {
        const h = 1 - Math.exp(-P.z * L.hazeK)
        cr += (L.haze[0] - cr) * h; cg += (L.haze[1] - cg) * h; cb += (L.haze[2] - cb) * h
        a *= 1 - h * 0.35
      }
      const front = P.z < split
      const D = front ? Fr : B
      const o4 = (front ? nf++ : nb++) * SPRITE_FLOATS
      if (span < 5) {
        // far off a bird is a dash across its line of flight that lengthens and shortens as it beats
        const open = 0.45 + 0.55 * (0.5 + 0.5 * Math.cos(flap[i]))
        D[o4] = P.x * dpr; D[o4 + 1] = P.y * dpr; D[o4 + 2] = Math.max(0.9, span * 0.55 * open) * dpr; D[o4 + 3] = Math.max(0.7, span * 0.2) * dpr
        D[o4 + 4] = ang + Math.PI / 2; D[o4 + 5] = Math.min(1, a * 1.5); D[o4 + 6] = 0; D[o4 + 7] = SHAPE.glow
        D[o4 + 8] = cr; D[o4 + 9] = cg; D[o4 + 10] = cb; D[o4 + 11] = 0
      } else {
        const frame = Math.floor((flap[i] / (Math.PI * 2)) * FRAMES) % FRAMES
        const hw = span * 0.5 * dpr * (0.55 + 0.45 * across)
        const hh = span * 0.5 * dpr
        D[o4] = P.x * dpr; D[o4 + 1] = P.y * dpr; D[o4 + 2] = hw; D[o4 + 3] = hh
        D[o4 + 4] = ang; D[o4 + 5] = a; D[o4 + 6] = 0; D[o4 + 7] = SHAPE.tex
        D[o4 + 8] = cr; D[o4 + 9] = cg; D[o4 + 10] = cb; D[o4 + 11] = frame + row * FRAMES
      }
      // the sound of wings: birds near the lens, by how big they are on the screen and how fast they go
      if (span > 6) { const w = Math.min(4, span / 40) * Math.min(2, vl / 6); nearSum += w; panSum += w * ((P.x / W) * 2 - 1) }
    }
    this.nBack = nb; this.nFront = nf
    this.near = nearSum
    this.pan = nearSum > 0 ? panSum / nearSum : 0
  }

  /** draw one layer's birds (inside a sprite pass) */
  draw(eng: Engine, which: 'back' | 'front', alpha = 1) {
    const n = which === 'back' ? this.nBack : this.nFront
    if (!n) return
    const tex = eng.texture('cine_birds', birdAtlas)
    const D = which === 'back' ? this.back : this.front
    if (alpha < 0.999) for (let i = 0; i < n; i++) D[i * SPRITE_FLOATS + 5] *= alpha
    eng.sprites(tex, D, n, [FRAMES, 2])
    if (alpha < 0.999 && alpha > 0) for (let i = 0; i < n; i++) D[i * SPRITE_FLOATS + 5] /= alpha
  }
}

/* THE AIR: dust and pollen hanging between the camera and her, lit by her
   light. They are what make a dolly read as movement through space (the sky
   is at infinity and never moves as the camera travels). Near the lens they
   are discs of light out of focus. */
export class Motes {
  n: number
  x: Float32Array; y: Float32Array; z: Float32Array
  vx: Float32Array; vy: Float32Array; vz: Float32Array
  seed: Float32Array
  data: Float32Array
  count = 0
  constructor(n: number, rnd: () => number, box: { x: [number, number]; y: [number, number]; z: [number, number] }) {
    this.n = n
    const f = () => new Float32Array(n)
    this.x = f(); this.y = f(); this.z = f(); this.vx = f(); this.vy = f(); this.vz = f(); this.seed = f()
    this.data = new Float32Array(n * SPRITE_FLOATS)
    for (let i = 0; i < n; i++) {
      this.x[i] = box.x[0] + rnd() * (box.x[1] - box.x[0])
      this.y[i] = box.y[0] + rnd() * (box.y[1] - box.y[0])
      this.z[i] = box.z[0] + rnd() * (box.z[1] - box.z[0])
      this.seed[i] = rnd()
    }
  }

  /** the wind, and a shock front passing (radius `shockR` from her, `shockK` strength) */
  step(dt: number, t: number, shockR: number, shockK: number) {
    for (let i = 0; i < this.n; i++) {
      const s = this.seed[i]
      this.vx[i] += (Math.sin(t * 0.3 + s * 40) * 0.08 - this.vx[i] * 0.4) * dt
      this.vy[i] += (Math.cos(t * 0.23 + s * 31) * 0.05 + 0.02 - this.vy[i] * 0.4) * dt
      this.vz[i] += (Math.sin(t * 0.17 + s * 17) * 0.06 - this.vz[i] * 0.4) * dt
      if (shockK > 0) {
        const d = Math.hypot(this.x[i], this.y[i], this.z[i]) + 1e-3
        const w = Math.exp(-Math.pow((d - shockR) / 2.2, 2)) * shockK
        if (w > 0.001) { this.vx[i] += (this.x[i] / d) * w * 22 * dt; this.vy[i] += (this.y[i] / d) * w * 22 * dt; this.vz[i] += (this.z[i] / d) * w * 22 * dt }
      }
      this.x[i] += this.vx[i] * dt; this.y[i] += this.vy[i] * dt; this.z[i] += this.vz[i] * dt
    }
  }

  pack(cam: Camera, dpr: number, light: [number, number, number], lightI: number, glow: number, focus: number, aperture: number, alpha: number) {
    let n = 0
    const D = this.data, W = cam.W, H = cam.H
    const invF = focus > 0 ? 1 / focus : 0
    for (let i = 0; i < this.n; i++) {
      const P = cam.project(this.x[i], this.y[i], this.z[i], 0.3)
      if (!P || P.x < -80 || P.x > W + 80 || P.y < -80 || P.y > H + 80) continue
      const dHer = Math.hypot(this.x[i], this.y[i], this.z[i])
      const lit = lightI / (1 + dHer * dHer * 0.02) + glow
      const twinkle = 0.65 + 0.35 * Math.sin(this.seed[i] * 90 + P.z * 0.3)
      let a = clamp(lit * twinkle) * alpha
      if (a < 0.004) continue
      const blur = aperture * cam.F * Math.abs(1 / P.z - invF)
      const sz = Math.max(1.2, 0.05 * P.k + blur * 1.1)
      a *= clamp(2.5 / sz, 0.05, 1)
      const o = n++ * SPRITE_FLOATS
      D[o] = P.x * dpr; D[o + 1] = P.y * dpr; D[o + 2] = sz * dpr; D[o + 3] = sz * dpr
      D[o + 4] = 0; D[o + 5] = a; D[o + 6] = 1; D[o + 7] = blur > 3 ? SHAPE.bokeh : SHAPE.glow
      D[o + 8] = light[0]; D[o + 9] = light[1]; D[o + 10] = light[2]; D[o + 11] = 0
    }
    this.count = n
  }
}
