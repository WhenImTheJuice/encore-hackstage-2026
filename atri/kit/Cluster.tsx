// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { useEffect, useMemo, useRef } from 'react'
import { build, draw, rewire, clamp, lerp, OCT, TAU as TAU2, type HerModel } from './her'
import { onGroundChange, tokenHex, isDarkGround } from '../lib/ground'
import { hexToRgb, rgbToHex, rgbToHsv, hsvToRgb, hsvToHex } from './Hue'
import type { SphereFx, Viz } from '../lib/theme'
import { isApp } from '../lib/atriApp'
import { VisualDrive, type DriveInput, type DriveViz } from '../lib/audioDrive'
import { FrameLoop } from '../lib/frameLoop'
import { isResting, onRestChange } from '../lib/awake'

/* ============================================================================
   HER BODY.

   The engraved cluster, driven by what she is actually doing. The previous
   version took a colour and a spin rate and ignored everything else, which is
   why every sphere setting appeared to do nothing: the visualiser, the tap
   ripple, the supernova, thinking, speaking, the drag, the poke and all
   twenty-four effect switches were wired to a component that never read them.

   Everything is read from ONE live ref, sampled per frame, so changing a
   setting is instant and never restarts the animation.

   TWO RULES THAT SHAPE THE WHOLE FILE
   1. Her colour is HER COLOUR. The ladders used to run 60% of the way to the
      ground, so a chosen red arrived as a dusty pink. The near steps are now
      the exact value and only the far steps recede.
   2. No mark is drawn at partial alpha. Distance is a smaller, paler ink from
      a fixed ladder. Alpha over a ground is how you get grey mud.
   ========================================================================== */

/* --- the model, one per shape -------------------------------------------- */
const MODELS = new Map<string, HerModel>()
function model(seed: number, hubs: number, dense: boolean): HerModel {
  const key = seed + ':' + hubs + (dense ? ':d' : ':l')
  let m = MODELS.get(key)
  if (!m) {
    // The member count IS the constellation count: every member pulls a swarm
    // and a set of connections with it, so interior and limb scale with it or a
    // dense sky looks sparse and a sparse one looks like fog.
    const k = hubs / 78
    m = build(dense
      ? { seed, groups: 24, hubs, interior: Math.round(4200 * (0.55 + k * 0.45)), limb: 2400, pulses: Math.max(24, Math.round(88 * k)), warmShare: 0.30, coolShare: 0.07 }
      : { seed, groups: 24, hubs: Math.round(hubs * 0.7), interior: Math.round(1600 * (0.55 + k * 0.45)), limb: 1000, pulses: Math.max(16, Math.round(40 * k)), warmShare: 0.30, coolShare: 0.07 })
    MODELS.set(key, m)
    // Never hold more than a handful: each is ~11k marks of geometry.
    /* Two, not six. Each model is ~11,000 mark objects plus five typed
       arrays over them -- on the order of two megabytes -- and in practice
       exactly one shape is ever on screen. Six was six times the resident
       cost for a cache that never gets a second hit. */
    while (MODELS.size > 2) {
      const oldest = MODELS.keys().next().value as string | undefined
      if (oldest === undefined || oldest === key) break
      MODELS.delete(oldest)
    }
  }
  return m
}

/* --- the ink ladders ------------------------------------------------------ */
const mix = (a: [number, number, number], b: [number, number, number], t: number) =>
  rgbToHex(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t)

/**
 * Five steps, near to far. Step 0 is the colour EXACTLY as chosen; the rest
 * recede toward the ground on a curve that stays saturated for two steps
 * before it lets go. The old linear 0..0.62 mix meant most marks were a wash
 * of the ground with a hint of the colour in it, which is why the sphere never
 * looked like the colour that was picked.
 */
function ladder(from: string, ground: string, reach: number, curve = 1.6, lift = 0): string[] {
  const a = hexToRgb(from), g = hexToRgb(ground)
  const [h, sa, va] = rgbToHsv(...a)
  const n = lift !== 0 ? 3 : 4
  return [0, 1, 2, 3, 4].map(i => {
    /*
      THE HIGHLIGHT. Without it the brightest thing anywhere in her is EXACTLY
      the colour that was picked, and every other mark is a step down from it
      toward the ground -- so a chosen blue is a field of blue and darker blue,
      with no light falling on any of it. That is what reads as plain, and no
      amount of bloom fixes it, because a glow around a flat colour is still a
      flat colour.

      Step zero is now her colour WITH THE LIGHT ON IT: the value pushed up
      toward white and a little of the chroma given away, which is what a lit
      surface does. Step one is the exact value that was chosen, and the rest
      recede as before. Her range therefore runs highlight -> colour -> shadow
      instead of colour -> shadow, and it is the top half that was missing.
    */
    if (lift !== 0 && i === 0) {
      if (lift > 0) {
        // on a dark ground, light means going toward white
        const v2 = Math.min(1, va + (1 - va) * lift * 0.9 + lift * 0.14)
        return rgbToHex(...hsvToRgb(h, Math.max(0, sa * (1 - lift * 0.42)), v2))
      }
      /* On a LIGHT ground it means the opposite. A pale highlight on cream is
         invisible, so the lit step is the DEEPEST, most saturated one -- which is
         what a lit mark looks like in ink on paper, and gives the same widening
         of the range in the direction the ground leaves room for. */
      const L = -lift
      return rgbToHex(...hsvToRgb(h, Math.min(1, sa * (1 + L * 0.4) + L * 0.08),
        Math.max(0.06, va * (1 - L * 0.40))))
    }
    const t = Math.pow((lift !== 0 ? i - 1 : i) / n, curve) * reach
    // keep the hue and most of the chroma on the near steps; the far ones fade
    const rgb = hsvToRgb(h, sa * (1 - t * 0.45), va * (1 - t * 0.15))
    return mix(rgb as [number, number, number], g, t)
  })
}

export interface ClusterInks { ramp: string[][]; paper: string; bloom: [string, string]; pulse: string }

/**
 * Her two coloured ladders swung toward a rotating hue, `k` of the way.
 *
 * This is the shader's `aT = blend3(aT, hueRGB((age * 2.4) % 1), bell)` on
 * arrival (Sphere.tsx:1340): she cycles colours wildly and then settles into her
 * own. Two ladders is ten colour conversions, so it is cheap enough to do on the
 * frames of a 3.6 second animation, and it is skipped entirely otherwise.
 */
function shiftHue(inks: ClusterInks, turn: number, k: number): ClusterInks {
  const a = hsvToHex(turn * 360, 0.85, 0.95)
  const b = hsvToHex((turn + 0.45) * 360, 0.85, 0.95)
  const toward = (from: string, to: string) => {
    const f = hexToRgb(from), t = hexToRgb(to)
    return mix(f as [number, number, number], t as [number, number, number], k)
  }
  const bent = (rung: string[], to: string) => rung.map(step => toward(step, to))
  return {
    ...inks,
    ramp: [inks.ramp[0], bent(inks.ramp[1], b), bent(inks.ramp[2], a)],
    bloom: [hexToRgb(a).join(','), hexToRgb(b).join(',')],
    pulse: toward(inks.pulse, a),
  }
}

/**
 * Read the ground off the live document and build her inks.
 *
 * `ink` is the colour of the marks that carry her STRUCTURE — most of them.
 * 'auto' follows the ground (near-white on a dark one, near-black on a light
 * one), which is what it has always done; a hex pins it.
 */
