"use client";
import Link from "next/link";
// Human moderation: flagged or unsure tracks wait here before reaching the public feed.
import { Check, ChevronRight } from "lucide-react";
import { useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { AiPill, Empty, toast } from "@/components/ui";
import { api } from "@/lib/api";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";

export default function ReviewPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const q = useApi("label:review", () => api.dashboardTracks({ mode: "unsorted", enableAntiBias: false }), { refreshMs: 10000 });
  const [leaving, setLeaving] = useState<string[]>([]);
  const pending = (q.data?.tracks ?? []).filter((x) => x.moderation === "pending");

  const decide = async (id: string, ok: boolean) => {
    setLeaving((l) => [...l, id]);
    if (p.key === `t:${id}`) engine.stop();
    try {
      await api.moderate(id, ok ? "approved" : "rejected");
      window.dispatchEvent(new Event("encore:moderated"));
      toast(ok ? t.label.approved : t.label.rejected);
      setTimeout(() => {
        void q.reload();
        setLeaving((l) => l.filter((x) => x !== id));
      }, 320);
    } catch {
      setLeaving((l) => l.filter((x) => x !== id));
      toast(t.common.error);
    }
  };

  return (
    <div className="page">
      <PageHead title={t.nav.review} />
      {q.data && pending.length === 0 ? (
        <Empty icon={<Check strokeWidth={2.6} />} title={t.label.allClear} />
      ) : (
        <div>
          {!q.data && <div className="card" style={{ height: 90 }} aria-busy />}
          {pending.map((x) => {
            const key = `t:${x.trackId}`;
            const on = p.key === key;
            const flags = x.analysis?.content_flags ?? [];
            return (
              <div key={x.trackId} className={`card review-card ${leaving.includes(x.trackId) ? "leaving" : ""}`}>
                <div className="cover-wrap">
                  <Cover seed={coverSeed(x.trackId)} size={56} radius={8} />
                  <button
                    className={`play-circle ${on ? "on" : ""}`}
                    disabled={!x.audioUrl}
                    aria-label={on && p.playing ? t.common.pause : t.common.play}
                    onClick={() =>
                      on ? engine.toggle() : x.audioUrl && engine.play(key, { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS }, { title: x.title, subtitle: x.artistName, cover: coverSeed(x.trackId) })
                    }
                  >
                    {on && p.playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                  </button>
                </div>
                <div style={{ minWidth: 0 }}>
                  <Link href={`/dashboard/${x.trackId}`} className="headline ellipsis review-title" title={lang === "ro" ? "Toate detaliile" : "Every detail"}>
                    {x.title}
                    <ChevronRight size={16} strokeWidth={2.6} />
                  </Link>
                  <div className="row-sub ellipsis">{`${x.artistName} · ${L.genre(x.analysis?.effectiveGenre, lang)}`}</div>
                  <div className="chips" style={{ marginTop: 8, gap: 6 }}>
                    {flags.map((f) => (
                      <span key={f} className="chip chip-red">
                        {L.flag(f, lang)}
                      </span>
                    ))}
                    {x.analysis?.confidence === "low" && <span className="chip chip-gold">{t.flags.unsure}</span>}
                    {(flags.length > 0 || x.analysis?.confidence === "low") && <AiPill />}
                  </div>
                </div>
                <div className="acts">
                  <button className="btn btn-gray" onClick={() => void decide(x.trackId, false)}>
                    {t.label.reject}
                  </button>
                  <button className="btn btn-primary" onClick={() => void decide(x.trackId, true)}>
                    {t.label.approve}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
