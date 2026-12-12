// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
// ═══════════════════════════════════════════════════════════════════════════
//  ONE render loop, and exactly one, for the whole life of a visualiser.
//
//  WHY THIS FILE EXISTS
//
//  "The more the visualiser stays on, the more erratic it becomes, and the
//   only way to fix it is restarting the app -- not even restarting the
//   visualiser fixes it."
//
//  Every renderer hand-rolled the same pattern: a callback that re-arms itself
//  with requestAnimationFrame while the window is focused and with a timer
//  while it is not, plus blur/focus handlers to switch between the two. The
//  sphere's version carried this comment:
//
//      "Cancelling the pending timer keeps focus->blur->focus from leaving
//       two loops running."
//
//  It cancelled the TIMER. It never cancelled the pending ANIMATION FRAME:
//
//      1. focused, a rAF callback R1 is queued
//      2. blur   -> blurred = true.  R1 is still queued.
//      3. focus  -> arrives before R1 has run, so no timer exists to cancel,
//                   and it queues R2.
//      4. R1 and R2 both run. Each re-arms itself at the top of the callback.
//
//  A fast blur->focus pair therefore DOUBLED the number of concurrent render
//  loops, and `raf` only ever held the most recent handle, so nothing could
//  cancel the strays -- not even the unmount cleanup. Ten window switches is
//  up to a thousand callbacks a frame, all contending for the main thread.
//
//  Window switching is exactly what someone does while playing music, which
//  is why it grew the longer the visualiser was used; the loops live in the
//  renderer's own effect, which is why restarting the CAPTURE did nothing;
//  and a page reload is what finally cleared them, which is why only
//  restarting the app worked.
//
//  The cure is to stop hand-rolling it. This owns both handles, guarantees at
//  most one is ever outstanding, and is a pure function of an injected clock
//  and scheduler so the guarantee can actually be TESTED rather than asserted
//  in a comment. See scripts/verify_frameloop.mjs.
// ═══════════════════════════════════════════════════════════════════════════

/** Everything the loop touches from the outside, injectable for tests. */
export interface FrameHost {
  requestFrame(cb: () => void): number
  cancelFrame(handle: number): void
  setTimer(cb: () => void, ms: number): number
  clearTimer(handle: number): void
}

export const domHost: FrameHost = {
  requestFrame: (cb) => requestAnimationFrame(cb),
  cancelFrame: (h) => cancelAnimationFrame(h),
  setTimer: (cb, ms) => window.setTimeout(cb, ms),
  clearTimer: (h) => window.clearTimeout(h),
}

export interface FrameLoopOptions {
  /** The work. Called at most once per scheduled wake-up. */
  tick(): void
  /**
   * Idle instead of riding vsync? Evaluated fresh at every scheduling
   * decision rather than latched on a blur event -- latching meant that
   * starting the music while the window was in the background left the body
   * stuck on the idle timer until it was focused again, which is the normal
   * way anyone uses a music visualiser.
   */
  shouldIdle(): boolean
  /** Milliseconds between wake-ups while idling. */
  idleGap(): number
  /**
   * Milliseconds until the next paint is due while NOT idling (optional). A
   * renderer that paints at 60 on a 120 Hz display (a MacBook Pro's ProMotion)
   * used to be woken on every one of those 120 frames to throw half of them
   * away; each wake-up still runs the page's frame machinery and the GPU
   * process's. With this the loop sleeps on a timer until shortly before the
   * paint is due and only then asks for the frame, which still lands on vsync.
   */
  nextIn?(): number
  host?: FrameHost
}

export class FrameLoop {
  private raf = 0
  private timer = 0
  private running = false
  private readonly host: FrameHost
  private readonly o: FrameLoopOptions
  /** Diagnostics: how many wake-ups are outstanding. MUST never exceed 1. */
  get pending(): number { return (this.raf ? 1 : 0) + (this.timer ? 1 : 0) }

  constructor(o: FrameLoopOptions) {
    this.o = o
    this.host = o.host || domHost
  }

  /** Cancel whatever is outstanding. Safe to call at any time, repeatedly. */
  private disarm(): void {
    if (this.raf) { this.host.cancelFrame(this.raf); this.raf = 0 }
    if (this.timer) { this.host.clearTimer(this.timer); this.timer = 0 }
  }

  /**
   * Arm exactly one wake-up, cancelling anything already outstanding. This is
   * the ONLY place a wake-up is created, and it disarms first unconditionally,
   * which is the whole fix: no sequence of calls can leave two behind.
   */
  arm(): void {
    if (!this.running) return
    this.disarm()
    if (this.o.shouldIdle()) {
      this.timer = this.host.setTimer(this.fire, this.o.idleGap())
      return
    }
    /* A PAINT NOT DUE ON THE NEXT FRAME: sleep until 2.5 ms before it, then
       ask for the frame, which lands on the vsync it is due on (see
       FrameLoopOptions.nextIn). It used to sleep only for a paint more than
       12 ms away and to wake 6 ms early. Her own frame's work (2-4 ms) leaves
       the next 60 fps paint 11-13 ms away, so the frame was asked for at once
       and landed on the 120 Hz frame in between, to be thrown away: measured
       2026-11-09, the page woke 116 times a second for 60 paints. And at 30
       (calm) waking 6 ms early landed on the frame before the due one. 2.5 ms
       before the paint is after the vsync before it and before the one it is
       due on, at 60 and at 30, on 120 and on 60 Hz panels. */
    const wait = this.o.nextIn ? this.o.nextIn() : 0
    if (wait > 3) this.timer = this.host.setTimer(this.wake, wait - 2.5)
    else this.raf = this.host.requestFrame(this.fire)
  }

  /** the sleep before a paint is over: ask for the frame it lands on */
  private readonly wake = (): void => {
    this.timer = 0
    if (!this.running) return
    this.disarm()
    if (this.o.shouldIdle()) { this.arm(); return }
    this.raf = this.host.requestFrame(this.fire)
  }

  private readonly fire = (): void => {
    // This callback has been delivered, so neither handle is outstanding any
    // more. Clearing them BEFORE the work means a blur/focus handler that
    // fires re-entrantly during tick() still ends up with exactly one.
    this.raf = 0
    this.timer = 0
    if (!this.running) return
    // The work first, the re-arm after it -- in a finally, so a tick that
    // throws still re-arms and one bad frame never kills the loop. Arming
    // after the work is what lets nextIn() see the paint that just happened;
    // arm() disarms first, so a re-entrant refresh() inside tick() still
    // leaves exactly one wake-up.
    try {
      this.o.tick()
    } finally {
      this.arm()
    }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.arm()
  }

  stop(): void {
    this.running = false
    this.disarm()
  }

  /** The idle/active decision may have changed; re-evaluate it now. */
  refresh(): void {
    if (this.running) this.arm()
  }
}
