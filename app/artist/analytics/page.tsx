"use client";
// Artist Studio Analytics ('Statistici'): KPIs, track performance, listener retention, audience split.
import {
  AlertCircle,
  ArrowRight,
  BarChart3,
  ChevronRight,
  Crown,
  Heart,
  ListMusic,
  Play,
  Repeat2,
  SlidersHorizontal,
  Sparkles,
  Ticket,
  Upload,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { RetentionChart } from "@/components/RetentionChart";
import { PageHead } from "@/components/Shell";
import { StatusChip, statusOf } from "@/components/TrackView";
import { Empty, nf } from "@/components/ui";
import { api } from "@/lib/api";
import { enc, type ArtistTrackPerformanceRow } from "@/lib/encore";
import { L } from "@/lib/labels";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";

type SortKey = "listens" | "approval" | "saves" | "completion";

const T = {
  ro: {
    title: "Statistici",
    studio: "Înapoi la Studio",
    emptyTitle: "Încă nu ai statistici",
    emptySub: "Încarcă prima ta piesă ca să vezi ascultările, salvările și reacțiile publicului.",
    kpis: {
      listens: "Ascultări totale",
      favorites: "Salvate la favorite",
      playlists: "În playlist-uri",
      completion: "Rata de finalizare",
      stageWins: "Câștiguri pe scenă",
      followers: "Urmăritori",
      appearances: (n: number) => `din ${n} ${n === 1 ? "apariție" : "apariții"} pe scenă`,
    },
    perfTitle: "Performanța pieselor",
    sort: {
      listens: "Ascultări",
      approval: "Aprobare",
      saves: "Salvate",
      completion: "Finalizare",
    },
    cols: {
      song: "Piesă",
      listens: "Ascultări",
      approval: "Aprobare",
      saves: "Salvate",
      completion: "Finalizare",
    },
    retTitle: "Unde rămân ascultătorii",
    allSongs: "Toate piesele",
    noRetYet: "Încă nu sunt suficiente ascultări pentru graficul pe secunde.",
    stayedEnd: (pct: number) => `${pct}% au rămas până la final`,
    dropTip: (sec: number) =>
      `Cea mai mare scădere e la secunda ${sec}. Poți tăia sau muta începutul în Editorul audio.`,
    steadyTip: "Ascultătorii rămân constanți pe tot parcursul fragmentului de 15 secunde.",
    openEditor: "Deschide Editor audio",
    audienceTitle: "Cine te ascultă",
    splitTitle: "Din sală vs. Cu bilet",
    room: "Din sală",
    ticket: "Cu bilet verificat",
    demo: "Ascultări demo",
    noAudience: "Încă nu există ascultări înregistrate.",
    moodsTitle: "Ce stări prind cel mai bine",
    noMoods: "Datele apar după ce piesele tale primesc primele voturi.",
    repeatTitle: "Ascultători care revin",
    repeatSub: "Au salvat mai multe piese sau te urmăresc",
    ofListeners: "din ascultători",
    stageWin: (n: number) => `${n}× Scenă`,
  },
  en: {
    title: "Stats",
    studio: "Back to Studio",
    emptyTitle: "No stats yet",
    emptySub: "Upload your first song to see listens, saves, and listener response.",
    kpis: {
      listens: "Total listens",
      favorites: "Saved to favorites",
      playlists: "In playlists",
      completion: "Completion rate",
      stageWins: "Stage wins",
      followers: "Followers",
      appearances: (n: number) => `from ${n} stage ${n === 1 ? "appearance" : "appearances"}`,
    },
    perfTitle: "Song performance",
    sort: {
      listens: "Listens",
      approval: "Approval",
      saves: "Saves",
      completion: "Completion",
    },
    cols: {
      song: "Song",
      listens: "Listens",
      approval: "Approval",
      saves: "Saves",
      completion: "Completion",
    },
    retTitle: "Where listeners stay",
    allSongs: "All songs",
    noRetYet: "Not enough listens yet to draw the second-by-second curve.",
    stayedEnd: (pct: number) => `${pct}% stayed to the end`,
    dropTip: (sec: number) =>
      `The biggest drop is at second ${sec}. You can trim or move the start in the Audio Editor.`,
    steadyTip: "Listeners stay steady through the full 15-second snippet.",
    openEditor: "Open Audio Editor",
    audienceTitle: "Who is listening",
    splitTitle: "Live room vs. Ticket",
    room: "Live room",
    ticket: "Verified ticket",
    demo: "Demo listens",
    noAudience: "No listens recorded yet.",
    moodsTitle: "Moods that land best",
    noMoods: "This fills in once your songs get their first votes.",
    repeatTitle: "Returning listeners",
    repeatSub: "Saved multiple songs or follow you",
    ofListeners: "of listeners",
    stageWin: (n: number) => `${n}× Stage`,
  },
};

function sortMetric(row: ArtistTrackPerformanceRow, key: SortKey): number {
  switch (key) {
    case "listens":
      return row.qualifiedListens;
    case "approval":
      return row.approvalRatePct;
    case "saves":
      return row.favoritesSaves + row.playlistAdds;
    case "completion":
      return row.completionRatePct;
  }
}

export default function ArtistAnalyticsPage() {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];

  const q = useApi("artist:analytics", () => enc.artistAnalytics());
  const shortlist = useApi("shortlist", api.shortlist);

  const [sortBy, setSortBy] = useState<SortKey>("listens");
  const [selectedTrack, setSelectedTrack] = useState<string>("all");

  const data = q.data;
  const top5 = useMemo(() => (shortlist.data?.items ?? []).map((x) => x.trackId), [shortlist.data]);

  const sortedTracks = useMemo(() => {
    const rows = [...(data?.tracks ?? [])];
    rows.sort((a, b) => sortMetric(b, sortBy) - sortMetric(a, sortBy) || b.qualifiedListens - a.qualifiedListens);
    return rows;
  }, [data?.tracks, sortBy]);

  const maxListens = useMemo(
    () => sortedTracks.reduce((m, r) => Math.max(m, r.qualifiedListens), 0),
    [sortedTracks],
  );

  const activeTrackId = useMemo(() => {
    if (selectedTrack !== "all" && data?.tracks.some((x) => x.trackId === selectedTrack)) return selectedTrack;
    return "all";
  }, [selectedTrack, data?.tracks]);

  const activeRetention = useMemo(() => {
    if (!data) return null;
    if (activeTrackId === "all") return data.retentionAll;
    return data.retentionByTrack[activeTrackId] ?? data.retentionAll;
  }, [data, activeTrackId]);

  const editorTrackId = useMemo(() => {
    if (activeTrackId !== "all") return activeTrackId;
    return sortedTracks[0]?.trackId ?? data?.tracks[0]?.trackId ?? null;
  }, [activeTrackId, sortedTracks, data?.tracks]);

  if (q.error && !data) {
    return (
      <div className="page">
        <PageHead title={t.title} />
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={copy.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {copy.common.retry}
          </button>
        </Empty>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="page">
        <PageHead title={t.title} />
        <div className="analytics-kpis">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="card stat skel" style={{ minHeight: 96 }} />
          ))}
        </div>
        <div className="list" style={{ marginTop: 28 }}>
          {[0, 1, 2].map((i) => (
            <div key={i} className="song-row skel" />
          ))}
        </div>
      </div>
    );
  }

  if (data.tracks.length === 0) {
    return (
      <div className="page">
        <PageHead
          title={t.title}
          actions={
            <Link href="/artist" className="btn btn-gray btn-sm">
              {t.studio}
            </Link>
          }
        />
        <Empty icon={<BarChart3 strokeWidth={2} />} title={t.emptyTitle} sub={t.emptySub}>
          <Link href="/upload" className="btn btn-primary" style={{ marginTop: 8 }}>
            <Upload size={16} strokeWidth={2.4} />
            {copy.artist.upload}
          </Link>
        </Empty>
      </div>
    );
  }

  const { kpis, audience } = data;
  const curve = activeRetention ? activeRetention.points.map((p) => Math.round(p.remainingPct)) : [];
  const hasCurve = Boolean(activeRetention && activeRetention.totalListens > 0 && curve.length === 16);
  const endPct = hasCurve ? (curve[curve.length - 1] ?? 0) : 0;
  const peakDrop = activeRetention?.peakDropSecond ?? null;

  const splitTotal = audience.liveRoomCount + audience.ticketCount;
  const demoCount = Math.max(0, kpis.totalListens - splitTotal);
  const audienceTotal = splitTotal + demoCount;
  const roomPct = audienceTotal > 0 ? Math.round((audience.liveRoomCount / audienceTotal) * 100) : 0;
  const ticketPct =
    audienceTotal > 0
      ? demoCount === 0
        ? 100 - roomPct
        : Math.round((audience.ticketCount / audienceTotal) * 100)
      : 0;
  const demoPct = audienceTotal > 0 && demoCount > 0 ? Math.max(0, 100 - roomPct - ticketPct) : 0;

  return (
    <div className="page analytics-page">
      <PageHead
        title={t.title}
        actions={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Link href="/artist" className="btn btn-gray btn-sm">
              {t.studio}
            </Link>
            <Link
              href="/upload"
              className="btn btn-primary btn-sm"
              aria-label={copy.nav.upload}
              title={copy.nav.upload}
            >
              <Upload size={15} strokeWidth={2.4} />
              <span className="btn-label">{copy.artist.upload}</span>
            </Link>
          </div>
        }
      />

      {/* 1. Top 6 KPI cards */}
      <section className="analytics-kpis" aria-label={t.title}>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.listens}</span>
            <Play size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{nf(kpis.totalListens, lang)}</b>
        </div>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.favorites}</span>
            <Heart size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{nf(kpis.favoritesSaves, lang)}</b>
        </div>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.playlists}</span>
            <ListMusic size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{nf(kpis.playlistAdds, lang)}</b>
        </div>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.completion}</span>
            <BarChart3 size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{`${Math.round(kpis.completionRatePct)}%`}</b>
        </div>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.stageWins}</span>
            <Crown size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{nf(kpis.stageWins, lang)}</b>
          {kpis.stageAppearances > 0 && <small className="kpi-sub">{t.kpis.appearances(kpis.stageAppearances)}</small>}
        </div>
        <div className="card kpi-card">
          <div className="kpi-head">
            <span>{t.kpis.followers}</span>
            <Users size={15} strokeWidth={2.2} />
          </div>
          <b className="num">{nf(kpis.followers, lang)}</b>
        </div>
      </section>

      {/* 2. Song Performance */}
      <section className="analytics-sec">
        <div className="sec-row" style={{ flexWrap: "wrap" }}>
          <h2 className="title-2">{t.perfTitle}</h2>
          <div className="crowd-row" role="group" aria-label={copy.label.sort}>
            {(["listens", "approval", "saves", "completion"] as SortKey[]).map((k) => (
              <button
                key={k}
                type="button"
                className={`filter ${sortBy === k ? "is-on" : ""}`}
                aria-pressed={sortBy === k}
                onClick={() => setSortBy(k)}
              >
                {t.sort[k]}
              </button>
            ))}
          </div>
        </div>

        <div className="list-head perf-head" aria-hidden>
          <span>{t.cols.song}</span>
          <span>{t.cols.listens}</span>
          <span className="r">{t.cols.approval}</span>
          <span className="r">{t.cols.saves}</span>
          <span className="r">{t.cols.completion}</span>
          <span />
        </div>

        <div className="list">
          {sortedTracks.map((row) => {
            const saves = row.favoritesSaves + row.playlistAdds;
            const barPct = maxListens > 0 ? Math.max(row.qualifiedListens > 0 ? 5 : 0, Math.round((row.qualifiedListens / maxListens) * 100)) : 0;
            return (
              <Link key={row.trackId} href={`/artist/${row.trackId}`} className="row perf-row">
                <div className="perf-who">
                  <Cover seed={coverSeed(row.trackId)} src={row.coverUrl} size={44} radius={8} />
                  <div style={{ minWidth: 0 }}>
                    <div className="row-title ellipsis">{row.title}</div>
                    <div className="perf-chips">
                      <StatusChip k={statusOf({ id: row.trackId, status: row.status, moderation: row.moderation }, top5)} />
                      {row.stageWins > 0 && (
                        <span className="chip chip-gold">
                          <Crown size={12} strokeWidth={2.4} />
                          {t.stageWin(row.stageWins)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="perf-bar-cell">
                  <div className="perf-bar-track">
                    <i style={{ width: `${barPct}%` }} />
                  </div>
                  <span className="num">{nf(row.qualifiedListens, lang)}</span>
                </div>

                <div className="perf-num num">
                  <small>{t.cols.approval}</small>
                  <b>{row.qualifiedListens > 0 ? `${Math.round(row.approvalRatePct)}%` : "—"}</b>
                </div>

                <div className="perf-num num">
                  <small>{t.cols.saves}</small>
                  <b>{nf(saves, lang)}</b>
                </div>

                <div className="perf-num num">
                  <small>{t.cols.completion}</small>
                  <b>{row.qualifiedListens > 0 ? `${Math.round(row.completionRatePct)}%` : "—"}</b>
                </div>

                <ChevronRight className="chev" size={18} color="var(--label-3)" />
              </Link>
            );
          })}
        </div>
      </section>

      {/* 3. Where listeners stay (Retention) */}
      <section className="analytics-sec">
        <div className="sec-row" style={{ flexWrap: "wrap" }}>
          <h2 className="title-2">{t.retTitle}</h2>
        </div>

        <div className="crowd-row" style={{ marginBottom: 14 }} role="group" aria-label={t.retTitle}>
          <button
            type="button"
            className={`filter ${activeTrackId === "all" ? "is-on" : ""}`}
            aria-pressed={activeTrackId === "all"}
            onClick={() => setSelectedTrack("all")}
          >
            {t.allSongs}
          </button>
          {data.tracks.map((tr) => (
            <button
              key={tr.trackId}
              type="button"
              className={`filter ${activeTrackId === tr.trackId ? "is-on" : ""}`}
              aria-pressed={activeTrackId === tr.trackId}
              onClick={() => setSelectedTrack(tr.trackId)}
            >
              {tr.title}
            </button>
          ))}
        </div>

        <div className="retention-grid">
          <div className="card retention-chart-card">
            {hasCurve ? (
              <RetentionChart curve={curve} peak={peakDrop ?? 0} />
            ) : (
              <div className="retention-empty">
                <p className="subhead">{t.noRetYet}</p>
              </div>
            )}
          </div>

          <div className="card retention-tip">
            <div className="kpi-head">
              <span>{activeTrackId === "all" ? t.allSongs : data.tracks.find((x) => x.trackId === activeTrackId)?.title}</span>
              <SlidersHorizontal size={15} strokeWidth={2.2} />
            </div>
            <p className="title-2 num" style={{ marginTop: 6 }}>
              {hasCurve ? t.stayedEnd(endPct) : "—"}
            </p>
            <p className="subhead" style={{ marginTop: 8 }}>
              {hasCurve
                ? peakDrop !== null && peakDrop > 0 && peakDrop < 15
                  ? t.dropTip(peakDrop)
                  : t.steadyTip
                : t.noRetYet}
            </p>
            {editorTrackId && (
              <Link href={`/artist/${editorTrackId}?tab=edit`} className="btn btn-primary btn-sm" style={{ marginTop: "auto", alignSelf: "flex-start" }}>
                {t.openEditor}
                <ArrowRight size={15} strokeWidth={2.4} />
              </Link>
            )}
          </div>
        </div>
      </section>

      {/* 4. Who is listening (Audience breakdown) */}
      <section className="analytics-sec">
        <h2 className="title-2 sec-title">{t.audienceTitle}</h2>
        <div className="analytics-grid">
          {/* Card 1: Room vs Ticket */}
          <div className="card audience-card">
            <div className="kpi-head">
              <span>{t.splitTitle}</span>
              <Ticket size={15} strokeWidth={2.2} />
            </div>
            {audienceTotal === 0 ? (
              <p className="subhead" style={{ marginTop: 12 }}>
                {t.noAudience}
              </p>
            ) : (
              <>
                <div
                  className="split-bar"
                  role="img"
                  aria-label={
                    demoCount > 0
                      ? `${t.room} ${roomPct}%, ${t.ticket} ${ticketPct}%, ${t.demo} ${demoPct}%`
                      : `${t.room} ${roomPct}%, ${t.ticket} ${ticketPct}%`
                  }
                >
                  {roomPct > 0 && <span className="split-room" style={{ width: `${roomPct}%` }} />}
                  {ticketPct > 0 && <span className="split-ticket" style={{ width: `${ticketPct}%` }} />}
                  {demoPct > 0 && (
                    <span
                      style={{
                        width: `${demoPct}%`,
                        background: "rgba(255, 255, 255, 0.28)",
                        borderRadius: roomPct === 0 && ticketPct === 0 ? 999 : "0 999px 999px 0",
                      }}
                    />
                  )}
                </div>
                <div className="split-legend">
                  <div>
                    <span className="split-dot room" />
                    <span>{t.room}</span>
                    <b className="num">{`${roomPct}%`}</b>
                    <small className="num">{nf(audience.liveRoomCount, lang)}</small>
                  </div>
                  <div>
                    <span className="split-dot ticket" />
                    <span>{t.ticket}</span>
                    <b className="num">{`${ticketPct}%`}</b>
                    <small className="num">{nf(audience.ticketCount, lang)}</small>
                  </div>
                  {demoCount > 0 && (
                    <div>
                      <span className="split-dot" style={{ background: "rgba(255, 255, 255, 0.38)" }} />
                      <span>{t.demo}</span>
                      <b className="num">{`${demoPct}%`}</b>
                      <small className="num">{nf(demoCount, lang)}</small>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          {/* Card 2: Top Moods */}
          <div className="card audience-card">
            <div className="kpi-head">
              <span>{t.moodsTitle}</span>
              <Sparkles size={15} strokeWidth={2.2} />
            </div>
            {audience.topMoods.length === 0 ? (
              <p className="subhead" style={{ marginTop: 12 }}>
                {t.noMoods}
              </p>
            ) : (
              <div className="mood-bars">
                {audience.topMoods.slice(0, 5).map((m) => (
                  <div key={m.mood} className="mood-bar">
                    <div className="mood-bar-head">
                      <span>{L.mood(m.mood, lang)}</span>
                      <b className="num">{`${Math.round(m.approvalPct)}%`}</b>
                    </div>
                    <div className="mood-bar-track">
                      <i style={{ width: `${Math.max(6, Math.round(m.approvalPct))}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Card 3: Returning listeners */}
          <div className="card audience-card">
            <div className="kpi-head">
              <span>{t.repeatTitle}</span>
              <Repeat2 size={15} strokeWidth={2.2} />
            </div>
            <div className="repeat-num-row">
              <b className="num">{nf(audience.repeatListenersCount, lang)}</b>
              <span className="chip chip-green num">{`${Math.round(audience.repeatRatePct)}% ${t.ofListeners}`}</span>
            </div>
            <p className="subhead" style={{ marginTop: 8 }}>
              {t.repeatSub}
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
