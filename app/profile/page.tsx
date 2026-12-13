"use client";
// Fan Profile ("Profil" — Art. 9.5 anonymous identity): tinted avatar, editable display handle &
// accent color, 4 personal stats, 6 festival badges, followed artists rail, recent full-song plays,
// favorite genres synced with server, and integrated Festival Ticket Pass card.
import {
  AlertCircle,
  Award,
  Check,
  ChevronRight,
  Clock,
  Compass,
  Crown,
  Heart,
  ListMusic,
  Pencil,
  Radio,
  Search,
  Sparkles,
  Ticket,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Cover } from "@/components/Cover";
import { GenrePicker } from "@/components/GenrePicker";
import { PageHead } from "@/components/Shell";
import { SongRow } from "@/components/SongRow";
import { Empty, nf, Sheet, toast } from "@/components/ui";
import { enc, FOLLOW_EVENT, LIB_EVENT, type FanProfileResponse } from "@/lib/encore";
import type { Playable } from "@/lib/music";
import { actions, useAppState, useCopy } from "@/lib/store";
import { hashString } from "@/lib/util";
import { FAN_AVATAR_COLORS, FAN_BADGE_IDS, type FanAvatarColor, type FanBadgeId } from "@/shared/taxonomy";

const BADGE_ALIASES: Record<FanBadgeId, readonly string[]> = {
  first_wave: ["first_wave"],
  formed_taste: ["formed_taste", "taste_formed"],
  live_stage: ["live_stage"],
  discoverer: ["discoverer", "early_scout"],
  curator: ["curator"],
  supporter: ["supporter"],
};

const AVATAR_STYLES: Record<FanAvatarColor, { bg: string; fg: string; swatch: string; ro: string; en: string }> = {
  pink: {
    bg: "linear-gradient(145deg, #ff4fcb, #9b1d7e)",
    fg: "#ffffff",
    swatch: "#ff4fcb",
    ro: "Roz",
    en: "Pink",
  },
  green: {
    bg: "linear-gradient(145deg, #74f94d, #15803d)",
    fg: "#052009",
    swatch: "#74f94d",
    ro: "Verde",
    en: "Green",
  },
  gold: {
    bg: "linear-gradient(145deg, #ffc94d, #c27803)",
    fg: "#1f1302",
    swatch: "#ffc94d",
    ro: "Auriu",
    en: "Gold",
  },
  cyan: {
    bg: "linear-gradient(145deg, #4dc3ff, #1d4ed8)",
    fg: "#041629",
    swatch: "#4dc3ff",
    ro: "Cyan",
    en: "Cyan",
  },
  violet: {
    bg: "linear-gradient(145deg, #b06bff, #5b21b6)",
    fg: "#ffffff",
    swatch: "#b06bff",
    ro: "Violet",
    en: "Violet",
  },
  white: {
    bg: "linear-gradient(145deg, #f5f5f7, #9ca3af)",
    fg: "#09090b",
    swatch: "#f5f5f7",
    ro: "Alb",
    en: "White",
  },
};

const BADGE_META: Record<
  FanBadgeId,
  { ro: string; en: string; hintRo: string; hintEn: string; tone: string }
> = {
  first_wave: {
    ro: "Primul val",
    en: "First wave",
    hintRo: "5+ piese descoperite",
    hintEn: "Discover 5+ songs",
    tone: "#ff4fcb",
  },
  formed_taste: {
    ro: "Gust format",
    en: "Formed taste",
    hintRo: "3+ piese salvate",
    hintEn: "Save 3+ songs",
    tone: "#74f94d",
  },
  live_stage: {
    ro: "Scena live",
    en: "Live stage",
    hintRo: "Bilet + vot scenă",
    hintEn: "Pass + stage vote",
    tone: "#4dc3ff",
  },
  discoverer: {
    ro: "Descoperitor",
    en: "Discoverer",
    hintRo: "Câștigător în Ascultă",
    hintEn: "Spot stage winner",
    tone: "#ffc94d",
  },
  curator: {
    ro: "Curator",
    en: "Curator",
    hintRo: "Creează un playlist",
    hintEn: "Create a playlist",
    tone: "#b06bff",
  },
  supporter: {
    ro: "Susținător",
    en: "Supporter",
    hintRo: "3+ artiști urmăriți",
    hintEn: "Follow 3+ artists",
    tone: "#ff7a4d",
  },
};

