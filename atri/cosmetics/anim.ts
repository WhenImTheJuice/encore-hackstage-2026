// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * One animation clock for every cosmetic on the page.
 *
 * A market grid can hold a hundred live previews. Each one owning a
 * requestAnimationFrame loop would wake the page a hundred times a frame, so
 * they all subscribe to ONE ticker instead. A subscriber only paints while its
 * element is on screen (IntersectionObserver), at its own frame budget, and
 * nothing runs while the tab is hidden. Reduced motion paints one still frame.
 */
import { useEffect, useRef, useState } from 'react'
import { clamp, type Paint } from './draw/core'
import type { Music } from './music'
import { acquireEngine, releaseEngine, type Engine, type GLFrame } from './gl/engine'
import { isAwake, isResting, isStill, onAwakeChange, onRestChange, onStillChange } from '../lib/awake'

// ---------------------------------------------------------------------------
// reduced motion
// ---------------------------------------------------------------------------

const mq = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : null
let reduced = !!mq?.matches
const motionSubs = new Set<(r: boolean) => void>()
mq?.addEventListener?.('change', e => { reduced = e.matches; motionSubs.forEach(f => f(reduced)) })

export function prefersReducedMotion() { return reduced }

export function useReducedMotion() {
  const [r, setR] = useState(reduced)
  useEffect(() => { motionSubs.add(setR); return () => { motionSubs.delete(setR) } }, [])
  return r
}

// ---------------------------------------------------------------------------
// visibility
// ---------------------------------------------------------------------------

type VisCb = (visible: boolean) => void
const visCbs = new WeakMap<Element, Set<VisCb>>()
const visState = new WeakMap<Element, boolean>()
let io: IntersectionObserver | null = null

function observer() {
  if (io || typeof IntersectionObserver === 'undefined') return io
  io = new IntersectionObserver(entries => {
    for (const e of entries) {
      visState.set(e.target, e.isIntersecting)
      visCbs.get(e.target)?.forEach(f => f(e.isIntersecting))
    }
  }, { rootMargin: '160px 0px' })
  return io
}

/** Calls cb(true/false) as the element enters or leaves the viewport. */
export function observeVisibility(el: Element, cb: VisCb): () => void {
  const o = observer()
  if (!o) { cb(true); return () => {} }
  let set = visCbs.get(el)
  if (!set) { set = new Set(); visCbs.set(el, set); o.observe(el) }
  set.add(cb)
  const known = visState.get(el)
  if (known !== undefined) cb(known)
  return () => {
    const s = visCbs.get(el)
    if (!s) return
    s.delete(cb)
    if (!s.size) { visCbs.delete(el); visState.delete(el); o.unobserve(el) }
  }
}

/** Marks an element with data-cz-off while it is off screen (pauses CSS animations). */
export function useOffscreenPause<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    return observeVisibility(el, v => { if (v) el.removeAttribute('data-cz-off'); else el.setAttribute('data-cz-off', '') })
  }, [])
  return ref
}

// ---------------------------------------------------------------------------
// the ticker
// ---------------------------------------------------------------------------

/*
  WHAT A FRAME COSTS IS DECIDED HERE ("my MacBook burns when the app is open,
  especially on Home").

  Two things made an idle Home expensive on a Mac, and neither was a shader:

  1. The ticker asked for EVERY display frame. A MacBook Pro's ProMotion panel
     refreshes 120 times a second, so a 30 fps budget woke the page (and with
     it the GPU process and the compositor) four times per paint, three of them
     to do nothing. Now it sleeps on a timer until shortly before the next
     paint is due and only then asks for the frame, which still lands on vsync.

  2. Focus was ignored: a window behind another app, or one you glance at on a
     second screen, painted at the full budget forever. A canvas now has a
     budget for being looked at (`fps`) and a smaller one for an unfocused
     window (`idleFps`, 10 unless the caller says otherwise -- the Home
     background keeps its full rate while music plays, because watching the
     visualiser from another app is the point of it). A hidden window paints
     nothing at all.

  The budget is a function, read at every decision, so it can follow the
  music and the focus without anyone re-subscribing.
*/
const IDLE_FPS = 10
/** The desktop buddy and the wallpaper are never focused, by design: the
 *  focus rule must not throttle the whole point of them. */
const ALWAYS_AWAKE = typeof window !== 'undefined' && (() => {
  try {
    const q = new URLSearchParams(window.location.search)
    return q.get('buddy') === '1' || q.get('wallpaper') === '1'
  } catch { return false }
})()
const looked = () => ALWAYS_AWAKE || isAwake()

interface Sub { budget: () => number; last: number; visible: boolean; paint: (t: number) => void }
const subs = new Set<Sub>()
let raf = 0
let timer = 0

