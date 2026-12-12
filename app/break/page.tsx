"use client";
// Festival Break Takeover, fan side: during a stage break, ticket holders pick the next track on the PA.
// Live through SSE (/api/break-polls/stream); voting is ticket-only (server + SQL trigger).
import { Check, Crown, Ticket } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { SphereViz } from "@/components/SphereViz";
import { AiPill, Empty, Segmented, toast } from "@/components/ui";
import { api, ApiError, ensureVoter } from "@/lib/api";
import { count, L } from "@/lib/labels";
import { buzz, engine, usePlayer } from "@/lib/player";
import { actions, useAppState, useCopy } from "@/lib/store";
import { useCountdown, useStagePoll } from "@/lib/stage";
import { hasTicketParam, useTicketFromUrl } from "@/lib/ticket";
import { coverSeed } from "@/lib/util";
import { BREAK_STAGE_NAMES, type BreakStageName } from "@/shared/taxonomy";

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
  const router = useRouter();
  const params = useSearchParams();
  const fromUrl = params.get("stage");
  const stage: BreakStageName = (BREAK_STAGE_NAMES as readonly string[]).includes(fromUrl ?? "") ? (fromUrl as BreakStageName) : s.fan.stage;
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
  const [sending, setSending] = useState<string | null>(null);
  const shown = poll ?? last;
  const showBars = Boolean(poll ? viewer?.hasVoted : last);
  const winnerId = poll ? null : last?.winnerTrackId ?? null;
  const options = useMemo(() => [...(shown?.options ?? [])].sort((a, b) => a.slotOrder - b.slotOrder), [shown]);

  const pickStage = (st: BreakStageName) => {
    actions.setStage(st);
    engine.stop();
    router.replace(`/break?stage=${encodeURIComponent(st)}`, { scroll: false });
  };

  const vote = async (optionId: string) => {
    if (!poll) return;
    setSending(optionId);
    try {
      const r = await api.breakVote(poll.id, optionId);
      setData((cur) => (cur ? { ...cur, poll: r.poll, viewer: { ...cur.viewer, hasVoted: true, votedOptionId: optionId } } : cur));
      buzz([12, 40, 18]);
      toast(t.fan.voted);
    } catch (e) {
      const err = e as ApiError;
      if (err.code === "ticket_required") toast(t.fan.needTicket);
      else if (err.status === 409) await refresh();
      else toast(t.common.error);
    } finally {
      setSending(null);
    }
  };

  return (
    <div className="page">
      <PageHead title={t.nav.break} />
      <Segmented<BreakStageName>
        className="stage-seg"
        value={stage}
        onChange={pickStage}
        label={t.dj.stage}
        options={BREAK_STAGE_NAMES.map((st) => ({ value: st, label: L.stage(st, s.lang) }))}
      />

      {!data ? (
        <div className="card" style={{ height: 220 }} aria-busy />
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
                  <span className="chip chip-pink">
                    <span className="dot live-dot" />
                    {`${t.fan.closesIn} ${cd.label}`}
                  </span>
                ) : (
                  <span className="chip">{t.fan.lastRound}</span>
                )}
                <span className="chip num">{count(shown.totalVotes, "votes", s.lang)}</span>
                <AiPill />
              </div>
              <h2 className="poll-q">{shown.question}</h2>
              <p className="subhead" style={{ marginTop: 8 }}>
                {`${shown.outgoingVibe} → ${shown.incomingVibe}`}
              </p>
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
          {viewer?.earlyScoutWon && (
            <div className="card ticket-gate scout">
              <Crown strokeWidth={2.2} />
              <div style={{ flex: 1 }}>
                <div className="headline">{t.fan.earlyScout}</div>
                <div className="subhead">{t.fan.earlyScoutSub}</div>
              </div>
            </div>
          )}

          <div className="options">
            {options.map((o) => {
              const key = `break:${o.id}`;
              const on = p.key === key && p.playing;
              const mine = viewer?.votedOptionId === o.id;
              const won = winnerId === o.trackId;
              return (
                <div key={o.id} className={`option card ${mine ? "mine" : ""} ${won ? "won" : ""}`}>
                  {showBars && <i className="option-bar" style={{ transform: `scaleX(${o.percentage / 100})` }} aria-hidden />}
                  <Cover seed={coverSeed(o.trackId)} size={56} radius={10} />
                  <div className="option-text">
                    <div className="headline ellipsis">
                      {o.title}
                      {won && <Crown size={15} strokeWidth={2.4} color="var(--gold)" style={{ display: "inline", marginLeft: 6, verticalAlign: -2 }} />}
                    </div>
                    <div className="row-sub ellipsis">{`${o.artistName} · ${L.genre(o.genre, s.lang)}`}</div>
                    {o.isWildcard && <span className="chip chip-dashed" style={{ marginTop: 6, height: 20 }}>{t.label.wildcard}</span>}
                  </div>
                  <div className="option-side">
                    {o.previewUrl && (
                      <button
                        className="play-circle sm ghost"
                        aria-label={on ? t.common.pause : t.common.play}
                        onClick={() =>
                          p.key === key
                            ? engine.toggle()
                            : engine.play(key, { url: o.previewUrl!, startS: o.hookStartS, endS: o.hookEndS }, { title: o.title, subtitle: o.artistName, cover: coverSeed(o.trackId) })
                        }
                      >
                        {on ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                      </button>
                    )}
                    {showBars ? (
                      <b className="option-pct num">{`${Math.round(o.percentage)}%`}</b>
                    ) : (
                      <button className="btn btn-pink btn-sm" disabled={!viewer?.hasTicket || sending !== null} onClick={() => void vote(o.id)}>
                        {sending === o.id ? <span className="spin" /> : <Check strokeWidth={2.8} />}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
