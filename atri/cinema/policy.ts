// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * WHEN A FILM PLAYS.
 *
 *   the first time you meet her      the first cut (FirstRun asks for it when its sheets are done)
 *   opening the app after 6 hours    the awakening, in full (also the first open of a new version)
 *   opening it again the same day    the short return, once per window (a reload is not an opening), or nothing
 *                                    if you turned that off
 *   back to a window left open       the awakening, after six hours away, if a day's film is due
 *   asked for                        whichever cut was asked for (Settings > Appearance > Watch it)
 *
 * Never: with reduced motion asked for, on a software GPU, or when turned off. Once per opening of the page
 * (walking back to Home is not an opening). Settings live in the theme (Theme.cinema).
 */
import type { FilmKind } from './film'
import { prefersReducedMotion } from '../cosmetics/anim'
import { isSoftwareGL } from '../lib/perf'

export interface CinemaCfg {
  /** the full film: once a day (and after an update), every time, or never */
  mode: 'daily' | 'always' | 'off'
  /** the short one on the other openings */
  short: boolean
  sound: boolean
  /** 0..1 */
  volume: number
}
export const DEFAULT_CINEMA: CinemaCfg = { mode: 'daily', short: true, sound: true, volume: 0.6 }

export function cleanCinema(c: Partial<CinemaCfg> | undefined): CinemaCfg {
  const m = c?.mode === 'always' || c?.mode === 'off' ? c.mode : 'daily'
  const v = Number(c?.volume)
  return { mode: m, short: c?.short !== false, sound: c?.sound !== false, volume: Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : DEFAULT_CINEMA.volume }
}

const LAST = 'atri.cine.full'
const BUILD_KEY = 'atri.cine.build'
const SESSION = 'atri.cine.session'
const AWAY_MS = 6 * 3600 * 1000
let openedThisLoad = false

const build = () => { try { return typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : '' } catch { return '' } }

export function canPlay(): boolean {
  try { return !prefersReducedMotion() && !isSoftwareGL() && typeof WebGL2RenderingContext !== 'undefined' } catch { return false }
}

/** the film for opening the app now, or null (asked once per page load; later asks get null) */
export function filmForOpening(cfg: CinemaCfg): FilmKind | null {
  if (openedThisLoad) return null
  openedThisLoad = true
  if (cfg.mode === 'off' || !canPlay()) return null
  let last = 0, seen = ''
  try { last = Number(localStorage.getItem(LAST) || 0); seen = localStorage.getItem(BUILD_KEY) || '' } catch { /* storage refused */ }
  const full = cfg.mode === 'always' || Date.now() - last > AWAY_MS || (build() !== '' && seen !== build())
  // the short one once per window (reloading a page is not opening the app again)
  let seenThisSession = false
  try { seenThisSession = sessionStorage.getItem(SESSION) === '1'; sessionStorage.setItem(SESSION, '1') } catch { /* fine */ }
  if (full) return 'awakening'
  return cfg.short && !seenThisSession ? 'return' : null
}

/** coming back to a window left open (the app lives for days): after six hours away, the full film plays
 *  again if a day's film is due; nothing otherwise (a quick look back is not an opening) */
export function filmForReturn(cfg: CinemaCfg, awayMs: number): FilmKind | null {
  if (awayMs < AWAY_MS || cfg.mode === 'off' || !canPlay()) return null
  let last = 0
  try { last = Number(localStorage.getItem(LAST) || 0) } catch { /* storage refused */ }
  return cfg.mode === 'always' || Date.now() - last > AWAY_MS ? 'awakening' : null
}

/** a film was watched (or skipped): the full ones reset the day */
export function noteFilm(kind: FilmKind) {
  if (kind === 'return') return
  try { localStorage.setItem(LAST, String(Date.now())); localStorage.setItem(BUILD_KEY, build()) } catch { /* fine */ }
}

let pending: FilmKind | null = null
/** play a film on Home now (Settings' "Watch it", FirstRun's last sheet); if Home is not showing, it plays when
 *  Home next opens */
export function requestFilm(kind: FilmKind) {
  openedThisLoad = true
  pending = kind
  window.dispatchEvent(new CustomEvent('atri:cinema', { detail: { kind } }))
}
/** Home takes a film asked for while it was not there */
export function takePendingFilm(): FilmKind | null {
  const k = pending
  pending = null
  return k
}
