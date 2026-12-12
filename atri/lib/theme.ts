// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { DEFAULT_CINEMA, cleanCinema, type CinemaCfg } from '../cinema/policy'
import { useCallback, useEffect, useRef, useState } from 'react'

// Live visualiser tuning. All multipliers default to 1.0 (= the built-in feel);
// zoomSmooth is the camera-zoom easing time in seconds. Read every frame by the
// sphere, so dragging a slider changes the feel instantly -- no rebuild.
export interface Viz {
  sensitivity: number // gain on incoming audio levels (0.3..3)
  terrain: number     // how BIG the bass mountains grow (0 = off .. 2.5)
  terrainSpeed: number// how fast the mountains flow/evolve (0.2 slow .. 2.5 fast)
  beat: number        // beat-eruption strength (0..2.5)
  growth: number      // how much the whole sphere swells (0..2.5)
  shimmer: number     // treble surface shimmer (0..2.5)
  spin: number        // INTERNAL spin: how fast the surface pattern travels (0..2.5)
  /** EXTERNAL spin: the whole body turning. ON at 1.00x by default, asked
   *  for directly. It was off on the reasoning that watching a spinning ball
   *  is not watching a song -- which was true of the old constant-rate spin
   *  and is not true of what it is now: signed, paced by the music, kicked by
   *  the beat, steered by the bassline, and reversing through a stop on a
   *  section change. */
  spinExternal: number
  /** How hard the body punches on the beat (0..2.5). */
  punch: number
  /** Sound-class reactions: cymbal wash, struck-tone sparkle, pad bloom,
   *  build tension, drop impact, harmony colour. One switch each so anyone
   *  can have exactly the visualiser they want. */
  fxWash: boolean
  fxSparkle: boolean
  fxGrain: boolean
  /** 808 slides and moving basslines drag the terrain. */
  fxSlide: boolean
  /** A fuller arrangement covers more of her. */
  fxFullness: boolean
  /** Punchy productions get sharper spikes than squashed ones. */
  fxCrest: boolean
  /** The mountains move to WHERE the bass note is, and take their shape from
   *  it. Off, they keep one layout and only rise and fall. */
  fxNoteShape: boolean
  /** The body turns around when the song changes section or drops. */
  fxSpinTurn: boolean
  fxBloom: boolean
  fxTension: boolean
  fxImpact: boolean
  fxHarmonyColor: boolean
  fxTimbreColor: boolean
  fxStereoWidth: boolean
  /** THE DANCE (lib/dance.ts): her whole body moving with the beat -- bouncing into it, swaying, nodding on the
   *  backbeat, holding in a break. 1 = as the song moves; 0 = still; 2 = wild. */
  dance: number
  /** PICTURE TIMING, seconds (+ = later): for an output (a Bluetooth headset) whose real delay is not the one it reports;
   *  0 = as reported */
  syncOffset: number
  /** AUTO (lib/autoViz.ts): the mountains, size, beat, shimmer and spin tuned to each song as it plays; the sliders
   *  stay as the listener's taste on top */
  auto: boolean
  glow: number        // glow / rim / peak emission (0..2.5)
  voice: number       // speech ripple strength around the equator (0..2)
  zoomSmooth: number  // scroll-zoom easing seconds (0.02 snappy .. 0.4 slow)
}

export const DEFAULT_VIZ: Viz = {
  sensitivity: 1, terrain: 1, terrainSpeed: 1, beat: 1, growth: 1, shimmer: 1,
  spin: 1, glow: 1, voice: 1, dance: 1, syncOffset: 0, auto: true,
  spinExternal: 1,      // see Viz.spinExternal
  punch: 1,
  fxWash: true, fxSparkle: true, fxGrain: true, fxBloom: true, fxTension: true,
  fxSlide: true, fxFullness: true, fxCrest: true,
  fxNoteShape: true, fxSpinTurn: true,
  fxImpact: true, fxHarmonyColor: true, fxTimbreColor: true, fxStereoWidth: true,
  zoomSmooth: 0.1,
}

