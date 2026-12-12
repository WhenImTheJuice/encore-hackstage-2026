// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// ═══════════════════════════════════════════════════════════════════════════
//  ONE audio -> motion mapping, shared by every visualiser.
//
//  WHY THIS FILE EXISTS
//
//  Two problems, one cause.
//
//  1. "the cluster is not 100% the same as all the other spheres". It wasn't.
//     Sphere.tsx and Cluster.tsx each had their own copy of the audio block,
//     and they had drifted: different smoothing constants (an attack/release
//     envelope in one, a symmetric lerp in the other), different clamps (1.0 vs
//     1.4), a critically-damped spring for the beat in one and a linear decay
//     in the other, a `mid` channel used by one and ignored by the other, and
//     voice suppression applied to different things. Same music, two different
//     reactions. Tuning either one made the gap worse.
//
//  2. "it just sits there spinning slowly, it doesn't even look like a
//     reaction to the song". The renderers were driven by the ABSOLUTE band
//     values, and after the AGC those barely move. Measured through the real
//     pipeline on a 128 BPM four-on-the-floor: broadband `level` mean 0.904,
//     2nd..98th percentile spread 0.021. Spin was 0.13 + level * 0.18, so spin
//     varied by 0.004 rad/s over an entire track. That is a constant.
//
//  The cure for both is the same: compute the mapping ONCE, here, and drive it
//  from the analyser's dynamics channel (each band's deviation above its own
//  slow baseline) rather than from the absolutes. The absolutes still set the
//  BODY -- a quiet passage is genuinely smaller and dimmer -- while the
//  deviations supply the MOTION.
//
//  VOLUME INVARIANCE IS PRESERVED. Every input to this module is already
//  volume invariant (the AGC cancels input scaling exactly; see
//  analyserConstants), and this module adds no gain that depends on absolute
//  level. Verified end to end: the same track at 0, -10, -20 and -30 dB
//  produces identical output to four decimal places.
//
//  PURITY. No DOM, no React, no wall clock. Time enters only through `dt`, so
//  the headless harness can drive it and assert on the numbers.
// ═══════════════════════════════════════════════════════════════════════════

import { EA } from './earsLayout'

/** What the renderers read out of the shared audioRef. */
export interface DriveInput {
  level: number
  bass: number
  mid: number
  treble: number
  beat: number          // MONOTONIC COUNTER, not a level. Diff it, never threshold it.
  beatEnergy: number    // [0,1], decays between beats
  /** The last beat's OWN strength, latched when it fired. Read this for the
   *  impulse; `beatEnergy` has decayed by however long this frame is. */
  beatHit?: number
  /** MONOTONIC sum of beat strengths. Diff it and divide by how many beats
   *  arrived: `beatHit` gives them all the last one's strength. */
  beatAccum?: number
  voice: number         // speech likelihood, [0,1]
  /** Relative loudness inside the current record, [0,1]; see PASSAGE_NEUTRAL.
   *  Absent on sources that do not measure it, which then behave as before. */
  passage?: number
  /** Tonal structure [0,1]; see AnalysisFrame.tone. Optional; absent = 1. */
  tone?: number
  /** Gate envelope [0,1]; see AudioLevels.gateEnv. Optional. */
  gateEnv?: number
  /** The tempo grid (see AudioLevels): counter, strength sum, confidence. */
  gridBeat?: number
  gridAccum?: number
  gridConf?: number
  /** THE SOUND CLASSES -- what is playing (see AnalysisFrame). All optional;
   *  absent means "this source cannot measure it" and the channels that need
   *  them simply rest. */
  /** Fast time-domain bass envelope [0,1]; see AnalysisFrame.subFast. This is
   *  the mountains' leading edge -- no FFT channel can be faster than its own
   *  window is long. */
  subFast?: number
  /** Time integral of subFast; see AudioLevels. */
  subFastAccum?: number
  /** Locked tempo, BPM; 0 when unlocked. Feeds the pace adaptation. */
  bpm?: number
  /** Low-end pitch MOVEMENT, [-1,1]: 808 slides and moving basslines. */
  glide?: number
  /** Spectral occupancy, [0,1]; see AnalysisFrame.fullness. */
  fullness?: number
  /** Crest factor of the loudness, [0,1]: transient vs squashed production. */
  punchiness?: number
  brightness?: number
  width?: number
  percussive?: number
  pad?: number
  crash?: number
  riser?: number
  drop?: number
  pluck?: number
  profileShift?: number
  sectionCount?: number
  bassNote?: number
  bassNoteCount?: number
  bassHold?: number
  voiceIntensity?: number
  chordAccum?: number
  dropAccum?: number
  crashCount?: number
  crashAccum?: number
  pluckCount?: number
  pluckAccum?: number
  chordCount?: number
  dropCount?: number
  punchBass: number     // deviation of the bass group above its own baseline
  punchMid: number
  punchTreble: number
  punchLevel: number
  dynamics: number      // "how much is happening", [0,1]
  // ---- THE SIX REGIONS (analyserConstants REGIONS: sub, low, lo-mid, mid,
  // high, air). Optional because the SERVER capture path (lib/ws.ts) is an
  // older wire format that only carries the three legacy groups; when they are
  // absent they are reconstructed from those, which is coarser but never dead.
  regionArtic?: ArrayLike<number>   // 6, each band's position in its own range
  regionBody?: ArrayLike<number>    // 6, mean absolute per region
  /** 6, each region's share of the frame's power. See AnalysisFrame. */
  regionShare?: ArrayLike<number>
  regionHit?: ArrayLike<number>     // 6, onset strength this frame, 0 = none
  /** 6 MONOTONIC onset counters. Diff them, never threshold -- see below. */
  regionCount?: ArrayLike<number>
  /** 6 MONOTONIC sums of onset STRENGTH. Diff for the impulse to deliver. */
  regionEnergy?: ArrayLike<number>
  /** Time integral of the region envelopes, and the time it covers. */
  regionAccum?: ArrayLike<number>
  accumTime?: number
  /** THE EARS (ears.ts, earsLayout EA): drums by class, the predicted beat, builds/drops, the voice. Optional:
   *  only the worklet capture carries them; without them the region onsets below drive the springs. */
  ears?: ArrayLike<number>
  /** the output device's latency in seconds (AudioContext.outputLatency + baseLatency) when known: a Bluetooth
   *  headset plays the sound ~0.15-0.25 s after it is captured, and the pulse waits for it */
  outLatency?: number
  /** the listener's own picture-timing correction, seconds (Settings: Picture timing; + = later): added to the output
   *  delay the frames are held for (lib/browserAudio.ts), for an output whose reported delay is not its real one */
  syncOffset?: number
}

/** The per-visualiser taste knobs (the Settings sliders). All default to 1. */
export interface DriveViz {
  sensitivity?: number
  growth?: number
  terrain?: number
  shimmer?: number
  glow?: number
  spin?: number
  beat?: number
  voice?: number
}

export interface DriveOut {
  // ---- the BODY: smoothed absolutes. How loud is this, right now.
  bass: number
  mid: number
  treble: number
  level: number
  // ---- the MOTION: deviations. How much more than usual is happening.
  punchBass: number
  punchMid: number
  punchTreble: number
  punchLevel: number
  dynamics: number
  // ---- THE SIX REGIONS, smoothed. Read these when you want one instrument.
  sub: number           // 40..109 Hz    kick fundamental
  low: number           // 109..295 Hz   bass notes, kick body
  loMid: number         // 295..800 Hz   snare body, guitars
  midR: number          // 800..2172 Hz  vocals, leads
  high: number          // 2172..5896 Hz presence, snare crack
  air: number           // 5896..16k Hz  hats, cymbals
  // ---- events. THREE independent springs, not one. A kick, a snare and a
  // hat are different things happening and now cause different things.
  /** THE FAST BODY PUNCH: the whole sphere growing and snapping back on the
   *  beat. Its own spring, much faster and stiffer than `pop`, so the
   *  gesture reads as a heartbeat rather than a swell. [0, ~1.3] */
  punch: number
  // ---- WHAT IS PLAYING. Each of these is a different instrument family or
  // a different musical event, and each drives something the others do not.
  /** The low end SLIDING, [-1,1] -- an 808 glide or a bassline walking. */
  slide: number
  /** How much of the spectrum the music fills, [0,1]. */
  fullness: number
  /** How TRANSIENT the production is, [0,1]: sharp hits vs a squashed wall. */
  crest: number
  /** Timbre, [0,1]: dark/bassy at 0, bright/airy at 1. */
  bright: number
  /** Stereo width, [0,1]: how far the mix is spread. */
  wide: number
  /** How much is being STRUCK rather than sustained, [0,1]. */
  grain: number
  /** Sustained harmonic presence -- pads, strings, organ, held notes. */
  bloom: number
  /** A cymbal is washing, [0, ~1.2]. Swells and rings. */
  wash: number
  /** A struck TONE just landed -- guitar, piano, marimba. [0, ~1.1], fast. */
  sparkle: number
  /** The impact of a drop, [0, ~1.3]. Big, slow, rare. */
  impact: number
  /** A build is under way, [0,1]. Slow tension. */
  tension: number
  /** The musical rotation rate BEFORE any slider, so a consumer that has its
   *  own spin control (the sphere splits internal from external) can scale it
   *  itself instead of unpicking a gain that was already applied. */
  spinRate: number
  /** Accumulated harmonic rotation, in turns. Steps on every chord change and
   *  glides; consumers use it as a hue offset so the palette moves with the
   *  harmony rather than with the volume. */
  hue: number
  pop: number           // the musical PULSE, [0, ~1.4]. Overshoots, settles.
  snap: number          // lo-mid transient (snare / body hits), [0, ~1.2]
  tick: number          // air transient (hats / cymbals), [0, ~1.0]. Fast.
  thump: number         // sub-region transient (the KICK), [0, ~1.25]
  swell: number         // low-region transient (the BASS NOTE), [0, ~1.20]
  beatFired: boolean    // a beat landed on THIS frame (for one-shot effects)
  beatEnergy: number
  voice: number
  /** How BUSY the music is: a leaky count of onsets across all six regions,
   *  [0,1]. Slow, structural -- a chorus reads higher than a verse. Use this
   *  wherever a renderer wants "speed" rather than "loudness". */
  busy: number
  // ---- ready-made visual targets. Every renderer uses these, so every
  // renderer reacts identically even though their bodies differ.
  growth: number        // size multiplier, ~1.0 at rest
  terrain: number       // low-frequency displacement ("the bass shit")
  shimmer: number       // high-frequency detail
  glow: number
  hot: number
  flash: number         // sharp, beat-only
  rim: number
  spin: number          // rad/s, SIGNED -- see spinRate
  churn: number         // surface chaos / speed
  /* ═══ WHICH BASS NOTE, FOR THE MOUNTAINS ═══════════════════════════════
     The terrain used to be one noise field scaled by one scalar, so every
     bass event a track had raised the same ridges in the same places: "it
     seems the same mountains are used for the same bass, and they dont even
     switch positions". These three carry the answer to WHICH note, so the
     renderer can make the layout a function of it. */
  /** Semitone index of the current bass note, -1 when the low end has none. */
  bassNote: number
  /** True on the frame the note changed. */
  noteFired: boolean
  /** How long this note has been held, [0,1]. 1 = "sustained, leave the
   *  mountains where they are" -- which is the behaviour that was asked to
   *  be KEPT for that case. */
  bassHold: number
  /** Where this note sits in the bass register, [0,1]. Low notes make broad
   *  heavy ranges, high ones sharper peaks -- so two different notes differ
   *  in SHAPE as well as in position. */
  notePitch: number
  /** True on the frame a section seam was detected. */
  sectionFired: boolean
  /** a DROP landed on this frame (the ears': the bass coming back, on its kick): for one-shot effects */
  dropFired: boolean
  /** How fast this music is, [0,1]; drives the release adaptation. */
  pace: number
  /** How hard the voice is being used, [0,1] -- not how loud. A shout reads
   *  near 1, a murmur near 0, and neither moves with the volume. */
  voiceIntens: number
  /** SINGING (the ears' voice: a singer or a rapper over music), [0,1]. `voice` above is SPEECH, which calms
   *  her; this is a voice in the music, which moves her. */
  sing: number
  /** a syllable just landed, [0,1], decaying fast: each word a small ripple */
  syl: number
  /** THE BREATH, [0,1]: the music's floor fell out (the beat before a drop): she holds still */
  breath: number
  /** THE BEAT AS A PLACE IN TIME, for a body that moves WITH it (lib/dance.ts): where in its beat the picture now on
   *  the screen is, [0,1), 0 = the beat as it is heard; predicted, so a motion that peaks at 0 peaks on the beat */
  beatPhase: number
  /** that beat's place in the bar (0 = the one), and a running count of beats as the screen sees them */
  beatBar: number
  beatCount: number
  /** the beat's length in seconds (0: no beat), and how sure the clock is, [0,1] */
  beatLen: number
  beatConf: number
  /** how much this music is a groove to move to, [0,1]: its beats marked by its sound, and full */
  groove: number
  /** how well the drums she actually hears land on that predicted beat, [0,1]: a body only dances to a beat its
   *  kicks and snares confirm (a clock on the wrong tempo, or half a beat off, scatters them; see the lock in step) */
  beatSync: number
  /** how hard the beat nearest now is usually hit, against the bar's hardest, [0,1] (1 while unknown): the bars'
   *  memory of which beats carry a drum, so a body can dip deep on the kick and lightly between */
  beatAccent: number
  /** THE SNARE as its own gesture: seconds since the last snare or clap (the ears' class, not any mid onset), and how
   *  hard it was [0,1]: a ring across her surface (Sphere.tsx), so a snare is no longer told by the same motions as a kick */
  snareAge: number
  snareAmp: number
  /** THE MELODY: where the tune is in its contour (0 low .. 1 high, 0.5 = the middle of its last few seconds) and how
   *  clearly a tune is there [0,1]: any instrument, or a voice (Ears: THE TUNE) */
  melody: number
  melodyK: number
}

// ---------------------------------------------------------------------------
// Tuning. Each target is a sum of a BODY term (absolute, slow, sets where the
// value sits) and MOTION terms (deviation + beat, fast, set how far it swings).
// The motion weights dominate deliberately: the complaint was that the sphere
// held a pose instead of moving, and a pose is exactly what an all-body
// mapping produces.
// ---------------------------------------------------------------------------

/** Attack / release for the smoothed absolutes, seconds. */
const BODY_ATK = 0.030
const BODY_REL = 0.160

/**
 * The punch channels get a FASTER release than the body. They are event-shaped
 * and a slow release would smear consecutive beats into one plateau -- which is
 * how the old mapping managed to turn a kick drum into a constant.
 */
const PUNCH_ATK = 0.010
const PUNCH_REL = 0.090

/** Beat spring: stiffness and damping. Chosen just under critical so it
 *  overshoots slightly -- the overshoot IS the pop the eye reads as a hit. */
/* ═══ THE SPRINGS ARE THE LATENCY ═══════════════════════════════════════
   A damped spring's impulse response peaks at atan(wd/lambda)/wd, and
   measured against the actual sample position of a kick, the whole chain
   took 93 ms to reach the top of the mountains. Almost none of that was
   analysis: the FFT window costs a few tens of milliseconds and the hop 11,
   but the THUMP SPRING ALONE peaked at 91 ms. The others were no better --
   snare 82, bass note 111, the musical pulse 105. That is what "growing
   feels slow and it has latency" was, and no amount of gain would have fixed
   it because the shape was arriving late, not small.

   Every event spring is retuned to peak in about 30 ms (55 for the two that
   are genuinely swells), holding the damping ratio so the character is
   unchanged, and every impulse and velocity ceiling is scaled by the same
   ratio the damped frequency moved -- peak displacement goes as v0/wd, so
   without that the retune would have quietly halved her. Faster springs also
   SETTLE faster, which is the other half of what fast genres needed: a hit
   at 150 BPM now lands on a surface that has come back down. */
const SPRING_K = 350
const SPRING_C = 34.4

// Derived once. The spring is integrated in CLOSED FORM (see springAdvance),
// not with the explicit Euler step this used to use. Euler on a spring this
// stiff is dt-dependent: omega0 * dt is 0.33 at 30 fps and 0.08 at 120, and
// the accumulated error showed up as a measurable difference in how hard she
// reacted on a slow machine versus a fast one (growth mean 1.183 at 30 fps vs
// 1.233 at 120). A closed-form advance is both exact and cheaper to reason
// about, and it costs three transcendentals a frame.
/**
 * One underdamped spring, integrated in CLOSED FORM. There are three of these
 * now -- the pulse, the snare and the hats -- because one event stream meant a
 * kick and a hi-hat could only ever cause the same thing to happen. Each gets
 * its own stiffness: a hat that rings as long as a kick reads as mush.
 */
class Spring {
  private x = 0
  private v = 0
  private readonly k: number
  private readonly lam: number
  private readonly wd: number
  private readonly vmax: number

  constructor(k: number, c: number, vmax: number) {
    this.k = k
    const w0 = Math.sqrt(k)
    const z = c / (2 * w0)
    this.lam = z * w0
    this.wd = w0 * Math.sqrt(Math.max(1e-9, 1 - z * z))
    this.vmax = vmax
  }

  reset(): void { this.x = 0; this.v = 0 }

  /** Damp position AND velocity by an external factor: the hard-stop drain.
   *  A spring mid-ring keeps ringing for its own second after the music has
   *  stopped dead; on a hard stop that reads as her not noticing. */
  calm(f: number): void { this.x *= f; this.v *= f }

  kick(impulse: number, ceilScale = 1): void {
    this.v += impulse
    const cap = this.vmax * Math.max(0.3, ceilScale)
    if (this.v > cap) this.v = cap
  }