function badgeIcon(id: FanBadgeId) {
  switch (id) {
    case "first_wave":
      return <Compass size={16} strokeWidth={2.3} />;
    case "formed_taste":
      return <Heart size={16} strokeWidth={2.3} />;
    case "live_stage":
      return <Radio size={16} strokeWidth={2.3} />;
    case "discoverer":
      return <Crown size={16} strokeWidth={2.3} />;
    case "curator":
      return <ListMusic size={16} strokeWidth={2.3} />;
    case "supporter":
      return <Users size={16} strokeWidth={2.3} />;
  }
}

function initialsOf(displayName: string | null, shortId: string): string {
  const clean = displayName?.trim();
  if (clean && clean.length > 0) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
    return clean.slice(0, 2).toUpperCase();
  }
  return shortId.slice(0, 2).toUpperCase() || "FN";
}

function normalizeRecentPlays(raw: Playable[] | undefined): Playable[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 12);
}

const T = {
  ro: {
    title: "Profil",
    edit: "Editează",
    editTitle: "Editează profilul",
    nameLabel: "Nume afișat",
    namePlaceholder: "Ex: Vlad, Meloman, Fan #A1B2",
    nameHint: "Anonim · 2–24 caractere (sau lasă gol pentru ID automat).",
    nameErr: "Folosește între 2 și 24 de caractere.",
    colorLabel: "Culoare avatar",
    save: "Salvează",
    saved: "Profil actualizat",
    statsTitle: "Statistici personale",
    discovered: "Piese descoperite",
    votes: "Voturi date",
    favorites: "Favorite salvate",
    breaksWon: "Pauze ghicite",
    badgesTitle: "Insigne de festival",
    followingTitle: "Artiști urmăriți",
    followingEmpty: "Nu urmărești niciun artist încă.",
    followingEmptySub: "Apasă Urmărește pe pagina oricărui artist.",
    findArtists: "Caută artiști",
    recentTitle: "Ascultate recent",
    recentEmpty: "Piesele întregi ascultate din Bibliotecă, Caută sau paginile artiștilor apar aici.",
    genresTitle: "Genuri preferate",
    genresHint: "Apar mai des în Ascultă · maxim 3",
    passCardTitle: "Biletul tău",
    passVerifiedSub: "Bilet verificat · Poți vota live pe scenă.",
    passUnverifiedSub: "Scanează QR-ul sau introdu codul de bilet pentru votul live pe scenă.",
    passOpen: "Deschide biletul",
    songs: (n: number) => (n === 1 ? "1 piesă" : `${n} piese`),
    anonNote: "Identitate anonimă de festival · fără email, fără telefon.",
  },
  en: {
    title: "Profile",
    edit: "Edit",
    editTitle: "Edit profile",
    nameLabel: "Display name",
    namePlaceholder: "e.g. Alex, NightOwl, Fan #A1B2",
    nameHint: "Anonymous · 2–24 characters (or leave empty for auto ID).",
    nameErr: "Use between 2 and 24 characters.",
    colorLabel: "Avatar color",
    save: "Save",
    saved: "Profile updated",
    statsTitle: "Personal stats",
    discovered: "Songs discovered",
    votes: "Votes cast",
    favorites: "Favorites saved",
    breaksWon: "Breaks predicted",
    badgesTitle: "Festival badges",
    followingTitle: "Followed artists",
    followingEmpty: "Not following any artists yet.",
    followingEmptySub: "Tap Follow on any artist page.",
    findArtists: "Search artists",
    recentTitle: "Recently played",
    recentEmpty: "Full songs played from Library, Search, or artist pages show up here.",
    genresTitle: "Favorite genres",
    genresHint: "Show up more in Listen · up to 3",
    passCardTitle: "Your pass",
    passVerifiedSub: "Verified pass · You can vote live on stage.",
    passUnverifiedSub: "Scan a QR or enter your ticket code to vote live on stage.",
    passOpen: "Open pass",
    songs: (n: number) => (n === 1 ? "1 song" : `${n} songs`),
    anonNote: "Anonymous festival identity · no email, no phone.",
  },
};

