// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE EARS: what is happening in the music, as it happens, for the sphere AND the Theater.
 *
 * Measured before this existed (docs/research/visualiser.md, scripts/viz/eval.mjs): the sphere's own analysis
 * reads onsets through an 85 ms window in six broad regions, so on the test songs it caught 10% of a metal double
 * kick, 25% of kicks under a voice, snares at 10-17% precision, and no drop, build, chord or crash at all; the
 * show's onsets (sceneOnsets.ts) were sharper but missed half of fast hats and a third of everything in dense mixes.
 * One pair of ears now serves both.
 *
 * PURE (like analyser.ts): no DOM, no AudioContext, no clock. Time enters only as samples. Runs in the worklet.
 *
 * FRONT END. A 1024-point STFT every 256 samples (5.3 ms at 48 kHz) over the newest samples: short enough to
 * separate 32nd-note hats at 174 bpm, and each hit is seen within a few ms. Bands of a quarter octave in dB, and
 * SUPERFLUX per band (Böck & Widmer, DAFx 2013): a band's rise over the MAXIMUM of itself and its neighbours two
 * sub-hops ago, so a vibrato or a sliding note does not read as a hit. In dB, so the rise is the same at any volume.
 *
 * DRUMS BY CLASS, each with its own onset function, its own adaptive threshold (the class's own recent noise floor
 * and its own typical hit), a shape check, and a refractory short enough for a double kick or a snare roll:
 *   kick   40-150 Hz rising, the low band gaining energy (not just changing note)
 *   snare  a noise burst 1-8 kHz (flat spectrum = noise, not a note), body 150-350 Hz or loud on its own
 *   hat    7-16 kHz rising, a short burst; a crash is the same burst broader, louder, and it keeps ringing
 * None of them is gated by the voice (the old kick was, so a rapper over a beat erased the kick).
 */
import { HopFft } from './analyser'

export { EA, EAR_LEN } from './earsLayout'
import { EA, EAR_LEN } from './earsLayout'


const SUB = 256          // sub-hop in samples at 48 kHz (scaled by rate)
const NFFT = 1024
const MU = 2             // SuperFlux reference: two sub-hops back

interface Klass {
  lo: number; hi: number                          // band index range [lo, hi)
  refr: number                                    // refractory, seconds
  floor: number                                   // absolute floor of the onset function, dB per band
}

export class Ears {
  readonly out = new Float64Array(EAR_LEN)
  /** set by the diagnostic (scripts/viz/ears_debug.mjs): called once per sub-hop with that step's features */
  debug: ((d: Record<string, number>) => void) | null = null
  private readonly sr: number
  private readonly sub: number
  private readonly n: number
  private readonly fft: HopFft
  private readonly ring: Float32Array
  private rp = 0
  private filled = 0
  private pend = 0                                // samples since the last sub-hop
  private readonly win: Float32Array
  // bands
  private readonly bLo: Int32Array
  private readonly bHi: Int32Array
  private readonly bHz: Float32Array
  private readonly nb: number
  private readonly hist: Float32Array[]           // dB per band, the last MU+1 sub-hops (ring)
  private hi = 0
  private steps = 0
  // classes
  private readonly kick: Klass
  private readonly snare: Klass
  private readonly hat: Klass
  private readonly crash: Klass
  private readonly formant: Klass
  private readonly notes: Klass
  private readonly sinceK = new Float64Array(6).fill(9)
  private readonly odfMean = new Float64Array(6)  // each class's running level of its onset function
  private readonly odfPeak = new Float64Array(6)  // each class's typical hit (slow-falling peak)
  private readonly armed = new Uint8Array(6).fill(1)
  private readonly odfRing = new Float32Array(6 * 40)      // ~213 ms of each class's onset function
  private readonly sortBuf = new Float32Array(40)
  private ringI = 0
  private readonly med = new Float64Array(6)
  private readonly lvl = new Float64Array(4)      // band group energies (linear)
  private readonly lvlSlow = new Float64Array(4)
  private readonly lvlPeak = new Float64Array(4)
  private readonly lvlPrev = new Float64Array(4 * 4)   // last 4 sub-hops of each group's energy (for "gained energy")
  private lpI = 0
  // time-domain low envelope (kick leading edge): a 2-pole low-pass at 120 Hz, fast and slow followers
  private lp1 = 0; private lp2 = 0
  private envF = 0; private envS = 0
  private readonly lpA: number
  private readonly fAtk: number; private readonly fRel: number; private readonly sRel: number
  private envJump = 0
  private readonly clock: BeatClock
  private readonly hLo: number
  private readonly hHi: number
  private readonly shape: Structure
  private subLongDb = -90
  private voiceAt = -9
  private readonly sylTimes = new Float64Array(32).fill(-9); private sylI = 0; private sylGap = 9
  private readonly tonal: Tonal

  constructor(sr: number) {
    this.sr = sr
    const scale = sr / 48000
    this.sub = Math.max(64, Math.round(SUB * scale))
    this.n = Math.max(256, 1 << Math.round(Math.log2(NFFT * scale)))
    this.fft = new HopFft(this.n)
    this.ring = new Float32Array(this.n)
    this.win = new Float32Array(this.n)
    // quarter-octave bands, 35 Hz .. 16 kHz, each at least one bin
    const binHz = sr / this.n
    const edges: number[] = []
    for (let f = 35; f < 16000; f *= Math.pow(2, 0.25)) edges.push(f)
    edges.push(16000)
    const lo: number[] = [], hi: number[] = [], hz: number[] = []
    let last = 0
    for (let i = 0; i < edges.length - 1; i++) {
      const a = Math.max(last, Math.max(1, Math.floor(edges[i] / binHz)))
      const b = Math.max(a + 1, Math.floor(edges[i + 1] / binHz))
      if (b > this.n / 2) break
      if (a >= b || a < last) continue
      lo.push(a); hi.push(b); hz.push(Math.sqrt(edges[i] * edges[i + 1])); last = b
    }
    this.nb = lo.length
    this.bLo = Int32Array.from(lo); this.bHi = Int32Array.from(hi); this.bHz = Float32Array.from(hz)
    this.hist = Array.from({ length: MU + 1 }, () => new Float32Array(this.nb).fill(-120))
    const band = (f: number) => { let k = 0; while (k < this.nb - 1 && this.bHz[k] < f) k++; return k }
    this.kick = { lo: band(40), hi: band(150) + 1, refr: 0.055, floor: 3.0 }
    this.snare = { lo: band(1200), hi: band(6000) + 1, refr: 0.045, floor: 2.0 }
    this.hat = { lo: band(7500), hi: this.nb, refr: 0.03, floor: 2.0 }
    this.crash = { lo: band(3000), hi: this.nb, refr: 0.4, floor: 3.0 }
    this.formant = { lo: band(300), hi: band(3500) + 1, refr: 0.09, floor: 2.0 }
    this.notes = { lo: band(150), hi: band(5000) + 1, refr: 0.07, floor: 2.5 }
    this.lpA = Math.exp(-2 * Math.PI * 120 / sr)
    this.fAtk = 1 - Math.exp(-1 / (0.001 * sr)); this.fRel = 1 - Math.exp(-1 / (0.025 * sr))
    this.sRel = 1 - Math.exp(-1 / (0.12 * sr))
    // the harmony's bands for the downbeat (the bass and the chords: 45 Hz .. 1.1 kHz)
    this.hLo = band(45); this.hHi = band(1100) + 1
    this.clock = new BeatClock(sr / this.sub, this.hHi - this.hLo)
    this.shape = new Structure()
    this.tonal = new Tonal(sr)
    this.shape.dbg = (d) => { if (this.debug) this.debug({ ...d, shape: 1 }) }
  }

  /** feed the newest samples (any count); `open`: the analyser's gate says there is sound at all; `long`: the
   *  analyser's long-window magnitudes (4096 at 48 kHz: 12 Hz bins), for the low end the short window cannot separate */
  step(samples: Float32Array, open: boolean, long?: Float32Array): void {
    if (long) { this.longSub(long); this.tonal.step(long, this.out, open) }
    for (let i = 0; i < samples.length; i++) {
      let x = samples[i]
      if (!(x === x)) x = 0
      this.ring[this.rp] = x; this.rp = (this.rp + 1) % this.n
      if (this.filled < this.n) this.filled++
      // the low envelope, every sample (its leading edge is the fastest kick sign there is)
      this.lp1 = this.lpA * this.lp1 + (1 - this.lpA) * x
      this.lp2 = this.lpA * this.lp2 + (1 - this.lpA) * this.lp1
      const a = Math.abs(this.lp2)
      this.envF += (a > this.envF ? this.fAtk : this.fRel) * (a - this.envF)
      this.envS += (this.envF < this.envS ? this.sRel : this.sRel * 0.25) * (this.envF - this.envS)
      if (++this.pend >= this.sub) { this.pend = 0; this.frame(open) }
    }
  }

