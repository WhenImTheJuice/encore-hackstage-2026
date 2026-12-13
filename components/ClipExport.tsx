"use client";
// 9:16 clip export (UgcExportCard): the backend renders a real 1080×1920 MP4 with FFmpeg
// (waveform, kinetic caption, "Generat de AI" burned in). Preview here, then download.
import { Check, Download, RotateCcw } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { api, type ApiError, type TrackDetail } from "@/lib/api";
import { dec } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { coverSeed, mmss } from "@/lib/util";
import type { UgcExportRecord } from "@/shared/contracts";
import { Cover } from "./Cover";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { SphereViz } from "./SphereViz";
import { AiPill, toast } from "./ui";

const ACCENTS = { pink: "#ff4fcb", green: "#74f94d", white: "#ffffff" } as const;
type Accent = keyof typeof ACCENTS;
const ACCENT_LABELS: Record<"ro" | "en", Record<Accent, string>> = {
  ro: { pink: "Roz", green: "Verde", white: "Alb" },
  en: { pink: "Pink", green: "Green", white: "White" },
};

export function ClipExport({ detail }: { detail: TrackDetail }) {
  const t = useCopy();
  const { lang } = useAppState();
  const p = usePlayer();
  const { track, analysis } = detail;
  const hooks = analysis?.candidate_hooks ?? [];
  const captions = analysis?.ugc_captions ?? [];
  const initialOverride = detail.extra?.captionOverride?.trim() ?? "";
  const [hook, setHook] = useState(0);
  const [cap, setCap] = useState<number | "own">(initialOverride.length >= 5 ? "own" : 0);
  const [own, setOwn] = useState(initialOverride);
  const [accent, setAccent] = useState<Accent>("pink");
  const [phase, setPhase] = useState<"idle" | "rendering" | "ready">("idle");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<UgcExportRecord | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const ownInputRef = useRef<HTMLInputElement>(null);

  const key = `clip:${track.id}`;
  const playing = p.key === key && p.playing;
  const ownTrimmed = own.trim();
  const ownTooShort = cap === "own" && ownTrimmed.length < 5;
  const caption = ((cap === "own" ? ownTrimmed : captions[cap]) || captions[0] || track.title).slice(0, 120);
  const words = caption.split(/\s+/).filter(Boolean);
  const h = hooks[hook] ?? { start_s: track.hookStartS, end_s: track.hookEndS };
  const len = Math.max(5, Math.min(20, h.end_s - h.start_s));

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const exportClip = async () => {
    if (ownTooShort) {
      toast(lang === "ro" ? "Scrie cel puțin 5 caractere." : "Write at least 5 characters.", "err");
      ownInputRef.current?.focus();
      return;
    }
    setPhase("rendering");
    setProgress(0);
    const t0 = performance.now();
    // FFmpeg takes a few seconds; ease toward 92% until the server answers.
    timer.current = setInterval(() => setProgress(0.92 * (1 - Math.exp(-(performance.now() - t0) / 4000))), 80);
    try {
      const r = await api.ugcExport(track.id, {
        caption: caption.slice(0, 120),
        hookStartS: h.start_s,
        durationS: len,
        accentColor: ACCENTS[accent],
      });
      if (r.export.status !== "ready" || !r.export.videoUrl) throw new Error("render");
      setResult(r.export);
      setProgress(1);
      setPhase("ready");
      engine.stop();
    } catch (e) {
      toast((e as ApiError).message || t.common.error, "err");
      setPhase("idle");
    } finally {
      if (timer.current) clearInterval(timer.current);
    }
  };

  const changed = () => phase === "ready" && setPhase("idle");

  return (
    <div className="card clip">
      <div className="phone">
        {phase === "ready" && result?.videoUrl ? (
          <video className="phone-video" src={result.videoUrl} autoPlay muted loop playsInline controls />
        ) : (
          <>
            <Cover seed={coverSeed(track.id)} src={detail.extra?.coverUrl} />
            <SphereViz playing={playing} tone={accent === "green" ? "green" : accent === "white" ? "white" : "pink"} className="phone-sphere" />
            {cap !== "own" && <AiPill />}
            <button
              type="button"
              className="play-circle sm ghost ph-play"
              disabled={!track.audioUrl}
              onClick={() =>
                p.key === key
                  ? engine.toggle()
                  : track.audioUrl &&
                    engine.play(
                      key,
                      { url: track.audioUrl, startS: h.start_s, endS: h.start_s + len },
                      { title: track.title, subtitle: track.artistName, cover: coverSeed(track.id), coverUrl: detail.extra?.coverUrl },
                    )
              }
              aria-label={playing ? t.common.pause : t.common.play}
            >
              {playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
            </button>
            <p className="ph-text" key={`${caption}-${accent}-${playing}`} style={{ color: ACCENTS[accent] }}>
              {words.map((w, i) => (
                <Fragment key={`${i}-${w}`}>
                  <span style={{ animationDelay: `${i * 0.12}s`, marginRight: 0 }}>{w}</span>
                  {i < words.length - 1 ? " " : ""}
                </Fragment>
              ))}
            </p>
            <span className="ph-artist">{track.artistName}</span>
          </>
        )}
      </div>

      <div className="clip-opts">
        {hooks.length > 0 && (
          <div>
            <div className="eyebrow opt-label">{t.artist.hook}</div>
            <div className="chips">
              {hooks.map((c, i) => (
                <button
                  key={`${i}-${c.start_s}`}
                  type="button"
                  className="filter num"
                  aria-pressed={hook === i}
                  title={c.reason}
                  onClick={() => {
                    setHook(i);
                    changed();
                    if (p.key === key) engine.stop();
                  }}
                >
                  {`${mmss(c.start_s)}–${mmss(c.end_s)}`}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <div className="eyebrow opt-label" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            {t.artist.text} <AiPill />
          </div>
          <div className="radio-list" role="radiogroup">
            {captions.map((c, i) => (
              <button
                key={`${i}-${c}`}
                type="button"
                className="radio"
                role="radio"
                aria-checked={cap === i}
                onClick={() => {
                  setCap(i);
                  changed();
                }}
              >
                <span className="o" />
                <span className="grow">{c}</span>
              </button>
            ))}
            <div
              className="radio"
              role="radio"
              aria-checked={cap === "own"}
              tabIndex={-1}
              onClick={() => {
                setCap("own");
                changed();
                ownInputRef.current?.focus();
              }}
            >
              <span className="o" />
              <span className="grow">
                <input
                  ref={ownInputRef}
                  value={own}
                  minLength={5}
                  maxLength={120}
                  placeholder={t.artist.ownText}
                  aria-label={t.artist.ownText}
                  onFocus={() => setCap("own")}
                  onChange={(e) => {
                    setOwn(e.target.value);
                    setCap("own");
                    changed();
                  }}
                />
              </span>
              {cap === "own" && <span className="subhead num">{120 - own.length}</span>}
            </div>
            {ownTooShort && (
              <p className="footnote" style={{ color: "var(--label-2)", marginTop: 4 }}>
                {lang === "ro" ? "Minim 5 caractere pentru textul tău." : "At least 5 characters for your own text."}
              </p>
            )}
          </div>
        </div>

        <div>
          <div className="eyebrow opt-label">{t.artist.color}</div>
          <div className="swatches" role="radiogroup">
            {(Object.keys(ACCENTS) as Accent[]).map((a) => (
              <button
                key={a}
                type="button"
                className="swatch"
                role="radio"
                aria-checked={accent === a}
                aria-label={ACCENT_LABELS[lang][a]}
                title={ACCENT_LABELS[lang][a]}
                style={{ background: ACCENTS[a] }}
                onClick={() => {
                  setAccent(a);
                  changed();
                }}
              />
            ))}
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
          {phase === "ready" && result?.videoUrl ? (
            <>
              <a className="btn btn-primary" href={result.videoUrl} download={`${track.title}-9x16.mp4`}>
                <Download strokeWidth={2.4} />
                {t.artist.download}
              </a>
              <button type="button" className="btn btn-gray" onClick={() => setPhase("idle")}>
                <RotateCcw strokeWidth={2.4} />
                {t.artist.again}
              </button>
              {result.renderMs !== null && (
                <span className="subhead num">
                  <Check size={14} strokeWidth={3} style={{ display: "inline", verticalAlign: -2, marginRight: 4, color: "var(--green)" }} />
                  {`${dec(result.renderMs / 1000, lang, 1)} s`}
                </span>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-primary export-btn"
                onClick={() => void exportClip()}
                disabled={phase === "rendering" || ownTooShort}
                style={phase === "rendering" ? { opacity: 1 } : undefined}
              >
                {phase === "rendering" && <i className="fill" style={{ transform: `scaleX(${progress})` }} />}
                <span className="num">{phase === "rendering" ? `${t.artist.rendering} ${Math.round(progress * 100)}%` : `${t.artist.export} · 9:16`}</span>
              </button>
              <span className="subhead num">{`${mmss(h.start_s)}–${mmss(h.start_s + len)}`}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