  /** Exact solution of x'' = -k*x - c*x' advanced by dt. Frame-rate free. */
  advance(dt: number): number {
    const { lam, wd, k } = this
    const e = Math.exp(-lam * dt)
    const co = Math.cos(wd * dt)
    const si = Math.sin(wd * dt)
    const nx = e * (this.x * co + ((this.v + lam * this.x) / wd) * si)
    const nv = e * (this.v * co - ((k * this.x + lam * this.v) / wd) * si)
    // Denormals: an untouched spring decays geometrically for ever and lands
    // in subnormal territory, where every multiply is a slow path.
    this.x = Math.abs(nx) < 1e-30 ? 0 : nx
    this.v = Math.abs(nv) < 1e-30 ? 0 : nv
    return this.x
  }
}

/** Impulse per event, and the ceiling on accumulated velocity. The clamp is
 *  what stops a burst of rapid onsets from catapulting a spring. */
const PULSE_IMPULSE = 14.6
const PULSE_VEL_MAX = 31
const SNAP_IMPULSE = 30
const SNAP_VEL_MAX = 54
const TICK_IMPULSE = 39
const TICK_VEL_MAX = 67
/**
 * THE THUMP: the sub region's own onset, which is a different event from the
 * musical pulse. `pop` fires on the BEAT -- a decision with a refractory, a
 * speech test and a low-frequency-share test on it -- and that is right for a
 * pulse but wrong for "the low end just did something". Under a sustained
 * bass the articulation channel has little range left to report with (a held
 * note has no range: that is what articulation measures), so without an event
 * of its own the low end is left with only its slow body term and stops
 * punching exactly when there is most bass to punch with.
 */
const THUMP_IMPULSE = 78
const THUMP_VEL_MAX = 120
/**
 * THE SWELL: the BASS NOTE's own onset, which is not the kick's.
 *
 * Size and the mountains were being driven by the same low-end transient at
 * different weights, and measured through the real analyser they came out
 * 0.913 correlated -- one channel drawn twice, right on the limit the mapping
 * sets itself. The sub region (40..109 Hz) is where a kick's fundamental
 * lives; the low region (109..295 Hz) is where the bass NOTES are. Giving
 * each its own spring is what the mapping table above claims already happens,
 * and it is softer and slower than the kick's because a note swells where a
 * drum punches.
 */
const SWELL_IMPULSE = 35
const SWELL_VEL_MAX = 49

/**
 * Soft knee on terrain: it may rise dramatically but never explode. The knee
 * sits ABOVE where sustained bass now parks the channel, so the compression
 * is reached by genuine peaks rather than by the mere presence of a bassline
 * -- which is what made heavy bass feel like it flattened her.
 */
const TERRAIN_KNEE = 1.55
const TERRAIN_CEIL = 2.50

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/**
 * One-pole with separate attack and release time constants.
 *
 * The result is flushed to zero once it is negligible. Decaying toward a
 * target of zero is asymptotic, so during silence every one of these settles
 * into subnormal floats, where arithmetic drops to a microcoded slow path and
 * each operation costs orders of magnitude more than a normal one -- a
 * visualiser that gets slower the longer it is left running quiet. This
 * project has been bitten by exactly that before (the mirror-neuron underflow
 * in CLAUDE.md, which reached 3e-323), and the beat springs already guard it;
 * these did not.
 */
function env(cur: number, target: number, atk: number, rel: number, dt: number): number {
  const tau = target > cur ? atk : rel
  const v = cur + (target - cur) * (1 - Math.exp(-dt / tau))
  return v > -1e-30 && v < 1e-30 ? 0 : v
}

/**
 * Soft knee: linear up to `knee`, then asymptotic to `ceil`. Lets the low end
 * climb hard on a drop without ever tearing through the geometry.
 */
export function softKnee(x: number, knee: number, ceil: number): number {
  if (x <= knee) return x < 0 ? 0 : x
  return knee + (ceil - knee) * (1 - Math.exp(-(x - knee) / (ceil - knee)))
}

/**
 * A LIGHT extra smoothing on the region envelopes, nothing more.
 *
 * The shaping ones (analyserConstants REGION_ATK / REGION_REL) run inside the
 * analyser at a fixed 93.75 Hz. Doing the fast work here instead meant the
 * frame rate decided how often a four-millisecond attack got advanced, and a
 * 30 fps renderer never saw the peak at all -- 10.7% less mean size than the
 * same audio at 120 fps. What is left here only takes the staircase off, and
 * is slow enough to be sampled correctly at any frame rate.
 *
 * The LEGACY column is for the older server wire format, which has no region
 * envelopes of its own, so the shaping has to happen somewhere.
 */
/* SYMMETRIC, and that is the point.
   The shaping asymmetry (fast up, slow down) belongs to the analyser, which
   applies it at a fixed 93.75 Hz where it means the same thing on every
   machine. What is left here only takes the staircase off -- and while it was
   ALSO asymmetric it was not a linear filter, so its output depended on how
   peaky its input happened to be. Its input is the analyser's own time
   integral over whatever interval this frame covers, which is nearly
   instantaneous at 144 fps and pre-smoothed over 100 ms at 10, and a
   fast-attack/slow-release filter reads a lower mean from the smoothed one:
   measured, 4.5% less fine detail on the slower machine on identical audio.
   Symmetric, it is linear, and a linear filter's mean does not care. Each
   value is the geometric mean of the pair it replaces, so the amount of
   smoothing is unchanged. */
const REG_ATK = [0.022, 0.022, 0.025, 0.026, 0.019, 0.016]
const REG_REL = REG_ATK
const REG_ATK_LEGACY = [0.008, 0.008, 0.010, 0.010, 0.006, 0.004]
const REG_REL_LEGACY = [0.085, 0.090, 0.100, 0.105, 0.070, 0.055]
const N_REG = 6
/** How far ahead of the screen a predicted beat is fired: rAF to light ~20-35 ms (one or two display frames and the
 *  compositor) plus the worklet's post. The output device's own latency is subtracted at run time. */
export const BEAT_SCREEN_LEAD_S = 0.035
/** ...and how long the beat's own swell takes to peak once kicked (the punch spring ~30 ms, her size following it
 *  ~18 ms): a predicted beat is kicked that much earlier still, so the swell PEAKS on the beat instead of after it */
export const BEAT_RISE_S = 0.045

/**
 * EVENT RATE -- how BUSY the music is, as opposed to how loud it is.
 *
 * Rotation used to be `dynamics * 0.52 + pop * 0.30`, i.e. a second copy of
 * the same broadband amplitude every other channel was already using: it
 * measured 0.972 against glow and 0.974 against rim, so she spun harder on
 * exactly the frames she also grew, flashed and lit up. Nine reactions
 * arriving together read as one reaction.
 *
 * A leaky count of onsets across all six regions is a genuinely different
 * quantity. It is slow, it is about density rather than amplitude, and it
 * tracks song STRUCTURE -- a verse spins slower than a chorus because a verse
 * has fewer events in it, not because it is quieter. That is closer to what
 * "mirrors the music" means than any amount of per-frame twitching.
 */
const RATE_TAU = 1.15
/** The event-rate drain when NOTHING IS AUDIBLE (see gateE in step). The
 *  1.15 s musical memory is right while music plays; after a hard stop it
 *  was a 3-4 second coast. */
const RATE_STOP_TAU = 0.22
/**
 * Events-per-second-times-strength that reads as "fully busy".
 *
 * CALIBRATED SO IT NEVER CLAMPS. At 6.5, and again at 9.0, the accumulator
 * ran past the ceiling on ordinary material and simply sat there: measured
 * over two hours of a normal track it read 1.000 with a peak-to-peak of
 * exactly ZERO, so rotation's dominant term was a constant and the channel
 * whose entire job is to make a chorus turn faster than a verse could not
 * move at all. Measured directly, the accumulator settles near 16 on a club
 * track and near 7 on a quiet one; this puts both inside the range with
 * headroom above the louder of them.
 */
/* RECALIBRATED after the count itself changed. Weighting each onset by its
   region's presence and muting it by speech (both above) took a third off the
   raw accumulator, so the old reference left rotation using only the bottom
   two thirds of its range: measured, a club track's event rate ran a mean of
   0.53 with a 98th percentile of 0.63. This puts the same track near 0.67
   with its peaks around 0.79 -- most of the range, and still headroom above
   for material denser than four-on-the-floor. */
const RATE_REF = 13.5
/* BUSY MUST NOT SATURATE. Measured on phonk: the event rate was clamped at
   exactly 1.000 for 100% of frames, so the channel that decides how fast she
   turns and how fast her surface travels had NO dynamics left on the densest
   material there is -- she literally could not be more agitated than a club
   track while the music plainly was. Below the knee this is the identity, so
   everything already calibrated is untouched; above it the curve is
   asymptotic and dense material keeps its ordering. */
/* 0.80, NOT 0.60. Ordinary club music runs an event rate around 0.65, so a
   knee at 0.60 put most of its range inside the compressor and flattened the
   very channel it was meant to protect -- rotation's swing fell to 0.09
   peak-to-peak against the band-only fallback's 0.21, i.e. the real capture
   path became LESS dynamic than its own stand-in. The knee has to sit above
   what normal music does and catch only what is genuinely denser. */
const BUSY_KNEE = 0.80
const BUSY_SOFT = 1.60

/* PACE: how fast the music is, 0 (ambient) to 1 (hardstyle).
 *
 * "It should react fast or slow based on song." A single set of envelope
 * times cannot serve both: at 150 BPM with sixteenth-note 808s, hits arrive
 * every 100 ms while the release is 160 ms, so they never resolve -- measured
 * on phonk, the mountains sat at a mean of 1.57 against a club track's 1.14,
 * a permanently inflated blob that then pumped violently on top of itself.
 * The same constants on a slow track are exactly right, which is why calm
 * material already looked good.
 *
 * Pace is taken from the two things that actually define it: how fast the
 * beat is, and how densely events arrive. It shortens the releases and
 * stiffens the springs, so fast music gets crisp and separate hits and slow
 * music is left alone. */
const PACE_BPM_LO = 95
const PACE_BPM_HI = 165
const PACE_TAU = 2.5
/* ═══ THE BODY'S ROTATION ══════════════════════════════════════════════
   See the spin block at the end of step() for what each of these is for. */
/** Time constant of the body's angular inertia, seconds. */
const SPIN_INERTIA_S = 0.18
/** Minimum between two direction reversals, seconds. A reversal is a
 *  STRUCTURAL event; at anything less than this it reads as a stutter. */
const SPIN_FLIP_GAP_S = 7.5
/** How long a reversal TAKES, seconds: she slows to a stop over the first
 *  half and comes back the other way over the second. Traced at 120 fps, the
 *  inertia alone crossed zero in 25 ms -- a flip, not a turn. */
const SPIN_FLIP_S = 1.15
/**
 * The per-beat surge, as a FRACTION of the rate the music is already turning
 * her at -- not as an absolute rad/s.
 *
 * Additive, it was a fixed lump of rotation that arrived on every beat
 * regardless of how much rotation the material had earned. The legacy server
 * wire format carries no regions and no gate envelope, so its base rate is
 * small while its beats still fire at full strength: the surge then dominated
 * and that path turned her 1.81x as fast as the real one on identical music.
 * A quiet track has quiet beats and should surge quietly; proportional says
 * exactly that, and it cannot outrun a base it is a fraction of.
 */
const SPIN_KICK = 0.85
/**
 * ...capped here, so a dense passage cannot spin her up without bound.
 *
 * 0.70, from a sweep against the band-only source (Wallpaper Engine, which
 * publishes 64 pre-normalised bins and no raw magnitudes). Its beats arrive
 * with more accumulated strength than the capture path's, so it SATURATES
 * this cap where the capture path does not, and the rotation's swing came out
 * 1.86x the real path's against a 1.6x ceiling. The decay makes almost no
 * difference to that (1.86 at tau 0.22, 2.09 at 0.35); the cap makes all of
 * it (1.56 and 1.54 at the same two taus with this value). A surge of 70% of
 * the rate she is already turning at is still plainly a surge.
 */
const SPIN_KICK_MAX = 0.70
/** ...decaying with this time constant, seconds. */
const SPIN_KICK_TAU = 0.50
/** How hard a full-scale 808 glide steers her, rad/s... */
const SPIN_STEER = 0.30
/** ...and never more than this fraction of the base rate, so the steer can
 *  change her SPEED but never her direction. */
const SPIN_STEER_MAX_FRAC = 0.55
/** Semitones above BASSN_LO_HZ that map to the top of the bass register. */
const NOTE_PITCH_SPAN_ST = 30
/** ...smoothed with this time constant, seconds. */
const NOTE_PITCH_TAU = 0.28

/* ═══ WHAT THE MOUNTAINS ARE MADE OF ═══════════════════════════════════
   The terrain is a sum of six things, and they fall into two kinds:

     BODY     rb[SUB], floorV -- absolute band level, 30 ms attack / 160 ms
              release. On any music with a continuous low end this does not
              fall between kicks, so it is a PEDESTAL under the whole range.
     ARTICULATION / TRANSIENT -- subLead, thump, pop, snap. These are onset
              springs and time-domain envelopes; they fall to nothing between
              hits, and they are the part of the mountain that MOVES.

   Named here because the balance between the two is the single number that
   decides how alive the terrain looks. Measured on screen before they were
   split out, the mountains fell only to 41-59% of their peak between hits on
   every genre -- half a mountain, permanently, with a wobble on top. */
/* The lead term is itself a blend of two very different things, and this is
   where the mountains' liveliness actually lives:
     ARTIC     ra[SUB] -- the sub's onset envelope, 22 ms attack AND release.
               Falls to nothing between note attacks.
     SUSTAIN   subFast -- the sub's time-domain LEVEL. On a sustained 808 or a
               continuously-sounding bassline this is simply on, all the time,
               so every point of it is a pedestal under the terrain.
   Weighted toward sustain, the mountains track how much bass there IS;
   weighted toward articulation, they track when the bass HAPPENS. */

/* ═══ ...AND THE BALANCE FOLLOWS THE PACE OF THE MUSIC ═════════════════════
   "they actually need to go down faster when needed and shit like this,
    overall they need to be more erratic" -- and the operative words are WHEN
   NEEDED, because the calm sphere was called perfect and must stay that way.

   So every weight below is a PAIR, interpolated by `pace`, which measures how
   fast this music is (gentle 0.20, club 0.54, hardstyle 0.73, phonk 0.99 --
   measured). Slow material keeps the pedestal and stays smooth; fast material
   loses it and the mountains fall between every hit.

   Measured on the terrain channel, peak / trough / swing:

                    before              at the fast end
     club        1.82 / 0.62 / 1.21    1.97 / 0.51 / 1.46
     phonk       1.94 / 0.53 / 1.40    2.06 / 0.49 / 1.58
     hardstyle   1.74 / 0.38 / 1.35    1.89 / 0.32 / 1.56
     gentle      0.67 / 0.32 / 0.35    unchanged, by construction

   The peak rises slightly and the trough drops, so the SWING -- the part the
   eye actually sees move -- grows by a fifth on beat-driven material while
   calm music is left exactly alone. */
/** Below this pace nothing changes at all; gentle material sits at 0.20. */
const TERR_PACE_LO = 0.20
/** ...reaching the fast weights here. */
const TERR_PACE_HI = 0.95
/** Weight on the sub's onset envelope -- the part that moves. */
const TERR_ARTIC = 0.50
const TERR_ARTIC_FAST = 0.70
/** Weight on the sub's sustained level -- the part that sits. */
const TERR_SUSTAIN = 0.55
/** The articulation-led sub: onset envelope plus the fast time-domain one. */
const TERR_LEAD = 0.84
/** The sub's absolute BODY. A pedestal -- see above. */
const TERR_BODY = 0.30
const TERR_BODY_FAST = 0.06
/** The kick's own onset spring (30 ms to peak). Raised at pace to hold the
 *  PEAK where it was while the pedestal comes out from under it. */
const TERR_THUMP = 1.10
const TERR_THUMP_FAST = 1.52
/** The beat pulse. */
const TERR_POP = 0.66
/** The low/lo-mid floor, when there is no sub to lead with. Also a pedestal. */
const TERR_FLOOR = 0.72
const TERR_FLOOR_FAST = 0.26
/** The snare's onset spring, on material with no sub. */
const TERR_SNAP = 0.46

/** How much faster the region releases run at full pace. */
const PACE_REL_SPEEDUP = 2.1
/** ...and the body punch's minimum spacing at full pace, seconds. Rapid hits
 *  must not each throw the WHOLE BODY: "when it has to repeatedly grow and
 *  get smaller really fast looks goofy". The mountains still resolve every
 *  one of them -- it is only the body that rides the phrase instead. */
const PUNCH_GAP_SLOW = 0.10
const PUNCH_GAP_FAST = 0.26
/**
 * The beat FLASH decays on its own much faster than the beat spring. Left as
 * `pop * 0.9` it was the same signal as pop to three decimals (measured
 * correlation 1.000), so the two never told the eye anything different. A
 * flash is instant and gone; the swell is what lingers.
 */
const FLASH_TAU = 0.085
/**
 * When the source carries no per-region onsets -- the older SERVER capture
 * wire format (lib/ws.ts) -- they are recovered from rising edges in the
 * reconstructed region envelopes. Without this the snare and hat springs
 * never fire on that path and the event rate stays at zero, which leaves
 * rotation a constant and the surface flat: exactly the "it just sits there"
 * failure, reintroduced through the back door for anyone using server audio.
 */