  private frame(open: boolean): void {
    const dt = this.sub / this.sr
    this.out[EA.time] += dt
    for (let k = 0; k < 6; k++) this.sinceK[k] += dt
    // the low envelope's jump over the sub-hop (ratio of fast to slow): the kick's leading edge
    // capped: out of a silent low end the slow follower is ~0 and the ratio ran to 20+, so one 808 after a gap scored
    // 68 times a normal kick and pulled the beat onto the off-beat it fell on (measured 2026-11-08, hip-hop)
    this.envJump = this.envS > 1e-7 ? Math.min(3, this.envF / this.envS) : 0
    if (this.filled < this.n) return
    this.win.set(this.ring.subarray(this.rp), 0)
    this.win.set(this.ring.subarray(0, this.rp), this.n - this.rp)
    const mag = this.fft.magnitudes(this.win)
    // band levels in dB, and the frame's loudest band (the reference for which bands matter)
    const cur = this.hist[this.hi]
    let maxDb = -120
    for (let b = 0; b < this.nb; b++) {
      let p = 0
      for (let k = this.bLo[b]; k < this.bHi[b]; k++) p += mag[k] * mag[k]
      p /= (this.bHi[b] - this.bLo[b])
      const db = Math.max(-90, 10 * Math.log10(p + 1e-12))     // silence is a floor, not minus infinity
      cur[b] = db
      if (db > maxDb) maxDb = db
    }
    const ref = this.hist[(this.hi + 1) % (MU + 1)]          // MU sub-hops ago
    this.hi = (this.hi + 1) % (MU + 1)
    this.steps++
    if (this.steps <= MU || !open) {
      this.decayLevels(); this.clock.step(dt, 0, 0, 0, 0, 0, false, this.out)
      this.shape.step(dt, null, this.bHz, this.bHi, this.bLo, 0, 0, false, -1, this.clock.epochN, this.out); return
    }
    // SuperFlux per band, weighted by how much the band matters in this frame (noise-floor flicker counts for nothing)
    const sf = (c: Klass): number => {
      let s = 0, w = 0
      for (let b = c.lo; b < c.hi; b++) {
        const m = Math.max(ref[b], b > 0 ? ref[b - 1] : -120, b < this.nb - 1 ? ref[b + 1] : -120)
        const wt = Math.min(1, Math.max(0, (cur[b] - (maxDb - 60)) / 20))
        s += Math.min(24, Math.max(0, cur[b] - m)) * wt; w += 1   // coming out of silence is one big rise, not 110 dB
      }
      return w ? s / w : 0
    }
    const flat = (c: Klass): number => {      // spectral flatness of the class's range, 0 tonal .. 1 noise
      let lg = 0, ar = 0, n = 0
      for (let b = c.lo; b < c.hi; b++) { const p = Math.pow(10, cur[b] / 10); lg += Math.log(p + 1e-20); ar += p; n++ }
      if (!n || ar <= 0) return 0
      return Math.exp(lg / n) / (ar / n)
    }
    // THE BURST: what the new sound is made of, band by band (power arrived since MU sub-hops ago, linear). A
    // snare's burst spreads over 1-16 kHz, a hat's sits above 7 kHz, a kick's below 100 Hz, a snare's body at 150-250.
    const burst = (fLo: number, fHi: number): number => {
      let s = 0
      for (let b = 0; b < this.nb; b++) {
        if (this.bHz[b] < fLo || this.bHz[b] >= fHi) continue
        s += Math.max(0, Math.pow(10, cur[b] / 10) - Math.pow(10, ref[b] / 10)) * (this.bHi[b] - this.bLo[b])
      }
      return s
    }
    const bDeep = burst(35, 100), bLowMid = burst(100, 260), bBody = burst(260, 1000)
    const bNoise = burst(1200, 6000), bAir = burst(7000, 16001)
    const deepShare = bDeep / (bDeep + bLowMid + 1e-12)            // kick ~1, snare body / low note lower
    const noiseShare = bNoise / (bNoise + bAir + 1e-12)            // snare ~0.3+, hat ~0
    const lowShare = (bDeep + bLowMid) / (bDeep + bLowMid + bBody + bNoise + bAir + 1e-12)
    // how FLAT the new noise is over 1.2-16 kHz, per bin: snare wires are white-ish; a beater click is peaked near
    // 3 kHz; a hat has nothing in the lower half (geometric over arithmetic mean of the burst density)
    let lg = 0, ar = 0, nfl = 0
    for (let b = 0; b < this.nb; b++) {
      if (this.bHz[b] < 1200 || this.bHz[b] > 16000) continue
      const d = Math.max(0, Math.pow(10, cur[b] / 10) - Math.pow(10, ref[b] / 10)) + 1e-14
      lg += Math.log(d); ar += d; nfl++
    }
    const burstFlat = nfl && ar > 0 ? Math.exp(lg / nfl) / (ar / nfl) : 0
    const energy = (c: Klass): number => { let s = 0; for (let b = c.lo; b < c.hi; b++) s += Math.pow(10, cur[b] / 10); return s }
    const groups = [this.kick, { lo: this.kick.hi, hi: this.snare.lo, refr: 0, floor: 0 }, this.snare, this.hat]
    for (let g = 0; g < 4; g++) {
      const e = energy(groups[g])
      this.lvlPrev[this.lpI * 4 + g] = this.lvl[g]
      this.lvl[g] = e
      this.lvlSlow[g] += 0.02 * (e - this.lvlSlow[g])
      this.lvlPeak[g] = Math.max(e, this.lvlPeak[g] * 0.9985)
    }
    this.lpI = (this.lpI + 1) % 4
    const gained = (g: number): number => {     // energy now over the least of the last four sub-hops, in dB
      let m = 1e30; for (let j = 0; j < 4; j++) m = Math.min(m, this.lvlPrev[j * 4 + g])
      return 10 * Math.log10((this.lvl[g] + 1e-12) / (m + 1e-12))
    }
    this.out[EA.low] = this.rel(0); this.out[EA.body] = this.rel(1); this.out[EA.noise] = this.rel(2); this.out[EA.air] = this.rel(3)

    // ---- KICK: low-band flux, the low band gaining energy, or the low envelope's leading edge
    const oK = sf(this.kick)
    const jump = this.envJump
    const kOdf = oK + Math.max(0, (jump - 1.4)) * 4
    const gLow = gained(0), gBody = gained(1)
    // ---- SNARE: a noise burst 1-8 kHz, with body or loud on its own
    const oS = sf(this.snare)
    const fS = flat(this.snare)
    const sOdf = oS * (0.35 + fS)
    const gNoise = gained(2), gAir = gained(3)
    // a kick is a low onset WITH an attack: a beater click (noise, not a note) or a sharp low leap. A low swell
    // with nothing above it is a bass note, a low piano note or a pad (measured: the false kicks rose 0.7 dB above
    // 1 kHz, the real ones 7.8)
    const attack = (gNoise > 1.5 && fS > 0.4) || oS > 1.5 || jump > 1.9 || gLow > 12
    // ...and its new power is mostly LOW (measured share of the burst below 260 Hz: real kicks 0.9, false 0.4)
    if (this.onset(0, kOdf, this.kick) && oK > 2.5 && gLow > 3.5 && attack && lowShare > 0.55) this.fire(0, kOdf)
    // a snare is a noise burst; a kick's click is noise too but barely reaches the top (false snares: top +5.9 dB,
    // real ones +18). In a dense roll a hit gains little over the last one still ringing: the rise carries it.
    const kickOnly = oK > 4 && gAir < 6 && oS < 8
    // ...reaching the top AND with a real share in the middle: a kick's click does not reach the top, a hat has no
    // middle (measured: hats put a share of 0.0 of their burst at 1.2-6 kHz, snares 0.4)
    // ...and with a kick landing this instant, its click is no snare: then the wires must be there (measured: false
    // snares were kick clicks, 0.7 of their noise at 1.2-6 kHz and the top +13 dB; real snares 0.4 and +24 dB)
    // a kick-led sound: the kick fired just now, or most of the new power is low (the click often arrives a
    // sub-hop before the kick's low end, so the kick has not fired yet when the snare decides)
    const kickNow = this.sinceK[0] < 0.012 || lowShare > 0.75
    const wires = gAir > 12 && burstFlat > 0.45 && noiseShare < 0.8
    if (this.onset(1, sOdf, this.snare) && fS > 0.45 && (gNoise > 4 || oS > 6) && gAir > 4 && noiseShare > 0.15 && !kickOnly
        && (!kickNow || wires)) this.fire(1, sOdf)
    // ---- HAT / CRASH: the top rising; a crash is broad (from 3 kHz), loud for this song, and flat
    const oH = sf(this.hat)
    const oC = sf(this.crash)
    if (this.debug) this.debug({ t: this.out[EA.time], oK, jump, kOdf, gLow, gBody, oS, fS, sOdf, gNoise, gAir, oH, oC,
      deepShare, noiseShare, lowShare, burstFlat,
      fC: flat(this.crash), hatLvl: this.lvl[3] / (this.lvlPeak[3] || 1),
      thrK: Math.max(this.kick.floor, this.med[0] * 3 + 1, this.odfPeak[0] * 0.2),
      thrS: Math.max(this.snare.floor, this.med[1] * 3 + 1, this.odfPeak[1] * 0.2),
      thrH: Math.max(this.hat.floor, this.med[2] * 3 + 1, this.odfPeak[2] * 0.2) })
    const snareNow = this.sinceK[1] < 0.012
    // a hat rises in the top far more than in the middle and leaves the low end alone (false hats were kicks and
    // snares: low +13 dB, middle +10)
    if (this.onset(2, oH, this.hat) && gAir > 5 && noiseShare < 0.35) {
      const broad = oC > 0.75 * oH && this.lvl[3] > 0.6 * this.lvlPeak[3] && flat(this.crash) > 0.3
      if (broad && this.onset(3, oC, this.crash)) this.fire(3, oC)
      else if (!snareNow || gAir > gNoise + 3) this.fire(2, oH)
    }
    // the clock's ear: how much is starting right now, drums weighted, plus everything else (notes, chords) so a
    // song without drums still has a pulse
    let all = 0
    for (let b = 0; b < this.nb; b++) {
      const m = Math.max(ref[b], b > 0 ? ref[b - 1] : -120, b < this.nb - 1 ? ref[b + 1] : -120)
      all += Math.min(24, Math.max(0, cur[b] - m)) * Math.min(1, Math.max(0, (cur[b] - (maxDb - 60)) / 20))
    }
    all /= this.nb
    const rel = (o: number, k: number) => Math.max(0, o - this.med[k]) / (this.odfPeak[k] + 1)
    const drumN = rel(kOdf, 0) + 0.8 * rel(sOdf, 1) + 0.3 * rel(oH, 2)
    const nov = drumN + 0.15 * all
    const novPh = rel(kOdf, 0) + 1.5 * rel(sOdf, 1) + 0.1 * rel(oH, 2) + 0.3 * all
    if (this.debug) this.debug({ t: this.out[EA.time], nov, nK: rel(kOdf, 0), nS: rel(sOdf, 1), nH: rel(oH, 2), nA: all })
    this.clock.profile(cur, this.hLo)
    this.clock.step(dt, nov, novPh, this.sinceK[0] === 0 ? (this.out[EA.kickLast] || 1) : 0, this.sinceK[1] === 0 ? (this.out[EA.snareLast] || 1) : 0,
      this.sinceK[3] === 0 ? 1 : 0, this.out[EA.breath] < 0.5, this.out)
    this.shape.step(dt, cur, this.bHz, this.bHi, this.bLo, this.sinceK[0] === 0 ? 1 : 0, this.sinceK[1] === 0 ? 1 : 0, true,
      this.clock.slot32(), this.clock.epochN, this.out)
    // ---- SYLLABLES and NOTES (short window): a rise in the formant range (300-3500 Hz) while a voice is on; a tonal
    // onset (150-5000 Hz, a peaked spectrum, not a drum this instant)
    const oF = sf(this.formant), fF = flat(this.formant)
    // the rate of syllable-like onsets (formant-range rises that are not drums), for speech and rap
    if (oF > Math.max(2.5, this.med[4] * 3 + 1) && this.sinceK[0] > 0.02 && this.sinceK[1] > 0.02 && fF < 0.5) {
      if (this.sylGap > 0.07) { this.sylTimes[this.sylI] = this.out[EA.time]; this.sylI = (this.sylI + 1) % 32 }
      this.sylGap = 0
    } else this.sylGap += dt
    let nsyl = 0; for (let i = 0; i < 32; i++) if (this.out[EA.time] - this.sylTimes[i] < 2) nsyl++
    this.tonal.sylRate = nsyl / 2
    if (this.sinceK[0] === 0) this.tonal.sinceKick = 0
    const drumNow = this.sinceK[0] < 0.012 || this.sinceK[1] < 0.012 || this.sinceK[2] < 0.012
    // a voice present now or in the last 300 ms (a singer's breath between notes is still the singer)
    if (this.out[EA.voice] > 0.5) this.voiceAt = this.out[EA.time]
    const voiced = this.out[EA.voice] > 0.3 || this.out[EA.time] - this.voiceAt < 0.3
    if (voiced && this.onset(4, oF, this.formant) && !drumNow) { this.out[EA.sylN] += 1; this.sinceK[4] = 0; this.armed[4] = 0 }
    const oN = sf(this.notes), fN = flat(this.notes)
    if (this.onset(5, oN, this.notes) && fN < 0.35 && !drumNow) {
      this.sinceK[5] = 0; this.armed[5] = 0
      this.odfPeak[5] = Math.max(this.odfPeak[5], Math.min(oN, Math.max(this.odfPeak[5] * 1.5, 6)))
      this.out[EA.noteN] += 1; this.out[EA.noteS] += Math.min(1.5, oN / Math.max(1, this.odfPeak[5]))
    }
    for (let k = 4; k < 6; k++) {
      const o = k === 4 ? oF : oN
      this.odfPeak[k] *= Math.exp(-dt / 3)
      this.odfRing[k * 40 + this.ringI] = o
      this.sortBuf.set(this.odfRing.subarray(k * 40, k * 40 + 40)); this.sortBuf.sort(); this.med[k] = this.sortBuf[20]
    }
    void fF
    const peakFall = Math.exp(-dt / 3)              // a typical hit fades over ~3 s without new ones
    for (let k = 0; k < 4; k++) {
      const o = [kOdf, sOdf, oH, oC][k]
      this.odfMean[k] += (o > this.odfMean[k] ? 0.05 : 0.02) * (o - this.odfMean[k])
      this.odfPeak[k] *= peakFall
      this.odfRing[k * 40 + this.ringI] = o
      this.sortBuf.set(this.odfRing.subarray(k * 40, k * 40 + 40)); this.sortBuf.sort()
      this.med[k] = this.sortBuf[20]
    }
    this.ringI = (this.ringI + 1) % 40
  }

  /** a class's onset function over its own threshold, once per hit (re-armed when it falls back), outside its
   *  refractory. Armed rather than "crossed this sub-hop", so a shape check that passes a sub-hop after the
   *  crossing still fires the hit. */
  private onset(k: number, odf: number, c: Klass): boolean {
    const thr = Math.max(c.floor, this.med[k] * 3 + 1, this.odfPeak[k] * 0.2)
    if (odf < thr * 0.6) this.armed[k] = 1
    return this.armed[k] === 1 && this.sinceK[k] >= c.refr && odf > thr
  }

