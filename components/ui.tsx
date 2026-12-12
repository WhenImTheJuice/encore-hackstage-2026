"use client";
import { CircleCheck, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useCopy } from "@/lib/store";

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

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const first = panel.current?.querySelector<HTMLElement>("input, textarea, button:not(.sheet-close)");
    (first ?? panel.current)?.focus({ preventScroll: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.({ preventScroll: true });
    };
  }, [open, onClose]);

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
  const ref = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      {trigger(() => setOpen((o) => !o), open)}
      {open && (
        <div
          className="menu glass"
          role="menu"
          style={{ [up ? "bottom" : "top"]: "calc(100% + 6px)", [align]: 0, transformOrigin: `${up ? "bottom" : "top"} ${align}` } as CSSProperties}
        >
          {children(close)}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Toasts
interface ToastItem {
  id: number;
  text: string;
  out?: boolean;
}
let toasts: ToastItem[] = [];
const toastSubs = new Set<() => void>();
const emitToasts = () => toastSubs.forEach((f) => f());
let toastId = 0;

export function toast(text: string) {
  const id = ++toastId;
  toasts = [...toasts.slice(-2), { id, text }];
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
        <div key={t.id} className={`toast glass glass-thick ${t.out ? "out" : ""}`}>
          <CircleCheck strokeWidth={2.4} />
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

export const nf = (n: number) => new Intl.NumberFormat("ro-RO").format(n);