// Render quality for the sphere. 'auto' starts at high and steps the render
// resolution down/up based on measured frame times, so low-end devices stay
// smooth without anyone touching a setting.
export type Quality = 'auto' | 'high' | 'medium' | 'low'

export interface Theme {
  accent: string // hex, the UI accent (default gold)
  sphere: string // hex, the sphere's primary colour
  /** Deprecated, ignored. The background always equals the ink tokens now
      (declared background = rendered background, one value everywhere). The
      field survives in the type only so the unconverted Settings slider still
      compiles; delete it together with that slider. */
  darkness: number
  bgPreset: string // preset id, or 'custom'
  bgCustom: string // data URL when bgPreset === 'custom'
  moodSphere: boolean // colour the sphere by her current mood (if mood plugin present)
  /** Deprecated, ignored, never persisted again. The UI accent does not follow
      her mood: colour in an instrument is a promise (signal means live, active,
      the action) and a hue that drifts with mood breaks it. Mood colour reaches
      ONLY the sphere, via moodColor(). Optional so unconverted pages that still
      read it compile; load() strips any stored value. Delete together with the
      Settings toggle. */
  moodAccent?: boolean
  toolPopups: boolean // show the tool-call pop-up animations on Home
  popupFadeSec: number // how slowly a tool pop-up fades out (seconds)
  sphereDesign: SphereDesign // which sphere look to render
  /** How lively she is at rest, 0..1: the pace of her surface and how much of
   *  her is signalling. Read every frame by whichever body is drawn. */
  sphereActivity: number
  autonomousMode: boolean // sphere reacts to her actions + autonomous idle
  fx: SphereFx // optional sphere effects
  /** The Theater: the stage Home becomes while music plays (v5; replaced the
   *  old fullscreen screen effects -- aura, shockwaves, streaks, embers). */
  theater: TheaterCfg
  /** The opening films (cinema/): when the awakening plays, the short one, the sound. */
  cinema: CinemaCfg
  /** Home widgets the account placed (app only): owned widget item ids and
   *  where they sit, as fractions of the Home area. */
  homeWidgets: { id: string; x: number; y: number }[]
  viz: Viz // live visualiser tuning
  avatarMode: AvatarMode // 'sphere' (default) | 'vrm' character | 'live2d' (soon)
  quality: Quality // sphere render quality (auto-adaptive by default)
  /** How many members her cluster is built from. Every member pulls a swarm and
   *  a set of connections with it, so this is the density of the whole sky. */
  clusterHubs: number
  /** The colour of the marks that carry her structure. 'auto' follows the
   *  ground (near-white on a dark one, near-black on a light one); a hex pins
   *  it. Reset returns to 'auto'. */
  clusterInk: string
}

// What the home view shows. 'sphere' = the energy visualiser; 'vrm' = a 3D
// VRChat/VRoid humanoid (.vrm); 'live2d' is reserved for a follow-up. The
// actual model file lives on the server (see lib/avatar.ts), not in the theme.
export type AvatarMode = 'sphere' | 'vrm' | 'live2d'

// Optional sphere effects, each independently toggleable (some people won't
// want them). Read every frame by the sphere, so flipping one is instant.
// NB: every NEW effect defaults OFF and is a no-op in the shader when off, so
// the sphere looks identical until you opt in.
export interface SphereFx {
  bloom: boolean        // TRUE post-process bloom (glowing light bleed)
  bloomStrength: number // 0.3 .. 2.5
  trails: boolean       // afterimage motion trails
  liquid: boolean       // gooey metaball-like surface
  emotionMorph: boolean // shape sharpens/softens with her mood
  lipSync: boolean      // surface flutters while she's talking

