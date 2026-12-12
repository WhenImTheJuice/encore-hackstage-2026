"use client";
// DJ console for stage breaks: describe the act going off and the one coming on, the backend
// proposes 3–4 bridge tracks (always one emerging "Wildcard"), the crowd votes, the winner plays.
import { ExternalLink, Sparkle, Ticket } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { AiPill, Segmented, Sheet, toast } from "@/components/ui";
import { api, type ApiError } from "@/lib/api";
import { count, dec, L } from "@/lib/labels";
import { usePublicOrigin } from "@/lib/origin";
import { engine, usePlayer } from "@/lib/player";
import { useCountdown, useStagePoll } from "@/lib/stage";
import { actions, useAppState, useCopy } from "@/lib/store";
import { coverSeed } from "@/lib/util";
import type { SuggestBreakPollResponse } from "@/shared/contracts";
import { BREAK_POLL_DURATIONS_S, BREAK_STAGE_NAMES, GENRES, type BreakStageName, type Genre } from "@/shared/taxonomy";

type Vibe = { genre: Genre; energy: number };

function VibeCard({ title, value, onChange }: { title: string; value: Vibe; onChange: (v: Vibe) => void }) {
  const t = useCopy();
  const { lang } = useAppState();
  return (
    <div className="card vibe">
      <div className="eyebrow">{title}</div>
      <div className="chips" style={{ marginTop: 10 }}>
        {GENRES.slice(0, 12).map((g) => (
          <button key={g} type="button" className="filter" aria-pressed={value.genre === g} onClick={() => onChange({ ...value, genre: g })}>
            {L.genre(g, lang)}
          </button>
        ))}
      </div>
      <div className="vibe-energy">
        <span className="subhead">{t.dj.energy}</span>
        <Segmented<string>
          value={String(value.energy)}
          onChange={(v) => onChange({ ...value, energy: Number(v) })}
          label={t.dj.energy}
          options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))}
        />
      </div>
    </div>
  );
}

