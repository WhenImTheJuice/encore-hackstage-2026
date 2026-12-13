"use client";
// One song in a list (library, playlist, artist page, search, profile history):
// play whole song or the artist's platform player, heart = in Favorites, "+" = any playlist,
// "…" = Play next, Add to queue, Go to artist, and (in playlists) Remove from playlist.
import { Heart, ListPlus, ListStart, MoreHorizontal, Trash2, UserRound } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { enc, libChanged, PLATFORM_NAME, type LibItem, type LinkItem, type SongItem } from "@/lib/encore";
import { addToQueue, isPlayingSong, playList, playNextInQueue, useEmbed, type Playable } from "@/lib/music";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { hashString, mmss } from "@/lib/util";
import { AddToPlaylist } from "./AddToPlaylist";
import { Cover } from "./Cover";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { PlatformGlyph } from "./Platform";
import { Menu, toast } from "./ui";

const T = {
  ro: {
    fav: "Favorite",
    unfav: "Scoasă din Favorite",
    saved: "Salvată în Favorite",
    playNext: "Urmează imediat",
    addQueue: "Adaugă în coadă",
    goArtist: "Mergi la artist",
    remove: "Scoate din playlist",
    removed: "Scoasă din playlist",
    on: "pe",
    err: "Nu a mers.",
  },
  en: {
    fav: "Favorites",
    unfav: "Removed from Favorites",
    saved: "Saved to Favorites",
    playNext: "Play next",
    addQueue: "Add to queue",
    goArtist: "Go to artist",
    remove: "Remove from playlist",
    removed: "Removed from playlist",
    on: "on",
    err: "That didn't work.",
  },
};

export function SongRow({
  list,
  i,
  saved,
  playlistId,
  showArtist = true,
  index,
}: {
  list: Playable[];
  i: number;
  saved: boolean;
  /** set when the row sits inside a custom playlist (enables "remove") */
  playlistId?: string;
  showArtist?: boolean;
  index?: number;
}) {
  const it = list[i]!;
  const router = useRouter();
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const p = usePlayer();
  const dock = useEmbed();
  const [fav, setFav] = useState(saved);
  useEffect(() => setFav(saved), [saved]);
  const link: LinkItem | null = it.kind === "link" ? it : it.embed;
  const active = link ? dock?.id === link.id : isPlayingSong(it.id, p.key);
  const playing = active && (link ? true : p.playing || p.loading);
  const ref = it.kind === "link" ? { linkId: it.id } : { trackId: it.id };
  const art = it.kind === "link" ? it.artworkUrl : it.coverUrl ?? it.embed?.artworkUrl ?? null;
  const dur = it.kind === "track" ? it.endS - it.startS : null;

  const toggleFav = async () => {
    const next = !fav;
    setFav(next);
    try {
      if (next) await enc.add("favorites", ref);
      else await enc.remove("favorites", ref);
      toast(next ? t.saved : t.unfav);
      libChanged();
    } catch {
      setFav(!next);
      toast(t.err, "err");
    }
  };

  return (
    <div className={`song-row${active ? " is-active" : ""}`} onDoubleClick={() => playList(list, i)}>
      <button
        className="song-play"
        onClick={() => (active && !link ? engine.toggle() : playList(list, i))}
        aria-label={playing ? copy.common.pause : `${copy.common.play} ${it.title}`}
      >
        <Cover seed={hashString(it.id)} src={art} size={44} radius={6} />
        <span className="song-play-ico">{playing && !link ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 2 }} />}</span>
        {index !== undefined && <span className="song-idx num">{active ? <span className="eq" aria-hidden><i /><i /><i /></span> : index}</span>}
      </button>
      <div className="song-text">
        <div className="song-title ellipsis">{it.title}</div>
        <div className="song-sub ellipsis">
          {link && (
            <span className="song-pf" title={`${t.on} ${PLATFORM_NAME[link.platform]}`}>
              <PlatformGlyph p={link.platform} size={13} />
            </span>
          )}
          {showArtist ? (
            <Link href={`/a/${it.artistId}`} onClick={(e) => e.stopPropagation()}>
              {it.artistName}
            </Link>
          ) : it.kind === "track" ? (
            (it as SongItem).genreLabel ?? ""
          ) : (
            PLATFORM_NAME[it.platform]
          )}
        </div>
      </div>
      {dur !== null && <span className="song-dur num">{mmss(dur)}</span>}
      <button className={`icon-btn song-heart${fav ? " on" : ""}`} onClick={() => void toggleFav()} aria-pressed={fav} aria-label={t.fav}>
        <Heart strokeWidth={2.2} fill={fav ? "currentColor" : "none"} />
      </button>
      <AddToPlaylist item={ref} />
      <Menu
        trigger={(open, isOpen) => (
          <button
            className="icon-btn song-more"
            onClick={(e) => {
              e.stopPropagation();
              open();
            }}
            aria-expanded={isOpen}
            aria-label={copy.common.more}
          >
            <MoreHorizontal strokeWidth={2.2} />
          </button>
        )}
      >
        {(close) => (
          <div onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => {
                close();
                playNextInQueue(it);
              }}
            >
              <ListStart strokeWidth={2.2} />
              {t.playNext}
            </button>
            <button
              onClick={() => {
                close();
                addToQueue(it);
              }}
            >
              <ListPlus strokeWidth={2.2} />
              {t.addQueue}
            </button>
            {it.artistId && (
              <button
                onClick={() => {
                  close();
                  router.push(`/a/${it.artistId}`);
                }}
              >
                <UserRound strokeWidth={2.2} />
                {t.goArtist}
              </button>
            )}
            {playlistId && (
              <>
                <hr />
                <button
                  className="danger"
                  onClick={async () => {
                    close();
                    try {
                      await enc.remove(playlistId, { item: (it as LibItem).itemId });
                      toast(t.removed);
                      libChanged();
                    } catch {
                      toast(t.err, "err");
                    }
                  }}
                >
                  <Trash2 strokeWidth={2.2} />
                  {t.remove}
                </button>
              </>
            )}
          </div>
        )}
      </Menu>
    </div>
  );
}
