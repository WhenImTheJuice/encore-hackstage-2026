// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// Shared constants for the rebuilt sphere visualiser analysis chain.
// SPEC: docs/redesign/SPEC_visualiser.md (section numbers cited per constant).
//
// SINGLE SOURCE OF TRUTH. Consumed by:
//   - src/lib/analyser.ts            (the pure SpectrumAnalyser)
//   - the AudioWorklet capture processor
//   - scripts/verify_analyser.mjs    (the headless test suite)
//   - plugins/dashboard/audio.py     (Python mirror; keep values in lockstep
//     BY NAME with this file, per BUILD_STATE "audio.py mirrored SAME constants")
//
// Pure data. No imports, no side effects, nothing platform-specific.

// ---------------------------------------------------------------------------
// FFT front end (spec 2.3)
// ---------------------------------------------------------------------------

/** N (spec 2.3): FFT size. 85.3 ms window at 48 kHz, 11.72 Hz bin width. */
export const FFT_N = 4096

/** Hop (spec 2.3): analysis hop in samples. 10.67 ms, 93.75 frames/s at 48 kHz. */
export const HOP = 512

/**
 * THE ANALYSIS WINDOW IS A DURATION, NOT A SAMPLE COUNT.
 *
 * FFT_N and HOP are sample counts, and the capture runs at whatever the OUTPUT
 * DEVICE is running at -- 44.1 kHz on most onboard audio, 96 kHz on an
 * interface or an external DAC, and Chromium hands the AudioContext that rate
 * for loopback. At 96 kHz a fixed 4096-sample window is 42.7 ms long and its
 * bins are 23.4 Hz apart, which cannot resolve the bottom of the spectrum at
 * all: the four sub bands span 35..105 Hz, i.e. three bins between them.
 * Measured on identical music, the low-end transient ran 156% HIGHER at 96 kHz
 * than at 48 and the mountains 62% higher -- the same visualiser, behaving
 * completely differently because of a setting in the sound control panel.
 *
 * Doubling the window with the rate keeps its DURATION, its frequency
 * resolution, its hop rate and therefore every time constant downstream
 * identical on every device. The overlap ratio (8x) is preserved, so the hop
 * rate stays at ~94 frames a second whatever the hardware does.
 */
export const WINDOW_MIN_S = 0.070
const OVERLAP = FFT_N / HOP

/** FFT size for a device sample rate: FFT_N, doubled until the window is at
 *  least WINDOW_MIN_S long. */
export function fftSizeFor(sampleRate: number): number {
  let n = FFT_N
  while (n / sampleRate < WINDOW_MIN_S && n < 32768) n *= 2
  return n
}

/** Hop size for a device sample rate, keeping the overlap ratio. */
export function hopSizeFor(sampleRate: number): number {
  return fftSizeFor(sampleRate) / OVERLAP
}

// ---------------------------------------------------------------------------
// Log-spaced binning (spec 2.4)
// ---------------------------------------------------------------------------

/** N_BANDS (spec 2.4): number of log-spaced bands. */
export const N_BANDS = 24

/** F_LO (spec 2.4): lowest band edge, Hz. */
export const F_LO = 40

/** F_HI (spec 2.4): highest band edge, Hz. */
export const F_HI = 16000

/** Epsilon inside 10*log10(power + eps) (spec 2.4 / 2.11), linear power. */
export const POWER_LOG_EPS = 1e-20

// ---------------------------------------------------------------------------
// Perceptual weighting (spec 2.5)
// ---------------------------------------------------------------------------

/** C-weighting anchor frequencies (spec 2.5 table), Hz. */
export const C_WEIGHT_HZ = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

/** C-weighting values at the anchor frequencies (spec 2.5 table), dB. */
export const C_WEIGHT_DB = [-3.0, -0.8, -0.2, 0.0, 0.0, 0.0, -0.2, -0.8, -3.0, -8.5] as const

/**
 * Cosmetic trim (spec 2.5): static per-band offsets in dB, applied after the
 * C-weighting. All zeros by default. This is where taste tuning lives. It must
 * stay STATIC (never adaptive) or it becomes a second uncontrolled AGC and the
 * invariance proof in spec 1.3 no longer holds.
 */
export const COSMETIC_TRIM_DB: readonly number[] = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]

// ---------------------------------------------------------------------------
// Silence gate (spec 2.6)
// ---------------------------------------------------------------------------

/** GATE_OPEN_DB (spec 2.6): gate opens above this hop RMS level, dBFS.
 *
 * -78, NOT -60. The capture is a LOOPBACK: it receives the mix AFTER the
 * system volume, and silence on a loopback is exact digital zero, not an
 * analog noise floor -- so the gate's threshold does not need to sit above
 * any noise, it only needs to sit above player dither (-90s). At -60 the
 * gate was a volume knob on her: a quiet acoustic track (-25 dBFS RMS)
 * played at -40 dB system volume sat at -65 dBFS, straddling the old
 * hysteresis band -- measured, the gate was open 76% of the time and the
 * chatter put +199% on the event rate and +173% on the rotation while the
 * means fell 20-38%. She flickered. Below that, still audible to a human,
 * she was simply off. At -78/-84 the same track is 13 dB inside the open
 * region and everything reads within 1% of full volume. */
export const GATE_OPEN_DB = -78

/** GATE_CLOSE_DB (spec 2.6): gate closes below this level, dBFS (6 dB hysteresis). */
export const GATE_CLOSE_DB = -84

/** GATE_HOLD_S (spec 2.6): must stay below close level this long before
 * shutting, seconds. 0.40: paired with the lower thresholds above, the hold
 * is the second chatter guard -- content that dips across the close level
 * between beats must bridge to the next beat rather than shutting her mid-bar. */
export const GATE_HOLD_S = 0.40

/** GATE_ATK_S (spec 2.6): gate envelope rise time constant, seconds (effectively instant). */
export const GATE_ATK_S = 0.010

/** GATE_REL_S (spec 2.6): gate envelope fall time constant, seconds (fade to still). */
export const GATE_REL_S = 0.400

/** Gate envelope snap-to-zero epsilon (spec 2.6): below this, gateEnv becomes exactly 0. */
export const GATE_ENV_ZERO_EPS = 1e-4

/** Epsilon inside 20*log10(rms + eps) for the gate level (spec 2.6 / 2.11), linear. */
export const GATE_RMS_EPS = 1e-12

// ---------------------------------------------------------------------------
// AGC (spec 2.7)
// ---------------------------------------------------------------------------

/** MOMENTARY_S (spec 2.7): loudness integration window, seconds (BS.1770 momentary). */
export const MOMENTARY_S = 0.400

/** AGC_ATK_S (spec 2.7): loudness envelope rise when the programme gets louder, seconds. */
export const AGC_ATK_S = 0.250

/** AGC_REL_S (spec 2.7): loudness envelope fall when the programme gets quieter, seconds. */
export const AGC_REL_S = 3.000

/** AGC_TARGET_DB (spec 2.7): where the programme loudness is placed, dB. */
export const AGC_TARGET_DB = -18

/** AGC_GAIN_MIN_DB (spec 2.7): floor on AGC gain, dB. */
export const AGC_GAIN_MIN_DB = -15

/** AGC_GAIN_MAX_DB (spec 2.7): ceiling on AGC gain, dB (bounds noise
 * amplification). 60, NOT 40: the gate now opens at -78 dBFS (see
 * GATE_OPEN_DB) and normalising -78 dB content to the -18 dB target needs
 * exactly 60. At 40 the quiet-music-at-low-volume case cleared the gate but
 * hit this ceiling -- measured, every output 20-38% under its full-volume
 * self because the display bands sat below their calibrated range. There is
 * no noise to amplify on a loopback (digital silence is zero and the gate is
 * shut there), so the old caution bought nothing. */
export const AGC_GAIN_MAX_DB = 60

/** AGC_SLEW_UP (spec 2.7): rate limit while gain is increasing, dB per second. */
export const AGC_SLEW_UP = 8

/**
 * Emergency reprime for a LEVEL CHANGE mid-programme: when the gain the
 * current momentary loudness asks for sits further than this from the gain
 * we have, and stays there for AGC_STEP_S, the level itself moved -- the
 * user dragged the system volume, or a crossfade landed on a much quieter
 * record -- and slewing across the distance is wrong.
 *
 * Measured with the slew alone: a 40 dB volume drop mid-track left the
 * mountains at -53..-64% for six straight seconds and they were not back
 * within 10% until eight seconds after the knob moved; the up direction ran
 * +37% for two. With the reprime both directions are back inside a couple
 * of seconds.
 *
 * 18 dB, because the detector cannot tell a volume knob from an extreme
 * musical breakdown from inside the signal -- nothing in mastered popular
 * music sustains an 18 dB broadband momentary drop for over a second, so
 * within-track dynamics stay on the slew + passage path where they belong.
 * The known cost: an orchestral pianissimo more than 18 dB under the
 * programme for over a second reprimes and reads livelier than ideal.
 * That trade is taken deliberately: the volume knob is a daily action, the
 * sustained >18 dB pianissimo is rare, and the failure is her being a bit
 * too present rather than six seconds of being broken.
 */
export const AGC_STEP_DB = 18

/** ...held this long before the reprime fires when the content got QUIETER,
 * seconds. Long enough that a one-or-two-beat break in a track (a "drop-out"
 * bar) resets the hold when the music returns rather than counting as a
 * level change. */
export const AGC_STEP_S = 1.2

/** The hold for the LOUDER direction, seconds. Much shorter on purpose: a
 * sustained +18 dB over the current normalisation is a volume-up or a new,
 * far louder record, and in both cases normalising fast is right -- the
 * content is meanwhile pinned over the display ceiling. The down direction
 * is where the musical ambiguity lives (breaks, breakdowns, fade-outs), not
 * this one. Measured before it: a +40 dB volume step ran the mountains
 * +24..30% for five straight seconds while `passage` pinned at its ceiling
 * waiting for LOUD_REPRIME_S. */
export const AGC_STEP_UP_S = 0.35

/**
 * The FAST loudness window the step detector measures against, seconds.
 *
 * The 400 ms momentary is a POWER integrator, and power decays into dB along
 * a ~10.9 dB/s tail: after a 40 dB volume drop it takes 3.7 SECONDS for the
 * momentary to read the new level, so a detector fed by it fired at t+3.8
 * and landed 3 dB short (measured). A 100 ms window's tail is four times
 * steeper, so the detector sees the true new level inside half a second.
 * Only the detector and the reprime target use it; the AGC's own envelope
 * stays on the momentary.
 */
export const AGC_FAST_S = 0.10

/**
 * The reprime only fires when the fast loudness sits ABOVE this, dB. A
 * dramatic pause is quiet air plus a decaying reverb tail, and normalising
 * THAT to target would jump the gain to its ceiling right before the drop
 * lands 40 dB over-normalised. A tail decays through this floor within a
 * second (RT60 ~2 s is ~30 dB/s), resetting the hold; a genuinely re-leveled
 * programme holds flat above it.
 */
export const AGC_STEP_FLOOR_DB = -72

/** AGC_SLEW_DN (spec 2.7): rate limit while gain is decreasing, dB per second. */
export const AGC_SLEW_DN = 24

/** Floor clamp on the AGC loudness envelope (spec 2.11: envDb >= -90), dB. Also its initial value. */
export const AGC_ENV_FLOOR_DB = -90

