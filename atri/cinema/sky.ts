// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE SKY OF THE HOUR. The film is shot at the time you open the app: the
 * dark before dawn, the dawn, a morning, the middle of the day, the gold of
 * late afternoon, dusk, the blue hour, night. Keys every few hours, blended
 * between, so 18:40 is not 19:00 and nothing jumps at the hour.
 *
 * The sun (or the moon) is placed behind her and a little to one side of the
 * camera's line, low when it can be: a murmuration is a thing seen against
 * the light, and she is lit from behind like everything else in the frame.
 */
import { hex3, lerp, mix3 } from './curve'

export interface SkyLook {
  zen: number[]; mid: number[]; hor: number[]
  sun: number[]
  /** degrees above the horizon, and radians round from the camera's line (+ to the right) */
  sunElev: number; sunAz: number
  /** angular radius of the disc (radians; 0 = not drawn), 1 = it is the moon */
  disc: number; moon: number
  cloud: number[]; cover: number; cloudLight: number
  haze: number; stars: number
  ground: number[]
  /** the birds: their silhouette, the haze that takes them in the distance, daylight on them */
  ink: number[]; hazeCol: number[]; daylight: number
  /** how bright the film is allowed to get (night films are darker) */
  exposure: number
  /** words for the hour (the caption) */
  words: string
}

type K = [number, Omit<SkyLook, 'words'> & { words: string }]

const N = (h: string) => hex3(h)
const KEYS: K[] = [
  [0, { zen: N('#03050d'), mid: N('#080d1e'), hor: N('#18213f'), sun: N('#c3cff0'), sunElev: 26, sunAz: -0.38, disc: 0.0062, moon: 1,
    cloud: N('#0c1122'), cover: 0.32, cloudLight: 0.55, haze: 0.4, stars: 1, ground: N('#020308'), ink: N('#03040a'), hazeCol: N('#141b33'), daylight: 0.12, exposure: 1, words: 'night' }],
  [4.8, { zen: N('#050819'), mid: N('#11183a'), hor: N('#2c3263'), sun: N('#c6b8e6'), sunElev: 18, sunAz: -0.42, disc: 0.0062, moon: 1,
    cloud: N('#141a35'), cover: 0.34, cloudLight: 0.5, haze: 0.45, stars: 0.75, ground: N('#03040a'), ink: N('#04050c'), hazeCol: N('#232a52'), daylight: 0.16, exposure: 1, words: 'before dawn' }],
  [6.4, { zen: N('#12204a'), mid: N('#4c4b7f'), hor: N('#f3a27f'), sun: N('#ffc39a'), sunElev: 0.9, sunAz: -0.22, disc: 0.0046, moon: 0,
    cloud: N('#3a3152'), cover: 0.44, cloudLight: 1, haze: 0.62, stars: 0.12, ground: N('#0b0814'), ink: N('#07050c'), hazeCol: N('#b4807a'), daylight: 0.35, exposure: 1, words: 'dawn' }],
  [8.8, { zen: N('#3a6cb0'), mid: N('#8db2da'), hor: N('#f4dbc4'), sun: N('#ffe4bd'), sunElev: 13, sunAz: -0.26, disc: 0.0046, moon: 0,
    cloud: N('#a59db1'), cover: 0.4, cloudLight: 0.9, haze: 0.45, stars: 0, ground: N('#1f1d28'), ink: N('#100f15'), hazeCol: N('#c9c4cc'), daylight: 0.8, exposure: 0.96, words: 'morning' }],
  [12.5, { zen: N('#2a66b2'), mid: N('#74a7dc'), hor: N('#d2e4f2'), sun: N('#fff4dc'), sunElev: 40, sunAz: 0.3, disc: 0.0046, moon: 0,
    cloud: N('#c6d0de'), cover: 0.36, cloudLight: 0.75, haze: 0.35, stars: 0, ground: N('#27313c'), ink: N('#141921'), hazeCol: N('#b7cbe0'), daylight: 1, exposure: 0.94, words: 'afternoon' }],
  [16.6, { zen: N('#2b5897'), mid: N('#86a3c8'), hor: N('#f2c99b'), sun: N('#ffd69b'), sunElev: 12, sunAz: 0.26, disc: 0.0046, moon: 0,
    cloud: N('#958ba0'), cover: 0.42, cloudLight: 0.95, haze: 0.45, stars: 0, ground: N('#1d1a23'), ink: N('#0e0c11'), hazeCol: N('#d2b9a6'), daylight: 0.85, exposure: 0.96, words: 'late afternoon' }],
  [19.1, { zen: N('#101b40'), mid: N('#40295c'), hor: N('#f27a44'), sun: N('#ffb168'), sunElev: 1.2, sunAz: 0.22, disc: 0.0046, moon: 0,
    cloud: N('#2b1f3c'), cover: 0.46, cloudLight: 1, haze: 0.62, stars: 0.05, ground: N('#0a0611'), ink: N('#06040a'), hazeCol: N('#a5604f'), daylight: 0.4, exposure: 1, words: 'dusk' }],
  [20.6, { zen: N('#070d26'), mid: N('#17214c'), hor: N('#3e4072'), sun: N('#e09e7b'), sunElev: -4, sunAz: 0.18, disc: 0, moon: 0,
    cloud: N('#1a1f3e'), cover: 0.4, cloudLight: 0.6, haze: 0.5, stars: 0.5, ground: N('#04050c'), ink: N('#03040a'), hazeCol: N('#2e3462'), daylight: 0.18, exposure: 1, words: 'evening' }],
  [22.4, { zen: N('#03050d'), mid: N('#080d1e'), hor: N('#18213f'), sun: N('#c3cff0'), sunElev: 24, sunAz: 0.36, disc: 0.0062, moon: 1,
    cloud: N('#0c1122'), cover: 0.32, cloudLight: 0.55, haze: 0.4, stars: 1, ground: N('#020308'), ink: N('#03040a'), hazeCol: N('#141b33'), daylight: 0.12, exposure: 1, words: 'night' }],
  [24, { zen: N('#03050d'), mid: N('#080d1e'), hor: N('#18213f'), sun: N('#c3cff0'), sunElev: 26, sunAz: -0.38, disc: 0.0062, moon: 1,
    cloud: N('#0c1122'), cover: 0.32, cloudLight: 0.55, haze: 0.4, stars: 1, ground: N('#020308'), ink: N('#03040a'), hazeCol: N('#141b33'), daylight: 0.12, exposure: 1, words: 'night' }],
]

