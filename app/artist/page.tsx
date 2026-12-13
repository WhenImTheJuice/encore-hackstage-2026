"use client";
// Artist Studio: persistent hero + 4-stat strip + 3 crisp subtabs (My songs | Concerts & Links | Profile).
import {
  AlertCircle,
  BarChart3,
  Camera,
  ChevronRight,
  Copy,
  ExternalLink,
  Eye,
  Globe,
  ImagePlus,
  Link2,
  Plus,
  Trash2,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { PauseGlyph, PlayGlyph } from "@/components/Icons";
import { PlatformGlyph } from "@/components/Platform";
import { PageHead } from "@/components/Shell";
import { ShowRow } from "@/components/Shows";
import { StatusChip, statusOf } from "@/components/TrackView";
import { Empty, nf, Segmented, Sheet, toast } from "@/components/ui";
import { api, type ArtistTrackRow } from "@/lib/api";
import { enc, PLATFORM_NAME, type Platform, type SocialLinks } from "@/lib/encore";
import { count, L } from "@/lib/labels";
import { engine, usePlayer } from "@/lib/player";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { coverSeed, hashString } from "@/lib/util";
import { ARTIST_SOCIAL_KEYS, type ArtistSocialKey } from "@/shared/taxonomy";

type StudioTab = "songs" | "live" | "profile";

const SOCIAL_FIELDS: { key: ArtistSocialKey; label: string; placeholder: string }[] = [
  { key: "instagram", label: "Instagram", placeholder: "https://instagram.com/..." },
  { key: "tiktok", label: "TikTok", placeholder: "https://tiktok.com/@..." },
  { key: "spotify", label: "Spotify", placeholder: "https://open.spotify.com/artist/..." },
  { key: "apple_music", label: "Apple Music", placeholder: "https://music.apple.com/artist/..." },
  { key: "youtube", label: "YouTube", placeholder: "https://youtube.com/@..." },
  { key: "soundcloud", label: "SoundCloud", placeholder: "https://soundcloud.com/..." },
  { key: "website", label: "Website", placeholder: "https://..." },
];

const EMBED_PLATFORMS = new Set<string>(["youtube", "soundcloud", "spotify", "apple_music"]);

const T = {
  ro: {
    title: "Studio",
    asFan: "Vezi ca fan",
    analytics: "Statistici",
    banner: "Schimbă bannerul",
    photo: "Schimbă poza",
    tabs: {
      songs: "Piesele mele",
      live: "Concerte & Linkuri",
      profile: "Profil",
    },
    name: "Nume de scenă",
    bio: "Despre tine",
    bioPlaceholder: "Spune-le fanilor în câteva cuvinte cine ești și ce sunet ai.",
    save: "Salvează",
    saved: "Salvat",
    songs: "Piesele mele",
    links: "Pe platforme",
    addLink: "Adaugă link",
    noLinks: "Adaugă piese de pe YouTube, SoundCloud, Spotify sau Apple Music.",
    shows: "Concerte",
    addShow: "Adaugă concert",
    noShows: "Fanii care îți salvează piesele îți văd concertele în Line-up.",
    socialTitle: "Linkuri sociale",
    socialSub: "Apar pe pagina ta publică, sub secțiunea Despre.",
    socialBadUrl: (label: string) => `Link invalid pentru ${label}. Folosește o adresă https://.`,
    date: "Data",
    city: "Oraș",
    venue: "Locul",
    tickets: "Link bilete (opțional)",
    stats: { tracks: "Piese", listens: "Ascultări", votes: "Voturi", followers: "Urmăritori" },
    linked: "legat de",
    remove: "Șterge",
    removed: "Șters",
    create: "Fă-ți profilul",
    createSub: "Numele cu care te văd fanii după vot.",
    edited: "Modificată",
    profileTitle: "Profil public",
    profileSub: "Modificările apar imediat pe pagina ta de artist.",
    mediaTitle: "Copertă și poză",
    previewTitle: "Cum te văd fanii",
    previewSub: "Deschide pagina publică pentru a verifica cum arată profilul tău.",
    noBioYet: "Nu ai adăugat încă o descriere.",
  },
  en: {
    title: "Studio",
    asFan: "See as fan",
    analytics: "Stats",
    banner: "Change banner",
    photo: "Change photo",
    tabs: {
      songs: "My songs",
      live: "Concerts & Links",
      profile: "Profile",
    },
    name: "Stage name",
    bio: "About you",
    bioPlaceholder: "Tell fans in a few lines who you are and what you sound like.",
    save: "Save",
    saved: "Saved",
    songs: "My songs",
    links: "On platforms",
    addLink: "Add link",
    noLinks: "Add songs from YouTube, SoundCloud, Spotify or Apple Music.",
    shows: "Concerts",
    addShow: "Add concert",
    noShows: "Fans who save your songs see your concerts in their Lineup.",
    socialTitle: "Social links",
    socialSub: "Shown on your public page under About.",
    socialBadUrl: (label: string) => `Invalid link for ${label}. Use an https:// address.`,
    date: "Date",
    city: "City",
    venue: "Venue",
    tickets: "Ticket link (optional)",
    stats: { tracks: "Songs", listens: "Listens", votes: "Votes", followers: "Followers" },
    linked: "linked to",
    remove: "Delete",
    removed: "Deleted",
    create: "Make your profile",
    createSub: "The name fans see after they vote.",
    edited: "Edited",
    profileTitle: "Public profile",
    profileSub: "Changes go live immediately on your artist page.",
    mediaTitle: "Banner and photo",
    previewTitle: "How fans see you",
    previewSub: "Open your public page to preview how your profile looks.",
    noBioYet: "No bio added yet.",
  },
};

function emptySocials(): Record<ArtistSocialKey, string> {
  return {
    instagram: "",
    tiktok: "",
    spotify: "",
    apple_music: "",
    youtube: "",
    soundcloud: "",
    website: "",
  };
}

function hydrateSocials(src?: SocialLinks): Record<ArtistSocialKey, string> {
  const out = emptySocials();
  if (!src) return out;
  for (const k of ARTIST_SOCIAL_KEYS) {
    out[k] = typeof src[k] === "string" ? src[k] : "";
  }
  return out;
}

function normalizeHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(candidate);
    if (u.protocol !== "https:" || !u.hostname.includes(".")) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function ImagePick({
  onPick,
  children,
  className,
  label,
}: {
  onPick: (f: File) => void;
  children: React.ReactNode;
  className?: string;
  label: string;
}) {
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

  const [tab, setTab] = useState<StudioTab>("songs");
  const [addingShow, setAddingShow] = useState(false);
  const [form, setForm] = useState({ name: "", bio: "" });
  const [formDirty, setFormDirty] = useState(false);
  const [socials, setSocials] = useState<Record<ArtistSocialKey, string>>(emptySocials);
  const [socialsDirty, setSocialsDirty] = useState(false);
  const [show, setShow] = useState({ date: "", city: "", venue: "", ticketUrl: "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [liveAudioEdited, setLiveAudioEdited] = useState<Record<string, boolean>>({});
  const checkedEditsRef = useRef<Set<string>>(new Set());
  const audioCache = useRef(new Map<string, { url: string; startS: number; endS: number }>());

  const a = profile.data?.artist ?? null;
  const tracks = mine.data?.tracks ?? [];
  const top5 = (shortlist.data?.items ?? []).map((x) => x.trackId);
  const seed = a ? hashString(a.id) : 7;

  // Verify whether tracks with editedAt actually have an active live audio edit (audioVersion > 0, not reverted to original).
  useEffect(() => {
    for (const x of tracks) {
      if (!x.editedAt) continue;
      const ext = x as ArtistTrackRow & {
        audioVersion?: number;
        storageKey?: string | null;
        originalStorageKey?: string | null;
      };
      if (typeof ext.audioVersion === "number") {
        const isEdited =
          ext.audioVersion > 0 &&
          (!ext.originalStorageKey || !ext.storageKey || ext.storageKey !== ext.originalStorageKey);
        setLiveAudioEdited((cur) => (cur[x.id] === isEdited ? cur : { ...cur, [x.id]: isEdited }));
        continue;
      }
      const cacheTag = `${x.id}:${x.editedAt}`;
      if (checkedEditsRef.current.has(cacheTag)) continue;
      checkedEditsRef.current.add(cacheTag);
      void enc
        .audioEdits(x.id)
        .then((res) => {
          const ver = res.audioVersion ?? 0;
          const activeLive = (res.items ?? []).find((it) => it.status === "live");
          const isEdited = ver > 0 && Boolean(activeLive && activeLive.op !== "revert");
          setLiveAudioEdited((cur) => (cur[x.id] === isEdited ? cur : { ...cur, [x.id]: isEdited }));
        })
        .catch(() => {});
    }
  }, [tracks]);

  useEffect(() => {
    if (!a) return;
    if (!formDirty) {
      setForm({ name: a.name ?? "", bio: a.bio ?? "" });
    }
    if (!socialsDirty) {
      setSocials(hydrateSocials(a.socialLinks));
    }
  }, [a, formDirty, socialsDirty]);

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

  const saveSocialLinks = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy === "socials") return;
    const cleaned: SocialLinks = {};
    for (const f of SOCIAL_FIELDS) {
      const normalized = normalizeHttpsUrl(socials[f.key]);
      if (normalized === null) {
        toast(tt.socialBadUrl(f.label), "err");
        return;
      }
      if (normalized) cleaned[f.key] = normalized;
    }
    setBusy("socials");
    try {
      await enc.updateProfile({ socialLinks: cleaned });
      setSocials(hydrateSocials(cleaned));
      setSocialsDirty(false);
      await profile.reload();
      toast(tt.saved);
    } catch (err) {
      toast((err as Error).message || t.common.error, "err");
    } finally {
      setBusy(null);
    }
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy === "edit" || form.name.trim().length < 2) return;
    setBusy("edit");
    try {
      await enc.updateProfile({ name: form.name.trim(), bio: form.bio.trim() });
      setFormDirty(false);
      await profile.reload();
      void mine.reload();
      toast(tt.saved);
    } catch (err) {
      toast((err as Error).message || t.common.error, "err");
    } finally {
      setBusy(null);
    }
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
              setFormDirty(false);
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
          <input
            className="field"
            maxLength={80}
            placeholder={tt.name}
            value={form.name}
            onChange={(e) => {
              setFormDirty(true);
              setForm({ ...form, name: e.target.value });
            }}
          />
          <button className="btn btn-primary" disabled={busy === "create" || form.name.trim().length < 2}>
            {busy === "create" ? <span className="spin" /> : tt.save}
          </button>
        </form>
      </div>
    );

  const summaryStats = a
    ? [
        { k: "tracks", value: a.stats.tracks, label: tt.stats.tracks },
        { k: "listens", value: a.stats.listens, label: tt.stats.listens },
        { k: "votes", value: a.stats.votes, label: tt.stats.votes },
        { k: "followers", value: a.stats.followers ?? a.stats.fans, label: tt.stats.followers },
      ]
    : [];

  return (
    <div className="page artist-page studio">
      <PageHead
        title={tt.title}
        actions={
          a ? (
            <Link href={`/a/${a.id}`} className="btn btn-gray btn-sm" aria-label={tt.asFan} title={tt.asFan}>
              <Eye size={16} strokeWidth={2.2} />
              <span className="btn-label">{tt.asFan}</span>
            </Link>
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
            {a && (
              <button
                type="button"
                className="btn btn-gray"
                onClick={() => void copyPublicLink()}
                aria-label={t.artist.copyLink}
                title={t.artist.copyLink}
              >
                <Copy size={15} strokeWidth={2.2} />
                {t.artist.copyLink}
              </button>
            )}
            <Link href="/artist/analytics" className="btn btn-gray">
              <BarChart3 size={16} strokeWidth={2.2} />
              {tt.analytics}
            </Link>
            <Link href="/upload" className="btn btn-primary">
              <Upload size={16} strokeWidth={2.4} />
              {t.artist.upload}
            </Link>
          </div>
        </div>
      </header>

      {a && (
        <div className="studio-stats">
          {summaryStats.map((s) => (
            <div key={s.k} className="card stat">
              <b className="num">{nf(s.value, lang)}</b>
              <span>{s.label}</span>
            </div>
          ))}
        </div>
      )}

      <div className="studio-tabs">
        <Segmented
          value={tab}
          onChange={setTab}
          label={tt.title}
          options={[
            { value: "songs", label: tt.tabs.songs },
            { value: "live", label: tt.tabs.live },
            { value: "profile", label: tt.tabs.profile },
          ]}
        />
      </div>

      {/* Subtab 1: My songs */}
      {tab === "songs" && (
        <section>
          <div className="sec-row">
            <h2 className="title-2">{tt.songs}</h2>
            <Link href="/upload" className="btn btn-primary btn-sm">
              <Upload size={15} strokeWidth={2.4} />
              {t.artist.upload}
            </Link>
          </div>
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
                        {[x.genre ? L.genre(x.genre, lang) : null, liveAudioEdited[x.id] ? tt.edited : null].filter(Boolean).join(" · ")}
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
        </section>
      )}

      {/* Subtab 2: Concerts & Links */}
      {tab === "live" && (
        <div className="ap-grid">
          <section>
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
            <div className="card" style={{ padding: 20 }}>
              <h2 className="title-2">{tt.socialTitle}</h2>
              <p className="subhead" style={{ marginTop: 4, marginBottom: 16 }}>
                {tt.socialSub}
              </p>
              <form className="form" onSubmit={(e) => void saveSocialLinks(e)}>
                <div className="social-editor-grid">
                  {SOCIAL_FIELDS.map((f) => (
                    <label key={f.key} className="lbl-field">
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        {EMBED_PLATFORMS.has(f.key) ? (
                          <PlatformGlyph p={f.key as Platform} size={14} />
                        ) : f.key === "website" ? (
                          <Globe size={14} strokeWidth={2.2} />
                        ) : (
                          <ExternalLink size={14} strokeWidth={2.2} />
                        )}
                        {f.label}
                      </span>
                      <input
                        className="field"
                        type="text"
                        inputMode="url"
                        autoCapitalize="none"
                        autoCorrect="off"
                        spellCheck={false}
                        maxLength={300}
                        placeholder={f.placeholder}
                        value={socials[f.key]}
                        onChange={(e) => {
                          setSocialsDirty(true);
                          setSocials((cur) => ({ ...cur, [f.key]: e.target.value }));
                        }}
                      />
                    </label>
                  ))}
                </div>
                <button className="btn btn-primary" disabled={busy === "socials" || !a}>
                  {busy === "socials" ? <span className="spin" /> : tt.save}
                </button>
              </form>
            </div>
          </aside>
        </div>
      )}

      {/* Subtab 3: Profile inline editor */}
      {tab === "profile" && a && (
        <div className="profile-edit-grid">
          <form className="card form" style={{ padding: 22 }} onSubmit={(e) => void saveProfile(e)}>
            <div>
              <h2 className="title-2">{tt.profileTitle}</h2>
              <p className="subhead" style={{ marginTop: 4 }}>
                {tt.profileSub}
              </p>
            </div>

            <div className="lbl-field">
              <span>{tt.mediaTitle}</span>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                <ImagePick
                  className={`btn btn-gray btn-sm${busy === "avatar" ? " busy" : ""}`}
                  onPick={(f) => void upload("avatar", f)}
                  label={tt.photo}
                >
                  <Camera size={15} strokeWidth={2.2} />
                  {tt.photo}
                </ImagePick>
                <ImagePick
                  className={`btn btn-gray btn-sm${busy === "banner" ? " busy" : ""}`}
                  onPick={(f) => void upload("banner", f)}
                  label={tt.banner}
                >
                  <ImagePlus size={15} strokeWidth={2.2} />
                  {tt.banner}
                </ImagePick>
              </div>
            </div>

            <label className="lbl-field">
              <span>{tt.name}</span>
              <input
                className="field"
                maxLength={80}
                value={form.name}
                onChange={(e) => {
                  setFormDirty(true);
                  setForm((cur) => ({ ...cur, name: e.target.value }));
                }}
              />
            </label>

            <label className="lbl-field">
              <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>{tt.bio}</span>
                <small className="num" style={{ color: "var(--label-3)", fontWeight: 500 }}>
                  {`${form.bio.length}/500`}
                </small>
              </span>
              <textarea
                className="field"
                maxLength={500}
                rows={4}
                placeholder={tt.bioPlaceholder}
                value={form.bio}
                onChange={(e) => {
                  setFormDirty(true);
                  setForm((cur) => ({ ...cur, bio: e.target.value }));
                }}
              />
            </label>

            <button className="btn btn-primary" disabled={busy === "edit" || form.name.trim().length < 2}>
              {busy === "edit" ? <span className="spin" /> : tt.save}
            </button>
          </form>

          <aside className="card profile-preview-card">
            <h2 className="title-3">{tt.previewTitle}</h2>
            <p className="subhead" style={{ marginTop: 4 }}>
              {tt.previewSub}
            </p>
            <div className="profile-preview-head">
              <Cover seed={seed + 3} src={a.avatarUrl} size={64} radius={999} />
              <div style={{ minWidth: 0 }}>
                <div className="title-3 ellipsis">{form.name.trim() || a.name}</div>
                <p className="subhead" style={{ marginTop: 2 }}>
                  {form.bio.trim() || tt.noBioYet}
                </p>
              </div>
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: "auto" }}>
              <Link href={`/a/${a.id}`} className="btn btn-primary btn-sm">
                <Eye size={15} strokeWidth={2.2} />
                {tt.asFan}
              </Link>
              <button type="button" className="btn btn-gray btn-sm" onClick={() => void copyPublicLink()}>
                <Copy size={15} strokeWidth={2.2} />
                {t.artist.copyLink}
              </button>
            </div>
          </aside>
        </div>
      )}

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
            <input
              className="field"
              type="date"
              required
              min={new Date().toISOString().slice(0, 10)}
              value={show.date}
              onChange={(e) => setShow({ ...show, date: e.target.value })}
            />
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
            <input
              className="field"
              type="url"
              placeholder="https://"
              maxLength={500}
              value={show.ticketUrl}
              onChange={(e) => setShow({ ...show, ticketUrl: e.target.value })}
            />
          </label>
          <button className="btn btn-primary" disabled={busy === "show" || !show.date || show.city.trim().length < 2 || show.venue.trim().length < 2}>
            {busy === "show" ? <span className="spin" /> : tt.save}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
