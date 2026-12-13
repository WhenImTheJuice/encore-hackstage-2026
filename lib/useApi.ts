"use client";
// Minimal stale-while-revalidate hook: cached per key across pages, optional polling.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiError } from "./api";

const cache = new Map<string, unknown>();
let cacheEpoch = 0;

interface ApiState<T> {
  key: string | null;
  data: T | undefined;
  error: ApiError | null;
  loading: boolean;
}

export function useApi<T>(key: string | null, fetcher: () => Promise<T>, opts: { refreshMs?: number } = {}) {
  const [state, setState] = useState<ApiState<T>>(() => ({
    key,
    data: key ? (cache.get(key) as T | undefined) : undefined,
    error: null,
    loading: Boolean(key) && !cache.has(key ?? ""),
  }));
  const fn = useRef(fetcher);
  fn.current = fetcher;
  const alive = useRef(true);
  const gen = useRef(0);
  const activeKey = useRef<string | null>(key);
  activeKey.current = key;

  const reload = useCallback(async () => {
    if (!key) return;
    const myGen = ++gen.current;
    const myEpoch = cacheEpoch;
    try {
      const d = await fn.current();
      if (cacheEpoch === myEpoch) cache.set(key, d);
      if (alive.current && gen.current === myGen && activeKey.current === key) {
        setState({ key, data: d, error: null, loading: false });
      }
      return d;
    } catch (e) {
      if (alive.current && gen.current === myGen && activeKey.current === key) {
        setState((prev) => ({
          key,
          data: prev.key === key ? prev.data : (cache.get(key) as T | undefined),
          error: e as ApiError,
          loading: false,
        }));
      }
    }
  }, [key]);

  useEffect(() => {
    alive.current = true;
    if (!key) {
      gen.current++;
      setState({ key: null, data: undefined, error: null, loading: false });
      return () => {
        alive.current = false;
      };
    }
    if (cache.has(key)) {
      setState({ key, data: cache.get(key) as T, error: null, loading: false });
    } else {
      setState({ key, data: undefined, error: null, loading: true });
    }
    void reload();
    const id = opts.refreshMs ? setInterval(() => void reload(), opts.refreshMs) : undefined;
    return () => {
      alive.current = false;
      gen.current++;
      if (id) clearInterval(id);
    };
  }, [key, opts.refreshMs, reload]);

  const mutate = useCallback(
    (next: T | ((cur: T | undefined) => T)) => {
      setState((prev) => {
        const cur = prev.key === key ? prev.data : (key ? (cache.get(key) as T | undefined) : undefined);
        const v = typeof next === "function" ? (next as (c: T | undefined) => T)(cur) : next;
        if (key) cache.set(key, v);
        return { key, data: v, error: null, loading: false };
      });
    },
    [key],
  );

  const synced = state.key === key;
  const data = synced ? state.data : key ? (cache.get(key) as T | undefined) : undefined;
  const error = synced ? state.error : null;
  const loading = synced ? state.loading : Boolean(key) && !cache.has(key ?? "");

  return { data, error, loading, reload, mutate };
}

export function clearApiCache() {
  cacheEpoch++;
  cache.clear();
}