  // --- interaction ---
  pokeRipple: boolean   // click sends a ripple OUT from the point you touched
  cursorGravity: boolean// the surface bulges toward your cursor when you hover
  tendril: boolean      // grab + pull an elastic tendril out of the surface
  flickSpin: boolean    // flick to spin; it keeps spinning with momentum
  // --- personality ---
  gaze: boolean         // two abstract light-glints that track your cursor
  perkUp: boolean       // brightens / leans in while you're typing
  moodBody: boolean     // emotion drives signature motion (anger spikes, calm breath)
  heartbeat: boolean    // a soft heartbeat pulse; faster when she's excited
  // --- technical ---
  glassCore: boolean    // a glowing inner nucleus visible through a glassier shell
  spatialAudio: boolean // bass->bottom, mids->middle, treble->top of the body
  audioColor: boolean   // her colour shifts with the sound, reverting when it stops
  lightBleed: boolean   // her colour bleeds softly into the page behind her
  // --- brain-driven ---
  thinkingSurge: boolean // while she reads + thinks, the surface comes ALIVE
  circuitry: boolean    // flowing data-lines across the surface while thinking
  connectionPulse: boolean // a pulse each time a message lands (she's alive)
  memoryFlare: boolean  // faint memory "stars" that glimmer on the surface
  // --- celestial ---
  moons: boolean        // tiny glowing satellites orbiting her like moons
  supernova: boolean    // double-click: a blinding burst that blooms + settles
}

export const DEFAULT_FX: SphereFx = {
  bloom: true, bloomStrength: 0.7, trails: false, liquid: false,
  emotionMorph: true, lipSync: true,
  pokeRipple: false, cursorGravity: false, tendril: false, flickSpin: false,
  gaze: false, perkUp: false, moodBody: false, heartbeat: false,
  glassCore: false, spatialAudio: false, audioColor: false, lightBleed: false,
  thinkingSurge: false, circuitry: false, connectionPulse: false, memoryFlare: false,
  moons: false, supernova: false,
}

/** The Theater (home/theater). Which SHOW plays is a cosmetic (the equipped
 *  Theater show in the app, the free Curtain Call otherwise); these are how. */
export interface TheaterCfg {
  on: boolean            // Home becomes a stage while music plays
  intensity: number      // 0.3..1: how big the show gets
  immersiveOnly: boolean // only when Home is in immersive mode
}
export const DEFAULT_THEATER: TheaterCfg = { on: true, intensity: 0.85, immersiveOnly: false }

export type SphereDesign = 'cluster' | 'orb' | 'nebula' | 'wireframe' | 'crystal' | 'plasma' | 'dots'

export const SPHERE_DESIGNS: { id: SphereDesign; label: string; desc: string }[] = [
  // The cluster is the front page's engraved body, drawn on whichever ground
  // the dashboard is printed on. It is the default because it is HER: the same
  // web of members and eleven thousand marks that the site is built around.
  // 'orb' is deliberately NOT offered. It stays in the SphereDesign union and in
  // the renderer so an account that already chose it keeps working, but it is
  // not something anyone can pick any more.
  // The plasma orb is the default: it is the body the public site opens on,
  // so the app opens on the same one.
  { id: 'plasma', label: 'Plasma', desc: 'iridescent shifting energy (default)' },
  { id: 'cluster', label: 'Cluster', desc: 'her engraved body: a web of members, cut in ink' },
  { id: 'nebula', label: 'Nebula', desc: 'soft organic blob with glowing peaks (the original)' },
  { id: 'wireframe', label: 'Wireframe', desc: 'glowing tech mesh of light' },
  { id: 'crystal', label: 'Crystal', desc: 'faceted low-poly gem' },
  { id: 'dots', label: 'Star', desc: 'a churning plasma star (turn on Bloom!)' },
]

export const DEFAULT_THEME: Theme = {
  accent: '#8C580B',
  sphere: '#C29133',
  darkness: 50,
  bgPreset: 'plain',
  bgCustom: '',
  // OFF by default. With it on, the colour you picked was replaced by whatever
  // she happened to feel, so "her colour" in Settings appeared not to work at
  // all. It is a real feature and it stays a switch; it is just not the thing
  // that happens before you ask for it.
  moodSphere: false,
  toolPopups: true,
  popupFadeSec: 1.4,
  sphereDesign: 'plasma',
  sphereActivity: 0.45,
  autonomousMode: false,
  fx: DEFAULT_FX,
  theater: DEFAULT_THEATER,
  cinema: DEFAULT_CINEMA,
  homeWidgets: [],
  viz: DEFAULT_VIZ,
  avatarMode: 'sphere',
  quality: 'auto',
  clusterHubs: 78,
  clusterInk: 'auto',
}

