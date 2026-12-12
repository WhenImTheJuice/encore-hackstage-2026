"use client";
// Full songs like a music app: a queue on top of the one audio engine, and a dock for platform players.
// Songs the artist linked to YouTube / SoundCloud / Spotify / Apple Music play in that platform's own
// player (the listen counts for the artist there); uploaded-only songs play here, whole.
import { useSyncExternalStore } from "react";
import { engine } from "@/lib/player";
import { hashString } from "@/lib/util";
import type { LinkItem, SongItem } from "@/lib/encore";

export type Playable = SongItem | LinkItem;

// ---------------------------------------------------------------- embed dock
let embed: LinkItem | null = null;
const embedSubs = new Set<() => void>();
export function openEmbed(l: LinkItem | null) {
  if (l) engine.stop();
  embed = l;
  embedSubs.forEach((f) => f());
}
export function useEmbed() {
  return useSyncExternalStore(
    (cb) => {
      embedSubs.add(cb);
      return () => embedSubs.delete(cb);
    },
    () => embed,
    () => null,
  );
}

// ---------------------------------------------------------------- queue
let queue: Playable[] = [];
let index = -1;
export const songKey = (id: string) => `song:${id}`;

function playAt(i: number): void {
  const it = queue[i];
  if (!it) return;
  index = i;
  if (it.kind === "link") return openEmbed(it);
  if (it.embed) return openEmbed(it.embed);
  if (!it.audioUrl) return playAt(i + 1);
  openEmbed(null);
  engine.play(
    songKey(it.id),
    { url: it.audioUrl, startS: it.startS, endS: it.endS },
    {
      title: it.title,
      subtitle: it.artistName,
      cover: hashString(it.id),
      coverUrl: it.coverUrl,
      full: true,
      href: `/a/${it.artistId}`,
    },
  );
}

/** Play a list from item `start` (shuffle optional). Links / linked songs open their platform player. */
export function playList(items: Playable[], start = 0, shuffle = false) {
  queue = shuffle ? [...items].sort(() => Math.random() - 0.5) : [...items];
  playAt(shuffle ? 0 : start);
}

/** Called from the shell when a song ends: next uploaded song plays on its own. */
export function advance(endedKey: string | null) {
  const cur = queue[index];
  if (!endedKey || !cur || cur.kind !== "track" || songKey(cur.id) !== endedKey) return;
  const next = queue[index + 1];
  if (next && next.kind === "track" && !next.embed) playAt(index + 1);
}

/** Skip to the next item of the current list (uploaded song, or the next platform player). */
export function playNext() {
  if (index + 1 < queue.length) playAt(index + 1);
}
export const hasNext = () => index >= 0 && index + 1 < queue.length;

export const isPlayingSong = (id: string, key: string | null) => key === songKey(id);
