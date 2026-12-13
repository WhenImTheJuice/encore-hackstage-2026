"use client";
// Label inbox on the real triage engine: clickable catalog needs, source filter, search,
// latest vs score, and clean anti-bias Discovery injection (never for pending/flagged tracks).
import { AlertCircle, Download, Ellipsis, Eye, EyeOff, Inbox, Plus, QrCode, Search, ShieldCheck, Star, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { Empty, Menu, ScoreRing, Segmented, Sheet, toast } from "@/components/ui";
import { api, downloadCsv, type CatalogNeed, type CatalogNeedUpsertRequest } from "@/lib/api";
import type { Copy, Lang } from "@/lib/copy";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { actions, useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed } from "@/lib/util";
import type { CatalogGap, DashboardTrackItem } from "@/shared/contracts";
import { GENRES, type Genre, type SourceKind, type VocalType } from "@/shared/taxonomy";

type Sort = "latest" | "score";
type Filter = "all" | SourceKind;
type TrackWithCover = DashboardTrackItem & {
  coverUrl?: string | null;
  triage?: (NonNullable<DashboardTrackItem["triage"]> & { matchedCatalogGapIds?: string[] }) | null;
};
const DAY = 86_400_000;

function needToGap(n: CatalogNeed): CatalogGap {
  return {
    id: n.id,
    label: n.label,
    description: n.description ?? "",
    genres: n.genres,
    languages: n.languages,
    vocals: n.vocals,
    moods: n.moods,
    priority: n.urgent ? "high" : "medium",
    active: !n.hidden,
  };
}

function gapToUpsert(g: CatalogGap, sortOrder = 0): CatalogNeedUpsertRequest {
  return {
    id: g.id,
    label: g.label,
    ...(g.description ? { description: g.description } : {}),
    genres: g.genres,
    languages: g.languages,
    vocals: g.vocals,
    moods: g.moods,
    urgent: g.priority === "high",
    hidden: !g.active,
    sortOrder,
  };
}

function matchesGap(x: TrackWithCover, g: CatalogGap): boolean {
  if (x.triage?.matchedCatalogGapIds?.includes(g.id)) return true;
  return Boolean(x.triage?.matchedCatalogGaps.includes(g.label));
}

function gapLine(g: CatalogGap, t: Copy, lang: Lang) {
  const parts = [
    g.genres.map((x) => L.genre(x, lang)).join(" / "),
    g.vocals.map((x) => L.vocal(x, lang)).join(" / "),
    g.languages.map((x) => L.language(x, lang)).join(" / "),
    g.moods.map((x) => L.mood(x, lang)).join(" / "),
  ].filter(Boolean);
  return parts.join(" · ") || t.label.any;
}

/** Smoothly moves rows to their new place when the order changes (FLIP). */
function useFlip(container: React.RefObject<HTMLDivElement | null>, key: string) {
  const prev = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) return;
    const next = new Map<string, number>();
    el.querySelectorAll<HTMLElement>("[data-id]").forEach((row) => {
      const id = row.dataset.id!;
      const top = row.getBoundingClientRect().top + window.scrollY;
      next.set(id, top);
      const before = prev.current.get(id);
      if (before !== undefined && Math.abs(before - top) > 1) {
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: "translateY(0)" }], { duration: 520, easing: "cubic-bezier(.23,1,.32,1)" });
      }
    });
    prev.current = next;
  }, [key, container]);
}

function isFlaggedOrPending(x: DashboardTrackItem) {
  return x.moderation === "pending" || (x.analysis?.content_flags?.length ?? 0) > 0;
}

