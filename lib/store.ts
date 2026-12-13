"use client";
// Local UI state only (the server owns tracks, votes, sessions): language, catalog gaps
// (the backend takes them per request, like the original dashboard did), fan stats.
import { useSyncExternalStore } from "react";
import type { CatalogGap } from "@/shared/contracts";
import {
  DEFAULT_CATALOG_GAPS,
  GAP_PRIORITIES,
  GENRES,
  LANGUAGES,
  MOODS,
  VOCAL_TYPES,
  type BreakStageName,
} from "@/shared/taxonomy";
import { COPY, type Lang } from "./copy";

export interface State {
  lang: Lang;
  gaps: CatalogGap[];
  fan: { heard: number; loved: number; stage: BreakStageName; taste: string[] };
  antiBiasSeed: string;
}

const KEY = "encore:v2";
const GENRE_SET = new Set<string>(GENRES);
const LANG_SET = new Set<string>(LANGUAGES);
const VOCAL_SET = new Set<string>(VOCAL_TYPES);
const MOOD_SET = new Set<string>(MOODS);
const PRIO_SET = new Set<string>(GAP_PRIORITIES);

const defaultGaps = (): CatalogGap[] =>
  DEFAULT_CATALOG_GAPS.map((g) => ({ ...g, genres: [...g.genres], languages: [...g.languages], vocals: [...g.vocals], moods: [...g.moods] }));

function isValidGap(x: unknown): x is CatalogGap {
  if (!x || typeof x !== "object") return false;
  const g = x as Record<string, unknown>;
  if (typeof g.id !== "string" || !/^[a-z0-9_-]{2,64}$/.test(g.id.trim())) return false;
  if (typeof g.label !== "string" || g.label.trim().length < 3 || g.label.trim().length > 140) return false;
  if (g.description !== undefined && (typeof g.description !== "string" || g.description.trim().length > 400)) return false;
  if (!Array.isArray(g.genres) || g.genres.length > GENRES.length || !g.genres.every((v) => typeof v === "string" && GENRE_SET.has(v))) return false;
  if (!Array.isArray(g.languages) || g.languages.length > LANGUAGES.length || !g.languages.every((v) => typeof v === "string" && LANG_SET.has(v))) return false;
  if (!Array.isArray(g.vocals) || g.vocals.length > VOCAL_TYPES.length || !g.vocals.every((v) => typeof v === "string" && VOCAL_SET.has(v))) return false;
  if (!Array.isArray(g.moods) || g.moods.length > MOODS.length || !g.moods.every((v) => typeof v === "string" && MOOD_SET.has(v))) return false;
  if (typeof g.priority !== "string" || !PRIO_SET.has(g.priority)) return false;
  if (typeof g.active !== "boolean") return false;
  return true;
}

function syncDocLang(lang: Lang) {
  if (typeof document !== "undefined" && document.documentElement.lang !== lang) {
    document.documentElement.lang = lang;
  }
}

const initial: State = {
  lang: "ro",
  gaps: defaultGaps(),
  fan: { heard: 0, loved: 0, stage: "Scena Principala", taste: [] },
  antiBiasSeed: "demo",
};

let state: State = initial;
const listeners = new Set<() => void>();

function load(): State {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<State>;
    const lang: Lang = saved.lang === "en" || saved.lang === "ro" ? saved.lang : "ro";
    const rawTaste = saved.fan?.taste;
    const taste = Array.isArray(rawTaste) ? rawTaste.filter((v): v is string => typeof v === "string" && GENRE_SET.has(v)).slice(-3) : [];
    const s: State = {
      ...initial,
      ...saved,
      lang,
      fan: { ...initial.fan, ...(saved.fan ?? {}), taste },
    };
    if (!Array.isArray(s.gaps) || !s.gaps.every(isValidGap)) s.gaps = defaultGaps();
    if (!saved.antiBiasSeed) s.antiBiasSeed = Math.random().toString(36).slice(2, 10);
    return s;
  } catch {
    return initial;
  }
}

if (typeof window !== "undefined") {
  state = load();
  syncDocLang(state.lang);
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    state = load();
    syncDocLang(state.lang);
    listeners.forEach((l) => l());
  });
}

function setState(fn: (s: State) => State) {
  state = fn(state);
  syncDocLang(state.lang);
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {}
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function useAppState(): State {
  return useSyncExternalStore(subscribe, () => state, () => initial);
}
export function useCopy() {
  return COPY[useAppState().lang];
}
export function getState() {
  return state;
}

export const actions = {
  setLang: (lang: Lang) => setState((s) => ({ ...s, lang })),
  setGap: (id: string, patch: Partial<CatalogGap>) => setState((s) => ({ ...s, gaps: s.gaps.map((g) => (g.id === id ? { ...g, ...patch } : g)) })),
  addGap: (g: CatalogGap) => setState((s) => ({ ...s, gaps: [...s.gaps, g] })),
  removeGap: (id: string) => setState((s) => ({ ...s, gaps: s.gaps.filter((g) => g.id !== id) })),
  fanHeard: () => setState((s) => ({ ...s, fan: { ...s.fan, heard: s.fan.heard + 1 } })),
  fanLoved: () => setState((s) => ({ ...s, fan: { ...s.fan, loved: s.fan.loved + 1 } })),
  setStage: (stage: BreakStageName) => setState((s) => ({ ...s, fan: { ...s.fan, stage } })),
  toggleTaste: (g: string) =>
    setState((s) => {
      const has = s.fan.taste.includes(g);
      return { ...s, fan: { ...s.fan, taste: has ? s.fan.taste.filter((x) => x !== g) : [...s.fan.taste, g].slice(-3) } };
    }),
  newAntiBiasSeed: () => setState((s) => ({ ...s, antiBiasSeed: Math.random().toString(36).slice(2, 10) })),
  reset: () =>
    setState((s) => ({ ...initial, lang: s.lang, gaps: defaultGaps(), antiBiasSeed: Math.random().toString(36).slice(2, 10) })),
};
