"use client";
// Library: Favorites (every liked hook lands here as the full song) + the fan's own playlists.
import { Heart, ListMusic, Play, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Mosaic, useLibrary } from "@/components/Library";
import { PageHead } from "@/components/Shell";
import { Empty, Sheet, toast } from "@/components/ui";
import { enc, libChanged } from "@/lib/encore";
import { playList } from "@/lib/music";
import { useAppState } from "@/lib/store";

const T = {
  ro: {
    title: "Bibliotecă", fav: "Favorite", favSub: "Tot ce ți-a plăcut în Ascultă, piesa întreagă.", songs: (n: number) => (n === 1 ? "1 piesă" : `${n} piese`),
    play: "Redă", lists: "Playlisturi", new: "Playlist nou", name: "Nume", create: "Creează", none: "Niciun playlist încă",
    noneSub: "Apasă + lângă orice piesă ca s-o pui într-un playlist.", emptyFav: "Dă like în Ascultă: piesele apar aici, întregi.", listen: "Ascultă",
  },
  en: {
    title: "Library", fav: "Favorites", favSub: "Everything you liked in Listen, the whole song.", songs: (n: number) => (n === 1 ? "1 song" : `${n} songs`),
    play: "Play", lists: "Playlists", new: "New playlist", name: "Name", create: "Create", none: "No playlists yet",
    noneSub: "Tap + next to any song to put it in a playlist.", emptyFav: "Like songs in Listen: they show up here, whole.", listen: "Listen",
  },
};

export default function LibraryPage() {
  const { lang } = useAppState();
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
          <button className="btn btn-gray btn-sm" onClick={() => setNaming(true)}>
            <Plus size={16} strokeWidth={2.4} />
            <span className="btn-label">{t.new}</span>
          </button>
        }
      />

      <Link href="/library/favorites" className="fav-hero">
        <div className="fav-glow" aria-hidden />
        <div className="pl-art fav big">
          <Heart strokeWidth={2} fill="currentColor" />
        </div>
        <div className="fav-text">
          <div className="eyebrow">{t.lists === "Playlists" ? "Playlist" : "Playlist"}</div>
          <h2 className="title-1">{t.fav}</h2>
          <p className="subhead">{fav ? (fav.items.length ? t.songs(fav.items.length) : t.emptyFav) : "…"}</p>
          <p className="footnote fav-sub">{t.favSub}</p>
        </div>
        {fav && fav.items.length > 0 && (
          <button
            className="btn btn-primary fav-play"
            onClick={(e) => {
              e.preventDefault();
              playList(fav.items, 0);
            }}
          >
            <Play size={16} fill="currentColor" strokeWidth={0} />
            {t.play}
          </button>
        )}
      </Link>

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

      <Sheet open={naming} onClose={() => setNaming(false)} title={t.new}>
        <form
          className="stack"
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
              toast((err as Error).message);
            }
          }}
        >
          <input className="field" autoFocus maxLength={60} placeholder={t.name} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary" disabled={!name.trim()}>
            {t.create}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