export function skyAt(hour: number): SkyLook {
  const h = ((hour % 24) + 24) % 24
  let i = 0
  while (i < KEYS.length - 2 && KEYS[i + 1][0] <= h) i++
  const [h0, a] = KEYS[i], [h1, b] = KEYS[i + 1]
  const k0 = Math.max(0, Math.min(1, (h - h0) / Math.max(1e-6, h1 - h0)))
  // an ease, so the hours near a key hold its look and the change happens between
  const k = k0 * k0 * (3 - 2 * k0)
  const m3 = (x: number[], y: number[]) => mix3(x, y, k)
  // a moon and a sun are not blended: whichever the nearer key has
  const near = k < 0.5 ? a : b
  return {
    zen: m3(a.zen, b.zen), mid: m3(a.mid, b.mid), hor: m3(a.hor, b.hor), sun: m3(a.sun, b.sun),
    sunElev: lerp(a.sunElev, b.sunElev, k),
    // the moon swaps sides with the sun across midnight: do not sweep it across the frame
    sunAz: a.moon !== b.moon ? near.sunAz : lerp(a.sunAz, b.sunAz, k),
    disc: near.disc, moon: near.moon,
    cloud: m3(a.cloud, b.cloud), cover: lerp(a.cover, b.cover, k), cloudLight: lerp(a.cloudLight, b.cloudLight, k),
    haze: lerp(a.haze, b.haze, k), stars: lerp(a.stars, b.stars, k), ground: m3(a.ground, b.ground),
    ink: m3(a.ink, b.ink), hazeCol: m3(a.hazeCol, b.hazeCol), daylight: lerp(a.daylight, b.daylight, k),
    exposure: lerp(a.exposure, b.exposure, k), words: near.words,
  }
}

/** a direction from elevation (degrees) and azimuth (radians, from the camera's line towards -z) */
export function dirOf(elevDeg: number, az: number): [number, number, number] {
  const e = (elevDeg * Math.PI) / 180
  return [Math.sin(az) * Math.cos(e), Math.sin(e), -Math.cos(az) * Math.cos(e)]
}
