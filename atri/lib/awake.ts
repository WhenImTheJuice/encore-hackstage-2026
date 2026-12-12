// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/*
  ONE ANSWER TO "IS ANYONE LOOKING AT THIS".

  Every animated surface on the site owns a requestAnimationFrame loop, and
  they disagreed about when to stop. The sphere and the cluster idle down when
  the window loses focus (opt-in, and Home passes it). The public-page fields
  stop when the tab is HIDDEN but keep running at full rate while the window is
  merely behind another one. The orbit ring, the desktop pet and the tool
  pulses never stopped at all.

  Hidden and unfocused are not the same thing, and only one of them is handled
  for you: the browser throttles rAF for a hidden tab, but a visible window
  that simply is not focused -- which is what an Electron app is for most of
  its life, sitting on a second monitor -- gets the full 60 or 120 frames a
  second of work, forever. That is the "why is this using CPU when I'm not
  even using it" bill.

  So: one module, one listener set, one answer, and a helper that turns any
  existing loop into one that costs nothing when nobody is watching.
*/

type Listener = (awake: boolean) => void

let focused = typeof document !== 'undefined' ? document.hasFocus() : true
let visible = typeof document !== 'undefined' ? !document.hidden : true
const listeners = new Set<Listener>()

function emit() {
  const a = focused && visible
  for (const fn of listeners) {
    try { fn(a) } catch { /* a broken listener must not stop the rest */ }
  }
}

if (typeof window !== 'undefined') {
  addEventListener('focus', () => { if (!focused) { focused = true; emit() } })
  addEventListener('blur', () => { if (focused) { focused = false; emit() } })
  document.addEventListener('visibilitychange', () => {
    const v = !document.hidden
    if (v !== visible) { visible = v; emit() }
    // a window can be restored without a focus event on some platforms
    if (v && document.hasFocus() !== focused) { focused = document.hasFocus(); emit() }
  })
}

/** Is the window both visible AND focused right now? */
export const isAwake = () => focused && visible
/** Visible, but possibly behind another window. */
export const isVisible = () => visible

export function onAwakeChange(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

/*
  LOOKED AT, AND BEING USED.
  A focused window nobody has touched for a few seconds is being watched, not
  driven: ambient motion can take fewer frames then without anyone seeing the
  difference, and the first touch (the pointer, a key, the wheel) brings the
  full rate back in the same frame -- which is exactly when smoothness shows.
*/
const STILL_MS = 3000
let touchedAt = typeof performance !== 'undefined' ? performance.now() : 0
let stillTimer = 0
const stillListeners = new Set<() => void>()
const stillEmit = () => { for (const fn of stillListeners) { try { fn() } catch { /* keep going */ } } }
if (typeof window !== 'undefined') {
  const touch = () => {
    const wasStill = isStill()
    touchedAt = performance.now()
    if (wasStill) stillEmit()
    // and tell everyone again when it goes still
    if (stillTimer) clearTimeout(stillTimer)
    stillTimer = window.setTimeout(() => { stillTimer = 0; stillEmit() }, STILL_MS + 20)
  }
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) addEventListener(ev, touch, { passive: true, capture: true })
}
/** Focused, but nobody has touched the window for a few seconds. */
export const isStill = () => performance.now() - touchedAt > STILL_MS
/** Fires when the window goes still and when it is touched again. */
export function onStillChange(fn: () => void): () => void {
  stillListeners.add(fn)
  return () => { stillListeners.delete(fn) }
}

/*
  RESTING: NOBODY IS USING IT, SO NOTHING MOVES ("it should consume nothing at
  all if possible").
  An open window nobody touches -- behind another app, or focused while you
  read your phone -- is the state the app spends most of its life in, and
  every frame drawn then is heat for nobody. So after a while untouched
  everything that only animates (her body, Home's background, the particles)
  holds its last frame and draws nothing at all:
    - not focused: 20 s after you left it (her slow heartbeat until then, so
      she is not frozen the moment you glance away);
    - focused: 60 s after the last touch.
  It wakes in the same frame: the pointer over the window, a click or a key,
  focus, and Atri herself -- talking, thinking, a reaction, a new message
  (stirPage) -- or music (holdAwake: nothing rests while it plays). The
  desktop buddy and the wallpaper never rest; being alive is their job.
*/
const REST_FOCUSED_MS = 60_000
const REST_AWAY_MS = 20_000
const NEVER_RESTS = typeof window !== 'undefined' && (() => {
  try { const q = new URLSearchParams(window.location.search); return q.get('buddy') === '1' || q.get('wallpaper') === '1' } catch { return false }
})()
let stirredAt = typeof performance !== 'undefined' ? performance.now() : 0
const holds = new Set<string>()
let resting = false
let restTimer = 0
const restListeners = new Set<(resting: boolean) => void>()

