// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE GROUND — which paper the dashboard is printed on.
 *
 * Three choices, and the third one you make yourself:
 *
 *   paper   the cream of the front page. Continuous with the printed half.
 *   plate   the engraver's copper: the same world inverted, cream ink cut
 *           into dark umber, with the gold raised so it still carries.
 *   custom  one hue you pick, from which a whole consistent palette is
 *           derived — a light leaf or a dark plate in your own colour, with
 *           neutrals biased toward it and a complementary accent that stays
 *           legible on the ground it sits on.
 *
 * paper and plate live in styles/tokens.css as static blocks. custom is
 * computed here and written as inline custom properties on <html>, which
 * beats the stylesheet, so a custom ground needs no CSS at all.
 *
 * CONTRACT for anything that changes the ground:
 *   - the choice is persisted per account under 'dash.ground:<key>'
 *   - the applied choice is the `data-theme` attribute on <html>
 *   - a change fires the 'dash:ground' window event, so a second control on
 *     screen (the masthead cycler and the Settings picker) re-reads itself
 *
 * Every ground is stamped explicitly, paper included: the pre-JS dark block
 * in tokens.css fires on `prefers-color-scheme: dark` for an unstamped
 * document, so leaving paper unstamped would ignore the choice on a dark
 * machine for exactly one frame.
 */

export type GroundId = 'dusk' | 'light' | 'custom'

export const GROUNDS: GroundId[] = ['dusk', 'light', 'custom']

export const GROUND_LABEL: Record<GroundId, string> = {
  dusk: 'Dark',
  light: 'Light',
  custom: 'Custom',
}

/** The hue a custom ground is built from, and whether it prints light or dark. */
export interface CustomGround {
  /** '#rrggbb'. Anything unparseable falls back to the gold. */
  hex: string
  cast: 'light' | 'dark'
}

export const DEFAULT_CUSTOM: CustomGround = { hex: '#3E5C8C', cast: 'dark' }

const KEY = 'dash.ground'
const CUSTOM_KEY = 'dash.ground.custom'
const EVENT = 'dash:ground'

/* Values written by every build before ATLAS. light was the old default cream
   putty and jarvis the blue HUD; both map onto the nearest real ground. */
const LEGACY: Record<string, GroundId> = {
  paper: 'light', day: 'light',
  plate: 'dusk', dark: 'dusk', night: 'dusk', jarvis: 'dusk', follow: 'dusk',
}

/* ---------------------------------------------------------------------------
   colour helpers. Small, exact, and deliberately not a dependency.
   --------------------------------------------------------------------------- */

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m) return [140, 88, 11]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return '#' + h(r) + h(g) + h(b)
}

/** sRGB -> relative luminance, per WCAG. */
export function luminance(rgb: [number, number, number]): number {
  const f = (c: number) => {
    const x = c / 255
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2])
}

export function contrast(a: [number, number, number], b: [number, number, number]): number {
  const la = luminance(a), lb = luminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
  else if (max === g) h = ((b - r) / d + 2) / 6
  else h = ((r - g) / d + 4) / 6
  return [h * 360, s, l]
}

export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  h = ((h % 360) + 360) % 360 / 360
  if (s <= 0) { const v = l * 255; return [v, v, v] }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const t = (x: number) => {
    if (x < 0) x += 1
    if (x > 1) x -= 1
    if (x < 1 / 6) return p + (q - p) * 6 * x
    if (x < 1 / 2) return q
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6
    return p
  }
  return [t(h + 1 / 3) * 255, t(h) * 255, t(h - 1 / 3) * 255]
}

const triplet = (rgb: number[]) => rgb.map(v => Math.max(0, Math.min(255, Math.round(v)))).join(' ')

/* ---------------------------------------------------------------------------
   Deriving a whole palette from one colour.

   The rule that keeps a generated palette from looking generated: the NEUTRALS
   carry the chosen hue at very low saturation, so ground, panels and rules all
   belong to the same family, while the ACCENT keeps the hue at full strength
   and is pushed to whatever lightness clears 4.5:1 against the panel it sits
   on. That is the difference between "a blue theme" and "a theme in blue".
   --------------------------------------------------------------------------- */

export interface Palette { [token: string]: string }

