// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { AudioLevels } from './ws'
import type { AnalysisFrame } from './analyser'
import { N_BANDS, N_REGIONS, LOUD_PASSAGE_NEUTRAL } from './analyserConstants'
// The AudioWorklet capture processor (SPEC_visualiser 2.2). vite's
// `?worker&url` emits it as a standalone bundled chunk -- the pure analyser
// module and analyserConstants are bundled INTO the worklet file -- and hands
// back its URL for AudioWorklet.addModule(). A hand-written file in public/
// could not import the shared analyser (addModule fetches the file as-is,
// no bundler in the path), which would fork the DSP into a second copy.
// Encore: the worklet is prebuilt (hackathon-visualiser/dist) and served from /public/atri.
const workletUrl = '/atri/audioWorklet.worklet.js'
import { errText } from './format'

/* ═══ HACKATHON COPY: THE INPUTS (the adaptation in this file) ═══
   Atri only ever listens to sound that is already playing on the computer (the desktop app's capture, or a
   screen share). A page on its own needs two more ways in, and all three end in the SAME worklet analyser,
   the same one timeline and the same levels every renderer reads:
     'share'  a tab or the whole screen with its sound (Chrome/Edge show a picker): Atri's own path, unchanged
     'mic'    the microphone: music from speakers in the room (nothing to wait for: the room already heard it)
     'file'   a song from this computer, played here: you hear it and she moves to it
   Set the input with setVizInput() before start(). */
export type VizInput =
  | { kind: 'share' }
  | { kind: 'mic' }
  | { kind: 'file'; url: string; name: string; loop?: boolean; volume?: number }
let _input: VizInput = { kind: 'share' }
let _song: HTMLAudioElement | null = null
let _songGain: GainNode | null = null
export function setVizInput(i: VizInput): void { _input = i }
export function vizInput(): VizInput { return _input }
/** the 'file' input's <audio> while it plays (play/pause/seek it directly), else null */
export function currentSong(): HTMLAudioElement | null { return _song }
/** how loud the 'file' input is heard (0..1); the analysis hears it at full level either way */
export function setSongVolume(v: number): void { if (_songGain) _songGain.gain.value = Math.max(0, Math.min(1, v)) }

// Whether a browser screen-share capture is currently feeding audioRef.
// Module-level because consumers OUTSIDE the owning React tree need it:
// the fullscreen ScreenFx overlay lives at App level while this hook lives
// in Home -- it used to read only the SERVER capture's active flag, so the
// aura/veins saw "no audio" for every screen-share user, always (the
// "effects never trigger" bug).
let _shareActive = false
export const isBrowserAudioActive = () => _shareActive

// SPEC_visualiser Appendix A: the calibrate-then-lock scheme is deleted.
// Its persisted state is removed on upgrade so no stale calibration survives
// into the AGC era. The new analyser keeps no cross-session state at all:
// volume invariance is a property of the dB-domain AGC, not of a stored
// reference, so there is nothing to persist and nothing to recalibrate.
try {
  localStorage.removeItem('atri.viz.mac')          // 1.21.x: "the picker-less way works in this build"
  localStorage.removeItem('dash.viz.shareRef.v2')
  localStorage.removeItem('dash.viz.shareRef.v1')
  localStorage.removeItem('dash.viz.refCap.v1')
} catch {}

/* The three loudness-calibration stubs that lived here are gone with the
   buttons that were their only caller. They were already no-ops -- the
   dB-domain AGC replaced the locked reference, and the reference re-primes
   itself on a section seam and on a record change -- and their own doc
   comments asked to be removed together with that Settings group. Done. */

// Owner decision 5 (BUILD_STATE): the public site no longer offers the
// tab-capture visualiser. The capability exists only where capture is honest
// and picker-free: the desktop app (Electron loopback of everything you
// hear; window.__ATRI_APP__) and Wallpaper Engine (its own audio listener
// API). The Home/Settings redesign conversions gate their visualiser UI on
// this flag; the implementation below stays compiled but unreachable from
// the site UI.
// The desktop shell wants to know when the visualiser is actually running:
// while it is, it holds the display awake and keeps this window off
// Chromium's background-throttling path (see 'atri:viz-active' in
// app/main.js). Silent no-op on the website, where there is no shell.
function tellShell(active: boolean): void {
  try {
    const w = window as unknown as {
      __ATRI_APP__?: { visualiser?: { setActive?: (on: boolean) => void } }
    }
    w.__ATRI_APP__?.visualiser?.setActive?.(active)
  } catch { /* never let a shell hint break capture */ }
}

export function isVisualiserAvailable(): boolean {
  try {
    const w = window as any
    if (w.__ATRI_APP__) return true
    if (typeof w.wallpaperRegisterAudioListener === 'function') return true
    if (new URLSearchParams(window.location.search).get('wallpaper') === '1') return true
    if (false && devSongName()) return true
  } catch {}
  return false
}

/** DEV ONLY (false in every build): the test song the visualiser hears instead of the device, latched by
 *  lib/applab.ts from ?vizsong=<name> (served by vite.config.ts's /__vizlab route), or null. */
