"use client";
import { AlertCircle, CircleCheck, Info, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useCopy } from "@/lib/store";

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
const FOCUSABLE =
  'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';
let openSheets = 0;
let savedBodyOverflow = "";

// ---------------------------------------------------------------- Segmented
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  className = "",
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; icon?: ReactNode }[];
  onChange: (v: T) => void;
  className?: string;
  label?: string;
}) {
  const found = options.findIndex((o) => o.value === value);
  const i = Math.max(0, found);
  return (
    <div className={`seg ${className}`} role="group" aria-label={label} style={{ "--n": options.length, "--i": i } as CSSProperties}>
      <span className="seg-thumb" aria-hidden style={found < 0 ? { opacity: 0 } : undefined} />
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Switch
export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />;
}

// ---------------------------------------------------------------- AI label (EU AI Act, art. 50)
export function AiPill() {
  const t = useCopy();
  return <span className="ai-pill">{t.common.aiLabel}</span>;
}

// ---------------------------------------------------------------- Score ring
export function ScoreRing({ value, size = 34, stroke = 3, color }: { value: number; size?: number; stroke?: number; color?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const col = color ?? (value >= 70 ? "var(--green)" : value >= 50 ? "rgba(255,255,255,.9)" : "rgba(235,235,245,.45)");
  return (
    <div className="ring" style={{ width: size, height: size }} aria-label={`${Math.round(value)}`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke="rgba(255,255,255,.1)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          stroke={col}
          strokeWidth={stroke}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - Math.min(100, Math.max(0, value)) / 100)}
        />
      </svg>
      <b style={{ color: col }}>{Math.round(value)}</b>
    </div>
  );
}

// ---------------------------------------------------------------- Sheet
export function Sheet({
  open,
  onClose,
  title,
  children,
  width,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  width?: number;
}) {
  const t = useCopy();
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
    } else if (mounted) {
      setClosing(true);
      const id = setTimeout(() => {
        setMounted(false);
        setClosing(false);
      }, 220);
      return () => clearTimeout(id);
    }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    if (openSheets === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    openSheets++;
    return () => {
      openSheets = Math.max(0, openSheets - 1);
      if (openSheets === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onCloseRef.current();
        return;
      }
      if (e.key === "Tab" && panel.current) {
        const nodes = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
          (el) => el.offsetParent !== null || el.getClientRects().length > 0,
        );
        if (nodes.length === 0) {
          e.preventDefault();
          panel.current.focus();
          return;
        }
        const first = nodes[0]!;
        const last = nodes[nodes.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !panel.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !panel.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    const first = panel.current?.querySelector<HTMLElement>("input, textarea, button:not(.sheet-close)");
    (first ?? panel.current)?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!mounted) return null;
  return createPortal(
    <div className={`scrim ${closing ? "closing" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={panel} className="sheet glass" role="dialog" aria-modal="true" tabIndex={-1} style={width ? { width: `min(${width}px, 100%)` } : undefined}>
        {title !== undefined && (
          <div className="sheet-head">
            <h2 className="title-3">{title}</h2>
            <button className="icon-btn sheet-close" onClick={onClose} aria-label={t.common.close}>
              <X strokeWidth={2.6} />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- Menu
export function Menu({
  trigger,
  children,
  align = "right",
  up = false,
}: {
  trigger: (open: () => void, isOpen: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  /** Open above the trigger (menus that live at the bottom of the window). */
  up?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; origin: string; maxHeight: number } | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);

  const updatePos = useCallback(() => {
    const anchor = anchorRef.current;
    const menu = menuRef.current;
    if (!anchor || !menu) return;
    const tr = anchor.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const PAD = 8;
    const GAP = 6;

    const spaceAbove = tr.top - GAP - PAD;
    const spaceBelow = vh - tr.bottom - GAP - PAD;
    const placeUp = up ? !(spaceAbove < mr.height && spaceBelow > spaceAbove) : spaceBelow < mr.height && spaceAbove > spaceBelow;

    let top = placeUp ? tr.top - GAP - mr.height : tr.bottom + GAP;
    top = Math.max(PAD, Math.min(vh - mr.height - PAD, top));

    let left = align === "left" ? tr.left : tr.right - mr.width;
    left = Math.max(PAD, Math.min(vw - mr.width - PAD, left));

    setPos({
      top,
      left,
      origin: `${placeUp ? "bottom" : "top"} ${align}`,
      maxHeight: Math.max(120, vh - PAD * 2),
    });
  }, [align, up]);

  useIsoLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePos();
    const onResize = () => updatePos();
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!anchorRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={anchorRef} style={{ position: "relative" }}>
      {trigger(() => setOpen((o) => !o), open)}
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            ref={menuRef}
            className="menu glass"
            role="menu"
            style={
              {
                position: "fixed",
                zIndex: 70,
                top: pos ? pos.top : -9999,
                left: pos ? pos.left : -9999,
                maxHeight: pos ? pos.maxHeight : undefined,
                overflowY: "auto",
                visibility: pos ? "visible" : "hidden",
                transformOrigin: pos ? pos.origin : `${up ? "bottom" : "top"} ${align}`,
              } as CSSProperties
            }
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------- Toasts
export type ToastTone = "ok" | "err" | "info";
interface ToastItem {
  id: number;
  text: string;
  tone: ToastTone;
  out?: boolean;
}
let toasts: ToastItem[] = [];
const toastSubs = new Set<() => void>();
const emitToasts = () => toastSubs.forEach((f) => f());
let toastId = 0;

export function toast(text: string, tone: ToastTone = "ok") {
  const id = ++toastId;
  toasts = [...toasts.slice(-2), { id, text, tone }];
  emitToasts();
  setTimeout(() => {
    toasts = toasts.map((t) => (t.id === id ? { ...t, out: true } : t));
    emitToasts();
  }, 2000);
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emitToasts();
  }, 2320);
}

const noToasts: ToastItem[] = [];
export function Toaster() {
  const list = useSyncExternalStore(
    (f) => {
      toastSubs.add(f);
      return () => toastSubs.delete(f);
    },
    () => toasts,
    () => noToasts,
  );
  return (
    <div className="toasts" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          className={`toast glass glass-thick ${t.tone === "err" ? "toast-err" : t.tone === "info" ? "toast-info" : ""} ${t.out ? "out" : ""}`}
        >
          {t.tone === "err" ? (
            <AlertCircle strokeWidth={2.4} />
          ) : t.tone === "info" ? (
            <Info strokeWidth={2.4} />
          ) : (
            <CircleCheck strokeWidth={2.4} />
          )}
          {t.text}
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Empty
export function Empty({ icon, title, sub, children }: { icon: ReactNode; title: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <p className="title-3">{title}</p>
      {sub && <p className="subhead">{sub}</p>}
      {children}
    </div>
  );
}

/** Counts up to `value` smoothly whenever it changes. */
export function useCountUp(value: number, ms = 900) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  useEffect(() => {
    const start = performance.now();
    const a = from.current;
    if (a === value) return;
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - p, 3);
      const v = Math.round(a + (value - a) * e);
      setShown(v);
      from.current = v;
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

export const nf = (n: number, lang: "ro" | "en" = "ro") =>
  new Intl.NumberFormat(lang === "en" ? "en-US" : "ro-RO").format(n);
