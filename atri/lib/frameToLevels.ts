// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE ONE PLACE AN AnalysisFrame BECOMES AudioLevels.
 *
 * Extracted out of browserAudio.ts so that it can be imported by something
 * that is not a browser. It lived beside the capture hook, which imports
 * React and a Vite `?worker&url` specifier, so the offline harnesses could
 * not reach it and hand-copied it instead -- and the hand copy drifted:
 * it was still assigning `f.grit`, `f.space` and `f.register`, three fields
 * that had been renamed or deleted, while never assigning several that had
 * been added. Every measurement taken through it was therefore taken through
 * a DIFFERENT transport than the one that ships, which is the most expensive
 * kind of test to have: one that agrees with you.
 *
 * Pure, no imports beyond types. Add a field here and the app, the wallpaper
 * source and every harness get it at the same time.
 */
import type { AudioLevels } from './ws'
import type { AnalysisFrame } from './analyser'
import { EA } from './earsLayout'
import { BASSN_LO_HZ } from './analyserConstants'

// ---------------------------------------------------------------------------
// Legacy AudioLevels shim. The sphere and ScreenFx still read
// {bass, mid, treble, voice, level} until their P4 conversion consumes the
// 24-band frame directly; these groups are index ranges over the 24
// geometric bands (edges 40 Hz .. 16 kHz, spec 2.4), chosen to match the
// legacy BAND_HZ roles:
//   bass   bands 0..4    ( 40..139 Hz;   legacy  30..140)
//   mid    bands 5..15   (139..1693 Hz;  legacy 140..1800)
//   treble bands 16..21  (1693..7571 Hz; legacy 1800..8000)
//   voice  bands 4..17   (109..3580 Hz;  legacy vocal 110..3400)
// Values are already display-window mapped [0,1], so a group mean keeps the
// same scale the consumers expect. Delete this shim with the P4 conversion.
// ---------------------------------------------------------------------------

function bandMean(bands: Float32Array, lo: number, hi: number): number {
  let s = 0
  for (let b = lo; b < hi; b++) s += bands[b]
  return s / (hi - lo)
}

export function applyFrameToLegacyLevels(f: AnalysisFrame, a: AudioLevels): void {
  a.bass = bandMean(f.bands, 0, 5)
  a.mid = bandMean(f.bands, 5, 16)
  a.treble = bandMean(f.bands, 16, 22)
  // `voice` is the analyser's SPEECH LIKELIHOOD, not a band mean. It used to
  // be mean(bands 4..18) -- plain mid energy -- while every consumer treated
  // it as "someone is talking" and suppressed bass and beats with it. That
  // read mid-heavy music as speech and did not read speech as speech.
  a.voice = f.voice
  // relative loudness inside this record -- what tells a breakdown from a drop
  a.passage = f.passage
  // tonal structure -- what tells sustained bass from a noise bed
  a.tone = typeof f.tone === 'number' ? f.tone : 1
  // audibility -- what lets the drive stop WITH the music instead of coasting
  a.gateEnv = f.gateEnv
  // the tempo grid -- the predictive beat clock the pulse prefers when locked
  a.gridBeat = f.gridBeat
  a.gridAccum = f.gridAccum
  a.gridConf = f.gridConf
  // the LOW-LATENCY bass path -- the mountains' leading edge
  a.subFast = f.subFast
  a.subFastAccum = f.subFastAccum
  a.glide = f.glide
  a.fullness = f.fullness
  a.punchiness = f.punchiness
  a.bpm = f.bpm
  // ---- the sound classes: WHAT is playing ------------------------------
  a.brightness = f.brightness
  a.width = f.width
  a.percussive = f.percussive
  a.pad = f.pad
  a.crash = f.crash
  a.riser = f.riser
  a.drop = f.drop
  a.profileShift = f.profileShift
  a.bassNote = f.bassNote
  a.bassHold = f.bassHold
  a.voiceIntensity = f.voiceIntensity
  a.pluck = f.pluck
  a.level = f.level
  // dynamics channel: deviation above each band's own baseline. This is what
  // the renderers move on; the absolutes above are nearly DC after the AGC.
  a.punchBass = bandMean(f.contrast, 0, 5)
  a.punchMid = bandMean(f.contrast, 5, 16)
  a.punchTreble = bandMean(f.contrast, 16, 22)
  a.punchLevel = f.levelContrast
  a.dynamics = f.dynamics
  // The six regions travel by reference: these arrays live in the shared
  // frame and are overwritten in place every hop, so the renderers read the
  // current values with no per-frame allocation and no copy.
  a.regionArtic = f.regionArtic
  a.regionBody = f.regionBody
  a.regionShare = f.regionShare
  a.regionHit = f.regionHit
  a.regionCount = f.regionCount
  a.regionEnergy = f.regionEnergy
  a.regionAccum = f.regionAccum
  a.accumTime = f.accumTime
  // the show's own drum hits and beat clock (sceneOnsets.ts), when the source has them
  a.scene = f.scene
  // THE EARS, when the source has them (the worklet capture): they replace the analyser's guesses where they are
  // better measured (docs/research/visualiser.md section 3: drops 0 of 3 -> 3 of 3, the grid beat 0-33% -> on time)
  const e = f.ears
  a.ears = e
  if (e) {
    a.riser = e[EA.build]
    a.glide = Math.max(-1, Math.min(1, e[EA.glide] / 12))
    a.gridBeat = e[EA.beatN]
    a.gridAccum = e[EA.beatS]
    a.gridConf = e[EA.conf]
    if (e[EA.bpm] > 0) a.bpm = e[EA.bpm]
    // the drive's bass note is semitones above BASSN_LO_HZ; the ears' is a MIDI number
    a.bassNote = e[EA.bassNote] > 0 ? Math.max(0, Math.round(e[EA.bassNote] - (69 + 12 * Math.log2(BASSN_LO_HZ / 440)))) : -1
  }
}

/** The discrete events as monotonic counters (diff them): from the ears when the frame has them, else the
 *  analyser's. ONE helper, used by the capture and by every harness, so they cannot drift apart. */
export function frameEventCounts(f: AnalysisFrame) {
  const e = f.ears
  if (e) return {
    crashCount: e[EA.crashN], crashAccum: e[EA.crashS], pluckCount: e[EA.noteN], pluckAccum: e[EA.noteS],
    chordCount: e[EA.chordN], dropCount: e[EA.dropN], sectionCount: e[EA.sectionN], bassNoteCount: e[EA.bassN],
    chordAccum: e[EA.chordN] * 0.6, dropAccum: e[EA.dropS],
  }
  return {
    crashCount: f.crashCount, crashAccum: f.crashAccum, pluckCount: f.pluckCount, pluckAccum: f.pluckAccum,
    chordCount: f.chordCount, dropCount: f.dropCount, sectionCount: f.sectionCount, bassNoteCount: f.bassNoteCount,
    chordAccum: f.chordAccum, dropAccum: f.dropAccum,
  }
}
