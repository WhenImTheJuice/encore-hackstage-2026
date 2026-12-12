"use client";
// One track, album-page style, from GET /api/tracks/[id]. Artist: notes, listeners, clip.
// Label: same, plus genre correction and moderation.
import { ChevronDown, Crown, Film, SlidersHorizontal, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { api, type ApiError, type TrackDetail } from "@/lib/api";
import { count, L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed, mmss } from "@/lib/util";
import type { ArtistTrackDetail } from "@/shared/contracts";
import { GENRES, type Genre } from "@/shared/taxonomy";
import { ClipExport } from "./ClipExport";
import { Cover, palette } from "./Cover";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { RetentionChart } from "./RetentionChart";
import { BackBar } from "./Shell";
import { TrackDetails } from "./TrackDetails";
import { TrackEdit } from "./TrackEdit";
import { AiPill, Menu, Segmented, Sheet, toast } from "./ui";

export type StatusKey = "analyzing" | "live" | "shortlist" | "review" | "rejected";

export function statusOf(t: { status: string; moderation: string; id?: string; trackId?: string }, top5: string[]): StatusKey {
  if (t.status !== "ready") return "analyzing";
  if (t.moderation === "pending") return "review";
  if (t.moderation === "rejected") return "rejected";
  return top5.includes(t.id ?? t.trackId ?? "") ? "shortlist" : "live";
}

export function StatusChip({ k }: { k: StatusKey }) {
  const t = useCopy();
  const cls = { analyzing: "chip", live: "chip chip-green", shortlist: "chip chip-pink", review: "chip chip-gold", rejected: "chip chip-red" }[k];
  return (
    <span className={`${cls} status`}>
      {k === "analyzing" ? <span className="spin" /> : <span className="dot" />}
      {t.artist.status[k]}
    </span>
  );
}

export function playDetail(d: ArtistTrackDetail["track"]) {
  if (!d.audioUrl) return;
  engine.play(`t:${d.id}`, { url: d.audioUrl, startS: d.hookStartS, endS: d.hookEndS }, { title: d.title, subtitle: d.artistName, cover: coverSeed(d.id) });
}

export function TrackView({ detail, mode, onChange }: { detail: TrackDetail; mode: "artist" | "label"; onChange: () => void }) {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const shortlist = useApi("shortlist", api.shortlist);
  const [fixOpen, setFixOpen] = useState(false);
  const { track, analysis, retention } = detail;
  const top5 = (shortlist.data?.items ?? []).map((x) => x.trackId);
  const st = statusOf({ ...track }, top5);
  const isPlaying = p.key === `t:${track.id}` && p.playing;
  const seed = coverSeed(track.id);
  const [c1, c2] = palette(seed);
  const genre = analysis?.effectiveGenre;
  const date = new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { day: "numeric", month: "short" }).format(new Date(track.createdAt));
  const curve = retention.points.map((x) => Math.round(x.remainingPct));
  const hasCurve = retention.totalListens > 0 && curve.length === 16;
  const stage = detail.liveStageDemand;

  const override = async (g: Genre) => {
    try {
      await api.override(track.id, g);
      onChange();
    } catch {
      toast(t.common.error);
    }
  };
  const moderate = async (m: "approved" | "rejected") => {
    try {
      await api.moderate(track.id, m);
      window.dispatchEvent(new Event("encore:moderated"));
      toast(m === "approved" ? t.label.approved : t.label.rejected);
      onChange();
    } catch {
      toast(t.common.error);
    }
  };

  return (
    <div className="page" style={{ position: "relative" }}>
      <div className="tint" aria-hidden style={{ background: `radial-gradient(50% 60% at 30% 40%, ${c1}, transparent 70%), radial-gradient(40% 50% at 70% 30%, ${c2}, transparent 70%)` }} />
      <BackBar href={mode === "artist" ? "/artist" : "/dashboard"} label={mode === "artist" ? t.nav.artist : t.nav.dashboard} />
      <header className="track-head">
        <Cover seed={seed} src={detail.extra?.coverUrl} className="art" />
        <div className="track-info">
          <div className="eyebrow" style={{ marginBottom: 6 }}>
            {L.source(track.sourceKind, lang)}
          </div>
          <h1>{track.title}</h1>
          {detail.extra ? (
            <Link href={`/a/${detail.extra.artistId}`} className="by">
              {track.artistName}
            </Link>
          ) : (
            <div className="by">{track.artistName}</div>
          )}
          <div className="meta-line num">{[genre && L.genre(genre, lang), track.durationS ? mmss(track.durationS) : null, date].filter(Boolean).join(" · ")}</div>
          <div className="chips">
            <StatusChip k={st} />
            {stage && stage.stageWins > 0 && (
              <span className="chip chip-gold">
                <Crown strokeWidth={2.4} />
                {t.artist.stageDemand}
              </span>
            )}
            {analysis?.confidence === "low" && (
              <span className="chip chip-gold">
                <TriangleAlert strokeWidth={2.4} />
                {t.artist.unsure}
              </span>
            )}
            {analysis?.content_flags.map((f) => (
              <span key={f} className="chip chip-red">
                {L.flag(f, lang)}
              </span>
            ))}
          </div>
          <div className="buttons">
            <button className="btn btn-white" disabled={!track.audioUrl} onClick={() => (p.key === `t:${track.id}` ? engine.toggle() : playDetail(track))}>
              {isPlaying ? <PauseGlyph /> : <PlayGlyph />}
              {isPlaying ? t.common.pause : t.common.play}
            </button>
            {mode === "artist" ? (
              <>
                {detail.extra?.owner && (
                  <button className="btn btn-primary" onClick={() => document.getElementById("edit")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                    <SlidersHorizontal strokeWidth={2.4} />
                    {lang === "ro" ? "Ajustează" : "Adjust"}
                  </button>
                )}
                {analysis && (
                  <button className="btn btn-gray" onClick={() => document.getElementById("clip")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                    <Film strokeWidth={2.2} />
                    {t.artist.clip}
                  </button>
                )}
              </>
            ) : (
              <>
                {analysis && (
                  <Menu
                    align="left"
                    trigger={(open) => (
                      <button className="btn btn-gray" onClick={open}>
                        {L.genre(genre, lang)}
                        <ChevronDown strokeWidth={2.4} />
                      </button>
                    )}
                  >
                    {(close) => (
                      <div style={{ maxHeight: 300, overflow: "auto" }}>
                        {GENRES.map((g) => (
                          <button
                            key={g}
                            role="menuitem"
                            onClick={() => {
                              void override(g);
                              close();
                            }}
                            style={g === genre ? { color: "var(--pink)", fontWeight: 600 } : undefined}
                          >
                            {L.genre(g, lang)}
                          </button>
                        ))}
                      </div>
                    )}
                  </Menu>
                )}
                {track.moderation === "pending" && (
                  <>
                    <button className="btn btn-gray" onClick={() => void moderate("rejected")}>
                      {t.label.reject}
                    </button>
                    <button className="btn btn-primary" onClick={() => void moderate("approved")}>
                      {t.label.approve}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {!analysis ? (
        <section className="section">
          <div className="card analyzing-card">
            {track.status === "failed" ? (
              <p className="headline">{t.artist.failed}</p>
            ) : (
              <>
                <span className="spin" style={{ width: 18, height: 18 }} />
                <p className="headline">{t.artist.analyzingLong}</p>
              </>
            )}
          </div>
        </section>
      ) : (
        <>
          <section className="section">
            <div className="section-head">
              <h2 className="title-2">
                {t.artist.tags} <AiPill />
              </h2>
              {mode === "artist" && (
                <button className="btn btn-text" onClick={() => setFixOpen(true)}>
                  {t.artist.fix}
                </button>
              )}
            </div>
            <div className="kv">
              <div className="card">
                <div className="k">{t.artist.genre}</div>
                <div className="v">
                  {L.genre(analysis.effectiveGenre, lang)}
                  {analysis.secondary_genre && <small>{L.genre(analysis.secondary_genre, lang)}</small>}
                </div>
              </div>
              <div className="card">
                <div className="k">{t.common.language}</div>
                <div className="v">{L.language(analysis.language, lang)}</div>
              </div>
              <div className="card">
                <div className="k">{t.artist.vocal}</div>
                <div className="v">{L.vocal(analysis.vocal, lang)}</div>
              </div>
              <div className="card">
                <div className="k">{t.artist.moods}</div>
                <div className="v">{analysis.moods.map((m) => L.mood(m, lang)).join(", ")}</div>
              </div>
            </div>
            {detail.extra && detail.extra.artistTags.length > 0 && (
              <div className="chips" style={{ marginBottom: 12 }}>
                {detail.extra.artistTags.map((g) => (
                  <span key={g} className="chip chip-outline">
                    #{g}
                  </span>
                ))}
              </div>
            )}
            <div className="card distinct">
              <div className="k eyebrow">{t.artist.standsOut}</div>
              <p>{analysis.distinctive}</p>
            </div>
            <div className="pros">
              <div className="card">
                <div className="k eyebrow">{t.artist.strengths}</div>
                <ul className="bullets">
                  {analysis.strengths.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
              <div className="card">
                <div className="k eyebrow">{t.artist.toWork}</div>
                <ul className="bullets warn">
                  {analysis.gaps.map((x) => (
                    <li key={x}>{x}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>

          <section className="section">
            <div className="section-head">
              <h2 className="title-2">
                {t.artist.notes} <AiPill />
              </h2>
            </div>
            <div className="notes">
              {analysis.mentorship_notes.map((n, i) => (
                <div key={i} className="card note">
                  <div className="n">{i + 1}</div>
                  <p>{n}</p>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      <section className="section">
        <div className="section-head">
          <h2 className="title-2">{t.artist.listeners}</h2>
          {detail.qualifiedListens > 0 && <span className="subhead num">{`${count(detail.qualifiedListens, "listens", lang)} · ${count(detail.votes, "votes", lang)}`}</span>}
        </div>
        {hasCurve ? (
          <div className="card retention">
            <div className="ret-side">
              <div className="big-num">{curve[15]}%</div>
              <p className="subhead">{t.artist.stayed}</p>
              <div className="row2">
                <div>
                  {t.artist.biggestDrop}
                  <b>{retention.peakDropSecond !== null ? `${retention.peakDropSecond}s` : "—"}</b>
                </div>
                <div>
                  {t.artist.approval}
                  <b>{Math.round(detail.approvalRatePct)}%</b>
                </div>
                <div>
                  {t.artist.median}
                  <b>{Math.round(detail.roundMedianApprovalRatePct)}%</b>
                </div>
                {stage && stage.pollAppearances > 0 && (
                  <div>
                    {t.artist.stageWins}
                    <b>{stage.stageWins}</b>
                  </div>
                )}
              </div>
            </div>
            <RetentionChart curve={curve} peak={retention.peakDropSecond ?? -1} />
          </div>
        ) : (
          <div className="card" style={{ padding: 22 }}>
            <p className="subhead">{t.artist.noData}</p>
          </div>
        )}
      </section>

      {mode === "artist" && detail.extra?.owner && track.status === "ready" && <TrackEdit detail={detail} onChange={onChange} />}

      {mode === "label" && <TrackDetails detail={detail} />}

      {mode === "artist" && analysis && (
        <section className="section" id="clip" style={{ scrollMarginTop: 24 }}>
          <div className="section-head">
            <h2 className="title-2">{t.artist.clip}</h2>
            <span className="subhead">1080 × 1920</span>
          </div>
          <ClipExport detail={detail} />
        </section>
      )}

      <FixSheet open={fixOpen} onClose={() => setFixOpen(false)} trackId={track.id} />
    </div>
  );
}

function FixSheet({ open, onClose, trackId }: { open: boolean; onClose: () => void; trackId: string }) {
  const t = useCopy();
  const [field, setField] = useState<"genre" | "language" | "vocal" | "moods">("genre");
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const ok = value.trim().length > 0 && reason.trim().length >= 5;
  return (
    <Sheet open={open} onClose={onClose} title={t.artist.fixTitle}>
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok) return;
          setBusy(true);
          try {
            await api.contest(trackId, { field, proposedValue: value.trim(), reason: reason.trim() });
            setValue("");
            setReason("");
            onClose();
            toast(t.artist.sent);
          } catch (err) {
            toast((err as ApiError).message || t.common.error);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Segmented
          value={field}
          onChange={setField}
          label={t.artist.field}
          options={[
            { value: "genre", label: t.artist.genre },
            { value: "language", label: t.common.language },
            { value: "vocal", label: t.artist.vocal },
            { value: "moods", label: t.artist.moods },
          ]}
        />
        <input className="field" placeholder={t.artist.correct} value={value} onChange={(e) => setValue(e.target.value)} maxLength={80} />
        <textarea className="field" placeholder={t.artist.reason} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <button className="btn btn-primary btn-lg btn-block" disabled={!ok || busy}>
          {busy ? <span className="spin" /> : t.common.send}
        </button>
      </form>
    </Sheet>
  );
}
