"use client";
// Local UI state only (the server owns tracks, votes, sessions): language, catalog gaps
// (the backend takes them per request, like the original dashboard did), fan stats.
import { useSyncExternalStore } from "react";
import type { CatalogGap } from "@/shared/contracts";
import { DEFAULT_CATALOG_GAPS, type BreakStageName } from "@/shared/taxonomy";
import { COPY, type Lang } from "./copy";

export interface State {
  lang: Lang;
  gaps: CatalogGap[];
  fan: { heard: number; loved: number; stage: BreakStageName; taste: string[] };
  antiBiasSeed: string;
}

const KEY = "encore:v2";
const defaultGaps = (): CatalogGap[] =>
  DEFAULT_CATALOG_GAPS.map((g) => ({ ...g, genres: [...g.genres], languages: [...g.languages], vocals: [...g.vocals], moods: [...g.moods] }));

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
    const s: State = { ...initial, ...saved, fan: { ...initial.fan, ...(saved.fan ?? {}) } };
    if (!Array.isArray(s.gaps)) s.gaps = defaultGaps();
    if (!saved.antiBiasSeed) s.antiBiasSeed = Math.random().toString(36).slice(2, 10);
    return s;
  } catch {
    return initial;
  }
}

if (typeof window !== "undefined") {
  state = load();
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    state = load();
    listeners.forEach((l) => l());
  });
}

function setState(fn: (s: State) => State) {
  state = fn(state);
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
