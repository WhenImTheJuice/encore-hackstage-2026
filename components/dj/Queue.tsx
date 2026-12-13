"use client";
// Live DJ break queue: drag or step reorder, headphone cue (setSinkId with safe fallback),
// vote counts, Descoperire badge, '— Nu mai încape —' break window divider, Lock/Unlock order.
import { ChevronDown, ChevronUp, GripVertical, Headphones, Lock, Unlock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { Menu, toast } from "@/components/ui";
import { api, type ApiError } from "@/lib/api";
import { count, L } from "@/lib/labels";
import { useAppState, useCopy } from "@/lib/store";
import { coverSeed, mmss } from "@/lib/util";
import type { BreakPollView, BreakQueueItemView } from "@/shared/contracts";

type CueAudioElement = HTMLAudioElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

interface QueueDisplayRow {
  id: string;
  trackId: string;
  title: string;
  artistName: string;
  genre?: string;
  durationS: number;
  votes: number;
  percentage: number;
  status: BreakQueueItemView["status"];
  source: BreakQueueItemView["source"];
  isWildcard: boolean;
  fitsBreakWindow: boolean;
  audioUrl: string | null;
  hookStartS: number;
  hookEndS: number;
  coverUrl?: string | null;
}

function canPickSink(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof HTMLMediaElement !== "undefined" &&
    "setSinkId" in HTMLMediaElement.prototype &&
    Boolean(navigator.mediaDevices?.enumerateDevices)
  );
}

