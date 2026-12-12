// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/* ============================================================================
   THE SHADER SPHERE'S PURE MATHS -- no three.js, no DOM, no clock.

   Two things live here, and they live HERE rather than inside Sphere.tsx for
   one reason: `sphere-wrap-verify.mjs` bundles this file and drives it, so
   the verification exercises the code that ships instead of a hand-kept copy
   of it (the old harness asserted a `(x + 0.6) % 96` model that had drifted
   away from the renderer and was proving the wrong thing).

   1. WHERE THE MOUNTAINS ARE (the terrain address). See TerrainAddress.
   2. HOW BIG SHE CAN POSSIBLY BE, and the camera guard that keeps that inside
      the room she is drawn in. See displacementBound / guardDistance.
   ========================================================================== */

/* ═══ THE MOUNTAINS' ADDRESS ══════════════════════════════════════════════
   How far a note moves the terrain sample point. The noise field's
   correlation length at spatial scale 1.5 is about two thirds of a unit, so a
   spread of 0.85 puts two notes typically ~1.2 units apart: far enough that
   the tall ridges are genuinely elsewhere, close enough that she still reads
   as the same landscape rather than a different sphere. */
export const NOTE_SPREAD = 0.85
/** ...arrived at over this long. A relocation must MORPH; landing it in one
 *  frame decorrelates half the layout instantly, which is what "the sphere
 *  is shaking" was. */
export const NOTE_GLIDE_S = 0.13
/** The FASTEST a normal note change can ever move the sample point: two notes
 *  at opposite ends of the NOTE_SPREAD ball, glided from rest. The glide's
 *  initial speed is distance / NOTE_GLIDE_S, so no note change can exceed
 *  this -- and it is now a hard ceiling on EVERY move of the address, so
 *  nothing (a breakdown, a drop, a flickering note) can sweep the field
 *  faster than the music itself ever does. ~13.1 units/s. */
export const TERR_MAX_V = (2 * NOTE_SPREAD) / NOTE_GLIDE_S
/** A strong beat with no bass note steps the landscape this far... */
export const WALK_STEP = 0.6
/** ...in a fresh direction, and the walk never leaves this ball around home.
 *  So the largest possible jump between the two regimes is
 *  NOTE_SPREAD + WALK_BALL = 2.55 units, glided under TERR_MAX_V. */
export const WALK_BALL = NOTE_SPREAD * 2

/**
 * A semitone index -> a fixed point on the unit sphere. A pure function, and
 * that is the whole point: the same bass note always builds the same
 * mountains, so a progression returning to its root brings its landscape
 * back. Two rounds of a 32-bit integer mix, then the standard uniform
 * z/azimuth construction -- adjacent semitones land nowhere near each other,
 * which is what makes a step visible.
 */
export function noteSeed(n: number): [number, number, number] {
  let h = Math.imul(n + 0x9e37, 0x85ebca6b) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0xc2b2ae35) >>> 0
  const r1 = (h >>> 8) / 16777216
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2f) >>> 0
  const r2 = (h >>> 8) / 16777216
  const z = r1 * 2 - 1
  const th = r2 * Math.PI * 2
  const r = Math.sqrt(Math.max(0, 1 - z * z))
  return [r * Math.cos(th), r * Math.sin(th), z]
}

/* ═══ THE BUG THIS REPLACES ("after a minute or two the sphere spins very fast
   for a brief second back to an original position") ═══════════════════════
   The old address had two unrelated target regimes. With a bass note it sat
   within 0.85 of home; without one (intros, breakdowns, drum fills) it walked
   ALONG X by 0.6 per strong beat, absolutely, for the whole session, up to 96.
   Every switch between the regimes -- each breakdown, each drop, and every
   ten-millisecond flicker of the analyser's note -- moved the target by the
   walk accumulated SO FAR, tens of units, and the 0.13 s glide turned that
   into a sweep of up to ~550 units/s along x: a 3D noise field translating
   across a sphere reads as the surface spinning, and it settled on the note's
   layout next to home -- "back to an original position". It grew with session
   time, which is why it waited "a minute or two".

   Now the walk is RELATIVE (a step from wherever the landscape is, in a fresh
   direction), BOUNDED (never more than WALK_BALL from home), and every move of
   the address is speed-limited to TERR_MAX_V. The worst regime switch is 2.55
   units, travelled no faster than a note change. */
