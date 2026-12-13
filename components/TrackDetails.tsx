"use client";
// Review / Inbox: every detail of a song in one place (file, artist, what fans hear, analysis, history).
import Link from "next/link";
import type { TrackDetail } from "@/lib/api";
import { PLATFORM_NAME } from "@/lib/encore";
import { count, dec, L } from "@/lib/labels";
import { useAppState, useCopy } from "@/lib/store";
import { mmss } from "@/lib/util";
import { PlatformGlyph } from "./Platform";

const T = {
  ro: {
    file: "Fișier",
    type: "Tip",
    size: "Mărime",
    length: "Durată",
    uploaded: "Încărcată",
    edited: "Modificată",
    never: "niciodată",
    artist: "Artist",
    signed: "Semnat la o casă",
    visible: "Vizibil pentru case de discuri",
    rights: "Drepturi declarate",
    yes: "Da",
    no: "Nu",
    source: "Categorie",
    fans: "Ce aud fanii",
    hook: "Cele 15 s",
    trim: "Piesa întreagă",
    caption: "Fraza",
    captionAi: "(din analiză)",
    tags: "Etichetele artistului",
    listensVotes: "Ascultări și voturi",
    none: "—",
    saves: "Salvată în playlisturi",
    links: "Pe platforme",
    analysis: "Analiza",
    sure: "Siguranță",
    sureV: { high: "Mare", medium: "Medie", low: "Mică" },
    sound: "Limbă și voce",
    lyrics: "Versuri (fragment)",
    hooks: "Momente propuse",
    captions: "Fraze pentru clip",
    history: "Istoric",
    fields: {
      genre: "Gen",
      moods: "Stări",
      language: "Limbă",
      vocal: "Voce",
      content_flags: "Semnale",
    } as Record<string, string>,
    actions: {
      "track.upload_init": "Încărcată",
      "track.upload_complete": "Fișier primit",
      "track.analysis_completed": "Analizată",
      "track.analysis_failed": "Analiza a eșuat",
      track_moderated: "Decizie",
      "track.moderate": "Decizie",
      moderate: "Decizie",
      override_genre: "Gen corectat",
      "track.override": "Gen corectat",
      contest_label: "Contestat de artist",
      "track.live_edit": "Modificată",
      "ugc.export": "Clip creat",
    } as Record<string, string>,
  },
  en: {
    file: "File",
    type: "Type",
    size: "Size",
    length: "Length",
    uploaded: "Uploaded",
    edited: "Edited",
    never: "never",
    artist: "Artist",
    signed: "Signed to a label",
    visible: "Visible to labels",
    rights: "Rights declared",
    yes: "Yes",
    no: "No",
    source: "Category",
    fans: "What fans hear",
    hook: "The 15 s",
    trim: "Whole song",
    caption: "Line",
    captionAi: "(from analysis)",
    tags: "Artist's tags",
    listensVotes: "Listens & votes",
    none: "—",
    saves: "Saved in playlists",
    links: "On platforms",
    analysis: "Analysis",
    sure: "Confidence",
    sureV: { high: "High", medium: "Medium", low: "Low" },
    sound: "Language & vocal",
    lyrics: "Lyrics (excerpt)",
    hooks: "Suggested moments",
    captions: "Clip lines",
    history: "History",
    fields: {
      genre: "Genre",
      moods: "Moods",
      language: "Language",
      vocal: "Vocal",
      content_flags: "Flags",
    } as Record<string, string>,
    actions: {
      "track.upload_init": "Uploaded",
      "track.upload_complete": "File received",
      "track.analysis_completed": "Analysed",
      "track.analysis_failed": "Analysis failed",
      track_moderated: "Decision",
      "track.moderate": "Decision",
      moderate: "Decision",
      override_genre: "Genre corrected",
      "track.override": "Genre corrected",
      contest_label: "Contested by artist",
      "track.live_edit": "Edited",
      "ugc.export": "Clip created",
    } as Record<string, string>,
  },
};

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="dl-row">
      <dt>{k}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function TrackDetails({ detail }: { detail: TrackDetail }) {
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const { track, analysis } = detail;
  const x = detail.extra;
  if (!x) return null;

  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const mb = (b: number) => `${dec(b / 1024 / 1024, lang, 1)} MB`;
  const quote = (s: string) => (lang === "ro" ? `„${s}”` : `“${s}”`);
  const dur = track.durationS ?? track.hookEndS;
  const aiCaption = analysis?.candidate_hooks.find((h) => Math.abs(h.start_s - track.hookStartS) < 1)?.life_moment_caption ?? analysis?.ugc_captions[0] ?? "";
  const isInstrumentalOnly =
    analysis?.language === "instrumental" &&
    (analysis.vocal === "instrumental" || (analysis.vocal as string) === "fara_voce");

  return (
    <section className="section">
      <div className="section-head">
        <h2 className="title-2">{copy.label.allDetails}</h2>
      </div>
      <div className="dl-grid">
        <div className="card dl">
          <div className="dl-title">{t.file}</div>
          <dl style={{ margin: 0 }}>
            <Row k={t.type}>{x.mime.replace("audio/", "").toUpperCase()}</Row>
            <Row k={t.size}>{mb(x.sizeBytes)}</Row>
            <Row k={t.length}>{mmss(dur)}</Row>
            <Row k={t.uploaded}>{fmt(track.createdAt)}</Row>
            <Row k={t.edited}>{x.editedAt ? fmt(x.editedAt) : t.never}</Row>
            <Row k={t.source}>{L.source(track.sourceKind, lang)}</Row>
            <Row k={t.rights}>{x.rightsDeclared ? t.yes : t.no}</Row>
          </dl>
        </div>

        <div className="card dl">
          <div className="dl-title">{t.artist}</div>
          <dl style={{ margin: 0 }}>
            <Row k={t.artist}>
              <Link href={`/a/${x.artistId}`} className="link">
                {track.artistName}
              </Link>
            </Row>
            <Row k={t.signed}>{x.isSigned ? t.yes : t.no}</Row>
            <Row k={t.visible}>{x.visibleToAr ? t.yes : t.no}</Row>
            <Row k={t.saves}>{x.saves}</Row>
            <Row k={t.links}>
              {x.links.length
                ? x.links.map((l) => (
                    <a key={l.id} href={l.url} target="_blank" rel="noopener noreferrer" className="pf-link" title={l.title}>
                      <PlatformGlyph p={l.platform} size={16} />
                      {PLATFORM_NAME[l.platform]}
                    </a>
                  ))
                : t.none}
            </Row>
          </dl>
          {x.artistBio && <p className="footnote dl-note">{x.artistBio}</p>}
        </div>

        <div className="card dl">
          <div className="dl-title">{t.fans}</div>
          <dl style={{ margin: 0 }}>
            <Row k={t.hook}>
              <span className="num">{`${mmss(track.hookStartS)}–${mmss(track.hookEndS)}`}</span>
            </Row>
            <Row k={t.trim}>
              <span className="num">{`${mmss(x.trimStartS ?? 0)}–${mmss(x.trimEndS ?? dur)}`}</span>
            </Row>
            <Row k={t.caption}>
              {quote(x.captionOverride ?? aiCaption)} {!x.captionOverride && <span className="dim">{t.captionAi}</span>}
            </Row>
            <Row k={t.tags}>{x.artistTags.length ? x.artistTags.map((g) => `#${g}`).join(" ") : t.none}</Row>
            <Row k={t.listensVotes}>{`${count(detail.qualifiedListens, "listens", lang)} · ${count(detail.votes, "votes", lang)}`}</Row>
          </dl>
        </div>

        {analysis && (
          <div className="card dl">
            <div className="dl-title">{t.analysis}</div>
            <dl style={{ margin: 0 }}>
              <Row k={t.sure}>{t.sureV[analysis.confidence]}</Row>
              <Row k={t.sound}>
                {isInstrumentalOnly
                  ? L.language(analysis.language, lang)
                  : `${L.language(analysis.language, lang)} · ${L.vocal(analysis.vocal, lang)}`}
              </Row>
              {analysis.transcript_excerpt && (
                <Row k={t.lyrics}>
                  <i>{quote(analysis.transcript_excerpt)}</i>
                </Row>
              )}
            </dl>
          </div>
        )}

        {analysis && (
          <div className="card dl dl-wide">
            <div className="dl-title">{t.hooks}</div>
            <dl style={{ margin: 0 }}>
              {analysis.candidate_hooks.map((h, i) => (
                <Row key={`${i}-${h.start_s}`} k={`${mmss(h.start_s)}–${mmss(h.end_s)}`}>
                  {h.reason} <span className="dim">· {quote(h.life_moment_caption)}</span>
                </Row>
              ))}
            </dl>
            <div className="dl-title" style={{ marginTop: 12 }}>
              {t.captions}
            </div>
            <dl style={{ margin: 0 }}>
              {analysis.ugc_captions.map((c, i) => (
                <Row key={`${i}-${c}`} k={`${i + 1}`}>
                  {quote(c)}
                </Row>
              ))}
            </dl>
          </div>
        )}

        <div className="card dl dl-wide">
          <div className="dl-title">{t.history}</div>
          {x.history.length === 0 ? (
            <p className="footnote">—</p>
          ) : (
            <dl style={{ margin: 0 }}>
              {x.history.map((h, i) => {
                const d = (h.details ?? {}) as Record<string, unknown>;
                const parts: string[] = [];
                if (typeof d.moderation === "string") {
                  parts.push(d.moderation === "approved" ? "✓" : d.moderation === "rejected" ? "✕" : d.moderation);
                }
                if (typeof d.genre === "string") {
                  parts.push(L.genre(d.genre, lang));
                }
                if (typeof d.field === "string") {
                  const fieldLabel = t.fields[d.field] ?? d.field;
                  const proposed = typeof d.proposedValue === "string" && d.proposedValue.trim() ? `: ${d.proposedValue.trim()}` : "";
                  parts.push(`${fieldLabel}${proposed}`);
                }
                if (typeof d.reason === "string" && d.reason.trim()) {
                  parts.push(quote(d.reason.trim()));
                }
                const extra = parts.length ? ` · ${parts.join(" · ")}` : "";
                return (
                  <Row key={`${i}-${h.at}-${h.action}`} k={fmt(h.at)}>
                    {(t.actions[h.action] ?? h.action) + extra}
                  </Row>
                );
              })}
            </dl>
          )}
        </div>
      </div>
    </section>
  );
}
