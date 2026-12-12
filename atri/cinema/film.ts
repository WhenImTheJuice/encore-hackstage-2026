// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE FILMS. One director for three cuts of the same story:
 *
 *   awakening  (about 40 s) the app opening after a while away. The sky of the
 *              hour. A murmuration of bramblings wheels across it. A light
 *              comes on where she will be; the flock is drawn to it, circles
 *              it, and closes round it into a shell of birds with the light
 *              breaking through the gaps. The shell tightens with a quickening
 *              heartbeat, everything holds its breath -- and she ignites: the
 *              shell bursts, the flock rushes past the lens, and the camera,
 *              which has been travelling towards her the whole film, arrives
 *              at her: her own place on Home, at her own size. The sky becomes
 *              the app.
 *   first      the same film the first time you meet her, ending on her name
 *   return     (about 8 s) an opening on a day you have already seen the
 *              film: close in, the shell already round her light, the
 *              ignition, the burst, home
 *   moment     (about 15 s) a turn in your story with her (moments.py): the
 *              app steps back, the sky of the hour opens round her where she
 *              is, a flock comes down out of it and closes into a ring of
 *              light round her while the words of the moment are said, then
 *              lifts away; she never leaves her place
 *
 * Everything is a function of the film's time t (see ./curve): the camera,
 * the light, the sky's exposure, the letterbox. The flock and the dust are the
 * only things with memory; they are stepped with the film's own time (slowed
 * right down in the held breath before the ignition).
 */
import type { Engine, Item } from '../cosmetics/gl/engine'
import { SPRITE_FLOATS, SHAPE } from '../cosmetics/gl/engine'
import { Camera, type Shot } from './camera'
import { Murmur, type MurmurCtl } from './murmur'
import { BirdSprites, Motes, type BirdLight } from './birds'
import { CINE_PASSES } from './passes'
import { skyAt, dirOf, type SkyLook } from './sky'
import { heartbeats, type Score } from './score'
import { clamp, dolly, env, hit, inCubic, lerp, linear, mix3, outCubic, outExpo, rng, smooth, span, track, track3, wobble, inOutSine } from './curve'

export type FilmKind = 'awakening' | 'first' | 'return' | 'moment'

export interface FilmCtx {
  W: number; H: number
  /** her place on Home (centre, radius), CSS px of the viewport */
  home: { x: number; y: number; r: number }
  her: { a: number[]; b: number[] }
  /** the app's own ground (the film dissolves into it) */
  ground: number[]
  hour: number
  /** what she is doing right now (the flock's weather), if known */
  mood: string
  appName: string
}

export interface HerPlace { x: number; y: number; s: number; o: number }

/** the times of a cut */
interface Cut {
  end: number
  ignite: number
  hold: number
  squeeze: number
  formed: number
  form: number
  orbit: number
  spark: number
  open: number
  lit: number
  handover: [number, number]
  dissolve: [number, number]
  bars: [number, number]
  reveal: number
  title: [number, number] | null
  caption: [number, number] | null
  /** where the camera starts (distance) and the flock's first state */
  startDist: number
  preformed: boolean
}

const CUTS: Record<FilmKind, Cut> = {
  awakening: {
    end: 40.6, ignite: 28.0, hold: 27.5, squeeze: 25.4, formed: 22.4, form: 18.4, orbit: 14.8, spark: 11.2,
    open: 0.9, lit: 5.4, handover: [32.6, 37.2], dissolve: [34.0, 37.3], bars: [35.2, 37.6], reveal: 37.3,
    title: null, caption: [5.8, 11.6], startDist: 35, preformed: false,
  },
  first: {
    end: 42.4, ignite: 28.0, hold: 27.5, squeeze: 25.4, formed: 22.4, form: 18.4, orbit: 14.8, spark: 11.2,
    open: 0.9, lit: 5.4, handover: [34.4, 39.0], dissolve: [35.8, 39.1], bars: [37.0, 39.4], reveal: 39.1,
    title: [31.2, 36.6], caption: [5.8, 11.6], startDist: 35, preformed: false,
  },
  return: {
    end: 7.8, ignite: 2.75, hold: 2.5, squeeze: 1.25, formed: 0, form: 0, orbit: 0, spark: 0,
    open: 0.05, lit: 1.0, handover: [3.7, 6.2], dissolve: [4.7, 6.3], bars: [5.0, 6.5], reveal: 6.3,
    title: null, caption: null, startDist: 15, preformed: true,
  },  moment: {
    end: 14.8, ignite: 1e9, hold: 1e9, squeeze: 1e9, formed: 6.6, form: 4.4, orbit: 2.0, spark: 0,
    open: 0, lit: 0, handover: [10.6, 13.4], dissolve: [11.8, 13.5], bars: [12.2, 13.7], reveal: 13.6,
    title: [5.0, 11.2], caption: null, startDist: 0, preformed: false,
  },
}

const BREAST: [number, number, number] = [1, 0.62, 0.36]

function birdCount(W: number, H: number) {
  return Math.round(Math.max(1500, Math.min(3400, (W * H) / 620)))
}