export function clusterInks(herHex?: string, ink?: string): ClusterInks {
  const dark = isDarkGround()
  const paper = tokenHex('--bg', dark ? '#111113' : '#EEECE7')
  const auto = dark ? '#F4F4F5' : '#181715'
  const structure = ink && ink !== 'auto' && /^#[0-9a-f]{6}$/i.test(ink) ? ink : auto
  const warm = herHex && /^#[0-9a-f]{6}$/i.test(herHex)
    ? herHex : tokenHex('--accent', dark ? '#E0B054' : '#965F10')
  const cool = tokenHex('--info', dark ? '#86A2E7' : '#2C468C')
  return {
    // The structural ladder falls away HARD: it is most of the marks, and if its
    // far steps stay bright she is a solid ball with no voids in it. A shallow
    // curve on a long reach means step one is already halfway gone.
    ramp: [
      // The structure keeps a small highlight too, or the coloured marks are the
      // only lit things in her and she reads as two materials rather than one.
      ladder(structure, paper, 0.94, 0.85, dark ? 0.22 : 0),
      ladder(cool, paper, 0.62, 1.2, dark ? 0.5 : -0.45),
      // her colour holds its value: it is what you actually read as colour
      ladder(warm, paper, 0.40, 1.5, dark ? 0.62 : -0.55),
    ],
    paper,
    /* The glow around a lit mark is the HIGHLIGHT's colour, not the base one.
       Blooming a mark in the same value it is already drawn in adds area and no
       light; blooming it in the value above adds light. */
    bloom: [hexToRgb(ladder(warm, paper, 0.40, 1.5, dark ? 0.62 : -0.55)[0]).join(','),
      hexToRgb(ladder(cool, paper, 0.62, 1.2, dark ? 0.5 : -0.45)[0]).join(',')],
    pulse: ladder(warm, paper, 0.42, 1.6, dark ? 0.7 : -0.55)[0],
  }
}

/* --- what the caller hands over ------------------------------------------ */
export interface ClusterProps {
  /** Her colour. */
  color?: string
  /** The structural marks: 'auto' follows the ground, a hex pins them. */
  ink?: string
  /** How many members the web is built from. 30 sparse .. 160 crowded. */
  hubs?: number
  /** How much of the box she fills, 0..1. */
  fill?: number
  /** Share of connections carrying a signal at rest, 0..1. */
  power?: number
  /** Turns per second at rest. */
  spin?: number
  /** idle | thinking | talking | asleep */
  mode?: string
  /** Live audio, sampled every frame. */
  levelRef?: { current?: Partial<DriveInput> | null }
  audioActive?: boolean
  /** Idle right down while the window is open but NOT focused. Opt-in: the
   *  desktop pet and the wallpaper are unfocused for their whole lives. */
  idleWhenBlurred?: boolean
  /** The visualiser's own tuning. */
  viz?: Viz
  /** Which effects are switched on. */
  fx?: Partial<SphereFx>
  /** Her mood, for the effects that read it. */
  moodLevel?: number
  moodEmotion?: string
  /** Bumping this fires one ripple. A tap. */
  pulseKey?: number
  /** Bumping this fires the supernova. */
  burstKey?: number
  /** A tap's position in her box, -1..1, plus a fire flag. Poke ripple. */
  pokeRef?: { current: { x: number; y: number; fire: boolean } }
  /** Accumulated drag, consumed as rotation. */
  rotRef?: { current: { x: number; y: number } }
  /** The cursor in her box, -1..1. Gaze and cursor gravity. */
  cursorRef?: { current: { x: number; y: number; over: boolean } }
  /** She leans in while you are typing. */
  userTyping?: boolean
  /** One-shot shell animations: enter, exit, deny, open, close. */
  anim?: { kind: string; key: number }
  /** How lit the marks belonging to no group are, 0..1. */
  presence?: number
  /** Draw one frame and stop. For a preview tile. */
  still?: boolean
  seed?: number
  className?: string
  style?: React.CSSProperties
  title?: string
}

type Ring = { born: number; from: number; amp: number; life: number; w: number }

/** How much bigger the canvas is than the space she is laid out in.
 *  Her drawn radius is divided by the same number, so she is the same size on
 *  screen and everything she throws outward has somewhere to go. */
const SPAN = 2.2

/** Exactly the durations the shader bodies use, so the same gesture takes the
 *  same time on every body. From components/Sphere.tsx. */
const ANIM_DUR: Record<string, number> = {
  enter: 3.6, exit: 3.0, open: 1.4, close: 1.0, deny: 1.6,
}

