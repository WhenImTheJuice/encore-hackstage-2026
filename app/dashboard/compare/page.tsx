"use client";
// Blind A/B for A&R on the real engine: same genre, no names, no votes until the verdict is saved.
import { ArrowLeftRight, Check, Lock, Star } from "lucide-react";
import { useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { SphereViz } from "@/components/SphereViz";
import { Empty, Segmented, toast } from "@/components/ui";
import { api } from "@/lib/api";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";
import type { BlindAuditSubmitResponse, BlindAuditTrackSlot } from "@/shared/contracts";
import type { BlindAuditVerdict } from "@/shared/taxonomy";

type Side = "A" | "B";

export default function ComparePage() {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const [round, setRound] = useState(0);
  const [visit] = useState(() => Math.random().toString(36).slice(2));
  const q = useApi(`label:pair:${visit}:${round}`, () => api.blindPair());
  const [verdict, setVerdict] = useState<Record<Side, BlindAuditVerdict | null>>({ A: null, B: null });
  const [pref, setPref] = useState<Side | null>(null);
  const [result, setResult] = useState<BlindAuditSubmitResponse | null>(null);
  const [sending, setSending] = useState(false);
  const pair = q.data?.status === "pair" ? q.data : null;
  const ready = Boolean(verdict.A && verdict.B && pref);

  const slot = (k: Side): BlindAuditTrackSlot | null => (pair ? (k === "A" ? pair.trackA : pair.trackB) : null);
  const revealOf = (k: Side) => (result ? (k === "A" ? result.revealA : result.revealB) : null);

  const reveal = async () => {
    if (!pair || !ready || sending) return;
    setSending(true);
    engine.stop();
    try {
      const r = await api.blindSubmit({
        trackAId: pair.trackA.trackId,
        trackBId: pair.trackB.trackId,
        verdictA: verdict.A!,
        verdictB: verdict.B!,
        preferredTrackId: pref === "A" ? pair.trackA.trackId : pair.trackB.trackId,
      });
      setResult(r);
    } catch {
      toast(t.common.error);
    } finally {
      setSending(false);
    }
  };

  const next = () => {
    engine.stop();
    setResult(null);
    setVerdict({ A: null, B: null });
    setPref(null);
    setRound((r) => r + 1);
  };

  const crowd: Side | null = result ? (result.revealA.wilsonScore >= result.revealB.wilsonScore ? "A" : "B") : null;

  const card = (k: Side) => {
    const x = slot(k);
    if (!x) return null;
    const key = `ab:${x.trackId}`;
    const on = p.key === key;
    const playing = on && p.playing;
    const rv = revealOf(k);
    return (
      <div key={k} className={`ab-card ${k.toLowerCase()} ${rv ? "flipped" : ""} ${playing ? "playing" : ""}`}>
        <div className="ab-inner">
          <div className="ab-face front">
            <SphereViz playing={playing} tone={k === "A" ? "pink" : "green"} className="ab-sphere" />
            <div className="ab-top">
              <span className="chip">
                <Lock strokeWidth={2.6} />
                {t.label.blind}
              </span>
              <button
                className="play-circle"
                aria-label={playing ? t.common.pause : t.common.play}
                onClick={() => (on ? engine.toggle() : engine.play(key, { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS }, { title: k, subtitle: L.genre(x.genre, lang), masked: true }))}
              >
                {playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 2 }} />}
              </button>
            </div>
            <div className="ab-letter">{k}</div>
            <div className="subhead ab-meta">{[...new Set([L.language(x.language, lang), L.vocal(x.vocal, lang), ...x.moods.slice(0, 2).map((m) => L.mood(m, lang))])].join(" · ")}</div>
            <div className="ab-controls">
              <Segmented<BlindAuditVerdict>
                value={verdict[k] ?? ("" as BlindAuditVerdict)}
                onChange={(v) => setVerdict((cur) => ({ ...cur, [k]: v }))}
                label={k}
                options={(["sign", "studio_session", "pass"] as BlindAuditVerdict[]).map((v) => ({ value: v, label: L.verdict(v, lang) }))}
              />
              <button className="star" aria-pressed={pref === k} onClick={() => setPref(k)}>
                <Star strokeWidth={2.4} fill={pref === k ? "currentColor" : "none"} />
                {t.label.prefer}
              </button>
            </div>
          </div>
          <div className="ab-face back" aria-hidden={!rv}>
            {rv && (
              <>
                <Cover seed={coverSeed(rv.trackId)} className="ab-back-cover" />
                <div className="eyebrow">{`${k} · ${L.verdict(rv.verdict, lang)}`}</div>
                <div className="title-2 ellipsis" style={{ marginTop: 4 }}>
                  {rv.trackTitle}
                </div>
                <div className="headline ellipsis" style={{ color: "var(--pink)", fontWeight: 500 }}>
                  {rv.artistName}
                </div>
                <div style={{ marginTop: "auto", display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                  <span className="subhead">{`${t.label.roomScore} · ${rv.votes}/${rv.qualifiedListens}`}</span>
                  <span className="big-num" style={{ fontSize: 40 }}>
                    {Math.round(rv.wilsonScore * 100)}%
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="page">
      <PageHead
        title={t.nav.compare}
        eyebrow={pair ? L.genre(pair.genre, lang) : undefined}
        actions={
          pair &&
          (result ? (
            <button className="btn btn-primary" onClick={next}>
              {t.label.nextPair}
            </button>
          ) : (
            <button className="btn btn-primary" disabled={!ready || sending} onClick={() => void reveal()}>
              {sending ? <span className="spin" /> : t.label.reveal}
            </button>
          ))
        }
      />
      {q.data?.status === "exhausted" ? (
        <Empty icon={<Check strokeWidth={2.6} />} title={t.label.noPairs} />
      ) : !pair ? (
        <div className="ab">
          <div className="card" style={{ minHeight: 470 }} aria-busy />
          <div className="card" style={{ minHeight: 470 }} aria-busy />
        </div>
      ) : (
        <div className="ab">{(["A", "B"] as Side[]).map(card)}</div>
      )}
      {result && pref && crowd && (
        <div className="card ab-result">
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span className="empty-icon" style={{ width: 36, height: 36, margin: 0, ...(crowd === pref ? {} : { background: "var(--pink-soft)", color: "var(--pink)" }) }}>
              {crowd === pref ? <Check size={18} strokeWidth={3} /> : <ArrowLeftRight size={18} strokeWidth={2.6} />}
            </span>
            <span className="headline">{crowd === pref ? t.label.agree : t.label.disagree}</span>
          </div>
          <span className="subhead num">{`A ${Math.round(result.revealA.wilsonScore * 100)}% · B ${Math.round(result.revealB.wilsonScore * 100)}%`}</span>
        </div>
      )}
    </div>
  );
}
