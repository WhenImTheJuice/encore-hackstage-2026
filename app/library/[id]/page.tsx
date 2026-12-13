"use client";
// One playlist (Favorites or the fan's own): play all, shuffle, rename, delete, remove songs.
import { AlertCircle, Heart, ListMusic, MoreHorizontal, Pencil, Play, Shuffle, Trash2 } from "lucide-react";
import { useParams, useRouter } from "next/navigation";
import { useState } from "react";
import { BackBar } from "@/components/Shell";
import { SongRow } from "@/components/SongRow";
import { Empty, Menu, Sheet, toast } from "@/components/ui";
import { enc, libChanged } from "@/lib/encore";
import { playList } from "@/lib/music";
import { useAppState, useCopy } from "@/lib/store";
import { Mosaic, useLibrary } from "@/components/Library";

const T = {
  ro: {
    back: "Bibliotecă",
    fav: "Favorite",
    play: "Redă",
    shuffle: "Amestecă",
    rename: "Redenumește",
    del: "Șterge playlistul",
    deleted: "Playlist șters",
    name: "Nume",
    save: "Salvează",
    songs: (n: number) => (n === 1 ? "1 piesă" : `${n} piese`),
    min: (m: number) => `${m} min`,
    empty: "Gol deocamdată",
    emptySub: "Apasă + lângă o piesă (în Ascultă, pe pagina unui artist sau aici) ca s-o adaugi.",
    emptyFav: "Apasă inima în Ascultă: piesa întreagă ajunge aici.",
    gone: "Playlistul nu mai există.",
  },
  en: {
    back: "Library",
    fav: "Favorites",
    play: "Play",
    shuffle: "Shuffle",
    rename: "Rename",
    del: "Delete playlist",
    deleted: "Playlist deleted",
    name: "Name",
    save: "Save",
    songs: (n: number) => (n === 1 ? "1 song" : `${n} songs`),
    min: (m: number) => `${m} min`,
    empty: "Empty for now",
    emptySub: "Tap + next to a song (in Listen, on an artist page or here) to add it.",
    emptyFav: "Like songs in Listen: the whole song lands here.",
    gone: "This playlist no longer exists.",
  },
};

export default function PlaylistPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const lib = useLibrary();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");
  const p = lib.data?.playlists.find((x) => (id === "favorites" ? x.isFavorites : x.id === id));
  const favIds = new Set(lib.data?.playlists.find((x) => x.isFavorites)?.items.map((i) => i.id) ?? []);
  const mins = p ? Math.round(p.items.reduce((s, i) => s + (i.kind === "track" ? i.endS - i.startS : 0), 0) / 60) : 0;

  if (lib.error && !lib.data)
    return (
      <div className="page">
        <BackBar href="/library" label={t.back} />
        <Empty icon={<AlertCircle />} title={copy.common.error} sub={copy.common.offline}>
          <button className="btn btn-primary" onClick={() => void lib.reload()}>
            {copy.common.retry}
          </button>
        </Empty>
      </div>
    );

  if (lib.data && !p)
    return (
      <div className="page">
        <BackBar href="/library" label={t.back} />
        <Empty icon={<ListMusic />} title={t.gone} />
      </div>
    );

  return (
    <div className="page">
      <BackBar href="/library" label={t.back} />
      <header className="pl-head">
        {p ? <Mosaic p={p} size={220} /> : <div className="pl-art skel" style={{ width: 220, height: 220 }} />}
        <div className="pl-head-text">
          <div className="eyebrow">Playlist</div>
          <h1 className="pl-title">{p ? (p.isFavorites ? t.fav : p.name) : "…"}</h1>
          {p && (
            <p className="subhead">
              {t.songs(p.items.length)}
              {mins > 0 ? ` · ${t.min(mins)}` : ""}
            </p>
          )}
          <div className="pl-actions">
            <button className="btn btn-primary" disabled={!p?.items.length} onClick={() => p && playList(p.items, 0)}>
              <Play size={16} fill="currentColor" strokeWidth={0} />
              {t.play}
            </button>
            <button className="btn btn-gray" disabled={!p?.items.length} onClick={() => p && playList(p.items, 0, true)}>
              <Shuffle size={16} strokeWidth={2.4} />
              {t.shuffle}
            </button>
            {p && !p.isFavorites && (
              <Menu
                trigger={(open, isOpen) => (
                  <button
                    className="icon-btn glass glass-thick"
                    style={{ width: 40, height: 40 }}
                    onClick={open}
                    aria-expanded={isOpen}
                    aria-label={copy.common.more}
                  >
                    <MoreHorizontal strokeWidth={2.2} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    <button
                      onClick={() => {
                        close();
                        setName(p.name);
                        setRenaming(true);
                      }}
                    >
                      <Pencil strokeWidth={2.2} />
                      {t.rename}
                    </button>
                    <button
                      className="danger"
                      onClick={async () => {
                        close();
                        try {
                          await enc.deletePlaylist(p.id);
                          toast(t.deleted);
                          libChanged();
                          router.push("/library");
                        } catch {
                          toast(copy.common.error, "err");
                        }
                      }}
                    >
                      <Trash2 strokeWidth={2.2} />
                      {t.del}
                    </button>
                  </>
                )}
              </Menu>
            )}
          </div>
        </div>
      </header>

      {p && p.items.length === 0 ? (
        <Empty icon={p.isFavorites ? <Heart /> : <ListMusic />} title={t.empty} sub={p.isFavorites ? t.emptyFav : t.emptySub} />
      ) : (
        <div className="song-list">
          {p?.items.map((it, i) => (
            <SongRow key={it.itemId} list={p.items} i={i} index={i + 1} saved={favIds.has(it.id)} playlistId={p.isFavorites ? "favorites" : p.id} />
          ))}
          {!p && [0, 1, 2, 3].map((i) => <div key={i} className="song-row skel" />)}
        </div>
      )}

      <Sheet open={renaming} onClose={() => setRenaming(false)} title={t.rename}>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!p || !name.trim()) return;
            try {
              await enc.renamePlaylist(p.id, name.trim());
              setRenaming(false);
              libChanged();
            } catch (err) {
              toast((err as Error).message || copy.common.error, "err");
            }
          }}
        >
          <input className="field" autoFocus maxLength={60} placeholder={t.name} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn btn-primary btn-lg btn-block" disabled={!name.trim()}>
            {t.save}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