// Emotional valence in [-1, 1] -- positive feelings read "up", negative "down".
// Used by the Vitals mood graph (signed value = valence * intensity).
export const MOOD_VALENCE: Record<string, number> = {
  happy: 1, joyful: 1, cheerful: 1, excited: 1, playful: 1, amused: 0.9, content: 0.8,
  proud: 0.8, grateful: 0.9, loving: 1, affectionate: 0.9, warm: 0.8, inspired: 0.8,
  curious: 0.5, calm: 0.4, peaceful: 0.5, relaxed: 0.5, serene: 0.5, focused: 0.3,
  surprised: 0.2, neutral: 0, confused: -0.2, uncensored: 0,
  bored: -0.4, tired: -0.3, sleepy: -0.3, embarrassed: -0.4,
  annoyed: -0.5, frustrated: -0.6, anxious: -0.6, nervous: -0.5, stressed: -0.7,
  scared: -0.8, sad: -0.8, lonely: -0.8, melancholy: -0.7, disgusted: -0.7,
  angry: -0.9, furious: -1, hate: -1,
}

export function moodValence(emotion: string): number {
  const v = MOOD_VALENCE[(emotion || '').toLowerCase()]
  return v === undefined ? 0 : v
}

// her emotion -> a sphere colour. Unmapped emotions fall back to the theme.
export const MOOD_COLORS: Record<string, string> = {
  happy: '#ffcf5a', content: '#c4a35a', excited: '#ff9a3c', playful: '#ff7ad0',
  amused: '#ffd24a', joyful: '#ffd24a', cheerful: '#ffcf5a',
  loving: '#ff6fae', affectionate: '#ff8fc0', grateful: '#9ae65a', warm: '#ffb060',
  calm: '#5ae6c4', peaceful: '#5ae6c4', relaxed: '#5ad0e6', serene: '#5ae6c4',
  curious: '#5aa0e6', focused: '#5a8ce6', inspired: '#9a8cff', proud: '#e0b85a',
  sad: '#5a7ae6', lonely: '#6a7adf', melancholy: '#6a7adf', tired: '#7a7a96',
  bored: '#8a8a96', sleepy: '#7a7a96',
  angry: '#e6553c', furious: '#e6402c', frustrated: '#e6735a', annoyed: '#e69a5a',
  anxious: '#9a8cff', scared: '#9a6cff', nervous: '#9a8cff', stressed: '#c06aff',
  neutral: '',
}

export function moodColor(emotion: string, fallback: string): string {
  return MOOD_COLORS[(emotion || '').toLowerCase()] || fallback
}

/* ---------------------------------------------------------------------------
   HER MOOD, IN PIGMENT.

   MOOD_COLORS above is a neon set, built for the shader bodies where a
   saturated hue reads as emitted light. On the engraved cluster it is wrong:
   the marks are INK on paper, and a fluorescent pink mark is not a colour
   anything was ever printed in. These are the same feelings in the pigments
   the rest of the product is drawn with -- ochre, madder, verdigris, indigo,
   iron oxide, graphite -- so her mood shifts the HUE of the engraving without
   ever leaving the world it belongs to.

   An unmapped emotion returns '' and her chosen ink stands.
   --------------------------------------------------------------------------- */