/**
 * Re-prime threshold (spec 2.7): after more than this many seconds of silence,
 * reopening snaps the loudness envelope to the current momentary loudness
 * instead of sweeping, so a track change cannot swing the gain. Seconds.
 */
export const AGC_REPRIME_SILENCE_S = 2

/**
 * PROGRAMME LOUDNESS REFERENCE -- much slower than the AGC, and for the
 * opposite purpose.
 *
 * The AGC exists to delete the difference between one record and another and
 * between one volume setting and another, and it does that job exactly. But it
 * cannot tell a quieter RECORD from a quieter PASSAGE, so it deletes the
 * second as thoroughly as the first: measured across an arrangement that goes
 * sparse intro -> full -> breakdown -> full, the mountains stood at 1.25 in the
 * breakdown against 1.15 in the drop. The stripped-back section was the more
 * violent one, because the gain had come up 4 dB to meet it and the low end had
 * the mix to itself. That is a visualiser that cannot see a breakdown.
 *
 * This is a second, far slower loudness follower -- effectively "how loud is
 * this record, taken as a whole" -- and what the mapping wants is the CURRENT
 * loudness measured against it. That difference is zero for a quiet record and
 * a quiet one alike (both settle on their own reference, so volume invariance
 * is untouched), and strongly negative for a breakdown inside a loud one.
 */
/*
 * Long enough that a breakdown does not drag the reference down with it (a
 * 15 s section moves it by 45% of its own drop, so more than half the drop
 * still reads as a drop), short enough that a track change without a gap
 * between it and the last one is re-referenced inside a minute. Track changes
 * WITH a gap re-prime it outright, like the AGC.
 */
export const LOUD_REF_TAU = 25

/**
 * Deviation-aware reference tracking (the song-switch hangover fix).
 *
 * A track change with no silence gap leaves the reference carrying the OLD
 * record's loudness. When the two records differ by more than LOUD_REPRIME_DB
 * the reprime handles it; when they differ by only a couple of dB -- a
 * sub-heavy track into an ordinary one -- nothing fired, and the reference
 * walked the full 25 s tau while `passage` sat ~0.13 low. Measured: thump,
 * pop and the mountains ran -13% fading to -6% for HALF A MINUTE into every
 * such switch ("the sphere acts more erratically after i switch from a heavy
 * bass song" -- the owner, correctly).
 *
 * The discriminator is the SIZE of the deviation: musical passages worth
 * showing (breakdowns, drops) are >= 6 dB excursions, while a sub-2 dB
 * sustained offset is mastering/track-change residue whose passage effect is
 * under 0.17 anyway. So the reference tracks FAST when it is nearly right
 * (small deviations wash out in ~6 s) and SLOW when the music has genuinely
 * moved away (full 25 s, preserving breakdown-vs-drop contrast). Measured
 * after: the same switch runs -9% for the first couple of seconds and is
 * inside 4% by ten.
 */
/**
 * New-record detection by SPECTRAL BALANCE (the rest of the song-switch fix).
 *
 * The deviation-aware tau above handles switches whose loudness gap is under
 * ~2 dB. Gaps of 2-6 dB sat in the blend zone and still decayed over ~19 s:
 * measured, switching out of a sub-heavy track into an ordinary one left
 * thump/pop/mountains 31% off, fading through 16% at eight seconds and not
 * gone for half a minute. What actually distinguishes that switch from a
 * within-track passage is the SPECTRAL BALANCE: a new record moves the
 * six-region share distribution abruptly and PERSISTENTLY at comparable
 * loudness, while a breakdown moves the spectrum together with a loudness
 * collapse. Measured L1 distance between a 1 s and a 10 s share profile:
 * within-track material (verse->chorus, breakdown->drop, folk crescendos)
 * never exceeds 0.13; real switches sustain 0.27-1.12. When the distance
 * holds above NEWREC_DIST for NEWREC_S while the loudness sits within
 * LOUD_REPRIME_DB of the reference, the record changed: the reference
 * re-primes and re-warms exactly as it does at a track start. The loudness
 * window keeps breakdowns (already 3x under the threshold) doubly excluded.
 */
// ---------------------------------------------------------------------------
// SOUND CLASSES: what is actually playing, not just how loud each band is
// ---------------------------------------------------------------------------
//
// Six regions and a beat tell you WHERE the energy is and WHEN it hits. They
// do not tell you WHAT is making it -- a cymbal wash and a bowed string
// section both light the top end, a piano chord and a snare both fire a
// mid-band onset. Everything below measures a property that separates those,
// and every one of them is a RATIO of same-frame quantities or a comparison
// of two time scales, so all of them are volume invariant by construction.

/* ---------------------------------------------------------------------------
   THE FAST BASS PATH, and why the spectrum cannot be it
   ---------------------------------------------------------------------------
   Everything the mountains are built from comes out of the FFT, and an FFT
   window is 85 ms long with a Hann taper -- so a kick that just landed sits
   where the window attenuates it to almost nothing, and its energy only
   counts fully once it has travelled to the middle of the window. Measured
   end to end, from a kick's actual sample to the peak of the mountains: 93 ms
   on a plain 4/4, and worse on dense material. That is the "growing feels
   slow and it has latency".

   The kick detector already runs a 150 Hz lowpass over the raw samples for
   its fast/slow ratio -- time domain, no window, one hop of latency. The same
   filter gives a fast BASS ENVELOPE for free, and at 4 ms attack it resolves
   808 patterns that the window smears into a plateau. Normalised against its
   own slow peak reference, so it is volume invariant like everything else. */
export const SUBF_ATK = 0.004
export const SUBF_REL = 0.055
export const SUBF_REF_TAU = 5.0
export const SUBF_REF_RISE = 0.30
export const SUBF_REF_MIN = 1e-5
/** ...and a floor on that reference as a fraction of the broadband RMS, so
 * the channel is a SHARE of the mix rather than of its own history: music
 * with no bass must read zero, not "as much bass as it has ever had". */
export const SUBF_MIX_FLOOR = 0.16
/* ...and gated by the sub region's true POWER SHARE. The kick filter is a
   150 Hz lowpass, which leaks: a 220 Hz string chord still puts half its
   amplitude through it, so string music measured 0.88 on a channel that is
   supposed to mean "there is bass". The share is computed from the spectrum
   and cannot be fooled that way. */
export const SUBF_SHARE_REF = 0.12

/* ---------------------------------------------------------------------------
   FIVE MORE THINGS A SONG CAN CONTAIN
   ---------------------------------------------------------------------------
   The nine classes above cover what is being STRUCK and what is being HELD.
   These cover how it is PLAYED and where it is PLAYED: a bass that slides,
   a tone that is saturated, a room that rings, a lead that sits high or low,
   and a master that is squashed or breathing. Every one is a ratio of
   same-frame quantities or a comparison of two time scales, so all of them
   are volume invariant like everything else here. */

/** GLIDE: the sub's own centre of gravity MOVING -- an 808 slide, a pitched
 * kick, a synth portamento. Measured as the rate of change of the low-end
 * centroid in octaves per second, signed: up or down is a different gesture. */
export const GLIDE_LO_BAND = 0
export const GLIDE_HI_BAND = 8
export const GLIDE_REF_OCT_S = 2.2
export const GLIDE_TAU = 0.22

/** GRIT: saturation. Distortion multiplies a tone into a dense comb of
 * harmonics -- still TONAL, unlike noise, but jagged band to band where a
 * clean instrument is smooth. Irregularity measures that jaggedness; `tone`
 * keeps a cymbal wash out of it. */
/** A band counts as LIT at this fraction of the loudest band's power. */
export const FULL_LIT_FRAC = 0.02
/* Share of bands lit that reads as CLEAN, and the span to fully saturated.
   Measured: a pure sine bass lights about three of the twenty-four bands
   (0.12) and the same bass hard-clipped lights eight (0.33). The first
   threshold demanded 0.30 before registering anything at all, so both read
   exactly 0.00 -- the measure was right and the floor was above the whole
   range it was measuring. */
export const FULL_LO = 0.13
export const FULL_SPAN = 0.26
export const FULL_TAU = 0.45

/* SPACE (reverb) WAS TRIED HERE AND REMOVED. Two formulations were built and
   measured against the same drum hits dry and drenched in reverb: a ratio of
   two exponential means read 0.68 against 0.67, and a peak-against-trough
   follower read 0.01 against 0.01. What the second one DID separate was
   sustained material from transient material -- which is what PUNCHINESS
   below already says, from its actual definition. A channel that does not
   measure the thing it is named after has no business driving anything. */

/* REGISTER (where the melody sits) WAS TRIED HERE AND REMOVED. A centroid
   over the lead bands ranked a club track (0.95) above a string quartet
   (0.59), because hi-hats live in those bands too and dominate them. It was
   measuring where the TOP END sits, which `brightness` already says
   honestly. Separating a melody from the percussion sharing its bands needs
   real source separation, not a centroid. */

/** PUNCHINESS: crest factor of the loudness envelope. A modern master is
 * squashed flat (low crest); a live recording breathes (high). This is the
 * one number that says how DYNAMIC the production is. */
export const CREST_FAST = 0.040
export const CREST_SLOW = 1.10
export const CREST_LO = 1.30
export const CREST_SPAN = 3.50
export const CREST_TAU = 0.90

/** BRIGHTNESS is the spectral centroid, log-mapped between these. 180 Hz is a
 * bass-only mix, 6.5 kHz is all cymbals and air. This is the single best
 * one-number description of timbre: it separates a muted pad from an open
 * hi-hat pattern without knowing anything about either. */
/* 140..2600, NOT 180..6500. Measured centroids: a bass-heavy club track
   sits near 187 Hz and a cymbal wash near 4 kHz, but almost everything
   musical lives between 190 and 900 -- over the wider range that whole
   population was squeezed into 0.02..0.24 and the channel was useless as a
   visual. Narrowed, the same materials spread across 0.10..1.00. */
export const BRIGHT_LO_HZ = 140
export const BRIGHT_HI_HZ = 2600
/** Brightness smoothing, seconds. */
export const BRIGHT_TAU = 0.25

/** CHROMA: 12 pitch classes folded across octaves, the standard harmony
 * feature. Bins above this contribute nothing but noise to pitch. */
export const CHROMA_MAX_HZ = 5000
/** The current chord, seconds -- long enough to span a strum, short enough to
 * catch a change. */
/* 0.65, not 0.30. At the shorter window a solo piano fired a "chord change"
   1.4 times a SECOND -- it was detecting individual melody notes, because a
   single note dominates a 300 ms chroma. Two thirds of a second averages an
   arpeggio into the chord it spells. */
export const CHROMA_TAU = 0.65
/** ...against the slower reference it is compared with. */
/* 8 s, not 1.6. The reference is what "the current chord" is compared
   AGAINST, and at 1.6 s it chased the very signal it was measuring: the gap a
   chord change opens was closed again before the threshold could see it, so
   nothing ever fired. It now holds still between changes and re-anchors when
   one is detected. */
export const CHROMA_REF_TAU = 8.0
/** Cosine distance between the two that reads as a HARMONY CHANGE. */
export const CHORD_DIST = 0.25
/** ...and its refractory, seconds (nothing changes chord faster than this). */
export const CHORD_REFRACTORY_S = 0.90