export function devSongName(): string | null {
  if (!false) return null
  try { return sessionStorage.getItem('dash.vizsong') } catch { return null }
}
/* HACKATHON: the song you picked, as an <audio> element the worklet hears (like devSong below) and you hear too */
function fileSong(i: Extract<VizInput, { kind: 'file' }>): HTMLAudioElement {
  const el = new Audio()
  el.crossOrigin = 'anonymous'
  el.loop = i.loop ?? true
  el.preload = 'auto'
  el.src = i.url
  _song = el
  return el
}
/* The song as an <audio> element, played into the same worklet a capture feeds (muted, like every capture: the
   graph ends in a gain of 0). window.__vizsong is the element: its currentTime is "now in the song" for the
   probes that time the sphere against the song's known events (scripts/viz). Looped, so a test can run long. */
function devSong(): HTMLAudioElement | null {
  const name = false ? devSongName() : null
  if (!name) return null
  const el = new Audio()
  el.crossOrigin = 'anonymous'
  el.loop = true
  el.preload = 'auto'
  el.src = '/__vizlab/' + name + (/\.\w+$/.test(name) ? '' : '.wav')
  try { const t = Number(sessionStorage.getItem('dash.vizt')) || 0; if (t > 0) el.currentTime = t } catch {}
  ;(window as unknown as { __vizsong?: HTMLAudioElement }).__vizsong = el
  return el
}

// ---------------------------------------------------------------------------
// The latest AnalysisFrame (spec 2.10 contract), shared by every visualiser
// source: the worklet capture below posts into it, and the Wallpaper Engine
// source (wallpaperAudio.ts) publishes its mapped frames through the same
// slot. The P4 sphere conversion reads its 24 bands + transient flags from
// here (smoothing them on the render thread via BandSmoother, spec 2.8);
// the object identity is stable so a render loop can capture it once.
// ---------------------------------------------------------------------------

const _frame: AnalysisFrame = {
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
}

export function getVisualiserFrame(): Readonly<AnalysisFrame> {
  return _frame
}

// Internal: copy a source's frame into the shared slot. Exported only for
// wallpaperAudio.ts (the two sources never run at once: Wallpaper Engine
// mounts on its own ?wallpaper=1 page).
export function publishVisualiserFrame(f: AnalysisFrame): void {
  _frame.bands.set(f.bands)
  _frame.level = f.level
  _frame.gateEnv = f.gateEnv
  _frame.onset = f.onset
  _frame.onsetStrength = f.onsetStrength
  _frame.kick = f.kick
  _frame.contrast.set(f.contrast)
  _frame.levelContrast = f.levelContrast
  _frame.dynamics = f.dynamics
  _frame.voice = f.voice
  _frame.passage = f.passage
  _frame.beatNow = f.beatNow
  _frame.beatStrength = f.beatStrength
  _frame.artic.set(f.artic)
  _frame.regionArtic.set(f.regionArtic)
  _frame.regionBody.set(f.regionBody)
  _frame.regionShare.set(f.regionShare)
  _frame.regionHit.set(f.regionHit)
  _frame.regionCount.set(f.regionCount)
  _frame.regionEnergy.set(f.regionEnergy)
  _frame.regionAccum.set(f.regionAccum)
  _frame.accumTime = f.accumTime
  _frame.subShare = f.subShare
  _frame.lowFluxShare = f.lowFluxShare
  _frame.inputDb = f.inputDb
  _frame.loudnessDb = f.loudnessDb
  _frame.gainDb = f.gainDb
  _frame.frameIndex = f.frameIndex
  _frame.scene = f.scene
}

function resetVisualiserFrame(): void {
  _frame.bands.fill(0)
  _frame.level = 0
  _frame.gateEnv = 0
  _frame.onset = false
  _frame.onsetStrength = 0
  _frame.kick = false
  _frame.contrast.fill(0)
  _frame.levelContrast = 0
  _frame.dynamics = 0
  _frame.voice = 0
  _frame.passage = LOUD_PASSAGE_NEUTRAL
  _frame.tone = 1
  _frame.brightness = 0; _frame.width = 0; _frame.percussive = 0; _frame.pad = 0
  _frame.crash = 0; _frame.crashNow = false; _frame.pluckNow = false
  _frame.pluck = 0; _frame.chordNow = false; _frame.riser = 0
  _frame.dropNow = false; _frame.drop = 0
  _frame.beatNow = false
  _frame.beatStrength = 0
  _frame.gridBeatNow = false
  _frame.gridConf = 0
  _frame.artic.fill(0)
  _frame.regionArtic.fill(0)
  _frame.regionBody.fill(0)
  _frame.regionShare.fill(0)
  _frame.regionHit.fill(0)
  _frame.regionCount.fill(0)
  _frame.regionEnergy.fill(0)
  _frame.regionAccum.fill(0)
  _frame.accumTime = 0
  _frame.subShare = 0
  _frame.lowFluxShare = 0
  _frame.inputDb = -200
  _frame.loudnessDb = -200
  _frame.gainDb = 0
}

// The frame -> AudioLevels transport lives in frameToLevels.ts so that the
// offline harnesses can use THE SHIPPED ONE instead of a copy that drifts.
import { applyFrameToLegacyLevels, frameEventCounts } from './frameToLevels'
export { applyFrameToLegacyLevels }