export class Film {
  kind: FilmKind
  cut: Cut
  ctx: FilmCtx
  cam = new Camera()
  sky: SkyLook
  murmur: Murmur
  birds: BirdSprites
  motes: Motes
  /** focal length from the short side, so a phone held upright still frames the shell */
  F = 1
  dEnd = 5
  beats: number[]
  /** set when the shell has been thrown (the director does it once, at the ignition) */
  burst = false
  simT = 0
  /** the film time of the frame last computed */
  t = 0
  private camTracks: { dist: (t: number) => number; yaw: (t: number) => number; pitch: (t: number) => number; ty: (t: number) => number; roll: (t: number) => number; shake: (t: number) => number }
  private rays: (t: number) => number
  private coreI: (t: number) => number
  private coreR: (t: number) => number
  private moodSpeed = 1
  private coreBuf = new Float32Array(SPRITE_FLOATS * 5)
  private flareBuf = new Float32Array(SPRITE_FLOATS * 12)
  /** what this frame shows (filled by frame()) */
  out = {
    her: { x: 0, y: 0, s: 0.01, o: 0 } as HerPlace,
    exposure: 0, toGround: 0, bars: 1, birdsA: 1, coreI: 0, coreR: 0, rays: 0, flash: 0,
    shockR: 0, shockK: 0, streak: 0, ghosts: 0, grain: 0.04, split: -Infinity, front: false,
    wings: 0, pan: 0, caption: 0, title: 0, ignited: false, cover: 1,
  }

  constructor(kind: FilmKind, ctx: FilmCtx) {
    this.kind = kind
    this.cut = CUTS[kind]
    this.ctx = ctx
    this.sky = skyAt(ctx.hour)
    const c = this.cut
    this.setMood(ctx.mood)
    const n = birdCount(ctx.W, ctx.H) * (kind === 'return' ? 0.8 : 1)
    this.murmur = kind === 'moment'
      ? new Murmur(Math.round(n * 0.6), 13, [0, 17, -10], [12, 3, 8])
      : new Murmur(Math.round(n), 11, [-24, 7, -8], [9, 3.5, 7])
    this.birds = new BirdSprites(this.murmur.n)
    this.motes = new Motes(kind === 'return' ? 160 : 280, rng(5), { x: [-18, 18], y: [-7, 11], z: [-14, kind === 'return' ? 14 : 46] })
    this.size(ctx.W, ctx.H, ctx.home)
    this.beats = kind === 'return' ? [0.62, 0.89, 1.5, 1.74, 2.2, 2.4] : kind === 'moment' ? [] : heartbeats(18.9, c.hold - 0.1)
    // the camera: a long push towards her, orbiting a little, from below the flock up into its middle
    if (kind === 'return') {
      this.camTracks = {
        dist: (t) => t < c.ignite ? track([[0, 15], [c.hold, 12.2, dolly]])(t) : this.pushIn(t),
        yaw: track([[0, 0.28], [c.ignite, 0.06], [c.handover[1], -0.06]]),
        pitch: track([[0, -0.2], [c.ignite, -0.15], [c.handover[0], -0.1], [c.handover[1], 0]]),
        ty: track([[0, 0.4], [c.ignite, 0]]),
        roll: track([[0, 0.02], [c.ignite, -0.01], [c.handover[1], 0]]),
        shake: track([[0, 0.002], [c.hold - 0.3, 0.006], [c.ignite, 0.006], [c.ignite + 0.05, 0.02, linear], [c.ignite + 1.4, 0.003], [c.handover[1], 0]]),
      }
    } else if (kind === 'moment') {
      const kd = track([[0, 1], [3.6, 2.5, dolly], [10.6, 2.75, linear], [13.4, 1, dolly]])
      this.camTracks = {
        dist: (t) => this.dEnd * kd(t),
        yaw: track([[0, 0], [10.6, 0.26], [13.4, 0.3]]),
        pitch: track([[0, 0], [3.6, -0.13], [10.6, -0.15], [13.4, 0]]),
        ty: () => 0,
        roll: track([[0, 0], [3.6, 0.012], [10.6, -0.01], [13.4, 0]]),
        shake: track([[0, 0], [2, 0.0012], [11, 0.0012], [13.4, 0]]),
      }
    } else {
      this.camTracks = {
        dist: (t) => t < c.ignite ? track([[0, c.startDist], [c.spark, 30, dolly], [c.form, 25, dolly], [c.squeeze, 17.5, dolly], [c.hold, 14.4, inCubic]])(t) : this.pushIn(t),
        yaw: track([[0, 0.3], [c.spark, 0.18], [c.form, 0.05], [c.squeeze, -0.18], [c.ignite, -0.25], [c.handover[1], -0.34]]),
        pitch: track([[0, -0.3], [c.spark, -0.26], [c.form, -0.2], [c.ignite, -0.16], [c.handover[0], -0.12], [c.handover[1], 0]]),
        ty: track([[0, 7.0], [c.spark, 5.2], [c.form, 1.2], [c.formed + 1.6, 0]]),
        roll: track([[0, 0.035], [c.form, -0.02], [c.ignite, 0.012], [c.handover[1], 0]]),
        shake: track([[0, 0.0016], [c.squeeze, 0.0022], [c.hold, 0.007], [c.ignite, 0.007], [c.ignite + 0.05, 0.024, linear], [c.ignite + 1.6, 0.004], [c.handover[1], 0]]),
      }
    }
    const I = c.ignite
    this.coreI = kind === 'moment'
      ? track([[0, 0], [3, 0.55], [c.formed, 0.95], [10.4, 1.1], [12.6, 0.15], [13.6, 0]])
      : kind === 'return'
      ? track([[0, 0.9], [c.squeeze, 1.3], [c.hold, 1.8], [I, 2.2], [I + 0.18, 0.8, outCubic], [I + 1.0, 0.12], [I + 2.0, 0]])
      : track([[c.spark, 0], [c.spark + 1.1, 0.32], [c.form, 0.58], [c.formed, 0.95], [c.squeeze, 1.15], [c.hold, 1.75], [I, 2.2], [I + 0.18, 0.8, outCubic], [I + 1.0, 0.12], [I + 2.0, 0]])
    this.coreR = kind === 'moment' ? () => 1.3 : kind === 'return'
      ? track([[0, 0.5], [c.hold, 0.95], [I, 1.05]])
      : track([[c.spark, 0.05], [c.form, 0.32], [c.squeeze, 0.66], [c.hold, 1.0], [I, 1.05]])
    this.rays = kind === 'moment'
      ? track([[1.6, 0], [c.form, 0.9], [c.formed, 1.4], [10.4, 1.6], [12.6, 0.3], [13.6, 0]])
      : kind === 'return'
      ? track([[0, 0.9], [c.hold, 2.2], [I, 2.6], [I + 1.5, 0.5], [I + 3.5, 0]])
      : track([[c.spark, 0], [c.orbit, 0.6], [c.form, 1.1], [c.formed, 1.7], [c.hold, 2.4], [I, 2.6], [I + 1.5, 0.5], [I + 3.5, 0]])
    // the flock's first state
    if (c.preformed) {
      const m = this.murmur
      for (let i = 0; i < m.n; i++) {
        const r = 3.0 + (Math.random() - 0.5) * 0.3
        m.px[i] = m.sx[i] * r; m.py[i] = m.sy[i] * r; m.pz[i] = m.sz[i] * r
        m.vx[i] = -m.pz[i] * 0.8; m.vy[i] = 0; m.vz[i] = m.px[i] * 0.8
      }
    }
  }