/** PERCUSSIVE vs SUSTAINED. Spectral flux is rise-per-frame; a drum kit is
 * almost all rise, a string pad almost none. Normalised against its own slow
 * running reference so it means the same on any material. */
export const PERC_TAU = 0.10
export const PERC_REF_TAU = 8.0
export const PERC_REF_MIN = 0.015

/** PAD/SUSTAIN: harmonic energy that is NOT being struck. Slow on purpose --
 * this is the channel that should not flicker. */
export const PAD_TAU = 1.20

/** CRASH: a cymbal is a top-end onset that is NOISE (high flatness in its own
 * region) and rings on. A hi-hat is the same shape but far weaker and shorter,
 * which the strength threshold and the refractory separate. */
/* A CRASH IS CONFIRMED BY ITS TAIL, not by its attack. Measured, flatness
   alone could not tell a crash from a hi-hat -- both are top-end noise, and
   the hat track fired the crash detector exactly as often as the crash track
   did (0.26/s each). What actually separates them is that a crash RINGS: a
   hat is gone in 20 ms, a crash is still there a second later. So an onset
   only arms the detector, and CRASH_CONFIRM_S later it fires if the region
   is still carrying CRASH_SUSTAIN of what it had. The confirmation delay is
   inaudible on a wash that lasts a second, and the visual it drives is a
   bloom that swells rather than a snap. */
export const CRASH_HIT = 0.30
export const CRASH_FLAT_MIN = 0.040
/* 1.9 s. A crash rings for a couple of seconds and throws further onsets
   from its own decaying tail; at 1.2 s the detector re-armed inside its own
   crash and fired 2.5 times per cymbal. Nothing in music crashes faster. */
export const CRASH_REFRACTORY_S = 1.90
export const CRASH_CONFIRM_S = 0.16
/* Measured against the region's RAW POWER, not its display band. The display
   bands carry a 180 ms release of their own, so 160 ms after a 22 ms hi-hat
   they still read 46% -- the smoothing was manufacturing the very sustain the
   test looks for, and hats passed as often as crashes did. Raw power at the
   same instant: a hat is gone, a crash still holds ~73%. */
export const CRASH_SUSTAIN = 0.42
/** How long a crash keeps colouring the visuals, seconds. */
export const CRASH_TAU = 1.10

/** PLUCK: a struck TONE -- guitar, piano, harp, marimba, staccato strings. A
 * mid-band onset whose region is tonal rather than noisy, which is exactly
 * what separates it from a snare. */
/* A PLUCK IS MID-ONLY. Tonality alone was not enough: a club track fired
   2.66 plucks per second against a solo piano's 1.60, because a kick and a
   snare both put a tonal-looking onset in the mid regions at the same moment
   they fire everywhere else. A struck STRING or key is narrow -- it does not
   light the sub and it does not light the air. Requiring that separates a
   piano from a drum kit without either being quieter. */
export const PLUCK_HIT = 0.26
export const PLUCK_FLAT_MAX = 0.030
export const PLUCK_REFRACTORY_S = 0.07
/** A pluck is rejected if the SUB region fired with it -- that is a drum kit,
 * and no struck string has a fundamental down there. Deliberately NOT
 * rejecting on the air region: a piano note's harmonics reach it legitimately,
 * and excluding them threw away most real plucks (0.37/s on a track playing
 * 3.2 notes a second). */
export const PLUCK_OTHER_MAX = 0.14
/* A PLUCK IS ALSO NARROW. Tonality could not carry the decision on its own:
   region flatness describes the whole frame, so a sustained tonal bassline
   made a NOISE snare landing on top of it look tonal, and a club track fired
   2.2 plucks a second against a solo piano's 0.5. What a struck string
   actually is, spectrally, is a narrow event -- it lights one or two regions.
   A drum kit lights four at once. Counting them decides it outright. */
export const PLUCK_SPREAD_HIT = 0.15
export const PLUCK_SPREAD_MAX = 2
/** Flatness of the RISE spectrum below which an onset is a struck TONE.
 * See riseFlat() in analyser.ts: this is the only measurement that separated
 * a piano from a drum kit -- everything tried before it (frame tonality,
 * region narrowness, excluding hits near a sub onset) either let every kick
 * through as a pluck or threw away the real ones, because a sharp attack is
 * broadband no matter what made it. */
export const PLUCK_RISE_FLAT_MAX = 0.0025

/** RISER: brightness AND level climbing together over seconds -- the build
 * before a drop, a filter sweep, a cymbal swell, an orchestral crescendo. */
export const RISE_FAST_TAU = 0.9
export const RISE_SLOW_TAU = 7.0
export const RISE_SPAN = 0.085
export const RISE_TAU = 0.55

/** DROP: the impact that resolves a build, or the first bar back after a
 * break. A big broadband level jump WITH the low end arriving. */
/* THE DROP IS THE LOW END ARRIVING, not the level rising. The AGC exists to
   flatten level, so measuring a drop as a level jump measured nothing: over a
   full build-and-drop the detector fired ZERO times. What a listener actually
   hears at a drop is the bottom of the mix landing -- the sub share going
   from nothing to dominant, on a beat. That is AGC-immune and it is what the
   moment IS. */
/* A DROP NEEDS AN ABSENCE FIRST. A ratio test alone fired on any loud kick
   in ordinary material (measured: 9 "drops" in a cymbal track, 8 in speech).
   The musical event is the low end coming BACK -- so the sub must have been
   genuinely gone for seconds, and then arrive on a beat. In a track whose
   sub never leaves, that is never true, which is correct: there is no drop. */
export const DROP_SUB_RATIO = 1.9
export const DROP_SUB_MIN = 0.10
export const DROP_SUB_ABSENT = 0.055
export const DROP_SUB_TAU = 4.0
export const DROP_REFRACTORY_S = 2.5
export const DROP_TAU = 0.9

/** STEREO WIDTH: side energy over mid+side. Mono kick ~0, wide pad ~0.4+.
 * The one dimension of a mix that no spectrum can see. */
export const WIDTH_TAU = 0.45

// ---------------------------------------------------------------------------
// The tempo grid (the "feels natural" engine)
// ---------------------------------------------------------------------------
//
// Onset detection REACTS: every beat she shows arrives with detection latency
// and jitter, weak kicks are missed, and a breakdown silences her pulse
// entirely. A listener's head does none of that -- it locks to the TEMPO and
// nods predictively, riding through gaps. That difference is most of "the
// sphere doesn't feel natural / accurate to the song". This is the standard
// solution from the beat-tracking literature (aubio, BTrack, Essentia do the
// same dance): an inter-onset-interval histogram estimates the tempo, a
// phase-locked loop keeps a predictive beat grid on it, and a confidence
// gate decides when the grid -- rather than raw onsets -- drives the pulse.
// Confidence collapses on speech, noise and rubato material, which fall back
// to exactly the old behaviour.

/** IOI histogram bin width, seconds. */
export const TG_BIN_S = 0.005
/** Shortest/longest beat period considered, seconds (240..40 BPM). */
export const TG_MIN_PERIOD = 0.25
export const TG_MAX_PERIOD = 1.5
/** Onset pairs further apart than this do not vote, seconds. */
export const TG_MAX_LAG = 2.0
/** Histogram forgetting, seconds: how long ago votes stop mattering. */
export const TG_HIST_TAU = 5.0
/** Preferred folding range for the beat, seconds (70..180 BPM). */
export const TG_PREF_LO = 0.333
export const TG_PREF_HI = 0.857
/** Phase capture window, as a fraction of the period: onsets inside it pull
 * the grid; outside it they are syncopation and are ignored for phase. */
export const TG_CAPTURE = 0.18
/** How hard an in-window onset pulls the phase. */
export const TG_PHASE_GAIN = 0.35
/** Blend rate toward a nearby re-estimated period. */
export const TG_LOCK_BLEND = 0.25
/** Tempo salience: histogram mass is weighted by a log-normal centred here
 * (seconds/beat; 0.5 = 120 BPM) before the winner is chosen. Without it a
 * steady onset train votes EQUALLY for every multiple of its interval and
 * the argmax is decided by noise -- measured, a 150 BPM track re-locked at
 * exactly 75. People hear the beat near 120 BPM (van Noorden's resonance);
 * so does she now. */
export const TG_SALIENCE_CENTER = 0.5
export const TG_SALIENCE_SIGMA = 0.55
/** A challenger period must carry this much more histogram mass to unseat
 * the incumbent (prevents flip-flopping between metrical levels). */
export const TG_SWITCH_RATIO = 1.4
/* PREFER THE FASTER METRICAL LEVEL. A comb finds a tempo and its halves
   equally well, and hardstyle -- one enormous kick on every beat at 150 --
   locked at 75, nodding on every OTHER kick. When half the winning period is
   still musically plausible and carries most of the winner's evidence, the
   faster reading is the one people tap. Applied once, so it cannot cascade
   down into the sixteenths. */
export const TG_HALVE_RATIO = 0.58

/** Support EWMA step per emitted beat (how fast trust is won and lost). */
export const TG_SUP_ALPHA = 0.12
/** Histogram peak share that reads as fully periodic. */
export const TG_SHARE_REF = 0.12
/** Confidence smoothing, seconds. */
export const TG_CONF_TAU = 1.0
/** The grid emits beats only above this confidence. */
export const TG_EMIT_CONF = 0.45
/** ...and the drive prefers the grid above this (drive-side, smoothed). */
export const TG_USE_CONF = 0.55
/** Floor on an emitted grid beat's strength. */
export const TG_MIN_STRENGTH = 0.3

export const NEWREC_DIST = 0.22
/** ...held this long, seconds. The threshold carries the false-positive
 * margin (within-track material peaks at 0.15 against 0.22); the hold only
 * needs to outlast the profile divergence itself. */
export const NEWREC_S = 1.6
/** Slow share-profile tau: what the record's balance IS, seconds. */
export const NEWREC_SLOW_TAU = 10
/** Fast share-profile tau: what the music is doing NOW, seconds. */
export const NEWREC_FAST_TAU = 1.0

/* ═══ A SECTION CHANGE, AS OPPOSED TO A QUIET BAR ═══════════════════════
   The loudness reference follows the record at LOUD_REF_NEAR_TAU..LOUD_REF_TAU
   so that a passage is measured against the RECORD rather than against itself.
   That is right within a section and wrong at the seam between two: measured
   on a slow -> phonk -> slow arrangement, the mountains needed 23 SECONDS to
   settle after the phonk stopped, and spent seven of them at 42% of their
   correct height, because `passage` had collapsed to 0.00 and the AGC gain had
   10.6 dB to climb at AGC_SLEW_UP. Reported as "the ball takes a long time to
   react accurately and it doesnt look good", which is exactly what it is.

   The AGC's own step detector could not help: it arms at AGC_STEP_DB (18), and
   a section change is typically 5-12 dB. Lowering that threshold on loudness
   alone would fire it on ordinary programme dynamics -- a quiet bar inside a
   verse -- and pump the whole picture, which is precisely the calm behaviour
   that must not change.

   What separates the two is that a SECTION CHANGE ALSO CHANGES THE
   ARRANGEMENT. A quiet bar is the same instruments played softer, so the
   region-share profile holds; a new section is different instruments, so the
   fast profile walks away from the slow one. That divergence is already
   measured for new-record detection (see NEWREC_DIST); requiring BOTH it and a
   persistent loudness shift identifies a seam without touching dynamics.

   Deliberately NOT the new-record path: that one excludes a loudness change by
   design (LOUD_REPRIME_DB), because a breakdown moves spectrum and level
   together and must read as quiet. It still must -- for a few seconds. This
   fires only once the new level has PERSISTED, so a four-bar breakdown reads
   small (correct) and a real section seam converges in about two seconds
   instead of ten. */