export function derivePalette(c: CustomGround): Palette {
  const [h, sRaw, lRaw] = rgbToHsl(...hexToRgb(c.hex))
  // A near-grey pick would derive a dead palette; give it enough chroma to
  // read as a decision. A hyper-saturated pick would derive a toy; cap it.
  // This clamps the PALETTE, never the stored value: what was picked stays what
  // was picked, and only what is made from it is kept inside usable bounds.
  const s = Math.max(0.24, Math.min(0.9, sRaw || 0.5))
  const dark = c.cast === 'dark'
  // How light the pick itself was, kept as the accent's starting point so that
  // moving up and down the picker changes something. A pick with no chroma at
  // all has no hue to carry, so the whole palette goes properly neutral rather
  // than inventing one.
  const neutral = (sRaw || 0) < 0.06
  const pickL = Math.max(0.18, Math.min(0.86, lRaw))

  // The neutral ladder. Ground -> panel -> hover -> rules, all on the chosen
  // hue at a whisper of its saturation.
  const nS = neutral ? 0 : (dark ? 0.14 : 0.10)
  /*
    How light the PICK was moves the whole family, so the vertical axis of the
    picker does something. It used to do nothing at all: the ground was pinned
    to one lightness by the cast, so dragging up and down changed the stored
    value and nothing on screen, and the only axis that appeared to work was
    the one across. Kept to a narrow band -- a theme still has to be a theme --
    but wide enough that a deep pick and a pale one are visibly different rooms.
  */
  const lift = (pickL - 0.5) * (dark ? 0.085 : 0.055)
  const step = (l: number, sat = nS) =>
    hslToRgb(h, sat, Math.max(0.02, Math.min(0.985, l + lift)))

  const bg       = dark ? step(0.075) : step(0.925, nS * 0.8)
  const bgSunk   = dark ? step(0.048) : step(0.876, nS * 0.9)
  const panel    = dark ? step(0.105) : step(0.958, nS * 0.55)
  const panel2   = dark ? step(0.140) : step(0.900, nS * 0.85)
  const hover    = dark ? step(0.185) : step(0.868, nS)
  const line     = dark ? step(0.215, nS * 1.1) : step(0.812, nS * 1.15)
  const line2    = dark ? step(0.315, nS * 1.1) : step(0.700, nS * 1.25)
  const panelRgb = panel as [number, number, number]

  // A colourless pick means a colourless theme, inks included. Leaving these
  // three on a fixed saturation put a tint into a greyscale palette that nobody
  // asked for -- pick black, get grey panels and faintly red type.
  const iS = (v: number) => (neutral ? 0 : v)
  const ink      = dark ? step(0.925, iS(0.05)) : step(0.055, iS(0.30))
  const ink2     = dark ? step(0.700, iS(0.09)) : step(0.290, iS(0.16))
  // The tertiary ink labels the whole product at 10.5px, so it is WALKED until
  // it clears 4.5:1 against the panel rather than picked by eye. A generated
  // palette that reads as unconsidered is usually one whose captions are a
  // whisper: this is the step that stops that happening at any hue.
  let ink3 = (dark ? step(0.560, iS(0.10)) : step(0.470, iS(0.12))) as [number, number, number]
  // Walked against HOVER, not the panel: hover is the darkest bed a caption is
  // ever laid on in a light ground and the lightest in a dark one, so clearing
  // it clears everything.
  for (let i = 0; i < 34 && contrast(ink3, hover as [number, number, number]) < 4.6; i++) {
    const [, , l3] = rgbToHsl(...ink3)
    ink3 = hslToRgb(h, iS(dark ? 0.10 : 0.12), Math.max(0.06, Math.min(0.94, l3 + (dark ? 0.02 : -0.02))))
  }

  // The accent keeps the hue and is walked toward the ground until it clears
  // 4.5:1 against the panel. Walking rather than guessing is what makes an
  // arbitrary hue safe: a chosen yellow ends up dark on a light ground and a
  // chosen navy ends up bright on a dark one, without either being wrong.
  // Starts at the lightness that was actually picked, walked toward the ground
  // only as far as legibility demands. Picking a pale colour therefore gives a
  // pale accent and a deep one a deep accent, instead of every pick landing on
  // the same two values.
  const aS = neutral ? 0 : Math.min(0.95, s + 0.08)
  let accent = hslToRgb(h, aS, pickL) as [number, number, number]
  for (let i = 0; i < 40 && contrast(accent, panelRgb) < 4.5; i++) {
    const [, , al] = rgbToHsl(...accent)
    accent = hslToRgb(h, aS, Math.max(0.06, Math.min(0.94, al + (dark ? 0.03 : -0.03))))
  }
  // Both candidates, measured. Whichever reads better on the accent wins, and
  // if the winner is still short the accent moves rather than the type.
  const inkDark = step(0.05, iS(0.2)) as [number, number, number]
  const inkLight = step(0.96, iS(0.04)) as [number, number, number]
  const bestInk = () => contrast(inkDark, accent) >= contrast(inkLight, accent) ? inkDark : inkLight
  for (let i = 0; i < 24 && contrast(bestInk(), accent) < 4.5; i++) {
    const [, , al] = rgbToHsl(...accent)
    // away from the middle: which way depends on which side it started
    const away = al >= 0.5 ? 0.03 : -0.03
    const next = hslToRgb(h, Math.min(0.95, s + 0.08), Math.max(0.10, Math.min(0.92, al + away)))
    // never at the cost of the accent's own legibility on the panel
    if (contrast(next as [number, number, number], panelRgb) < 4.4) break
    accent = next as [number, number, number]
  }
  const accentInk = bestInk()
  const accentWash = dark ? hslToRgb(h, neutral ? 0 : Math.min(0.7, s), 0.155)
    : hslToRgb(h, neutral ? 0 : Math.min(0.5, s), 0.855)

  // Condition colours keep their own identity but are pulled toward the
  // ground's lightness so they sit in the same air as everything else.
  // condition colours keep their OWN hue -- red is red whatever the theme is
  const cond = (hue: number, sat: number) => hslToRgb(hue, sat, dark ? 0.62 : 0.34)
  const wash = (hue: number, sat: number) => hslToRgb(hue, dark ? 0.34 : 0.26, dark ? 0.13 : 0.885)

  return {
    '--bg': triplet(bg),
    '--bg-sunk': triplet(bgSunk),
    '--panel': triplet(panel),
    '--panel-2': triplet(panel2),
    '--hover': triplet(hover),
    '--line': triplet(line),
    '--line-2': triplet(line2),
    '--ink': triplet(ink),
    '--ink-2': triplet(ink2),
    '--ink-3': triplet(ink3),
    '--accent': triplet(accent),
    '--accent-ink': triplet(accentInk),
    '--accent-wash': triplet(accentWash),
    '--ok': triplet(cond(154, 0.46)),
    '--warn': triplet(cond(38, 0.62)),
    '--bad': triplet(cond(8, 0.58)),
    '--info': triplet(cond(228, 0.42)),
    '--ok-wash': triplet(wash(154, 0.4)),
    '--warn-wash': triplet(wash(38, 0.5)),
    '--bad-wash': triplet(wash(8, 0.5)),
    '--info-wash': triplet(wash(228, 0.4)),
    '--skeleton-a': triplet(dark ? step(0.135) : step(0.885, nS)),
    '--skeleton-b': triplet(dark ? step(0.19) : step(0.93, nS * 0.7)),
    '--edge': dark
      ? 'inset 0 1px 0 rgb(255 255 255 / 0.045)'
      : 'inset 0 1px 0 rgb(255 255 255 / 0.9)',
    '--well': dark
      ? 'inset 0 1px 2px rgb(0 0 0 / 0.28), inset 0 -1px 0 rgb(255 255 255 / 0.03)'
      : 'inset 0 1px 2px rgb(28 24 18 / 0.09), inset 0 -1px 0 rgb(255 255 255 / 0.6)',
    '--veil': dark ? '0 0 0' : '28 24 18',
    '--veil-a': dark ? '0.62' : '0.16',
    '--sky': '255 255 255',
    '--sky-a': dark ? '0.040' : '0.75',
    '--shadow-1': dark
      ? '0 1px 2px rgb(0 0 0 / 0.30), 0 1px 1px rgb(0 0 0 / 0.20)'
      : '0 1px 2px rgb(28 24 18 / 0.06), 0 1px 1px rgb(28 24 18 / 0.04)',
    '--shadow-2': dark
      ? '0 8px 24px -8px rgb(0 0 0 / 0.55), 0 2px 6px rgb(0 0 0 / 0.30)'
      : '0 8px 24px -10px rgb(28 24 18 / 0.16), 0 2px 6px rgb(28 24 18 / 0.06)',
    '--shadow-3': dark
      ? '0 20px 48px -16px rgb(0 0 0 / 0.70), 0 4px 12px rgb(0 0 0 / 0.35)'
      : '0 20px 48px -18px rgb(28 24 18 / 0.24), 0 4px 12px rgb(28 24 18 / 0.10)',
  }
}

