"use client";
// Live screen for the booth/stand laptop: QR -> /q/stand (real scan tracking), live counters, 60-min sparkline, top QR locations, and Top 3 leaders.
import { AlertCircle, Maximize2, Minimize2, QrCode } from "lucide-react";
import Link from "next/link";
import QRCode from "qrcode";
import { useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PageHead } from "@/components/Shell";
import { Empty, useCountUp } from "@/components/ui";
import { api } from "@/lib/api";
import { usePublicOrigin } from "@/lib/origin";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";
import type { DashboardTrackItem } from "@/shared/contracts";

type TrackWithCover = DashboardTrackItem & { coverUrl?: string | null };

const T = {
  ro: {
    scansToday: "Scanări QR azi",
    uniqueSub: (n: string) => `${n} oameni unici`,
    votes: "Voturi",
    activeTickets: "Bilete active",
    sparkTitle: "Scanări ultimele 60 min",
    sparkHour: (n: string) => `${n} în ultima oră`,
    topQrTitle: "Cele mai scanate locuri QR",
    noQrYet: "Încă nu există scanări înregistrate.",
    leadersTitle: "Top 3 acum",
    likedOf: (v: number, q: number) => `Le-a plăcut: ${v} din ${q}`,
    roomScore: "Scor public",
    noLeaders: "Încă nu sunt destule voturi pentru clasament.",
    exitFull: "Ieși din ecran complet",
    manageQr: "Bilete & QR",
  },
  en: {
    scansToday: "QR scans today",
    uniqueSub: (n: string) => `${n} unique visitors`,
    votes: "Votes",
    activeTickets: "Active tickets",
    sparkTitle: "Scans last 60 min",
    sparkHour: (n: string) => `${n} in the last hour`,
    topQrTitle: "Top QR locations",
    noQrYet: "No QR scans recorded yet.",
    leadersTitle: "Top 3 now",
    likedOf: (v: number, q: number) => `Liked: ${v} of ${q}`,
    roomScore: "Crowd score",
    noLeaders: "Not enough votes for leaders yet.",
    exitFull: "Exit fullscreen",
    manageQr: "Tickets & QR",
  },
};

