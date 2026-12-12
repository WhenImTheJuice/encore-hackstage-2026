// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// Pure spectrum analyser for the sphere visualiser.
// SPEC: docs/redesign/SPEC_visualiser.md sections 2 and 3. Constants live in
// src/lib/analyserConstants.ts (shared with the worklet, the tests and the
// Python mirror in plugins/dashboard/audio.py).
//
// PURITY IS LAW (spec 2.10). This module must never touch the DOM, the
// AudioContext, localStorage, or wall-clock time: no Date.now, no
// performance.now. Time advances ONLY through the dt parameter passed into
// every stateful step. Spec section 7 (headless, deterministic tests driven
// by scripts/verify_analyser.mjs) depends on exactly this property: the
// analyser is a pure function from PCM buffers plus simulated dt to band
// values, testable with no browser, no GPU and no audio device.
//
// Structure:
//   buildEdges / buildWeighting / hannWindow / HopFft  -  the FFT front end
//     (spec 2.3, 2.4, 2.5)
//   SpectrumAnalyser  -  gate + AGC + display mapping + transient path
//     (spec 2.6, 2.7, 2.8, 2.9; core loop verbatim from spec 2.11)
//   BandSmoother / springStep  -  render-side consumers
//     (spec 2.8 per-band smoothing, spec 3.3 exact critically damped spring)

import {
  FFT_N,
  N_BANDS, F_LO, F_HI, POWER_LOG_EPS,
  C_WEIGHT_HZ, C_WEIGHT_DB, COSMETIC_TRIM_DB,
  GATE_OPEN_DB, GATE_CLOSE_DB, GATE_HOLD_S, GATE_ATK_S, GATE_REL_S,
  GATE_ENV_ZERO_EPS, GATE_RMS_EPS,
  MOMENTARY_S, AGC_ATK_S, AGC_REL_S, AGC_TARGET_DB,
  LOUD_REF_TAU, LOUD_REL_LO, LOUD_REL_SPAN, LOUD_REPRIME_DB, LOUD_REPRIME_S,
  LOUD_REF_NEAR_TAU, LOUD_REF_NEAR_DB, LOUD_REF_FAR_SPAN,
  NEWREC_DIST, NEWREC_S, NEWREC_SLOW_TAU, NEWREC_FAST_TAU,
  VOX_LO_HZ, VOX_HI_HZ, VOX_SHARE_LO, VOX_SHARE_HI, VOX_PITCH_MIX,
  VOX_INTENS_TAU, CHORD_DIST_FULL, DROP_RATIO_FULL,
  SECT_DIST, SECT_DB, SECT_S, SECT_REFRACTORY_S, SECT_REF_AGE,
  BASSN_LO_HZ, BASSN_HI_HZ, BASSN_PRESENT, BASSN_HYST_ST, BASSN_HOLD_S,
  BASSN_MIN_GAP_S, BASSN_HOLD_REF_S,
  TG_BIN_S, TG_MIN_PERIOD, TG_MAX_PERIOD, TG_MAX_LAG, TG_HIST_TAU,
  TG_PREF_LO, TG_PREF_HI, TG_CAPTURE, TG_PHASE_GAIN, TG_LOCK_BLEND,
  TG_SWITCH_RATIO, TG_SUP_ALPHA, TG_SHARE_REF, TG_CONF_TAU, TG_EMIT_CONF,
  TG_MIN_STRENGTH, TG_SALIENCE_CENTER, TG_SALIENCE_SIGMA,
  SUBF_ATK, SUBF_REL, SUBF_REF_TAU, SUBF_REF_RISE, SUBF_REF_MIN,
  TG_HALVE_RATIO, SUBF_MIX_FLOOR, SUBF_SHARE_REF,
  GLIDE_LO_BAND, GLIDE_HI_BAND, GLIDE_REF_OCT_S, GLIDE_TAU,
  FULL_LIT_FRAC, FULL_LO, FULL_SPAN, FULL_TAU,
  CREST_FAST, CREST_SLOW, CREST_LO, CREST_SPAN, CREST_TAU,
  BRIGHT_LO_HZ, BRIGHT_HI_HZ, BRIGHT_TAU,
  CHROMA_MAX_HZ, CHROMA_TAU, CHROMA_REF_TAU, CHORD_DIST, CHORD_REFRACTORY_S,
  PERC_TAU, PERC_REF_TAU, PERC_REF_MIN, PAD_TAU,
  CRASH_HIT, CRASH_FLAT_MIN, CRASH_REFRACTORY_S, CRASH_TAU,
  CRASH_CONFIRM_S, CRASH_SUSTAIN,
  PLUCK_HIT, PLUCK_FLAT_MAX, PLUCK_REFRACTORY_S, PLUCK_OTHER_MAX,
  PLUCK_RISE_FLAT_MAX,
  RISE_FAST_TAU, RISE_SLOW_TAU, RISE_SPAN, RISE_TAU,
  DROP_SUB_RATIO, DROP_SUB_MIN, DROP_SUB_ABSENT, DROP_SUB_TAU,
  DROP_REFRACTORY_S, DROP_TAU,
  WIDTH_TAU,
  TONE_FLAT_LO, TONE_FLAT_SPAN, TONE_ATK, TONE_REL, TONE_FLAT_EPS,
  AGC_GAIN_MIN_DB, AGC_GAIN_MAX_DB, AGC_SLEW_UP, AGC_SLEW_DN,
  AGC_ENV_FLOOR_DB, AGC_REPRIME_SILENCE_S, AGC_STEP_DB, AGC_STEP_S,
  AGC_FAST_S, AGC_STEP_FLOOR_DB, AGC_STEP_UP_S,
  DISP_FLOOR_DB, DISP_CEIL_DB, DISP_GAMMA,
  BAND_ATK_S, BAND_REL_S,
  FLUX_RING_S, FLUX_MEDIAN_MULT, FLUX_ABS_FLOOR, FLUX_REFRACTORY_S,
  FLUX_STRENGTH_DIV, FLUX_EPS,
  KICK_LP_HZ, KICK_FAST_S, KICK_SLOW_S, KICK_RATIO, KICK_REFRACTORY_S,
  VOICE_SUB_BANDS, VOICE_VOCAL_BANDS, VOICE_AIR_BANDS,
  VOICE_SUB_WEIGHT, VOICE_AIR_WEIGHT, VOICE_SCORE_LO, VOICE_SCORE_SPAN,
  VOICE_ATK, VOICE_REL, VOICE_HOLD_GATE,
  VOICE_MOD_FAST, VOICE_MOD_SLOW, VOICE_MOD_TAU, VOICE_MOD_LO, VOICE_MOD_SPAN,
  KICK_VOICE_MAX, KICK_SUB_SHARE,
  CONTRAST_TAU, CONTRAST_GAIN, LEVEL_CONTRAST_TAU, LEVEL_CONTRAST_GAIN,
  DYNAMICS_TOP_N, BEAT_ONSET_MIN, BEAT_KICK_FLOOR, BEAT_ENV_TAU,
  BEAT_SUB_SHARE, BEAT_VOICE_MAX,
  REGIONS, N_REGIONS,
  ARTIC_HI_TAU, ARTIC_LO_TAU, ARTIC_MIN_SPAN, ARTIC_SPAN_KNEE, ARTIC_MAX_SPAN,
  ARTIC_PRIME_SPAN,
  ARTIC_PRESENCE_LO, ARTIC_PRESENCE_SPAN, ARTIC_PRESENCE_MIN,
  AGC_GAIN_SHIFT_MIN_DB,
  RFLUX_MULT, RFLUX_FLOOR, RFLUX_WINDOW_S, RFLUX_REFRACTORY,
  RFLUX_STRENGTH_REF, RFLUX_STRENGTH_MIN,
  RFLUX_FRAME_FLOOR,
  REGION_ATK, REGION_REL, BAND_ONSET_RISE, BAND_ONSET_REF,
  ATTACK_FAST_ATK_S, ATTACK_FAST_REL_S, ATTACK_SLOW_S,
  ATTACK_MULT, ATTACK_GATE_REGIONS,
  ATTACK_RISE_MARGIN, ATTACK_MIN_FLUX_FRAC, ATTACK_TAIL_S,
  ATTACK_TD_MARGIN, ATTACK_TD_REGIONS,
  BEAT_LOW_FLUX_SHARE, BEAT_FLUX_REFRACTORY_S,
} from './analyserConstants'
import { Radix2RealFft } from './fftBands'

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

// ---------------------------------------------------------------------------
// Log-spaced band edges (spec 2.4, code verbatim)
// ---------------------------------------------------------------------------

// 24 geometric band edges from F_LO to F_HI mapped to FFT bin indices.
// Built at runtime from the REAL sample rate (never hardcode 48000), with
// two guards: never include the DC bin, and strict monotonicity so every
// band owns at least one bin even at low sample rates.
export function buildEdges(sr: number, n: number): Int32Array {
  const binHz = sr / n
  const e = new Int32Array(N_BANDS + 1)
  for (let b = 0; b <= N_BANDS; b++) {
    const f = F_LO * Math.pow(F_HI / F_LO, b / N_BANDS)
    e[b] = Math.round(f / binHz)
  }
  if (e[0] < 1) e[0] = 1                 // never include DC
  for (let b = 1; b <= N_BANDS; b++) {   // every band owns >= 1 bin
    if (e[b] <= e[b - 1]) e[b] = e[b - 1] + 1
  }
  return e
}

// ---------------------------------------------------------------------------
// C-weighting + cosmetic trim (spec 2.5)
// ---------------------------------------------------------------------------

// C-weighting in dB at an arbitrary frequency, interpolated logarithmically
// in frequency between the spec 2.5 anchor points, clamped to the endpoint
// values outside the table range.
export function cWeightDb(hz: number): number {
  const H = C_WEIGHT_HZ
  const D = C_WEIGHT_DB
  if (hz <= H[0]) return D[0]
  const last = H.length - 1
  if (hz >= H[last]) return D[last]
  let i = 0
  while (hz > H[i + 1]) i++
  const t = Math.log(hz / H[i]) / Math.log(H[i + 1] / H[i])
  return D[i] + t * (D[i + 1] - D[i])
}

// Per-band weighting in dB: C-weighting at the band's geometric centre
// frequency plus the static cosmetic trim. Computed once at construction
// (spec 2.5). Static and in dB so the invariance proof in spec 1.3 holds.
export function buildWeighting(sr: number, n: number, edges: Int32Array): Float32Array {
  const binHz = sr / n
  const w = new Float32Array(N_BANDS)
  for (let b = 0; b < N_BANDS; b++) {
    const loHz = edges[b] * binHz
    const hiHz = edges[b + 1] * binHz
    const centre = Math.sqrt(loHz * hiHz)
    w[b] = cWeightDb(centre) + COSMETIC_TRIM_DB[b]
  }
  return w
}

// ---------------------------------------------------------------------------
// FFT front end (spec 2.3): Hann window + calibrated magnitude scaling
// ---------------------------------------------------------------------------

/** Hann window, w[i] = 0.5 - 0.5*cos(2*pi*i/(n-1)) (spec 2.3). */
export function hannWindow(n: number): Float32Array {
  const w = new Float32Array(n)
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
  return w
}

// One hop's spectrum: |rfft(x * hann)| scaled so a FULL-SCALE SINE AT A BIN
// CENTRE READS 1.0 IN ITS BIN (spec 2.3 "Scaling", asserted by test 7.4).
//
// Scaling note: spec 2.3 names the constant "2/N" and says it "corrects Hann
// coherent gain of 0.5". The literal factor 2/N alone leaves the Hann
// coherent gain uncorrected (a bin-centred full-scale sine would read 0.5,
// failing test 7.4). The factor applied here is 2/sum(hann) = 2/((N-1)/2),
// i.e. the one-sided 2/N scaling WITH the 0.5 coherent gain corrected, which
// is the calibration the spec's own gate/AGC arithmetic and test 7.4 assume.
// This absolute calibration is load-bearing: the AGC gain ceiling arithmetic
// (spec 2.7) is expressed in dBFS against it.
export class HopFft {
  readonly n: number
  private readonly fft: Radix2RealFft
  private readonly hann: Float32Array
  private readonly windowed: Float64Array
  private readonly mag: Float32Array
  private readonly scale: number

  constructor(n: number = FFT_N) {
    this.n = n
    this.fft = new Radix2RealFft(n)
    this.hann = hannWindow(n)
    this.windowed = new Float64Array(n)
    this.mag = new Float32Array((n >> 1) + 1)
    let hannSum = 0
    for (let i = 0; i < n; i++) hannSum += this.hann[i]
    this.scale = 2 / hannSum
  }

  /**
   * frame: n mono samples (the FFT window, i.e. the ring buffer contents).
   * Returns |X[k]| for k in [0, n/2], calibrated as above. The returned
   * array is preallocated and REUSED across calls; copy it if you keep it.
   *
   * The frame mean is removed before windowing. This is the robust form of
   * the spec 2.3 "exclude DC always" rule: the symmetric Hann leaks a DC
   * offset past bin 2 at about -96 dB, and with the AGC gain ceiling at
   * +40 dB and the display floor at -48 dB that residue would render as a
   * phantom bass bar. Mean removal makes spec test 7.2's full-scale-DC case
   * read exactly zero. AC content is unaffected (its frame mean is ~0).
   */
  magnitudes(frame: Float32Array): Float32Array {
    const { n, hann, windowed, mag, scale } = this
    let mean = 0
    for (let i = 0; i < n; i++) mean += frame[i]
    mean /= n
    for (let i = 0; i < n; i++) windowed[i] = (frame[i] - mean) * hann[i]
    this.fft.magnitudes(windowed, mag)
    for (let k = 0; k < mag.length; k++) mag[k] *= scale
    return mag
  }
}


// ---------------------------------------------------------------------------
// Dynamics tracker: each band's deviation above its OWN slow baseline.
// ---------------------------------------------------------------------------
//
// Shared by every source (the worklet capture path and the Wallpaper Engine
// path) so the two can never drift apart -- the reason the cluster and the
// spheres looked like different visualisers in the first place was two copies
// of "the same" mapping, maintained separately.
//
// Volume invariance: this is a pure function of the band values and dt. The
// band values are themselves invariant (the AGC cancels any input scaling
// exactly -- see analyserConstants), so this stage is invariant too. Asserted
// by the invariance case in the test suite rather than argued.
export class DynamicsTracker {
  readonly contrast: Float32Array
  private readonly base: Float32Array
  private readonly top = new Float32Array(DYNAMICS_TOP_N)
  private lvBase = 0
  private primed = false

  constructor(nBands: number = N_BANDS) {
    this.contrast = new Float32Array(nBands)
    this.base = new Float32Array(nBands)
  }

  reset(): void {
    this.contrast.fill(0)
    this.base.fill(0)
    this.lvBase = 0
    this.primed = false
  }

  /**
   * bands / level: this frame's display values. open: is the gate open.
   * gateEnv: multiplies the output so silence is exactly still.
   * Returns { levelContrast, dynamics }; per-band results land in `contrast`.
   */
  step(bands: Float32Array, level: number, open: boolean, gateEnv: number, dt: number) {
    const n = this.contrast.length
    // Prime on the first open frame so a track start does not spend a whole
    // CONTRAST_TAU pinned at maximum contrast (which would read as one long
    // flash rather than as the music beginning).
    if (open && !this.primed) {
      for (let b = 0; b < n; b++) this.base[b] = bands[b]
      this.lvBase = level
      this.primed = true
    } else if (!open) {
      this.primed = false
    }
    const aC = 1 - Math.exp(-dt / CONTRAST_TAU)
    const top = this.top
    top.fill(0)
    for (let b = 0; b < n; b++) {
      const dev = bands[b] - this.base[b]
      this.base[b] += dev * aC
      const c = clamp01(dev * CONTRAST_GAIN) * gateEnv
      this.contrast[b] = c
      // running top-N by insertion. N is 6 and this runs 93.75 times a
      // second: a linear scan beats any structure worth allocating.
      if (c > top[DYNAMICS_TOP_N - 1]) {
        let i = DYNAMICS_TOP_N - 1
        while (i > 0 && top[i - 1] < c) { top[i] = top[i - 1]; i-- }
        top[i] = c
      }
    }
    let sum = 0
    for (let i = 0; i < DYNAMICS_TOP_N; i++) sum += top[i]
    const aL = 1 - Math.exp(-dt / LEVEL_CONTRAST_TAU)
    const lvDev = level - this.lvBase
    this.lvBase += lvDev * aL
    return {
      levelContrast: clamp01(lvDev * LEVEL_CONTRAST_GAIN) * gateEnv,
      dynamics: sum / DYNAMICS_TOP_N,
    }
  }
}


