// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE MUSIC, FOR SCENES: what the sphere hears, in a shape a background, a
 * show or a shader can use.
 *
 * The old background drive was two numbers (a beat pulse and a level), so all
 * a background could ever do with a song was throb and speed up: rain fell
 * faster, stars swelled together, and none of it was about the MUSIC. The
 * sphere reads a dozen things -- the kick, the snare, the hats, the voice, a
 * struck note, a cymbal washing, a pad holding, a build, a drop, the bass
 * note, the harmony, the tempo -- and so does this.
 *
 * Two kinds of value:
 *   envelopes   0..1, smooth: how much of that sound there is right now
 *   counters    monotonic: +1 on every hit of that sound. A renderer diffs
 *               them (never misses or doubles a hit at any frame rate), and
 *               a shader hashes them to pick WHICH star glints this time.
 * plus the beat clock (`phase` 0..1 inside the beat) so motion can lock to
 * the tempo instead of to the loudness.
 */
import { EA } from '../lib/earsLayout'
import { useEffect, useRef } from 'react'
import { FrameLoop } from '../lib/frameLoop'
import type { AudioLevels } from '../lib/ws'
import { VisualDrive, BEAT_SCREEN_LEAD_S, type DriveOut } from '../lib/audioDrive'

export interface Music {
  /** is anything playing (0..1, eases) */
  on: number
  level: number; energy: number
  /** the KICK (sub transient), the SNARE (lo-mid transient), the HATS (air transient) */
  kick: number; snare: number; hats: number
  /** the bass body, and the bass NOTE: 0..1 around the circle of semitones (-1: none) */
  bass: number; note: number
  /** someone singing, and how hard */
  voice: number; voiceHard: number
  /** a struck tone (piano, guitar, pluck), a cymbal washing, a pad/strings holding */
  sparkle: number; wash: number; bloom: number
  /** a drop landing (big, slow), a build under way (slow) */
  impact: number; tension: number
  /** an 808 glide, -1..1 */
  slide: number
  /** timbre (dark 0 .. bright 1), stereo width, how busy the arrangement is */
  bright: number; wide: number; busy: number
  /** the harmony's position, 0..1 around the circle: steps on chord changes */
  hue: number
  /** the beat clock: 0 on the beat, rising to 1 just before the next; bpm (0 unknown) */
  phase: number; bpm: number
  /** how much the sound marks its beats now (0 in a silence or over a bare pad): beat-locked flashes scale by it */
  pulse: number
  /** counters: +1 on every hit */
  kickN: number; snareN: number; hatN: number; sparkN: number; washN: number
  noteN: number; chordN: number; sectionN: number; dropN: number; beatN: number
  /** seconds since the last hit of each (99 = long ago): a shader times a ripple or a flare off these */
  kickT: number; snareT: number; hatT: number; sparkT: number; washT: number; dropT: number; sectT: number; noteT: number
  /** how big the last drop was, 0..1: the climax after a build is 1, the beat coming in after an intro much less */
  dropK: number
  /**
   * The ages of the two hits BEFORE the last kick / snare / cymbal. A wave
   * that travels (a ripple, a light racing up a curtain, a veil sweeping by)
   * must be allowed to finish when the next hit lands: each hit gets its own.
   */
  kickT2: number; kickT3: number; snareT2: number; snareT3: number; washT2: number
}

export const SILENT: Music = Object.freeze({
  on: 0, level: 0, energy: 0, kick: 0, snare: 0, hats: 0, bass: 0, note: -1, voice: 0, voiceHard: 0,
  sparkle: 0, wash: 0, bloom: 0, impact: 0, tension: 0, slide: 0, bright: 0.5, wide: 0, busy: 0, hue: 0,
  phase: 0, bpm: 0, pulse: 0, kickN: 0, snareN: 0, hatN: 0, sparkN: 0, washN: 0, noteN: 0, chordN: 0, sectionN: 0, dropN: 0, beatN: 0,
  kickT: 99, snareT: 99, hatT: 99, sparkT: 99, washT: 99, dropT: 99, sectT: 99, noteT: 99, dropK: 0,
  kickT2: 99, kickT3: 99, snareT2: 99, snareT3: 99, washT2: 99,
}) as Music

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