/**
 * Region-share divergence that counts as an arrangement change, [0,2].
 *
 * MEASURED, not guessed. The fast-vs-slow share distance, reproduced from
 * `regionShare` over five arrangements:
 *
 *                            p50    p90    p98    max
 *   phonk, unbroken 90 s    0.008  0.025  0.044  0.056
 *   club, unbroken 90 s     0.028  0.074  0.130  0.161
 *   club with a breakdown   0.037  0.098  0.136  0.161
 *   club -> hardstyle       0.064  0.127  0.160  0.194
 *   gentle, unbroken 90 s   0.105  0.232  0.382  0.400   <- the noisy one
 *   ------------------------------------------------ a seam:
 *   slow -> phonk           0.945  1.169  1.189  1.191
 *   phonk -> slow           0.895  1.112  1.131  1.133
 *
 * A genre seam sits at 0.9-1.2 and everything inside a section stays under
 * 0.40, so 0.45 separates them with the whole gap to spare. Sparse gentle
 * material is the near miss at 0.40 -- a quiet arrangement's region shares
 * genuinely swing between notes -- and it is covered twice over, by this
 * margin and by SECT_DB, since a quiet passage that stays quiet never moves
 * the level away from its own reference.
 *
 * The first attempt used 0.11 and, as the same table shows, could not
 * discriminate at all: within-section evidence ran for 8-12 s straight.
 */
export const SECT_DIST = 0.45
/**
 * ...and the loudness must also sit this far from the reference, dB.
 *
 * SWEPT against three arrangements that ARE seams and six tracks that are not,
 * with the detector replayed over one recorded analysis pass per track:
 *
 *   DIST   DB    seams found   false fires
 *   0.45  4.0        2/6            0        <-- this
 *   0.45  2.0        4/6            0
 *   0.34  2.0        4/6            1  (gentle, unbroken)
 *
 * 2.0 finds more seams and was briefly used. It is the WRONG TRADE HERE, and
 * the reason is worth stating plainly: firing re-primes the loudness
 * reference, and `passage` -- which every dynamics-scaled channel rides -- is
 * measured against it. A fire that should not have happened therefore flattens
 * the reaction for a few seconds, and a flattened reaction is far more
 * expensive than a seam arriving late. The six negatives here are synthetic;
 * real music has more variety than they do, so the threshold has to hold a
 * margin they cannot prove.
 *
 * 4.0 still catches the case this exists for -- calm giving way to hard bass
 * and back, a 10 dB step, which is what a listener means by a section change
 * and what was actually reported. Anything subtler settles the old way, which
 * is slower but never wrong.
 */
export const SECT_DB = 4.0
/** ...with both true continuously for this long, seconds. */
export const SECT_S = 1.7
/** Minimum between two section changes, seconds. A seam re-primes the whole
 *  loudness chain, so the cost of firing twice in quick succession is paid by
 *  the reaction; real sections are minutes apart, not seconds. */
export const SECT_REFRACTORY_S = 10.0
/** After a section change the reference re-primes; this is its warm-up floor. */
export const SECT_REF_AGE = 0.35

/* ═══ WHICH BASS NOTE IS PLAYING ════════════════════════════════════════
   The terrain is one noise field scaled by one scalar, so the same mountains
   rose in the same places for every bass event a track had: "it seems the same
   mountains are used for the same bass, and they dont even switch positions,
   they stay still and up... On sustained same bass yes i want this reaction but
   not when there clearly are multiple bass shit."

   That is a request for the mountains to be a function of WHICH NOTE, not of
   how loud the low end is. The low-end centroid is already computed for GLIDE;
   quantised to semitones with hysteresis it becomes a stable note identity, and
   the terrain seed becomes a deterministic function of it. Same note -> same
   mountains (the sustained case, kept exactly). Different note -> the field
   moves. Returning to the first note brings its mountains back, which is both
   free and musically true. */
/** Below this the low centroid is rumble, not a note, Hz. */
export const BASSN_LO_HZ = 27
/** Above this it is not a bass note any more, Hz. */
export const BASSN_HI_HZ = 260
/**
 * SUB-REGION SHARE required before the low end holds a note at all.
 *
 * The first version asked whether the low BANDS carried a fraction of the
 * frame's power -- which they always do, because that is where the centroid
 * was measured. On gentle material with no bassline whatsoever it passed, the
 * centroid then wandered over the pad's low-mid, and the detector reported 56
 * note changes in 24 seconds. Relocating the mountains on every one of them is
 * the exact opposite of what a calm song should look like.
 *
 * The sub region's share of the frame separates the two outright:
 *
 *                              p10    p50    p90
 *   one sustained 808         0.991  0.993  0.993
 *   a walking bassline        0.954  0.955  0.993
 *   phonk                     0.880  0.991  1.000
 *   hardstyle                 0.543  0.982  0.999
 *   club                      0.650  0.711  0.803
 *   ---------------------------------------------
 *   gentle, no bassline       0.075  0.120  0.188
 *
 * 0.30 sits in the empty middle: nearly two to one clear of the quietest
 * bass material and well above everything without a bassline.
 */
export const BASSN_PRESENT = 0.30
/** Semitones the centroid must leave the held note by before it can change. */
export const BASSN_HYST_ST = 0.75
/** ...and hold the new pitch for this long, seconds. */
export const BASSN_HOLD_S = 0.05
/** Minimum between note changes, seconds (a 16th note at 115 BPM). */
export const BASSN_MIN_GAP_S = 0.13
/** Seconds on one note after which `bassHold` reads 1 -- "this is sustained". */
export const BASSN_HOLD_REF_S = 1.1

/* ═══ HOW HARD A SOUND IS BEING MADE, NOT HOW LOUD IT IS ══════════════════
   "each sound you added that the sound should react to, also should react to
    based on how loud it is (not actually loudness, because the sphere should
    react the same no matter the music volume, but like, for example, a low
    voice produces normal reaction, and then a high pitched voice where there
    is screaming should produce more)"

   That distinction is the whole design of this file: every measurement here
   is a RATIO of same-frame quantities, so it says how something is being
   played without saying how loud the speakers are. The three classes below
   were the ones still reacting the same however hard the sound was made.

   VOICE is the example given, and it separates cleanly. A shout differs from
   a spoken word in two ways that survive any volume change:
     * it sits HIGHER -- the vocal band's centre of gravity climbs
     * it is BRIGHTER for its pitch -- a pressed voice throws far more energy
       into its upper harmonics than a relaxed one
   Both are ratios. Neither moves when the volume knob does. */
/* MEASURED on three synthesised voices, each played at 0, -12 and -24 dB --
   the same phrase sung relaxed, normally, and shouted:

     low relaxed voice (110 Hz)   0.019   0.019   0.019
     normal voice      (200 Hz)   0.123   0.123   0.123
     SHOUTING          (330 Hz)   0.620   0.620   0.620

   Monotonic in how hard the voice is being used, and IDENTICAL across 24 dB
   of volume -- the spread across the three volumes is 0.0000 in every row,
   because every term is a ratio taken inside the vocal band. That is the
   whole requirement: "not actually loudness, because the sphere should react
   the same no matter the music volume". */
/** Vocal-band centroid, Hz, that reads as a low, relaxed voice. */
export const VOX_LO_HZ = 150
/** ...and as a shout. */
export const VOX_HI_HZ = 1400
/** Upper-harmonic share of the vocal band that reads as relaxed. */
export const VOX_SHARE_LO = 0.18
/** ...and as pressed. */
export const VOX_SHARE_HI = 0.52
/** How much of the intensity is pitch and how much is timbre, [0,1]. */
export const VOX_PITCH_MIX = 0.55
/** Time constant of the intensity envelope, seconds. */
export const VOX_INTENS_TAU = 0.16
/**
 * The chord-change and drop strengths are already computed where those events
 * are decided -- the chroma distance that fired the chord, and the sub-share
 * ratio that fired the drop -- and were being thrown away. Both are ratios,
 * so both are volume invariant for free. These normalise them to [0,1].
 */
/* CHORD_DIST is 0.25 -- the distance at which a harmony change is declared.
   This is where it counts as a FULL one. Measured on the material here, real
   changes land between 0.26 and 0.32, so a full-scale point of 0.62 squashed
   every one of them to a strength of 0.00-0.09 and the scaling did nothing.
   0.38 spreads the range that actually occurs across most of [0,1]. */
export const CHORD_DIST_FULL = 0.38
/* ...and the same idea for the drop: DROP_SUB_RATIO (1.9) is where a drop is
   declared, this is where it is a big one. UNLIKE the chord figure this one
   is an estimate rather than a measurement -- none of the synthetic material
   in the suite fires a drop, so there was nothing to fit it to. A sub share
   that quadruples off an absent baseline is a large drop by construction;
   if this is ever seen to be wrong on real music, it is the number to move. */
export const DROP_RATIO_FULL = 4.0

export const LOUD_REF_NEAR_TAU = 6
/** Deviations at or below this are residue: tracked at LOUD_REF_NEAR_TAU, dB. */
export const LOUD_REF_NEAR_DB = 2
/** ...blending up to the full LOUD_REF_TAU across this many further dB. */
export const LOUD_REF_FAR_SPAN = 3
/** Relative loudness, in dB below the reference, that reads as fully "down". */
export const LOUD_REL_LO = -9
/** Width of the window above LOUD_REL_LO, in dB. So a passage sitting exactly
 *  at the record's own level reads 9/12 = 0.75, which is PASSAGE_NEUTRAL in
 *  audioDrive -- the point at which relative dynamics change nothing. */
export const LOUD_REL_SPAN = 12
/**
 * The value `passage` takes when the moment is exactly at the record's own
 * level -- the point at which relative dynamics change nothing. DERIVED, so a
 * source that has no loudness measurement of its own can publish "neutral"
 * without hard-coding a number that would silently drift away from the window
 * above. Wallpaper Engine's listener is exactly such a source, and it was
 * publishing 1.0 -- the top of the window -- which drove her 12% harder than
 * the same music through the desktop capture, permanently.
 */
export const LOUD_PASSAGE_NEUTRAL = -LOUD_REL_LO / LOUD_REL_SPAN
/**
 * A deviation this large (dB), held this long (s), is a NEW RECORD or a new
 * volume setting -- not a quiet passage -- and the reference is moved to meet
 * it at once.
 *
 * Without this the reference is the bug it was meant to fix, pointing the
 * other way: a quiet acoustic track started straight after a loud club one
 * reads as one long breakdown, and measured that halved her reaction for a
 * full minute after the change. Eight seconds is longer than the AGC's own
 * settling time and shorter than any section worth calling a breakdown.
 */
export const LOUD_REPRIME_DB = 6
/*
 * Five seconds, not eight. The two mistakes this rule sits between are not
 * equally expensive: re-referencing DURING a breakdown merely stops the
 * breakdown being damped, while failing to re-reference after a track change
 * halves her reaction for the best part of a minute. Measured at eight
 * seconds, the first twelve seconds of a quieter track still ran at 0.67 of
 * its settled size.
 */
