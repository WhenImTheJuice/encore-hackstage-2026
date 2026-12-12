"use client";
// 9:16 clip export (UgcExportCard): the backend renders a real 1080×1920 MP4 with FFmpeg
// (waveform, kinetic caption, "Generat de AI" burned in). Preview here, then download.
import { Check, Download, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type ApiError } from "@/lib/api";
import { engine, usePlayer } from "@/lib/player";
import { useCopy } from "@/lib/store";
import { coverSeed, mmss } from "@/lib/util";
import type { ArtistTrackDetail, UgcExportRecord } from "@/shared/contracts";
import { Cover } from "./Cover";
import { PauseGlyph, PlayGlyph } from "./Icons";
import { SphereViz } from "./SphereViz";
import { AiPill, toast } from "./ui";

const ACCENTS = { pink: "#ff4fcb", green: "#74f94d", white: "#ffffff" } as const;
type Accent = keyof typeof ACCENTS;

export function ClipExport({ detail }: { detail: ArtistTrackDetail }) {
  const t = useCopy();
  const p = usePlayer();
  const { track, analysis } = detail;
  const hooks = analysis?.candidate_hooks ?? [];
  const captions = analysis?.ugc_captions ?? [];
  const [hook, setHook] = useState(0);
  const [cap, setCap] = useState<number | "own">(0);
  const [own, setOwn] = useState("");
  const [accent, setAccent] = useState<Accent>("pink");
  const [phase, setPhase] = useState<"idle" | "rendering" | "ready">("idle");
  const [progress, setProgress] = useState(0);
  const [result, setResult] = useState<UgcExportRecord | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const key = `clip:${track.id}`;
  const playing = p.key === key && p.playing;
  const caption = ((cap === "own" ? own.trim() : captions[cap]) || captions[0] || track.title).slice(0, 120);
  const h = hooks[hook] ?? { start_s: track.hookStartS, end_s: track.hookEndS };
  const len = Math.max(5, Math.min(20, h.end_s - h.start_s));

  useEffect(
    () => () => {
      if (timer.current) clearInterval(timer.current);
    },
    [],
  );

  const exportClip = async () => {
    setPhase("rendering");
    setProgress(0);
    const t0 = performance.now();
    // FFmpeg takes a few seconds; ease toward 92% until the server answers.
    timer.current = setInterval(() => setProgress(0.92 * (1 - Math.exp(-(performance.now() - t0) / 4000))), 80);
    try {
      const r = await api.ugcExport(track.id, { caption: caption.length >= 5 ? caption : `${caption} · ${track.title}`.slice(0, 120), hookStartS: h.start_s, durationS: len, accentColor: ACCENTS[accent] });
      if (r.export.status !== "ready" || !r.export.videoUrl) throw new Error("render");
      setResult(r.export);
      setProgress(1);
      setPhase("ready");
      engine.stop();
    } catch (e) {
      toast((e as ApiError).message || t.common.error);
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
          <video className="phone-video" src={result.videoUrl} autoPlay loop playsInline controls />
        ) : (
          <>
            <Cover seed={coverSeed(track.id)} />
            <SphereViz playing={playing} tone={accent === "green" ? "green" : accent === "white" ? "white" : "pink"} className="phone-sphere" />
            <AiPill />
            <button
              className="play-circle sm ghost ph-play"
              disabled={!track.audioUrl}
              onClick={() =>
                p.key === key
                  ? engine.toggle()
                  : track.audioUrl && engine.play(key, { url: track.audioUrl, startS: h.start_s, endS: h.start_s + len }, { title: track.title, subtitle: track.artistName, cover: coverSeed(track.id) })
              }
              aria-label={playing ? t.common.pause : t.common.play}
            >
              {playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
            </button>
            <p className="ph-text" key={`${caption}-${accent}-${playing}`} style={{ color: ACCENTS[accent] }}>
              {caption.split(" ").map((w, i) => (
                <span key={i} style={{ animationDelay: `${i * 0.12}s` }}>
                  {w}
                </span>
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
                  key={i}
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
                key={i}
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
              }}
            >
              <span className="o" />
              <span className="grow">
                <input
                  value={own}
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
          </div>
        </div>

        <div>
          <div className="eyebrow opt-label">{t.artist.color}</div>
          <div className="swatches" role="radiogroup">
            {(Object.keys(ACCENTS) as Accent[]).map((a) => (
              <button
                key={a}
                className="swatch"
                role="radio"
                aria-checked={accent === a}
                aria-label={a}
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
              <button className="btn btn-gray" onClick={() => setPhase("idle")}>
                <RotateCcw strokeWidth={2.4} />
                {t.artist.again}
              </button>
              {result.renderMs !== null && (
                <span className="subhead num">
                  <Check size={14} strokeWidth={3} style={{ display: "inline", verticalAlign: -2, marginRight: 4, color: "var(--green)" }} />
                  {`${(result.renderMs / 1000).toFixed(1)} s`}
                </span>
              )}
            </>
          ) : (
            <>
              <button className="btn btn-primary export-btn" onClick={() => void exportClip()} disabled={phase === "rendering"} style={phase === "rendering" ? { opacity: 1 } : undefined}>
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