/** A rising edge with hysteresis: fires once as `v` climbs past `hi`, re-arms below `lo`. */
class Edge {
  private armed = true
  constructor(private lo: number, private hi: number) {}
  step(v: number): boolean {
    if (this.armed && v > this.hi) { this.armed = false; return true }
    if (!this.armed && v < this.lo) this.armed = true
    return false
  }
}

/**
 * Steps a VisualDrive (the exact analysis the sphere and the Theater use) and
 * answers with a Music frame. One per consumer; `step` once per frame.
 */
export class SceneDrive {
  readonly drive = new VisualDrive()
  readonly m: Music = { ...SILENT }
  /** the last raw drive output (for consumers that want more) */
  out: DriveOut | null = null
  private eKick = new Edge(0.16, 0.34)
  private eSnare = new Edge(0.14, 0.3)
  private eHat = new Edge(0.12, 0.26)
  private eSpark = new Edge(0.12, 0.3)
  private eWash = new Edge(0.15, 0.35)
  private last: Record<string, number> = {}
  private beatLen = 0.5
  private kickLen = 0.5
  private sinceKick = 9
  private ph = 0
  private hitMean = [0, 0, 0]
  private kEnv = 0; private sEnv = 0; private tEnv = 0
  private tensPeak = 0; private lowFast = 0; private lowSlow = 0; private sinceDrop = 99
  private sfPeak = 0; private kickWait = 0; private kickWaitT = 0
  private rateF = 0; private rateS = 0; private lvlF = 0; private lvlS = 0; private tensConf = 0
  private heardT = 0; private kickGap = 0; private brF = 0.5; private brS = 0.5
  private silentT = 0; private quietT = 0; private gapT = 0; private lowGone = 0; private lowLong = 0
  private eT = -1; private eSince = 0          // the ears' newest frame, and the time since it

  seed(a: AudioLevels | null | undefined) { this.drive.seed(a ?? undefined) }

