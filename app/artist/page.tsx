"use client";
// Artist Studio: your public page, editable in place: banner, photo, name, bio, songs, platform links,
// concerts. "See as fan" opens exactly what listeners see.
import { AlertCircle, Camera, ChevronRight, Copy, Eye, ImagePlus, Link2, Pencil, Plus, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PlatformGlyph } from "@/components/Platform";
import { PageHead } from "@/components/Shell";
import { ShowRow } from "@/components/Shows";
import { StatusChip, statusOf } from "@/components/TrackView";
import { Empty, Sheet, toast } from "@/components/ui";
import { api, type ArtistTrackRow } from "@/lib/api";
import { enc, PLATFORM_NAME } from "@/lib/encore";
import { count, L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed, hashString, nf2 } from "@/lib/util";

const T = {
  ro: {
    title: "Studio",
    asFan: "Vezi ca fan",
    banner: "Schimbă bannerul",
    photo: "Schimbă poza",
    edit: "Editează profilul",
    name: "Nume de scenă",
    bio: "Despre tine",
    save: "Salvează",
    saved: "Salvat",
    songs: "Piesele tale",
    links: "Pe platforme",
    addLink: "Adaugă link",
    noLinks: "Adaugă piese de pe YouTube, SoundCloud, Spotify sau Apple Music.",
    shows: "Concerte",
    addShow: "Adaugă concert",
    noShows: "Fanii care îți salvează piesele îți văd concertele în Line-up.",
    date: "Data",
    city: "Oraș",
    venue: "Locul",
    tickets: "Link bilete (opțional)",
    stats: { tracks: "Piese", listens: "Ascultări", votes: "Voturi", fans: "Fani" },
    linked: "legat de",
    remove: "Șterge",
    removed: "Șters",
    create: "Fă-ți profilul",
    createSub: "Numele cu care te văd fanii după vot.",
    edited: "Modificată",
  },
  en: {
    title: "Studio",
    asFan: "See as fan",
    banner: "Change banner",
    photo: "Change photo",
    edit: "Edit profile",
    name: "Stage name",
    bio: "About you",
    save: "Save",
    saved: "Saved",
    songs: "Your songs",
    links: "On platforms",
    addLink: "Add link",
    noLinks: "Add songs from YouTube, SoundCloud, Spotify or Apple Music.",
    shows: "Concerts",
    addShow: "Add concert",
    noShows: "Fans who save your songs see your concerts in their Lineup.",
    date: "Date",
    city: "City",
    venue: "Venue",
    tickets: "Ticket link (optional)",
    stats: { tracks: "Songs", listens: "Listens", votes: "Votes", fans: "Fans" },
    linked: "linked to",
    remove: "Delete",
    removed: "Deleted",
    create: "Make your profile",
    createSub: "The name fans see after they vote.",
    edited: "Edited",
  },
};

function ImagePick({ onPick, children, className, label }: { onPick: (f: File) => void; children: React.ReactNode; className?: string; label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <button type="button" className={className} onClick={() => ref.current?.click()} aria-label={label} title={label}>
      {children}
      <input
        ref={ref}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPick(f);
        }}
      />
    </button>
  );
}