// Capture THIS device's audio (the machine viewing the dashboard) via the Web
// Audio API and drive the sphere from it -- no server, no VM involvement. Needs
// a SECURE CONTEXT (https or localhost), which is why it only works once the
// dashboard is on the domain. We write the analysed levels straight into the
// same `audioRef` the sphere already reads, so nothing downstream changes,
// and publish the full 24-band AnalysisFrame via getVisualiserFrame() for
// the rebuilt sphere. In the desktop app the same getDisplayMedia call is
// answered instantly by main.js's display-media handler with the system
// loopback (no picker); on the site it opens the share picker (Chromium
// only), and owner decision 5 hides that path from the site UI via
// isVisualiserAvailable().
export function useBrowserAudio(audioRef: MutableRefObject<AudioLevels>) {
  const [active, setActive] = useState(false)
  const ctxRef = useRef<AudioContext | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const nodeRef = useRef<AudioWorkletNode | null>(null)
  /** ends the Mac app's tap (sysAudio) when that, not a MediaStream, is the source */
  const sysStopRef = useRef<(() => void) | null>(null)
  /* GENERATION TOKEN: which start() is allowed to finish.
     start() is async -- it awaits getDisplayMedia, then ctx.resume(), then
     addModule -- and its only guard was `if (streamRef.current) stop()`, at
     the top, before streamRef is set. Two starts overlapping inside that
     window (a double click, or the device-change re-capture racing a manual
     toggle) therefore both ran to completion: the refs kept the second, and
     the FIRST context, worklet and MediaStream were left running with their
     port.onmessage still attached, posting a second analyser's numbers into
     the one shared frame. Unreachable, so stop() could never find them, which
     is why restarting the visualiser did nothing and only restarting the app
     helped. Every await now checks whether it is still the current attempt
     and cleans up after itself if it is not. */
  const gen = useRef(0)

  const stop = useCallback(() => {
    gen.current++                 // anything in flight is now stale
    _shareActive = false
    try {
      if (nodeRef.current) {
        nodeRef.current.port.onmessage = null
        nodeRef.current.disconnect()
      }
    } catch {}
    nodeRef.current = null
    try { streamRef.current?.getTracks().forEach(t => t.stop()) } catch {}
    try { sysStopRef.current?.() } catch {}
    sysStopRef.current = null
    try { ctxRef.current?.close() } catch {}
    streamRef.current = null
    ctxRef.current = null
    tellShell(false)
    resetVisualiserFrame()
    const a = audioRef.current
    a.level = 0; a.bass = 0; a.mid = 0; a.treble = 0; a.beatEnergy = 0; a.voice = 0
    a.beatHit = 0   // beatAccum is monotonic and deliberately NOT reset
    a.subFast = 0; a.subFastAccum = 0; a.bpm = 0
    a.glide = 0; a.fullness = 0; a.punchiness = 0
    a.brightness = 0; a.width = 0; a.percussive = 0; a.pad = 0
    a.crash = 0; a.riser = 0; a.drop = 0; a.pluck = 0
    a.profileShift = 0; a.bassNote = -1; a.bassHold = 0; a.voiceIntensity = 0
    a.punchBass = 0; a.punchMid = 0; a.punchTreble = 0; a.punchLevel = 0; a.dynamics = 0
    setActive(false)
  }, [audioRef])

  const startOnce = useCallback(async (): Promise<{ ok: boolean; error?: string; code?: string }> => {
    stop()                          // idempotent, and it invalidates any in-flight start
    const mine = gen.current
    const stale = () => gen.current !== mine
    // tear down whatever THIS attempt built, in the order that stops sound first
    // IDENTITY-CHECKED. A stale attempt must not clear refs that a newer one
    // has already claimed, so it only releases the objects that are still its
    // own -- and it always closes what it built, whoever holds the refs.
    const abandon = (ctx?: AudioContext | null, stream?: MediaStream | null,
                     node?: AudioWorkletNode | null) => {
      try { if (node) { node.port.onmessage = null; node.disconnect() } } catch {}
      try { stream?.getTracks().forEach(t => t.stop()) } catch {}
      try { ctx?.close() } catch {}
      if (node && nodeRef.current === node) nodeRef.current = null
      if (stream && streamRef.current === stream) streamRef.current = null
      if (ctx && ctxRef.current === ctx) ctxRef.current = null
      return { ok: false as const, error: 'superseded' }
    }
    const want = _input            // HACKATHON: which input this attempt listens to
    if (want.kind === 'mic') {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        return { ok: false, error: 'the microphone needs a secure page (https, or localhost)' }
      }
    } else if (want.kind === 'share') {
    if (!window.isSecureContext || !navigator.mediaDevices?.getDisplayMedia) {
      return { ok: false, error: 'browser audio needs HTTPS + a Chromium browser (Chrome/Edge)' }
    }
    if (/firefox/i.test(navigator.userAgent)) {
      // Firefox getDisplayMedia returns video-only (no system/tab audio capture),
      // so don't bother opening the picker -- it'd always be "no audio".
      return { ok: false, error: "Firefox can't capture system/tab audio. Open this page in Chrome or Edge to share a tab's sound, or play a song file instead." }
    }
    }
    /* THE MAC'S SOUND WITHOUT A SCREEN CAPTURE. Chromium hears a Mac through ScreenCaptureKit: a capture of the
       whole display with the picture thrown away, and while one runs WindowServer redraws the screen for it on
       every frame. Measured on the owner's MacBook Pro (M5 Pro), 25 October: with the visualiser on,
       WindowServer at ~40% of the GPU instead of ~10%, Atri's own drawing changing nothing either way. The app's
       helper (app/native/atri-sysaudio) hears the same mix through a Core Audio tap, which WindowServer never
       sees, and 'atri-feed' (the worklet) plays its raw sound into the same analyser. Anything missing (an older
       app, no helper, no screen permission yet) falls through to the stream below, which says why it fails. */
    let viaSys: { sys: SysAudio; rate: number; off: () => void } | null = null
    // DEV ONLY: a test song instead of the device (devSong); null in every build
    const song = want.kind === 'file' ? fileSong(want) : false ? devSong() : null
    const sys = song || want.kind === 'mic' ? null : sysAudio()
    if (sys) {
      const h = await sys.start().catch(() => null)
      if (stale()) { if (h?.ok) sys.stop(); return { ok: false, error: 'superseded' } }
      if (h?.ok && h.rate) viaSys = { sys, rate: h.rate, off: () => {} }
    }
    // stops the tap this attempt started, unless a newer attempt has taken it over (and a test song: always its own)
    const dropSys = () => {
      if (viaSys && sysStopRef.current === null) { try { viaSys.off(); viaSys.sys.stop() } catch {} }
      if (song) { try { song.pause(); song.removeAttribute('src'); song.load() } catch {} }
    }
    let stream: MediaStream | null = null
    if (!viaSys && !song) {
      try {
        // getDisplayMedia needs a video request; we take audio and drop the video.
        // CRITICAL: disable the browser's voice-call audio processing on the
        // captured stream. autoGainControl is ON by default and, over a minute or
        // two, slowly ramps the gain and compresses the dynamics -- so quiet and
        // loud both end up reading LOUD and the sphere reacts dramatically to
        // everything; noiseSuppression additionally mangles music. We want the RAW
        // tab/system audio. (Unsupported flags are simply ignored by the browser.)
        stream = want.kind === 'mic'
          ? await navigator.mediaDevices.getUserMedia({
              audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false },
            })
          : await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: { autoGainControl: false, echoCancellation: false, noiseSuppression: false },
            })
      } catch (e: any) {
        return e?.name === 'NotAllowedError'
          ? { ok: false, code: 'cancelled', error: want.kind === 'mic' ? 'the microphone was not allowed' : 'share cancelled' }
          : { ok: false, code: 'failed', error: errText(e) }
      }
      if (stream.getAudioTracks().length === 0) {
        stream.getTracks().forEach(t => t.stop())
        const isFirefox = /firefox/i.test(navigator.userAgent)
        return {
          ok: false, code: 'no-audio',
          error: isFirefox
            ? "Firefox can't capture system/tab audio. Open the dashboard in Chrome or Edge, then try again."
            : "that share had no audio. Pick \"Entire Screen\" and TICK \"Share system audio\" (bottom-left of the dialog), or a Tab with \"Share tab audio\" on.",
        }
      }
      if (stale()) return abandon(null, stream, null)
      /* A MAC THAT CANNOT HEAR hands back a track that is already ended (left alone it reads as "listening"
         and hears silence forever), so it is reported as its own failure and start() below says why. It ends
         a moment after it is made, hence the short look. */
      if (macBridge()) {
        const t0 = stream.getAudioTracks()[0]
        if (t0.readyState !== 'ended') await new Promise(r => setTimeout(r, 450))
        if (stale()) return abandon(null, stream, null)
        if (t0.readyState === 'ended') {
          stream.getTracks().forEach(t => t.stop())
          return { ok: false, code: 'dead-track', error: 'macOS did not let the app hear system audio' }
        }
      }
      stream.getVideoTracks().forEach(t => t.stop())  // audio only

      // belt-and-suspenders: some Chromium builds ignore the constraints passed
      // to getDisplayMedia for display-audio, so re-assert them on the live track
      // (a no-op / harmless reject where unsupported). This is what keeps the
      // visualiser steady over a long listen instead of drifting "dramatic".
      const track = stream.getAudioTracks()[0]
      try {
        await track.applyConstraints({
          autoGainControl: false, echoCancellation: false, noiseSuppression: false,
        })
      } catch { /* unsupported on this browser -> raw capture either way */ }
      // tell Chromium this is MUSIC, not a voice call -- keeps its speech
      // processing paths (a subtle "sounds different from the server" source)
      // away from the stream where supported
      try { track.contentHint = 'music' } catch {}
      // truth-check: did the browser actually honour raw capture? If it forced
      // voice processing back on, the feel can never fully match -- say so
      // instead of leaving the user chasing a ghost.
      try {
        const s = track.getSettings() as MediaTrackSettings
        if (s.autoGainControl === true || s.echoCancellation === true || s.noiseSuppression === true) {
          console.warn('[visualiser] browser forced audio processing on the share:', s)
          import('./toast').then(({ toast }) => toast.info(
            'Your browser kept voice processing ON for this share, the visualiser may feel slightly compressed. Sharing a TAB (with tab audio) usually gives raw sound.')).catch(() => {})
        }
      } catch {}
    }

    const Ctx = window.AudioContext || (window as any).webkitAudioContext
    // latencyHint 'interactive' asks for the smallest buffer the device will
    // give. The visualiser is a reaction to a transient, so the delay between
    // a kick landing and the sphere moving is the whole perceived quality --
    // and the default hint optimises for playback smoothness instead, which
    // is the wrong trade for something that never plays anything back.
    // sampleRate is deliberately NOT pinned: the analyser builds its band
    // edges from the real rate, and forcing a resample would add back the
    // latency this is here to remove. (The Mac's tap says its own rate: the
    // context runs at it, so its samples go in untouched.)
    const ctx: AudioContext = new Ctx(viaSys ? { latencyHint: 'interactive', sampleRate: viaSys.rate } : { latencyHint: 'interactive' })
    // keep the context RUNNING for the life of the share -- never suspend it
    // when the window hides, or the smoothers are stale on return (spec 3.4)
    // (a test song may start before anyone clicked the page, when a resume would wait for that click: not awaited)
    if (song) void ctx.resume().catch(() => {})
    else try { await ctx.resume() } catch {}
    if (stale()) { dropSys(); return abandon(ctx, stream, null) }

    // ═══ THE ANALYSIS RUNS OFF THE MAIN THREAD (spec 2.2) ═══
    // An AudioWorkletNode replaces the deprecated ScriptProcessorNode: the
    // processor receives 128-frame quanta on the AUDIO thread, accumulates a
    // ring, and runs the full pure SpectrumAnalyser (N=4096, hop 512, gate +
    // AGC + transient path) in the worklet, posting one small AnalysisFrame
    // message per hop (93.75/s). A long React render or GC pause can no
    // longer delay the callback and drop buffers. Numerical behaviour is a
    // property of the shared analyser module, not of the node type, so the
    // audio.py mirror stays in lockstep by constants.
    /* Closes what THIS attempt built, from locals rather than from the refs.
       Reading the refs meant a failing attempt could tear down a DIFFERENT
       attempt's context -- and, together with the early ref writes this
       replaces, that a slow first attempt could null out the refs of the
       capture that had already superseded it, leaving a live worklet nothing
       could stop. Nothing claims a ref until it has won. */
    const failStart = (error: string, s?: MediaStream | null, c?: AudioContext | null) => {
      try { s?.getTracks().forEach(t => t.stop()) } catch {}
      dropSys()
      try { c?.close() } catch {}
      return { ok: false, error }
    }
    if (!ctx.audioWorklet) {
      return failStart('this browser lacks AudioWorklet support (needs a recent Chrome/Edge)', stream, ctx)
    }
    try {
      await ctx.audioWorklet.addModule(workletUrl)
    } catch (e: any) {
      return failStart('audio worklet failed to load: ' + errText(e), stream, ctx)
    }
    if (stale()) { dropSys(); return abandon(ctx, stream, null) }
    const node = new AudioWorkletNode(ctx, 'atri-spectrum', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],   // silent dummy output; the node posts messages
    })
    const mute = ctx.createGain()
    mute.gain.value = 0
    if (viaSys) {
      // the tap's raw sound, played in where a stream source would sit (audioWorklet.worklet.ts, atri-feed)
      const feed = new AudioWorkletNode(ctx, 'atri-feed', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] })
      viaSys.off = viaSys.sys.onPcm(buf => { try { feed.port.postMessage(buf, [buf.buffer]) } catch {} })
      feed.connect(node)
    } else if (stream) {
      ctx.createMediaStreamSource(stream).connect(node)
    } else if (song) {
      const src = ctx.createMediaElementSource(song)
      src.connect(node)
      // HACKATHON: a song from this computer is also HEARD (Atri itself only listens to sound already playing)
      if (want.kind === 'file') {
        const g = ctx.createGain()
        g.gain.value = Math.max(0, Math.min(1, want.volume ?? 1))
        src.connect(g)
        g.connect(ctx.destination)
        _songGain = g
      }
    }
    node.connect(mute)
    mute.connect(ctx.destination)      // pumps the graph; gain 0 = no echo
    if (song) {
      if (want.kind === 'file') {
        void ctx.resume().catch(() => {})
        ;(song as any).__autoplayBlocked = false
        song.play().catch((e: any) => {
          if (e?.name === 'NotAllowedError') {
            ;(song as any).__autoplayBlocked = true
            try { song.pause() } catch {}
            song.dispatchEvent(new CustomEvent('encore:autoplay-blocked'))
          }
        })
      } else {
        // a page nobody has clicked yet may not start sound: the first click anywhere does it
        const go = () => { void ctx.resume().catch(() => {}); void song.play().catch(() => {}) }
        song.play().catch(() => window.addEventListener('pointerdown', go, { once: true }))
      }
    }

    // beat CONTINUITY across re-shares: the sphere diffs the beat counter,
    // so a fresh pipeline restarting at 0 read as one spurious kick
    const beatBase = audioRef.current.beat || 0
    let beats = 0
    let beatHit = 0                    // latched at fire time; see AudioLevels
    // MONOTONIC ACROSS RE-SHARES, like `beat` itself. Restarting this at zero
    // while the counter continued meant the first beat after every re-capture
    // was measured against a stale, larger total and delivered at half force.
    let beatAcc = audioRef.current.beatAccum || 0
    // ...and the same continuity for the sound-class counters across a
    // re-share: a fresh pipeline restarting at 0 reads as one spurious event
    const crashBase = audioRef.current.crashCount || 0
    const pluckBase = audioRef.current.pluckCount || 0
    const chordBase = audioRef.current.chordCount || 0
    const dropBase = audioRef.current.dropCount || 0
    const sectBase = audioRef.current.sectionCount || 0
    const bnoteBase = audioRef.current.bassNoteCount || 0
    const chordAccBase = audioRef.current.chordAccum || 0
    const dropAccBase = audioRef.current.dropAccum || 0
    const crashAccBase = audioRef.current.crashAccum || 0
    const pluckAccBase = audioRef.current.pluckAccum || 0

    // if the user clicks the browser's "Stop sharing" bar, tear down cleanly.
    // Guarded: an ABANDONED attempt's stream ending must not tear down the
    // capture that superseded it.
    if (stream) stream.getAudioTracks()[0].addEventListener('ended', () => { if (!stale()) stop() })
    // The Mac's helper going away by itself (the sound output changed, so its
    // clock did) is not the user stopping: start again, which makes a new one
    // on the new output (and falls back to the stream if it cannot).
    let offEnd: () => void = () => {}
    if (viaSys) offEnd = viaSys.sys.onEnd(() => { if (!stale()) void start() })

    /* ONE TIMELINE: EVERYTHING WHEN IT IS HEARD. The capture hears the sound as it leaves for the output device,
       and the device plays it later: built-in speakers ~20 ms, Bluetooth headphones ~240 ms (the owner's Crusher
       Evo, measured: outputLatency 0.24 s). 1.26 shifted only the beat pulse by that, and every other reaction still
       fired at capture: her body's bounce trailed her own hits by ~200 ms ("it feels like it has delay now"). Now
       the whole stream of frames is held back by the output's delay, less a small early margin (a picture a little
       ahead of its sound is not seen until ~125 ms, a picture behind it is seen from ~45 ms: ITU-R BT.1359), so
       every reaction, predicted or heard, lands when the sound reaches your ears. What the hold does not cover
       (the margin, or a delay past the cap) is left to the pulse's own lead (AudioLevels.outLatency). */
    // (the margin is the reactive path's own lag: a hit is detected ~15 ms after its sound and her answer to it peaks
    // ~50-80 ms later still, so holding the frames that much less lands the hits on the heard beat; the predicted
    // beat and the dance take back exactly what the hold leaves, AudioLevels.outLatency, and stay on it too)
    // (0.07, not 0.09: the owner on 1.27.1, on Bluetooth, "it sometimes reacts before the sound reaches my ears")
    const SYNC_EARLY_S = 0.07, SYNC_MAX_S = 0.35
    const holdQ: { f: AnalysisFrame; at: number }[] = []
    let holdS = 0
    const syncTo = (lat: number) => {
      if (false) {      // the filming harness: ?vizsync=<seconds> (lib/applab.ts)
        try { const o = sessionStorage.getItem('dash.vizsync'); if (o !== null && Number.isFinite(Number(o))) lat = Number(o) } catch { /* no storage */ }
      }
      // HACKATHON: a microphone hears the room after the speakers played it: there is nothing to wait for
      if (want.kind === 'mic') lat = 0
      // the listener's own correction (Settings: Picture timing), for an output that does not report its real delay
      lat = Math.max(0, lat + Math.max(-0.2, Math.min(0.2, audioRef.current.syncOffset ?? 0)))
      holdS = Math.max(0, Math.min(SYNC_MAX_S, lat - SYNC_EARLY_S))
      audioRef.current.outLatency = Math.max(0, Math.min(0.5, lat - holdS))
    }
    try { syncTo(((ctx as AudioContext & { outputLatency?: number }).outputLatency || 0) + (ctx.baseLatency || 0)) } catch { /* not reported */ }
    const applyFrame = (f: AnalysisFrame) => {
      publishVisualiserFrame(f)
      if (false) (window as unknown as { __vizF?: AnalysisFrame }).__vizF = f   // the probes' view
      // legacy shim writes (see applyFrameToLegacyLevels): targets only --
      // per-band smoothing lives on the RENDER thread (spec 2.8), and at
      // 93.75 analysis frames/s there is no staircase left to hide.
      const a = audioRef.current
      applyFrameToLegacyLevels(f, a)
      // the beat decision is the analyser's (AnalysisFrame.beatNow); this
      // only turns it into the monotonic counter the renderers diff
      if (f.beatNow) { beats++; beatHit = f.beatStrength; beatAcc += f.beatStrength }
      /* MONOTONIC COUNTERS for the new discrete events, exactly like `beat`.
         A renderer slower than the 94 Hz analysis rate must never learn about
         an event by SAMPLING a per-hop boolean -- that drops events at 30 fps
         and double-counts nothing at 144. Diffing a counter is exact at any
         frame rate; the paired accumulator carries the strength. */
      // the analyser owns the counting (see AnalysisFrame); this only adds
      // the offsets that keep them monotonic across a re-share
      // (from the ears when the frame has them: frameEventCounts, shared with the harnesses)
      const c = frameEventCounts(f)
      a.crashCount = crashBase + c.crashCount
      a.crashAccum = crashAccBase + c.crashAccum
      a.pluckCount = pluckBase + c.pluckCount
      a.pluckAccum = pluckAccBase + c.pluckAccum
      a.chordCount = chordBase + c.chordCount
      a.dropCount = dropBase + c.dropCount
      a.sectionCount = sectBase + c.sectionCount
      a.bassNoteCount = bnoteBase + c.bassNoteCount
      a.chordAccum = chordAccBase + c.chordAccum
      a.dropAccum = dropAccBase + c.dropAccum
      a.beat = beatBase + beats
      a.beatEnergy = f.beatStrength
      a.beatHit = beatHit
      a.beatAccum = beatAcc
    }
    // frames arrive every ~10.7 ms; each arrival releases the ones whose time has come (self-clocked: no timer to be
    // throttled), and never more than ~0.7 s is held
    node.port.onmessage = (e: MessageEvent) => {
      const now = performance.now()
      holdQ.push({ f: e.data as AnalysisFrame, at: now })
      const due = now - holdS * 1000
      while (holdQ.length && (holdQ[0].at <= due || holdQ.length > 64)) applyFrame(holdQ.shift()!.f)
    }
    if (stale()) { offEnd(); dropSys(); return abandon(ctx, stream, node) }

    /* THE STALL WATCHDOG. If the audio thread stops delivering frames -- a
       driver reset, a Bluetooth reconnect, a device removal that never fires
       'ended' -- nothing above runs again, audioRef holds its last values,
       and every renderer keeps drawing a FROZEN POSE with audioActive still
       true: a statue until the user toggles the capture by hand. After 1.5 s
       without a frame she is put to rest (the same zeroing stop() does, so
       she decays gracefully and resumes instantly if frames return); after
       8 s the capture is rebuilt through the generation-token path, which
       also re-primes the analyser -- resuming a long-stalled worklet with
       minutes-old AGC state is its own bug. Self-clearing via stale(). */
    let lastFrameAt = performance.now()
    const prevOnMessage = node.port.onmessage as (e: MessageEvent) => void
    node.port.onmessage = (e: MessageEvent) => { lastFrameAt = performance.now(); prevOnMessage(e) }
    /* THE DISPLAY MAY SLEEP IN SILENCE. The app keeps the display awake while the visualiser plays (with no
       keyboard or mouse a long song would blank it), but capture runs whether or not anything is playing: a
       visualiser left on, the desktop pet's included, kept the screen on for good. It now holds the display
       only while there is sound, and a minute after the last of it. */
    let soundAt = performance.now()
    let held = true
    const wd = window.setInterval(() => {
      if (stale()) { clearInterval(wd); return }
      // the output device's own delay (a Bluetooth headset plays the sound ~0.15-0.25 s after it is captured): the
      // frames are held back by it (syncTo, ONE TIMELINE above), refreshed every second: it changes with the output.
      try {
        const lat = ((ctx as AudioContext & { outputLatency?: number }).outputLatency || 0) + (ctx.baseLatency || 0)
        if (Number.isFinite(lat)) syncTo(lat)
      } catch { /* not reported here */ }
      if ((audioRef.current.level || 0) > 0.02) soundAt = performance.now()
      const hear = performance.now() - soundAt < 60_000
      if (hear !== held) { held = hear; tellShell(hear) }
      const idle = performance.now() - lastFrameAt
      if (idle > 8000 && !(want.kind === 'file' && song?.paused)) {
        clearInterval(wd)
        void start()               // stop() inside start() invalidates this attempt
        return
      }
      if (idle > 1500) {
        const a = audioRef.current
        a.level = 0; a.bass = 0; a.mid = 0; a.treble = 0; a.beatEnergy = 0; a.voice = 0
        a.beatHit = 0
        a.punchBass = 0; a.punchMid = 0; a.punchTreble = 0; a.punchLevel = 0; a.dynamics = 0
        if (a.regionArtic) {
          a.regionArtic.fill(0); a.regionBody.fill(0); a.regionHit.fill(0)
        }
      }
    }, 1000)

    // claimed only once this attempt is known to be the current one
    nodeRef.current = node
    streamRef.current = stream
    ctxRef.current = ctx
    if (viaSys) { const v = viaSys; sysStopRef.current = () => { offEnd(); v.off(); v.sys.stop() } }
    else if (song) sysStopRef.current = () => { try { song.pause(); song.removeAttribute('src'); song.load() } catch {} if (_song === song) { _song = null; _songGain = null } }
    _shareActive = true
    tellShell(true)
    setActive(true)
    return { ok: true }
  }, [audioRef, stop])

  /* start(), the Mac's way (1.22.4). The sound comes through ScreenCaptureKit, under the permission macOS lists
     as "Screen & System Audio Recording" (the app switches Chromium's Core Audio tap off: on the owner's Mac it
     only ever gave a dead track; see app/main.js). Never a picker: macOS's own picker gives the picture and not
     the sound. When macOS will not hand over the screen list, Chromium only says "Invalid capture constraints";
     the app's 'why' says what macOS answered, and each answer gets its own plain way out:
       - "granted", but after this run of the app started: macOS applies it from the next launch, so the answer
         is a Restart button;
       - "denied": switched off, or (what the owner's Mac had, 1.22.5) switched ON in System Settings but tied
         by macOS to an OLD build of Atri, from before Atri had a lasting signature. It looks on and refuses
         every newer Atri, so telling the user to "switch it on" was useless. The answer is Fix it: the app
         clears its own entry and macOS asks again (fixMacAccess);
       - nothing decided yet: the setting opens (once per launch) and the user is told what to switch on, then
         to restart Atri.
     The app is signed with the same identity in every version, so a permission given now survives updates.
     Windows never sees any of this. */
  /** `quiet`: a start nobody asked for this moment (the desktop pet bringing its visualiser back at login):
   *  System Settings is never opened from it; the caller says what is needed instead. */
  const start = useCallback(async (opts?: { quiet?: boolean }): Promise<StartResult> => {
    const mac = macBridge()
    if (!mac) return startOnce()
    await mac.usePicker('auto').catch(() => null)     // the no-picker loopback, whatever an older build left armed
    const r = await startOnce()
    // an attempt overtaken by a newer start or a stop says nothing and opens nothing (a quick on-off could open
    // System Settings for a capture nobody wanted any more)
    if (r.ok || r.code === 'cancelled' || r.error === 'superseded') return r
    const mine = gen.current
    const stale = () => gen.current !== mine
    const why = mac.why ? await mac.why().catch(() => null) : null
    if (stale()) return { ok: false, error: 'superseded' }
    const restart = mac.relaunch ? { label: 'Restart Atri', onClick: () => { void mac.relaunch?.() } } : undefined
    if (why?.reason === 'no-screen' && why.screen === 'granted') {
      return { ok: false, action: restart,
               error: 'macOS has given Atri permission, but Atri was already open when it did, and macOS only applies it after a restart. Restart Atri once and the visualiser will hear your Mac.' }
    }
    if (why?.reason === 'no-screen' && why.screen === 'denied' && mac.fixAccess) {
      return { ok: false, action: { label: 'Fix it', onClick: () => { void fixMacAccess(mac) } },
               error: 'macOS is refusing to let Atri hear your Mac. If Atri already looks switched on in System Settings, that switch belongs to an older copy of Atri: macOS tied it to that exact build. Press Fix it: Atri clears its own old switch and macOS asks you again. Turn Atri on, then choose Quit & Reopen. Updates keep it after that.' }
    }
    if (why?.reason === 'no-screen' || r.code === 'dead-track' || r.code === 'no-audio') {
      if (!opts?.quiet && !_macSettingsShown && mac.openSettings) {
        _macSettingsShown = true
        void mac.openSettings().catch(() => null)
      }
      return { ok: false, action: restart,
               error: 'macOS has not let Atri hear your Mac yet. In System Settings (it just opened: Privacy & Security, Screen & System Audio Recording), switch Atri on in the list at the top, then restart Atri. You only do this once.' }
    }
    return { ok: false, action: restart,
             error: 'The Mac would not share its sound (' + (r.error || 'no reason given') + '). Click the visualiser again, or restart Atri if it keeps happening.' }
  }, [startOnce])

  useEffect(() => () => stop(), [stop])

  return { active, start, stop }
}