  /** a monotonic counter from the analyser, as a count of NEW events since the last frame */
  private diff(key: string, v: number | undefined): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0
    const p = this.last[key]
    this.last[key] = v
    if (p === undefined || v < p) return 0
    return Math.min(4, v - p)
  }

  /** a monotonic SUM (strength accumulator): the amount added since the last frame */
  private diffSum(key: string, v: number | undefined): number {
    if (typeof v !== 'number' || !Number.isFinite(v)) return 0
    const p = this.last[key]
    this.last[key] = v
    return p === undefined || v < p ? 0 : v - p
  }

  /*
   * THE HITS, straight from the analyser's onset counters. The drive's own
   * springs (thump, snap, tick) are shaped for HER: scaled by the visualiser
   * sliders, and the kick is gated off entirely while a voice is detected (so
   * her low end does not heave on speech) -- measured on a mix with a lead
   * over a four-on-the-floor, not one kick got through. A show must still see
   * every kick, so each region's onsets are taken here and weighed by their
   * strength against that region's own recent average (a ghost note is not a
   * hit): the SUB region is the kick, the LO-MID the snare, the AIR the hats.
   */
  private regionHits(dt: number, a: AudioLevels | null | undefined): [number, number, number] {
    const out: [number, number, number] = [0, 0, 0]
    const rc = a?.regionCount, re = a?.regionEnergy
    if (!rc || !re) return out
    const regs = [0, 2, 5]
    for (let i = 0; i < 3; i++) {
      const r = regs[i]
      const n = this.diff('rc' + r, rc[r])
      const e = this.diffSum('re' + r, re[r])
      if (n <= 0) continue
      const s = e / n
      const mean = this.hitMean[i] > 0 ? this.hitMean[i] : s
      this.hitMean[i] = mean + (s - mean) * 0.08
      const rel = s / Math.max(mean, 1e-6)
      if (rel > 0.55) out[i] = Math.min(1, 0.45 + rel * 0.4)
    }
    void dt
    return out
  }

  step(dt: number, a: AudioLevels | null | undefined): Music {
    const m = this.m
    if (false && a) (window as any).__lv = a
    const D = this.drive.step(Math.min(0.25, Math.max(0, dt)), a ?? null)
    this.out = D
    const heard = !!a && (D.level > 0.012)
    m.on += ((heard ? 1 : 0) - m.on) * (1 - Math.exp(-dt / (heard ? 0.25 : 1.2)))
    m.level = clamp01(D.level)
    m.energy = clamp01(D.dynamics * 0.6 + D.level * 0.55)
    m.bass = clamp01(D.low * 0.6 + D.sub * 0.5)
    // a voice in the music (the ears' singing) as well as speech
    m.voice = clamp01(Math.max(D.voice, D.sing))
    m.voiceHard = clamp01(D.voiceIntens ?? 0)
    m.sparkle = clamp01(D.sparkle)
    m.wash = clamp01(D.wash)
    m.bloom = clamp01(D.bloom)
    m.impact = clamp01(D.impact)
    // (tension is confirmed below, once the hits are counted)
    m.slide = Math.max(-1, Math.min(1, D.slide || 0))
    m.bright = clamp01(D.bright)
    m.wide = clamp01(D.wide)
    m.busy = clamp01(D.busy)
    if (Number.isFinite(D.hue)) m.hue = ((D.hue % 1) + 1) % 1
    m.note = D.bassNote >= 0 ? (D.bassNote % 12) / 12 : -1

    // the hits, counted (and timed): the analyser's onsets first, the drive's
    // springs where a source has no per-region counters
    const was = [m.kickN, m.snareN, m.hatN, m.sparkN, m.washN, m.dropN, m.sectionN, m.noteN]
    const [hk, hs, hh] = heard ? this.regionHits(dt, a) : [0, 0, 0]
    const hasRegions = !!a?.regionCount
    // a KICK has real weight below 110 Hz: the fast bass envelope says so
    // within a frame or two of the onset (a snare roll or a riser also sets
    // off sub-region onsets, but with nothing down there)
    const sf = typeof a?.subFast === 'number' ? a.subFast : D.sub * 1.6
    this.sfPeak = Math.max(this.sfPeak * Math.exp(-dt / 0.09), sf)
    if (hk > 0) this.kickWait = Math.max(this.kickWait, hk)
    let kGate = 0
    if (this.kickWait > 0) {
      this.kickWaitT += dt
      if (this.sfPeak > 0.28) { kGate = this.kickWait; this.kickWait = 0; this.kickWaitT = 0 }
      else if (this.kickWaitT > 0.07) { this.kickWait = 0; this.kickWaitT = 0 }
    }
    // THE SHOW'S OWN EARS (lib/sceneOnsets.ts) when the capture has them: a
    // drum detector with a short window, beside the sphere's analysis. Measured
    // on a dense rock mix it hears 10x the snares and hats the regions did.
    const sc = a?.scene
    const hasScene = !!sc && sc.length >= 16
    const sK = hasScene ? this.diff('sk', sc![0]) : 0, sS = hasScene ? this.diff('ss', sc![1]) : 0, sT = hasScene ? this.diff('sh', sc![2]) : 0
    const kHit = hasScene ? (sK > 0 ? sc![7] : 0) : hasRegions ? kGate : (this.eKick.step(clamp01(D.thump / 1.1)) ? 0.8 : 0)
    const sHit = hasScene ? (sS > 0 ? sc![8] : 0) : hasRegions ? hs : (this.eSnare.step(clamp01(D.snap / 1.05)) ? 0.8 : 0)
    const tHit = hasScene ? (sT > 0 ? sc![9] : 0) : hasRegions ? hh : (this.eHat.step(clamp01(D.tick)) ? 0.7 : 0)
    if (kHit > 0) m.kickN++
    if (sHit > 0) m.snareN++
    if (tHit > 0) m.hatN++
    // envelopes: a hit's height, decaying at its own speed (a kick lingers, a hat is gone at once)
    this.kEnv = Math.max(this.kEnv * Math.exp(-dt / 0.13), kHit)
    this.sEnv = Math.max(this.sEnv * Math.exp(-dt / 0.12), sHit)
    this.tEnv = Math.max(this.tEnv * Math.exp(-dt / 0.06), tHit)

    /* A BUILD, from evidence. The analyser's riser reading is too nervous to
       trust alone (measured: 1.0 for fifteen seconds of a held-pad intro), and
       a show that "builds" for a whole intro has nothing left for the real
       one. A build is a ROLL (snares coming faster and faster) or the music
       genuinely CLIMBING; the riser reading only adds weight. */
    // a ROLL is snares coming faster than they have been (a steady backbeat,
    // or a pluck pattern the snare band also hears, is not one)
    // (a stop before the drop is part of the song: only a real silence, seconds
    // of it, starts the count again -- a half-second gap used to reset every
    // follower here and the drop that followed it was called three seconds late)
    this.silentT = heard ? 0 : this.silentT + dt
    this.heardT = this.silentT > 2.5 ? 0 : this.heardT + dt
    const inst = dt > 0 ? (sHit > 0 ? 1 : 0) / dt : 0
    if (this.heardT < 1) { this.rateF = this.rateS = 0; this.lvlF = this.lvlS = D.level }
    this.rateF += (inst - this.rateF) * (1 - Math.exp(-dt / 1.0))
    this.rateS += (this.rateF - this.rateS) * (1 - Math.exp(-dt / 4))
    this.lvlF += (D.level - this.lvlF) * (1 - Math.exp(-dt / 1))
    this.lvlS += (D.level - this.lvlS) * (1 - Math.exp(-dt / 6))
    // (sustained and clear: a quarter faster than the recent pace and then some)
    const roll = clamp01((this.rateF - this.rateS * 1.25 - 1.5) / 4)
    // (the level "climbs" from nothing when the music starts: not a build)
    const climb = clamp01((this.lvlF - this.lvlS) * 8) * clamp01((this.heardT - 6) / 2)
    // the surest mark of a build: the sound getting BRIGHTER for seconds on end
    // (a riser opening up, the filter sweeping, the roll thickening), measured
    // as a fast timbre follower pulling ahead of a slow one. It collapses at
    // the drop, where the low end comes back and the timbre darkens.
    if (this.heardT < 1) { this.brF = this.brS = D.bright }
    this.brF += (D.bright - this.brF) * (1 - Math.exp(-dt / 1.5))
    this.brS += (D.bright - this.brS) * (1 - Math.exp(-dt / 8))
    const brighter = clamp01((this.brF - this.brS - 0.025) * 8) * clamp01((this.heardT - 4) / 2)
    const evidence = this.heardT < 3 ? 0 : clamp01(brighter + roll + climb * 0.6)
    // the riser reading only adds weight to evidence (measured on its own it
    // sat at 1.0 through a held-pad intro and near 0.3 through a real roll)
    this.tensConf += (clamp01(evidence * 1.2) * (0.75 + 0.25 * clamp01(D.tension)) - this.tensConf) * (1 - Math.exp(-dt / 0.6))
    // the ears' build when the capture has them (measured: the whole EDM build, 13% elsewhere; this follower pair
    // stays for sources without them)
    m.tension = a?.ears ? clamp01(a.ears[EA.build]) : clamp01(this.tensConf)
    m.kick = Math.max(this.kEnv, clamp01(D.thump / 1.1))
    m.snare = Math.max(this.sEnv, clamp01(D.snap / 1.05))
    m.hats = Math.max(this.tEnv, clamp01(D.tick))
    // struck tones and cymbals: the analyser's own counters when it has them
    const plucks = this.diff('pluck', a?.pluckCount), crashes = this.diff('crash', a?.crashCount)
    if (plucks > 0) m.sparkN += plucks
    else if (a?.pluckCount === undefined && this.eSpark.step(m.sparkle)) m.sparkN++
    if (crashes > 0) m.washN += crashes
    else if (a?.crashCount === undefined && this.eWash.step(m.wash)) m.washN++
    m.chordN += this.diff('chord', a?.chordCount)
    m.sectionN += this.diff('section', a?.sectionCount)
    m.noteN += this.diff('note', a?.bassNoteCount) || (D.noteFired ? 1 : 0)

    /* THE DROP. The analyser's own call when it makes one; otherwise the
       shape every drop has: a build (tension high in the last few seconds)
       and then the low end SLAMS back in. The follower pair below is a fast
       and a slow average of the bass body; a jump of the fast one over the
       slow one right after a build is the drop landing. */
    const drops = this.diff('drop', a?.dropCount)
    this.tensPeak = Math.max(this.tensPeak * Math.exp(-dt / 5), m.tension)
    const low = clamp01(D.low * 0.7 + D.sub * 0.6)
    // (the fast follower still spans a beat, so single kicks in a build cannot trip it)
    this.lowFast += (low - this.lowFast) * (1 - Math.exp(-dt / 0.3))
    this.lowSlow += (low - this.lowSlow) * (1 - Math.exp(-dt / 3))
    this.sinceDrop += dt
    const slam = this.tensPeak > 0.45 && this.lowFast - this.lowSlow > 0.16 && this.lowFast > 0.3
    /* THE SLAM AFTER A GAP: the band stops dead (a quarter second or more of
       near silence against where the song has been sitting) and comes back in
       on a heavy hit. The commonest drop there is, and the analyser's own call
       came seconds late on it. */
    // (read in the LOW END: the drive's level is held up by the analyser's gain
    // through a short gap, the bass drops to nothing within a tenth of a second)
    const quiet = low < Math.max(0.05, this.lowSlow * 0.22)
    if (quiet) { this.quietT += dt; this.gapT = this.quietT } else if (this.quietT > 0) { this.quietT = 0 }
    if (!quiet && this.gapT > 0) this.gapT = Math.max(0, this.gapT - dt * 0.5)
    const gapDrop = !quiet && this.gapT >= 0.25 && this.gapT < 5 && ((kHit > 0 && this.sfPeak > 0.4) || (low > 0.3 && low > this.lowSlow * 0.8)) && this.heardT > 8
    /* ...and THE BAND COMING BACK: the low end away for seconds (a breakdown)
       and landing again on a kick */
    this.lowLong += (low - this.lowLong) * (1 - Math.exp(-dt / 12))
    this.lowGone = low < this.lowLong * 0.4 ? this.lowGone + dt : kHit > 0 ? 0 : Math.max(0, this.lowGone - dt * 0.5)
    const backIn = this.lowGone > 2.5 && kHit > 0 && this.sfPeak > 0.4 && this.heardT > 8
    // ...and its surest sign: after a build that dropped its kick, the first
    // heavy kick IS the drop (this lands it on the downbeat, not half a second late)
    const firstKick = this.tensPeak > 0.4 && kHit > 0 && this.kickGap > 1.2 && this.sfPeak > 0.5
    // ...and more generally THE BEAT COMING BACK: seconds without a kick, then a heavy one
    const beatBack = kHit > 0 && this.kickGap > 1.6 && this.sfPeak > 0.42 && this.heardT > 8
    const kickGap = this.kickGap
    this.kickGap = kHit > 0 ? 0 : this.kickGap + dt
    // (the analyser's own call only counts with the low end actually there: it
    // also fires on pads swelling back in a breakdown)
    const anDrop = drops > 0 && low > 0.2 && low > this.lowSlow * 0.6
    // THE EARS' DROP when the capture has them: the bass coming back after a build, a breath or a long bassless
    // stretch, on the kick that brings it (both test drops 8 ms early, none false). The guesses below stay for
    // sources without them; with them they only added drops of their own.
    const earsDrop = !!a?.ears && drops > 0
    if ((a?.ears ? earsDrop : (anDrop || slam || firstKick || gapDrop || backIn || beatBack)) && (a?.ears ? true : this.sinceDrop > 6) && heard) {
      m.dropN++; this.sinceDrop = 0
      if (false) ((window as any).__dropWhy ??= []).push({ an: anDrop, slam, firstKick, gapDrop, backIn, beatBack, tens: +this.tensPeak.toFixed(2), low: +low.toFixed(2), lowSlow: +this.lowSlow.toFixed(2), gapT: +this.gapT.toFixed(2), kickGap: +kickGap.toFixed(2) })
      // how big: the build before it, and for a slam the gap it came out of
      const gapK = gapDrop ? clamp01(0.4 + Math.min(1, this.gapT) * 0.45) : backIn ? 0.55
        : beatBack ? clamp01(0.3 + Math.min(4, kickGap) * 0.06) : 0
      m.dropK = clamp01(Math.max(0.3 + 0.7 * clamp01(this.tensPeak / 0.4), gapK))
      this.tensPeak = 0; this.gapT = 0; this.lowGone = 0
    }

    const age = (tNow: number, changed: boolean) => (changed ? 0 : Math.min(99, tNow + dt))
    // the earlier hits keep ageing (a new one shifts them down the line)
    const older = (a: number) => Math.min(99, a + dt)
    if (m.kickN !== was[0]) { m.kickT3 = older(m.kickT2); m.kickT2 = older(m.kickT) } else { m.kickT2 = older(m.kickT2); m.kickT3 = older(m.kickT3) }
    if (m.snareN !== was[1]) { m.snareT3 = older(m.snareT2); m.snareT2 = older(m.snareT) } else { m.snareT2 = older(m.snareT2); m.snareT3 = older(m.snareT3) }
    m.washT2 = m.washN !== was[4] ? older(m.washT) : older(m.washT2)
    m.kickT = age(m.kickT, m.kickN !== was[0]); m.snareT = age(m.snareT, m.snareN !== was[1])
    m.hatT = age(m.hatT, m.hatN !== was[2]); m.sparkT = age(m.sparkT, m.sparkN !== was[3])
    m.washT = age(m.washT, m.washN !== was[4]); m.dropT = age(m.dropT, m.dropN !== was[5])
    m.sectT = age(m.sectT, m.sectionN !== was[6]); m.noteT = age(m.noteT, m.noteN !== was[7])

    /* THE BEAT CLOCK: a flywheel at the tempo, pulled into line by the beats.
       The analyser's tempo when it has one, else the kicks' own spacing; the
       grid's (or the raw) beats, or failing those the kicks, nudge the phase
       so "on the beat" is on the beat. It keeps turning through a break, so
       anything locked to it never stops dead. */
    /* THE EARS' CLOCK, AS THE SCREEN SEES IT. The ears predict the beat; the sphere fires its pulse that far ahead of
       it (the screen's own delay, less the output's: BEAT_SCREEN_LEAD_S). The stage now runs on the same prediction,
       counting a beat when ITS phase turns over, so a light and her pulse hit on the same frame (it ran on the last
       worklet frame's phase: ~35 ms behind her, and on through silences). */
    const ears = a?.ears
    if (ears && ears[EA.bpm] > 0 && ears[EA.conf] > 0.2) {
      if (ears[EA.time] !== this.eT) { this.eT = ears[EA.time]; this.eSince = 0 } else this.eSince += dt
      const len = 60 / ears[EA.bpm]
      const lead = BEAT_SCREEN_LEAD_S - Math.max(0, Math.min(0.4, a?.outLatency ?? 0))
      const p = ears[EA.phase] + (this.eSince + lead) / len
      const ph = p - Math.floor(p)
      if (ph < this.ph - 0.5) m.beatN++
      this.ph = ph
      this.beatLen = len
      m.bpm = ears[EA.bpm]; m.phase = ph
      m.pulse += ((heard && ears[EA.breath] < 0.5 ? clamp01(ears[EA.pulse]) : 0) - m.pulse) * (1 - Math.exp(-dt / 0.15))
      if (kHit > 0) this.sinceKick = 0; else this.sinceKick += dt
      return m
    }
    m.pulse += ((heard ? 1 : 0) - m.pulse) * (1 - Math.exp(-dt / 0.3))
    // the show's beat tracker, when it is sure: its phase IS the beat (a comb
    // over the last six seconds of hits, measured within 0.1 bpm of the truth)
    const sBeats = hasScene ? this.diff('sbeat', sc![3]) : 0
    if (hasScene && sc![6] > 0.2 && sc![5] > 40 && heard) {
      m.beatN += sBeats
      this.ph = sc![4]
      this.beatLen = 60 / sc![5]
      m.bpm = sc![5]
      m.phase = this.ph
      if (kHit > 0) this.sinceKick = 0; else this.sinceKick += dt
      return m
    }
    const bpm = a?.bpm && a.bpm > 40 ? a.bpm : 0
    const grid = typeof a?.gridBeat === 'number' && (a?.gridConf ?? 0) > 0.45
    const beatsAn = grid ? this.diff('grid', a!.gridBeat) : this.diff('beat', a?.beat)
    if (kHit > 0) {
      if (this.sinceKick > 0.25 && this.sinceKick < 1.6) this.kickLen += (this.sinceKick - this.kickLen) * 0.25
      this.sinceKick = 0
    } else this.sinceKick += dt
    let len = bpm ? 60 / bpm : this.kickLen
    // a tempo read at double or half speed: fold it onto the kicks' spacing
    if (bpm && this.kickLen > 0.2) { while (len < this.kickLen * 0.7) len *= 2; while (len > this.kickLen * 1.45) len /= 2 }
    this.beatLen += (len - this.beatLen) * (1 - Math.exp(-dt / 0.8))
    m.bpm = 60 / Math.max(0.2, this.beatLen)
    let ph = this.ph + dt / Math.max(0.2, this.beatLen)
    // a beat (or, with none, a kick) pulls the phase toward 0
    if ((beatsAn > 0 || (kHit > 0 && !grid)) && heard) {
      const e = ph - Math.round(ph)
      if (Math.abs(e) < 0.3) ph -= e * 0.55
    }
    if (ph >= 1) { m.beatN += Math.floor(ph); ph -= Math.floor(ph) }
    if (ph < 0) ph += 1
    this.ph = ph
    m.phase = ph
    return m
  }
}