// ---------------------------------------------------------------------------
// Articulation: each band mapped into its OWN recent dynamic range.
// ---------------------------------------------------------------------------
//
// See ARTIC_HI_TAU in analyserConstants for the argument. Short version: the
// absolutes are near-DC after the AGC, and the contrast channel deletes
// anything periodic (a steady hi-hat raises its own baseline to meet itself),
// so neither of them can show a groove. This one can: a band is reported by
// where it sits between its own slowly-falling peak and slowly-rising floor,
// so every strike swings the full range however regular the pattern is.
//
// PURE. State advances only through dt, exactly like every other stage here.
export class ArticulationTracker {
  readonly artic: Float32Array
  private readonly hi: Float32Array
  private readonly lo: Float32Array
  private primed = false
  private age = 0

  constructor(nBands: number = N_BANDS) {
    this.artic = new Float32Array(nBands)
    this.hi = new Float32Array(nBands)
    this.lo = new Float32Array(nBands)
  }

  reset(): void {
    this.artic.fill(0)
    this.hi.fill(0)
    this.lo.fill(0)
    this.primed = false
    this.age = 0
  }

  /**
   * Shift both followers by a change in AGC gain.
   *
   * The display mapping is v = clamp01((db - FLOOR)/SPAN) ^ GAMMA, and the
   * gain enters `db` additively, so d dB of gain is exactly d/SPAN in the
   * pre-gamma coordinate. Undo the gamma, shift, redo it: the stored range
   * lands where the band values are about to, and the followers stay valid
   * through the movement instead of having to be blanked while it happens.
   * See AGC_GAIN_SHIFT_MIN_DB for what that blanking cost.
   */
  shiftGain(dGainDb: number): void {
    if (!this.primed || Math.abs(dGainDb) < AGC_GAIN_SHIFT_MIN_DB) return
    const du = dGainDb / (DISP_CEIL_DB - DISP_FLOOR_DB)
    const inv = 1 / DISP_GAMMA
    const n = this.artic.length
    for (let b = 0; b < n; b++) {
      let u = Math.pow(this.hi[b], inv) + du
      this.hi[b] = u <= 0 ? 0 : u >= 1 ? 1 : Math.pow(u, DISP_GAMMA)
      u = Math.pow(this.lo[b], inv) + du
      this.lo[b] = u <= 0 ? 0 : u >= 1 ? 1 : Math.pow(u, DISP_GAMMA)
    }
  }

  step(bands: Float32Array, open: boolean, gateEnv: number, dt: number): void {
    const n = this.artic.length
    if (open && !this.primed) {
      // Prime both followers ON the first open frame. Starting hi at 0 would
      // spend a whole ARTIC_HI_TAU reporting every band at full swing, which
      // is a flash on every unmute rather than the music starting. Everything
      // the AGC does after this is tracked by shiftGain, so priming here no
      // longer commits the followers to whatever the level happened to be
      // before the gain had found it.
      // AROUND a plausible range, not AT a zero one: see ARTIC_PRIME_SPAN.
      // Priming hi = lo meant the next few seconds were measured against a
      // range still opening out, and everything read too big.
      this.age = 0
      const half = ARTIC_PRIME_SPAN * 0.5
      for (let b = 0; b < n; b++) {
        const v0 = bands[b]
        this.hi[b] = v0 + half > 1 ? 1 : v0 + half
        this.lo[b] = v0 - half < 0 ? 0 : v0 - half
      }
      this.primed = true
    } else if (!open) {
      this.primed = false
    }
    /* WARMING TIME CONSTANTS.
       The two followers are what a band's range IS, and until they have found
       it every reading is taken against a range that is not the band's own.
       At their designed speeds that takes about twelve seconds, and measured
       from a cold start the sub region reported 0.94 in its first second
       against 0.59 once settled -- so the first ten seconds of every track,
       and of every unmute, were 15-25% oversized. Starting fast and slowing to
       the designed constants is the running-estimator's answer: the range is
       usable within a couple of seconds and just as immovable a minute later. */
    this.age += dt
    const aHi = 1 - Math.exp(-dt / Math.min(ARTIC_HI_TAU, 0.25 + this.age))
    const aLo = 1 - Math.exp(-dt / Math.min(ARTIC_LO_TAU, 0.45 + this.age))
    for (let b = 0; b < n; b++) {
      const v = bands[b]
      // peak: instant up, slow decay toward the current value
      if (v > this.hi[b]) this.hi[b] = v
      else this.hi[b] += (v - this.hi[b]) * aHi
      // floor: instant down, slow rise toward the current value
      if (v < this.lo[b]) this.lo[b] = v
      else this.lo[b] += (v - this.lo[b]) * aLo
      // A band cannot claim more range than it plausibly has; without this a
      // single anomalous trough pins the floor for ARTIC_LO_TAU and every
      // reading until then is taken against a range that never existed.
      if (this.hi[b] - this.lo[b] > ARTIC_MAX_SPAN) this.lo[b] = this.hi[b] - ARTIC_MAX_SPAN
      const span = this.hi[b] - this.lo[b]
      if (span <= ARTIC_MIN_SPAN) { this.artic[b] = 0; continue }
      // fade in over ARTIC_SPAN_KNEE rather than popping on at the threshold
      const trust = span >= ARTIC_MIN_SPAN + ARTIC_SPAN_KNEE
        ? 1 : (span - ARTIC_MIN_SPAN) / ARTIC_SPAN_KNEE
      // ...weighted by how PRESENT the band is, so a barely-there band cannot
      // swing as hard as a lead just because its own small range is
      // well-defined. See ARTIC_PRESENCE_LO.
      const pres = ARTIC_PRESENCE_MIN + (1 - ARTIC_PRESENCE_MIN)
        * clamp01((this.hi[b] - ARTIC_PRESENCE_LO) / ARTIC_PRESENCE_SPAN)
      this.artic[b] = clamp01((v - this.lo[b]) / span) * trust * pres * gateEnv
    }
  }
}

// ---------------------------------------------------------------------------
// Per-region onset detection: a kick, a snare and a hat are separate events.
// ---------------------------------------------------------------------------
//
// One flux detector over the whole spectrum can only ever say "something
// happened", so every renderer had exactly one event to react to and a hat
// and a kick necessarily caused the same thing. This runs the same normalised
// spectral-flux rule independently inside each region, against that region's
// own rolling median, with its own refractory.
//
// Each region's flux is a ratio of same-frame magnitudes drawn from the same
// bins, so it is volume invariant on its own -- no AGC involvement.
/* >= RFLUX_WINDOW_S of hops at any supported rate -- and 128 was not.
   The hop is a fixed number of SAMPLES, so the hop RATE is the device's
   sample rate over 512: 93.75/s at 48 kHz but 187.5/s at 96, which a USB
   interface or an external DAC will happily hand Chromium. At 128 the ring
   held 0.68 s there instead of 0.9, so the rolling median every regional
   onset is thresholded against was quietly computed over a shorter window on
   exactly the hardware most likely to belong to somebody who cares. 256
   covers 0.9 s up to 145 kHz and costs six kilobytes. */
const RRING = 256

export class RegionFlux {
  /** onset strength per region this frame, 0 where nothing fired */
  readonly hit = new Float32Array(N_REGIONS)
  /**
   * MONOTONIC count of onsets per region. `hit` describes one analysis hop
   * (93.75/s) while the renderers step at their own frame rate, so a consumer
   * that reads `hit` directly double-counts an onset at 120 fps and drops one
   * at 30 -- measured as a 12% difference in mean size between the two. The
   * beat channel has always been a counter for exactly this reason; these are
   * the same thing per region. Diff it, never threshold it.
   *
   * (Named `onsets`, not `count`: this class already has a private `count`
   * for how full the flux ring is, and two fields a letter apart in the same
   * object is exactly how the wrong one gets read.)
   */
  readonly onsets = new Float32Array(N_REGIONS)
  /**
   * MONOTONIC sum of onset STRENGTHS per region, the companion to `onsets`.
   *
   * The count alone is not enough. `hit` holds a strength for exactly one hop
   * and is cleared on the next, so a renderer slower than 93.75 Hz sees from
   * the counter that an onset happened but has already lost how hard it was,
   * and falls back to the floor value. Measured, that made the low-end
   * transient run 0.160 at 24 fps against 0.455 at 144 -- a 185% difference
   * on identical audio, and by far the largest frame-rate sensitivity left in
   * the chain. Diffing this instead delivers the same total impulse per
   * second of audio at any frame rate.
   */
  readonly energy = new Float64Array(N_REGIONS)
  /** raw normalised flux per region, for share calculations */
  readonly flux = new Float32Array(N_REGIONS)
  private readonly ring = new Float32Array(N_REGIONS * RRING)
  private readonly scratch = new Float32Array(RRING)
  private readonly since = new Float32Array(N_REGIONS)
  /* the attack detector's two envelopes and its edge latch -- see
     ATTACK_MULT. `den` is this hop's region magnitude sum, kept so decide()
     can read what measure() computed without walking the bins twice. */
  private readonly envF = new Float32Array(N_REGIONS)
  /* envF BEFORE this hop folded itself in. The rising test has to compare
     the hop against the follower's PAST, not against a follower that has
     already absorbed 83% of the hop being tested -- doing the latter needs a
     13% jump to register as a rise, which is more than the first hop of a
     kick manages inside an 85 ms window, so the first qualifying hop was
     rejected and the fire slid ~40 ms later onto the flux peak. Measured:
     detection moved from 23 ms before the kick to 18 ms after it, and the
     strength saturated at 1.000 against a calibrated 0.45. */
  private readonly envFPrev = new Float32Array(N_REGIONS)
  private readonly envS = new Float32Array(N_REGIONS)
  private readonly atkAbove = new Uint8Array(N_REGIONS)
  private readonly den = new Float32Array(N_REGIONS)
  private idx = 0
  private count = 0

  reset(): void {
    this.hit.fill(0); this.flux.fill(0); this.ring.fill(0)
    this.onsets.fill(0)
    this.energy.fill(0)
    this.since.fill(1)
    this.envF.fill(0); this.envFPrev.fill(0)
    this.envS.fill(0); this.atkAbove.fill(0); this.den.fill(0)
    this.idx = 0; this.count = 0
  }

  /**
   * MEASURE ONLY -- must be called BEFORE the broadband flux pass, which
   * overwrites prevMag in place.
   *   mag / prevMag: this and the previous hop's magnitudes.
   *   edges: band -> bin index table, so regions map onto real bins.
   *   havePrev: false on the very first hop, when prevMag is all zeros and
   *   every region would otherwise read a full-scale rise.
   */
  measure(mag: Float32Array, prevMag: Float32Array, edges: Int32Array,
          havePrev: boolean, dt: number): void {
    // The whole frame's magnitude, used to stop an EMPTY region turning its
    // own noise floor into a full-scale onset. See RFLUX_FRAME_FLOOR.
    let denAll = 0
    {
      const lo = edges[0]
      const hi = Math.min(edges[N_BANDS], mag.length)
      for (let k = lo; k < hi; k++) denAll += mag[k]
    }
    const floor = denAll * RFLUX_FRAME_FLOOR
    for (let r = 0; r < N_REGIONS; r++) {
      const reg = REGIONS[r]
      const lo = edges[reg[0]]
      const hi = Math.min(edges[reg[1]], mag.length)
      let num = 0, den = 0
      for (let k = lo; k < hi; k++) {
        const m = mag[k]
        const d = m - prevMag[k]
        if (d > 0) num += d
        den += m
      }
      const fx = havePrev ? num / (den + floor + FLUX_EPS) : 0
      this.flux[r] = fx
      this.ring[r * RRING + this.idx] = fx
      this.since[r] += dt
      /* THE ATTACK ENVELOPES. `den` is the region's own magnitude sum, so
         both envelopes scale with the volume knob and their RATIO does not.
         Asymmetric on the fast one (fast up, slower down) because an attack
         is a rise and the fall is what has to clear before the next note. */
      this.den[r] = den
      const up = 1 - Math.exp(-dt / ATTACK_FAST_ATK_S)
      const dn = 1 - Math.exp(-dt / ATTACK_FAST_REL_S)
      this.envFPrev[r] = this.envF[r]
      this.envF[r] += (den - this.envF[r]) * (den > this.envF[r] ? up : dn)
      this.envS[r] += (den - this.envS[r]) * (1 - Math.exp(-dt / ATTACK_SLOW_S))
    }
    this.idx = (this.idx + 1) % RRING
    if (this.count < RRING) this.count++
  }

  /**
   * THRESHOLD -- call after the gate state for this hop is known.
   *   haveTd / lowRise: whether a time-domain low-end reading exists for
   *   this hop and whether it is going up. See ATTACK_TD_MARGIN.
   */
  decide(open: boolean, dt: number, haveTd = false, lowRise = false): void {
    this.hit.fill(0)
    if (!open || this.count < 8) {
      /* A LATCH THAT SURVIVES A CLOSED GATE FIRES ON THE FIRST HOP AFTER IT.
         The ratio can easily be above the bar through a silence (both
         envelopes decay toward zero together and the quotient is noise), so
         a latch left set through the quiet turns the first note of the next
         passage into a non-event and the second into a double. Clear it. */
      this.atkAbove.fill(0)
      return
    }

    let want = Math.round(RFLUX_WINDOW_S / Math.max(dt, 1e-4))
    if (want < 4) want = 4
    if (want > RRING) want = RRING
    const len = Math.min(want, this.count)
    for (let r = 0; r < N_REGIONS; r++) {
      const base = r * RRING
      for (let i = 0; i < len; i++) {
        this.scratch[i] = this.ring[base + ((this.idx - 1 - i + RRING * 2) % RRING)]
      }
      const w = this.scratch.subarray(0, len)
      w.sort()
      const median = w[len >> 1]
      const fx = this.flux[r]
      /* THE RISING-EDGE GUARD (see ATTACK_GATE_REGIONS). Both detectors
         below answer "did something start"; a decay tail is the one thing
         that can look like a start to a median test and cannot look like one
         to an envelope. Costs a real onset nothing: envF has a 6 ms rise, so
         it is already above envS on the hop the flux peaks. */
      /* BOTH NEW TESTS ARE FOR SUB AND LOW ONLY -- see ATTACK_GATE_REGIONS.
         Everything from 295 Hz up keeps the median detector it always had,
         unchanged, because up there the material is noise-like and an event
         against a background is exactly what a median test is for. */
      const lowEnd = r < ATTACK_GATE_REGIONS
      const spectralRise = this.den[r] > this.envFPrev[r] * ATTACK_RISE_MARGIN
      /* EITHER witness will do, and they cover each other's blind spot.
         The window sees a 41 Hz note under a busy right hand that the
         broadband lowpass cannot pick out of thirteen hammer thuds a second;
         the samples see a kick 15 ms before the window has enough of it to
         say so. A tail is refused by both, which is all the guard has to do. */
      const rising = !lowEnd || this.since[r] > ATTACK_TAIL_S || spectralRise
        || (haveTd && r < ATTACK_TD_REGIONS && lowRise)
      const ratio = lowEnd ? this.envF[r] / (this.envS[r] + FLUX_EPS) : 0
      const atkAbove = ratio > ATTACK_MULT[r]
      const atkEdge = atkAbove && !this.atkAbove[r]
        && fx > RFLUX_STRENGTH_REF[r] * ATTACK_MIN_FLUX_FRAC
      this.atkAbove[r] = atkAbove ? 1 : 0
      const fluxFires = fx > median * RFLUX_MULT + RFLUX_FLOOR
      if ((fluxFires || atkEdge) && rising && this.since[r] >= RFLUX_REFRACTORY[r]) {
        this.since[r] = 0
        // Detection above is RELATIVE (a ratio to this region's own rolling
        // median, or to its own slow envelope, so it works at any level); the
        // magnitude is ABSOLUTE, taken from the frame-floored flux itself.
        // See RFLUX_STRENGTH_REF for why: a purely relative strength made a
        // harp pluck hit as hard as a kick.
        //
        // WHICH DETECTOR NOTICED THE NOTE SAYS NOTHING ABOUT HOW BIG IT WAS.
        // The attack detector is a RATIO, and a ratio is exactly what must not
        // set a magnitude -- a harp pluck in a quiet passage has a bigger
        // envelope ratio than a kick in a loud one. Tried, and measured: the
        // ratio raised the impulse per kick from 0.54 to 1.38 on clean
        // four-on-floor, which read as gentle music churning as hard as club
        // (0.98 of its swing against a 0.92 bar) and dense phonk sitting
        // permanently inflated. The size stays absolute, off the same
        // frame-floored flux the median path uses; the new detector only
        // decides WHETHER there was a note.
        const s = clamp01(fx / RFLUX_STRENGTH_REF[r])
        this.hit[r] = s < RFLUX_STRENGTH_MIN ? RFLUX_STRENGTH_MIN : s
        this.onsets[r] += 1
        this.energy[r] += this.hit[r]
      }
    }
  }

