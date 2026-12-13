"use client";
// Ranking by fan votes with sample-size confidence (Wilson lower bound).
import { AlertCircle, Crown, Trophy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { Empty, Segmented } from "@/components/ui";
import { api } from "@/lib/api";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";
import type { DashboardTrackItem } from "@/shared/contracts";

type Origin = "all" | "live_room" | "ticket";
type TrackWithCover = DashboardTrackItem & { coverUrl?: string | null };

export default function TopPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const router = useRouter();
  const p = usePlayer();
  const [origin, setOrigin] = useState<Origin>("all");
  const q = useApi(`label:top:${origin}`, () => api.dashboardTracks({ mode: "triaged", dataOrigin: origin, enableAntiBias: false }), { refreshMs: 5000 });
  const min = q.data?.minListens ?? 5;
  const rows = useMemo(
    () =>
      ((q.data?.tracks ?? []) as TrackWithCover[])
        .filter((x) => x.moderation === "approved" && x.status === "ready")
        .sort((a, b) => Number(b.audience.qualifiedListens >= min) - Number(a.audience.qualifiedListens >= min) || b.audience.wilsonScore - a.audience.wilsonScore),
    [q.data, min],
  );

  const fmtPct = (v: number) => `${new Intl.NumberFormat(lang === "ro" ? "ro-RO" : "en-US").format(Math.round(v * 100))}%`;
  const subtitle =
    lang === "ro"
      ? "Clasament după voturile fanilor — rezultatele cu mai multe ascultări sunt mai sigure."
      : "Ranked by fan votes — songs with more listens carry higher confidence.";

  return (
    <div className="page">
      <PageHead
        title={t.nav.top}
        actions={
          <Segmented<Origin>
            value={origin}
            onChange={setOrigin}
            label={t.label.origin}
            options={[
              { value: "all", label: t.common.all },
              { value: "live_room", label: t.fan.room },
              { value: "ticket", label: t.label.tickets },
            ]}
          />
        }
      />
      <p className="subhead" style={{ marginTop: -12, marginBottom: 18 }}>
        {subtitle}
      </p>

      <div className="list-head top-row" style={{ cursor: "default" }} aria-hidden>
        <span>#</span>
        <span>{lang === "ro" ? "Piesă" : "Song"}</span>
        <span />
        <span className="r">{lang === "ro" ? "Rezultat" : "Result"}</span>
        <span className="r">{t.label.roomScore}</span>
      </div>

      {q.error && !q.data ? (
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {t.common.retry}
          </button>
        </Empty>
      ) : q.data && rows.length === 0 ? (
        <Empty
          icon={<Trophy strokeWidth={2.2} />}
          title={lang === "ro" ? "Nicio piesă în clasament încă" : "No ranked songs yet"}
          sub={
            origin !== "all"
              ? lang === "ro"
                ? "Încă nu există voturi pentru această sursă."
                : "No votes recorded for this source yet."
              : undefined
          }
        />
      ) : (
        <div className="list">
          {!q.data && Array.from({ length: 8 }, (_, i) => <div key={i} className="row skeleton-row" />)}
          {rows.map((x, i) => {
            const low = x.audience.qualifiedListens < min;
            const stage = x.liveStageDemand;
            const key = `t:${x.trackId}`;
            const on = p.key === key;
            const playing = on && p.playing;
            const likedLine =
              lang === "ro"
                ? `${t.label.likedOf}: ${x.audience.votes} din ${x.audience.qualifiedListens}`
                : `${x.audience.votes} of ${x.audience.qualifiedListens} liked`;
            const detailHref = `/dashboard/${x.trackId}?from=top`;
            return (
              <div
                key={x.trackId}
                className={`row top-row ${on ? "is-playing" : ""}`}
                role="link"
                tabIndex={0}
                onClick={() => router.push(detailHref)}
                onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && router.push(detailHref)}
              >
                <span className="rank">{i + 1}</span>
                <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                  <div style={{ position: "relative", width: 48, height: 48, flex: "none" }}>
                    <Cover seed={coverSeed(x.trackId)} src={x.coverUrl} size={48} radius={8} />
                    {x.audioUrl && (
                      <button
                        type="button"
                        aria-label={playing ? `${t.common.pause} ${x.title}` : `${t.common.play} ${x.title}`}
                        onKeyDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (on) engine.toggle();
                          else if (x.audioUrl)
                            engine.play(
                              key,
                              { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS },
                              { title: x.title, subtitle: x.artistName, cover: coverSeed(x.trackId), coverUrl: x.coverUrl },
                            );
                        }}
                        style={{
                          position: "absolute",
                          inset: 8,
                          width: 32,
                          height: 32,
                          borderRadius: "50%",
                          display: "grid",
                          placeItems: "center",
                          background: playing ? "var(--pink)" : "rgba(0,0,0,0.58)",
                          color: playing ? "#050505" : "#fff",
                        }}
                      >
                        {playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                      </button>
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div className="row-title ellipsis">{x.title}</div>
                    <div className="row-sub ellipsis">{x.artistName}</div>
                  </div>
                </div>
                <div className="tags-cell chips" style={{ gap: 6 }}>
                  {stage && stage.stageWins > 0 && (
                    <span className="chip chip-gold">
                      <Crown strokeWidth={2.4} />
                      {stage.lastWonStage ? `${t.label.stageWin} · ${L.stage(stage.lastWonStage, lang)}` : t.label.stageWin}
                    </span>
                  )}
                  {low && <span className="chip">{t.label.lowData}</span>}
                </div>
                <div className="listens row-sub num" style={{ textAlign: "right", lineHeight: 1.25 }} title={likedLine}>
                  {lang === "ro" ? (
                    <>
                      <span style={{ display: "block", fontSize: 11, color: "var(--label-3)" }}>{t.label.likedOf}:</span>
                      <span>{`${x.audience.votes} din ${x.audience.qualifiedListens}`}</span>
                    </>
                  ) : (
                    <>
                      <span style={{ display: "block" }}>{`${x.audience.votes} of ${x.audience.qualifiedListens}`}</span>
                      <span style={{ display: "block", fontSize: 11, color: "var(--label-3)" }}>liked</span>
                    </>
                  )}
                </div>
                <div className="wscore">
                  <b className={low ? "dim" : ""}>{fmtPct(x.audience.wilsonScore)}</b>
                  <div className="wbar">
                    <i style={{ transform: `scaleX(${x.audience.wilsonScore})` }} />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