let _macSettingsShown = false
export type StartResult = { ok: boolean; error?: string; code?: string; action?: { label: string; onClick: () => void } }
/** the Mac app's own ears (app/preload.js `sysaudio`, app/native/atri-sysaudio): a Core Audio tap's raw sound */
type SysAudio = {
  start: () => Promise<{ ok: boolean; mode?: string; rate?: number; error?: string } | null>
  stop: () => void
  /** raw stereo PCM, interleaved, at start()'s rate; returns the remover */
  onPcm: (cb: (buf: Float32Array) => void) => () => void
  /** the helper went away (it ended, crashed, or the app stopped it) */
  onEnd: (cb: () => void) => () => void
}
function sysAudio(): SysAudio | null {
  try {
    const s = (window as unknown as { __ATRI_APP__?: { platform?: string; sysaudio?: Partial<SysAudio> } }).__ATRI_APP__
    const a = s?.platform === 'mac' ? s.sysaudio : null
    if (!a || typeof a.start !== 'function' || typeof a.stop !== 'function' || typeof a.onPcm !== 'function' || typeof a.onEnd !== 'function') return null
    return a as SysAudio
  } catch { return null }
}
type MacWhy = { reason: string; screen: string; error?: string } | null
type MacAudio = {
  usePicker: (want: 'once' | 'stay' | 'auto') => Promise<unknown>
  openSettings?: () => Promise<boolean>
  why?: () => Promise<MacWhy>
  relaunch?: () => Promise<boolean>
  fixAccess?: () => Promise<{ ok: boolean; said?: string; screen?: string }>
  version?: string
}
/** "Fix it": the app clears Atri's own screen-recording entry ('atri:viz-fix' in app/main.js), which makes macOS
    ask again and opens the setting. Clearing needs nothing from the user; allowing is theirs. */
