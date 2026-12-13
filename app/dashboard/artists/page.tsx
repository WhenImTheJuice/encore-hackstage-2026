"use client";
// Label Roster & Notes ('Artiști'): status filters, search, inline status selector, artist sheet with tracks + notes.
import { AlertCircle, ChevronRight, ExternalLink, MessageSquarePlus, Search, Users } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Cover } from "@/components/Cover";
import { PageHead } from "@/components/Shell";
import { Empty, nf, Sheet, toast } from "@/components/ui";
import { api, type ArtistRosterStatus, type RosterArtistItem } from "@/lib/api";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed, hashString } from "@/lib/util";
import { ARTIST_ROSTER_STATUSES } from "@/shared/taxonomy";

type StatusFilter = "all" | ArtistRosterStatus;

const T = {
  ro: {
    title: "Artiști",
    sub: "Urmărește artiștii descoperiți, schimbă starea și păstrează notițele echipei.",
    searchPh: "Caută artist, piesă sau notiță…",
    all: "Toți",
    statuses: {
      new: "Nou",
      watching: "Îl urmărim",
      talking: "Discutăm",
      signed: "Semnat",
      not_now: "Nu acum",
    } as Record<ArtistRosterStatus, string>,
    statusSaved: "Stare actualizată",
    noteAdded: "Notiță salvată",
    likedOf: (v: number, q: number) => (q > 0 ? `Le-a plăcut: ${v} din ${q}` : "Fără ascultări încă"),
    noTracks: "Nicio piesă încă",
    noNotes: "Fără notițe",
    tracksTitle: "Piese",
    notesTitle: "Notițe echipă",
    addNoteLabel: "Adaugă notiță",
    addNotePh: "ex. Voce memorabilă, de revăzut după festival…",
    addNoteBtn: "Salvează notița",
    publicPage: "Pagina artistului",
    emptyTitle: "Niciun artist în această listă",
    emptySub: "Schimbă filtrul sau căutarea pentru a vedea toți artiștii.",
    reset: "Arată toți artiștii",
    tracksCount: (n: number) => `${n} ${n === 1 ? "piesă" : "piese"}`,
    followersCount: (n: number) => {
      if (n === 1) return "1 urmăritor";
      const de = n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? "de " : "";
      return `${nf(n, "ro")} ${de}urmăritori`;
    },
    cols: { artist: "Artist", best: "Cea mai bună piesă", status: "Stare", note: "Ultima notiță" },
  },
  en: {
    title: "Artists",
    sub: "Track discovered artists, update roster status, and keep team notes in one place.",
    searchPh: "Search artist, song, or note…",
    all: "All",
    statuses: {
      new: "New",
      watching: "Watching",
      talking: "Talking",
      signed: "Signed",
      not_now: "Not now",
    } as Record<ArtistRosterStatus, string>,
    statusSaved: "Status updated",
    noteAdded: "Note saved",
    likedOf: (v: number, q: number) => (q > 0 ? `Liked: ${v} of ${q}` : "No listens yet"),
    noTracks: "No songs yet",
    noNotes: "No notes",
    tracksTitle: "Songs",
    notesTitle: "Team notes",
    addNoteLabel: "Add note",
    addNotePh: "e.g. Memorable voice, follow up after the festival…",
    addNoteBtn: "Save note",
    publicPage: "Artist page",
    emptyTitle: "No artists match",
    emptySub: "Clear the status filter or search to see all artists.",
    reset: "Show all artists",
    tracksCount: (n: number) => `${n} ${n === 1 ? "song" : "songs"}`,
    followersCount: (n: number) => `${nf(n, "en")} ${n === 1 ? "follower" : "followers"}`,
    cols: { artist: "Artist", best: "Best song", status: "Status", note: "Latest note" },
  },
};

function fmtDate(iso: string, lang: "ro" | "en") {
  try {
    return new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return "";
  }
}