export default function ProfilePage() {
  const s = useAppState();
  const { lang } = s;
  const copy = useCopy();
  const t = T[lang];

  const [data, setData] = useState<FanProfileResponse | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Edit profile sheet state
  const [editOpen, setEditOpen] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [draftColor, setDraftColor] = useState<FanAvatarColor>("pink");
  const [saving, setSaving] = useState(false);

  // Track last server-known favoriteGenres so GenrePicker changes sync cleanly without loops
  const syncedGenresRef = useRef<string | null>(null);
  const hydratedRef = useRef(false);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const [prof, lib] = await Promise.all([
          enc.fanProfile(),
          enc.library().catch(() => ({ playlists: [] })),
        ]);
        setData(prof);
        const fav = lib.playlists.find((pl) => pl.isFavorites);
        setSavedIds(new Set((fav?.items ?? []).map((it) => it.id)));

        const serverGenres = prof.profile.favoriteGenres ?? [];
        syncedGenresRef.current = serverGenres.join(",");
        if (!hydratedRef.current) {
          hydratedRef.current = true;
          if (serverGenres.length > 0 && s.fan.taste.length === 0) {
            for (const g of serverGenres.slice(0, 3)) {
              actions.toggleTaste(g);
            }
          }
        }
        setError(null);
      } catch (e) {
        if (!silent) setError((e as Error).message || copy.common.error);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [copy.common.error, s.fan.taste.length],
  );

  useEffect(() => {
    void load(false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep synced on library & follow mutations
  useEffect(() => {
    const onSync = () => void load(true);
    window.addEventListener(LIB_EVENT, onSync);
    window.addEventListener(FOLLOW_EVENT, onSync);
    return () => {
      window.removeEventListener(LIB_EVENT, onSync);
      window.removeEventListener(FOLLOW_EVENT, onSync);
    };
  }, [load]);

  // Sync GenrePicker changes back to server via enc.updateFanProfile
  const tasteKey = s.fan.taste.join(",");
  useEffect(() => {
    if (!hydratedRef.current || !data) return;
    if (syncedGenresRef.current === tasteKey) return;
    syncedGenresRef.current = tasteKey;
    void enc
      .updateFanProfile({ favoriteGenres: s.fan.taste })
      .then((updated) => {
        if (updated?.profile) {
          setData((cur) => (cur ? { ...cur, profile: updated.profile } : cur));
        }
      })
      .catch(() => {});
  }, [tasteKey, data]);

  const openEdit = () => {
    if (!data) return;
    setDraftName(data.profile.displayName ?? "");
    setDraftColor(data.profile.avatarColor ?? "pink");
    setEditOpen(true);
  };

  const trimmedName = draftName.trim();
  const nameValid = trimmedName.length === 0 || (trimmedName.length >= 2 && trimmedName.length <= 24);

  const saveProfile = async () => {
    if (!nameValid || saving) return;
    setSaving(true);
    try {
      await enc.updateFanProfile({
        displayName: trimmedName.length > 0 ? trimmedName : null,
        avatarColor: draftColor,
      });
      setEditOpen(false);
      toast(t.saved);
      await load(true);
    } catch (e) {
      toast((e as Error).message || copy.common.error, "err");
    } finally {
      setSaving(false);
    }
  };

  const badgeUnlocked = useMemo(() => {
    const raw = new Set<string>();
    for (const b of data?.badges ?? []) {
      if (b.unlocked) raw.add(b.id);
    }
    const resolved = new Set<FanBadgeId>();
    for (const id of FAN_BADGE_IDS) {
      if (BADGE_ALIASES[id].some((alias) => raw.has(alias))) resolved.add(id);
    }
    return resolved;
  }, [data?.badges]);

  const followingList = useMemo(() => (Array.isArray(data?.following) ? data.following : []), [data?.following]);

  const recentPlays = useMemo(() => normalizeRecentPlays(data?.recentPlays), [data?.recentPlays]);

  const avatarColor: FanAvatarColor = data?.profile.avatarColor ?? "pink";
  const avatarStyle = AVATAR_STYLES[avatarColor] ?? AVATAR_STYLES.pink;
  const displayName = data ? data.profile.displayName?.trim() || `Fan #${data.shortId}` : "";
  const isTicket = data?.kind === "ticket";

  return (
    <div className="page">
      <PageHead title={t.title} />

      {loading && !data ? (
        <div style={{ display: "grid", gap: 16 }}>
          <div className="card skel" style={{ height: 124 }} />
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            {[0, 1, 2, 3].map((n) => (
              <div key={n} className="card skel" style={{ height: 88 }} />
            ))}
          </div>
          <div className="card skel" style={{ height: 112 }} />
        </div>
      ) : error && !data ? (
        <Empty icon={<AlertCircle />} title={copy.common.error} sub={error}>
          <button type="button" className="btn btn-primary" onClick={() => void load(false)}>
            {copy.common.retry}
          </button>
        </Empty>
      ) : data ? (
        <div style={{ display: "grid", gap: 28 }}>
          {/* 1. Identity Header Card */}
          <section
            className="card"
            style={{
              padding: 20,
              display: "flex",
              alignItems: "center",
              gap: 18,
              flexWrap: "wrap",
              background: `radial-gradient(80% 100% at 0% 0%, ${avatarStyle.swatch}22, transparent 65%), rgba(255, 255, 255, 0.04)`,
            }}
          >
            <div
              aria-hidden
              style={{
                width: 76,
                height: 76,
                borderRadius: "50%",
                flex: "none",
                display: "grid",
                placeItems: "center",
                background: avatarStyle.bg,
                color: avatarStyle.fg,
                fontFamily: "var(--font-display)",
                fontSize: 26,
                fontWeight: 800,
                letterSpacing: "-0.03em",
                boxShadow: "0 12px 30px -10px rgba(0,0,0,0.6), inset 0 0 0 1px rgba(255,255,255,0.22)",
              }}
            >
              {initialsOf(data.profile.displayName, data.shortId)}
            </div>

            <div style={{ flex: "1 1 200px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h2 className="title-1 ellipsis" style={{ maxWidth: "100%" }}>
                  {displayName}
                </h2>
                <button type="button" className="btn btn-gray btn-sm" onClick={openEdit}>
                  <Pencil size={13} strokeWidth={2.4} />
                  <span>{t.edit}</span>
                </button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                <span className="chip num" style={{ height: 22, fontSize: 12 }}>
                  #{data.shortId}
                </span>
                <span className="footnote">{t.anonNote}</span>
              </div>
            </div>

            <div style={{ flex: "none" }}>
              {isTicket ? (
                <Link href="/pass" className="chip chip-green" style={{ height: 34, padding: "0 12px", fontSize: 13 }}>
                  <Check size={14} strokeWidth={2.8} />
                  <span>{copy.fan.ticketOk}</span>
                </Link>
              ) : (
                <Link href="/pass" className="btn btn-primary btn-sm">
                  <Ticket size={15} strokeWidth={2.4} />
                  <span>{copy.fan.addTicket}</span>
                </Link>
              )}
            </div>
          </section>

          {/* 2. Personal Stats (4 tiles) */}
          <section>
            <h2 className="title-2 sec-title">{t.statsTitle}</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.discovered}</span>
                  <Compass size={16} />
                </div>
                <b className="num">{nf(data.stats.discovered, lang)}</b>
              </div>
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.votes}</span>
                  <Sparkles size={16} />
                </div>
                <b className="num">{nf(data.stats.votes, lang)}</b>
              </div>
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.favorites}</span>
                  <Heart size={16} />
                </div>
                <b className="num">{nf(data.stats.favorites, lang)}</b>
              </div>
              <div className="card kpi-card">
                <div className="kpi-head">
                  <span>{t.breaksWon}</span>
                  <Crown size={16} />
                </div>
                <b className="num">{nf(data.stats.breakWinsPredicted, lang)}</b>
              </div>
            </div>
          </section>

          {/* 3. Festival Badges (6 pills) */}
          <section>
            <div className="section-head" style={{ marginBottom: 12 }}>
              <h2 className="title-2">{t.badgesTitle}</h2>
              <span className="subhead num">
                {`${FAN_BADGE_IDS.filter((id) => badgeUnlocked.has(id)).length} / ${FAN_BADGE_IDS.length}`}
              </span>
            </div>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(186px, 1fr))",
                gap: 10,
              }}
            >
              {FAN_BADGE_IDS.map((id) => {
                const meta = BADGE_META[id];
                const earned = badgeUnlocked.has(id);
                return (
                  <div
                    key={id}
                    className="card"
                    style={{
                      padding: "12px 14px",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      opacity: earned ? 1 : 0.56,
                      background: earned
                        ? `radial-gradient(120% 100% at 0% 0%, ${meta.tone}22, transparent 70%), rgba(255,255,255,0.05)`
                        : "rgba(255,255,255,0.025)",
                      boxShadow: earned
                        ? `inset 0 0 0 1px ${meta.tone}66, 0 8px 24px -14px ${meta.tone}88`
                        : "inset 0 0 0 0.5px var(--edge)",
                    }}
                  >
                    <span
                      style={{
                        width: 34,
                        height: 34,
                        borderRadius: "50%",
                        flex: "none",
                        display: "grid",
                        placeItems: "center",
                        color: earned ? meta.tone : "var(--label-3)",
                        background: earned ? `${meta.tone}20` : "rgba(255,255,255,0.06)",
                      }}
                    >
                      {badgeIcon(id)}
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="headline ellipsis" style={{ fontSize: 14, display: "flex", alignItems: "center", gap: 5 }}>
                        <span className="ellipsis">{lang === "ro" ? meta.ro : meta.en}</span>
                        {earned && <Check size={13} strokeWidth={3} color={meta.tone} style={{ flex: "none" }} />}
                      </div>
                      <div className="footnote ellipsis" style={{ marginTop: 2 }}>
                        {lang === "ro" ? meta.hintRo : meta.hintEn}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* 4. Followed Artists horizontal rail */}
          <section>
            <div className="section-head" style={{ marginBottom: 12 }}>
              <h2 className="title-2">{t.followingTitle}</h2>
              {followingList.length > 0 && (
                <Link href="/search" className="subhead link">
                  {t.findArtists}
                </Link>
              )}
            </div>
            {followingList.length === 0 ? (
              <Empty icon={<Users strokeWidth={2.2} />} title={t.followingEmpty} sub={t.followingEmptySub}>
                <Link href="/search" className="btn btn-gray">
                  <Search size={15} strokeWidth={2.4} />
                  <span>{t.findArtists}</span>
                </Link>
              </Empty>
            ) : (
              <div
                style={{
                  display: "flex",
                  gap: 12,
                  overflowX: "auto",
                  paddingBottom: 6,
                }}
              >
                {followingList.map((a) => {
                  const nextCity = a.nextShow?.city ?? null;
                  return (
                    <Link
                      key={a.id}
                      href={`/a/${a.id}`}
                      className="card"
                      style={{
                        flex: "0 0 144px",
                        padding: 14,
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "center",
                        textAlign: "center",
                        gap: 8,
                      }}
                    >
                      <Cover seed={hashString(a.id)} src={a.avatarUrl} size={68} radius={999} />
                      <div style={{ width: "100%", minWidth: 0 }}>
                        <div className="headline ellipsis" style={{ fontSize: 14 }}>
                          {a.name}
                        </div>
                        <div className="footnote ellipsis" style={{ marginTop: 2 }}>
                          {t.songs(a.songCount)}
                        </div>
                        {nextCity && (
                          <span className="chip" style={{ marginTop: 6, height: 20, maxWidth: "100%" }}>
                            <span className="ellipsis">{nextCity}</span>
                          </span>
                        )}
                      </div>
                    </Link>
                  );
                })}
              </div>
            )}
          </section>

          {/* 5. Recently Played (full songs only, up to 12) */}
          <section>
            <h2 className="title-2 sec-title">{t.recentTitle}</h2>
            {recentPlays.length === 0 ? (
              <div className="card" style={{ padding: 18, display: "flex", alignItems: "center", gap: 12 }}>
                <Clock size={18} color="var(--label-3)" style={{ flex: "none" }} />
                <p className="subhead">{t.recentEmpty}</p>
              </div>
            ) : (
              <div className="song-list">
                {recentPlays.map((it, i) => (
                  <SongRow key={`${it.kind}:${it.id}:${i}`} list={recentPlays} i={i} saved={savedIds.has(it.id)} />
                ))}
              </div>
            )}
          </section>

          {/* 6 & 7. Favorite Genres + Integrated Ticket Pass card */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14 }}>
            <section className="card" style={{ padding: 18 }}>
              <div style={{ marginBottom: 12 }}>
                <h2 className="title-3">{t.genresTitle}</h2>
                <p className="footnote" style={{ marginTop: 2 }}>
                  {t.genresHint}
                </p>
              </div>
              <GenrePicker />
            </section>

            <Link
              href="/pass"
              className="card"
              style={{
                padding: 18,
                display: "flex",
                alignItems: "center",
                gap: 14,
                background: isTicket
                  ? "radial-gradient(100% 100% at 100% 0%, rgba(116, 249, 77, 0.16), transparent 65%), rgba(255,255,255,0.045)"
                  : "radial-gradient(100% 100% at 100% 0%, rgba(255, 79, 203, 0.14), transparent 65%), rgba(255,255,255,0.045)",
              }}
            >
              <span
                style={{
                  width: 48,
                  height: 48,
                  borderRadius: 14,
                  flex: "none",
                  display: "grid",
                  placeItems: "center",
                  background: isTicket ? "var(--green-soft)" : "var(--pink-soft)",
                  color: isTicket ? "var(--green)" : "var(--pink)",
                }}
              >
                {isTicket ? <Award size={22} strokeWidth={2.2} /> : <Ticket size={22} strokeWidth={2.2} />}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="headline">{t.passCardTitle}</div>
                <p className="subhead" style={{ marginTop: 3 }}>
                  {isTicket ? t.passVerifiedSub : t.passUnverifiedSub}
                </p>
              </div>
              <ChevronRight size={18} color="var(--label-3)" style={{ flex: "none" }} />
            </Link>
          </div>
        </div>
      ) : null}

      {/* Edit Profile Sheet */}
      <Sheet open={editOpen} onClose={() => setEditOpen(false)} title={t.editTitle} width={440}>
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void saveProfile();
          }}
        >
          <div style={{ display: "flex", justifyContent: "center", marginBottom: 4 }}>
            <div
              aria-hidden
              style={{
                width: 72,
                height: 72,
                borderRadius: "50%",
                display: "grid",
                placeItems: "center",
                background: AVATAR_STYLES[draftColor].bg,
                color: AVATAR_STYLES[draftColor].fg,
                fontFamily: "var(--font-display)",
                fontSize: 24,
                fontWeight: 800,
              }}
            >
              {initialsOf(draftName || null, data?.shortId ?? "FN")}
            </div>
          </div>

          <label style={{ display: "grid", gap: 6 }}>
            <span className="subhead">{t.nameLabel}</span>
            <input
              className="field"
              value={draftName}
              onChange={(e) => setDraftName(e.target.value)}
              maxLength={24}
              placeholder={t.namePlaceholder}
              aria-invalid={!nameValid}
            />
            <span className="footnote" style={!nameValid ? { color: "#ff7a70" } : undefined}>
              {nameValid ? t.nameHint : t.nameErr}
            </span>
          </label>

          <div style={{ display: "grid", gap: 8 }}>
            <span className="subhead">{t.colorLabel}</span>
            <div className="swatches" role="radiogroup" aria-label={t.colorLabel}>
              {FAN_AVATAR_COLORS.map((col) => {
                const st = AVATAR_STYLES[col];
                return (
                  <button
                    key={col}
                    type="button"
                    role="radio"
                    aria-checked={draftColor === col}
                    aria-label={lang === "ro" ? st.ro : st.en}
                    className="swatch"
                    style={{ background: st.swatch }}
                    onClick={() => setDraftColor(col)}
                  />
                );
              })}
            </div>
          </div>

          <button type="submit" className="btn btn-primary btn-lg btn-block" disabled={!nameValid || saving}>
            {saving ? <span className="spin" /> : t.save}
          </button>
        </form>
      </Sheet>
    </div>
  );
}