export default function Cluster(props: ClusterProps) {
  const box = useRef<HTMLDivElement | null>(null)
  const cv = useRef<HTMLCanvasElement | null>(null)
  const live = useRef(props)
  live.current = props

  const dense = useMemo(() => {
    try { return localStorage.getItem('dash.lite') !== '1' } catch { return true }
  }, [])
  const hubs = clamp(Math.round(props.hubs || 78), 24, 200)
  const seed = props.seed ?? 90210

  useEffect(() => {
    const host = box.current, c = cv.current
    if (!host || !c) return
    const ctx = c.getContext('2d')
    if (!ctx) return

    const reduce = typeof matchMedia === 'function'
      && matchMedia('(prefers-reduced-motion: reduce)').matches
    // constant for the life of the page; read once, used in the frame gate
    const APP = isApp()
    const M = model(seed, hubs, dense)
    let inks = clusterInks(live.current.color, live.current.ink)
    let W = 0, H = 0, visible = true
    /* NOT BEING LOOKED AT IS NOT THE SAME AS BEING HIDDEN.
       She paints every frame on purpose -- that is what makes her smooth --
       but on a 240Hz display that is 240 paints a second, and a window left
       open on a second monitor was still getting all of them. Worse, the
       loop re-arms rAF whether or not it paints, which holds the renderer,
       the compositor and the GPU process open at the display's rate on its
       own. Unfocused she comes back on a timer instead, so the pipeline is
       only woken when there is something to draw. */
    // resting (nobody is using the window, lib/awake.ts): no paints at all,
    // a slow heartbeat only, until the first touch wakes her
    const resting = () => isResting() && !live.current.audioActive
    const loop: FrameLoop = new FrameLoop({
      tick: () => { if (!resting()) frame(performance.now()) },
      shouldIdle: () => isIdle() || resting(),
      idleGap: () => (resting() ? 1500 : 100),
    })
    // Watching the sphere while ANOTHER window has focus is the normal way
    // to use a music visualiser -- the music is playing in that other window.
    // Idling on blur is right for a decorative background and exactly wrong
    // here, so an active capture opts out of it.
    const idleOnBlur = () => !!live.current.idleWhenBlurred && !live.current.audioActive
    let focused = typeof document === 'undefined' || document.hasFocus()
    /* COMPUTED, NEVER LATCHED -- and owned by FrameLoop.
       The old form latched a `blurred` flag on the blur event and, on focus,
       cancelled the pending TIMER but never the pending ANIMATION FRAME. A
       fast blur->focus pair therefore left two callbacks alive, each of which
       re-armed itself, so every such pair doubled the number of render loops
       for the life of the page. See lib/frameLoop.ts. */
    const isIdle = () => idleOnBlur() && !focused
    const onBlur = () => { focused = false; loop.refresh() }
    const onFocus = () => {
      focused = true
      last = 0; prev = 0                       // repaint at once, no stale gap
      loop.refresh()
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    const offRest = onRestChange(r => { if (!r) { last = 0; prev = 0 } loop.refresh() })
    /*
      THE DEVICE-PIXEL BUDGET.

      The canvas is SPAN^2 the area of the space she is laid out in, so on a big
      screen at a high pixel ratio it can reach four million device pixels, and
      clearing plus compositing that every frame is what took her from a solid
      120 to a 120 with one frame in eight doubled. It is not the drawing: with
      the canvas hidden the page holds 8.3ms at the ninetieth percentile, and
      with it shown the paint itself is 2.6ms.

      Bounded at 1.8 million. Her marks are one to three pixels across, so past
      the bound they are drawn a touch softer, which nobody has ever noticed,
      instead of the frame going long, which everybody does.
    */
    // Device-pixel BUDGET, tightened. Her marks are 1-3px, so a softer cap is
    // invisible, and the backing store is what a pathological browser/driver
    // balloons: 1.2M px caps the 2D canvas at ~4.8MB (was 7.2MB) and the ratio
    // at 1.75 stops a HiDPI laptop from doubling it again for no visible gain.
    /* The `Math.max(1, ...)` that used to wrap this DEFEATED THE BUDGET.
       The inner min computes the ratio that would hold the store at 1.2Mpx --
       and then the outer max floored it at 1, so the budget could only ever
       bind by going BELOW 1, which it was forbidden to do. It therefore never
       bound at all. Her canvas is 2.2x the sphere box in both axes, so at the
       default 1000px sphere that is 2200x2200 CSS px = 19.4MB of backing
       store, four times what the comment above promises, cleared and fully
       repainted every frame. Letting dpr fall below 1 is exactly what the
       comment already argues is invisible on 1-3px marks. */
    const dprCap = (w: number, h: number) =>
      Math.max(0.75, Math.min(devicePixelRatio || 1, 1.75, Math.sqrt(1.2e6 / Math.max(1, w * h))))
    let dpr = Math.min(devicePixelRatio || 1, 1.75)

    /* --- everything that eases ------------------------------------------- */
    let radius = 0            // eased toward the target, so resizing is smooth
    // THE shared audio -> motion mapping (lib/audioDrive.ts), the same class
    // Sphere.tsx and SphereLite.tsx step. This file used to keep its own copy
    // of the whole block, and the copies had drifted: different smoothing
    // (attack/release there, a symmetric lerp here), different clamps (1.0 vs
    // 1.4), a critically damped spring for the beat there and a linear decay
    // here, and `mid` used there and ignored here. Same track, two reactions.
    // The mapping is now read, not recomputed; only the BODY below is ours.
    const drive = new VisualDrive()
    // seeded lazily on the first frame instead of at construction: the ref
    // is read through the live props object, which this closure does not own.
    let swell = 0             // size response, shared with the spheres
    let shimmer = 0           // high end
    let bassPush = 0          // low end, soft-kneed by the drive
    let beat = 0              // beat spring (the drive's, not a local decay)
    let seeded = false        // adopt live levels on the first audible frame
    let rot = 0.6             // her own rotation, radians
    let spinVel = 0           // momentum from a flick
    let dragPrev = 0          // the last drag value consumed
    let leanX = 0, leanY = 0  // eased cursor lean
    let breath = 0            // heartbeat / breath phase
    let flash = 0             // decaying whiteout
    let surge = 0             // thinking
    let lastPulse = -1, lastBurst = -1, lastAnim = -1
    const rings: Ring[] = []
    // the shader's own reaction clocks: -1 means idle
    let clickAt = -1, novaAt = -1, animAt = -1, animKind = ''
    let tilt = 0              // eased vertical turn, from the same drag
    let dragPrevY = 0
    let lastThink = 0        // the index of the last thought that struck
    let churn = 0            // the spike's peaks turn over while one is held
    let thinkPh = 0          // her thoughts, counted: one per turn of this
    let thinkTurn = 0        // which side the next one enters from
    let perk = 0             // eased: she has noticed you typing
    let pulT = 0             // the signals' own clock, see her.ts `pulseT`
    /* The liquid's own state, eased toward a target every frame so that nothing
       it does can ever begin or end on a single frame. */
    /* ZERO, from the very first frame. It used to start at the old resting
       depth and ease down to nothing over about a second, so every time Home
       mounted -- opening the app, coming back to the Home tab -- she appeared
       visibly lumpy and then pulled herself into a sphere. Nothing is meant to
       deform her until something happens to her, and that includes arriving. */
    let liq = 0              // how deep her surface runs; 0 is at rest
    let eru = 0              // the eruption field's amplitude
    let rdg = 0              // how ridged the eruption is
    let detail = 1           // how much of her is worth drawing, see `frame`
    let sct = 0              // how far she has come apart
    let rewireAt = -1        // when the new constellations are chosen
    let rewired = true
    let joltAt = -1          // when the members were last thrown, one by one
    let joltAmp = 0
    let joltDir: [number, number, number] | null = null
    let hubOut = 0           // how far the members have been thrown
    let hubBack = 1          // how far through their return, 0 none 1 all
    let flw = 1              // how fast the field drifts
    let edr = 0              // extra pace lent to the eruption, from the impulses
    /* THE PHASES, integrated. See the note in her.ts: these may only ever be
       advanced by a rate, never assigned from `t`, or changing the pace teleports
       the field instead of re-pacing it. Wrapped so they stay crisp for ever. */
    const PH = [0, 0, 0, 0], PH2 = [0, 0, 0, 0]

    /**
      * One impulse in a reaction.
      *
      * `att` is its attack rate and `rel` its release. `drift` is how much extra
      * pace it lends the eruption field while it lasts, which is how it RE-SHAPES
      * that field: continuously, over a couple of hundred milliseconds. It used
      * to jump the phase outright, and a jump at full amplitude is the entire
      * body cutting to an unrelated shape between two frames.
      */
    type Kick = { at: number; amp: number; att: number; rel: number; drift: number }
    const kicks: Kick[] = []
    let kickN = 0
    const kick = (at: number, amp: number, att: number, rel: number, drift: number) => {
      kicks.push({ at, amp, att, rel, drift })
      if (kicks.length > 14) kicks.shift()
    }
    let hueShift = -1        // >=0 while `enter` cycles her colour
    let hueMix = 0           // how far toward the cycling hue she is

    /* WIRED TO THE BEAT. This existed, complete and correct, and NOTHING
       ever called it -- so `rings` was permanently empty and the expanding
       ripple below could only ever be produced by the standing bass push. A
       ripple leaving the body on a beat is what the parameters describe
       (a radius to start from, a life, a width), and it is the one event the
       cluster had no visual for at all. */
    const ring = (now: number, from: number, amp: number, life: number, w: number) => {
      rings.push({ born: now, from, amp, life, w })
      if (rings.length > 6) rings.shift()
    }

    /*
      Where on HER a point on the SCREEN is.

      A wave has to start from a direction in her own coordinates, or it will not
      turn with her: tap the left of her, wait a second, and the crest should
      have rotated away with the surface it started on. So the screen point is
      lifted onto the front of the sphere and then run backwards through the two
      rotations the renderer applies -- about y by `rot`, about x by `tilt` --
      in the opposite order.

      `px`/`py` are -1..1 across her box with +y UP, which is what pokeRef holds.
    */
    const toModel = (px: number, py: number): [number, number, number] => {
      const vx = clamp(px, -1, 1), vy = clamp(-py, -1, 1)
      const vz = Math.sqrt(Math.max(0.04, 1 - vx * vx - vy * vy))  // toward the viewer
      const ca2 = Math.cos(rot), sa2 = Math.sin(rot)
      const ct = Math.cos(tilt), st = Math.sin(tilt)
      const x = vx * ca2 + vz * sa2
      const zz = -vx * sa2 + vz * ca2
      const y = vy * ct + zz * st
      const z = -vy * st + zz * ct
      return [x, y, z]
    }

    /** Facing you: what a tap with no recorded point should use. */
    const facing = (): [number, number, number] => toModel(0, 0)

    const size = () => {
      /*
        `clientWidth`, NOT `getBoundingClientRect`.

        A rect is measured AFTER every ancestor transform. Home scales her with
        a CSS `scale()` to fit whatever the transcript leaves her, so the moment
        that scale was anything but 1 the rect came back scaled -- and the px
        width written onto the canvas below was the scaled number while the box
        around it was still laid out at full size. The canvas then filled a
        fraction of its box and sat at the LEFT of it, so she was drawn both too
        small and visibly off centre, and by more the longer the conversation
        got. `clientWidth` is layout, which is the space the canvas is actually
        being asked to fill.
      */
      const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight)
      if (w === W && h === H) return false
      W = w; H = h
      dpr = dprCap(W, H)
      c.width = Math.round(W * dpr); c.height = Math.round(H * dpr)
      c.style.width = W + 'px'; c.style.height = H + 'px'
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      return true
    }

    let prev = 0
    const paint = (ms: number) => {
      const L = live.current
      const t = ms * 0.001
      // A real delta, clamped: a backgrounded tab returns with a huge one and
      // every eased value would snap.
      const dt = prev ? clamp((ms - prev) / 1000, 0, 0.05) : 0.016
      const dtAudio = prev ? clamp((ms - prev) / 1000, 0, 0.25) : 0.016
      prev = ms
      const fx = L.fx || {}
      const viz = L.viz
      const g = (k: keyof Viz, dflt = 1) => (viz && typeof viz[k] === 'number' ? (viz[k] as number) : dflt)
      const mode = L.mode || 'idle'
      const asleep = mode === 'asleep'

      /* --- audio ------------------------------------------------------- */
      // One call. Every smoothing constant, the beat spring, the speech
      // suppression and the soft knee live in the shared drive, so whatever
      // the spheres do to a track, the cluster does too.
      const a = L.audioActive ? L.levelRef?.current : null
      // Seed BEFORE the first step, not after it: VisualDrive.step primes
      // itself on its first call, so seeding afterwards was writing into a
      // drive that had already adopted the levels -- the stated remount
      // protection was doing nothing.
      if (!seeded && a) { drive.seed(a); seeded = true }
      /* The AUDIO mapping is stepped with REAL seconds. The clamp above is a
         physics guard for this renderer's own motion; using it for the drive
         too made her musical clock run slower than the music whenever the
         machine could not keep up. See EVENT_SUB_HZ in lib/audioDrive.ts. */
      const D = drive.step(dtAudio, a, viz as DriveViz | undefined)
      // (growth - 1) IS the spheres' size response. Re-scaled to the 0..1-ish
      // range this body's geometry expects, so a swell here and a swell there
      // are the same swell.
      swell = clamp((D.growth - 1) * 2.2, 0, 1.4)
      bassPush = D.terrain
      shimmer = D.shimmer
      beat = D.pop
      if (D.beatFired) {
        // A beat fires the same click envelope the shader bodies fire on one,
        // rather than a ring of its own, so a bar of music makes her churn
        // through a series of forms rather than twitch in one.
        const strength = 0.35 + D.beatEnergy * (1 - 0.7 * D.voice)
        kick(t, (0.10 + (0.16 + D.bass * 0.22) * strength) * g('beat'),
             34, 4.4, 4.5)
      }

      /* --- one-shot events, on the shader's clocks --------------------- */
      // WHERE she was touched, if the shell recorded it. A tap has to start
      // from the point of contact whatever the effect toggles say: a crest that
      // always starts facing you projects to a circle growing out of her middle,
      // and a circle growing out of the middle of a disc is the flat ripple this
      // was supposed to stop being.
      const tap = L.pokeRef?.current
      const tapDir = (): [number, number, number] =>
        (tap && Number.isFinite(tap.x) && Number.isFinite(tap.y)) ? toModel(tap.x, tap.y) : facing()
      if (L.pulseKey !== undefined && L.pulseKey !== lastPulse) {
        if (lastPulse >= 0) {
          clickAt = t
          /* AND EVERY MEMBER IS THROWN. This is what was missing the whole time:
             every channel driving her was a smooth field, so two members near
             each other moved together and the web only ever breathed and glowed.
             Each one now goes on its own heading at its own moment. */
          joltAt = t; joltAmp = 0.34; joltDir = tapDir()
          // Staggered a little differently each time, so two touches in a row
          // are never the same reaction. This is the erratic part, and it is
          // deliberate rather than random: three offsets, cycled.
          kickN++
          const j = (kickN % 3) * 0.055
          const w = 1 + (kickN % 2) * 0.14
          kick(t, 1.15 * w, 44, 5.2, 9.0)              // the flinch
          kick(t, 0.58, 20, 1.05, 1.6)                 // the body of it
          kick(t + 0.17 + j, 0.42 * w, 26, 2.5, 6.5)   // catches itself
          kick(t + 0.44 + j * 1.6, 0.26, 17, 1.7, 4.0) // and again, quieter
        }
        lastPulse = L.pulseKey
      }
      if (L.burstKey !== undefined && L.burstKey !== lastBurst) {
        if (lastBurst >= 0 && fx.supernova) {
          novaAt = t
          // The web is chosen again at the moment nothing of it is left to see.
          rewireAt = t + 1.50; rewired = false
          kickN++
          // A detonation is the same sequence, an order of magnitude up, and
          // slower: the formation breaks, hangs apart, and is drawn back.
          kick(t, 1.15, 26, 2.2, 13 + (kickN % 4))
          kick(t, 0.62, 9, 0.72, 2.2)
          kick(t + 0.30, 0.44, 14, 1.35, 8.0)
          kick(t + 0.78, 0.26, 10, 0.95, 5.0)
        }
        lastBurst = L.burstKey
      }
      if (L.anim && L.anim.key !== lastAnim) {
        if (lastAnim >= 0) {
          animAt = t; animKind = L.anim.kind
          // Going immersive re-chooses her constellations, in the window where
          // the old web has let go and the new one has not taken hold yet.
          if (L.anim.kind === 'enter') { rewireAt = t + 1.35; rewired = false }
        }
        lastAnim = L.anim.key
      }
      // A poke fires the same click envelope. The shader has no separate poke
      // channel; where you touched only chooses where the peaks rise, which the
      // spike's own hash already does.
      const poke = L.pokeRef?.current
      if (poke && poke.fire) {
        poke.fire = false
      }

      /* --- the envelopes ----------------------------------------------- */
      // every accumulator starts where the resting body is and is added to
      let spike = 0, scaleK = 1, spinKick = 0, glow = 0
      // what is happening INSIDE her: the web conducting, and the core burning
      let charge = 0, core = 0
      flash = 0
      let chaos = 0
      let whiten = 0

      /* --- new constellations ------------------------------------------- */
      if (!rewired && rewireAt >= 0 && t >= rewireAt) {
        rewired = true
        // Seeded off the moment it happened, so no two detonations leave her
        // joined the same way.
        rewire(M, Math.floor(t * 1000) % 2147483647)
      }

      /* --- the impulse queue ------------------------------------------- */
      /*
        AT REST, NOTHING DEFORMS HER.

        `liqWant` was 0.20 here, so a fifth of her radius of standing swell was
        applied to every mark on every frame she was doing nothing at all. It
        was not motion -- the field drifts slowly, so what it actually produced
        was a permanently lumpy silhouette. What it was buying was the light
        that swell carries, and that is now taken straight off the same field
        by `sheen` (her.ts), which lights her without moving her.

        So this is zero, and every number below that RAISES it is a reaction.
        Her surface deforms when something happens to her and at no other time.
      */
      let eruptWant = 0, liqWant = 0, flowWant = 1, ridgeWant = 0, driftWant = 0
      let sctWant = 0
      for (let i = kicks.length - 1; i >= 0; i--) {
        const q = kicks[i]
        const age = t - q.at
        if (age < 0) continue                       // still to come
        if (age > 9 / q.rel) { kicks.splice(i, 1); continue }
        // a real attack, not a step: up over 1/att seconds, then the release
        const env = (1 - Math.exp(-age * q.att)) * Math.exp(-age * q.rel)
        eruptWant += q.amp * env
        // and it re-shapes the field by running it faster, never by moving it
        driftWant += q.drift * env
      }
      if (eruptWant > 1.5) eruptWant = 1.5
      if (driftWant > 26) driftWant = 26

      /* CLICK, the parts that are not the impulses themselves. */
      if (clickAt >= 0) {
        const age = t - clickAt
        if (age > 3.2) clickAt = -1
        else {
          const v = Math.exp(-age * 1.35)
          liqWant = Math.max(liqWant, 0.20 + v * 0.15)
          flowWant = Math.max(flowWant, 1 + v * 0.7)
          // an irregular outline is the one cue a body with no lighting has for
          // saying it has volume, so a touch leaves her lumpy, not merely bigger
          ridgeWant = Math.max(ridgeWant, Math.min(0.6, v * 0.85))
          // a touch loosens her: enough that she visibly starts to come apart
          // before she pulls herself back together
          // She genuinely starts to come apart, and knits back. The members are
          // thrown half again as hard as the dust (kit/her.ts), so what you see
          // pull open is the WEB, which is the thing that reads as her shape.
          sctWant = Math.max(sctWant, v * 0.62)
          spinKick += 0.5 * Math.exp(-age * 2.2)
          glow += v * 0.42
          charge += v * 0.8
          core += Math.max(0, Math.exp(-Math.abs(age - 0.22) * 4.2)) * 0.5
          // THE CALM. For about a second around the two-second mark her surface
          // runs SHALLOWER than it does at rest, and then comes back. A reaction
          // that ends by going quiet reads as composure; one that just fades out
          // reads as a fade-out.
          liqWant -= Math.exp(-Math.pow((age - 1.95) / 0.62, 2)) * 0.062
        }
      }

      /*
        SUPERNOVA.

        The shader's envelope (exp(-age*2) over 2.4s) is tuned for a solid
        surface, where a 20% swell is enormous. On a cloud of points a 20% swell
        is barely visible, and it is gone before you have finished the second
        click -- which is why this read as nothing happening. It is bigger and
        slower here: a real blast that blooms and then settles over three
        seconds. Nothing can leave the canvas however the channels add up,
        because `clampPush` puts a ceiling on the total.
      */
      /*
        THE DETONATION, IN FOUR ACTS.

          0.00  every member and every speck is thrown, on its own heading, in
                a tenth of a second. The members go furthest.
          0.00  THE WEB IS GONE. Not faded out: a connection is only drawn
                between two members that have ARRIVED, and none of them have, so
                there are no lines at all.
          1.15  with nothing left to see, she is rewired. New constellations.
          1.35  THE STARS COME HOME, a few at a time, in an order that has
                nothing to do with where they sit. As each pair lands the line
                between them strikes in, brightest at the instant it does. This
                is the part you watch: the web being CHOSEN, not revealed.
          2.50  GRAVITY. The dust falls back, slowly and then all at once, and
                closes into the sphere the new web is already holding.
      */
      let hubOutWant = 0, hubBackWant = 1
      if (novaAt >= 0) {
        const age = t - novaAt
        if (age > 7.8) novaAt = -1
        else {
          const thrown = 1 - Math.exp(-age * 26)          // gone in a tenth
          /* ACT TWO: the members come home, 1.85s to 3.60s.
             The wait in front of this is deliberate and it is most of what
             makes a detonation readable: an explosion that starts putting
             itself back together immediately never looks like it came apart,
             because there is no moment where the pieces are simply out there
             and nothing is happening. */
          const hp = clamp((age - 1.85) / 1.75, 0, 1)
          hubOutWant = thrown
          hubBackWant = hp * hp * (3 - 2 * hp)
          const dp = clamp((age - 3.00) / 3.30, 0, 1)
          const fell = dp * dp * (0.30 + dp * 0.70)
          sctWant = Math.max(sctWant, 1.85 * thrown * (1 - fell))
          const ex = Math.exp(-age * 0.85)
          ridgeWant = Math.max(ridgeWant, Math.min(1, ex * 1.4))
          liqWant = Math.max(liqWant, 0.20 + ex * 0.40)
          /* The web conducts hardest while it is being built, so every line
             that strikes in is seen to carry something down it. */
          const build = Math.exp(-Math.pow((age - 2.75) / 0.85, 2))
          charge += build * 2.2
          glow += build * 0.7
          // and one punch as the last of them lands
          const land = Math.exp(-Math.pow((age - 3.60) / 0.22, 2))
          flash = Math.max(flash, land * 0.6)
          charge += land * 1.4
          flowWant = Math.max(flowWant, 1 + ex * 0.55)
          flash = Math.max(flash, ex * 1.35)
          glow += ex * 1.4 + ex * 1.2
          scaleK += ex * 0.22
          spinKick += ex * 0.9
          charge += ex * 1.5
          core += Math.max(0, Math.exp(-Math.abs(age - 0.14) * 3.4)) * 1.2
          whiten = Math.max(whiten, Math.min(0.85, ex))
          // and the same held quiet afterwards, later and longer: the formation
          // hangs apart, is drawn back, and then rests
          liqWant -= Math.exp(-Math.pow((age - 3.5) / 1.0, 2)) * 0.075
        }
      }
      // the held quiet after a reaction subtracts; it may not go below still
      if (liqWant < 0) liqWant = 0

      // THE SHELL'S MOMENTS. Sphere.tsx:1322 — bell = sin(p*PI) over ANIM_DUR,
      // and each kind drives its own channels.
      hueShift = -1; hueMix = 0
      if (animAt >= 0) {
        const dur = ANIM_DUR[animKind] || 1.5
        const age = t - animAt
        if (age > dur) { animAt = -1; animKind = '' }
        else {
          const pr = age / dur
          const bell = Math.sin(pr * Math.PI)
          if (animKind === 'enter') {
            /*
              GOING IMMERSIVE IS AN UNRAVELLING. THE DETONATION IS A BLAST.

              Both used to be the same sentence: throw everything out at once,
              lose the web, put it back. Same opening, same middle, same end,
              and no amount of retuning the numbers fixes that -- it is the
              SHAPE that was shared. So this one is built out of different
              physics, and the two are told apart with the sound off:

                THE WIND-UP, 0.00-0.30.  Nothing leaves. She pulls IN, tightens,
                  and the web floods with charge and strains. A detonation has
                  no wind-up at all; it is already over by here.

                THE UNRAVELLING, 0.30-1.10.  The constellations let go ONE AT A
                  TIME, in the members' own queue order, and each connection
                  winks out as its end lets go. This is `hubHome` run BACKWARDS,
                  which is the same machinery that builds the web played in
                  reverse, and it is the single biggest difference: a detonation
                  loses every line in one frame, she comes apart thread by
                  thread. The dust disperses over that same window rather than
                  being thrown in a tenth of a second.

                THE WHIRL, 0.45-1.80.  She TURNS, hard, while there is nothing
                  holding her together. The detonation deliberately stops her
                  rotating while she is in pieces (`held`, below) so that a
                  blast does not read as one rigid object being spun. Here it is
                  the point: what tore her apart was her own spin.

                THE WEB TAKES HOLD, 1.80-2.70.  New constellations, chosen at
                  1.35 while there was nothing to see. They land and they BRAKE
                  her: the whirl bleeds off as the lines strike in.

                GRAVITY, 2.40-3.60.  The dust falls into the shape the web is
                  already holding, the boil dies, and she is a sphere.
            */
            const wind = Math.min(1, age / 0.30)
            const u = clamp((age - 0.30) / 0.80, 0, 1)
            const unrav = u * u * (3 - 2 * u)
            const hp = clamp((age - 1.80) / 0.90, 0, 1)
            const home = hp * hp * (3 - 2 * hp)
            const dp = clamp((age - 2.40) / 1.20, 0, 1)
            const fell = dp * dp * (0.30 + dp * 0.70)
            // she turns fastest with nothing holding her, and the web brakes her
            const whirl = Math.min(1, age / 0.45) * (1 - clamp((age - 1.80) / 0.75, 0, 1))
            // the surface boils for as long as she is loose
            const boil = Math.min(1, age / 0.34) * (1 - clamp((age - 1.75) / 1.10, 0, 1))

            hubOutWant = unrav
            // let go in queue order, then come home in queue order
            hubBackWant = Math.max(1 - unrav, home)
            sctWant = Math.max(sctWant, 1.5 * unrav * (1 - fell))

            liqWant = Math.max(liqWant, 0.16 + 0.44 * boil)
            eruptWant = Math.min(1.5, eruptWant + 1.10 * boil)
            ridgeWant = Math.max(ridgeWant, 0.90 * boil)
            flowWant = Math.max(flowWant, 1 + boil * 1.25)

            // in first, out after: a body gathering itself before it lets go
            scaleK -= wind * 0.06 * (1 - unrav)
            scaleK += unrav * 0.07
            spinKick += whirl * 3.4
            // the web strains while it still holds, then conducts as it rebuilds
            charge += wind * (1 - unrav) * 1.6 + home * 0.5 + boil * 0.35
            glow += wind * (1 - unrav) * 0.45 + boil * 0.4
            const land = Math.exp(-Math.pow((age - 2.70) / 0.20, 2))
            flash = Math.max(flash, land * 0.45)
            charge += land * 1.4
          } else if (animKind === 'exit') {
            if (pr < 0.5) { const q = pr / 0.5; scaleK *= 1 - 0.34 * q; chaos += 0.6 * q; spinKick += 0.5 * q; glow += 0.1 }
            else { const q = (pr - 0.5) / 0.5; scaleK *= 0.66 + 0.42 * q; glow += (1 - q) * 0.8 + (1 - q) * 0.5; spike += (1 - q) * 0.25; spinKick += (1 - q) * 0.4 }
          } else if (animKind === 'open') {
            spike += bell * 0.45; glow += bell * 0.55 + bell * 0.45; spinKick += bell * 0.35; scaleK += bell * 0.16
          } else if (animKind === 'close') {
            scaleK -= bell * 0.09; chaos += bell * 0.35; glow += bell * 0.22; spinKick += bell * 0.25
          } else if (animKind === 'deny') {
            // a refusal: it recoils and shakes rather than blooming
            chaos += bell * 1.2; scaleK -= bell * 0.06; spinKick -= bell * 0.4
          }
        }
      }

      /* --- the liquid eases toward what the moment wants ---------------- */
      // Rise faster than fall: a body of liquid answers a blow quickly and
      // takes its time settling. Nothing here can move in a single frame.
      const toward = (now: number, want: number, up: number, down: number) =>
        now + (want - now) * (1 - Math.pow(want > now ? up : down, dt))
      // She comes apart fast and knits back slowly, which is the shape of every
      // reaction in this file and the reason none of them snap.
      sct = toward(sct, sctWant, 1e-7, 0.11)
      hubOut = toward(hubOut, hubOutWant, 1e-9, 0.02)
      /* It follows the designed landing curve exactly on the way UP, because
         that curve IS the choreography. On the way DOWN it is rate-limited to
         the blast's own tenth of a second, so double-clicking in the middle of a
         detonation throws the members out again rather than teleporting them. */
      hubBack = hubBackWant >= hubBack ? hubBackWant
        : Math.max(hubBackWant, hubBack - dt * 9)
      // thinking owns its own depth above; adding `surge` here counted it twice
      liq = toward(liq, liqWant + swell * 0.05, 0.00002, 0.06)
      // The eruption rises HARD -- about a twentieth of a second -- and releases
      // slowly. Fast in, slow out, which is what aggressive and smooth means at
      // the same time.
      eru = toward(eru, eruptWant, 1e-9, 0.14)
      // The pace of the re-forming is itself eased. Nothing in this file is
      // allowed to change in one frame; that is the whole rule.
      edr = toward(edr, driftWant, 1e-6, 0.02)
      rdg = toward(rdg, ridgeWant, 0.0002, 0.1)
      // thinking sets its own pace through `flowWant`; the flat +1.4 that used
      // to sit here ran the field at nearly two and a half times its rest speed
      // for the whole of every reply, which is most of what read as churn.
      flw = toward(flw, flowWant + swell * 1.1, 0.004, 0.05)
      /* THE SIGNALS' CLOCK. Integrated, for exactly the reason the octave
         phases are: `t * sp * (1 + charge * 3.2)` moved every signal by
         `t * sp * 3.2 * dCharge` whenever the charge changed, which after a few
         minutes of session is a full random re-scatter on every pulse. */
      pulT += dt * (1 + charge * 3.2)

      // Advance the field. A rate, integrated -- never a position computed from
      // the clock, or every change of `flw` would teleport her.
      for (let k = 0; k < 4; k++) {
        const r = OCT[k].sp * dt
        PH[k] = (PH[k] + r * flw) % TAU2
        PH2[k] = (PH2[k] + r * 1.45 * (flw + edr)) % TAU2
      }

      /* --- rotation, both axes ----------------------------------------- */
      const drag = L.rotRef?.current?.x ?? 0
      const dd = drag - dragPrev
      dragPrev = drag
      if (dd) {
        rot += dd
        if (fx.flickSpin) spinVel = clamp(spinVel + dd * 5, -3, 3)
      }
      // Up and down turns her OVER. The drag already reported it; nothing was
      // reading it, so half of every drag was thrown away. Clamped short of a
      // quarter turn so she can never be looked at end-on and go flat.
      const dragY = L.rotRef?.current?.y ?? 0
      const ddY = dragY - dragPrevY
      dragPrevY = dragY
      /* IT HOLDS WHERE IT IS PUT, AND IT DOES NOT STOP.

         This was clamped to about a fifth of a turn each way, on the argument
         that pole-on is a poor view of her. That is a judgement the person
         dragging her is entitled to make: left and right went round for ever
         and up and down hit a wall, which reads as the drag breaking rather
         than as a considered limit. Wrapped, not clamped, so it can never
         accumulate into a number that loses precision. */
      if (ddY) { tilt = (tilt + ddY) % TAU2; if (tilt > Math.PI) tilt -= TAU2; else if (tilt < -Math.PI) tilt += TAU2 }
      if (spinVel) { rot += spinVel * dt; spinVel *= Math.pow(0.22, dt) ; if (Math.abs(spinVel) < 0.004) spinVel = 0 }
      const baseSpin = asleep ? 0.012 : mode === 'thinking' ? 0.085 : (L.spin ?? 0.055)
      /* A cloud of debris does not orbit. She stops turning while she is in
         pieces and picks it up again as she gathers, which also stops a blast
         reading as one rigid object being spun about.

         `spinKick` is deliberately OUTSIDE this: a sequence that wants her to
         turn while she is loose can still ask for it, and the immersive
         arrival does exactly that. This suppresses her IDLE spin, not a
         reaction's. */
      const held = 1 - Math.min(1, sct * 0.85)
      // the spheres' spin response, so a track turns her at the same rate
      rot += (baseSpin * held + spinKick + (D.spin - 0.11) * 0.34 * held) * dt

      /* --- lean, breath, surge ----------------------------------------- */
      const cur = (fx.cursorGravity || fx.gaze) ? L.cursorRef?.current : null
      const wantX = cur && cur.over ? cur.x : 0
      const wantY = cur && cur.over ? cur.y : 0
      leanX = lerp(leanX, wantX, 1 - Math.pow(0.02, dt))
      leanY = lerp(leanY, wantY, 1 - Math.pow(0.02, dt))

      const bpm = fx.heartbeat ? (asleep ? 0.7 : 1.0 + Math.min(1, (L.moodLevel || 0) / 10) * 0.7) : 0
      if (bpm) breath += dt * bpm * Math.PI * 2
      const beatSquash = bpm ? Math.sin(breath) * 0.016 + Math.max(0, Math.sin(breath * 2)) * 0.014 : 0

      const wantSurge = (mode === 'thinking' && fx.thinkingSurge !== false) ? 1 : 0
      surge = lerp(surge, wantSurge, 1 - Math.pow(0.01, dt))
      /*
        SHE IS THINKING.

        What this was: `liq` and `flw` nudged up, and one soft kick every 2.4
        seconds. Both of those are FIELDS -- every mark reads the same one --
        so the entire body did the same thing at the same moment and it read as
        her idling a little faster. Thinking is not a change of pace. It is a
        run of discrete events, and each one has to be visible AS an event.

        So: A THOUGHT, about once a second. It strikes through the web as a
        charge that lights the connections and drives the signals down them,
        and it enters from a different side each time and travels round her
        through the members in their own order. Her surface runs deeper while
        she works -- which is the one state where a deforming body is right,
        now that at rest she does not do it at all.
      */
      if (mode === 'thinking' && !asleep) {
        thinkPh += dt * 0.92
        const w = thinkPh - Math.floor(thinkPh)
        // a struck note: up in a twentieth of a second, then a fall
        const hit = (1 - Math.exp(-w * 26)) * Math.exp(-w * 3.6)
        if (fx.thinkingSurge !== false) {
          liqWant = Math.max(liqWant, 0.05 + hit * 0.075)
          flowWant = Math.max(flowWant, 1.45)
          charge += hit * 0.95
          glow += hit * 0.30
        }
        if (fx.circuitry !== false && thinkPh - lastThink >= 1) {
          lastThink = Math.floor(thinkPh)
          /* THE GOLDEN ANGLE, so no two thoughts enter from the same side and
             the sequence never falls into a pattern you can predict. */
          thinkTurn += 2.399963
          const dx = Math.cos(thinkTurn)
          const dy = Math.sin(thinkTurn * 0.7) * 0.7
          const dz = Math.sin(thinkTurn)
          const dl = Math.hypot(dx, dy, dz) || 1
          joltAt = t; joltAmp = 0.055
          joltDir = [dx / dl, dy / dl, dz / dl]
        }
      }
      /* SHE NOTICES YOU TYPING. Eased from a boolean, because `userTyping` is
         the state of a text box and steps between two values; anything read
         straight off it would step with it. */
      const wantPerk = (!asleep && mode !== 'thinking' && L.userTyping && fx.perkUp) ? 1 : 0
      perk = lerp(perk, wantPerk, 1 - Math.pow(0.02, dt))
      if (perk > 0.002) { glow += perk * 0.26; charge += perk * 0.34; scaleK += perk * 0.02 }

      if (D.beatFired) ring(t, 0.58, 0.055 * Math.max(0.35, D.beatEnergy), 0.62, 0.5)
      /* --- the live rings --------------------------------------------- */
      const live_rings: { r: number; amp: number; w: number }[] = []
      for (let i = rings.length - 1; i >= 0; i--) {
        const g2 = rings[i]
        const k = (t - g2.born) / g2.life
        if (k >= 1) { rings.splice(i, 1); continue }
        const ease = 1 - Math.pow(1 - k, 2)
        live_rings.push({
          r: g2.from + (1.25 - g2.from) * ease,
          amp: g2.amp * (1 - k) * (1 - k),
          w: g2.w,
        })
      }
      if (bassPush > 0.02) live_rings.push({ r: 0.86, amp: bassPush * 0.05, w: 0.5 })

      /* --- geometry ---------------------------------------------------- */
      // how far past her own limb anything is allowed to travel
      const room = Math.max(0.3, (SPAN / (L.fill ?? 0.9)) * 0.80 / Math.max(1, scaleK) - 1)
      // the spike churns while it is held, so held peaks turn over
      if (spike > 0.01) churn += dt * (1.2 + spike * 2.4)
      // divided by SPAN, because the canvas is SPAN times the space she was
      // given: this keeps her the same size on screen and leaves the rest as
      // room for anything she throws outward
      const target = Math.min(W, H) * 0.5 * ((L.fill ?? 0.9) / SPAN)
        * scaleK * (1 + swell * 0.085 + beat * 0.03 * g('beat'))
      // eased, so a scroll-resize glides instead of stepping
      radius = radius ? lerp(radius, target, 1 - Math.pow(0.0009, dt)) : target

      const gGlow = g('glow')
      const power = clamp(
        (asleep ? 0.05 : (L.power ?? 0.4))
        + swell * 0.5 + surge * 0.4 + beat * 0.2 + spike * 0.3,
        0, 1)
      // thinking is a sustained hum through the web; music drives it too
      charge += surge * 0.5 + swell * 0.35 + beat * 0.3 * g('beat')

      ctx.clearRect(0, 0, W, H)
      // NO ctx.filter BLOOM. A blurred second pass over the whole body is a
      // full-surface software blur every frame — on a 900px canvas that alone
      // cost more than the eight thousand marks, and it is why she was always
      // laggy. Her light comes from the bloom SPRITES her members already
      // carry (kit/her.ts pass one), scaled by the glow channel.
      const bs = (fx.bloom === false ? 0 : (fx.bloomStrength ?? 0.7)) * gGlow
      // only rebuilt on the frames of an arrival, never at rest
      const pal = hueShift >= 0 && hueMix > 0.01 ? shiftHue(inks, hueShift, hueMix) : inks
      const common = {
        cx: W / 2, cy: H / 2,
        rot: reduce || L.still ? 0.6 : rot,
        tilt: reduce || L.still ? 0 : tilt,
        t: reduce || L.still ? 0 : t,
        mine: L.presence ?? 1,
        power,
        paper: pal.paper,
        ramp: pal.ramp, bloom: pal.bloom, pulse: pal.pulse,
        rings: live_rings.length ? live_rings : undefined,
        spike,
        churn,
        flash: Math.min(1, flash + whiten),
        jitter: (shimmer * 1.6 + surge * 0.8 + chaos * 2.2) * (radius / 200),
        lean: (leanX || leanY) ? { x: leanX, y: leanY } : undefined,
        squash: beatSquash - swell * 0.02,
        equator: mode === 'talking' ? 0.6 + D.voice * 0.4 : D.voice * 0.5,
        moons: fx.moons ? { n: 5, phase: t * 0.35, dist: 1.16 } : undefined,
        glow: bs * (1 + glow),
        charge,
        core,
        liquid: liq,
        /* Her light comes off the same field that would deform her, so at rest
           it drifts over a body that is holding its shape. Handed back as the
           liquid rises, or a reaction would be lit twice. */
        sheen: 0.34 * Math.max(0, 1 - liq * 3.0),
        pulseT: pulT,
        erupt: eru,
        ridge: rdg,
        phase: PH,
        phase2: PH2,
        /*
          Fed FORWARD as well as back. An eruption throws her marks across
          several times the area they rest in and makes each of them bigger, and
          a filled shape costs its area, so the pixel bill during a detonation is
          multiples of the resting one. The loop below corrects for a machine
          that cannot keep up, but it takes a second to do it and a supernova is
          over in six -- so the cost of the eruption is subtracted the moment it
          happens rather than discovered afterwards. Nobody has ever counted the
          marks in an explosion.
        */
        detail: detail * (1 - Math.min(0.66, eru * 0.34 + sct * 0.38)),
        /* ONE BUDGET, SHARED. Her limb sits at fill/SPAN of the half-width, so
           the room outside her is (SPAN/fill - 1) of her own radius; four fifths
           of that can never reach the canvas edge whatever else is running,
           including the scale, which multiplies on top. The radial push takes
           three fifths of it and the coming apart the rest, so the two together
           are still inside the box that the two separately were. */
        /* THE SPLIT MATTERS MORE THAN THE SIZE. A radial push, however large,
           can only ever make another shell: scale a sphere of points by any
           per-point amount and it is still a sphere of points. Only the headings
           break the topology, so they take three quarters of the room and the
           radial push a quarter. Together they still fit inside the box. */
        /* The burn-out distances in her.ts are hand-tuned rather than derived
           from `room`. Deriving them was correct on paper and wrong in the eye:
           it burned the MEMBERS out on the dust's distance scale, and they are
           thrown twice as far, so every star vanished for the whole flight and
           the constellations appeared out of nothing. A mark can now reach the
           canvas edge when several detonations are stacked on top of each other;
           that is a deliberate trade, made because the stars matter more. */
        clampPush: room * 0.40,
        scatter: sct,
        scatterHub: hubOut * 1.55,
        hubHome: hubBack,
        jolt: joltAt >= 0
          ? { amp: joltAmp, age: t - joltAt,
              dx: joltDir ? joltDir[0] : undefined,
              dy: joltDir ? joltDir[1] : undefined,
              dz: joltDir ? joltDir[2] : undefined }
          : undefined,
      }
      draw(ctx, M, { ...common, R: radius })
    }

    let last = 0
    let cost = 0            // eased milliseconds per paint, measured not guessed
    /*
      SHE DRAWS AS MUCH OF HERSELF AS THE MACHINE CAN SHOW AT THE DISPLAY'S PACE.

      Two thirds of a frame at 120Hz goes on rasterising and compositing her
      marks, which is not something the paint timer above can see: the JS is done
      in under three milliseconds and the frame still lands late. The only honest
      signal is the interval the frames are ACTUALLY arriving at, so that is what
      is measured, and the answer feeds back into how many marks are worth
      drawing. A display running at 60 asks nothing of her; one running at 120
      gets the density its machine can hold.
    */
    let gapAvg = 0          // rolling mean frame interval, ms
    let baseGap = 0         // the DISPLAY's own interval, learned
    let winMin = 1e9, winN = 0
    let settle = 0          // frames since the last adjustment
    const frame = (ms: number) => {
      const L = live.current
      // While the tab is backgrounded the backing store is released to 1x1
      // (see onVis) -- there is nothing to paint into, so skip entirely until
      // the tab is foregrounded and size() rebuilds the canvas.
      if (document.hidden) return
      /* An IntersectionObserver that reports her off screen and then never
         reports her back on leaves her frozen for the life of the page, and
         nothing else in the loop would ever notice. If a whole second has gone
         by without a paint, paint anyway and let the observer catch up. */
      if (!visible && ms - last < 1000) return
      if (L.still && last) return
      /*
        EVERY FRAME, unless a paint genuinely cannot fit in one.

        This used to drop to one frame per 26ms whenever nothing was "busy", and
        turning on the spot did not count -- so at rest she ran at 38fps next to
        shader bodies running at whatever the display does. Nothing about her was
        rough; she was being shown a third as often. The measured paint cost is
        the only thing allowed to slow her down now, so a machine that cannot
        keep up still degrades, and one that can never does.
      */
      /*
        ...but "every frame" means the DISPLAY's frames, and a 240Hz panel
        asks for 240 of them a second. Each one clears a multi-megabyte canvas
        and rebuilds ~11,000 marks, so the same code that is comfortable at
        60Hz costs four times as much on a fast monitor -- which is why this
        one design pinned CPU, GPU and memory while every other sphere was
        fine. `cost` cannot see that: it times the JS only, and this file
        already admits two thirds of the frame goes on rasterising and
        compositing, which the JS timer never observes.

        60Hz is the floor of smooth, and everything she does is eased against
        a real `dt` (see the easing block above), so painting every second or
        fourth vsync instead of every one changes nothing about how she moves.
      */
      /*
        THE VISUALISER IS NOT DECORATION, AND THESE FLOORS WERE KILLING IT.

        Two of the three branches below could take the DEFAULT sphere -- this
        one; theme.ts sets sphereDesign: 'cluster' -- down to a frame rate at
        which music simply cannot be seen in it:

          * `reduce` is the OS "reduce motion" setting. At 400ms that is 2.5
            frames a second. Reduced-motion exists to stop UNREQUESTED
            decorative movement; a music visualiser the user switched on IS
            the content, and honouring the flag by freezing it does not serve
            the person who asked for it. Anyone who wants it still gets the
            reduced-motion treatment everywhere else, and the moment the
            audio stops this drops straight back to 400ms.

          * `cost > 21` halves the rate to 31fps on any large canvas. Fine for
            an ambient background; not fine for something whose whole job is
            to land on a beat.

        With audio live the floor is 16ms (62.5fps). In the desktop app -- one
        known Chromium, a real GPU, and a shell that no longer background-
        throttles this window -- it goes to 8ms so a fast display is actually
        used. The easing is all against a real `dt` (see above), so a higher
        rate changes smoothness, never behaviour.
      */
      const audioLive = !!live.current.audioActive
      const gap = audioLive
        ? (APP ? 8 : 16)
        : (reduce ? 400 : cost > 21 ? 32 : 16)
      /*
        SHE FROZE FOR THE REST OF THE SESSION, and this line was why.

        `last` is reset to 0 to mean "paint on the very next frame" -- by the
        ResizeObserver, by a change of ground or of her colour, and by coming
        back to a backgrounded tab. But an unpainted clock was being reported as
        an interval of ZERO, and zero is less than every throttle. So the moment
        her measured paint cost went over eleven milliseconds (which it does on
        any large canvas), the next `last = 0` deadlocked the loop: the gate
        returned, `last` is only written AFTER the gate, so the interval stayed
        zero and she never painted again for the life of the page.

        It presented as her freezing when you changed her colour or the theme,
        or after leaving the tab and coming back -- and it looked like a canvas
        bug rather than a scheduling one, because the loop was still running at
        the full frame rate the whole time, doing nothing.

        No previous paint is an INFINITE interval: paint, now.
      */
      const since = last ? ms - last : Infinity
      if (gap && since < gap) return
      last = ms
      // Learn the pace we are being given. A tab that was backgrounded returns
      // with an absurd interval, so anything over 60ms is not evidence.
      if (since > 1 && since < 60) {
        gapAvg = gapAvg ? gapAvg * 0.94 + since * 0.06 : since
        /* The SHORTEST interval we are ever given is the display's own: 8.3ms on
           a 120Hz panel, 16.7 on a 60. Learning it is what makes the rule below
           mean the same thing on both. An absolute threshold cannot: 9.6ms is a
           machine falling short of 120 and also a machine comfortably holding
           60, and culling her on the second one would be for nothing. */
        if (since < winMin) winMin = since
        if (++winN >= 120) {
          baseGap = baseGap ? Math.min(baseGap * 1.03, baseGap * 0.8 + winMin * 0.2) : winMin
          winMin = 1e9; winN = 0
        }
      }
      if (++settle > 40 && baseGap > 0 && !reduce) {
        settle = 0
        // Within a tenth of the display's own pace is "every frame is landing".
        if (gapAvg > baseGap * 1.10 && detail > 0.45) detail -= 0.06
        else if (gapAvg < baseGap * 1.03 && detail < 1) detail = Math.min(1, detail + 0.03)
      }
      size()
      const t0 = performance.now()
      paint(ms)
      const took = performance.now() - t0
      cost = cost ? cost * 0.88 + took * 0.12 : took
      // dev-only paint counter, for the ?clusterlab harness. Compiles out.
      if (false) {
        const w = window as unknown as { __clusterPaints?: number }
        w.__clusterPaints = (w.__clusterPaints || 0) + 1
      }
    }

    const ro = new ResizeObserver(() => { if (size()) last = 0 })
    ro.observe(host)
    /*
      A BOX WITH NO SIZE IS NOT OFF SCREEN, IT IS NOT LAID OUT YET.

      This observer fires once the moment it is attached, which is before the
      first layout, when her box is still zero by zero -- so it reported her off
      screen, `visible` went false, and because the state never CHANGED again the
      observer never fired a second time. She then never painted again for the
      life of the page. Intermittent, because it depends on whether the browser
      happens to have laid the element out before the observer runs.
    */
    const io = new IntersectionObserver(es => {
      const e = es[es.length - 1]
      if (!e) return
      const r = e.boundingClientRect
      if (r.width < 2 || r.height < 2) return
      visible = e.isIntersecting
    }, { threshold: 0 })
    io.observe(host)
    const reink = () => { inks = clusterInks(live.current.color, live.current.ink); last = 0 }
    const offGround = onGroundChange(reink)
    window.addEventListener('dash:her-ink', reink)
    const onVis = () => {
      if (document.hidden) {
        // RELEASE the backing store while the tab is in the background. A tab
        // left open for minutes should hold ZERO canvas memory; some browsers
        // keep the compositor layer alive and let it grow, which is the most
        // plausible cause of the "sphere eats RAM over time" report we could
        // not reproduce on an accelerated desktop. Shrinking to 1x1 frees it;
        // size() rebuilds it the instant the tab is foregrounded again.
        try { c.width = 1; c.height = 1 } catch { /* ok */ }
        W = 0; H = 0            // force size() to reallocate on return
      } else {
        last = 0; prev = 0
        size()
      }
      loop.refresh()
    }
    document.addEventListener('visibilitychange', onVis)

    size()
    loop.start()
    return () => {
      loop.stop()
      offRest()
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
      ro.disconnect(); io.disconnect(); offGround()
      window.removeEventListener('dash:her-ink', reink)
      document.removeEventListener('visibilitychange', onVis)
    }
    // the model depends on these three; everything else is read live
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed, hubs, dense])

  // Her colour and her ink are read live by the loop, so a change only has to
  // rebuild the ladders.
  useEffect(() => {
    const id = window.setTimeout(() => {
      try { window.dispatchEvent(new Event('dash:her-ink')) } catch { /* ok */ }
    }, 0)
    return () => window.clearTimeout(id)
  }, [props.color, props.ink])

  // The outer element is the space she was GIVEN, and is what the page lays
  // out. The inner one is SPAN times that, centred on it, and is what the canvas
  // fills -- so the straight edge her marks used to be cut off against is now
  // most of her own diameter away from her surface, in every direction.
  const over = ((SPAN - 1) / 2 * 100).toFixed(2) + '%'
  return (
    <div className={props.className} style={{ position: 'relative', ...props.style }}>
      <div
        ref={box}
        style={{
          position: 'absolute', left: '-' + over, top: '-' + over,
          width: (SPAN * 100) + '%', height: (SPAN * 100) + '%',
          pointerEvents: 'none',
        }}
      >
        <canvas
          ref={cv}
          role="img"
          aria-label={props.title ?? 'Her'}
          style={{ display: 'block', width: '100%', height: '100%' }}
        />
      </div>
    </div>
  )
}
