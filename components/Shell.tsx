"use client";
import {
  BarChart3,
  ChartNoAxesColumnIncreasing,
  Check,
  ChevronLeft,
  Disc3,
  Headphones,
  Inbox,
  Library,
  ListMusic,
  MicVocal,
  QrCode,
  Radio,
  RotateCcw,
  ShieldCheck,
  SlidersVertical,
  Speaker,
  Ticket,
  Upload,
  UserRound,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ensureRole, forgetRoles } from "@/lib/api";
import { APP_NAME, type Copy } from "@/lib/copy";
import { libChanged } from "@/lib/encore";
import { advance, hasNext, openEmbed, playNext } from "@/lib/music";
import { engine, usePlayer, usePlayTime } from "@/lib/player";
import { isBlindPath, nav, roleFor, setStoredRole, useStoredRole, type Role } from "@/lib/role";
import { actions, useAppState, useCopy } from "@/lib/store";
import { clearApiCache, useApi } from "@/lib/useApi";
import { isLocalHost, mmss } from "@/lib/util";
import { Cover } from "./Cover";
import { EmbedDock } from "./EmbedDock";
import { Mark, NextGlyph, PauseGlyph, PlayGlyph } from "./Icons";
import { Menu, Sheet, Toaster, toast } from "./ui";

const PlayerHost = dynamic(() => import("./PlayerHost"), { ssr: false });

export type { Role };

export const HOME: Record<Role, string> = { fan: "/vote", artist: "/artist", label: "/dashboard" };

type NavKey = keyof Copy["nav"];
type SectionKey = keyof Copy["sections"];
interface Item {
  href: string;
  key?: NavKey;
  label?: { ro: string; en: string };
  icon: LucideIcon;
}

function itemLabel(item: Item, t: Copy, lang: "ro" | "en"): string {
  if (item.label) return item.label[lang];
  return item.key ? t.nav[item.key] : "";
}

const InitialRoleCtx = createContext<Role>("fan");

const I = {
  vote: { href: "/vote", key: "vote", icon: Headphones },
  library: { href: "/library", key: "library", icon: Library },
  lineup: { href: "/shortlist", key: "shortlist", icon: ListMusic },
  stage: { href: "/break", key: "break", icon: Speaker },
  pass: { href: "/pass", key: "pass", icon: Ticket },
  profile: { href: "/artist", key: "artist", icon: UserRound },
  artistStats: { href: "/artist/analytics", key: "radar", icon: BarChart3 },
  upload: { href: "/upload", key: "upload", icon: Upload },
  inbox: { href: "/dashboard", key: "dashboard", icon: Inbox },
  artists: { href: "/dashboard/artists", label: { ro: "Artiști", en: "Artists" }, icon: Users },
  review: { href: "/dashboard/review", key: "review", icon: ShieldCheck },
  top: { href: "/dashboard/top", key: "top", icon: ChartNoAxesColumnIncreasing },
  dj: { href: "/dj", key: "dj", icon: SlidersVertical },
  stats: { href: "/radar", key: "radar", icon: Radio },
  access: { href: "/dashboard/access", label: { ro: "Bilete & QR", en: "Tickets & QR" }, icon: QrCode },
} satisfies Record<string, Item>;

const FAN: Item[] = [I.vote, I.library, I.lineup, I.stage, I.pass];

/** Sidebar groups (Apple Music style section headers). An artist is also a listener. */
const SECTIONS: Record<Role, { title?: SectionKey; items: Item[] }[]> = {
  fan: [{ items: FAN }],
  artist: [{ items: FAN }, { title: "studio", items: [I.profile, I.artistStats, I.upload] }],
  label: [
    { title: "ar", items: [I.inbox, I.top, I.artists] },
    { title: "admin", items: [I.review] },
    { title: "festival", items: [I.dj, I.stats, I.access] },
  ],
};
/** Phone tab bar: at most 5, the ones used most. */
const TABS: Record<Role, Item[]> = {
  fan: FAN,
  artist: [I.vote, I.library, I.profile, I.artistStats, I.upload],
  label: [I.inbox, I.top, I.artists, I.dj, I.stats],
};

const ROLE_ICON: Record<Role, LucideIcon> = { fan: Headphones, artist: MicVocal, label: Disc3 };