/** The tokens a custom ground overrides, so switching away can clear them. */
const CUSTOM_TOKENS = Object.keys(derivePalette(DEFAULT_CUSTOM))

/* ---------------------------------------------------------------------------
   read / write
   --------------------------------------------------------------------------- */

let accountKey = ''

/** Scope every read and write to the signed-in account, so two people sharing
 *  one browser keep separate grounds. Called by the shell when auth resolves.
 *  Not a hook despite being called from one: it is a module-level rebind. */
export function scopeGroundTo(key: string | undefined) {
  const next = key || ''
  if (accountKey === next) return
  accountKey = next
  apply(getGround())
  fire()
}

const scoped = (base: string) => (accountKey ? base + ':' + accountKey : base)

export function getGround(): GroundId {
  try {
    let v = localStorage.getItem(scoped(KEY))
    // first read for a newly signed-in account inherits the device default
    if (!v && accountKey) v = localStorage.getItem(KEY)
    if (v === 'dusk' || v === 'light' || v === 'custom') return v
    if (v && LEGACY[v]) return LEGACY[v]
    // the pre-ATLAS key, if it is all that is on the device
    const old = localStorage.getItem('dash.theme.mode') || ''
    if (LEGACY[old]) return LEGACY[old]
  } catch { /* private mode: the default stands */ }
  // Dark is the product's face. Light stays a first-class choice.
  return 'dusk'
}

