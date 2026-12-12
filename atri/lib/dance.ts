// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE DANCE: her body moving to the song the way a dancer's does.
 *
 * The owner, on 1.26.1: "it should DANCE. Like when a human dances and you feel the song in their body: react
 * perfectly, no delay, a dance that represents the song in its entirety." And on 1.27.1: "it looks good... but
 * sometimes it teleports because it tries correcting itself to the song, and sometimes it bobs randomly", "it kinda
 * overdoes it, it goes too much to the right or left, or sticks to a side".
 *
 * A dancer does not react to the beat; she moves WITH it: the body drops into the beat and lands on it, shifts its
 * weight from beat to beat, nods on the backbeat, holds still in a break and lets go on the drop. So the body here
 * is a function of where in the beat the picture on the screen is (DriveOut.beatPhase: predicted, on the timeline
 * the sound is heard on), which has no delay by construction.
 *
 * HER OWN COUNT. The song's beat as the clock reports it moves when the clock corrects itself (a phase pulled back
 * a few ms, a re-alignment, half a beat after a lock); a body computed straight from it jumped with it ("it
 * teleports"). So she keeps her own running count of beats and only LISTENS to the clock: each frame her count
 * moves on at the song's tempo and is pulled toward the clock's phase over about a quarter of a second, never more
 * than a few hundredths of a beat a frame, the way a dancer who finds herself a little off catches up over a step
 * or two instead of jumping. Every motion below is a function of that count.
 *
 * ONLY TO A BEAT THAT IS THERE. With no sure beat she does not dance and does not wander: the slow two-sine float of
 * 1.27 was a motion unrelated to the music ("it bobs randomly"); without a beat her body stays put and the music is
 * left to her size and her surface.
 *
 * What moves (each a plain body motion a sphere can make):
 *   bounce  down INTO the beat, up after it, as deep as that beat of the bar is usually hit (DriveOut.beatAccent: a
 *           deep dip on the kick, a light one between); half-time on fast music (a dancer follows 170 bpm at 85)
 *   squash  at the contact, by how hard the kick actually landed; stretch on the rebound
 *   sway    the weight from one side to the other over the bar (Burger et al. 2014: dancers' up-and-down locks to
 *           the beat, their side-to-side to the bar), a plain cosine about the centre, small: it passes through the
 *           middle instead of resting on a side
 *   nod     the backbeat (2 and 4): a short forward pop
 *   twist   a slow turn back and forth over two bars
 *   tremble a build: smaller, faster, tighter, lifting
 *   hold    a breath: everything stops, held in the air
 * Amplitudes follow how much of a groove the moment is, with the Settings' Dance slider on top (0 = still, 2 = wild).
 */

export interface DanceIn {
  /** seconds since the last step */
  dt: number
  /** the beat as the screen shows it: [0,1), 0 = on the beat (DriveOut.beatPhase) */
  phase: number
  /** that beat's place in the bar (0 = the one) and a running count of beats (kept for callers; her own count is used) */
  bar: number
  count: number
  /** the beat's length in seconds (0: none), and how sure the clock is [0,1] */
  len: number
  conf: number
  /** how much the moment is a groove [0,1]: beats marked by the sound, and full */
  groove: number
  /** how well the drums she hears land on that beat [0,1] (DriveOut.beatSync): she only dances to a beat they confirm */
  sync: number
  /** how hard the beat nearest now is usually hit, against the bar's hardest [0,1] (DriveOut.beatAccent) */
  accent?: number
  /** how loud/full the music is, [0,1] (the drive's level) */
  level: number
  /** what actually lands, the drive's springs: the kick (thump), the snare (snap), the hats (tick), the bass (swell) */
  kick: number
  snare: number
  hat: number
  bass: number
  /** a voice singing, [0,1] */
  voice: number
  /** the song's shape: a build [0,1], a breath [0,1], the drop's impact [0,~1.5] */
  build: number
  breath: number
  impact: number
  /** the Settings' Dance slider, 0..2 (1 = the song as it is) */
  amount: number
}

/** her body's pose: offsets in her radii, scale factors around 1, angles in radians */
export interface Pose {
  x: number
  y: number
  sx: number
  sy: number
  tilt: number
  nod: number
  twist: number
}

const TAU = Math.PI * 2
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const ease = (cur: number, tgt: number, dt: number, up: number, down: number) =>
  cur + (tgt - cur) * (1 - Math.exp(-dt / (tgt > cur ? up : down)))

/** the bounce's shape over one beat: -1 at the contact (phase 0), a rebound that eases out to a little above the rest
 *  line by 55% of the beat, then a fall that accelerates into the next contact (gravity, and anticipation) */
export function bounceCurve(ph: number): number {
  const p = ph - Math.floor(ph)
  if (p < 0.55) {
    const u = p / 0.55
    return -1 + 1.18 * (1 - Math.pow(1 - u, 3))
  }
  const u = (p - 0.55) / 0.45
  return 0.18 - 1.18 * u * u
}

export class Dance {
  readonly pose: Pose = { x: 0, y: 0, sx: 1, sy: 1, tilt: 0, nod: 0, twist: 0 }
  // how big each motion is now (eased: the size of a dance changes over a bar or two, its timing never waits)
  private aBounce = 0
  private aSway = 0
  private aTwist = 0
  private aNod = 0
  private squash = 0
  private pop = 0
  private hold = 0
  private lift = 0
  /** her own running count of beats (see HER OWN COUNT), and whether it has been set */
  private pos = 0
  private have = false
  private lastLen = 0.5
  private lastBeat = -1
  /** the depth of the beat now under her (its accent, latched as the beat arrives) */
  private depth = 1

  /** how far (in her radii) the dance can move her at its current size: for the framing, steadier than the pose */
  extent(): number {
    return this.aBounce * 1.2 + this.aSway * 1.1 + this.aNod * 0.4 + this.lift + 0.015
  }

  step(i: DanceIn): Pose {
    const dt = Math.max(0, Math.min(0.1, i.dt))
    const amt = Math.max(0, Math.min(2, i.amount))
    const beat = i.len > 0 && i.conf > 0.05
    const len = beat ? i.len : this.lastLen
    if (beat) this.lastLen = len
    const bpm = 60 / len
    // which level of the meter the body follows: a dancer bounces on every beat from ~80 to ~140 bpm, on every other
    // beat above it, and on slow music lets the body sway rather than bounce
    const half = bpm >= 140
    const slow = bpm < 82
    // the beat is only as sure as the clock AND the drums landing on it say: a clock on the wrong tempo, or half a
    // beat out, would have her bounce against the music, the one thing worse than not dancing
    const sync = clamp01((i.sync - 0.35) / 0.5)
    const sure = beat ? clamp01(i.conf) * sync * sync * (3 - 2 * sync) : 0
    const groove = clamp01(i.groove)
    const full = clamp01(i.level * 1.4)
    // ---- HER OWN COUNT: on at the song's tempo, pulled toward the clock's phase without ever jumping
    this.pos += dt / len
    if (beat) {
      const ph = i.phase - Math.floor(i.phase)
      if (!this.have) { this.pos = Math.floor(this.pos) + ph; this.have = true }
      let e = ph - (this.pos - Math.floor(this.pos))
      if (e > 0.5) e -= 1
      if (e < -0.5) e += 1
      // a quarter of a second to close the gap, and at most 2.4 hundredths of a beat per 60 fps frame
      const maxStep = 1.44 * dt
      const corr = e * (1 - Math.exp(-dt / 0.25))
      this.pos += corr > maxStep ? maxStep : corr < -maxStep ? -maxStep : corr
    }
    const n = Math.floor(this.pos), ph = this.pos - n
    // ---- sizes (in her radii and radians), before the Dance slider: smaller than 1.27 ("it overdoes it")
    const bounceT = beat ? 0.12 * groove * sure * (slow ? 0.35 : 1) * (1 - 0.6 * i.build) : 0
    const swayT = beat ? (0.025 + 0.045 * groove) * sure * (0.45 + 0.55 * full) * (slow ? 1.3 : 1) : 0
    const twistT = beat ? (0.04 + 0.08 * groove) * sure * full : 0
    const nodT = beat ? 0.10 * groove * sure : 0
    this.aBounce = ease(this.aBounce, bounceT * amt, dt, 0.35, 0.9)
    this.aSway = ease(this.aSway, swayT * amt, dt, 0.5, 1.2)
    this.aTwist = ease(this.aTwist, twistT * amt, dt, 0.8, 1.5)
    this.aNod = ease(this.aNod, nodT * amt, dt, 0.35, 0.9)
    // ---- the breath: held, in the air, everything stops (in at once, out the instant the music returns)
    this.hold = ease(this.hold, clamp01(i.breath), dt, 0.05, 0.04)
    const move = 1 - this.hold
    // ---- a build: smaller, faster, tighter, lifting toward the drop
    this.lift = ease(this.lift, clamp01(i.build) * 0.05 * amt, dt, 1.5, 0.25)
    // ---- the beat
    // the bounce: on the beat, or on every other beat at a fast tempo (its phase over two beats, contact on the even one)
    const bPh = half ? ((n % 2 === 0 ? 0 : 1) + ph) / 2 : ph
    // a new beat under her: its depth (how hard this beat of the bar is usually hit) and the backbeat's pop
    if (n !== this.lastBeat) {
      this.lastBeat = n
      this.depth = 0.35 + 0.65 * clamp01(i.accent ?? 1)
      if (n % 4 === 1 || n % 4 === 3) this.pop = Math.max(this.pop, clamp01(0.4 + i.snare))
    }
    this.pop *= Math.exp(-dt / 0.11)
    const bounce = bounceCurve(bPh)
    // the contact squash follows the kick that landed (its spring), only near the contact
    const contact = Math.max(0, -bounce)
    const squashT = clamp01(i.kick * 0.9 + i.impact * 0.6) * Math.pow(contact, 3) * 0.10 * amt
    this.squash = ease(this.squash, squashT, dt, 0.012, 0.06)
    // stretch on the way up (a body extends as it rises), squash at the contact
    const rise = Math.max(0, bounce) * 0.03 * this.aBounce / 0.12
    const sy = 1 - this.squash + rise
    const sx = 1 + this.squash * 0.5 - rise * 0.5
    // the sway: a plain cosine over the bar (two bars when slow), one side on the one, the other on the three, through
    // the middle between them
    const sway = Math.cos(Math.PI * (slow ? ((n % 8) + ph) / 4 : ((n % 4) + ph) / 2))
    // the twist: back and forth over two bars
    const twist = Math.sin(TAU * (((n % 8) + ph) / 8)) * this.aTwist
    // a build's tremble: sixteenths, small, growing with it
    const tremble = i.build > 0.05 ? Math.sin(TAU * 4 * ph) * 0.010 * clamp01(i.build) * amt : 0
    // ---- the pose
    const P = this.pose
    P.y = move * (this.aBounce * this.depth * bounce + this.pop * this.aNod * 0.3 + tremble) + this.lift
    P.x = move * this.aSway * sway
    P.sx = 1 + move * (sx - 1)
    P.sy = 1 + move * (sy - 1)
    P.tilt = move * -this.aSway * sway * 0.8
    P.nod = move * (this.pop * this.aNod * 1.0 + Math.max(0, -bounce) * this.aBounce * this.depth * 0.6)
    P.twist = move * twist
    return P
  }
}
