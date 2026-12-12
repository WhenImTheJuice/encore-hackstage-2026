// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { FrameLoop } from './frameLoop'
// Performance environment detection. The single biggest cause of "the whole
// site is laggy" is a browser with hardware acceleration DISABLED: WebGL
// falls back to software rasterisation (SwiftShader/llvmpipe), which is
// 10-50x slower AND silently drops large textures (VRM models turn flat
// white). We detect that once, flip the site into LITE mode (static
// backgrounds, no backdrop blur, reduced 3D), and tell the user why.

let _lite: boolean | null = null
let _software = false
let _reason = ''

export function detectPerf(): { lite: boolean; software: boolean; reason: string } {
  if (_lite !== null) return { lite: _lite, software: _software, reason: _reason }
  let lite = false
  try {
    const forced = localStorage.getItem('dash.lite')      // '1' force on, '0' force off
    if (forced === '1') { _lite = true; _reason = 'forced'; return { lite: true, software: false, reason: _reason } }
    if (forced === '0') { _lite = false; _reason = 'forced off'; return { lite: false, software: false, reason: _reason } }
  } catch {}
  try {
    const cv = document.createElement('canvas')
    const gl = (cv.getContext('webgl2') || cv.getContext('webgl')) as WebGLRenderingContext | null
    if (!gl) { _lite = true; _software = true; _reason = 'no webgl'; return { lite: true, software: true, reason: _reason } }
    const dbg = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : ''
    if (/swiftshader|llvmpipe|software|microsoft basic render/i.test(renderer)) {
      _software = true
      lite = true
      _reason = `software rendering (${renderer.slice(0, 48)})`
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  } catch {}
  try {
    if (!lite && (navigator.hardwareConcurrency || 8) <= 2) { lite = true; _reason = 'low-core cpu' }
  } catch {}
  _lite = lite
  return { lite, software: _software, reason: _reason }
}

export const isLite = () => detectPerf().lite
export const isSoftwareGL = () => detectPerf().software

// Apply site-wide lite css (kills backdrop blur -- the #1 paint cost
// without GPU compositing -- and decorative animations).
export function applyLiteClass() {
  try { if (detectPerf().lite) document.body.classList.add('lite') } catch {}
}

// ---- runtime FPS watchdog -------------------------------------------------
// The boot check above only catches a MISSING GPU. A browser with its own
// performance/efficiency mode off, a battery saver, a weak iGPU under load,
// or ten heavy tabs still janks -- so the site now watches its OWN frame
// cadence and flips itself into lite mode after sustained jank. This is what
// "runs flawlessly regardless of browser settings" means in practice: the
// site adapts, the user never has to find a setting.
//   * counts only frames while the tab is VISIBLE,
//   * a frame gap > 84ms (worse than ~12fps) accumulates as jank; smooth
//     frames pay it back at 1/4 rate, so brief spikes (page load, GC) never
//     trigger it -- only sustained struggle (~4s of cumulative jank) does,
//   * respects an explicit user override (localStorage dash.lite = '0'),
//   * fires `onLite` once so the app can toast why the look just changed.
export function startFpsWatchdog(onLite?: (reason: string) => void): () => void {
  try {
    if (document.body.classList.contains('lite')) return () => {}
    if (localStorage.getItem('dash.lite') === '0') return () => {}   // user said never
  } catch {}
  let debt = 0
  let last = performance.now()
  let stopped = false
  /* THE WATCHDOG MUST NOT BE THE THING THAT NEEDS WATCHING.
     This loop existed only to time frames, but a rAF loop that re-arms itself
     forever holds the renderer, the compositor and the GPU process open at
     the display's refresh rate -- 240 wake-ups a second on this machine --
     for a measurement nobody is reading. Jank only matters while somebody is
     looking, so it watches while the window is focused and stops dead when it
     is not. Nothing is lost: the moment focus comes back it starts counting
     again, from a clean slate, so a blurred spell can never be mistaken for
     jank either. */
  /* AND IT MUST NOT MULTIPLY EITHER.
     The first version of this cleared a `watching` flag on blur and, on
     focus, requested a new animation frame -- without cancelling the one
     already queued. Both then re-armed themselves, so every blur->focus pair
     DOUBLED the number of watchdog loops, unbounded, for the life of the
     page. Worse than the wasted wake-ups: they share `last`, so each callback
     sees a dt of nearly zero, and the watchdog silently stops detecting the
     jank it is causing. Same defect the renderers had; same cure. */
  const tick = (now: number) => {
    if (stopped) return
    const dt = now - last
    last = now
    if (!document.hidden && dt < 4000) {   // ignore wake-from-hidden jumps
      if (dt > 84) debt += dt
      else debt = Math.max(0, debt - dt * 0.25)
      if (debt > 4000) {
        try { document.body.classList.add('lite') } catch {}
        _lite = true
        _reason = 'sustained low framerate'
        onLite?.(_reason)
        return                              // job done -- stop watching
      }
    }
  }
  const loop = new FrameLoop({
    tick: () => tick(performance.now()),
    // Not watching at all while unfocused: jank only matters while somebody
    // is looking, and idling here would still cost a wake-up per interval.
    shouldIdle: () => true,
    idleGap: () => 1e9,
  })
  const onBlur = () => { loop.stop() }
  const onFocus = () => {
    if (stopped) return
    debt = 0                                // a pause is not jank
    last = performance.now()
    loop.start()
  }
  let focusedNow = true
  try {
    focusedNow = document.hasFocus()
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
  } catch { /* no window: behave as before */ }
  if (focusedNow) { last = performance.now(); loop.start() }
  return () => {
    stopped = true
    loop.stop()
    try {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    } catch { /* ok */ }
  }
}