export class TerrainAddress {
  /** where the landscape is sampled NOW, as an offset from home */
  readonly cur: [number, number, number] = [0, 0, 0]
  /** where it is heading */
  readonly tgt: [number, number, number] = [0, 0, 0]
  /** the address's speed on the last step, units/s (for the harness) */
  lastSpeed = 0
  private note = -999

  constructor(start?: ArrayLike<number>) {
    if (start) {
      for (let i = 0; i < 3; i++) {
        const v = Number(start[i]) || 0
        this.cur[i] = v; this.tgt[i] = v
      }
      this.clampTarget()
    }
  }

  /**
   * One render frame.
   * @param dt seconds since the last step
   * @param bassNote the drive's current bass note, -1 for none
   * @param beatFired a beat landed on this frame
   * @param beatEnergy its strength, 0..1
   * @param noteShape the "Mountains follow the bass note" switch
   * @param rnd a uniform [0,1) source (Math.random in the app, seeded in tests)
   */
  step(dt: number, bassNote: number, beatFired: boolean, beatEnergy: number,
       noteShape = true, rnd: () => number = Math.random): void {
    if (bassNote >= 0 && noteShape) {
      if (bassNote !== this.note) {
        this.note = bassNote
        const s = noteSeed(bassNote)
        this.tgt[0] = s[0] * NOTE_SPREAD
        this.tgt[1] = s[1] * NOTE_SPREAD
        this.tgt[2] = s[2] * NOTE_SPREAD
      }
    } else {
      /* NO BASS NOTE TO KEY ON -- a drum-only passage, or a calm song with no
         bassline at all. Percussion still evolves the landscape, but by
         stepping FROM where it is, in a fresh direction, and never far from
         home. */
      this.note = -999
      if (beatFired && beatEnergy > 0.4) {
        let x = rnd() - 0.5, y = rnd() - 0.5, z = rnd() - 0.5
        const l = Math.hypot(x, y, z) || 1
        x /= l; y /= l; z /= l
        this.tgt[0] += x * WALK_STEP
        this.tgt[1] += y * WALK_STEP
        this.tgt[2] += z * WALK_STEP
        this.clampTarget()
      }
    }
    // the same exponential glide as ever, with a speed ceiling as the
    // backstop: no target change can sweep the field faster than a note does
    const k = 1 - Math.exp(-Math.max(0, dt) / NOTE_GLIDE_S)
    let dx = (this.tgt[0] - this.cur[0]) * k
    let dy = (this.tgt[1] - this.cur[1]) * k
    let dz = (this.tgt[2] - this.cur[2]) * k
    const d = Math.hypot(dx, dy, dz)
    const maxStep = TERR_MAX_V * Math.max(0, dt)
    if (d > maxStep && d > 0) {
      const s = maxStep / d
      dx *= s; dy *= s; dz *= s
    }
    this.cur[0] += dx; this.cur[1] += dy; this.cur[2] += dz
    this.lastSpeed = dt > 0 ? Math.min(d, maxStep) / dt : 0
  }

  private clampTarget(): void {
    const l = Math.hypot(this.tgt[0], this.tgt[1], this.tgt[2])
    if (l > WALK_BALL) {
      const s = WALK_BALL / l
      this.tgt[0] *= s; this.tgt[1] *= s; this.tgt[2] *= s
    }
  }
}

