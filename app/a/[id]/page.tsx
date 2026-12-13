"use client";
// Public artist page (fans): banner, photo, songs (whole), platform releases, concerts, bio.
import { AlertCircle, Copy, ExternalLink, Globe, ListPlus, MoreHorizontal, Play, Shuffle, UserX } from "lucide-react";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { Cover } from "@/components/Cover";
import { FollowButton } from "@/components/FollowButton";
import { PlatformGlyph } from "@/components/Platform";
import { BackBar } from "@/components/Shell";
import { ShowRow } from "@/components/Shows";
import { SongRow } from "@/components/SongRow";
import { Empty, Menu, toast } from "@/components/ui";
import { enc, FOLLOW_EVENT, LIB_EVENT, PLATFORM_NAME, type Platform } from "@/lib/encore";
import { count } from "@/lib/labels";
import { addToQueue, openEmbed, playList } from "@/lib/music";
import { useAppState, useCopy } from "@/lib/store";
import { useApi } from "@/lib/useApi";
import { hashString } from "@/lib/util";
import { ARTIST_SOCIAL_KEYS, type ArtistSocialKey } from "@/shared/taxonomy";

const SOCIAL_LABEL: Record<ArtistSocialKey, string> = {
  instagram: "Instagram",
  tiktok: "TikTok",
  spotify: "Spotify",
  apple_music: "Apple Music",
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  website: "Website",
};

const EMBED_PLATFORMS = new Set<string>(["youtube", "soundcloud", "spotify", "apple_music"]);

function isSafeHttpsUrl(raw: string | undefined): raw is string {
  if (!raw) return false;
  try {
    const u = new URL(raw);
    return u.protocol === "https:";
  } catch {
    return false;
  }
}

function formatFollowers(n: number, lang: "ro" | "en"): string {
  if (lang === "en") return `${new Intl.NumberFormat("en-US").format(n)} ${n === 1 ? "follower" : "followers"}`;
  if (n === 1) return "1 urmăritor";
  const de = n >= 20 && (n % 100 === 0 || n % 100 >= 20) ? "de " : "";
  return `${new Intl.NumberFormat("ro-RO").format(n)} ${de}urmăritori`;
}

const T = {
  ro: {
    back: "Înapoi",
    play: "Redă",
    shuffle: "Amestecă",
    songs: "Piese",
    on: "Pe platforme",
    shows: "Concerte",
    about: "Despre",
    noShows: "Niciun concert anunțat",
    likes: (n: number) => count(n, "votes", "ro"),
    missing: "Artistul nu există.",
    noSongs: "Nicio piesă publică încă.",
    addAllQueue: "Adaugă toate în coadă",
    addedAll: (n: number) => (n === 1 ? "1 piesă adăugată în coadă" : `${n} piese adăugate în coadă`),
    copyLink: "Copiază link",
  },
  en: {
    back: "Back",
    play: "Play",
    shuffle: "Shuffle",
    songs: "Songs",
    on: "On platforms",
    shows: "Concerts",
    about: "About",
    noShows: "No concerts announced",
    likes: (n: number) => count(n, "votes", "en"),
    missing: "This artist does not exist.",
    noSongs: "No public songs yet.",
    addAllQueue: "Add all to queue",
    addedAll: (n: number) => (n === 1 ? "1 song added to queue" : `${n} songs added to queue`),
    copyLink: "Copy link",
  },
};

