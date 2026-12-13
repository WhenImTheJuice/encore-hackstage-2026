"use client";
// Blind 15 s listening on the real backend: no title, artist or counts before the vote.
// The heart unlocks cleanly at 10 s once the server confirms the listen.
// A like saves the full song to the fan's Favorites playlist.
import { Check, ChevronRight, Heart, SlidersHorizontal, Ticket } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { HeartGlyph, NextGlyph, PauseGlyph, PlayGlyph } from "@/components/Icons";
import { RoleButton } from "@/components/Shell";
import { AddToPlaylist } from "@/components/AddToPlaylist";
import { FollowButton } from "@/components/FollowButton";
import { GenrePicker } from "@/components/GenrePicker";
import { SphereViz } from "@/components/SphereViz";
import { AiPill, Sheet, toast } from "@/components/ui";
import { api, ApiError, ensureVoter } from "@/lib/api";
import { L } from "@/lib/labels";
import { buzz, engine, fmt, usePlayer, usePlayTime } from "@/lib/player";
import { actions, useAppState, useCopy } from "@/lib/store";
import type { FeedItem, VoteResponse } from "@/shared/contracts";

const UNLOCK_S = 10;
const MAX_MEDIA_RETRIES = 2;
type Phase = "loading" | "track" | "exhausted" | "error";

