"use client";
// Live screen for the laptop facing the aisle: QR to /vote, live QR scans, votes, and leaders.
import { AlertCircle, Maximize2, Minimize2 } from "lucide-react";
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
import type { DashboardMetricsResponse, DashboardTrackItem } from "@/shared/contracts";

type TrackWithCover = DashboardTrackItem & { coverUrl?: string | null };
type MetricsWithQr = DashboardMetricsResponse & { qr?: { scansToday?: number } };

export default function RadarPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const box = useRef<HTMLDivElement>(null);
  const origin = usePublicOrigin();
  const [qr, setQr] = useState("");
  const [full, setFull] = useState(false);
  const metrics = useApi("label:metrics", api.metrics, { refreshMs: 3000 });
  const tracks = useApi("label:radar", () => api.dashboardTracks({ mode: "triaged", enableAntiBias: false }), { refreshMs: 3000 });
  const url = origin ? `${origin}/vote` : "";

  useEffect(() => {
    if (!url) return;
    QRCode.toString(url, { type: "svg", margin: 0, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then(setQr)
      .catch(() => setQr(""));
  }, [url]);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === box.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  const list = (tracks.data?.tracks ?? []) as TrackWithCover[];
  const totals = useMemo(
    () => list.reduce((a, x) => ({ listens: a.listens + x.audience.qualifiedListens, votes: a.votes + x.audience.votes }), { listens: 0, votes: 0 }),
    [list],
  );
  const leaders = useMemo(
    () =>
      [...list]
        .filter((x) => x.moderation === "approved" && x.audience.qualifiedListens >= (tracks.data?.minListens ?? 5))
        .sort((a, b) => b.audience.wilsonScore - a.audience.wilsonScore)
        .slice(0, 3),
    [list, tracks.data?.minListens],
  );
  const metricsWithQr = metrics.data as MetricsWithQr | undefined;
  const qrScans = useCountUp(metricsWithQr?.qr?.scansToday ?? metricsWithQr?.totalQualifiedListens ?? totals.listens);
  const votes = useCountUp(totals.votes);
  const fmt = (n: number) => new Intl.NumberFormat(lang === "ro" ? "ro-RO" : "en-US").format(n);
  const toggleFullscreen = () => (document.fullscreenElement ? void document.exitFullscreen() : void box.current?.requestFullscreen?.());
  const exitLabel = lang === "ro" ? "Ieși din ecran complet" : "Exit fullscreen";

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
          <button type="button" className="btn btn-gray" aria-label={full ? exitLabel : t.label.fullscreen} title={full ? exitLabel : t.label.fullscreen} onClick={toggleFullscreen}>
            {full ? <Minimize2 strokeWidth={2.4} /> : <Maximize2 strokeWidth={2.4} />}
            <span className="btn-label">{t.label.fullscreen}</span>
          </button>
        }
      />
      <div className="radar-wrap" ref={box} style={full ? { position: "relative" } : undefined}>
        {full && (
          <button
            type="button"
            className="btn btn-gray"
            aria-label={exitLabel}
            title={exitLabel}
            onClick={toggleFullscreen}
            style={{ position: "fixed", top: 20, right: 20, zIndex: 50 }}
          >
            <Minimize2 strokeWidth={2.4} />
            <span>{exitLabel}</span>
          </button>
        )}
        <div className="radar">
          <div className="card qr-card">
            <div className="title-2">{t.label.scan}</div>
            <div className="qr" dangerouslySetInnerHTML={{ __html: qr }} aria-label={url} role="img" />
            <div className="url num">{url.replace(/^https?:\/\//, "")}</div>
          </div>

          <div className="radar-right">
            <div className="live-nums">
              <div className="card live-num">
                <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <span className="nav-live" style={{ margin: 0 }} />
                  {t.label.qrScans}
                </span>
                <b>{fmt(qrScans)}</b>
              </div>
              <div className="card live-num">
                <span className="eyebrow">{t.label.votes}</span>
                <b>{fmt(votes)}</b>
              </div>
            </div>

            <div className="card leaders">
              <div className="eyebrow" style={{ padding: "10px 10px 4px" }}>
                {t.label.leaders}
              </div>
              {tracks.data && leaders.length === 0 ? (
                <p className="subhead" style={{ padding: "12px 10px" }}>
                  {lang === "ro" ? "Încă nu sunt destule voturi pentru clasament." : "Not enough votes for leaders yet."}
                </p>
              ) : (
                leaders.map((x, i) => (
                  <Link key={x.trackId} href={`/dashboard/${x.trackId}?from=top`} className="leader">
                    <span className="rank" style={{ color: "var(--label)" }}>
                      {i + 1}
                    </span>
                    <Cover seed={coverSeed(x.trackId)} src={x.coverUrl} size={44} radius={8} />
                    <div style={{ minWidth: 0 }}>
                      <div className="headline ellipsis">{x.artistName}</div>
                      <div className="row-sub ellipsis">{x.title}</div>
                    </div>
                    <span className="subhead num">{`${fmt(Math.round(x.audience.wilsonScore * 100))}%`}</span>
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
