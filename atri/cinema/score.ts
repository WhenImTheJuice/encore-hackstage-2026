// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE SCORE: the film's sound, made as it plays (Web Audio, no files).
 *
 * Wind over an open field; the rush of a murmuration turning near you; a low
 * drone; a pad that swells through a minor progression as the flock gathers
 * round her light; a heartbeat that quickens; a riser; a breath of silence;
 * then the ignition, a deep boom under a bright major chord (the minor
 * progression resolves to its major: the lift you feel before you know why),
 * bells, and the flock rushing past.
 *
 * TIME. Everything is scheduled on the audio clock ahead of time, and the film
 * reads its time FROM that clock while sound is on, so picture and sound
 * cannot drift apart however the frames fall. The only live parts are the
 * wings, whose loudness and side follow the birds near the lens each frame.
 *
 * A listener's ears: it starts from silence, nothing is sudden except the
 * boom (which is deep, not sharp), and a limiter sits before the speakers.
 */

type AC = BaseAudioContext

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12)

export interface Cue { t: number; kind: string; arg?: number }

/** the heartbeat the picture also shows: pairs, quickening (seconds of film time) */
export function heartbeats(from: number, to: number): number[] {
  const out: number[] = []
  let t = from
  while (t < to) {
    out.push(t)
    if (t + 0.27 < to) out.push(t + 0.27)
    const k = (t - from) / Math.max(1, to - from)
    t += 1.18 - 0.52 * k
  }
  return out
}

export class Score {
  ctx: AC | null = null
  private master: GainNode | null = null
  private bus: GainNode | null = null
  private verb: ConvolverNode | null = null
  private wet: GainNode | null = null
  private noise: AudioBuffer | null = null
  private wings: { g: GainNode; p: StereoPannerNode; f: BiquadFilterNode } | null = null
  private nodes: AudioScheduledSourceNode[] = []
  /** audio time at film time 0 */
  private t0 = 0
  private volume: number
  private stopped = false

  constructor(volume: number) { this.volume = Math.max(0, Math.min(1, volume)) }