  /** what she is doing changes the weather the flock flies in */
  setMood(m: string) {
    this.ctx.mood = m
    this.moodSpeed = m === 'sleeping' ? 0.74 : m === 'talking' ? 1.15 : m === 'browsing' ? 1.08 : m === 'thinking' ? 0.92 : 1
  }

  /** after the ignition: the camera keeps coming, from where it was to her own size on Home */
  private pushIn(t: number) {
    const c = this.cut
    const from = this.kind === 'return' ? 12.2 : 14.4
    const k = dolly(clamp((t - c.ignite) / (c.handover[1] - c.ignite)))
    // the recoil: the blast pushes the camera back a little before it comes on
    const recoil = 1.8 * outExpo(clamp((t - c.ignite) / 0.2)) * (1 - smooth(clamp((t - c.ignite - 0.2) / 1.3)))
    return lerp(from, this.dEnd, k) + recoil
  }

  size(W: number, H: number, home: { x: number; y: number; r: number }) {
    this.ctx.W = W; this.ctx.H = H; this.ctx.home = home
    this.cam.size(W, H)
    // fov 40 degrees on the short side
    this.F = (Math.min(W, H) / 2) / Math.tan((40 * Math.PI) / 360)
    this.dEnd = this.F / Math.max(40, home.r)
  }

  /** prepare the flock (a murmuration already in flight when the film opens); `budgetMs` per call */
  preroll(budgetMs: number): boolean {
    // (a moment's flock comes down out of the sky after the film starts; a preformed shell needs no flight)
    if (this.cut.preformed || this.kind === 'moment') return true
    const t0 = performance.now()
    const target = 9
    while (this.simT < target) {
      this.murmur.step(1 / 30, this.ctl(-target + this.simT))
      this.simT += 1 / 30
      if (performance.now() - t0 > budgetMs) return false
    }
    return true
  }