export function Queue({
  poll,
  busy = false,
  onReorder,
  onUnlock,
}: {
  poll: BreakPollView;
  busy?: boolean;
  onReorder: (order: string[]) => Promise<void>;
  onUnlock: () => Promise<void>;
}) {
  const t = useCopy();
  const { lang } = useAppState();
  const ro = lang === "ro";

  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // Dedicated headphone cue <audio> so DJ can audition upcoming tracks without touching the PA deck.
  const cueAudioRef = useRef<CueAudioElement | null>(null);
  const cueUrlCache = useRef<Map<string, { url: string; startS: number }>>(new Map());
  const [cueTrackId, setCueTrackId] = useState<string | null>(null);
  const [cuePlaying, setCuePlaying] = useState(false);
  const [cueLoadingId, setCueLoadingId] = useState<string | null>(null);
  const [sinkSupported, setSinkSupported] = useState(false);
  const [outputs, setOutputs] = useState<MediaDeviceInfo[]>([]);
  const [sinkId, setSinkId] = useState<string>("default");

  useEffect(() => {
    setSinkSupported(canPickSink());
  }, []);

  useEffect(() => {
    return () => {
      if (cueAudioRef.current) {
        cueAudioRef.current.pause();
        cueAudioRef.current.src = "";
      }
    };
  }, []);

  const loadOutputs = useCallback(async () => {
    if (!canPickSink()) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const audioOuts = devices.filter((d) => d.kind === "audiooutput");
      setOutputs(audioOuts);
    } catch {
      setOutputs([]);
    }
  }, []);

  const selectSink = async (nextSinkId: string, label: string) => {
    setSinkId(nextSinkId);
    const el = cueAudioRef.current;
    if (el?.setSinkId) {
      try {
        await el.setSinkId(nextSinkId);
        toast(ro ? `Căști: ${label}` : `Cue output: ${label}`);
      } catch {
        toast(ro ? "Nu am putut schimba ieșirea audio." : "Could not switch audio output.", "err");
      }
    }
  };

  const toggleCue = async (row: QueueDisplayRow) => {
    if (!cueAudioRef.current) {
      const a = new Audio() as CueAudioElement;
      a.crossOrigin = "anonymous";
      a.preload = "auto";
      a.volume = sinkSupported && sinkId !== "default" ? 0.9 : 0.45;
      a.addEventListener("ended", () => setCuePlaying(false));
      a.addEventListener("pause", () => setCuePlaying(false));
      a.addEventListener("playing", () => setCuePlaying(true));
      a.addEventListener("error", () => {
        setCuePlaying(false);
        toast(ro ? "Nu pot reda previzualizarea." : "Could not play preview.", "err");
      });
      cueAudioRef.current = a;
    }

    const el = cueAudioRef.current;
    if (cueTrackId === row.trackId) {
      if (!el.paused) {
        el.pause();
      } else {
        void el.play().catch(() => {});
      }
      return;
    }

    let cached = cueUrlCache.current.get(row.trackId);
    if (!cached && row.audioUrl) {
      cached = { url: row.audioUrl, startS: row.hookStartS };
      cueUrlCache.current.set(row.trackId, cached);
    }
    if (!cached) {
      setCueLoadingId(row.trackId);
      try {
        const detail = await api.labelTrack(row.trackId);
        if (!detail.track.audioUrl) {
          toast(ro ? "Piesa nu are fișier audio disponibil." : "No audio file available.", "err");
          return;
        }
        cached = { url: detail.track.audioUrl, startS: detail.track.hookStartS ?? 0 };
        cueUrlCache.current.set(row.trackId, cached);
      } catch (e) {
        toast((e as ApiError).message || t.common.error, "err");
        return;
      } finally {
        setCueLoadingId(null);
      }
    }

    el.pause();
    el.volume = sinkSupported && sinkId !== "default" ? 0.9 : 0.45;
    if (el.setSinkId && sinkId && sinkId !== "default") {
      try {
        await el.setSinkId(sinkId);
      } catch {}
    }
    setCueTrackId(row.trackId);
    el.src = `${cached.url}#t=${cached.startS.toFixed(1)}`;
    try {
      await el.play();
    } catch {
      setCuePlaying(false);
    }
  };

  // Merge server queue with poll options metadata so votes, wildcard badge & audio URL are always present.
  const rows: QueueDisplayRow[] = useMemo(() => {
    const optionByTrack = new Map(poll.options.map((o) => [o.trackId, o]));
    const breakBudgetS = (poll.breakMinutes ?? 20) * 60;

    if (poll.queue && poll.queue.length > 0) {
      let accumS = 0;
      return poll.queue.map((q) => {
        const opt = optionByTrack.get(q.trackId);
        const dur = q.effectiveDurationS ?? q.durationS ?? 210;
        const activeInWindow = q.status === "playing" || q.status === "queued";
        if (activeInWindow) accumS += dur;
        const fits = typeof q.fitsBreakWindow === "boolean" ? q.fitsBreakWindow : !activeInWindow || accumS <= breakBudgetS;
        return {
          id: q.id,
          trackId: q.trackId,
          title: q.title,
          artistName: q.artistName,
          genre: q.genre ?? opt?.genre,
          durationS: dur,
          votes: q.votes ?? opt?.votes ?? 0,
          percentage: opt?.percentage ?? 0,
          status: q.status,
          source: q.source,
          isWildcard: Boolean(opt?.isWildcard),
          fitsBreakWindow: fits,
          audioUrl: q.audioUrl ?? q.previewUrl ?? opt?.previewUrl ?? null,
          hookStartS: q.hookStartS ?? opt?.hookStartS ?? 0,
          hookEndS: q.hookEndS ?? opt?.hookEndS ?? 15,
          coverUrl: (opt as { coverUrl?: string | null } | undefined)?.coverUrl ?? null,
        };
      });
    }

    // Fallback: live options ordered by votes DESC, slotOrder ASC
    const sorted = [...poll.options].sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder);
    let accumS = 0;
    return sorted.map((o) => {
      const dur = 210;
      accumS += dur;
      return {
        id: o.id,
        trackId: o.trackId,
        title: o.title,
        artistName: o.artistName,
        genre: o.genre,
        durationS: dur,
        votes: o.votes,
        percentage: o.percentage,
        status: "queued" as const,
        source: "vote" as const,
        isWildcard: o.isWildcard,
        fitsBreakWindow: accumS <= breakBudgetS,
        audioUrl: o.previewUrl,
        hookStartS: o.hookStartS,
        hookEndS: o.hookEndS,
        coverUrl: (o as { coverUrl?: string | null }).coverUrl ?? null,
      };
    });
  }, [poll]);

  const queuedIds = useMemo(() => rows.filter((r) => r.status === "queued").map((r) => r.trackId), [rows]);
  const hasRealQueue = Boolean(poll.queue && poll.queue.length > 0);
  const reorderIds = useMemo(
    () => (hasRealQueue ? rows.filter((r) => r.status === "queued").map((r) => r.id) : rows.map((r) => r.trackId)),
    [hasRealQueue, rows],
  );

  const commitReorder = async (nextQueuedOrder: string[]) => {
    if (nextQueuedOrder.length === 0) return;
    await onReorder(nextQueuedOrder);
  };

  const moveRow = async (keyId: string, delta: -1 | 1) => {
    const idx = reorderIds.indexOf(keyId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= reorderIds.length) return;
    const next = [...reorderIds];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved!);
    await commitReorder(next);
  };

  const dropOn = async (targetKeyId: string) => {
    if (!dragId || dragId === targetKeyId) {
      setDragId(null);
      setOverId(null);
      return;
    }
    const from = reorderIds.indexOf(dragId);
    const to = reorderIds.indexOf(targetKeyId);
    setDragId(null);
    setOverId(null);
    if (from < 0 || to < 0) return;
    const next = [...reorderIds];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved!);
    await commitReorder(next);
  };

  const firstOverflowIndex = rows.findIndex((r) => r.status === "queued" && !r.fitsBreakWindow);
  const fitCount = rows.filter((r) => (r.status === "playing" || r.status === "queued") && r.fitsBreakWindow).length;
  const activeSinkLabel =
    outputs.find((d) => d.deviceId === sinkId)?.label || (ro ? "Căști" : "Headphones");

  return (
    <div className="card dj-queue">
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 10,
          marginBottom: 12,
        }}
      >
        <div>
          <div className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span>{ro ? "Coada pauzei" : "Break queue"}</span>
            {poll.queueLocked && (
              <span className="chip" style={{ height: 22 }}>
                <Lock size={12} strokeWidth={2.4} />
                <span>{ro ? "Fixată" : "Locked"}</span>
              </span>
            )}
          </div>
          <div className="footnote" style={{ marginTop: 2 }}>
            {ro
              ? `${fitCount} din ${rows.length} încap în ${poll.breakMinutes ?? 20} min`
              : `${fitCount} of ${rows.length} fit in ${poll.breakMinutes ?? 20} min`}
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          {sinkSupported && (
            <Menu
              trigger={(openMenu) => (
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  aria-label={ro ? "Alege ieșirea pentru căști" : "Choose headphone cue output"}
                  onClick={() => {
                    void loadOutputs();
                    openMenu();
                  }}
                >
                  <Headphones size={15} strokeWidth={2.2} />
                  <span className="ellipsis" style={{ maxWidth: 110 }}>
                    {sinkId === "default" ? (ro ? "Căști" : "Cue") : activeSinkLabel}
                  </span>
                </button>
              )}
            >
              {(close) => (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      void selectSink("default", ro ? "Implicit" : "Default");
                      close();
                    }}
                  >
                    {ro ? "Ieșire implicită" : "Default output"}
                  </button>
                  {outputs
                    .filter((d) => d.deviceId && d.deviceId !== "default")
                    .map((d, i) => (
                      <button
                        key={d.deviceId}
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          void selectSink(d.deviceId, d.label || `${ro ? "Ieșire" : "Output"} ${i + 1}`);
                          close();
                        }}
                      >
                        {d.label || `${ro ? "Ieșire audio" : "Audio output"} ${i + 1}`}
                      </button>
                    ))}
                </>
              )}
            </Menu>
          )}

          {poll.queueLocked ? (
            <button
              type="button"
              className="btn btn-gray btn-sm"
              disabled={busy}
              onClick={() => void onUnlock()}
            >
              <Unlock size={14} strokeWidth={2.4} />
              <span>{ro ? "Deblochează" : "Unlock"}</span>
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-gray btn-sm"
              disabled={busy || reorderIds.length === 0}
              onClick={() => void commitReorder(reorderIds)}
            >
              <Lock size={14} strokeWidth={2.4} />
              <span>{ro ? "Fixează ordinea" : "Lock order"}</span>
            </button>
          )}
        </div>
      </div>

      <div style={{ display: "grid", gap: 6 }}>
        {rows.map((row, idx) => {
          const keyId = hasRealQueue ? row.id : row.trackId;
          const qIdx = reorderIds.indexOf(keyId);
          const canMove = row.status === "queued" && qIdx >= 0 && queuedIds.length > 1;
          const isCueActive = cueTrackId === row.trackId && cuePlaying;
          const isCueLoading = cueLoadingId === row.trackId;
          const isDim = row.status === "played" || row.status === "skipped";
          const isNow = row.status === "playing";
          const isOver = overId === keyId && dragId !== keyId;

          return (
            <div key={row.id}>
              {idx === firstOverflowIndex && (
                <div
                  role="separator"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    margin: "8px 0 10px",
                    fontSize: 12,
                    fontWeight: 600,
                    color: "var(--label-3)",
                  }}
                >
                  <span style={{ flex: 1, height: 1, background: "var(--sep)" }} />
                  <span>{ro ? "— Nu mai încape —" : "— Won’t fit in break —"}</span>
                  <span style={{ flex: 1, height: 1, background: "var(--sep)" }} />
                </div>
              )}

              <div
                draggable={canMove && !busy}
                onDragStart={() => setDragId(keyId)}
                onDragOver={(e) => {
                  if (!canMove) return;
                  e.preventDefault();
                  setOverId(keyId);
                }}
                onDragLeave={() => setOverId((cur) => (cur === keyId ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  void dropOn(keyId);
                }}
                onDragEnd={() => {
                  setDragId(null);
                  setOverId(null);
                }}
                style={{
                  position: "relative",
                  overflow: "hidden",
                  display: "grid",
                  gridTemplateColumns: "auto 40px minmax(0, 1fr) auto",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 10px",
                  borderRadius: 12,
                  background: isNow
                    ? "rgba(116, 249, 77, 0.12)"
                    : isOver
                      ? "rgba(255, 79, 203, 0.14)"
                      : "rgba(255, 255, 255, 0.04)",
                  boxShadow: isNow
                    ? "inset 0 0 0 1.5px var(--green)"
                    : isOver
                      ? "inset 0 0 0 1.5px var(--pink)"
                      : "inset 0 0 0 0.5px var(--edge)",
                  opacity: isDim ? 0.52 : row.fitsBreakWindow ? 1 : 0.72,
                  transition: "background-color 0.15s var(--ease), box-shadow 0.15s var(--ease)",
                }}
              >
                {/* Live vote share wash when > 0% */}
                {row.percentage > 0 && !isNow && !isDim && (
                  <i
                    aria-hidden
                    style={{
                      position: "absolute",
                      inset: 0,
                      zIndex: 0,
                      transformOrigin: "left",
                      transform: `scaleX(${Math.min(1, row.percentage / 100)})`,
                      background: "linear-gradient(90deg, rgba(255, 79, 203, 0.18), rgba(255, 79, 203, 0.04))",
                      pointerEvents: "none",
                    }}
                  />
                )}

                {/* Grip + rank */}
                <div style={{ position: "relative", zIndex: 1, display: "flex", alignItems: "center", gap: 4 }}>
                  <span
                    style={{
                      color: canMove ? "var(--label-3)" : "transparent",
                      cursor: canMove ? "grab" : "default",
                      display: "grid",
                      placeItems: "center",
                    }}
                    aria-hidden
                  >
                    <GripVertical size={15} />
                  </span>
                  <span className="num footnote" style={{ minWidth: 16, textAlign: "right" }}>
                    {idx + 1}
                  </span>
                </div>

                {/* Cover */}
                <div style={{ position: "relative", zIndex: 1 }}>
                  <Cover seed={coverSeed(row.trackId)} src={row.coverUrl} size={40} radius={8} />
                </div>

                {/* Track info */}
                <div style={{ position: "relative", zIndex: 1, minWidth: 0 }}>
                  <div className="headline ellipsis" style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 14 }}>
                    <span className="ellipsis">{row.title}</span>
                    {isNow && (
                      <span className="chip" style={{ height: 20, color: "var(--green)", flex: "none" }}>
                        {ro ? "Acum" : "Now"}
                      </span>
                    )}
                    {row.source === "backup" && (
                      <span className="chip" style={{ height: 20, color: "#ff6b61", flex: "none" }}>
                        {ro ? "Rezervă" : "Backup"}
                      </span>
                    )}
                    {row.isWildcard && (
                      <span className="chip chip-dashed" style={{ height: 20, flex: "none" }}>
                        {t.label.wildcard}
                      </span>
                    )}
                  </div>
                  <div className="footnote ellipsis" style={{ marginTop: 2 }}>
                    {row.artistName}
                    {row.genre ? ` · ${L.genre(row.genre, lang)}` : ""}
                    {` · ${mmss(row.durationS)}`}
                    {row.status === "played" ? (ro ? " · Cântată" : " · Played") : ""}
                    {row.status === "skipped" ? (ro ? " · Sărită" : " · Skipped") : ""}
                  </div>
                </div>

                {/* Votes + reorder step buttons + cue button */}
                <div style={{ position: "relative", zIndex: 1, display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="num subhead" style={{ minWidth: 54, textAlign: "right", fontSize: 13 }}>
                    {count(row.votes, "votes", lang)}
                  </span>

                  {canMove && (
                    <div style={{ display: "inline-flex", gap: 2 }}>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 28, height: 28 }}
                        aria-label={ro ? `Mută ${row.title} mai sus` : `Move ${row.title} up`}
                        disabled={busy || qIdx === 0}
                        onClick={() => void moveRow(keyId, -1)}
                      >
                        <ChevronUp size={15} strokeWidth={2.4} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 28, height: 28 }}
                        aria-label={ro ? `Mută ${row.title} mai jos` : `Move ${row.title} down`}
                        disabled={busy || qIdx === reorderIds.length - 1}
                        onClick={() => void moveRow(keyId, 1)}
                      >
                        <ChevronDown size={15} strokeWidth={2.4} />
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    className={`play-circle sm ${isCueActive ? "" : "ghost"}`}
                    aria-label={
                      isCueActive
                        ? `${t.common.pause} cue ${row.title}`
                        : ro
                          ? `Ascultă în căști ${row.title}`
                          : `Cue ${row.title} in headphones`
                    }
                    title={ro ? "Ascultă în căști" : "Headphone cue"}
                    disabled={isCueLoading}
                    onClick={() => void toggleCue(row)}
                  >
                    {isCueLoading ? (
                      <span className="spin" />
                    ) : isCueActive ? (
                      <PauseGlyph />
                    ) : (
                      <PlayGlyph style={{ marginLeft: 1 }} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
