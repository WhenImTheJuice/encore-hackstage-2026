"use client";
// DJ Console v2: 2-column Mastering-Room layout (fits 1440×900), 3-stage overview dots,
// single & full-playlist voting (2..12 songs), live queue + headphone cue, PA auto-advance deck,
// emergency backup track, crowd pulse + reactions, timer controls, LED screen mode & sponsor bar.
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  Flame,
  Heart,
  History,
  Pause,
  Play,
  Plus,
  SkipForward,
  Ticket,
  Wind,
  XCircle,
} from "lucide-react";
import QRCode from "qrcode";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { HistoryDrawer } from "@/components/dj/HistoryDrawer";
import { Queue } from "@/components/dj/Queue";
import { SetupBar, type DraftOption, type SetupConfig, type Vibe } from "@/components/dj/SetupBar";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PageHead } from "@/components/Shell";
import { AiPill, Segmented, Sheet, Switch, toast } from "@/components/ui";
import { api, type ApiError } from "@/lib/api";
import { count, dec, L } from "@/lib/labels";
import { usePublicOrigin } from "@/lib/origin";
import { engine, usePlayer } from "@/lib/player";
import { useCountdown, useStagePoll } from "@/lib/stage";
import { actions, useAppState, useCopy } from "@/lib/store";
import { coverSeed } from "@/lib/util";
import type { BreakPollView, DashboardTrackItem } from "@/shared/contracts";
import {
  BREAK_SCREEN_MODES,
  BREAK_STAGE_NAMES,
  type BreakScreenMode,
  type BreakStageName,
} from "@/shared/taxonomy";

const DEFAULT_SPONSOR_LABEL = "Partener Encore";

function sanitizeSponsorInput(raw: string | null | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/\s*\(fictiv\)\s*/gi, " ")
    .replace(/^break\s+oferit\s+de\s+/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return cleaned || DEFAULT_SPONSOR_LABEL;
}

const STAGE_SLUGS: Record<BreakStageName, string> = {
  "Scena Principala": "scena-principala",
  "Scena Apus": "scena-apus",
  "Scena Noapte": "scena-noapte",
};

const SCREEN_MODE_LABELS: Record<"ro" | "en", Record<BreakScreenMode, string>> = {
  ro: { auto: "Auto", vote: "Vot", queue: "Coadă", sponsor: "Sponsor", qr: "QR" },
  en: { auto: "Auto", vote: "Vote", queue: "Queue", sponsor: "Sponsor", qr: "QR" },
};

interface StageOverviewEntry {
  stageName: BreakStageName;
  status: "active" | "idle" | "closed" | "playing" | string;
  remainingMs?: number;
  paused?: boolean;
  totalVotes?: number;
  votesPerMin?: number;
  backupTrackId?: string | null;
  sponsorLabel?: string | null;
  sponsorOn?: boolean;
  screenMode?: BreakScreenMode;
}

function normalizeOverview(raw: unknown): Map<BreakStageName, StageOverviewEntry> {
  const map = new Map<BreakStageName, StageOverviewEntry>();
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { stages?: unknown }).stages)
      ? ((raw as { stages: unknown[] }).stages)
      : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const stageName = rec.stageName as BreakStageName | undefined;
    if (!stageName || !(BREAK_STAGE_NAMES as readonly string[]).includes(stageName)) continue;
    const pollObj = rec.poll as Record<string, unknown> | null | undefined;
    const settingsObj = rec.settings as Record<string, unknown> | null | undefined;
    const status =
      typeof rec.status === "string"
        ? rec.status
        : pollObj?.status === "active"
          ? "active"
          : "idle";
    map.set(stageName, {
      stageName,
      status,
      remainingMs:
        typeof rec.remainingMs === "number"
          ? rec.remainingMs
          : typeof pollObj?.remainingMs === "number"
            ? pollObj.remainingMs
            : undefined,
      paused: Boolean(rec.paused ?? pollObj?.paused),
      totalVotes:
        typeof rec.totalVotes === "number"
          ? rec.totalVotes
          : typeof pollObj?.totalVotes === "number"
            ? pollObj.totalVotes
            : undefined,
      votesPerMin:
        typeof rec.votesPerMin === "number"
          ? rec.votesPerMin
          : typeof pollObj?.votesPerMinute === "number"
            ? pollObj.votesPerMinute
            : undefined,
      backupTrackId:
        (rec.backupTrackId as string | null | undefined) ??
        (settingsObj?.backupTrackId as string | null | undefined) ??
        null,
      sponsorLabel:
        (rec.sponsorLabel as string | null | undefined) ??
        (settingsObj?.sponsorLabel as string | null | undefined) ??
        null,
      sponsorOn: Boolean(rec.sponsorOn ?? settingsObj?.sponsorOn),
      screenMode:
        ((rec.screenMode ?? settingsObj?.screenMode) as BreakScreenMode | undefined) ?? undefined,
    });
  }
  return map;
}

