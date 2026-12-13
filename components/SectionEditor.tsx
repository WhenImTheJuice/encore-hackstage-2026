"use client";
// Section audio editor ("Repară o bucată" / "Fix a section"): drag across a real RMS waveform
// to cut or replace any passage, A/B listen around the join, publish live, or revert to any version.
import { ChevronLeft, ChevronRight, History, Pause, Play, RotateCcw, Scissors, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TrackDetail } from "@/lib/api";
import { enc, type ReplacementUploadInitRequest } from "@/lib/encore";
import { dec } from "@/lib/labels";
import { engine, usePlayer, usePlayTime } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed, mmss } from "@/lib/util";
import { decodePeaks, fallbackPeaks } from "@/lib/waveform";
import { PLATFORM_LIMITS } from "@/shared/taxonomy";
import { Segmented, Sheet, toast } from "./ui";

const HOOK = PLATFORM_LIMITS.HOOK_DURATION_SECONDS;
const MAX_BYTES = PLATFORM_LIMITS.MAX_UPLOAD_BYTES;
const MIN_SEG = 0.2;
const BARS = 160;

interface AudioEditPreview {
  editId: string;
  previewUrl: string;
  durationS: number;
  hookStartS: number;
  trimStartS: number | null;
  trimEndS: number | null;
  joinAtS: number;
  op: "cut" | "replace_range" | "replace_all";
  origJoinAtS: number;
}

const T = {
  ro: {
    title: "Repară o bucată",
    sub: "Trage pe forma de undă pentru a alege un fragment de tăiat sau înlocuit.",
    versions: "Versiuni",
    startHandle: "Începutul bucății",
    endHandle: "Finalul bucății",
    startShort: "Început",
    endShort: "Final",
    stepBack: "Înapoi cu 0,1 s",
    stepFwd: "Înainte cu 0,1 s",
    stepLabel: "0,1 s",
    hookOverlap: "Cele 15 secunde pentru fani se mută automat.",
    cutTooShort: (minS: number) => `După tăiere trebuie să rămână cel puțin ${minS} s. Scurtează selecția.`,
    listenSeg: "Ascultă bucata",
    stop: "Oprește",
    cutBtn: "Taie bucata",
    replaceBtn: "Înlocuiește bucata…",
    replaceAllBtn: "Înlocuiește toată piesa",
    previewTitle: "Ascultă cum sună",
    preparing: "Se pregătește…",
    uploading: "Se încarcă fișierul…",
    before: "Înainte",
    after: "După",
    listenJoin: "Ascultă îmbinarea",
    listenFull: "Ascultă toată piesa",
    newLength: "Durată nouă",
    publish: "Publică",
    publishing: "Se publică…",
    discard: "Renunță",
    publishedLive: "Live. Următorul fan aude noua variantă.",
    publishedReview: "Piesa nouă intră live după o verificare rapidă.",
    versionsTitle: "Versiuni",
    original: "Original",
    liveBadge: "Live",
    restoreHere: "Revino aici",
    backToOriginal: "Revino la original",
    opCut: "Tăiat",
    opReplaceRange: "Înlocuit",
    opReplaceAll: "Piesă înlocuită",
    opRevert: "Revenit",
    today: "azi",
    errType: "Doar WAV, MP3 sau FLAC.",
    errSize: "Fișierul depășește 25 MB.",
    noVersions: "Nicio modificare publicată încă.",
  },
  en: {
    title: "Fix a section",
    sub: "Drag across the waveform to pick a section to cut or replace.",
    versions: "Versions",
    startHandle: "Section start",
    endHandle: "Section end",
    startShort: "Start",
    endShort: "End",
    stepBack: "Back 0.1 s",
    stepFwd: "Forward 0.1 s",
    stepLabel: "0.1 s",
    hookOverlap: "The 15-second fan snippet shifts automatically.",
    cutTooShort: (minS: number) => `At least ${minS} s must remain after cutting. Shorten the selection.`,
    listenSeg: "Listen to section",
    stop: "Stop",
    cutBtn: "Cut section",
    replaceBtn: "Replace section…",
    replaceAllBtn: "Replace whole song",
    previewTitle: "Listen to the result",
    preparing: "Preparing…",
    uploading: "Uploading file…",
    before: "Before",
    after: "After",
    listenJoin: "Listen to join",
    listenFull: "Listen to full song",
    newLength: "New length",
    publish: "Publish",
    publishing: "Publishing…",
    discard: "Discard",
    publishedLive: "Live. The next listener hears the new version.",
    publishedReview: "Your new song goes live after a quick review.",
    versionsTitle: "Versions",
    original: "Original",
    liveBadge: "Live",
    restoreHere: "Restore this",
    backToOriginal: "Back to original",
    opCut: "Cut",
    opReplaceRange: "Replaced",
    opReplaceAll: "Song replaced",
    opRevert: "Restored",
    today: "today",
    errType: "WAV, MP3 or FLAC only.",
    errSize: "File exceeds 25 MB.",
    noVersions: "No published edits yet.",
  },
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function fmtTime(s: number, lang: "ro" | "en"): string {
  const safe = Math.max(0, r1(s));
  const mins = Math.floor(safe / 60);
  const secs = safe - mins * 60;
  const whole = Math.floor(secs);
  const tenth = Math.round((secs - whole) * 10);
  const secStr = String(whole).padStart(2, "0");
  if (tenth === 0) return `${mins}:${secStr}`;
  return `${mins}:${secStr}${lang === "ro" ? "," : "."}${tenth}`;
}

function fmtDur(s: number, lang: "ro" | "en"): string {
  const safe = Math.max(0, r1(s));
  const isWhole = Math.abs(safe - Math.round(safe)) < 0.05;
  return `${isWhole ? Math.round(safe) : dec(safe, lang, 1)} s`;
}

function inferAudioMime(file: File): ReplacementUploadInitRequest["mime"] | null {
  const mime = (file.type || "").toLowerCase();
  if (mime === "audio/mpeg" || mime === "audio/mp3") return "audio/mpeg";
  if (mime === "audio/wav" || mime === "audio/x-wav" || mime === "audio/wave" || mime === "audio/vnd.wave") return "audio/wav";
  if (mime === "audio/flac" || mime === "audio/x-flac") return "audio/flac";
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".mp3")) return "audio/mpeg";
  if (lower.endsWith(".wav")) return "audio/wav";
  if (lower.endsWith(".flac")) return "audio/flac";
  return null;
}