export function getCustom(): CustomGround {
  try {
    let s = localStorage.getItem(scoped(CUSTOM_KEY))
    if (!s && accountKey) s = localStorage.getItem(CUSTOM_KEY)
    if (s) {
      const p = JSON.parse(s) as Partial<CustomGround>
      return {
        /*
          EXACTLY WHAT WAS PICKED. This used to be pushed through `usableInk`,
          which pinned lightness to 0.47 and floored chroma at 0.32 -- so the
          value came back as a colour nobody had chosen. Pick black, get a
          mid-tone of whatever hue the plane happened to be showing; pick white,
          get the same mid-tone. Every point on the picker collapsed onto one
          short arc, which is why only a line of it appeared to do anything.

          The clamping belongs in `derivePalette`, where it can keep the PALETTE
          usable without lying about the value that made it.
        */
        hex: /^#[0-9a-f]{6}$/i.test(p.hex || '') ? (p.hex as string).toLowerCase() : DEFAULT_CUSTOM.hex,
        cast: p.cast === 'light' ? 'light' : 'dark',
      }
    }
  } catch { /* fall through */ }
  return { ...DEFAULT_CUSTOM }
}

/* ---------------------------------------------------------------------------
   apply
   --------------------------------------------------------------------------- */

let fadeTimer: ReturnType<typeof setTimeout> | undefined
let applied = false

function apply(id: GroundId, custom?: CustomGround) {
  if (typeof document === 'undefined') return
  const html = document.documentElement
  const style = html.style
  const c = custom || getCustom()
  const same = html.dataset.theme === id
  // A custom ground can change without its id changing (you dragged the hue),
  // so the early return only applies to the two static grounds.
  if (same && id !== 'custom') return

  const reduced = typeof matchMedia === 'function'
    && matchMedia('(prefers-reduced-motion: reduce)').matches
  // The first application establishes the resting ground and must be instant.
  // Only a deliberate later change is worth a crossfade — and a hue DRAG is
  // not, or every frame of the drag would smear into the next.
  if (applied && !reduced && !same) {
    html.classList.add('theme-fade')
    // one forced recalc so the transition is registered BEFORE the custom
    // properties swap; otherwise the browser batches both into one frame and
    // the change lands as a snap
    void html.offsetWidth
    if (fadeTimer !== undefined) clearTimeout(fadeTimer)
    fadeTimer = setTimeout(() => {
      html.classList.remove('theme-fade')
      fadeTimer = undefined
    }, 700)
  }

  if (id === 'custom') {
    const pal = derivePalette(c)
    for (const k in pal) style.setProperty(k, pal[k])
  } else {
    for (const k of CUSTOM_TOKENS) style.removeProperty(k)
  }
  html.dataset.theme = id
  applied = true
}

function fire() {
  try { window.dispatchEvent(new Event(EVENT)) } catch { /* ok */ }
}

