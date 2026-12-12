// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/*
 * HACKATHON STAND-IN for Atri's lib/ws.ts (her live connection to the server).
 * The visualiser only ever imports one TYPE from it: AudioLevels, the levels the
 * capture writes and every renderer reads. That interface is copied here
 * verbatim; the rest of ws.ts (the websocket, her state, chat) is not part of
 * the visualiser. (sync-from-atri.mjs: an adapted file, never overwritten.)
 */

export interface AudioLevels {
  level: number; bass: number; mid: number; treble: number
  beat: number; beatEnergy: number; voice: number
  /** Strength of the MOST RECENT beat, LATCHED when it fired -- not the
   *  decaying envelope. `beatEnergy` decays with BEAT_ENV_TAU, so a renderer
   *  reading it when it notices the counter has moved gets a value however
   *  stale its own frame happens to be: at 10 fps that is on average 50 ms of
   *  decay, which measured as a 9.2% weaker pulse than the same music on a
   *  machine drawing at 144. Optional: the server wire format has no such
   *  field and falls back to beatEnergy. */
  beatHit?: number
  /** MONOTONIC sum of every beat's strength -- the companion to `beat`, the
   *  way regionEnergy is the companion to regionCount. `beatHit` describes the
   *  most recent beat only, so when two land between one render frame and the
   *  next they both get the later one's strength; diffing this instead
   *  delivers exactly the impulse the music had, at any frame rate. */
  beatAccum?: number
  /** Relative loudness inside the current record, [0,1]; see AnalysisFrame.
   *  Optional: absent on the server wire format, which is then treated as
   *  "always at the record's own level" and behaves exactly as before. */
  passage?: number
  /** THE TEMPO GRID: monotonic count of predictive, tempo-locked beats, its
   *  strength accumulator, and the lock confidence [0,1]. When confidence is
   *  high the drive pulses on the grid instead of on raw onsets -- steady
   *  like a listener's nod. All optional: sources without a grid keep the
   *  raw path. See TempoGrid in analyser.ts. */
  gridBeat?: number
  gridAccum?: number
  gridConf?: number
  /** THE SOUND CLASSES -- what is playing, not just where the energy is.
   *  See the sound-class block in analyserConstants. Continuous channels;
   *  all optional, all defaulting to 0 = "this source cannot measure it". */
  /** Fast time-domain bass envelope [0,1]; see AnalysisFrame.subFast. */
  subFast?: number
  /** Time integral of subFast; see AnalysisFrame.subFastAccum. */
  subFastAccum?: number
  /** How it is PLAYED and where; see AnalysisFrame. All optional. */
  glide?: number
  fullness?: number
  punchiness?: number
  /** Locked tempo in BPM, 0 when unlocked. */
  bpm?: number
  brightness?: number
  width?: number
  percussive?: number
  pad?: number
  crash?: number
  riser?: number
  drop?: number
  pluck?: number
  /** ...and the discrete ones as MONOTONIC COUNTERS (+ strength sums), so a
   *  renderer at any frame rate recovers exactly the events that happened.
   *  Same contract as `beat`/`beatAccum`. */
  crashCount?: number
  crashAccum?: number
  pluckCount?: number
  pluckAccum?: number
  chordCount?: number
  dropCount?: number
  /** How far the arrangement has walked from this record's own balance,
   *  [0,1]; see AnalysisFrame.profileShift. */
  profileShift?: number
  /** Monotonic count of SECTION SEAMS -- diff it, never sample a boolean. */
  sectionCount?: number
  /** Which bass note is playing (semitone index), -1 for none. */
  bassNote?: number
  /** Monotonic count of bass-note changes. */
  bassNoteCount?: number
  /** How long the current note has been held, [0,1]. */
  bassHold?: number
  /** How hard the voice is being used, [0,1] -- not how loud it is. */
  voiceIntensity?: number
  /** Monotonic sum of chord-change strengths; diff it. */
  chordAccum?: number
  /** Monotonic sum of drop strengths; diff it. */
  dropAccum?: number
  /** Gate envelope [0,1]: how AUDIBLE the mix is right now. 1 while sound
   *  plays, falling to exactly 0 within half a second of true silence. The
   *  drive uses it to drain its slow integrators fast on a hard stop --
   *  measured, she kept rotating for 3-4 s after the music ended without it.
   *  Optional: absent, the drive derives a coarse stand-in from `level`. */
  gateEnv?: number
  /** Tonal structure [0,1]; see AnalysisFrame.tone. Optional: sources that
   *  cannot measure it (the server wire, Wallpaper Engine's pre-normalised
   *  bands) omit it and are treated as fully tonal -- exactly the old
   *  behaviour. */
  tone?: number
  punchBass: number; punchMid: number; punchTreble: number; punchLevel: number
  dynamics: number
  regionArtic?: Float32Array; regionBody?: Float32Array; regionHit?: Float32Array
  /** Each region's share of the frame's power; see AnalysisFrame.regionShare. */
  regionShare?: Float64Array
  regionCount?: Float32Array; regionEnergy?: Float64Array
  regionAccum?: Float64Array; accumTime?: number
  /** The show's drum hits and beat clock, packed (layout SC in sceneOnsets.ts). */
  scene?: Float64Array
  /** the ears (ears.ts EA layout), by reference from the newest frame; see AnalysisFrame.ears */
  ears?: Float64Array
  /** the output device's latency (s): AudioContext.outputLatency + baseLatency when the browser reports it */
  outLatency?: number
  /** the listener's picture-timing correction, seconds (+ = later; Settings: Picture timing), see lib/browserAudio.ts */
  syncOffset?: number
}