export default function InboxPage() {
  const t = useCopy();
  const s = useAppState();
  const router = useRouter();
  const p = usePlayer();
  const [sort, setSort] = useState<Sort>("score");
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [activeGapId, setActiveGapId] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [serverNeeds, setServerNeeds] = useState<CatalogNeed[] | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const needsQ = useApi("label:needs", api.dashboardNeeds, { refreshMs: 20000 });
  useEffect(() => {
    if (needsQ.data) setServerNeeds(needsQ.data.needs);
  }, [needsQ.data]);

  const gaps = useMemo(() => (serverNeeds ? serverNeeds.map(needToGap) : s.gaps), [serverNeeds, s.gaps]);

  const body = useMemo(
    () => ({ mode: "triaged" as const, sourceKind: filter, catalogGaps: gaps, antiBiasSeed: s.antiBiasSeed, enableAntiBias: sort === "score" }),
    [filter, gaps, s.antiBiasSeed, sort],
  );
  const q = useApi(`label:tracks:${JSON.stringify(body)}`, () => api.dashboardTracks(body), { refreshMs: 10000 });
  const [last, setLast] = useState<TrackWithCover[]>([]);
  useEffect(() => {
    if (q.data) setLast(q.data.tracks as TrackWithCover[]);
  }, [q.data]);

  const activeGap = useMemo(() => gaps.find((g) => g.id === activeGapId) ?? null, [gaps, activeGapId]);
  useEffect(() => {
    if (activeGapId && !activeGap) setActiveGapId(null);
  }, [activeGapId, activeGap]);

  const persistNeed = async (next: CatalogGap, sortOrder: number) => {
    actions.setGap(next.id, next);
    setServerNeeds((cur) => {
      if (!cur) return cur;
      const mapped: CatalogNeed = {
        id: next.id,
        label: next.label,
        description: next.description || undefined,
        genres: next.genres,
        languages: next.languages,
        vocals: next.vocals,
        moods: next.moods,
        urgent: next.priority === "high",
        hidden: !next.active,
        sortOrder,
      };
      return cur.some((n) => n.id === next.id) ? cur.map((n) => (n.id === next.id ? mapped : n)) : [...cur, mapped];
    });
    try {
      const res = await api.upsertDashboardNeed(gapToUpsert(next, sortOrder));
      setServerNeeds(res.needs);
    } catch {
      toast(t.common.error, "err");
      void needsQ.reload();
    }
  };

  const deleteNeed = async (id: string) => {
    actions.removeGap(id);
    setServerNeeds((cur) => (cur ? cur.filter((n) => n.id !== id) : cur));
    if (activeGapId === id) setActiveGapId(null);
    try {
      const res = await api.deleteDashboardNeed(id);
      setServerNeeds(res.needs);
    } catch {
      toast(t.common.error, "err");
      void needsQ.reload();
    }
  };

  const rows = useMemo(() => {
    const clean = last.filter((x) => x.moderation !== "rejected");
    let ordered: TrackWithCover[];
    if (sort === "latest") {
      ordered = [...clean].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    } else {
      // Never allow pending or flagged tracks to hold injected Discovery slots at the top.
      const normal: TrackWithCover[] = [];
      const demoted: TrackWithCover[] = [];
      for (const x of clean) {
        if (x.antiBiasInjected && isFlaggedOrPending(x)) demoted.push(x);
        else normal.push(x);
      }
      if (demoted.length === 0) {
        ordered = normal;
      } else {
        ordered = [...normal];
        for (const item of demoted) {
          const score = item.triage?.score ?? -1;
          const idx = ordered.findIndex((other) => !other.antiBiasInjected && (other.triage?.score ?? -1) < score);
          if (idx === -1) ordered.push(item);
          else ordered.splice(idx, 0, item);
        }
      }
    }

    if (activeGap) {
      ordered = ordered.filter((x) => matchesGap(x, activeGap));
    }

    const needle = search.trim().toLowerCase();
    if (needle) {
      ordered = ordered.filter((x) => {
        const genreName = L.genre(x.analysis?.effectiveGenre, s.lang).toLowerCase();
        return x.title.toLowerCase().includes(needle) || x.artistName.toLowerCase().includes(needle) || genreName.includes(needle);
      });
    }

    return ordered;
  }, [last, sort, activeGap, search, s.lang]);

  useFlip(listRef, rows.map((r) => r.trackId).join(","));

  const toggleStar = (g: CatalogGap, idx: number) => {
    const nextPrio = g.active && g.priority === "high" ? "medium" : "high";
    void persistNeed({ ...g, active: true, priority: nextPrio }, idx);
  };

  const pendingCount = useMemo(() => last.filter((x) => x.moderation === "pending").length, [last]);

  const subtitle =
    s.lang === "ro"
      ? "Piesele trimise, ordonate după criteriile voastre și reacția publicului."
      : "Submitted songs, sorted by your needs and crowd response.";

  return (
    <div className="page">
      <PageHead
        title={t.nav.dashboard}
        actions={
          <Menu
            trigger={(open, isOpen) => (
              <button type="button" className="icon-btn glass glass-thick" aria-label={t.common.menu} aria-expanded={isOpen} onClick={open}>
                <Ellipsis strokeWidth={2.4} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    downloadCsv()
                      .then(() => toast(t.label.exported))
                      .catch(() => toast(t.common.error, "err"));
                  }}
                >
                  <Download />
                  {t.label.exportCsv}
                </button>
                <Link
                  href="/dashboard/review"
                  role="menuitem"
                  onClick={close}
                  style={{ display: "flex", alignItems: "center", gap: 10, whiteSpace: "nowrap" }}
                >
                  <ShieldCheck />
                  <span>{t.nav.review}</span>
                  {pendingCount > 0 && (
                    <span className="nav-badge num" style={{ marginLeft: "auto" }}>
                      {pendingCount}
                    </span>
                  )}
                </Link>
                <Link
                  href="/dashboard/access"
                  role="menuitem"
                  onClick={close}
                  style={{ display: "flex", alignItems: "center", gap: 10, whiteSpace: "nowrap" }}
                >
                  <QrCode />
                  <span>{s.lang === "ro" ? "Bilete & QR" : "Tickets & QR"}</span>
                </Link>
              </>
            )}
          </Menu>
        }
      />
      <p className="subhead" style={{ marginTop: -12, marginBottom: 22 }}>
        {subtitle}
      </p>

      <section>
        <div className="section-head">
          <h2 className="title-2">{t.label.gaps}</h2>
        </div>
        <div className="shelf">
          {gaps.map((g, idx) => {
            const covering = last.filter((x) => x.moderation !== "rejected" && matchesGap(x, g));
            const selected = activeGapId === g.id;
            const urgent = g.active && g.priority === "high";
            return (
              <div
                key={g.id}
                role="button"
                tabIndex={0}
                aria-pressed={selected}
                className={`card gap-card ${g.active ? "" : "off"}`}
                style={{
                  cursor: "pointer",
                  ...(selected ? { boxShadow: "0 0 0 2px var(--pink), inset 0 0 0 1px var(--pink)" } : undefined),
                }}
                onClick={() => {
                  if (!g.active) void persistNeed({ ...g, active: true }, idx);
                  setActiveGapId((cur) => (cur === g.id ? null : g.id));
                }}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    if (!g.active) void persistNeed({ ...g, active: true }, idx);
                    setActiveGapId((cur) => (cur === g.id ? null : g.id));
                  }
                }}
              >
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <div className="name ellipsis" title={g.label} style={{ flex: 1, minWidth: 0 }}>
                    {g.label}
                  </div>
                  <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <Menu
                      trigger={(open, isOpen) => (
                        <button
                          type="button"
                          className="icon-btn"
                          style={{ width: 28, height: 28, marginTop: -2, marginRight: -4 }}
                          aria-label={`${t.common.more}: ${g.label}`}
                          aria-expanded={isOpen}
                          onClick={open}
                        >
                          <Ellipsis size={15} strokeWidth={2.4} />
                        </button>
                      )}
                    >
                      {(close) => (
                        <>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void persistNeed({ ...g, active: !g.active }, idx);
                              if (g.active && activeGapId === g.id) setActiveGapId(null);
                              close();
                            }}
                          >
                            {g.active ? <EyeOff size={15} /> : <Eye size={15} />}
                            {g.active ? (s.lang === "ro" ? "Ascunde" : "Hide") : s.lang === "ro" ? "Activează" : "Show"}
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              void deleteNeed(g.id);
                              close();
                            }}
                          >
                            <Trash2 size={15} />
                            {s.lang === "ro" ? "Șterge" : "Delete"}
                          </button>
                        </>
                      )}
                    </Menu>
                  </div>
                </div>
                <div className="crit ellipsis">{gapLine(g, t, s.lang)}</div>
                <div className="foot">
                  <div className="stack">
                    {covering.slice(0, 3).map((x) => (
                      <Cover key={x.trackId} seed={coverSeed(x.trackId)} src={x.coverUrl} size={24} radius={6} />
                    ))}
                    <span className="num">
                      {g.active ? `${covering.length} ${t.common.tracks}` : t.priority.off}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`prio ${!g.active ? "off" : urgent ? "high" : "medium"}`}
                    style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleStar(g, idx);
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    aria-label={`${g.label}: ${urgent ? t.priority.high : t.priority.medium}`}
                    aria-pressed={urgent}
                  >
                    <Star size={11} strokeWidth={2.4} fill={urgent ? "currentColor" : "none"} />
                    {urgent ? t.priority.high : t.priority.medium}
                  </button>
                </div>
              </div>
            );
          })}
          <button type="button" className="gap-add" onClick={() => setAddOpen(true)}>
            <Plus strokeWidth={2.4} />
            {t.label.addGap}
          </button>
        </div>
        <p className="subhead" style={{ fontSize: 13, marginTop: 8 }}>
          {s.lang === "ro"
            ? "Piesele care acoperă o nevoie urcă în listă. Cele urgente urcă mai mult."
            : "Songs matching a need move up the list. Urgent ones move up more."}
        </p>
      </section>

      <div className="toolbar">
        <div className="chips">
          {(["all", "demo", "talent_program", "pre_release"] as Filter[]).map((f) => (
            <button key={f} type="button" className="filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? t.common.all : L.source(f, s.lang)}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", flex: "1 1 320px", justifyContent: "flex-end" }}>
          <div style={{ position: "relative", flex: "1 1 260px", minWidth: 250, maxWidth: 360 }}>
            <Search
              size={14}
              strokeWidth={2.4}
              style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: "var(--label-3)", pointerEvents: "none" }}
            />
            <input
              type="search"
              className="field"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={s.lang === "ro" ? "Caută piesă, artist sau gen…" : "Search song, artist, or genre…"}
              aria-label={s.lang === "ro" ? "Caută în Inbox" : "Search Inbox"}
              style={{ width: "100%", height: 34, paddingLeft: 34, paddingRight: 12, fontSize: 13 }}
            />
          </div>
          <Segmented<Sort>
            value={sort}
            onChange={setSort}
            label={t.label.sort}
            options={[
              { value: "latest", label: t.label.latest },
              { value: "score", label: t.label.score },
            ]}
          />
        </div>
      </div>

      {activeGap && (
        <div className="chips" style={{ marginBottom: 10, alignItems: "center" }}>
          <span className="subhead" style={{ fontSize: 13 }}>
            {s.lang === "ro" ? "Filtru activ:" : "Active filter:"}
          </span>
          <button
            type="button"
            className="chip chip-pink"
            style={{ cursor: "pointer" }}
            onClick={() => setActiveGapId(null)}
            aria-label={s.lang === "ro" ? `Elimină filtrul ${activeGap.label}` : `Clear filter ${activeGap.label}`}
          >
            {activeGap.label}
            <X size={13} strokeWidth={2.6} />
          </button>
        </div>
      )}

      <div className="list-head triage-row" style={{ cursor: "default" }} aria-hidden>
        <span>#</span>
        <span>{t.upload.trackTitle}</span>
        <span>{t.artist.genre}</span>
        <span />
        <span className="r">{t.common.listens}</span>
        <span className="r">{t.label.score}</span>
      </div>

      {q.error && last.length === 0 ? (
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {t.common.retry}
          </button>
        </Empty>
      ) : q.data && rows.length === 0 ? (
        <Empty
          icon={<Inbox strokeWidth={2.2} />}
          title={s.lang === "ro" ? "Nicio piesă nu se potrivește" : "No matching songs"}
          sub={
            activeGap || search.trim() || filter !== "all"
              ? s.lang === "ro"
                ? "Încearcă să elimini filtrele active."
                : "Try clearing the active filters."
              : undefined
          }
        >
          {(activeGap || search.trim() || filter !== "all") && (
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => {
                setActiveGapId(null);
                setSearch("");
                setFilter("all");
              }}
            >
              {s.lang === "ro" ? "Resetează filtrele" : "Reset filters"}
            </button>
          )}
        </Empty>
      ) : (
        <div className="list" ref={listRef}>
          {!q.data && last.length === 0 && Array.from({ length: 6 }, (_, i) => <div key={i} className="row skeleton-row" />)}
          {rows.map((x, i) => {
            const key = `t:${x.trackId}`;
            const on = p.key === key;
            const fresh = !x.isSeed && Date.now() - Date.parse(x.createdAt) < DAY;
            const wild = sort === "score" && x.antiBiasInjected && !isFlaggedOrPending(x);
            return (
              <div
                key={x.trackId}
                data-id={x.trackId}
                className={`row triage-row ${on ? "is-playing" : ""}`}
                role="link"
                tabIndex={0}
                onClick={() => router.push(`/dashboard/${x.trackId}`)}
                onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && router.push(`/dashboard/${x.trackId}`)}
              >
                <div className="row-index">
                  <span className="idx-num num">{on && p.playing ? <Eq /> : i + 1}</span>
                  <button
                    type="button"
                    className="idx-play"
                    aria-label={on && p.playing ? t.common.pause : t.common.play}
                    disabled={!x.audioUrl}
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
                  >
                    {on && p.playing ? <PauseGlyph /> : <PlayGlyph />}
                  </button>
                </div>
                <div className="who">
                  <Cover seed={coverSeed(x.trackId)} src={x.coverUrl} size={40} radius={6} />
                  <div style={{ minWidth: 0 }}>
                    <div className="row-title ellipsis">{x.title}</div>
                    <div className="row-sub ellipsis">{x.artistName}</div>
                  </div>
                </div>
                <div className="row-sub genre ellipsis">{L.genre(x.analysis?.effectiveGenre, s.lang)}</div>
                <div className="tags">
                  {wild && <span className="chip chip-dashed">{t.label.wildcard}</span>}
                  {fresh && <span className="chip chip-green">{t.common.new}</span>}
                  {x.moderation === "pending" && <span className="chip chip-gold">{t.artist.status.review}</span>}
                  {x.triage?.matchedCatalogGaps.map((g) => (
                    <span key={g} className="chip chip-pink" title={g}>
                      {g.length > 22 ? `${g.slice(0, 21)}…` : g}
                    </span>
                  ))}
                  {x.analysis?.confidence === "low" && <span className="chip">{t.flags.unsure}</span>}
                </div>
                <div className="listens num">{x.audience.qualifiedListens}</div>
                {x.triage ? <ScoreRing value={x.triage.score} /> : <span className="dim">—</span>}
              </div>
            );
          })}
        </div>
      )}

      <AddGapSheet
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdd={async (g) => {
          actions.addGap(g);
          await persistNeed(g, gaps.length);
        }}
      />
    </div>
  );
}

