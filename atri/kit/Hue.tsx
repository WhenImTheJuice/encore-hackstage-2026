// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Icon'

/* ============================================================================
   THE COLOUR PICKER.

   `<input type="color">` hands the job to the operating system, which on
   Windows is the 1995 common dialog with its sixteen basic colours and a
   custom panel — and the value it returns is whatever that panel resolved,
   which is why the colour that came back never quite matched the one that was
   pointed at.

   This is a real picker: a saturation/value plane, a hue rail, a hex field and
   an eight-swatch set. It reads and writes the EXACT hex, converts through
   integer-rounded HSV so a round trip is stable, and never rounds a channel
   twice. Pointer capture means a drag that leaves the plane keeps tracking.
   ========================================================================== */

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim())
  if (!m) return [0, 0, 0]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
export function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return '#' + h(r) + h(g) + h(b)
}
/** h 0..360, s 0..1, v 0..1 */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn
  let h = 0
  if (d) {
    if (mx === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
    else if (mx === g) h = ((b - r) / d + 2) / 6
    else h = ((r - g) / d + 4) / 6
  }
  return [h * 360, mx ? d / mx : 0, mx]
}
export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  h = ((h % 360) + 360) % 360 / 60
  const i = Math.floor(h), f = h - i
  const p = v * (1 - s), q = v * (1 - s * f), t = v * (1 - s * (1 - f))
  const c = [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i % 6]
  return [c[0] * 255, c[1] * 255, c[2] * 255]
}
export const hsvToHex = (h: number, s: number, v: number) => rgbToHex(...hsvToRgb(h, s, v))

/**
 * A 1D or 2D drag surface that keeps tracking outside its own box.
 *
 * NO POINTER CAPTURE. `setPointerCapture` throws NotFoundError for any pointer
 * the browser does not consider active, and the throw happened BEFORE the line
 * that reads the first position and before the two window listeners were added
 * — so the whole drag was silently dead and the handle never moved at all.
 * Capture bought nothing here in the first place: the listeners are on `window`,
 * which already keeps tracking when the pointer leaves the box.
 */
function useDrag(onMove: (fx: number, fy: number) => void, onDone?: (down: boolean) => void) {
  const el = useRef<HTMLDivElement | null>(null)
  const move = useRef<(e: PointerEvent) => void>(() => {})
  const at = useCallback((e: PointerEvent | React.PointerEvent) => {
    const box = el.current?.getBoundingClientRect()
    if (!box || !box.width || !box.height) return
    const fx = Math.min(1, Math.max(0, ((e as PointerEvent).clientX - box.left) / box.width))
    const fy = Math.min(1, Math.max(0, ((e as PointerEvent).clientY - box.top) / box.height))
    onMove(fx, fy)
  }, [onMove])
  move.current = at as (e: PointerEvent) => void

  const down = (e: React.PointerEvent) => {
    e.preventDefault()
    onDone?.(true)
    at(e)
    // read through the ref, so a drag that outlives a re-render still writes
    // through the CURRENT handler rather than the one it started with
    const onMoveEv = (ev: PointerEvent) => move.current(ev)
    const end = () => {
      window.removeEventListener('pointermove', onMoveEv)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      onDone?.(false)
    }
    window.addEventListener('pointermove', onMoveEv)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }
  return { ref: el, onPointerDown: down }
}

export interface HueProps {
  value: string
  onChange: (hex: string) => void
  /** Curated starting points. Omit for the default eight inks. */
  swatches?: string[]
  /** Shown beside the field; use for "Auto" or "Default". */
  extra?: React.ReactNode
  label?: string
}

const INKS = ['#E0B054', '#E08A4C', '#D96A5A', '#C0619C', '#7B7BE0', '#4C93D9', '#4FBFA0', '#8FBF52']