export default function VotePage() {
  const t = useCopy();
  const { lang, fan } = useAppState();
  const [phase, setPhase] = useState<Phase>("loading");
  const [item, setItem] = useState<FeedItem | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [ticket, setTicket] = useState(false);
  const [qualified, setQualified] = useState(false);
  const [reveal, setReveal] = useState<(VoteResponse & { artistId: string | null }) | null>(null);
  const [genresOpen, setGenresOpen] = useState(false);
  const taste = useRef(fan.taste);
  taste.current = fan.taste;
  const tasteAtOpen = useRef<string>("");
  const [nope, setNope] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [burst, setBurst] = useState(0);
  const startedFor = useRef<string | null>(null);
  const reported = useRef<string | null>(null);
  const heardIds = useRef<Set<string>>(new Set());
  const votingRef = useRef(false);
  const loadingRef = useRef(false);
  const errorRetriesRef = useRef(0);
  const qualifyRunRef = useRef(0);

  const key = item ? `feed:${item.trackId}` : null;
  const p = usePlayer();
  const time = usePlayTime(key);
  const started = key !== null && p.key === key;
  const playing = started && p.playing;
  const ended = started && p.endedKey === key;
  const hookLen = item ? Math.max(1, item.hookEndS - item.hookStartS) : 15;
  const voted = reveal !== null;

  const load = useCallback(async () => {
    setPhase("loading");
    try {
      const s = await ensureVoter();
      setTicket(s.kind === "ticket");
      const r = await api.feedNext(taste.current);
      if (r.status === "track") {
        setItem(r.item);
        setRemaining(r.remaining);
        setPhase("track");
        return r.item;
      }
      setItem(null);
      setPhase("exhausted");
    } catch {
      setPhase("error");
    }
    return null;
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const start = useCallback((it: FeedItem) => {
    engine.play(`feed:${it.trackId}`, { url: it.audioUrl, startS: it.hookStartS, endS: it.hookEndS }, { title: "", masked: true });
    if (startedFor.current !== it.trackId) {
      startedFor.current = it.trackId;
      void api.listenStart(it.trackId).catch(() => {});
    }
  }, []);

  const report = useCallback((id: string, at: number, completed: boolean) => {
    if (reported.current === id && !completed) return;
    reported.current = id;
    void api.listenProgress(id, at, completed).catch(() => {});
  }, []);

  // Ask the server to qualify the listen once 10 s have really played.
  // Also retries cleanly when playback resumes after a pause.
  const reached10s = time >= UNLOCK_S || ended;
  useEffect(() => {
    if (!item || qualified || voted || !started || !reached10s) return;
    const runId = ++qualifyRunRef.current;
    let alive = true;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attempt = () => {
      if (!alive || qualifyRunRef.current !== runId) return;
      api
        .listenQualify(item.trackId)
        .then(() => {
          if (alive && qualifyRunRef.current === runId) setQualified(true);
        })
        .catch((e: ApiError) => {
          if (alive && qualifyRunRef.current === runId && e.status === 409 && tries++ < 12) {
            timer = setTimeout(attempt, 600);
          }
        });
    };
    attempt();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [item, qualified, voted, started, reached10s, playing]);

  const markHeard = useCallback((trackId: string) => {
    if (heardIds.current.has(trackId)) return;
    heardIds.current.add(trackId);
    actions.fanHeard();
  }, []);

  useEffect(() => {
    if (item && (qualified || voted)) {
      markHeard(item.trackId);
    }
  }, [item, qualified, voted, markHeard]);

  useEffect(() => {
    if (ended && item) {
      report(item.trackId, hookLen, true);
      markHeard(item.trackId);
    }
  }, [ended, item, hookLen, report, markHeard]);

  // Reset media error counter once audio actually plays cleanly.
  useEffect(() => {
    if (playing) errorRetriesRef.current = 0;
  }, [playing]);

  // Report where the listener left if the tab is hidden or the page closes.
  const last = useRef<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (item && started) last.current = { id: item.trackId, at: time };
  }, [item, started, time]);
  useEffect(() => {
    const flush = () => last.current && report(last.current.id, last.current.at, false);
    const onVis = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      flush();
    };
  }, [report]);

  // A dead media link: retry up to MAX_MEDIA_RETRIES times before showing error state.
  useEffect(() => {
    if (!p.error || p.key !== key) return;
    engine.stop();
    startedFor.current = null;
    if (errorRetriesRef.current >= MAX_MEDIA_RETRIES) {
      setPhase("error");
      toast(t.common.error, "err");
      return;
    }
    errorRetriesRef.current += 1;
    toast(t.common.retry, "err");
    void load();
  }, [p.error]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!nope) return;
    setShaking(true);
    const id = setTimeout(() => setShaking(false), 450);
    return () => clearTimeout(id);
  }, [nope]);

  const toggle = useCallback(() => {
    if (!item) return;
    if (!started) start(item);
    else engine.toggle();
  }, [item, started, start]);

  const unlocked = voted || qualified;
  const unlockedRef = useRef(false);
  unlockedRef.current = unlocked;
  const timeRef = useRef(0);
  timeRef.current = time;
  const startedRef = useRef(false);
  startedRef.current = started;
  const endedRef = useRef(false);
  endedRef.current = ended;

  const vote = useCallback(async () => {
    if (!item || voted || votingRef.current) return;
    votingRef.current = true;
    try {
      if (!unlockedRef.current) {
        if (startedRef.current && (timeRef.current >= UNLOCK_S || endedRef.current)) {
          try {
            await api.listenQualify(item.trackId);
            setQualified(true);
          } catch (qe) {
            if ((qe as ApiError).status === 409) {
              setNope((n) => n + 1);
              buzz(20);
              toast(t.fan.wait10s, "info");
            } else {
              toast(t.common.error, "err");
            }
            return;
          }
        } else {
          setNope((n) => n + 1);
          buzz(20);
          toast(t.fan.wait10s, "info");
          return;
        }
      }
      const r = await api.vote(item.trackId);
      markHeard(item.trackId);
      setReveal(r);
      setBurst((b) => b + 1);
      actions.fanLoved();
      buzz([12, 40, 18]);
      toast(t.fan.savedFav);
    } catch (e) {
      if ((e as ApiError).status === 409) {
        setNope((n) => n + 1);
        buzz(20);
        toast(t.fan.wait10s, "info");
      } else {
        toast(t.common.error, "err");
      }
    } finally {
      votingRef.current = false;
    }
  }, [item, voted, t, markHeard]);

  const next = useCallback(async () => {
    if (!item || loadingRef.current) return;
    loadingRef.current = true;
    try {
      if (startedFor.current !== item.trackId) {
        await api.listenStart(item.trackId).catch(() => {});
        void api.listenProgress(item.trackId, 0, false).catch(() => {});
      } else if (started && !ended) {
        report(item.trackId, time, false);
      }
      last.current = null;
      startedFor.current = null;
      reported.current = null;
      qualifyRunRef.current += 1;
      setQualified(false);
      setReveal(null);
      engine.stop();
      const nx = await load();
      if (nx) start(nx);
    } finally {
      loadingRef.current = false;
    }
  }, [item, started, ended, time, report, load, start]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea, button, a, [role=dialog]")) return;
      if (e.key === " ") {
        e.preventDefault();
        toggle();
      } else if (e.key === "ArrowRight") void next();
      else if (e.key === "Enter") void vote();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle, next, vote]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  const quote = (x: string) => (lang === "ro" ? `„${x}”` : `“${x}”`);
  const R = 42.25;
  const C = 2 * Math.PI * R;
  const ringP = unlocked ? 1 : Math.min(1, time / UNLOCK_S);
  const displayTime = ended ? hookLen : Math.min(hookLen, time);
  const remainingS = ended ? 0 : Math.max(0, Math.ceil(hookLen - displayTime - 0.05));

  return (
    <div className="stage-wrap">
      <div
        className="stage"
        onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
        onTouchEnd={(e) => {
          const st = touch.current;
          touch.current = null;
          if (!st) return;
          const dx = e.changedTouches[0].clientX - st.x;
          const dy = e.changedTouches[0].clientY - st.y;
          if (dy < -70 && Math.abs(dx) < 60 && started) void next();
        }}
      >
        <div className="stage-glow" aria-hidden />
        <div className="stage-top">
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {ticket && (
              <span className="chip chip-green" title={t.fan.ticketHolder}>
                <Ticket strokeWidth={2.4} />
              </span>
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {phase === "track" && <span className="subhead num">{`${remaining} ${t.fan.left}`}</span>}
            <button
              className={`chip chip-btn${fan.taste.length ? " chip-on" : ""}`}
              onClick={() => {
                tasteAtOpen.current = fan.taste.join(",");
                setGenresOpen(true);
              }}
              aria-label={t.fan.taste}
              title={t.fan.taste}
            >
              <SlidersHorizontal strokeWidth={2.4} />
              <span className="chip-txt">{fan.taste.length ? fan.taste.map((g) => L.genre(g as never, lang)).join(", ") : t.fan.tasteShort}</span>
              {fan.taste.length > 0 && <span className="chip-n num">{fan.taste.length}</span>}
            </button>
            <RoleButton />
          </div>
        </div>

        {phase === "exhausted" || phase === "error" ? (
          <div className="done-card">
            <div className="empty-icon">
              <Check strokeWidth={2.6} />
            </div>
            <p className="title-2">{phase === "error" ? t.common.error : t.fan.allDone}</p>
            <p className="subhead">{phase === "error" ? t.common.offline : t.fan.allDoneSub}</p>
            {phase === "error" ? (
              <button
                className="btn btn-primary"
                style={{ marginTop: 10 }}
                onClick={() => {
                  errorRetriesRef.current = 0;
                  void load();
                }}
              >
                {t.common.retry}
              </button>
            ) : (
              <Link href="/shortlist" className="btn btn-primary" style={{ marginTop: 10 }}>
                {t.fan.seeLineup}
              </Link>
            )}
          </div>
        ) : (
          <>
            <div className="stage-art">
              <SphereViz playing={playing} tone={voted ? "green" : "pink"} />
              {!started && item && (
                <button className="big-play" onClick={toggle} aria-label={t.common.play}>
                  <span className="disc">
                    <PlayGlyph />
                  </span>
                  <span className="lbl">{t.fan.tapToPlay}</span>
                </button>
              )}
            </div>

            <div className="stage-meta">
              {item &&
                (reveal ? (
                  <div className="text revealed" key={`r-${item.trackId}`}>
                    <div className="eyebrow" style={{ color: "var(--pink)", marginBottom: 4 }}>
                      {t.fan.youVoted}
                    </div>
                    <div className="stage-title ellipsis">{reveal.trackTitle}</div>
                    {reveal.artistId ? (
                      <Link href={`/a/${reveal.artistId}`} className="stage-sub artist ellipsis artist-link">
                        {reveal.artistName}
                        <ChevronRight strokeWidth={2.6} />
                      </Link>
                    ) : (
                      <div className="stage-sub artist ellipsis">{reveal.artistName}</div>
                    )}
                    <div className="reveal-actions">
                      <span className="chip chip-pink">
                        <Heart strokeWidth={2.6} fill="currentColor" />
                        {t.fan.savedFav}
                      </span>
                      {reveal.artistId && <FollowButton artistId={reveal.artistId} compact />}
                      <AddToPlaylist item={{ trackId: reveal.trackId }} align="left" up />
                    </div>
                  </div>
                ) : (
                  <div className="text" key={`b-${item.trackId}`} style={{ animation: "pageIn .5s var(--ease) both" }}>
                    <div className="stage-title">{quote(item.lifeMomentCaption)}</div>
                    <div
                      className="stage-sub ellipsis"
                      style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
                    >
                      <span>{[L.genre(item.genre, lang), ...item.moods.slice(0, 2).map((m) => L.mood(m, lang))].join(" · ")}</span>
                      <AiPill />
                    </div>
                  </div>
                ))}
            </div>

            <div className="scrub" aria-hidden>
              <div className="scrub-track">
                <i style={{ transform: `scaleX(${ended ? 1 : Math.min(1, displayTime / hookLen)})` }} />
              </div>
              <div className="scrub-times num">
                <span>{fmt(displayTime)}</span>
                <span>-{fmt(remainingS)}</span>
              </div>
            </div>

            <div className="controls">
              <button className="ctl glass glass-thick" onClick={toggle} disabled={!item} aria-label={playing ? t.common.pause : t.common.play}>
                {playing || (started && p.loading) ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 2 }} />}
              </button>

              <button
                className={`heart ${voted ? "voted" : unlocked ? "ready" : ""} ${shaking ? "nope" : ""}`}
                onClick={() => void vote()}
                disabled={!item}
                aria-label={t.fan.vote}
                aria-disabled={!unlocked}
              >
                <span className="hbg" />
                <svg className="hring" viewBox="0 0 92 92" width="100%" height="100%" aria-hidden>
                  <circle cx="46" cy="46" r={R} stroke="rgba(255,255,255,.1)" />
                  <circle
                    cx="46"
                    cy="46"
                    r={R}
                    stroke="var(--pink)"
                    strokeDasharray={C}
                    strokeDashoffset={C * (1 - ringP)}
                    style={{ opacity: started || voted ? 1 : 0 }}
                  />
                </svg>
                <HeartGlyph className="glyph" filled={voted} />
                {burst > 0 && voted && <span className="burst" key={burst} />}
              </button>

              <button className={`ctl glass glass-thick ${voted ? "next-ready" : ""}`} onClick={() => void next()} disabled={!item} aria-label={t.common.next}>
                <NextGlyph />
              </button>
            </div>
          </>
        )}
      </div>
      <Sheet
        open={genresOpen}
        onClose={() => {
          setGenresOpen(false);
          const changed = fan.taste.join(",") !== tasteAtOpen.current;
          if (changed && item && !started && !voted) void load();
        }}
        title={t.fan.taste}
      >
        <p className="subhead" style={{ marginBottom: 14 }}>{t.fan.tasteWhy}</p>
        <GenrePicker />
      </Sheet>
    </div>
  );
}