export default function DjPage() {
  const t = useCopy();
  const s = useAppState();
  const p = usePlayer();
  const origin = usePublicOrigin();
  const stage = s.fan.stage;
  const { data, refresh } = useStagePoll(stage);
  const poll = data?.poll ?? null;
  const last = data?.lastClosedPoll ?? null;
  const cd = useCountdown(poll);
  const [out, setOut] = useState<Vibe>({ genre: "trap", energy: 4 });
  const [inc, setInc] = useState<Vibe>({ genre: "house", energy: 3 });
  const [sugg, setSugg] = useState<SuggestBreakPollResponse | null>(null);
  const [question, setQuestion] = useState("");
  const [duration, setDuration] = useState<number>(60);
  const [busy, setBusy] = useState<"suggest" | "launch" | "close" | null>(null);
  const [ticket, setTicket] = useState<{ code: string; svg: string; url: string } | null>(null);

  useEffect(() => {
    if (sugg) setQuestion(sugg.question);
  }, [sugg]);

  const suggest = async () => {
    setBusy("suggest");
    try {
      setSugg(await api.suggestPoll({ stageName: stage, outgoingVibe: out, incomingVibe: inc, optionCount: 4 }));
    } catch (e) {
      toast((e as ApiError).message || t.common.error);
    } finally {
      setBusy(null);
    }
  };
  const launch = async () => {
    if (!sugg) return;
    setBusy("launch");
    try {
      await api.createPoll({
        stageName: stage,
        question: question.trim() || sugg.question,
        outgoingVibe: sugg.outgoingVibeLabel,
        incomingVibe: sugg.incomingVibeLabel,
        durationS: duration,
        breakMinutes: 20,
        sponsorLabel: null,
        aiGeneratedRationale: true,
        aiProvider: sugg.provider,
        options: sugg.options.map((o, i) => ({ trackId: o.trackId, slotOrder: i + 1, isWildcard: o.isWildcard, aiTransitionNote: o.aiTransitionNote })),
      });
      setSugg(null);
      await refresh();
    } catch (e) {
      toast((e as ApiError).message || t.common.error);
    } finally {
      setBusy(null);
    }
  };
  const close = async () => {
    if (!poll) return;
    setBusy("close");
    try {
      await api.closePoll(poll.id);
      await refresh();
    } catch (e) {
      toast((e as ApiError).message || t.common.error);
    } finally {
      setBusy(null);
    }
  };
  const demoTicket = async () => {
    try {
      const [r, c] = await Promise.all([api.demoTicket(), api.claimToken()]);
      const url = `${origin || location.origin}/break?stage=${encodeURIComponent(stage)}&claim=${encodeURIComponent(c.token)}`;
      const svg = await QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } });
      setTicket({ code: r.code, svg, url });
    } catch {
      toast(t.common.error);
    }
  };

  const shown = poll ?? last;
  const winner = !poll && last ? last.options.find((o) => o.trackId === last.winnerTrackId) : null;
  const options = useMemo(() => [...(shown?.options ?? [])].sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder), [shown]);

  return (
    <div className="page">
      <PageHead
        title={t.nav.dj}
        actions={
          <>
            <button className="btn btn-gray" onClick={() => void demoTicket()} aria-label={t.dj.demoTicket} title={t.dj.demoTicket}>
              <Ticket strokeWidth={2.4} />
              <span className="btn-label">{t.dj.demoTicket}</span>
            </button>
            <a className="btn btn-gray" href={`/break-screen?stage=${encodeURIComponent(stage)}`} target="_blank" rel="noreferrer" aria-label={t.dj.screen} title={t.dj.screen}>
              <ExternalLink strokeWidth={2.4} />
              <span className="btn-label">{t.dj.screen}</span>
            </a>
          </>
        }
      />
      <Segmented<BreakStageName>
        className="stage-seg"
        value={stage}
        onChange={(st) => {
          actions.setStage(st);
          setSugg(null);
        }}
        label={t.dj.stage}
        options={BREAK_STAGE_NAMES.map((st) => ({ value: st, label: L.stage(st, s.lang) }))}
      />

      {poll ? (
        <section className="section">
          <div className="card dj-live">
            <div className="dj-live-head">
              <span style={{ display: "flex", gap: 6 }}>
                <span className="chip chip-pink">
                  <span className="dot live-dot" />
                  {`${t.dj.live} · ${cd.label}`}
                </span>
                <AiPill />
              </span>
              <span className="subhead num">{`${count(poll.totalVotes, "votes", s.lang)} · ${dec(poll.votesPerMinute, s.lang)} ${t.dj.perMin}`}</span>
            </div>
            <h2 className="poll-q" style={{ margin: "14px 0 18px" }}>
              {poll.question}
            </h2>
            <div className="bars">
              {options.map((o) => (
                <div key={o.id} className="bar-row">
                  <i style={{ transform: `scaleX(${o.percentage / 100})` }} aria-hidden />
                  <span className="ellipsis">
                    <b>{o.title}</b> · {o.artistName}
                    {o.isWildcard && <span className="chip chip-dashed" style={{ marginLeft: 8, height: 20 }}>{t.label.wildcard}</span>}
                  </span>
                  <b className="num">{`${Math.round(o.percentage)}%`}</b>
                </div>
              ))}
            </div>
            <button className="btn btn-pink btn-lg" style={{ marginTop: 18 }} disabled={busy !== null} onClick={() => void close()}>
              {busy === "close" ? <span className="spin" /> : t.dj.close}
            </button>
          </div>
        </section>
      ) : (
        <>
          {winner && (
            <section className="section">
              <div className="card nextup">
                <Cover seed={coverSeed(winner.trackId)} size={72} radius={12} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="eyebrow" style={{ color: "var(--green)" }}>
                    {t.dj.nextUp}
                  </div>
                  <div className="title-2 ellipsis">{winner.title}</div>
                  <div className="subhead ellipsis">{`${winner.artistName} · ${Math.round(winner.percentage)}% · ${count(last?.totalVotes ?? 0, "votes", s.lang)}`}</div>
                </div>
                {winner.previewUrl && (
                  <button
                    className="play-circle"
                    onClick={() =>
                      p.key === `dj:${winner.id}`
                        ? engine.toggle()
                        : engine.play(`dj:${winner.id}`, { url: winner.previewUrl!, startS: winner.hookStartS, endS: winner.hookEndS }, { title: winner.title, subtitle: winner.artistName, cover: coverSeed(winner.trackId) })
                    }
                  >
                    {p.key === `dj:${winner.id}` && p.playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 2 }} />}
                  </button>
                )}
              </div>
            </section>
          )}

          <section className="section">
            <div className="vibes">
              <VibeCard title={t.dj.now} value={out} onChange={setOut} />
              <VibeCard title={t.dj.next} value={inc} onChange={setInc} />
            </div>
            <button className="btn btn-primary btn-lg" style={{ marginTop: 16 }} disabled={busy !== null} onClick={() => void suggest()}>
              {busy === "suggest" ? <span className="spin" /> : <Sparkle strokeWidth={2.4} />}
              {sugg ? t.dj.newRound : t.dj.suggest}
            </button>
          </section>

          {sugg && (
            <section className="section">
              <div className="section-head">
                <h2 className="title-2">
                  {t.dj.question} <AiPill />
                </h2>
                <Segmented<string>
                  value={String(duration)}
                  onChange={(v) => setDuration(Number(v))}
                  label={t.dj.length}
                  options={BREAK_POLL_DURATIONS_S.map((d) => ({ value: String(d), label: `${d}s` }))}
                />
              </div>
              <input className="field question" value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={140} />
              <div className="options" style={{ marginTop: 14 }}>
                {sugg.options.map((o) => (
                  <div key={o.trackId} className="option card">
                    <Cover seed={coverSeed(o.trackId)} size={56} radius={10} />
                    <div className="option-text">
                      <div className="headline ellipsis">{o.title}</div>
                      <div className="row-sub ellipsis">{`${o.artistName} · ${L.genre(o.genre, s.lang)} · ${Math.round(o.wilsonScore * 100)}%`}</div>
                      <div className="subhead ellipsis" style={{ marginTop: 4 }}>
                        {o.aiTransitionNote}
                      </div>
                    </div>
                    <div className="option-side">{o.isWildcard && <span className="chip chip-dashed">{t.label.wildcard}</span>}</div>
                  </div>
                ))}
              </div>
              <button className="btn btn-pink btn-lg" style={{ marginTop: 16 }} disabled={busy !== null || question.trim().length < 5} onClick={() => void launch()}>
                {busy === "launch" ? <span className="spin" /> : t.dj.launch}
              </button>
            </section>
          )}
        </>
      )}

      <Sheet open={ticket !== null} onClose={() => setTicket(null)} title={t.dj.demoTicket} width={420}>
        {ticket && (
          <div className="ticket-sheet">
            <div className="qr" dangerouslySetInnerHTML={{ __html: ticket.svg }} />
            <div className="title-3 num" style={{ marginTop: 16 }}>
              {ticket.code}
            </div>
            <p className="subhead" style={{ marginTop: 6 }}>
              {t.dj.demoTicketSub}
            </p>
          </div>
        )}
      </Sheet>
    </div>
  );
}
