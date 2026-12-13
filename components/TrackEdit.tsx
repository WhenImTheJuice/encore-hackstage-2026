"use client";
// Live edits after the studio notes: no re-upload. Which 15 s fans hear, cut intro / outro of the full
// song, the line fans read, title, own tags (+ suggestions from the analysis), cover, platform link.
// Everything applies to the very next listener.
import { Check, ImagePlus, Link2, Pause, Play, RotateCcw, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { TrackDetail } from "@/lib/api";
import { enc, PLATFORM_NAME } from "@/lib/encore";
import { L } from "@/lib/labels";
import { engine, usePlayer, usePlayTime } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { coverSeed, mmss } from "@/lib/util";
import { PLATFORM_LIMITS } from "@/shared/taxonomy";
import { PlatformGlyph } from "./Platform";
import { toast } from "./ui";

const HOOK = PLATFORM_LIMITS.HOOK_DURATION_SECONDS;

const T = {
  ro: {
    title: "Editează piesa",
    sub: "Fără reîncărcare — modificările se aplică imediat.",
    hook: "Cele 15 secunde din Ascultă",
    hookSub: "Alege partea care prinde. Sugestiile vin din analiza piesei.",
    shortTrack: "Piesa are sub 15 s și se redă integral.",
    other: "Altă parte",
    trim: "Piesa întreagă",
    trimSub: "Taie începutul sau finalul pentru Bibliotecă și pagina ta.",
    start: "Începe la",
    end: "Se termină la",
    caption: "Fraza pe care o citesc fanii",
    captionAi: "Fraza din analiză",
    reset: "Înapoi la analiză",
    discard: "Anulează modificările",
    name: "Titlu",
    titleEmpty: "Titlul nu poate fi gol.",
    tags: "Etichetele tale",
    tagPh: "Scrie o etichetă și apasă Enter",
    suggest: "Sugestii",
    noSuggest: "Analiza nu mai are sugestii noi.",
    link: "Ascultă pe",
    linkSub: "Fanii o pot reda direct din platforma ta.",
    linkPh: "Lipește linkul piesei",
    attach: "Leagă",
    removeLink: "Scoate linkul",
    cover: "Coperta",
    coverBtn: "Schimbă coperta",
    coverUploading: "Se încarcă…",
    coverSaved: "Coperta a fost salvată",
    save: "Salvează",
    saving: "Se salvează…",
    saved: "Salvat — se aplică imediat.",
    nothing: "Nicio schimbare",
    listen: "Ascultă",
    stop: "Stop",
    removed: "Link scos",
  },
  en: {
    title: "Edit song",
    sub: "No re-upload — changes go live immediately.",
    hook: "The 15 seconds in Listen",
    hookSub: "Pick the part that grabs. Suggestions come from the song's analysis.",
    shortTrack: "Song is under 15 s and plays in full.",
    other: "Another part",
    trim: "Whole song",
    trimSub: "Cut the start or the end for Library and your page.",
    start: "Starts at",
    end: "Ends at",
    caption: "The line fans read",
    captionAi: "Line from the analysis",
    reset: "Back to analysis",
    discard: "Discard changes",
    name: "Title",
    titleEmpty: "Title cannot be empty.",
    tags: "Your tags",
    tagPh: "Type a tag and press Enter",
    suggest: "Suggestions",
    noSuggest: "No new suggestions from the analysis.",
    link: "Listen on",
    linkSub: "Fans can play it straight from your platform.",
    linkPh: "Paste the song's link",
    attach: "Link",
    removeLink: "Remove link",
    cover: "Cover",
    coverBtn: "Change cover",
    coverUploading: "Uploading…",
    coverSaved: "Cover saved",
    save: "Save",
    saving: "Saving…",
    saved: "Saved — live immediately.",
    nothing: "No changes",
    listen: "Listen",
    stop: "Stop",
    removed: "Link removed",
  },
};

const r1 = (n: number) => Math.round(n * 10) / 10;
const cleanTag = (raw: string) => raw.toLowerCase().replace(/[^\p{L}\p{N} &'+-]/gu, "").trim().slice(0, 24);

export function TrackEdit({ detail, onChange }: { detail: TrackDetail; onChange: () => void }) {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const { track, analysis } = detail;
  const x = detail.extra!;
  const duration = Math.max(0, track.durationS ?? track.hookEndS ?? 0);
  const minWindow = Math.min(HOOK, duration);
  const isShort = duration > 0 && duration <= HOOK;

  const aiCaption = useMemo(() => {
    const hooks = analysis?.candidate_hooks ?? [];
    const best = [...hooks].sort((a, b) => Math.abs(a.start_s - track.hookStartS) - Math.abs(b.start_s - track.hookStartS))[0];
    return best?.life_moment_caption ?? analysis?.ugc_captions[0] ?? "";
  }, [analysis, track.hookStartS]);

  const makeDraft = () => ({
    title: track.title,
    caption: x.captionOverride ?? "",
    tags: [...x.artistTags],
    hook: track.hookStartS,
    trimStart: x.trimStartS ?? 0,
    trimEnd: Math.min(duration, x.trimEndS ?? duration),
  });

  const [base, setBase] = useState(makeDraft);
  const [f, setF] = useState(base);
  const prevTrackId = useRef(track.id);

  // Only reset draft when switching to a different track (never wipe edits on cover/link/poll reloads).
  useEffect(() => {
    if (prevTrackId.current !== track.id) {
      prevTrackId.current = track.id;
      const fresh = {
        title: track.title,
        caption: x.captionOverride ?? "",
        tags: [...x.artistTags],
        hook: track.hookStartS,
        trimStart: x.trimStartS ?? 0,
        trimEnd: Math.min(duration, x.trimEndS ?? duration),
      };
      setBase(fresh);
      setF(fresh);
      setTag("");
    }
  }, [track.id, track.title, track.hookStartS, x.captionOverride, x.artistTags, x.trimStartS, x.trimEndS, duration]);

  const [tag, setTag] = useState("");
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);

  const clampedTrimEnd = Math.min(duration, Math.max(f.trimStart, f.trimEnd));
  const maxHook = Math.max(0, r1(clampedTrimEnd - minWindow));
  const hook = Math.max(f.trimStart, Math.min(f.hook, maxHook));
  const pendingTag = cleanTag(tag);
  const hasPendingTag = pendingTag.length >= 2 && !f.tags.includes(pendingTag) && f.tags.length < 8;

  const dirty =
    f.title.trim() !== base.title ||
    f.caption.trim() !== base.caption ||
    f.tags.join("|") !== base.tags.join("|") ||
    hasPendingTag ||
    Math.abs(hook - base.hook) > 0.05 ||
    Math.abs(f.trimStart - base.trimStart) > 0.05 ||
    Math.abs(clampedTrimEnd - base.trimEnd) > 0.05;

  const suggestions = useMemo(() => {
    if (!analysis) return [];
    const words = [
      L.genre(analysis.effectiveGenre, lang),
      analysis.secondary_genre ? L.genre(analysis.secondary_genre, lang) : null,
      ...analysis.moods.map((m) => L.mood(m, lang)),
      L.language(analysis.language, lang),
      L.vocal(analysis.vocal, lang),
    ]
      .filter((w): w is string => !!w)
      .map(cleanTag)
      .filter((w) => w.length >= 2 && w.length <= 24);
    return [...new Set(words)].filter((w) => !f.tags.includes(w));
  }, [analysis, lang, f.tags]);

  // Preview: the chosen 15 s, or the whole (trimmed) song.
  const p = usePlayer();
  const pkey = `edit:${track.id}`;
  const fkey = `editfull:${track.id}`;
  const time = usePlayTime(p.key === pkey ? pkey : p.key === fkey ? fkey : null);
  const preview = (full: boolean) => {
    if (!track.audioUrl) return;
    const key = full ? fkey : pkey;
    if (p.key === key) return engine.toggle();
    engine.play(
      key,
      { url: track.audioUrl, startS: full ? f.trimStart : hook, endS: full ? clampedTrimEnd : Math.min(duration, hook + minWindow) },
      { title: f.title.trim() || track.title, subtitle: full ? t.trim : t.hook, cover: coverSeed(track.id), coverUrl: x.coverUrl },
    );
  };

  const addTag = (raw: string) => {
    const v = cleanTag(raw);
    if (v.length < 2 || f.tags.includes(v) || f.tags.length >= 8) return;
    setF((cur) => (cur.tags.includes(v) || cur.tags.length >= 8 ? cur : { ...cur, tags: [...cur.tags, v] }));
  };

  const save = async () => {
    if (!dirty) return toast(t.nothing);
    const trimmedTitle = f.title.trim();
    if (!trimmedTitle) {
      toast(t.titleEmpty, "err");
      return;
    }
    const nextTags = hasPendingTag ? [...f.tags, pendingTag] : f.tags;
    if (hasPendingTag) {
      setF((cur) => ({ ...cur, tags: nextTags }));
      setTag("");
    }
    setBusy(true);
    try {
      await enc.editTrack(track.id, {
        title: trimmedTitle,
        caption: f.caption.trim() ? f.caption.trim() : null,
        tags: nextTags,
        hookStartS: hook,
        trimStartS: f.trimStart > 0 ? f.trimStart : null,
        trimEndS: clampedTrimEnd < duration ? clampedTrimEnd : null,
      });
      const committed = {
        title: trimmedTitle,
        caption: f.caption.trim(),
        tags: nextTags,
        hook,
        trimStart: f.trimStart,
        trimEnd: clampedTrimEnd,
      };
      setBase(committed);
      setF(committed);
      engine.stop();
      toast(t.saved);
      onChange();
    } catch (e) {
      toast((e as Error).message || copy.common.error, "err");
    } finally {
      setBusy(false);
    }
  };

  const coverRef = useRef<HTMLInputElement>(null);
  const hooks = analysis?.candidate_hooks ?? [];
  const pct = (s: number) => (duration > 0 ? `${Math.max(0, Math.min(100, (s / duration) * 100))}%` : "0%");
  const maxTrimStart = Math.max(0, r1(duration - minWindow));
  const minTrimEnd = Math.min(duration, r1(f.trimStart + minWindow));
  const quote = (s: string) => (lang === "ro" ? `„${s}”` : `“${s}”`);

  return (
    <section className="section edit-live" id="edit" style={{ scrollMarginTop: 24 }}>
      <div className="section-head">
        <div>
          <h2 className="title-2">{t.title}</h2>
          <p className="subhead">{t.sub}</p>
        </div>
      </div>

      <div className="edit-grid">
        <div className="card edit-card">
          <div className="edit-k">{t.hook}</div>
          <p className="footnote">{isShort ? t.shortTrack : t.hookSub}</p>
          <div className="hook-picks">
            {hooks.map((h, i) => {
              const s = Math.max(0, Math.min(maxHook, h.start_s));
              const on = Math.abs(hook - s) < 0.6;
              return (
                <button key={`${i}-${h.start_s}`} type="button" className={`hook-pick${on ? " on" : ""}`} onClick={() => setF({ ...f, hook: s })} title={h.reason}>
                  <b className="num">{mmss(s)}</b>
                  <span className="ellipsis">{h.reason}</span>
                </button>
              );
            })}
          </div>
          <div className="wave">
            <div className="wave-trim" style={{ left: 0, width: pct(f.trimStart) }} />
            <div className="wave-trim" style={{ right: 0, width: `calc(100% - ${pct(clampedTrimEnd)})` }} />
            <div className="wave-hook" style={{ left: pct(hook), width: pct(minWindow) }} />
            {p.key === pkey && <div className="wave-head" style={{ left: pct(hook + time) }} />}
            {p.key === fkey && <div className="wave-head" style={{ left: pct(f.trimStart + time) }} />}
          </div>
          <div className="range-row">
            <span className="footnote">{t.other}</span>
            <input
              type="range"
              min={f.trimStart}
              max={Math.max(f.trimStart, maxHook)}
              step={0.5}
              value={hook}
              disabled={maxHook <= f.trimStart}
              onChange={(e) => setF({ ...f, hook: Number(e.target.value) })}
              aria-label={t.hook}
            />
            <span className="num footnote">{`${mmss(hook)}–${mmss(Math.min(duration, hook + minWindow))}`}</span>
          </div>
          <button type="button" className="btn btn-gray btn-sm" onClick={() => preview(false)} disabled={!track.audioUrl}>
            {p.key === pkey && p.playing ? <Pause size={15} strokeWidth={2.4} /> : <Play size={15} strokeWidth={2.4} />}
            {p.key === pkey && p.playing ? t.stop : `${t.listen} ${Math.round(minWindow)} s`}
          </button>
        </div>

        <div className="card edit-card">
          <div className="edit-k">{t.trim}</div>
          <p className="footnote">{isShort ? t.shortTrack : t.trimSub}</p>
          <div className="range-row">
            <span className="footnote">{t.start}</span>
            <input
              type="range"
              min={0}
              max={maxTrimStart}
              step={0.5}
              value={f.trimStart}
              disabled={maxTrimStart <= 0}
              onChange={(e) => {
                const v = Number(e.target.value);
                setF({ ...f, trimStart: v, trimEnd: Math.min(duration, Math.max(f.trimEnd, r1(v + minWindow))) });
              }}
              aria-label={t.start}
            />
            <span className="num footnote">{mmss(f.trimStart)}</span>
          </div>
          <div className="range-row">
            <span className="footnote">{t.end}</span>
            <input
              type="range"
              min={minTrimEnd}
              max={duration}
              step={0.5}
              value={clampedTrimEnd}
              disabled={duration <= minTrimEnd}
              onChange={(e) => setF({ ...f, trimEnd: Math.min(duration, Number(e.target.value)) })}
              aria-label={t.end}
            />
            <span className="num footnote">{mmss(clampedTrimEnd)}</span>
          </div>
          <button type="button" className="btn btn-gray btn-sm" onClick={() => preview(true)} disabled={!track.audioUrl}>
            {p.key === fkey && p.playing ? <Pause size={15} strokeWidth={2.4} /> : <Play size={15} strokeWidth={2.4} />}
            {p.key === fkey && p.playing ? t.stop : `${t.listen} · ${mmss(Math.max(0, clampedTrimEnd - f.trimStart))}`}
          </button>
        </div>

        <div className="card edit-card">
          <label className="lbl-field">
            <span>{t.name}</span>
            <input className="field" maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </label>
          {f.title.trim().length === 0 && (
            <p className="footnote" style={{ color: "var(--red)" }}>
              {t.titleEmpty}
            </p>
          )}
          <label className="lbl-field">
            <span>{t.caption}</span>
            <input
              className="field"
              maxLength={PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS}
              placeholder={aiCaption}
              value={f.caption}
              onChange={(e) => setF({ ...f, caption: e.target.value })}
            />
          </label>
          {f.caption.trim() ? (
            <button type="button" className="btn btn-text btn-sm" onClick={() => setF({ ...f, caption: "" })}>
              <RotateCcw size={14} strokeWidth={2.4} />
              {t.reset}
            </button>
          ) : (
            <p className="footnote">
              {t.captionAi}: {quote(aiCaption)}
            </p>
          )}
        </div>

        <div className="card edit-card">
          <div className="edit-k">{t.tags}</div>
          <div className="tag-box">
            {f.tags.map((g) => (
              <span key={g} className="tag">
                #{g}
                <button type="button" onClick={() => setF({ ...f, tags: f.tags.filter((item) => item !== g) })} aria-label={`- ${g}`}>
                  <X size={12} strokeWidth={2.6} />
                </button>
              </span>
            ))}
            <input
              className="tag-input"
              placeholder={f.tags.length >= 8 ? "" : t.tagPh}
              disabled={f.tags.length >= 8}
              value={tag}
              maxLength={24}
              onChange={(e) => setTag(e.target.value)}
              onBlur={() => {
                if (tag.trim()) {
                  addTag(tag);
                  setTag("");
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault();
                  addTag(tag);
                  setTag("");
                } else if (e.key === "Backspace" && !tag && f.tags.length) setF({ ...f, tags: f.tags.slice(0, -1) });
              }}
            />
          </div>
          <div className="edit-k sug">
            <Sparkles size={13} strokeWidth={2.4} />
            {t.suggest}
          </div>
          {suggestions.length ? (
            <div className="chips">
              {suggestions.map((s) => (
                <button key={s} type="button" className="filter" onClick={() => addTag(s)} disabled={f.tags.length >= 8}>
                  + {s}
                </button>
              ))}
            </div>
          ) : (
            <p className="footnote">{t.noSuggest}</p>
          )}
        </div>

        <div className="card edit-card">
          <div className="edit-k">{t.link}</div>
          <p className="footnote">{t.linkSub}</p>
          {x.links.map((l) => (
            <div key={l.id} className="linked">
              <PlatformGlyph p={l.platform} />
              <span className="ellipsis">
                {PLATFORM_NAME[l.platform]} · {l.title}
              </span>
              <button
                type="button"
                className="icon-btn"
                aria-label={`${t.removeLink}: ${l.title}`}
                onClick={async () => {
                  try {
                    await enc.attachLink(l.id, null);
                    toast(t.removed);
                    onChange();
                  } catch {
                    toast(copy.common.error, "err");
                  }
                }}
              >
                <X size={15} strokeWidth={2.4} />
              </button>
            </div>
          ))}
          <form
            className="link-form"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!link.trim()) return;
              try {
                const r = await enc.addLink(link.trim(), track.id);
                setLink("");
                toast(`${PLATFORM_NAME[r.link.platform]} · ${r.link.title}`);
                onChange();
              } catch (err) {
                toast((err as Error).message || copy.common.error, "err");
              }
            }}
          >
            <input className="field" inputMode="url" placeholder={t.linkPh} value={link} onChange={(e) => setLink(e.target.value)} />
            <button className="btn btn-gray" disabled={!link.trim()}>
              <Link2 size={15} strokeWidth={2.4} />
              {t.attach}
            </button>
          </form>
        </div>

        <div className="card edit-card">
          <div className="edit-k">{t.cover}</div>
          <button type="button" className="btn btn-gray btn-sm" disabled={coverBusy} onClick={() => coverRef.current?.click()}>
            {coverBusy ? <span className="spin" /> : <ImagePlus size={15} strokeWidth={2.4} />}
            {coverBusy ? t.coverUploading : t.coverBtn}
          </button>
          <input
            ref={coverRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setCoverBusy(true);
              try {
                await enc.uploadImage("cover", file, track.id);
                toast(t.coverSaved);
                onChange();
              } catch (err) {
                toast((err as Error).message || copy.common.error, "err");
              } finally {
                setCoverBusy(false);
              }
            }}
          />
        </div>
      </div>

      <div className={`save-bar${dirty ? " show" : ""}`}>
        <span className="subhead">{t.sub}</span>
        <button
          type="button"
          className="btn btn-gray"
          aria-label={t.discard}
          title={t.discard}
          onClick={() => {
            setF(base);
            setTag("");
          }}
          disabled={busy}
        >
          <RotateCcw size={15} strokeWidth={2.4} />
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={busy || !dirty || f.title.trim().length === 0}>
          <Check size={16} strokeWidth={2.6} />
          {busy ? t.saving : t.save}
        </button>
      </div>
    </section>
  );
}