function formatMs(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

interface DeckTrack {
  trackId: string;
  title: string;
  artistName: string;
  audioUrl: string | null;
  hookStartS: number;
  hookEndS: number;
  fullDurationS: number;
  coverUrl: string | null;
  label: string;
  isLiveNow: boolean;
}

export default function DjPage() {
  const t = useCopy();
  const s = useAppState();
  const ro = s.lang === "ro";
  const p = usePlayer();
  const origin = usePublicOrigin();
  const stage = s.fan.stage;
  const { data, refresh } = useStagePoll(stage);
  const poll = data?.poll ?? null;
  const last = data?.lastClosedPoll ?? null;
  const cd = useCountdown(poll);

  // Idle setup state
  const [out, setOut] = useState<Vibe>({ genre: "trap", energy: 4 });
  const [inc, setInc] = useState<Vibe>({ genre: "house", energy: 3 });
  const [config, setConfig] = useState<SetupConfig>({
    mode: "playlist",
    optionCount: 6,
    picksMax: 3,
    breakMinutes: 20,
    durationS: 60,
    energyTemplate: "wave",
  });
  const [draftOptions, setDraftOptions] = useState<DraftOption[]>([]);
  const [question, setQuestion] = useState("");
  const [aiMeta, setAiMeta] = useState<{ generated: boolean; provider: string; outLabel: string; incLabel: string }>({
    generated: false,
    provider: "manual",
    outLabel: "",
    incLabel: "",
  });

  // Console state
  const [setupBusy, setSetupBusy] = useState<"suggest" | "launch" | null>(null);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [overview, setOverview] = useState<Map<BreakStageName, StageOverviewEntry>>(new Map());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [ticket, setTicket] = useState<{ displayCode: string; rawCode: string; svg: string; url: string } | null>(null);

  // Stage settings (LED screen mode, sponsor, backup track)
  const [screenMode, setScreenMode] = useState<BreakScreenMode>("auto");
  const [sponsorOn, setSponsorOn] = useState(false);
  const [sponsorLabel, setSponsorLabel] = useState(DEFAULT_SPONSOR_LABEL);
  const [backupTrackId, setBackupTrackId] = useState<string>("");
  const [catalogTracks, setCatalogTracks] = useState<DashboardTrackItem[]>([]);
  const [deckLoading, setDeckLoading] = useState(false);
  const [optimisticLiveId, setOptimisticLiveId] = useState<string | null>(null);
  const audioCache = useRef<Map<string, { url: string; durationS: number; hookStartS: number; hookEndS: number; coverUrl: string | null }>>(
    new Map(),
  );
  const autoAdvanceHandled = useRef<string | null>(null);

  // Poll 3-stage overview every 5s
  const fetchOverview = useCallback(async () => {
    try {
      const res = await api.djOverview();
      setOverview(normalizeOverview(res));
    } catch {
      /* overview is progressive enhancement; main stage SSE still drives active view */
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
    const id = setInterval(() => void fetchOverview(), 5000);
    return () => clearInterval(id);
  }, [fetchOverview]);

  // Load approved tracks once for the emergency backup track selector
  useEffect(() => {
    api
      .dashboardTracks({ mode: "triaged", enableAntiBias: false })
      .then((res) => {
        const approved = res.tracks.filter((tr) => tr.status === "ready" && tr.moderation === "approved");
        setCatalogTracks(approved);
      })
      .catch(() => {});
  }, []);

  // Sync stage settings from live poll / overview when switching stages or receiving SSE updates
  const stageOv = overview.get(stage);
  useEffect(() => {
    const modeFromServer = poll?.screenMode ?? last?.screenMode ?? stageOv?.screenMode;
    setScreenMode(modeFromServer ?? "auto");
    const spOn = poll?.sponsorOn ?? stageOv?.sponsorOn;
    setSponsorOn(Boolean(spOn));
    const spLabel = poll?.sponsorLabel ?? stageOv?.sponsorLabel;
    setSponsorLabel(sanitizeSponsorInput(spLabel));
    if (stageOv?.backupTrackId !== undefined && stageOv.backupTrackId !== null) {
      setBackupTrackId(stageOv.backupTrackId);
    }
  }, [stage, poll?.screenMode, poll?.sponsorOn, poll?.sponsorLabel, last?.screenMode, stageOv?.screenMode, stageOv?.sponsorOn, stageOv?.sponsorLabel, stageOv?.backupTrackId]);

  // Pick a sensible default backup track if none saved yet
  useEffect(() => {
    if (!backupTrackId && catalogTracks.length > 0) {
      setBackupTrackId(catalogTracks[0]!.trackId);
    }
  }, [backupTrackId, catalogTracks]);

  const activeQueuePoll: BreakPollView | null = useMemo(() => {
    if (poll) return poll;
    if (last && last.status === "closed" && (last.nowPlaying || (last.queue && last.queue.length > 0) || last.totalVotes > 0)) {
      return last;
    }
    return null;
  }, [poll, last]);

  // Resolve current PA deck track
  const deckTrack: DeckTrack | null = useMemo(() => {
    if (activeQueuePoll?.nowPlaying) {
      const np = activeQueuePoll.nowPlaying;
      const opt = activeQueuePoll.options.find((o) => o.trackId === np.trackId);
      return {
        trackId: np.trackId,
        title: np.title,
        artistName: np.artistName,
        audioUrl: np.audioUrl ?? np.previewUrl ?? opt?.previewUrl ?? null,
        hookStartS: np.hookStartS ?? opt?.hookStartS ?? 0,
        hookEndS: np.hookEndS ?? opt?.hookEndS ?? 15,
        fullDurationS: np.effectiveDurationS ?? np.durationS ?? 210,
        coverUrl: (opt as { coverUrl?: string | null } | undefined)?.coverUrl ?? null,
        label: ro ? "Acum pe boxe" : "On the speakers",
        isLiveNow: true,
      };
    }

    const firstQueued = activeQueuePoll?.queue?.find((q) => q.status === "queued");
    if (firstQueued && activeQueuePoll) {
      const opt = activeQueuePoll.options.find((o) => o.trackId === firstQueued.trackId);
      const liveNow = optimisticLiveId === firstQueued.trackId || p.key === `dj-deck:${stage}:${firstQueued.trackId}`;
      return {
        trackId: firstQueued.trackId,
        title: firstQueued.title,
        artistName: firstQueued.artistName,
        audioUrl: firstQueued.audioUrl ?? firstQueued.previewUrl ?? opt?.previewUrl ?? null,
        hookStartS: firstQueued.hookStartS ?? opt?.hookStartS ?? 0,
        hookEndS: firstQueued.hookEndS ?? opt?.hookEndS ?? 15,
        fullDurationS: firstQueued.effectiveDurationS ?? firstQueued.durationS ?? 210,
        coverUrl: (opt as { coverUrl?: string | null } | undefined)?.coverUrl ?? null,
        label: liveNow ? (ro ? "Acum pe boxe" : "On the speakers") : t.dj.nextUp,
        isLiveNow: liveNow,
      };
    }

    // Closed winner ONLY when votes > 0 (never show 0-vote fake winner!)
    if (!poll && last && last.status === "closed" && last.totalVotes > 0 && last.winnerTrackId) {
      const w = last.options.find((o) => o.trackId === last.winnerTrackId);
      if (w) {
        const liveNow = optimisticLiveId === w.trackId || p.key === `dj-deck:${stage}:${w.trackId}`;
        return {
          trackId: w.trackId,
          title: w.title,
          artistName: w.artistName,
          audioUrl: w.previewUrl,
          hookStartS: w.hookStartS,
          hookEndS: w.hookEndS,
          fullDurationS: 210,
          coverUrl: (w as { coverUrl?: string | null }).coverUrl ?? null,
          label: liveNow ? (ro ? "Acum pe boxe" : "On the speakers") : t.dj.nextUp,
          isLiveNow: liveNow,
        };
      }
    }

    if (poll && poll.options.length > 0) {
      const lead = [...poll.options].sort((a, b) => b.votes - a.votes || a.slotOrder - b.slotOrder)[0]!;
      const liveNow = optimisticLiveId === lead.trackId || p.key === `dj-deck:${stage}:${lead.trackId}`;
      return {
        trackId: lead.trackId,
        title: lead.title,
        artistName: lead.artistName,
        audioUrl: lead.previewUrl,
        hookStartS: lead.hookStartS,
        hookEndS: lead.hookEndS,
        fullDurationS: 210,
        coverUrl: (lead as { coverUrl?: string | null }).coverUrl ?? null,
        label: liveNow
          ? ro
            ? "Acum pe boxe"
            : "On the speakers"
          : poll.totalVotes > 0
            ? ro
              ? "Pe locul 1 acum"
              : "Leading now"
            : t.dj.nextUp,
        isLiveNow: liveNow,
      };
    }

    return null;
  }, [activeQueuePoll, poll, last, ro, t.dj.nextUp, optimisticLiveId, p.key, stage]);

  const deckKey = deckTrack ? `dj-deck:${stage}:${deckTrack.trackId}` : null;
  const deckPlaying = Boolean(deckKey && p.key === deckKey && p.playing);

  const playTrackOnDeck = useCallback(
    async (trackId: string, title: string, artistName: string, knownUrl?: string | null, knownCover?: string | null) => {
      const key = `dj-deck:${stage}:${trackId}`;
      if (p.key === key) {
        engine.toggle();
        return;
      }
      let cached = audioCache.current.get(trackId);
      if (!cached) {
        setDeckLoading(true);
        try {
          const detail = await api.labelTrack(trackId);
          const url = detail.track.audioUrl ?? knownUrl ?? null;
          if (!url) {
            toast(ro ? "Piesa nu are fișier audio disponibil." : "No audio file available.", "err");
            return;
          }
          const trimStart = detail.extra?.trimStartS ?? 0;
          const trimEnd = detail.extra?.trimEndS ?? detail.track.durationS ?? 210;
          cached = {
            url,
            durationS: Math.max(15, trimEnd - trimStart),
            hookStartS: trimStart,
            hookEndS: Math.max(trimStart + 15, trimEnd),
            coverUrl: detail.extra?.coverUrl ?? knownCover ?? null,
          };
          audioCache.current.set(trackId, cached);
        } catch (e) {
          if (knownUrl) {
            cached = { url: knownUrl, durationS: 210, hookStartS: 0, hookEndS: 210, coverUrl: knownCover ?? null };
          } else {
            toast((e as ApiError).message || t.common.error, "err");
            return;
          }
        } finally {
          setDeckLoading(false);
        }
      }

      engine.play(
        key,
        { url: cached.url, startS: cached.hookStartS, endS: cached.hookEndS },
        { title, subtitle: artistName, cover: coverSeed(trackId), coverUrl: cached.coverUrl, full: true },
      );
    },
    [p.key, stage, ro, t.common.error],
  );

  // Auto-advance to the next queued track when the current deck track finishes playing.
  useEffect(() => {
    if (!deckKey || p.endedKey !== deckKey || !activeQueuePoll) return;
    if (autoAdvanceHandled.current === deckKey) return;
    autoAdvanceHandled.current = deckKey;
    const pollId = activeQueuePoll.id;
    void (async () => {
      try {
        const res = await api.djAdvanceQueue(pollId, "next");
        await refresh();
        void fetchOverview();
        const nextItem =
          (res as { nowPlaying?: BreakPollView["nowPlaying"]; poll?: BreakPollView } | null)?.nowPlaying ??
          (res as { poll?: BreakPollView } | null)?.poll?.nowPlaying ??
          null;
        if (nextItem) {
          autoAdvanceHandled.current = null;
          await playTrackOnDeck(
            nextItem.trackId,
            nextItem.title,
            nextItem.artistName,
            nextItem.audioUrl ?? nextItem.previewUrl,
          );
        }
      } catch {
        /* queue exhausted or already advanced */
      }
    })();
  }, [p.endedKey, deckKey, activeQueuePoll, refresh, fetchOverview, playTrackOnDeck]);

  // Suggest songs from AI Bridge Curator (2..12)
  const handleSuggest = async () => {
    setSetupBusy("suggest");
    try {
      const res = await api.suggestPoll({
        stageName: stage,
        outgoingVibe: out,
        incomingVibe: inc,
        optionCount: config.optionCount,
      });
      setDraftOptions(
        res.options.map((o) => ({
          trackId: o.trackId,
          title: o.title,
          artistName: o.artistName,
          genre: o.genre,
          moods: o.moods,
          wilsonScore: o.wilsonScore,
          isWildcard: o.isWildcard,
          aiTransitionNote: o.aiTransitionNote,
        })),
      );
      setQuestion(res.question);
      setAiMeta({
        generated: true,
        provider: res.provider,
        outLabel: res.outgoingVibeLabel,
        incLabel: res.incomingVibeLabel,
      });
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setSetupBusy(null);
    }
  };

  // Launch poll (single or playlist)
  const handleLaunch = async () => {
    if (draftOptions.length < 2) return;
    setSetupBusy("launch");
    try {
      const outFallback = `${L.genre(out.genre, s.lang)} (${out.energy}/5)`;
      const incFallback = `${L.genre(inc.genre, s.lang)} (${inc.energy}/5)`;
      await api.createPoll({
        stageName: stage,
        question: question.trim(),
        outgoingVibe: aiMeta.outLabel || outFallback,
        incomingVibe: aiMeta.incLabel || incFallback,
        durationS: config.mode === "playlist" ? config.breakMinutes * 60 : config.durationS,
        breakMinutes: config.breakMinutes,
        mode: config.mode,
        picksMax: config.mode === "playlist" ? Math.min(config.picksMax, draftOptions.length) : 1,
        energyTemplate: config.energyTemplate,
        sponsorLabel: sponsorOn && sponsorLabel.trim().length >= 2 ? sponsorLabel.trim() : null,
        aiGeneratedRationale: aiMeta.generated,
        aiProvider: aiMeta.provider || "manual",
        options: draftOptions.map((o, i) => ({
          trackId: o.trackId,
          slotOrder: i + 1,
          isWildcard: o.isWildcard,
          aiTransitionNote:
            o.aiTransitionNote.trim().length >= 5
              ? o.aiTransitionNote
              : ro
                ? `Potrivire ${L.genre(o.genre, "ro")}`
                : `Matches ${L.genre(o.genre, "en")} vibe`,
        })),
      });
      setDraftOptions([]);
      setQuestion("");
      setAiMeta({ generated: false, provider: "manual", outLabel: "", incLabel: "" });
      await refresh();
      void fetchOverview();
      toast(ro ? "Votul a pornit pe scenă!" : "Vote is live on stage!");
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setSetupBusy(null);
    }
  };

  // Timer actions (+30s, pause/resume, cancel, close)
  const runTimer = async (action: "add30" | "pause" | "resume" | "end" | "cancel") => {
    if (!poll) return;
    setActionBusy(`timer:${action}`);
    try {
      if (action === "cancel") {
        await api.closePoll(poll.id, true);
        toast(ro ? "Runda a fost anulată." : "Round cancelled.");
      } else if (action === "end") {
        if (poll.totalVotes === 0) {
          await api.closePoll(poll.id, true);
          toast(ro ? "Fără voturi — runda a fost anulată." : "No votes — round cancelled.");
        } else {
          await api.closePoll(poll.id, false);
          toast(ro ? "Vot închis." : "Vote closed.");
        }
      } else {
        await api.djTimer(poll.id, action);
        if (action === "add30") toast(ro ? "+30 secunde adăugate" : "+30 seconds added");
      }
      await refresh();
      void fetchOverview();
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setActionBusy(null);
    }
  };

  // Queue reorder / unlock / advance / backup
  const handleReorder = async (order: string[]) => {
    if (!poll) return;
    setActionBusy("queue:reorder");
    try {
      await api.djReorderQueue(poll.id, order);
      await refresh();
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setActionBusy(null);
    }
  };

  const handleAdvance = async (action: "next" | "skip" | "backup" | "unlock") => {
    if (action === "backup" && !activeQueuePoll) {
      const b = catalogTracks.find((tr) => tr.trackId === backupTrackId);
      if (!b) {
        toast(ro ? "Alege întâi o piesă de rezervă." : "Pick a backup song first.", "err");
        return;
      }
      await playTrackOnDeck(b.trackId, b.title, b.artistName, b.audioUrl, b.coverUrl ?? null);
      toast(ro ? `Rezervă pornită: ${b.title}` : `Backup playing: ${b.title}`);
      return;
    }

    const target = activeQueuePoll;
    if (!target) return;
    setActionBusy(`queue:${action}`);
    try {
      if (action === "backup" && backupTrackId) {
        await api.djUpdateStage(stage, { backupTrackId });
      }
      const res = await api.djAdvanceQueue(target.id, action);
      await refresh();
      void fetchOverview();
      if (action === "next" || action === "skip" || action === "backup") {
        autoAdvanceHandled.current = null;
        const nextItem =
          (res as { nowPlaying?: BreakPollView["nowPlaying"]; poll?: BreakPollView } | null)?.nowPlaying ??
          (res as { poll?: BreakPollView } | null)?.poll?.nowPlaying ??
          null;
        if (nextItem) {
          await playTrackOnDeck(
            nextItem.trackId,
            nextItem.title,
            nextItem.artistName,
            nextItem.audioUrl ?? nextItem.previewUrl,
          );
        } else if (action === "backup") {
          const b = catalogTracks.find((tr) => tr.trackId === backupTrackId);
          if (b) await playTrackOnDeck(b.trackId, b.title, b.artistName);
        }
        if (action === "backup") toast(ro ? "Piesa de rezervă a intrat pe boxe!" : "Backup song is now playing!");
      } else if (action === "unlock") {
        toast(ro ? "Ordinea se actualizează din nou după voturi." : "Queue unlocked to follow votes.");
      }
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    } finally {
      setActionBusy(null);
    }
  };

  // Update stage LED mode, sponsor, or backup track
  const updateStagePatch = async (patch: {
    backupTrackId?: string | null;
    sponsorLabel?: string | null;
    sponsorOn?: boolean;
    screenMode?: BreakScreenMode;
  }) => {
    try {
      await api.djUpdateStage(stage, patch);
      await refresh();
      void fetchOverview();
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
    }
  };

  // Demo QR ticket sheet (routed through /q/<stageSlug>?claim=token so scans are counted!)
  const openDemoTicket = async () => {
    try {
      const [r, c] = await Promise.all([api.demoTicket(), api.claimToken()]);
      const base = (origin || location.origin).replace(/\/+$/, "");
      const url = `${base}/q/${STAGE_SLUGS[stage]}?claim=${encodeURIComponent(c.token)}`;
      const svg = await QRCode.toString(url, {
        type: "svg",
        margin: 0,
        errorCorrectionLevel: "M",
        color: { dark: "#000000", light: "#ffffff" },
      });
      const displayCode = r.code.replace(/HACKSTAGE/gi, "ENCORE");
      setTicket({ displayCode, rawCode: r.code, svg, url });
    } catch {
      toast(t.common.error, "err");
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(t.common.copied);
    } catch {
      toast(t.common.error, "err");
    }
  };

  const timerLabel = poll ? (poll.paused ? formatMs(poll.remainingMs) : cd.label) : null;
  const pulseVotesPerMin = poll?.pulse?.votesPerMin ?? poll?.votesPerMinute ?? 0;
  const reactions = poll?.pulse?.reactions ?? { moreEnergy: 0, calmer: 0, love: 0 };

  return (
    <div className="page">
      <PageHead
        title={t.nav.dj}
        actions={
          <>
            {poll && timerLabel && (
              <span className="chip chip-pink num" aria-live="off">
                <span className={poll.paused ? "dot" : "dot live-dot"} />
                <span>{poll.paused ? `${ro ? "Pauză" : "Paused"} · ${timerLabel}` : timerLabel}</span>
              </span>
            )}
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => setHistoryOpen(true)}
              aria-label={ro ? "Istoric" : "History"}
              title={ro ? "Istoric" : "History"}
            >
              <History size={16} strokeWidth={2.2} />
              <span className="btn-label">{ro ? "Istoric" : "History"}</span>
            </button>
            <button
              type="button"
              className="btn btn-gray"
              onClick={() => void openDemoTicket()}
              aria-label={ro ? "QR bilete" : "Ticket QR"}
              title={ro ? "QR bilete" : "Ticket QR"}
            >
              <Ticket size={16} strokeWidth={2.2} />
              <span className="btn-label">{ro ? "QR bilete" : "Ticket QR"}</span>
            </button>
            <a
              className="btn btn-gray"
              href={`/break-screen?stage=${encodeURIComponent(stage)}`}
              target="_blank"
              rel="noreferrer"
              aria-label={t.dj.screen}
              title={t.dj.screen}
            >
              <ExternalLink size={16} strokeWidth={2.2} />
              <span className="btn-label">{t.dj.screen}</span>
            </a>
          </>
        }
      />

      {/* 3-stage overview pills */}
      <div className="dj-stage-dots" role="tablist" aria-label={t.dj.stage} style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 16 }}>
        {BREAK_STAGE_NAMES.map((st) => {
          const ov = overview.get(st);
          const isCurrent = st === stage;
          const isLive = isCurrent ? Boolean(poll) : ov?.status === "active";
          const remMs = isCurrent && poll ? poll.remainingMs : ov?.remainingMs;
          const isPaused = isCurrent ? Boolean(poll?.paused) : Boolean(ov?.paused);
          return (
            <button
              key={st}
              type="button"
              role="tab"
              aria-selected={isCurrent}
              className={`filter ${isCurrent ? "is-active" : ""}`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 8,
                minHeight: 40,
                padding: "0 14px",
              }}
              onClick={() => {
                actions.setStage(st);
                setDraftOptions([]);
                setQuestion("");
              }}
            >
              <span
                className={isLive && !isPaused ? "dot live-dot" : "dot"}
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: "50%",
                  background: isLive ? (isPaused ? "var(--gold)" : "var(--green)") : "rgba(255,255,255,0.25)",
                }}
                aria-hidden
              />
              <span>{`${t.dj.stage} ${L.stage(st, s.lang)}`}</span>
              {isLive && typeof remMs === "number" && (
                <span className="footnote num" style={{ color: isCurrent ? "inherit" : "var(--label-2)" }}>
                  {isCurrent && timerLabel ? timerLabel : formatMs(remMs)}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 2-column Mastering-Room DJ Shell */}
      <div className="dj-shell">
        {/* LEFT COLUMN: Idle setup OR Active Live Queue */}
        <div style={{ display: "grid", gap: 14, alignContent: "start", minWidth: 0 }}>
          {poll ? (
            <>
              <div className="card dj-live" style={{ padding: 18 }}>
                <div className="dj-live-head">
                  <div className="chips">
                    <span className="chip chip-pink num">
                      <span className={poll.paused ? "dot" : "dot live-dot"} />
                      {poll.paused
                        ? `${ro ? "În pauză" : "Paused"} · ${timerLabel}`
                        : `${t.dj.live} · ${timerLabel}`}
                    </span>
                    <span className="chip">
                      {poll.mode === "playlist"
                        ? ro
                          ? `Playlist · max ${poll.picksMax ?? 3}`
                          : `Playlist · max ${poll.picksMax ?? 3}`
                        : ro
                          ? "O piesă"
                          : "One song"}
                    </span>
                    {poll.aiGeneratedRationale && <AiPill />}
                  </div>
                  <span className="subhead num">
                    {`${count(poll.totalVotes, "votes", s.lang)} · ${dec(pulseVotesPerMin, s.lang)} ${t.dj.perMin}`}
                  </span>
                </div>
                <h2 className="title-2" style={{ marginTop: 10 }}>
                  {poll.question}
                </h2>
                <div className="footnote" style={{ marginTop: 4 }}>
                  {`${poll.outgoingVibe} → ${poll.incomingVibe}`}
                </div>
              </div>

              <Queue
                poll={poll}
                busy={actionBusy !== null}
                onReorder={handleReorder}
                onUnlock={() => handleAdvance("unlock")}
              />
            </>
          ) : (
            <SetupBar
              stage={stage}
              out={out}
              inc={inc}
              config={config}
              options={draftOptions}
              question={question}
              aiGenerated={aiMeta.generated}
              busy={setupBusy}
              onOutChange={setOut}
              onIncChange={setInc}
              onConfigChange={(patch) => setConfig((cur) => ({ ...cur, ...patch }))}
              onOptionsChange={setDraftOptions}
              onQuestionChange={setQuestion}
              onSuggest={() => void handleSuggest()}
              onLaunch={() => void handleLaunch()}
            />
          )}
        </div>

        {/* RIGHT COLUMN: PA Deck + Crowd Pulse + Timer Controls */}
        <div style={{ display: "grid", gap: 14, alignContent: "start", minWidth: 0 }}>
          {/* PA Deck Card */}
          <div className="card dj-deck" style={{ padding: 18, display: "grid", gap: 14 }}>
            <div className="eyebrow" style={{ color: deckTrack?.isLiveNow ? "var(--green)" : "var(--label-2)" }}>
              {deckTrack ? deckTrack.label : ro ? "Pe boxe" : "On the speakers"}
            </div>

            {deckTrack ? (
              <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
                <Cover seed={coverSeed(deckTrack.trackId)} src={deckTrack.coverUrl} size={64} radius={12} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="title-3 ellipsis">{deckTrack.title}</div>
                  <div className="subhead ellipsis">{deckTrack.artistName}</div>
                </div>
                <button
                  type="button"
                  className="play-circle"
                  aria-label={
                    deckPlaying
                      ? `${t.common.pause} ${deckTrack.title}`
                      : `${t.common.play} ${deckTrack.title}`
                  }
                  disabled={deckLoading}
                  onClick={() => {
                    if (deckKey && p.key === deckKey) {
                      engine.toggle();
                      return;
                    }
                    setOptimisticLiveId(deckTrack.trackId);
                    void playTrackOnDeck(
                      deckTrack.trackId,
                      deckTrack.title,
                      deckTrack.artistName,
                      deckTrack.audioUrl,
                      deckTrack.coverUrl,
                    );
                    if (activeQueuePoll && !activeQueuePoll.nowPlaying) {
                      void api
                        .djAdvanceQueue(activeQueuePoll.id, "next")
                        .then(() => {
                          void refresh();
                          void fetchOverview();
                        })
                        .catch(() => {});
                    }
                  }}
                >
                  {deckLoading ? (
                    <span className="spin" />
                  ) : deckPlaying ? (
                    <PauseGlyph />
                  ) : (
                    <PlayGlyph style={{ marginLeft: 2 }} />
                  )}
                </button>
              </div>
            ) : (
              <p className="subhead">
                {ro
                  ? "Nicio piesă în coadă. Pornește o rundă sau folosește piesa de rezervă."
                  : "No song queued yet. Start a round or trigger the backup song."}
              </p>
            )}

            {/* Transport controls */}
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!activeQueuePoll || actionBusy !== null}
                onClick={() => void handleAdvance("next")}
              >
                {actionBusy === "queue:next" ? <span className="spin" /> : <Play size={14} strokeWidth={2.4} />}
                <span>{ro ? "Următoarea" : "Next track"}</span>
              </button>
              <button
                type="button"
                className="btn btn-gray btn-sm"
                disabled={!activeQueuePoll || actionBusy !== null}
                onClick={() => void handleAdvance("skip")}
              >
                {actionBusy === "queue:skip" ? <span className="spin" /> : <SkipForward size={14} strokeWidth={2.4} />}
                <span>{ro ? "Sari" : "Skip"}</span>
              </button>
            </div>

            {/* Emergency Backup Track Selector + Instant Red Trigger */}
            <div
              style={{
                display: "grid",
                gap: 8,
                paddingTop: 12,
                boxShadow: "inset 0 0.5px 0 var(--sep)",
              }}
            >
              <label className="footnote" htmlFor="dj-backup-select">
                {ro ? "Piesă de rezervă (urgență)" : "Emergency backup song"}
              </label>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <select
                  id="dj-backup-select"
                  className="field"
                  style={{ flex: 1, minWidth: 0, height: 40 }}
                  value={backupTrackId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setBackupTrackId(id);
                    void updateStagePatch({ backupTrackId: id || null });
                  }}
                >
                  {catalogTracks.length === 0 && (
                    <option value="">{ro ? "Alege o piesă..." : "Select a song..."}</option>
                  )}
                  {catalogTracks.map((tr) => (
                    <option key={tr.trackId} value={tr.trackId}>
                      {`${tr.title} · ${tr.artistName}`}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{
                    background: "rgba(255, 69, 58, 0.22)",
                    color: "#ff6b61",
                    boxShadow: "inset 0 0 0 1px rgba(255, 69, 58, 0.45)",
                    flex: "none",
                  }}
                  disabled={!backupTrackId || actionBusy !== null}
                  onClick={() => void handleAdvance("backup")}
                >
                  {actionBusy === "queue:backup" ? <span className="spin" /> : <AlertTriangle size={14} strokeWidth={2.4} />}
                  <span>{ro ? "Piesă de rezervă" : "Play backup"}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Crowd Pulse Card */}
          <div className="card dj-pulse" style={{ padding: 18, display: "grid", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
              <div className="eyebrow">{ro ? "Pulsul sălii" : "Crowd pulse"}</div>
              <span className="num headline" style={{ color: "var(--pink)" }}>
                {`${dec(pulseVotesPerMin, s.lang)} ${t.dj.perMin}`}
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "rgba(255, 255, 255, 0.04)",
                  boxShadow: "inset 0 0 0 0.5px var(--edge)",
                }}
              >
                <div className="footnote" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <Flame size={13} color="var(--pink)" />
                  <span>{ro ? "Mai tare" : "More energy"}</span>
                </div>
                <b className="title-3 num" style={{ display: "block", marginTop: 4 }}>
                  {reactions.moreEnergy}
                </b>
              </div>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "rgba(255, 255, 255, 0.04)",
                  boxShadow: "inset 0 0 0 0.5px var(--edge)",
                }}
              >
                <div className="footnote" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <Wind size={13} color="#4dc3ff" />
                  <span>{ro ? "Mai calm" : "Calmer"}</span>
                </div>
                <b className="title-3 num" style={{ display: "block", marginTop: 4 }}>
                  {reactions.calmer}
                </b>
              </div>
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 12,
                  background: "rgba(255, 255, 255, 0.04)",
                  boxShadow: "inset 0 0 0 0.5px var(--edge)",
                }}
              >
                <div className="footnote" style={{ display: "flex", alignItems: "center", gap: 5 }}>
                  <Heart size={13} color="var(--green)" />
                  <span>{ro ? "Îmi place" : "Love it"}</span>
                </div>
                <b className="title-3 num" style={{ display: "block", marginTop: 4 }}>
                  {reactions.love}
                </b>
              </div>
            </div>
          </div>

          {/* Live Timer Controls */}
          {poll && (
            <div className="card" style={{ padding: 18, display: "grid", gap: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <div className="eyebrow">{ro ? "Cronometru rundă" : "Round timer"}</div>
                <b className="title-2 num" style={{ color: poll.paused ? "var(--gold)" : "var(--label)" }}>
                  {timerLabel}
                </b>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  disabled={actionBusy !== null}
                  onClick={() => void runTimer("add30")}
                >
                  {actionBusy === "timer:add30" ? <span className="spin" /> : <Plus size={14} strokeWidth={2.5} />}
                  <span>+30 s</span>
                </button>
                <button
                  type="button"
                  className="btn btn-gray btn-sm"
                  disabled={actionBusy !== null}
                  onClick={() => void runTimer(poll.paused ? "resume" : "pause")}
                >
                  {actionBusy === "timer:pause" || actionBusy === "timer:resume" ? (
                    <span className="spin" />
                  ) : poll.paused ? (
                    <Play size={14} strokeWidth={2.4} />
                  ) : (
                    <Pause size={14} strokeWidth={2.4} />
                  )}
                  <span>{poll.paused ? (ro ? "Continuă" : "Resume") : ro ? "Pauză" : "Pause"}</span>
                </button>
              </div>

              {poll.totalVotes === 0 ? (
                <div style={{ display: "grid", gap: 8, paddingTop: 8, boxShadow: "inset 0 0.5px 0 var(--sep)" }}>
                  <p className="footnote">
                    {ro
                      ? "Niciun vot încă — prelungește cu +30 s sau anulează runda (nu afișăm un câștigător fără voturi)."
                      : "No votes yet — extend by +30 s or cancel the round (we never crown a 0-vote winner)."}
                  </p>
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{
                      background: "rgba(255, 69, 58, 0.22)",
                      color: "#ff6b61",
                      boxShadow: "inset 0 0 0 1px rgba(255, 69, 58, 0.45)",
                    }}
                    disabled={actionBusy !== null}
                    onClick={() => void runTimer("cancel")}
                  >
                    {actionBusy === "timer:cancel" ? <span className="spin" /> : <XCircle size={15} strokeWidth={2.4} />}
                    <span>{ro ? "Anulează runda" : "Cancel round"}</span>
                  </button>
                </div>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, paddingTop: 8, boxShadow: "inset 0 0.5px 0 var(--sep)" }}>
                  <button
                    type="button"
                    className="btn btn-pink btn-sm"
                    style={{ flex: 1 }}
                    disabled={actionBusy !== null}
                    onClick={() => void runTimer("end")}
                  >
                    {actionBusy === "timer:end" ? <span className="spin" /> : ro ? "Închide" : "Close"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-gray btn-sm"
                    disabled={actionBusy !== null}
                    onClick={() => void runTimer("cancel")}
                  >
                    {actionBusy === "timer:cancel" ? <span className="spin" /> : ro ? "Anulează" : "Cancel"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* BOTTOM BAR: LED Screen Mode + Sponsor slide toggle & fictional label (Art. 9.1) */}
      <div className="card dj-led-bar" style={{ marginTop: 16, padding: 14 }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <span className="eyebrow">{ro ? "Ecran LED" : "LED screen"}</span>
            <Segmented<BreakScreenMode>
              value={screenMode}
              onChange={(mode) => {
                setScreenMode(mode);
                void updateStagePatch({ screenMode: mode });
              }}
              label={ro ? "Mod ecran LED" : "LED screen mode"}
              options={BREAK_SCREEN_MODES.map((m) => ({
                value: m,
                label: SCREEN_MODE_LABELS[s.lang][m],
              }))}
            />
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", flex: "1 1 320px", justifyContent: "flex-end" }}>
            <span className="subhead">{ro ? "Slide sponsor" : "Sponsor slide"}</span>
            <Switch
              checked={sponsorOn}
              onChange={(checked) => {
                setSponsorOn(checked);
                void updateStagePatch({
                  sponsorOn: checked,
                  sponsorLabel: sponsorLabel.trim().length >= 2 ? sponsorLabel.trim() : DEFAULT_SPONSOR_LABEL,
                });
              }}
              label={ro ? "Activează slide sponsor" : "Toggle sponsor slide"}
            />
            <input
              className="field"
              style={{ flex: "1 1 220px", maxWidth: 320, height: 38, fontSize: 13 }}
              value={sponsorLabel}
              onChange={(e) => setSponsorLabel(e.target.value)}
              onBlur={() => {
                const clean = sponsorLabel.trim();
                if (clean.length >= 2) {
                  void updateStagePatch({ sponsorLabel: clean, sponsorOn });
                }
              }}
              maxLength={100}
              placeholder={DEFAULT_SPONSOR_LABEL}
              aria-label={ro ? "Text partener rundă" : "Round partner text"}
            />
          </div>
        </div>
      </div>

      {/* History Drawer */}
      <HistoryDrawer
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        stage={stage}
        onRelaunched={() => {
          void refresh();
          void fetchOverview();
        }}
      />

      {/* Ticket QR Sheet (routed via /q/scena-...?claim=token) */}
      <Sheet open={ticket !== null} onClose={() => setTicket(null)} title={ro ? "QR bilete" : "Ticket QR"} width={420}>
        {ticket && (
          <div className="ticket-sheet">
            <div className="qr" dangerouslySetInnerHTML={{ __html: ticket.svg }} />
            <div className="title-3 num" style={{ marginTop: 16 }}>
              {ticket.displayCode}
            </div>
            <p className="subhead" style={{ marginTop: 6 }}>
              {t.dj.demoTicketSub}
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap", justifyContent: "center" }}>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void copyText(ticket.displayCode)}>
                <Copy size={14} strokeWidth={2.4} />
                <span>{ro ? "Copiază codul" : "Copy code"}</span>
              </button>
              <button type="button" className="btn btn-gray btn-sm" onClick={() => void copyText(ticket.url)}>
                <Copy size={14} strokeWidth={2.4} />
                <span>{ro ? "Copiază link QR" : "Copy QR link"}</span>
              </button>
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}
