"use client";
// One track, album-page style, from GET /api/tracks/[id].
// Artist mode: 4 crisp tabs (Prezentare, Editor audio, Clip 9:16, Feedback), deep-linkable via ?tab=.
// Label mode: direct full breakdown + genre override + moderation + TrackDetails.
import { ChevronDown, Crown, Film, SlidersHorizontal, Trash2, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api, type ApiError, type TrackDetail } from "@/lib/api";
import { enc } from "@/lib/encore";
import { count, L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { clearApiCache, useApi } from "@/lib/useApi";
import { coverSeed, mmss } from "@/lib/util";
import type { ArtistTrackDetail } from "@/shared/contracts";
import { GENRES, type Genre } from "@/shared/taxonomy";
import { ClipExport } from "./ClipExport";
import { Cover, palette } from "./Cover";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { RetentionChart } from "./RetentionChart";
import { SectionEditor } from "./SectionEditor";
import { BackBar } from "./Shell";
import { TrackDetails } from "./TrackDetails";
import { TrackEdit } from "./TrackEdit";
import { AiPill, Menu, nf, Segmented, Sheet, toast } from "./ui";

export type StatusKey = "analyzing" | "live" | "shortlist" | "review" | "rejected";
type ArtistTab = "overview" | "edit" | "clip" | "feedback";
const VALID_TABS: readonly ArtistTab[] = ["overview", "edit", "clip", "feedback"];

function parseTab(raw: string | null): ArtistTab {
  if (raw && (VALID_TABS as readonly string[]).includes(raw)) return raw as ArtistTab;
  return "overview";
}

function TabParamSync({ onTab }: { onTab: (tab: ArtistTab) => void }) {
  const search = useSearchParams();
  const raw = search.get("tab");
  useEffect(() => {
    if (raw) onTab(parseTab(raw));
  }, [raw, onTab]);
  return null;
}

function FromParamSync({ onFrom }: { onFrom: (from: string | null) => void }) {
  const search = useSearchParams();
  const raw = search.get("from");
  useEffect(() => {
    onFrom(raw);
  }, [raw, onFrom]);
  return null;
}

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

export function playDetail(d: ArtistTrackDetail["track"], coverUrl?: string | null) {
  if (!d.audioUrl) return;
  engine.play(`t:${d.id}`, { url: d.audioUrl, startS: d.hookStartS, endS: d.hookEndS }, { title: d.title, subtitle: d.artistName, cover: coverSeed(d.id), coverUrl });
}

export function TrackView({
  detail,
  mode,
  onChange,
  backHref,
  backLabel,
}: {
  detail: TrackDetail;
  mode: "artist" | "label";
  onChange: () => void;
  backHref?: string;
  backLabel?: string;
}) {
  const t = useCopy();
  const { lang } = useAppState();
  const router = useRouter();
  const p = usePlayer();
  const shortlist = useApi("shortlist", api.shortlist);
  const [tab, setTab] = useState<ArtistTab>(() => {
    if (typeof window === "undefined") return "overview";
    return parseTab(new URLSearchParams(window.location.search).get("tab"));
  });
  const [fromParam, setFromParam] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("from");
  });
  const [fixOpen, setFixOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [modBusy, setModBusy] = useState(false);
  const [genreBusy, setGenreBusy] = useState(false);

  const { track, analysis, retention } = detail;
  const top5 = (shortlist.data?.items ?? []).map((x) => x.trackId);
  const st = statusOf({ ...track }, top5);
  const previewKey = `t:${track.id}`;
  const fullKey = `full:${track.id}`;
  const isPlayingPreview = p.key === previewKey && p.playing;
  const isPlayingFull = p.key === fullKey && p.playing;
  const seed = coverSeed(track.id);
  const [c1, c2] = palette(seed);
  const genre = analysis?.effectiveGenre;
  const date = new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { day: "numeric", month: "short" }).format(new Date(track.createdAt));
  const curve = retention.points.map((x) => Math.round(x.remainingPct));
  const hasCurve = retention.totalListens > 0 && curve.length === 16;
  const stage = detail.liveStageDemand;
  const isRadarBack = mode === "label" && fromParam === "radar";
  const resolvedBackHref = isRadarBack ? "/radar" : backHref ?? (mode === "artist" ? "/artist" : "/dashboard");
  const resolvedBackLabel = isRadarBack
    ? t.nav.radar
    : backLabel ?? (mode === "artist" ? "Studio" : t.nav.dashboard);
  const hideDuplicateVocal =
    analysis?.language === "instrumental" &&
    (analysis.vocal === "instrumental" || (analysis.vocal as string) === "fara_voce");

  const selectTab = (next: ArtistTab) => {
    setTab(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next === "overview") url.searchParams.delete("tab");
      else url.searchParams.set("tab", next);
      window.history.replaceState(null, "", url.pathname + url.search);
    }
  };

  const playFull = () => {
    if (!track.audioUrl) return;
    if (p.key === fullKey) return engine.toggle();
    const startS = detail.extra?.trimStartS ?? 0;
    const endS = detail.extra?.trimEndS ?? track.durationS ?? track.hookEndS;
    engine.play(
      fullKey,
      { url: track.audioUrl, startS, endS },
      { title: track.title, subtitle: track.artistName, cover: seed, coverUrl: detail.extra?.coverUrl },
    );
  };

  const override = async (g: Genre) => {
    if (genreBusy) return;
    setGenreBusy(true);
    try {
      await api.override(track.id, g);
      toast(lang === "ro" ? `Gen schimbat: ${L.genre(g, lang)}` : `Genre changed: ${L.genre(g, lang)}`);
      onChange();
    } catch {
      toast(t.common.error, "err");
    } finally {
      setGenreBusy(false);
    }
  };

  const moderate = async (m: "approved" | "rejected") => {
    if (modBusy) return;
    setModBusy(true);
    try {
      await api.moderate(track.id, m);
      window.dispatchEvent(new Event("encore:moderated"));
      toast(m === "approved" ? t.label.approved : t.label.rejected, m === "approved" ? "ok" : "err");
      onChange();
    } catch {
      toast(t.common.error, "err");
    } finally {
      setModBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (deleteBusy) return;
    setDeleteBusy(true);
    try {
      await enc.deleteTrack(track.id);
      engine.stop();
      clearApiCache();
      setDeleteOpen(false);
      toast(lang === "ro" ? "Piesa a fost ștearsă" : "Song deleted");
      router.push("/artist");
    } catch (err) {
      toast((err as Error).message || t.common.error, "err");
    } finally {
      setDeleteBusy(false);
    }
  };

  const analyzingCard = (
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
  );

  const detailsBlock = analysis && (
    <section className="section">
      <div className="section-head">
        <h2 className="title-2">
          {lang === "ro" ? "Detalii piesă" : "Song details"} <AiPill />
        </h2>
        {mode === "artist" && (
          <button type="button" className="btn btn-text" onClick={() => setFixOpen(true)}>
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
        {!hideDuplicateVocal && (
          <div className="card">
            <div className="k">{t.artist.vocal}</div>
            <div className="v">{L.vocal(analysis.vocal, lang)}</div>
          </div>
        )}
        <div className="card">
          <div className="k">{t.artist.moods}</div>
          <div className="v">{analysis.moods.map((m) => L.mood(m, lang)).join(", ")}</div>
        </div>
      </div>
      {detail.extra && detail.extra.artistTags.length > 0 && (
        <div className="chips" style={{ marginTop: 12, marginBottom: 12 }}>
          {detail.extra.artistTags.map((g) => (
            <span key={g} className="chip chip-outline">
              #{g}
            </span>
          ))}
        </div>
      )}
    </section>
  );

  const retentionBlock = (
    <section className="section">
      <div className="section-head">
        <h2 className="title-2">
          {mode === "artist" ? (lang === "ro" ? "Unde rămân ascultătorii" : "Where listeners stay") : t.artist.listeners}
        </h2>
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
  );

  const feedbackBlock = analysis && (
    <>
      <section className="section">
        <div className="section-head">
          <h2 className="title-2">
            {t.artist.standsOut} <AiPill />
          </h2>
        </div>
        <div className="card distinct">
          <p>{analysis.distinctive}</p>
        </div>
        <div className="pros">
          <div className="card">
            <div className="k eyebrow">{t.artist.strengths}</div>
            <ul className="bullets">
              {analysis.strengths.map((x, i) => (
                <li key={`${i}-${x}`}>{x}</li>
              ))}
            </ul>
          </div>
          <div className="card">
            <div className="k eyebrow">{t.artist.toWork}</div>
            <ul className="bullets warn">
              {analysis.gaps.map((x, i) => (
                <li key={`${i}-${x}`}>{x}</li>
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
            <div key={`${i}-${n}`} className="card note">
              <div className="n">{i + 1}</div>
              <p>{n}</p>
            </div>
          ))}
        </div>
      </section>
    </>
  );

  const artistTabs = [
    { value: "overview" as const, label: lang === "ro" ? "Prezentare" : "Overview" },
    { value: "edit" as const, label: lang === "ro" ? "Editor audio" : "Audio editor" },
    { value: "clip" as const, label: lang === "ro" ? "Clip 9:16" : "9:16 Clip" },
    { value: "feedback" as const, label: "Feedback" },
  ];

  return (
    <div className="page" style={{ position: "relative" }}>
      {mode === "artist" ? (
        <Suspense fallback={null}>
          <TabParamSync onTab={setTab} />
        </Suspense>
      ) : (
        <Suspense fallback={null}>
          <FromParamSync onFrom={setFromParam} />
        </Suspense>
      )}
      <div className="tint" aria-hidden style={{ background: `radial-gradient(50% 60% at 30% 40%, ${c1}, transparent 70%), radial-gradient(40% 50% at 70% 30%, ${c2}, transparent 70%)` }} />
      <BackBar href={resolvedBackHref} label={resolvedBackLabel} />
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
            <button
              type="button"
              className="btn btn-white"
              disabled={!track.audioUrl}
              onClick={() => (p.key === previewKey ? engine.toggle() : playDetail(track, detail.extra?.coverUrl))}
            >
              {isPlayingPreview ? <PauseGlyph /> : <PlayGlyph />}
              {isPlayingPreview ? t.common.pause : `${t.common.play} 15 s`}
            </button>
            <button type="button" className="btn btn-gray" disabled={!track.audioUrl} onClick={playFull}>
              {isPlayingFull ? <PauseGlyph /> : <PlayGlyph />}
              {isPlayingFull ? t.common.pause : lang === "ro" ? "Piesa întreagă" : "Full song"}
            </button>
            {mode === "artist" ? (
              <>
                {detail.extra?.owner && (
                  <button
                    type="button"
                    className={tab === "edit" ? "btn btn-primary" : "btn btn-gray"}
                    onClick={() => selectTab("edit")}
                  >
                    <SlidersHorizontal strokeWidth={2.4} />
                    {t.artist.edit}
                  </button>
                )}
                {analysis && (
                  <button type="button" className="btn btn-gray" onClick={() => selectTab("clip")}>
                    <Film strokeWidth={2.2} />
                    {t.artist.clip}
                  </button>
                )}
                {detail.extra?.owner && (
                  <button
                    type="button"
                    className="btn btn-gray"
                    aria-label={lang === "ro" ? "Șterge piesa" : "Delete song"}
                    onClick={() => setDeleteOpen(true)}
                  >
                    <Trash2 size={15} strokeWidth={2.2} />
                    {lang === "ro" ? "Șterge" : "Delete"}
                  </button>
                )}
              </>
            ) : (
              <>
                {analysis && (
                  <Menu
                    align="left"
                    trigger={(open, isOpen) => (
                      <button
                        type="button"
                        className="btn btn-gray"
                        onClick={open}
                        disabled={genreBusy}
                        aria-label={t.label.overrideGenre}
                        title={t.label.overrideGenre}
                        aria-expanded={isOpen}
                      >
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
                            type="button"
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
                    <button type="button" className="btn btn-gray" disabled={modBusy} onClick={() => void moderate("rejected")}>
                      {modBusy ? <span className="spin" /> : t.label.reject}
                    </button>
                    <button type="button" className="btn btn-primary" disabled={modBusy} onClick={() => void moderate("approved")}>
                      {modBusy ? <span className="spin" /> : t.label.approve}
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </header>

      {mode === "artist" ? (
        <>
          <div style={{ margin: "18px 0 6px" }}>
            <Segmented<ArtistTab>
              value={tab}
              onChange={selectTab}
              label={lang === "ro" ? "Secțiuni piesă" : "Song sections"}
              options={artistTabs}
            />
          </div>

          {tab === "overview" && (
            <>
              <div className="studio-stats" style={{ marginTop: 18, marginBottom: 8 }}>
                <div className="card stat">
                  <b className="num">{nf(detail.qualifiedListens, lang)}</b>
                  <span>{t.artist.listeners}</span>
                </div>
                <div className="card stat">
                  <b className="num">{nf(detail.extra?.saves ?? 0, lang)}</b>
                  <span>{lang === "ro" ? "Salvate" : "Saves"}</span>
                </div>
                <div className="card stat">
                  <b className="num">{detail.qualifiedListens > 0 ? `${Math.round(detail.approvalRatePct)}%` : "—"}</b>
                  <span>{t.artist.approval}</span>
                </div>
                <div className="card stat">
                  <b className="num">{hasCurve ? `${curve[15]}%` : "—"}</b>
                  <span>{lang === "ro" ? "Finalizare" : "Completion"}</span>
                </div>
              </div>
              {!analysis ? analyzingCard : detailsBlock}
              {retentionBlock}
            </>
          )}

          {tab === "edit" && (
            detail.extra?.owner && track.status === "ready" ? (
              <>
                <SectionEditor detail={detail} onChange={onChange} />
                <TrackEdit detail={detail} onChange={onChange} />
              </>
            ) : (
              analyzingCard
            )
          )}

          {tab === "clip" && (
            analysis ? (
              <section className="section" id="clip" style={{ scrollMarginTop: 24 }}>
                <div className="section-head">
                  <h2 className="title-2">{t.artist.clip}</h2>
                  <span className="subhead">Vertical 9:16</span>
                </div>
                <ClipExport detail={detail} />
              </section>
            ) : (
              analyzingCard
            )
          )}

          {tab === "feedback" && (!analysis ? analyzingCard : feedbackBlock)}
        </>
      ) : (
        <>
          {!analysis ? (
            analyzingCard
          ) : (
            <>
              {detailsBlock}
              {feedbackBlock}
            </>
          )}
          {retentionBlock}
          <TrackDetails detail={detail} />
        </>
      )}

      <FixSheet open={fixOpen} onClose={() => setFixOpen(false)} trackId={track.id} />

      <Sheet
        open={deleteOpen}
        onClose={() => !deleteBusy && setDeleteOpen(false)}
        title={lang === "ro" ? "Ștergi piesa?" : "Delete song?"}
      >
        <div className="form">
          <p className="subhead">
            {lang === "ro"
              ? `«${track.title}» și statisticile ei vor fi șterse definitiv.`
              : `“${track.title}” and its stats will be permanently deleted.`}
          </p>
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
            <button type="button" className="btn btn-gray" disabled={deleteBusy} onClick={() => setDeleteOpen(false)}>
              {t.common.cancel}
            </button>
            <button
              type="button"
              className="btn btn-pink"
              disabled={deleteBusy}
              onClick={() => void confirmDelete()}
            >
              {deleteBusy ? <span className="spin" /> : lang === "ro" ? "Șterge definitiv" : "Delete permanently"}
            </button>
          </div>
        </div>
      </Sheet>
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
          if (!ok || busy) return;
          setBusy(true);
          try {
            await api.contest(trackId, { field, proposedValue: value.trim(), reason: reason.trim() });
            setValue("");
            setReason("");
            onClose();
            toast(t.artist.sent);
          } catch (err) {
            toast((err as ApiError).message || t.common.error, "err");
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
