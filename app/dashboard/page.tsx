"use client";
// Label inbox on the real triage engine: catalog gaps (+15 / +8), source filter,
// latest vs score, and the server's anti-bias "Wildcard" injection.
import { Download, Ellipsis, Plus, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { Menu, ScoreRing, Segmented, Sheet, toast } from "@/components/ui";
import { api, downloadCsv } from "@/lib/api";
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
const DAY = 86_400_000;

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

export default function InboxPage() {
  const t = useCopy();
  const s = useAppState();
  const router = useRouter();
  const p = usePlayer();
  const [sort, setSort] = useState<Sort>("score");
  const [filter, setFilter] = useState<Filter>("all");
  const [addOpen, setAddOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const body = useMemo(
    () => ({ mode: "triaged" as const, sourceKind: filter, catalogGaps: s.gaps, antiBiasSeed: s.antiBiasSeed, enableAntiBias: sort === "score" }),
    [filter, s.gaps, s.antiBiasSeed, sort],
  );
  const q = useApi(`label:tracks:${JSON.stringify(body)}`, () => api.dashboardTracks(body), { refreshMs: 10000 });
  const [last, setLast] = useState<DashboardTrackItem[]>([]);
  useEffect(() => {
    if (q.data) setLast(q.data.tracks);
  }, [q.data]);

  const rows = useMemo(() => {
    const list = last.filter((x) => x.moderation !== "rejected");
    if (sort === "latest") return [...list].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    return list;
  }, [last, sort]);

  useFlip(listRef, rows.map((r) => r.trackId).join(","));

  const cycle = (g: CatalogGap) => {
    if (!g.active) actions.setGap(g.id, { active: true, priority: "high" });
    else if (g.priority === "high") actions.setGap(g.id, { priority: "medium" });
    else actions.setGap(g.id, { active: false });
  };

  return (
    <div className="page">
      <PageHead
        title={t.nav.dashboard}
        actions={
          <Menu
            trigger={(open, isOpen) => (
              <button className="icon-btn glass glass-thick" aria-label="Menu" aria-expanded={isOpen} onClick={open}>
                <Ellipsis strokeWidth={2.4} />
              </button>
            )}
          >
            {(close) => (
              <>
                <button
                  role="menuitem"
                  onClick={() => {
                    close();
                    downloadCsv()
                      .then(() => toast(t.label.exported))
                      .catch(() => toast(t.common.error));
                  }}
                >
                  <Download />
                  {t.label.exportCsv}
                </button>
                <button
                  role="menuitem"
                  onClick={() => {
                    fileRef.current?.click();
                    close();
                  }}
                >
                  <Upload />
                  {t.label.importTickets}
                </button>
              </>
            )}
          </Menu>
        }
      />
      <input
        ref={fileRef}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            const r = await api.importTickets(await f.text());
            toast(`${new Intl.NumberFormat("ro-RO").format(r.imported)} ${t.label.imported}`);
          } catch {
            toast(t.common.error);
          }
        }}
      />

      <section>
        <div className="section-head">
          <h2 className="title-2">{t.label.gaps}</h2>
        </div>
        <div className="shelf">
          {s.gaps.map((g) => {
            const covering = last.filter((x) => x.triage?.matchedCatalogGaps.includes(g.label));
            return (
              <div key={g.id} className={`card gap-card ${g.active ? "" : "off"}`}>
                <div className="name ellipsis" title={g.label}>
                  {g.label}
                </div>
                <div className="crit ellipsis">{gapLine(g, t, s.lang)}</div>
                <div className="foot">
                  <div className="stack">
                    {covering.slice(0, 3).map((x) => (
                      <Cover key={x.trackId} seed={coverSeed(x.trackId)} size={24} radius={6} />
                    ))}
                    <span className="num">{g.active ? covering.length : "—"}</span>
                  </div>
                  <button className={`prio ${g.active ? g.priority : "off"}`} onClick={() => cycle(g)} aria-label={`${g.label}: ${g.active ? t.priority[g.priority] : t.priority.off}`}>
                    {!g.active ? t.priority.off : `${t.priority[g.priority]} +${g.priority === "high" ? 15 : 8}`}
                  </button>
                </div>
              </div>
            );
          })}
          <button className="gap-add" onClick={() => setAddOpen(true)}>
            <Plus strokeWidth={2.4} />
            {t.label.addGap}
          </button>
        </div>
      </section>

      <div className="toolbar">
        <div className="chips">
          {(["all", "demo", "talent_program", "pre_release"] as Filter[]).map((f) => (
            <button key={f} className="filter" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "all" ? t.common.all : L.source(f, s.lang)}
            </button>
          ))}
        </div>
        <Segmented<Sort>
          value={sort}
          onChange={setSort}
          label="Sort"
          options={[
            { value: "latest", label: t.label.latest },
            { value: "score", label: t.label.score },
          ]}
        />
      </div>

      <div className="list-head triage-row" style={{ cursor: "default" }} aria-hidden>
        <span>#</span>
        <span>{t.upload.trackTitle}</span>
        <span>{t.artist.genre}</span>
        <span />
        <span className="r">{t.common.listens}</span>
        <span className="r">{t.label.score}</span>
      </div>
      <div className="list" ref={listRef}>
        {!q.data && last.length === 0 && Array.from({ length: 6 }, (_, i) => <div key={i} className="row skeleton-row" />)}
        {rows.map((x, i) => {
          const key = `t:${x.trackId}`;
          const on = p.key === key;
          const fresh = !x.isSeed && Date.now() - Date.parse(x.createdAt) < DAY;
          const wild = sort === "score" && x.antiBiasInjected;
          return (
            <div
              key={x.trackId}
              data-id={x.trackId}
              className={`row triage-row ${on ? "is-playing" : ""}`}
              role="link"
              tabIndex={0}
              onClick={() => router.push(`/dashboard/${x.trackId}`)}
              onKeyDown={(e) => e.key === "Enter" && router.push(`/dashboard/${x.trackId}`)}
            >
              <div className="row-index">
                <span className="idx-num num">{on && p.playing ? <Eq /> : i + 1}</span>
                <button
                  className="idx-play"
                  aria-label={on && p.playing ? t.common.pause : t.common.play}
                  disabled={!x.audioUrl}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (on) engine.toggle();
                    else if (x.audioUrl) engine.play(key, { url: x.audioUrl, startS: x.hookStartS, endS: x.hookEndS }, { title: x.title, subtitle: x.artistName, cover: coverSeed(x.trackId) });
                  }}
                >
                  {on && p.playing ? <PauseGlyph /> : <PlayGlyph />}
                </button>
              </div>
              <div className="who">
                <Cover seed={coverSeed(x.trackId)} size={40} radius={6} />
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

      <AddGapSheet open={addOpen} onClose={() => setAddOpen(false)} />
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

function AddGapSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useCopy();
  const { lang } = useAppState();
  const [name, setName] = useState("");
  const [genres, setGenres] = useState<Genre[]>(["hip_hop"]);
  const [vocal, setVocal] = useState<"any" | VocalType>("any");
  const [prio, setPrio] = useState<"high" | "medium">("high");
  const ok = name.trim().length >= 3;
  return (
    <Sheet open={open} onClose={onClose} title={t.label.addGap}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!ok) return;
          const slug = name.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "gap";
          actions.addGap({
            id: `gap-${slug}-${Date.now().toString(36)}`.slice(0, 64),
            label: name.trim(),
            description: "",
            genres,
            languages: [],
            vocals: vocal === "any" ? [] : [vocal],
            moods: [],
            priority: prio,
            active: true,
          });
          setName("");
          onClose();
        }}
      >
        <input className="field" placeholder={t.label.gapName} value={name} onChange={(e) => setName(e.target.value)} maxLength={140} />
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
        <Segmented
          value={prio}
          onChange={setPrio}
          label="Priority"
          options={[
            { value: "high", label: `${t.priority.high} +15` },
            { value: "medium", label: `${t.priority.medium} +8` },
          ]}
        />
        <button className="btn btn-primary btn-lg btn-block" disabled={!ok}>
          {t.common.done}
        </button>
      </form>
    </Sheet>
  );
}
