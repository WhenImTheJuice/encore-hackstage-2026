"use client";
// Real upload: SHA-256 in the browser -> POST /api/uploads -> signed PUT (progress) ->
// POST /api/tracks/[id]/complete (magic bytes + analysis) -> the new track page.
import { Check, FileAudio, Link2, Upload, X } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { PageHead } from "@/components/Shell";
import { Cover } from "@/components/Cover";
import { PlatformGlyph } from "@/components/Platform";
import { Segmented, Switch, toast } from "@/components/ui";
import { enc, PLATFORM_NAME, type LinkPreview } from "@/lib/encore";
import { api, ensureRole, putWithProgress, type ApiError } from "@/lib/api";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { hashString, mmss } from "@/lib/util";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_S = 600;
type Step = "hashing" | "uploading" | "analyzing" | "done";
const STEPS: Step[] = ["hashing", "uploading", "analyzing", "done"];
const MIME: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", flac: "audio/flac" };
const ALLOWED = ["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/flac", "audio/x-flac"];

const pretty = (name: string) => {
  const base = name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return base ? (base[0].toUpperCase() + base.slice(1)).slice(0, 120) : "";
};
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB`;
const mimeOf = (f: File) => (ALLOWED.includes(f.type) ? f.type : MIME[f.name.split(".").pop()?.toLowerCase() ?? ""] ?? "");

function durationOf(file: File): Promise<number> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const a = new Audio();
    a.preload = "metadata";
    a.onloadedmetadata = () => {
      URL.revokeObjectURL(url);
      Number.isFinite(a.duration) ? resolve(a.duration) : reject(new Error("duration"));
    };
    a.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("decode"));
    };
    a.src = url;
  });
}

async function sha256(file: File): Promise<string | undefined> {
  try {
    const d = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return undefined; // not a secure context: the server hashes it anyway
  }
}

function UploadInner() {
  const t = useCopy();
  const router = useRouter();
  const mine = useApi("artist:tracks", api.artistTracks);
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dur, setDur] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const { lang } = useAppState();
  const tt = T[lang];
  const search = useSearchParams();
  const [mode, setMode] = useState<"file" | "link">(search.get("mode") === "link" ? "link" : "file");
  const profile = useApi("artist:profile", () => enc.profile());
  const hasProfile = Boolean(profile.data?.artist);
  const [tags, setTags] = useState<string[]>([]);
  const [tag, setTag] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [bio, setBio] = useState("");
  const [rights, setRights] = useState(false);
  const [visible, setVisible] = useState(true);
  const [step, setStep] = useState<Step | null>(null);
  const [pct, setPct] = useState(0);
  const busy = step !== null;

  useEffect(() => {
    const n = profile.data?.artist?.name ?? mine.data?.tracks[0]?.artistName;
    if (!name && n) setName(n);
  }, [profile.data, mine.data]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!busy || step === "done") return;
    const guard = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [busy, step]);

  const accept = async (f: File) => {
    setErr(null);
    if (!mimeOf(f)) return setErr(t.upload.errType);
    if (f.size <= 0 || f.size > MAX_BYTES) return setErr(t.upload.errSize);
    setChecking(true);
    try {
      const d = await durationOf(f);
      if (d > MAX_S) return setErr(t.upload.errLength);
      if (d < 5) return setErr(t.upload.errShort);
      setDur(d);
      setFile(f);
      setTitle((cur) => cur || pretty(f.name));
    } catch {
      setErr(t.upload.errType);
    } finally {
      setChecking(false);
    }
  };

  const valid = Boolean(file && dur && rights && name.trim().length >= 2 && title.trim().length >= 1);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid || !file || !dur || busy) return;
    setErr(null);
    try {
      await ensureRole("artist").catch(() => undefined);
      setStep("hashing");
      const hash = await sha256(file);
      const init = await api.uploadInit({
        stageName: name.trim(),
        title: title.trim(),
        sourceKind: "demo",
        bio: bio.trim(),
        visibleToAr: visible,
        rightsDeclared: true,
        fileName: file.name.replace(/[/\\\0]/g, "_").slice(0, 200),
        mime: mimeOf(file) as "audio/mpeg",
        sizeBytes: file.size,
        sha256: hash,
      });
      setStep("uploading");
      setPct(0);
      await putWithProgress(init.uploadUrl, file, init.headers, setPct);
      setStep("analyzing");
      await api.complete(init.trackId, { sha256: hash, durationS: Math.round(dur * 100) / 100 });
      if (tags.length) await enc.editTrack(init.trackId, { tags }).catch(() => null);
      setStep("done");
      setTimeout(() => router.push(`/artist/${init.trackId}`), 500);
    } catch (e2) {
      setErr((e2 as ApiError).message || t.common.error);
      setStep(null);
    }
  };

  const stepIdx = step ? STEPS.indexOf(step) : -1;

  return (
    <div className="page">
      <PageHead title={t.upload.title} />
      <Segmented
        className="up-mode"
        value={mode}
        onChange={setMode}
        label={t.upload.title}
        options={[
          { value: "file", label: tt.file, icon: <FileAudio strokeWidth={2.2} /> },
          { value: "link", label: tt.link, icon: <Link2 strokeWidth={2.2} /> },
        ]}
      />
      {mode === "link" ? (
        <LinkImport tracks={mine.data?.tracks ?? []} />
      ) : (
      <form className="upload-grid" onSubmit={submit}>
        <div
          className={`drop ${over ? "over" : ""} ${err ? "err" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            if (!busy) setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f && !busy) void accept(f);
          }}
        >
          {busy ? (
            <div className="steps" aria-live="polite">
              {STEPS.map((s, i) => (
                <div key={s} className={`step ${i < stepIdx || step === "done" ? "ok" : i === stepIdx ? "on" : ""}`}>
                  <span className="ic">{i < stepIdx || step === "done" ? <Check size={15} strokeWidth={3} /> : i === stepIdx ? <span className="spin" /> : null}</span>
                  {t.upload.steps[s]}
                  {s === "uploading" && i === stepIdx && <span className="pct num">{Math.round(pct * 100)}%</span>}
                </div>
              ))}
            </div>
          ) : file && dur ? (
            <>
              <div className="drop-icon">
                <FileAudio strokeWidth={2} />
              </div>
              <div className="card file-card">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="headline ellipsis">{file.name}</div>
                  <div className="subhead num">{`${mb(file.size)} · ${mmss(dur)}`}</div>
                </div>
                <button type="button" className="btn btn-gray btn-sm" onClick={() => input.current?.click()}>
                  {t.upload.replace}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="drop-icon">{checking ? <span className="spin" style={{ width: 26, height: 26, borderWidth: 3 }} /> : <Upload strokeWidth={2.2} />}</div>
              <p className="title-2">{t.upload.drop}</p>
              <p className="subhead">{t.upload.formats}</p>
              <button type="button" className="btn btn-white" style={{ marginTop: 14 }} onClick={() => input.current?.click()} disabled={checking}>
                {t.upload.choose}
              </button>
            </>
          )}
          {err && !busy && (
            <p className="subhead" role="alert" style={{ color: "#ff7a70", marginTop: 6, textAlign: "center", maxWidth: 380 }}>
              {err}
            </p>
          )}
          <input
            ref={input}
            type="file"
            accept=".mp3,.wav,.flac,audio/mpeg,audio/wav,audio/flac"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void accept(f);
              e.target.value = "";
            }}
          />
        </div>

        <fieldset className="form" disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <div className="group">
            <div className="group-row">
              <label htmlFor="up-name">{t.upload.name}</label>
              <input id="up-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" readOnly={hasProfile} title={hasProfile ? tt.fromProfile : undefined} />
            </div>
            <div className="group-row">
              <label htmlFor="up-title">{t.upload.trackTitle}</label>
              <input id="up-title" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
            </div>
            {!hasProfile && (
              <div className="group-row" style={{ alignItems: "flex-start" }}>
                <label htmlFor="up-bio" style={{ paddingTop: 15 }}>
                  {t.upload.bio}
                </label>
                <textarea id="up-bio" value={bio} maxLength={500} placeholder={t.upload.optional} onChange={(e) => setBio(e.target.value)} />
                {bio.length > 0 && <span className="counter num">{500 - bio.length}</span>}
              </div>
            )}
            <div className="group-row tags-row">
              <label htmlFor="up-tag">{tt.tags}</label>
              <div className="tag-box flat">
                {tags.map((g) => (
                  <span key={g} className="tag">
                    #{g}
                    <button type="button" onClick={() => setTags(tags.filter((x) => x !== g))} aria-label={`- ${g}`}>
                      <X size={12} strokeWidth={2.6} />
                    </button>
                  </span>
                ))}
                <input
                  id="up-tag"
                  className="tag-input"
                  value={tag}
                  maxLength={24}
                  placeholder={tags.length >= 8 ? "" : tt.tagPh}
                  disabled={tags.length >= 8}
                  onChange={(e) => setTag(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === ",") {
                      e.preventDefault();
                      const v = tag.toLowerCase().replace(/[^\p{L}\p{N} &'+-]/gu, "").trim();
                      if (v.length >= 2 && !tags.includes(v) && tags.length < 8) setTags([...tags, v]);
                      setTag("");
                    } else if (e.key === "Backspace" && !tag && tags.length) setTags(tags.slice(0, -1));
                  }}
                />
              </div>
            </div>
          </div>
          <p className="footnote" style={{ margin: "-6px 4px 0" }}>{tt.tagsAi}</p>
          <div className="group">
            <div className="group-row">
              <span className="row-label" style={{ flex: 1, width: "auto" }}>
                {t.upload.rights}
              </span>
              <Switch checked={rights} onChange={setRights} label={t.upload.rights} />
            </div>
            <div className="group-row">
              <span className="row-label" style={{ flex: 1, width: "auto" }}>
                {t.upload.visible}
              </span>
              <Switch checked={visible} onChange={setVisible} label={t.upload.visible} />
            </div>
          </div>
          <button className="btn btn-primary btn-lg btn-block" disabled={!valid || busy}>
            {t.upload.submit}
          </button>
        </fieldset>
      </form>
      )}
    </div>
  );
}