  private fire(k: number, odf: number): void {
    this.sinceK[k] = 0
    this.armed[k] = 0
    this.odfPeak[k] = Math.max(this.odfPeak[k], Math.min(odf, Math.max(this.odfPeak[k] * 1.5, 6)))
    const s = Math.min(1.5, odf / Math.max(1, this.odfPeak[k]))
    const N = [EA.kickN, EA.snareN, EA.hatN, EA.crashN][k], S = [EA.kickS, EA.snareS, EA.hatS, EA.crashS][k]
    this.out[N] += 1; this.out[S] += s
    if (k < 3) this.out[[EA.kickLast, EA.snareLast, EA.hatLast][k]] = s
  }

  /** the bass below 90 Hz from the long window (a pad's 131 Hz note leaks into the short window's lowest bands) */
  private longSub(long: Float32Array): void {
    const binHz = this.sr / (2 * (long.length - 1))
    let p = 0
    for (let k = Math.max(1, Math.floor(28 / binHz)); k <= Math.ceil(90 / binHz) && k < long.length; k++) p += long[k] * long[k]
    this.subLongDb = Math.max(-90, 10 * Math.log10(p + 1e-12))
    this.shape.subLong = this.subLongDb
  }

  private rel(g: number): number { return this.lvlPeak[g] > 0 ? Math.min(1, this.lvl[g] / this.lvlPeak[g]) : 0 }

  private decayLevels(): void { for (let g = 0; g < 4; g++) this.lvl[g] *= 0.9 }
}


/**
 * THE BEAT, PREDICTED. A listener nods ON the beat because they expect it; a detector that waits for the kick
 * is always late (the old tempo grid caught 0-33% of beats on the test songs). Real-time beat tracking that is on
 * time works by prediction (PLP, Meier, Chiu & Müller 2024; BeatNet, BEAST): this follows the same idea simply.
 *
 *   tempo   the onsets of the last 6 s autocorrelated every ~80 ms; each period scored with its multiples (2, 3, 4
 *           beats) so a half or double tempo does not win by accident, under a gentle preference around 120 bpm
 *   phase   the offset that puts the most recent onsets (newest weighted most) on the grid
 *   clock   a flywheel pulled toward that phase and period, so a missing kick or a short break does not stop it;
 *           a strong kick near a predicted beat nudges it the last few ms
 *   bar     which beat is the ONE: where kicks, bass-note changes and crashes fall, against where snares fall
 *   phrase  bars counted in 8s from the downbeat
 */
class BeatClock {
  /** set by the diagnostics (scripts/viz): the clock's state at each estimate and each beat */
  dbg: ((d: Record<string, number>) => void) | null = null
  private readonly rate: number                 // novelty samples per second
  private readonly cap: number
  private readonly nov: Float32Array
  private readonly lin: Float32Array
  /** each lag's two sums in this estimate (see estimate: acf), and which estimate computed them */
  private readonly acfA: Float64Array
  private readonly acfB: Float64Array
  private readonly acfSt: Int32Array
  private acfStamp = 0
  /* WHERE THE BEAT IS, heard from what starts big: kicks, snares (the backbeat is the steadiest anchor there is) and
     whole-mix onsets (a chord on the one), the hats barely. The tempo hears everything (hats on the off-beat carry it
     too); the phase must not, or an intro of off-beat hats puts every pulse between the beats. */
  private readonly novPh: Float32Array
  private readonly linPh: Float32Array
  private ni = 0
  private filled = 0
  private t = 0
  private sinceEst = 0
  private period = 0                            // seconds
  private conf = 0
  private nextBeat = 0
  private locked = false
  private wantP = 0                             // a different tempo that scores better than the current one
  private wantFor = 0
  private curEma = 0                            // running score of the current tempo, and of the challenger
  private chEma = 0
  private beatIndex = 0                         // beats since lock
  private barPos = 0
  private readonly accent = new Float64Array(4) // per beat-of-bar: kick + crash - snare, slowly averaged
  private pendingAcc = { kick: 0, snare: 0, crash: 0, pos: 0, open: false, until: 0, sound: false, at: 0 }
  private bars = 0
  private lastKickT = -9
  private lastDrumT = -99                       // the last kick or snare at the song's usual strength
  private readonly snareT = new Float64Array(16); private snI = 0; private snN = 0
  private readonly kickT = new Float64Array(16); private kkI = 0; private kkN = 0
  private recentK = 0; private recentS = 0; private recentC = 0      // decaying memory of the last ~60 ms
  /* HOW SURE THE PHASE IS. Measured (2026-11-08, a test song in the real page and here): the clock corrected its
     phase from every estimate, and in a snare roll (8 hits a beat, all alike) every phase scores the same, so it
     jumped up to 135 ms each estimate: the pulse stuttered through the build, the best moment of the song. In a
     drumless breakdown it followed soft vocal onsets and slipped 70 ms. Corrections now scale with how clearly ONE
     phase wins (over the best one at least an eighth of a beat away) and with how much of what starts is drums. */
  private phaseClear = 0
  /* HOW MUCH THE SOUND MARKS THE BEAT (EA.pulse). The clock kept firing in a closing silence for seconds, and at
     full strength through a pad: a pulse to nothing. Now each beat is weighed by what started on it. */
  private presence = 0
  private side = 0; private sideE = 0          // hits pulling the clock: how many in a row on the same side
  private bigN = 0; private bigE = 0            // a large phase error: how many estimates in a row agreed on it
  /* WHERE THE ONE IS, BY THE HARMONY. Kicks on every beat and claps on 2 and 4 cannot tell beat 1 from beat 3, and the
     downbeat was right 16% of the time. The bass note and the chord change on the one: each beat's low/mid profile
     against the last beat's says where the bar starts. */
  private readonly profCur: Float32Array
  private readonly profPrev: Float32Array
  private profN = 0
  private profHave = false
  private readonly harm = new Float64Array(4)
  private phs = new Float64Array(0)
  /** bumped whenever the grid itself changes (a lock, a new tempo): what was learned per slot is void */
  epochN = 0
  /* THE BARS COME BACK (barsAllow). Six seconds of onsets hold two bars at most, too little to tell a song's tempo
     from its 3:2 and 4:3 relatives, and the short estimate switched to them (a 181 bpm artcore drop went to 90, 85,
     then 161). Measured over whole real songs, the right tempo's bars repeat 10-50% better than its relatives'. So
     sixteen seconds of the tempo's ear are kept (at a quarter of its rate), and the clock never moves to a tempo
     whose bars repeat clearly worse than its own. Measured on 17 real songs: tempo right (within 2%, an octave
     allowed) 85 -> 99% of the time on one artcore track, 76 -> 91% on another, trap 79 -> 90%, phonk 71 -> 78%, the
     Mozart pieces +12-14 points, none worse. Also tried and dropped: switching TO the better-scoring relative (over
     16 s a phonk groove's 3:2 echoes outscored its own bars: 130 -> 173 -> 130), trimming the period to where the
     bars repeat best (it found wrong optima: six songs fell to 0%), and moving the beat half a beat where the low
     end and the body sat between the beats (the clock was right there; the reference was not). */
  private readonly lng: Float32Array
  private readonly lngLin: Float32Array
  private lngI = 0; private lngN = 0; private lngAcc = 0; private lngK = 0
  constructor(rate: number, profBands: number) {
    this.rate = rate
    this.cap = Math.round(6 * rate)
    this.nov = new Float32Array(this.cap)
    this.lin = new Float32Array(this.cap)
    this.acfA = new Float64Array(this.cap); this.acfB = new Float64Array(this.cap); this.acfSt = new Int32Array(this.cap)
    this.novPh = new Float32Array(this.cap)
    this.linPh = new Float32Array(this.cap)
    this.profCur = new Float32Array(profBands)
    this.profPrev = new Float32Array(profBands)
    this.lng = new Float32Array(Math.round(16 * rate / 4))
    this.lngLin = new Float32Array(this.lng.length)
  }

  /** where in the groove this instant is, in 16ths of a TWO-BAR cycle counted from the lock (never moved by a downbeat
   *  correction, so what is learned per slot stays put); -1 while the clock is unsure. Two bars: a live drummer's
   *  pattern answers itself every second bar, and a one-bar memory read its second bar's gap as a hole (a false
   *  breath every 4 s, measured on a real kit) */
  slot32(): number {
    if (!this.locked || this.conf <= 0.5) return -1
    const ph = Math.min(0.999, Math.max(0, 1 - (this.nextBeat - this.t) / this.period))
    return (this.beatIndex % 8) * 4 + Math.min(3, Math.floor(ph * 4))
  }

  /** the low/mid band levels (dB) of this sub-hop, summed into the current beat's profile */
  profile(cur: Float32Array, lo: number): void {
    if (!this.locked) return
    const p = this.profCur
    for (let i = 0; i < p.length; i++) p[i] += cur[lo + i]
    this.profN++
  }

  /** the beat that just ended against the one before it: how much the harmony moved (mean dB change of the bands
   *  that carry sound), credited to that beat's place in the bar */
  private closeProfile(pos: number): void {
    const p = this.profCur, q = this.profPrev
    if (this.profN > 0) {
      for (let i = 0; i < p.length; i++) p[i] /= this.profN
      if (this.profHave) {
        let d = 0, w = 0
        for (let i = 0; i < p.length; i++) {
          if (p[i] < -70 && q[i] < -70) continue
          d += Math.min(12, Math.abs(p[i] - q[i])); w++
        }
        if (w > 0) this.harm[pos] += 0.2 * (d / w - this.harm[pos])
      }
      q.set(p); this.profHave = true
    }
    p.fill(0); this.profN = 0
  }

  /** `n`: what starts now (the tempo's ear), `nPh`: what starts big (the phase's); `sound`: there is sound now and the
   *  floor has not fallen out */
  step(dt: number, n: number, nPh: number, kick: number, snare: number, crash: number, sound: boolean,
       out: Float64Array): void {
    this.t += dt
    this.nov[this.ni] = n; this.novPh[this.ni] = nPh; this.ni = (this.ni + 1) % this.cap
    if (this.filled < this.cap) this.filled++
    // the long history (four samples summed into one)
    this.lngAcc += n
    if (++this.lngK === 4) {
      this.lng[this.lngI] = this.lngAcc; this.lngI = (this.lngI + 1) % this.lng.length
      if (this.lngN < this.lng.length) this.lngN++
      this.lngAcc = 0; this.lngK = 0
    }
    if (!sound) this.presence *= Math.exp(-dt / 0.12)
    if (kick > 0) { this.lastKickT = this.t; this.kickT[this.kkI] = this.t; this.kkI = (this.kkI + 1) % 16; this.kkN++ }
    if (kick >= 0.55 || snare >= 0.55) this.lastDrumT = this.t
    if (snare > 0) { this.snareT[this.snI] = this.t; this.snI = (this.snI + 1) % 16; this.snN++ }
    const fade = Math.exp(-dt / 0.03)
    this.recentK = Math.max(kick, this.recentK * fade); this.recentS = Math.max(snare, this.recentS * fade); this.recentC = Math.max(crash, this.recentC * fade)
    // accents for the beat that just passed (collected for 60 ms after it, since a hit can land a little late)
    const pa = this.pendingAcc
    if (pa.open) {
      pa.kick = Math.max(pa.kick, kick); pa.snare = Math.max(pa.snare, snare); pa.crash = Math.max(pa.crash, crash)
      if (this.t >= pa.until) { this.closeAccent(); pa.open = false }
    }
    this.sinceEst += dt
    if (this.sinceEst >= 0.08 && this.filled >= this.rate * 2.5) { this.sinceEst = 0; this.estimate() }
    // a kick or a snare near a beat pulls the clock toward it: within 15% of a beat (a 16th off is 25%, an off-beat
    // 50%: those never pull). A tempo that keeps moving leaves the estimate behind it (measured on a 100 -> 150 bpm
    // ramp: 40-120 ms late, and then no beat at all, its hits outside the presence window); the hits themselves
    // say where the beat is now, and a run of them on one side says the tempo moved.
    // Only a hit at the song's usual strength (a sung note's onset in a breakdown reads as a weak kick, and pulled the
    // clock 90 ms late), and the tempo only after three in a row on one side.
    if (this.locked && (kick >= 0.55 || snare >= 0.55)) {
      const prev = this.nextBeat - this.period
      const e = Math.abs(this.t - prev) < Math.abs(this.t - this.nextBeat) ? this.t - prev : this.t - this.nextBeat
      if (Math.abs(e) < Math.max(0.035, 0.15 * this.period)) {
        this.nextBeat += (kick >= 0.55 ? 0.2 : 0.12) * e
        this.side = (e > 0) === (this.sideE > 0) ? this.side + 1 : 1
        this.sideE = e
        if (this.side >= 3) this.period += Math.max(-0.005, Math.min(0.005, 0.03 * e / this.period)) * this.period
        if (this.dbg) this.dbg({ t: this.t, nudge: 1, e, kick, snare, period: this.period, side: this.side })
      }
    }
    // fire ON the predicted beat. The count goes on through a silence (the bar must not lose its place), but a
    // beat nobody can hear is not told: the counters move only with sound.
    if (this.locked && this.conf > 0.2 && this.t >= this.nextBeat) {
      if (pa.open) { this.closeAccent(); pa.open = false }
      this.closeProfile(this.barPos)
      this.barPos = (this.barPos + 1) % 4
      if (this.barPos === 0) this.bars++
      if (sound) {
        out[EA.beatN] += 1
        out[EA.beatAt] = this.nextBeat
        if (this.barPos === 0) out[EA.downN] += 1
        out[EA.beatS] += (this.barPos === 0 ? 1 : 0.7) * (0.4 + 0.6 * Math.max(0, Math.min(1, out[EA.energy] || 0.6)))
      }
      out[EA.barPos] = this.barPos
      out[EA.phrasePos] = this.bars % 8
      // what landed just BEFORE the beat counts for it too (a clock a little late still hears its kick)
      pa.kick = this.recentK; pa.snare = this.recentS; pa.crash = this.recentC; pa.pos = this.barPos; pa.open = true
      pa.until = this.t + Math.max(0.06, 0.12 * this.period); pa.sound = sound; pa.at = this.t
      if (this.dbg) this.dbg({ t: this.t, fire: 1, at: this.nextBeat, pos: this.barPos, sound: sound ? 1 : 0, presence: this.presence,
        a0: this.accent[0], a1: this.accent[1], a2: this.accent[2], a3: this.accent[3], h0: this.harm[0], h1: this.harm[1], h2: this.harm[2], h3: this.harm[3] })
      this.beatIndex++
      this.nextBeat += this.period
    }
    if (this.locked) {
      out[EA.phase] = Math.min(0.999, Math.max(0, 1 - (this.nextBeat - this.t) / this.period))
      out[EA.untilBeat] = Math.max(0, this.nextBeat - this.t)
    }
    out[EA.bpm] = this.locked ? 60 / this.period : 0
    out[EA.conf] = this.conf
    out[EA.pulse] = this.locked ? this.presence : 0
  }

