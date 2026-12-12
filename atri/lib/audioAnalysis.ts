// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// ════════════════════════════════════════════════════════════════════════
//  Shared audio-analysis core for the sphere visualiser.
//
//  ALL three audio sources (browser tab-capture, Wallpaper Engine, and the
//  server's device capture) run THIS exact temporal pipeline so the sphere
//  reacts identically no matter where the sound comes from. The server
//  (audio.py) mirrors this algorithm in Python -- keep the two in sync; the
//  constants below are duplicated there verbatim.
//
//  Why this exists (the bug it kills): the old pipeline derived ONE gain from
//  the broadband AVERAGE and applied it to the narrow bands, and that gain's
//  "peak" decayed over ~8s with a low floor. After a loud passage the gain
//  crept up during the quieter passage that followed, so every band saturated
//  and the mountains pumped at maximum -- "reacts great then breaks, fixed by
//  a restart" (a restart just reset the peak).
//
//  The cure is a single GLOBAL loudness AGC over the perceptually-weighted
//  bands, with instant attack and a SLOW, well-floored release:
//    loud  = max(bass, mid, treble)               // weighted magnitudes
//    gPeak = max(loud, gPeak*release, FLOOR*gLong) // attack instant, release slow
//    out_b = softknee(bass / gPeak), ...
//  Because gPeak >= loud >= every band at every frame, each output is
//  mathematically pinned to [0,1] and can NEVER run away. The slow, floored
//  release (vs. the old fast, low-floored one) means gPeak stays near the
//  song's loud level through a quiet passage, so a breakdown reads genuinely
//  QUIETER than the drop -- real musical dynamics -- instead of being cranked
//  back up to maxed. Fixed weights (applied by the caller) keep the spectral
//  SHAPE: a bass-heavy track still reads bass-heavy instead of every band
//  flattening to the same height.
// ════════════════════════════════════════════════════════════════════════

export interface AudioBands {
  bass: number; mid: number; treble: number; level: number
  beat: number; beatEnergy: number; voice: number
}

// Perceptually-WEIGHTED band magnitudes a caller extracts from its own
// spectrum, in any consistent linear scale (the global AGC normalises scale
// away; the weights set the relative balance). `level` is a broadband loudness
// for the noise gate. `sub`/`vocal`/`air` are extra raw narrow bands used only
// for speech detection.
export interface RawInput {
  bass: number; mid: number; treble: number; level: number
  sub: number; vocal: number; air: number
}

export interface AnalyzerCfg {
  // broadband level that reads as silence (gateLo) vs. clearly-present
  // sound (gateHi); below gateLo everything outputs 0. Source-specific
  // because each source's `level` is on a different absolute scale.
  gateLo: number
  gateHi: number
  // OPTIONAL user ceiling lock: the reference may never rise above this.
  // The rise-only policy (v7) means one unusually loud song permanently
  // dims everything after it; a user who found their perfect calibration
  // can pin it -- louder songs then SATURATE at full instead of raising
  // the bar. Mutable at runtime (the Settings lock button pokes it live).
  refCap?: number
}

