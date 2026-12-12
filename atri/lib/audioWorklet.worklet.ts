// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// AudioWorklet capture processor for the sphere visualiser.
// SPEC: docs/redesign/SPEC_visualiser.md section 2.2 -- the analysis runs OFF
// the main thread, so a long React render or a GC pause can no longer delay
// the callback and drop buffers (the ScriptProcessorNode failure mode).
//
// WHY THIS FILE LIVES IN src/ AND NOT public/: it is imported by
// browserAudio.ts with vite's `?worker&url`, which emits it as a standalone
// bundled chunk whose URL feeds AudioWorklet.addModule(). That bundling is
// the point: the FULL pure SpectrumAnalyser runs in here (spec 2.10 purity --
// no DOM, no AudioContext, no localStorage, dt passed in -- is exactly what
// makes it loadable into an AudioWorkletGlobalScope), and a hand-maintained
// file in public/ could not import it, forking the DSP into a second copy.
// This way analyser.ts + analyserConstants.ts stay the single source of
// truth for the main thread, this worklet, the tests and the audio.py mirror.
//
// Data flow (spec 2.2): the processor receives 128-frame render quanta on
// the audio thread, accumulates them into a mono ring buffer, and runs ONE
// analysis frame per hop (512 samples, 93.75 frames/s at 48 kHz) over the
// latest N = 4096 window. Results are posted to the main thread as a small
// preallocated message (structured clone makes the copy; ~14 kB/s, so
// transferables / SharedArrayBuffer are not justified).
//
// Downmix (spec 2.1): mono[i] = (L + R) * 0.5 for the spectrum; the GATE
// level is the per-channel maximum RMS over the hop, so hard-panned or
// phase-inverted material that cancels in the mid channel still opens the
// gate.

import { SpectrumAnalyser, HopFft, type AnalysisFrame } from './analyser'
import { Ears, EA, EAR_LEN } from './ears'
import { fftSizeFor, hopSizeFor, N_BANDS, N_REGIONS, LOUD_PASSAGE_NEUTRAL } from './analyserConstants'

// AudioWorkletGlobalScope globals (not in lib.dom; declared minimally here).
declare const sampleRate: number
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
}

class AtriSpectrumProcessor extends AudioWorkletProcessor {
  // SIZED FROM THE DEVICE RATE, not from a constant: see WINDOW_MIN_S. At
  // 96 kHz a fixed 4096-sample window is 42.7 ms long and cannot resolve the
  // sub bands at all.
  private readonly N = fftSizeFor(sampleRate)
  private readonly H = hopSizeFor(sampleRate)
  private readonly analyser = new SpectrumAnalyser(sampleRate, this.N)
  private readonly fft = new HopFft(this.N)
  private readonly dt = this.H / sampleRate
  // the Theater's and the scenes' own ears (drum hits, the beat): beside the
  // sphere's analysis, reading the same samples, changing none of it
  // THE EARS (ears.ts): drums by class, the predicted beat, builds/drops, the voice, notes, chords. They replace
  // sceneOnsets.ts (the Theater's old ears): the Theater's packed layout is filled from them below.
  private readonly ears = new Ears(sampleRate)

  // mono ring holding the last N samples; ringPos points at the OLDEST
  private readonly ring = new Float32Array(this.N)
  private ringPos = 0
  // the window assembled oldest -> newest for each hop's FFT
  private readonly windowBuf = new Float32Array(this.N)
  // the NEW samples of the current hop, fed once to the 150 Hz kick path
  private readonly hopBuf = new Float32Array(this.H)
  private hopFill = 0
  // per-channel energy accumulators over the hop (gate RMS, spec 2.1)
  private sumS = 0            // side energy, for stereo width
  private sumM = 0            // mid energy, ditto
  private sumL = 0
  private sumR = 0

