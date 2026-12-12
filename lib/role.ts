"use client";
// The demo "account": which side of Encore this laptop is showing. Stored in a plain cookie so the
// server layout renders the same navigation on first paint (no flash, no hydration mismatch).
import { useSyncExternalStore } from "react";

export type Role = "fan" | "artist" | "label";
const KEY = "encore_role";
const subs = new Set<() => void>();
let current: Role | null = null;

function read(): Role {
  if (current) return current;
  const m = typeof document !== "undefined" ? document.cookie.match(/(?:^|; )encore_role=(fan|artist|label)/) : null;
  current = (m?.[1] as Role | undefined) ?? "fan";
  return current;
}

export function setStoredRole(r: Role) {
  current = r;
  document.cookie = `${KEY}=${r}; Path=/; Max-Age=${60 * 60 * 24 * 30}; SameSite=Lax`;
  subs.forEach((f) => f());
}

export function useStoredRole(initial: Role): Role {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    read,
    () => initial,
  );
}

const LABEL_PATHS = ["/dashboard", "/radar", "/dj"];
const ARTIST_PATHS = ["/artist", "/upload"];
const under = (path: string, roots: string[]) => roots.some((r) => path === r || path.startsWith(r + "/"));

/** Label/artist-only pages decide the role; shared pages keep what the corner switch says. */
export function roleFor(path: string, stored: Role): Role {
  if (under(path, LABEL_PATHS)) return "label";
  if (under(path, ARTIST_PATHS)) return "artist";
  if (path.startsWith("/a/")) return stored;
  return stored === "artist" ? "artist" : "fan";
}

/** Pages where the song must stay anonymous: they own their playback. */
export const isBlindPath = (path: string) =>
  path === "/vote" || path.startsWith("/break") || path.startsWith("/dashboard/compare");

/** Client-side navigations this page load (so "Back" knows it can go back inside the app). */
export const nav = { count: 0 };