  /** what the flock is told at film time t */
  private ctl(t: number): MurmurCtl {
    const c = this.cut
    const sp = this.moodSpeed
    if (this.kind === 'return') {
      return { goal: this.burst ? [0, 30, -90] : [0, 0, 0], pull: this.burst ? 0.6 : 0, spread: 18, orbit: 0, orbitR: 4, form: this.burst ? 0 : 1,
        shellR: lerp(3.0, 2.25, inCubic(clamp((t - c.squeeze) / (c.hold - c.squeeze)))), spin: this.spinAcc(t, lerp(0.7, 1.6, clamp(t / c.hold))), spinRate: lerp(0.7, 1.6, clamp(t / c.hold)), speed: sp, sheet: 0 }
    }
    if (this.kind === 'moment') {
      if (this.burst) return { goal: [0, 42, -26], pull: 0.8, spread: 14, orbit: 0, orbitR: 4, form: 0, shellR: 2.6, spin: 0, speed: sp * 1.3, sheet: 0.2 }
      const spinRate = 0.55
      return {
        goal: [0, 1.5, 0], pull: 2, spread: 3, orbit: span(t, c.orbit, c.form, smooth) * (1 - 0.7 * span(t, c.form, c.formed)),
        orbitR: lerp(6, 3.6, span(t, c.orbit, c.form)), form: span(t, c.form, c.formed, inOutSine),
        shellR: 2.6, spin: this.spinAcc(t, spinRate), spinRate, speed: sp, sheet: 0,
        seek: 1 - span(t, 1.2, c.orbit + 0.8),
      }
    }
    if (this.burst) {
      return { goal: [0, 34, -96], pull: 0.7, spread: 16, orbit: 0, orbitR: 4, form: 0, shellR: 3, spin: 0, speed: sp * 1.4, sheet: 0.3 }
    }
    // the murmuration over the field, wheeling in front of her
    // the first act's flight: in from the left, across the frame, then curling back over the middle just as
    // her light comes on (plus a slow wander, so it is never on rails)
    const path = this.flight(t)
    const wander: [number, number, number] = [path[0] + Math.sin(t * 0.9) * 1.2, path[1] + Math.sin(t * 0.7 + 1) * 0.8, path[2] + Math.cos(t * 0.5) * 1.5]
    // her light comes on and they turn to it: drawn in before the vortex takes them
    const toHer = span(t, c.spark - 0.8, c.orbit + 0.6, smooth)
    const goal: [number, number, number] = [lerp(wander[0], 0, toHer), lerp(wander[1], 2.2, toHer), lerp(wander[2], 0, toHer)]
    const orbit = span(t, c.orbit, c.form + 1.2, smooth) * (1 - 0.65 * span(t, c.form, c.formed, smooth))
    const form = span(t, c.form, c.formed, inOutSine)
    // the shell: settles, breathes with the heartbeat, then is squeezed
    let shellR = lerp(3.7, 3.25, span(t, c.form, c.formed))
    let beat = 0
    for (const b of this.beats) beat += hit(t, b, 7)
    shellR += beat * 0.05
    shellR = lerp(shellR, 2.28, inCubic(clamp((t - c.squeeze) / (c.hold - c.squeeze))))
    // the shell turns ever faster as it tightens; in the held breath it all but stops
    const spinRate = lerp(0.45, 1.5, span(t, c.formed, c.hold, inCubic))
    // (the shell's clock slows with everything else in the held breath)
    const spin = this.spinAcc(t, spinRate * this.timeScale(t))
    return {
      goal, pull: (1 + 1.6 * toHer) * (1 - 0.8 * span(t, c.orbit, c.form)), spread: lerp(9, 3, toHer), orbit, orbitR: lerp(8.5, 4.6, span(t, c.orbit, c.form)),
      form, shellR, spin, spinRate, speed: sp * lerp(1, 1.12, span(t, c.orbit, c.form)), sheet: 1 - span(t, c.orbit, c.form),
      // the light comes on and the whole flock wheels round to it, then the vortex takes them
      seek: env(t, c.spark + 0.25, c.spark + 1.4, c.orbit + 0.4, c.orbit + 1.6),
    }
  }
  private flight = track3([[-9, [-26, 7, -8]], [0, [-15, 8, -5]], [4, [-4, 10.5, -2]], [7.5, [9, 7.5, 0]], [10.5, [3, 9.5, 2]], [13, [0, 6, 0]]])
  private spinT = 0; private spinV = 0
  private spinAcc(t: number, rate: number) {
    const dt = t - this.spinT
    if (dt > 0 && dt < 0.5) this.spinV += rate * dt
    this.spinT = t
    return this.spinV
  }

  /** the simulation's clock runs slow in the held breath, as if time had stopped to look */
  private timeScale(t: number) {
    const c = this.cut
    if (t < c.hold || t >= c.ignite) return 1
    return lerp(1, 0.1, smooth(clamp((t - c.hold) / 0.18)))
  }

  /** the camera at film time t */
  private shot(t: number): Shot {
    const c = this.cut, T = this.camTracks, W = this.ctx.W, H = this.ctx.H
    const sh = T.shake(t)
    let k = smooth(clamp((t - c.handover[0]) / (c.handover[1] - c.handover[0])))
    // a moment starts where she is on Home, steps back to compose her, and comes back
    if (this.kind === 'moment' && t < c.handover[0]) k = 1 - smooth(clamp((t - 0.2) / 3.2))
    const home = this.ctx.home
    // a tall screen (a phone held upright) sees far more ground: the lens is shifted up and the camera looks
    // up a little more, so the sky keeps the frame
    const tall = H > W * 1.1
    const pp: [number, number] = [lerp(W / 2, home.x, k), lerp(H * (tall ? 0.4 : 0.5), home.y, k)]
    return {
      target: [0, T.ty(t), 0],
      dist: T.dist(t),
      yaw: T.yaw(t) + wobble(t * 1.3, 1) * sh,
      pitch: T.pitch(t) * (tall ? 1.3 : 1) + wobble(t * 1.1, 2) * sh * 0.8,
      roll: T.roll(t) + wobble(t * 0.9, 3) * sh * 0.5,
      fov: 2 * Math.atan((H / 2) / this.F) * 180 / Math.PI,
      pp,
    }
  }