const T = {
  ro: {
    file: "Fișier", link: "Link", tags: "Taguri", tagPh: "ex. vară, chill · Enter", tagsAi: "După analiză primești și sugestii de taguri; le poți schimba oricând din pagina piesei.", fromProfile: "Numele se schimbă din Studio.",
    paste: "Lipește linkul piesei", pasteSub: "YouTube, YouTube Music, SoundCloud, Spotify sau Apple Music. Titlul și coperta vin singure.", looking: "Caut piesa…",
    attach: "E aceeași piesă cu", alone: "Doar pe platformă", publish: "Publică", published: "Publicată pe pagina ta", embedNote: "Fanii o ascultă în playerul platformei: ascultarea rămâne la tine acolo.",
  },
  en: {
    file: "File", link: "Link", tags: "Tags", tagPh: "e.g. summer, chill · Enter", tagsAi: "After the analysis you also get tag suggestions; change them any time on the song page.", fromProfile: "Change your name in Studio.",
    paste: "Paste the song's link", pasteSub: "YouTube, YouTube Music, SoundCloud, Spotify or Apple Music. Title and cover come in on their own.", looking: "Looking it up…",
    attach: "Same song as", alone: "Only on the platform", publish: "Publish", published: "Published on your page", embedNote: "Fans play it in the platform's own player: the listen stays yours there.",
  },
};