export default function Studio() {
  const t = useCopy();
  const { lang } = useAppState();
  const tt = T[lang];
  const router = useRouter();
  const p = usePlayer();
  const profile = useApi("artist:profile", () => enc.profile());
  const mine = useApi("artist:tracks", api.artistTracks, { refreshMs: 5000 });
  const links = useApi("artist:links", () => enc.links());
  const shows = useApi("artist:shows", () => enc.shows());
  const shortlist = useApi("shortlist", api.shortlist);
  const [editing, setEditing] = useState(false);
  const [addingShow, setAddingShow] = useState(false);
  const [form, setForm] = useState({ name: "", bio: "" });
  const [show, setShow] = useState({ date: "", city: "", venue: "", ticketUrl: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const audioCache = useRef(new Map<string, { url: string; startS: number; endS: number }>());

  const a = profile.data?.artist ?? null;
  const tracks = mine.data?.tracks ?? [];
  const top5 = (shortlist.data?.items ?? []).map((x) => x.trackId);
  const seed = a ? hashString(a.id) : 7;

  const upload = async (kind: "avatar" | "banner", f: File) => {
    setBusy(kind);
    try {
      await enc.uploadImage(kind, f);
      toast(tt.saved);
      void profile.reload();
    } catch (e) {
      toast((e as Error).message || t.common.error, "err");
    } finally {
      setBusy(null);
    }
  };

  const copyPublicLink = async () => {
    if (!a) return;
    const url = `${window.location.origin}/a/${a.id}`;
    try {
      await navigator.clipboard.writeText(url);
      toast(t.common.copied);
    } catch {
      toast(t.common.error, "err");
    }
  };

  const playRow = async (x: ArtistTrackRow) => {
    const key = `t:${x.id}`;
    if (p.key === key) {
      engine.toggle();
      return;
    }
    const rowWithAudio = x as ArtistTrackRow & { audioUrl?: string | null; hookStartS?: number; hookEndS?: number };
    let clip = audioCache.current.get(x.id);
    if (!clip && rowWithAudio.audioUrl) {
      clip = {
        url: rowWithAudio.audioUrl,
        startS: rowWithAudio.hookStartS ?? 0,
        endS: rowWithAudio.hookEndS ?? 15,
      };
      audioCache.current.set(x.id, clip);
    }
    if (!clip) {
      setBusy(`play:${x.id}`);
      try {
        const detail = await api.track(x.id);
        if (!detail.track.audioUrl) {
          toast(t.common.error, "err");
          return;
        }
        clip = { url: detail.track.audioUrl, startS: detail.track.hookStartS, endS: detail.track.hookEndS };
        audioCache.current.set(x.id, clip);
      } catch {
        toast(t.common.error, "err");
        return;
      } finally {
        setBusy((cur) => (cur === `play:${x.id}` ? null : cur));
      }
    }
    engine.play(key, clip, { title: x.title, subtitle: x.artistName, cover: coverSeed(x.id), coverUrl: x.coverUrl });
  };

  if (profile.error && !profile.data)
    return (
      <div className="page">
        <PageHead title={tt.title} />
        <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={profile.error.message}>
          <button
            type="button"
            className="btn btn-gray"
            onClick={() => {
              void profile.reload();
              void mine.reload();
              void links.reload();
              void shows.reload();
            }}
          >
            {t.common.retry}
          </button>
        </Empty>
      </div>
    );

  if (profile.data && !a)
    return (
      <div className="page">
        <PageHead title={tt.title} />
        <form
          className="card create-profile"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy === "create" || form.name.trim().length < 2) return;
            setBusy("create");
            try {
              await enc.createProfile(form.name.trim());
              await profile.reload();
              toast(tt.saved);
            } catch (err) {
              toast((err as Error).message || t.common.error, "err");
            } finally {
              setBusy(null);
            }
          }}
        >
          <h2 className="title-2">{tt.create}</h2>
          <p className="subhead">{tt.createSub}</p>
          <input className="field" maxLength={80} placeholder={tt.name} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <button className="btn btn-primary" disabled={busy === "create" || form.name.trim().length < 2}>
            {busy === "create" ? <span className="spin" /> : tt.save}
          </button>
        </form>
      </div>
    );

  return (
    <div className="page artist-page studio">
      <PageHead
        title={tt.title}
        actions={
          a ? (
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button type="button" className="btn btn-gray btn-sm" onClick={() => void copyPublicLink()} aria-label={t.artist.copyLink} title={t.artist.copyLink}>
                <Copy size={15} strokeWidth={2.2} />
                <span className="btn-label">{t.artist.copyLink}</span>
              </button>
              <Link href={`/a/${a.id}`} className="btn btn-gray btn-sm" aria-label={tt.asFan} title={tt.asFan}>
                <Eye size={16} strokeWidth={2.2} />
                <span className="btn-label">{tt.asFan}</span>
              </Link>
            </div>
          ) : undefined
        }
      />

      <header className="ap-hero">
        <div className="ap-banner">
          {a?.bannerUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={a.bannerUrl} alt="" />
          ) : (
            <Cover seed={seed} radius={0} style={{ width: "100%", height: "100%" }} />
          )}
          <div className="ap-shade" />
          <ImagePick className={`img-pick banner-pick${busy === "banner" ? " busy" : ""}`} onPick={(f) => void upload("banner", f)} label={tt.banner}>
            <ImagePlus size={16} strokeWidth={2.2} />
            <span>{tt.banner}</span>
          </ImagePick>
        </div>
        <div className="ap-id">
          <ImagePick className={`avatar-pick${busy === "avatar" ? " busy" : ""}`} onPick={(f) => void upload("avatar", f)} label={tt.photo}>
            <Cover seed={seed + 3} src={a?.avatarUrl} size={112} radius={999} className="ap-avatar" />
            <span className="avatar-cam">
              <Camera size={16} strokeWidth={2.2} />
            </span>
          </ImagePick>
          <div style={{ minWidth: 0 }}>
            <h1 className="ap-name ellipsis">{a?.name ?? " "}</h1>
            {a?.bio ? (
              <p className="subhead ellipsis" style={{ maxWidth: 520 }}>
                {a.bio}
              </p>
            ) : null}
          </div>
          <div className="ap-actions">
            <button
              type="button"
              className="btn btn-gray"
              disabled={!a}
              onClick={() => {
                if (!a) return;
                setForm({ name: a.name ?? "", bio: a.bio ?? "" });
                setEditing(true);
              }}
            >
              <Pencil size={15} strokeWidth={2.4} />
              {tt.edit}
            </button>
            <Link href="/upload" className="btn btn-primary">
              <Upload size={16} strokeWidth={2.4} />
              {t.artist.upload}
            </Link>
          </div>
        </div>
      </header>

      {a && (
        <div className="studio-stats">
          {(["tracks", "listens", "votes", "fans"] as const).map((k) => (
            <div key={k} className="card stat">
              <b className="num">{nf2(a.stats[k])}</b>
              <span>{tt.stats[k]}</span>
            </div>
          ))}
        </div>
      )}

      <div className="ap-grid">
        <section>
          <h2 className="title-2 sec-title">{tt.songs}</h2>
          {mine.error && !mine.data ? (
            <Empty icon={<AlertCircle strokeWidth={2.2} />} title={t.common.error} sub={mine.error.message}>
              <button type="button" className="btn btn-gray" onClick={() => void mine.reload()}>
                {t.common.retry}
              </button>
            </Empty>
          ) : mine.data && tracks.length === 0 ? (
            <Empty icon={<Upload strokeWidth={2.2} />} title={t.artist.empty}>
              <Link href="/upload" className="btn btn-primary" style={{ marginTop: 8 }}>
                {t.artist.upload}
              </Link>
            </Empty>
          ) : (
            <div className="list">
              {tracks.map((x) => {
                const approval = x.qualifiedListens ? Math.round((x.votes / x.qualifiedListens) * 100) : null;
                const on = p.key === `t:${x.id}`;
                const playing = on && p.playing;
                const loadingAudio = busy === `play:${x.id}`;
                return (
                  <div
                    key={x.id}
                    className={`row track-row ${on ? "is-playing" : ""}`}
                    role="link"
                    tabIndex={0}
                    onClick={() => router.push(`/artist/${x.id}`)}
                    onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && router.push(`/artist/${x.id}`)}
                  >
                    <div style={{ position: "relative", width: 48, height: 48 }}>
                      <Cover seed={coverSeed(x.id)} src={x.coverUrl} size={48} radius={8} />
                      {x.status === "ready" && (
                        <button
                          type="button"
                          aria-label={playing ? `${t.common.pause} ${x.title}` : `${t.common.play} ${x.title}`}
                          disabled={loadingAudio}
                          onClick={(e) => {
                            e.stopPropagation();
                            void playRow(x);
                          }}
                          onKeyDown={(e) => e.stopPropagation()}
                          style={{
                            position: "absolute",
                            inset: 8,
                            width: 32,
                            height: 32,
                            borderRadius: "50%",
                            display: "grid",
                            placeItems: "center",
                            background: playing ? "var(--pink)" : "rgba(0,0,0,0.58)",
                            color: playing ? "#050505" : "#fff",
                          }}
                        >
                          {loadingAudio ? <span className="spin" /> : playing ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 1 }} />}
                        </button>
                      )}
                    </div>
                    <div style={{ minWidth: 0 }}>
                      <div className="row-title ellipsis">{x.title}</div>
                      <div className="row-sub ellipsis">
                        {[x.genre ? L.genre(x.genre, lang) : null, x.editedAt ? tt.edited : null].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    <StatusChip k={statusOf(x, top5)} />
                    <div className="stat-mini num">
                      <b>{approval === null ? "—" : `${approval}%`}</b>
                      {count(x.qualifiedListens, "listens", lang)}
                    </div>
                    <ChevronRight className="chev" size={18} color="var(--label-3)" />
                  </div>
                );
              })}
              {!mine.data && !mine.error && [0, 1].map((i) => <div key={i} className="song-row skel" />)}
            </div>
          )}

          <div className="sec-row" style={{ marginTop: 30 }}>
            <h2 className="title-2">{tt.links}</h2>
            <Link href="/upload?mode=link" className="btn btn-gray btn-sm">
              <Link2 size={15} strokeWidth={2.4} />
              {tt.addLink}
            </Link>
          </div>
          {links.error && !links.data ? (
            <div className="hint-box" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <span className="subhead">{t.common.error}</span>
              <button type="button" className="btn btn-gray btn-sm" onClick={() => void links.reload()}>
                {t.common.retry}
              </button>
            </div>
          ) : links.data && links.data.links.length === 0 ? (
            <p className="subhead hint-box">{tt.noLinks}</p>
          ) : (
            <div className="list">
              {links.data?.links.map((l) => {
                const linkedTo = l.trackId ? tracks.find((x) => x.id === l.trackId)?.title : null;
                return (
                  <div key={l.id} className="row link-row">
                    <Cover seed={hashString(l.id)} src={l.artworkUrl} size={48} radius={8} />
                    <div style={{ minWidth: 0 }}>
                      <div className="row-title ellipsis">{l.title}</div>
                      <div className="row-sub ellipsis link-sub">
                        <PlatformGlyph p={l.platform} size={13} />
                        {PLATFORM_NAME[l.platform]}
                        {linkedTo ? ` · ${tt.linked} ${linkedTo}` : ""}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label={`${tt.remove} ${l.title}`}
                      disabled={busy === `link:${l.id}`}
                      onClick={async () => {
                        setBusy(`link:${l.id}`);
                        try {
                          await enc.deleteLink(l.id);
                          toast(tt.removed);
                          void links.reload();
                        } catch {
                          toast(t.common.error, "err");
                        } finally {
                          setBusy(null);
                        }
                      }}
                    >
                      <Trash2 size={16} strokeWidth={2.2} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <aside>
          <div className="sec-row">
            <h2 className="title-2">{tt.shows}</h2>
            <button type="button" className="btn btn-gray btn-sm" onClick={() => setAddingShow(true)}>
              <Plus size={15} strokeWidth={2.4} />
              {tt.addShow}
            </button>
          </div>
          {shows.error && !shows.data ? (
            <div className="hint-box" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
              <span className="subhead">{t.common.error}</span>
              <button type="button" className="btn btn-gray btn-sm" onClick={() => void shows.reload()}>
                {t.common.retry}
              </button>
            </div>
          ) : shows.data && shows.data.shows.length === 0 ? (
            <p className="subhead hint-box">{tt.noShows}</p>
          ) : (
            <div className="show-list">
              {shows.data?.shows.map((s) => (
                <ShowRow
                  key={s.id}
                  s={s}
                  onDelete={async () => {
                    try {
                      await enc.deleteShow(s.id);
                      toast(tt.removed);
                      void shows.reload();
                    } catch {
                      toast(t.common.error, "err");
                    }
                  }}
                />
              ))}
            </div>
          )}
        </aside>
      </div>

      <Sheet open={editing} onClose={() => setEditing(false)} title={tt.edit}>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy === "edit" || form.name.trim().length < 2) return;
            setBusy("edit");
            try {
              await enc.updateProfile({ name: form.name.trim(), bio: form.bio.trim() });
              await profile.reload();
              void mine.reload();
              setEditing(false);
              toast(tt.saved);
            } catch (err) {
              toast((err as Error).message || t.common.error, "err");
            } finally {
              setBusy(null);
            }
          }}
        >
          <label className="lbl-field">
            <span>{tt.name}</span>
            <input className="field" maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="lbl-field">
            <span>{tt.bio}</span>
            <textarea className="field" maxLength={500} rows={4} value={form.bio} onChange={(e) => setForm({ ...form, bio: e.target.value })} />
          </label>
          <button className="btn btn-primary" disabled={busy === "edit" || form.name.trim().length < 2}>
            {busy === "edit" ? <span className="spin" /> : tt.save}
          </button>
        </form>
      </Sheet>

      <Sheet open={addingShow} onClose={() => setAddingShow(false)} title={tt.addShow}>
        <form
          className="form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (busy === "show") return;
            setBusy("show");
            try {
              await enc.addShow({ ...show, ticketUrl: show.ticketUrl.trim() || undefined });
              setShow({ date: "", city: "", venue: "", ticketUrl: "" });
              setAddingShow(false);
              void shows.reload();
              toast(tt.saved);
            } catch (err) {
              toast((err as Error).message || t.common.error, "err");
            } finally {
              setBusy(null);
            }
          }}
        >
          <label className="lbl-field">
            <span>{tt.date}</span>
            <input className="field" type="date" required min={new Date().toISOString().slice(0, 10)} value={show.date} onChange={(e) => setShow({ ...show, date: e.target.value })} />
          </label>
          <div className="two-col">
            <label className="lbl-field">
              <span>{tt.city}</span>
              <input className="field" required maxLength={60} value={show.city} onChange={(e) => setShow({ ...show, city: e.target.value })} />
            </label>
            <label className="lbl-field">
              <span>{tt.venue}</span>
              <input className="field" required maxLength={80} value={show.venue} onChange={(e) => setShow({ ...show, venue: e.target.value })} />
            </label>
          </div>
          <label className="lbl-field">
            <span>{tt.tickets}</span>
            <input className="field" type="url" placeholder="https://" maxLength={500} value={show.ticketUrl} onChange={(e) => setShow({ ...show, ticketUrl: e.target.value })} />
          </label>
          <button className="btn btn-primary" disabled={busy === "show" || !show.date || show.city.trim().length < 2 || show.venue.trim().length < 2}>
            {busy === "show" ? <span className="spin" /> : tt.save}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