/**
 * A ref holding the current Music for a page's audio levels, stepped on its
 * own animation frame while `active` (and SILENT otherwise). Also fills the
 * legacy beat/energy fields every painter already reads.
 */
export interface MusicRef {
  current: { beat: number; energy: number; bass?: number; mid?: number; high?: number; drop?: number; build?: number; m?: Music } | null
}

export function useMusic(audioRef: { current: AudioLevels | null } | null | undefined, active: boolean): MusicRef {
  const ref = useRef<MusicRef['current']>({ beat: 0, energy: 0, m: SILENT })
  useEffect(() => {
    if (!active) { ref.current = { beat: 0, energy: 0, m: SILENT }; return }
    const sd = new SceneDrive()
    sd.seed(audioRef?.current)
    let last = performance.now()
    // at most 60 a second, on the shared loop (it used to re-arm requestAnimationFrame
    // every display frame: 120 times a second on a MacBook Pro, for readers that paint
    // at 60 at most); hidden, it looks four times a second
    const loop = new FrameLoop({
      tick: () => {
        const now = performance.now()
        if (now - last < 15) return
        const dt = Math.min(0.25, Math.max(0, (now - last) / 1000))
        last = now
        const m = sd.step(dt, audioRef?.current)
        if (false) (window as any).__music = m
        const D = sd.out!
        ref.current = {
          beat: Math.min(1, D.pop / 1.2) * m.on, energy: m.energy * m.on,
          bass: m.kick, mid: m.voice, high: m.hats, drop: m.impact, build: m.tension, m,
        }
      },
      shouldIdle: () => document.hidden,
      idleGap: () => 250,
      nextIn: () => Math.max(0, last + 15 - performance.now()),
    })
    loop.start()
    const onVis = () => loop.refresh()
    document.addEventListener('visibilitychange', onVis)
    return () => { loop.stop(); document.removeEventListener('visibilitychange', onVis) }
  }, [audioRef, active])
  return ref
}
