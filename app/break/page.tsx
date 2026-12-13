"use client";
// Fan Mobile Stage Experience: supports both single-song voting and full-break playlist ballots
// (pick up to picksMax across 2..12 songs), 10s previews, live Break Playlist queue with
// 'Urmează piesa ta' highlight, 3 crowd reaction buttons, largest-remainder % rounding, and live stage dots.
import { Check, Crown, Flame, Heart, Music2, Ticket, Wind } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { SphereViz } from "@/components/SphereViz";
import { AiPill, Empty, Segmented, toast } from "@/components/ui";
import { api, ApiError, ensureVoter } from "@/lib/api";
import { count, L } from "@/lib/labels";
import { buzz, engine, usePlayer } from "@/lib/player";
import { useCountdown, useStagePoll } from "@/lib/stage";
import { actions, useAppState, useCopy } from "@/lib/store";
import { hasTicketParam, useTicketFromUrl } from "@/lib/ticket";
import { coverSeed } from "@/lib/util";
import { BREAK_STAGE_NAMES, type BreakReactionKind, type BreakStageName } from "@/shared/taxonomy";

/** Largest-remainder rounding so displayed integer percentages always sum to 100% (or 0% when empty). */
function roundPercentages(options: { id: string; votes: number }[]): Map<string, number> {
  const total = options.reduce((sum, o) => sum + o.votes, 0);
  const out = new Map<string, number>();
  if (total <= 0) {
    for (const o of options) out.set(o.id, 0);
    return out;
  }
  const rows = options.map((o) => {
    const exact = (o.votes / total) * 100;
    const floor = Math.floor(exact);
    return { id: o.id, floor, rem: exact - floor, votes: o.votes };
  });
  let leftover = 100 - rows.reduce((s, r) => s + r.floor, 0);
  const byRem = [...rows].sort((a, b) => b.rem - a.rem || b.votes - a.votes);
  for (let i = 0; i < byRem.length && leftover > 0; i += 1) {
    byRem[i]!.floor += 1;
    leftover -= 1;
  }
  for (const r of rows) out.set(r.id, r.floor);
  return out;
}

