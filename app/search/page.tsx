"use client";
// Universal Search & Browse ("Caută"): instant search across artists, songs & platform links,
// "/" desktop shortcut, recent searches, 14-genre vibrant tile grid, mood strip, Top Result hero,
// Artist cards with inline FollowButton, and SongRow playback/queue controls.
import { AlertCircle, Play, Search, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cover, PALETTES } from "@/components/Cover";
import { FollowButton } from "@/components/FollowButton";
import { PageHead } from "@/components/Shell";
import { SongRow } from "@/components/SongRow";
import { Empty, Segmented } from "@/components/ui";
import { enc, FOLLOW_EVENT, LIB_EVENT, type SearchArtist, type SearchResponse } from "@/lib/encore";
import { L } from "@/lib/labels";
import { playList, type Playable } from "@/lib/music";
import { useAppState, useCopy } from "@/lib/store";
import { hashString } from "@/lib/util";
import { GENRES, MOODS, type Genre, type Mood } from "@/shared/taxonomy";

type SearchType = "all" | "tracks" | "artists";

const RECENT_KEY = "encore:recent-searches";
const MAX_RECENT = 6;

function readRecent(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0).slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function writeRecent(list: string[]) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)));
  } catch {}
}

function formatSongs(n: number, lang: "ro" | "en"): string {
  if (lang === "en") return n === 1 ? "1 song" : `${n} songs`;
  return n === 1 ? "1 piesă" : `${n} piese`;
}

function formatFollowers(n: number, lang: "ro" | "en"): string {
  if (lang === "en") return `${new Intl.NumberFormat("en-US").format(n)} ${n === 1 ? "follower" : "followers"}`;
  if (n === 1) return "1 urmăritor";
  const de = n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? "de " : "";
  return `${new Intl.NumberFormat("ro-RO").format(n)} ${de}urmăritori`;
}

const T = {
  ro: {
    title: "Caută",
    placeholder: "Caută artiști, piese, genuri sau stări…",
    clear: "Șterge căutarea",
    recent: "Căutări recente",
    clearAll: "Șterge tot",
    browseGenres: "Explorează după gen",
    moods: "Stări",
    all: "Toate",
    tracks: "Piese",
    artists: "Artiști",
    topResult: "Cel mai bun rezultat",
    artistKind: "Artist",
    songKind: "Piesă",
    open: "Vezi profilul",
    play: "Redă",
    noResults: "Niciun rezultat",
    noResultsSub: "Încearcă un alt cuvânt, gen sau stare.",
    resetFilters: "Șterge filtrele",
    removeRecent: "Elimină din recente",
  },
  en: {
    title: "Search",
    placeholder: "Search artists, songs, genres or moods…",
    clear: "Clear search",
    recent: "Recent searches",
    clearAll: "Clear all",
    browseGenres: "Browse by genre",
    moods: "Moods",
    all: "All",
    tracks: "Songs",
    artists: "Artists",
    topResult: "Top result",
    artistKind: "Artist",
    songKind: "Song",
    open: "Open artist",
    play: "Play",
    noResults: "No results",
    noResultsSub: "Try another keyword, genre, or mood.",
    resetFilters: "Clear filters",
    removeRecent: "Remove recent search",
  },
};

export default function SearchPage() {
  return (
    <Suspense>
      <SearchView />
    </Suspense>
  );
}

