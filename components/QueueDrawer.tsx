"use client";
// Up Next Queue Drawer: slide-over drawer on desktop (>=900px), Sheet on mobile.
import { ChevronDown, ChevronUp, ListMusic, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  clearUpNext,
  jumpToQueue,
  removeFromQueue,
  reorderQueue,
  useQueue,
  type QueueEntry,
} from "@/lib/music";
import { usePlayer } from "@/lib/player";
import { useAppState } from "@/lib/store";
import { hashString } from "@/lib/util";
import { Cover } from "./Cover";
import { Sheet } from "./ui";

const T = {
  ro: {
    title: "Coada de redare",
    nowPlaying: "Se redă acum",
    upNext: "Urmează",
    clear: "Golește",
    empty: "Nicio piesă în coadă.",
    emptyHint: "Folosește meniul „…” al oricărei piese pentru a o adăuga.",
    moveUp: "Mută mai sus",
    moveDown: "Mută mai jos",
    remove: "Scoate din coadă",
    close: "Închide",
    queued: "Adăugată de tine",
  },
  en: {
    title: "Up Next",
    nowPlaying: "Now Playing",
    upNext: "Up Next",
    clear: "Clear",
    empty: "Queue is empty.",
    emptyHint: "Use the “…” menu on any song to queue it.",
    moveUp: "Move up",
    moveDown: "Move down",
    remove: "Remove from queue",
    close: "Close",
    queued: "Added by you",
  },
};

function artOf(entry: QueueEntry): string | null {
  const it = entry.item;
  return it.kind === "link" ? it.artworkUrl : it.coverUrl ?? it.embed?.artworkUrl ?? null;
}