async function fixMacAccess(mac: MacAudio): Promise<void> {
  const { toast } = await import('./toast')
  const r = await mac.fixAccess?.().catch(() => null)
  if (r?.ok) {
    toast.info('The old switch is gone. In System Settings (it just opened), turn Atri on, then choose Quit & Reopen. That is the last time: updates keep it.', { duration: 30000 })
  } else {
    toast.error('Atri could not clear the old switch by itself. In System Settings (it just opened), click Atri in the list, press the − button under it, then press the visualiser again and allow it.', { duration: 30000 })
  }
}
/** the desktop app's audio bridge, on a Mac only */
function macBridge(): MacAudio | null {
  try {
    const w = window as unknown as { __ATRI_APP__?: { platform?: string; version?: string; audio?: Partial<MacAudio> } }
    const a = w.__ATRI_APP__
    if (a?.platform !== 'mac' || typeof a.audio?.usePicker !== 'function') return null
    const fn = <K extends keyof MacAudio>(k: K) => (typeof a.audio?.[k] === 'function' ? a.audio[k] as MacAudio[K] : undefined)
    return { usePicker: a.audio.usePicker as MacAudio['usePicker'], openSettings: fn('openSettings'), why: fn('why'),
             relaunch: fn('relaunch'), fixAccess: fn('fixAccess'), version: a.version || '' }
  } catch { return null }
}