  /** Share of the current frame's rise that landed in REG_SUB + REG_LOW. */
  lowShare(): number {
    let low = 0, all = 0
    for (let r = 0; r < N_REGIONS; r++) { all += this.flux[r]; if (r <= 1) low += this.flux[r] }
    return all > 1e-9 ? low / all : 0
  }
}

/**
 * THE SIX REGION CHANNELS FOR A BAND-ONLY SOURCE.
 *
 * A source with raw magnitudes gets all of this from SpectrumAnalyser. A
 * source that has only the 24 band values -- Wallpaper Engine, which publishes
 * 64 pre-normalised bins -- got NOTHING: wallpaperAudio allocated the region
 * arrays on its frame and never wrote to them, and because an allocated
 * Float32Array is perfectly truthy the drive took its modern path and read
 * zeros out of every one of them. Measured end to end on that source: the
 * mountains ran 0.024 against 1.242, and the fine detail, the event rate, the
 * low-end transient, the rotation and the surface chaos were all EXACTLY
 * zero. The whole Wallpaper Engine visualiser was a still sphere that pulsed
 * on kicks, and nothing anywhere said so.
 *
 * This computes the same channels the analyser publishes, from bands alone:
 * articulation per band, the six region envelopes with the same time
 * constants, the same time integral a slow renderer needs, and onsets from
 * rising edges (see BAND_ONSET_RISE). Same names, same meanings, same
 * contract -- so the drive treats such a source as a first-class one.
 *
 * PURE, like everything else here: state advances only through dt.
 */
export class BandRegionTracker {
  readonly artic: Float32Array
  readonly regionArtic = new Float32Array(N_REGIONS)
  readonly regionBody = new Float32Array(N_REGIONS)
  readonly regionHit = new Float32Array(N_REGIONS)
  readonly regionCount = new Float32Array(N_REGIONS)
  readonly regionEnergy = new Float64Array(N_REGIONS)
  readonly regionAccum = new Float64Array(N_REGIONS)
  accumTime = 0
  private readonly art: ArticulationTracker
  private readonly prev = new Float32Array(N_REGIONS)
  private readonly since = new Float32Array(N_REGIONS)

  constructor(nBands: number = N_BANDS) {
    this.art = new ArticulationTracker(nBands)
    this.artic = this.art.artic
    this.since.fill(1)
  }

  reset(): void {
    this.art.reset()
    this.regionArtic.fill(0); this.regionBody.fill(0); this.regionHit.fill(0)
    this.regionCount.fill(0); this.regionEnergy.fill(0); this.regionAccum.fill(0)
    this.prev.fill(0); this.since.fill(1)
    this.accumTime = 0
  }

  step(bands: Float32Array, open: boolean, gateEnv: number, dt: number): void {
    this.art.step(bands, open, gateEnv, dt)
    this.regionHit.fill(0)
    for (let r = 0; r < N_REGIONS; r++) {
      const inst = bandRangeMean(this.artic, REGIONS[r])
      const tau = inst > this.regionArtic[r] ? REGION_ATK[r] : REGION_REL[r]
      this.regionArtic[r] += (inst - this.regionArtic[r]) * (1 - Math.exp(-dt / tau))
      this.regionBody[r] = bandRangeMean(bands, REGIONS[r])
      this.regionAccum[r] += this.regionArtic[r] * dt
      this.since[r] += dt
      // a RATE, so the threshold means the same thing at any source rate
      const rate = (this.regionArtic[r] - this.prev[r]) / (dt > 1e-4 ? dt : 1e-4)
      this.prev[r] = this.regionArtic[r]
      if (open && rate > BAND_ONSET_RISE && this.since[r] >= RFLUX_REFRACTORY[r]) {
        this.since[r] = 0
        const s = clamp01(rate / BAND_ONSET_REF)
        this.regionHit[r] = s < RFLUX_STRENGTH_MIN ? RFLUX_STRENGTH_MIN : s
        this.regionCount[r] += 1
        this.regionEnergy[r] += this.regionHit[r]
      }
    }
    this.accumTime += dt
  }
}

/** Mean of `arr` over the half-open band index range [r[0], r[1]). */
export function bandRangeMean(arr: Float32Array, r: readonly [number, number]): number {
  let s = 0
  for (let b = r[0]; b < r[1]; b++) s += arr[b]
  return s / (r[1] - r[0])
}

// ---------------------------------------------------------------------------
// Speech likeness from a band-energy ratio.
// ---------------------------------------------------------------------------
//
// Speech sits in the vocal range with little sub-bass and little sustained
// air. The caller supplies the three group magnitudes on any one consistent
// scale; the RATIO is what carries the judgement, so the scale divides out and
// the result is volume invariant with no AGC involvement.
export class VoiceDetector {
  private env = 0
  // syllabic modulation of the vocal band; see VOICE_MOD_FAST
  private fast = 0
  private slow = 0
  private mod = 0
  /** The modulation index itself, for tests and diagnostics. */
  get modulation(): number { return this.mod }

  reset(): void { this.env = 0; this.fast = 0; this.slow = 0; this.mod = 0 }

  /** Returns the smoothed speech likelihood in [0,1], already gated. */
  step(mSub: number, mVoc: number, mAir: number, gateEnv: number, dt: number): number {
    const score = mVoc / (mVoc + VOICE_SUB_WEIGHT * mSub + VOICE_AIR_WEIGHT * mAir + 1e-12)
    // ---- the syllable test (see VOICE_MOD_FAST) -------------------------
    // A fast and a slow envelope of the same band; how far apart they run is
    // how hard that band is being modulated. Divided by the slow one, so it is
    // a proportion and any common scaling cancels.
    this.fast += (mVoc - this.fast) * (1 - Math.exp(-dt / VOICE_MOD_FAST))
    this.slow += (mVoc - this.slow) * (1 - Math.exp(-dt / VOICE_MOD_SLOW))
    if (this.fast < 1e-30) this.fast = 0        // no subnormal slow paths
    if (this.slow < 1e-30) this.slow = 0
    const dev = this.slow > 1e-12 ? Math.abs(this.fast - this.slow) / this.slow : 0
    this.mod += (dev - this.mod) * (1 - Math.exp(-dt / VOICE_MOD_TAU))
    const modGate = clamp01((this.mod - VOICE_MOD_LO) / VOICE_MOD_SPAN)
    // near silence there is nothing to judge, so HOLD the last judgement
    // rather than let a noise floor's spectral shape rewrite it
    const inst = gateEnv < VOICE_HOLD_GATE
      ? this.env
      : clamp01((score - VOICE_SCORE_LO) / VOICE_SCORE_SPAN) * modGate
    // fast up, slow down -- see VOICE_ATK
    const vTau = inst > this.env ? VOICE_ATK : VOICE_REL
    this.env += (inst - this.env) * (1 - Math.exp(-dt / vTau))
    if (this.env < 1e-30) this.env = 0
    return this.env * gateEnv
  }
}

/** Sum of `arr` over the half-open band index range [r[0], r[1]). */
export function bandRangeSum(arr: Float32Array, r: readonly [number, number]): number {
  let s = 0
  for (let b = r[0]; b < r[1]; b++) s += arr[b]
  return s
}

// ---------------------------------------------------------------------------
// Output contract (spec 2.10)
// ---------------------------------------------------------------------------

export interface AnalysisFrame {
  bands: Float32Array   // 24, each in [0,1], exactly 0 when gated
  level: number         // broadband, same pipeline, [0,1]
  gateEnv: number       // [0,1]
  onset: boolean        // spectral-flux onset this frame
  onsetStrength: number // [0,1]
  kick: boolean         // low-band ratio onset
  // ---- dynamics channel: each band's deviation ABOVE its own slow baseline.
  // The absolute bands answer "how loud is this part of the spectrum"; after
  // the AGC that answer barely changes, which is why a renderer driven only by
  // them looks static. These answer "how much MORE than usual is happening
  // here right now", which is the question the eye is actually asking.
  // Volume invariant for the same reason `bands` is (see analyserConstants).
  contrast: Float32Array // 24, each in [0,1], exactly 0 when gated
  levelContrast: number  // broadband deviation, [0,1]
  dynamics: number       // mean of the strongest DYNAMICS_TOP_N contrasts, [0,1]
  // ---- speech likeness, [0,1]. A real band-ratio detector, not a band mean.
  // Consumers suppress bass and beats with this, so it has to mean what they
  // think it means.
  voice: number
  // ---- THE beat decision, made once, here. Sources used to each apply their
  // own rule and renderers a further threshold on top, so the cluster and the
  // spheres were reacting to different events in the same track.
  /**
   * RELATIVE LOUDNESS of this moment inside this record, [0,1].
   * 1 = at or above the record's own running loudness, 0 = LOUD_REL_LO dB
   * below it. Volume invariant: a quiet record settles at the same value a
   * loud one does. See LOUD_REF_TAU.
   */
  passage: number
  /**
   * TONAL STRUCTURE of the material, [0,1]. 1 = peaked spectrum (music,
   * speech, drones), 0 = flat spectrum (noise beds, rain, fans). Computed
   * from spectral flatness over the log bands; see TONE_FLAT_LO. Consumers
   * scale their sustained response by this so a noise bed that clears the
   * (deliberately low) gate does not read as a wall of bass.
   */
  tone: number
  // ---- WHAT IS PLAYING (see the sound-class block in analyserConstants) ----
  /**
   * THE FAST BASS ENVELOPE, [0,1]. Time domain, one hop of latency, 4 ms
   * attack -- the low-latency counterpart to the sub region's articulation,
   * which cannot be faster than the analysis window is long. Resolves 808
   * patterns the window smears together. See SUBF_ATK.
   */
  subFast: number
  /** ...and its TIME INTEGRAL, the companion every fast channel here needs.
   *  A renderer slower than the 94 Hz analysis rate sees only the newest hop
   *  and misses everything between two frames -- measured, that left the
   *  mountains 3.4% adrift at 10 fps against a 2.5% budget. Differencing this
   *  against `accumTime` recovers the true average over exactly the interval
   *  a frame covered, at any frame rate. Same contract as regionAccum. */
  subFastAccum: number
  /** Beats per minute of the locked grid, 0 when unlocked. */
  bpm: number
  /** The low end SLIDING, [-1,1]: an 808 glide, a pitched kick, portamento.
   *  Negative is falling. Zero when the bass is static or absent. */
  glide: number
  /**
   * SPECTRAL OCCUPANCY, [0,1]: how much of the spectrum this music actually
   * fills, tonally. A lone sine bass reads 0.00, a full club arrangement
   * 0.90, a string quartet 0.46. On otherwise-identical material it detects
   * SATURATION -- the same bass hard-clipped goes 0.00 to 0.38, because
   * distortion multiplies one tone into a comb of harmonics -- but across
   * different music it is measuring breadth, not distortion, and it is named
   * for what it measures rather than for what it was hoped to measure.
   */
  fullness: number
  /** Crest factor of the loudness, [0,1]: squashed master low, live high. */
  punchiness: number
  /** Spectral centroid, log-mapped to [0,1]. The timbre in one number. */
  brightness: number
  /** Stereo width, [0,1]: side energy over mid+side. 0 = mono. */
  width: number
  /** How much of the energy is being STRUCK rather than sustained, [0,1]. */
  percussive: number
  /** Sustained harmonic presence -- pads, strings, organ, held vocals. */
  pad: number
  /** A cymbal/crash/wash is ringing, [0,1] (decays over CRASH_TAU). */
  crash: number
  /** A crash landed on this frame. */
  crashNow: boolean
  /** A struck TONE landed on this frame (guitar, piano, marimba, pizzicato). */
  pluckNow: boolean
  /** ...and its strength, [0,1], latched at fire time. */
  pluck: number
  /** The harmony changed on this frame (chroma moved off its reference). */
  chordNow: boolean
  /** 12 pitch classes, unit-sum. The harmonic fingerprint of this moment. */
  chroma: Float32Array
  /** A build is under way: brightness and level climbing together, [0,1]. */
  riser: number
  /** An impact landed (the drop, or the first bar back after a break). */
  dropNow: boolean
  /* MONOTONIC COUNTERS for every discrete sound-class event, and strength
     accumulators for the two that carry one. A `...Now` boolean is true for
     ONE 94 Hz hop, so anything sampling the frame at a render rate misses
     events outright -- the same defect the beat counter exists to avoid.
     (Written while a test that sampled the booleans reported zero drops on a
     track that was firing them correctly.) Diffing these is exact at any
     rate, including a headless suite reading one frame per render step. */
  crashCount: number
  crashAccum: number
  pluckCount: number
  pluckAccum: number
  chordCount: number
  dropCount: number
  /** ...and its decaying envelope, [0,1]. */
  drop: number
  /* ═══ THE SEAM BETWEEN TWO SECTIONS ═══════════════════════════════════
     `profileShift` is how far the arrangement RIGHT NOW has walked from the
     arrangement this record has been playing, [0,1] against SECT_DIST. It is
     the one measurement that separates a section change from a quiet bar, and
     it is used twice: to converge the loudness reference at a seam (so the
     mountains stop needing twenty seconds to come back after a drop ends) and
     to turn the body around, because a seam is the one moment in a song where
     reversing the spin reads as musical rather than as a glitch. */
  profileShift: number
  /** A section changed on this frame: the arrangement moved AND the level
   *  moved with it, both persisting past SECT_S. */
  sectionNow: boolean
  /** Monotonic; diff it, do not sample `sectionNow` at a render rate. */
  sectionCount: number
  /* ═══ WHICH BASS NOTE IS PLAYING ══════════════════════════════════════
     Semitone index above BASSN_LO_HZ, or -1 when the low end holds no note.
     Quantised with hysteresis, so a sustained 808 reads ONE stable value and
     a walking bassline reads a new one per note. The terrain seed is a
     deterministic function of this: same note, same mountains. */
  bassNote: number
  /** The bass moved to a different note on this frame. */
  bassNoteNow: boolean
  /** Monotonic count of note changes. */
  bassNoteCount: number
  /** How long the current note has been held, [0,1] against BASSN_HOLD_REF_S.
   *  1 means "this is a sustained note"; near 0 means "these are many". */
  bassHold: number
  /* ═══ HOW HARD, NOT HOW LOUD ═════════════════════════════════════════════
     See the intensity block in analyserConstants. Every one of these is a
     ratio of same-frame quantities, so turning the volume up does not move
     any of them -- only playing harder does. */
  /** How hard the voice is being used, [0,1]: a relaxed low voice reads near
   *  0, a shout near 1. Independent of the speech LIKELIHOOD in `voice`. */
  voiceIntensity: number
  /** How far the harmony moved on the chord change that just fired, [0,1]. */
  chordStrength: number
  /** ...summed, monotonic, so a renderer recovers it at any frame rate. */
  chordAccum: number
  /** How hard the drop that just fired hit, [0,1]. */
  dropStrength: number
  /** ...summed, monotonic. */
  dropAccum: number
  beatNow: boolean      // a beat lands on this frame
  beatStrength: number  // [0,1], decays between beats (BEAT_ENV_TAU)
  // ---- THE TEMPO GRID: a predictive, phase-locked beat clock. When its
  // confidence is high the drive pulses on these instead of on raw onsets --
  // steady like a listener's nod, riding through missed kicks and short
  // breaks. See TempoGrid.
  gridBeatNow: boolean
  gridBeat: number      // monotonic count, companion to `beat`
  gridAccum: number     // monotonic strength sum, companion to beatAccum
  gridConf: number      // [0,1]
  gridBpm: number       // 0 when unlocked; for debug surfaces
  // ---- ARTICULATION: each band's position inside its own recent range.
  // The absolutes are near-DC after the AGC and the contrast channel erases
  // anything periodic; this is the channel that carries the groove. See
  // ARTIC_HI_TAU in analyserConstants for the measurements behind it.
  artic: Float32Array        // 24, each in [0,1], exactly 0 when gated
  // ---- THE SIX REGIONS (REGIONS in analyserConstants): sub, low, lo-mid,
  // mid, high, air. This is what lets a kick and a hat cause DIFFERENT things
  // instead of the same thing at different strengths -- the whole point of
  // "each different sound should have different outputs in the sphere".
  regionArtic: Float32Array  // 6, mean articulation per region, [0,1]
  regionBody: Float32Array   // 6, mean absolute per region, [0,1]
  /**
   * Each region's share of the frame's weighted POWER, summing to 1.
   *
   * regionBody cannot answer "is there anything in this region": it is a
   * display value, and the display window sits under a gain that reaches
   * +40 dB, so on quiet or sparse material the AGC lifts a band's own noise
   * floor and its neighbours' leakage into the middle of the window. Measured
   * on a string piece with nothing below 220 Hz, the sub region still reported
   * a body of 0.415 -- HIGHER than an acoustic track with a real bass note in
   * it -- and the articulation channel, which normalises each band into its
   * own recent range, then swung that leakage across the full range. Terrain
   * swing on the chamber piece came out at 1.557 against 1.507 for a club
   * track. That is a visualiser throwing mountains at a string quartet.
   *
   * A share of the same frame's power is immune to all of it: the gain
   * divides out exactly, so this says what is actually in the mix.
   */
  regionShare: Float64Array
  regionHit: Float32Array    // 6, onset strength this frame, 0 = nothing fired
  regionCount: Float32Array  // 6, MONOTONIC onset counters. Diff, never threshold.
  regionEnergy: Float64Array // 6, MONOTONIC sum of onset strengths. Diff it.
  /**
   * TIME INTEGRAL of each region envelope, and the total time it covers.
   *
   * A renderer samples this frame at ITS frame rate while the analyser
   * produces one every hop (93.75/s), so anything slower than that simply
   * does not observe some hops -- and the peaks it misses are exactly the
   * transients the visualiser exists to show. Measured on identical audio,
   * mean low-end displacement ran 0.835 at 24 fps, 0.990 at 60 and 1.149 at
   * 120, flattening off only once the frame rate passed the hop rate. A 60 Hz
   * monitor was getting 16% less bass reaction than a 144 Hz one.
   *
   * Diffing the integral and dividing by the elapsed time gives the exact
   * time-average over whatever interval the renderer actually covered, so
   * every frame rate sees the same thing. Float64 because it accumulates for
   * as long as the capture runs.
   */
  regionAccum: Float64Array  // 6
  accumTime: number          // seconds of audio integrated so far
  // diagnostics, for the HUD and the tests
  subShare: number      // share of weighted power below vocal fundamentals
  lowFluxShare: number  // share of THIS frame's rise that was low-frequency
  inputDb: number       // hop RMS in dBFS
  loudnessDb: number    // 400 ms momentary
  gainDb: number        // current AGC gain
  frameIndex: number
  /** The show's own drum hits and beat clock (sceneOnsets.ts), packed; optional:
   *  only the worklet capture fills it. Nothing in the sphere reads it. */
  scene?: Float64Array
  /** THE EARS (ears.ts, packed EA layout): drums, the predicted beat, builds/breaths/drops, the voice, notes,
   *  chords. Only the worklet capture fills it; the sphere's drive and the Theater prefer it when present. */
  ears?: Float64Array
}