export const MOOD_INKS: Record<string, string> = {
  happy: '#C9922B', joyful: '#CBA038', cheerful: '#C9922B', amused: '#C9A03A',
  content: '#C29133', proud: '#B08A2E', grateful: '#7E8A34',
  excited: '#C4622A', playful: '#B4557A', warm: '#C07A34',
  loving: '#A8425C', affectionate: '#B25A72', inspired: '#6A5AA0',
  calm: '#3E7A6E', peaceful: '#3E7A6E', relaxed: '#3F7C78', serene: '#3E7A6E',
  curious: '#3E5C8C', focused: '#35507E',
  surprised: '#7A6AA6', confused: '#6E6A8A',
  sad: '#46608F', lonely: '#4A5E86', melancholy: '#4A5E86',
  tired: '#6E6A5E', sleepy: '#6E6A5E', bored: '#78745F', embarrassed: '#9A5A62',
  annoyed: '#A85A2A', frustrated: '#A34C28', angry: '#9E2E1C', furious: '#8E2416',
  hate: '#8E2416', disgusted: '#6E7A34',
  anxious: '#6B4A86', nervous: '#6B4A86', scared: '#5A3C7A', stressed: '#7A4270',
  neutral: '', uncensored: '',
}

/** Her mood as an ink, for the engraved body. Falls back to the chosen ink. */
export function moodInk(emotion: string, fallback: string): string {
  const v = MOOD_INKS[(emotion || '').toLowerCase()]
  return v === undefined ? fallback : (v || fallback)
}

export const BG_PRESETS: { id: string; label: string; css: string; size?: string }[] = [
  {
    // v3.0 default: a flat page. Depth belongs to the surfaces, not the
    // backdrop. The atmospheric presets below remain as opt-in choices.
    id: 'plain',
    label: 'Plain',
    css: 'none',
  },
  {
    id: 'aurora',
    label: 'Aurora',
    css: 'radial-gradient(1300px 850px at 72% -12%, rgb(var(--c-accent) / 0.10), transparent 60%), radial-gradient(1000px 760px at -4% 112%, rgba(96,140,230,0.08), transparent 58%), radial-gradient(140% 120% at 50% 50%, transparent 55%, rgba(0,0,0,0.42) 100%)',
  },
  {
    id: 'nebula',
    label: 'Nebula',
    css: 'radial-gradient(1000px 720px at 82% -5%, rgba(154,140,255,0.12), transparent 55%), radial-gradient(900px 700px at 8% 105%, rgba(230,85,111,0.07), transparent 55%)',
  },
  {
    id: 'deepspace',
    label: 'Deep Space',
    css: 'radial-gradient(1300px 950px at 50% -20%, rgba(46,86,170,0.16), transparent 60%), radial-gradient(700px 520px at 92% 92%, rgba(90,230,196,0.05), transparent 60%)',
  },
  {
    id: 'carbon',
    label: 'Carbon',
    css: 'linear-gradient(rgba(255,255,255,0.02) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.02) 1px, transparent 1px)',
    size: '26px 26px',
  },
  {
    id: 'void',
    label: 'Void',
    css: 'radial-gradient(1400px 1000px at 50% 45%, rgb(var(--c-surface) / 0.3), transparent 72%)',
  },
]

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m) return [196, 163, 90]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
const triplet = (rgb: number[]) => rgb.map(Math.round).join(' ')
const darken = (rgb: number[], f: number) => rgb.map(c => c * f)
const lighten = (rgb: number[], t: number) => rgb.map(c => c + (255 - c) * t)
const floats = (rgb: number[]) => rgb.map(c => (c / 255).toFixed(3)).join(' ')

export function applyTheme(t: Theme) {
  const root = document.documentElement.style
  const accent = hexToRgb(t.accent)
  root.setProperty('--c-accent', triplet(accent))
  root.setProperty('--c-accent-dim', triplet(darken(accent, 0.8)))

  // The darkness lerp is deleted by design. The declared background must
  // equal the rendered background: one value in tokens.css, the theme-color
  // meta and the no-JS shell, so cold loads never repaint. Legacy surface
  // vars now ALIAS the ink tokens instead of carrying computed triplets,
  // which also makes every unconverted page follow the day/night swap for
  // free (the alias re-resolves when [data-theme] flips).
  root.setProperty('--c-bg', 'var(--ink-000)')
  root.setProperty('--c-surface', 'var(--ink-050)')
  root.setProperty('--c-surface-alt', 'var(--ink-100)')
  root.setProperty('--c-surface-hi', 'var(--ink-200)')

  const sphere = hexToRgb(t.sphere)
  root.setProperty('--sphere-a', floats(sphere))
  root.setProperty('--sphere-b', floats(lighten(sphere, 0.45)))

  if (t.bgPreset === 'custom' && t.bgCustom) {
    root.setProperty('--page-bg', `url("${t.bgCustom}")`)
    root.setProperty('--page-bg-size', 'cover')
  } else {
    const p = BG_PRESETS.find(p => p.id === t.bgPreset) || BG_PRESETS[0]
    root.setProperty('--page-bg', p.css)
    root.setProperty('--page-bg-size', p.size || 'cover')
  }
}