  /** the normalised autocorrelation of the long history at a lag in seconds (fractional) */
  private lngAc(lagS: number, L: number, energy: number): number {
    const lag = lagS * this.rate / 4, l0 = Math.floor(lag), fr = lag - l0
    if (l0 + 2 >= L) return 0
    const z = this.lngLin
    let a = 0
    for (let i = l0 + 1; i < L; i++) a += z[i] * ((1 - fr) * z[i - l0] + fr * z[i - l0 - 1])
    return a / energy
  }

  /** how well the bars repeat at a period (two beats, the bar, two bars), at the best place within 3% of it */
  private barScore(P: number, L: number, energy: number): [number, number] {
    let best = -1e9, bestP = P
    for (let k = -10; k <= 10; k++) {
      const p = P * (1 + 0.003 * k)
      const sc = this.lngAc(4 * p, L, energy) + this.lngAc(8 * p, L, energy) + 0.5 * this.lngAc(2 * p, L, energy)
      if (sc > best) { best = sc; bestP = p }
    }
    return [best, bestP]
  }

  /** the long history, oldest first, mean removed; its energy (0: too little to judge) */
  private lngPrep(): [number, number] {
    const L = this.lngN, cap = this.lng.length, z = this.lngLin
    let mean = 0
    for (let i = 0; i < L; i++) { const v = this.lng[(this.lngI - L + i + cap) % cap]; z[i] = v; mean += v }
    mean /= L
    let energy = 0
    for (let i = 0; i < L; i++) { z[i] -= mean; energy += z[i] * z[i] }
    return [L, energy / L > 1e-4 ? energy : 0]
  }

  /** may the tempo become this period? Not when the bars repeat clearly worse at it than at the current one */
  private barsAllow(P: number): boolean {
    if (this.lngN < this.lng.length * 0.6) return true
    const [L, energy] = this.lngPrep()
    if (!energy) return true
    const [cand] = this.barScore(P, L, energy), [cur] = this.barScore(this.period, L, energy)
    return cand >= 0.9 * cur - 0.02
  }

  /** the bar: where the ONE falls (kicks, crashes, bass changes) against where the backbeat falls (snares) */
  private closeAccent(): void {
    const pa = this.pendingAcc
    // the beat's presence: the strongest start near it (from 18% of a beat before it to the window's end, 12% after),
    // over the beat's own background (the mean of the beat before). The novelty is already relative per class (a hit
    // at its usual strength ~0.6+)
    const back = Math.min(this.filled, Math.round((this.t - pa.at + Math.max(0.04, 0.18 * this.period)) * this.rate))
    const span = Math.min(this.filled, Math.round(this.period * this.rate) + back)
    let mx = 0, bg = 0
    for (let j = 1; j <= span; j++) {
      const v = this.nov[(this.ni - j + this.cap) % this.cap]
      if (j <= back) mx = Math.max(mx, v); else bg += v
    }
    bg /= Math.max(1, span - back)
    const x = pa.sound ? Math.max(0, Math.min(1, (mx - bg) / 0.3)) : 0
    // a hit on the beat is proof at once (the first beat after a drop is the strongest there is); a missing one fades
    this.presence = x > this.presence ? x : this.presence + 0.4 * (x - this.presence)
    if (!pa.sound) return
    const a = pa.kick + 1.5 * pa.crash - 0.8 * pa.snare
    this.accent[pa.pos] += 0.15 * (a - this.accent[pa.pos])
    if (pa.pos !== 3 || this.beatIndex < 12) return
    // once a bar: if another position is clearly the one, move the count there. The drums' accents, plus where the
    // harmony moves (a 4 dB change of the low/mid profile is worth a kick)
    let hm = 0
    for (let p = 0; p < 4; p++) hm += this.harm[p] / 4
    const score = (p: number) => this.accent[p] + 0.25 * (this.harm[p] - hm)
    let best = 0
    for (let p = 1; p < 4; p++) if (score(p) > score(best)) best = p
    if (best !== 0 && score(best) > score(0) + 0.25) {
      this.barPos = (this.barPos - best + 4) % 4
      const rot = Float64Array.from(this.accent), rh = Float64Array.from(this.harm)
      for (let p = 0; p < 4; p++) { this.accent[p] = rot[(p + best) % 4]; this.harm[p] = rh[(p + best) % 4] }
    }
  }