function formatMs(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function localizeVibe(vibe: string, lang: "ro" | "en") {
  return lang === "en" ? vibe.replace(/\bEnergie\s+(\d\s*\/\s*5)/gi, "Energy $1") : vibe;
}

export default function BreakPage() {
  return (
    <Suspense>
      <Break />
    </Suspense>
  );
}

function Break() {
  const t = useCopy();
  const s = useAppState();
  const ro = s.lang === "ro";
  const router = useRouter();
  const params = useSearchParams();
  const fromUrl = params.get("stage");
  const stage: BreakStageName = (BREAK_STAGE_NAMES as readonly string[]).includes(fromUrl ?? "")
    ? (fromUrl as BreakStageName)
    : s.fan.stage;

  const { data, setData, refresh } = useStagePoll(stage);
  const ticketLink = hasTicketParam(params);
  useEffect(() => {
    if (!ticketLink) void ensureVoter().then(() => refresh());
  }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useTicketFromUrl(() => void refresh());

  const p = usePlayer();
  const poll = data?.poll ?? null;
  const last = data?.lastClosedPoll ?? null;
  const viewer = data?.viewer;
  const cd = useCountdown(poll);

  // Live active dot across all 3 stages (using public /api/break-polls/active so fans never trigger 401)
  const [liveStages, setLiveStages] = useState<Record<BreakStageName, boolean>>({
    "Scena Principala": false,
    "Scena Apus": false,
    "Scena Noapte": false,
  });

  useEffect(() => {
    let cancelled = false;
    const probe = async () => {
      const entries = await Promise.all(
        BREAK_STAGE_NAMES.map(async (st) => {
          try {
            const res = await api.activePoll(st);
            return [st, Boolean(res.poll)] as const;
          } catch {
            return [st, false] as const;
          }
        }),
      );
      if (cancelled) return;
      const next: Record<BreakStageName, boolean> = {
        "Scena Principala": false,
        "Scena Apus": false,
        "Scena Noapte": false,
      };
      for (const [st, live] of entries) next[st] = live;
      setLiveStages(next);
    };
    void probe();
    const id = setInterval(() => void probe(), 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    if (!data) return;
    setLiveStages((cur) => (cur[stage] === Boolean(poll) ? cur : { ...cur, [stage]: Boolean(poll) }));
  }, [data, stage, poll]);

  const [sending, setSending] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reactCooldownUntil, setReactCooldownUntil] = useState<number>(0);
  const [reactTick, setReactTick] = useState(0);
  const [sendingReact, setSendingReact] = useState<BreakReactionKind | null>(null);
  const buzzedNextTrackRef = useRef<string | null>(null);

  // Reset multi-select picks whenever the active poll changes
  useEffect(() => {
    setSelectedIds([]);
  }, [poll?.id]);

  // Tick reaction cooldown cleanly
  useEffect(() => {
    if (reactCooldownUntil <= Date.now()) return;
    const id = setInterval(() => setReactTick((x) => x + 1), 500);
    return () => clearInterval(id);
  }, [reactCooldownUntil]);

  const shown = poll ?? last;
  const isCancelledLast = !poll && last?.status === "cancelled";
  const isZeroVoteLast = !poll && last !== null && last.totalVotes === 0;
  const isPlaylistMode = (poll?.mode ?? "single") === "playlist";
  const picksMax = Math.max(1, Math.min(6, poll?.picksMax ?? 3));

  const votedIds = useMemo(() => {
    const ids = new Set<string>();
    if (viewer?.votedOptionId) ids.add(viewer.votedOptionId);
    for (const id of viewer?.votedOptionIds ?? []) ids.add(id);
    return ids;
  }, [viewer?.votedOptionId, viewer?.votedOptionIds]);

  const votedTrackIds = useMemo(() => {
    const ids = new Set<string>();
    for (const o of shown?.options ?? []) {
      if (votedIds.has(o.id)) ids.add(o.trackId);
    }
    return ids;
  }, [shown?.options, votedIds]);

  const showBars = Boolean(poll ? viewer?.hasVoted : last && !isCancelledLast && last.totalVotes > 0);
  const winnerId = !poll && last && last.status === "closed" && last.totalVotes > 0 ? last.winnerTrackId ?? null : null;

  const options = useMemo(
    () => [...(shown?.options ?? [])].sort((a, b) => a.slotOrder - b.slotOrder),
    [shown],
  );
  const pctMap = useMemo(() => roundPercentages(options), [options]);

  // Break playlist queue (shown after voting or during active playlist break)
  const queueItems = useMemo(() => {
    if (!shown) return [];
    if (shown.queue && shown.queue.length > 0) return shown.queue;
    if (!showBars) return [];
    return [...shown.options]
      .sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder)
      .map((o, idx) => ({
        id: o.id,
        trackId: o.trackId,
        title: o.title,
        artistName: o.artistName,
        position: idx,
        votes: o.votes,
        status: "queued" as const,
        source: "vote" as const,
      }));
  }, [shown, showBars]);

  const nowPlaying = shown?.nowPlaying ?? queueItems.find((q) => q.status === "playing") ?? null;
  const upNextList = queueItems.filter((q) => q.status === "queued" && q.trackId !== nowPlaying?.trackId);
  const nextUpTrack = upNextList[0] ?? null;
  const myPickIsNext = Boolean(nextUpTrack && votedTrackIds.has(nextUpTrack.trackId));

  // Subtle haptic buzz when the fan's pick becomes the very next song up!
  useEffect(() => {
    if (myPickIsNext && nextUpTrack && buzzedNextTrackRef.current !== nextUpTrack.trackId) {
      buzzedNextTrackRef.current = nextUpTrack.trackId;
      buzz([14, 35, 14]);
    }
  }, [myPickIsNext, nextUpTrack]);

  const pickStage = (st: BreakStageName) => {
    actions.setStage(st);
    engine.stop();
    router.replace(`/break?stage=${encodeURIComponent(st)}`, { scroll: false });
  };

  const togglePick = (optionId: string) => {
    if (!poll || !viewer?.hasTicket || viewer.hasVoted) return;
    setSelectedIds((cur) => {
      if (cur.includes(optionId)) return cur.filter((id) => id !== optionId);
      if (cur.length >= picksMax) {
        toast(ro ? `Poți alege maxim ${picksMax} piese.` : `You can pick up to ${picksMax} songs.`, "err");
        return cur;
      }
      return [...cur, optionId];
    });
  };

  const voteSingle = async (optionId: string) => {
    if (!poll) return;
    setSending(optionId);
    try {
      const r = await api.breakVote(poll.id, optionId);
      setData((cur) =>
        cur
          ? {
              ...cur,
              poll: r.poll,
              viewer: { ...cur.viewer, hasVoted: true, votedOptionId: optionId, votedOptionIds: [optionId] },
            }
          : cur,
      );
      buzz([12, 40, 18]);
      toast(t.fan.voted);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "ticket_required") toast(t.fan.needTicket, "err");
      else if (err.status === 409) await refresh();
      else toast(t.common.error, "err");
    } finally {
      setSending(null);
    }
  };

  const submitBallot = async () => {
    if (!poll || selectedIds.length === 0) return;
    setSending("ballot");
    try {
      const r = await api.castBallot(poll.id, selectedIds);
      setData((cur) =>
        cur
          ? {
              ...cur,
              poll: r.poll,
              viewer: {
                ...cur.viewer,
                hasVoted: true,
                votedOptionId: selectedIds[0] ?? null,
                votedOptionIds: [...selectedIds],
              },
            }
          : cur,
      );
      buzz([12, 40, 18]);
      toast(t.fan.voted);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "ticket_required") toast(t.fan.needTicket, "err");
      else if (err.status === 409) await refresh();
      else toast(err.message || t.common.error, "err");
    } finally {
      setSending(null);
    }
  };

  const sendReaction = async (kind: BreakReactionKind) => {
    const targetId = poll?.id;
    if (!targetId || !viewer?.hasTicket) return;
    if (Date.now() < reactCooldownUntil) return;
    setSendingReact(kind);
    try {
      await api.castReaction(targetId, kind);
      setReactCooldownUntil(Date.now() + 20_000);
      buzz(12);
      toast(
        kind === "more_energy"
          ? ro
            ? "Semnal trimis: Mai tare!"
            : "Sent: More energy!"
          : kind === "calmer"
            ? ro
              ? "Semnal trimis: Mai calm"
              : "Sent: Calmer"
            : ro
              ? "Semnal trimis: Îmi place!"
              : "Sent: Love it!",
      );
      void refresh();
    } catch (e) {
      const err = e as ApiError;
      if (err.status === 429) {
        setReactCooldownUntil(Date.now() + 20_000);
        toast(ro ? "Poți trimite o reacție la 20 secunde." : "One reaction every 20 seconds.", "err");
      } else if (err.code === "ticket_required") {
        toast(t.fan.needTicket, "err");
      } else {
        toast(err.message || t.common.error, "err");
      }
    } finally {
      setSendingReact(null);
    }
  };

  const timerLabel = poll ? (poll.paused ? formatMs(poll.remainingMs) : cd.label) : "";
  const reactCooldownS = Math.max(0, Math.ceil((reactCooldownUntil - Date.now()) / 1000));
  void reactTick;
  const reactions = poll?.pulse?.reactions ?? { moreEnergy: 0, calmer: 0, love: 0 };

  const showStickySubmit = Boolean(poll && isPlaylistMode && viewer?.hasTicket && !viewer.hasVoted);

  return (
    <div className="page" style={showStickySubmit ? { paddingBottom: 112 } : undefined}>
      <PageHead title={t.nav.break} />

      <Segmented<BreakStageName>
        className="stage-seg"
        value={stage}
        onChange={pickStage}
        label={t.dj.stage}
        options={BREAK_STAGE_NAMES.map((st) => ({
          value: st,
          label: (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              {liveStages[st] && (
                <span
                  className="dot live-dot"
                  style={{ width: 7, height: 7, borderRadius: "50%", background: "var(--green)" }}
                  aria-hidden
                />
              )}
              <span>{L.stage(st, s.lang)}</span>
            </span>
          ),
        }))}
      />

      {!data ? (
        <div className="card skel" style={{ height: 220 }} aria-busy />
      ) : !shown ? (
        <Empty icon={<Crown strokeWidth={2.2} />} title={t.fan.noPoll} sub={t.fan.noPollSub} />
      ) : (
        <>
          <section className={`poll-hero ${poll ? "live" : ""}`}>
            <div className="poll-hero-sphere">
              <SphereViz playing={Boolean(p.key?.startsWith("break:") && p.playing)} tone={poll ? "pink" : "green"} />
            </div>
            <div className="poll-hero-text">
              <div className="chips" style={{ marginBottom: 12 }}>
                {poll ? (
                  <span className="chip chip-pink num">
                    <span className={poll.paused ? "dot" : "dot live-dot"} />
                    {poll.paused
                      ? `${ro ? "În pauză" : "Paused"} · ${timerLabel}`
                      : `${t.fan.closesIn} ${timerLabel}`}
                  </span>
                ) : isCancelledLast ? (
                  <span className="chip">{ro ? "Rundă anulată" : "Round cancelled"}</span>
                ) : (
                  <span className="chip">{t.fan.lastRound}</span>
                )}
                {poll && isPlaylistMode && (
                  <span className="chip">
                    {ro ? `Alege până la ${picksMax}` : `Pick up to ${picksMax}`}
                  </span>
                )}
                <span className="chip num">{count(shown.totalVotes, "votes", s.lang)}</span>
                {shown.aiGeneratedRationale && <AiPill />}
              </div>
              <h2 className="poll-q">{shown.question}</h2>
              <p className="subhead" style={{ marginTop: 8 }}>
                {`${localizeVibe(shown.outgoingVibe, s.lang)} → ${localizeVibe(shown.incomingVibe, s.lang)}`}
              </p>
              {poll && isPlaylistMode && !viewer?.hasVoted && (
                <p className="footnote" style={{ marginTop: 8 }}>
                  {ro
                    ? `Votezi o singură dată pentru toată pauza: alege până la ${picksMax} piese.`
                    : `Vote once for the whole break: pick up to ${picksMax} songs.`}
                </p>
              )}
            </div>
          </section>

          {poll && viewer && !viewer.hasTicket && (
            <div className="card ticket-gate">
              <Ticket strokeWidth={2.2} />
              <span className="headline" style={{ flex: 1 }}>
                {t.fan.needTicket}
              </span>
              <Link href={`/pass?stage=${encodeURIComponent(stage)}`} className="btn btn-primary btn-sm">
                {t.fan.addTicket}
              </Link>
            </div>
          )}

          {viewer?.earlyScoutWon && !isCancelledLast && !isZeroVoteLast && (
            <div className="card ticket-gate scout">
              <Crown strokeWidth={2.2} />
              <div style={{ flex: 1 }}>
                <div className="headline">{t.fan.earlyScout}</div>
                <div className="subhead">{t.fan.earlyScoutSub}</div>
              </div>
            </div>
          )}

          {(isCancelledLast || isZeroVoteLast) && (
            <div className="card" style={{ marginTop: 14, padding: 16 }}>
              <div className="headline">
                {isCancelledLast
                  ? ro
                    ? "Ultima rundă a fost anulată."
                    : "The last round was cancelled."
                  : ro
                    ? "Ultima rundă s-a închis fără voturi."
                    : "The last round closed with no votes."}
              </div>
              <p className="subhead" style={{ marginTop: 4 }}>
                {t.fan.noPollSub}
              </p>
            </div>
          )}

          {/* Post-vote (or active closed-break queue) live Break Playlist + Crowd Reactions */}
          {((poll && viewer?.hasVoted) ||
            (!poll && last && last.status === "closed" && (last.nowPlaying || (last.queue && last.queue.length > 0)))) && (
            <section style={{ display: "grid", gap: 14, marginTop: 16 }}>
              {/* Your pick is up next highlight */}
              {myPickIsNext && nextUpTrack && (
                <div
                  className="card"
                  style={{
                    padding: "12px 16px",
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    background: "rgba(116, 249, 77, 0.14)",
                    boxShadow: "inset 0 0 0 1.5px var(--green)",
                  }}
                >
                  <Music2 size={18} color="var(--green)" />
                  <div style={{ minWidth: 0 }}>
                    <div className="headline" style={{ color: "var(--green)" }}>
                      {ro ? "Urmează piesa ta!" : "Your pick is up next!"}
                    </div>
                    <div className="footnote ellipsis">
                      {`${nextUpTrack.title} · ${nextUpTrack.artistName}`}
                    </div>
                  </div>
                </div>
              )}

              {/* Live Break Playlist Card */}
              {(nowPlaying || upNextList.length > 0) && (
                <div className="card" style={{ padding: 16, display: "grid", gap: 12 }}>
                  <div className="eyebrow">{ro ? "Playlist-ul pauzei" : "Break playlist"}</div>
                  {nowPlaying && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        padding: "10px 12px",
                        borderRadius: 12,
                        background: "rgba(116, 249, 77, 0.1)",
                        boxShadow: "inset 0 0 0 1px rgba(116, 249, 77, 0.4)",
                      }}
                    >
                      <Cover seed={coverSeed(nowPlaying.trackId)} size={44} radius={8} />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="footnote" style={{ color: "var(--green)", fontWeight: 700 }}>
                          {ro ? "Acum cântă" : "Now playing"}
                        </div>
                        <div className="headline ellipsis">{nowPlaying.title}</div>
                        <div className="footnote ellipsis">{nowPlaying.artistName}</div>
                      </div>
                    </div>
                  )}

                  {upNextList.length > 0 && (
                    <div style={{ display: "grid", gap: 6 }}>
                      <div className="footnote" style={{ fontWeight: 600 }}>
                        {ro ? "Urmează" : "Up next"}
                      </div>
                      {upNextList.slice(0, 6).map((item, idx) => {
                        const mine = votedTrackIds.has(item.trackId);
                        return (
                          <div
                            key={item.id}
                            style={{
                              display: "flex",
                              alignItems: "center",
                              gap: 10,
                              padding: "8px 10px",
                              borderRadius: 10,
                              background: mine ? "rgba(255, 79, 203, 0.12)" : "rgba(255, 255, 255, 0.04)",
                              boxShadow: mine ? "inset 0 0 0 1px rgba(255, 79, 203, 0.45)" : "inset 0 0 0 0.5px var(--edge)",
                            }}
                          >
                            <span className="num footnote" style={{ minWidth: 18 }}>
                              {idx + 1}.
                            </span>
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="headline ellipsis" style={{ fontSize: 14 }}>
                                {item.title}
                              </div>
                              <div className="footnote ellipsis">{item.artistName}</div>
                            </div>
                            {mine && (
                              <span className="chip chip-pink" style={{ height: 22 }}>
                                {ro ? "Alegerea ta" : "Your pick"}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* 3 Big Crowd Reaction Buttons */}
              {poll && viewer?.hasTicket && (
                <div className="card" style={{ padding: 14, display: "grid", gap: 10 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span className="eyebrow">{ro ? "Cum simți atmosfera?" : "How’s the vibe?"}</span>
                    {reactCooldownS > 0 && (
                      <span className="footnote num">
                        {ro ? `Din nou în ${reactCooldownS} s` : `Again in ${reactCooldownS} s`}
                      </span>
                    )}
                  </div>
                  <div
                    className="break-reactions"
                    style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}
                  >
                    <button
                      type="button"
                      className="btn btn-gray"
                      style={{ minHeight: 52, flexDirection: "column", gap: 4, padding: "8px 6px" }}
                      disabled={sendingReact !== null || reactCooldownS > 0}
                      onClick={() => void sendReaction("more_energy")}
                    >
                      <Flame size={18} color="var(--pink)" />
                      <span style={{ fontSize: 13 }}>{ro ? "Mai tare" : "More energy"}</span>
                      {reactions.moreEnergy > 0 && <small className="footnote num">{reactions.moreEnergy}</small>}
                    </button>
                    <button
                      type="button"
                      className="btn btn-gray"
                      style={{ minHeight: 52, flexDirection: "column", gap: 4, padding: "8px 6px" }}
                      disabled={sendingReact !== null || reactCooldownS > 0}
                      onClick={() => void sendReaction("calmer")}
                    >
                      <Wind size={18} color="#4dc3ff" />
                      <span style={{ fontSize: 13 }}>{ro ? "Mai calm" : "Calmer"}</span>
                      {reactions.calmer > 0 && <small className="footnote num">{reactions.calmer}</small>}
                    </button>
                    <button
                      type="button"
                      className="btn btn-gray"
                      style={{ minHeight: 52, flexDirection: "column", gap: 4, padding: "8px 6px" }}
                      disabled={sendingReact !== null || reactCooldownS > 0}
                      onClick={() => void sendReaction("love")}
                    >
                      <Heart size={18} color="var(--green)" />
                      <span style={{ fontSize: 13 }}>{ro ? "Îmi place" : "Love it"}</span>
                      {reactions.love > 0 && <small className="footnote num">{reactions.love}</small>}
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Track Options List */}
          <div className="options">
            {options.map((o) => {
              const key = `break:${o.id}`;
              const on = p.key === key && p.playing;
              const mine = votedIds.has(o.id);
              const picked = selectedIds.includes(o.id);
              const won = winnerId === o.trackId;
              const pct = pctMap.get(o.id) ?? 0;
              const coverUrl = (o as { coverUrl?: string | null }).coverUrl ?? null;
              const previewEnd =
                o.hookEndS > o.hookStartS ? Math.min(o.hookEndS, o.hookStartS + 10) : o.hookStartS + 10;

              const canSelectCard = Boolean(poll && isPlaylistMode && !viewer?.hasVoted && viewer?.hasTicket);

              return (
                <div
                  key={o.id}
                  className={`option card ${isPlaylistMode && !showBars ? "break-pick" : ""} ${mine || picked ? "mine" : ""} ${won ? "won" : ""}`}
                  role={canSelectCard ? "button" : undefined}
                  tabIndex={canSelectCard ? 0 : undefined}
                  aria-pressed={canSelectCard ? picked : undefined}
                  onClick={canSelectCard ? () => togglePick(o.id) : undefined}
                  onKeyDown={
                    canSelectCard
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            togglePick(o.id);
                          }
                        }
                      : undefined
                  }
                  style={canSelectCard ? { cursor: "pointer" } : undefined}
                >
                  {showBars && pct > 0 && (
                    <i className="option-bar" style={{ transform: `scaleX(${pct / 100})` }} aria-hidden />
                  )}
                  <Cover seed={coverSeed(o.trackId)} src={coverUrl} size={56} radius={10} />
                  <div className="option-text">
                    <div className="headline ellipsis">
                      {o.title}
                      {won && (
                        <Crown
                          size={15}
                          strokeWidth={2.4}
                          color="var(--gold)"
                          style={{ display: "inline", marginLeft: 6, verticalAlign: -2 }}
                        />
                      )}
                    </div>
                    <div className="row-sub ellipsis">{`${o.artistName} · ${L.genre(o.genre, s.lang)}`}</div>
                    <div className="chips" style={{ marginTop: 6 }}>
                      {o.isWildcard && (
                        <span className="chip chip-dashed" style={{ height: 20 }}>
                          {t.label.wildcard}
                        </span>
                      )}
                      {mine && (
                        <span className="chip chip-pink" style={{ height: 20 }}>
                          {ro ? "Votul tău" : "Your vote"}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="option-side" onClick={(e) => e.stopPropagation()}>
                    {o.previewUrl && (
                      <button
                        type="button"
                        className="play-circle sm ghost"
                        aria-label={
                          on
                            ? `${t.common.pause} ${o.title}`
                            : ro
                              ? `Ascultă 10 s · ${o.title}`
                              : `Preview 10 s · ${o.title}`
                        }
                        onClick={() =>
                          p.key === key
                            ? engine.toggle()
                            : engine.play(
                                key,
                                { url: o.previewUrl!, startS: o.hookStartS, endS: previewEnd },
                                { title: o.title, subtitle: o.artistName, cover: coverSeed(o.trackId), coverUrl },
                              )
                        }
                      >
                        {on ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                      </button>
                    )}

                    {showBars ? (
                      <b className="option-pct num">{`${pct}%`}</b>
                    ) : poll && isPlaylistMode ? (
                      <button
                        type="button"
                        className={`btn btn-sm ${picked ? "btn-pink" : "btn-gray"}`}
                        disabled={!viewer?.hasTicket || sending !== null}
                        aria-pressed={picked}
                        onClick={() => togglePick(o.id)}
                      >
                        <Check size={15} strokeWidth={2.8} />
                        <span>{picked ? (ro ? "Ales" : "Picked") : ro ? "Alege" : "Pick"}</span>
                      </button>
                    ) : poll ? (
                      <button
                        type="button"
                        className="btn btn-pink btn-sm"
                        disabled={!viewer?.hasTicket || sending !== null}
                        onClick={() => void voteSingle(o.id)}
                      >
                        {sending === o.id ? (
                          <span className="spin" />
                        ) : (
                          <>
                            <Check size={15} strokeWidth={2.8} />
                            <span>{t.fan.vote}</span>
                          </>
                        )}
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Sticky bottom submit bar for Playlist Ballot mode */}
          {showStickySubmit && (
            <div
              className="glass glass-thick"
              style={{
                position: "fixed",
                left: "50%",
                transform: "translateX(-50%)",
                bottom: "calc(82px + var(--safe-b))",
                zIndex: 35,
                width: "min(520px, calc(100vw - 24px))",
                padding: "10px 14px",
                borderRadius: 18,
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div className="headline num" style={{ fontSize: 14 }}>
                  {ro
                    ? `${selectedIds.length} din ${picksMax} alese`
                    : `${selectedIds.length} of ${picksMax} picked`}
                </div>
                <div className="footnote ellipsis">
                  {selectedIds.length === 0
                    ? ro
                      ? "Atinge piesele favorite pentru pauză"
                      : "Tap your favorite break songs"
                    : ro
                      ? "O singură trimitere pentru toată pauza"
                      : "One vote for the entire break"}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-pink"
                disabled={selectedIds.length === 0 || sending !== null}
                onClick={() => void submitBallot()}
              >
                {sending === "ballot" ? (
                  <span className="spin" />
                ) : (
                  <span>{`${t.common.send} (${selectedIds.length}/${picksMax})`}</span>
                )}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
