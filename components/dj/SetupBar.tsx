"use client";
// DJ console idle setup: outgoing/incoming vibe (all 14 genres), mode (single vs playlist),
// song count 2..12, fan picks 1..6, break/round duration, energy curve, cue preview & catalog picker.
import { Check, Minus, Plus, RefreshCw, Search, Sparkle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { AiPill, Empty, Segmented, Sheet, toast } from "@/components/ui";
import { api, type ApiError } from "@/lib/api";
import { L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { coverSeed } from "@/lib/util";
import type { DashboardTrackItem } from "@/shared/contracts";
import {
  BREAK_POLL_DURATIONS_S,
  BREAK_POLL_OPTION_MAX,
  BREAK_POLL_OPTION_MIN,
  ENERGY_TEMPLATES,
  GENRES,
  type BreakPollMode,
  type BreakStageName,
  type EnergyTemplate,
  type Genre,
  type Mood,
} from "@/shared/taxonomy";

export type Vibe = { genre: Genre; energy: number };

export interface DraftOption {
  trackId: string;
  title: string;
  artistName: string;
  genre: Genre;
  moods: Mood[];
  wilsonScore: number;
  isWildcard: boolean;
  aiTransitionNote: string;
  previewUrl?: string | null;
  hookStartS?: number;
  hookEndS?: number;
  coverUrl?: string | null;
}

export interface SetupConfig {
  mode: BreakPollMode;
  optionCount: number;
  picksMax: number;
  breakMinutes: number;
  durationS: number;
  energyTemplate: EnergyTemplate;
}

const BREAK_MINUTES_OPTIONS = [10, 15, 20, 30] as const;

const ENERGY_LABELS: Record<"ro" | "en", Record<EnergyTemplate, string>> = {
  ro: { rise: "Urcă", fall: "Coboară", wave: "Val", steady: "Constant" },
  en: { rise: "Rise", fall: "Fall", wave: "Wave", steady: "Steady" },
};

function VibeCard({ title, value, onChange }: { title: string; value: Vibe; onChange: (v: Vibe) => void }) {
  const t = useCopy();
  const { lang } = useAppState();
  return (
    <div className="card vibe">
      <div className="eyebrow">{title}</div>
      <div className="chips" style={{ marginTop: 10 }}>
        {GENRES.map((g) => (
          <button
            key={g}
            type="button"
            className="filter"
            aria-pressed={value.genre === g}
            onClick={() => onChange({ ...value, genre: g })}
          >
            {L.genre(g, lang)}
          </button>
        ))}
      </div>
      <div className="vibe-energy">
        <span className="subhead">{t.dj.energy}</span>
        <Segmented<string>
          value={String(value.energy)}
          onChange={(v) => onChange({ ...value, energy: Number(v) })}
          label={t.dj.energy}
          options={[1, 2, 3, 4, 5].map((n) => ({ value: String(n), label: String(n) }))}
        />
      </div>
    </div>
  );
}

interface CueMeta {
  url: string;
  startS: number;
  endS: number;
  coverUrl: string | null;
}

export function SetupBar({
  stage,
  out,
  inc,
  config,
  options,
  question,
  aiGenerated,
  busy,
  onOutChange,
  onIncChange,
  onConfigChange,
  onOptionsChange,
  onQuestionChange,
  onSuggest,
  onLaunch,
}: {
  stage: BreakStageName;
  out: Vibe;
  inc: Vibe;
  config: SetupConfig;
  options: DraftOption[];
  question: string;
  aiGenerated: boolean;
  busy: "suggest" | "launch" | null;
  onOutChange: (v: Vibe) => void;
  onIncChange: (v: Vibe) => void;
  onConfigChange: (patch: Partial<SetupConfig>) => void;
  onOptionsChange: (next: DraftOption[]) => void;
  onQuestionChange: (q: string) => void;
  onSuggest: () => void;
  onLaunch: () => void;
}) {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const ro = lang === "ro";

  const [pickerMode, setPickerMode] = useState<null | { kind: "add" } | { kind: "swap"; index: number }>(null);
  const [catalog, setCatalog] = useState<DashboardTrackItem[] | null>(null);
  const [catalogErr, setCatalogErr] = useState<string | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [cueLoadingId, setCueLoadingId] = useState<string | null>(null);
  const cueCache = useRef<Map<string, CueMeta>>(new Map());

  // Load approved tracks whenever the picker opens (cached per mount, refreshed on retry).
  useEffect(() => {
    if (!pickerMode || catalog !== null) return;
    setCatalogLoading(true);
    setCatalogErr(null);
    api
      .dashboardTracks({ mode: "triaged", enableAntiBias: false })
      .then((res) => {
        const approved = res.tracks.filter((tr) => tr.status === "ready" && tr.moderation === "approved");
        setCatalog(approved);
      })
      .catch((e) => setCatalogErr((e as ApiError).message || t.common.error))
      .finally(() => setCatalogLoading(false));
  }, [pickerMode, catalog, t.common.error]);

  const reloadCatalog = () => {
    setCatalog(null);
    setCatalogErr(null);
  };

  const toggleCue = async (track: {
    trackId: string;
    title: string;
    artistName: string;
    previewUrl?: string | null;
    hookStartS?: number;
    hookEndS?: number;
    coverUrl?: string | null;
  }) => {
    const key = `dj-setup:${track.trackId}`;
    if (p.key === key) {
      engine.toggle();
      return;
    }
    let meta = cueCache.current.get(track.trackId);
    if (!meta && track.previewUrl) {
      const startS = track.hookStartS ?? 0;
      const endS = track.hookEndS && track.hookEndS > startS ? track.hookEndS : startS + 15;
      meta = { url: track.previewUrl, startS, endS, coverUrl: track.coverUrl ?? null };
      cueCache.current.set(track.trackId, meta);
    }
    if (!meta) {
      setCueLoadingId(track.trackId);
      try {
        const detail = await api.labelTrack(track.trackId);
        const url = detail.track.audioUrl;
        if (!url) {
          toast(ro ? "Piesa nu are fișier audio disponibil." : "No audio preview available.", "err");
          return;
        }
        const startS = detail.track.hookStartS ?? 0;
        const endS = detail.track.hookEndS > startS ? detail.track.hookEndS : startS + 15;
        meta = { url, startS, endS, coverUrl: detail.extra?.coverUrl ?? null };
        cueCache.current.set(track.trackId, meta);
      } catch (e) {
        toast((e as ApiError).message || t.common.error, "err");
        return;
      } finally {
        setCueLoadingId(null);
      }
    }
    engine.play(
      key,
      { url: meta.url, startS: meta.startS, endS: meta.endS },
      { title: track.title, subtitle: track.artistName, cover: coverSeed(track.trackId), coverUrl: meta.coverUrl },
    );
  };

  const currentSwapTrackId = pickerMode?.kind === "swap" ? options[pickerMode.index]?.trackId ?? null : null;

  const usedIds = useMemo(() => {
    const set = new Set(options.map((o) => o.trackId));
    if (currentSwapTrackId) set.delete(currentSwapTrackId);
    return set;
  }, [options, currentSwapTrackId]);

  const filteredCatalog = useMemo(() => {
    if (!catalog) return [];
    const q = query.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter((tr) => {
      const eff = tr.analysis?.effectiveGenre ?? tr.analysis?.genre ?? null;
      const g = eff ? L.genre(eff, lang).toLowerCase() : "";
      return tr.title.toLowerCase().includes(q) || tr.artistName.toLowerCase().includes(q) || g.includes(q);
    });
  }, [catalog, query, lang]);

  const pickTrack = (item: DashboardTrackItem) => {
    const genre: Genre = item.analysis?.effectiveGenre ?? item.analysis?.genre ?? "altele";
    const rawMoods = item.analysis?.moods ?? [];
    const moods: Mood[] = rawMoods.length > 0 ? rawMoods.slice(0, 3) : ["energic"];
    const draft: DraftOption = {
      trackId: item.trackId,
      title: item.title,
      artistName: item.artistName,
      genre,
      moods,
      wilsonScore: item.audience.wilsonScore,
      isWildcard: item.sourceKind === "demo" && item.audience.qualifiedListens < 25,
      aiTransitionNote: ro
        ? `Selectată manual de DJ · ${L.genre(genre, "ro")}`
        : `Selected by DJ · ${L.genre(genre, "en")}`,
      previewUrl: item.audioUrl,
      hookStartS: item.hookStartS,
      hookEndS: item.hookEndS,
      coverUrl: item.coverUrl ?? null,
    };

    if (pickerMode?.kind === "swap") {
      const next = options.map((o, idx) => (idx === pickerMode.index ? draft : o));
      onOptionsChange(next);
    } else if (options.length < BREAK_POLL_OPTION_MAX) {
      const next = [...options, draft];
      onOptionsChange(next);
      if (next.length > config.optionCount) {
        onConfigChange({ optionCount: Math.min(BREAK_POLL_OPTION_MAX, next.length) });
      }
      if (!question.trim()) {
        onQuestionChange(
          ro
            ? `Ce punem pe ${L.stage(stage, "ro")} în pauză?`
            : `What should play on ${L.stage(stage, "en")} during the break?`,
        );
      }
    }
    setPickerMode(null);
    setQuery("");
  };

  const removeOption = (index: number) => {
    if (options.length <= BREAK_POLL_OPTION_MIN) return;
    const next = options.filter((_, idx) => idx !== index);
    onOptionsChange(next);
    if (config.picksMax > next.length) {
      onConfigChange({ picksMax: Math.max(1, next.length) });
    }
  };

  const stepOptionCount = (delta: number) => {
    const nextCount = Math.max(BREAK_POLL_OPTION_MIN, Math.min(BREAK_POLL_OPTION_MAX, config.optionCount + delta));
    const patch: Partial<SetupConfig> = { optionCount: nextCount };
    if (config.picksMax > nextCount) patch.picksMax = Math.max(1, Math.min(6, nextCount));
    onConfigChange(patch);
  };

  const stepPicksMax = (delta: number) => {
    const maxAllowed = Math.min(6, Math.max(1, options.length || config.optionCount));
    const nextPicks = Math.max(1, Math.min(maxAllowed, config.picksMax + delta));
    onConfigChange({ picksMax: nextPicks });
  };

  const canLaunch =
    busy === null &&
    options.length >= BREAK_POLL_OPTION_MIN &&
    options.length <= BREAK_POLL_OPTION_MAX &&
    question.trim().length >= 5;

  return (
    <div style={{ display: "grid", gap: 16 }}>
      {/* Vibe cards (all 14 genres) */}
      <div className="vibes">
        <VibeCard title={t.dj.now} value={out} onChange={onOutChange} />
        <VibeCard title={t.dj.next} value={inc} onChange={onIncChange} />
      </div>

      {/* Mode, count, picks, duration, energy bar */}
      <div className="card dj-setup-bar">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12, justifyContent: "space-between" }}>
          <Segmented<BreakPollMode>
            value={config.mode}
            onChange={(mode) =>
              onConfigChange({
                mode,
                picksMax: mode === "playlist" ? Math.max(2, Math.min(6, config.picksMax || 3, config.optionCount)) : 1,
              })
            }
            label={ro ? "Mod vot" : "Vote mode"}
            options={[
              { value: "single", label: ro ? "O piesă" : "One song" },
              { value: "playlist", label: ro ? "Tot playlist-ul" : "Full playlist" },
            ]}
          />

          {/* Song count stepper 2..12 */}
          <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <span className="subhead">{ro ? "Piese:" : "Songs:"}</span>
            <button
              type="button"
              className="icon-btn"
              aria-label={ro ? "Scade numărul de piese" : "Decrease song count"}
              disabled={config.optionCount <= BREAK_POLL_OPTION_MIN}
              onClick={() => stepOptionCount(-1)}
            >
              <Minus size={16} strokeWidth={2.4} />
            </button>
            <b className="num" style={{ minWidth: 24, textAlign: "center", fontSize: 15 }}>
              {config.optionCount}
            </b>
            <button
              type="button"
              className="icon-btn"
              aria-label={ro ? "Crește numărul de piese" : "Increase song count"}
              disabled={config.optionCount >= BREAK_POLL_OPTION_MAX}
              onClick={() => stepOptionCount(1)}
            >
              <Plus size={16} strokeWidth={2.4} />
            </button>
          </div>

          {/* Playlist fan picks stepper OR single round timer */}
          {config.mode === "playlist" ? (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
              <span className="subhead">{ro ? "Fanii aleg:" : "Fans pick:"}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={ro ? "Scade numărul de alegeri" : "Decrease fan picks"}
                disabled={config.picksMax <= 1}
                onClick={() => stepPicksMax(-1)}
              >
                <Minus size={16} strokeWidth={2.4} />
              </button>
              <b className="num" style={{ minWidth: 20, textAlign: "center", fontSize: 15 }}>
                {config.picksMax}
              </b>
              <button
                type="button"
                className="icon-btn"
                aria-label={ro ? "Crește numărul de alegeri" : "Increase fan picks"}
                disabled={config.picksMax >= Math.min(6, Math.max(1, options.length || config.optionCount))}
                onClick={() => stepPicksMax(1)}
              >
                <Plus size={16} strokeWidth={2.4} />
              </button>
            </div>
          ) : (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="subhead">{t.dj.length}:</span>
              {BREAK_POLL_DURATIONS_S.map((d) => (
                <button
                  key={d}
                  type="button"
                  className="filter"
                  aria-pressed={config.durationS === d}
                  onClick={() => onConfigChange({ durationS: d })}
                >
                  {`${d}s`}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Second row: break duration (playlist mode) + energy profile pills */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginTop: 12,
            paddingTop: 12,
            boxShadow: "inset 0 0.5px 0 var(--sep)",
          }}
        >
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <span className="subhead">{ro ? "Energie:" : "Energy:"}</span>
            {ENERGY_TEMPLATES.map((tpl) => (
              <button
                key={tpl}
                type="button"
                className="filter"
                aria-pressed={config.energyTemplate === tpl}
                onClick={() => onConfigChange({ energyTemplate: tpl })}
              >
                {ENERGY_LABELS[lang][tpl]}
              </button>
            ))}
          </div>

          {config.mode === "playlist" && (
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span className="subhead">{ro ? "Pauză:" : "Break:"}</span>
              {BREAK_MINUTES_OPTIONS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className="filter"
                  aria-pressed={config.breakMinutes === m}
                  onClick={() => onConfigChange({ breakMinutes: m })}
                >
                  {`${m} min`}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Action row + quiet non-repeat note */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            marginTop: 14,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={onSuggest}>
              {busy === "suggest" ? <span className="spin" /> : <Sparkle size={16} strokeWidth={2.4} />}
              <span>{options.length > 0 ? (ro ? "Propune altele" : "Suggest new set") : ro ? "Propune piese" : "Suggest songs"}</span>
            </button>
            {options.length < BREAK_POLL_OPTION_MAX && (
              <button
                type="button"
                className="btn btn-gray"
                disabled={busy !== null}
                onClick={() => setPickerMode({ kind: "add" })}
              >
                <Plus size={16} strokeWidth={2.4} />
                <span>{ro ? "Adaugă piesă" : "Add song"}</span>
              </button>
            )}
          </div>
          <span className="footnote">{ro ? "Nu repetăm piese din ultima oră." : "No repeat songs from the last hour."}</span>
        </div>
      </div>

      {/* Proposed options editor */}
      {options.length > 0 && (
        <div className="card" style={{ padding: 18 }}>
          <div className="section-head" style={{ marginBottom: 10 }}>
            <h2 className="title-3" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span>{t.dj.question}</span>
              {aiGenerated && <AiPill />}
            </h2>
            <span className="footnote num">
              {ro ? `${options.length} piese pregătite` : `${options.length} songs ready`}
            </span>
          </div>
          <input
            className="field question"
            aria-label={t.dj.question}
            value={question}
            onChange={(e) => onQuestionChange(e.target.value)}
            maxLength={140}
            placeholder={ro ? "Întrebarea afișată fanilor..." : "Question shown to the crowd..."}
          />

          <div className="options" style={{ marginTop: 14 }}>
            {options.map((o, idx) => {
              const key = `dj-setup:${o.trackId}`;
              const isPlaying = p.key === key && p.playing;
              const isLoading = cueLoadingId === o.trackId;
              return (
                <div key={o.trackId} className="option card">
                  <div style={{ position: "relative", width: 52, height: 52 }}>
                    <Cover seed={coverSeed(o.trackId)} src={o.coverUrl} size={52} radius={10} />
                  </div>
                  <div className="option-text">
                    <div className="headline ellipsis" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="num footnote" style={{ minWidth: 16 }}>
                        {idx + 1}.
                      </span>
                      <span className="ellipsis">{o.title}</span>
                      {o.isWildcard && (
                        <span className="chip chip-dashed" style={{ height: 20, flex: "none" }}>
                          {t.label.wildcard}
                        </span>
                      )}
                    </div>
                    <div className="row-sub ellipsis">{`${o.artistName} · ${L.genre(o.genre, lang)}`}</div>
                    {o.aiTransitionNote && (
                      <div className="footnote ellipsis" style={{ marginTop: 3 }}>
                        {o.aiTransitionNote}
                      </div>
                    )}
                  </div>
                  <div className="option-side">
                    <button
                      type="button"
                      className="play-circle sm ghost"
                      aria-label={
                        isPlaying
                          ? `${t.common.pause} ${o.title}`
                          : ro
                            ? `Ascultă ${o.title}`
                            : `Preview ${o.title}`
                      }
                      disabled={isLoading}
                      onClick={() => void toggleCue(o)}
                    >
                      {isLoading ? (
                        <span className="spin" />
                      ) : isPlaying ? (
                        <PauseGlyph />
                      ) : (
                        <PlayGlyph style={{ marginLeft: 1 }} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={ro ? `Schimbă ${o.title}` : `Swap ${o.title}`}
                      title={ro ? "Schimbă" : "Swap"}
                      onClick={() => setPickerMode({ kind: "swap", index: idx })}
                    >
                      <RefreshCw size={15} strokeWidth={2.2} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={ro ? `Elimină ${o.title}` : `Remove ${o.title}`}
                      title={ro ? "Elimină" : "Remove"}
                      disabled={options.length <= BREAK_POLL_OPTION_MIN}
                      onClick={() => removeOption(idx)}
                    >
                      <X size={16} strokeWidth={2.4} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              marginTop: 16,
            }}
          >
            {options.length < BREAK_POLL_OPTION_MAX ? (
              <button
                type="button"
                className="btn btn-gray"
                disabled={busy !== null}
                onClick={() => setPickerMode({ kind: "add" })}
              >
                <Plus size={16} strokeWidth={2.4} />
                <span>{ro ? "Adaugă piesă" : "Add song"}</span>
              </button>
            ) : (
              <span className="footnote">{ro ? "Maxim 12 piese atins." : "Maximum of 12 songs reached."}</span>
            )}
            <button type="button" className="btn btn-pink btn-lg" disabled={!canLaunch} onClick={onLaunch}>
              {busy === "launch" ? <span className="spin" /> : ro ? "Pornește votul" : t.dj.launch}
            </button>
          </div>
        </div>
      )}

      {/* Catalog track picker Sheet */}
      <Sheet
        open={pickerMode !== null}
        onClose={() => {
          setPickerMode(null);
          setQuery("");
        }}
        title={
          pickerMode?.kind === "swap"
            ? ro
              ? "Schimbă piesa"
              : "Swap song"
            : ro
              ? "Adaugă piesă din catalog"
              : "Add song from catalog"
        }
        width={540}
      >
        <div style={{ display: "grid", gap: 12 }}>
          <div style={{ position: "relative" }}>
            <Search
              size={16}
              strokeWidth={2.2}
              style={{ position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", color: "var(--label-3)", pointerEvents: "none" }}
            />
            <input
              className="field"
              style={{ paddingLeft: 38 }}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={ro ? "Caută titlu, artist sau gen..." : "Search title, artist, or genre..."}
              aria-label={ro ? "Caută piesă" : "Search song"}
            />
          </div>

          {catalogLoading ? (
            <div style={{ display: "grid", gap: 8 }}>
              {[0, 1, 2, 3].map((n) => (
                <div key={n} className="song-row skel" />
              ))}
            </div>
          ) : catalogErr ? (
            <Empty icon={<Search size={24} />} title={t.common.error} sub={catalogErr}>
              <button type="button" className="btn btn-gray btn-sm" onClick={reloadCatalog}>
                {t.common.retry}
              </button>
            </Empty>
          ) : filteredCatalog.length === 0 ? (
            <Empty
              icon={<Search size={24} />}
              title={ro ? "Nicio piesă găsită" : "No matching songs"}
              sub={ro ? "Încearcă alt titlu sau gen." : "Try another title or genre."}
            />
          ) : (
            <div className="song-list" style={{ maxHeight: "56vh", overflowY: "auto" }}>
              {filteredCatalog.map((tr) => {
                const isCurrent = currentSwapTrackId === tr.trackId;
                const already = usedIds.has(tr.trackId);
                const disabledPick = isCurrent || already;
                const key = `dj-setup:${tr.trackId}`;
                const isPlaying = p.key === key && p.playing;
                const isLoading = cueLoadingId === tr.trackId;
                const coverUrl = tr.coverUrl ?? null;
                const genreVal = tr.analysis?.effectiveGenre ?? tr.analysis?.genre ?? null;
                return (
                  <div key={tr.trackId} className="song-row">
                    <button
                      type="button"
                      className="play-circle sm ghost"
                      aria-label={isPlaying ? `${t.common.pause} ${tr.title}` : `${t.common.play} ${tr.title}`}
                      disabled={isLoading}
                      onClick={() =>
                        void toggleCue({
                          trackId: tr.trackId,
                          title: tr.title,
                          artistName: tr.artistName,
                          previewUrl: tr.audioUrl,
                          hookStartS: tr.hookStartS,
                          hookEndS: tr.hookEndS,
                          coverUrl,
                        })
                      }
                    >
                      {isLoading ? (
                        <span className="spin" />
                      ) : isPlaying ? (
                        <PauseGlyph />
                      ) : (
                        <PlayGlyph style={{ marginLeft: 1 }} />
                      )}
                    </button>
                    <Cover seed={coverSeed(tr.trackId)} src={coverUrl} size={42} radius={8} />
                    <div className="song-text">
                      <div className="song-title ellipsis">{tr.title}</div>
                      <div className="song-sub ellipsis">
                        <span>{tr.artistName}</span>
                        <span>·</span>
                        <span>{L.genre(genreVal, lang)}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`btn btn-sm ${disabledPick ? "btn-gray" : "btn-primary"}`}
                      disabled={disabledPick}
                      onClick={() => pickTrack(tr)}
                    >
                      {isCurrent ? (
                        <span>{ro ? "Actuală" : "Current"}</span>
                      ) : already ? (
                        <>
                          <Check size={14} strokeWidth={2.5} />
                          <span>{ro ? "În listă" : "Added"}</span>
                        </>
                      ) : pickerMode?.kind === "swap" ? (
                        ro ? "Alege" : "Pick"
                      ) : (
                        ro ? "Adaugă" : "Add"
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
}