function loop(now: number) {
  raf = 0
  if (typeof document !== 'undefined' && document.hidden) return
  const t = now / 1000
  for (const s of subs) {
    if (!s.visible) continue
    const fps = s.budget()
    if (fps <= 0) continue
    // 1.5 ms of slack so a 60 Hz display does not skip a 30 fps budget
    if (now - s.last < 1000 / fps - 1.5) continue
    s.last = now
    s.paint(t)
  }
  schedule()
}

/** ms until the next visible subscriber is due (Infinity when none is) */
function nextDue(now: number) {
  let wait = Infinity
  for (const s of subs) {
    if (!s.visible) continue
    const fps = s.budget()
    if (fps <= 0) continue
    wait = Math.min(wait, s.last + 1000 / fps - 1.5 - now)
  }
  return wait
}

function schedule() {
  if (raf || timer || !subs.size) return
  if (typeof document !== 'undefined' && document.hidden) return
  const wait = nextDue(typeof performance !== 'undefined' ? performance.now() : Date.now())
  if (wait === Infinity) return
  // not due on the next frame: sleep, wake 2.5 ms early and let requestAnimationFrame put the paint on the vsync
  // where it is due (lib/frameLoop.ts, arm: waking 6 ms early landed a 30 fps paint on the frame before)
  if (wait > 3) timer = window.setTimeout(() => { timer = 0; schedule() }, wait - 2.5)
  else raf = requestAnimationFrame(loop)
}

/**
 * Another renderer is drawing a frame right now (her sphere, on Home): paint,
 * in this same frame, every canvas that would have come due within the next
 * 30% of its own interval. Two loops at 30 fps that are out of step make the
 * window composite 60 times a second, and on a Mac every one of those means
 * re-drawing the whole window; in step, it is 30. One early paint (a few ms)
 * puts a canvas in phase and it stays there, since both keep the same rate.
 */
export function paintAlong(now: number) {
  if (typeof document !== 'undefined' && document.hidden) return
  let painted = false
  for (const s of subs) {
    if (!s.visible) continue
    const fps = s.budget()
    if (fps <= 0 || now - s.last < (1000 / fps) * 0.7) continue
    s.last = now
    s.paint(now / 1000)
    painted = true
  }
  if (painted) reschedule()
  // (a renderer's error stays its own: this runs inside her frame)
  for (const cb of alongs) { try { cb(now) } catch (e) { console.warn('[paintAlong]', e) } }
}

/* Renderers with a loop of their own (the Theater: two canvases, its own GPU
   contexts) paint along too. The Theater painted 30 times a second on whichever
   of a 120 Hz display's frames its clock fell, and half the time that was a
   frame her sphere skips: each one was a whole window composited again. In step
   with her, the window composites 60 times a second, not 77 (measured on a
   MacBook Pro, M5 Pro, 26 October). */
const alongs = new Set<(now: number) => void>()
export function onPaintAlong(cb: (now: number) => void): () => void {
  alongs.add(cb)
  return () => { alongs.delete(cb) }
}

/** a budget may have just changed (focus, visibility): re-decide the next wake-up now */
function reschedule() {
  if (timer) { clearTimeout(timer); timer = 0 }
  schedule()
}

if (typeof document !== 'undefined') document.addEventListener('visibilitychange', reschedule)
onAwakeChange(reschedule)
onStillChange(reschedule)
onRestChange(reschedule)

function subscribe(el: Element, budget: () => number, paint: (t: number) => void) {
  const s: Sub = { budget, last: 0, visible: false, paint }
  subs.add(s)
  const off = observeVisibility(el, v => { s.visible = v; if (v) reschedule() })
  return () => { off(); subs.delete(s) }
}

/** the paints per second a canvas gets right now: its own budget while the
 *  window is looked at, the (smaller) idle one while it is not */
function budgetOf(o: CanvasOpts): number {
  // nobody is using the window: hold the last frame (lib/awake.ts, RESTING)
  if (isResting()) return 0
  const fps = o.fps ?? 30
  if (!looked()) return Math.min(fps, o.idleFps ?? IDLE_FPS)
  // focused, but nobody has touched it for a few seconds (lib/awake.ts, isStill)
  if (o.stillFps && !ALWAYS_AWAKE && isStill()) return Math.min(fps, o.stillFps)
  return fps
}

/** The shared clock in seconds. */
export const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000

// ---------------------------------------------------------------------------
// the canvas hook
// ---------------------------------------------------------------------------

export interface DriveRef {
  current: { beat: number; energy: number; bass?: number; mid?: number; high?: number; drop?: number; build?: number; m?: Music } | null
}