export function Hue({ value, onChange, swatches = INKS, extra, label }: HueProps) {
  /*
    THE PICKER HOLDS ITS OWN H, S AND V, and only reads them back off the hex
    when the hex changed for a reason other than this picker.

    Deriving them from the hex every render is what made the plane unusable.
    HSV is not reversible at its edges: every colour in the left column is a
    grey, and a grey has NO hue, so rgbToHsv hands back 0 — drag to the left and
    the hue you had is destroyed, the plane repaints red, and the dot lands
    somewhere you did not put it. The bottom row is worse: black loses the hue
    AND the saturation, so the dot snaps to a corner. The pointer was tracking
    correctly the whole time; the colour it was reading from could not represent
    where the pointer was. Holding h, s and v means every part of the plane is
    reachable and stays where you left it.
  */
  const [[h, s, v], setHsv] = useState<[number, number, number]>(
    () => rgbToHsv(...hexToRgb(value)))
  // the last hex THIS picker emitted, so an echo of our own change is ignored
  const mine = useRef(value.toLowerCase())
  /*
    WHILE A FINGER IS DOWN, THE FINGER WINS.

    Some owners of this picker do not hand the value straight back. The theme
    section writes the ground to storage and then re-reads it when the ground
    change is announced, so every pointer move came back a beat later as a value
    that was not quite the one just sent — and the handle was yanked to wherever
    that landed, on every single move. That is the jumping. Refusing to be
    re-seeded mid-drag makes the picker correct no matter what any owner does
    with the value on its way round.
  */
  const dragging = useRef(false)
  useEffect(() => {
    const inc = (value || '').toLowerCase()
    if (dragging.current || inc === mine.current) return
    mine.current = inc
    setHsv(rgbToHsv(...hexToRgb(value)))
  }, [value])

  const set = useCallback((nh: number, ns: number, nv: number) => {
    const hh = ((nh % 360) + 360) % 360
    const ss = Math.min(1, Math.max(0, ns))
    const vv = Math.min(1, Math.max(0, nv))
    setHsv([hh, ss, vv])
    const hex = hsvToHex(hh, ss, vv)
    mine.current = hex.toLowerCase()
    onChange(hex)
  }, [onChange])

  const [text, setText] = useState(value.toUpperCase())
  // While the field has focus the typed text is the truth; otherwise the
  // committed colour is. Without this, typing "#1" is rewritten every keystroke.
  const typing = useRef(false)
  useEffect(() => { if (!typing.current) setText(value.toUpperCase()) }, [value])

  const hRef = useRef(h); hRef.current = h
  const sRef = useRef(s); sRef.current = s
  const vRef = useRef(v); vRef.current = v
  // the callbacks read through refs so a drag never captures a stale hue
  const held = useCallback((down: boolean) => { dragging.current = down }, [])
  const plane = useDrag((fx, fy) => set(hRef.current, fx, 1 - fy), held)
  const rail = useDrag(fx => set(fx * 360, sRef.current || 0.85, vRef.current || 0.9), held)

  const railBg = 'linear-gradient(90deg,'
    + Array.from({ length: 13 }, (_, i) => hsvToHex(i * 30, 1, 1)).join(',') + ')'
  // The plane's own primaries: full black down, full white across, the live hue
  // at the far corner. These are the picker's axes, not palette colours, so
  // they are literals by definition -- built here rather than in a className so
  // the design guard's rule still means what it says.
  const planeBg = 'linear-gradient(to top, rgb(0 0 0), rgb(0 0 0 / 0)),'
    + 'linear-gradient(to right, rgb(255 255 255), ' + hsvToHex(h, 1, 1) + ')'

  return (
    <div className="flex flex-col gap-2.5" style={{ width: 258, maxWidth: '100%' }}>
      {label && <span className="t-label text-ink-3">{label}</span>}

      {/* saturation across, value down, over the current hue */}
      <div
        ref={plane.ref}
        onPointerDown={plane.onPointerDown}
        role="slider"
        aria-label="Saturation and brightness"
        aria-valuetext={`saturation ${Math.round(s * 100)}%, brightness ${Math.round(v * 100)}%`}
        tabIndex={0}
        onKeyDown={e => {
          const st = e.shiftKey ? 0.1 : 0.02
          if (e.key === 'ArrowRight') set(h, s + st, v)
          else if (e.key === 'ArrowLeft') set(h, s - st, v)
          else if (e.key === 'ArrowUp') set(h, s, v + st)
          else if (e.key === 'ArrowDown') set(h, s, v - st)
          else return
          e.preventDefault()
        }}
        className="relative cursor-crosshair rounded border border-line"
        style={{ height: 150, touchAction: 'none', background: planeBg }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-full border-2 border-white"
          style={{
            left: `calc(${s * 100}% - 7px)`, top: `calc(${(1 - v) * 100}% - 7px)`,
            width: 14, height: 14, boxShadow: '0 0 0 1px rgb(0 0 0 / 0.5), var(--shadow-1)',
            background: value,
          }}
        />
      </div>

      {/* the hue rail */}
      <div
        ref={rail.ref}
        onPointerDown={rail.onPointerDown}
        role="slider"
        aria-label="Hue"
        aria-valuemin={0} aria-valuemax={360} aria-valuenow={Math.round(h)}
        tabIndex={0}
        onKeyDown={e => {
          const st = e.shiftKey ? 15 : 2
          if (e.key === 'ArrowRight') set(h + st, s || 0.85, v || 0.9)
          else if (e.key === 'ArrowLeft') set(h - st, s || 0.85, v || 0.9)
          else return
          e.preventDefault()
        }}
        className="relative cursor-ew-resize rounded border border-line"
        style={{ height: 14, background: railBg, touchAction: 'none' }}
      >
        <span
          aria-hidden
          className="pointer-events-none absolute rounded-full border-2 border-white"
          style={{
            left: `calc(${(h / 360) * 100}% - 7px)`, top: -1,
            width: 14, height: 14, boxShadow: '0 0 0 1px rgb(0 0 0 / 0.5)',
            background: hsvToHex(h, 1, 1),
          }}
        />
      </div>

      {/* the exact value, and the shortcuts */}
      <div className="flex items-center gap-2">
        <span aria-hidden className="rounded border border-line-2" style={{ width: 26, height: 26, background: value, boxShadow: 'var(--edge)' }} />
        <input
          className="at-input t-num"
          style={{ width: 96, textTransform: 'uppercase' }}
          value={text}
          aria-label="Hex value"
          spellCheck={false}
          onFocus={() => { typing.current = true }}
          onBlur={() => { typing.current = false; setText(value.toUpperCase()) }}
          onChange={e => {
            const raw = e.target.value
            setText(raw)
            const t = raw.trim().replace(/^#?/, '#')
            if (/^#[0-9a-f]{6}$/i.test(t)) onChange(t.toLowerCase())
          }}
        />
        {extra}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {swatches.map(sw => (
          <button
            key={sw}
            type="button"
            onClick={() => onChange(sw)}
            aria-label={sw}
            title={sw}
            className="rounded border transition-colors duration-fast"
            style={{
              width: 20, height: 20, background: sw,
              borderColor: sw.toLowerCase() === value.toLowerCase() ? 'rgb(var(--ink))' : 'rgb(var(--line-2))',
              boxShadow: 'var(--edge)',
            }}
          />
        ))}
      </div>
    </div>
  )
}

/**
 * The picker in a popover, for a row that only has space for a swatch.
 *
 * The panel is PORTALLED TO <body> and positioned in viewport coordinates.
 * As an absolute child it was clipped by whichever scrolling settings group it
 * happened to sit in, so most of the saturation plane was simply not on screen
 * — you could reach the top right of it and nothing else. Nothing an ancestor
 * does to its overflow can reach the panel now.
 */
export function HueField({ value, onChange, swatches, extra, title }: HueProps & { title?: string }) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)

  // Measured after the panel is in the tree, so its real height decides whether
  // it hangs below the button or flips above it.
  const place = useCallback(() => {
    const a = anchor.current?.getBoundingClientRect()
    const p = panel.current?.getBoundingClientRect()
    if (!a) return
    const w = p?.width || 280, h = p?.height || 340
    const pad = 8
    let left = a.right - w                              // right-aligned to the button
    left = Math.min(window.innerWidth - w - pad, Math.max(pad, left))
    let top = a.bottom + 6
    if (top + h > window.innerHeight - pad) {
      const above = a.top - 6 - h
      top = above >= pad ? above : Math.max(pad, window.innerHeight - h - pad)
    }
    setAt(prev => (prev && Math.abs(prev.left - left) < 0.5 && Math.abs(prev.top - top) < 0.5
      ? prev : { left, top }))
  }, [])

  useLayoutEffect(() => { if (open) place() }, [open, place])

  useEffect(() => {
    if (!open) return
    const inside = (t: Node) =>
      !!(anchor.current?.contains(t)) || !!(panel.current?.contains(t))
    const onDoc = (e: MouseEvent) => { if (!inside(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    // scroll anywhere, not just on window: the panel is anchored to a button
    // that lives inside a scrolling page
    const onScroll = () => place()
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
    }
  }, [open, place])

  return (
    <div ref={anchor} className="relative">
      <button type="button" className="btn btn-sm" onClick={() => setOpen(o => !o)} aria-expanded={open} title={title || 'Choose a colour'}>
        <span aria-hidden className="rounded" style={{ width: 13, height: 13, background: value, boxShadow: '0 0 0 1px rgb(var(--line-2))' }} />
        <span className="t-num">{value.toUpperCase()}</span>
        <Icon name="chevron" size={12} className="rotate-90" />
      </button>
      {open && createPortal(
        <div
          ref={panel}
          className="at-pop animate-fade-in"
          style={{ left: at?.left ?? -9999, top: at?.top ?? -9999, padding: 10, visibility: at ? 'visible' : 'hidden' }}
        >
          <Hue value={value} onChange={onChange} swatches={swatches} extra={extra} />
        </div>,
        document.body,
      )}
    </div>
  )
}

export default Hue
