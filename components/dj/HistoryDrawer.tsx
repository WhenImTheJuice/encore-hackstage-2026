"use client";
// Past stage break rounds drawer: winner, votes, mode, played tracks, Relaunch & CSV setlist export.
import { Crown, Download, History, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Empty, Sheet, toast } from "@/components/ui";
import { api, ensureRole, type ApiError } from "@/lib/api";
import { count, L } from "@/lib/labels";
import { useAppState, useCopy } from "@/lib/store";
import type { BreakStageName } from "@/shared/taxonomy";

interface HistoryTrackItem {
  title: string;
  artistName: string;
  status?: string;
}

interface HistoryRound {
  id: string;
  stageName: BreakStageName;
  question: string;
  status: "active" | "closed" | "cancelled";
  mode?: "single" | "playlist";
  totalVotes: number;
  closedAt?: string | null;
  startsAt?: string;
  winnerTrackId?: string | null;
  winnerTitle?: string | null;
  winnerArtist?: string | null;
  winner?: { title: string; artistName: string } | null;
  tracksPlayed?: HistoryTrackItem[];
  queue?: HistoryTrackItem[];
  options?: { trackId: string; title: string; artistName: string; votes: number }[];
}

function normalizeHistory(raw: unknown): HistoryRound[] {
  if (Array.isArray(raw)) return raw as HistoryRound[];
  if (raw && typeof raw === "object") {
    const obj = raw as { items?: unknown; polls?: unknown; history?: unknown };
    if (Array.isArray(obj.items)) return obj.items as HistoryRound[];
    if (Array.isArray(obj.polls)) return obj.polls as HistoryRound[];
    if (Array.isArray(obj.history)) return obj.history as HistoryRound[];
  }
  return [];
}

function formatWhen(iso: string | null | undefined, lang: "ro" | "en") {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(lang === "en" ? "en-US" : "ro-RO", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function HistoryDrawer({
  open,
  onClose,
  stage,
  onRelaunched,
}: {
  open: boolean;
  onClose: () => void;
  stage: BreakStageName;
  onRelaunched: () => void;
}) {
  const t = useCopy();
  const { lang } = useAppState();
  const ro = lang === "ro";

  const [items, setItems] = useState<HistoryRound[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [csvId, setCsvId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await api.djHistory(stage);
      setItems(normalizeHistory(res));
    } catch (e) {
      setErr((e as ApiError).message || t.common.error);
    } finally {
      setLoading(false);
    }
  }, [stage, t.common.error]);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const relaunch = async (pollId: string) => {
    setBusyId(pollId);
    try {
      await api.djRelaunch(pollId);
      toast(ro ? "Runda a fost pornită din nou." : "Round relaunched.");
      onRelaunched();
      onClose();
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setBusyId(null);
    }
  };

  const downloadSetlist = async (pollId: string) => {
    setCsvId(pollId);
    try {
      await ensureRole("label");
      const res = await fetch(`/api/dj/break-polls/${pollId}/setlist.csv`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!res.ok) throw new Error(ro ? "Exportul setlist-ului a eșuat." : "Setlist download failed.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const slug = stage.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      a.download = `setlist-${slug}-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast(ro ? "Setlist descărcat" : "Setlist downloaded");
    } catch (e) {
      toast((e as Error).message || t.common.error, "err");
    } finally {
      setCsvId(null);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`${ro ? "Istoric" : "History"} · ${L.stage(stage, lang)}`}
      width={560}
    >
      {loading ? (
        <div style={{ display: "grid", gap: 10 }}>
          {[0, 1, 2].map((n) => (
            <div key={n} className="card skel" style={{ height: 108 }} />
          ))}
        </div>
      ) : err ? (
        <Empty icon={<History size={24} />} title={t.common.error} sub={err}>
          <button type="button" className="btn btn-gray btn-sm" onClick={() => void load()}>
            {t.common.retry}
          </button>
        </Empty>
      ) : !items || items.length === 0 ? (
        <Empty
          icon={<History size={24} />}
          title={ro ? "Nicio rundă încă" : "No past rounds yet"}
          sub={
            ro
              ? "Rundele închise pe această scenă apar aici, cu export de setlist."
              : "Completed rounds on this stage appear here with CSV setlist export."
          }
        />
      ) : (
        <div style={{ display: "grid", gap: 12, maxHeight: "68vh", overflowY: "auto" }}>
          {items.map((item) => {
            const winnerFromOpt =
              item.winnerTrackId && item.options
                ? item.options.find((o) => o.trackId === item.winnerTrackId)
                : null;
            const winnerTitle = item.winner?.title ?? item.winnerTitle ?? winnerFromOpt?.title ?? null;
            const winnerArtist = item.winner?.artistName ?? item.winnerArtist ?? winnerFromOpt?.artistName ?? null;
            const showWinner = item.status === "closed" && item.totalVotes > 0 && Boolean(winnerTitle);
            const played = (item.tracksPlayed ?? item.queue?.filter((q) => q.status === "played" || q.status === "playing") ?? []);
            const when = formatWhen(item.closedAt ?? item.startsAt, lang);

            return (
              <div key={item.id} className="card" style={{ padding: 14, display: "grid", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <div className="chips">
                    <span className="chip" style={{ height: 22 }}>
                      {item.mode === "playlist"
                        ? ro
                          ? "Playlist"
                          : "Playlist"
                        : ro
                          ? "O piesă"
                          : "One song"}
                    </span>
                    {item.status === "cancelled" && (
                      <span className="chip" style={{ height: 22, color: "var(--label-3)" }}>
                        {ro ? "Anulată" : "Cancelled"}
                      </span>
                    )}
                    <span className="chip num" style={{ height: 22 }}>
                      {count(item.totalVotes, "votes", lang)}
                    </span>
                  </div>
                  {when && <span className="footnote num">{when}</span>}
                </div>

                <div className="headline">{item.question}</div>

                {showWinner ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 13, color: "var(--green)" }}>
                    <Crown size={14} strokeWidth={2.4} />
                    <span className="ellipsis">
                      <b>{winnerTitle}</b>
                      {winnerArtist ? ` · ${winnerArtist}` : ""}
                    </span>
                  </div>
                ) : (
                  <div className="footnote">
                    {item.status === "cancelled"
                      ? ro
                        ? "Rundă anulată."
                        : "Cancelled round."
                      : ro
                        ? "Închisă fără voturi."
                        : "Closed with no votes."}
                  </div>
                )}

                {played.length > 0 && (
                  <div className="footnote">
                    {ro ? "Piese cântate: " : "Tracks played: "}
                    {played.map((tr) => `${tr.title} (${tr.artistName})`).join(", ")}
                  </div>
                )}

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 2 }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busyId !== null}
                    onClick={() => void relaunch(item.id)}
                  >
                    {busyId === item.id ? <span className="spin" /> : <RotateCcw size={14} strokeWidth={2.4} />}
                    <span>{ro ? "Pornește din nou" : "Run again"}</span>
                  </button>
                  {item.status !== "cancelled" && (
                    <button
                      type="button"
                      className="btn btn-gray btn-sm"
                      disabled={csvId !== null}
                      onClick={() => void downloadSetlist(item.id)}
                    >
                      {csvId === item.id ? <span className="spin" /> : <Download size={14} strokeWidth={2.4} />}
                      <span>{ro ? "Descarcă setlist" : "Download setlist"}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Sheet>
  );
}
