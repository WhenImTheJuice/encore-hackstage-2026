"use client";
// Full-height mobile Apple Music Now Playing Sheet opened from the mobile Capsule bar.
import {
  ChevronDown,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { enc, FOLLOW_EVENT } from "@/lib/encore";
import {
  cycleRepeat,
  playNext,
  playPrev,
  toggleShuffle,
  useQueue,
} from "@/lib/music";
import { engine, usePlayer, usePlayTime } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { hashString, mmss } from "@/lib/util";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { FollowButton } from "./FollowButton";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { QueueBody } from "./QueueDrawer";
import { Segmented } from "./ui";

const T = {
  ro: {
    now: "Acum",
    queue: "Coadă",
    close: "Închide playerul",
    shuffle: "Aleatoriu",
    prev: "Piesa anterioară",
    next: "Piesa următoare",
    repeatOff: "Repetare oprită",
    repeatAll: "Repetă coada",
    repeatOne: "Repetă piesa",
    seek: "Poziție redare",
    volume: "Volum",
    mute: "Fără sunet",
    unmute: "Activează sunetul",
  },
  en: {
    now: "Now",
    queue: "Queue",
    close: "Close player",
    shuffle: "Shuffle",
    prev: "Previous track",
    next: "Next track",
    repeatOff: "Repeat off",
    repeatAll: "Repeat all",
    repeatOne: "Repeat one",
    seek: "Playback position",
    volume: "Volume",
    mute: "Mute",
    unmute: "Unmute",
  },
};

export function NowPlayingSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const p = usePlayer();
  const time = usePlayTime(p.key);
  const q = useQueue();
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];

  const [tab, setTab] = useState<"now" | "queue">("now");
  const [followedIds, setFollowedIds] = useState<Set<string>>(() => new Set());

  const refreshFollowing = useCallback(() => {
    void enc
      .fanProfile()
      .then((res) => {
        const list = Array.isArray(res?.following) ? res.following : [];
        setFollowedIds(new Set(list.map((a) => a.id)));
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    refreshFollowing();
    window.addEventListener(FOLLOW_EVENT, refreshFollowing);
    return () => window.removeEventListener(FOLLOW_EVENT, refreshFollowing);
  }, [open, refreshFollowing]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open || !p.key || !p.meta || typeof document === "undefined") return null;

  const meta = p.meta;
  const current = q.index >= 0 ? q.entries[q.index] ?? null : null;
  const upcomingCount = q.index >= 0 ? Math.max(0, q.entries.length - q.index - 1) : q.entries.length;
  const duration = Math.max(0, p.duration || 0);
  const displayTime = Math.min(duration || time, time);
  const remaining = Math.max(0, duration - displayTime);
  const ref = current ? (current.item.kind === "link" ? { linkId: current.item.id } : { trackId: current.item.id }) : null;
  const artistId = current?.item.artistId ?? null;
  const repeatLabel = q.repeat === "one" ? t.repeatOne : q.repeat === "all" ? t.repeatAll : t.repeatOff;

  return createPortal(
    <div
      className="np-sheet"
      role="dialog"
      aria-modal="true"
      aria-label={meta.title}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 65,
        display: "flex",
        flexDirection: "column",
        background: "linear-gradient(180deg, rgba(24,24,30,.98) 0%, rgba(10,10,14,.99) 100%)",
        backdropFilter: "blur(32px)",
        padding: "max(14px, env(safe-area-inset-top)) 20px max(24px, env(safe-area-inset-bottom))",
        overflowY: "auto",
      }}
    >
      <header
        className="np-head"
        style={{
          display: "grid",
          gridTemplateColumns: "40px 1fr 40px",
          alignItems: "center",
          gap: 8,
          marginBottom: 18,
          flexShrink: 0,
        }}
      >
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t.close}>
          <ChevronDown size={22} strokeWidth={2.4} />
        </button>
        <div style={{ display: "flex", justifyContent: "center" }}>
          <Segmented
            value={tab}
            onChange={setTab}
            options={[
              { value: "now", label: t.now },
              { value: "queue", label: upcomingCount > 0 ? `${t.queue} (${upcomingCount})` : t.queue },
            ]}
          />
        </div>
        <span aria-hidden />
      </header>

      {tab === "now" ? (
        <div
          className="np-now"
          style={{
            display: "flex",
            flexDirection: "column",
            flex: 1,
            justifyContent: "space-between",
            gap: 20,
            maxWidth: 420,
            width: "100%",
            margin: "0 auto",
          }}
        >
          <div className="np-art" style={{ display: "flex", justifyContent: "center", paddingTop: 6 }}>
            <div style={{ borderRadius: 18, overflow: "hidden", boxShadow: "0 24px 60px rgba(0,0,0,.55)" }}>
              <Cover
                seed={meta.cover ?? hashString(p.key)}
                src={meta.coverUrl}
                size={256}
                radius={18}
              />
            </div>
          </div>

          <div className="np-meta" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="ellipsis" style={{ fontSize: 21, fontWeight: 700, lineHeight: 1.2 }}>
                {meta.title}
              </div>
              {meta.subtitle &&
                (meta.href ? (
                  <Link
                    href={meta.href}
                    onClick={onClose}
                    className="ellipsis"
                    style={{ display: "block", marginTop: 4, fontSize: 15, color: "var(--pink, #ff4fcb)", fontWeight: 500 }}
                  >
                    {meta.subtitle}
                  </Link>
                ) : (
                  <div className="ellipsis" style={{ marginTop: 4, fontSize: 15, color: "var(--label-2)" }}>
                    {meta.subtitle}
                  </div>
                ))}
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
              {artistId && (
                <FollowButton
                  artistId={artistId}
                  initialFollowing={followedIds.has(artistId)}
                  compact
                  onChange={(following) => {
                    setFollowedIds((prev) => {
                      const next = new Set(prev);
                      if (following) next.add(artistId);
                      else next.delete(artistId);
                      return next;
                    });
                  }}
                />
              )}
              {ref && <AddToPlaylist item={ref} up />}
            </div>
          </div>

          <div className="np-scrub" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <input
              type="range"
              className="cap-range np-range"
              aria-label={t.seek}
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.1}
              value={duration > 0 ? Math.min(duration, displayTime) : 0}
              disabled={duration <= 0 || meta.masked}
              onChange={(e) => {
                engine.seek(Number(e.target.value));
              }}
              style={{ width: "100%", accentColor: "var(--pink, #ff4fcb)" }}
            />
            <div className="num" style={{ display: "flex", justifyContent: "space-between", fontSize: 12, color: "var(--label-3)" }}>
              <span>{mmss(displayTime)}</span>
              <span>-{mmss(remaining)}</span>
            </div>
          </div>

          <div
            className="np-transport"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              padding: "4px 6px",
            }}
          >
            <button
              type="button"
              className={`icon-btn cap-btn${q.shuffle ? " is-on" : ""}`}
              onClick={() => toggleShuffle()}
              aria-pressed={q.shuffle}
              aria-label={t.shuffle}
              style={{ color: q.shuffle ? "var(--pink, #ff4fcb)" : "var(--label-2)" }}
            >
              <Shuffle size={20} strokeWidth={2.2} />
            </button>
            <button type="button" className="icon-btn cap-btn" onClick={() => playPrev()} aria-label={t.prev}>
              <SkipBack size={26} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              className="play-circle np-play"
              onClick={() => engine.toggle()}
              aria-label={p.playing ? copy.common.pause : copy.common.play}
              style={{ width: 60, height: 60 }}
            >
              {p.playing || p.loading ? <PauseGlyph width={24} height={24} /> : <PlayGlyph width={24} height={24} style={{ marginLeft: 3 }} />}
            </button>
            <button type="button" className="icon-btn cap-btn" onClick={() => playNext()} aria-label={t.next}>
              <SkipForward size={26} strokeWidth={2.2} />
            </button>
            <button
              type="button"
              className={`icon-btn cap-btn cap-repeat${q.repeat !== "off" ? " is-on" : ""}`}
              onClick={() => cycleRepeat()}
              aria-pressed={q.repeat !== "off"}
              aria-label={repeatLabel}
              style={{ position: "relative", color: q.repeat !== "off" ? "var(--pink, #ff4fcb)" : "var(--label-2)" }}
            >
              {q.repeat === "one" ? <Repeat1 size={20} strokeWidth={2.2} /> : <Repeat size={20} strokeWidth={2.2} />}
              {q.repeat === "one" && (
                <span className="cap-repeat-one" aria-hidden style={{ position: "absolute", top: 2, right: 2, fontSize: 9, fontWeight: 800 }}>
                  1
                </span>
              )}
            </button>
          </div>

          <div
            className="np-vol"
            style={{
              display: "flex",
              alignItems: "center",
              gap: 10,
              paddingBottom: 6,
            }}
          >
            <button
              type="button"
              className="icon-btn"
              onClick={() => engine.toggleMute()}
              aria-label={p.muted ? t.unmute : t.mute}
              aria-pressed={p.muted}
            >
              {p.muted || p.volume <= 0 ? <VolumeX size={18} strokeWidth={2.2} /> : <Volume2 size={18} strokeWidth={2.2} />}
            </button>
            <input
              type="range"
              className="cap-range cap-vol-range"
              aria-label={t.volume}
              min={0}
              max={1}
              step={0.02}
              value={p.muted ? 0 : p.volume}
              onChange={(e) => engine.setVolume(Number(e.target.value))}
              style={{ flex: 1, accentColor: "var(--label-1, #fff)" }}
            />
          </div>
        </div>
      ) : (
        <div style={{ flex: 1, overflowY: "auto", maxWidth: 460, width: "100%", margin: "0 auto" }}>
          <QueueBody onNavigate={onClose} />
        </div>
      )}
    </div>,
    document.body,
  );
}