  /** start the sound (it may stay silent: a page that was never touched cannot play); `given` renders into
   *  another context (an OfflineAudioContext, to measure the score without speakers) */
  start(filmT: number, plan: (s: Score) => void, given?: BaseAudioContext): boolean {
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      const ctx = given ?? new Ctor({ latencyHint: 'playback' })
      this.ctx = ctx
      const lim = ctx.createDynamicsCompressor()
      lim.threshold.value = -12; lim.knee.value = 6; lim.ratio.value = 6; lim.attack.value = 0.003; lim.release.value = 0.22
      const master = ctx.createGain()
      master.gain.value = 0
      master.gain.setTargetAtTime(this.volume * 0.9, ctx.currentTime, 0.4)
      master.connect(lim); lim.connect(ctx.destination)
      this.master = master
      const bus = ctx.createGain(); bus.connect(master); this.bus = bus
      const verb = ctx.createConvolver(); verb.buffer = this.impulse(4.6)
      const wet = ctx.createGain(); wet.gain.value = 0.55
      verb.connect(wet); wet.connect(master)
      this.verb = verb; this.wet = wet
      this.noise = this.noiseBuf(4)
      this.t0 = ctx.currentTime + 0.12 - filmT
      plan(this)
      return ctx.state === 'running'
    } catch {
      this.ctx = null
      return false
    }
  }

  /** film time from the audio clock, or null while there is no running sound */
  time(): number | null {
    const c = this.ctx
    if (!c || c.state !== 'running' || this.stopped) return null
    return c.currentTime - this.t0
  }
  running(): boolean { return !!this.ctx && this.ctx.state === 'running' && !this.stopped }

  pause() { try { const c = this.ctx as AudioContext | null; if (c && 'close' in c) void c.suspend() } catch { /* ok */ } }
  resume() { try { const c = this.ctx as AudioContext | null; if (c && 'close' in c) void c.resume() } catch { /* ok */ } }

  /** the end, or a skip: everything fades over `over` seconds, then the context closes */
  fadeOut(over = 0.6) {
    const c = this.ctx, m = this.master
    if (!c || !m || this.stopped) return
    this.stopped = true
    const now = c.currentTime
    m.gain.cancelScheduledValues(now)
    m.gain.setValueAtTime(m.gain.value, now)
    m.gain.linearRampToValueAtTime(0, now + over)
    window.setTimeout(() => this.close(), (over + 0.3) * 1000)
  }
  close() {
    this.stopped = true
    for (const n of this.nodes) { try { n.stop() } catch { /* already */ } }
    this.nodes = []
    try { const c = this.ctx as AudioContext | null; if (c && 'close' in c) void c.close() } catch { /* ok */ }
    this.ctx = null
  }

  /** the wings near the lens: loudness 0..1 and side -1..1, every frame */
  setWings(level: number, pan: number) {
    const c = this.ctx, w = this.wings
    if (!c || !w || this.stopped) return
    const now = c.currentTime
    w.g.gain.setTargetAtTime(Math.min(0.32, level * 0.32), now, 0.12)
    w.p.pan.setTargetAtTime(Math.max(-0.9, Math.min(0.9, pan)), now, 0.2)
    w.f.frequency.setTargetAtTime(1400 + level * 1600, now, 0.2)
  }

  // ---------------------------------------------------------------- building blocks
  /** film time -> audio time */
  at(t: number) { return this.t0 + t }

  private impulse(sec: number): AudioBuffer {
    const c = this.ctx!
    const n = Math.floor(c.sampleRate * sec)
    const b = c.createBuffer(2, n, c.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch)
      let lp = 0
      for (let i = 0; i < n; i++) {
        const t = i / c.sampleRate
        // a dense tail that darkens as it decays (the air takes the highs first)
        const k = 0.35 + 0.6 * Math.exp(-t * 0.9)
        lp = lp + (Math.random() * 2 - 1 - lp) * k
        d[i] = lp * Math.exp(-t * 1.55) * (t < 0.012 ? t / 0.012 : 1)
      }
    }
    return b
  }
  private noiseBuf(sec: number): AudioBuffer {
    const c = this.ctx!
    const n = Math.floor(c.sampleRate * sec)
    const b = c.createBuffer(2, n, c.sampleRate)
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch)
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1
    }
    return b
  }
  private src(node: AudioScheduledSourceNode, t0: number, t1: number) {
    node.start(Math.max(this.ctx!.currentTime, t0))
    node.stop(Math.max(this.ctx!.currentTime + 0.01, t1))
    this.nodes.push(node)
  }
  private noiseSrc(t0: number, t1: number): AudioBufferSourceNode {
    const s = this.ctx!.createBufferSource()
    s.buffer = this.noise; s.loop = true
    s.loopStart = Math.random() * 3
    this.src(s, t0, t1)
    return s
  }
  /** a gain with a keyed envelope: [[film t, value], ...], linear between keys (keys already past are
   *  interpolated, so a film started part way through comes in at the right level) */
  private envGain(keys: [number, number][], out: AudioNode): GainNode {
    const c = this.ctx!
    const g = c.createGain()
    const now = c.currentTime
    const tNow = now - this.t0
    let v0 = keys[0][1]
    if (tNow >= keys[keys.length - 1][0]) v0 = keys[keys.length - 1][1]
    else for (let i = 1; i < keys.length; i++) {
      if (tNow <= keys[i][0]) {
        const [ta, va] = keys[i - 1], [tb, vb] = keys[i]
        v0 = tNow <= ta ? va : va + (vb - va) * ((tNow - ta) / Math.max(1e-6, tb - ta))
        break
      }
    }
    g.gain.setValueAtTime(tNow < keys[0][0] ? keys[0][1] : v0, now)
    for (const [t, v] of keys) { const at = this.at(t); if (at > now) g.gain.linearRampToValueAtTime(v, at) }
    g.connect(out)
    return g
  }
  private send(node: AudioNode, amount: number) {
    const s = this.ctx!.createGain(); s.gain.value = amount
    node.connect(s); s.connect(this.verb!)
  }

  // ---------------------------------------------------------------- the instruments
  /** wind over a field: band-passed noise breathing in gusts */
  wind(keys: [number, number][]) {
    const c = this.ctx!
    const t0 = this.at(keys[0][0]), t1 = this.at(keys[keys.length - 1][0]) + 0.1
    const n = this.noiseSrc(t0, t1)
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 480; bp.Q.value = 0.55
    const gust = c.createGain(); gust.gain.value = 0.75
    const lfo = c.createOscillator(); lfo.frequency.value = 0.09
    const lfoG = c.createGain(); lfoG.gain.value = 0.28
    lfo.connect(lfoG); lfoG.connect(gust.gain)
    const lfo2 = c.createOscillator(); lfo2.frequency.value = 0.061
    const lfo2G = c.createGain(); lfo2G.gain.value = 210
    lfo2.connect(lfo2G); lfo2G.connect(bp.frequency)
    this.src(lfo, t0, t1); this.src(lfo2, t0, t1)
    const g = this.envGain(keys, this.bus!)
    n.connect(bp); bp.connect(gust); gust.connect(g)
    // the high air
    const n2 = this.noiseSrc(t0, t1)
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 5200
    const g2 = this.envGain(keys.map(([t, v]) => [t, v * 0.12] as [number, number]), this.bus!)
    n2.connect(hp); hp.connect(g2)
    this.send(g, 0.25)
  }

  /** the rush of wings: live from the birds near the lens (setWings) */
  wingsBed(from: number, to: number) {
    const c = this.ctx!
    const n = this.noiseSrc(this.at(from), this.at(to))
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8
    const am = c.createGain(); am.gain.value = 0.7
    // the flutter: thousands of wingbeats blur into a fast, uneven tremble
    const fl = c.createOscillator(); fl.type = 'triangle'; fl.frequency.value = 17
    const flG = c.createGain(); flG.gain.value = 0.3
    fl.connect(flG); flG.connect(am.gain)
    this.src(fl, this.at(from), this.at(to))
    const g = c.createGain(); g.gain.value = 0
    const p = c.createStereoPanner()
    n.connect(f); f.connect(am); am.connect(g); g.connect(p); p.connect(this.bus!)
    this.send(p, 0.3)
    this.wings = { g, p, f }
  }

  /** a low drone of the given notes */
  drone(notes: number[], keys: [number, number][], cutoff = 380) {
    const c = this.ctx!
    const t0 = this.at(keys[0][0]), t1 = this.at(keys[keys.length - 1][0]) + 0.1
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = 0.4
    const g = this.envGain(keys, this.bus!)
    lp.connect(g)
    notes.forEach((m, i) => {
      const o = c.createOscillator(); o.type = i === 0 ? 'sine' : 'triangle'
      o.frequency.value = midi(m)
      o.detune.value = (i % 2 ? 4 : -3)
      const og = c.createGain(); og.gain.value = i === 0 ? 0.9 : 0.42
      o.connect(og); og.connect(lp)
      this.src(o, t0, t1)
    })
    this.send(g, 0.3)
  }

  /**
   * a pad: each chord [film t, notes] crossfades into the next; the filter follows `bright` keys
   * ([film t, cutoff Hz]); `level` keys the whole pad's loudness
   */
  pad(chords: [number, number[]][], end: number, bright: [number, number][], level: [number, number][], verb = 0.65) {
    const c = this.ctx!
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7
    lp.frequency.value = bright[0][1]
    const now = c.currentTime
    for (const [t, hz] of bright) { const a = this.at(t); if (a >= now) lp.frequency.exponentialRampToValueAtTime(Math.max(40, hz), a) }
    const g = this.envGain(level, this.bus!)
    lp.connect(g)
    this.send(g, verb)
    chords.forEach(([t, notes], ci) => {
      const tEnd = ci + 1 < chords.length ? chords[ci + 1][0] : end
      const a0 = this.at(t), a1 = this.at(tEnd)
      const cg = c.createGain(); cg.gain.value = 0
      cg.gain.setValueAtTime(0, Math.max(now, a0 - 0.05))
      cg.gain.linearRampToValueAtTime(1, Math.max(now, a0 + 0.9))
      cg.gain.setValueAtTime(1, Math.max(now + 0.01, a1 - 0.2))
      cg.gain.linearRampToValueAtTime(0, Math.max(now + 0.02, a1 + 0.7))
      cg.connect(lp)
      for (const m of notes) {
        for (const det of [-7, 6]) {
          const o = c.createOscillator(); o.type = 'sawtooth'
          o.frequency.value = midi(m); o.detune.value = det + (Math.random() - 0.5) * 3
          const og = c.createGain(); og.gain.value = 0.022 * (m < 48 ? 1.2 : 1)
          o.connect(og); og.connect(cg)
          this.src(o, a0 - 0.05, a1 + 0.8)
        }
      }
    })
  }

  /** a heartbeat thump at each film time */
  beats(times: number[], level = 0.5) {
    const c = this.ctx!
    const now = c.currentTime
    for (const [i, t] of times.entries()) {
      const a = this.at(t)
      if (a < now) continue
      const o = c.createOscillator(); o.type = 'sine'
      const v = i % 2 ? 0.72 : 1
      o.frequency.setValueAtTime(64, a); o.frequency.exponentialRampToValueAtTime(36, a + 0.14)
      const g = c.createGain(); g.gain.setValueAtTime(0, a)
      g.gain.linearRampToValueAtTime(level * v, a + 0.005)
      g.gain.exponentialRampToValueAtTime(0.0008, a + 0.32)
      o.connect(g); g.connect(this.bus!)
      this.src(o, a, a + 0.36)
      // the soft click that gives it its edge
      const n = this.noiseSrc(a, a + 0.04)
      const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700
      const ng = c.createGain(); ng.gain.setValueAtTime(0, a); ng.gain.linearRampToValueAtTime(0.05 * v, a + 0.003); ng.gain.exponentialRampToValueAtTime(0.0005, a + 0.035)
      n.connect(lp); lp.connect(ng); ng.connect(this.bus!)
    }
  }

  /** high glassy partials that shimmer (the shell forming) */
  shimmer(notes: number[], keys: [number, number][]) {
    const c = this.ctx!
    const t0 = this.at(keys[0][0]), t1 = this.at(keys[keys.length - 1][0]) + 0.1
    const g = this.envGain(keys, this.bus!)
    this.send(g, 0.9)
    notes.forEach((m, i) => {
      const o = c.createOscillator(); o.type = 'sine'; o.frequency.value = midi(m)
      const tr = c.createGain(); tr.gain.value = 0.5
      const lfo = c.createOscillator(); lfo.frequency.value = 4.3 + i * 1.7
      const lg = c.createGain(); lg.gain.value = 0.45
      lfo.connect(lg); lg.connect(tr.gain)
      o.connect(tr); tr.connect(g)
      this.src(o, t0, t1); this.src(lfo, t0, t1)
    })
  }

  /** the riser: noise climbing through a rising high-pass, a rising tone; cut dead at `to` */
  riser(from: number, to: number, level = 0.22) {
    const c = this.ctx!
    const a0 = this.at(from), a1 = this.at(to)
    const n = this.noiseSrc(a0, a1 + 0.05)
    const hp = c.createBiquadFilter(); hp.type = 'bandpass'; hp.Q.value = 1.4
    hp.frequency.setValueAtTime(260, a0); hp.frequency.exponentialRampToValueAtTime(7000, a1)
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, a0); g.gain.exponentialRampToValueAtTime(level, a1 - 0.02); g.gain.linearRampToValueAtTime(0, a1 + 0.02)
    n.connect(hp); hp.connect(g); g.connect(this.bus!)
    this.send(g, 0.4)
    const o = c.createOscillator(); o.type = 'sine'
    o.frequency.setValueAtTime(midi(45), a0); o.frequency.exponentialRampToValueAtTime(midi(81), a1)
    const og = c.createGain(); og.gain.setValueAtTime(0.0001, a0); og.gain.exponentialRampToValueAtTime(level * 0.3, a1 - 0.02); og.gain.linearRampToValueAtTime(0, a1 + 0.02)
    o.connect(og); og.connect(this.bus!)
    this.src(o, a0, a1 + 0.05)
  }

  /** the ignition's body: a deep falling boom and the air it moves */
  boom(t: number, level = 0.95) {
    const c = this.ctx!
    const a = this.at(t)
    if (a < c.currentTime) return
    const o = c.createOscillator(); o.type = 'sine'
    o.frequency.setValueAtTime(84, a); o.frequency.exponentialRampToValueAtTime(27, a + 2.2)
    const g = c.createGain(); g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(level, a + 0.008); g.gain.setTargetAtTime(0, a + 0.05, 0.85)
    o.connect(g); g.connect(this.bus!)
    this.src(o, a, a + 5)
    const o2 = c.createOscillator(); o2.type = 'triangle'
    o2.frequency.setValueAtTime(168, a); o2.frequency.exponentialRampToValueAtTime(50, a + 0.6)
    const g2 = c.createGain(); g2.gain.setValueAtTime(0, a); g2.gain.linearRampToValueAtTime(level * 0.25, a + 0.004); g2.gain.setTargetAtTime(0, a + 0.02, 0.18)
    o2.connect(g2); g2.connect(this.bus!)
    this.src(o2, a, a + 1.5)
    const n = this.noiseSrc(a, a + 3)
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'
    lp.frequency.setValueAtTime(2600, a); lp.frequency.exponentialRampToValueAtTime(220, a + 2.4)
    const ng = c.createGain(); ng.gain.setValueAtTime(0, a); ng.gain.linearRampToValueAtTime(level * 0.42, a + 0.01); ng.gain.setTargetAtTime(0, a + 0.05, 0.55)
    n.connect(lp); lp.connect(ng); ng.connect(this.bus!)
    this.send(ng, 0.7)
    this.send(g, 0.25)
  }

  /** a struck bell (two-operator FM: glassy, inharmonic, long) */
  bell(t: number, note: number, level = 0.12, decay = 3.6, pan = 0) {
    const c = this.ctx!
    const a = this.at(t)
    if (a < c.currentTime) return
    const f = midi(note)
    const car = c.createOscillator(); car.type = 'sine'; car.frequency.value = f
    const mod = c.createOscillator(); mod.type = 'sine'; mod.frequency.value = f * 3.51
    const mg = c.createGain()
    mg.gain.setValueAtTime(f * 2.2, a); mg.gain.exponentialRampToValueAtTime(f * 0.08, a + decay * 0.6)
    mod.connect(mg); mg.connect(car.frequency)
    const g = c.createGain(); g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(level, a + 0.004); g.gain.exponentialRampToValueAtTime(0.0003, a + decay)
    const p = c.createStereoPanner(); p.pan.value = pan
    car.connect(g); g.connect(p); p.connect(this.bus!)
    this.send(p, 0.85)
    this.src(car, a, a + decay + 0.1); this.src(mod, a, a + decay + 0.1)
  }

  /** the flock rushing past: noise sweeping down and across */
  whoosh(t: number, dur: number, level = 0.26, panFrom = -0.8, panTo = 0.8) {
    const c = this.ctx!
    const a = this.at(t)
    if (a < c.currentTime) return
    const n = this.noiseSrc(a, a + dur + 0.2)
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9
    bp.frequency.setValueAtTime(3200, a); bp.frequency.exponentialRampToValueAtTime(520, a + dur)
    const g = c.createGain(); g.gain.setValueAtTime(0, a); g.gain.linearRampToValueAtTime(level, a + dur * 0.22); g.gain.exponentialRampToValueAtTime(0.0005, a + dur)
    const p = c.createStereoPanner(); p.pan.setValueAtTime(panFrom, a); p.pan.linearRampToValueAtTime(panTo, a + dur)
    n.connect(bp); bp.connect(g); g.connect(p); p.connect(this.bus!)
    this.send(p, 0.35)
  }

  /** bring the reverb's level in or out (the held breath before the ignition is mostly its tail) */
  verbLevel(t: number, v: number) {
    const w = this.wet, c = this.ctx
    if (!w || !c) return
    const a = this.at(t)
    if (a < c.currentTime) return
    w.gain.linearRampToValueAtTime(v, a)
  }
}