// Backward-compat shim. The mood blend is deleted by design: if the accent
// hue drifts with her mood the user relearns the interface continuously and
// the signal colour stops being a promise. This now sets ONLY the base accent
// vars. The second argument is accepted so existing call sites keep compiling
// and is deliberately ignored; mood colour reaches the sphere via moodColor()
// and never touches a CSS variable.
export function applyAccent(baseHex: string, _ignoredMoodHex?: string) {
  const root = document.documentElement.style
  const base = hexToRgb(baseHex)
  root.setProperty('--c-accent', triplet(base))
  root.setProperty('--c-accent-dim', triplet(darken(base, 0.8)))
}

/* ----------------------------------------------------------------------------
   Day/night engine. Both palettes live in tokens.css; DAY is selected by
   [data-theme='day'] on <html> and this is the only code that flips that
   attribute. The dashboard follows HER by default (night while she sleeps,
   day while she is awake), overridable in Settings; the public site is
   always day. See BUILD_STATE.md, owner decision 2.
   ------------------------------------------------------------------------- */

export type ThemeMode = 'follow' | 'night' | 'day'

const MODE_KEY = 'dash.theme.mode'

export function getThemeMode(): ThemeMode {
  try {
    const v = localStorage.getItem(MODE_KEY)
    if (v === 'follow' || v === 'night' || v === 'day') return v
  } catch { /* storage unavailable, use the default */ }
  return 'follow'
}

// Persist only, no side effect. The shell calls applyPalette(currentAwake)
// right after, because only the shell knows her current awake state.
export function setThemeMode(m: ThemeMode) {
  try { localStorage.setItem(MODE_KEY, m) } catch { /* non-persistent device keeps the default */ }
}

// The crossfade rule is injected once from here rather than living in a
// stylesheet, so the engine stays self-contained and the transition can
// never be left on permanently by a CSS edit. It exists only while
// html.theme-fade is present, roughly 1.3s around a swap: a permanent
// global colour transition would smear every hover and press in the
// product. !important lets the fade win over per-component transitions
// for that window; reduced-motion users skip the fade entirely in JS,
// so this rule never overrides the reduced-motion block.
let fadeStyleReady = false
function ensureFadeStyle() {
  if (fadeStyleReady) return
  fadeStyleReady = true
  const el = document.createElement('style')
  el.id = 'theme-fade-style'
  el.textContent =
    'html.theme-fade, html.theme-fade *, html.theme-fade *::before, html.theme-fade *::after {' +
    ' transition: background-color var(--t-theme) var(--ease-in),' +
    ' color var(--t-theme) var(--ease-in),' +
    ' border-color var(--t-theme) var(--ease-in) !important; }'
  document.head.appendChild(el)
}

let fadeTimer: ReturnType<typeof setTimeout> | undefined
let paletteApplied = false

function setDataTheme(value: 'day' | '', fade: boolean) {
  const html = document.documentElement
  if ((html.dataset.theme || '') === value) return
  const reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches
  if (fade && !reduced) {
    ensureFadeStyle()
    html.classList.add('theme-fade')
    // Force one style recalc so the transition property is registered BEFORE
    // the custom properties swap; otherwise the browser may batch class and
    // attribute into one frame and the swap lands as a snap.
    void html.offsetWidth
    if (fadeTimer !== undefined) clearTimeout(fadeTimer)
    fadeTimer = setTimeout(() => {
      html.classList.remove('theme-fade')
      fadeTimer = undefined
    }, 1300)
  }
  html.dataset.theme = value
}