// ---------------------------------------------------------------------------
// The analyser (core loop verbatim from spec 2.11; gate 2.6, AGC 2.7,
// display window 2.8, transient path 2.9)
// ---------------------------------------------------------------------------

const FLUX_RING_CAP = 256   // >= 1 s of hops at any supported rate

export class SpectrumAnalyser {
  private readonly edges: Int32Array       // N_BANDS + 1
  private readonly wDb: Float32Array       // C-weighting + trim, dB, per band
  private readonly wLin: Float32Array      // same as linear power factors
  private readonly power = new Float32Array(N_BANDS)
  readonly bands = new Float32Array(N_BANDS)

  // dynamics + speech channels (shared implementations, see above)
  private readonly dyn = new DynamicsTracker(N_BANDS)
  private readonly voiceDet = new VoiceDetector()
  private beatEnv = 0
  readonly contrast = this.dyn.contrast
  // articulation + per-region events (the "different sounds, different
  // outputs" machinery -- see REGIONS in analyserConstants)
  private readonly art = new ArticulationTracker(N_BANDS)
  private prevGainDb = 0
  private readonly rflux = new RegionFlux()
  readonly artic = this.art.artic
  readonly regionArtic = new Float32Array(N_REGIONS)
  readonly regionAccum = new Float64Array(N_REGIONS)
  private accumTime = 0
  readonly regionBody = new Float32Array(N_REGIONS)
  readonly regionShare = new Float64Array(N_REGIONS)
  private sinceFluxBeat = 1

  private momentary = 0                    // linear mean power, 400 ms
  private envDb = AGC_ENV_FLOOR_DB         // AGC loudness envelope, dB
  private refDb = AGC_ENV_FLOOR_DB         // programme loudness, much slower
  private refHold = 0                      // how long it has been far out
  private refAge = 0                       // seconds since it was primed
  private tone = 1                         // tonal structure; see frame.tone
  private tonePrimed = false
  private readonly grid = new TempoGrid()  // the predictive beat clock

  /**
   * Flatness of what ARRIVED, not of what is playing.
   *
   * This is the measurement that finally separates a struck string from a
   * struck drum. Frame flatness describes the whole mix, so a sustained
   * tonal bassline made a noise snare landing on top of it read as "tonal",
   * and a club track fired more plucks than a solo piano did. The RISE
   * spectrum -- the positive change in each band since the last hop -- is a
   * harmonic comb for a piano note and broadband hiss for a snare, whatever
   * else happens to be sounding underneath.
   */
  private riseFlat(bLo: number, bHi: number): number {
    let logSum = 0
    let sum = 0
    let n = 0
    for (let b = bLo; b < bHi; b++) {
      const w = Math.max(1, this.edges[b + 1] - this.edges[b])
      const d = this.power[b] - this.prevPower[b]
      const pd = (d > 0 ? d : 0) / w
      logSum += Math.log(pd + TONE_FLAT_EPS)
      sum += pd
      n++
    }
    if (n === 0 || sum <= 0) return 1
    return Math.exp(logSum / n) / (sum / n + TONE_FLAT_EPS)
  }

  /** Spectral flatness over a BAND RANGE, on per-bin power density. Near 0 is
   *  a tone, near 1 is noise. This is what separates a crash from a bowed
   *  string in the same bands, and a piano note from a snare. */
  private regionFlat(bLo: number, bHi: number): number {
    let logSum = 0
    let sum = 0
    let n = 0
    for (let b = bLo; b < bHi; b++) {
      const w = Math.max(1, this.edges[b + 1] - this.edges[b])
      const pd = this.power[b] / w
      logSum += Math.log(pd + TONE_FLAT_EPS)
      sum += pd
      n++
    }
    if (n === 0) return 0
    return Math.exp(logSum / n) / (sum / n + TONE_FLAT_EPS)
  }
  // ---- sound classes ----------------------------------------------------
  private readonly bandHz = new Float32Array(N_BANDS)   // band centres
  private binPc: Int8Array = new Int8Array(0)           // bin -> pitch class
  private bright = 0
  private brightFast = 0
  private brightSlow = 0
  private lvlFast = 0
  private lvlSlow = 0
  private risePrimed = false
  private readonly chroma = new Float32Array(12)
  private readonly chromaRef = new Float32Array(12)
  private readonly chromaRaw = new Float32Array(12)
  private chromaPrimed = false
  private sinceChord = 0
  private percEnv = 0
  private percRef = PERC_REF_MIN
  private padEnv = 0
  private crashEnv = 0
  private sinceCrash = 0
  private crashArm = 0        // strength of a top-end onset awaiting its tail
  private crashArmT = 0
  private crashArmBody = 0
  private readonly regionPow = new Float64Array(N_REGIONS)  // raw, unsmoothed
  private subShareSlow = 0
  private nCrash = 0
  private accCrash = 0
  private nPluck = 0
  private accPluck = 0
  private nChord = 0
  private nDrop = 0
  private sinceSubHit = 9
  private readonly prevPower = new Float32Array(N_BANDS)
  private pluckEnv = 0
  private sincePluck = 0
  private riseEnv = 0
  private dropEnv = 0
  private sinceDrop = 0
  private widthEnv = 0
  private subFastEnv = 0
  /* The time-domain rise test's own follower. `subFastEnv` cannot serve: it
     is a FAST envelope tracking the same signal almost exactly, so "this hop
     against it" is never true and the test rejected 93% of a piano's left
     hand. This one has the same shape as the spectral pair -- 6 ms up, 45 ms
     down -- so a note has to actually exceed where the low end was heading. */
  private tdEnv = 0
  private subFastRef = SUBF_REF_MIN
  private subFastAcc = 0
  private lowCentLog = 0
  private lowCentPrimed = false
  private glideEnv = 0
  private fullEnv = 0
  private crestFast = 0
  private crestSlow = 0
  private crestEnv = 0
  private stepHold = 0                     // level-change detector; see AGC_STEP_DB
  private fastPow = 0                      // 100 ms loudness for that detector
  private readonly shareSlow = new Float64Array(N_REGIONS)  // the record's balance
  private readonly shareFast = new Float64Array(N_REGIONS)  // the balance right now
  private sharePrimed = false
  private newRecHold = 0                   // see NEWREC_DIST
  private shareDist = 0                    // live fast-vs-slow profile distance
  private sectHold = 0                     // see SECT_S
  private sinceSect = SECT_REFRACTORY_S
  private nSect = 0
  private sectNow = false
  private bassSt = 0                       // the held note, in semitones
  private bassNote = -1                    // ...rounded; -1 = no note
  private bassCand = 0                     // a pitch trying to replace it
  private bassCandHold = 0
  private sinceBassN = BASSN_MIN_GAP_S
  private nBassN = 0
  private bassHeldFor = 0
  /** How long the low end has been ABSENT, its own timer -- see the note
   *  where the bass note is decided. */
  private bassAbsentFor = 0
  private bassNotePrimed = false
  private bassNoteNowF = false
  private voxIntens = 0
  private accChord = 0
  private accDrop = 0
  private lastChordStr = 0
  private lastDropStr = 0
  private gainDb = 0                       // AGC gain, dB
  private gateOpen = false
  private holdLeft = 0
  private gateEnv = 0
  private silentFor = 0
  private primed = false
  private momPrimed = false
  private primeGain = false

  // transient path state (spec 2.9)
  private readonly prevMag: Float32Array   // previous hop's |X[k]|
  private havePrev = false
  private readonly fluxRing = new Float32Array(FLUX_RING_CAP)
  private readonly fluxScratch = new Float32Array(FLUX_RING_CAP)
  private fluxCount = 0
  private fluxIdx = 0
  private sinceOnset = 1                   // seconds; init > refractory
  private sinceKick = 1
  // kick biquad (RBJ lowpass at KICK_LP_HZ, Q = 1/sqrt(2)), direct form II transposed
  private readonly kb0: number
  private readonly kb1: number
  private readonly kb2: number
  private readonly ka1: number
  private readonly ka2: number
  private kz1 = 0
  private kz2 = 0
  private kickFast = 0
  private kickSlow = 0
  private kickAbove = false

  private frameIndex = 0
  private readonly frame: AnalysisFrame

  constructor(sampleRate: number, fftN: number = FFT_N) {
    this.edges = buildEdges(sampleRate, fftN)
    this.wDb = buildWeighting(sampleRate, fftN, this.edges)
    this.wLin = new Float32Array(N_BANDS)
    for (let b = 0; b < N_BANDS; b++) this.wLin[b] = Math.pow(10, this.wDb[b] / 10)
    // band CENTRES, for the spectral centroid (geometric: the bands are
    // log-spaced, so the geometric mean is the perceptual middle)
    for (let b = 0; b < N_BANDS; b++) {
      const lo = F_LO * Math.pow(F_HI / F_LO, b / N_BANDS)
      const hi = F_LO * Math.pow(F_HI / F_LO, (b + 1) / N_BANDS)
      this.bandHz[b] = Math.sqrt(lo * hi)
    }
    // FFT bin -> pitch class, for chroma. Built once; -1 means "ignore".
    const nBins = (fftN >> 1) + 1
    this.binPc = new Int8Array(nBins).fill(-1)
    const binHz = sampleRate / fftN
    for (let k = 1; k < nBins; k++) {
      const f = k * binHz
      if (f < F_LO || f > CHROMA_MAX_HZ) continue
      const pc = Math.round(12 * Math.log2(f / 440))
      this.binPc[k] = (((pc % 12) + 12) % 12) as unknown as number
    }
    this.prevMag = new Float32Array((fftN >> 1) + 1)

    // RBJ cookbook lowpass, Q = 1/sqrt(2): alpha = sin(w0)/(2Q) = sin(w0)/sqrt(2)
    const w0 = (2 * Math.PI * KICK_LP_HZ) / sampleRate
    const cw = Math.cos(w0)
    const alpha = Math.sin(w0) * Math.SQRT1_2
    const a0 = 1 + alpha
    this.kb0 = ((1 - cw) / 2) / a0
    this.kb1 = (1 - cw) / a0
    this.kb2 = ((1 - cw) / 2) / a0
    this.ka1 = (-2 * cw) / a0
    this.ka2 = (1 - alpha) / a0

    this.frame = {
      bands: this.bands,
      level: 0,
      gateEnv: 0,
      onset: false,
      onsetStrength: 0,
      kick: false,
      contrast: this.contrast,
      levelContrast: 0,
      dynamics: 0,
      voice: 0,
      passage: 1,
      tone: 1,
      subFast: 0,
      subFastAccum: 0,
      glide: 0,
      fullness: 0,
      punchiness: 0,
      bpm: 0,
      brightness: 0,
      width: 0,
      percussive: 0,
      pad: 0,
      crash: 0,
      crashNow: false,
      pluckNow: false,
      pluck: 0,
      chordNow: false,
      chroma: this.chroma,
      riser: 0,
      dropNow: false,
      drop: 0,
      profileShift: 0,
      sectionNow: false,
      sectionCount: 0,
      bassNote: -1,
      bassNoteNow: false,
      bassNoteCount: 0,
      bassHold: 0,
      voiceIntensity: 0,
      chordStrength: 0,
      chordAccum: 0,
      dropStrength: 0,
      dropAccum: 0,
      crashCount: 0,
      crashAccum: 0,
      pluckCount: 0,
      pluckAccum: 0,
      chordCount: 0,
      dropCount: 0,
      beatNow: false,
      beatStrength: 0,
      gridBeatNow: false,
      gridBeat: 0,
      gridAccum: 0,
      gridConf: 0,
      gridBpm: 0,
      artic: this.artic,
      regionArtic: this.regionArtic,
      regionBody: this.regionBody,
      regionShare: this.regionShare,
      regionHit: this.rflux.hit,
      regionCount: this.rflux.onsets,
      regionEnergy: this.rflux.energy,
      regionAccum: this.regionAccum,
      accumTime: 0,
      subShare: 0,
      lowFluxShare: 0,
      inputDb: -Infinity,
      loudnessDb: -200,
      gainDb: 0,
      frameIndex: 0,
    }
  }

