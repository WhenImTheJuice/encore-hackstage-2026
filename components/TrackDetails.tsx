"use client";
// Review / Inbox: every detail of a song in one place (file, artist, what fans hear, analysis, history).
import Link from "next/link";
import type { TrackDetail } from "@/lib/api";
import { PLATFORM_NAME } from "@/lib/encore";
import { count, L } from "@/lib/labels";
import { useAppState } from "@/lib/store";
import { mmss } from "@/lib/util";
import { PlatformGlyph } from "./Platform";

const T = {
  ro: {
    title: "Toate detaliile", file: "Fișier", type: "Tip", size: "Mărime", length: "Durată", uploaded: "Încărcată", edited: "Modificată live", never: "niciodată", fingerprint: "Amprentă",
    artist: "Artist", signed: "Semnat la o casă", visible: "Vizibil pentru A&R", rights: "Drepturi declarate", yes: "Da", no: "Nu", source: "Trimisă ca",
    fans: "Ce aud fanii", hook: "Cele 15 s", trim: "Piesa întreagă", caption: "Fraza", captionAi: "(din analiză)", tags: "Tagurile artistului", none: "—", saves: "Salvată în playlisturi", links: "Pe platforme",
    analysis: "Analiza", sure: "Siguranță", sureV: { high: "Mare", medium: "Medie", low: "Mică" }, lyrics: "Versuri (fragment)", hooks: "Momente propuse", captions: "Fraze pentru clip", engine: "Făcută de", cost: "Cost", time: "Timp",
    history: "Istoric", actions: {
      "track.upload_init": "Încărcată", "track.upload_complete": "Fișier primit", "track.analysis_completed": "Analizată", "track.analysis_failed": "Analiza a eșuat", track_moderated: "Decizie",
      "track.moderate": "Decizie", moderate: "Decizie", override_genre: "Gen corectat", "track.override": "Gen corectat", contest_label: "Contestat de artist", "track.live_edit": "Modificată live", "ugc.export": "Clip făcut",
    } as Record<string, string>,
  },
  en: {
    title: "Every detail", file: "File", type: "Type", size: "Size", length: "Length", uploaded: "Uploaded", edited: "Edited live", never: "never", fingerprint: "Fingerprint",
    artist: "Artist", signed: "Signed to a label", visible: "Visible to A&R", rights: "Rights declared", yes: "Yes", no: "No", source: "Sent as",
    fans: "What fans hear", hook: "The 15 s", trim: "Whole song", caption: "Line", captionAi: "(from analysis)", tags: "Artist's tags", none: "—", saves: "Saved in playlists", links: "On platforms",
    analysis: "Analysis", sure: "Confidence", sureV: { high: "High", medium: "Medium", low: "Low" }, lyrics: "Lyrics (excerpt)", hooks: "Suggested moments", captions: "Clip lines", engine: "Made by", cost: "Cost", time: "Time",
    history: "History", actions: {
      "track.upload_init": "Uploaded", "track.upload_complete": "File received", "track.analysis_completed": "Analysed", "track.analysis_failed": "Analysis failed", track_moderated: "Decision",
      "track.moderate": "Decision", moderate: "Decision", override_genre: "Genre corrected", "track.override": "Genre corrected", contest_label: "Contested by artist", "track.live_edit": "Edited live", "ugc.export": "Clip made",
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

const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;

export function TrackDetails({ detail }: { detail: TrackDetail }) {
  const { lang } = useAppState();
  const t = T[lang];
  const { track, analysis } = detail;
  const x = detail.extra;
  if (!x) return null;
  const fmt = (iso: string) =>
    new Intl.DateTimeFormat(lang === "ro" ? "ro-RO" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
  const dur = track.durationS ?? track.hookEndS;
  const aiCaption = analysis?.candidate_hooks.find((h) => Math.abs(h.start_s - track.hookStartS) < 1)?.life_moment_caption ?? analysis?.ugc_captions[0] ?? "";

  return (
    <section className="section">
      <div className="section-head">
        <h2 className="title-2">{t.title}</h2>
      </div>
      <div className="dl-grid">
        <dl className="card dl">
          <div className="dl-title">{t.file}</div>
          <Row k={t.type}>{x.mime.replace("audio/", "").toUpperCase()}</Row>
          <Row k={t.size}>{mb(x.sizeBytes)}</Row>
          <Row k={t.length}>{mmss(dur)}</Row>
          <Row k={t.uploaded}>{fmt(track.createdAt)}</Row>
          <Row k={t.edited}>{x.editedAt ? fmt(x.editedAt) : t.never}</Row>
          <Row k={t.source}>{L.source(track.sourceKind, lang)}</Row>
          <Row k={t.rights}>{x.rightsDeclared ? t.yes : t.no}</Row>
          {x.sha256 && (
            <Row k={t.fingerprint}>
              <code className="num">{x.sha256.slice(0, 12)}…</code>
            </Row>
          )}
        </dl>

        <dl className="card dl">
          <div className="dl-title">{t.artist}</div>
          <Row k={t.artist}>
            <Link href={`/a/${x.artistId}`} className="link">
              {track.artistName}
            </Link>
          </Row>
          <Row k={t.signed}>{x.isSigned ? t.yes : t.no}</Row>
          <Row k={t.visible}>{x.visibleToAr ? t.yes : t.no}</Row>
          {x.artistBio && <p className="footnote dl-note">{x.artistBio}</p>}
          <Row k={t.saves}>{x.saves}</Row>
          <Row k={t.links}>
            {x.links.length
              ? x.links.map((l) => (
                  <a key={l.id} href={l.url} target="_blank" rel="noreferrer" className="pf-link" title={l.title}>
                    <PlatformGlyph p={l.platform} size={16} />
                    {PLATFORM_NAME[l.platform]}
                  </a>
                ))
              : t.none}
          </Row>
        </dl>

        <dl className="card dl">
          <div className="dl-title">{t.fans}</div>
          <Row k={t.hook}>
            <span className="num">{`${mmss(track.hookStartS)}–${mmss(track.hookEndS)}`}</span>
          </Row>
          <Row k={t.trim}>
            <span className="num">{`${mmss(x.trimStartS ?? 0)}–${mmss(x.trimEndS ?? dur)}`}</span>
          </Row>
          <Row k={t.caption}>
            „{x.captionOverride ?? aiCaption}” {!x.captionOverride && <span className="dim">{t.captionAi}</span>}
          </Row>
          <Row k={t.tags}>{x.artistTags.length ? x.artistTags.map((g) => `#${g}`).join(" ") : t.none}</Row>
          <Row k="Ascultări / voturi">{`${count(detail.qualifiedListens, "listens", lang)} · ${count(detail.votes, "votes", lang)}`}</Row>
        </dl>

        {analysis && (
          <dl className="card dl">
            <div className="dl-title">{t.analysis}</div>
            <Row k={t.sure}>{t.sureV[analysis.confidence]}</Row>
            <Row k={t.engine}>{analysis.provider === "mock" ? "Demo" : `${analysis.provider} · ${analysis.model}`}</Row>
            <Row k={t.cost}>
              <span className="num">${analysis.estimatedCostUsd.toFixed(4)}</span>
            </Row>
            <Row k={t.time}>
              <span className="num">{(analysis.latencyMs / 1000).toFixed(1)} s</span>
            </Row>
            {analysis.transcript_excerpt && (
              <Row k={t.lyrics}>
                <i>„{analysis.transcript_excerpt}”</i>
              </Row>
            )}
          </dl>
        )}

        {analysis && (
          <dl className="card dl dl-wide">
            <div className="dl-title">{t.hooks}</div>
            {analysis.candidate_hooks.map((h, i) => (
              <Row key={i} k={`${mmss(h.start_s)}–${mmss(h.end_s)}`}>
                {h.reason} <span className="dim">· „{h.life_moment_caption}”</span>
              </Row>
            ))}
            <div className="dl-title" style={{ marginTop: 12 }}>{t.captions}</div>
            {analysis.ugc_captions.map((c, i) => (
              <Row key={i} k={`${i + 1}`}>
                „{c}”
              </Row>
            ))}
          </dl>
        )}

        <dl className="card dl dl-wide">
          <div className="dl-title">{t.history}</div>
          {x.history.length === 0 && <p className="footnote">—</p>}
          {x.history.map((h, i) => {
            const d = (h.details ?? {}) as Record<string, unknown>;
            const extra = typeof d.moderation === "string" ? ` · ${d.moderation === "approved" ? "✓" : d.moderation === "rejected" ? "✕" : d.moderation}` : typeof d.genre === "string" ? ` · ${L.genre(d.genre, lang)}` : "";
            return (
              <Row key={i} k={fmt(h.at)}>
                {(t.actions[h.action] ?? h.action) + extra}
              </Row>
            );
          })}
        </dl>
      </div>
    </section>
  );
}