  // outgoing message, preallocated and reused; postMessage clones it
  private readonly out: AnalysisFrame = {
    bands: new Float32Array(N_BANDS),
    level: 0,
    gateEnv: 0,
    onset: false,
    onsetStrength: 0,
    kick: false,
    contrast: new Float32Array(N_BANDS),
    levelContrast: 0,
    dynamics: 0,
    voice: 0,
    passage: LOUD_PASSAGE_NEUTRAL,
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
    chroma: new Float32Array(12),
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
    artic: new Float32Array(N_BANDS),
    regionArtic: new Float32Array(N_REGIONS),
    regionBody: new Float32Array(N_REGIONS),
    regionShare: new Float64Array(N_REGIONS),
    regionHit: new Float32Array(N_REGIONS),
    regionCount: new Float32Array(N_REGIONS),
    regionEnergy: new Float64Array(N_REGIONS),
    regionAccum: new Float64Array(N_REGIONS),
    accumTime: 0,
    subShare: 0,
    lowFluxShare: 0,
    inputDb: -200,
    loudnessDb: -200,
    gainDb: 0,
    frameIndex: 0,
    scene: new Float64Array(16),
    ears: new Float64Array(EAR_LEN),
  }

  process(
    inputs: Float32Array[][],
    _outputs: Float32Array[][],
    _params: Record<string, Float32Array>,
  ): boolean {
    const input = inputs[0]
    // keep the processor alive through momentary channel dropouts (source
    // teardown, device switch); the main thread owns the lifecycle
    if (!input || input.length === 0) return true
    const c0 = input[0]
    const c1 = input.length > 1 ? input[1] : null
    const n = c0.length
    for (let i = 0; i < n; i++) {
      const l = c0[i]
      const r = c1 ? c1[i] : l
      let m = (l + r) * 0.5
      /* GLITCHED DRIVERS EMIT NaN AND INFINITY, and one such sample fed to
         an exponential integrator is permanent: measured, 64 NaN samples --
         1.3 ms of a bad buffer from a flaky Bluetooth codec or virtual
         device -- poisoned the AGC, the articulation followers and every
         envelope downstream FOREVER; she froze until the app was restarted.
         `m === m` is false only for NaN; the range check kills Infinity.
         Cost: two compares per sample. */
      if (!(m === m) || m > 1e6 || m < -1e6) m = 0
      this.ring[this.ringPos] = m
      this.ringPos = (this.ringPos + 1) % this.N
      this.hopBuf[this.hopFill++] = m
      this.sumL += l * l
      this.sumR += r * r
      // STEREO WIDTH at the source: the mid/side split only exists here, and
      // it is the one dimension of a mix that no spectrum downstream can see
      // (a wide pad and a mono pad have identical spectra).
      const sd = (l - r) * 0.5
      this.sumS += (sd === sd ? sd * sd : 0)
      this.sumM += m * m
      if (this.hopFill === this.H) this.emitHop()
    }
    return true
  }