  /**
   * One hop.
   *   mag: |X[k]| for k in [0, N/2], already scaled per HopFft (full-scale
   *        bin-centred sine reads 1.0)
   *   rms: broadband RMS of this hop, max over channels, linear (spec 2.1)
   *   dt:  hop duration in seconds (HOP / sampleRate)
   *   hopSamples: the NEW mono samples of this hop (length HOP), for the
   *        150 Hz kick path (spec 2.9). Each sample must be fed exactly once;
   *        omit to skip kick detection.
   *
   * Returns the AnalysisFrame. The returned object and its bands array are
   * preallocated and REUSED across calls: post a structured-clone copy from
   * the worklet, do not retain the reference across hops.
   */
  process(
    mag: Float32Array,
    rms: number,
    dt: number,
    hopSamples?: Float32Array,
    widthRaw?: number,
  ): AnalysisFrame {
    /* THE CONTRACT ("no NaN or Infinity in any frame, ever") HOLDS FOR ANY
       CALLER, including one whose own FFT ring was already poisoned before
       this library saw the data. A non-finite value that reaches any of the
       exponential integrators below never leaves it -- measured, a single
       glitched 1.3 ms buffer took the whole chain down until restart. The
       worklet sanitizes its ring at the source (so a glitch costs only the
       bad samples); this entry guard is the bulletproof layer under it.
       ~2k finite checks per hop at 94 hops/s: negligible. */
    if (!Number.isFinite(rms)) rms = 0
    for (let k = 0; k < mag.length; k++) if (!Number.isFinite(mag[k])) mag[k] = 0
    if (hopSamples) {
      for (let i = 0; i < hopSamples.length; i++) {
        if (!Number.isFinite(hopSamples[i])) hopSamples[i] = 0
      }
    }
    // ---- 0. normalised spectral flux from RAW magnitudes (spec 2.9) -----
    // Ratio of two quantities that scale identically with gain, so it is
    // volume invariant with no AGC involvement. DC bin excluded (spec 2.3).
    // PER-REGION first: the loop below overwrites prevMag in place, so the
    // regional measurement has no previous hop left to compare against if it
    // runs afterwards. Thresholding happens further down, once the gate for
    // this hop is known.
    this.rflux.measure(mag, this.prevMag, this.edges, this.havePrev, dt)
    let flux = 0
    {
      let num = 0
      let den = 0
      const bins = Math.min(mag.length, this.prevMag.length)
      for (let k = 1; k < bins; k++) {
        const m = mag[k]
        const d = m - this.prevMag[k]
        if (d > 0) num += d
        den += m
        this.prevMag[k] = m
      }
      if (this.havePrev) flux = num / (den + FLUX_EPS)
      else this.havePrev = true            // first frame has no predecessor
    }

    // ---- 1. band powers (spec 2.11) -------------------------------------
    let weighted = 0
    for (let b = 0; b < N_BANDS; b++) {
      let p = 0
      const lo = this.edges[b]
      const hi = Math.min(this.edges[b + 1], mag.length)   // defensive at low sample rates
      for (let k = lo; k < hi; k++) p += mag[k] * mag[k]
      this.power[b] = p
      weighted += p * this.wLin[b]
    }

    // ---- 1b. spectral flatness (for TONE; see the frame field) ----------
    // Per-bin power DENSITY, not band power: the log-spaced high bands hold
    // ten times the bins of the low ones and would otherwise dominate both
    // means. A ratio of same-frame quantities: volume invariant.
    let flatGeo = 0
    let flatSum = 0
    for (let b = 0; b < N_BANDS; b++) {
      const w = Math.max(1, Math.min(this.edges[b + 1], mag.length) - this.edges[b])
      const pd = this.power[b] / w
      flatGeo += Math.log(pd + TONE_FLAT_EPS)
      flatSum += pd
    }
    const flat = Math.exp(flatGeo / N_BANDS) / (flatSum / N_BANDS + TONE_FLAT_EPS)

    // ---- 1c. speech likeness + low-end share (both from linear power) ---
    // Ratios of same-frame powers: scaling the input by k scales every term by
    // k^2, which cancels. Volume invariant with no AGC involvement.
    let pSub = 0, pVoc = 0, pAir = 0
    for (let b = VOICE_SUB_BANDS[0]; b < VOICE_SUB_BANDS[1]; b++) pSub += this.power[b] * this.wLin[b]
    for (let b = VOICE_VOCAL_BANDS[0]; b < VOICE_VOCAL_BANDS[1]; b++) pVoc += this.power[b] * this.wLin[b]
    for (let b = VOICE_AIR_BANDS[0]; b < VOICE_AIR_BANDS[1]; b++) pAir += this.power[b] * this.wLin[b]
    // RMS magnitudes per group, matching the scale the ratio was tuned on
    const mSub = Math.sqrt(pSub / (VOICE_SUB_BANDS[1] - VOICE_SUB_BANDS[0]))
    const mVoc = Math.sqrt(pVoc / (VOICE_VOCAL_BANDS[1] - VOICE_VOCAL_BANDS[0]))
    const mAir = Math.sqrt(pAir / (VOICE_AIR_BANDS[1] - VOICE_AIR_BANDS[0]))
    const subShare = pSub / (weighted + 1e-12)

    // ---- 2. momentary loudness (400 ms mean power) ----------------------
    /* PRIMED, not ramped, on the first frame and after a long silence.
       Starting this integrator at zero means the loudness it reports climbs
       from nothing over a whole MOMENTARY_S -- and the gate opens within
       thirty milliseconds of that, so the AGC primes its envelope on a
       loudness twenty-odd dB below the truth and asks for a large positive
       gain. She is then audibly-visibly HOT while the slew walks it back, and
       every slow follower downstream (presence, the loudness reference, the
       articulation range) is primed on that hot value and takes seconds more
       to recover: measured from a cold start, 25% oversized mountains and 19%
       oversized body, decaying over about ten seconds. Every unmute and every
       track change after a pause did it again. */
    if (!this.momPrimed) {
      this.momentary = weighted
      this.fastPow = weighted
      this.momPrimed = true
    } else {
      this.momentary += (weighted - this.momentary) * (1 - Math.exp(-dt / MOMENTARY_S))
      this.fastPow += (weighted - this.fastPow) * (1 - Math.exp(-dt / AGC_FAST_S))
    }
    const loudDb = 10 * Math.log10(this.momentary + POWER_LOG_EPS)
    const fastDb = 10 * Math.log10(this.fastPow + POWER_LOG_EPS)

    // ---- 3. gate: absolute, hysteretic, held (spec 2.6) -----------------
    const inDb = 20 * Math.log10(rms + GATE_RMS_EPS)
    if (this.gateOpen) {
      if (inDb < GATE_CLOSE_DB) {
        this.holdLeft -= dt
        if (this.holdLeft <= 0) this.gateOpen = false
      } else {
        this.holdLeft = GATE_HOLD_S
      }
    } else if (inDb > GATE_OPEN_DB) {
      this.gateOpen = true
      this.holdLeft = GATE_HOLD_S
      // re-prime after a long gap so a track change cannot swing the gain
      if (!this.primed || this.silentFor > AGC_REPRIME_SILENCE_S) {
        this.envDb = loudDb
        this.primeGain = true        // ...and so is the gain; see below
        this.refDb = loudDb          // a new record is its own reference
        this.refHold = 0
        this.refAge = 0
        this.primed = true
      }
    }
    this.silentFor = this.gateOpen ? 0 : this.silentFor + dt
    // a long silence means the next sound is a new start; prime again
    if (this.silentFor > AGC_REPRIME_SILENCE_S) {
      this.momPrimed = false
      this.tonePrimed = false
      this.sharePrimed = false
      this.newRecHold = 0
      this.grid.reset()          // a new start deserves a fresh tempo lock
      this.shareDist = 0
      this.sectHold = 0; this.sinceSect = SECT_REFRACTORY_S; this.nSect = 0
      this.sectNow = false
      this.bassSt = 0; this.bassNote = -1; this.bassCand = 0
      this.bassCandHold = 0; this.sinceBassN = BASSN_MIN_GAP_S
      this.bassHeldFor = 0; this.bassAbsentFor = 0; this.bassNotePrimed = false
      this.bassNoteNowF = false
      this.voxIntens = 0
      this.accChord = 0; this.accDrop = 0
      this.lastChordStr = 0; this.lastDropStr = 0
    }

    const gTarget = this.gateOpen ? 1 : 0
    const gTau = gTarget > this.gateEnv ? GATE_ATK_S : GATE_REL_S
    this.gateEnv += (gTarget - this.gateEnv) * (1 - Math.exp(-dt / gTau))
    if (this.gateEnv < GATE_ENV_ZERO_EPS) this.gateEnv = 0   // exact zero: silence is still

    // ---- 3b. tonal structure --------------------------------------------
    // Asymmetric on purpose: near-silence between syllables and between the
    // beats of sparse music is near-FLAT (all bands at the floor together),
    // so falling as fast as it rises would chew through speech. Only stepped
    // while the gate is open; held through a closed gate so the first frame
    // of the next passage is judged by what the material was, and re-primed
    // with the followers after a long silence.
    if (this.gateOpen) {
      const toneRaw = 1 - clamp01((flat - TONE_FLAT_LO) / TONE_FLAT_SPAN)
      if (!this.tonePrimed) {
        this.tone = toneRaw
        this.tonePrimed = true
      } else {
        const tTau = toneRaw > this.tone ? TONE_ATK : TONE_REL
        this.tone += (toneRaw - this.tone) * (1 - Math.exp(-dt / tTau))
      }
    }

    // ---- 3c. speech likeness ---------------------------------------------
    const voice = this.voiceDet.step(mSub, mVoc, mAir, this.gateEnv, dt)

    /* ═══ HOW HARD THE VOICE IS BEING USED ═══════════════════════════════
       `voice` is a LIKELIHOOD -- is this speech at all -- and it is the same
       for a murmur and a scream. The asked-for behaviour is that the second
       moves her more, without the volume knob moving anything:
         "a low voice produces normal reaction, and then a high pitched voice
          where there is screaming should produce more"

       Two ratios, both taken inside the vocal band so both are invariant to
       level:
         PITCH   where the band's centre of gravity sits. A raised voice
                 climbs; a chest-voice murmur sits at the bottom.
         PRESS   how much of the band lives in its upper half. A pressed or
                 shouted voice throws far more into its upper harmonics than
                 a relaxed one at the same pitch -- this is the part that
                 separates a shout from a high, soft voice.
       Blended by VOX_PITCH_MIX and smoothed, because it scales a reaction
       rather than triggering one. */
    let vNum = 0, vDen = 1e-20, vHi = 0
    {
      const lo = VOICE_VOCAL_BANDS[0], hi = VOICE_VOCAL_BANDS[1]
      const mid = (lo + hi) >> 1
      for (let b = lo; b < hi; b++) {
        const p = this.power[b] * this.wLin[b]
        vNum += this.bandHz[b] * p
        vDen += p
        if (b >= mid) vHi += p
      }
    }
    const vCent = vNum / vDen
    const vPitch = clamp01(Math.log2(Math.max(VOX_LO_HZ, vCent) / VOX_LO_HZ)
      / Math.log2(VOX_HI_HZ / VOX_LO_HZ))
    const vPress = clamp01((vHi / vDen - VOX_SHARE_LO) / (VOX_SHARE_HI - VOX_SHARE_LO))
    const vTgt = this.gateOpen
      ? clamp01(vPitch * VOX_PITCH_MIX + vPress * (1 - VOX_PITCH_MIX)) : 0
    this.voxIntens += (vTgt - this.voxIntens) * (1 - Math.exp(-dt / VOX_INTENS_TAU))

    // ---- 4. AGC, FROZEN while the gate is shut (spec 2.7) ---------------
    if (this.gateOpen) {
      const tau = loudDb > this.envDb ? AGC_ATK_S : AGC_REL_S
      this.envDb += (loudDb - this.envDb) * (1 - Math.exp(-dt / tau))
      if (this.envDb < AGC_ENV_FLOOR_DB) this.envDb = AGC_ENV_FLOOR_DB

      let want = AGC_TARGET_DB - this.envDb
      if (want > AGC_GAIN_MAX_DB) want = AGC_GAIN_MAX_DB
      if (want < AGC_GAIN_MIN_DB) want = AGC_GAIN_MIN_DB

      if (this.primeGain) {
        /* NO SLEW AT A START. The slew rate exists so the gain cannot lurch
           audibly while a record plays; it has no business deciding what the
           first second of a record looks like. Because the envelope is primed
           on a momentary loudness that is now itself primed (see above), the
           gain this asks for is already the right one -- walking to it at
           24 dB/s only guaranteed that everything downstream spent the first
           seconds measuring a level that was still moving, and the slow
           followers then carried that error for ten seconds more. */
        this.gainDb = want
        this.primeGain = false
        this.stepHold = 0
      } else {
        // A LEVEL CHANGE, NOT PROGRAMME DYNAMICS. Measured against the FAST
        // loudness: on a volume step the slow envelope and the slewed gain
        // chase each other, so the want-gain gap stays small while both are
        // wrong together for seconds -- and the 400 ms momentary itself
        // takes 3.7 s to read a 40 dB drop (see AGC_FAST_S). The floor keeps
        // a dramatic pause's decaying tail from arming it (AGC_STEP_FLOOR_DB).
        let freshWant = AGC_TARGET_DB - fastDb
        if (freshWant > AGC_GAIN_MAX_DB) freshWant = AGC_GAIN_MAX_DB
        if (freshWant < AGC_GAIN_MIN_DB) freshWant = AGC_GAIN_MIN_DB
        // Direction-aware: the quieter direction carries the musical
        // ambiguity (breaks, fade-outs) and gets the long hold plus the
        // pause-tail floor; the louder direction is unambiguous and fires
        // fast. See AGC_STEP_UP_S.
        const stepGap = freshWant - this.gainDb
        const armed = stepGap > 0
          ? stepGap > AGC_STEP_DB && fastDb > AGC_STEP_FLOOR_DB
          : stepGap < -AGC_STEP_DB
        if (armed) this.stepHold += dt
        else this.stepHold = 0
        if (this.stepHold > (stepGap < 0 ? AGC_STEP_UP_S : AGC_STEP_S)) {
          this.gainDb = freshWant
          // The stale power tail in the momentary would drag everything
          // straight back: reprime the integrator on the fast window, the
          // same act as the prime at a start.
          this.momentary = this.fastPow
          this.envDb = fastDb
          /* The programme reference is re-primed as a NEW RECORD, not shifted
             by the jump. The jump is measured against a 100 ms window, which
             is beat-hot or beat-cold by a few dB depending on where in the
             bar it fires -- shifting refDb by it left `passage` biased and
             the dyn-scaled channels (mountains, thump, pop) sitting 11% low
             for the full 25 s of LOUD_REF_TAU (measured). The warming refTau
             (0.5 s -> 25 s, see below) re-finds the true reference within a
             couple of seconds, exactly as it does at a track start. */
          this.refDb = fastDb
          this.refAge = 0
          this.refHold = 0
          this.stepHold = 0
        } else {
          const d = want - this.gainDb
          const step = (d > 0 ? AGC_SLEW_UP : AGC_SLEW_DN) * dt
          this.gainDb += Math.abs(d) <= step ? d : (d > 0 ? step : -step)
        }
      }

      // ...and the far slower PROGRAMME reference the AGC is measured against.
      // Frozen with the AGC while the gate is shut, for the same reason.
      /* A WARMING TIME CONSTANT.
         Priming lands on whatever the 400 ms momentary loudness happened to
         be on the frame the gate opened, which is part-way up its own attack
         and therefore too low. Against a 25 s follower that error survives
         for most of a minute, and while it does every passage reads as louder
         than the record -- measured, the first eight seconds of every track
         came out 20% oversized. Starting fast and slowing to LOUD_REF_TAU is
         the running-mean estimator's own answer to the same problem: the
         reference is trustworthy within a couple of seconds and immovable by
         a breakdown a minute later. */
      this.refAge += dt
      // deviation-aware: near-right tracks fast (song-switch residue washes
      // out), far-off tracks slow (breakdowns keep their contrast). See
      // LOUD_REF_NEAR_TAU for the measurements.
      const refDev = Math.abs(loudDb - this.refDb)
      const farness = clamp01((refDev - LOUD_REF_NEAR_DB) / LOUD_REF_FAR_SPAN)
      const settledTau = LOUD_REF_NEAR_TAU + (LOUD_REF_TAU - LOUD_REF_NEAR_TAU) * farness
      const refTau = Math.min(settledTau, 0.5 + this.refAge)
      this.refDb += (loudDb - this.refDb) * (1 - Math.exp(-dt / refTau))
      if (this.refDb < AGC_ENV_FLOOR_DB) this.refDb = AGC_ENV_FLOOR_DB
      // A big deviation held this long is a new record, not a quiet passage.
      // See LOUD_REPRIME_DB.
      if (Math.abs(loudDb - this.refDb) > LOUD_REPRIME_DB) {
        this.refHold += dt
        if (this.refHold > LOUD_REPRIME_S) { this.refDb = loudDb; this.refHold = 0 }
      } else {
        this.refHold = 0
      }
    }

    // ---- 5. per-band dB -> display window -> gate (spec 2.8, 2.11) ------
    const span = DISP_CEIL_DB - DISP_FLOOR_DB
    for (let b = 0; b < N_BANDS; b++) {
      const db = 10 * Math.log10(this.power[b] + POWER_LOG_EPS)
               + this.wDb[b] + this.gainDb - AGC_TARGET_DB
      let v = (db - DISP_FLOOR_DB) / span
      v = v < 0 ? 0 : v > 1 ? 1 : v
      if (DISP_GAMMA !== 1) v = Math.pow(v, DISP_GAMMA)
      this.bands[b] = v * this.gateEnv
    }
    // broadband level through the same pipeline
    let lv = (loudDb + this.gainDb - AGC_TARGET_DB - DISP_FLOOR_DB) / span
    lv = clamp01(lv)
    if (DISP_GAMMA !== 1) lv = Math.pow(lv, DISP_GAMMA)
    const level = lv * this.gateEnv

    // ---- 5b. dynamics: deviation of each band above its own baseline -----
    const dynOut = this.dyn.step(this.bands, level, this.gateOpen, this.gateEnv, dt)
    const levelContrast = dynOut.levelContrast
    const dynamics = dynOut.dynamics

    /* ═══ THE LOW END'S TIME-DOMAIN RISE, COMPUTED BEFORE THE DECISION ═══
       This is the same 150 Hz lowpass and the same RMS the kick detector
       below has always used; it is only hoisted above the region decision so
       that decision can read it. See ATTACK_TD_MARGIN. `subFastEnv` is still
       the PREVIOUS hop's value here -- it is advanced in the kick block --
       which is exactly the comparison wanted: this hop against the past. */
    let kickRms = -1
    let lowRise = false
    if (hopSamples && hopSamples.length > 0) {
      let z1 = this.kz1
      let z2 = this.kz2
      let acc = 0
      for (let i = 0; i < hopSamples.length; i++) {
        const x = hopSamples[i]
        const y = this.kb0 * x + z1
        z1 = this.kb1 * x - this.ka1 * y + z2
        z2 = this.kb2 * x - this.ka2 * y
        acc += y * y
      }
      // flush denormals so a long silence cannot degrade into slow math
      this.kz1 = Math.abs(z1) < 1e-30 ? 0 : z1
      this.kz2 = Math.abs(z2) < 1e-30 ? 0 : z2
      kickRms = Math.sqrt(acc / hopSamples.length)
      const tdPrev = this.tdEnv
      this.tdEnv += (kickRms - this.tdEnv) * (kickRms > this.tdEnv
        ? 1 - Math.exp(-dt / ATTACK_FAST_ATK_S)
        : 1 - Math.exp(-dt / ATTACK_FAST_REL_S))
      lowRise = kickRms > tdPrev * ATTACK_TD_MARGIN
    }

    // ---- 5c. articulation + the six regions ------------------------------
    // Carry the followers along with any AGC movement BEFORE measuring
    // against them, so a drop, a breakdown or a track change moves the range
    // rather than invalidating it. See AGC_GAIN_SHIFT_MIN_DB.
    this.art.shiftGain(this.gainDb - this.prevGainDb)
    this.prevGainDb = this.gainDb
    this.art.step(this.bands, this.gateOpen, this.gateEnv, dt)
    this.rflux.decide(this.gateOpen, dt, kickRms >= 0, lowRise)
    for (let r = 0; r < N_REGIONS; r++) {
      // Enveloped HERE rather than on the render thread: see REGION_ATK.
      // Fast up, slower down, so a transient's peak survives long enough for
      // a 30 fps renderer to see it at all.
      const inst = bandRangeMean(this.artic, REGIONS[r])
      const tau = inst > this.regionArtic[r] ? REGION_ATK[r] : REGION_REL[r]
      this.regionArtic[r] += (inst - this.regionArtic[r]) * (1 - Math.exp(-dt / tau))
      this.regionBody[r] = bandRangeMean(this.bands, REGIONS[r])
      // ...and the region's share of the frame's weighted power, which the
      // AGC cannot inflate. See AnalysisFrame.regionShare.
      let ps = 0
      for (let b = REGIONS[r][0]; b < REGIONS[r][1]; b++) ps += this.power[b] * this.wLin[b]
      this.regionShare[r] = ps / (weighted + 1e-20)
      // the RAW region power, unsmoothed: the crash detector needs a measure
      // that a display-band release cannot fake (see CRASH_SUSTAIN)
      this.regionPow[r] = ps
      // ...and integrate it, so a renderer slower than the hop rate can still
      // recover the true average rather than whichever hops it happened to
      // land on. See regionAccum on AnalysisFrame.
      this.regionAccum[r] += this.regionArtic[r] * dt
    }
    this.accumTime += dt
    // ---- 5d. new-record detection by spectral balance (see NEWREC_DIST) --
    if (this.gateOpen) {
      if (!this.sharePrimed) {
        this.shareSlow.set(this.regionShare)
        this.shareFast.set(this.regionShare)
        this.sharePrimed = true
      } else {
        const aS = 1 - Math.exp(-dt / NEWREC_SLOW_TAU)
        const aF = 1 - Math.exp(-dt / NEWREC_FAST_TAU)
        let shareDist = 0
        for (let r = 0; r < N_REGIONS; r++) {
          this.shareSlow[r] += (this.regionShare[r] - this.shareSlow[r]) * aS
          this.shareFast[r] += (this.regionShare[r] - this.shareFast[r]) * aF
          shareDist += Math.abs(this.shareFast[r] - this.shareSlow[r])
        }
        this.shareDist = shareDist
        // comparable loudness is part of the definition: a breakdown moves
        // the spectrum together with a loudness collapse and must ride the
        // passage path, not this one
        if (shareDist > NEWREC_DIST && Math.abs(loudDb - this.refDb) < LOUD_REPRIME_DB) {
          this.newRecHold += dt
          if (this.newRecHold > NEWREC_S) {
            this.refDb = loudDb
            this.refAge = 0
            this.refHold = 0
            // snap the slow profile, or the detector re-fires every
            // NEWREC_S for the ~20 s the profile would take to converge,
            // pinning the fresh reference's warm-up at zero the whole time
            this.shareSlow.set(this.shareFast)
            this.newRecHold = 0
          }
        } else {
          this.newRecHold = 0
        }
      }
    }

    /* ---- 5d-2. THE SEAM BETWEEN TWO SECTIONS -------------------------
       Both halves are required, and both must persist. The arrangement
       moving on its own is a fill; the level moving on its own is programme
       dynamics; a quiet bar is neither, because playing the same instruments
       softer does not move the region-share profile at all. Together and
       held, they are a seam -- and a seam is the only place where snapping
       the reference is right, because after it the record IS a different
       loudness and measuring the new section against the old one is what
       left the mountains at 42% of their height for seven seconds.

       A four-bar breakdown still reads small: SECT_S outlasts the moment the
       drop lands, and the refractory keeps a busy arrangement from
       re-priming itself every couple of bars. */
    this.sinceSect += dt
    this.sectNow = false
    if (this.gateOpen && this.sharePrimed) {
      const fastDb2 = 10 * Math.log10(this.fastPow + POWER_LOG_EPS)
      const moved = this.shareDist > SECT_DIST
        && Math.abs(fastDb2 - this.refDb) > SECT_DB
      /* A TOLERANT HOLD, not a latch. Zeroing on the first hop that failed
         either test meant a seam was never detected at all on the calm ->
         phonk direction: a sparse arrangement's share profile momentarily
         matches the old one between hits, and the 100 ms loudness window
         dips into every gap, so the evidence was reset several times a
         second and never reached SECT_S. Decaying at 1.5x instead keeps
         accumulated evidence across those dips while still discarding it
         inside a second when the shift was a fill rather than a seam. */
      this.sectHold = moved
        ? this.sectHold + dt
        : Math.max(0, this.sectHold - dt * 1.5)
      if (this.sectHold > SECT_S && this.sinceSect > SECT_REFRACTORY_S) {
        /* Exactly the act the AGC step path performs, for exactly the same
           reason: the stale power tail in the momentary would drag the whole
           chain straight back to the old section's level. */
        let freshWant = AGC_TARGET_DB - fastDb2
        if (freshWant > AGC_GAIN_MAX_DB) freshWant = AGC_GAIN_MAX_DB
        if (freshWant < AGC_GAIN_MIN_DB) freshWant = AGC_GAIN_MIN_DB
        this.gainDb = freshWant
        this.momentary = this.fastPow
        this.envDb = fastDb2
        this.refDb = fastDb2
        /* NOT refAge = 0. A cold prime warms the reference tau from 0.5 s so
           it can find a record it knows nothing about; here we know the
           level exactly, having just measured it, and starting from zero let
           the next few seconds of the new section drag the reference around
           by several dB. SECT_REF_AGE starts it part-warmed. */
        this.refAge = SECT_REF_AGE
        this.refHold = 0
        this.shareSlow.set(this.shareFast)
        this.sectHold = 0
        this.sinceSect = 0
        this.nSect++
        this.sectNow = true
        this.newRecHold = 0
      }
    } else {
      this.sectHold = 0
    }

    // ---- 5e. SOUND CLASSES ----------------------------------------------
    // What is playing, as opposed to where the energy is. Everything here is
    // a ratio of same-frame quantities or a comparison of two time scales,
    // so all of it is volume invariant. See the sound-class block in
    // analyserConstants for what each one separates from what.
    {
      // BRIGHTNESS: the spectral centroid, log-mapped. One number for timbre.
      let num = 0
      let den = 1e-20
      for (let b = 0; b < N_BANDS; b++) {
        const p = this.power[b] * this.wLin[b]
        num += this.bandHz[b] * p
        den += p
      }
      const centroid = num / den
      const bRaw = this.gateOpen
        ? clamp01(Math.log2(Math.max(BRIGHT_LO_HZ, centroid) / BRIGHT_LO_HZ)
                  / Math.log2(BRIGHT_HI_HZ / BRIGHT_LO_HZ))
        : this.bright
      this.bright += (bRaw - this.bright) * (1 - Math.exp(-dt / BRIGHT_TAU))

      // PERCUSSIVE: spectral flux is rise-per-frame -- almost all of a drum
      // kit, almost none of a pad. Normalised against its own slow running
      // reference so the meaning survives any material.
      this.percEnv += (flux - this.percEnv) * (1 - Math.exp(-dt / PERC_TAU))
      if (this.gateOpen) {
        const decay = 1 - Math.exp(-dt / PERC_REF_TAU)
        if (this.percEnv > this.percRef) this.percRef += (this.percEnv - this.percRef) * 0.35
        else this.percRef += (Math.max(PERC_REF_MIN, this.percEnv) - this.percRef) * decay
        if (this.percRef < PERC_REF_MIN) this.percRef = PERC_REF_MIN
      }
      const perc = this.gateOpen ? clamp01(this.percEnv / this.percRef) : 0

      // PAD: harmonic energy that is not being struck. The three factors are
      // exactly the definition -- tonal, sustained, and actually present.
      const body = bandRangeMean(this.bands, REGIONS[2]) * 0.5
        + bandRangeMean(this.bands, REGIONS[3]) * 0.5
      const padRaw = this.gateOpen ? clamp01((1 - perc) * this.tone * body * 1.6) : 0
      this.padEnv += (padRaw - this.padEnv) * (1 - Math.exp(-dt / PAD_TAU))

      // CRASH vs HI-HAT: both are top-end onsets; a crash is NOISE in its own
      // region and rings on, a hat is a short tick. Region flatness is what
      // tells them apart without either being louder than the other.
      this.sinceCrash += dt
      let crashNow = false
      const topHit = this.rflux.hit[5]
      // ARM on the attack...
      // ...and NOT while someone is talking: a sibilant is broadband top-end
      // that sustains for a couple of hundred milliseconds, which is a crash
      // by every other measure here (speech fired 0.51 crashes/s without this).
      if (this.gateOpen && this.crashArm <= 0 && topHit > CRASH_HIT
          && this.sinceCrash >= CRASH_REFRACTORY_S && voice < KICK_VOICE_MAX
          && this.regionFlat(REGIONS[5][0], REGIONS[5][1]) > CRASH_FLAT_MIN) {
        this.crashArm = clamp01(topHit)
        this.crashArmT = 0
        this.crashArmBody = this.regionPow[5]
      }
      // ...FIRE on the tail. See CRASH_CONFIRM_S: this is the only thing that
      // separates a crash from a hi-hat, and without it they were identical.
      if (this.crashArm > 0) {
        this.crashArmT += dt
        /* The reference is the PEAK of the attack, not the first frame of it.
           A flux onset is detected on the RISING EDGE, where the power is
           still small -- so a hi-hat, measured against its own rising edge,
           looked like it had sustained and passed the test as often as a real
           crash did. Tracking the peak over the first third of the window
           puts the comparison against what the hit actually reached. */
        if (this.crashArmT < CRASH_CONFIRM_S * 0.34) {
          if (this.regionPow[5] > this.crashArmBody) this.crashArmBody = this.regionPow[5]
        }
        if (this.crashArmT >= CRASH_CONFIRM_S) {
          if (this.regionPow[5] >= this.crashArmBody * CRASH_SUSTAIN) {
            crashNow = true
            this.sinceCrash = 0
            this.crashEnv = Math.max(this.crashEnv, this.crashArm)
          }
          this.crashArm = 0
        }
      }
      this.crashEnv *= Math.exp(-dt / CRASH_TAU)
      if (this.crashEnv < 1e-4) this.crashEnv = 0

      // PLUCK: a struck TONE -- guitar, piano, marimba, pizzicato. A mid-band
      // onset whose region is TONAL, which is what separates it from a snare
      // landing in the same bands.
      this.sincePluck += dt
      let pluckNow = false
      const midHit = Math.max(this.rflux.hit[2], this.rflux.hit[3])
      // MID-ONLY (see PLUCK_OTHER_MAX): a drum hit lights the sub and the air
      // at the same instant, a struck string does not.
      const rf = this.riseFlat(REGIONS[2][0], REGIONS[3][1])
      if (this.gateOpen && midHit > PLUCK_HIT && this.sincePluck >= PLUCK_REFRACTORY_S
          && rf < PLUCK_RISE_FLAT_MAX) {
        pluckNow = true
        this.sincePluck = 0
        this.pluckEnv = clamp01(midHit)
      }

      // CHROMA and HARMONY CHANGE. Twelve pitch classes folded across
      // octaves: the same chord in any octave, at any volume, is the same
      // vector. A chord change is that vector leaving its own slow reference.
      this.chromaRaw.fill(0)
      let cTot = 1e-20
      for (let k = 1; k < this.binPc.length; k++) {
        const pc = this.binPc[k]
        if (pc < 0) continue
        const m = mag[k]
        const p = m * m
        this.chromaRaw[pc] += p
        cTot += p
      }
      for (let i = 0; i < 12; i++) this.chromaRaw[i] /= cTot
      if (!this.chromaPrimed && this.gateOpen) {
        this.chroma.set(this.chromaRaw)
        this.chromaRef.set(this.chromaRaw)
        this.chromaPrimed = true
      } else if (this.gateOpen) {
        const aC = 1 - Math.exp(-dt / CHROMA_TAU)
        const aR = 1 - Math.exp(-dt / CHROMA_REF_TAU)
        for (let i = 0; i < 12; i++) {
          this.chroma[i] += (this.chromaRaw[i] - this.chroma[i]) * aC
          // the reference drifts only slowly (instrumentation changing, a
          // filter opening); a real chord change re-anchors it on detection
          this.chromaRef[i] += (this.chroma[i] - this.chromaRef[i]) * aR
        }
      }
      this.sinceChord += dt
      let chordNow = false
      if (this.gateOpen && this.chromaPrimed && this.sinceChord >= CHORD_REFRACTORY_S) {
        let dot = 0
        let na = 1e-20
        let nb = 1e-20
        for (let i = 0; i < 12; i++) {
          dot += this.chroma[i] * this.chromaRef[i]
          na += this.chroma[i] * this.chroma[i]
          nb += this.chromaRef[i] * this.chromaRef[i]
        }
        const cDist = 1 - dot / Math.sqrt(na * nb)
        if (cDist > CHORD_DIST) {
          chordNow = true
          // HOW FAR the harmony moved -- a key change is not a passing chord.
          // A cosine distance between two chroma vectors; volume invariant
          // because both are normalised profiles.
          this.lastChordStr = clamp01((cDist - CHORD_DIST)
            / Math.max(1e-6, CHORD_DIST_FULL - CHORD_DIST))
          this.accChord += this.lastChordStr
          this.sinceChord = 0
          this.chromaRef.set(this.chroma)   // the new chord is the reference
        }
      }

      // RISER and DROP, on two time scales of the same two signals. A build
      // is brightness AND level climbing together for seconds; a drop is the
      // broadband jump that resolves one, with the low end arriving.
      if (!this.risePrimed && this.gateOpen) {
        this.brightFast = this.bright; this.brightSlow = this.bright
        this.lvlFast = level; this.lvlSlow = level
        this.risePrimed = true
      } else if (this.gateOpen) {
        const aF = 1 - Math.exp(-dt / RISE_FAST_TAU)
        const aS = 1 - Math.exp(-dt / RISE_SLOW_TAU)
        this.brightFast += (this.bright - this.brightFast) * aF
        this.brightSlow += (this.bright - this.brightSlow) * aS
        this.lvlFast += (level - this.lvlFast) * aF
        this.lvlSlow += (level - this.lvlSlow) * aS
      }
      const riseRaw = this.gateOpen
        ? clamp01((this.brightFast - this.brightSlow) / RISE_SPAN)
          * clamp01((this.lvlFast - this.lvlSlow) / RISE_SPAN)
        : 0
      this.riseEnv += (riseRaw - this.riseEnv) * (1 - Math.exp(-dt / RISE_TAU))

      // THE DROP: the low end ARRIVING (see DROP_SUB_RATIO). Sub share is a
      // ratio of same-frame powers, so the AGC cannot flatten it the way it
      // flattens level -- which is why the level-jump version never fired.
      this.sinceDrop += dt
      let dropNow = false
      if (this.gateOpen) {
        const sNow = this.regionShare[0]
        if (this.subShareSlow <= 0) this.subShareSlow = sNow
        if (sNow > DROP_SUB_MIN && sNow > this.subShareSlow * DROP_SUB_RATIO
            && this.subShareSlow < DROP_SUB_ABSENT && voice < KICK_VOICE_MAX
            && this.sinceDrop >= DROP_REFRACTORY_S && this.beatEnv > 0.3) {
          dropNow = true
          // HOW HARD it dropped: the ratio by which the sub's share of the
          // frame jumped. A ratio of two same-frame powers, so a quiet mix
          // and a loud one with the same arrival read the same.
          this.lastDropStr = clamp01((sNow / Math.max(1e-9, this.subShareSlow)
            - DROP_SUB_RATIO) / Math.max(1e-6, DROP_RATIO_FULL - DROP_SUB_RATIO))
          this.accDrop += this.lastDropStr
          this.sinceDrop = 0
          this.dropEnv = 1
        }
        this.subShareSlow += (sNow - this.subShareSlow) * (1 - Math.exp(-dt / DROP_SUB_TAU))
      }
      this.dropEnv *= Math.exp(-dt / DROP_TAU)
      if (this.dropEnv < 1e-4) this.dropEnv = 0

      // STEREO WIDTH: the one dimension of a mix no spectrum can see.
      /* ---- FIVE MORE: how it is PLAYED, and where -------------------- */
      // GLIDE: the low end's centre of gravity, and how fast it is moving.
      let gNum = 0
      let gDen = 1e-20
      for (let b = GLIDE_LO_BAND; b < GLIDE_HI_BAND; b++) {
        const p = this.power[b] * this.wLin[b]
        gNum += Math.log2(this.bandHz[b]) * p
        gDen += p
      }
      const lowCent = gNum / gDen
      if (!this.lowCentPrimed && this.gateOpen) {
        this.lowCentLog = lowCent
        this.lowCentPrimed = true
      }
      const glideRaw = this.gateOpen && dt > 1e-6
        ? Math.max(-1, Math.min(1, ((lowCent - this.lowCentLog) / dt) / GLIDE_REF_OCT_S))
        : 0
      // the reference follows, so a sustained note reads zero and only
      // MOVEMENT registers
      this.lowCentLog += (lowCent - this.lowCentLog) * (1 - Math.exp(-dt / 0.16))
      this.glideEnv += (glideRaw - this.glideEnv) * (1 - Math.exp(-dt / GLIDE_TAU))

      /* ---- WHICH BASS NOTE. Same centroid, quantised instead of
         differentiated. `glide` asks how fast the low end is moving;
         this asks where it currently IS, which is the question the
         mountains need answered: "the same mountains are used for the same
         bass, and they dont even switch positions".

         The presence test matters more than the pitch test, and it has to be
         a test the low bands can FAIL. Without a real low end the centroid is
         the shape of whatever sits at the bottom of the mix, and it wanders
         freely; the sub region's share of the frame is the measurement that
         says whether there is a bassline there to have a pitch at all. See
         BASSN_PRESENT for the distribution it was chosen from. */
      const lowShare = this.regionShare[0]
      const centHz = Math.pow(2, lowCent)
      const present = this.gateOpen && lowShare > BASSN_PRESENT
        && centHz > BASSN_LO_HZ && centHz < BASSN_HI_HZ
      this.sinceBassN += dt
      let bassNoteNow = false
      if (!present) {
        // The note is not dropped on the first silent hop -- a bassline rests
        // between notes and a gap is not a new note. It is dropped once the
        // low end has been absent long enough to mean the part stopped.
        /* ABSENCE HAS ITS OWN TIMER. This used to add to `bassHeldFor`, the
           "note held for" clock -- so once a note had been held past 1.5 s
           the FIRST hop that failed `present` (a snare, a hat, a kick moving
           the low centroid) dropped it to -1, and the next present hop
           re-primed the same note. Sustained basslines flickered to "no note"
           for a hop at a time, and every flicker that coincided with a strong
           beat threw the terrain address into its other regime: one of the
           two causes of "the sphere spins very fast for a brief second back
           to an original position". */
        this.bassAbsentFor += dt
        if (this.bassAbsentFor > 1.5) { this.bassNote = -1; this.bassNotePrimed = false }
      } else {
        this.bassAbsentFor = 0
        const st = (lowCent - Math.log2(BASSN_LO_HZ)) * 12
        if (!this.bassNotePrimed) {
          this.bassSt = st
          this.bassNote = Math.round(st)
          this.bassNotePrimed = true
          this.bassHeldFor = 0
          this.bassCandHold = 0
        } else if (Math.abs(st - this.bassSt) > BASSN_HYST_ST) {
          // a different pitch: it has to hold, and it has to wait its turn
          if (Math.abs(st - this.bassCand) > BASSN_HYST_ST) {
            this.bassCand = st
            this.bassCandHold = 0
          } else {
            this.bassCandHold += dt
          }
          if (this.bassCandHold >= BASSN_HOLD_S && this.sinceBassN >= BASSN_MIN_GAP_S) {
            this.bassSt = st
            this.bassNote = Math.round(st)
            bassNoteNow = true
            this.nBassN++
            this.sinceBassN = 0
            this.bassHeldFor = 0
            this.bassCandHold = 0
          }
        } else {
          // still the same note: let the held pitch track it slowly, so a
          // long note that drifts a few cents does not eventually trip the
          // hysteresis and relocate the whole landscape for nothing
          this.bassSt += (st - this.bassSt) * (1 - Math.exp(-dt / 0.8))
          this.bassCandHold = 0
          this.bassHeldFor += dt
        }
      }
      this.bassNoteNowF = bassNoteNow

      // GRIT: band-to-band jaggedness of a TONAL spectrum. Distortion packs a
      // dense comb of harmonics; a clean instrument is smooth; noise is
      // excluded by `tone` rather than by this measure.
      /* HOW MANY HARMONICS ARE LIT, not how wiggly the display curve is.
         The first attempt measured band-to-band irregularity of `this.bands`
         -- which are AGC'd, log-mapped, gamma'd and smoothed -- and read 1.00
         on a clean sine bass against 0.99 on a hard-clipped one: it was
         describing the display curve, not the sound. Saturation is defined by
         the COMB it creates: a clean tone lights two or three bands, a
         clipped one lights a dozen. Counting them against the loudest band is
         volume invariant and says exactly that. */
      let peakP = 1e-20
      for (let b = 0; b < N_BANDS; b++) {
        const pd = this.power[b] * this.wLin[b]
        if (pd > peakP) peakP = pd
      }
      let lit = 0
      for (let b = 0; b < N_BANDS; b++) {
        if (this.power[b] * this.wLin[b] > peakP * FULL_LIT_FRAC) lit++
      }
      const fullRaw = this.gateOpen
        ? clamp01((lit / N_BANDS - FULL_LO) / FULL_SPAN) * this.tone : 0
      this.fullEnv += (fullRaw - this.fullEnv) * (1 - Math.exp(-dt / FULL_TAU))

      // SPACE: how far the level falls BETWEEN hits. A dry mix collapses into
      // the gaps; a reverberant one fills them.
      const lvlNow = Math.sqrt(Math.max(0, weighted))

      // PUNCHINESS: crest factor of the loudness envelope.
      /* PEAK OVER MEAN. Taking the ratio of two exponential MEANS gave a
         number that sat at 1 whatever the production -- it read 0.00 on
         everything. A decaying peak follower against a slow mean is the crest
         factor as it is actually defined, and it separates a squashed master
         from a recording that breathes. */
      if (lvlNow > this.crestFast) this.crestFast = lvlNow
      else this.crestFast += (lvlNow - this.crestFast) * (1 - Math.exp(-dt / CREST_SLOW))
      this.crestSlow += (lvlNow - this.crestSlow) * (1 - Math.exp(-dt / CREST_SLOW))
      const crestRaw = this.gateOpen
        ? clamp01((this.crestFast / Math.max(1e-12, this.crestSlow) - CREST_LO) / CREST_SPAN) : 0
      this.crestEnv += (crestRaw - this.crestEnv) * (1 - Math.exp(-dt / CREST_TAU))

      const wRaw = this.gateOpen && typeof widthRaw === 'number' ? clamp01(widthRaw) : 0
      this.widthEnv += (wRaw - this.widthEnv) * (1 - Math.exp(-dt / WIDTH_TAU))

      const f2 = this.frame
      f2.brightness = this.bright * this.gateEnv
      f2.width = this.widthEnv * this.gateEnv
      f2.percussive = perc * this.gateEnv
      f2.pad = this.padEnv * this.gateEnv
      f2.crash = this.crashEnv
      f2.crashNow = crashNow
      f2.pluckNow = pluckNow
      f2.pluck = this.pluckEnv
      f2.chordNow = chordNow
      f2.riser = this.riseEnv * this.gateEnv
      f2.dropNow = dropNow
      f2.drop = this.dropEnv
      f2.bassNote = this.bassNote
      f2.bassNoteNow = this.bassNoteNowF
      f2.bassNoteCount = this.nBassN
      f2.bassHold = this.bassNote < 0
        ? 0 : clamp01(this.bassHeldFor / BASSN_HOLD_REF_S)
      f2.voiceIntensity = this.voxIntens * this.gateEnv
      f2.chordStrength = chordNow ? this.lastChordStr : 0
      f2.chordAccum = this.accChord
      f2.dropStrength = dropNow ? this.lastDropStr : 0
      f2.dropAccum = this.accDrop
      if (crashNow) { this.nCrash++; this.accCrash += this.crashEnv }
      if (pluckNow) { this.nPluck++; this.accPluck += this.pluckEnv }
      if (chordNow) this.nChord++
      if (dropNow) this.nDrop++
      f2.glide = this.glideEnv * this.gateEnv
      f2.fullness = this.fullEnv * this.gateEnv
      f2.punchiness = this.crestEnv * this.gateEnv
      f2.crashCount = this.nCrash
      f2.crashAccum = this.accCrash
      f2.pluckCount = this.nPluck
      f2.pluckAccum = this.accPluck
      f2.chordCount = this.nChord
      f2.dropCount = this.nDrop
      this.pluckEnv *= Math.exp(-dt / 0.18)
    }

    const lowFluxShare = this.rflux.lowShare()

    // ---- 6. transient decisions (spec 2.9) ------------------------------
    this.sinceOnset += dt
    this.sinceKick += dt

    // flux ring -> adaptive median threshold
    this.fluxRing[this.fluxIdx] = flux
    this.fluxIdx = (this.fluxIdx + 1) % FLUX_RING_CAP
    if (this.fluxCount < FLUX_RING_CAP) this.fluxCount++

    let onset = false
    let onsetStrength = 0
    // suppressed while the gate is shut so silence stays perfectly still
    if (this.gateOpen && this.fluxCount >= 8) {
      let want = Math.round(FLUX_RING_S / Math.max(dt, 1e-4))
      if (want < 4) want = 4
      if (want > FLUX_RING_CAP) want = FLUX_RING_CAP
      const len = Math.min(want, this.fluxCount)
      for (let i = 0; i < len; i++) {
        this.fluxScratch[i] = this.fluxRing[(this.fluxIdx - 1 - i + FLUX_RING_CAP * 2) % FLUX_RING_CAP]
      }
      const window = this.fluxScratch.subarray(0, len)
      window.sort()
      const median = window[len >> 1]
      if (flux > median * FLUX_MEDIAN_MULT + FLUX_ABS_FLOOR && this.sinceOnset >= FLUX_REFRACTORY_S) {
        onset = true
        this.sinceOnset = 0
        onsetStrength = clamp01((flux / (median + 1e-9) - FLUX_MEDIAN_MULT) / FLUX_STRENGTH_DIV)
        // speech has onsets too -- every syllable is one. They are real
        // onsets, they just must not read as beats downstream (the beat
        // counter keys on onsetStrength >= 0.35), so the strength is scaled
        // down rather than the onset being suppressed.
        onsetStrength *= 1 - 0.7 * voice
      }
    }

    // kick path: fast/slow envelope ratio on the 150 Hz lowpass computed in
    // step 5c above (one filter pass per hop, read by two consumers)
    let kick = false
    if (kickRms >= 0) {
      /* THE FAST BASS ENVELOPE (see SUBF_ATK). Same filtered signal the kick
         detector uses, kept as a level rather than a ratio: no window, so no
         window latency, and fast enough to put a gap between two 808s a
         sixteenth apart. Normalised by its own slowly-decaying peak so it
         means the same at any volume. */
      const aUp = 1 - Math.exp(-dt / SUBF_ATK)
      const aDn = 1 - Math.exp(-dt / SUBF_REL)
      this.subFastEnv += (kickRms - this.subFastEnv)
        * (kickRms > this.subFastEnv ? aUp : aDn)
      if (this.gateOpen) {
        if (this.subFastEnv > this.subFastRef) {
          this.subFastRef += (this.subFastEnv - this.subFastRef) * SUBF_REF_RISE
        } else {
          this.subFastRef += (this.subFastEnv - this.subFastRef)
            * (1 - Math.exp(-dt / SUBF_REF_TAU))
        }
        if (this.subFastRef < SUBF_REF_MIN) this.subFastRef = SUBF_REF_MIN
      }
      this.kickFast += (kickRms - this.kickFast) * (1 - Math.exp(-dt / KICK_FAST_S))
      this.kickSlow += (kickRms - this.kickSlow) * (1 - Math.exp(-dt / KICK_SLOW_S))
      const ratio = this.kickFast / (this.kickSlow + FLUX_EPS)
      const above = ratio > KICK_RATIO
      // rising-edge trigger: "onset when the ratio exceeds 1.6" is an event,
      // not a level; refractory stops one excursion firing twice
      // A low-band ratio excursion is necessary but NOT sufficient. A voiced
      // syllable is also an excursion in a 150 Hz lowpass (a 140 Hz vocal
      // fundamental sits right inside it), which is why speech used to fire
      // this 3.5 times a second. Two further conditions, both cheap and both
      // volume invariant: the material must not read as speech, and there must
      // be real energy BELOW the vocal fundamental range.
      if (above && !this.kickAbove && this.gateOpen && this.sinceKick >= KICK_REFRACTORY_S
          && voice < KICK_VOICE_MAX && subShare > KICK_SUB_SHARE) {
        kick = true
        this.sinceKick = 0
      }
      this.kickAbove = above
    }

    // ---- 7. the frame (spec 2.10) ---------------------------------------
    const f = this.frame
    f.level = level
    f.gateEnv = this.gateEnv
    f.onset = onset
    f.onsetStrength = onsetStrength
    f.kick = kick
    f.levelContrast = levelContrast
    f.dynamics = dynamics
    f.voice = voice
    // relative loudness inside this record; see LOUD_REF_TAU
    f.passage = this.gateOpen
      ? clamp01((loudDb - this.refDb - LOUD_REL_LO) / LOUD_REL_SPAN)
      : 0
    f.tone = this.tone
    /* NORMALISED AGAINST THE MIX, not only against its own past. A reference
       that only decays toward the envelope will shrink to match ANY level,
       so material with no bass at all (a string quartet, measured 0.88)
       reads as if it were full of it. Flooring the reference at a fraction
       of the broadband RMS makes this a share: loud bass reads high, absent
       bass reads zero, and both survive a volume change. */
    f.subFast = this.gateOpen
      ? clamp01(this.subFastEnv
          / Math.max(SUBF_REF_MIN, this.subFastRef, rms * SUBF_MIX_FLOOR))
        * clamp01(this.regionShare[0] / SUBF_SHARE_REF) * this.gateEnv
      : 0
    this.subFastAcc += f.subFast * dt
    f.subFastAccum = this.subFastAcc

    // ---- the beat decision (one rule, one place) -------------------------
    // A kick is a beat. A flux onset is a beat once it is strong enough --
    // that is what keeps kickless material (acoustic, orchestral, most vocal
    // pop) pulsing at all. onsetStrength is already scaled down by speech, and
    // the kick path is already muted by it, so plain talking produces neither.
    //
    // THE EIGHTH-NOTE BUG. `subShare` describes the WHOLE FRAME, not the
    // onset: while any bassline sounds it stays high, so every hi-hat in the
    // track inherited a kick's credentials and qualified. Measured 5.23
    // beats/s on a 128 BPM track whose kick is on every beat (2.13/s), and
    // since the beat spring fed seven of the nine visual channels the body
    // convulsed at 5 Hz regardless of the music. `lowFluxShare` is the share
    // of THIS onset's own rise that landed in the sub and low regions, which
    // is a property of the event rather than of the backing track. The
    // separate refractory caps flux-driven beats at 240 BPM in quarters.
    this.sinceFluxBeat += dt
    const onsetQualifies = (subShare > BEAT_SUB_SHARE || voice < BEAT_VOICE_MAX)
      && lowFluxShare >= BEAT_LOW_FLUX_SHARE
      && this.sinceFluxBeat >= BEAT_FLUX_REFRACTORY_S
    const fluxBeat = onset && onsetStrength >= BEAT_ONSET_MIN && onsetQualifies
    if (fluxBeat) this.sinceFluxBeat = 0
    if (kick) this.sinceFluxBeat = 0
    const beatNow = kick || fluxBeat
    this.beatEnv *= Math.exp(-dt / BEAT_ENV_TAU)
    if (kick) this.beatEnv = Math.max(this.beatEnv, Math.max(BEAT_KICK_FLOOR, onsetStrength))
    else if (beatNow) this.beatEnv = Math.max(this.beatEnv, onsetStrength)
    f.beatNow = beatNow
    f.beatStrength = this.beatEnv
    // ---- the tempo grid ---------------------------------------------------
    // Fed RICHER evidence than the visible beat stream: the ratio-based kick
    // detector misses 25-40% of kicks whenever a sustained bassline raises
    // the 150 Hz pedestal (measured at every tempo), and a histogram built
    // on gapped evidence votes itself toward HALF tempo -- a 150 BPM track
    // locked at exactly 75. The SUB-region flux measures the RISE, so the
    // pedestal cannot hide a kick from it: it catches essentially every one
    // (measured 2.51/s against a true 2.13 at 128 BPM). It feeds the GRID
    // ONLY -- the visible `beatNow` stream keeps its calibrated semantics.
    this.grid.step(dt, this.gateOpen, this.beatEnv)
    if (beatNow) {
      this.grid.onset(kick ? Math.max(BEAT_KICK_FLOOR, onsetStrength) : onsetStrength)
    } else if (this.gateOpen && this.rflux.hit[0] > 0.3 && voice < KICK_VOICE_MAX) {
      // voice-gated like the kick path: voiced syllables put real energy in
      // the sub region ~3.6 times a second, and without this gate the grid
      // locked a confident 108 "BPM" onto plain talking (measured, conf 0.91)
      this.grid.onset(this.rflux.hit[0] * 0.7)
    }
    /* NOT the snare band either, and NOT the hi-hats. Both were tried against
       phonk, whose 808s are deliberately syncopated, and both were measured
       and removed. The backbeat did not help it at all (confidence stayed at
       0.10) and cost real damage elsewhere: hardstyle's pulse latency went
       from 61 ms to 267 as the grid emitted beats at the wrong phase, and a
       club track's confidence fell from 0.97 to 0.84. Sixteenth-note hats are
       worse -- perfectly regular, so they vote equally for every period that
       divides their spacing and the histogram goes flat rather than peaked.
       When a track genuinely has no beat-level evidence in the channels this
       can trust, the honest answer is low confidence and the raw-onset
       fallback, which is exactly what happens. Evidence that supports every
       answer equally is not evidence. Original note: sixteenth-note hats are
       PERFECTLY regular, so they vote equally for every period that divides
       their spacing and the histogram goes flat rather than peaked. On the
       phonk case it meant to rescue, grid confidence fell from 0.15 to 0.07.
       Evidence that supports every answer equally is not evidence. */
    f.gridBeatNow = this.grid.beatNow
    f.gridBeat = this.grid.count
    f.gridAccum = this.grid.accum
    f.gridConf = this.grid.conf
    f.gridBpm = this.grid.periodS > 0 ? 60 / this.grid.periodS : 0
    f.bpm = f.gridBpm
    f.subShare = subShare
    f.lowFluxShare = lowFluxShare
    f.accumTime = this.accumTime
    f.inputDb = inDb
    f.loudnessDb = loudDb
    f.gainDb = this.gainDb
    f.profileShift = clamp01(this.shareDist / SECT_DIST)
    f.sectionNow = this.sectNow
    f.sectionCount = this.nSect
    f.frameIndex = this.frameIndex++
    // the rise spectrum needs the previous frame's band powers; copied last,
    // after every consumer above has read the current ones
    this.prevPower.set(this.power)
    return f
  }
}