export default function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const { lang } = useAppState();
  const copy = useCopy();
  const t = T[lang];
  const a = useApi(`artist:${id}`, () => enc.artist(id));
  useEffect(() => {
    const on = () => void a.reload();
    window.addEventListener(LIB_EVENT, on);
    window.addEventListener(FOLLOW_EVENT, on);
    return () => {
      window.removeEventListener(LIB_EVENT, on);
      window.removeEventListener(FOLLOW_EVENT, on);
    };
  }, [a.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  if (a.error) {
    const notFound = a.error.status === 404;
    return (
      <div className="page">
        <BackBar href="/library" label={t.back} back />
        <Empty icon={notFound ? <UserX /> : <AlertCircle />} title={notFound ? t.missing : copy.common.error} sub={notFound ? undefined : a.error.message}>
          {!notFound && (
            <button type="button" className="btn btn-gray" onClick={() => void a.reload()}>
              {copy.common.retry}
            </button>
          )}
        </Empty>
      </div>
    );
  }

  const d = a.data;
  const saved = new Set(d?.saved ?? []);
  const seed = hashString(id);
  const all = [...(d?.tracks ?? []), ...(d?.links ?? [])];
  const showSongsSection = !d || d.tracks.length > 0 || d.links.length === 0;
  const socialEntries = ARTIST_SOCIAL_KEYS.flatMap((key) => {
    const url = d?.artist.socialLinks?.[key];
    return isSafeHttpsUrl(url) ? [{ key, label: SOCIAL_LABEL[key], url }] : [];
  });
  const followers = d?.artist.followerCount ?? 0;

  return (
    <div className="page artist-page">
      <BackBar href="/library" label={t.back} back />
      <header className="ap-hero">
        <div className="ap-banner">
          {d?.artist.bannerUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={d.artist.bannerUrl} alt="" />
          ) : (
            <Cover seed={seed} radius={0} style={{ width: "100%", height: "100%" }} />
          )}
          <div className="ap-shade" />
        </div>
        <div className="ap-id">
          <Cover seed={seed + 3} src={d?.artist.avatarUrl} size={112} radius={999} className="ap-avatar" />
          <div style={{ minWidth: 0 }}>
            <h1 className="ap-name ellipsis">{d?.artist.name ?? " "}</h1>
            {d && (
              <p className="subhead">
                {`${t.likes(d.artist.votes)} · ${formatFollowers(followers, lang)}`}
              </p>
            )}
          </div>
          {d && (
            <div className="ap-actions">
              {all.length > 0 && (
                <>
                  <button type="button" className="btn btn-primary" onClick={() => playList(all, 0)}>
                    <Play size={16} fill="currentColor" strokeWidth={0} />
                    {t.play}
                  </button>
                  <button
                    type="button"
                    className="icon-btn glass glass-thick"
                    style={{ width: 44, height: 44 }}
                    onClick={() => playList(all, 0, true)}
                    aria-label={t.shuffle}
                  >
                    <Shuffle size={18} strokeWidth={2.4} />
                  </button>
                </>
              )}
              <FollowButton
                artistId={d.artist.id}
                initialFollowing={Boolean(d.isFollowing)}
                initialCount={followers}
              />
              <Menu
                trigger={(open, isOpen) => (
                  <button
                    type="button"
                    className="icon-btn glass glass-thick"
                    style={{ width: 44, height: 44 }}
                    onClick={open}
                    aria-expanded={isOpen}
                    aria-label={copy.common.more}
                  >
                    <MoreHorizontal size={18} strokeWidth={2.4} />
                  </button>
                )}
              >
                {(close) => (
                  <>
                    {all.length > 0 && (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          close();
                          for (const item of all) addToQueue(item);
                          if (all.length > 1) toast(t.addedAll(all.length));
                        }}
                      >
                        <ListPlus size={16} strokeWidth={2.2} />
                        {t.addAllQueue}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={async () => {
                        close();
                        try {
                          await navigator.clipboard.writeText(`${window.location.origin}/a/${id}`);
                          toast(copy.common.copied);
                        } catch {
                          toast(copy.common.error, "err");
                        }
                      }}
                    >
                      <Copy size={16} strokeWidth={2.2} />
                      {t.copyLink}
                    </button>
                  </>
                )}
              </Menu>
            </div>
          )}
        </div>
      </header>

      <div className="ap-grid">
        <section>
          {showSongsSection && (
            <>
              <h2 className="title-2 sec-title">{t.songs}</h2>
              {d && d.tracks.length === 0 && d.links.length === 0 ? (
                <p className="subhead">{t.noSongs}</p>
              ) : (
                <div className="song-list">
                  {d?.tracks.map((s, i) => (
                    <SongRow key={s.id} list={all} i={i} index={i + 1} saved={saved.has(s.id)} showArtist={false} />
                  ))}
                  {!d && [0, 1, 2].map((i) => <div key={i} className="song-row skel" />)}
                </div>
              )}
            </>
          )}

          {d && d.links.length > 0 && (
            <>
              <h2 className="title-2 sec-title" style={showSongsSection ? { marginTop: 30 } : undefined}>
                {t.on}
              </h2>
              <div className="release-grid">
                {d.links.map((l) => (
                  <button key={l.id} type="button" className="release" onClick={() => openEmbed({ ...l, artistName: d.artist.name })}>
                    <Cover seed={hashString(l.id)} src={l.artworkUrl} radius={10} style={{ width: "100%", aspectRatio: "1" }} />
                    <span className="release-pf">
                      <PlatformGlyph p={l.platform} size={20} />
                    </span>
                    <span className="release-title ellipsis">{l.title}</span>
                    <span className="release-sub">{PLATFORM_NAME[l.platform]}</span>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>

        <aside>
          <h2 className="title-2 sec-title">{t.shows}</h2>
          {d && d.shows.length === 0 ? (
            <p className="subhead">{t.noShows}</p>
          ) : (
            <div className="show-list">
              {d?.shows.map((s) => (
                <ShowRow key={s.id} s={s} />
              ))}
            </div>
          )}
          {(d?.artist.bio || socialEntries.length > 0) && (
            <>
              <h2 className="title-2 sec-title" style={{ marginTop: 30 }}>
                {t.about}
              </h2>
              {d?.artist.bio ? <p className="body ap-bio">{d.artist.bio}</p> : null}
              {socialEntries.length > 0 && (
                <div className="social-links-row" style={d?.artist.bio ? { marginTop: 14 } : undefined}>
                  {socialEntries.map((s) => (
                    <a
                      key={s.key}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="social-pill"
                    >
                      {EMBED_PLATFORMS.has(s.key) ? (
                        <PlatformGlyph p={s.key as Platform} size={15} />
                      ) : s.key === "website" ? (
                        <Globe size={14} strokeWidth={2.2} />
                      ) : (
                        <ExternalLink size={14} strokeWidth={2.2} />
                      )}
                      <span>{s.label}</span>
                    </a>
                  ))}
                </div>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
