"use client";
// Full songs like a music app: a reactive queue on top of the one audio engine, plus a dock for platform players.
// Songs the artist linked to YouTube / SoundCloud / Spotify / Apple Music play in that platform's own
// player (the listen counts for the artist there); uploaded-only songs play here, whole.
import { useSyncExternalStore } from "react";
import { ensureVoter, req } from "@/lib/api";
import { enc, type LinkItem, type SongItem } from "@/lib/encore";
import { engine } from "@/lib/player";
import { getState } from "@/lib/store";
import { hashString } from "@/lib/util";
import { toast } from "@/components/ui";

export type Playable = SongItem | LinkItem;
export type RepeatMode = "off" | "all" | "one";

export interface QueueEntry {
  qid: string;
  item: Playable;
  source: "context" | "user";
}

export interface QueueState {
  entries: QueueEntry[];
  index: number;
  repeat: RepeatMode;
  shuffle: boolean;
  originalOrder: QueueEntry[];
}

type RecordPlayRef = { trackId: string } | { linkId: string };
interface EncPlayExt {
  recordPlay?: (ref: RecordPlayRef) => Promise<unknown>;
}

const T = {
  ro: { playNext: "Urmează imediat", added: "Adăugată în coadă" },
  en: { playNext: "Playing next", added: "Added to queue" },
};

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

// ---------------------------------------------------------------- reactive queue store
const EMPTY_QUEUE: QueueState = {
  entries: [],
  index: -1,
  repeat: "off",
  shuffle: false,
  originalOrder: [],
};

let qState: QueueState = EMPTY_QUEUE;
let qidSeq = 0;
const queueSubs = new Set<() => void>();

function nextQid(item: Playable): string {
  qidSeq += 1;
  return `q${qidSeq}-${item.kind}-${item.id}`;
}

function setQueueState(next: QueueState) {
  qState = next;
  queueSubs.forEach((f) => f());
}

const subscribeQueue = (cb: () => void) => {
  queueSubs.add(cb);
  return () => queueSubs.delete(cb);
};

export function useQueue(): QueueState {
  return useSyncExternalStore(subscribeQueue, () => qState, () => EMPTY_QUEUE);
}

export function getQueue(): QueueState {
  return qState;
}

export const songKey = (id: string) => `song:${id}`;

export const hasNext = () =>
  qState.index >= 0 && (qState.index + 1 < qState.entries.length || (qState.repeat === "all" && qState.entries.length > 0));

export function useHasNext(): boolean {
  const q = useQueue();
  return q.index >= 0 && (q.index + 1 < q.entries.length || (q.repeat === "all" && q.entries.length > 0));
}