// ---------------------------------------------------------------------------
// The tempo grid: a predictive, phase-locked beat clock. See TG_BIN_S in
// analyserConstants for the argument. PURE -- state advances only through
// dt, like every other stage here.
// ---------------------------------------------------------------------------

const TG_BINS = Math.ceil((TG_MAX_PERIOD - TG_MIN_PERIOD) / TG_BIN_S) + 1

export class TempoGrid {
  /** a grid beat lands on this frame (already confidence-gated) */
  beatNow = false
  /** monotonic count of emitted grid beats */
  count = 0
  /** monotonic sum of emitted strengths (companion, like beatAccum) */
  accum = 0
  /** smoothed confidence [0,1] */
  conf = 0
  /** locked period, seconds; 0 = no lock yet */
  periodS = 0

  private clock = 0
  private readonly onsT: number[] = []
  private readonly onsS: number[] = []
  private readonly hist = new Float32Array(TG_BINS)
  private histAt = 0
  private nextBeat = -1
  private support = 0
  private confRaw = 0
  private peakShare = 0
  private lineCredit = 0        // did an onset support the previous grid line
  private lastLine = -1
  private strikes = 0           // consecutive coherent out-of-window onsets

  reset(): void {
    this.beatNow = false
    this.conf = 0
    this.confRaw = 0
    this.periodS = 0
    this.onsT.length = 0
    this.onsS.length = 0
    this.hist.fill(0)
    this.histAt = 0
    this.nextBeat = -1
    this.support = 0
    this.peakShare = 0
    this.lineCredit = 0
    this.lastLine = -1
    this.strikes = 0
    // the clock deliberately KEEPS running: it is a timeline, not state
  }