export function QueueBody({ onNavigate }: { onNavigate?: () => void }) {
  const q = useQueue();
  const p = usePlayer();
  const { lang } = useAppState();
  const t = T[lang];

  const current = q.index >= 0 ? q.entries[q.index] ?? null : null;
  const upcoming = q.index >= 0 ? q.entries.slice(q.index + 1) : q.entries;

  return (
    <div className="queue-body" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {(current || p.meta) && (
        <section className="queue-sec">
          <div className="queue-sec-head" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
            <span className="eyebrow" style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--label-3)" }}>
              {t.nowPlaying}
            </span>
          </div>
          <div
            className="queue-now"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              padding: "10px 12px",
              borderRadius: 12,
              background: "rgba(255,255,255,.06)",
            }}
          >
            {current ? (
              <>
                <Cover seed={hashString(current.item.id)} src={artOf(current)} size={44} radius={8} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="ellipsis" style={{ fontWeight: 600, fontSize: 14 }}>
                    {current.item.title}
                  </div>
                  <Link
                    href={`/a/${current.item.artistId}`}
                    onClick={onNavigate}
                    className="ellipsis"
                    style={{ display: "block", fontSize: 12.5, color: "var(--label-2)" }}
                  >
                    {current.item.artistName}
                  </Link>
                </div>
              </>
            ) : p.meta ? (
              <>
                {p.meta.cover !== undefined && <Cover seed={p.meta.cover} src={p.meta.coverUrl} size={44} radius={8} />}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="ellipsis" style={{ fontWeight: 600, fontSize: 14 }}>
                    {p.meta.title}
                  </div>
                  {p.meta.subtitle && (
                    <div className="ellipsis" style={{ fontSize: 12.5, color: "var(--label-2)" }}>
                      {p.meta.subtitle}
                    </div>
                  )}
                </div>
              </>
            ) : null}
            <span className={`eq${p.playing ? "" : " is-paused"}`} aria-hidden>
              <i />
              <i />
              <i />
            </span>
          </div>
        </section>
      )}

      <section className="queue-sec">
        <div className="queue-sec-head" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <span className="eyebrow" style={{ fontSize: 11, fontWeight: 700, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--label-3)" }}>
            {t.upNext}
            {upcoming.length > 0 ? ` (${upcoming.length})` : ""}
          </span>
          {upcoming.length > 0 && (
            <button
              type="button"
              className="btn btn-gray btn-sm queue-clear"
              onClick={() => clearUpNext()}
              style={{ height: 28, padding: "0 10px", fontSize: 12, gap: 5 }}
            >
              <Trash2 size={13} strokeWidth={2.2} />
              {t.clear}
            </button>
          )}
        </div>

        {upcoming.length === 0 ? (
          <div className="queue-empty" style={{ padding: "28px 12px", textAlign: "center", color: "var(--label-3)", fontSize: 13 }}>
            <ListMusic size={26} strokeWidth={1.8} style={{ opacity: 0.45, marginBottom: 8 }} />
            <div style={{ color: "var(--label-2)", fontWeight: 600 }}>{t.empty}</div>
            <div style={{ marginTop: 4 }}>{t.emptyHint}</div>
          </div>
        ) : (
          <div className="queue-list" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {upcoming.map((entry, offset) => {
              const realIdx = q.index >= 0 ? q.index + 1 + offset : offset;
              const isFirst = offset === 0;
              const isLast = offset === upcoming.length - 1;
              return (
                <div
                  key={entry.qid}
                  className={`queue-row${entry.source === "user" ? " is-user" : ""}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "6px 8px",
                    borderRadius: 10,
                    background: entry.source === "user" ? "rgba(255,79,203,.06)" : "transparent",
                  }}
                >
                  <button
                    type="button"
                    className="queue-row-main"
                    onClick={() => jumpToQueue(realIdx)}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      flex: 1,
                      minWidth: 0,
                      textAlign: "left",
                      background: "transparent",
                      border: 0,
                      padding: 0,
                      color: "inherit",
                      cursor: "pointer",
                    }}
                  >
                    <Cover seed={hashString(entry.item.id)} src={artOf(entry)} size={38} radius={6} />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="ellipsis" style={{ fontSize: 13.5, fontWeight: 500 }}>
                        {entry.item.title}
                      </div>
                      <div className="ellipsis" style={{ fontSize: 12, color: "var(--label-2)" }}>
                        {entry.item.artistName}
                        {entry.source === "user" ? ` · ${t.queued}` : ""}
                      </div>
                    </div>
                  </button>
                  <div className="queue-row-actions" style={{ display: "flex", alignItems: "center", gap: 2, flexShrink: 0 }}>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={isFirst}
                      aria-label={t.moveUp}
                      title={t.moveUp}
                      onClick={() => reorderQueue(realIdx, realIdx - 1)}
                      style={{ width: 28, height: 28, opacity: isFirst ? 0.3 : 1 }}
                    >
                      <ChevronUp size={15} strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      disabled={isLast}
                      aria-label={t.moveDown}
                      title={t.moveDown}
                      onClick={() => reorderQueue(realIdx, realIdx + 1)}
                      style={{ width: 28, height: 28, opacity: isLast ? 0.3 : 1 }}
                    >
                      <ChevronDown size={15} strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={t.remove}
                      title={t.remove}
                      onClick={() => removeFromQueue(entry.qid)}
                      style={{ width: 28, height: 28 }}
                    >
                      <X size={15} strokeWidth={2.2} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

export function QueueDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { lang } = useAppState();
  const t = T[lang];
  const [desktop, setDesktop] = useState(false);

  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!open || !desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, desktop, onClose]);

  if (!desktop) {
    return (
      <Sheet open={open} onClose={onClose} title={t.title}>
        <QueueBody onNavigate={onClose} />
      </Sheet>
    );
  }

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="queue-drawer-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 60,
        background: "rgba(0,0,0,.45)",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <aside
        className="queue-drawer glass glass-thick"
        role="dialog"
        aria-modal="true"
        aria-label={t.title}
        style={{
          width: "min(380px, 92vw)",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          borderLeft: "1px solid rgba(255,255,255,.1)",
          background: "rgba(18,18,22,.94)",
          backdropFilter: "blur(28px)",
        }}
      >
        <header
          className="queue-drawer-head"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "18px 18px 14px",
            borderBottom: "1px solid rgba(255,255,255,.08)",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 17, fontWeight: 700 }}>{t.title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t.close}>
            <X size={18} strokeWidth={2.4} />
          </button>
        </header>
        <div className="queue-drawer-scroll" style={{ flex: 1, overflowY: "auto", padding: "16px 16px 96px" }}>
          <QueueBody onNavigate={onClose} />
        </div>
      </aside>
    </div>,
    document.body,
  );
}