/** Persist, apply, and tell every other ground control on screen. */
export function setGround(id: GroundId, custom?: CustomGround) {
  try {
    localStorage.setItem(scoped(KEY), id)
    // mirror unscoped so another window of the same origin (the desktop buddy,
    // which has no auth context) can read the current ground
    localStorage.setItem(KEY, id)
    if (custom) {
      const json = JSON.stringify(custom)
      localStorage.setItem(scoped(CUSTOM_KEY), json)
      localStorage.setItem(CUSTOM_KEY, json)
    }
  } catch { /* non-persistent device */ }
  apply(id, custom)
  fire()
}

/** Change only the custom hue, live, while it is the active ground. */
export function setCustom(c: CustomGround) {
  try {
    const json = JSON.stringify(c)
    localStorage.setItem(scoped(CUSTOM_KEY), json)
    localStorage.setItem(CUSTOM_KEY, json)
  } catch { /* ok */ }
  if (getGround() === 'custom') apply('custom', c)
  fire()
}

/** dark -> light -> (custom, only if one has been made) -> dark */
export function nextGround(id: GroundId, hasCustom: boolean): GroundId {
  const ring: GroundId[] = hasCustom ? ['dusk', 'light', 'custom'] : ['dusk', 'light']
  return ring[(ring.indexOf(id) + 1 + ring.length) % ring.length]
}

export function cycleGround(): GroundId {
  let hasCustom = false
  try { hasCustom = !!(localStorage.getItem(scoped(CUSTOM_KEY)) || localStorage.getItem(CUSTOM_KEY)) } catch { /* ok */ }
  const next = nextGround(getGround(), hasCustom)
  setGround(next)
  return next
}

export function onGroundChange(fn: () => void): () => void {
  window.addEventListener(EVENT, fn)
  return () => window.removeEventListener(EVENT, fn)
}

/**
 * WHICH GOOGLE BUTTON BELONGS ON THE PANEL THAT IS ACTUALLY ON SCREEN.
 *
 * Google Identity Services paints its button entirely from a stylesheet it
 * injects itself; the only lever anyone has is which of its themes to ask
 * for, and 'outline' IS a white pill. Reported as "on the site the google
 * button in dashboard, on your account, has a white background", and it was:
 * the theme was chosen once at mount from the resolved --panel luminance, and
 * the ground changes under it at runtime from three places -- the masthead
 * cycler, the Appearance picker, and "follow her sleep", which swaps to dusk
 * off the websocket with no user action at all. A white pill chosen for a
 * light ground simply stayed there when the panel turned near-black.
 *
 * Two exports so both call sites (the account row and the sign-in modal, which
 * hardcoded the dark button and got it wrong on the cream public page) ask the
 * same question, and so they can re-ask it whenever onGroundChange fires.
 */
export function googleButtonTheme(): 'outline' | 'filled_black' {
  try {
    const p = getComputedStyle(document.documentElement).getPropertyValue('--panel').trim()
    const parts = p.split(/[\s,]+/).map(Number)
    if (parts.length >= 3 && !parts.slice(0, 3).some(Number.isNaN)) {
      return (0.299 * parts[0] + 0.587 * parts[1] + 0.114 * parts[2]) > 140
        ? 'outline' : 'filled_black'
    }
  } catch { /* default to the dark button */ }
  return 'filled_black'
}

/** Is the ground currently on screen a dark one? The cluster painter and the
 *  WebGL sphere both need to know which way round to lay their ink. */
export function isDarkGround(): boolean {
  const id = getGround()
  if (id === 'dusk') return true
  if (id === 'light') return false
  return getCustom().cast === 'dark'
}

/** Read a token off the live document as '#rrggbb'. The canvas painters need
 *  real colours, not `rgb(var(--x))`, and reading them back is the only way
 *  they can follow a ground swap without duplicating the palette. */
export function tokenHex(name: string, fallback = '#000000'): string {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
    const n = v.split(/[\s,/]+/).map(Number).filter(x => !isNaN(x))
    if (n.length >= 3) return rgbToHex(n[0], n[1], n[2])
  } catch { /* ok */ }
  return fallback
}

/** The public site is always its own cream, whatever the dashboard is set to.
 *  Instant, never a fade: a marketing page must paint final on frame one. */
export function applyPaperForPublicSite() {
  if (typeof document === 'undefined') return
  const html = document.documentElement
  for (const k of CUSTOM_TOKENS) html.style.removeProperty(k)
  html.dataset.theme = 'light'
  applied = true
}

// Applied at import time so the ground is right on the first paint rather
// than one React commit later, which would flash the wrong sheet.
if (typeof document !== 'undefined') apply(getGround())