function Eq() {
  return (
    <span className="eq" aria-hidden>
      <i />
      <i />
      <i />
    </span>
  );
}

function AddGapSheet({
  open,
  onClose,
  onAdd,
}: {
  open: boolean;
  onClose: () => void;
  onAdd: (g: CatalogGap) => Promise<void>;
}) {
  const t = useCopy();
  const { lang } = useAppState();
  const [name, setName] = useState("");
  const [genres, setGenres] = useState<Genre[]>(["hip_hop"]);
  const [vocal, setVocal] = useState<"any" | VocalType>("any");
  const [prio, setPrio] = useState<"high" | "medium">("high");
  const ok = name.trim().length >= 3;

  const resetForm = () => {
    setName("");
    setGenres(["hip_hop"]);
    setVocal("any");
    setPrio("high");
  };

  const handleClose = () => {
    resetForm();
    onClose();
  };

  return (
    <Sheet open={open} onClose={handleClose} title={t.label.addGap}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          const slug =
            name
              .trim()
              .toLowerCase()
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-|-$/g, "")
              .slice(0, 40) || "gap";
          const nextGap: CatalogGap = {
            id: `gap-${slug}-${Date.now().toString(36)}`.slice(0, 64),
            label: name.trim(),
            description: "",
            genres,
            languages: [],
            vocals: vocal === "any" ? [] : [vocal],
            moods: [],
            priority: prio,
            active: true,
          };
          void onAdd(nextGap);
          resetForm();
          onClose();
        }}
      >
        <label className="lbl-field">
          <span>{t.label.gapName}</span>
          <input
            className="field"
            placeholder={lang === "ro" ? "ex. Pop energic de vară" : "e.g. Upbeat summer pop"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={140}
          />
        </label>
        <div className="lbl-field">
          <span>{lang === "ro" ? "Genuri" : "Genres"}</span>
          <div className="chips">
            {GENRES.map((g) => (
              <button
                type="button"
                key={g}
                className="filter"
                aria-pressed={genres.includes(g)}
                onClick={() => setGenres((cur) => (cur.includes(g) ? cur.filter((x) => x !== g) : [...cur, g]))}
              >
                {L.genre(g, lang)}
              </button>
            ))}
          </div>
        </div>
        <div className="lbl-field">
          <span>{t.artist.vocal}</span>
          <Segmented
            value={vocal}
            onChange={setVocal}
            label={t.artist.vocal}
            options={[
              { value: "any", label: t.label.any },
              { value: "female", label: L.vocal("female", lang) },
              { value: "male", label: L.vocal("male", lang) },
            ]}
          />
        </div>
        <div className="lbl-field">
          <span>{t.label.priority}</span>
          <Segmented
            value={prio}
            onChange={setPrio}
            label={t.label.priority}
            options={[
              { value: "high", label: t.priority.high },
              { value: "medium", label: t.priority.medium },
            ]}
          />
        </div>
        <button className="btn btn-primary btn-lg btn-block" disabled={!ok}>
          {t.common.done}
        </button>
      </form>
    </Sheet>
  );
}