export const LOUD_REPRIME_S = 5

// ---------------------------------------------------------------------------
// Display mapping (spec 2.8)
// ---------------------------------------------------------------------------

/** DISP_FLOOR_DB (spec 2.8): bottom of the display window, dB relative to AGC_TARGET_DB. */
export const DISP_FLOOR_DB = -48

/** DISP_CEIL_DB (spec 2.8): top of the display window, dB relative to AGC_TARGET_DB. */
export const DISP_CEIL_DB = 6

/**
 * DISP_GAMMA (spec 2.8): optional output gamma lifting the low end, applied to
 * the 0..1 display value. The one named constant; set to 1.0 to turn it off.
 * Typed as number, not the literal, because 1.0 is a legal value.
 */
export const DISP_GAMMA: number = 0.8

// ---------------------------------------------------------------------------
// Render-side per-band smoothing (spec 2.8; lives on the render thread)
// ---------------------------------------------------------------------------

/** BAND_ATK_S (spec 2.8): per-band smoother attack time constant, seconds. */
export const BAND_ATK_S = 0.020

/** BAND_REL_S (spec 2.8): per-band smoother release time constant, seconds. */
export const BAND_REL_S = 0.180

// ---------------------------------------------------------------------------
// Transient path (spec 2.9)
// ---------------------------------------------------------------------------

/** Flux median ring length (spec 2.9: "1 second ring of flux values"), seconds. */
export const FLUX_RING_S = 1.0

/** Onset when flux > median * this + FLUX_ABS_FLOOR (spec 2.9), ratio. */
export const FLUX_MEDIAN_MULT = 1.6

/** Absolute additive floor in the onset condition (spec 2.9), normalised flux units. */
export const FLUX_ABS_FLOOR = 0.01

/** Onset refractory period (spec 2.9), seconds. */
export const FLUX_REFRACTORY_S = 0.120

/** Onset strength divisor (spec 2.9: clamp01((flux/median - 1.6) / 1.4)). */
export const FLUX_STRENGTH_DIV = 1.4

/** Epsilon in the flux denominator (spec 2.9), linear magnitude sum. */
export const FLUX_EPS = 1e-12

/** Kick lowpass biquad cutoff (spec 2.9), Hz. */
export const KICK_LP_HZ = 150

/** Kick fast envelope time constant (spec 2.9), seconds. */
export const KICK_FAST_S = 0.005

/** Kick slow envelope time constant (spec 2.9), seconds. */
export const KICK_SLOW_S = 0.250

/** Kick onset when fast/slow envelope ratio exceeds this (spec 2.9), ratio. */
export const KICK_RATIO = 1.6

/**
 * Kick refractory period, seconds. The spec gives 120 ms for the flux path and
 * is silent for the kick path; the same figure is reused so one ratio
 * excursion cannot fire kick=true on consecutive frames.
 */
export const KICK_REFRACTORY_S = 0.120

// ---------------------------------------------------------------------------
// Speech likeness (added: the legacy `voice` channel was not a voice detector)
// ---------------------------------------------------------------------------
//
// applyFrameToLegacyLevels used to publish `a.voice = mean(bands 4..18)`,
// i.e. plain mid-band energy. Every consumer treats that number as "how much
// of this is someone talking" and suppresses bass/beats with it, so the old
// behaviour was: mid-heavy MUSIC got its low end suppressed as if it were
// speech, and actual speech (which is mid-heavy but whose absolute band mean
// after the AGC is unremarkable) did not get suppressed at all. Measured on
// synthetic speech through the real pipeline: 3.52 kicks/s, 7.03 beats/s.
//
// These constants drive a real band-ratio speech score, computed from LINEAR
// WEIGHTED POWER (a ratio of same-frame powers, so it is volume invariant
// with no AGC involvement at all). The ratio shape and the two mapping
// constants are carried over unchanged from the previous BandAnalyzer
// detector, which was tuned against real speech in production.

/** Band index range [lo, hi) holding energy BELOW vocal fundamentals (40..139 Hz). */
export const VOICE_SUB_BANDS: readonly [number, number] = [0, 4]

/** Band index range [lo, hi) holding vocal fundamentals + first formants (108..2174 Hz). */
export const VOICE_VOCAL_BANDS: readonly [number, number] = [4, 17]

/** Band index range [lo, hi) holding sustained air / cymbals (4.6..16 kHz). */
export const VOICE_AIR_BANDS: readonly [number, number] = [19, 24]

/** Weight on sub energy in the speech-score denominator (speech has little). */
export const VOICE_SUB_WEIGHT = 6

/** Weight on air energy in the speech-score denominator (speech has little). */
export const VOICE_AIR_WEIGHT = 2

/** Speech score below this reads as "not speech at all". */
export const VOICE_SCORE_LO = 0.36

/** Span above VOICE_SCORE_LO over which the score maps to a full 0..1. */
export const VOICE_SCORE_SPAN = 0.20

/** Speech-likeness smoothing time constant, seconds. */
/**
 * ASYMMETRIC, and it has to be: speech is half silence.
 *
 * A single time constant averages the judgement across the gaps BETWEEN
 * syllables, where there is nothing to judge and the score falls to whatever
 * the backing noise happens to look like. Measured on continuous speech the
 * symmetric version settled at 0.32 -- not even a third confident that
 * somebody was talking, with the low-band gate, the kick mute and the beat
 * mute all keyed off exactly that number. Rising quickly and falling slowly
 * says "somebody has been speaking recently", which is the question every one
 * of those gates is actually asking.
 */
export const VOICE_ATK = 0.35
export const VOICE_REL = 2.00
/** @deprecated superseded by VOICE_ATK / VOICE_REL; kept for the Python mirror
 *  until it is converted. */
export const VOICE_TAU = 1.2

/** Gate below which the speech judgement is HELD rather than re-made. */
export const VOICE_HOLD_GATE = 0.15

/**
 * SPEECH IS NOT A SPECTRUM, IT IS A RHYTHM.
 *
 * The ratio above asks "is the energy in the vocal range and not underneath or
 * above it", and every sustained mid-range instrument answers yes. Measured
 * through the real analyser: a string chamber piece scored 0.998 -- essentially
 * certain that a cello section was somebody talking -- while actual speech
 * scored 0.324. Everything hangs off that number: the low-band gate closes to
 * 0.40, the onset speech gate closes to zero, the event rate is muted, and she
 * stops reacting to the music at all. On the chamber piece the mountains, the
 * pulse, the event rate and the rotation were ALL exactly zero.
 *
 * What actually distinguishes speech from a held chord is the syllable: speech
 * modulates its own loudness three to eight times a second, by most of its
 * range, and a bowed or held note does not. This measures that modulation as
 * the deviation of a fast envelope of the vocal band from a slow one, and uses
 * it as a GATE on the spectral score -- so both have to agree. A pad is
 * spectrally speech-like and rhythmically nothing like it; a club track is
 * rhythmically busy and spectrally nothing like it; speech is both.
 *
 * Volume invariant: the deviation is divided by the slow envelope, so any
 * common scaling cancels.
 */
export const VOICE_MOD_FAST = 0.045
export const VOICE_MOD_SLOW = 0.650
/** How long the modulation index itself is averaged over. */
export const VOICE_MOD_TAU = 0.90
/** Modulation index below which nothing counts as speech, and the width of the
 *  window above it. */
export const VOICE_MOD_LO = 0.10
export const VOICE_MOD_SPAN = 0.22

// ---------------------------------------------------------------------------
// Kick qualification (added: speech fired the kick path 3.5 times a second)
// ---------------------------------------------------------------------------

/** Above this speech likeness the kick path is muted entirely. */
export const KICK_VOICE_MAX = 0.55

/**
 * A kick must carry real 40..139 Hz energy. Share of total weighted power in
 * VOICE_SUB_BANDS required before a low-band ratio excursion counts as a kick.
 * A 140 Hz vocal fundamental sits ABOVE this range; a kick drum sits inside it.
 *
 * The value is measured, not guessed. Through the real pipeline, the reference
 * track's subShare never falls below 0.397 and speech-only material averages
 * 0.0028 with a 98th percentile of 0.0934. The two populations are two orders
 * of magnitude apart; 0.15 sits in the gap with a 1.6x margin over speech's
 * p98 and a 2.6x margin under music's minimum. (An earlier 0.06 was inside
 * speech's own excursion range and let syllables through.)
 */
export const KICK_SUB_SHARE = 0.15

// ---------------------------------------------------------------------------
// Per-band contrast: the dynamics channel (spec 2.8 addendum)
// ---------------------------------------------------------------------------
//
// WHY THIS EXISTS. The AGC places programme loudness at AGC_TARGET_DB and the
// display window spans DISP_CEIL_DB - DISP_FLOOR_DB = 54 dB. A track's own
// per-band range is more like 15..25 dB, so every band lands in a narrow slice
// near the top of a very wide window and barely moves. Measured on the real
// pipeline with a 128 BPM four-on-the-floor: broadband `level` mean 0.905,
// standard deviation 0.027, 2nd..98th percentile spread 0.048. That is a DC
// value. Everything driven by it (spin, glow, rim) was therefore constant, and
// the sphere "just sits there spinning slowly".
//
// The cure is NOT to narrow the window (that would clip real dynamics) and NOT
// to add gain (that would just pin the top). It is to publish, alongside the
// absolute value, each band's deviation from its OWN slow baseline. A kick
// then reads as a large positive excursion whether the track is loud or quiet,
// a sustained pad reads as no excursion at all, and the renderer finally has a
// signal with the shape of the music in it.
//
// VOLUME INVARIANCE IS PRESERVED, and this is provable rather than hoped for.
// Scaling the input PCM by k scales `power` by k^2 and `loudDb` by
// 20*log10(k); the AGC's gainDb moves by exactly -20*log10(k), so the
// per-band dB (and hence `bands[b]`) is unchanged. The contrast stage is a
// pure function of `bands[b]` and dt. Unchanged input to a pure function
// gives unchanged output. Asserted by the invariance case in the test suite.

/** Per-band baseline time constant, seconds. Long enough that a beat is a deviation. */
export const CONTRAST_TAU = 1.5

/** Positive deviation is multiplied by this before clamping to 0..1. */
export const CONTRAST_GAIN = 3.0

/** Broadband level baseline time constant, seconds. */
export const LEVEL_CONTRAST_TAU = 1.2

/**
 * Broadband positive deviation gain. MUCH higher than the per-band gain, and
 * not by taste: `level` is derived from the 400 ms momentary loudness, so it
 * passes through an integrator the per-band values never see. Measured in
 * steady state on the reference track, the per-band 2nd..98th percentile
 * spread is 0.276 and the broadband spread is 0.021 -- an order of magnitude
 * less to work with. 24 puts the two channels on a comparable 0..1 range.
 */
export const LEVEL_CONTRAST_GAIN = 24.0

/** How many of the strongest band contrasts the `dynamics` scalar averages. */
export const DYNAMICS_TOP_N = 6

// ---------------------------------------------------------------------------
// The beat decision (moved INTO the analyser)
// ---------------------------------------------------------------------------
//
// Each source used to decide for itself what counted as a beat: the capture
// path took "kick OR a flux onset at strength >= 0.35", the Wallpaper Engine
// path took "kick" alone, and the renderers then applied their own thresholds
// on top. Three copies of one rule is how the cluster ended up reacting to
// different events than the spheres. The rule now lives here and is published
// on the frame, so every source and every renderer agrees by construction.