export default function RadarPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const tt = T[lang];
  const box = useRef<HTMLDivElement>(null);
  const origin = usePublicOrigin();
  const [qrSvg, setQrSvg] = useState("");
  const [full, setFull] = useState(false);

  const metrics = useApi("label:metrics", api.metrics, { refreshMs: 3000 });
  const tracks = useApi("label:radar", () => api.dashboardTracks({ mode: "triaged", enableAntiBias: false }), { refreshMs: 3000 });

  const url = origin ? `${origin}/q/stand` : "";

  useEffect(() => {
    if (!url) return;
    QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then(setQrSvg)
      .catch(() => setQrSvg(""));
  }, [url]);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const list = (tracks.data?.tracks ?? []) as TrackWithCover[];
  const totalVotes = useMemo(() => list.reduce((sum, x) => sum + x.audience.votes, 0), [list]);

  const leaders = useMemo(
    () =>
      [...list]
        .filter((x) => x.moderation === "approved" && x.audience.qualifiedListens >= (tracks.data?.minListens ?? 5))
        .sort((a, b) => b.audience.wilsonScore - a.audience.wilsonScore)
        .slice(0, 3),
    [list, tracks.data?.minListens],
  );

  const qrMetrics = metrics.data?.qr;
  const scansToday = useCountUp(qrMetrics?.scansToday ?? 0);
  const uniqueToday = useCountUp(qrMetrics?.uniqueToday ?? 0);
  const votes = useCountUp(totalVotes);
  const activeTickets = useCountUp(metrics.data?.activeTickets ?? qrMetrics?.activeTickets ?? 0);

  const buckets = useMemo(() => {
    const raw = qrMetrics?.per5min;
    return Array.isArray(raw) && raw.length === 12 ? raw : Array<number>(12).fill(0);
  }, [qrMetrics?.per5min]);
  const maxBucket = useMemo(() => buckets.reduce((m, n) => Math.max(m, n), 0), [buckets]);
  const hourTotal = useMemo(() => buckets.reduce((s, n) => s + n, 0), [buckets]);

  const topLocations = useMemo(
    () => [...(qrMetrics?.byCode ?? [])].sort((a, b) => b.scansToday - a.scansToday || b.uniqueToday - a.uniqueToday).slice(0, 5),
    [qrMetrics?.byCode],
  );

  const fmt = (n: number) => new Intl.NumberFormat(lang === "ro" ? "ro-RO" : "en-US").format(n);
  const toggleFullscreen = () => (document.fullscreenElement ? void document.exitFullscreen() : void box.current?.requestFullscreen?.());

  if (metrics.error && tracks.error && !metrics.data && !tracks.data) {
    return (
      <div className="page">
        <PageHead title={t.nav.radar} />
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={metrics.error.message || tracks.error.message}>
          <button
            type="button"
            className="btn btn-gray"
            onClick={() => {
              void metrics.reload();
              void tracks.reload();
            }}
          >
            {t.common.retry}
          </button>
        </Empty>
      </div>
    );
  }

  return (
    <div className="page">
      <PageHead
        title={t.nav.radar}
        actions={
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Link href="/dashboard/access" className="btn btn-gray btn-sm">
              <QrCode size={15} strokeWidth={2.2} />
              <span className="btn-label">{tt.manageQr}</span>
            </Link>
            <button
              type="button"
              className="btn btn-gray btn-sm"
              aria-label={full ? tt.exitFull : t.label.fullscreen}
              title={full ? tt.exitFull : t.label.fullscreen}
              onClick={toggleFullscreen}
            >
              {full ? <Minimize2 size={15} strokeWidth={2.4} /> : <Maximize2 size={15} strokeWidth={2.4} />}
              <span className="btn-label">{t.label.fullscreen}</span>
            </button>
          </div>
        }
      />

      <div className="radar-wrap" ref={box} style={full ? { position: "relative" } : undefined}>
        {full && (
          <button
            type="button"
            className="btn btn-gray"
            aria-label={tt.exitFull}
            title={tt.exitFull}
            onClick={toggleFullscreen}
            style={{ position: "fixed", top: 20, right: 20, zIndex: 50 }}
          >
            <Minimize2 strokeWidth={2.4} />
            <span>{tt.exitFull}</span>
          </button>
        )}

        <div className="radar">
          <div className="card qr-card">
            <div className="title-2">{t.label.scan}</div>
            <div className="qr" dangerouslySetInnerHTML={{ __html: qrSvg }} aria-label={url} role="img" />
            <div className="url num">{url.replace(/^https?:\/\//, "")}</div>
          </div>

          <div className="radar-right">
            <div className="radar-stats-3">
              <div className="card live-num">
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="nav-live" style={{ margin: 0 }} />
                  {tt.scansToday}
                </span>
                <b>{fmt(scansToday)}</b>
                <small className="kpi-sub num">{tt.uniqueSub(fmt(uniqueToday))}</small>
              </div>
              <div className="card live-num">
                <span className="eyebrow">{tt.votes}</span>
                <b>{fmt(votes)}</b>
              </div>
              <div className="card live-num">
                <span className="eyebrow">{tt.activeTickets}</span>
                <b>{fmt(activeTickets)}</b>
              </div>
            </div>

            <div className="card" style={{ padding: "18px 20px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <span className="eyebrow">{tt.sparkTitle}</span>
                <span className="subhead num" style={{ fontSize: 13 }}>
                  {tt.sparkHour(fmt(hourTotal))}
                </span>
              </div>
              <div className="sparkline" role="img" aria-label={`${tt.sparkTitle}: ${tt.sparkHour(fmt(hourTotal))}`}>
                {buckets.map((n, idx) => {
                  const pct = maxBucket > 0 ? Math.max(n > 0 ? 12 : 6, Math.round((n / maxBucket) * 100)) : 8;
                  return (
                    <span
                      key={idx}
                      className={`spark-bar ${n > 0 ? "is-active" : ""}`}
                      style={{ height: `${pct}%` }}
                      title={`${fmt(n)}`}
                    />
                  );
                })}
              </div>

              <div style={{ marginTop: 14 }}>
                <div className="eyebrow" style={{ marginBottom: 8 }}>
                  {tt.topQrTitle}
                </div>
                {topLocations.length === 0 ? (
                  <p className="subhead" style={{ fontSize: 13 }}>
                    {tt.noQrYet}
                  </p>
                ) : (
                  <div className="chips">
                    {topLocations.map((loc) => (
                      <span key={loc.id} className="chip num">
                        {loc.label}
                        <b>{fmt(loc.scansToday)}</b>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="card leaders">
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "10px 10px 4px" }}>
                <span className="eyebrow">{tt.leadersTitle}</span>
                <span className="dim" style={{ fontSize: 12 }}>
                  {tt.roomScore}
                </span>
              </div>
              {tracks.data && leaders.length === 0 ? (
                <p className="subhead" style={{ padding: "12px 10px" }}>
                  {tt.noLeaders}
                </p>
              ) : (
                leaders.map((x, i) => (
                  <Link key={x.trackId} href={`/dashboard/${x.trackId}?from=radar`} className="leader">
                    <span className="rank" style={{ color: "var(--label)" }}>
                      {i + 1}
                    </span>
                    <Cover seed={coverSeed(x.trackId)} src={x.coverUrl} size={44} radius={8} />
                    <div style={{ minWidth: 0 }}>
                      <div className="headline ellipsis">{x.title}</div>
                      <div className="row-sub ellipsis">{x.artistName}</div>
                      <div className="row-sub num" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
                        {tt.likedOf(x.audience.votes, x.audience.qualifiedListens)}
                      </div>
                    </div>
                    <span className="headline num">{`${fmt(Math.round(x.audience.wilsonScore * 100))}%`}</span>
                  </Link>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