  private emitHop(): void {
    // unroll the ring into windowBuf, oldest sample first
    const start = this.ringPos
    this.windowBuf.set(this.ring.subarray(start), 0)
    this.windowBuf.set(this.ring.subarray(0, start), this.N - start)

    const mag = this.fft.magnitudes(this.windowBuf)
    const rms = Math.max(Math.sqrt(this.sumL / this.H), Math.sqrt(this.sumR / this.H))
    const sRms = Math.sqrt(this.sumS / this.H)
    const mRms = Math.sqrt(this.sumM / this.H)
    const widthRaw = sRms / (sRms + mRms + 1e-12)
    const f = this.analyser.process(mag, rms, this.dt, this.hopBuf, widthRaw)

    const o = this.out
    o.bands.set(f.bands)
    o.level = f.level
    o.gateEnv = f.gateEnv
    o.onset = f.onset
    o.onsetStrength = f.onsetStrength
    o.kick = f.kick
    o.contrast.set(f.contrast)
    o.levelContrast = f.levelContrast
    o.dynamics = f.dynamics
    o.voice = f.voice
    o.passage = f.passage
    o.tone = f.tone
    o.gridBeatNow = f.gridBeatNow
    o.gridBeat = f.gridBeat
    o.gridAccum = f.gridAccum
    o.gridConf = f.gridConf
    o.gridBpm = f.gridBpm
    o.subFast = f.subFast
    o.subFastAccum = f.subFastAccum
    o.glide = f.glide
    o.fullness = f.fullness
    o.punchiness = f.punchiness
    o.bpm = f.bpm
    o.brightness = f.brightness
    o.width = f.width
    o.percussive = f.percussive
    o.pad = f.pad
    o.crash = f.crash
    o.crashNow = f.crashNow
    o.pluckNow = f.pluckNow
    o.pluck = f.pluck
    o.chordNow = f.chordNow
    o.riser = f.riser
    o.dropNow = f.dropNow
    o.drop = f.drop
    o.crashCount = f.crashCount
    o.crashAccum = f.crashAccum
    o.pluckCount = f.pluckCount
    o.pluckAccum = f.pluckAccum
    o.chordCount = f.chordCount
    o.dropCount = f.dropCount
    o.beatNow = f.beatNow
    o.beatStrength = f.beatStrength
    // the six-region channels: this is what lets a kick and a hat cause
    // different things downstream instead of the same thing at two strengths
    o.artic.set(f.artic)
    o.regionArtic.set(f.regionArtic)
    o.regionBody.set(f.regionBody)
    o.regionShare.set(f.regionShare)
    o.regionHit.set(f.regionHit)
    o.regionCount.set(f.regionCount)
    o.regionEnergy.set(f.regionEnergy)
    o.regionAccum.set(f.regionAccum)
    o.accumTime = f.accumTime
    o.subShare = f.subShare
    o.lowFluxShare = f.lowFluxShare
    o.inputDb = f.inputDb
    o.loudnessDb = f.loudnessDb
    o.gainDb = f.gainDb
    o.frameIndex = f.frameIndex
    // the ears read the same samples (and the long window for pitch), and change nothing the analyser outputs
    this.ears.step(this.hopBuf, f.gateEnv > 0.5, mag)
    const e = this.ears.out
    o.ears!.set(e)
    // the Theater's packed layout (sceneOnsets.ts SC), from the ears
    const sc = o.scene!
    sc[0] = e[EA.kickN]; sc[1] = e[EA.snareN]; sc[2] = e[EA.hatN]; sc[3] = e[EA.beatN]
    sc[4] = e[EA.phase]; sc[5] = e[EA.bpm]; sc[6] = e[EA.conf]
    sc[7] = e[EA.kickLast]; sc[8] = e[EA.snareLast]; sc[9] = e[EA.hatLast]; sc[10] = e[EA.time]
    sc[11] = e[EA.kickN] + e[EA.snareN] + e[EA.hatN]; sc[12] = e[EA.barPos] === 0 ? 1 : 0
    sc[13] = e[EA.low]; sc[14] = e[EA.air]; sc[15] = e[EA.noise]
    this.port.postMessage(o)

    this.hopFill = 0
    this.sumL = 0
    this.sumR = 0
  }
}

registerProcessor('atri-spectrum', AtriSpectrumProcessor)

/* THE MAC APP'S SOUND, PLAYED IN. On a Mac the app hears the system through a Core Audio tap (app/native/
   atri-sysaudio: no screen capture, which is what kept WindowServer at 40% while the visualiser ran), and the
   sound arrives as raw stereo PCM rather than as a MediaStream. This node plays it into the analyser exactly
   where a MediaStreamSource sits, so the analysis above is untouched. Chunks arrive every ~10 ms and can bunch
   up: at most 40 ms waits here (older samples are dropped), so the sphere never runs behind the music. */
class AtriFeedProcessor extends AudioWorkletProcessor {
  private readonly cap = 32768                         // frames (~0.7 s at 48 kHz)
  private readonly ring = new Float32Array(this.cap * 2)
  private w = 0
  private r = 0
  private n = 0
  private readonly maxLag = Math.round(sampleRate * 0.04)

  constructor() {
    super()
    this.port.onmessage = (e: MessageEvent) => {
      const d = e.data
      if (!(d instanceof Float32Array)) return
      const frames = d.length >> 1
      for (let i = 0; i < frames; i++) {
        this.ring[this.w * 2] = d[i * 2]
        this.ring[this.w * 2 + 1] = d[i * 2 + 1]
        this.w = (this.w + 1) % this.cap
        if (this.n < this.cap) this.n++
        else this.r = (this.r + 1) % this.cap
      }
      if (this.n > this.maxLag + 128) {
        const drop = this.n - this.maxLag
        this.r = (this.r + drop) % this.cap
        this.n -= drop
      }
    }
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const o = outputs[0]
    if (!o || o.length === 0) return true
    const L = o[0]
    const R = o.length > 1 ? o[1] : null
    for (let i = 0; i < L.length; i++) {
      if (this.n > 0) {
        L[i] = this.ring[this.r * 2]
        if (R) R[i] = this.ring[this.r * 2 + 1]
        this.r = (this.r + 1) % this.cap
        this.n--
      } else {
        L[i] = 0
        if (R) R[i] = 0
      }
    }
    return true
  }
}

registerProcessor('atri-feed', AtriFeedProcessor)