/** A flux onset at or above this strength counts as a beat on its own. */
export const BEAT_ONSET_MIN = 0.35

/**
 * A flux onset ALSO has to look like a beat rather than a syllable. Speech is
 * a chain of onsets -- one per syllable -- and left alone the flux path called
 * every one of them a beat (measured: 3.41 beats/s on speech with no music in
 * it at all). Two independent ways to qualify, either of which is enough:
 *
 *   subShare > BEAT_SUB_SHARE   there is real energy BELOW vocal fundamentals,
 *                               which drums and basslines have and voices do
 *                               not; or
 *   voice    < BEAT_VOICE_MAX   the material does not read as speech at all,
 *                               which is what lets kickless acoustic and
 *                               orchestral material keep pulsing.
 *
 * Sung music satisfies the first, instrumental music the second, and a person
 * talking satisfies neither.
 */
export const BEAT_SUB_SHARE = 0.15

/** See BEAT_SUB_SHARE. */
export const BEAT_VOICE_MAX = 0.35

/** A kick with no measured onset strength still reads at least this strong. */
export const BEAT_KICK_FLOOR = 0.6

/** Beat-strength envelope decay time constant, seconds. */
export const BEAT_ENV_TAU = 0.25

// ═══════════════════════════════════════════════════════════════════════════
//  SIX MUSICAL REGIONS, AND WHY THREE WAS THE PROBLEM
//
//  "everything spins and reacts completely erratically, not looking like it
//   mirrors the music ... multiple parts of the song are all clustered inside
//   multiple stuff inside the sphere. Each different sound should have
//   different outputs in the sphere, not all clustered on the same shit."
//
//  Measured, on a stem-separated mix where the ground truth per instrument is
//  known exactly: the ten visual channels the renderers read had a mean
//  pairwise correlation of 0.763, and several were literally the same signal
//  (glow~rim 1.000, flash~pop 1.000, growth~terrain 0.980, rim~spin 0.974).
//  Ten dials, three degrees of freedom. Everything moved at once because
//  almost everything was a mix of the same two broadband numbers -- `dynamics`
//  (the mean of the strongest six band contrasts) and the beat spring.
//
//  And two whole instruments were invisible: the hats correlated 0.007..0.092
//  with EVERY channel and the vocal 0.013..0.142, because the only grouping
//  available was bass/mid/treble over bands 0..22 -- bands 22 and 23, i.e.
//  everything above 9.7 kHz, were not read by anything at all.
//
//  These six ranges are the fix's foundation: four bands each, covering all
//  24, chosen on instrument boundaries rather than on thirds.
// ═══════════════════════════════════════════════════════════════════════════

/** 40..109 Hz -- kick fundamental, sub bass. The thump you feel. */
export const REG_SUB: readonly [number, number] = [0, 4]
/** 109..295 Hz -- bass notes, kick body, low toms. The weight. */
export const REG_LOW: readonly [number, number] = [4, 8]
/** 295..800 Hz -- snare body, low vocals, guitar body. */
export const REG_LOMID: readonly [number, number] = [8, 12]
/** 800..2172 Hz -- vocals, leads, the melody you hum. */
export const REG_MID: readonly [number, number] = [12, 16]
/** 2172..5896 Hz -- presence, snare crack, consonants. */
export const REG_HIGH: readonly [number, number] = [16, 20]
/** 5896..16000 Hz -- hats, cymbals, air. PREVIOUSLY READ BY NOTHING. */
export const REG_AIR: readonly [number, number] = [20, 24]

export const REGIONS: readonly (readonly [number, number])[] =
  [REG_SUB, REG_LOW, REG_LOMID, REG_MID, REG_HIGH, REG_AIR]
export const N_REGIONS = 6

// ---------------------------------------------------------------------------
// PER-BAND ARTICULATION: the channel that actually looks like the music.
// ---------------------------------------------------------------------------
//
// There were two per-band signals and each fails in its own direction.
//
//   the ABSOLUTES  are near-DC. The AGC parks programme loudness at a fixed
//                  target, so after it every band sits in a narrow slice near
//                  the top of the display window (broadband level: mean 0.904,
//                  2nd..98th spread 0.021). Driving anything from them is
//                  driving it from a constant.
//
//   the CONTRAST   is each band's deviation above its own 1.5 s baseline, so
//                  it answers "what is UNUSUAL right now". That is the right
//                  question for a surprise and the wrong one for music, which
//                  is mostly periodic: a hi-hat playing steady eighths raises
//                  its own baseline to meet itself and then disappears. It is
//                  exactly why the hats measured invisible.
//
// Articulation is the third: map each band into ITS OWN recent dynamic range,
// between a slowly-falling peak and a slowly-rising floor. A steady hat swings
// the full 0..1 every time it is struck, because the floor between strikes and
// the peak at the strike are what define the range -- periodicity no longer
// erases it. A band that is not playing has a collapsed range and is held at
// zero by ARTIC_MIN_SPAN rather than amplified into noise.
//
// VOLUME INVARIANT by construction: it is a position within a range derived
// from the same band, so any common scaling cancels in the numerator and the
// denominator alike. (The inputs are already invariant anyway -- see the AGC
// note above -- this stage adds no new dependence on absolute level.)

/** Peak follower: adopts a new maximum at once, falls back over this long. */
export const ARTIC_HI_TAU = 2.2
/** Floor follower: adopts a new minimum at once, rises back over this long. */
export const ARTIC_LO_TAU = 4.0
/**
 * A band whose recent peak-to-floor range is narrower than this is not being
 * played -- it is room tone, a reverb tail, or the noise floor -- and gets a
 * flat zero. Without it, normalising by a tiny range turns dither into a
 * strobe, which is the classic way this kind of per-band gain goes wrong.
 */
export const ARTIC_MIN_SPAN = 0.055
/** Cross-fade width above ARTIC_MIN_SPAN, so a band fades in rather than pops. */
export const ARTIC_SPAN_KNEE = 0.055
/**
 * PRESENCE: how loud a band actually is, not merely how much it varies.
 *
 * Articulation reports where a band sits inside its OWN recent range, which
 * is what lets a steady hi-hat stay visible. Taken alone it also means a band
 * with barely anything in it swings the full zero-to-one every time its own
 * dither moves, because its range is small and it is being measured against
 * that small range. Measured: on a quiet harp cue the fine-detail channel
 * swung 1.000 against 0.918 on a club track -- the gentle music was driving
 * the surface HARDER than the loud one.
 *
 * Weighting by the band's own recent peak fixes it and stays volume
 * invariant, because the AGC has already placed programme loudness: what is
 * left is genuinely "how much of this record is in this part of the
 * spectrum", which is exactly the difference between a shaker and a hi-hat.
 * Below LO a band is background and contributes almost nothing; above LO+SPAN
 * it is a full participant.
 */
export const ARTIC_PRESENCE_LO = 0.30
export const ARTIC_PRESENCE_SPAN = 0.34
/** Floor on the presence weight, so a quiet band fades rather than vanishing. */
export const ARTIC_PRESENCE_MIN = 0.12
/**
 * Widest range a band is allowed to claim. A backstop: without it, one
 * anomalous trough sets a floor that only recovers over ARTIC_LO_TAU, and
 * every reading in between is taken against a range that is not real.
 * Measured on real material the widest genuine per-band range is about 0.51.
 */
export const ARTIC_MAX_SPAN = 0.62
/**
 * The range a band is ASSUMED to have on the frame it is primed.
 *
 * Priming set peak = floor = the current value, i.e. a range of zero, and the
 * followers then opened it out over the first couple of seconds. Every
 * reading taken while it was still opening was therefore divided by a range
 * narrower than the band really has, so the first seconds after the music
 * starts -- or after every unmute, every track change, every reopening of the
 * gate -- swung far harder than the same music does a moment later. Measured
 * from a cold start she ran 15% oversized and threw mountains 24% higher for
 * the first two and a half seconds, and the gate reopening after a silence
 * did it again every time.
 *
 * Starting from a plausible range instead means the first readings land near
 * the middle and only genuine excursions move them, while the followers
 * converge on the band's real range within a tau or two as before. Half of
 * ARTIC_MAX_SPAN: wide enough that nothing over-swings, narrow enough that a
 * real transient still registers immediately.
 */
export const ARTIC_PRIME_SPAN = 0.30

// ---------------------------------------------------------------------------
// Tonal structure (the noise-bed guard)
// ---------------------------------------------------------------------------
//
// The gate now opens at -78 dBFS (see GATE_OPEN_DB) so that quiet music at low
// system volume is not a black screen -- which also means a structureless
// noise bed (a game menu's ambience, rain in a stream, a fan in a call)
// clears it, and the AGC then dutifully normalises that bed to the -18 dB
// target. The event channels stay dead on noise (no coherent onsets), but the
// BODY channels do not: measured, a -50 dBFS noise bed put her at growth
// 1.134, glow 0.440 (against 0.457 for actual music), rim 0.597, terrain
// 0.404, churn 0.356 -- inflated, glowing and churning on a hair dryer.
//
// What separates a bed from sustained musical bass is SPECTRAL FLATNESS over
// the 24 log bands (geometric / arithmetic mean of per-bin power density --
// density, not band power, or the wide high bands dominate). Measured, every
// musical material sits at or below 0.022 at its 95th percentile (club 0.018,
// folk 0.022, chamber 0.001, speech 0.005 median) while a low-passed noise
// bed reads 0.24-0.38 and white noise or rain 0.78-0.95 -- an order of
// magnitude of margin. TONE maps that onto [1 = structured, 0 = flat noise].
/** Flatness at or below this is fully tonal (music never exceeds ~0.022). */
export const TONE_FLAT_LO = 0.08
/** Flatness spans from fully tonal to fully flat across this range. */
export const TONE_FLAT_SPAN = 0.17
/** Rise toward tonal fast: music starting is proven within a beat, seconds. */
export const TONE_ATK = 0.5
/** Fall toward flat slowly, seconds: a syllable gap or an inter-beat rest is
 * near-silent and near-flat, and at 3-4 gaps a second a fast release would
 * chew through speech and sparse music. 4 s means a 130 ms gap costs 3%. */
export const TONE_REL = 4.0
/** Epsilon inside the flatness logs/ratio, linear power density. */
export const TONE_FLAT_EPS = 1e-20
/**
 * Below this much gain movement (in dB for one hop) the followers are left
 * alone; above it they are SHIFTED to follow it. See the note below.
 *
 * THE PROBLEM. The AGC slews at up to 24 dB/s, so on a quiet source, at a
 * drop, at a breakdown, at a track change -- at every moment a piece of music
 * changes level -- every band's display value is on its way somewhere else.
 * A per-band range measured across that movement is not a range, it is the
 * movement. Left uncorrected it primes the floor about 0.4 (of the display
 * window) too low and then needs ~15 s to climb out, which measured as a
 * 25..40% difference in region articulation between the same track played
 * loud and played quiet.
 *
 * THE FIRST FIX WAS WORSE THAN THE BUG. Holding the followers frozen until
 * the gain stopped moving meant the articulation channel -- which is what
 * drives terrain, growth, churn, glow, shimmer, rim and spin -- read zero for
 * every frame the AGC was working. Measured on a 32-bar arrangement with an
 * intro, a build, a drop, a breakdown and a second drop: the AGC was slewing
 * 30.7% of the time and the articulation was BLANKED for 33.4% of the track,
 * in long runs at exactly the moments a listener is watching hardest. That is
 * a sphere which reacts beautifully and then, several times a song, goes back
 * to sitting still.
 *
 * THE ACTUAL FIX is that a gain change is a KNOWN transformation, not an
 * unknown disturbance. Gain enters the display mapping as a dB offset, so a
 * change of d dB moves every band by exactly d/DISP_SPAN before the gamma.
 * Applying that same shift to the stored peak and floor keeps the range valid
 * right through the movement: nothing is frozen, nothing is blanked, and the
 * invariance the first fix was reaching for is preserved exactly, because the
 * correction is precisely the inverse of what the gain did.
 */
