"use client";
// Live screen for the laptop facing the aisle: QR to /vote, live counters, leaders, real cost.
import { Maximize2, Minimize2 } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PageHead } from "@/components/Shell";
import { useCountUp } from "@/components/ui";
import { api } from "@/lib/api";
import { usePublicOrigin } from "@/lib/origin";
import { useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";

const money = (v: number, digits = 2) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);

export default function RadarPage() {
  const t = useCopy();
  const box = useRef<HTMLDivElement>(null);
  const origin = usePublicOrigin();
  const [qr, setQr] = useState("");
  const [full, setFull] = useState(false);
  const [volume, setVolume] = useState(3000);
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

  const list = tracks.data?.tracks ?? [];
  const totals = useMemo(() => list.reduce((a, x) => ({ listens: a.listens + x.audience.qualifiedListens, votes: a.votes + x.audience.votes }), { listens: 0, votes: 0 }), [list]);
  const leaders = useMemo(
    () =>
      [...list]
        .filter((x) => x.moderation === "approved" && x.audience.qualifiedListens >= (tracks.data?.minListens ?? 5))
        .sort((a, b) => b.audience.wilsonScore - a.audience.wilsonScore)
        .slice(0, 3),
    [list, tracks.data?.minListens],
  );
  const listens = useCountUp(metrics.data?.totalQualifiedListens ?? totals.listens);
  const votes = useCountUp(totals.votes);
  const fmt = (n: number) => new Intl.NumberFormat("ro-RO").format(n);
  const pct = ((volume - 500) / (10000 - 500)) * 100;
  const m = metrics.data;
  const perTrack = m?.avgCostUsd ?? 0;

  return (
    <div className="page">
      <PageHead
        title={t.nav.radar}
        actions={
          <button className="btn btn-gray" aria-label={t.label.fullscreen} title={t.label.fullscreen} onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void box.current?.requestFullscreen?.())}>
            {full ? <Minimize2 strokeWidth={2.4} /> : <Maximize2 strokeWidth={2.4} />}
            <span className="btn-label">{t.label.fullscreen}</span>
          </button>
        }
      />
      <div className="radar-wrap" ref={box}>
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
                  {t.common.listens}
                </span>
                <b>{fmt(listens)}</b>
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
              {leaders.map((x, i) => (
                <div key={x.trackId} className="leader">
                  <span className="rank" style={{ color: "var(--label)" }}>
                    {i + 1}
                  </span>
                  <Cover seed={coverSeed(x.trackId)} size={44} radius={8} />
                  <div style={{ minWidth: 0 }}>
                    <div className="headline ellipsis">{x.artistName}</div>
                    <div className="row-sub ellipsis">{x.title}</div>
                  </div>
                  <span className="subhead num">{`${Math.round(x.audience.wilsonScore * 100)}%`}</span>
                </div>
              ))}
            </div>

            <div className="card cost">
              <div>
                <div className="eyebrow">{t.label.cost}</div>
                <div className="val">{money(perTrack, 4)}</div>
                <div className="subhead">{t.label.perTrack}</div>
              </div>
              <div>
                <div className="eyebrow">{t.label.latency}</div>
                <div className="val num">{m ? `${(m.medianLatencyMs / 1000).toFixed(1).replace(".", ",")} s` : "—"}</div>
                <div className="subhead">{m?.aiRuntimeLabel ?? t.label.perTrack}</div>
              </div>
              <div className="slider">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12 }}>
                  <span className="subhead num">{`${fmt(volume)} ${t.label.tracksPerMonth}`}</span>
                  <span className="val" style={{ fontSize: 22 }}>
                    {money(volume * perTrack)}
                    <span className="subhead" style={{ marginLeft: 6 }}>
                      {t.label.perMonth}
                    </span>
                  </span>
                </div>
                <input
                  className="range"
                  type="range"
                  min={500}
                  max={10000}
                  step={500}
                  value={volume}
                  aria-label={t.label.tracksPerMonth}
                  onChange={(e) => setVolume(Number(e.target.value))}
                  style={{ "--p": `${pct}%` } as React.CSSProperties}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