  private estimate(): void {
    const L = this.filled, cap = this.cap, rate = this.rate
    // oldest -> newest, mean removed
    let mean = 0
    for (let i = 0; i < L; i++) { const v = this.nov[(this.ni - L + i + cap) % cap]; this.lin[i] = v; mean += v }
    mean /= L
    let energy = 0
    for (let i = 0; i < L; i++) { this.lin[i] -= mean; energy += this.lin[i] * this.lin[i] }
    let meanPh = 0
    for (let i = 0; i < L; i++) { const v = this.novPh[(this.ni - L + i + cap) % cap]; this.linPh[i] = v; meanPh += v }
    meanPh /= L
    for (let i = 0; i < L; i++) this.linPh[i] -= meanPh
    // almost nothing to hear (a closing silence, a long fade): hold the tempo, judge nothing
    if (energy <= 1e-9 || energy / L < 1e-4) { this.conf *= 0.95; if (this.conf < 0.05 && this.locked) { this.locked = false; this.epochN++ } return }
    const minLag = Math.floor(rate * 60 / 210), maxLag = Math.min(L >> 1, Math.ceil(rate * 60 / 55))
    /* EACH LAG SUMMED ONCE. The score of a period reads up to five lags (it, twice, four times, a half, a quarter),
       and the same lags come back in other periods' scores: this was half the ears' time (profiled 2026-11-09, 23%
       of the whole analysis). Kept per estimate, the same loop in the same order: the numbers are the same bits. */
    const stamp = ++this.acfStamp
    const acf = (lag: number): number => {
      const l0 = Math.floor(lag), fr = lag - l0
      let a = 0, b = 0
      if (this.acfSt[l0] === stamp) { a = this.acfA[l0]; b = this.acfB[l0] } else {
        for (let i = l0 + 1; i < L; i++) { a += this.lin[i] * this.lin[i - l0]; b += this.lin[i] * this.lin[i - l0 - 1] }
        this.acfA[l0] = a; this.acfB[l0] = b; this.acfSt[l0] = stamp
      }
      return ((1 - fr) * a + fr * b) / energy
    }
    // the drummer's convention: the snare on 2 and 4, so two snares lie two beats apart; a kick on every beat
    // (four on the floor) is the beat itself. When they are regular they settle half/double-tempo doubts.
    const regular = (ts: Float64Array, n: number, at: number): number => {
      const k = Math.min(n, 16); if (k < 5) return 0
      const iv: number[] = []
      for (let j = 1; j < k; j++) { const a = ts[(at - j + 32) % 16], b = ts[(at - j - 1 + 32) % 16]; if (this.t - a < 6) iv.push(a - b) }
      if (iv.length < 4) return 0
      iv.sort((x, y) => x - y); const med = iv[iv.length >> 1]
      const dev = iv.map((x) => Math.abs(x - med)).sort((x, y) => x - y)[iv.length >> 1]
      return dev < 0.08 * med ? med : 0
    }
    const sIv = regular(this.snareT, this.snN, this.snI), kIv = regular(this.kickT, this.kkN, this.kkI)
    const hint = (lag: number): number => {
      const p = lag / rate; let h = 1
      if (sIv && Math.abs(p - sIv / 2) / p < 0.05) h *= 1.6
      if (kIv && Math.abs(p - kIv) / p < 0.05) h *= 1.3
      return h
    }
    // score each period with its multiples; prefer tempos near 120
    let bestLag = 0, bestScore = -1e9, sum = 0, cnt = 0
    const scores = new Float64Array(maxLag + 1)
    for (let lag = minLag; lag <= maxLag; lag++) {
      // a 4/4 song is built in twos: the beat, two beats, the bar, and the eighth notes under it. Scoring the 3x
      // multiple let 120 win on a 180 bpm song (3 x 0.333 s = 1.0 s); twos and the half-beat do not.
      let sc = acf(lag)
      if (lag * 2 < L - 1) sc += 0.5 * acf(lag * 2)
      if (lag * 4 < L - 1) sc += 0.25 * acf(lag * 4)
      if (lag / 2 >= 2) sc += 0.5 * Math.max(0, acf(lag / 2))
      if (lag / 4 >= 2) sc += 0.25 * Math.max(0, acf(lag / 4))    // the 16ths under a real beat (a 3:2 echo has none)
      const bpm = 60 * rate / lag
      // a broad preference (pop sits near 120, but metal, drum & bass and punk live at 160-200)
      const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 1.2, 2))
      sc *= prior * hint(lag)
      scores[lag] = sc; sum += sc; cnt++
      if (sc > bestScore) { bestScore = sc; bestLag = lag }
    }
    if (bestLag === 0 || bestScore <= 0) { this.conf *= 0.9; return }
    // refine the lag (parabola through the neighbours)
    const y0 = scores[bestLag - 1] || bestScore, y2 = scores[bestLag + 1] || bestScore
    const den = y0 - 2 * bestScore + y2
    const lagF = bestLag + (den < 0 ? 0.5 * (y0 - y2) / den : 0)
    const P = lagF / rate
    const c = Math.max(0, Math.min(1, (bestScore - sum / cnt) / (Math.abs(bestScore) + 1e-9)))
    this.conf += 0.25 * (c - this.conf)
    // the phase: which offset puts the recent onsets on the grid (newest weighted most)
    let bestPh = 0, bestPs = -1e9
    const steps = Math.max(1, Math.floor(lagF))
    const phs = this.phs.length >= steps ? this.phs : (this.phs = new Float64Array(steps * 2))
    for (let ph = 0; ph < steps; ph++) {
      let ps = 0, w = 1
      // the last six beats, the newest weighted most (eight at 0.85 lagged a moving tempo: its older beats are
      // spaced wider than the newest)
      for (let j = 0; j < 6; j++) {
        const idx = L - 1 - ph - j * lagF
        if (idx < 1) break
        const i0 = Math.floor(idx), fr = idx - i0
        ps += w * ((1 - fr) * this.linPh[i0] + fr * this.linPh[i0 + 1]); w *= 0.75
      }
      phs[ph] = ps
      if (ps > bestPs) { bestPs = ps; bestPh = ph }
    }
    // ...and how clearly it wins: against the best phase at least an eighth of a beat away (a roll ties them all)
    let second = -1e9
    const away = Math.max(1, Math.round(steps / 8))
    for (let ph = 0; ph < steps; ph++) {
      const d = Math.min(Math.abs(ph - bestPh), steps - Math.abs(ph - bestPh))
      if (d >= away && phs[ph] > second) second = phs[ph]
    }
    const clear = bestPs > 0 ? Math.max(0, Math.min(1, ((bestPs - Math.max(0, second)) / bestPs - 0.15) / 0.45)) : 0
    this.phaseClear += 0.35 * (clear - this.phaseClear)
    const lastBeat = this.t - bestPh / rate
    let Tm = lastBeat
    while (Tm <= this.t) Tm += P
    if (!this.locked) {
      if (this.conf > 0.25) { this.locked = true; this.period = P; this.nextBeat = Tm; this.epochN++ }
      return
    }
    // another tempo wins only by SCORING clearly better for a second, the current one scored each time too. The
    // estimates of a song hop between its beat, half and bar; waiting for them to agree in a row never happened
    // on a metal song, so a wrong first lock stuck.
    const at = (lag: number): number => {
      const l0 = Math.floor(lag); if (l0 < minLag || l0 + 1 > maxLag) return 0
      const fr = lag - l0; return (1 - fr) * scores[l0] + fr * scores[l0 + 1]
    }
    this.curEma += 0.2 * (at(this.period * rate) - this.curEma)
    if (Math.abs(P - this.period) / this.period > 0.06) {
      if (!this.wantP || Math.abs(P - this.wantP) / this.wantP > 0.04) { this.wantP = P; this.chEma = bestScore; this.wantFor = 0 }
      this.chEma += 0.2 * (bestScore - this.chEma)
      // double or half the tempo is the commonest mistake there is (hats on the eighths make a ballad 144): it must
      // win by far more than another tempo
      const r = this.wantP / this.period
      const octave = Math.abs(r - 0.5) < 0.03 || Math.abs(r - 2) < 0.06
      this.wantFor = this.chEma > (octave ? 1.3 : 1.06) * this.curEma ? this.wantFor + 0.08 : 0
      // ...and only to a tempo the bars do not say is worse (they took a 181 bpm artcore drop to 90, 85, then 161)
      if (this.wantFor >= 2.0 && this.barsAllow(this.wantP)) { this.period = this.wantP; this.nextBeat = Tm; this.wantFor = 0; this.wantP = 0; this.curEma = this.chEma; this.epochN++ }
      else if (this.wantFor >= 2.0) this.wantFor = 0
      return
    }
    this.wantFor = 0; this.wantP = 0
    // how much this estimate may move the clock: as much as one phase clearly wins (a roll or a bare pad ties them:
    // then the flywheel carries the beat through, as a drummer counts through a breakdown)
    // (this estimate's own clarity too: the running one lags, and one ambiguous estimate applied at full gain moved the
    // EDM breakdown's beat 117 ms)
    // ...and NONE while the drums that were playing rest (a breakdown): a drummer counts through it, and a syncopated
    // lead over it re-phased every pulse onto its off-beats (real house loops, 2026-11-08). A song that never had drums
    // (or not for half a minute) keeps steering from what it has.
    const resting = this.t - this.lastDrumT > 8 * this.period && this.t - this.lastDrumT < 30
    const g = resting ? 0 : Math.max(0, Math.min(1, (Math.min(clear, this.phaseClear) - 0.1) / 0.3))
    this.period += 0.15 * (0.4 + 0.6 * g) * (P - this.period)
    let e = Tm - this.nextBeat
    while (e > this.period / 2) e -= this.period
    while (e < -this.period / 2) e += this.period
    // a small error is followed at once; a re-alignment (over an eighth of a beat) only when three estimates in a row
    // agree on it (one half-beat estimate at 84% clarity moved the EDM build's beat 70 ms: the kicks had just stopped)
    if (Math.abs(e) <= this.period / 8) { this.nextBeat += 0.3 * g * e; this.bigN = 0 }
    else {
      this.bigN = Math.abs(e - this.bigE) < 0.03 ? this.bigN + 1 : 1
      this.bigE = e
      if (this.bigN >= 3 && g > 0.3) { this.nextBeat += 0.5 * e; this.bigN = 0 }
    }
    // second order, for small steady drift only (a tempo that keeps moving is followed, not lagged); a big error is
    // a re-alignment, not drift, and must not drag the tempo (it took 128 bpm to 114 once)
    if (Math.abs(e) < 0.1 * this.period) this.period += g * Math.max(-0.01, Math.min(0.01, 0.04 * e / this.period)) * this.period
    if (this.dbg) this.dbg({ t: this.t, est: 1, P, period: this.period, e, clear, g, conf: this.conf })
  }
}


/**
 * THE SHAPE OF THE SONG: builds, breaks, drops, sections, and how full this moment is. Measured before: the old
 * analysis caught 0 of 3 drops and 0% of a build (riser read 1.0 on held pads instead). Research: a drop is the
 * return of the full bassline after a build-up (Yadati et al., ISMIR 2014); EDM moves in 4/8/16-bar phrases.
 *
 * Everything is relative to the song's OWN full: how loud this song gets and how much bass it has when everything
 * plays (a slow peak follower that forgets only ~0.25 dB a second, so a long breakdown does not erase it).
 *   build   the bass gone or thinning while tension rises: a snare roll speeding up, the brightness climbing (a
 *           filter opening), noise rising (a riser), the loudness climbing
 *   breath  the floor falls out: near-silence or a sudden 10 dB below the song's full (the beat before a drop)
 *   drop    after a build, a break or a long bassless stretch, the bass comes back to near its full in a jump, on a
 *           kick or a broadband leap: fired on that sub-hop (no waiting, no predicting a drop that may be fake).
 *           The full mix arriving out of silence is an impact too.
 *   section at a downbeat (or every 2 s without a beat), the last bar's sound against the last four bars'
 */
class Structure {
  dbg: ((d: Record<string, number>) => void) | null = null
  subLong = NaN                           // the long window's bass (set by Ears when it has one)
  private subLongRef = -60
  private loudF = -90; private loudRef = -60; private loudS = -90
  private sectWant = 0
  private subF = -90; private subRef = -60
  private readonly loudHist = new Float32Array(56); private hI = 0     // ~300 ms of raw loudness (sudden falls)
  private readonly subHist = new Float32Array(56).fill(-120)            // ...and of the low end (a drop's arrival)
  private readonly snT = new Float64Array(64); private snI = 0
  private t = 0
  private build = 0
  private buildPeakT = -99; private buildPeak = 0
  private hfM = -90; private brM = 0; private ldM = -90
  private readonly trHf = new Float32Array(40); private readonly trBr = new Float32Array(40); private readonly trLd = new Float32Array(40)
  private trI = 0; private trN = 0; private trAt = 0
  private upHf = 0; private upBr = 0; private upLd = 0
  private snRate = 0
  private readonly seg = new Float32Array(8)
  private readonly sectG = new Float32Array(8)
  private breathFor = 0; private lastBreakT = -99
  private readonly expect = new Float32Array(32); private readonly expectN = new Uint8Array(32)  // two bars' usual level, per 16th
  private readonly expect1 = new Float32Array(16); private readonly expect1N = new Uint8Array(16) // ...and one bar's
  private slot = -1; private slotSum = 0; private slotN = 0; private epoch = -1
  private pk = -90                        // the level of the last moment, falling 8 dB a second
  private sustain = 0                     // how continuously the song has been sounding (the last ~1.2 s)
  private slotT = 0; private slotWas = -1  // how long this instant has been in its 16th
  private quietFor = 0
  private lastSnT = -9
  private bassGoneFor = 0                 // continuous time the bass has been well below the song's full
  private gonePrev = 0                    // ...as it was just before the newest sub-hop
  private gone = false
  private lastGone = 0; private lastGoneEnd = -99   // the newest streak, remembered for a moment after it ends
  private silenceT = 0
  private lastDropT = -99
  private kickT = -99
  private music = false                   // the song has started (references begin from the first sound)
  private musicT = 0
  private readonly prof1 = new Float32Array(8); private readonly prof4 = new Float32Array(8)
  private lastSectionCheck = 0; private lastSectionT = -99; private lastDown = 0