function restDue(): number {
  return stirredAt + (focused && visible ? REST_FOCUSED_MS : REST_AWAY_MS)
}
function decideRest() {
  const r = !NEVER_RESTS && holds.size === 0 && typeof performance !== 'undefined' && performance.now() >= restDue()
  if (restTimer) { clearTimeout(restTimer); restTimer = 0 }
  if (!r && !NEVER_RESTS && holds.size === 0 && typeof window !== 'undefined') {
    restTimer = window.setTimeout(decideRest, Math.max(50, restDue() - performance.now() + 20))
  }
  if (r !== resting) {
    resting = r
    for (const fn of restListeners) { try { fn(r) } catch { /* keep going */ } }
  }
}
/** Something happened that someone may be watching: no rest for a while. */
export function stirPage() {
  if (typeof performance === 'undefined') return
  stirredAt = performance.now()
  // an armed timer re-reads stirredAt when it fires, so a stream of pointer
  // moves costs one assignment each; only waking (or a missing timer) decides now
  if (resting || !restTimer) decideRest()
}
/** Keep the page awake while `on` (music playing, a call...); `key` names the holder. */
export function holdAwake(key: string, on: boolean) {
  const had = holds.has(key)
  if (on) holds.add(key); else holds.delete(key)
  if (had !== on) { stirredAt = typeof performance !== 'undefined' ? performance.now() : 0; decideRest() }
}
/** Nobody is using the window: animation should hold its last frame. */
export const isResting = () => resting
export function onRestChange(fn: (resting: boolean) => void): () => void {
  restListeners.add(fn)
  return () => { restListeners.delete(fn) }
}
if (typeof window !== 'undefined') {
  // input over the window (the pointer counts even when the window is not focused)
  for (const ev of ['pointermove', 'pointerdown', 'keydown', 'wheel']) addEventListener(ev, stirPage, { passive: true, capture: true })
  // coming back to it, or leaving it (the 20 s grace starts when you leave)
  onAwakeChange(stirPage)
  decideRest()
}

/**
 * Drive `frame` at full rate while the window is being looked at, and at
 * `idleMs` between frames when it is not. Returns a stop function.
 *
 * `idleMs = 0` parks the loop completely -- right for decoration that nobody
 * can see. Anything alive (her, the pet) should keep a slow heartbeat so it is
 * not frozen in place the moment you glance away, and so it does not lurch
 * when you come back.
 */
export function rafAwake(frame: (now: number) => void, idleMs = 0): () => void {
  let raf = 0
  let timer = 0
  let stopped = false

  const tick = (now: number) => {
    if (stopped) return
    // SCHEDULE FIRST. If `frame` throws, a re-arm placed after it never runs
    // and the loop is dead for the rest of the page's life -- one bad frame
    // and the sphere stops moving until you reload. Every hand-written loop in
    // this codebase already re-arms before doing the work; this one has to as
    // well. The throw still propagates to the browser's own handler, so it is
    // reported rather than swallowed.
    schedule()
    frame(now)
  }
  const schedule = () => {
    if (stopped) return
    if (isAwake()) {
      raf = requestAnimationFrame(tick)
    } else if (idleMs > 0) {
      timer = window.setTimeout(() => tick(performance.now()), idleMs)
    }
    // idleMs === 0 and not awake: nothing is scheduled; the wake below restarts
  }
  const off = onAwakeChange(a => {
    if (stopped) return
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (timer) { clearTimeout(timer); timer = 0 }
    if (a || idleMs > 0) schedule()
  })

  schedule()
  return () => {
    stopped = true
    off()
    if (raf) cancelAnimationFrame(raf)
    if (timer) clearTimeout(timer)
  }
}