export const AGC_GAIN_SHIFT_MIN_DB = 0.002

// ---------------------------------------------------------------------------
// PER-REGION ONSETS: a kick, a snare and a hat are three different events.
// ---------------------------------------------------------------------------
//
// There was ONE onset detector, on broadband flux. Every renderer therefore
// had exactly one kind of event to react to, so a hat and a kick could only
// ever cause the same thing to happen, differing at most in strength.
//
// Flux restricted to a region, thresholded against that region's OWN adaptive
// median, gives an independent event stream per instrument family. Ratios of
// same-frame magnitudes throughout, so each one is volume invariant on its own.

/**
 * AN EMPTY REGION MUST NOT BE ABLE TO MANUFACTURE AN ONSET.
 *
 * Region flux is (magnitude that rose) / (magnitude present), both taken from
 * the same bins of the same frame, which makes it volume invariant. It also
 * makes it explode when the region has nothing in it: the denominator goes to
 * the noise floor and the ratio becomes amplified dither.
 *
 * Measured on a quiet harp-and-pad cue with no bass and no drums, against a
 * four-on-the-floor reference, 90th percentile flux:
 *
 *              chill    punchy
 *     sub      0.6478   0.1313     <- five times MORE in the track with no bass
 *     high     0.6099   0.5086
 *     air      0.4352   0.5134     (98th percentile 0.995 on both: saturated)
 *
 * The gentle track was reporting a more violent low end than the club track,
 * and the detector fired 39.7 onsets a second on it -- more than the 33.3 it
 * fired on the actual drums, against maybe four real musical events a second.
 * That is what drove every downstream channel to its ceiling, and it is why a
 * chilled track "reacted like it was the end of the world".
 *
 * Adding a fraction of the WHOLE frame's magnitude to each region's
 * denominator fixes it without touching anything else: where a region has
 * real content its own magnitude still dominates and the behaviour is
 * unchanged, and where it is empty this term takes over and the ratio stays
 * small. A region holds a sixth of the spectrum, so a uniform mix would put
 * roughly 0.167 of the total in each; this asks for about a third of that
 * before the region is treated as genuinely present. Volume invariant, since
 * numerator and denominator both scale with the input.
 */
export const RFLUX_FRAME_FLOOR = 0.055

/**
 * Region flux must exceed this multiple of the region's rolling median.
 *
 * 1.75 was far too permissive. Any signal with variance crosses 1.75x its own
 * median regularly, so the detector fired as often as the refractory allowed
 * -- 26 onsets a second on a quiet harp-and-pad cue that contains about four
 * musical events a second, and 39 on a four-on-the-floor track. Everything
 * downstream that counts events (the springs, and the event-rate channel that
 * drives rotation) was therefore pinned near its ceiling on ALL material,
 * which is both "reacts like the end of the world" on gentle music and
 * "sensitivity does nothing" -- there was no headroom left to move in.
 */
export const RFLUX_MULT = 2.70
/** ...and this absolute floor, so a silent region cannot trigger on nothing. */
export const RFLUX_FLOOR = 0.030
/* ═══ THE LOW-END ONSET DETECTOR, AND THE THREE FIXES THAT FAILED FIRST ═══
   Measured against ground truth -- generators that report the exact sample
   time of every kick they produce, scored at +-90 ms over eight patterns
   (scratchpad viz/detect.mjs):

     recall                    100.0%   (380 of 380 kicks, every pattern)
     extra onsets                  88

   Recall is already perfect: it does not miss bass. The 88 extras are all
   RETRIGGERS DURING THE DECAY of a low note -- 41 on long-decay 808s, 25 on a
   kick over a sustained 808, 20 on a 34 Hz kick, 2 across everything else.
   The cause is physical: the analysis window holds barely one and a half
   cycles of a 34 Hz tone, so its magnitude estimate swings with phase and
   every upward swing reads as flux.

   Three fixes were built and measured, and all three cost more than they
   bought, because the LEVEL rise that would identify a real hit lags the
   spectral flux that detects it by about 20 ms:

     gate the onset on a rising level     88 -> 14 extras, but recall fell to
                                          97.5% and hardstyle's low-end
                                          latency went 39 ms -> 58 ms
     ...compare against a delay line      88 -> 14, recall 97.8%, same latency
     scale the STRENGTH instead of gate   recall and latency intact, but on
                                          clean four-on-floor -- which has ZERO
                                          false onsets -- real kicks lost 78%
                                          of their impulse (0.54 -> 0.12),
                                          because the level had not yet risen
                                          on the hop the onset fired

   The third is what shows the idea is unsound rather than untuned: it
   penalises hardest exactly the material it should not touch at all. Latency
   and misses are the two things a music visualiser cannot trade away, and a
   livelier mountain during an 808's tail is not obviously wrong to look at.

   The note above stood for a release, and it was right about the three fixes
   and wrong about the conclusion. It said the cause to attack was the
   analysis window. The cause was actually the DETECTION FUNCTION, and it had
   a second symptom the drum patterns could not show: a median test cannot
   see a train of equal events, because the events become the median. On a
   Rush E transcription -- twenty attacks a second -- she found 13% of the
   left hand, and RFLUX_REFRACTORY[SUB] put a hard ceiling of 6.7 events a
   second on top of that.

   What worked, and why it is not a fourth version of the same idea: all
   three failures above tested a LEVEL against a long baseline, and a level
   lags the flux. The test now is a RISE -- this hop against a follower of
   itself -- which cannot lag, because a follower is behind by construction.
   In the sub region it is asked of the raw samples through the 150 Hz
   lowpass the kick detector already runs, so it has no window latency at
   all, and of the spectrum in the low region where the lowpass cannot
   separate a bass note from a piano's hammer noise. Either witness will do.

   Measured after, on the same eight patterns and the same generators:

     recall                    100.0%   (unchanged, still every kick)
     extra onsets                  43   (was 88)
     Rush E left hand             100%  (was 13%)
     Beethoven Virus left hand     60%  (was 49%)
     six bass hits a second       100%  (the refractory ceiling was 6.7/s)
     terrain half-rise, 144 fps  12.8 ms four-on-floor, 17.3 ms at six a
                                 second (was 11.7 and 17.3 -- no latency cost)
     gentle / folk / club        unchanged to a thousandth

   The one thing that DID move is that a four-on-floor kick used to fire
   twice -- once about 25 ms before the kick and again on the flux peak 45 ms
   after it -- and now fires once, at the kick. The club track's terrain
   median fell from 0.688 to 0.493 with the phantom, while its peak rose;
   see the inflation check in the suite for why that is the reference moving
   rather than a regression. */
/** Rolling median window, seconds. */
export const RFLUX_WINDOW_S = 0.9
/**
 * DETECTION IS RELATIVE, MAGNITUDE IS ABSOLUTE.
 *
 * Onset strength used to be (ratio to the rolling median - RFLUX_MULT) over a
 * divisor of 1.5 -- entirely relative. Ratios routinely run well past
 * mult + 1.5, so the clamp meant almost every onset reported FULL strength:
 * a harp pluck over a pad and a kick drum both delivered a maximum impulse to
 * the springs, and the event-rate channel (which drives rotation) sat pinned
 * at its ceiling on every kind of music. Rotation measured 0.884 on a quiet
 * cue against 0.909 on a club track -- a ratio of 1.00. Nothing downstream
 * had any way to tell gentle music from loud, which is the whole of "a very
 * chilled song and the sphere was reacting like it was the end of the world".
 *
 * The threshold stays relative, because that is what lets a detector work at
 * any absolute level. The STRENGTH now comes from the flux itself, which
 * since the frame-floor fix is a stable, comparable, volume-invariant
 * quantity: measured 90th percentiles are 0.079/0.092 (high/air) on the
 * gentle cue against 0.297/0.395 on the punchy one, so the same event that
 * used to deliver 1.0 in both now delivers roughly a quarter as much on the
 * gentle one. REF is the flux that reads as a full-strength hit, and it is
 * PER REGION,
 * because the same physical event does not produce the same flux everywhere.
 * A region holds only four of the twenty-four bands and the frame floor is
 * shared, so the low end -- which has the fewest bins and the most competition
 * from its own sustain -- reads much lower than the top: on the punchy
 * reference the 90th percentiles run 0.110 (sub) against 0.395 (air), a
 * factor of 3.6 for what a listener hears as the single hardest hit in the
 * mix. One global reference therefore made every kick a weak event and every
 * cymbal a maximum one. These values are set from that measurement, so a
 * strong hit in ANY region reads as a strong hit.
 */
export const RFLUX_STRENGTH_REF: readonly number[] = [0.15, 0.12, 0.13, 0.20, 0.40, 0.53]
/** Smallest strength a fired onset may report, so an event is never nothing. */
export const RFLUX_STRENGTH_MIN = 0.10
/**
 * Per-region refractory, seconds. Low frequencies cannot physically restate
 * faster than a fast kick pattern; hats can and do run at 16ths, so their
 * gate is much shorter. Index-parallel to REGIONS.
 */
export const RFLUX_REFRACTORY: readonly number[] = [0.080, 0.080, 0.115, 0.105, 0.085, 0.070]

/* ═══ THE CEILING THAT WAS THE PROBLEM ══════════════════════════════════
   A refractory is a MINIMUM GAP, so it is also a MAXIMUM RATE: 0.150 s in
   the sub region meant she could not see more than 6.7 low events a second,
   whatever the music did. Reported as "make it also have better reactions to
   fast paced bass/piano (like, 5 bass beats per second or more, a lot of
   songs do that)" -- and measured, that is exactly where she fell over:
   Rush E's left hand plays 6.7 notes a second and she found 13% of them.

   The gap is now sized to the shortest event the WINDOW can resolve rather
   than to a musical guess. At 70 ms the sub region tops out at 14 events a
   second, which covers sixteenths at 210 BPM.

   Cutting a refractory alone would normally buy the rate at the cost of
   retriggering on every decay tail. It does not here, because of the
   detector added below: a tail is a FALLING envelope, and nothing in the
   low regions is allowed to fire while its own fast envelope is falling. */

