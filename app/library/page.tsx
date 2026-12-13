"use client";
// Library: Favorites (every liked song lands here as the full song) + the fan's own playlists.
import { AlertCircle, Heart, ListMusic, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Mosaic, useLibrary } from "@/components/Library";
import { PageHead } from "@/components/Shell";
import { Empty, Sheet, toast } from "@/components/ui";
import { enc, libChanged } from "@/lib/encore";
import { playList } from "@/lib/music";
import { useAppState, useCopy } from "@/lib/store";

const T = {
  ro: {
    title: "Bibliotecă",
    fav: "Favorite",
    favSub: "Tot ce ți-a plăcut în Ascultă, piesa întreagă.",
    songs: (n: number) => (n === 1 ? "1 piesă" : `${n} piese`),
    play: "Redă",
    lists: "Playlisturi",
    new: "Playlist nou",
    name: "Nume",
    create: "Creează",
    none: "Niciun playlist încă",
    noneSub: "Apasă + lângă orice piesă ca s-o pui într-un playlist.",
    emptyFav: "Apasă inima în Ascultă: piesele apar aici, întregi.",
  },
  en: {
    title: "Library",
    fav: "Favorites",
    favSub: "Everything you liked in Listen, the whole song.",
    songs: (n: number) => (n === 1 ? "1 song" : `${n} songs`),
    play: "Play",
    lists: "Playlists",
    new: "New playlist",
    name: "Name",
    create: "Create",
    none: "No playlists yet",
    noneSub: "Tap + next to any song to put it in a playlist.",
    emptyFav: "Like songs in Listen: they show up here, whole.",
  },
};

export default function LibraryPage() {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const lib = useLibrary();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const fav = lib.data?.playlists.find((p) => p.isFavorites);
  const lists = lib.data?.playlists.filter((p) => !p.isFavorites) ?? [];

  return (
    <div className="page">
      <PageHead
        title={t.title}
        actions={
          <button
            className="btn btn-gray btn-sm"
            aria-label={t.new}
            title={t.new}
            onClick={() => setNaming(true)}
          >
            <Plus size={16} strokeWidth={2.4} />
            <span className="btn-label">{t.new}</span>
          </button>
        }
      />

      {lib.error && !lib.data ? (
        <Empty icon={<AlertCircle />} title={copy.common.error} sub={copy.common.offline}>
          <button className="btn btn-primary" onClick={() => void lib.reload()}>
            {copy.common.retry}
          </button>
        </Empty>
      ) : (
        <>
          <div className="fav-hero">
            <Link
              href="/library/favorites"
              aria-label={t.fav}
              style={{ position: "absolute", inset: 0, zIndex: 1 }}
            />
            <div className="fav-glow" aria-hidden />
            <div className="pl-art fav big">
              <Heart strokeWidth={2} fill="currentColor" />
            </div>
            <div className="fav-text">
              <div className="eyebrow">Playlist</div>
              <h2 className="title-1">{t.fav}</h2>
              <p className="subhead">{fav ? (fav.items.length ? t.songs(fav.items.length) : t.emptyFav) : "…"}</p>
              <p className="footnote fav-sub">{t.favSub}</p>
            </div>
            {fav && fav.items.length > 0 && (
              <button
                type="button"
                className="btn btn-primary fav-play"
                style={{ position: "relative", zIndex: 2 }}
                onClick={() => playList(fav.items, 0)}
              >
                <Play size={16} fill="currentColor" strokeWidth={0} />
                {t.play}
              </button>
            )}
          </div>

          <div className="section-head" style={{ marginTop: 34 }}>
            <h2 className="title-2">{t.lists}</h2>
          </div>
          {lib.data && lists.length === 0 ? (
            <Empty icon={<ListMusic />} title={t.none} sub={t.noneSub}>
              <button className="btn btn-gray" onClick={() => setNaming(true)}>
                <Plus size={16} strokeWidth={2.4} />
                {t.new}
              </button>
            </Empty>
          ) : (
            <div className="pl-grid">
              {lists.map((p) => (
                <Link key={p.id} href={`/library/${p.id}`} className="pl-tile">
                  <Mosaic p={p} size={168} />
                  <div className="pl-name ellipsis">{p.name}</div>
                  <div className="pl-count">{t.songs(p.items.length)}</div>
                </Link>
              ))}
              {!lib.data && [0, 1, 2].map((i) => <div key={i} className="pl-tile skel" />)}
            </div>
          )}
        </>
      )}

      <Sheet open={naming} onClose={() => setNaming(false)} title={t.new}>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            const n = name.trim();
            if (!n) return;
            try {
              await enc.createPlaylist(n);
              setName("");
              setNaming(false);
              libChanged();
              toast(n);
            } catch (err) {
              toast((err as Error).message || copy.common.error, "err");
            }
          }}
        >
          <input className="field" autoFocus maxLength={60} placeholder={t.name} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary btn-lg btn-block" disabled={!name.trim()}>
            {t.create}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
