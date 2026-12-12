// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * AUTO: every visualiser setting tuned to the song as it plays.
 *
 * The owner, on 1.27.1: "for some songs, different settings can be used so the sphere reacts visually way better. I
 * want an option where each setting is actively being modified to match the song, so I don't have to go onto
 * settings each time." What he was doing by hand is what MilkDrop does for every preset: it reads bass, mid and treb
 * against their own long-term average ("1 is normal; above ~1.3 is loud"), so every song uses the whole range.
 *
 * Measured on 58 real songs (scripts/viz/eval.mjs, CHANNELS typical peak): a channel's typical peak varies ~10x
 * between songs. The mountains peak around 0.13-0.5 on piano and 1.6-1.9 on phonk (where the soft limit at 2.3 is
 * close: she reads as chaos), her size swings 0.16 against 0.55, the spin 0.11 against 0.74 rad/s. So each channel's
 * typical peak is followed (a peak follower that falls over 3 s, averaged over ~10 s of music), and its slider is
 * multiplied by (the 58 songs' median / this song's typical peak)^0.5, between 0.6x and 1.8x.
 *
 * HALFWAY ON PURPOSE: a square root moves each song only halfway toward the middle. A ballad still moves less than a
 * club track (the owner has asked for that before: "chill music shouldn't move like club"); it just stops being
 * nearly still, and phonk stops pinning her at the limit. Slow on purpose: the gains move over seconds, never with a
 * beat, so nothing pumps. The sliders stay what they are -- the listener's taste, on top of Auto.
 *
 * The follower measures the drive's OUTPUT, which already carries the gain, so the gain is divided back out to know
 * the song's own level (otherwise it would chase itself). A song that starts after a silence starts from 1x.
 */
import type { DriveOut } from './audioDrive'
import type { Viz } from './theme'

type Key = 'terrain' | 'growth' | 'beat' | 'shimmer' | 'spin'

/** the median typical peak of each channel over the 58 test songs (eval.mjs, 2026-11-09) */
const TARGET: Record<Key, number> = { terrain: 1.22, growth: 0.376, beat: 0.293, shimmer: 0.246, spin: 0.602 }
/** what each channel is read from */
const READ: Record<Key, (d: DriveOut) => number> = {
  terrain: (d) => d.terrain,
  growth: (d) => d.growth - 1,
  beat: (d) => d.pop,
  shimmer: (d) => d.shimmer,
  // the spin slider sets how fast her surface pattern travels (Sphere.tsx: (busy * 0.66 + level * 0.40) * spin)
  spin: (d) => d.busy * 0.66 + d.level * 0.40,
}
const KEYS = Object.keys(TARGET) as Key[]
const LO = 0.6, HI = 1.8
/** below this a channel has nothing to say on this song (piano's treble): its gain is left alone */
const FLOOR: Record<Key, number> = { terrain: 0.03, growth: 0.02, beat: 0.02, shimmer: 0.04, spin: 0.03 }

export class AutoViz {
  private readonly peak: Record<Key, number> = { terrain: 0, growth: 0, beat: 0, shimmer: 0, spin: 0 }
  private readonly typ: Record<Key, number> = { terrain: 0, growth: 0, beat: 0, shimmer: 0, spin: 0 }
  private readonly gain: Record<Key, number> = { terrain: 1, growth: 1, beat: 1, shimmer: 1, spin: 1 }
  private heard = 0
  private quiet = 99
  private readonly eff: Viz = {} as Viz

  /** the settings the drive should use now: the listener's, with Auto's gains on top (or as they are, Auto off) */
  apply(vz: Viz): Viz {
    if (vz.auto === false) return vz
    Object.assign(this.eff, vz)
    for (const k of KEYS) (this.eff as unknown as Record<string, number>)[k] = (vz[k] ?? 1) * this.gain[k]
    return this.eff
  }

  /** what the drive did with them this frame */
  observe(d: DriveOut | null, dt: number, audioOn: boolean, vz: Viz): void {
    const playing = audioOn && !!d && d.level > 0.04
    if (!playing) {
      this.quiet += dt
      // a song that starts after a silence starts from 1x (its own level is unknown)
      if (this.quiet > 3) {
        const f = Math.exp(-dt / 2)
        for (const k of KEYS) { this.gain[k] = 1 + (this.gain[k] - 1) * f; this.typ[k] *= f; this.peak[k] *= f }
        this.heard = 0
      }
      return
    }
    this.quiet = 0
    this.heard += dt
    for (const k of KEYS) {
      // the song's own level: the output, with this channel's current Auto gain divided back out
      const v = READ[k](d!) / Math.max(0.05, this.gain[k])
      this.peak[k] = Math.max(v, this.peak[k] * Math.exp(-dt / 3))
      // the typical peak, over ~10 s (faster at first, so a new song is read within a few seconds)
      const tau = Math.min(10, 2 + this.heard)
      this.typ[k] += (this.peak[k] - this.typ[k]) * (1 - Math.exp(-dt / tau))
      if (this.heard < 2 || this.typ[k] < FLOOR[k] || vz.auto === false) continue
      const want = Math.max(LO, Math.min(HI, Math.sqrt(TARGET[k] / this.typ[k])))
      this.gain[k] += (want - this.gain[k]) * (1 - Math.exp(-dt / 4))
    }
  }

  /** for the probes: the gains in use */
  gains(): Record<Key, number> { return { ...this.gain } }
}