const FB_RISE = 0.045
const FB_REFRACTORY = 0.075
/**
 * HEAT accumulates and dissipates; it is not an instantaneous reading. Giving
 * it the same fast low-end envelope `growth` uses made the two 0.977 apart --
 * the same channel drawn once as size and once as colour. A slow rise and a
 * slower fall is both physically apt for something described as heat and, by
 * being on a different TIMESCALE rather than a different frequency, genuinely
 * independent of every fast channel.
 */
/**
 * Shaping exponent on the bass note's articulation. Replaces a hard dead zone
 * that clamped everything under a fixed threshold to zero -- see the note on
 * `growth`. Above one, so a quiet bassline still reads quiet and she is not
 * left permanently inflated, but nothing is ever thrown away.
 */
const LOW_GAMMA = 1.5
const HEAT_RISE = 0.34
const HEAT_FALL = 1.30

/**
 * HER CLOCK IS NOT THE FRAME CLOCK.
 *
 * This used to advance once per rendered frame with whatever dt the renderer
 * had, and that made the RENDER RATE part of the mapping. Two separate ways:
 *
 *  1. SAMPLING. Every fast channel here is an event envelope a few tens of
 *     milliseconds long. Reading it once per frame at 20 fps means looking at
 *     a 40 ms decay every 50 ms, so most of it is simply never seen -- measured
 *     end to end, the low-end transient ran a mean of 0.252 at 20 fps against
 *     0.324 at 144 (-22%) and its swing 0.657 against 0.934 (-30%).
 *
 *  2. THE CLAMP. Sphere.tsx passes Math.min(clock.getDelta(), 0.05) so a stall
 *     cannot explode its physics, and the whole audio mapping was stepped with
 *     that same clamped value. Below 20 fps her clock therefore ran SLOWER
 *     THAN REAL TIME and nothing decayed as far as it should: at 10 fps the
 *     musical pulse read +78%, the low-end transient +53% and the mountains
 *     +26%, and the event rate pinned at 1.000 with no swing left at all.
 *
 * Together those are a visualiser whose reaction depends on how busy the
 * machine is -- weaker while the app is still starting up, stronger once it
 * settles, different again under load. Reported, exactly, as "before the 2
 * minutes reactions are too low, after that too high, and the longer I have
 * the app open the uglier it reacts".
 *
 * So: every continuous state below advances in fixed steps of at most
 * 1/EVENT_SUB_HZ second, and every value handed to the renderer is the frame's
 * TIME AVERAGE rather than the instant at its end. The average is exactly
 * frame-rate invariant -- a transient inside one frame contributes its whole
 * integral whether that frame is 7 ms or 100 ms long -- which is also what a
 * display physically does with something faster than its own refresh.
 */
const EVENT_SUB_HZ = 240
/** Ceiling on substeps, so a pathological dt (a restored tab, a long stall)
 *  cannot turn one call into thousands of iterations. Everything here has
 *  decayed to rest long before this many steps anyway. */
const EVENT_SUB_MAX = 64

/** Region index names, so the mapping below reads as music not as indices. */
const SUB = 0, LOW = 1, LOMID = 2, MID = 3, HIGH = 4, AIR = 5

/**
 * PRESENCE: how much of the mix actually lives in a region, [0,1].
 *
 * Onset STRENGTH cannot answer "how hard did that hit" on its own. It is a
 * normalised spectral-flux ratio, so it divides the level out on purpose --
 * and measured through the real analyser it saturates: on a club track the
 * low region's onsets read 1.000 every time, on a gentle acoustic one the
 * lo-mid and mid read 0.951 and 0.963, and on speech all four lower regions
 * read exactly 1.000. Every event, in every kind of music, arriving at
 * maximum. That is why "a very chilled song made the sphere react like it was
 * the end of the world": its plucks scored the same as a kick drum.
 *
 * The region's own BODY does distinguish them, and honestly: it is measured
 * after the AGC, so it describes the mix's SHAPE rather than its loudness
 * (the same track quieter has identical body). A club track sits at 0.711 in
 * the sub region, the gentle one at 0.364 and speech at 0.124. Scaling each
 * event by the presence of the region it landed in is therefore "no kick drum
 * in this music, no mountains", which is what mirroring the music means.
 */
const PRESENCE_MIN = 0.16
const PRESENCE_REF = 0.68
/**
 * Presence is deliberately SLOW -- it answers "what kind of record is this",
 * not "what is happening this instant".
 *
 * It also has to be slow to be correct. The impulses are decided before the
 * frame is advanced, so a presence read from a fast envelope is as stale as
 * the frame is long: at 144 fps it is 7 ms behind the kick that is about to
 * be scaled by it and at 10 fps it is 100 ms behind, which made the same kick
 * 22% smaller on a slow machine than on a fast one. Over these time constants
 * a hundred milliseconds of staleness moves it by a couple of per cent.
 */
/** Floor on the sub-presence weight applied to the SIZE channel. */
const SIZE_SUBW_MIN = 0.45
/**
 * ...and for the SUB region, from its SHARE of the frame's power rather than
 * from its body.
 *
 * `regionBody` is a display value, and the display window is 54 dB wide under
 * a gain that reaches +40 -- it is compressed on purpose, so it UNDERSTATES
 * how different two records are. Measured on the same four pieces: the body
 * ratio between a club track and a gentle acoustic one is 1.95, while the
 * ratio of what is actually in the sub region is 5.5. Since the whole point of
 * this gate is "does this record have a bass instrument in it", the
 * uncompressed measure is the right one, and being a ratio of same-frame
 * powers it is immune to the gain entirely.
 *
 * Only the sub region uses it. A power share is not comparable across
 * frequency -- a full-participant air region holds three thousandths of the
 * frame where the sub region holds seven tenths -- and for the five regions
 * above it the body already separates them correctly.
 */
const SUB_SHARE_LOG_LO = -1.35
const SUB_SHARE_LOG_SPAN = 1.20
const PRESENCE_ATK = 0.60
const PRESENCE_REL = 1.50
/** ...and how fast a region that comes BACK is present again (the owner: "bass doesn't get detected instantly if there
 *  wasn't bass for a while"): at PRESENCE_ATK its first kicks and bass notes counted for a sixth of themselves */
const PRESENCE_RETURN = 0.05

/**
 * RELATIVE DYNAMICS -- how loud this moment is inside THIS record.
 *
 * The AGC deletes the difference between a quiet record and a loud one, which
 * is what makes her behave the same at any volume. It cannot tell that apart
 * from a quiet PASSAGE inside a loud record, so it deletes those too, and a
 * breakdown arrives at the mapping looking exactly like the drop that follows
 * it. Measured across sparse intro -> full -> breakdown -> full, the mountains
 * read 1.25 in the breakdown and 1.15 in the drop: the stripped-back section
 * was the more violent one.
 *
 * AnalysisFrame.passage is the current loudness measured against the record's
 * own slow reference, so it is 0.75 for a quiet record and a loud one alike
 * and falls only when a passage is quieter than the record it is part of.
 * Normalised here so that "at the record's own level" is exactly 1.0 and
 * nothing changes for material without dynamics -- or for the server wire
 * format, which carries no passage at all.
 */
/**
 * SMOOTHED, and symmetrically, before anything uses it.
 *
 * The analyser measures this against a 400 ms momentary loudness, so it
 * ripples at the beat rate -- and the drive samples it once per rendered
 * frame, at whatever point after the beat that frame happens to land. At 144
 * fps that is within seven milliseconds of the kick and at 10 fps it can be a
 * hundred, by which time the momentary envelope has risen further: measured,
 * the beat impulse came out 6.8% larger at 10 fps purely from where the sample
 * fell. Relative dynamics is a structural quantity, not a per-beat one, so a
 * time constant longer than a bar removes the ripple and the sampling error
 * with it. Symmetric, so the filter is linear and its mean is exact at any
 * frame rate.
 */
const PASSAGE_TAU = 1.20
/** ...and how fast the passage is followed when it gets LOUDER (see where `pass` is stepped) */
const PASSAGE_ATK = 0.08
/** MUST equal analyserConstants' TG_USE_CONF. Above this (smoothed) grid
 * confidence the pulse follows the predictive tempo grid instead of raw
 * onsets; see the WHICH CLOCK block in step(). */
const TG_USE_CONF = 0.55
/** MUST equal analyserConstants' LOUD_PASSAGE_NEUTRAL (= -LOUD_REL_LO /
 *  LOUD_REL_SPAN). Not imported: this module deliberately has no imports at
 *  all, which is what lets the headless tests and the Python mirror drive it.
 *  verify_visualiser asserts the two agree, so they cannot drift apart. */
const PASSAGE_NEUTRAL = 0.75
const PASSAGE_MIN = 0.38
const PASSAGE_CEIL = 1.12
/**
 * How much of the sustained response survives on a fully FLAT spectrum.
 *
 * The analyser's `tone` channel is 1 on everything musical (its flatness
 * never exceeds ~0.022 against a 0.08 threshold -- see TONE_FLAT_LO), so on
 * music this multiplies everything by exactly 1.0 and is not part of the
 * calibration. On a structureless noise bed -- which the deliberately low
 * gate now lets through -- it is what stands between her and dancing to a
 * hair dryer: measured before it, a -50 dBFS bed held growth at 1.134, glow
 * at 0.440 and terrain at 0.404. The floor keeps a whisper of presence so a
 * bed reads as "there is sound" rather than as silence.
 */
const TONE_MIN = 0.06

export class VisualDrive {
  private b = 0; private m = 0; private t = 0; private l = 0
  private pb = 0; private pm = 0; private pt = 0; private pl = 0; private dy = 0
  private v = 0
  // the six regions: articulation (motion) and body (absolute presence)
  private readonly ra = new Float32Array(N_REG)
  private readonly rb = new Float32Array(N_REG)
  /**
   * Last seen value of each region's monotonic onset counter.
   *
   * The analyser produces one frame per HOP (93.75/s) while a renderer steps
   * at its own frame rate, so reading the per-hop `regionHit` array directly
   * fires the same onset twice at 120 fps and misses one in three at 30 --
   * measured as a 12% difference in mean size between the two, which is a
   * visualiser that behaves differently on a fast machine than a slow one.
   * The beat channel has always been a counter for this reason; these are the
   * same thing per region.
   */
  private readonly lastRC = new Float32Array(N_REG)
  private readonly lastRE = new Float64Array(N_REG)
  private haveRC = false
  private readonly lastAccum = new Float64Array(N_REG)
  private lastAccumT = -1
  /** per-frame region targets, computed once and then advanced in substeps */
  private readonly tgA = new Float32Array(N_REG)
  private readonly tgB = new Float32Array(N_REG)
  /** the frame's TIME AVERAGE of each region envelope -- what the mapping
   *  reads, so the result does not depend on where in the frame it looked */
  private readonly avRa = new Float32Array(N_REG)
  private readonly avRb = new Float32Array(N_REG)
  /** slow per-region presence, the scaler on every onset (see PRESENCE_REF) */
  private readonly presF = new Float32Array(N_REG)
  /** presF mapped through the presence curve; the scaler used by the mapping */
  private readonly prs = new Float32Array(N_REG)
  /** slow follower on the sub region's share of the frame's power */
  private shareF = 0
  private presPrimed = false
  private pass = PASSAGE_NEUTRAL
  private passPrimed = false
  private readonly fbPrev = new Float32Array(N_REG)   // fallback edge detect
  private readonly fbSince = new Float32Array(N_REG)
  private readonly fbHit = new Float32Array(N_REG)
  private heat = 0        // slow low-end accumulation (see HEAT_RISE)
  /* THE PUNCH SPRING. Stiffer and far more damped than the pulse: it rises
     in about 60 ms and is home again in a fifth of a second, which is what
     "grows and comes back really fast on beat" is. The pulse spring stays
     what it was -- the two together give the gesture a fast snap riding on a
     slower swell, which is how a real body moves to a beat. */
  private readonly punchS = new Spring(1300, 54, 46)
  /** a cymbal wash: slow to rise, long to fall */
  private readonly washS = new Spring(190, 21, 16)
  /** a struck tone: quick and small */
  private readonly plukS = new Spring(1500, 62, 34)
  /** a drop: enormous and unhurried */
  private readonly impS = new Spring(105, 13, 30)
  private sld = 0
  private ful = 0
  private crs = 0
  private bri = 0
  private wid = 0
  private grn = 0
  private blm = 0
  private tns = 0
  private hueCur = 0
  private hueTgt = 0
  private lastCrashC = -1
  private lastCrashA = -1
  private lastPluckC = -1
  private lastPluckA = -1
  private lastChordC = -1
  private lastDropC = -1
  private er = 0          // leaky event count -> "how busy is this"
  private erAge = 0       // seconds this stream has been filling `er`
  private flashE = 0      // sharp beat flash envelope, own decay
  private readonly pulse = new Spring(SPRING_K, SPRING_C, PULSE_VEL_MAX)
  private readonly thumpS = new Spring(1275, 57, THUMP_VEL_MAX)   // peaks in 30 ms
  private readonly swellS = new Spring(350, 34.4, SWELL_VEL_MAX)  // 55 ms: a swell
  private readonly snapS = new Spring(1330, 55, SNAP_VEL_MAX)     // 30 ms
  private readonly tickS = new Spring(1990, 62, TICK_VEL_MAX)     // 25 ms
  private lastBeat = -1
  private lastBeatAcc = -1
  private lastGrid = -1
  /** ON-TIME BEATS: the ears say how long until the next beat; the pulse fires that far ahead of the screen's own
   *  delay (and after the output device's, so a Bluetooth headset sees it when it hears it). The beat index fired
   *  early, so the counter's own arrival does not fire it twice; and the ears' time at the newest frame. */
  private beatLeadFired = -1
  private earsTime = -1
  private sinceEarsFrame = 0
  private bPhase = 0; private bBar = 0; private bCount = 0; private bLen = 0; private bConf = 0; private grooveS = 0
  /** THE FEET LAND WITH THE DRUMS (the lock block in step): where the kicks and snares she hears fall inside the
   *  predicted beat (a strength-weighted mean of their phase as a unit vector), the half beat the clock is moved by
   *  when they say it sits between them, how sure that makes the beat, and which beats of the last bars had a drum */
  private lockC = 0; private lockS = 0; private lockShift = 0; private syncS = 0; private flipP = 0
  private lockBpm = 0; private tempoAge = 0
  private capPh = -1; private capN = 0; private capClosed = -1; private capLen = 0
  private readonly slotMax = new Float32Array(4)
  private readonly slotMem = new Float32Array(4)
  private readonly slotSeen = new Uint8Array(4)
  /** THE BAR COMES BACK (see the bar block in step): the drums of the last two bars per 32nd, the bar's usual
   *  pattern, how alike each new bar has been to it */
  private readonly ring32 = new Float32Array(64)
  private readonly barPat = new Float32Array(32)
  /** ...and the usual pattern of every other bar (even, odd): half-time drums, a two-step, a live drummer's fill
   *  answer themselves every second bar, and against the bar just before they never looked alike */
  private readonly barPatAlt = [new Float32Array(32), new Float32Array(32)]
  private readonly barSeenAlt = new Uint8Array(2)
  private barClosed = -1; private barSeen = 0; private stabS = 0
  private lastGridAcc = -1
  private snAge = 9; private snAmp = 0; private lastSnN = -1; private lastSnS = 0; private lastCymN = -1; private kitSeen = 99
  /** where in the bar the snares land and how hard: per 8th of the bar, the last few bars' hits there (their strength,
   *  0 for a bar without one: snMem), this bar's (snHit), and the last bar closed into it */
  private readonly snMem = new Float64Array(8); private readonly snHit = new Float64Array(8); private snBar = -1
  private melY = 0.5; private melK = 0
  /** see DriveOut.beatAccent */
  private accentNow(): number {
    if (this.capPh < 0) return 1
    const m = Math.round(this.capN + this.capPh), sl = ((m % 4) + 4) % 4
    const mx = Math.max(this.slotMem[0], this.slotMem[1], this.slotMem[2], this.slotMem[3])
    return this.slotSeen[sl] >= 2 && mx > 1e-4 ? clamp01(this.slotMem[sl] / mx) : 1
  }
  private gcSm = 0            // smoothed grid confidence; see TG_USE_CONF
  private pace = 0            // how fast this music is; see PACE_BPM_LO
  private lastNoteC = -1
  private lastSectC = -1
  private noteFired = false
  private sectionFired = false
  private notePitchS = 0.5
  // the signed body rotation; see the spin block at the end of step()
  private spinDir = 1
  private spinVel = 0         // rad/s, integrated -- the body has inertia
  private spinKick = 0        // per-beat surge, decays
  private sinceFlip = 99
  private flipT = 99          // seconds into the current turn; see SPIN_FLIP_S
  private dropFired = false
  private lastChordA = -1
  private lastDropA = -1
  private voxI = 0
  private singS = 0
  private sylE = 0
  private lastSyl = -1
  private brE = 0
  private sincePunch = 9
  private lastSubFAcc = -1
  private primed = false

  /** Adopt the current levels so a remount does not start from zero (which
   *  read as "acts way less for a moment, then a lot more"). */
  seed(a: Partial<DriveInput> | null | undefined): void {
    if (!a) return
    this.b = a.bass || 0; this.m = a.mid || 0
    this.t = a.treble || 0; this.l = a.level || 0
    const rb = a.regionBody
    if (rb) for (let r = 0; r < N_REG; r++) this.rb[r] = rb[r] || 0
    this.lastBeat = a.beat || -1
    this.primed = true
  }