function useFromParam(path: string) {
  const [from, setFrom] = useState<string | null>(null);
  useEffect(() => {
    const read = () => setFrom(new URLSearchParams(window.location.search).get("from"));
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, [path]);
  return from;
}

function activeHref(path: string, items: Item[], from?: string | null) {
  const hits = items.filter((n) => path === n.href || path.startsWith(n.href + "/"));
  const best = hits.sort((a, b) => b.href.length - a.href.length)[0]?.href;
  if (best === "/artist" && (path === "/artist/analytics" || path.startsWith("/artist/analytics/"))) return undefined;
  if (best === "/dashboard" && path !== "/dashboard") {
    if (path.startsWith("/dashboard/artists") || path.startsWith("/dashboard/access") || path.startsWith("/dashboard/review") || path.startsWith("/dashboard/top")) {
      return undefined;
    }
    if (from === "top" && items.some((n) => n.href === "/dashboard/top")) return "/dashboard/top";
    if (from === "review" && items.some((n) => n.href === "/dashboard/review")) return "/dashboard/review";
    if (from === "artists" && items.some((n) => n.href === "/dashboard/artists")) return "/dashboard/artists";
  }
  return best;
}

/** Role switch exists only on the demo laptop; phones on the Wi-Fi get the fan app. */
function useCanSwitch() {
  const [can, setCan] = useState(false);
  useEffect(() => setCan(isLocalHost()), []);
  return can;
}

function useSwitchRole() {
  const router = useRouter();
  return (r: Role) => {
    engine.stop();
    setStoredRole(r);
    void ensureRole(r).catch(() => {});
    router.push(HOME[r]);
  };
}

function useReset() {
  const t = useCopy();
  const router = useRouter();
  return async () => {
    engine.stop();
    openEmbed(null);
    await fetch("/api/demo/role", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ role: "reset" }) }).catch(() => {});
    setStoredRole("fan");
    forgetRoles();
    clearApiCache();
    actions.reset();
    libChanged();
    toast(t.common.resetDone);
    router.push("/vote");
    router.refresh();
  };
}

function RoleList({ role, onPick }: { role: Role; onPick: () => void }) {
  const t = useCopy();
  const switchRole = useSwitchRole();
  return (
    <>
      {(["fan", "artist", "label"] as Role[]).map((r) => {
        const Icon = ROLE_ICON[r];
        return (
          <button
            key={r}
            role="menuitemradio"
            aria-checked={r === role}
            aria-label={t.roles[r]}
            className="role-row"
            onClick={() => {
              onPick();
              if (r !== role) switchRole(r);
            }}
          >
            <span className={`role-ico r-${r}`}>
              <Icon strokeWidth={2.2} />
            </span>
            <span className="role-txt">
              <b>{t.roles[r]}</b>
              <small>{t.roleHint[r]}</small>
            </span>
            {r === role && <Check className="role-check" strokeWidth={2.6} />}
          </button>
        );
      })}
    </>
  );
}

/** The demo's whole "login": a small dot in the sidebar corner. */
function RoleDot({ role }: { role: Role }) {
  const t = useCopy();
  const reset = useReset();
  const Icon = ROLE_ICON[role];
  return (
    <Menu
      up
      align="left"
      trigger={(open, isOpen) => (
        <button className={`role-dot r-${role}`} onClick={open} aria-expanded={isOpen} aria-label={`${t.roles[role]}: ${t.common.switchRole}`} title={t.roles[role]}>
          <Icon strokeWidth={2.4} />
        </button>
      )}
    >
      {(close) => (
        <div className="role-menu">
          <RoleList role={role} onPick={close} />
          <hr />
          <button
            onClick={() => {
              close();
              void reset();
            }}
          >
            <RotateCcw strokeWidth={2.2} />
            {t.common.reset}
          </button>
        </div>
      )}
    </Menu>
  );
}

function LangSwitch() {
  const s = useAppState();
  const t = useCopy();
  return (
    <div className="lang" role="group" aria-label={t.common.language}>
      {(["ro", "en"] as const).map((l) => (
        <button key={l} aria-pressed={s.lang === l} onClick={() => actions.setLang(l)}>
          {l.toUpperCase()}
        </button>
      ))}
    </div>
  );
}

function MobileLangPill() {
  const { lang } = useAppState();
  const t = useCopy();
  const next = lang === "ro" ? "en" : "ro";
  return (
    <button
      type="button"
      className="lang-pill glass glass-thick"
      onClick={() => actions.setLang(next)}
      aria-label={`${t.common.language}: ${next.toUpperCase()}`}
      title={`${t.common.language}: ${next.toUpperCase()}`}
    >
      <span className={lang === "ro" ? "on" : undefined}>RO</span>
      <span className="lang-sep" aria-hidden>/</span>
      <span className={lang === "en" ? "on" : undefined}>EN</span>
    </button>
  );
}