  /** advance to film time t (dt: film seconds since the last frame) and compute everything the frame shows */
  frame(t: number, dt: number, ignite: () => void) {
    const c = this.cut, o = this.out, I = c.ignite
    this.t = t
    const sd = Math.min(0.05, Math.max(0, dt)) * this.timeScale(t)
    if (this.kind === 'moment' && !this.burst && t >= 10.3) {
      // the ring lets go: gently, up and away (no flash: nothing ignites, she was here all along)
      this.burst = true
      this.murmur.burst(7.5, [0, 1, 0])
    }
    if (!this.burst && t >= I) {
      this.burst = true
      const cp = this.cam.pos, cl = Math.hypot(cp[0], cp[1], cp[2]) || 1
      this.murmur.burst(this.kind === 'return' ? 21 : 26, [cp[0] / cl, cp[1] / cl, cp[2] / cl])
      ignite()
    }
    if (sd > 0) {
      this.murmur.step(sd, this.ctl(t))
      const shockR = t >= I ? (t - I) * 30 : -10
      this.motes.step(sd, t, shockR, t >= I ? 1 - clamp((t - I) / 1.6) : 0)
    }
    this.cam.set(this.shot(t))

    // the light at her core, and the heartbeat in it
    let beat = 0
    if (t < c.hold) for (const b of this.beats) beat += hit(t, b, 8) * (t > b ? 1 : 0)
    o.coreI = this.coreI(t) * (1 + beat * 0.32)
    o.coreR = this.coreR(t) * (1 + beat * 0.06)
    o.rays = this.rays(t) * (1 + beat * 0.18)
    o.ignited = t >= I
    // her: she is where the camera sees the origin, as big as it sees a radius of 1
    const P = this.cam.project(0, 0, 0)
    const home = this.ctx.home
    const pk = P ? P.k : 0
    const herO = this.kind === 'moment' ? 1 : t >= I ? Math.min(1, (t - I) / 0.06) : 0
    o.her = P ? { x: P.x, y: P.y, s: Math.max(0.01, pk / Math.max(1, home.r)), o: herO } : { x: home.x, y: home.y, s: 1, o: herO }
    // the flash, the wave, the streak and the lens's ghosts
    o.flash = t >= I ? 0.5 * outExpo(clamp((t - I) / 0.03)) * Math.exp(-(t - I) * 3.4) : 0
    o.shockR = t >= I ? (t - I) * 1.15 : 0
    o.shockK = t >= I ? 0.9 * (1 - clamp((t - I) / 1.4)) : 0
    o.streak = (t >= I ? 1.0 * Math.exp(-(t - I) * 0.85) : 0) + (t < I ? o.coreI * 0.12 : 0)
    o.ghosts = t >= I ? 0.55 * Math.exp(-(t - I) * 0.7) : o.coreI * 0.05
    // the picture
    const ex = this.sky.exposure
    o.exposure = (span(t, c.open, c.lit, smooth) * ex) * (1 + 0.24 * hit(t, I, 2.2))
    o.cover = this.kind === 'moment' ? 0 : 1 - span(t, 0, c.open + 0.2, linear)
    o.toGround = span(t, c.dissolve[0], c.dissolve[1], inOutSine)
    o.bars = 1 - span(t, c.bars[0], c.bars[1], inOutSine)
    if (this.kind === 'moment') {
      // out of the app's own ground into the sky, and back
      o.exposure = ex
      o.toGround = Math.max(1 - span(t, 0.2, 2.6, inOutSine), o.toGround)
      o.bars = Math.min(span(t, 0.1, 1.4, inOutSine), o.bars)
    }
    o.birdsA = 1 - span(t, c.handover[0] + 0.4, c.dissolve[1] - 0.6, smooth)
    o.grain = this.sky.daylight > 0.6 ? 0.028 : 0.042
    o.caption = c.caption ? env(t, c.caption[0], c.caption[0] + 1.2, c.caption[1] - 1.2, c.caption[1]) : 0
    o.title = c.title ? env(t, c.title[0], c.title[0] + 1.6, c.title[1] - 1.4, c.title[1]) : 0
    // the split: from the ignition, birds nearer the lens than her are drawn in front of her (before it, all
    // of them behind: there is nothing of hers in the middle yet)
    o.split = (t >= I || this.kind === 'moment') && P ? P.z : -Infinity
    o.front = (this.kind === 'moment' || t >= I - 0.05) && t < c.end
  }

  // ------------------------------------------------------------------ what the engines draw
  private camU() {
    const cam = this.cam
    return { r: cam.r, u: cam.u, f: cam.f, ppf: [cam.pp[0], cam.pp[1], cam.F] }
  }

  private light(): BirdLight {
    const s = this.sky, o = this.out
    return {
      ink: s.ink as [number, number, number],
      light: mix3(this.ctx.her.a, this.ctx.her.b, 0.35),
      // her light: the core before she is there, the flash of her arrival after
      lightI: o.coreI * 1.1 + o.flash * 2.2,
      haze: s.hazeCol as [number, number, number],
      hazeK: 0.003 + s.haze * 0.0025,
      breast: BREAST,
      sky: s.daylight,
    }
  }