// ---- tuning constants (MIRRORED in audio.py -- change both together) ----
// The normalisation divides every band by a CALIBRATE-THEN-LOCK loudness
// reference. History of this constant block, because each scheme fixed one
// complaint and caused the next:
//   v1 asymmetric peak (instant attack / slow release): gain crept UP during
//      quiet passages -> "reacts fine, then slowly pins at max".
//   v2 symmetric EMA (same tau up + down): no runaway, BUT it re-normalises
//      ANY loudness to ~full within seconds -- a quiet verse climbs back to
//      chorus-level reaction on its own. That IS "the sensitivity changes
//      over time by itself".
//   v3 (this): the reference CALIBRATES for the first ~1.2s of audible sound
//      (tracks a spike-proof slow envelope both ways), then LOCKS and can
//      only ever RISE (ref = max(ref, slowLoud)). After lock the effective
//      gain NEVER changes on its own: quiet passages read genuinely quiet
//      forever, and the only possible change is a single step DOWN in gain
//      when a truly louder passage arrives (which reads as correct, not as
//      drift). Reset on source start/stop. The user "reactivity" slider
//      (viz.sensitivity) is the intended way to taste-tune -- it's finally
//      meaningful now that the base gain is stable.
const WARMUP_S = 1.2     // s of AUDIBLE sound the reference calibrates over
const TAU_SLOW = 0.35    // s, spike-proof slow loudness envelope (sets the lock)
const REF_FLOOR = 1e-4   // reference never collapses to zero
const HEADROOM = 0.85    // <1 pushes typical loudness ABOVE the reference; the knee catches the rest
// CEILING POLICY (v8 -- automatic volume tracking):
// v7 was rise-only for the whole session: correct for musical dynamics, but a
// deliberate VOLUME-DOWN then read tiny forever -- which is why the manual
// "lock ceiling"/"Recalibrate" buttons had to exist. v8 removes the need for
// them with ONE narrowly-scoped downward path plus a guard:
//   * SUSTAINED-QUIET RE-ANCHOR: only if the slow envelope stays below
//     RE_DOWN_FRAC of the reference for RE_DOWN_S seconds of *audible* time
//     (the countdown resets the instant anything pokes above the fraction,
//     so choruses, drops and loud passages keep the lock; silence does not
//     count) do we treat it as a volume change and GLIDE the reference down
//     toward the new level (tau RE_GLIDE). A quiet breakdown in a song never
//     lasts that long *without a single loud hit*, a volume-knob change does.
//   * FAST-CATCH on the way back up: when sound jumps well above the
//     reference, the reference snaps most of the way up immediately, so the
//     "next loud track over-reacts / spins too fast" failure of the earlier
//     auto-down attempts (v4/v6) is bounded to a fraction of a second.
// Volume UP was always handled (rise is immediate). refCap (the manual lock)
// is still honored for anyone who set it, but it is no longer necessary.
const RE_DOWN_FRAC = 0.5 // "quiet" = slow envelope below this fraction of ref
const RE_DOWN_S = 25     // audible seconds of sustained quiet before re-anchor
const RE_GLIDE = 4       // s, glide tau for the downward re-anchor
const RE_TARGET = 1.25   // re-anchor lands the new level at ~1/RE_TARGET of ref
const FASTCATCH = 1.35   // loud > ref*this -> snap ref up to loud*0.8 instantly
// silence gate: a simple confidence on the SMOOTH loudness reference crossing
// the caller's silence floor (gateLo). Gating the smooth ref (not the raw
// loudness) means it never chokes the quiet BODY between beats -- music sits
// well above gateLo and reads fully, true silence/hiss sits below it and reads
// nothing. The gain (symmetric ref above) is what fixes reactivity + drift;
// the gate only decides "is there sound at all", so it stays dead simple.
const GATE_HI_FRAC = 4   // gate fully on once ref >= gateLo * this
const KNEE = 0.82        // soft-knee onset: outputs compress gently above this
const VOICE_TAU = 1.2    // s, speech-likeness smoothing
const BASE_TAU = 0.35    // s, beat-baseline tracker
const BEAT_REFRACTORY = 0.12 // s, min gap between beats (scaled up by voice)

export const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
export const smoothstep = (lo: number, hi: number, x: number) => {
  if (hi <= lo) return x < lo ? 0 : 1
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}
// soft knee: linear below KNEE, asymptotes smoothly to 1.0 above it, so the
// loudest peaks never flatten into a "stuck at max" plateau.
const knee = (x: number) => {
  if (x <= KNEE) return x < 0 ? 0 : x
  return KNEE + (1 - KNEE) * (1 - Math.exp(-(x - KNEE) / (1 - KNEE)))
}

