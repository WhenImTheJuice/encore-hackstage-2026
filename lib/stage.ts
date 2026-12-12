"use client";
// Live stage-break poll helpers shared by the fan vote, the DJ console and the LED screen.
import { useCallback, useEffect, useState } from "react";
import type { ActiveBreakPollResponse, BreakPollView } from "@/shared/contracts";
import type { BreakStageName } from "@/shared/taxonomy";
import { api } from "./api";

export function useCountdown(poll: BreakPollView | null) {
  const [end, setEnd] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!poll || poll.status !== "active") return setEnd(null);
    setEnd(Date.now() + poll.remainingMs);
  }, [poll?.id, poll?.status, poll?.remainingMs]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (end === null) return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [end]);
  const ms = end === null ? 0 : Math.max(0, end - now);
  return { ms, label: `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}` };
}

/** Live poll for one stage: snapshot + server-sent events. */
export function useStagePoll(stage: BreakStageName) {
  const [data, setData] = useState<ActiveBreakPollResponse | null>(null);
  const refresh = useCallback(() => api.activePoll(stage).then(setData).catch(() => {}), [stage]);
  useEffect(() => {
    setData(null);
    void refresh();
    const es = new EventSource(`/api/break-polls/stream?stage=${encodeURIComponent(stage)}`);
    es.addEventListener("poll", (e) => {
      try {
        const d = JSON.parse((e as MessageEvent).data) as Pick<ActiveBreakPollResponse, "poll" | "lastClosedPoll">;
        setData((cur) => (cur ? { ...cur, poll: d.poll, lastClosedPoll: d.lastClosedPoll } : cur));
      } catch {}
    });
    const slow = setInterval(() => void refresh(), 20000);
    return () => {
      es.close();
      clearInterval(slow);
    };
  }, [stage, refresh]);
  return { data, setData, refresh };
}