/* ═══ HOW BIG SHE CAN POSSIBLY BE ════════════════════════════════════════
   "If the sphere gets too big due to the music, the sphere hits the invisible
   walls." Music takes her silhouette to several times her rest radius, and
   whatever rectangle she is drawn into -- a render square, the page -- cuts
   her along a straight line nobody can see. The cure has two halves: draw
   into the WHOLE room she can reach, and never let her bound leave it.

   This is the second half's input: an UPPER BOUND on the outward vertex
   displacement, computed from the same uniforms the vertex shader reads and
   following its terms one by one (see VERT in Sphere.tsx). Every noise field
   there is bounded by ~1 in magnitude; NOISE_MAX leaves a margin for the
   simplex implementation's small overshoot. Being an upper bound is the whole
   point: the guard built on it cannot be surprised. */
export interface DispUniforms {
  bassAmp: number
  spike: number
  trebleAmp: number
  amp: number
  chaos: number
  spatial: number
  grain: number
  voiceAmp: number
  pokeAmp: number
  cursorAmt: number
  process: number
}

const NOISE_MAX = 1.06

/** Outward displacement bound, in world units (her radius R is 1.4). */
export function displacementBound(u: DispUniforms): number {
  const sp = 1 + 0.25 * Math.max(0, Math.min(1, u.spatial))   // spatial zones scale by <= 1.25
  const pos = (v: number) => Math.max(0, v)
  // music = terrain + spike + shimmer, through the outward limiter
  const music = pos(u.bassAmp) * sp + 0.85 * pos(u.spike) * NOISE_MAX + pos(u.trebleAmp) * sp * NOISE_MAX
  const musicB = 2.30 * Math.tanh(music / 2.30)
  // base body noise: (n1 * 0.72 + n2 * 0.28 * chaos) * amp, spatially scaled
  const base = pos(u.amp) * (0.72 + 0.28 * pos(u.chaos)) * NOISE_MAX * sp
  return musicB + base
    + 0.055 * pos(u.grain) * NOISE_MAX
    + 0.16 * pos(u.voiceAmp)
    + pos(u.pokeAmp)
    + pos(u.cursorAmt)
    + 0.16 * pos(u.process) * NOISE_MAX
}

/**
 * On-screen radius, in px, of a sphere of world radius `r` seen from distance
 * `z` by a camera whose frame puts `halfPx` px between its centre line and
 * the edge at the given half-angle tangent. Exact for a sphere (the tangent
 * cone), which matters up close, where perspective swells the near side.
 */
export function projectedRadius(r: number, z: number, halfPx: number, halfTan: number): number {
  if (z <= r) return Infinity
  return (halfPx / halfTan) * (r / Math.sqrt(z * z - r * r))
}

/** The inverse: the camera distance at which radius `r` projects to `px`. */
export function distanceForRadius(r: number, px: number, halfPx: number, halfTan: number): number {
  const a = (halfPx / halfTan) / Math.max(1e-6, px)
  return r * Math.sqrt(1 + a * a)
}

/**
 * THE ROOM LIMITER. Identity until her bound reaches KNEE of the room, then a
 * soft tanh shoulder that approaches the room's edge and never reaches it:
 * she swells INTO the room, never through it. C1-continuous, so there is no
 * visible corner where the guard takes over.
 */
export const ROOM_KNEE = 0.82
export function softRoom(px: number, room: number): number {
  if (!(room > 0)) return px
  const k = room * ROOM_KNEE
  if (px <= k) return px
  const span = room - k
  return k + span * Math.tanh((px - k) / span)
}

/**
 * The camera distance that keeps a bound of world radius `rB` inside `room`
 * px, given the distance `z0` the framing wants. Only ever pulls back, never
 * pushes in, and never lets the camera near her (the near plane and the
 * perspective blow-up both live there).
 */
export function guardDistance(z0: number, rB: number, room: number, halfPx: number, halfTan: number): number {
  let z = Math.max(z0, rB * 1.25)
  const px = projectedRadius(rB, z, halfPx, halfTan)
  const want = softRoom(px, room)
  if (px > want + 1e-6) z = Math.max(z, distanceForRadius(rB, want, halfPx, halfTan))
  return z
}