// ═══════════════════════════════════════════════════════════════════════════
//  THE ATTACK DETECTOR: WHAT A ROLLING MEDIAN CANNOT SEE
// ═══════════════════════════════════════════════════════════════════════════
//
//  RegionFlux fires when this hop's spectral flux exceeds RFLUX_MULT times
//  the median of the last RFLUX_WINDOW_S of it. That is the right test for an
//  event that stands out FROM a background, and it fails completely when the
//  events ARE the background.
//
//  Measured, on a Rush E transcription (a 16th-note right hand at 200 BPM --
//  13.3 notes a second -- over an eighth-note left hand at 6.7): 20 attacks a
//  second, each about three hops wide, is 71% of a 0.9 s window. The median
//  is no longer the quiet between the notes; it IS a note. Every note then
//  has to be 2.7x another note to count, and none of them is. She found 13%
//  of the left hand on Rush E and 49% on Beethoven Virus.
//
//  A fast/slow ENVELOPE RATIO has no such failure mode. It compares the same
//  region against ITSELF at two time scales, so a train of identical events
//  reads identically on the first and the thousandth: the fast envelope falls
//  between the notes and the slow one does not. It is also volume-invariant
//  for exactly the reason the rest of this file is -- a ratio of two
//  quantities that a gain multiplies equally.
//
//  This is the same shape as the KICK_* path below, which has always worked
//  on the broadband low end, applied per region and per event instead of
//  once for the whole bottom of the spectrum.

/** Attack envelope, rise. Short enough to be on the leading edge of a
 *  hammer or a beater rather than behind it. */
export const ATTACK_FAST_ATK_S = 0.006
/** Attack envelope, fall. Must empty between two events a sixteenth apart at
 *  200 BPM (75 ms) without emptying inside one event. */
export const ATTACK_FAST_REL_S = 0.045
/** The reference the fast envelope is compared against. Long enough to sit
 *  above the gaps in a fast passage and below its peaks. */
export const ATTACK_SLOW_S = 0.150
/**
 * Ratio that reads as an attack, per region. Only the first two are live (see
 * ATTACK_GATE_REGIONS); the rest are kept so the table reads as one thing.
 *
 * The sub bar is LOW -- 1.10, a ten percent step -- and it can afford to be
 * because it is one of four conditions, not the whole test: the flux still
 * has to clear ATTACK_MIN_FLUX_FRAC, the region has to be rising, and the
 * refractory still applies. Swept against ground truth: 1.30 found 59% of
 * Rush E's left hand, 1.22 found 87%, 1.10 found 99%, and the false
 * positives across the eight drum patterns did not move at any of them (43),
 * nor did a folk piece, a gentle one or a club track change by a thousandth.
 * Below 1.10 it starts costing Beethoven Virus, which is the sign that the
 * bar has stopped selecting notes and started selecting noise.
 */
export const ATTACK_MULT: readonly number[] = [1.10, 1.14, 1.42, 1.50, 1.70, 1.80]
/** Regions whose rise is answered by the time-domain path instead of the
 *  window. Sub only: the 150 Hz lowpass covers 40..109 Hz completely and
 *  109..295 Hz only in its bottom third. */
export const ATTACK_TD_REGIONS = 1
/** Ratio that reads as a FULL-strength attack (the top of the strength ramp). */
export const ATTACK_REF: readonly number[] = [2.30, 2.35, 2.50, 2.60, 2.90, 3.00]
/**
 * DECAY TAILS DO NOT FIRE.
 *
 * A long 808 or a struck piano string keeps enough spectral motion in its
 * tail to clear a median test a second time, which is where the 88 extra
 * onsets measured across the eight drum patterns came from. They are all
 * FALLS. Requiring the region's own fast envelope to be at or above its slow
 * one costs a real onset nothing -- the fast envelope leads the flux by a
 * hop at 6 ms -- and removes the whole class.
 *
 * Applied to the low three regions only. Above 800 Hz the material is
 * noise-like, a hat's envelope is not smooth, and the test starts costing
 * real hits.
 */
export const ATTACK_GATE_REGIONS = 2
/**
 * ...and the DETECTOR itself is narrower still: sub and low only.
 *
 * The two tests are separable and want different limits. The rising guard is
 * a pure subtraction -- it can only remove a tail -- so it is safe wherever
 * the envelope is smooth, which is everything below 800 Hz. The attack
 * detector ADDS onsets, and lo-mid (295..800 Hz) is where the struck-tone
 * detector reads its evidence: adding onsets there made a cymbal crash read
 * as a piano note, 0.50 plucks a second against a bar of 0.10. Sub and low
 * are where the ask lives -- a bass line, a kick, a piano's left hand -- and
 * nothing else reads them for identity.
 *
 * So EVERYTHING ABOVE 295 Hz IS UNTOUCHED by this work -- same detector, same
 * refractory, same numbers. Measured, that is not a stylistic preference: the
 * lo-mid refractory shortened with the rest put 11% more churn on a folk
 * piece and took its ratio against a club track from 0.86 to 0.93 against a
 * 0.92 bar. Calm material is supposed to be exactly as calm as it was.
 */
/**
 * How far above its own fast envelope this hop has to be to count as RISING.
 *
 * "Above the slow envelope" is not the same test and is not enough: 70 ms
 * into an 808 the fast envelope is still above the slow one, so a tail
 * retrigger walked straight through it and the extras went from 88 to 228
 * when the refractory was cut. This compares the hop against the envelope
 * that is CHASING it, which can only be true while the signal is going up --
 * a falling signal is by construction below a lagging follower of itself.
 * The 2% margin is there so a flat passage's own ripple is not a rise.
 */
export const ATTACK_RISE_MARGIN = 1.02
/**
 * HOW LONG AFTER AN ONSET A TAIL IS STILL POSSIBLE.
 *
 * The rising test exists to kill decay-tail retriggers, and a decay only
 * exists after something was struck. Applying it unconditionally also moved
 * the FIRST onset after a gap: the earliest hop whose flux qualifies is
 * often one where the region's own level has not risen 2% yet -- the note is
 * 10 ms into an 85 ms window -- so the fire slid onto the flux peak ~40 ms
 * later, where the flux is larger. Measured, that made every onset in the
 * chain arrive later AND harder: gentle music's low-end impulse rose 45% and
 * its surface churn came within 0.93 of a club track's, against a 0.92 bar,
 * for no musical reason at all.
 *
 * Scoped to the window where a tail can actually be, the guard removes the
 * retriggers and touches nothing else. 450 ms covers an 808 with a 300 ms
 * decay and a piano bass string's useful tail.
 */
export const ATTACK_TAIL_S = 0.45
/**
 * ...AND FOR THE SUB REGION THE RISE IS ASKED OF THE SAMPLES, NOT THE WINDOW.
 *
 * The spectral rise test costs latency, and it costs it exactly where it is
 * least affordable. `den` comes out of an 85 ms window, so a note 10 ms old
 * has barely moved it; inside the tail window the first hop whose flux
 * qualifies is often rejected and the fire lands a hop or two later.
 * Measured on six bass hits a second -- the case the owner named -- the
 * terrain's half-rise went from 17 ms after the hit to 27.
 *
 * The 150 Hz lowpass on the raw sample stream that the kick detector already
 * runs has no window at all. Comparing this hop's filtered RMS against the
 * fast envelope's previous value answers "is the low end going up right now"
 * with about 8 ms of filter and envelope delay, which is EARLIER than the
 * flux qualifies -- so the guard stops costing anything and still refuses
 * every decay, because a decay is by definition not going up.
 */
export const ATTACK_TD_MARGIN = 1.04
/**
 * An attack-only detection also has to be a real EVENT, not a swell.
 *
 * The ratio test is relative, so a bowed cello leaning into a note clears it
 * as easily as a hammer does. Requiring a fraction of the flux a
 * full-strength onset would carry keeps the new detector where it is needed
 * -- notes with an edge -- and out of material that has none. Measured on a
 * string quartet: the sub region went from 6 onsets in 16 s to 18 without
 * this, and back to 6 with it, while Rush E kept every one of its notes.
 */
export const ATTACK_MIN_FLUX_FRAC = 0.42

/**
 * Per-region attack / release for the published region envelopes, seconds,
 * index-parallel to REGIONS.
 *
 * THESE RUN IN THE ANALYSER, AT THE HOP RATE, AND THAT IS THE POINT. They
 * used to live on the render side, where the frame rate decides how often
 * they are advanced -- so at 30 fps a renderer sees roughly one analysis hop
 * in three and simply never observes the peak of a transient whose attack is
 * four milliseconds. Measured: mean size differed by 10.7% between 30 fps and
 * 120 fps on identical audio, i.e. the visualiser behaved differently on a
 * slow machine than a fast one. Applied here, at a fixed 93.75 Hz, the
 * release holds each peak long enough that any renderer samples it.
 *
 * Low frequencies are physically slow and want a longer tail; hats are the
 * shortest events in most music and a slow release smears a sixteenth-note
 * pattern into one continuous shimmer.
 */
/**
 * ONSETS FOR A SOURCE THAT HAS NO SPECTRUM, ONLY BANDS.
 *
 * Wallpaper Engine hands over 64 pre-normalised bins and nothing else: there
 * are no raw magnitudes, so there is no spectral flux and RegionFlux cannot
 * run. The next best thing is a rising edge in each region's own articulation
 * envelope, and the threshold is a RATE (envelope units per second) rather
 * than a step, so it means the same thing whatever rate the source ticks at.
 *
 * Calibrated against RegionFlux on the same music, driving the band tracker at
 * Wallpaper Engine's own 30 Hz: sub 2.1 onsets/s against a true 2.8, low
 * 1.9 against 1.6, lo-mid 2.0 against 2.1, air 4.0 against 4.4. Conservative
 * in the top two regions, which is honest -- a 30 Hz source genuinely cannot
 * resolve every hi-hat -- and it still separates material, 2.1/s in the sub
 * region on a club track against 0.9/s on a folk one.
 */
export const BAND_ONSET_RISE = 3.5
/** Rise rate that reads as a full-strength onset. */
export const BAND_ONSET_REF = 12

export const REGION_ATK: readonly number[] = [0.008, 0.008, 0.010, 0.010, 0.006, 0.004]
export const REGION_REL: readonly number[] = [0.085, 0.090, 0.100, 0.105, 0.070, 0.055]

// ---------------------------------------------------------------------------
// THE BEAT, WHICH WAS FIRING ON EVERY EIGHTH NOTE
// ---------------------------------------------------------------------------
//
// Measured 5.23 beats/s on a 128 BPM track whose kick is on every beat --
// 2.13/s. It was firing on the snares and the hats as well, and since the beat
// spring fed seven of the nine visual channels, the whole body convulsed at
// 5 Hz no matter what the music was doing. That is the mechanical cause of
// "reacts completely erratically" and of "it vibes, but it does not mirror".
//
// The cause is precise. A flux onset qualified as a beat if
// `subShare > BEAT_SUB_SHARE`, and subShare is a property of THE WHOLE FRAME,
// not of the onset: while any bassline is sounding, subShare stays high, so
// every hat in the track inherited a kick's credentials. The test below is the
// share of THIS ONSET's own flux that landed in the low regions.

/** Share of an onset's own rise that must be in REG_SUB+REG_LOW to be a beat. */
export const BEAT_LOW_FLUX_SHARE = 0.32
/**
 * Refractory for a beat that came from flux rather than from the kick path,
 * seconds. 0.25 s caps the pulse at 240 BPM in quarter notes, which is above
 * anything a listener reads as the beat and well below the eighths and
 * sixteenths that were leaking through the old 0.12 s.
 */
export const BEAT_FLUX_REFRACTORY_S = 0.25