function LinkImport({ tracks }: { tracks: { id: string; title: string }[] }) {
  const { lang } = useAppState();
  const tt = T[lang];
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<LinkPreview | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [trackId, setTrackId] = useState<string>("");
  const [busy, setBusy] = useState(false);

  // Pull title + cover as soon as a link is pasted (debounced).
  useEffect(() => {
    const u = url.trim();
    setPreview(null);
    setErr(null);
    if (u.length < 12) return;
    let alive = true;
    setLooking(true);
    const id = setTimeout(() => {
      enc
        .previewLink(u)
        .then((r) => alive && setPreview(r.preview))
        .catch((e) => alive && setErr((e as Error).message))
        .finally(() => alive && setLooking(false));
    }, 450);
    return () => {
      alive = false;
      clearTimeout(id);
    };
  }, [url]);

  return (
    <div className="link-import">
      <div className="card li-card">
        <label className="lbl-field">
          <span>{tt.paste}</span>
          <input className="field" inputMode="url" autoFocus placeholder="https://open.spotify.com/track/…" value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
        <p className="footnote">{tt.pasteSub}</p>
        <div className="pf-row" aria-hidden>
          {(["youtube", "soundcloud", "spotify", "apple_music"] as const).map((p) => (
            <span key={p} className="pf-pill">
              <PlatformGlyph p={p} size={16} />
              {PLATFORM_NAME[p]}
            </span>
          ))}
        </div>
        {looking && (
          <p className="subhead li-status">
            <span className="spin" /> {tt.looking}
          </p>
        )}
        {err && (
          <p className="subhead li-status" role="alert" style={{ color: "#ff7a70" }}>
            {err}
          </p>
        )}
      </div>

      {preview && (
        <div className="card li-preview">
          <div className="li-head">
            <Cover seed={hashString(preview.url)} src={preview.artworkUrl} size={88} radius={10} />
            <div style={{ minWidth: 0 }}>
              <div className="li-pf">
                <PlatformGlyph p={preview.platform} size={16} />
                {PLATFORM_NAME[preview.platform]}
              </div>
              <div className="title-3 ellipsis">{preview.title}</div>
              {preview.author && <div className="subhead ellipsis">{preview.author}</div>}
            </div>
          </div>
          <iframe
            className={`li-embed ${preview.platform}`}
            src={preview.embedUrl}
            title={preview.title}
            allow="autoplay; encrypted-media; clipboard-write; fullscreen; picture-in-picture"
            loading="lazy"
          />
          <p className="footnote">{tt.embedNote}</p>
          {tracks.length > 0 && (
            <label className="lbl-field">
              <span>{tt.attach}</span>
              <select className="field" value={trackId} onChange={(e) => setTrackId(e.target.value)}>
                <option value="">{tt.alone}</option>
                {tracks.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            className="btn btn-primary btn-lg btn-block"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await ensureRole("artist").catch(() => undefined);
                await enc.addLink(preview.url, trackId || null);
                toast(tt.published);
                router.push("/artist");
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {tt.publish}
          </button>
        </div>
      )}
    </div>
  );
}

export default function UploadPage() {
  return (
    <Suspense>
      <UploadInner />
    </Suspense>
  );
}