// ---- THE DRIVE CURVE ----------------------------------------------------
// Measured (viz-measure.mjs, four-on-the-floor at four absolute volumes): the
// AGC was doing its job -- the same track read the same whether it was quiet
// or loud -- but the number it read was 0.27 average / 0.50 peak on a scale
// the renderer maps to 0..1. So she was correctly volume-independent and
// uniformly HALF AWAKE, which is the "acts way too calmly even at high
// volume" complaint: the fix asked for was not "make loud and quiet the
// same", it was "make quiet look the way loud USED to look".
//
// The cause is structural: the reference tracks the loudest the material
// gets, so an ordinary moment necessarily sits well below it. Rather than
// break the reference (which is what guarantees no drift), the normalised
// value gets an expander. x^DRIVE fixes both ends -- silence stays silence
// and a peak stays a peak -- and lifts everything between:
//     0.20 -> 0.36    0.30 -> 0.47    0.50 -> 0.66    0.80 -> 0.87
// Applied BEFORE the gate multiplies, so true silence is still exactly zero.
const DRIVE = 0.55
const drive = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : Math.pow(x, DRIVE))

export class BandAnalyzer {
  // readonly binding, but fields (e.g. refCap) are mutable at runtime --
  // the browser source pokes the ceiling lock live per buffer
  readonly cfg: AnalyzerCfg
  // CALIBRATE-THEN-LOCK loudness reference (see the constant block above).
  private ref = 0; private started = false
  private slowLoud = 0        // spike-proof slow envelope feeding the lock
  private warmLeft = WARMUP_S // audible seconds of calibration remaining
  private quietS = 0          // audible seconds spent below RE_DOWN_FRAC of ref (v8)
  // sound-present CONFIDENCE with hysteresis (no reacting to nothing)
  private conf = 0
  // beat state
  private bassBase = 0; private trebBase = 0
  private beatCount = 0; private lastBeat = -1
  // smoothed outputs (1-pole, light -- the renderer adds the springy feel)
  private oB = 0; private oM = 0; private oT = 0; private oL = 0
  voice = 0
  beatEnergy = 0

  constructor(cfg: AnalyzerCfg) { this.cfg = cfg }

  reset() {
    this.ref = 0; this.started = false
    this.slowLoud = 0; this.warmLeft = WARMUP_S
    this.quietS = 0
    this.conf = 0
    this.bassBase = this.trebBase = 0
    this.beatCount = 0; this.lastBeat = -1
    this.oB = this.oM = this.oT = this.oL = 0
    this.voice = 0; this.beatEnergy = 0
  }

  // Start MATURE: adopt a previously-locked reference (persisted by the
  // caller) instead of calibrating on whatever happens to be playing. Kills
  // the cold-start "over-reacts until the first loud chorus" ramp. A seed
  // higher than the session's real level reads proportionally quieter --
  // by design (see the ceiling policy above); Recalibrate is the way down.
  seed(ref: number) {
    if (!(ref > REF_FLOOR) || !isFinite(ref)) return
    this.ref = ref
    this.started = true
    this.warmLeft = 0
  }

  // The locked reference (for the caller to persist across sessions).
  getRef(): number { return this.warmLeft <= 0 && this.started ? this.ref : 0 }