function SearchView() {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const params = useSearchParams();

  const initQ = params.get("q") ?? "";
  const rawGenre = params.get("genre") ?? "";
  const initGenre: Genre | null = (GENRES as readonly string[]).includes(rawGenre) ? (rawGenre as Genre) : null;
  const rawMood = params.get("mood") ?? "";
  const initMood: Mood | null = (MOODS as readonly string[]).includes(rawMood) ? (rawMood as Mood) : null;

  const [q, setQ] = useState(initQ);
  const [genre, setGenre] = useState<Genre | null>(initGenre);
  const [mood, setMood] = useState<Mood | null>(initMood);
  const [type, setType] = useState<SearchType>("all");
  const [recent, setRecent] = useState<string[]>([]);
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const reqSeq = useRef(0);

  useEffect(() => {
    setRecent(readRecent());
  }, []);

  // Desktop "/" shortcut to focus search input
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        if (el?.closest("input, textarea, select, [contenteditable], [role=dialog]")) return;
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      } else if (e.key === "Escape" && document.activeElement === inputRef.current) {
        if (q) setQ("");
        else inputRef.current?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [q]);

  const addRecent = useCallback((term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setRecent((cur) => {
      const next = [clean, ...cur.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, MAX_RECENT);
      writeRecent(next);
      return next;
    });
  }, []);

  const removeRecent = (term: string) => {
    setRecent((cur) => {
      const next = cur.filter((x) => x !== term);
      writeRecent(next);
      return next;
    });
  };

  const clearAllRecent = () => {
    setRecent([]);
    writeRecent([]);
  };

  const isActive = q.trim().length > 0 || genre !== null || mood !== null;

  const runSearch = useCallback(
    async (opts: { q: string; genre: Genre | null; mood: Mood | null; type: SearchType; silent?: boolean }) => {
      const seq = ++reqSeq.current;
      if (!opts.silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const res = await enc.search({
          q: opts.q.trim() || undefined,
          genre: opts.genre ?? undefined,
          mood: opts.mood ?? undefined,
          type: opts.type,
        });
        if (seq !== reqSeq.current) return;
        const normalized: SearchResponse = {
          artists: Array.isArray(res?.artists) ? res.artists : [],
          tracks: Array.isArray(res?.tracks) ? res.tracks : [],
          links: Array.isArray(res?.links) ? res.links : [],
          saved: Array.isArray(res?.saved) ? res.saved : [],
          following: Array.isArray(res?.following) ? res.following : [],
        };
        setData(normalized);
        setError(null);
      } catch (e) {
        if (seq !== reqSeq.current) return;
        setError((e as Error).message || copy.common.error);
      } finally {
        if (seq === reqSeq.current && !opts.silent) setLoading(false);
      }
    },
    [copy.common.error],
  );

  // Debounced 180ms query while typing; immediate when clearing to idle
  useEffect(() => {
    if (!isActive) {
      reqSeq.current += 1;
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }
    const id = setTimeout(() => {
      void runSearch({ q, genre, mood, type });
    }, 180);
    return () => clearTimeout(id);
  }, [q, genre, mood, type, isActive, runSearch]);

  // Keep saved hearts & follow buttons fresh across views
  useEffect(() => {
    if (!isActive) return;
    const onSync = () => void runSearch({ q, genre, mood, type, silent: true });
    window.addEventListener(LIB_EVENT, onSync);
    window.addEventListener(FOLLOW_EVENT, onSync);
    return () => {
      window.removeEventListener(LIB_EVENT, onSync);
      window.removeEventListener(FOLLOW_EVENT, onSync);
    };
  }, [isActive, q, genre, mood, type, runSearch]);

  const playableList: Playable[] = useMemo(() => {
    if (!data) return [];
    return [...data.tracks, ...data.links];
  }, [data]);

  const savedSet = useMemo(() => new Set(data?.saved ?? []), [data?.saved]);
  const followingSet = useMemo(() => new Set(data?.following ?? []), [data?.following]);

  // Determine optional "Cel mai bun rezultat" hero when an exact or prefix match exists
  const topResult = useMemo<
    | { kind: "artist"; artist: SearchArtist }
    | { kind: "playable"; item: Playable; index: number }
    | null
  >(() => {
    if (!data || type !== "all") return null;
    const needle = q.trim().toLowerCase();
    if (!needle) return null;

    const exactArtist = data.artists.find((a) => a.name.toLowerCase() === needle);
    if (exactArtist) return { kind: "artist", artist: exactArtist };

    const exactSongIdx = playableList.findIndex((it) => it.title.toLowerCase() === needle);
    if (exactSongIdx >= 0) return { kind: "playable", item: playableList[exactSongIdx]!, index: exactSongIdx };

    const prefixArtist = data.artists.find((a) => a.name.toLowerCase().startsWith(needle));
    if (prefixArtist) return { kind: "artist", artist: prefixArtist };

    const prefixSongIdx = playableList.findIndex((it) => it.title.toLowerCase().startsWith(needle));
    if (prefixSongIdx >= 0) return { kind: "playable", item: playableList[prefixSongIdx]!, index: prefixSongIdx };

    return null;
  }, [data, type, q, playableList]);

  const showArtists = Boolean(data && type !== "tracks" && data.artists.length > 0);
  const showTracks = Boolean(data && type !== "artists" && playableList.length > 0);
  const hasAnyResult = showArtists || showTracks;

  const resetAll = () => {
    setQ("");
    setGenre(null);
    setMood(null);
    setType("all");
    inputRef.current?.focus();
  };

  return (
    <div className="page">
      <PageHead title={t.title} />

      {/* Search bar */}
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim().length >= 2) addRecent(q);
        }}
        style={{ position: "relative", marginBottom: 18 }}
      >
        <Search
          size={18}
          strokeWidth={2.2}
          aria-hidden
          style={{
            position: "absolute",
            left: 16,
            top: "50%",
            transform: "translateY(-50%)",
            color: "var(--label-3)",
            pointerEvents: "none",
          }}
        />
        <input
          ref={inputRef}
          type="text"
          inputMode="search"
          className="field"
          style={{ height: 48, paddingLeft: 44, paddingRight: 52, borderRadius: 16, fontSize: 16 }}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={t.placeholder}
          aria-label={t.title}
          maxLength={80}
          autoComplete="off"
          spellCheck={false}
        />
        {q ? (
          <button
            type="button"
            className="icon-btn"
            aria-label={t.clear}
            onClick={() => {
              setQ("");
              inputRef.current?.focus();
            }}
            style={{
              position: "absolute",
              right: 6,
              top: "50%",
              transform: "translateY(-50%)",
              width: 36,
              height: 36,
            }}
          >
            <X size={16} strokeWidth={2.5} />
          </button>
        ) : (
          !focused && (
            <kbd
              aria-hidden
              style={{
                position: "absolute",
                right: 14,
                top: "50%",
                transform: "translateY(-50%)",
                padding: "2px 8px",
                borderRadius: 6,
                fontSize: 12,
                fontWeight: 600,
                color: "var(--label-3)",
                background: "rgba(255,255,255,0.07)",
                boxShadow: "inset 0 0 0 0.5px var(--edge)",
                pointerEvents: "none",
              }}
            >
              /
            </kbd>
          )
        )}
      </form>

      {/* IDLE BROWSE STATE */}
      {!isActive ? (
        <div style={{ display: "grid", gap: 30 }}>
          {/* Recent Searches */}
          {recent.length > 0 && (
            <section>
              <div className="section-head" style={{ marginBottom: 12 }}>
                <h2 className="title-3">{t.recent}</h2>
                <button type="button" className="subhead link" onClick={clearAllRecent}>
                  {t.clearAll}
                </button>
              </div>
              <div className="chips">
                {recent.map((term) => (
                  <span
                    key={term}
                    className="chip"
                    style={{ paddingRight: 4, gap: 4, height: 34 }}
                  >
                    <button
                      type="button"
                      style={{ padding: "0 4px", fontSize: 13, fontWeight: 500 }}
                      onClick={() => {
                        setQ(term);
                        addRecent(term);
                      }}
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ width: 24, height: 24 }}
                      aria-label={`${t.removeRecent}: ${term}`}
                      onClick={() => removeRecent(term)}
                    >
                      <X size={13} strokeWidth={2.4} />
                    </button>
                  </span>
                ))}
              </div>
            </section>
          )}

          {/* Moods single-row pill strip */}
          <section>
            <h2 className="title-3" style={{ marginBottom: 12 }}>
              {t.moods}
            </h2>
            <div
              style={{
                display: "flex",
                gap: 8,
                overflowX: "auto",
                paddingBottom: 4,
                scrollbarWidth: "none",
              }}
            >
              {MOODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="filter"
                  style={{ flex: "none", height: 38, padding: "0 16px", fontSize: 14 }}
                  aria-pressed={mood === m}
                  onClick={() => setMood(m)}
                >
                  {L.mood(m, lang)}
                </button>
              ))}
            </div>
          </section>

          {/* Browse by Genre vibrant tile grid (all 14 GENRES) */}
          <section>
            <h2 className="title-2" style={{ marginBottom: 14 }}>
              {t.browseGenres}
            </h2>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(154px, 1fr))",
                gap: 12,
              }}
            >
              {GENRES.map((g, idx) => {
                const [a, b, c] = PALETTES[idx % PALETTES.length]!;
                return (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGenre(g)}
                    style={{
                      position: "relative",
                      overflow: "hidden",
                      minHeight: 88,
                      padding: "16px 16px 14px",
                      borderRadius: 18,
                      textAlign: "left",
                      display: "flex",
                      alignItems: "flex-end",
                      background: `radial-gradient(120% 100% at 90% 10%, ${a} 0%, transparent 64%),
                        radial-gradient(95% 95% at 10% 95%, ${b} 0%, transparent 68%),
                        linear-gradient(145deg, ${c}, #09090b)`,
                      boxShadow: "inset 0 0 0 0.5px rgba(255,255,255,0.16)",
                      transition: "transform 0.18s var(--spring)",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-display)",
                        fontSize: 18,
                        fontWeight: 700,
                        letterSpacing: "-0.02em",
                        color: "#fff",
                        textShadow: "0 2px 10px rgba(0,0,0,0.45)",
                      }}
                    >
                      {L.genre(g, lang)}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      ) : (
        /* ACTIVE SEARCH RESULTS */
        <div style={{ display: "grid", gap: 24 }}>
          {/* Quick type filters + active genre/mood chips */}
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
            <Segmented<SearchType>
              value={type}
              onChange={setType}
              label={t.title}
              options={[
                { value: "all", label: t.all },
                { value: "tracks", label: t.tracks },
                { value: "artists", label: t.artists },
              ]}
            />
            {(genre || mood) && (
              <div className="chips">
                {genre && (
                  <button
                    type="button"
                    className="chip chip-pink"
                    style={{ height: 32, cursor: "pointer" }}
                    onClick={() => setGenre(null)}
                  >
                    <span>{L.genre(genre, lang)}</span>
                    <X size={13} strokeWidth={2.6} />
                  </button>
                )}
                {mood && (
                  <button
                    type="button"
                    className="chip chip-green"
                    style={{ height: 32, cursor: "pointer" }}
                    onClick={() => setMood(null)}
                  >
                    <span>{L.mood(mood, lang)}</span>
                    <X size={13} strokeWidth={2.6} />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Mood quick toggle strip when browsing by genre */}
          {genre && !q.trim() && (
            <div style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2, scrollbarWidth: "none" }}>
              {MOODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="filter"
                  style={{ flex: "none" }}
                  aria-pressed={mood === m}
                  onClick={() => setMood((cur) => (cur === m ? null : m))}
                >
                  {L.mood(m, lang)}
                </button>
              ))}
            </div>
          )}

          {/* Loading / Error / Empty / Results */}
          {loading && !data ? (
            <div style={{ display: "grid", gap: 14 }}>
              <div className="card skel" style={{ height: 108 }} />
              <div style={{ display: "grid", gap: 6 }}>
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="song-row skel" />
                ))}
              </div>
            </div>
          ) : error && !data ? (
            <Empty icon={<AlertCircle />} title={copy.common.error} sub={error}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void runSearch({ q, genre, mood, type })}
              >
                {copy.common.retry}
              </button>
            </Empty>
          ) : data && !hasAnyResult ? (
            <Empty icon={<Search strokeWidth={2.2} />} title={t.noResults} sub={t.noResultsSub}>
              <button type="button" className="btn btn-gray" onClick={resetAll}>
                {t.resetFilters}
              </button>
            </Empty>
          ) : (
            <>
              {/* Top Result Hero */}
              {topResult && (
                <section>
                  <div className="eyebrow" style={{ marginBottom: 10, display: "inline-flex", alignItems: "center", gap: 6 }}>
                    <Sparkles size={13} color="var(--pink)" />
                    <span>{t.topResult}</span>
                  </div>
                  {topResult.kind === "artist" ? (
                    <div
                      className="card"
                      style={{
                        padding: 18,
                        display: "flex",
                        alignItems: "center",
                        gap: 16,
                        flexWrap: "wrap",
                        background:
                          "radial-gradient(90% 100% at 0% 0%, rgba(255, 79, 203, 0.14), transparent 65%), rgba(255, 255, 255, 0.045)",
                      }}
                    >
                      <Link
                        href={`/a/${topResult.artist.id}`}
                        onClick={() => addRecent(q)}
                        style={{ display: "flex", alignItems: "center", gap: 16, flex: 1, minWidth: 200 }}
                      >
                        <Cover
                          seed={hashString(topResult.artist.id)}
                          src={topResult.artist.avatarUrl}
                          size={72}
                          radius={999}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div className="eyebrow" style={{ color: "var(--pink)" }}>
                            {t.artistKind}
                          </div>
                          <div className="title-2 ellipsis">{topResult.artist.name}</div>
                          <div className="subhead ellipsis">
                            {`${formatSongs(topResult.artist.songCount, lang)} · ${formatFollowers(topResult.artist.followerCount, lang)}`}
                          </div>
                        </div>
                      </Link>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <FollowButton
                          artistId={topResult.artist.id}
                          initialFollowing={followingSet.has(topResult.artist.id)}
                          initialCount={topResult.artist.followerCount}
                        />
                        <Link
                          href={`/a/${topResult.artist.id}`}
                          className="btn btn-gray"
                          onClick={() => addRecent(q)}
                        >
                          {t.open}
                        </Link>
                      </div>
                    </div>
                  ) : (
                    <div
                      className="card"
                      style={{
                        padding: 18,
                        display: "flex",
                        alignItems: "center",
                        gap: 16,
                        flexWrap: "wrap",
                        background:
                          "radial-gradient(90% 100% at 0% 0%, rgba(116, 249, 77, 0.12), transparent 65%), rgba(255, 255, 255, 0.045)",
                      }}
                    >
                      <Cover
                        seed={hashString(topResult.item.id)}
                        src={
                          topResult.item.kind === "link"
                            ? topResult.item.artworkUrl
                            : topResult.item.coverUrl ?? topResult.item.embed?.artworkUrl ?? null
                        }
                        size={72}
                        radius={12}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="eyebrow" style={{ color: "var(--green)" }}>
                          {t.songKind}
                        </div>
                        <div className="title-2 ellipsis">{topResult.item.title}</div>
                        <Link
                          href={`/a/${topResult.item.artistId}`}
                          className="subhead link ellipsis"
                          onClick={() => addRecent(q)}
                        >
                          {topResult.item.artistName}
                        </Link>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => {
                          addRecent(q);
                          playList(playableList, topResult.index);
                        }}
                      >
                        <Play size={16} fill="currentColor" strokeWidth={0} />
                        <span>{t.play}</span>
                      </button>
                    </div>
                  )}
                </section>
              )}

              {/* Artists section */}
              {showArtists && data && (
                <section>
                  <h2 className="title-2 sec-title">{t.artists}</h2>
                  <div
                    style={{
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                      gap: 10,
                    }}
                  >
                    {data.artists.map((a) => {
                      const isFollowing = followingSet.has(a.id);
                      return (
                        <div
                          key={a.id}
                          className="card"
                          style={{
                            padding: "12px 14px",
                            display: "flex",
                            alignItems: "center",
                            gap: 12,
                            minWidth: 0,
                          }}
                        >
                          <Link
                            href={`/a/${a.id}`}
                            onClick={() => addRecent(q)}
                            style={{ display: "flex", alignItems: "center", gap: 12, flex: 1, minWidth: 0 }}
                          >
                            <Cover seed={hashString(a.id)} src={a.avatarUrl} size={48} radius={999} />
                            <div style={{ minWidth: 0 }}>
                              <div className="headline ellipsis" style={{ fontSize: 15 }}>
                                {a.name}
                              </div>
                              <div className="footnote ellipsis">
                                {`${formatSongs(a.songCount, lang)} · ${formatFollowers(a.followerCount, lang)}`}
                              </div>
                            </div>
                          </Link>
                          <div onClick={(e) => e.stopPropagation()}>
                            <FollowButton
                              artistId={a.id}
                              initialFollowing={isFollowing}
                              initialCount={a.followerCount}
                              compact
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Songs section */}
              {showTracks && (
                <section>
                  <h2 className="title-2 sec-title">{t.tracks}</h2>
                  <div className="song-list" onClick={() => q.trim().length >= 2 && addRecent(q)}>
                    {playableList.map((it, i) => (
                      <SongRow key={`${it.kind}:${it.id}`} list={playableList} i={i} saved={savedSet.has(it.id)} />
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