  reset(): void {
    this.b = this.m = this.t = this.l = 0
    this.pb = this.pm = this.pt = this.pl = this.dy = 0
    this.v = 0
    this.ra.fill(0); this.rb.fill(0)
    this.tgA.fill(0); this.tgB.fill(0)
    this.avRa.fill(0); this.avRb.fill(0)
    this.presF.fill(0); this.prs.fill(0); this.shareF = 0; this.presPrimed = false
    this.pass = PASSAGE_NEUTRAL; this.passPrimed = false
    this.er = 0; this.erAge = 0; this.flashE = 0; this.heat = 0
    this.punchS.reset(); this.washS.reset(); this.plukS.reset(); this.impS.reset()
    this.sld = 0; this.ful = 0; this.crs = 0
    this.bri = 0; this.wid = 0; this.grn = 0; this.blm = 0; this.tns = 0
    this.hueCur = 0; this.hueTgt = 0
    this.lastCrashC = -1; this.lastCrashA = -1; this.lastPluckC = -1
    this.lastPluckA = -1; this.lastChordC = -1; this.lastDropC = -1
    this.fbPrev.fill(0); this.fbSince.fill(1); this.fbHit.fill(0)
    this.lastRC.fill(0); this.lastRE.fill(0); this.haveRC = false
    this.lastAccum.fill(0); this.lastAccumT = -1
    this.pulse.reset(); this.thumpS.reset(); this.swellS.reset()
    this.snapS.reset(); this.tickS.reset()
    this.lastBeat = -1
    this.lastBeatAcc = -1
    this.lastGrid = -1
    this.lastGridAcc = -1
    this.gcSm = 0
    this.pace = 0
    this.lastNoteC = -1; this.lastSectC = -1
    this.noteFired = false; this.sectionFired = false
    this.notePitchS = 0.5
    this.spinDir = 1; this.spinVel = 0; this.spinKick = 0; this.sinceFlip = 99
    this.flipT = 99
    this.dropFired = false
    this.lastChordA = -1; this.lastDropA = -1; this.voxI = 0
    this.sincePunch = 9
    this.lastSubFAcc = -1
    this.primed = false
  }

