"use client";
// Minimal stale-while-revalidate hook: cached per key across pages, optional polling.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiError } from "./api";

const cache = new Map<string, unknown>();

export function useApi<T>(key: string | null, fetcher: () => Promise<T>, opts: { refreshMs?: number } = {}) {
  const [data, setData] = useState<T | undefined>(() => (key ? (cache.get(key) as T | undefined) : undefined));
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(key) && !cache.has(key ?? ""));
  const fn = useRef(fetcher);
  fn.current = fetcher;
  const alive = useRef(true);

  const reload = useCallback(async () => {
    if (!key) return;
    try {
      const d = await fn.current();
      cache.set(key, d);
      if (alive.current) {
        setData(d);
        setError(null);
      }
      return d;
    } catch (e) {
      if (alive.current) setError(e as ApiError);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [key]);

  useEffect(() => {
    alive.current = true;
    if (!key) return;
    if (cache.has(key)) setData(cache.get(key) as T);
    void reload();
    const id = opts.refreshMs ? setInterval(() => void reload(), opts.refreshMs) : undefined;
    return () => {
      alive.current = false;
      if (id) clearInterval(id);
    };
  }, [key, opts.refreshMs, reload]);

  const mutate = useCallback(
    (next: T | ((cur: T | undefined) => T)) => {
      setData((cur) => {
        const v = typeof next === "function" ? (next as (c: T | undefined) => T)(cur) : next;
        if (key) cache.set(key, v);
        return v;
      });
    },
    [key],
  );

  return { data, error, loading, reload, mutate };
}

export function clearApiCache() {
  cache.clear();
}