function Sidebar({ role, path, from, canSwitch }: { role: Role; path: string; from: string | null; canSwitch: boolean }) {
  const t = useCopy();
  const { lang } = useAppState();
  const all = SECTIONS[role].flatMap((s) => s.items);
  const active = activeHref(path, all, from);
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 900px)");
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  const pending = useApi(
    role === "label" && desktop ? "label:pending" : null,
    () =>
      api.dashboardTracks({ mode: "unsorted", enableAntiBias: false }).then((r) => r.tracks.filter((x) => x.moderation === "pending").length),
    { refreshMs: 15000 },
  );
  useEffect(() => {
    const on = () => void pending.reload();
    window.addEventListener("encore:moderated", on);
    return () => window.removeEventListener("encore:moderated", on);
  }, [pending.reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <aside className="sidebar">
      <Link href={HOME[role]} className="brand" aria-label={APP_NAME}>
        <Mark size={28} />
        <span className="brand-word">{APP_NAME}</span>
      </Link>
      <nav className="nav" aria-label={t.roles[role]}>
        {SECTIONS[role].map((sec, i) => (
          <div key={i} className="nav-sec">
            {sec.title && <div className="nav-title">{t.sections[sec.title]}</div>}
            {sec.items.map((n) => {
              const Icon = n.icon;
              return (
                <Link key={n.href} href={n.href} className="nav-item" aria-current={active === n.href ? "page" : undefined}>
                  <Icon strokeWidth={2} />
                  <span>{itemLabel(n, t, lang)}</span>
                  {n.key === "review" && (pending.data ?? 0) > 0 && <span className="nav-badge num">{pending.data}</span>}
                  {n.href === "/radar" && <span className="nav-live" aria-hidden />}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="side-foot">
        {canSwitch ? <RoleDot role={role} /> : <span />}
        <LangSwitch />
      </div>
    </aside>
  );
}

function TabBar({ role, path, from }: { role: Role; path: string; from: string | null }) {
  const t = useCopy();
  const { lang } = useAppState();
  const items = TABS[role];
  const active = activeHref(path, items, from);
  return (
    <nav className="tabbar glass glass-thick" aria-label="Tabs">
      {items.map((n) => {
        const Icon = n.icon;
        return (
          <Link key={n.href} href={n.href} className="tab" aria-current={active === n.href ? "page" : undefined}>
            <Icon strokeWidth={2} />
            <span>{itemLabel(n, t, lang)}</span>
          </Link>
        );
      })}
    </nav>
  );
}

/** Phone-width top controls (top right, like Apple Music): 1-tap RO/EN toggle + role/settings button. */
export function RoleButton({ style }: { style?: React.CSSProperties }) {
  const path = usePathname();
  const initialRole = useContext(InitialRoleCtx);
  const stored = useStoredRole(initialRole);
  const role = roleFor(path, stored);
  const t = useCopy();
  const canSwitch = useCanSwitch();
  const reset = useReset();
  const [open, setOpen] = useState(false);
  const Icon = ROLE_ICON[role];
  return (
    <>
      <div className="mobile-controls" style={style}>
        <MobileLangPill />
        <button
          type="button"
          className={`role-btn icon-btn glass glass-thick r-${role}`}
          aria-label={t.roles[role]}
          onClick={() => setOpen(true)}
        >
          <Icon size={18} strokeWidth={2.2} />
        </button>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title={APP_NAME}>
        {canSwitch && (
          <div className="role-menu role-menu-sheet">
            <RoleList role={role} onPick={() => setTimeout(() => setOpen(false), 120)} />
          </div>
        )}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: canSwitch ? 16 : 0 }}>
          <LangSwitch />
          {canSwitch && (
            <button className="btn btn-gray btn-sm" onClick={() => void reset().then(() => setOpen(false))}>
              <RotateCcw size={14} strokeWidth={2.2} />
              {t.common.reset}
            </button>
          )}
        </div>
      </Sheet>
    </>
  );
}

function Capsule() {
  const p = usePlayer();
  const time = usePlayTime(p.key);
  const t = useCopy();
  useEffect(() => {
    if (p.error) toast(t.common.error, "err");
  }, [p.error]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!p.key || !p.meta) return null;
  const pct = p.duration ? Math.min(1, time / p.duration) : 0;
  const meta = p.meta;
  const lcdInner = (
    <>
      {meta.cover !== undefined && !meta.masked && <Cover seed={meta.cover} src={meta.coverUrl} size={40} radius={6} />}
      {meta.masked && (
        <div className="cover" style={{ width: 40, height: 40, display: "grid", placeItems: "center", background: "rgba(255,255,255,.08)", fontWeight: 800 }}>
          {meta.title}
        </div>
      )}
      <div className="lcd-text">
        <div className="lcd-title ellipsis">{meta.title}</div>
        {meta.subtitle && <div className="lcd-sub ellipsis">{meta.subtitle}</div>}
        <div className="lcd-bar">
          <i style={{ transform: `scaleX(${pct})` }} />
        </div>
      </div>
      <span className="lcd-time num">{meta.full ? `-${mmss(Math.max(0, p.duration - time))}` : mmss(time)}</span>
    </>
  );
  return (
    <div className="capsule glass" role="region" aria-label="Player">
      <button className="play-circle" onClick={() => engine.toggle()} aria-label={p.playing ? t.common.pause : t.common.play}>
        {p.playing || p.loading ? <PauseGlyph /> : <PlayGlyph style={{ marginLeft: 2 }} />}
      </button>
      {meta.href ? (
        <Link href={meta.href} className="lcd lcd-link">
          {lcdInner}
        </Link>
      ) : (
        <div className="lcd">{lcdInner}</div>
      )}
      {meta.full && hasNext() && (
        <button className="icon-btn cap-next" onClick={() => playNext()} aria-label={t.common.next}>
          <NextGlyph />
        </button>
      )}
      <button className="icon-btn" onClick={() => engine.stop()} aria-label={t.common.close}>
        <X strokeWidth={2.4} size={18} />
      </button>
    </div>
  );
}

export function Shell({ children, initialRole = "fan" }: { children: ReactNode; initialRole?: Role }) {
  const path = usePathname();
  const from = useFromParam(path);
  const router = useRouter();
  const stored = useStoredRole(initialRole);
  const role = roleFor(path, stored);
  const canSwitch = useCanSwitch();
  const bare = path.startsWith("/break-screen");

  // Blind pages own their playback: stop sound when entering or leaving one.
  // Everywhere else a full song keeps playing while you browse (like a music app).
  const prev = useRef(path);
  useEffect(() => {
    if (prev.current !== path && (isBlindPath(path) || isBlindPath(prev.current))) engine.stop();
    if (prev.current !== path) nav.count++;
    prev.current = path;
  }, [path]);

  // Playlists: the next uploaded song starts when one ends.
  const snap = usePlayer();
  useEffect(() => advance(snap.endedKey), [snap.endedKey]);
  // One sound at a time: anything starting in our player closes a platform player.
  useEffect(() => {
    if (snap.key) openEmbed(null);
  }, [snap.key]);
  // Blind pages never show a platform player either.
  useEffect(() => {
    if (isBlindPath(path)) openEmbed(null);
  }, [path]);

  // Keep the remembered role in step with role-only pages (only when path actually transitions,
  // never clobbering stored while leaving /artist or /dashboard via role switch).
  const syncedPath = useRef<string | null>(null);
  useEffect(() => {
    if (!canSwitch || syncedPath.current === path) return;
    syncedPath.current = path;
    const implied = roleFor(path, stored);
    if (implied !== stored && (implied === "label" || implied === "artist")) setStoredRole(implied);
  }, [path, canSwitch, stored]);

  // The session each role needs (demo switch, laptop only).
  useEffect(() => {
    if (!canSwitch) return;
    void ensureRole(role).catch(() => {});
  }, [role, canSwitch]);

  // Phones only get the fan app (artists may still upload from a phone).
  useEffect(() => {
    if (!isLocalHost() && role === "label") router.replace("/vote");
  }, [role, router]);

  if (bare)
    return (
      <InitialRoleCtx.Provider value={initialRole}>
        <PlayerHost />
        {children}
      </InitialRoleCtx.Provider>
    );

  return (
    <InitialRoleCtx.Provider value={initialRole}>
      <div className="ambient" aria-hidden />
      <PlayerHost />
      <div className="app" data-role={role}>
        <Sidebar role={role} path={path} from={from} canSwitch={canSwitch} />
        <main className="main">{children}</main>
        <TabBar role={role} path={path} from={from} />
        {!isBlindPath(path) && <Capsule />}
        {!isBlindPath(path) && <EmbedDock />}
      </div>
      <Toaster />
    </InitialRoleCtx.Provider>
  );
}

export function BackBar({ href, label, back = false }: { href: string; label: string; back?: boolean }) {
  const router = useRouter();
  return (
    <div className="back-bar">
      <Link
        href={href}
        className="back-link"
        onClick={(e) => {
          // Pages reached from many places (artist page) go back to where the user came from.
          if (back && nav.count > 0) {
            e.preventDefault();
            router.back();
          }
        }}
      >
        <ChevronLeft strokeWidth={2.6} />
        {label}
      </Link>
      <RoleButton />
    </div>
  );
}

export function PageHead({ title, actions: right, eyebrow }: { title: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <header className="page-head">
      <div style={{ minWidth: 0 }}>
        {eyebrow && <div className="eyebrow" style={{ marginBottom: 4 }}>{eyebrow}</div>}
        <h1 className="large-title ellipsis">{title}</h1>
      </div>
      <div className="actions">
        {right}
        <RoleButton />
      </div>
    </header>
  );
}