  /** Feed one detected onset (the analyser's unified beat decision). */
  onset(strength: number): void {
    const t = this.clock
    // lazy exponential forgetting of the histogram
    const dtH = t - this.histAt
    if (dtH > 0.05) {
      const g = Math.exp(-dtH / TG_HIST_TAU)
      for (let i = 0; i < TG_BINS; i++) this.hist[i] *= g
      this.histAt = t
    }
    // vote: every pair (this onset, a recent one) supports its interval.
    // NO doubled votes: an explicit bar-level vote systematically biases the
    // histogram toward HALF tempo (measured: a 150 BPM track locking at 75);
    // the salience weighting in estimate() is what disambiguates metrical
    // levels instead.
    for (let i = this.onsT.length - 1; i >= 0; i--) {
      const d = t - this.onsT[i]
      if (d > TG_MAX_LAG) break
      this.vote(d, strength * this.onsS[i])
    }
    this.onsT.push(t)
    this.onsS.push(strength)
    while (this.onsT.length > 0 && t - this.onsT[0] > TG_MAX_LAG) {
      this.onsT.shift()
      this.onsS.shift()
    }
    this.estimate()
    // phase pull: an onset near a grid line drags the grid onto it; one far
    // from every line is syncopation and says nothing about phase
    if (this.periodS > 0 && this.nextBeat >= 0) {
      const per = this.periodS
      const toNext = this.nextBeat - t
      const sincePrev = per - toNext
      const err = sincePrev <= toNext ? sincePrev : -toNext
      if (Math.abs(err) < TG_CAPTURE * per) {
        this.nextBeat += TG_PHASE_GAIN * err
        this.lineCredit = 1
        this.strikes = 0
      } else {
        /* OUTSIDE THE CAPTURE WINDOW. A phase-locked loop can only pull
           inside its window, and a grid that comes up with an offset sits
           outside it for ever: measured, a quarter-period offset missed
           every onset of a 128 BPM track by a consistent -0.12 s, and an
           EXACT anti-phase lock (a first bad anchor plus a perfect period)
           was permanently invisible to any bounded exclusion window while
           support bled to zero. So EVERY out-of-window onset is a strike:
           in genuinely syncopated music the on-beat hits interleave and
           reset the count, while a mis-anchored grid takes three straight
           and re-anchors onto what is actually sounding. */
        if (++this.strikes >= 3) {
          this.nextBeat = t + per
          this.strikes = 0
          this.lineCredit = 1
        }
      }
    }
  }