  // r: perceptually-weighted band magnitudes. dt: seconds. nowMs: clock.
  update(r: RawInput, dt: number, nowMs: number): AudioBands {
    dt = dt < 1e-3 ? 1e-3 : dt > 0.1 ? 0.1 : dt
    const loud = Math.max(r.bass, r.mid, r.treble)

    // first real frame: seed everything so there's no startup transient
    if (!this.started) {
      this.ref = Math.max(loud, REF_FLOOR)
      this.slowLoud = loud
      this.started = true
    }

    // ---- CALIBRATE-THEN-LOCK reference ----
    // slowLoud is a ~0.35s envelope, so a click/pop can't set the ceiling.
    // While calibrating (first WARMUP_S of AUDIBLE sound) the reference
    // tracks it BOTH ways to find the source's level fast; after that it
    // LOCKS: it may only rise. Locked gain never changes on its own --
    // that's the whole "reactivity keeps changing over time" fix.
    this.slowLoud += (loud - this.slowLoud) * (1 - Math.exp(-dt / TAU_SLOW))
    if (this.warmLeft > 0) {
      this.ref += (this.slowLoud - this.ref) * (1 - Math.exp(-dt / 0.25))
      // only audible time counts toward calibration (silence teaches nothing)
      if (this.slowLoud > this.cfg.gateLo) this.warmLeft -= dt
    } else if (this.slowLoud > this.ref) {
      this.ref = this.slowLoud            // volume UP: immediate
      this.quietS = 0
    } else {
      // ---- v8 AUTO VOLUME-DOWN (see the ceiling-policy block) ----
      // count only AUDIBLE quiet: sound that is present but far below the
      // reference. Silence is the gate's job and must not re-anchor.
      const audible = this.slowLoud > this.cfg.gateLo
      if (audible && this.slowLoud < this.ref * RE_DOWN_FRAC) {
        this.quietS += dt
        if (this.quietS >= RE_DOWN_S) {
          // sustained -> this is a volume change: glide down toward the new
          // level (never below a sane floor above the silence gate)
          const target = Math.max(this.slowLoud * RE_TARGET, this.cfg.gateLo * 3, REF_FLOOR)
          this.ref += (target - this.ref) * (1 - Math.exp(-dt / RE_GLIDE))
        }
      } else {
        this.quietS = 0                   // one loud hit keeps the lock
      }
      // FAST-CATCH: a big jump above the (possibly re-anchored) reference
      // snaps it most of the way up instantly, bounding any over-reaction
      // ("spins too fast") to a fraction of a second.
      if (loud > this.ref * FASTCATCH) {
        this.ref = Math.max(this.ref, loud * 0.8)
        this.quietS = 0
      }
    }
    const cap = this.cfg.refCap
    if (cap && cap > REF_FLOOR && this.ref > cap) this.ref = cap
    if (this.ref < REF_FLOOR) this.ref = REF_FLOOR

    // ---- silence gate: confidence on the CURRENT slow loudness crossing the
    // silence floor (gateLo). It must key on slowLoud, NOT the locked ref --
    // the ref never decays by design, so gating on it would leave the gate
    // open forever and let hiss wiggle the sphere between songs. Music sits
    // well above gateLo and reads fully; silence closes in ~1s. ----
    const confT = smoothstep(this.cfg.gateLo, this.cfg.gateLo * GATE_HI_FRAC, this.slowLoud)
    this.conf += (confT - this.conf) * (1 - Math.exp(-dt / (confT > this.conf ? 0.10 : 0.30)))
    const gate = this.conf

    // ---- normalise every band by the shared reference (preserves spectral
    // shape; the CLAMP is the hard [0,1] bound, the SYMMETRIC ref is the
    // no-drift guarantee, and the division cancels any slow input ramp) ----
    const g = 1 / (this.ref * HEADROOM)
    let nb = drive(clamp01(knee(r.bass * g))) * gate
    let nm = drive(clamp01(knee(r.mid * g))) * gate
    let nt = drive(clamp01(knee(r.treble * g))) * gate

    // ---- speech detection: voice sits in 110-3400 Hz with little sub-bass
    // and little sustained air. A band-energy ratio, smoothed ~1.2s. ----
    const sScore = r.vocal / (r.vocal + 6 * r.sub + 2 * r.air + 1e-9)
    let vInst = clamp01((sScore - 0.45) / 0.30)
    if (gate < 0.15) vInst = this.voice          // don't re-judge near silence
    this.voice += (vInst - this.voice) * (1 - Math.exp(-dt / VOICE_TAU))
    const voice = this.voice

    // ---- THE "voice shouldn't trigger bass" guarantee ----
    // speech energy that lands in the bass band is vocal fundamentals, not a
    // bassline: hand it to the mid and calm the highs. Done on NORMALISED
    // bands so the suppression can't be defeated by a saturated raw value.
    const bassN = nb
    nb = nb * (1 - 0.80 * voice)
    nm = clamp01(nm + bassN * 0.40 * voice)
    nt = nt * (1 - 0.30 * voice)

    // ---- beat / onset: a clear RISE in the bass envelope over its short
    // baseline, that the bass (not the highs) dominates, gated hard by voice.
    const aBase = 1 - Math.exp(-dt / BASE_TAU)
    const bassRise = Math.max(0, nb - this.bassBase)
    const trebRise = Math.max(0, nt - this.trebBase)
    this.bassBase += (nb - this.bassBase) * aBase
    this.trebBase += (nt - this.trebBase) * aBase
    const nowS = nowMs / 1000
    // scaled with the drive curve: a rise that used to be 0.12 on the raw
    // normalised scale is ~0.24 once expanded, so the old numbers would have
    // made every wobble a beat
    const thr = 0.24 + 0.30 * voice
    const refractory = BEAT_REFRACTORY * (1 + 1.2 * voice)
    if (nb > 0.44 + 0.34 * voice &&
        bassRise > thr &&
        bassRise >= trebRise * 0.9 &&          // a hi-hat/sibilant isn't a beat
        (this.lastBeat < 0 || nowS - this.lastBeat > refractory)) {
      this.beatCount++
      this.lastBeat = nowS
      this.beatEnergy = clamp01(bassRise * 2.4) * 1.2 * (1 - 0.6 * voice)
    } else {
      this.beatEnergy *= Math.exp(-dt / 0.18)   // decays between beats
    }

    // ---- light output smoothing (the springy feel lives in the renderer) ----
    const level = clamp01(0.5 * nb + 0.35 * nm + 0.28 * nt)
    const aOut = 1 - Math.exp(-dt / 0.05)
    this.oB += (nb - this.oB) * aOut
    this.oM += (nm - this.oM) * aOut
    this.oT += (nt - this.oT) * aOut
    this.oL += (level - this.oL) * aOut

    return {
      bass: this.oB, mid: this.oM, treble: this.oT, level: this.oL,
      beat: this.beatCount, beatEnergy: this.beatEnergy, voice,
    }
  }
}