function fisherYates<T>(arr: readonly T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

/** Fire-and-forget play history recording for full-song listens (never invoked for blind /vote hooks). */
function recordPlaySafe(item: Playable) {
  const ref: RecordPlayRef = item.kind === "link" ? { linkId: item.id } : { trackId: item.id };
  const ext = enc as unknown as EncPlayExt;
  if (typeof ext.recordPlay === "function") {
    void ext.recordPlay(ref).catch(() => {});
    return;
  }
  void ensureVoter()
    .then(() => req("POST", "/api/fan/history", ref))
    .catch(() => {});
}

function playAt(i: number, visited = 0): void {
  const entry = qState.entries[i];
  if (!entry) return;
  const it = entry.item;

  if (it.kind === "track" && !it.embed && !it.audioUrl) {
    if (visited + 1 >= qState.entries.length) {
      engine.stop();
      openEmbed(null);
      return;
    }
    const nextIdx = i + 1 < qState.entries.length ? i + 1 : qState.repeat === "all" ? 0 : -1;
    if (nextIdx >= 0) playAt(nextIdx, visited + 1);
    return;
  }

  setQueueState({ ...qState, index: i });
  recordPlaySafe(it);

  if (it.kind === "link") {
    openEmbed(it);
    return;
  }
  if (it.embed) {
    openEmbed(it.embed);
    return;
  }
  if (!it.audioUrl) return;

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
  if (items.length === 0) return;
  const originalOrder: QueueEntry[] = items.map((item) => ({
    qid: nextQid(item),
    item,
    source: "context",
  }));
  const clampedStart = Math.max(0, Math.min(start, originalOrder.length - 1));

  if (shuffle) {
    const pickIdx = start > 0 ? clampedStart : Math.floor(Math.random() * originalOrder.length);
    const first = originalOrder[pickIdx]!;
    const rest = originalOrder.filter((_, idx) => idx !== pickIdx);
    const entries = [first, ...fisherYates(rest)];
    setQueueState({
      ...qState,
      entries,
      index: 0,
      shuffle: true,
      originalOrder,
    });
    playAt(0);
    return;
  }

  setQueueState({
    ...qState,
    entries: [...originalOrder],
    index: clampedStart,
    shuffle: false,
    originalOrder,
  });
  playAt(clampedStart);
}

/** Non-destructive shuffle toggle: preserves current track and user-queued items, restores originalOrder when off. */
export function toggleShuffle() {
  const { entries, index, shuffle, originalOrder } = qState;
  const cur = index >= 0 ? entries[index] ?? null : null;

  if (!shuffle) {
    if (entries.length <= 1) {
      setQueueState({ ...qState, shuffle: true });
      return;
    }
    const upcomingUser = index >= 0 ? entries.slice(index + 1).filter((e) => e.source === "user") : [];
    const pinnedIds = new Set<string>([...(cur ? [cur.qid] : []), ...upcomingUser.map((e) => e.qid)]);
    const pool = entries.filter((e) => !pinnedIds.has(e.qid));
    const shuffled = fisherYates(pool);
    const nextEntries = cur ? [cur, ...upcomingUser, ...shuffled] : [...upcomingUser, ...shuffled];
    setQueueState({
      ...qState,
      entries: nextEntries,
      index: cur ? 0 : -1,
      shuffle: true,
    });
    return;
  }

  // Restore original order while keeping remaining user-queued items right after the current track.
  const upcomingUser = index >= 0 ? entries.slice(index + 1).filter((e) => e.source === "user") : [];
  const userIds = new Set(upcomingUser.map((e) => e.qid));
  const baseContext = originalOrder.filter((e) => !userIds.has(e.qid));

  let restored: QueueEntry[];
  if (cur) {
    const curPos = baseContext.findIndex((e) => e.qid === cur.qid);
    if (curPos >= 0) {
      restored = [...baseContext.slice(0, curPos + 1), ...upcomingUser, ...baseContext.slice(curPos + 1)];
    } else {
      restored = [cur, ...upcomingUser, ...baseContext];
    }
  } else {
    restored = [...upcomingUser, ...baseContext];
  }

  const nextIndex = cur ? restored.findIndex((e) => e.qid === cur.qid) : -1;
  setQueueState({
    ...qState,
    entries: restored,
    index: nextIndex,
    shuffle: false,
  });
}

export function cycleRepeat() {
  const next: RepeatMode = qState.repeat === "off" ? "all" : qState.repeat === "all" ? "one" : "off";
  setQueueState({ ...qState, repeat: next });
}

/** Skip to next item (or repeat current on auto-end when repeat === "one", wrap on repeat === "all"). */
export function playNext(auto = false) {
  const { entries, index, repeat } = qState;
  if (entries.length === 0 || index < 0) return;

  if (auto && repeat === "one") {
    const cur = entries[index];
    if (cur && cur.item.kind === "track" && !cur.item.embed) {
      engine.replayCurrent();
    }
    return;
  }

  if (index + 1 < entries.length) {
    playAt(index + 1);
    return;
  }

  if (repeat === "all") {
    playAt(0);
    return;
  }

  if (auto) {
    engine.stop();
    openEmbed(null);
  }
}

/** Restart current track if past 3 seconds; otherwise go to previous track (or wrap on repeat === "all"). */
export function playPrev() {
  const { entries, index, repeat } = qState;
  if (entries.length === 0 || index < 0) return;

  if (engine.time() > 3) {
    engine.replayCurrent();
    return;
  }

  if (index > 0) {
    playAt(index - 1);
    return;
  }

  if (repeat === "all") {
    playAt(entries.length - 1);
    return;
  }

  engine.replayCurrent();
}

/** Insert an item immediately after the currently playing track. */
export function playNextInQueue(item: Playable) {
  const label = T[getState().lang].playNext;
  if (qState.index < 0 || qState.entries.length === 0) {
    playList([item], 0, false);
    toast(label);
    return;
  }
  const entry: QueueEntry = { qid: nextQid(item), item, source: "user" };
  const nextEntries = [...qState.entries];
  nextEntries.splice(qState.index + 1, 0, entry);
  setQueueState({ ...qState, entries: nextEntries });
  toast(label);
}

/** Append an item after any existing user-queued items (Apple Music "Add to Queue" semantics). */
export function addToQueue(item: Playable) {
  const label = T[getState().lang].added;
  if (qState.index < 0 || qState.entries.length === 0) {
    playList([item], 0, false);
    toast(label);
    return;
  }
  const entry: QueueEntry = { qid: nextQid(item), item, source: "user" };
  let insertAt = qState.index + 1;
  while (insertAt < qState.entries.length && qState.entries[insertAt]!.source === "user") {
    insertAt += 1;
  }
  const nextEntries = [...qState.entries];
  nextEntries.splice(insertAt, 0, entry);
  setQueueState({ ...qState, entries: nextEntries });
  toast(label);
}

export function removeFromQueue(qid: string) {
  const pos = qState.entries.findIndex((e) => e.qid === qid);
  if (pos < 0) return;

  const nextEntries = qState.entries.filter((e) => e.qid !== qid);
  const nextOriginal = qState.originalOrder.filter((e) => e.qid !== qid);

  if (pos < qState.index) {
    setQueueState({ ...qState, entries: nextEntries, originalOrder: nextOriginal, index: qState.index - 1 });
    return;
  }
  if (pos > qState.index) {
    setQueueState({ ...qState, entries: nextEntries, originalOrder: nextOriginal });
    return;
  }

  // Removing the currently playing item.
  if (nextEntries.length === 0) {
    setQueueState({ ...qState, entries: [], originalOrder: nextOriginal, index: -1 });
    engine.stop();
    openEmbed(null);
    return;
  }
  const target = Math.min(pos, nextEntries.length - 1);
  setQueueState({ ...qState, entries: nextEntries, originalOrder: nextOriginal, index: target });
  playAt(target);
}

export function reorderQueue(fromIdx: number, toIdx: number) {
  const { entries, index } = qState;
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= entries.length || toIdx >= entries.length) return;
  const curQid = index >= 0 ? entries[index]?.qid ?? null : null;
  const nextEntries = [...entries];
  const [moved] = nextEntries.splice(fromIdx, 1);
  if (!moved) return;
  nextEntries.splice(toIdx, 0, moved);
  const nextIndex = curQid ? nextEntries.findIndex((e) => e.qid === curQid) : -1;
  setQueueState({ ...qState, entries: nextEntries, index: nextIndex });
}

export function jumpToQueue(idx: number) {
  if (idx < 0 || idx >= qState.entries.length) return;
  playAt(idx);
}

export function clearUpNext() {
  if (qState.index < 0) {
    setQueueState({ ...qState, entries: [], originalOrder: [] });
    return;
  }
  const kept = qState.entries.slice(0, qState.index + 1);
  const keptIds = new Set(kept.map((e) => e.qid));
  const nextOriginal = qState.originalOrder.filter((e) => keptIds.has(e.qid));
  setQueueState({ ...qState, entries: kept, originalOrder: nextOriginal });
}

/** Called from the shell when a song ends naturally. */
export function advance(endedKey: string | null) {
  const cur = qState.entries[qState.index];
  if (!endedKey || !cur || cur.item.kind !== "track" || songKey(cur.item.id) !== endedKey) return;
  playNext(true);
}

export const isPlayingSong = (id: string, key: string | null) => key === songKey(id);