// awake: true = she is awake, false = asleep, null = unknown (state feed not
// yet received). Unknown counts as night in follow mode: the screen waking up
// when her data arrives reads better than dimming after a bright flash.
//
// The FIRST call after page load applies instantly because it establishes the
// resting palette; every later call crossfades over --t-theme (1200ms). The
// shell must therefore call applyPalette(null) once at startup, then again on
// every change of her awake state from the ws feed, and after setThemeMode().
export function applyPalette(awake: boolean | null) {
  const mode = getThemeMode()
  const day = mode === 'day' || (mode === 'follow' && awake === true)
  setDataTheme(day ? 'day' : '', paletteApplied)
  paletteApplied = true
}

// Public pages are read in daylight regardless of her state or any saved
// dashboard mode. Instant, never a fade: a marketing page must paint in its
// final colours on the first frame. Every public route calls this on mount.
export function applyPublicTheme() {
  setDataTheme('day', false)
  paletteApplied = true
}

function load(key = 'dash.theme'): Theme {
  try {
    // settings are device-local; when scoped to an account, fall back to (and
    // thereby migrate from) the old global theme the first time.
    let s = localStorage.getItem(key)
    if (!s && key !== 'dash.theme') s = localStorage.getItem('dash.theme')
    if (s) {
      const p = JSON.parse(s)
      // deep-merge nested objects so older saved themes get new defaults
      const merged = {
        ...DEFAULT_THEME, ...p,
        viz: { ...DEFAULT_VIZ, ...(p.viz || {}) },
        fx: { ...DEFAULT_FX, ...(p.fx || {}) },
        theater: { ...DEFAULT_THEATER, ...(p.theater || {}) },
        cinema: cleanCinema(p.cinema),
      }
      const act = Number(merged.sphereActivity)
      merged.sphereActivity = Number.isFinite(act) ? Math.max(0, Math.min(1, act)) : DEFAULT_THEME.sphereActivity
      // Migration to the orb, once per device.
      //
      // 'nebula' was the shipped default for every previous build, so a stored
      // 'nebula' almost always means "never touched it" rather than a real
      // preference. Without this, the entire existing userbase keeps seeing
      // the old solid mesh and the new default reaches nobody. The flag means
      // somebody who genuinely prefers nebula can pick it again and keep it.
      try {
        if (!localStorage.getItem('dash.orb.migrated')) {
          localStorage.setItem('dash.orb.migrated', '1')
          // an unset design takes the current default (the plasma orb); a
          // stored nebula, the old default, moves to it too
          if (p.sphereDesign === 'nebula') merged.sphereDesign = 'plasma'
        }
      } catch { /* private mode: the new default applies anyway */ }

      /* ONE-TIME migration for the outer spin default, once per device.
         DEFAULT_VIZ only reaches somebody who has never saved a theme, and
         everybody has -- the deep merge above lets a stored 0 (which was the
         old default, so almost always "never touched it") win forever. A
         stored 0 is turned into the new default exactly once; anyone who then
         sets it back to off keeps it, because the flag has already been
         written. */
      try {
        if (!localStorage.getItem('dash.viz.spinext.v1')) {
          localStorage.setItem('dash.viz.spinext.v1', '1')
          if (!p.viz || p.viz.spinExternal === 0 || p.viz.spinExternal === undefined) {
            merged.viz = { ...merged.viz, spinExternal: DEFAULT_VIZ.spinExternal }
          }
        }
      } catch { /* private mode: the new default applies anyway */ }

      // Migration: moodAccent left the schema. Strip any persisted value so
      // an old saved theme can never re-enable the mood tint, and so the next
      // save writes a clean object. Nothing reads it; this keeps it that way.
      delete (merged as Record<string, unknown>).moodAccent
      // v5: the fullscreen screen effects are gone (the Theater replaced
      // them); a stored `screenFx` is dropped so the next save is clean
      delete (merged as Record<string, unknown>).screenFx
      merged.homeWidgets = Array.isArray(merged.homeWidgets)
        ? merged.homeWidgets.filter((w: any) => w && typeof w.id === 'string').slice(0, 6)
          .map((w: any) => ({ id: w.id, x: Math.min(1, Math.max(0, Number(w.x) || 0)), y: Math.min(1, Math.max(0, Number(w.y) || 0)) }))
        : []
      const th = merged.theater
      th.on = th.on !== false
      th.immersiveOnly = !!th.immersiveOnly
      th.intensity = Number.isFinite(Number(th.intensity)) ? Math.max(0.3, Math.min(1, Number(th.intensity))) : DEFAULT_THEATER.intensity
      // v3.0 ONE-TIME migration: the page background default moved from the
      // aurora wash to plain. A persisted 'aurora' was almost always the old
      // default, not a choice; picking Aurora again in Settings sticks
      // because the migration only runs once per device.
      try {
        if (!localStorage.getItem('dash.bg.v4')) {
          localStorage.setItem('dash.bg.v4', '1')
          if (merged.bgPreset === 'aurora') merged.bgPreset = 'plain'
        }
      } catch {}
      return merged
    }
  } catch {}
  return DEFAULT_THEME
}