// ---- helpers callers use to build RawInput from an FFT magnitude array ----
// Average magnitude over a [loHz, hiHz) range of an rfft-style bin array.
export function hzMean(mag: Float32Array | number[], n: number, nyquist: number,
                       loHz: number, hiHz: number): number {
  const a = Math.max(0, Math.floor((loHz / nyquist) * n))
  const b = Math.min(n, Math.max(a + 1, Math.floor((hiHz / nyquist) * n)))
  let s = 0
  for (let i = a; i < b; i++) s += mag[i]
  return s / Math.max(1, b - a)
}

// Perceptual band edges (Hz). Bass deliberately ends at 140 Hz -- BELOW the
// bulk of vocal fundamental energy -- so speech doesn't drive the mountains.
export const BAND_HZ = {
  bass: [30, 140], mid: [140, 1800], treble: [1800, 8000],
  sub: [30, 110], vocal: [110, 3400], air: [5000, 9000],
} as const

// Perceptual weights: raw FFT magnitude rolls off steeply with frequency, so
// treble is naturally far smaller than bass. These FIXED weights rebalance the
// bands to comparable visual ranges WITHOUT flattening their relative shape
// (a bass-heavy track still reads bass-heavy). Mirrored in audio.py.
export const BAND_WEIGHT = { bass: 1.0, mid: 2.2, treble: 4.2 } as const

// Build a weighted RawInput from an rfft magnitude array (browser + server use
// this; Wallpaper Engine builds its own from coarse pre-banded data).
export function rawFromSpectrum(mag: Float32Array | number[], n: number,
                                nyquist: number, level: number): RawInput {
  const H = BAND_HZ
  return {
    bass: hzMean(mag, n, nyquist, H.bass[0], H.bass[1]) * BAND_WEIGHT.bass,
    mid: hzMean(mag, n, nyquist, H.mid[0], H.mid[1]) * BAND_WEIGHT.mid,
    treble: hzMean(mag, n, nyquist, H.treble[0], H.treble[1]) * BAND_WEIGHT.treble,
    level,
    sub: hzMean(mag, n, nyquist, H.sub[0], H.sub[1]),
    vocal: hzMean(mag, n, nyquist, H.vocal[0], H.vocal[1]),
    air: hzMean(mag, n, nyquist, H.air[0], H.air[1]),
  }
}