  /** the back layer (behind her): sky, horizon, her light, the dust, the birds, the rays, the wave, the grade */
  back(dpr: number, eng: Engine): Item[] {
    const o = this.out, s = this.sky, cam = this.cam, ctx = this.ctx
    const items: Item[] = []
    const cu = this.camU()
    const sunDir = dirOf(s.sunElev, s.sunAz)
    const P = cam.project(0, 0, 0)
    const coreCol = mix3(ctx.her.a, ctx.her.b, 0.4)
    const corePx = P ? P.k * Math.max(0.4, o.coreR) * 3.2 : 1
    items.push({
      pass: CINE_PASSES.cine_sky, key: 'cine_sky', blend: 0, alpha: 1,
      l: { cam: cu, zen: s.zen, mid: s.mid, hor: s.hor, sunCol: s.sun, sunDir, cloudCol: s.cloud, haze: s.haze, cover: s.cover, cloudLight: s.cloudLight,
        drift: this.t * 0.35, core: [P ? P.x : 0, P ? P.y : 0, corePx, Math.min(1.2, o.coreI * 0.32)], coreCol },
    })
    items.push({
      pass: CINE_PASSES.cine_horizon, key: 'cine_horizon', blend: 0, alpha: 1,
      l: { cam: cu, ground: s.ground, sunDir, sunCol: s.sun, stars: s.stars, hills: 1, disc: s.disc, moon: s.moon },
    })
    // her light, the dust it lights, the birds (all of them before the ignition: the rays need them as the
    // things the light breaks between), then the rays, then the birds again, crisp, on top of their light
    const film = this
    const lightItem: Item = {
      pass: { draw: (e) => film.drawCore(e, dpr) }, key: 'cine_core', blend: 0, alpha: 1, l: null,
    }
    items.push(lightItem)
    this.motes.pack(cam, dpr, coreCol as [number, number, number], o.coreI * 0.9 + o.flash * 1.5, s.daylight * 0.04, P ? P.z : 20, 0.06, 1 - o.toGround)
    items.push({ pass: { draw: (e) => { if (film.motes.count) e.sprites(null, film.motes.data, film.motes.count) } }, key: 'cine_motes', blend: 0, alpha: 1, l: null })
    this.birds.pack(this.murmur, cam, dpr, this.light(), { span: 0.32, focus: P ? P.z : 20, aperture: 0.05, alpha: o.birdsA, far: 42, farFade: 34 }, o.split)
    this.out.wings = this.birds.near
    this.out.pan = this.birds.pan
    items.push({ pass: { draw: (e) => film.birds.draw(e, 'back') }, key: 'cine_birds_b', blend: 0, alpha: 1, l: null })
    if (o.rays > 0.01 && P) {
      const lum = 0.2126 * s.hor[0] + 0.7152 * s.hor[1] + 0.0722 * s.hor[2]
      items.push({
        pass: CINE_PASSES.cine_rays, key: 'cine_rays', blend: 0, alpha: 1,
        l: { x: P.x / ctx.W, y: 1 - P.y / ctx.H, k: o.rays * 1.6, decay: 0.965, threshold: Math.min(0.7, lum * 0.6 + 0.1), length: 0.92, falloff: 2.6, col: mix3([1, 1, 1], coreCol, 0.55) },
      })
      items.push({ pass: { draw: (e) => film.birds.draw(e, 'back') }, key: 'cine_birds_b2', blend: 0, alpha: 1, l: null })
    }
    if (o.shockK > 0.002 && P) {
      items.push({ pass: CINE_PASSES.cine_shock, key: 'cine_shock', blend: 0, alpha: 1, l: { x: P.x / ctx.W, y: 1 - P.y / ctx.H, r: o.shockR, k: o.shockK } })
    }
    items.push({
      pass: CINE_PASSES.cine_grade, key: 'cine_grade', blend: 0, alpha: 1,
      l: { exposure: o.exposure, grain: o.grain, toGround: o.toGround, tone: 0.8, groundCol: ctx.ground },
    })
    void eng
    return items
  }