// The CURRENT device/account theme, readable from any window of the origin
// (used by the desktop-buddy overlay, which has no auth context of its own).
// Prefers the unscoped "active" mirror the dashboard writes; falls back to the
// global theme, then defaults.
export function loadActiveTheme(): Theme {
  return load('dash.theme.active')
}

// Sphere shader colours (0-1 floats) derived directly from a hex colour,
// so they update instantly with the theme without a CSS-var round-trip.
export function sphereFloats(hex: string): { a: number[]; b: number[] } {
  const rgb = hexToRgb(hex)
  return {
    a: rgb.map(c => +(c / 255).toFixed(3)),
    b: lighten(rgb, 0.45).map(c => +(c / 255).toFixed(3)),
  }
}

// Returns the current sphere colours (0-1 float triplets) for the WebGL shader.
export function sphereColors(): { a: number[]; b: number[] } {
  const read = (name: string, fb: number[]) => {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const parts = v.split(/\s+/).map(Number).filter(n => !isNaN(n))
    return parts.length === 3 ? parts : fb
  }
  return {
    a: read('--sphere-a', [0.77, 0.64, 0.35]),
    b: read('--sphere-b', [0.35, 0.9, 0.77]),
  }
}

// Settings live in localStorage (per DEVICE) and, when an account is signed
// in, are additionally scoped per account -- so two people sharing one browser
// keep separate appearance, and nobody's change ever follows you to another
// device. Nothing about appearance is stored server-side.
export function useTheme(accountKey?: string): [Theme, (t: Partial<Theme>) => void, () => void] {
  const storeKey = accountKey ? `dash.theme:${accountKey}` : 'dash.theme'
  const [theme, setTheme] = useState<Theme>(() => load(storeKey))
  const prevKey = useRef(storeKey)

  useEffect(() => {
    if (prevKey.current !== storeKey) {
      // the signed-in account changed -> swap to THAT account's saved theme,
      // and don't persist this frame (that would clobber it with the old one)
      prevKey.current = storeKey
      const loaded = load(storeKey)
      applyTheme(loaded)
      setTheme(loaded)
      return
    }
    applyTheme(theme)
    try {
      const json = JSON.stringify(theme)
      localStorage.setItem(storeKey, json)
      // mirror to an unscoped "active" key so OTHER windows of the same origin
      // (the desktop-buddy overlay) can read the CURRENT theme without knowing
      // the account key -- and get a `storage` event to update live.
      localStorage.setItem('dash.theme.active', json)
    } catch {}
  }, [theme, storeKey])

  const update = useCallback((patch: Partial<Theme>) => setTheme(t => ({ ...t, ...patch })), [])
  const reset = useCallback(() => setTheme(DEFAULT_THEME), [])
  return [theme, update, reset]
}