  step(dt: number, cur: Float32Array | null, hz: Float32Array, hi: Int32Array, lo: Int32Array, kick: number,
       snare: number, open: boolean, slot: number, epoch: number, out: Float64Array): void {
    this.t += dt
    if (!cur || !open) {
      this.silenceT += dt
      this.loudF += (-90 - this.loudF) * Math.min(1, dt / 0.08)
      this.subF += (-90 - this.subF) * Math.min(1, dt / 0.08)
      if (this.music) {
        // silence is the bass gone too: flagged, so its return remembers how long (a cut before a drop is exactly this,
        // and both real drops after one were lost: the streak was counted but never ended, so never remembered)
        this.gone = true
        this.bassGoneFor += dt
        out[EA.breath] = Math.min(1, out[EA.breath] + dt / 0.12)
        if (this.silenceT > 0.12) this.lastBreakT = this.t
      }
      out[EA.build] *= Math.exp(-dt / 0.6)
      out[EA.energy] *= Math.exp(-dt / 0.3)
      if (this.silenceT > 1.5) { this.music = false; out[EA.breath] *= Math.exp(-dt / 0.5) }
      return
    }
    // levels this sub-hop (raw: the 21 ms window already smooths enough)
    let all = 0, sub = 0, hf = 0, cen = 0
    for (let b = 0; b < hz.length; b++) {
      const p = Math.pow(10, cur[b] / 10) * (hi[b] - lo[b])
      all += p; cen += p * Math.log2(hz[b])
      if (hz[b] < 100) sub += p
      if (hz[b] >= 3000) hf += p
    }
    const dB = (x: number) => 10 * Math.log10(x + 1e-12)
    const loud = dB(all), subDb = dB(sub), hfDb = dB(hf), bright = all > 0 ? cen / all : 0
    const fromSilence = this.silenceT
    this.silenceT = 0
    if (!this.music && loud > -70) {      // the music starts: the song's full begins from here, not from nothing
      this.music = true; this.musicT = this.t
      this.loudRef = Math.max(this.loudRef, loud); this.subRef = Math.max(this.subRef, subDb - 6)
      this.loudF = loud; this.subF = subDb; this.brM = bright; this.hfM = hfDb; this.ldM = loud; this.trN = 0
    }
    let max300 = -120, max150 = -120
    for (let i = 0; i < 56; i++) { const v = this.loudHist[(this.hI - 1 - i + 112) % 56]; max300 = Math.max(max300, v); if (i < 28) max150 = Math.max(max150, v) }
    let subMax300 = -120
    for (let i = 0; i < 56; i++) subMax300 = Math.max(subMax300, this.subHist[(this.hI - 1 - i + 112) % 56])
    this.subHist[this.hI] = subDb
    this.loudHist[this.hI] = loud; this.hI = (this.hI + 1) % 56
    this.loudF += (loud - this.loudF) * Math.min(1, dt / 0.06)
    this.loudS += (loud - this.loudS) * Math.min(1, dt / 0.6)
    this.subF += (subDb - this.subF) * Math.min(1, dt / 0.06)
    // the song's own full: rises within ~a second, forgets ~0.25 dB a second
    const follow = (ref: number, x: number) => x > ref ? ref + (x - ref) * Math.min(1, dt / 0.8) : ref - Math.min(ref - x, 0.25 * dt)
    this.loudRef = follow(this.loudRef, this.loudF)
    this.subRef = follow(this.subRef, this.subF)
    if (snare) { this.snT[this.snI] = this.t; this.snI = (this.snI + 1) % 64; this.lastSnT = this.t }
    if (kick) this.kickT = this.t
    // ---- the breath: a fall of 8 dB within 300 ms, below the song's full; a quiet verse is not one (a reverb tail
    // makes even a hard cut fall over a few hundred ms: 10 dB in 150 ms caught none of the gap before the EDM drop)
    // ...the SUSTAINED level collapsing from near the full: the fast level 8 dB under the slow one (a struck chord
    // peaks near the full and decays fast, but its slow level falls with it; a cut leaves the slow one behind)
    /* ...AND ONLY WHERE THE GROOVE HAS SOUND. A hip-hop bar leaves a gap before its one (the 808 decays, a clap, then
       only hats): that fell 8 dB too, so she held her breath every bar and the one itself went unpulsed (measured
       2026-11-08). A breath is a hole where the song's own pattern has sound: once the clock is sure, each 16th of
       the bar keeps the level it usually has, and the floor must fall well below THAT. */
    if (epoch !== this.epoch) { this.epoch = epoch; this.expectN.fill(0); this.expect1N.fill(0); this.slot = -1 }
    const sure = slot >= 0
    if (sure && slot !== this.slot) {
      if (this.slot >= 0 && this.slotN > 0) {
        const m = this.slotSum / this.slotN, k = this.slot, k1 = k % 16
        this.expect[k] = this.expectN[k] > 0 ? this.expect[k] + 0.35 * (m - this.expect[k]) : m
        this.expectN[k] = Math.min(9, this.expectN[k] + 1)
        this.expect1[k1] = this.expect1N[k1] > 0 ? this.expect1[k1] + 0.35 * (m - this.expect1[k1]) : m
        this.expect1N[k1] = Math.min(9, this.expect1N[k1] + 1)
      }
      this.slot = slot; this.slotSum = 0; this.slotN = 0
    } else if (!sure) this.slot = -1
    if (sure) { this.slotSum += this.loudF; this.slotN++ }
    // the two-bar memory once it has seen this 16th twice (four bars); until then the one-bar one (a four-bar build
    // ends before two bars are learned twice, and its cut must still be heard)
    const k2ok = sure && this.slot >= 0 && this.expectN[this.slot] >= 2
    const k1ok = sure && this.slot >= 0 && this.expect1N[this.slot % 16] >= 2
    const learned = k2ok || k1ok
    const exp = k2ok ? this.expect[this.slot] : k1ok ? this.expect1[this.slot % 16] : 0
    /* A BREATH IS SILENCE WHERE THE GROOVE HAS SOUND. A groove's own gaps come back every bar (a hip-hop bar's
       silence before the one, a sparse kit's space between hits: false breaths in 7-18% of those songs by every rule
       on the level alone, measured 2026-11-08); a break is quiet where this song is always loud. So, once the groove
       is known, per 16th of it; a quieter section arrives at its own level and starts none (the last moment's level
       must have been far above). Before the groove is known only a real pause counts. A cut still rings (a tail falls
       ~5 dB per 100 ms), so the last moment's level falls slowly, 8 dB a second. A breath lasts while nothing rises
       (any sound coming back ends it), at most 3 s. (Tried and dropped: a learned onset per 16th, 'the hit that does
       not come': it depends on every hit being detected, and a roll's snares are not.) */
    this.pk = Math.max(this.loudF, this.pk - 8 * dt)
    this.sustain += ((this.loudF > this.loudRef - 12 ? 1 : 0) - this.sustain) * Math.min(1, dt / 1.2)
    this.slotT = slot === this.slotWas ? this.slotT + dt : 0
    this.slotWas = slot
    // this 16th usually sounds (within 10 dB of the song's full), 40 ms in it is still far below that (12 dB; 6 at the
    // top of a build, where a fall is the gap before the drop), and far below the last moment's level
    const deep = this.build > 0.5 ? 6 : 12
    const fallen = this.loudF < this.pk - deep && loud < this.loudRef - 10
    const missing = learned && this.slotT > 0.04 && exp > this.loudRef - 10
      && this.loudF < exp - deep && fallen && this.t - this.kickT > 0.15 && this.t - this.lastSnT > 0.15
    // before the groove is known: sound that had been unbroken, fallen far and gone half a second
    this.quietFor = fallen && this.loudF < this.loudS - 6 ? this.quietFor + dt : 0
    const pause = !learned && this.sustain > 0.6 && this.quietFor > 0.5
    if (missing || pause || (this.breathFor > 0 && this.loudF < this.loudS + 2 && this.loudF < this.loudRef - 10 && this.breathFor < 3)) this.breathFor += dt
    else this.breathFor = 0
    if (this.dbg) this.dbg({ t: this.t, br: 1, slot, learned: +learned, missing: +missing, pause: +pause, loudF: this.loudF, loudS: this.loudS, pk: this.pk, loudRef: this.loudRef, exp, breathFor: this.breathFor })
    if (this.breathFor > 0.1) this.lastBreakT = this.t
    // ...and it has lasted 80 ms (a groove's own variation, a fill's gap, is shorter than any cut; a flicker of the
    // room going dark is worse than a breath caught 80 ms into a half-second cut)
    const breathOn = this.breathFor > 0.08
    out[EA.breath] += ((breathOn ? 1 : 0) - out[EA.breath]) * Math.min(1, dt / (breathOn ? 0.1 : 0.25))
    // ---- the bass: gone (well below the song's full) for how long
    // with hysteresis (gone below -8 dB of the full, back above -5): in a build the low end wobbles across one line.
    // The streak is remembered 60 ms after it ends: the kick's attack enters the window a sub-hop before the kick is
    // recognised, and that sub-hop used to erase the very streak the drop needed (measured at the EDM drop: 0.00)
    this.gonePrev = this.bassGoneFor
    // the short window's low end, against the song's own full (the long window's was tried: in an intro that never had
    // bass its reference sat at the floor and 'gone' flipped on noise, firing two false drops; the full-mix rule below
    // is what removed the false drop in the breakdown)
    const lowNow = subDb, lowRef = this.subRef
    if (!this.gone && lowNow < lowRef - 8) this.gone = true
    else if (this.gone && lowNow > lowRef - 5) { this.gone = false; this.lastGone = this.bassGoneFor; this.lastGoneEnd = this.t }
    this.bassGoneFor = this.gone ? this.bassGoneFor + dt : 0
    const goneBefore = Math.max(this.gonePrev, this.t - this.lastGoneEnd < 0.06 ? this.lastGone : 0)
    // ---- the build: tension rising while the bass is gone or thinning
    /* A BUILD IS A STEADY CLIMB, NOT A BRIGHT MOMENT. Measured 2026-11-08: fast-against-slow levels called 8-23% of
       ordinary grooves a build (a hat fill, a sung 's', a crash), so she tightened for no reason. Now: four seconds
       of the top end, the brightness and the loudness, ten times a second; a climb counts when at least six of its
       seven half-second steps go up (a ramp, not a step: a new section that adds hats is a step), at its rate. And a
       roll is snares far denser than this song's own usual rate, not just many of them. */
    this.hfM += (hfDb - this.hfM) * Math.min(1, dt / 0.3)
    this.brM += (bright - this.brM) * Math.min(1, dt / 0.3)
    this.ldM += (loud - this.ldM) * Math.min(1, dt / 0.3)
    this.trAt += dt
    if (this.trAt >= 0.1) {
      this.trAt -= 0.1
      this.trHf[this.trI] = this.hfM; this.trBr[this.trI] = this.brM; this.trLd[this.trI] = this.ldM
      this.trI = (this.trI + 1) % 40; if (this.trN < 40) this.trN++
      if (this.trN >= 40) { this.upHf = this.climb(this.trHf); this.upBr = this.climb(this.trBr); this.upLd = this.climb(this.trLd) }
    }
    let now = 0, before = 0
    for (let i = 0; i < 64; i++) { const a = this.t - this.snT[i]; if (a < 1) now++; else if (a < 2) before++ }
    this.snRate += (now - this.snRate) * Math.min(1, dt / 8)
    const roll = now >= 4 && now >= 2 * Math.max(1, this.snRate) && now >= before ? Math.min(1, (now - 3) / 9) : 0
    const riser = Math.max(0, Math.min(1, (this.upHf - 0.8) / 2.5))
    const brighten = Math.max(0, Math.min(1, (this.upBr - 0.04) / 0.12))
    const louder = 0.7 * Math.max(0, Math.min(1, (this.upLd - 0.6) / 2))
    const tension = Math.max(roll, riser, brighten, louder)
    const thin = this.subF < this.subRef - 4
    const target = tension * (thin ? 1 : 0.5)
    this.build += (target - this.build) * Math.min(1, dt / (target > this.build ? 0.6 : 0.8))
    out[EA.build] = this.build
    if (this.build > this.buildPeak || this.t - this.buildPeakT > 6) { this.buildPeak = this.build; this.buildPeakT = this.t }
    // ---- the drop: the bass COMING BACK after being gone (>= 0.45 s), on the kick that brings it (or a broadband
    // leap), after a build, a breath, or a long bassless stretch. Stamped at the kick.
    const primed = (this.buildPeak > 0.25 && this.t - this.buildPeakT < 6) || this.t - this.lastBreakT < 2 || goneBefore > 4
    // ...and it brings the FULL mix back: at the real drops the loudness was within ~1 dB of the song's full; a stray
    // low onset inside a breakdown was 10 dB under it
    // (to the full itself, within 3-4 dB: a synth lead alone in a breakdown came within 6 dB of the full low end and 3 dB
    // of the full loudness and fired two false drops, the second of which blocked the real one; real drops after a cut
    // came back 6-10 dB ABOVE the song's full so far, measured on real loops 2026-11-08)
    const back = subDb > this.subRef - 4 && loud > this.loudRef - 3
    // ...and ARRIVING: the low end jumps (6 dB over its own last 300 ms), as a drop does and a lead's next note does not
    const arrives = subDb > subMax300 + 6
    const leap = loud > max150 + 6
    const onKick = this.t - this.kickT < 0.035
    const settled = this.t - this.musicT > 1.5
    if (this.dbg) this.dbg({ t: this.t, subDb, subRef: this.subRef, gonePrev: this.gonePrev, goneBefore, gone: +this.gone, sinceDrop: this.t - this.lastDropT, back: +back, onKick: +onKick, leap: +leap, primed: +primed, buildPeak: this.buildPeak, settled: +settled, music: +this.music, loud, loudRef: this.loudRef })
    // gone for at least most of a beat (0.45 s at most: a one-beat cut at 140 bpm is 0.43 s)
    const goneMin = out[EA.bpm] > 0 ? Math.max(0.3, Math.min(0.45, 0.8 * 60 / out[EA.bpm])) : 0.45
    if (this.music && settled && this.t - this.lastDropT > 4 && primed && goneBefore >= goneMin && back && arrives && (onKick || leap)) {
      this.fireDrop(out, onKick ? this.kickT : this.t, 0.5 + 0.6 * this.buildPeak + Math.min(0.3, goneBefore / 10))
    } else if (fromSilence > 1.0 && loud > -50 && this.t - this.lastDropT > 4) {
      // the whole mix arriving out of silence is an impact too
      this.fireDrop(out, this.t, 0.8)
    }
    out[EA.energy] = Math.max(0, Math.min(1, (this.loudF - (this.loudRef - 18)) / 18))
    // ---- sections: the last bar's sound against the last four bars' (rare: a big change, 8 s apart)
    const g = this.sectG
    g.fill(0)
    for (let b = 0; b < hz.length; b++) g[Math.min(7, Math.max(0, Math.floor(Math.log2(hz[b] / 40))))] += Math.pow(10, cur[b] / 10)
    for (let i = 0; i < 8; i++) {
      const v = dB(g[i])
      this.prof1[i] += (v - this.prof1[i]) * Math.min(1, dt / 3)
      this.prof4[i] += (v - this.prof4[i]) * Math.min(1, dt / 12)
    }
    const down = out[EA.downN] !== this.lastDown
    this.lastDown = out[EA.downN]
    if ((down || (out[EA.conf] < 0.2 && this.t - this.lastSectionCheck > 2)) && this.t - this.lastSectionCheck > 1.5) {
      this.lastSectionCheck = this.t
      if (this.t - this.musicT > 4 && this.t - this.lastSectionT > 8) {
        let d = 0; for (let i = 0; i < 8; i++) d += (this.prof1[i] - this.prof4[i]) ** 2
        // a change that HOLDS (two checks in a row), not one loud bar
        if (Math.sqrt(d / 8) > 8) { if (++this.sectWant >= 2) { this.markSection(out); this.sectWant = 0 } } else this.sectWant = 0
      }
    }
  }