  /** the light at her core (before she is there) and its glare */
  private drawCore(e: Engine, dpr: number) {
    const o = this.out
    const P = this.cam.project(0, 0, 0)
    if (!P || o.coreI <= 0.004) return
    const col = mix3(this.ctx.her.a, this.ctx.her.b, 0.4)
    const hot = mix3(col, [1, 1, 1], 0.55)
    const r = Math.max(1.5, P.k * o.coreR)
    const D = this.coreBuf
    let n = 0
    const put = (x: number, y: number, hw: number, hh: number, ang: number, a: number, shape: number, c: number[], p = 0) => {
      const q = n++ * SPRITE_FLOATS
      D[q] = x * dpr; D[q + 1] = y * dpr; D[q + 2] = hw * dpr; D[q + 3] = hh * dpr; D[q + 4] = ang; D[q + 5] = a; D[q + 6] = 1; D[q + 7] = shape
      D[q + 8] = c[0]; D[q + 9] = c[1]; D[q + 10] = c[2]; D[q + 11] = p
    }
    const I = Math.min(2.4, o.coreI)
    put(P.x, P.y, r * 6, r * 6, 0, Math.min(1, I * 0.26), SHAPE.glow, col)
    put(P.x, P.y, r * 3.2, r * 3.2, 0, Math.min(1, I * 0.6), SHAPE.glow, hot)
    put(P.x, P.y, r * 1.2, r * 1.2, 0, Math.min(1, I * 0.95), SHAPE.disc, [1, 1, 1], 0.6)
    put(P.x, P.y, r * 7, r * 7, 0.12, Math.min(1, I * 0.35), SHAPE.star, hot, 0.35)
    // the anamorphic line through it
    put(P.x, P.y, this.ctx.W * 0.45 * Math.min(1, 0.4 + I * 0.3), Math.max(1.2, r * 0.18), 0, Math.min(0.9, o.streak * 0.8), SHAPE.glow, mix3(col, [0.6, 0.8, 1], 0.5))
    e.sprites(null, D, n)
  }

  /** the front layer (in front of her): the nearer birds, the flare, the wave's ring, the flash */
  frontItems(dpr: number): Item[] {
    const o = this.out, ctx = this.ctx, film = this
    const items: Item[] = []
    const P = this.cam.project(0, 0, 0)
    items.push({ pass: { draw: (e) => film.birds.draw(e, 'front') }, key: 'cine_birds_f', blend: 0, alpha: 1, l: null })
    if (P && (o.streak > 0.01 || o.ghosts > 0.01 || o.shockK > 0.01)) {
      items.push({ pass: { draw: (e) => film.drawFlare(e, dpr, P.x, P.y, P.k) }, key: 'cine_flare', blend: 0, alpha: 1, l: null })
    }
    if (o.flash > 0.004 && P) {
      items.push({ pass: CINE_PASSES.cine_flash, key: 'cine_flash', blend: 0, alpha: 1, l: { flash: o.flash, x: P.x / ctx.W, y: 1 - P.y / ctx.H, col: mix3([1, 1, 1], mix3(ctx.her.a, ctx.her.b, 0.5), 0.35) } })
    }
    return items
  }

  private drawFlare(e: Engine, dpr: number, x: number, y: number, k: number) {
    const o = this.out, W = this.ctx.W, H = this.ctx.H
    const col = mix3(this.ctx.her.a, this.ctx.her.b, 0.45)
    const D = this.flareBuf
    let n = 0
    const put = (px: number, py: number, hw: number, hh: number, a: number, shape: number, c: number[], p = 0) => {
      if (a <= 0.003) return
      const q = n++ * SPRITE_FLOATS
      D[q] = px * dpr; D[q + 1] = py * dpr; D[q + 2] = hw * dpr; D[q + 3] = hh * dpr; D[q + 4] = 0; D[q + 5] = Math.min(1, a); D[q + 6] = 1; D[q + 7] = shape
      D[q + 8] = c[0]; D[q + 9] = c[1]; D[q + 10] = c[2]; D[q + 11] = p
    }
    // the anamorphic streak: a hot thin line and a soft wide one
    put(x, y, W * 0.62, 2.2, o.streak * 0.85, SHAPE.glow, mix3(col, [0.7, 0.85, 1], 0.6))
    put(x, y, W * 0.42, 22, o.streak * 0.22, SHAPE.glow, mix3(col, [0.7, 0.85, 1], 0.4))
    // the ghosts, along the line from the light through the middle of the frame
    const cx = W / 2, cy = H / 2
    const g = o.ghosts
    const tints = [[1, 0.75, 0.5], [0.55, 0.8, 1], [0.8, 0.6, 1], [0.6, 1, 0.8]]
    const ks = [0.42, 1.18, 1.55, 2.05]
    ks.forEach((kk, i) => {
      const gx = x + (cx - x) * kk * 2, gy = y + (cy - y) * kk * 2
      const sz = Math.min(W, H) * (0.025 + i * 0.018)
      put(gx, gy, sz, sz, g * (0.16 - i * 0.025), i % 2 ? SHAPE.ring : SHAPE.disc, tints[i], i % 2 ? 0.18 : 0.8)
    })
    // the wave's bright ring
    if (o.shockK > 0.01) {
      const R = o.shockR * H
      put(x, y, R, R, o.shockK * 0.35, SHAPE.ring, mix3(col, [1, 1, 1], 0.6), 0.025)
    }
    void k
    e.sprites(null, D, n)
  }