export function SectionEditor({ detail, onChange }: { detail: TrackDetail; onChange: () => void }) {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const { track } = detail;
  const duration = Math.max(0, track.durationS ?? track.hookEndS ?? 0);

  const edits = useApi(`audio-edits:${track.id}`, () => enc.audioEdits(track.id));
  const currentVersion = edits.data?.audioVersion ?? 0;
  const publishedVersions = useMemo(
    () => (edits.data?.items ?? []).filter((item) => item.status === "live" || item.status === "superseded"),
    [edits.data],
  );
  const versionCount = 1 + publishedVersions.length;

  const cacheKey = `${track.id}:${currentVersion}`;
  const [peaks, setPeaks] = useState<number[]>(() => fallbackPeaks(cacheKey, BARS));

  useEffect(() => {
    let alive = true;
    setPeaks(fallbackPeaks(cacheKey, BARS));
    if (!track.audioUrl) return;
    void decodePeaks(track.audioUrl, cacheKey, BARS).then((res) => {
      if (alive) setPeaks(res);
    });
    return () => {
      alive = false;
    };
  }, [track.audioUrl, cacheKey]);

  const minRemain = duration >= HOOK + 1 ? HOOK : 5;
  const { defaultStart, defaultEnd } = useMemo(() => {
    if (duration <= MIN_SEG) return { defaultStart: 0, defaultEnd: r1(duration) };
    if (duration < HOOK + 1) {
      const avail = Math.max(MIN_SEG, r1(duration - 5.3));
      const len = clamp(r1(Math.min(3, avail * 0.7)), MIN_SEG, Math.max(MIN_SEG, r1(duration - 0.2)));
      const s = r1(Math.min(2, Math.max(0, (duration - len) * 0.25)));
      return { defaultStart: s, defaultEnd: r1(Math.min(duration, s + len)) };
    }
    // Always leave comfortably >= 15s after cutting (accounting for crossfade margin).
    const maxSafeCut = Math.max(MIN_SEG, r1(duration - HOOK - 0.5));
    const desiredLen = duration <= 26 ? Math.min(3, maxSafeCut) : Math.min(8, Math.min(duration * 0.2, maxSafeCut));
    const len = r1(Math.max(MIN_SEG, desiredLen));
    const s =
      duration <= 26
        ? r1(Math.min(2, Math.max(0, duration - len - 0.5)))
        : r1(Math.min(duration * 0.25, Math.max(0, duration - len)));
    return { defaultStart: s, defaultEnd: r1(Math.min(duration, s + len)) };
  }, [duration]);

  const [startS, setStartS] = useState(defaultStart);
  const [endS, setEndS] = useState(defaultEnd);
  const prevTrackId = useRef(track.id);
  const prevDurRef = useRef(duration);

  useEffect(() => {
    if (prevTrackId.current !== track.id || (prevDurRef.current <= 0 && duration > 0)) {
      prevTrackId.current = track.id;
      prevDurRef.current = duration;
      setStartS(defaultStart);
      setEndS(defaultEnd);
    } else if (duration > 0) {
      prevDurRef.current = duration;
      setStartS((s) => clamp(r1(s), 0, Math.max(0, r1(duration - MIN_SEG))));
      setEndS((e) => clamp(r1(e), Math.min(duration, MIN_SEG), r1(duration)));
    }
  }, [track.id, duration, defaultStart, defaultEnd]);

  const safeStart = clamp(startS, 0, Math.max(0, r1(duration - MIN_SEG)));
  const safeEnd = clamp(Math.max(safeStart + MIN_SEG, endS), Math.min(duration, MIN_SEG), r1(duration));
  const segLen = Math.max(0, r1(safeEnd - safeStart));
  // Account for 0.12s crossfade overlap so cutting never slips below the server minimum.
  const remainAfterCut = r1(duration - segLen - 0.15);
  const canCut = duration > minRemain + MIN_SEG && segLen >= MIN_SEG && remainAfterCut >= minRemain;
  const overlapsHook = safeStart < track.hookEndS && safeEnd > track.hookStartS;

  // Waveform pointer dragging (new sweep or left/right handle).
  const waveRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ mode: "sweep" | "start" | "end"; anchorS: number } | null>(null);

  const clientXToSec = (clientX: number) => {
    const el = waveRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return r1(ratio * duration);
  };

  const onWavePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (duration <= MIN_SEG) return;
    const sec = clientXToSec(e.clientX);
    dragRef.current = { mode: "sweep", anchorS: sec };
    e.currentTarget.setPointerCapture(e.pointerId);
    const nextEnd = clamp(r1(sec + MIN_SEG), MIN_SEG, r1(duration));
    const nextStart = clamp(r1(nextEnd - MIN_SEG), 0, Math.max(0, r1(duration - MIN_SEG)));
    setStartS(nextStart);
    setEndS(nextEnd);
  };

  const onHandlePointerDown = (mode: "start" | "end") => (e: React.PointerEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (duration <= MIN_SEG) return;
    dragRef.current = { mode, anchorS: mode === "start" ? safeStart : safeEnd };
    waveRef.current?.setPointerCapture(e.pointerId);
  };

  const onWavePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || duration <= MIN_SEG) return;
    const sec = clientXToSec(e.clientX);
    if (d.mode === "sweep") {
      const a = Math.min(d.anchorS, sec);
      const b = Math.max(d.anchorS, sec);
      if (b - a < MIN_SEG) {
        const hi = clamp(r1(a + MIN_SEG), MIN_SEG, r1(duration));
        setStartS(clamp(r1(hi - MIN_SEG), 0, r1(duration - MIN_SEG)));
        setEndS(hi);
      } else {
        setStartS(r1(a));
        setEndS(r1(b));
      }
    } else if (d.mode === "start") {
      setStartS(clamp(sec, 0, Math.max(0, r1(safeEnd - MIN_SEG))));
    } else {
      setEndS(clamp(sec, Math.min(duration, r1(safeStart + MIN_SEG)), r1(duration)));
    }
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  const nudgeStart = (delta: number) => {
    setStartS(clamp(r1(safeStart + delta), 0, Math.max(0, r1(safeEnd - MIN_SEG))));
  };
  const nudgeEnd = (delta: number) => {
    setEndS(clamp(r1(safeEnd + delta), Math.min(duration, r1(safeStart + MIN_SEG)), r1(duration)));
  };

  // Playback for segment and preview sheet.
  const p = usePlayer();
  const segKey = `segedit:${track.id}`;
  const abBeforeKey = `segedit-before:${track.id}`;
  const abAfterKey = `segedit-after:${track.id}`;
  const abFullKey = `segedit-full:${track.id}`;
  const segTime = usePlayTime(p.key === segKey ? segKey : null);
  const segPlaying = p.key === segKey && p.playing;

  const toggleSegPlay = () => {
    if (!track.audioUrl || segLen < MIN_SEG) return;
    if (p.key === segKey) {
      engine.toggle();
      return;
    }
    engine.play(
      segKey,
      { url: track.audioUrl, startS: safeStart, endS: safeEnd },
      {
        title: track.title,
        subtitle: `${fmtTime(safeStart, lang)}–${fmtTime(safeEnd, lang)}`,
        cover: coverSeed(track.id),
        coverUrl: detail.extra?.coverUrl,
      },
    );
  };

  // Preview Sheet state.
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewBusyLabel, setPreviewBusyLabel] = useState<string | null>(null);
  const [previewData, setPreviewData] = useState<AudioEditPreview | null>(null);
  const [abSide, setAbSide] = useState<"before" | "after">("after");
  const [publishing, setPublishing] = useState(false);

  // Versions Sheet state.
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [revertingId, setRevertingId] = useState<string | "original" | null>(null);

  const rangeFileRef = useRef<HTMLInputElement>(null);
  const masterFileRef = useRef<HTMLInputElement>(null);

  const playAb = (side: "before" | "after", data: AudioEditPreview) => {
    if (side === "before") {
      if (!track.audioUrl) return;
      const start = data.op === "replace_all" ? 0 : Math.max(0, r1(data.origJoinAtS - 4));
      const end = data.op === "replace_all" ? Math.min(duration, 10) : Math.min(duration, r1(data.origJoinAtS + 4));
      engine.play(
        abBeforeKey,
        { url: track.audioUrl, startS: start, endS: Math.max(start + 1, end) },
        { title: track.title, subtitle: t.before, cover: coverSeed(track.id), coverUrl: detail.extra?.coverUrl },
      );
    } else {
      const start = data.op === "replace_all" ? 0 : Math.max(0, r1(data.joinAtS - 4));
      const end = data.op === "replace_all" ? Math.min(data.durationS, 10) : Math.min(data.durationS, r1(data.joinAtS + 4));
      engine.play(
        abAfterKey,
        { url: data.previewUrl, startS: start, endS: Math.max(start + 1, end) },
        { title: track.title, subtitle: t.after, cover: coverSeed(track.id), coverUrl: detail.extra?.coverUrl },
      );
    }
  };

  const toggleAbPlay = () => {
    if (!previewData) return;
    const activeKey = abSide === "before" ? abBeforeKey : abAfterKey;
    if (p.key === activeKey) {
      engine.toggle();
      return;
    }
    playAb(abSide, previewData);
  };

  const toggleFullPreview = () => {
    if (!previewData) return;
    if (p.key === abFullKey) {
      engine.toggle();
      return;
    }
    engine.play(
      abFullKey,
      { url: previewData.previewUrl, startS: 0, endS: previewData.durationS },
      { title: track.title, subtitle: t.after, cover: coverSeed(track.id), coverUrl: detail.extra?.coverUrl, full: true },
    );
  };

  const runCut = async () => {
    if (!canCut || previewBusyLabel) return;
    engine.stop();
    setPreviewData(null);
    setPreviewOpen(true);
    setPreviewBusyLabel(t.preparing);
    setAbSide("after");
    try {
      const res = await enc.createAudioEdit(track.id, { op: "cut", startS: safeStart, endS: safeEnd });
      setPreviewData({ ...res, op: "cut", origJoinAtS: safeStart });
    } catch (err) {
      setPreviewOpen(false);
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setPreviewBusyLabel(null);
    }
  };

  const runReplacementFile = async (file: File, purpose: "range" | "master") => {
    const mime = inferAudioMime(file);
    if (!mime) {
      toast(t.errType, "err");
      return;
    }
    if (file.size > MAX_BYTES) {
      toast(t.errSize, "err");
      return;
    }
    engine.stop();
    setPreviewData(null);
    setPreviewOpen(true);
    setPreviewBusyLabel(t.uploading);
    setAbSide("after");
    try {
      const up = await enc.createReplacementUpload(track.id, {
        fileName: file.name,
        mime,
        sizeBytes: file.size,
        purpose,
      });
      await enc.uploadReplacementPut(up.uploadUrl, file, up.headers);
      setPreviewBusyLabel(t.preparing);
      const op = purpose === "range" ? "replace_range" : "replace_all";
      const res = await enc.createAudioEdit(
        track.id,
        purpose === "range"
          ? { op, startS: safeStart, endS: safeEnd, uploadId: up.uploadId, ...(up.storageKey ? { replacementKey: up.storageKey } : {}) }
          : { op, uploadId: up.uploadId, ...(up.storageKey ? { replacementKey: up.storageKey } : {}) },
      );
      setPreviewData({ ...res, op, origJoinAtS: purpose === "range" ? safeStart : 0 });
    } catch (err) {
      setPreviewOpen(false);
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setPreviewBusyLabel(null);
    }
  };

  const discardPreview = async () => {
    if (publishing) return;
    engine.stop();
    const editId = previewData?.editId;
    setPreviewOpen(false);
    setPreviewData(null);
    if (editId) {
      await enc.discardAudioEdit(track.id, editId).catch(() => {});
    }
  };

  const publishPreview = async () => {
    if (!previewData || publishing) return;
    setPublishing(true);
    try {
      const res = await enc.publishAudioEdit(track.id, previewData.editId);
      engine.stop();
      const wasMasterSwap = previewData.op === "replace_all";
      setPreviewOpen(false);
      setPreviewData(null);
      void edits.reload();
      onChange();
      if (wasMasterSwap && res.moderation === "pending") {
        toast(t.publishedReview);
      } else {
        toast(t.publishedLive);
      }
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setPublishing(false);
    }
  };

  const revertTo = async (toEditId: string | null) => {
    if (revertingId !== null) return;
    setRevertingId(toEditId ?? "original");
    try {
      await enc.revertAudioEdit(track.id, toEditId);
      engine.stop();
      setVersionsOpen(false);
      void edits.reload();
      onChange();
      toast(t.publishedLive);
    } catch (err) {
      toast((err as Error).message || copy.common.error, "err");
    } finally {
      setRevertingId(null);
    }
  };

  const formatVersionDate = (iso: string | null | undefined) => {
    if (!iso) return "";
    const d = new Date(iso);
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const hm = new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { hour: "2-digit", minute: "2-digit" }).format(d);
    if (sameDay) return `${t.today} ${hm}`;
    const dm = new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { day: "numeric", month: "short" }).format(d);
    return `${dm}, ${hm}`;
  };

  const opLabel = (op: string, s: number | null | undefined, e: number | null | undefined) => {
    const range = typeof s === "number" && typeof e === "number" ? ` ${fmtTime(s, lang)}–${fmtTime(e, lang)}` : "";
    if (op === "cut") return `${t.opCut}${range}`;
    if (op === "replace_range") return `${t.opReplaceRange}${range}`;
    if (op === "replace_all") return t.opReplaceAll;
    return t.opRevert;
  };

  const pct = (s: number) => (duration > 0 ? `${clamp((s / duration) * 100, 0, 100)}%` : "0%");
  const abPlaying = (abSide === "before" && p.key === abBeforeKey && p.playing) || (abSide === "after" && p.key === abAfterKey && p.playing);
  const fullPreviewPlaying = p.key === abFullKey && p.playing;

  return (
    <section className="section">
      <div className="card section-editor" style={{ padding: 20, display: "grid", gap: 14, minWidth: 0, maxWidth: "100%", overflowX: "clip" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
          <div>
            <h3 className="title-3">{t.title}</h3>
            <p className="footnote" style={{ marginTop: 2 }}>
              {t.sub}
            </p>
          </div>
          <button
            type="button"
            className="btn btn-text btn-sm"
            onClick={() => {
              void edits.reload();
              setVersionsOpen(true);
            }}
          >
            <History size={14} strokeWidth={2.2} />
            {`${t.versions} (${versionCount})`}
            <ChevronRight size={15} strokeWidth={2.4} />
          </button>
        </div>

        {/* Interactive RMS Waveform (responsive SVG bars — crisp at 320px to 2560px) */}
        <div
          ref={waveRef}
          className="wave-canvas"
          onPointerDown={onWavePointerDown}
          onPointerMove={onWavePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          style={{
            position: "relative",
            height: 88,
            padding: "10px 0",
            borderRadius: 14,
            background: "rgba(255, 255, 255, 0.04)",
            boxShadow: "inset 0 0 0 0.5px var(--edge)",
            touchAction: "none",
            userSelect: "none",
            cursor: "crosshair",
            overflow: "hidden",
          }}
        >
          <svg
            viewBox="0 0 1000 100"
            preserveAspectRatio="none"
            className="wave-svg"
            aria-hidden
            style={{ width: "100%", height: "100%", display: "block", pointerEvents: "none" }}
          >
            {peaks.map((amp, i) => {
              const barSec = duration > 0 ? ((i + 0.5) / peaks.length) * duration : 0;
              const inside = barSec >= safeStart && barSec <= safeEnd;
              const step = 1000 / peaks.length;
              const barW = Math.max(2, step * 0.62);
              const h = Math.max(10, Math.round(clamp(amp, 0.08, 1) * 92));
              const x = i * step + (step - barW) / 2;
              const y = (100 - h) / 2;
              return (
                <rect
                  key={i}
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={barW / 2}
                  fill={inside ? "var(--pink)" : "rgba(255, 255, 255, 0.28)"}
                />
              );
            })}
          </svg>

          {/* Subtle green bar marking the 15 s fan snippet */}
          {duration > 0 && (
            <div
              aria-hidden
              style={{
                position: "absolute",
                bottom: 0,
                left: pct(track.hookStartS),
                width: pct(Math.max(0, track.hookEndS - track.hookStartS)),
                height: 3,
                background: "var(--green)",
                opacity: 0.65,
                pointerEvents: "none",
              }}
            />
          )}

          {/* Selection Overlay + Draggable Handles */}
          {duration > 0 && (
            <div
              className="wave-sel"
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: pct(safeStart),
                width: pct(segLen),
                background: "rgba(255, 79, 203, 0.16)",
                borderLeft: "2px solid var(--pink)",
                borderRight: "2px solid var(--pink)",
                pointerEvents: "none",
              }}
            >
              <button
                type="button"
                role="slider"
                aria-label={t.startHandle}
                aria-valuemin={0}
                aria-valuemax={Math.max(0, r1(safeEnd - MIN_SEG))}
                aria-valuenow={safeStart}
                onPointerDown={onHandlePointerDown("start")}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    nudgeStart(-0.1);
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    nudgeStart(0.1);
                  }
                }}
                style={{
                  position: "absolute",
                  top: "50%",
                  left: -10,
                  transform: "translateY(-50%)",
                  width: 18,
                  height: 34,
                  borderRadius: 6,
                  background: "var(--pink)",
                  pointerEvents: "auto",
                  cursor: "ew-resize",
                  border: "2px solid #09090b",
                }}
              />
              <button
                type="button"
                role="slider"
                aria-label={t.endHandle}
                aria-valuemin={Math.min(duration, r1(safeStart + MIN_SEG))}
                aria-valuemax={r1(duration)}
                aria-valuenow={safeEnd}
                onPointerDown={onHandlePointerDown("end")}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    nudgeEnd(-0.1);
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    nudgeEnd(0.1);
                  }
                }}
                style={{
                  position: "absolute",
                  top: "50%",
                  right: -10,
                  transform: "translateY(-50%)",
                  width: 18,
                  height: 34,
                  borderRadius: 6,
                  background: "var(--pink)",
                  pointerEvents: "auto",
                  cursor: "ew-resize",
                  border: "2px solid #09090b",
                }}
              />
            </div>
          )}

          {/* Live segment playhead */}
          {p.key === segKey && duration > 0 && (
            <div
              aria-hidden
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: pct(safeStart + segTime),
                width: 2,
                background: "#fff",
                pointerEvents: "none",
              }}
            />
          )}
        </div>

        {/* Live Range Readout + Labeled Precision 0,1 s Nudges (2-column Start / End) */}
        <div style={{ display: "grid", gap: 10 }}>
          <div className="headline num" style={{ fontSize: 15, textAlign: "center" }}>
            {`${fmtTime(safeStart, lang)} – ${fmtTime(safeEnd, lang)} · ${fmtDur(segLen, lang)}`}
          </div>

          <div className="se-nudges">
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "6px 10px",
                borderRadius: 12,
                background: "rgba(255, 255, 255, 0.035)",
                boxShadow: "inset 0 0 0 0.5px var(--edge)",
              }}
            >
              <span className="footnote" style={{ fontWeight: 600, color: "var(--label-2)" }}>
                {t.startShort}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label={`${t.startHandle}: ${t.stepBack}`}
                  onClick={() => nudgeStart(-0.1)}
                  disabled={safeStart <= 0}
                >
                  <ChevronLeft size={15} strokeWidth={2.4} />
                </button>
                <span className="footnote num" style={{ minWidth: 32, textAlign: "center" }}>
                  {t.stepLabel}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label={`${t.startHandle}: ${t.stepFwd}`}
                  onClick={() => nudgeStart(0.1)}
                  disabled={safeStart >= safeEnd - MIN_SEG}
                >
                  <ChevronRight size={15} strokeWidth={2.4} />
                </button>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 6,
                padding: "6px 10px",
                borderRadius: 12,
                background: "rgba(255, 255, 255, 0.035)",
                boxShadow: "inset 0 0 0 0.5px var(--edge)",
              }}
            >
              <span className="footnote" style={{ fontWeight: 600, color: "var(--label-2)" }}>
                {t.endShort}
              </span>
              <div style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label={`${t.endHandle}: ${t.stepBack}`}
                  onClick={() => nudgeEnd(-0.1)}
                  disabled={safeEnd <= safeStart + MIN_SEG}
                >
                  <ChevronLeft size={15} strokeWidth={2.4} />
                </button>
                <span className="footnote num" style={{ minWidth: 32, textAlign: "center" }}>
                  {t.stepLabel}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ width: 32, height: 32 }}
                  aria-label={`${t.endHandle}: ${t.stepFwd}`}
                  onClick={() => nudgeEnd(0.1)}
                  disabled={safeEnd >= r1(duration)}
                >
                  <ChevronRight size={15} strokeWidth={2.4} />
                </button>
              </div>
            </div>
          </div>
        </div>

        {overlapsHook && <p className="footnote">{t.hookOverlap}</p>}
        {!canCut && duration > 0 && (
          <p className="footnote" style={{ color: "var(--gold)" }}>
            {t.cutTooShort(minRemain)}
          </p>
        )}

        {/* Segment Playback & 3 Clear Actions */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", paddingTop: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-gray btn-sm" onClick={toggleSegPlay} disabled={!track.audioUrl || segLen < MIN_SEG}>
              {segPlaying ? <Pause size={15} strokeWidth={2.4} /> : <Play size={15} strokeWidth={2.4} />}
              {segPlaying ? t.stop : t.listenSeg}
            </button>
            <button type="button" className="btn btn-primary" disabled={!canCut || Boolean(previewBusyLabel)} onClick={() => void runCut()}>
              <Scissors size={15} strokeWidth={2.4} />
              {t.cutBtn}
            </button>
            <button
              type="button"
              className="btn btn-gray"
              disabled={segLen < MIN_SEG || Boolean(previewBusyLabel)}
              onClick={() => rangeFileRef.current?.click()}
            >
              <Upload size={15} strokeWidth={2.2} />
              {t.replaceBtn}
            </button>
          </div>

          <button
            type="button"
            className="btn btn-text btn-sm"
            disabled={Boolean(previewBusyLabel)}
            onClick={() => masterFileRef.current?.click()}
          >
            {t.replaceAllBtn}
          </button>
        </div>

        <input
          ref={rangeFileRef}
          type="file"
          accept="audio/mpeg,audio/wav,audio/x-wav,audio/flac,.mp3,.wav,.flac"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void runReplacementFile(file, "range");
          }}
        />
        <input
          ref={masterFileRef}
          type="file"
          accept="audio/mpeg,audio/wav,audio/x-wav,audio/flac,.mp3,.wav,.flac"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void runReplacementFile(file, "master");
          }}
        />
      </div>

      {/* Preview Sheet (A/B ±4s around join + Full Song + Publish / Discard) */}
      <Sheet open={previewOpen} onClose={() => { if (!previewBusyLabel && !publishing) void discardPreview(); }} title={t.previewTitle}>
        {previewBusyLabel || !previewData ? (
          <div style={{ display: "grid", justifyItems: "center", gap: 12, padding: "28px 0" }}>
            <span className="spin" style={{ width: 22, height: 22 }} />
            <p className="headline">{previewBusyLabel ?? t.preparing}</p>
          </div>
        ) : (
          <div className="form">
            <div style={{ display: "grid", gap: 12 }}>
              <Segmented<"before" | "after">
                value={abSide}
                onChange={(next) => {
                  setAbSide(next);
                  playAb(next, previewData);
                }}
                label={t.previewTitle}
                options={[
                  { value: "before", label: t.before },
                  { value: "after", label: t.after },
                ]}
              />
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-gray"
                  style={{
                    flex: 1,
                    background: "rgba(255, 255, 255, 0.14)",
                    color: "#ffffff",
                    boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.18)",
                  }}
                  onClick={toggleAbPlay}
                >
                  {abPlaying ? <Pause size={15} strokeWidth={2.4} /> : <Play size={15} strokeWidth={2.4} />}
                  {abPlaying ? t.stop : t.listenJoin}
                </button>
                <button type="button" className="btn btn-gray" style={{ flex: 1 }} onClick={toggleFullPreview}>
                  {fullPreviewPlaying ? <Pause size={15} strokeWidth={2.4} /> : <Play size={15} strokeWidth={2.4} />}
                  {fullPreviewPlaying ? t.stop : t.listenFull}
                </button>
              </div>
            </div>

            <div className="hint-box" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
              <span className="subhead">{t.newLength}</span>
              <b className="num">{mmss(previewData.durationS)}</b>
            </div>

            {Math.abs(previewData.hookStartS - track.hookStartS) > 0.2 && <p className="footnote">{t.hookOverlap}</p>}

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-gray" disabled={publishing} onClick={() => void discardPreview()}>
                {t.discard}
              </button>
              <button type="button" className="btn btn-primary" disabled={publishing} onClick={() => void publishPreview()}>
                {publishing ? <span className="spin" /> : t.publish}
              </button>
            </div>
          </div>
        )}
      </Sheet>

      {/* Versions Sheet */}
      <Sheet open={versionsOpen} onClose={() => revertingId === null && setVersionsOpen(false)} title={t.versionsTitle}>
        <div className="versions-list" style={{ display: "grid", gap: 10 }}>
          {publishedVersions.length === 0 && <p className="footnote">{t.noVersions}</p>}
          {publishedVersions.map((item) => {
            const isLive = item.status === "live";
            const busy = revertingId === item.editId;
            return (
              <div
                key={item.editId}
                className="hint-box"
                style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}
              >
                <div style={{ minWidth: 0 }}>
                  <div className="row-title ellipsis" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <span>{opLabel(item.op, item.startS, item.endS)}</span>
                    {isLive && <span className="chip chip-green">{t.liveBadge}</span>}
                  </div>
                  <div className="row-sub num">
                    {[item.durationS ? mmss(item.durationS) : null, formatVersionDate(item.publishedAt)].filter(Boolean).join(" · ")}
                  </div>
                </div>
                {!isLive && (
                  <button
                    type="button"
                    className="btn btn-gray btn-sm"
                    disabled={revertingId !== null}
                    onClick={() => void revertTo(item.editId)}
                  >
                    {busy ? <span className="spin" /> : t.restoreHere}
                  </button>
                )}
              </div>
            );
          })}

          <div
            className="hint-box"
            style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}
          >
            <div style={{ minWidth: 0 }}>
              <div className="row-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span>{t.original}</span>
                {currentVersion === 0 && <span className="chip chip-green">{t.liveBadge}</span>}
              </div>
              <div className="row-sub num">
                {mmss(edits.data?.original?.durationS ?? duration)}
              </div>
            </div>
            {currentVersion > 0 && (
              <button
                type="button"
                className="btn btn-gray btn-sm"
                disabled={revertingId !== null}
                onClick={() => void revertTo(null)}
              >
                {revertingId === "original" ? <span className="spin" /> : t.restoreHere}
              </button>
            )}
          </div>

          {currentVersion > 0 && (
            <button
              type="button"
              className="btn btn-gray btn-block"
              disabled={revertingId !== null}
              onClick={() => void revertTo(null)}
              style={{ marginTop: 4 }}
            >
              <RotateCcw size={15} strokeWidth={2.4} />
              {revertingId === "original" ? <span className="spin" /> : t.backToOriginal}
            </button>
          )}
        </div>
      </Sheet>
    </section>
  );
}
