// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { useEffect, useRef } from 'react'
import { VisualDrive } from '../lib/audioDrive'

// The LIVING lite sphere. When the site is in lite mode (no GPU, software
// WebGL, or the runtime FPS watchdog fired) the shader sphere is unusable --
// but she must never turn into a dead gradient circle. This is a Canvas2D
// orb that breathes, wobbles, and still reacts to music and voice, at ~30fps
// with a handful of path fills per frame -- comfortably cheap even on pure
// CPU rendering. Honors the same core props as the GL sphere so it can stand
// in anywhere (Home, Landing, Wallpaper).
export default function SphereLite({
  size = 360,
  colorA = [0.77, 0.64, 0.35],
  colorB = [0.35, 0.9, 0.77],
  mode = 'idle',
  audioActive = false,
  audioRef,
  idleWhenBlurred = false,
  viz,
}: {
  size?: number
  colorA?: number[]
  colorB?: number[]
  mode?: string
  audioActive?: boolean
  audioRef?: React.MutableRefObject<{ level: number; bass: number; mid: number; treble: number; beat: number; beatEnergy: number; voice: number; punchBass: number; punchMid: number; punchTreble: number; punchLevel: number; dynamics: number }>
  /** The reactivity sliders. Threaded through the live ref, never the effect
   *  deps: a dep would rebuild the canvas and reset the drive on each drag. */
  viz?: Record<string, number>
  /** Idle right down while the window is open but not focused. Same contract
   *  as the GL sphere: opt-in, so the desktop pet and the wallpaper -- which
   *  are unfocused for their whole lives -- keep running properly. */
  idleWhenBlurred?: boolean
  // the GL sphere takes many more props; extras are accepted + ignored
  [key: string]: unknown
}) {
  const cvRef = useRef<HTMLCanvasElement>(null)
  // `viz` rides the live ref rather than the effect deps on purpose: putting
  // it in the deps would tear down and rebuild the canvas -- and reset the
  // drive -- on every drag of a slider.
  const liveRef = useRef({ mode, audioActive, a: colorA, b: colorB, idle: idleWhenBlurred,
                           viz: viz as Record<string, number> | undefined })
  liveRef.current.mode = mode
  liveRef.current.audioActive = audioActive
  liveRef.current.a = colorA
  liveRef.current.b = colorB
  liveRef.current.idle = idleWhenBlurred
  liveRef.current.viz = viz as Record<string, number> | undefined

  useEffect(() => {
    const cv = cvRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return
    cv.width = size; cv.height = size          // DPR 1 on purpose: cheap
    const rgba = (v: number[], al: number) =>
      `rgba(${(v[0] * 255) | 0},${(v[1] * 255) | 0},${(v[2] * 255) | 0},${Math.max(0, Math.min(1, al)).toFixed(3)})`

    /* A TIMER, NOT requestAnimationFrame.
       This orb only wants ~30fps, and it used to get there by re-arming rAF
       every frame and returning early on the ones it did not want. On a 240Hz
       display that asks the browser for 240 frames a second and holds the
       whole renderer/compositor/GPU pipeline open at that rate -- measured at
       well over a core on this machine, for a window nobody was looking at.
       Asking for a frame only when we intend to draw one costs what the
       drawing costs and nothing more. */
    let timer = 0, last = 0, t = 0
    // COMPUTED, NEVER LATCHED. Setting a `blurred` flag on the blur event
    // meant that starting the music while this window was in the background
    // left the body at the idle rate until it was focused again -- and
    // playing music in another window is the normal way to use a visualiser.
    // (This loop is a single timer chain and re-arms once at the top of tick,
    // so it never had the doubling defect the rAF-based renderers did.)
    let focused = typeof document === 'undefined' || document.hasFocus()
    const isIdle = () => liveRef.current.idle && !focused
    const onBlur = () => { focused = false }
    const onFocus = () => { focused = true }
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    // the SAME shared mapping the full sphere and the cluster use, so lite
    // mode is a smaller drawing of the same reaction rather than its own
    const drive = new VisualDrive()
    const sm = { bass: 0, level: 0, voice: 0, treble: 0, punch: 0, pop: 0 }
    const rings: { r: number; a: number }[] = []
    const cx = size / 2, cy = size / 2

    const tick = () => {
      // hidden: barely tick at all. Unfocused: a slow, living idle. Yours: 30fps.
      const gap = document.hidden ? 1000 : isIdle() ? 125 : 33
      timer = window.setTimeout(tick, gap)
      if (document.hidden) { last = 0; return }
      const now = performance.now()
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.033
      const dtAudio = last ? Math.min(0.25, (now - last) / 1000) : 0.033
      last = now; t += dt

      const L = liveRef.current
      const A = L.audioActive && audioRef ? audioRef.current : null
      // The reactivity sliders apply here too. They were being dropped, so a
      // user who turned sensitivity up saw no change in the fallback body.
      /* The AUDIO mapping is stepped with REAL seconds. The clamp above is a
         physics guard for this renderer's own motion; using it for the drive
         too made her musical clock run slower than the music whenever the
         machine could not keep up. See EVENT_SUB_HZ in lib/audioDrive.ts. */
      const D = drive.step(dtAudio, A, L.viz)
      sm.bass = D.bass; sm.level = D.level; sm.voice = D.voice; sm.treble = D.treble
      // the SUB region (40..109 Hz), which is the kick, rather than a mean
      // over the whole bottom fifth of the spectrum
      sm.punch = D.sub; sm.pop = D.pop
      if (D.beatFired) rings.push({ r: 1.02, a: 0.45 + 0.4 * D.beatEnergy })

      const m = L.mode
      const breathe = Math.sin(t * (m === 'thinking' ? 3.2 : m === 'talking' ? 5.2 : 1.4))
        * (m === 'talking' ? 0.022 : 0.012)
      // the deviation carries the pulse here too -- driven by the absolutes
      // alone this radius moved by well under a pixel over a whole track
      const R = size * (0.285 + breathe + sm.punch * 0.055 + sm.pop * 0.030
                        + sm.bass * 0.018 + sm.level * 0.010)

      ctx.clearRect(0, 0, size, size)

      // soft glow pool under the body (stronger with the music)
      const glowR = R * (1.5 + sm.level * 0.30 + sm.punch * 0.55 + sm.pop * 0.40)
      const glow = ctx.createRadialGradient(cx, cy, R * 0.3, cx, cy, glowR)
      glow.addColorStop(0, rgba(L.b, 0.16 + sm.level * 0.22))
      glow.addColorStop(1, rgba(L.b, 0))
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, size, size)

      // the body: a gently wobbling blob; voice adds a fast rim ripple so
      // speech is visibly ITS OWN thing even in lite mode
      ctx.beginPath()
      const N = 30
      for (let i = 0; i <= N; i++) {
        const th = (i / N) * Math.PI * 2
        let rr = R * (1
          + Math.sin(th * 3 + t * 1.3) * 0.028
          + Math.sin(th * 5 - t * 1.9) * (0.018 + sm.level * 0.03)
          + (m === 'thinking' ? Math.sin(th * 7 + t * 4.2) * 0.02 : 0))
        rr += R * sm.voice * 0.055 * Math.sin(th * 9 - t * 7.5)
        const x = cx + Math.cos(th) * rr, y = cy + Math.sin(th) * rr
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y)
      }
      ctx.closePath()
      const grad = ctx.createRadialGradient(cx - R * 0.32, cy - R * 0.36, R * 0.1, cx, cy, R * 1.12)
      grad.addColorStop(0, rgba(L.a, 1))
      grad.addColorStop(0.6, rgba(L.b, 0.95))
      grad.addColorStop(1, 'rgba(8,10,16,0.92)')
      ctx.fillStyle = grad
      ctx.fill()

      // treble sparkle: a few twinkling points riding the upper rim
      if (sm.treble > 0.08) {
        ctx.fillStyle = rgba([1, 1, 1], 0.35 + sm.treble * 0.4)
        for (let i = 0; i < 5; i++) {
          const th = -0.4 - i * 0.5 + Math.sin(t * 2 + i * 3.1) * 0.15
          const rr = R * (1.03 + 0.05 * Math.sin(t * 6 + i * 2.2) * sm.treble)
          const s = 1 + sm.treble * 2.2
          ctx.fillRect(cx + Math.cos(th) * rr - s / 2, cy + Math.sin(th) * rr - s / 2, s, s)
        }
      }

      // beat rings expanding outward
      for (let i = rings.length - 1; i >= 0; i--) {
        const g = rings[i]
        g.r += dt * 1.1
        g.a -= dt * 1.3
        if (g.a <= 0 || g.r > 1.9) { rings.splice(i, 1); continue }
        ctx.strokeStyle = rgba(L.b, g.a)
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(cx, cy, R * g.r, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
    tick()
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [size, audioRef])

  return <canvas ref={cvRef} style={{ width: size, height: size }} className="select-none" aria-hidden />
}