export default function LabelArtistsPage() {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];

  const q = useApi("label:artists", () => api.dashboardArtists(), { refreshMs: 15000 });
  const allTracks = useApi("label:artists:tracks", () => api.dashboardTracks({ mode: "unsorted", enableAntiBias: false }), {
    refreshMs: 30000,
  });

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [optimisticStatus, setOptimisticStatus] = useState<Record<string, ArtistRosterStatus>>({});
  const [noteBody, setNoteBody] = useState("");
  const [busyNote, setBusyNote] = useState(false);
  const [busyStatus, setBusyStatus] = useState<string | null>(null);

  const artists: RosterArtistItem[] = useMemo(() => {
    const raw = q.data?.artists ?? [];
    return raw.map((a) => ({
      ...a,
      status: optimisticStatus[a.artistId] ?? a.status,
    }));
  }, [q.data?.artists, optimisticStatus]);

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = {
      all: artists.length,
      new: 0,
      watching: 0,
      talking: 0,
      signed: 0,
      not_now: 0,
    };
    for (const a of artists) c[a.status] += 1;
    return c;
  }, [artists]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return artists.filter((a) => {
      if (statusFilter !== "all" && a.status !== statusFilter) return false;
      if (!needle) return true;
      return (
        a.stageName.toLowerCase().includes(needle) ||
        (a.bestTrack?.title.toLowerCase().includes(needle) ?? false) ||
        (a.latestNote?.body.toLowerCase().includes(needle) ?? false)
      );
    });
  }, [artists, statusFilter, search]);

  const selected = useMemo(
    () => (selectedId ? artists.find((a) => a.artistId === selectedId) ?? null : null),
    [artists, selectedId],
  );

  const selectedTracks = useMemo(() => {
    if (!selected) return [];
    const fromDash = (allTracks.data?.tracks ?? [])
      .filter((tr) => tr.artistName.toLowerCase() === selected.stageName.toLowerCase())
      .map((tr) => ({
        trackId: tr.trackId,
        title: tr.title,
        votes: tr.audience.votes,
        qualifiedListens: tr.audience.qualifiedListens,
        coverUrl: (tr as { coverUrl?: string | null }).coverUrl ?? null,
      }));
    if (selected.bestTrack && !fromDash.some((x) => x.trackId === selected.bestTrack!.trackId)) {
      fromDash.unshift({
        trackId: selected.bestTrack.trackId,
        title: selected.bestTrack.title,
        votes: selected.bestTrack.votes,
        qualifiedListens: selected.bestTrack.qualifiedListens,
        coverUrl: null,
      });
    }
    return fromDash;
  }, [selected, allTracks.data?.tracks]);

  const changeStatus = async (artistId: string, next: ArtistRosterStatus) => {
    setOptimisticStatus((cur) => ({ ...cur, [artistId]: next }));
    setBusyStatus(artistId);
    try {
      await api.updateArtistRoster(artistId, next);
      toast(t.statusSaved);
      await q.reload();
      setOptimisticStatus((cur) => {
        const copyMap = { ...cur };
        delete copyMap[artistId];
        return copyMap;
      });
    } catch (err) {
      setOptimisticStatus((cur) => {
        const copyMap = { ...cur };
        delete copyMap[artistId];
        return copyMap;
      });
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setBusyStatus(null);
    }
  };

  const submitNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selected || busyNote || !noteBody.trim()) return;
    setBusyNote(true);
    try {
      await api.addArtistNote(selected.artistId, noteBody.trim());
      setNoteBody("");
      toast(t.noteAdded);
      await q.reload();
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setBusyNote(false);
    }
  };

  return (
    <div className="page">
      <PageHead title={t.title} />
      <p className="subhead" style={{ marginTop: -12, marginBottom: 20 }}>
        {t.sub}
      </p>

      <div className="toolbar" style={{ marginTop: 0, marginBottom: 16 }}>
        <div className="chips" role="group" aria-label={t.cols.status}>
          {(["all", ...ARTIST_ROSTER_STATUSES] as StatusFilter[]).map((st) => (
            <button
              key={st}
              type="button"
              className="filter"
              aria-pressed={statusFilter === st}
              onClick={() => setStatusFilter(st)}
            >
              {st === "all" ? t.all : t.statuses[st]}
              {q.data ? ` · ${counts[st]}` : ""}
            </button>
          ))}
        </div>

        <div style={{ position: "relative", flex: "1 1 260px", minWidth: 250, maxWidth: 360 }}>
          <Search
            size={14}
            strokeWidth={2.4}
            style={{
              position: "absolute",
              left: 12,
              top: "50%",
              transform: "translateY(-50%)",
              color: "var(--label-3)",
              pointerEvents: "none",
            }}
          />
          <input
            type="search"
            className="field"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.searchPh}
            aria-label={t.searchPh}
            style={{ width: "100%", height: 34, paddingLeft: 34, paddingRight: 12, fontSize: 13 }}
          />
        </div>
      </div>

      <div className="list-head roster-row" style={{ cursor: "default" }} aria-hidden>
        <span>{t.cols.artist}</span>
        <span>{t.cols.best}</span>
        <span>{t.cols.status}</span>
        <span>{t.cols.note}</span>
        <span />
      </div>

      {q.error && !q.data ? (
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={copy.common.error} sub={q.error.message}>
          <button type="button" className="btn btn-gray" onClick={() => void q.reload()}>
            {copy.common.retry}
          </button>
        </Empty>
      ) : q.data && filtered.length === 0 ? (
        <Empty icon={<Users strokeWidth={2} />} title={t.emptyTitle} sub={t.emptySub}>
          {(statusFilter !== "all" || search.trim()) && (
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => {
                setStatusFilter("all");
                setSearch("");
              }}
            >
              {t.reset}
            </button>
          )}
        </Empty>
      ) : (
        <div className="list">
          {!q.data && Array.from({ length: 5 }, (_, i) => <div key={i} className="row skeleton-row" />)}
          {filtered.map((a) => (
            <div
              key={a.artistId}
              className="row roster-row"
              role="button"
              tabIndex={0}
              onClick={() => {
                setSelectedId(a.artistId);
                setNoteBody("");
              }}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  setSelectedId(a.artistId);
                  setNoteBody("");
                }
              }}
            >
              <div className="roster-who">
                <Cover seed={hashString(a.artistId)} src={a.avatarUrl} size={44} radius={999} />
                <div style={{ minWidth: 0 }}>
                  <div className="row-title ellipsis">{a.stageName}</div>
                  <div className="row-sub ellipsis">
                    {`${t.tracksCount(a.trackCount)} · ${t.followersCount(a.followerCount)}`}
                  </div>
                </div>
              </div>

              <div className="roster-best" style={{ minWidth: 0 }}>
                {a.bestTrack ? (
                  <>
                    <div className="row-title ellipsis" style={{ fontSize: 14 }}>
                      {a.bestTrack.title}
                    </div>
                    <div className="row-sub num">
                      {t.likedOf(a.bestTrack.votes, a.bestTrack.qualifiedListens)}
                    </div>
                  </>
                ) : (
                  <span className="row-sub">{t.noTracks}</span>
                )}
              </div>

              <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                <select
                  className={`status-pill is-${a.status}`}
                  aria-label={`${a.stageName}: ${t.cols.status}`}
                  value={a.status}
                  disabled={busyStatus === a.artistId}
                  onChange={(e) => void changeStatus(a.artistId, e.target.value as ArtistRosterStatus)}
                >
                  {ARTIST_ROSTER_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {t.statuses[st]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="roster-note ellipsis" title={a.latestNote?.body ?? undefined}>
                {a.latestNote ? a.latestNote.body : <span className="dim">{t.noNotes}</span>}
              </div>

              <ChevronRight className="chev" size={18} color="var(--label-3)" />
            </div>
          ))}
        </div>
      )}

      <Sheet
        open={Boolean(selected)}
        onClose={() => {
          setSelectedId(null);
          setNoteBody("");
        }}
        title={selected?.stageName ?? t.title}
        width={540}
      >
        {selected && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
              <Cover seed={hashString(selected.artistId)} src={selected.avatarUrl} size={56} radius={999} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row-sub">
                  {`${t.tracksCount(selected.trackCount)} · ${t.followersCount(selected.followerCount)}`}
                </div>
                {selected.bio && (
                  <p className="subhead" style={{ marginTop: 4, fontSize: 13 }}>
                    {selected.bio}
                  </p>
                )}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <select
                  className={`status-pill is-${selected.status}`}
                  aria-label={t.cols.status}
                  value={selected.status}
                  disabled={busyStatus === selected.artistId}
                  onChange={(e) => void changeStatus(selected.artistId, e.target.value as ArtistRosterStatus)}
                >
                  {ARTIST_ROSTER_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {t.statuses[st]}
                    </option>
                  ))}
                </select>
                <Link href={`/a/${selected.artistId}`} className="btn btn-gray btn-sm" title={t.publicPage}>
                  <ExternalLink size={14} strokeWidth={2.2} />
                </Link>
              </div>
            </div>

            <div>
              <h3 className="eyebrow" style={{ marginBottom: 8 }}>
                {t.tracksTitle}
              </h3>
              {selectedTracks.length === 0 ? (
                <p className="subhead">{t.noTracks}</p>
              ) : (
                <div className="list">
                  {selectedTracks.map((tr) => (
                    <Link key={tr.trackId} href={`/dashboard/${tr.trackId}?from=artists`} className="row" style={{ gridTemplateColumns: "36px minmax(0,1fr) auto 18px" }}>
                      <Cover seed={coverSeed(tr.trackId)} src={tr.coverUrl} size={36} radius={6} />
                      <div className="row-title ellipsis" style={{ fontSize: 14 }}>
                        {tr.title}
                      </div>
                      <span className="row-sub num">{t.likedOf(tr.votes, tr.qualifiedListens)}</span>
                      <ChevronRight size={16} color="var(--label-3)" />
                    </Link>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 className="eyebrow" style={{ marginBottom: 8 }}>
                {t.notesTitle}
              </h3>
              <form className="form" onSubmit={(e) => void submitNote(e)} style={{ marginBottom: 14 }}>
                <label className="lbl-field">
                  <span>{t.addNoteLabel}</span>
                  <textarea
                    className="field"
                    rows={3}
                    maxLength={1000}
                    placeholder={t.addNotePh}
                    value={noteBody}
                    onChange={(e) => setNoteBody(e.target.value)}
                  />
                </label>
                <button className="btn btn-primary btn-sm" style={{ alignSelf: "flex-start" }} disabled={busyNote || !noteBody.trim()}>
                  {busyNote ? <span className="spin" /> : <MessageSquarePlus size={15} strokeWidth={2.3} />}
                  {t.addNoteBtn}
                </button>
              </form>

              {selected.notes.length === 0 ? (
                <p className="subhead">{t.noNotes}</p>
              ) : (
                <div className="notes-list">
                  {selected.notes.map((n) => (
                    <div key={n.id} className="note-item">
                      <p className="body" style={{ fontSize: 14 }}>
                        {n.body}
                      </p>
                      <small className="dim">
                        {`${n.author} · ${fmtDate(n.createdAt, lang)}`}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