export interface CanvasOpts {
  animate?: boolean
  /** frame budget (default 30) */
  fps?: number
  /** frame budget while the window is not focused (default: the smaller of
   *  `fps` and 15). Hidden windows paint nothing whatever this says. */
  idleFps?: number
  /** frame budget while the window is focused but untouched for a few
   *  seconds (lib/awake.ts, isStill); unset = `fps`. The first touch brings
   *  `fps` back in the same frame. */
  stillFps?: number
  /** the time painted when not animating (a flattering moment) */
  still?: number
  /** cap on backing pixels (default 1.6 M) */
  maxPixels?: number
  /** max device pixel ratio (default 2) */
  maxDpr?: number
  seed?: number
  /** live music drive; without it previews get a synthetic 118 bpm pulse */
  drive?: DriveRef
  /** repaint a still frame when these change */
  deps?: unknown[]
}

/**
 * Returns a ref for a <canvas> that fills its parent box (style it with
 * width/height 100%). `draw` gets a Paint in CSS pixels, called on the shared
 * ticker while visible, or once when still.
 */
export function useCanvas(draw: (p: Paint) => void, opts: CanvasOpts = {}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const drawRef = useRef(draw)
  drawRef.current = draw
  const optsRef = useRef(opts)
  optsRef.current = opts
  const reducedNow = useReducedMotion()
  const animate = (opts.animate ?? true) && !reducedNow
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 })
  const failed = useRef(false)
  const animateRef = useRef(animate)
  animateRef.current = animate

  const flowRef = useRef({ last: -1, flow: 0 })
  const paintAt = (t: number) => {
    const c = ref.current
    if (!c) return
    const { w, h, dpr } = sizeRef.current
    if (w < 2 || h < 2) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const o = optsRef.current
    const d = o.drive?.current
    // no music, no pulse: a preview breathes on its own clock and nothing
    // throbs to an invented beat (that fake 118 bpm was the "pulsating")
    const beat = d ? clamp(d.beat) : 0
    const energy = d ? clamp(d.energy) : 0
    // the flow clock: time that runs faster while the music is loud,
    // integrated so a change of energy never makes anything jump
    // (it no longer races with the loudness: what the music does to a scene is
    // per sound now, see cosmetics/music.ts, and "everything goes faster" was
    // exactly the complaint)
    const fr = flowRef.current
    if (!animateRef.current) { fr.flow = t; fr.last = -1 }
    else {
      const dt = fr.last < 0 ? 0 : Math.min(0.1, Math.max(0, t - fr.last))
      fr.last = t
      fr.flow += dt
    }
    const p: Paint = {
      ctx, w, h, t, dpr, beat, energy,
      bass: d?.bass, mid: d?.mid, high: d?.high, drop: d?.drop, build: d?.build,
      flow: fr.flow + (o.seed ?? 1) * 3.7,
      seed: o.seed ?? 1,
      m: d?.m,
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.clearRect(0, 0, w, h)
    try {
      drawRef.current(p)
    } catch (e) {
      // a painter must never take the page down; report once per canvas
      if (!failed.current) { failed.current = true; console.warn('[cosmetics] paint failed', e) }
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
  }

  // size tracking
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const measure = () => {
      // layout size, not the transformed box: a hover scale must not resize the backing
      const w = Math.max(1, c.clientWidth), h = Math.max(1, c.clientHeight)
      const o = optsRef.current
      let dpr = Math.min(window.devicePixelRatio || 1, o.maxDpr ?? 2)
      const cap = o.maxPixels ?? 1.6e6
      // over the budget: step down to a fixed resolution step, so dragging the
      // window edge never makes the picture creep between sharp and soft
      if (w * h * dpr * dpr > cap) { const fit = Math.sqrt(cap / (w * h)); dpr = [2, 1.5, 1.25, 1, 0.8, 0.67, 0.5].find(s => s <= fit + 1e-6) ?? 0.5 }
      const bw = Math.round(w * dpr), bh = Math.round(h * dpr)
      if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh }
      sizeRef.current = { w, h, dpr }
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      measure()
      if (!animateRef.current) paintAt(optsRef.current.still ?? 3)
      else paintAt(now())
    }) : null
    ro?.observe(c)
    return () => ro?.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // animation / still
  useEffect(() => {
    const c = ref.current
    if (!c) return
    if (!animate) {
      paintAt(opts.still ?? 3)
      return
    }
    paintAt(now())
    return subscribe(c, () => budgetOf(optsRef.current), paintAt)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate])
  // a new budget (the music started) takes effect now, not after the current sleep
  useEffect(reschedule, [opts.fps, opts.idleFps, opts.stillFps])

  // data changed while still: repaint
  useEffect(() => {
    if (!animateRef.current) paintAt(optsRef.current.still ?? 3)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, opts.deps ?? [])

  // a picture it draws has arrived (or finished fading in): a still canvas paints again
  useEffect(() => {
    const on = () => { if (!animateRef.current) paintAt(optsRef.current.still ?? 3) }
    window.addEventListener('cz:asset', on)
    return () => window.removeEventListener('cz:asset', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return ref
}

/**
 * A canvas that OWNS a WebGL2 context (see gl/engine.ts, dedicated): for the
 * big, always-on pictures (Home's background), which render straight to the
 * screen with no copy. Same ticker, visibility and frame budget as useCanvas.
 * `ok` turns false when no context could be had (the caller falls back to a
 * Canvas2D SceneCanvas). `paused` stops painting without clearing (something
 * opaque covers it, the Theater).
 */
export function useEngineCanvas(draw: (eng: Engine, f: GLFrame) => void, opts: CanvasOpts & { opaque?: boolean; paused?: boolean } = {}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [ok, setOk] = useState(true)
  const drawRef = useRef(draw)
  drawRef.current = draw
  const optsRef = useRef(opts)
  optsRef.current = opts
  const reducedNow = useReducedMotion()
  const animate = (opts.animate ?? true) && !reducedNow && !opts.paused
  const engRef = useRef<Engine | null>(null)
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 })
  const failedPaint = useRef(false)

  const paintAt = (t: number) => {
    const eng = engRef.current
    if (!eng) return
    if (eng.lost) { setOk(false); return }
    const { w, h, dpr } = sizeRef.current
    if (w < 2 || h < 2) return
    const o = optsRef.current
    const d = o.drive?.current
    const f: GLFrame = {
      w, h, dpr, t, beat: d ? clamp(d.beat) : 0, energy: d ? clamp(d.energy) : 0,
      bass: d?.bass, mid: d?.mid, high: d?.high, drop: d?.drop, build: d?.build,
      seed: o.seed ?? 1, m: d?.m, owner: eng, flow: t + (o.seed ?? 1) * 3.7,
    }
    try { drawRef.current(eng, f) }
    catch (e) { if (!failedPaint.current) { failedPaint.current = true; console.warn('[cosmetics] paint failed', e) } }
  }

  useEffect(() => {
    const c = ref.current
    if (!c) return
    const eng = acquireEngine(c, opts.opaque)
    if (!eng) { setOk(false); return }
    engRef.current = eng
    const measure = () => {
      const w = Math.max(1, c.clientWidth), h = Math.max(1, c.clientHeight)
      const o = optsRef.current
      let dpr = Math.min(window.devicePixelRatio || 1, o.maxDpr ?? 2)
      const cap = o.maxPixels ?? 1.6e6
      if (w * h * dpr * dpr > cap) { const fit = Math.sqrt(cap / (w * h)); dpr = [2, 1.5, 1.25, 1, 0.8, 0.67, 0.5].find(s => s <= fit + 1e-6) ?? 0.5 }
      sizeRef.current = { w, h, dpr }
    }
    measure()
    /* A NEW SIZE IS TAKEN AT MOST 30 TIMES A SECOND. Taking it resizes the canvas (which
       clears it), so it is painted again at once; a size changing on every display frame
       (the sidebar folding: 200 ms, Home's background a little wider each frame) was the
       whole scene drawn up to 120 times a second, on a canvas that paints 15. Between two
       takes the picture before is stretched to the box; the last size is taken within 33 ms. */
    let tookAt = -1e9, takeT = 0
    const take = () => { takeT = 0; tookAt = performance.now(); measure(); paintAt(animateRef.current ? now() : (optsRef.current.still ?? 3)) }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (takeT) return
      const wait = tookAt + 1000 / 30 - performance.now()
      if (wait <= 1) take(); else takeT = window.setTimeout(take, wait)
    }) : null
    ro?.observe(c)
    return () => { ro?.disconnect(); clearTimeout(takeT); engRef.current = null; releaseEngine(c) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const animateRef = useRef(animate)
  animateRef.current = animate

  useEffect(() => {
    const c = ref.current
    if (!c || !engRef.current) return
    if (opts.paused) return
    if (!animate) { paintAt(opts.still ?? 3); return }
    paintAt(now())
    return subscribe(c, () => budgetOf(optsRef.current), paintAt)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [animate, opts.paused, ok])
  useEffect(reschedule, [opts.fps, opts.idleFps, opts.stillFps])

  useEffect(() => {
    if (!animateRef.current && !optsRef.current.paused) paintAt(optsRef.current.still ?? 3)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, opts.deps ?? [])

  useEffect(() => {
    const on = () => { if (!animateRef.current && !optsRef.current.paused) paintAt(optsRef.current.still ?? 3) }
    window.addEventListener('cz:asset', on)
    return () => window.removeEventListener('cz:asset', on)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { ref, ok }
}

/** Repaint every still canvas once web fonts arrive (canvas text uses them). */
export function fontsReady(): Promise<void> {
  if (typeof document === 'undefined' || !(document as any).fonts) return Promise.resolve()
  return (document as any).fonts.ready.then(() => undefined)
}