  /**
   * dt: seconds since the last render frame -- REAL seconds, not a renderer's
   * clamped physics delta (see EVENT_SUB_HZ). a: the shared audioRef contents,
   * or null when audio is off (everything decays to rest). viz: taste knobs.
   */
  step(dt: number, a: Partial<DriveInput> | null | undefined, viz?: DriveViz): DriveOut {
    const z = viz || {}
    const g = (k: keyof DriveViz, d = 1) => {
      const val = z[k]
      return typeof val === 'number' && isFinite(val) ? val : d
    }
    const sens = g('sensitivity')

    const on = !!a
    // RELATIVE DYNAMICS: 1.0 at the record's own level, less in a breakdown,
    // a little more in a chorus. See PASSAGE_NEUTRAL.
    const passRaw = on && typeof a!.passage === 'number' ? clamp01(a!.passage) : PASSAGE_NEUTRAL
    if (!this.passPrimed && on) { this.pass = passRaw; this.passPrimed = true }
    else if (!on) { this.passPrimed = false }
    // up fast, down slow: the drop after a quiet build is LOUDER than the record and must hit at once (smoothed alike
    // both ways over 1.2 s, the first kicks after a drop came out at a quarter to a half of a kick; the owner: "bass
    // doesn't get detected instantly if there wasn't bass for a while")
    this.pass = env(this.pass, passRaw, PASSAGE_ATK, PASSAGE_TAU, dt)
    const dyn = Math.min(PASSAGE_CEIL,
      (PASSAGE_MIN + (1 - PASSAGE_MIN) * this.pass)
      / (PASSAGE_MIN + (1 - PASSAGE_MIN) * PASSAGE_NEUTRAL))
    // Structure gate: 1.0 on anything musical, TONE_MIN on flat noise. The
    // analyser smooths it (TONE_ATK/TONE_REL), so it is read directly here.
    const toneT = on && typeof a!.tone === 'number' ? clamp01(a!.tone) : 1
    const toneG = TONE_MIN + (1 - TONE_MIN) * toneT
    /* HOW AUDIBLE THE MIX IS RIGHT NOW. When the music stops dead, the slow
       integrators used to coast on their own time constants -- the event
       rate alone kept the rotation turning for 3-4 seconds after silence
       ("it takes a few good seconds for the sphere to stop"). While this is
       low the drains below run several times faster, so a hard stop reads
       as a stop within a fraction of a second. It is the GATE envelope, not
       loudness: quiet passages and breakdowns keep it at 1 and are
       untouched. Sources that do not carry it fall back to a coarse
       level-derived stand-in. */
    const gateE = on
      ? (typeof a!.gateEnv === 'number' ? clamp01(a!.gateEnv) : clamp01((a!.level || 0) * 12))
      : 0
    const audible = gateE > 0.4
    if (!this.primed && a) this.seed(a)

    // ---- events first: an onset is a discrete thing and must not be smoothed
    let beatFired = false
    const beatCount = on ? (a!.beat || 0) : this.lastBeat
    const bEnergy = on ? clamp01(a!.beatEnergy || 0) : 0
    // the LATCHED strength for the impulse: see AudioLevels.beatHit. Falls
    // back to the decaying envelope for sources that do not carry one.
    const bHit = on ? clamp01(typeof a!.beatHit === 'number' ? a!.beatHit : (a!.beatEnergy || 0)) : 0
    const voiceRaw = on ? clamp01(a!.voice || 0) : 0
    this.v = env(this.v, voiceRaw, 0.15, 0.40, dt)
    /* CLAMPED. The Voice ripple slider goes to 2.00 in Settings and this is a
       PROBABILITY, used as `1 - 0.6 * voice`, `1 - 0.7 * voice` and
       `1 - 0.5 * voice`. Above about 1.4 those go NEGATIVE: the low regions
       come out inverted and the beat spring is kicked backwards -- the sphere
       sucking inward on every beat of anything with a voice in it. The slider
       is meant to scale how much her speech VISUAL shows, not to be able to
       turn a suppression into an amplification of the opposite sign. */
    const voice = clamp01(this.v * g('voice'))
    /* THE EARS HEAR A BEAT: then `voice` is a singer or a rapper over music, not someone talking, and it must not
       hold the drums back (it used to: a voice over the kick erased the kick -- measured, 25% of a hip-hop song's
       kicks reached the sphere). The speech gate keeps its job where there is no beat. */
    const earsArr = on ? a!.ears : undefined
    const musicHere = earsArr ? clamp01((earsArr[EA.conf] - 0.15) * 3) : 0
    /* WHICH CLOCK DRIVES THE PULSE. When the tempo grid is confidently
       locked, its PREDICTIVE beats replace the raw onset stream here:
       steady like a listener's nod, immune to one missed kick, riding
       through a short break -- the difference between reacting to a song
       and moving with it. Confidence is smoothed so the source cannot
       flip-flop mid-bar, and BOTH counters are consumed every frame
       regardless, so a handover never double-fires a beat both clocks saw.
       Everything else (busy, the event rate, the region streams) stays on
       real onsets: how DENSE the music is remains a fact about onsets. */
    /* PACE (see PACE_BPM_LO): tempo when the grid knows it, event density
       always. Both, so that a slow track with a busy arrangement and a fast
       track with a sparse one both land where they should. Smoothed over
       seconds -- this is a property of the SONG, and it must not flicker
       between bars. */
    const bpmNow = on && typeof a!.bpm === 'number' ? a!.bpm : 0
    const paceBpm = bpmNow > 0
      ? clamp01((bpmNow - PACE_BPM_LO) / (PACE_BPM_HI - PACE_BPM_LO)) : 0
    const paceDen = clamp01(this.er / (RATE_REF * RATE_TAU * 1.15))
    /* DENSITY LEADS, tempo only reinforces. A source that cannot measure BPM
       (the Wallpaper Engine band feed) would otherwise compute a much lower
       pace than the capture path on the same music, run slower releases, and
       end up MORE dramatic than the real thing -- measured, its rotation
       swung 2.08x the capture path's. Density is available to every source,
       so every source now agrees. */
    const paceRaw = on ? clamp01(Math.max(paceDen, paceBpm * 0.80)) : 0
    this.pace = env(this.pace, paceRaw, PACE_TAU, PACE_TAU, dt)
    const relScale = 1 / (1 + this.pace * (PACE_REL_SPEEDUP - 1))

    /* The low-latency bass TARGET (time domain, one hop of latency, where the
       FFT articulation cannot be faster than its own window). The envelope is
       advanced inside the fixed-rate substep loop below and time-averaged,
       like every other envelope here -- advanced once per frame it was
       frame-rate dependent, and the suite caught it at once (terrain 4.3%
       adrift at 10 fps against a 2.5% budget). Its 14 ms attack is matched to
       the analysis hop: an envelope faster than the rate it is sampled at
       lands its peak differently on a 44.1 kHz device than on a 48 kHz one,
       which measured as a 10.3% difference in the mountains. */
    let subFastT = on && typeof a!.subFast === 'number' ? clamp01(a!.subFast) : 0
    // the TIME AVERAGE over the interval this frame actually covers, not
    // whichever hop happened to be the most recent one (see subFastAccum).
    // `dtAcc` is computed from accumTime further down; this uses the same
    // interval, one frame late, which is exact and costs nothing.
    const sfAcc = on && typeof a!.subFastAccum === 'number' ? a!.subFastAccum : -1
    if (sfAcc >= 0) {
      // lastAccumT still holds the PREVIOUS frame's analysis clock here (the
      // region block updates it further down), so this is exactly the audio
      // interval this render frame covers
      const accTNow = on && typeof a!.accumTime === 'number' ? a!.accumTime : -1
      const sfDt = accTNow >= 0 && this.lastAccumT >= 0 ? accTNow - this.lastAccumT : 0
      if (this.lastSubFAcc >= 0 && sfDt > 1e-6) {
        subFastT = clamp01((sfAcc - this.lastSubFAcc) / sfDt)
      }
      this.lastSubFAcc = sfAcc
    }

    const gConfRaw = on && typeof a!.gridConf === 'number' ? clamp01(a!.gridConf) : 0
    this.gcSm = env(this.gcSm, gConfRaw, 0.6, 1.2, dt)
    const gCount = on && typeof a!.gridBeat === 'number' ? a!.gridBeat : this.lastGrid
    const gAcc = on && typeof a!.gridAccum === 'number' ? a!.gridAccum : -1
    const useGrid = on && this.gcSm > TG_USE_CONF && gCount >= 0
    // More than one beat can land between two render frames -- at 30 fps a
    // 16th-note run does exactly that -- counted, then capped so a counter
    // reset cannot deliver a huge kick. ONE KICK EACH (see the spring's
    // velocity ceiling); the first observation of a counter primes silently.
    const rawMissed = on && this.lastBeat >= 0 && beatCount !== this.lastBeat
      ? Math.min(4, Math.max(1, beatCount - this.lastBeat)) : 0
    const gridMissed = on && this.lastGrid >= 0 && gCount !== this.lastGrid
      ? Math.min(4, Math.max(1, gCount - this.lastGrid)) : 0
    let missed = useGrid ? gridMissed : rawMissed
    /* THE PULSE ON THE BEAT, NOT AFTER IT. Measured: fired off the counter, the pulse reached the drive 12-17 ms
       after the true beat, and the screen adds ~20-35 ms more (past the ~45 ms at which a picture behind its sound
       is seen, ITU-R BT.1359). The ears predict the beat, so it fires early by the screen's delay minus the
       output's (BEAT_SCREEN_LEAD_S, a.outLatency): on time on speakers, later on a Bluetooth headset. */
    let leadFire = false
    if (earsArr) {
      const et = earsArr[EA.time]
      if (et !== this.earsTime) { this.earsTime = et; this.sinceEarsFrame = 0 } else this.sinceEarsFrame += dt
    }
    /* THE BEAT ON THE SCREEN (DriveOut.beatPhase): the ears' predicted beat, seen from the moment the picture now being
       drawn is shown (the screen's own delay, and what the frame hold left of the output's), so a body that moves on
       it lands on the beat as it is heard, with no wait for the beat to be detected first. */
    /* THE BEAT AS IT IS CAPTURED (no screen lead), moved by the lock's half beat: its running position in beats
       (capN + capPh) places each drum she hears inside its beat (the lock, in the hits block below), and each beat
       a quarter of a beat behind is closed into the memory of which beats of the bar carry a drum. */
    if (earsArr && earsArr[EA.bpm] > 0) {
      /* A NEW TEMPO IS A NEW GRID: everything learned on the old one (the half beat, where the drums sat, which beats
         carry one, the bar's pattern and how alike the bars were) is about beats that are no longer there. Measured:
         a clock that called a 100 bpm song 138 for its first seconds left a half-beat shift behind, and she danced
         between the beats for the rest of the song. */
      const bpmNow = earsArr[EA.bpm]
      if (!(this.lockBpm > 0) || Math.abs(bpmNow - this.lockBpm) > 0.04 * this.lockBpm) {
        this.lockBpm = bpmNow; this.tempoAge = 0
        this.lockShift = 0; this.lockC = 0; this.lockS = 0; this.flipP = 0; this.stabS = 0
        this.capPh = -1; this.capClosed = -1; this.slotSeen.fill(0); this.slotMax.fill(0); this.snMem.fill(0); this.snBar = -1
        this.barClosed = -1; this.barSeen = 0; this.ring32.fill(0); this.barPat.fill(0)
        this.barPatAlt[0].fill(0); this.barPatAlt[1].fill(0); this.barSeenAlt.fill(0)
      } else {
        this.lockBpm += 0.05 * (bpmNow - this.lockBpm)
        this.tempoAge += dt
      }
      this.capLen = 60 / earsArr[EA.bpm]
      let p = 1 - (earsArr[EA.untilBeat] - this.sinceEarsFrame) / this.capLen + this.lockShift
      p -= Math.floor(p)
      if (this.capPh >= 0 && p < this.capPh - 0.5) this.capN++
      this.capPh = p
      const closing = Math.floor(this.capN + p - 0.3)
      if (this.capClosed < 0 || closing - this.capClosed > 8) this.capClosed = closing
      for (let m = this.capClosed + 1; m <= closing; m++) {
        const s = ((m % 4) + 4) % 4
        this.slotMem[s] = this.slotSeen[s] ? this.slotMem[s] + 0.4 * (this.slotMax[s] - this.slotMem[s]) : this.slotMax[s]
        this.slotSeen[s] = Math.min(9, this.slotSeen[s] + 1)
        this.slotMax[s] = 0
      }
      this.capClosed = Math.max(this.capClosed, closing)
      /* THE BAR COMES BACK: is the clock's tempo the song's? Played in loops and bars, a song puts its drums in the
         same places of every bar: on the right tempo, bar after bar lands on the same 16ths, however syncopated
         (a montagem's 3-3-2 as much as a four-on-the-floor); on a wrong one (measured on the real songs: the clock
         said 137 bpm on a 100 bpm song, 173 on 113, 214 on 123) they drift through the bar and no two bars agree.
         Each bar, closed a little after it ends, is compared with the bar's usual pattern (cosine); how alike they
         keep being is how far her body can trust this beat. A bar with no drums (a breakdown) changes nothing.
         Per 32nd, not per 16th: a clock 1-2% off the song's tempo (measured on real drum & bass and artcore) keeps
         its 16ths alike for bars on end while its beats slide through the real ones; its 32nds do not. */
      const lastBar = Math.floor((this.capN + p - 4.15) / 4)
      if (this.barClosed < 0 || lastBar - this.barClosed > 4) this.barClosed = lastBar
      for (let b = this.barClosed + 1; b <= lastBar; b++) {
        const o = ((32 * b) % 64 + 64) % 64
        const alt = this.barPatAlt[((b % 2) + 2) % 2], altSeen = this.barSeenAlt[((b % 2) + 2) % 2]
        let dot = 0, nc = 0, np = 0, dot2 = 0, np2 = 0
        for (let j = 0; j < 32; j++) {
          const c = this.ring32[o + j]
          dot += c * this.barPat[j]; nc += c * c; np += this.barPat[j] * this.barPat[j]
          dot2 += c * alt[j]; np2 += alt[j] * alt[j]
        }
        if (nc > 1e-4) {
          // the first two bars compared ARE the measure (a person joins in after a bar or two, not after twenty
          // seconds: from zero, the average took ten bars to trust a steady phonk loop); after that, each bar counts.
          // Alike with the bar before OR the one two before (measured: real dubstep, drum & bass and trap had their
          // tempo right 90-100% of the time and were trusted 3-40% of it, their drums a two-bar figure)
          if (this.barSeen > 0 && np > 1e-6) {
            let sim = dot / Math.sqrt(nc * np)
            if (altSeen > 0 && np2 > 1e-6) sim = Math.max(sim, dot2 / Math.sqrt(nc * np2))
            this.stabS = this.barSeen === 1 ? sim : this.stabS + 0.35 * (sim - this.stabS)
          }
          for (let j = 0; j < 32; j++) {
            this.barPat[j] += (this.barSeen ? 0.3 : 1) * (this.ring32[o + j] - this.barPat[j])
            alt[j] += (altSeen ? 0.3 : 1) * (this.ring32[o + j] - alt[j])
          }
          this.barSeen = Math.min(99, this.barSeen + 1)
          this.barSeenAlt[((b % 2) + 2) % 2] = Math.min(99, altSeen + 1)
        }
        for (let j = 0; j < 32; j++) this.ring32[o + j] = 0
      }
      this.barClosed = Math.max(this.barClosed, lastBar)
    } else if (!earsArr) {
      this.capPh = -1; this.capClosed = -1; this.slotSeen.fill(0); this.snMem.fill(0); this.snBar = -1
      this.barClosed = -1; this.barSeen = 0; this.stabS = 0; this.ring32.fill(0); this.barPat.fill(0)
      this.barPatAlt[0].fill(0); this.barPatAlt[1].fill(0); this.barSeenAlt.fill(0)
      this.lockBpm = 0; this.tempoAge = 0
    }
    if (earsArr && earsArr[EA.bpm] > 0) {
      const len = 60 / earsArr[EA.bpm]
      const outL = on && typeof a!.outLatency === 'number' ? Math.max(0, Math.min(0.4, a!.outLatency)) : 0
      const until = earsArr[EA.untilBeat] - this.sinceEarsFrame - (BEAT_SCREEN_LEAD_S - outL)
      const p = 1 - until / len + this.lockShift
      const off = Math.floor(p)
      const ph = p - off
      if (ph < this.bPhase - 0.5) this.bCount++
      this.bPhase = ph
      this.bBar = (((earsArr[EA.barPos] + off) % 4) + 4) % 4
      this.bLen = len
      this.bConf = env(this.bConf, clamp01((earsArr[EA.conf] - 0.25) / 0.4), 0.3, 0.6, dt)
    } else {
      this.bConf = env(this.bConf, 0, 0.3, 0.6, dt)
      this.bPhase = (this.bPhase + (this.bLen > 0 ? dt / this.bLen : 0)) % 1
    }
    /* THE SNARE (the ears' own class: a noise burst with body, not any onset in the mids), only while a drum kit is
       playing: cymbals heard in the last 4 s and a beat the drums confirm. Measured on 10 real songs (2026-11-09) the
       class lands on the song's 16th-note grid (a snare, a clap, a rim; real hits), but on a solo piano it fired 178
       times on the hammers' noise, and a ring for a piano chord would tell the piano with a drum's gesture. */
    this.snAge += dt
    this.kitSeen += dt
    if (earsArr) {
      const cym = earsArr[EA.hatN] + earsArr[EA.crashN]
      if (this.lastCymN >= 0 && cym > this.lastCymN) this.kitSeen = 0
      this.lastCymN = cym
      const n = earsArr[EA.snareN], sAcc = earsArr[EA.snareS]
      /* ...AND WHERE THE SONG'S SNARE IS. Real snares come back to the same places of the bar (the backbeat, a
         half-time 3, a breakbeat's own places); the class's other hits (a wobble bass's noise, a busy hat) land
         anywhere, softer. Measured: 1.8 rings a beat on real dubstep, whose snare is once a bar, and a ring on every 8th
         of a drum & bass roll. So a hit rings only on an 8th of the bar that has had a hit in most of the last bars,
         as hard as the bar's hardest place: the song's own snare. */
      const pos = this.capLen > 0 && this.capPh >= 0 ? this.capN + this.capPh : -1
      if (pos >= 0) {
        const bar = Math.floor((pos - 0.25) / 4)
        if (this.snBar < 0 || bar - this.snBar > 4) { this.snBar = bar; this.snHit.fill(0) }
        for (let b = this.snBar + 1; b <= bar; b++) {
          for (let j = 0; j < 8; j++) this.snMem[j] += 0.3 * (this.snHit[j] - this.snMem[j])
          this.snHit.fill(0)
        }
        this.snBar = Math.max(this.snBar, bar)
      }
      if (this.lastSnN >= 0 && n > this.lastSnN && this.kitSeen < 4 && this.syncS > 0.35 && pos >= 0) {
        const at = pos - this.sinceEarsFrame / this.capLen      // the hit's own place (it came with the ears' frame)
        const e8 = Math.round(at * 2), slot = ((e8 % 8) + 8) % 8
        const near = Math.abs(at * 2 - e8) < 0.3
        const hit = clamp01((sAcc - this.lastSnS) / Math.max(1, n - this.lastSnN))
        if (near) this.snHit[slot] = Math.max(this.snHit[slot], hit)
        const top = Math.max(...this.snMem)
        const usual = near && top > 1e-3
          ? clamp01((this.snMem[slot] - 0.2) / 0.2) * clamp01((this.snMem[slot] / top - 0.6) / 0.25) : 0
        // one ring per hit: a flam or the class firing twice on one snare 50 ms apart made her surface stutter
        const amp = usual * clamp01(0.45 + 0.55 * hit)
        if (usual > 0 && (this.snAge > 0.12 || amp > this.snAmp * Math.exp(-this.snAge * 5) * 1.5)) {
          this.snAge = this.sinceEarsFrame
          this.snAmp = amp
        }
      }
      this.lastSnN = n; this.lastSnS = sAcc
      const melK = clamp01(earsArr[EA.melodyK] || 0)
      if (melK > 0) this.melY += (clamp01(earsArr[EA.melody] ?? 0.5) - this.melY) * (1 - Math.exp(-dt / 0.08))
      this.melK = env(this.melK, melK, 0.08, 0.45, dt)
    } else { this.lastSnN = -1; this.lastCymN = -1; this.melK = env(this.melK, 0, 0.08, 0.45, dt) }
    this.grooveS = env(this.grooveS, earsArr ? clamp01(earsArr[EA.pulse]) * clamp01(0.25 + 0.9 * earsArr[EA.energy]) * (earsArr[EA.breath] < 0.5 ? 1 : 0) : 0,
                       0.25, 0.9, dt)
    let slotExp = 1
    if (earsArr && useGrid) {
      const len = earsArr[EA.bpm] > 0 ? 60 / earsArr[EA.bpm] : 0
      // the next beat, on the clock as the lock has moved it (half a beat, when the drums say so)
      let untilNow = earsArr[EA.untilBeat] - this.sinceEarsFrame
      if (this.lockShift !== 0 && len > 0) { untilNow -= this.lockShift * len; while (untilNow <= -0.02) untilNow += len }
      const out = on && typeof a!.outLatency === 'number' ? Math.max(0, Math.min(0.4, a!.outLatency)) : 0
      const nextIdx = gCount + 1
      /* WHICH BEATS CARRY A DRUM. A pulse fired before its beat cannot wait to hear whether the beat has a drum on
         it; the bars before it say. Measured (1.26.1 against 1.25.2, 14 songs): pulsing every predicted beat moved
         her 2-4x as much on the beats where nothing plays (0.07-0.14 against 0.01-0.03), and her size followed how
         hard each beat was hit far less (r 0.37 against 0.53): it read as "she doesn't hear the song". The beat
         ahead is pulsed as strongly as its place in the bar has been hit lately, against the bar's strongest. */
      const nb = ((this.capN + 1) % 4 + 4) % 4
      const memMax = Math.max(this.slotMem[0], this.slotMem[1], this.slotMem[2], this.slotMem[3])
      if (this.slotSeen[nb] >= 2 && memMax > 1e-4) slotExp = clamp01(this.slotMem[nb] / memMax)
      // only a beat the sound marks is pulsed: none in a silence or the breath before a drop, none over a bare pad
      // (the clock keeps counting through them; measured: 32 pulses to nothing in one test song before this), none
      // on a clock the drums do not confirm, none on a beat of the bar that has had no drum lately
      const marked = (earsArr[EA.pulse] || 0) > 0.12 && earsArr[EA.breath] < 0.5 && this.syncS > 0.35 && slotExp > 0.3
      if (marked && untilNow <= BEAT_SCREEN_LEAD_S + BEAT_RISE_S - out && untilNow > -0.25 && this.beatLeadFired < nextIdx && earsArr[EA.bpm] > 0) {
        this.beatLeadFired = nextIdx
        leadFire = true
      }
      // the counter arriving for a beat already fired early is that same beat; on a clock moved by half a beat
      // the counter lands between the beats, so only the early fire pulses
      if (gridMissed > 0 && this.beatLeadFired >= gCount) missed = 0
      if (!marked || this.lockShift !== 0) missed = 0
      if (leadFire) missed = 1
    }
    if (missed > 0) {
      beatFired = true
      // the AVERAGE strength of the beats that actually arrived, from the
      // chosen clock's monotonic accumulator; `bHit` is only the last one's
      const acc = useGrid ? gAcc : (on && typeof a!.beatAccum === 'number' ? a!.beatAccum : -1)
      const lastAcc = useGrid ? this.lastGridAcc : this.lastBeatAcc
      // a predicted beat: as strong as its place in the bar has been hit lately (the one, the backbeat, an empty
      // beat), as the song is full here and as clearly as its sound marks its beats (a ballad's soft pulse, a drop's)
      const per = leadFire && earsArr
        ? (0.3 + 0.7 * slotExp) * (0.5 + 0.5 * clamp01(earsArr[EA.energy]))
          * (0.5 + 0.5 * clamp01(earsArr[EA.pulse]))
        : acc >= 0 && lastAcc >= 0 ? clamp01((acc - lastAcc) / missed) : bHit
      const imp = (0.5 + per) * PULSE_IMPULSE * g('beat') * sens * dyn * toneG
                  * (1 - 0.7 * voice * (1 - musicHere))
      /* THE BODY RIDES THE PHRASE, THE MOUNTAINS RIDE THE HITS.
         Every onset still throws terrain -- that is the point of the fast
         bass path above. But letting every one of them throw the WHOLE BODY
         is what "repeatedly grow and get smaller really fast looks goofy"
         describes: at six 808s a bar the sphere bounces four times a second
         and reads as a novelty toy. Hits arriving inside the minimum gap
         contribute proportionally less, so a dense run becomes one sustained
         swell with texture instead of four separate bounces -- and the gap
         itself widens with the pace, because that is when it happens. */
      const gapMin = PUNCH_GAP_SLOW + (PUNCH_GAP_FAST - PUNCH_GAP_SLOW) * this.pace
      const gapScale = clamp01(this.sincePunch / gapMin)
      for (let i = 0; i < missed; i++) {
        this.pulse.kick(imp, g('beat') * sens)
        this.punchS.kick((0.55 + per) * 30 * g('beat') * sens * dyn * toneG * gapScale,
                         g('beat') * sens)
      }
      if (gapScale > 0.25) this.sincePunch = 0
      // scaled by the BEAT PUNCH slider, like the spring it accompanies:
      // the flash is the most visible thing a beat does, so a user who
      // turns beat punch down and still gets full-strength flashes has a
      // slider that visibly does not work.
      const fl = Math.max(0.35, useGrid ? per : bHit) * (1 - 0.7 * voice * (1 - musicHere)) * clamp01(g('beat'))
      if (fl > this.flashE) this.flashE = fl
    }
    this.sincePunch += dt
    if (on) this.lastBeat = beatCount
    if (on && gCount >= 0) this.lastGrid = gCount
    if (on && typeof a!.beatAccum === 'number') this.lastBeatAcc = a!.beatAccum
    if (on && gAcc >= 0) this.lastGridAcc = gAcc
    // NOT decayed here: the fixed-rate loop below both decays it and
    // integrates it, so the frame a beat lands on reports the flash it
    // actually had instead of one already a whole frame old. At 20 fps that
    // alone was 45% of the flash thrown away before anything could see it.

    /* ---- WHAT IS PLAYING ------------------------------------------------
       The six regions say WHERE the energy is; these say what is making it.
       Every one is measured in the analyser (see the sound-class block in
       analyserConstants) and every one drives something no other channel
       does, so adding them widens what the sphere can show rather than
       piling more onto the same few dials. */
    const briT = on && typeof a!.brightness === 'number' ? clamp01(a!.brightness) : 0
    const widT = on && typeof a!.width === 'number' ? clamp01(a!.width) : 0
    const grnT = on && typeof a!.percussive === 'number' ? clamp01(a!.percussive) : 0
    const blmT = on && typeof a!.pad === 'number' ? clamp01(a!.pad) : 0
    const tnsT = on && typeof a!.riser === 'number' ? clamp01(a!.riser) : 0
    const sldT = on && typeof a!.glide === 'number'
      ? Math.max(-1, Math.min(1, a!.glide)) : 0
    const fulT = on && typeof a!.fullness === 'number' ? clamp01(a!.fullness) : 0
    const crsT = on && typeof a!.punchiness === 'number' ? clamp01(a!.punchiness) : 0
    this.sld = env(this.sld, sldT, 0.10, 0.30, dt)
    this.ful = env(this.ful, fulT, 0.50, 0.90, dt)
    this.crs = env(this.crs, crsT, 0.60, 1.10, dt)
    /* HOW HARD THE VOICE IS BEING USED. `voice` says whether this is speech;
       this says whether it is a murmur or a shout, from the vocal band's own
       pitch and press -- both ratios, so neither moves with the volume. */
    const voxT = on && typeof a!.voiceIntensity === 'number' ? clamp01(a!.voiceIntensity) : 0
    this.voxI = env(this.voxI, voxT, 0.10, 0.28, dt)
    // SINGING, SYLLABLES AND THE BREATH, from the ears (absent without them: these stay at rest)
    this.singS = env(this.singS, earsArr ? clamp01(earsArr[EA.voice]) : 0, 0.08, 0.35, dt)
    const sylN = earsArr ? earsArr[EA.sylN] : -1
    this.sylE *= Math.exp(-dt / 0.13)
    if (sylN >= 0) { if (this.lastSyl >= 0 && sylN > this.lastSyl) this.sylE = Math.max(this.sylE, 0.6 + 0.4 * this.singS); this.lastSyl = sylN }
    // (released as fast as it came: the drop that ends it must land on stillness, not on a breath still letting go)
    this.brE = env(this.brE, earsArr ? clamp01(earsArr[EA.breath]) : 0, 0.06, 0.05, dt)
    this.bri = env(this.bri, briT, 0.28, 0.55, dt)
    this.wid = env(this.wid, widT, 0.45, 0.90, dt)
    this.grn = env(this.grn, grnT, 0.12, 0.30, dt)
    this.blm = env(this.blm, blmT, 0.90, 1.60, dt)
    this.tns = env(this.tns, tnsT, 0.50, 1.10, dt)

    // the discrete ones, off their MONOTONIC COUNTERS -- never off a per-hop
    // boolean, which a renderer at any frame rate would sample and miss
    const crC = on && typeof a!.crashCount === 'number' ? a!.crashCount : -1
    const crA = on && typeof a!.crashAccum === 'number' ? a!.crashAccum : -1
    if (crC >= 0) {
      if (this.lastCrashC >= 0 && crC > this.lastCrashC) {
        const n = Math.min(3, crC - this.lastCrashC)
        const per = crA >= 0 && this.lastCrashA >= 0
          ? clamp01((crA - this.lastCrashA) / n) : 0.5
        for (let i = 0; i < n; i++) this.washS.kick((0.35 + per) * 13 * g('glow') * sens)
      }
      this.lastCrashC = crC
      if (crA >= 0) this.lastCrashA = crA
    }
    const plC = on && typeof a!.pluckCount === 'number' ? a!.pluckCount : -1
    const plA = on && typeof a!.pluckAccum === 'number' ? a!.pluckAccum : -1
    if (plC >= 0) {
      if (this.lastPluckC >= 0 && plC > this.lastPluckC) {
        const n = Math.min(4, plC - this.lastPluckC)
        const per = plA >= 0 && this.lastPluckA >= 0
          ? clamp01((plA - this.lastPluckA) / n) : 0.4
        for (let i = 0; i < n; i++) this.plukS.kick((0.30 + per) * 15 * g('shimmer') * sens)
      }
      this.lastPluckC = plC
      if (plA >= 0) this.lastPluckA = plA
    }
    /* THE BASS NOTE, off its counter for the same reason as every other
       discrete event: a renderer slower than the 94 Hz analysis rate would
       sample a per-hop boolean and miss notes outright, which on a walking
       bassline is most of them. */
    const bnC = on && typeof a!.bassNoteCount === 'number' ? a!.bassNoteCount : -1
    this.noteFired = false
    if (bnC >= 0) {
      if (this.lastNoteC >= 0 && bnC > this.lastNoteC) this.noteFired = true
      this.lastNoteC = bnC
    }
    const sC = on && typeof a!.sectionCount === 'number' ? a!.sectionCount : -1
    this.sectionFired = false
    if (sC >= 0) {
      if (this.lastSectC >= 0 && sC > this.lastSectC) this.sectionFired = true
      this.lastSectC = sC
    }
    /* Where the note sits in the bass register. Smoothed, because it steers
       the SHAPE of the mountains rather than their height, and a shape that
       snapped between notes would read as the terrain flickering. */
    const bn = on && typeof a!.bassNote === 'number' ? a!.bassNote : -1
    if (bn >= 0) {
      const pTgt = clamp01(bn / NOTE_PITCH_SPAN_ST)
      this.notePitchS += (pTgt - this.notePitchS) * (1 - Math.exp(-dt / NOTE_PITCH_TAU))
    }
    const drC = on && typeof a!.dropCount === 'number' ? a!.dropCount : -1
    const drA = on && typeof a!.dropAccum === 'number' ? a!.dropAccum : -1
    this.dropFired = false
    if (drC >= 0) {
      if (this.lastDropC >= 0 && drC > this.lastDropC) {
        /* HOW HARD IT DROPPED. This was a fixed impulse: the biggest drop of
           the night and a mild one back into a verse moved her by exactly the
           same amount. The strength is the ratio by which the low end's share
           of the frame jumped, so it is volume invariant -- see
           DROP_RATIO_FULL. The floor keeps a modest drop a real event. */
        const n = Math.min(2, drC - this.lastDropC)
        const per = drA >= 0 && this.lastDropA >= 0
          ? clamp01((drA - this.lastDropA) / n) : 0.5
        this.impS.kick((0.45 + per * 1.10) * 24 * g('beat') * sens)
        this.dropFired = true
      }
      this.lastDropC = drC
      if (drA >= 0) this.lastDropA = drA
    }
    // HARMONY -> HUE. A chord change rotates the palette by a fixed step, so
    // the colour follows the music's harmony instead of its loudness. The
    // step is irrational against a turn, so a progression never lands back
    // on the same colour by accident and the palette keeps travelling.
    const chA = on && typeof a!.chordAccum === 'number' ? a!.chordAccum : -1
    const chC = on && typeof a!.chordCount === 'number' ? a!.chordCount : -1
    if (chC >= 0) {
      if (this.lastChordC >= 0 && chC > this.lastChordC) {
        /* HOW FAR THE HARMONY MOVED. A fixed step rotated the palette by the
           same amount for a passing chord and for a key change. The strength
           is a cosine distance between two normalised chroma profiles, so it
           is volume invariant; the floor keeps every real change visible. */
        const n = Math.min(3, chC - this.lastChordC)
        const per = chA >= 0 && this.lastChordA >= 0
          ? clamp01((chA - this.lastChordA) / n) : 0.5
        this.hueTgt += 0.1327 * n * (0.55 + per * 0.90)
      }
      this.lastChordC = chC
      if (chA >= 0) this.lastChordA = chA
    }
    this.hueCur += (this.hueTgt - this.hueCur) * (1 - Math.exp(-dt / 0.55))
    /* WRAPPED, in step. Hue is periodic in one turn, so the pair can be
       shifted together without the glide seeing a discontinuity -- and left
       unwrapped this is an accumulator that grows for as long as the music
       plays, which is the precise shape of bug the rest of this file exists
       to have eliminated. */
    if (this.hueCur > 1 && this.hueTgt > 1) { this.hueCur -= 1; this.hueTgt -= 1 }

    // ---- the SNARE and HAT streams. These are the reason a kick and a hat no
    // longer cause the same thing. Both are separate onset detectors inside
    // their own frequency region (analyser RegionFlux), so they fire on
    // genuinely different events in the music.
    // ---- the body: smoothed absolutes
    const tb = on ? clamp01((a!.bass || 0) * sens) : 0
    const tm = on ? clamp01((a!.mid || 0) * sens) : 0
    const tt = on ? clamp01((a!.treble || 0) * sens) : 0
    const tl = on ? clamp01((a!.level || 0) * sens) * toneG : 0

    // ---- the motion: smoothed deviations. `sens` applies here too, so the
    // reactivity slider scales how hard she moves, not just how big she sits.
    const qb = on ? clamp01((a!.punchBass || 0) * sens) : 0
    const qm = on ? clamp01((a!.punchMid || 0) * sens) : 0
    const qt = on ? clamp01((a!.punchTreble || 0) * sens) : 0
    const ql = on ? clamp01((a!.punchLevel || 0) * sens) : 0
    const qd = on ? clamp01((a!.dynamics || 0) * sens) : 0

    // ---- THE SIX REGIONS ---------------------------------------------------
    // Articulation is each band's position inside its OWN recent dynamic
    // range, so a steady hi-hat swings the full 0..1 on every strike instead
    // of vanishing into its own baseline the way the contrast channel makes
    // it. When the source is the older server wire format the regions are
    // reconstructed from the three legacy groups: coarser, never dead.
    const rArt = on ? a!.regionArtic : undefined
    const rBody = on ? a!.regionBody : undefined
    const acc = on ? a!.regionAccum : undefined
    const accT = on && typeof a!.accumTime === 'number' ? a!.accumTime : -1
    // How much NEW audio has been analysed since this drive last stepped. Zero
    // when the renderer is running faster than the analyser, which is fine --
    // the instantaneous value is then already the whole story.
    const dtAcc = acc && accT >= 0 && this.lastAccumT >= 0 ? accT - this.lastAccumT : 0
    for (let r = 0; r < N_REG; r++) {
      if (rArt) {
        // The TIME AVERAGE over the interval this frame actually covers, not
        // whichever analysis hop happened to be the most recent one. Below
        // the hop rate a sampler misses transients outright; see regionAccum
        // in analyser.ts for what that cost. Falls back to the instantaneous
        // value on the first frame and whenever no new audio has arrived.
        let v = rArt[r] || 0
        if (acc && dtAcc > 1e-6) v = (acc[r] - this.lastAccum[r]) / dtAcc
        this.tgA[r] = clamp01(v * sens) * toneG
        this.tgB[r] = (rBody ? clamp01(rBody[r] || 0) : 0) * toneG
      } else if (on) {
        // legacy fallback: bass -> sub/low, mid -> lo-mid/mid, treble -> high/air
        const src = r <= LOW ? qb : r <= MID ? qm : qt
        const bod = r <= LOW ? this.b : r <= MID ? this.m : this.t
        this.tgA[r] = clamp01(src * (r === LOW || r === MID || r === AIR ? 0.85 : 1)) * toneG
        this.tgB[r] = bod * toneG
      } else { this.tgA[r] = 0; this.tgB[r] = 0 }
    }

    // ---- events per region, or reconstructed edges when the source has none
    //
    // `rc` is the monotonic counter; how many onsets landed in this region
    // since the last render frame is the DIFFERENCE, and `regionHit` supplies
    // the strength of the most recent one. Capped at three so a counter reset
    // (a re-share, a device change) cannot deliver one enormous impulse.
    const rc = on ? a!.regionCount : undefined
    const re = on ? a!.regionEnergy : undefined
    let hits = on ? a!.regionHit : undefined
    if (rc && hits) {
      if (!this.haveRC) {
        for (let r = 0; r < N_REG; r++) {
          this.lastRC[r] = rc[r] || 0
          this.lastRE[r] = re ? re[r] || 0 : 0
        }
        this.haveRC = true
        this.fbHit.fill(0)
      } else {
        for (let r = 0; r < N_REG; r++) {
          const cur = rc[r] || 0
          const n = cur - this.lastRC[r]
          this.lastRC[r] = cur
          if (re) {
            // The STRENGTH comes from the energy accumulator, not from the
            // per-hop `hit` array: that one is cleared every hop, so below the
            // hop rate a renderer knows an onset happened but not how hard,
            // and silently substitutes the floor. Capped at three onsets'
            // worth so a counter reset cannot land as one enormous impulse.
            const eCur = re[r] || 0
            const dE = eCur - this.lastRE[r]
            this.lastRE[r] = eCur
            this.fbHit[r] = n > 0 ? Math.min(3, dE) : 0
          } else {
            this.fbHit[r] = n > 0 ? (hits[r] || 0.12) * Math.min(3, n) : 0
          }
        }
      }
      // Rain and other impulsive broadband noise CAN produce coherent
      // region onsets; the structure gate applies to events exactly as it
      // does to the body. On music toneG is 1 and this is a no-op.
      if (toneG < 1) for (let r = 0; r < N_REG; r++) this.fbHit[r] *= toneG
      hits = this.fbHit
    } else if (on) {
      /* ANY source without counters, whether or not it also sends the per-hop
         `regionHit` array. It used to be `on && !hits`, which left a third
         case -- hits present, counters absent -- matching NEITHER branch, so
         the raw per-hop array was read at the render rate and the events were
         double-counted at 120 fps and dropped at 30. The screen-effects wire
         was exactly that case for its whole life. */
      // The legacy server wire format has no onsets of its own, so they are
      // recovered from rising edges. Detected against the region envelopes as
      // they stood at the END OF THE LAST FRAME: the envelopes for THIS frame
      // are advanced below, after the impulses have been decided, and a rise
      // measured one frame late is still the same rise.
      for (let r = 0; r < N_REG; r++) {
        this.fbSince[r] += dt
        const rise = this.ra[r] - this.fbPrev[r]
        this.fbPrev[r] = this.ra[r]
        if (rise > FB_RISE && this.fbSince[r] >= FB_REFRACTORY) {
          this.fbSince[r] = 0
          this.fbHit[r] = clamp01(rise * 6)
        } else {
          this.fbHit[r] = 0
        }
      }
      hits = this.fbHit
    }
    // PRESENCE, region by region: what happens in a region counts for as much
    // as there is of that region in the mix. See PRESENCE_REF -- without this a
    // soft pluck in a quiet acoustic track delivers a club kick's impulse,
    // because the flux ratio the strength comes from has the level divided out
    // of it by design and saturates on nearly everything.
    /* ...AT ONCE WHEN A REGION COMES BACK. The presence rises over PRESENCE_ATK (0.6 s) and fades over 1.5 s, so after
       a few seconds without bass the first kicks and bass notes of its return counted for a sixth of themselves
       (PRESENCE_MIN) and took up to a second to be whole -- the owner: "bass doesn't get detected instantly if there
       wasn't bass for a while". The region's level NOW counts at once (the held presence still carries it through the
       gaps between notes); a soft pluck stays soft, because its level is low either way. */
    for (let r = 0; r < N_REG; r++) {
      // a region coming back (its level now well over what its presence remembers) is present at once: the step
      // toward it here is this frame's share of a 50 ms rise (in real time, so every frame rate gets the same), and
      // the presence's own envelope below rises at that speed too while the return lasts. In steady music nothing
      // changes: measured, the old always-max of the two moved busy 3.5-4.8% between 10 and 144 fps and spun a
      // band-only source 1.9x the real one.
      const tg = this.tgB[r]
      const pf = tg > 2 * this.presF[r] + 0.05 ? this.presF[r] + (tg - this.presF[r]) * (1 - Math.exp(-dt / PRESENCE_RETURN)) : this.presF[r]
      this.prs[r] = PRESENCE_MIN + (1 - PRESENCE_MIN) * clamp01(pf / PRESENCE_REF)
    }
    // ...except the sub region, which answers to what is actually in the mix
    // there rather than to a display value. See SUB_SHARE_LOG_LO. Sources with
    // no share measurement (the older server wire format) keep the body one.
    const shareNow = on && a!.regionShare ? (a!.regionShare[SUB] || 0) : 0
    const shareP = shareNow > 2 * this.shareF + 1e-3 ? this.shareF + (shareNow - this.shareF) * (1 - Math.exp(-dt / PRESENCE_RETURN)) : this.shareF
    if (shareP > 0) {
      const lg = Math.log(Math.max(shareP, 1e-9)) / Math.LN10
      this.prs[SUB] = PRESENCE_MIN + (1 - PRESENCE_MIN)
        * clamp01((lg - SUB_SHARE_LOG_LO) / SUB_SHARE_LOG_SPAN)
    }
    let hitSum = 0
    /* THE HITS ARE THE ANALYSER'S REGION ONSETS, graded by strength, as they were through 1.25.2. 1.26 kicked the
       springs from the ears' per-class events instead (yes/no, sparse: a real kit's snare was rarely recognised, a
       bass line's notes almost never) and the owner saw it at once: "it was way better before". The ears keep what
       they are good at (the beat clock, the shape of the song, the voice); the body's hits stay continuous. */
    if (hits) {
      const pres = (r: number) => this.prs[r]
      // Speech is a chain of onsets and its syllables land in the low regions
      // (a vocal fundamental sits right in them), so without a hard speech
      // gate the mountains heave on every word -- measured, terrain swing on
      // pure speech went to 0.705 where the ceiling for "does not throw the
      // low end around" is 0.45. Fully suppressed by half-confidence speech.
      /* SUMMED, NOT MAXED, ACROSS THE PAIR OF REGIONS.
         Each of these three streams draws on two neighbouring regions, and
         combining them with Math.max threw away whichever was smaller. That
         is harmless when the two onsets land on different frames -- they then
         become two kicks anyway -- and destructive when they land on the
         same one, which is exactly what happens as the frame rate falls: a
         kick's sub and low onsets sit ten to thirty milliseconds apart, which
         is two frames at 144 fps and one at 30. Measured on a fixed 80 s of
         audio the spring received 307 kicks at 144 fps and 236 at 10, a
         23% loss of the low end purely from how fast the machine was drawing.
         Summing counts each onset once at every frame rate. */
      const speechGate = clamp01(1 - voice * 2 * (1 - musicHere))
      // ONE REGION EACH, no merging: the kick's fundamental drives the
      // mountains and the bass note drives the size, which is what the mapping
      // table says and what stops the two being one signal.
      const lowHit = (hits[SUB] || 0) * pres(SUB) * dyn
      if (lowHit > 0 && speechGate > 0) {
        this.thumpS.kick(lowHit * THUMP_IMPULSE * g('terrain') * sens * speechGate)
      }
      /* ...and the bass note has to be a BASS note. The low region spans
         109..295 Hz, which is a bass guitar's range and also a melody's, so on
         music with no bass instrument at all the tune itself was swelling her:
         measured, a gentle cue with nothing below 260 Hz moved size 0.77 as
         hard as a club track. Weighted by whether there is anything in the
         octave BELOW it, which is what tells a bass line from a tune. */
      const noteHit = (hits[LOW] || 0) * pres(LOW) * (0.20 + 0.80 * this.prs[SUB]) * dyn
      if (noteHit > 0 && speechGate > 0) {
        this.swellS.kick(noteHit * SWELL_IMPULSE * g('growth') * sens * speechGate)
      }
      const snareHit = ((hits[LOMID] || 0) + (hits[MID] || 0) * 0.7) * pres(LOMID) * dyn
      if (snareHit > 0) {
        this.snapS.kick(snareHit * SNAP_IMPULSE * sens * (1 - 0.5 * voice))
      }
      const hatHit = ((hits[AIR] || 0) + (hits[HIGH] || 0) * 0.8) * pres(AIR) * dyn
      if (hatHit > 0) this.tickS.kick(hatHit * TICK_IMPULSE * g('shimmer') * sens)
      /* THE LOCK: does the beat she dances to sit where the drums land? Each kick and snare is placed inside the
         predicted beat (on the clock as captured, less the ~13 ms the onset takes to be heard) and pulls a unit
         vector at its phase by its strength. Kicks and snares fall ON beats in nearly every song (the one, the
         backbeat; a syncopated kick is the exception), so the mean points at 0 when the clock is right, at half a
         beat when it is locked between them (measured on the real songs: a tempo agreed with the reference while
         three beats in four fell off it), and nowhere when the tempo itself is wrong. Its length is how far the
         body can trust the beat; half a beat out moves the clock by half a beat. */
      // the kick counts most: the mid regions also carry chord stabs, which a reggae skank or a house organ puts
      // squarely between the beats
      const drum = Math.min(2, lowHit + 0.6 * snareHit)
      if (drum > 0.02 && this.capLen > 0 && this.capPh >= 0) {
        const pos = this.capN + this.capPh - 0.013 / this.capLen
        const m = Math.round(pos), fr = pos - m
        if (Math.abs(fr) < 0.25) { const s = ((m % 4) + 4) % 4; this.slotMax[s] = Math.max(this.slotMax[s], drum) }
        // ...and in its 32nd of the bar (the bar block above compares the bars), half as much in the 32nds either side:
        // a hit a few ms off its usual place (a live hand, the clock's own correction) is the same hit, while a clock
        // 1-2% off the tempo still drifts whole 32nds within a few bars
        const g = Math.round(pos * 8), gi = ((g % 64) + 64) % 64
        this.ring32[gi] = Math.max(this.ring32[gi], drum)
        this.ring32[(gi + 1) % 64] = Math.max(this.ring32[(gi + 1) % 64], 0.5 * drum)
        this.ring32[(gi + 63) % 64] = Math.max(this.ring32[(gi + 63) % 64], 0.5 * drum)
        const k = 1 - Math.exp(-drum / 2.5)
        this.lockC += (Math.cos(2 * Math.PI * fr) - this.lockC) * k
        this.lockS += (Math.sin(2 * Math.PI * fr) - this.lockS) * k
        const coh = Math.hypot(this.lockC, this.lockS)
        // ...only once the drums have said so for a second: filmed, a clock still settling a few seconds into a
        // song flipped and flipped back, and two bounces in six landed between the beats
        if (this.flipP > 1 && this.tempoAge > 4 && coh > 0.45 && this.lockC < -0.6 * coh) {
          this.flipP = 0
          this.lockShift = this.lockShift === 0 ? 0.5 : 0
          this.lockC = -this.lockC; this.lockS = -this.lockS
          // the beats' positions move with the clock: a fresh count, and the memories of which beats carry a drum
          // and of the bar's pattern (how alike the bars have been stays: the tempo did not change)
          this.capPh = -1; this.capClosed = -1; this.slotSeen.fill(0); this.slotMax.fill(0); this.snMem.fill(0); this.snBar = -1
          this.barClosed = -1; this.barSeen = 0; this.ring32.fill(0); this.barPat.fill(0)
          this.barPatAlt[0].fill(0); this.barPatAlt[1].fill(0); this.barSeenAlt.fill(0)
        }
      }
      // The event RATE counts the same presence-weighted events, and is muted
      // by speech: measured on plain talking the raw count ran 20.4 against a
      // reference of 17, i.e. rotation pinned at maximum with zero swing for
      // as long as anybody was speaking.
      const voiceMute = clamp01(1 - voice * 1.4)
      for (let r = 0; r < N_REG; r++) hitSum += (hits[r] || 0) * pres(r) * voiceMute
    }
    {
      /* how far the body can trust the beat: how alike its bars keep being (the bar block), or, while that is still
         being learned, the drums landing squarely on it (the lock's length where its mean sits ON the beat: a
         four-on-the-floor says so within a bar). Without a beat both fade over a few seconds: a new song starts
         unsure, and she listens for a few bars before she dances, as a person does. */
      const hasBeat = !!earsArr && earsArr[EA.bpm] > 0
      if (!hasBeat) {
        const f = Math.exp(-dt / 4); this.lockC *= f; this.lockS *= f; this.stabS *= f
        if (!earsArr) this.lockShift = 0
      }
      const coh = Math.hypot(this.lockC, this.lockS)
      const onBeat = coh > 1e-6 ? clamp01(this.lockC / coh) : 0
      this.flipP = coh > 0.45 && this.lockC < -0.6 * coh ? this.flipP + dt : Math.max(0, this.flipP - 2 * dt)
      const bars = clamp01((this.stabS - 0.5) / 0.3)
      const lock = clamp01((coh * onBeat - 0.35) / 0.35)
      this.syncS = env(this.syncS, hasBeat ? Math.max(bars, lock) : 0, 0.6, 1.5, dt)
    }

    // ══ THE FIXED CLOCK ══════════════════════════════════════════════════
    // Everything above decided WHAT happened this frame. Everything below
    // advances her state through it in steps of at most 1/EVENT_SUB_HZ and
    // reports the frame's time average. See EVENT_SUB_HZ for why.
    const nSub = dt > 1e-9
      ? Math.max(1, Math.min(EVENT_SUB_MAX, Math.ceil(dt * EVENT_SUB_HZ)))
      : 1
    const subDt = dt > 1e-9 ? dt / nSub : 0
    const wSub = 1 / nSub
    let aB = 0, aM = 0, aT = 0, aL = 0
    let aPb = 0, aPm = 0, aPt = 0, aPl = 0, aDy = 0
    let aPop = 0, aThump = 0, aSwell = 0, aSnap = 0, aTick = 0, aFlash = 0
    let aPunch = 0, aWash = 0, aPluk = 0, aImp = 0, aSubLead = 0, aTerrain = 0
    let aHeat = 0, aEr = 0, aShim = 0
    this.avRa.fill(0)
    this.avRb.fill(0)
    // the events arrived during the interval that has just elapsed, so they
    // are credited once, at its start, and then decay across it
    // primed on the first frame that carries audio, so she is not muted for
    // a whole PRESENCE_ATK every time the music starts
    const shareRaw = on && a!.regionShare ? (a!.regionShare[SUB] || 0) : 0
    if (!this.presPrimed && on) {
      for (let r = 0; r < N_REG; r++) this.presF[r] = this.tgB[r]
      this.shareF = shareRaw
      this.presPrimed = true
    } else if (!on) {
      this.presPrimed = false
      this.erAge = 0
    }
    /* Vocal energy landing in the low bands is a fundamental, not a
       bassline, so it must not drive the mountains. Hoisted above the
       fixed-rate loop because the loop now assembles the terrain itself. */
    const lowGate = 1 - 0.6 * voice
    // frame-constant multipliers the per-substep terrain assembly needs
    const subWc = SIZE_SUBW_MIN + (1 - SIZE_SUBW_MIN) * this.prs[SUB]
    const noSubC = clamp01((0.30 - this.prs[SUB]) / 0.28)
    const gTerr = g('terrain')
    /* The terrain's balance, interpolated by pace. Frame-constant, so it can
       be hoisted out of the substep loop like every other gate. */
    const pMix = clamp01((this.pace - TERR_PACE_LO) / (TERR_PACE_HI - TERR_PACE_LO))
    const wArtic = TERR_ARTIC + (TERR_ARTIC_FAST - TERR_ARTIC) * pMix
    const wBody = TERR_BODY + (TERR_BODY_FAST - TERR_BODY) * pMix
    const wThump = TERR_THUMP + (TERR_THUMP_FAST - TERR_THUMP) * pMix
    const wFloor = TERR_FLOOR + (TERR_FLOOR_FAST - TERR_FLOOR) * pMix
    const erDecay = Math.exp(-subDt / (audible ? RATE_TAU : RATE_STOP_TAU))
    const flDecay = Math.exp(-subDt / FLASH_TAU)
    this.er += hitSum
    if (on) this.erAge += dt
    for (let i = 0; i < nSub; i++) {
      this.b = env(this.b, tb, BODY_ATK, BODY_REL, subDt)
      this.m = env(this.m, tm, BODY_ATK + 0.01, BODY_REL, subDt)
      this.t = env(this.t, tt, BODY_ATK, BODY_REL - 0.05, subDt)
      this.l = env(this.l, tl, BODY_ATK + 0.01, BODY_REL - 0.02, subDt)
      this.pb = env(this.pb, qb, PUNCH_ATK, PUNCH_REL, subDt)
      this.pm = env(this.pm, qm, PUNCH_ATK, PUNCH_REL, subDt)
      this.pt = env(this.pt, qt, PUNCH_ATK, PUNCH_REL - 0.02, subDt)
      this.pl = env(this.pl, ql, PUNCH_ATK, PUNCH_REL, subDt)
      this.dy = env(this.dy, qd, PUNCH_ATK, PUNCH_REL, subDt)
      aB += this.b; aM += this.m; aT += this.t; aL += this.l
      aPb += this.pb; aPm += this.pm; aPt += this.pt; aPl += this.pl; aDy += this.dy
      for (let r = 0; r < N_REG; r++) {
        const atk = rArt ? REG_ATK[r] : REG_ATK_LEGACY[r]
        // FASTER RELEASE ON FASTER MUSIC (see PACE_BPM_LO). The attack is
        // already as fast as the analysis allows; it is the fall that has to
        // get out of the way so the next hit lands on a clean surface.
        const rel = (rArt ? REG_REL[r] : REG_REL_LEGACY[r]) * relScale
        this.ra[r] = env(this.ra[r], this.tgA[r], atk, rel, subDt)
        this.rb[r] = env(this.rb[r], this.tgB[r], BODY_ATK, BODY_REL * relScale, subDt)
        this.presF[r] = env(this.presF[r], this.tgB[r], this.tgB[r] > 2 * this.presF[r] + 0.05 ? PRESENCE_RETURN : PRESENCE_ATK, PRESENCE_REL, subDt)
        if (r === SUB) this.shareF = env(this.shareF, shareRaw, shareRaw > 2 * this.shareF + 1e-3 ? PRESENCE_RETURN : PRESENCE_ATK, PRESENCE_REL, subDt)
        this.avRa[r] += this.ra[r]
        this.avRb[r] += this.rb[r]
      }
      // HEAT is a slow accumulation of the low end; it needs the region
      // envelopes of THIS substep, which is why it lives in here.
      const hTarget = clamp01(this.ra[SUB] * 0.55 + this.ra[LOW] * 0.45)
      this.heat = env(this.heat, hTarget, HEAT_RISE, audible ? HEAT_FALL : 0.30, subDt)
      /* NO SECOND ENVELOPE. The analyser already shapes this one at a fixed
         94 Hz with its own attack and release; running another 14 ms envelope
         here on a value held constant for the whole frame made the result
         depend on the frame length -- at 10 fps it converged fully inside one
         frame, at 144 it barely moved, and the mountains came out 4.2% apart.
         The interval AVERAGE is already the exact reconstruction; use it. */
      /* THE MAX IS TAKEN PER SUBSTEP, NOT ON THE AVERAGES. max() is a
         non-linearity, and max(mean(a), mean(b)) is not mean(max(a, b)): the
         two signals cross inside a single frame, so on a 100 ms frame the
         crossing was averaged away and the mountains came out 3.4% smaller
         at 10 fps than at 144. Same rule as the spring ceilings above --
         apply the non-linearity to the signal, then average. */
      aSubLead += Math.max(this.ra[SUB], subFastT)
      aHeat += this.heat
      // clamped HERE, not after averaging: see the note on the spring
      // ceilings below. The air band spends part of every cymbal above the
      // ceiling, and trimming the average instead of the signal made this
      // 4.5% larger on a fast machine than on a slow one.
      aShim += clamp01(this.ra[AIR] * 1.05)
      aFlash += this.flashE
      this.flashE *= flDecay
      aEr += this.er
      this.er *= erDecay
      // CLAMPED BEFORE AVERAGING. A ceiling is a non-linearity, and averaging
      // first then clipping is not the same operation as clipping the real
      // signal and averaging that: a hard kick spends part of its ring above
      // 1.25 at 144 fps and gets trimmed, while the same kick averaged over a
      // 100 ms frame never reaches the ceiling at all and keeps everything.
      // Measured, that alone left the low-end transient 22% bigger on a slow
      // machine than on a fast one after everything else had been made exact.
      aPunch += clamp(this.punchS.advance(subDt), 0, 1.3)
      aWash += clamp(this.washS.advance(subDt), 0, 1.2)
      aPluk += clamp(this.plukS.advance(subDt), 0, 1.1)
      aImp += clamp(this.impS.advance(subDt), 0, 1.3)
      const popV = clamp(this.pulse.advance(subDt), 0, 1.4)
      const thumpV = clamp(this.thumpS.advance(subDt), 0, 1.25)
      const swellV = clamp(this.swellS.advance(subDt), 0, 1.20)
      const snapV = clamp(this.snapS.advance(subDt), 0, 1.2)
      aPop += popV
      aThump += thumpV
      aSwell += swellV
      aSnap += snapV
      aTick += clamp(this.tickS.advance(subDt), 0, 1.0)

      /* ═══ THE MOUNTAINS ARE ASSEMBLED AND COMPRESSED HERE, PER SUBSTEP ═══
         `softKnee` is a compressor, and a compressor applied to a frame
         AVERAGE is not the same operation as compressing the signal and
         averaging that: how much of the signal sits above the knee depends
         on the frame length. Measured after the springs were made three
         times faster -- which sharpened every peak and pushed more of it
         into the knee -- the mountains came out 3.6% larger at 10 fps than
         at 144 while every one of their ingredients was exact to 0.6%. The
         gates are all frame-constant, so the whole assembly can happen in
         here where the signal actually lives. Same rule as the spring
         ceilings above: apply the non-linearity to the signal, then
         average. */
      /* A BLEND, NOT A MAX. max() against a value that is constant for the
         whole frame throws away that value's own peaks inside the frame --
         the last 3% of frame-rate dependence lived exactly there. A sum is
         linear, so it averages exactly at any frame rate, and it is the
         better shape anyway: the time-domain envelope rises first and
         carries the leading edge, the articulation carries the body behind
         it, and neither can suppress the other. */
      const subLeadV = clamp01((this.ra[SUB] * wArtic + subFastT * TERR_SUSTAIN)
        * lowGate * this.prs[SUB] * dyn * toneG)
      const lowV = clamp01(this.ra[LOW] * lowGate * this.prs[LOW] * dyn * subWc)
      const loMidV = clamp01(this.ra[LOMID])
      const floorV = Math.max(lowV, loMidV * 0.75)
      const rawT = (subLeadV * TERR_LEAD
                    + this.rb[SUB] * lowGate * dyn * wBody
                    + thumpV * wThump
                    + popV * TERR_POP * this.prs[SUB]
                    + (floorV * wFloor + snapV * TERR_SNAP) * noSubC * lowGate * toneG) * gTerr
      aTerrain += softKnee(rawT, TERRAIN_KNEE, TERRAIN_CEIL)
      if (!audible) {
        const cf2 = Math.exp(-subDt / 0.30)
        this.punchS.calm(cf2); this.washS.calm(cf2)
        this.plukS.calm(cf2); this.impS.calm(cf2)
      }
      if (!audible) {
        // the hard-stop drain: a spring mid-ring keeps ringing for its own
        // second after the music has stopped dead (see Spring.calm)
        const calmF = Math.exp(-subDt / 0.30)
        this.pulse.calm(calmF); this.thumpS.calm(calmF); this.swellS.calm(calmF)
        this.snapS.calm(calmF); this.tickS.calm(calmF)
      }
    }
    if (this.er < 1e-6) this.er = 0
    if (this.flashE < 1e-6) this.flashE = 0
    aB *= wSub; aM *= wSub; aT *= wSub; aL *= wSub
    aPb *= wSub; aPm *= wSub; aPt *= wSub; aPl *= wSub; aDy *= wSub
    aHeat *= wSub; aEr *= wSub; aFlash *= wSub; aShim *= wSub
    for (let r = 0; r < N_REG; r++) { this.avRa[r] *= wSub; this.avRb[r] *= wSub }

    const subLeadAvg = aSubLead * wSub
    const punch = aPunch * wSub
    const wash = aWash * wSub
    const sparkle = aPluk * wSub
    const impact = aImp * wSub
    const pop = aPop * wSub
    const thump = aThump * wSub
    const swell = aSwell * wSub
    const snap = aSnap * wSub
    const tick = aTick * wSub
    // ...and the event RATE. Every one of the four springs, and this, used to
    // ignore the reactivity slider entirely -- and since the mapping was
    // rebalanced onto events, that left the slider controlling a minority of
    // the response. Measured before this: rotation sat at 0.915 whether
    // sensitivity was 0.3, 1.0 or 3.0. Reported, exactly, as "tried lowering
    // sensitivity, but it did nothing".
    /* DIVIDED BY THE CAPACITY THE ACCUMULATOR HAS HAD TIME TO REACH, not by
       its asymptotic one. For a steady event rate r the leaky count is
       r * TAU * (1 - e^(-t/TAU)), so for the first few seconds of a stream
       the old normalisation read the fill-up as the music being sparse:
       measured from a capture attaching mid-track, busy averaged -42% and
       rotation -33% over the first three seconds -- she joined every track
       half asleep. Dividing by the same (1 - e^(-t/TAU)) makes the estimate
       unbiased from the first detected event; the floor keeps the first
       fraction of a second from amplifying one early hit into a spike. */
    const erFill = Math.max(0.30, 1 - Math.exp(-this.erAge / RATE_TAU))
    const busyRaw = (aEr / (RATE_REF * RATE_TAU * erFill)) * sens
    // asymptotic above the knee, identity below it (see BUSY_KNEE)
    const busy = busyRaw <= BUSY_KNEE
      ? Math.max(0, busyRaw)
      : BUSY_KNEE + (1 - BUSY_KNEE) * (1 - Math.exp(-(busyRaw - BUSY_KNEE) / BUSY_SOFT))

    if (acc && accT >= 0) {
      for (let r = 0; r < N_REG; r++) this.lastAccum[r] = acc[r]
      this.lastAccumT = accT
    }

    // ---- speech guard. Vocal energy landing in the low bands is a
    // fundamental, not a bassline, so it must not drive the mountains.
    // (lowGate is computed before the fixed-rate loop; see there)
    /* THE SAME PRESENCE RULE ON THE SUSTAINED PART, not only on the onsets.
       Articulation is a position inside a band's own recent range, so a track
       whose low end is one soft note every two seconds swings that range just
       as fully as one with a kick drum in it -- measured, the sub region's
       articulation swung 0.586 on a gentle acoustic piece against 0.552 on a
       club track, i.e. MORE. That is the whole of "played a very chilled song
       and the sphere was reacting like it was the end of the world": nothing
       downstream could tell that there was no bass to react to. */
    // ...and every one of them scaled by RELATIVE DYNAMICS, so a breakdown is
    // calmer than the drop it leads into instead of louder than it.
    /* SIZE ANSWERS TO THE SUB REGION TOO, but as a WEIGHT rather than as a
       term of its own. Adding the sub body straight into `growth` did separate
       a bass-heavy record from a bass-light one -- and made growth and terrain
       0.930 correlated, because terrain carries the same body at twice the
       weight. This is the slow presence FIGURE instead: near-constant within a
       record, so it moves size and terrain apart rather than together, and it
       still answers the question that matters ("is there a bass instrument in
       this music at all"). */
    const subW = SIZE_SUBW_MIN + (1 - SIZE_SUBW_MIN) * this.prs[SUB]
    // CLAMPED: these six are published as "each band's position in its own
    // range", which is a [0,1] quantity, and the relative-dynamics factor can
    // reach 1.12 -- so without this they quietly break their own contract on
    // loud passages and hand a renderer a value it was told could not arrive.
    const sub = clamp01(this.avRa[SUB] * lowGate * this.prs[SUB] * dyn)
    const low = clamp01(this.avRa[LOW] * lowGate * this.prs[LOW] * dyn * subW)
    /* THE UPPER REGIONS ARE NOT SCALED BY IT, deliberately.
       Relative dynamics exist so a breakdown is calmer than the drop it leads
       into, and the low end needs telling because the AGC has just lifted it.
       The regions above it need no telling: when the arrangement thins out
       they empty out on their own. Scaling them too would be counting the same
       fact twice -- and, because it is one factor multiplying every channel at
       once, it measurably pushed the mean pairwise correlation between the
       nine visual outputs from 0.532 to 0.565, which is the clustering this
       whole mapping was rebuilt to get rid of. */
    const loMid = clamp01(this.avRa[LOMID])
    const midR = clamp01(this.avRa[MID])
    const high = clamp01(this.avRa[HIGH])
    const air = clamp01(this.avRa[AIR])
    const subBody = this.avRb[SUB] * lowGate * dyn
    const lowBody = this.avRb[LOW] * lowGate * dyn * subW

    // ═════════════════════════════════════════════════════════════════════
    //  THE MAPPING. Read the column, not the row: each visual output is
    //  owned by ONE part of the spectrum, and the overlaps are deliberate
    //  and small.
    //
    //    output    owned by                       deliberately NOT
    //    -------   ----------------------------   ---------------------
    //    terrain   sub  (kick fundamental)        mid, high, air
    //    growth    low  (bass notes)              air, dynamics
    //    hot       sub + pulse                    everything above 300 Hz
    //    churn     lo-mid (snare body, guitars)   the beat
    //    glow      mid  (vocals, the melody)      the beat, the bass
    //    shimmer   air  (hats, cymbals)           the beat, the bass
    //    rim       high (presence, crack)         the beat, the bass
    //    spin      air + high (perceived speed)   dynamics, the beat
    //    flash     the pulse alone
    //
    //  Before this, `dynamics` (one broadband number) fed growth, glow, rim,
    //  spin and churn, and the beat spring fed seven of the nine. Measured
    //  mean pairwise correlation between the outputs was 0.763, with
    //  glow~rim and flash~pop at 1.000 -- ten dials driven by three signals.
    //  That is what "all clustered on the same shit" was.
    // ═════════════════════════════════════════════════════════════════════

    // SIZE is the BASS NOTE. Not the kick -- the kick owns terrain, and having
    // both meant growth and terrain measured 0.959 apart, i.e. one channel.
    //
    // EXPANDED around its own resting point. Articulation is a position inside
    // a range, so a bassline that is simply present sits near the middle of it
    // and reads as a permanent 30% inflation with a small wobble on top --
    // which is a still object, the thing this whole round is about. Taking the
    // swing ABOVE rest instead means she rests at her own size and the bass
    // pushes her out of it, so the same signal buys visible movement rather
    // than a bigger idle.
    //
    // ══ SIZE ═══════════════════════════════════════════════════════════
    //
    // "Sustained bass kills reactivity ... the sphere reacts perfectly when
    // bass is weak or non-existent." It did, and by two separate mechanisms
    // that both pointed the same way -- the more bass, the less it moved.
    //
    // FIRST, a hard dead zone. This used to expand `low` around a fixed
    // resting point, clamping anything under it to zero. But articulation is
    // a position inside a band's OWN recent range, and a HELD note has almost
    // no range -- measured, the low region's articulation falls from 0.353
    // under light bass to 0.089 under a crushing one. So the threshold ate
    // 96..100% of the signal at exactly the moments there was most bass:
    // growth's swing collapsed from 0.283 to 0.048, an 83% loss. A smooth
    // power curve keeps small values small without ever clamping them out.
    //
    // SECOND, and the reason there is a BODY term with real weight now:
    // sustained bass is genuinely present even when it is not articulating,
    // and the absolute region level is what still knows that. Transient and
    // sustained both drive size, so a held bass swells her and a kick punches
    // on top of the swell instead of instead of it.
    // Both low terms are already weighted by SIZE_SUBW_MIN above, which is
    // what stops a chill acoustic record making her BIGGER than a club one:
    // articulation is a position inside a band's own range, and a plucked
    // acoustic bass note has far more of it than a sustained club bassline
    // (measured 0.609 against 0.389), so before that weight the gentle track
    // won on mean size, 1.289 to 1.264.
    /* Weighted toward the low end's TRANSIENT rather than its articulation.
       Articulation is a position inside a band's own range, and a plucked
       acoustic bass note has far more range than a sustained club bassline
       -- measured, the low region articulated 0.530 of swing on a gentle track
       against 0.433 on a club one -- so leaning on it made the chill record
       pulse in size as hard as the loud one. The low-end ONSET does not have
       that problem: 0.477 against 0.923, which is the way round the ear
       expects. */
    const lowSwing = Math.pow(low, LOW_GAMMA)
    /* ...PLUS A BREATH THAT DOES NOT NEED A BASS GUITAR.
       Every term above belongs to the low end, which is correct for the
       music that HAS one and leaves everything else motionless: measured on
       string chamber music, growth moved by 0.04 peak-to-peak -- a sphere
       that does not change size at all while a quartet plays. `dynamics` is
       the broadband deviation channel, so it swells with a crescendo on any
       instrumentation, and `bloom` is sustained harmony, which is exactly
       what that music is made of. Small enough that a club track (dynamics
       compressed, bloom 0.12) barely notices. */
    /* A RESCUE, NOT A SECOND CHANNEL. As `1 - presence` this faded in
       gradually, so material with a PARTIAL low end -- a soft acoustic piece
       with a hint of body -- collected the fallback on top of the real thing
       and ended up moving at 61% of a club track's total energy, with its
       beat pulse actually EQUAL to one. That is the over-reaction on chill
       music this whole mapping was rebuilt to remove. Gated sharply instead:
       full only when there is essentially no sub at all (a string quartet),
       nothing at all by the time a kick is audible. */
    const noSub = clamp01((0.30 - this.prs[SUB]) / 0.28)
    const growth = 1 + (lowSwing * 0.26 + lowBody * 0.14
                        + swell * 0.22
                        /* THE PULSE'S SHARE OF THE BODY IS GATED BY THE LOW
                           END, exactly as its share of the mountains already
                           was. A beat detected in a track with no kick is
                           still a beat -- it should pulse -- but it should
                           not swell the whole body the way a kick does, and
                           ungated it made a soft acoustic piece breathe as
                           hard as a club track (measured pop swing 1.03x
                           club's). */
                        + pop * 0.17 * (0.30 + 0.70 * this.prs[SUB])
                        /* THE BODY BREATHES WITH THE DYNAMICS. `dynamics` is
                           the broadband deviation channel, so this swells on
                           a chorus and relaxes in a verse on ANY material --
                           and because a compressed club master still has the
                           largest deviation swing of anything, it widens the
                           gap between loud and chill music rather than
                           closing it. */
                        + aDy * 0.10 + this.blm * 0.05
                        + (aDy * 0.10 + this.blm * 0.10 + snap * 0.26)
                          * noSub * lowGate * toneG) * g('growth')

    // ══ THE MOUNTAINS ══════════════════════════════════════════════════
    //
    // "It doesn't make the mountains do shit at all" under sustained bass.
    // The old weights leaned almost entirely on the sub region's SUSTAINED
    // articulation, which pushed the whole channel up into the soft knee and
    // left the transients to land in the compressed part of it: measured,
    // 15% of frames sat in the knee with no bass and 64% with heavy bass,
    // and the swing fell from 1.243 to 0.732. Every extra bit of bass was
    // buying less movement than the last.
    //
    // Rebalanced so the SUSTAINED part sets a moderate resting height (body
    // plus a reduced articulation term) and the TRANSIENT part does the
    // moving. `thump` is the sub region's own onset, so a kick over a held
    // bass note still throws a full-height mountain -- which is the thing
    // being asked for -- and the resting height stays low enough that it
    // does so in the linear part of the curve.
    // `pop` carries more of this than its size suggests, and deliberately.
    // Under a dense sustained bass the kick's FLUX gets buried -- the region
    // denominator is large, so the ratio that feeds `thump` shrinks exactly
    // when the low end is busiest. The beat detector does not have that
    // problem: it runs off a 150 Hz lowpass fast/slow envelope ratio, which a
    // sustained note raises on both sides and therefore cancels out of. Two
    // detectors with different failure modes, so the mountains keep moving
    // whichever one the material defeats.
    // ...and the beat's share of the MOUNTAINS is gated too. The pulse is a
    // rhythm detector, not a bass detector: a chill track has a rhythm and
    // should pulse, but it should not throw kick-sized mountains to do it.
    /* ...AND MOUNTAINS FOR MUSIC WITH NO KICK.
       All four terms above are the SUB region, so anything without one --
       a string quartet, a jazz trio, most acoustic music -- raised no
       terrain whatsoever (measured 0.00). The fallback is gated by the
       INVERSE of sub presence, so it contributes nothing at all to material
       that has a kick (where it would double-count) and hands the mountains
       to the bass INSTRUMENT when there is no bass DRUM. */
    /* The fallback follows the LOWEST REGION THAT IS ACTUALLY THERE, not the
       low region specifically. Measured on string chamber music: sub 0.000,
       low 0.038 -- but lo-mid 0.367, because that is where a viola and a
       cello chord actually sits. Pointing the fallback at `low` moved the
       mountains from 0.00 to 0.02, which is still a motionless sphere. The
       bow attacks (`snap`, p2p 0.474 on that material) carry the events. */
    const floorReg = Math.max(low, loMid * 0.75)
    /* THE LEADING EDGE COMES FROM THE TIME DOMAIN. `sub` is articulation off
       the FFT, and no FFT-derived channel can react faster than its window is
       long -- measured, 93 ms from a kick's sample to the peak of the
       mountains, and worse on dense material where successive 808s smear
       into one plateau. `subF` is the same low end measured in the time
       domain at one hop of latency, so it arrives first and puts the edge
       exactly on the hit; the articulation still supplies the shape behind
       it. Taking the larger of the two means neither can suppress the other. */
    /* TONE-GATED like every other path into the mountains. Without it the
       fast bass channel walked straight past the noise-bed guard and a hair
       dryer raised full-height terrain again (measured 0.404 against a 0.10
       budget) -- a new road to the same place needs the same gate on it. */
    // ...assembled and compressed inside the fixed-rate loop above; this is
    // the time average of the finished channel, which is what a renderer at
    // any frame rate must see
    const terrain = aTerrain * wSub

    // FINE SURFACE DETAIL is the AIR BAND and nothing else: hats and cymbals.
    // The hat spring (`tick`) is deliberately not in here -- it belongs to
    // spin, and having it in both made the two 0.995 identical.
    const shimmer = aShim * g('shimmer')

    const glowAmt = g('glow')
    // GLOW follows the MELODY -- vocals and leads. It used to be an exact
    // copy of rim (correlation 1.000, same three terms in the same ratio).
    const glow = (0.10 + midR * 0.86 + aL * 0.12) * glowAmt
    // HEAT is the low end BURNING: weighted toward the sustained BASS NOTE
    // rather than the kick transient, because driven by sub and the beat it
    // was simply terrain again (measured 0.990 -- one channel, drawn twice).
    const hot = (aHeat * 0.86 + subBody * 0.20) * glowAmt
    // FLASH is its own sharp envelope. `pop * 0.9` made it pop exactly.
    // The frame's AVERAGE, like every other channel: read at the end of the
    // frame instead, a beat landing just after a paint had already lost 45%
    // of its flash by the time anything could draw it at 20 fps.
    const flash = clamp01(aFlash) * 0.95 * glowAmt
    // RIM LIGHT is presence and crack -- so it lights on the SNARE, which is
    // exactly what the snare region's own onset spring is for.
    const rim = 0.55 + (snap * 0.46 + high * 0.28 + midR * 0.16) * glowAmt

    // ROTATION is how BUSY the music is, not how loud (see RATE_TAU above),
    // accented by the hat spring. No air articulation: that is shimmer's, and
    // borrowing it made spin a scaled copy of shimmer at 0.995.
    /* ROTATION: EVERY term audio-driven, every term inside the slider.
       Two complaints, one line. "the spin setting does nothing" -- the 0.10
       floor sat OUTSIDE g('spin'), so the slider at zero still left her
       turning; it is inside now, and 0 means stopped. "it doesn't react
       well enough to the music" -- the rate was pure event DENSITY, which
       is a slow, smooth quantity, so the rotation was a drift that happened
       to be near the music rather than with it. The pulse spring now
       carries a real share of it: she surges on each beat and relaxes
       between, which with the tempo grid is a metronomic nod rather than a
       jitter. The floor rides the gate envelope so silence is stillness,
       not a slow crawl. Calibrated to the same mean as before (measured
       0.556 against 0.573 on a club track) -- the character changes, the
       amount does not. */
    /* ═══ THE BODY TURNS WITH THE SONG, AND IT TURNS BOTH WAYS ══════════
       The magnitude above was already musical. What it was not was a
       ROTATION: an unsigned rate integrated forever in one direction, so
       whatever the song did she went the same way at a slightly different
       speed, which is why it read as a drift rather than as movement --
       "way more reactive to song, not same direction each time".

       Four things were missing, and each is a different musical fact.

       1. INERTIA. A body has some. Stepping the angular rate makes every
          change instantaneous and therefore invisible; integrating toward
          it means a beat PUSHES her and the push is what you see. The lag
          is short enough (~180 ms) that she still tracks the music.

       2. A DIRECTION, and a reason to change it. She reverses on a SECTION
          SEAM and on a DROP -- the two moments a listener can also hear a
          before and an after. Nothing else may flip her: a reversal that
          happens on a beat, or at random, is a glitch. The refractory makes
          the rarity structural rather than lucky.

       3. EASING THROUGH ZERO. The reversal is a change of TARGET, not of
          position: she decelerates, stops, and comes back the other way,
          which takes about a second and is the single most legible thing
          the rotation does all song.

       4. THE BASSLINE STEERS. A rising 808 glide adds torque one way, a
          falling one the other. It is small, continuous, and it means the
          rotation is never doing the same thing twice on material that
          moves -- while material that does not move (a held note, a calm
          song) contributes exactly nothing, which is why the calm sphere
          is untouched by all of this. */
    this.sinceFlip += dt
    if (on && (this.sectionFired || this.dropFired) && this.sinceFlip > SPIN_FLIP_GAP_S
        && this.flipT >= SPIN_FLIP_S) {
      this.flipT = 0                       // the turn begins; see the dip below
      this.sinceFlip = 0
    }
    const spinBase = 0.10 * gateE + busy * 0.55 + tick * 0.26 + pop * 0.40
    /* THE BASSLINE STEERS, BUT IT MAY NOT TURN HER AROUND. As an unbounded
       additive term it did exactly that: on calm material the base rate is
       small (0.24 rad/s) while `glide` still swings its full range, so the
       steer outran the rotation and flipped the sign THIRTY times in ninety
       seconds -- a reversal is supposed to be a structural event, and calm
       music is the one thing that must not have any. Capped against the base
       rate it can only speed her up or slow her down, which is the same
       musical idea and cannot change her direction. */
    const steer = (typeof a?.glide === 'number' ? Math.max(-1, Math.min(1, a.glide)) : 0)
      * Math.min(SPIN_STEER, spinBase * SPIN_STEER_MAX_FRAC) * gateE

    /* FIXED SUBSTEPS, THEN AVERAGED -- the same rule as every other
       integrator here, and for the same reason. The renderer turns her by
       `rate * dt`, so the number this returns has to be the rate's TIME
       AVERAGE over the frame, not its value at the end of it. Stepping it
       once per frame made her turn 27.4 rad at 10 fps against 29.9 at 144
       on identical audio: an 8% difference in how far she rotated, caused by
       nothing but how fast the machine was drawing. The surge decays inside
       the frame too, which at 10 fps is a third of its life. */
    /* THE TURN ITSELF. Letting the inertia carry a sign change traced like
       this at 120 fps: +0.44, then -0.36 a fifth of a second later, through
       zero in 25 ms. That is a flip. What was wanted is a TURN -- she should
       visibly slow, come to rest, and set off the other way, because that is
       the one gesture in the whole rotation a viewer can read as deliberate.

       So the direction does not change while she is moving. A cosine dip
       takes her magnitude to zero over the first half of SPIN_FLIP_S, the
       direction changes at the bottom where there is nothing left to reverse,
       and the same dip brings her back up the other way. It has zero
       derivative at the start, at the bottom and at the end, so there is no
       corner anywhere in it. */
    const nSpin = Math.max(1, Math.min(64, Math.ceil(dt * EVENT_SUB_HZ)))
    const spinDt = dt / nSpin
    const kickDec = Math.exp(-spinDt / SPIN_KICK_TAU)
    const lag = 1 - Math.exp(-spinDt / SPIN_INERTIA_S)
    // every beat that landed this frame gets its own surge, not just one --
    // at 30 fps a 16th-note run delivers several
    if (beatFired) {
      for (let i = 0; i < Math.max(1, missed); i++) {
        this.spinKick = Math.min(SPIN_KICK_MAX, this.spinKick + bEnergy * SPIN_KICK)
      }
    }
    let spinAcc = 0
    for (let i = 0; i < nSpin; i++) {
      this.spinKick *= kickDec
      let dip = 1
      if (this.flipT < SPIN_FLIP_S) {
        const wasPast = this.flipT >= SPIN_FLIP_S * 0.5
        this.flipT += spinDt
        const u = Math.min(1, this.flipT / SPIN_FLIP_S)
        dip = 0.5 + 0.5 * Math.cos(2 * Math.PI * u)      // 1 -> 0 -> 1
        if (!wasPast && this.flipT >= SPIN_FLIP_S * 0.5) this.spinDir = -this.spinDir
      }
      const spinTgt = this.spinDir * spinBase * (1 + this.spinKick) * dip + steer * dip
      this.spinVel += (spinTgt - this.spinVel) * lag
      spinAcc += this.spinVel
    }
    if (this.spinKick < 1e-6) this.spinKick = 0
    if (!on && Math.abs(this.spinVel) < 1e-4) this.spinVel = 0
    const spinRate = spinAcc / nSpin
    const spin = spinRate * g('spin')

    // SURFACE CHAOS is the SNARE first and the body of the mix second. Led by
    // lo-mid articulation it tracked whatever else lives in 300..800 Hz, which
    // on vocal-led material is the voice -- and glow already owns that.
    const churn = 0.10 + snap * 0.52 + loMid * 0.30 + this.avRb[LOMID] * 0.10

    return {
      bass: aB, mid: aM, treble: aT, level: aL,
      punchBass: aPb, punchMid: aPm, punchTreble: aPt,
      punchLevel: aPl, dynamics: aDy,
      sub, low, loMid, midR, high, air,
      pop, snap, tick, thump, swell, beatFired, beatEnergy: bEnergy, voice, busy,
      growth, terrain, shimmer, glow, hot, flash, rim, spin, churn,
      // the fast body punch, and the sound classes
      punch, wash, sparkle, impact, spinRate,
      bassNote: on && typeof a!.bassNote === 'number' ? a!.bassNote : -1,
      noteFired: this.noteFired,
      bassHold: on && typeof a!.bassHold === 'number' ? clamp01(a!.bassHold) : 0,
      notePitch: this.notePitchS,
      sectionFired: this.sectionFired,
      dropFired: this.dropFired,
      pace: this.pace,
      voiceIntens: this.voxI,
      slide: this.sld, fullness: this.ful, crest: this.crs,
      bright: this.bri, wide: this.wid, grain: this.grn, bloom: this.blm,
      tension: this.tns, hue: this.hueCur,
      sing: clamp01(this.singS * clamp(g('voice'), 0, 2)), syl: this.sylE, breath: this.brE,
      beatPhase: this.bPhase, beatBar: this.bBar, beatCount: this.bCount, beatLen: this.bLen, beatConf: this.bConf,
      groove: this.grooveS, beatSync: this.syncS, beatAccent: this.accentNow(), snareAge: this.snAge, snareAmp: this.snAmp, melody: this.melY, melodyK: this.melK,
    }
  }
}