  /** the score for this cut */
  score(s: Score) {
    const c = this.cut, I = c.ignite
    const minor: [number, number[]][] = [[c.spark - 0.2, [45, 52, 55, 59, 60, 64]], [c.orbit, [41, 48, 52, 57, 59, 64]], [c.form + 0.6, [38, 45, 53, 60, 64, 69]], [c.formed + 0.6, [40, 47, 52, 57, 59, 64]], [c.squeeze, [40, 47, 52, 56, 59, 62]]]
    const major: [number, number[]][] = [[I, [45, 52, 57, 61, 64, 71, 73]]]
    if (this.kind === 'moment') {
      // warm, no build, no hit: a major progression under the words, bells as they are said
      s.wind([[0, 0], [1.5, 0.05], [c.end - 2, 0.04], [c.end, 0]])
      s.wingsBed(0.5, c.end)
      s.pad([[0.2, [45, 52, 57, 61, 64, 71]], [3.6, [42, 49, 54, 57, 61, 64]], [6.6, [38, 45, 50, 57, 61, 66]], [9.4, [40, 47, 52, 56, 59, 64]], [11.2, [45, 52, 57, 61, 64, 68]]],
        c.end - 0.4, [[0.2, 700], [6.6, 1800], [11.2, 1400], [c.end, 700]], [[0.2, 0], [1.6, 0.45], [6.6, 0.55], [11.2, 0.5], [c.end - 0.4, 0]], 0.8)
      if (c.title) { s.bell(c.title[0] + 0.15, 76, 0.08, 4, -0.2); s.bell(c.title[0] + 0.85, 81, 0.07, 4.2, 0.2); s.bell(c.title[0] + 1.6, 85, 0.05, 4.5, 0) }
      s.whoosh(10.35, 2.2, 0.14, -0.3, 0.4)
      s.bell(c.reveal - 0.1, 88, 0.04, 3, 0.1)
      return
    }
    if (this.kind === 'return') {
      s.wind([[0, 0], [0.7, 0.06], [c.hold - 0.2, 0.045], [c.hold, 0], [I + 0.6, 0.04], [c.end, 0]])
      s.wingsBed(0, c.end)
      s.pad([[0.1, [38, 45, 53, 60, 64, 69]], [c.squeeze, [40, 47, 52, 56, 59, 62]]], c.hold + 0.02, [[0.1, 500], [c.hold, 3400]], [[0.1, 0], [0.9, 0.55], [c.hold - 0.02, 0.8], [c.hold, 0]])
      s.beats(this.beats, 0.36)
      s.riser(1.1, c.hold, 0.16)
      s.boom(I, 0.7)
      s.pad(major, c.end - 0.6, [[I, 5000], [I + 1.4, 2300], [c.end, 900]], [[I, 0], [I + 0.06, 0.9], [I + 3, 0.6], [c.end, 0]], 0.8)
      s.whoosh(I + 0.03, 2.0, 0.26, 0.2, -0.7)
      s.bell(I + 0.2, 76, 0.1, 3.2, -0.2); s.bell(I + 0.9, 73, 0.09, 3.2, 0.25); s.bell(I + 1.7, 69, 0.085, 3.6, 0)
      s.bell(c.reveal - 0.1, 88, 0.045, 2.6, 0.1)
      return
    }
    s.wind([[0, 0], [3.4, 0.09], [12, 0.11], [24, 0.1], [c.hold - 0.25, 0.05], [c.hold, 0], [I + 0.5, 0.06], [c.end - 3, 0.05], [c.end, 0]])
    s.wingsBed(0.8, c.end)
    // the build stays well under the ignition: it is the contrast that lands
    s.drone([45, 52, 57], [[3.4, 0], [10, 0.1], [c.squeeze, 0.13], [c.hold - 0.05, 0.1], [c.hold, 0]])
    s.pad(minor, c.hold + 0.02, [[c.spark - 0.2, 300], [c.form, 900], [c.squeeze, 2000], [c.hold, 3400]], [[c.spark - 0.2, 0], [c.spark + 2.2, 0.38], [c.squeeze, 0.55], [c.hold - 0.02, 0.72], [c.hold, 0]])
    s.beats(this.beats, 0.36)
    s.shimmer([88, 91, 95], [[c.form, 0], [c.formed, 0.012], [c.hold - 0.02, 0.02], [c.hold, 0]])
    s.riser(c.squeeze - 0.4, c.hold, 0.2)
    s.boom(I, 0.95)
    s.drone([33, 45, 52], [[I, 0], [I + 0.3, 0.12], [c.end - 4, 0.1], [c.end, 0]], 520)
    s.pad(major, c.end - 1.2, [[I, 5200], [I + 1.5, 2400], [c.end - 2, 900]], [[I, 0], [I + 0.06, 1], [I + 4, 0.8], [c.end - 4.5, 0.55], [c.end - 0.5, 0]], 0.8)
    s.whoosh(I + 0.05, 2.4, 0.3, 0.2, -0.7)
    s.whoosh(I + 0.4, 2.0, 0.18, -0.6, 0.8)
    s.bell(I + 0.7, 76, 0.11, 3.6, -0.2)
    s.bell(I + 1.55, 73, 0.1, 3.6, 0.25)
    s.bell(I + 2.35, 71, 0.095, 3.8, -0.1)
    s.bell(I + 3.3, 69, 0.1, 4.6, 0.15)
    s.bell(I + 5.0, 76, 0.07, 4.4, -0.3); s.bell(I + 5.0, 81, 0.05, 4.4, 0.3)
    if (c.title) { s.bell(c.title[0] + 0.3, 81, 0.06, 4, 0); s.bell(c.title[0] + 0.3, 88, 0.035, 4, 0) }
    s.bell(c.reveal - 0.1, 88, 0.045, 3, 0.1)
  }
}