  /** a steady climb over the 4 s ring (oldest first from trI): its rate per second when at least 6 of its 7
   *  half-second steps rise, else 0 */
  private climb(r: Float32Array): number {
    const seg = this.seg
    for (let k = 0; k < 8; k++) { let m = 0; for (let j = 0; j < 5; j++) m += r[(this.trI + k * 5 + j) % 40]; seg[k] = m / 5 }
    let up = 0
    for (let k = 1; k < 8; k++) if (seg[k] > seg[k - 1]) up++
    return up >= 6 ? ((seg[6] + seg[7]) - (seg[0] + seg[1])) / 2 / 3 : 0
  }

  private fireDrop(out: Float64Array, at: number, strength: number): void {
    this.lastDropT = this.t
    out[EA.dropN] += 1; out[EA.dropS] += Math.min(1.5, strength); out[EA.dropAt] = at
    this.build = 0; this.buildPeak = 0; this.bassGoneFor = 0; this.lastGone = 0; this.gone = false
    this.breathFor = 0; out[EA.breath] = 0           // the drop IS the release
    this.markSection(out)
  }

  private markSection(out: Float64Array): void {
    out[EA.sectionN] += 1
    this.lastSectionT = this.t
    this.prof4.set(this.prof1)
  }
}


/**
 * WHAT IS SUNG AND PLAYED, from the analyser's long window (4096 at 48 kHz: 12 Hz bins, fine enough for pitch).
 *
 * PITCH by harmonic summation: every candidate f0 from 70 to 1000 Hz (third-semitone steps) scored by the energy at
 * its first 8 harmonics; the winner is the pitch, its share of the energy says how tonal the moment is.
 * THE VOICE is told from instruments by what voices do (measured before: the old detector called 88% of a ballad's
 * piano and strings "voice"): one melodic line rather than a chord (the best pitch well above the second), held
 * rather than decaying (a piano note loses a few dB every 150 ms; a voice does not), moving (vibrato, glides,
 * syllables), in the voice's range. Autotuned voices do not move, so no single cue decides.
 * THE BASS NOTE from the same summation below 250 Hz, held for 60 ms before it counts, its slide in semitones/s.
 * CHORDS: 12 pitch classes; the harmony moved when the last half-second's profile turned away from the one before.
 * KEY and MODE: the last ~10 s of pitch classes against the major and minor key profiles (Krumhansl-Kessler).
 */
class Tonal {
  /** set by the diagnostics (scripts/viz): the voice's evidence each step */
  dbg: ((d: Record<string, number>) => void) | null = null
  private readonly sr: number
  private readonly cand: Float32Array            // candidate f0s (Hz)
  private bins = 0
  private binHz = 0
  private readonly chroma = new Float64Array(12)
  private readonly chromaSlow = new Float64Array(12)
  private readonly chromaLong = new Float64Array(12)
  private readonly chromaPrev = new Float64Array(12)
  private sinceChord = 9
  private t = 0
  // the voice
  private voice = 0
  private readonly f0Hist = new Float32Array(48); private fI = 0        // ~0.5 s of the lead pitch (cents), 0 = none
  private readonly hEnergy = new Float32Array(16); private eI = 0        // ~170 ms of the lead's harmonic energy (dB)
  sylRate = 0                                  // syllable-like onsets per second (set by Ears from the short window)
  private readonly sal: Float32Array            // each candidate's salience this step
  private readonly chBuf = new Float64Array(12)
  private cont = 0                              // how much the melody line goes on (steps within 4 semitones)
  private readonly vibBuf = new Float64Array(48)
  private readonly vibRes = new Float64Array(48)
  private readonly lineHist = new Float32Array(48); private lI = 0      // the line, followed whenever it is there (cents)
  private melPrev = -1
  /* THE TUNE (the sphere's melody light), its own pick: the voice's pick above suffers the harmonic sum's old fault in
     polyphony, a low candidate collecting the overtones of every note still ringing (on Fur Elise it heard E5-D#5 as
     E3-D#3, and D5 as G3, its third subharmonic). A note has energy AT its fundamental, so each candidate here counts
     only as far as its own fundamental is as strong as its overtones; among those nearly as strong as the best, the
     highest is the tune (the skyline: a melody is usually the top line), and a top note still ringing stays the tune
     while the accompaniment moves under it. Its notes count once held 60 ms; their height is told against the tune's
     own register over the last few seconds, so a soprano's line and a cello's both use her whole body; a note an
     octave under that register must stay a second to count (the bass under a resting tune), and the light is as
     clear as the tune's own note still is, so it dims while the tune rests. (Taking each
     step the nearer way round the octave instead read every arpeggio's leap down as a step up: it climbed forever.) */
  private readonly tsal: Float32Array
  private tuneIdx = -1
  private tuneMidi = 0; private tuneCand = 0; private tuneCandFor = 0; private tuneLost = 9
  private register = 0
  // the bass
  sinceKick = 9
  private bassMidi = 0; private bassCand = 0; private bassCandFor = 0; private lastBassCents = 0; private glide = 0

  constructor(sr: number) {
    this.sr = sr
    const c: number[] = []
    for (let f = 70; f <= 1000; f *= Math.pow(2, 1 / 36)) c.push(f)
    this.cand = Float32Array.from(c)
    this.sal = new Float32Array(c.length)
    this.tsal = new Float32Array(c.length)
  }

  /** vibrato in the newest unbroken stretch of the melody line (>= 0.3 s): the pitch around its own ~160 ms average
   *  (so note changes and slides drop out), 8-120 cents deep, correlating with itself one 4-8 Hz cycle later. 0..1 */
  private vibrato(): number {
    const H = this.lineHist, L = H.length, v = this.vibBuf, r = this.vibRes
    let n = 0
    for (let i = 0; i < L; i++) { const c = H[(this.lI - 1 - i + L) % L]; if (c <= 0) break; v[n++] = c }
    if (n < 30) return 0
    const W = 7                                   // half-width of the moving average (15 steps ~ 160 ms)
    let m = 0, e = 0
    for (let i = W; i < n - W; i++) {
      let a = 0; for (let j = -W; j <= W; j++) a += v[i + j]
      r[m] = v[i] - a / (2 * W + 1); e += r[m] * r[m]; m++
    }
    if (m < 16) return 0
    const sd = Math.sqrt(e / m)
    if (sd < 8 || sd > 120) return 0
    let best = 0
    for (let lag = 10; lag <= Math.min(24, m - 6); lag++) {
      let c = 0
      for (let i = lag; i < m; i++) c += r[i] * r[i - lag]
      best = Math.max(best, (c / e) * m / (m - lag))
    }
    return Math.max(0, Math.min(1, (best - 0.15) / 0.45))
  }

  /** steps of the melody line that jump (over 4 semitones, or into or out of nothing) in the last half-second */
  private jumps(_mean: number): number {
    let j = 0
    for (let i = 1; i < this.f0Hist.length; i++) {
      const a = this.f0Hist[(this.fI + i) % this.f0Hist.length], b = this.f0Hist[(this.fI + i - 1) % this.f0Hist.length]
      if (a > 0 && b > 0 && Math.abs(a - b) > 400) j++
    }
    return j
  }

