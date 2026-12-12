"use client";
// Blind 15 s listening on the real backend: no title, artist or counts before the vote.
// The heart unlocks when the whole 15 s hook has played (the server separately confirms 10 s: anti-cheat).
// A like saves the full song to the fan's Favorites playlist.
import { Check, ChevronRight, Heart, Lock, SlidersHorizontal, Ticket } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { HeartGlyph, NextGlyph, PauseGlyph, PlayGlyph } from "@/components/Icons";
import { RoleButton } from "@/components/Shell";
import { AddToPlaylist } from "@/components/AddToPlaylist";
import { GenrePicker } from "@/components/GenrePicker";
import { SphereViz } from "@/components/SphereViz";
import { AiPill, Sheet, toast } from "@/components/ui";
import { api, ApiError, ensureVoter } from "@/lib/api";
import { L } from "@/lib/labels";
import { buzz, engine, fmt, usePlayer, usePlayTime } from "@/lib/player";
import { actions, useAppState, useCopy } from "@/lib/store";
import type { FeedItem, VoteResponse } from "@/shared/contracts";

const UNLOCK_S = 10;
type Phase = "loading" | "track" | "exhausted" | "error";

export default function VotePage() {
  const t = useCopy();
  const { lang } = useAppState();
  const [phase, setPhase] = useState<Phase>("loading");
  const [item, setItem] = useState<FeedItem | null>(null);
  const [remaining, setRemaining] = useState(0);
  const [ticket, setTicket] = useState(false);
  const [qualified, setQualified] = useState(false);
  const [reveal, setReveal] = useState<(VoteResponse & { artistId: string | null }) | null>(null);
  const [genresOpen, setGenresOpen] = useState(false);
  const { fan } = useAppState();
  const taste = useRef(fan.taste);
  taste.current = fan.taste;
  const [nope, setNope] = useState(0);
  const [shaking, setShaking] = useState(false);
  const [burst, setBurst] = useState(0);
  const startedFor = useRef<string | null>(null);
  const reported = useRef<string | null>(null);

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
  useEffect(() => {
    if (!item || qualified || voted || !started || (time < UNLOCK_S && !ended)) return;
    let alive = true;
    let tries = 0;
    const attempt = () => {
      api
        .listenQualify(item.trackId)
        .then(() => alive && setQualified(true))
        .catch((e: ApiError) => {
          if (alive && e.status === 409 && tries++ < 8) setTimeout(attempt, 600);
        });
    };
    attempt();
    return () => {
      alive = false;
    };
  }, [item, qualified, voted, started, time >= UNLOCK_S || ended]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (ended && item) {
      report(item.trackId, hookLen, true);
      actions.fanHeard();
    }
  }, [ended]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // A dead media link (e.g. the page sat open for over an hour): fetch a fresh item and say so.
  useEffect(() => {
    if (!p.error || p.key !== key) return;
    engine.stop();
    startedFor.current = null;
    toast(t.common.retry);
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

  const unlockedRef = useRef(false);
  const vote = useCallback(async () => {
    if (!item || voted) return;
    if (!unlockedRef.current) {
      setNope((n) => n + 1);
      buzz(20);
      return;
    }
    try {
      const r = await api.vote(item.trackId);
      setReveal(r);
      setBurst((b) => b + 1);
      actions.fanLoved();
      buzz([12, 40, 18]);
      toast(t.fan.savedFav);
    } catch (e) {
      if ((e as ApiError).status === 409) setNope((n) => n + 1);
    }
  }, [item, voted, t]);

  const next = useCallback(async () => {
    if (!item) return;
    if (startedFor.current !== item.trackId) {
      // Skipped without playing: record a 0 s listen so the feed moves on (and retention sees the skip).
      await api.listenStart(item.trackId).catch(() => {});
      void api.listenProgress(item.trackId, 0, false).catch(() => {});
    } else if (started && !ended) report(item.trackId, time, false);
    last.current = null;
    startedFor.current = null;
    reported.current = null;
    setQualified(false);
    setReveal(null);
    engine.stop();
    const nx = await load();
    if (nx) start(nx);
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
  const listened = ended || (started && time >= hookLen - 0.25);
  const unlocked = voted || (qualified && listened);
  const ringP = unlocked ? 1 : Math.min(1, time / hookLen);
  unlockedRef.current = unlocked;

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
            <span className="chip">
              <Lock strokeWidth={2.6} />
              {t.label.blind}
            </span>
            {ticket && (
              <span className="chip chip-green" title={t.fan.ticketHolder}>
                <Ticket strokeWidth={2.4} />
              </span>
            )}
            {item && !voted && <AiPill />}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            {phase === "track" && <span className="subhead num">{`${remaining} ${t.fan.left}`}</span>}
            <button
              className={`chip chip-btn${fan.taste.length ? " chip-on" : ""}`}
              onClick={() => setGenresOpen(true)}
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
              <button className="btn btn-primary" style={{ marginTop: 10 }} onClick={() => void load()}>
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
                      <AddToPlaylist item={{ trackId: reveal.trackId }} align="left" up />
                    </div>
                  </div>
                ) : (
                  <div className="text" key={`b-${item.trackId}`} style={{ animation: "pageIn .5s var(--ease) both" }}>
                    <div className="stage-title">{quote(item.lifeMomentCaption)}</div>
                    <div className="stage-sub ellipsis">{[L.genre(item.genre, lang), ...item.moods.slice(0, 2).map((m) => L.mood(m, lang))].join(" · ")}</div>
                  </div>
                ))}
            </div>

            <div className="scrub" aria-hidden>
              <div className="scrub-track">
                <i style={{ transform: `scaleX(${Math.min(1, time / hookLen)})` }} />
              </div>
              <div className="scrub-times num">
                <span>{fmt(time)}</span>
                <span>-{fmt(Math.ceil(hookLen - time - 0.05))}</span>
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
                aria-label="Vot"
                aria-disabled={!unlocked}
              >
                <span className="hbg" />
                <svg className="hring" viewBox="0 0 92 92" aria-hidden>
                  <circle cx="46" cy="46" r={R} stroke="rgba(255,255,255,.1)" />
                  <circle
                    cx="46"
                    cy="46"
                    r={R}
                    stroke="var(--pink)"
                    strokeDasharray={C}
                    strokeDashoffset={C * (1 - ringP)}
                    style={{ transition: "stroke-dashoffset .25s linear", opacity: started || voted ? 1 : 0 }}
                  />
                </svg>
                <HeartGlyph className="glyph" filled={voted} />
                {burst > 0 && voted && <span className="burst" key={burst} />}
                {started && !unlocked && !listened && <span className="heart-count num">{Math.max(1, Math.ceil(hookLen - time))}</span>}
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
          // A track not started yet is swapped for one that follows the new choice.
          if (item && !started && !voted) void load();
        }}
        title={t.fan.taste}
      >
        <p className="subhead" style={{ marginBottom: 14 }}>{t.fan.tasteWhy}</p>
        <GenrePicker />
      </Sheet>
    </div>
  );
}
