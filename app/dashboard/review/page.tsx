"use client";
// Human moderation: flagged or unsure tracks wait here before reaching the public feed.
import { AlertCircle, Check, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { Empty, Sheet, toast } from "@/components/ui";
import { api, ensureRole, req } from "@/lib/api";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";
import type { DashboardTrackItem } from "@/shared/contracts";

type TrackWithCover = DashboardTrackItem & { coverUrl?: string | null };

export default function ReviewPage() {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const q = useApi("label:review", () => api.dashboardTracks({ mode: "unsorted", enableAntiBias: false }), { refreshMs: 10000 });
  const [leaving, setLeaving] = useState<string[]>([]);
  const [rejectTarget, setRejectTarget] = useState<TrackWithCover | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  const pending = ((q.data?.tracks ?? []) as TrackWithCover[]).filter((x) => x.moderation === "pending");

  const decide = async (id: string, ok: boolean, reason?: string) => {
    if (leaving.includes(id)) return;
    setLeaving((l) => [...l, id]);
    if (p.key === `t:${id}`) engine.stop();
    try {
      const trimmed = reason?.trim();
      if (trimmed) {
        await ensureRole("label")
          .catch(() => undefined)
          .then(() => req<unknown>("POST", `/api/dashboard/tracks/${id}/moderate`, { moderation: ok ? "approved" : "rejected", reason: trimmed }));
      } else {
        await api.moderate(id, ok ? "approved" : "rejected");
      }
      window.dispatchEvent(new Event("encore:moderated"));
      toast(ok ? t.label.approved : t.label.rejected, ok ? "ok" : "err");
      if (!ok) {
        setRejectTarget(null);
        setRejectReason("");
      }
      setTimeout(() => {
        void q.reload();
        setLeaving((l) => l.filter((x) => x !== id));
      }, 320);
    } catch {
      setLeaving((l) => l.filter((x) => x !== id));
      toast(t.common.error, "err");
    }
  };

  const confirmBusy = rejectTarget ? leaving.includes(rejectTarget.trackId) : false;

  return (
    <div className="page">
      <PageHead title={t.nav.review} />
      {q.error && !q.data ? (
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {t.common.retry}
          </button>
        </Empty>
      ) : q.data && pending.length === 0 ? (
        <Empty icon={<Check strokeWidth={2.6} />} title={t.label.allClear} />
      ) : (
        <div>
          {!q.data && <div className="card" style={{ height: 90 }} aria-busy />}
          {pending.map((x) => {
            const key = `t:${x.trackId}`;
            const on = p.key === key;
            const busy = leaving.includes(x.trackId);
            const flags = x.analysis?.content_flags ?? [];
            return (
              <div key={x.trackId} className={`card review-card ${busy ? "leaving" : ""}`}>
                <div className="cover-wrap">
                  <Cover seed={coverSeed(x.trackId)} src={x.coverUrl} size={56} radius={8} />
                  <button
                    type="button"
                    className={`play-circle ${on ? "on" : ""}`}
                    style={{ opacity: 1 }}
                    disabled={!x.audioUrl}
                    aria-label={on && p.playing ? t.common.pause : t.common.play}
                    onClick={() =>
                      on
                        ? engine.toggle()
                        : x.audioUrl &&
                          engine.play(
                            key,
                            { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS },
                            { title: x.title, subtitle: x.artistName, cover: coverSeed(x.trackId), coverUrl: x.coverUrl },
                          )
                    }
                  >
                    {on && p.playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                  </button>
                </div>
                <div style={{ minWidth: 0 }}>
                  <Link href={`/dashboard/${x.trackId}?from=review`} className="headline ellipsis review-title" title={t.label.allDetails}>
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
                    {(flags.length > 0 || x.analysis?.confidence === "low") && (
                      <>
                        <span className="chip chip-gold">
                          {lang === "ro" ? "Verificare necesară" : "Needs review"}
                        </span>
                        <span className="dim" style={{ fontSize: 11, alignSelf: "center" }}>
                          {lang === "ro" ? "Analiză automată AI" : "Automated AI check"}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="acts">
                  <button
                    type="button"
                    className="btn btn-gray"
                    disabled={busy}
                    onClick={() => {
                      setRejectReason("");
                      setRejectTarget(x);
                    }}
                  >
                    {t.label.reject}
                  </button>
                  <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide(x.trackId, true)}>
                    {busy ? <span className="spin" /> : t.label.approve}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Sheet
        open={Boolean(rejectTarget)}
        onClose={() => {
          if (confirmBusy) return;
          setRejectTarget(null);
          setRejectReason("");
        }}
        title={lang === "ro" ? "Respingi piesa?" : "Reject song?"}
      >
        {rejectTarget && (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void decide(rejectTarget.trackId, false, rejectReason);
            }}
          >
            <p className="subhead">
              {lang === "ro"
                ? `«${rejectTarget.title}» (${rejectTarget.artistName}) nu va ajunge în Ascultă.`
                : `“${rejectTarget.title}” (${rejectTarget.artistName}) will not enter Listen.`}
            </p>
            <label className="lbl-field">
              <span>{lang === "ro" ? "Motiv (opțional)" : "Reason (optional)"}</span>
              <textarea
                className="field"
                rows={3}
                maxLength={300}
                placeholder={lang === "ro" ? "ex. Drepturi neconfirmate sau calitate audio slabă" : "e.g. Unclear rights or poor audio quality"}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
              />
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-gray"
                disabled={confirmBusy}
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason("");
                }}
              >
                {t.common.cancel}
              </button>
              <button type="submit" className="btn btn-pink" disabled={confirmBusy}>
                {confirmBusy ? <span className="spin" /> : t.label.reject}
              </button>
            </div>
          </form>
        )}
      </Sheet>
    </div>
  );
}