  step(mag: Float32Array, out: Float64Array, open: boolean): void {
    const dt = 512 / 48000 * (48000 / this.sr) * (this.sr / 48000)   // one analyser hop
    this.t += dt; this.sinceChord += dt
    if (this.bins !== mag.length) { this.bins = mag.length; this.binHz = this.sr / (2 * (mag.length - 1)) }
    if (!open) { this.voice *= 0.9; out[EA.voice] = this.voice; out[EA.voicePitch] = 0; out[EA.tonal] *= 0.9; out[EA.melody] = 0; out[EA.melodyK] = 0; return }
    const M = (f: number): number => {          // the strongest of the bins around f
      const k = f / this.binHz; const k0 = Math.floor(k)
      if (k0 < 1 || k0 + 1 >= mag.length) return 0
      return Math.max(mag[k0], mag[k0 + 1], k0 > 1 ? mag[k0 - 1] * 0.5 : 0)
    }
    // ---- pitch salience over the candidates; the best two, and the best below 250 Hz (the bass)
    let total = 0
    for (let k = Math.floor(70 / this.binHz); k < Math.min(mag.length, Math.ceil(5000 / this.binHz)); k++) total += mag[k]
    let best = -1, bestS = 0, second = 0, bassBest = -1, bassS = 0
    const sal = this.sal
    for (let i = 0; i < this.cand.length; i++) {
      const f0 = this.cand[i]; let sum = 0, w = 1
      for (let h = 1; h <= 8; h++) { const f = f0 * h; if (f > 5000) break; sum += w * M(f); w *= 0.85 }
      sal[i] = sum
      if (sum > bestS) { second = Math.max(second, bestS); bestS = sum; best = i } else if (sum > second && (best < 0 || Math.abs(i - best) > 4)) second = sum
      if (f0 < 250 && sum > bassS) { bassS = sum; bassBest = i }
    }
    /* THE MELODY LINE: the strongest pitch from 150 Hz to 1 kHz that is not just the bass's own overtone. In a band
       the bass (or the keys' root) wins the whole range, so the old 'lead' was the bass at ~90 Hz for 90% of a gospel
       singer's frames (measured on real loops, 2026-11-08): the voice was heard 11% of the time. */
    const bassF = bassBest >= 0 && bassS > 0.12 * bestS ? this.cand[bassBest] : 0
    let mel = -1, melS = 0, mel2 = 0
    for (let i = 0; i < this.cand.length; i++) {
      const f0 = this.cand[i]
      if (f0 < 150) continue
      let v = sal[i]
      if (bassF > 0) { const r = f0 / bassF, k = Math.round(r); if (k >= 2 && Math.abs(r - k) / k < 0.025) v *= 0.4 }
      if (v > melS) { if (mel < 0 || Math.abs(i - mel) > 4) mel2 = Math.max(mel2, melS); melS = v; mel = i }
      else if (v > mel2 && Math.abs(i - mel) > 4) mel2 = v
    }
    // ...FOLLOWED as a line: the candidate near the last pitch keeps it while it is nearly as strong as the loudest (a
    // singer in a band trades the top spot with the keys from frame to frame: the pick jumped 3 semitones on average)
    if (mel >= 0 && this.melPrev >= 0 && Math.abs(mel - this.melPrev) > 4) {
      let near = -1, nearS = 0
      for (let i = Math.max(0, this.melPrev - 4); i <= Math.min(this.cand.length - 1, this.melPrev + 4); i++) {
        if (this.cand[i] < 150) continue
        let v = sal[i]
        if (bassF > 0) { const r = this.cand[i] / bassF, k = Math.round(r); if (k >= 2 && Math.abs(r - k) / k < 0.025) v *= 0.4 }
        if (v > nearS) { nearS = v; near = i }
      }
      if (near >= 0 && nearS >= 0.6 * melS) { mel2 = Math.max(mel2, melS); melS = nearS; mel = near }
    }
    this.melPrev = mel
    const tonal = total > 0 ? Math.min(1, bestS / (total * 0.35 + 1e-9)) : 0
    // ---- THE TUNE (see the field note)
    const tsal = this.tsal
    let tb = -1, tbS = 0
    for (let i = 0; i < this.cand.length; i++) {
      tsal[i] = 0
      const f0 = this.cand[i]
      if (f0 < 150) continue
      const fund = M(f0)
      let over = 0
      for (let h = 2; h <= 4; h++) { const f = f0 * h; if (f > 5000) break; over = Math.max(over, M(f)) }
      const v = fund > 0 ? sal[i] * Math.min(1, fund / Math.max(1e-12, over)) : 0
      tsal[i] = v
      if (v > tbS) { tbS = v; tb = i }
    }
    let tune = tb
    for (let i = this.cand.length - 2; i > tb + 1; i--)
      if (tsal[i] >= 0.7 * tbS && tsal[i] >= tsal[i - 1] && tsal[i] >= tsal[i + 1]) { tune = i; break }
    // the top note still ringing above the new pick stays the tune (followed within a semitone, as a voice slides)
    if (this.tuneIdx >= 0 && tune >= 0 && this.tuneIdx > tune + 1) {
      let k = -1, kS = 0
      for (let i = Math.max(0, this.tuneIdx - 3); i <= Math.min(this.cand.length - 1, this.tuneIdx + 3); i++) if (tsal[i] > kS) { kS = tsal[i]; k = i }
      if (k > tune + 1 && kS >= 0.2 * tbS) tune = k
    }
    this.tuneIdx = tune
    const tuneF = tune >= 0 ? this.cand[tune] : 0
    const tuneProm = total > 0 && tune >= 0 ? tsal[tune] / (total * 0.2) : 0
    const tuneClear = tuneF > 0 && tuneProm > 0.3 && tonal > 0.2
    if (tuneClear) {
      this.tuneLost = 0
      const midi = Math.round(69 + 12 * Math.log2(tuneF / 440))
      if (midi !== this.tuneMidi) {
        if (midi === this.tuneCand) this.tuneCandFor += dt; else { this.tuneCand = midi; this.tuneCandFor = 0 }
        // a pick more than an octave under the tune's register is the bass or the accompaniment's first note while the
        // tune rests (Fur Elise's left hand broke in for 0.3 s at every bar): it is the tune only if it stays
        const far = this.tuneMidi > 0 && midi < this.register - 12
        if (this.tuneCandFor >= (far ? 1.0 : 0.06)) {
          if (this.tuneMidi === 0 && this.register === 0) this.register = midi   // the first tune: its own register
          this.tuneMidi = midi
        }
      } else this.tuneCandFor = 0
    } else {
      this.tuneCandFor = 0
      this.tuneLost += dt
      if (this.tuneLost > 1.5) { this.tuneMidi = 0; this.tuneIdx = -1 }
    }
    if (this.tuneMidi > 0) this.register += (this.tuneMidi - this.register) * (1 - Math.exp(-dt / 5))
    out[EA.tonal] += (tonal - out[EA.tonal]) * 0.2
    // ---- chroma (100-4000 Hz), and chords: the last half-second's profile against the one before
    const ch = this.chBuf; ch.fill(0); let chs = 0
    for (let k = Math.ceil(100 / this.binHz); k < Math.min(mag.length, Math.floor(4000 / this.binHz)); k++) {
      const f = k * this.binHz; const pc = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12 + 9) % 12   // 0 = C
      const v = mag[k] * mag[k]; ch[pc] += v; chs += v
    }
    if (chs > 0) for (let i = 0; i < 12; i++) {
      const v = ch[i] / chs
      this.chroma[i] += (v - this.chroma[i]) * 0.25
      this.chromaSlow[i] += (v - this.chromaSlow[i]) * 0.04
      this.chromaLong[i] += (v - this.chromaLong[i]) * 0.0012
      out[EA.chroma0 + i] = this.chroma[i]
    }
    if (this.sinceChord > 0.9 && chs > 0 && tonal > 0.35) {
      let dot = 0, na = 0, nb = 0
      for (let i = 0; i < 12; i++) { dot += this.chroma[i] * this.chromaPrev[i]; na += this.chroma[i] ** 2; nb += this.chromaPrev[i] ** 2 }
      const cos = na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 1
      if (cos < 0.7) { out[EA.chordN] += 1; this.sinceChord = 0; this.chromaPrev.set(this.chroma) }
      else for (let i = 0; i < 12; i++) this.chromaPrev[i] += (this.chroma[i] - this.chromaPrev[i]) * 0.05
    }
    this.keyMode(out)
    // ---- the bass note: the best pitch under 250 Hz, held 60 ms before it counts; its slide
    this.sinceKick += dt
    if (bassBest >= 0 && bassS > 0.12 * bestS && bassS > total * 0.02 && this.sinceKick > 0.06) {
      const cents = 1200 * Math.log2(this.cand[bassBest] / 8.1758)    // MIDI*100
      const midi = Math.round(cents / 100)
      this.glide += ((cents - this.lastBassCents) / 100 / dt - this.glide) * 0.3
      if (Math.abs(this.glide) > 40) this.glide = 0                      // a jump is a new note, not a slide
      this.lastBassCents = cents
      if (midi !== this.bassMidi) {
        if (midi === this.bassCand) this.bassCandFor += dt; else { this.bassCand = midi; this.bassCandFor = 0 }
        // held 100 ms, and an octave of the same note is the same note (the summation hops between them)
        if (this.bassCandFor >= 0.1) { if ((midi - this.bassMidi) % 12 !== 0 || !this.bassMidi) out[EA.bassN] += 1; this.bassMidi = midi }
      } else this.bassCandFor = 0
    } else { this.bassCandFor = 0; this.glide *= 0.8 }
    out[EA.bassNote] = this.bassMidi
    out[EA.glide] = Math.abs(this.glide) > 1.5 ? this.glide : 0
    // ---- the voice: the melody line, when it is prominent in the mix (a singer is mixed loud)
    const leadF = mel >= 0 ? this.cand[mel] : 0
    const prominent = total > 0 ? melS / (total * 0.2) : 0
    // the lead: the line, prominent in the mix this frame (a singer is mixed loud)
    const lead = leadF > 0 && prominent > 0.45 && tonal > 0.2
    // the pitch between candidates (a parabola through the salience peak): the grid is a third of a semitone, too
    // coarse for a vibrato
    let fine = 0
    if (lead && mel > 0 && mel < this.cand.length - 1) {
      const y0 = sal[mel - 1], y1 = sal[mel], y2 = sal[mel + 1], den = y0 - 2 * y1 + y2
      fine = den < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (y0 - y2) / den)) : 0
    }
    const centsNow = lead ? 1200 * Math.log2(leadF / 55) + fine * (1200 / 36) : 0
    // ...and the line followed whenever it is there at all, for its vibrato (gated per frame it broke into pieces
    // shorter than one vibrato cycle)
    this.lineHist[this.lI] = leadF > 0 && tonal > 0.15 ? 1200 * Math.log2(leadF / 55) + fine * (1200 / 36) : 0
    this.lI = (this.lI + 1) % this.lineHist.length
    this.f0Hist[this.fI] = centsNow; this.fI = (this.fI + 1) % this.f0Hist.length
    const eDb = 10 * Math.log10(melS * melS + 1e-12)
    this.hEnergy[this.eI] = lead ? eDb : -120; this.eI = (this.eI + 1) % this.hEnergy.length
    // one line, not a chord
    const single = melS > 0 ? Math.min(1, Math.max(0, (melS - mel2) / (melS * 0.5))) : 0
    // held, not decaying: the lead's harmonic energy now against ~170 ms ago (a struck note falls steadily)
    const ago = this.hEnergy[this.eI]
    const held = ago > -100 && lead ? Math.max(0, Math.min(1, 1 - (ago - eDb - 1.5) / 4)) : 0
    // moving: the pitch inside the last half-second varies by vibrato/glide amounts (10..150 cents), not 0 and not
    // jumping by whole notes only
    let n = 0, mean = 0
    for (let i = 0; i < this.f0Hist.length; i++) if (this.f0Hist[i] > 0) { n++; mean += this.f0Hist[i] }
    let move = 0
    if (n > 10) {
      mean /= n; let v = 0, small = 0, steps = 0
      for (let i = 1; i < this.f0Hist.length; i++) {
        const a = this.f0Hist[(this.fI + i) % this.f0Hist.length], b = this.f0Hist[(this.fI + i - 1) % this.f0Hist.length]
        if (a > 0 && b > 0) { const d = Math.abs(a - b); steps++; if (d > 8 && d < 120) small++ ; v += (a - mean) ** 2 }
      }
      move = steps ? Math.min(1, (small / steps) * 2.5) : 0
      this.cont = steps ? (steps - this.jumps(mean)) / steps : 0
    } else this.cont = 0
    const vib = this.vibrato()
    // speech and rap hold no note: syllables at a speaking rate (3-10 a second) over a voiced, moving pitch
    const speaking = Math.max(0, Math.min(1, (this.sylRate - 2.5) / 3)) * (this.sylRate < 12 ? 1 : 0)
    // a line that goes on: most steps stay within a few semitones (a voice moves by steps and slides; when no melody
    // is there, the strongest pitch hops about the range)
    const line = Math.max(0, Math.min(1, (this.cont - 0.5) / 0.35))
    // a singer's pitch WOBBLES (vibrato, 4-8 Hz) or slides; a held pad, a piano or a strummed chord does not
    const sung = (0.2 * single + 0.25 * held + 0.55 * Math.max(vib, 0.6 * move)) * (0.3 + 0.7 * line)
    const spoken = 0.45 * speaking + 0.3 * move + 0.25 * single
    const score = lead || (speaking > 0.3 && tonal > 0.2) ? Math.max(sung, spoken) : 0
    const target = score > 0.55 ? 1 : score > 0.4 ? (score - 0.4) / 0.15 : 0
    this.voice += (target - this.voice) * (target > this.voice ? 0.25 : 0.06)
    if (this.dbg) this.dbg({ t: this.t, leadF, tonal, prominent, single, held, move, vib, line, speaking, score, voice: this.voice,
      tuneF, tuneProm, tuneMidi: this.tuneMidi, contour: this.tuneMidi > 0 ? this.tuneMidi - this.register : 0 })
    out[EA.voice] = this.voice
    out[EA.voicePitch] = this.voice > 0.3 ? leadF : 0
    // THE TUNE for anything that carries one (a piano's right hand, a synth lead, a violin, a voice): how high it is
    // against its own register of the last few seconds [0,1] (0.5 = that register; 8 semitones either way is the
    // whole way), and how clearly
    // it is there, so the sphere can show a tune rising and falling (only a singer's pitch was told before)
    out[EA.melody] = this.tuneMidi > 0 ? Math.max(0, Math.min(1, 0.5 + (this.tuneMidi - this.register) / 16)) : 0.5
    let heldProm = 0
    if (this.tuneMidi > 0 && total > 0) {
      const k = Math.round(36 * Math.log2(440 * Math.pow(2, (this.tuneMidi - 69) / 12) / this.cand[0]))
      let kS = 0
      for (let i = Math.max(0, k - 1); i <= Math.min(this.cand.length - 1, k + 1); i++) kS = Math.max(kS, tsal[i])
      heldProm = kS / (total * 0.2)
    }
    out[EA.melodyK] = this.tuneMidi > 0 ? Math.max(0, Math.min(1, (heldProm - 0.3) / 0.5)) * Math.max(0, Math.min(1, tonal * 1.5)) : 0
  }

  /** the key and mode of the last ~10 s: correlation with the Krumhansl-Kessler major and minor profiles */
  private keyMode(out: Float64Array): void {
    const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
    const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
    const corr = (prof: number[], tonic: number): number => {
      let mx = 0, my = 0; for (let i = 0; i < 12; i++) { mx += this.chromaLong[(i + tonic) % 12]; my += prof[i] }
      mx /= 12; my /= 12
      let sxy = 0, sxx = 0, syy = 0
      for (let i = 0; i < 12; i++) { const x = this.chromaLong[(i + tonic) % 12] - mx, y = prof[i] - my; sxy += x * y; sxx += x * x; syy += y * y }
      return sxx > 0 ? sxy / Math.sqrt(sxx * syy) : 0
    }
    let bMaj = -2, bMin = -2, kMaj = 0, kMin = 0
    for (let k = 0; k < 12; k++) { const a = corr(MAJ, k), b = corr(MIN, k); if (a > bMaj) { bMaj = a; kMaj = k } if (b > bMin) { bMin = b; kMin = k } }
    out[EA.mode] = Math.max(-1, Math.min(1, (bMaj - bMin) * 4))
    out[EA.key] = bMaj >= bMin ? kMaj : kMin
  }
}