  /** Advance the clock; emits at most one grid beat per hop. */
  step(dt: number, open: boolean, energyNow: number): void {
    this.beatNow = false
    this.clock += dt
    // confidence: periodicity of the material x how often predicted lines
    // actually had an onset under them
    const target = open ? clamp01(this.peakShare / TG_SHARE_REF) * this.support : 0
    this.confRaw = target
    this.conf += (target - this.conf) * (1 - Math.exp(-dt / TG_CONF_TAU))
    if (!open || this.periodS <= 0 || this.nextBeat < 0) return
    if (this.clock >= this.nextBeat) {
      // settle the PREVIOUS line's support before this one is judged
      if (this.lastLine >= 0) {
        this.support += TG_SUP_ALPHA * (this.lineCredit - this.support)
      }
      this.lineCredit = 0
      this.lastLine = this.nextBeat
      if (this.conf >= TG_EMIT_CONF) {
        this.beatNow = true
        this.count++
        this.accum += Math.max(TG_MIN_STRENGTH, clamp01(energyNow))
      }
      this.nextBeat += this.periodS
      // a long stall (gate closure mid-track) re-seeds ahead of the clock
      if (this.clock - this.nextBeat > 2 * this.periodS) {
        this.nextBeat = this.clock + this.periodS
      }
    }
  }

  private vote(d: number, w: number): void {
    if (d < TG_MIN_PERIOD || d > TG_MAX_PERIOD) return
    const x = (d - TG_MIN_PERIOD) / TG_BIN_S
    const i = Math.floor(x)
    const fr = x - i
    // linear spread over the two nearest bins: no quantisation cliff
    this.hist[i] += w * (1 - fr)
    if (i + 1 < TG_BINS) this.hist[i + 1] += w * fr
  }

  private estimate(): void {
    /* COMB SCORING over the preferred band, not a single-bin argmax. A
       steady onset train fills the bins at EVERY multiple of its interval
       with near-equal mass, so a single-bin winner is decided by noise and
       sits on a knife edge between metrical levels: measured, a 150 BPM
       track locked at exactly 75 and could not be dislodged (the switch
       ratio entrenched it), while loosening the ratio made 160 flip-flop
       between levels instead. A comb sums each candidate's mass across its
       own multiples (weighted 1/k), which hands the fundamental roughly
       twice its half-tempo's score -- a margin hysteresis can live with. */
    let total = 1e-12
    for (let i = 0; i < TG_BINS; i++) total += this.hist[i]
    const at = (p: number): number => {
      if (p < TG_MIN_PERIOD || p > TG_MAX_PERIOD) return 0
      const x = (p - TG_MIN_PERIOD) / TG_BIN_S
      const i = Math.floor(x)
      const fr = x - i
      const a = this.hist[i]
      const b = i + 1 < TG_BINS ? this.hist[i + 1] : 0
      return a * (1 - fr) + b * fr
    }
    const comb = (p: number): number => {
      let m = at(p)
      for (let k = 2; k <= 4; k++) {
        const q = p * k
        if (q > TG_MAX_PERIOD) break
        m += at(q) / k
      }
      const z = Math.log(p / TG_SALIENCE_CENTER) / TG_SALIENCE_SIGMA
      return m * Math.exp(-0.5 * z * z)
    }
    let best = 0
    let bestP = 0
    for (let p = TG_PREF_LO; p <= TG_PREF_HI; p += TG_BIN_S) {
      const v = comb(p)
      if (v > best) { best = v; bestP = p }
    }
    if (bestP <= 0 || best <= 0) return
    /* THE FASTER READING WINS WHEN IT IS NEARLY AS WELL SUPPORTED. A comb
       scores a tempo and its half almost equally -- every beat is also every
       other beat -- and hardstyle locked at 75 for a 150 BPM track, nodding
       on every second kick. See TG_HALVE_RATIO. Once only: this must not
       cascade into the sixteenths. */
    const halfP = bestP * 0.5
    if (halfP >= TG_PREF_LO && comb(halfP) > best * TG_HALVE_RATIO) {
      bestP = halfP
      best = comb(halfP)
    }
    // parabolic refinement on the comb curve itself
    const l = comb(bestP - TG_BIN_S)
    const r = comb(bestP + TG_BIN_S)
    const den = l - 2 * best + r
    const off = den !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / den)) : 0
    const cand = bestP + off * TG_BIN_S
    // the share of ALL votes the winner's comb collects: for a periodic
    // train the fundamental plus its multiples hold most of the histogram;
    // for aperiodic material the votes scatter and no comb gathers them.
    // (The winner's own bin alone under-reads periodicity exactly when the
    // mass spreads across multiples -- the case the comb exists for.)
    this.peakShare = best / total
    if (this.periodS <= 0) {
      this.periodS = cand
      this.nextBeat = this.clock + cand
      this.support = 0.3          // provisional trust; earned from here
      return
    }
    const rel = Math.abs(cand - this.periodS) / this.periodS
    if (rel < 0.06) {
      // same tempo: converge onto the refined estimate
      this.periodS += (cand - this.periodS) * TG_LOCK_BLEND
    } else if (best > comb(this.periodS) * TG_SWITCH_RATIO) {
      // a different tempo must EARN the switch on the same comb scale
      this.periodS = cand
      this.support = 0.3
      // keep the phase anchor unless it is now implausibly far out
      if (this.nextBeat - this.clock > cand) this.nextBeat = this.clock + cand
    }
  }
}

// ---------------------------------------------------------------------------
// Render-side per-band smoother (spec 2.8). Lives on the RENDER thread: the
// analyser produces targets at ~93.75 Hz, the renderer smooths toward them
// with its own frame delta, which decouples the two rates and makes
// frame-rate independence fall out for free (spec 3.1).
// ---------------------------------------------------------------------------

export class BandSmoother {
  readonly shown = new Float32Array(N_BANDS)

  step(latest: ArrayLike<number>, dt: number): Float32Array {
    const shown = this.shown
    for (let b = 0; b < N_BANDS; b++) {
      const target = latest[b]
      const tau = target > shown[b] ? BAND_ATK_S : BAND_REL_S
      shown[b] += (target - shown[b]) * (1 - Math.exp(-dt / tau))
    }
    return shown
  }

  // Spec 3.4: on the first frame after a gap longer than 500 ms (tab
  // restore), snap to the targets instead of sweeping, so the return does
  // not read as a catch-up slide.
  snap(latest: ArrayLike<number>): void {
    for (let b = 0; b < N_BANDS; b++) this.shown[b] = latest[b]
  }
}

// ---------------------------------------------------------------------------
// Exact critically damped spring (spec 3.3, verbatim). Exact for any dt,
// unconditionally stable, bit-identical trajectories at 60/90/144 Hz when
// sampled at the same instants. Settling to 95 percent takes about 4.7*tau.
// Every springy visual quantity in the sphere goes through this; nothing is
// ever assigned directly.
// ---------------------------------------------------------------------------

export function springStep(x: number, v: number, target: number, tau: number, dt: number) {
  const w = 1 / tau
  const e = Math.exp(-w * dt)
  const d = x - target
  const c = v + w * d
  return { x: target + (d + c * dt) * e, v: (v - w * c * dt) * e }
}
