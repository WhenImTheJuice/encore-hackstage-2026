"use client";
// Ranking by the Wilson lower bound (95%) from the real audience: 3/3 never beats 45/50.
import { Crown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { PageHead } from "@/components/Shell";
import { Segmented } from "@/components/ui";
import { api } from "@/lib/api";
import { useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";

type Origin = "all" | "live_room" | "ticket";

export default function TopPage() {
  const t = useCopy();
  const router = useRouter();
  const [origin, setOrigin] = useState<Origin>("all");
  const q = useApi(`label:top:${origin}`, () => api.dashboardTracks({ mode: "triaged", dataOrigin: origin, enableAntiBias: false }), { refreshMs: 5000 });
  const min = q.data?.minListens ?? 5;
  const rows = useMemo(
    () =>
      (q.data?.tracks ?? [])
        .filter((x) => x.moderation === "approved" && x.status === "ready")
        .sort((a, b) => Number(b.audience.qualifiedListens >= min) - Number(a.audience.qualifiedListens >= min) || b.audience.wilsonScore - a.audience.wilsonScore),
    [q.data, min],
  );

  return (
    <div className="page">
      <PageHead
        title={t.nav.top}
        actions={
          <Segmented<Origin>
            value={origin}
            onChange={setOrigin}
            label="Origin"
            options={[
              { value: "all", label: t.common.all },
              { value: "live_room", label: t.fan.room },
              { value: "ticket", label: t.label.tickets },
            ]}
          />
        }
      />
      <div className="list">
        {!q.data && Array.from({ length: 8 }, (_, i) => <div key={i} className="row skeleton-row" />)}
        {rows.map((x, i) => {
          const low = x.audience.qualifiedListens < min;
          const stage = x.liveStageDemand;
          return (
            <div key={x.trackId} className="row top-row" role="link" tabIndex={0} onClick={() => router.push(`/dashboard/${x.trackId}`)} onKeyDown={(e) => e.key === "Enter" && router.push(`/dashboard/${x.trackId}`)}>
              <span className="rank">{i + 1}</span>
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                <Cover seed={coverSeed(x.trackId)} size={48} radius={8} />
                <div style={{ minWidth: 0 }}>
                  <div className="row-title ellipsis">{x.title}</div>
                  <div className="row-sub ellipsis">{x.artistName}</div>
                </div>
              </div>
              <div className="tags-cell chips" style={{ gap: 6 }}>
                {stage && stage.stageWins > 0 && (
                  <span className="chip chip-gold">
                    <Crown strokeWidth={2.4} />
                    {t.label.stageWin}
                  </span>
                )}
                {low && <span className="chip">{t.label.lowData}</span>}
              </div>
              <div className="listens row-sub num" style={{ textAlign: "right" }}>
                {`${x.audience.votes}/${x.audience.qualifiedListens}`}
              </div>
              <div className="wscore">
                <b className={low ? "dim" : ""}>{`${(x.audience.wilsonScore * 100).toFixed(1).replace(".", ",")}%`}</b>
                <div className="wbar">
                  <i style={{ transform: `scaleX(${x.audience.wilsonScore})` }} />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
