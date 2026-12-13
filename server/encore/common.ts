/** Shared helpers for the Encore additions (artist identity, media URLs, images, track cards). */
import { query } from '@/server/db/client';
import {
  createSignedToken,
  getArtistTrackIdsFromCookie,
  getCookie,
  getVoterSessionFromRequest,
  isSecureDeployment,
  verifySignedToken,
  verifyTrackAccess,
} from '@/server/security/auth';
import { getStorage } from '@/server/storage';
import { GENRE_LABELS, PLATFORM_LIMITS, type Genre } from '@/shared/taxonomy';

export const ARTIST_COOKIE = 'hs_artist';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Signed, HttpOnly cookie naming the artist profile this browser manages. */
export function artistCookie(artistId: string, req: Request): string {
  const ttl = 30 * 24 * 60 * 60;
  const token = createSignedToken({ typ: 'artist', aid: artistId }, ttl);
  return `${ARTIST_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${ttl}${isSecureDeployment(req) ? '; Secure' : ''}`;
}

/** The artist this browser manages: the profile cookie, else the artist of its uploaded tracks. */
export async function currentArtistId(req: Request): Promise<string | null> {
  const claims = verifySignedToken<{ typ: string; aid: string }>(getCookie(req, ARTIST_COOKIE));
  if (claims?.typ === 'artist' && isUuid(claims.aid)) {
    const r = await query('SELECT 1 FROM artists WHERE id = $1', [claims.aid]);
    if (r.rows.length) return claims.aid;
  }
  const ids = getArtistTrackIdsFromCookie(req);
  if (ids.length === 0) return null;
  const r = await query<{ artist_id: string }>(
    'SELECT artist_id FROM tracks WHERE id = ANY($1::uuid[]) ORDER BY created_at DESC LIMIT 1',
    [ids],
  );
  return r.rows[0]?.artist_id ?? null;
}

/** The voter (fan) behind this request, confirmed in the DB. */
export async function currentVoterId(req: Request): Promise<string | null> {
  const s = getVoterSessionFromRequest(req);
  if (!s) return null;
  const r = await query('SELECT 1 FROM voters WHERE id = $1', [s.voterId]);
  return r.rows.length ? s.voterId : null;
}

export async function mediaUrl(key: string | null | undefined): Promise<string | null> {
  if (!key) return null;
  try {
    return await getStorage().getSignedGetUrl(key, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS);
  } catch {
    return null;
  }
}

/** PNG / JPEG / WebP by magic bytes (never trust the file name). */
export function sniffImage(b: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** Columns for a playable, already-public track card. */
export const TRACK_CARD_SQL = `
  t.id, t.title, t.artist_id, ar.stage_name, ar.avatar_key, t.storage_key, t.cover_key, t.duration_s,
  t.hook_start_s, t.hook_end_s, t.trim_start_s, t.trim_end_s, t.source_kind, t.moderation, t.status,
  COALESCE(an.manual_genre_override, an.genre) AS genre`;
export const TRACK_CARD_JOIN = `JOIN artists ar ON ar.id = t.artist_id LEFT JOIN analyses an ON an.sha256 = t.sha256`;

export interface TrackCardRow {
  id: string;
  title: string;
  artist_id: string;
  stage_name: string;
  avatar_key: string | null;
  storage_key: string;
  cover_key: string | null;
  duration_s: string | number | null;
  hook_start_s: string | number;
  hook_end_s: string | number;
  trim_start_s: string | number | null;
  trim_end_s: string | number | null;
  source_kind: string;
  moderation: string;
  status: string;
  genre: Genre | null;
}

/** Full-song card: the whole track (minus the artist's trims), signed for an hour. */
export async function trackCard(r: TrackCardRow) {
  const duration = r.duration_s === null ? Number(r.hook_end_s) : Number(r.duration_s);
  const start = r.trim_start_s === null ? 0 : Number(r.trim_start_s);
  const end = r.trim_end_s === null ? duration : Math.min(duration, Number(r.trim_end_s));
  return {
    kind: 'track' as const,
    id: r.id,
    title: r.title,
    artistId: r.artist_id,
    artistName: r.stage_name,
    genre: r.genre,
    genreLabel: r.genre ? GENRE_LABELS[r.genre] : null,
    coverUrl: await mediaUrl(r.cover_key),
    audioUrl: r.status === 'ready' ? await mediaUrl(r.storage_key) : null,
    startS: start,
    endS: end > start ? end : duration,
    durationS: duration,
    hookStartS: Number(r.hook_start_s),
    hookEndS: Number(r.hook_end_s),
  };
}

export interface LinkRow {
  id: string;
  artist_id: string;
  platform: string;
  url: string;
  embed_url: string;
  title: string;
  author: string | null;
  artwork_url: string | null;
  stage_name?: string;
  created_at?: Date;
}

export function linkCard(r: LinkRow) {
  return {
    kind: 'link' as const,
    id: r.id,
    title: r.title,
    artistId: r.artist_id,
    artistName: r.stage_name ?? r.author ?? '',
    platform: r.platform,
    url: r.url,
    embedUrl: r.embed_url,
    artworkUrl: r.artwork_url,
  };
}

export type TrackCard = Awaited<ReturnType<typeof trackCard>>;
export type LinkCard = ReturnType<typeof linkCard>;

/** Track access for the original routes, plus "this browser's artist profile owns the track". */
export async function trackAccess(req: Request, trackId: string): Promise<'dashboard' | 'artist' | null> {
  const base = verifyTrackAccess(req, trackId);
  if (base) return base;
  if (!isUuid(trackId)) return null;
  const artistId = await currentArtistId(req);
  if (!artistId) return null;
  const r = await query('SELECT 1 FROM tracks WHERE id = $1 AND artist_id = $2', [trackId, artistId]);
  return r.rows.length ? 'artist' : null;
}

/** True only when this browser's artist profile owns the track (edits are artist-only). */
export async function ownsTrack(req: Request, trackId: string): Promise<string | null> {
  if (!isUuid(trackId)) return null;
  const artistId = await currentArtistId(req);
  if (artistId) {
    const r = await query('SELECT 1 FROM tracks WHERE id = $1 AND artist_id = $2', [trackId, artistId]);
    if (r.rows.length) return artistId;
  }
  if (getArtistTrackIdsFromCookie(req).includes(trackId.toLowerCase())) {
    const r = await query<{ artist_id: string }>('SELECT artist_id FROM tracks WHERE id = $1', [trackId]);
    return r.rows[0]?.artist_id ?? null;
  }
  return null;
}

export interface ShowRow { id: string; starts_on: Date | string; city: string; venue: string; ticket_url: string | null }
export const showView = (s: ShowRow) => ({
  id: s.id,
  date: typeof s.starts_on === 'string' ? s.starts_on.slice(0, 10) : localDate(s.starts_on),
  city: s.city,
  venue: s.venue,
  ticketUrl: s.ticket_url,
});
function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}


/** Everything the song page shows beyond the original contract (Review asks for every detail). */
export async function trackExtra(trackId: string, owner: boolean) {
  const r = await query<{
    artist_id: string; bio: string | null; avatar_key: string | null; cover_key: string | null; artist_tags: unknown;
    caption_override: string | null; trim_start_s: string | null; trim_end_s: string | null; edited_at: Date | null;
    mime: string; size_bytes: string | number; sha256: string | null; rights_declared: boolean; is_signed: boolean;
    visible_to_ar: boolean; saves: number;
  }>(
    `SELECT t.artist_id, a.bio, a.avatar_key, t.cover_key, t.artist_tags, t.caption_override, t.trim_start_s, t.trim_end_s,
            t.edited_at, t.mime, t.size_bytes, t.sha256, t.rights_declared, a.is_signed, a.visible_to_ar,
            (SELECT count(DISTINCT voter_id)::int FROM (
               SELECT p.voter_id FROM playlist_items pi JOIN playlists p ON p.id = pi.playlist_id WHERE pi.track_id = t.id
               UNION
               SELECT v.voter_id FROM votes v WHERE v.track_id = t.id AND v.data_origin = 'seed'
             ) sv) AS saves
       FROM tracks t JOIN artists a ON a.id = t.artist_id WHERE t.id = $1`,
    [trackId],
  );
  const t = r.rows[0];
  if (!t) return null;
  const [links, history] = await Promise.all([
    query<LinkRow>(
      `SELECT l.*, ar.stage_name FROM artist_links l JOIN artists ar ON ar.id = l.artist_id
        WHERE l.track_id = $1 ORDER BY l.created_at DESC`,
      [trackId],
    ),
    query<{ action: string; actor: string; created_at: Date; details: unknown }>(
      `SELECT action, actor, created_at, details FROM audit_log
        WHERE target_type = 'track' AND target_id = $1::text ORDER BY created_at DESC LIMIT 15`,
      [trackId],
    ),
  ]);
  return {
    owner,
    artistId: t.artist_id,
    artistBio: t.bio ?? '',
    avatarUrl: await mediaUrl(t.avatar_key),
    coverUrl: await mediaUrl(t.cover_key),
    artistTags: Array.isArray(t.artist_tags) ? (t.artist_tags as string[]) : [],
    captionOverride: t.caption_override,
    trimStartS: t.trim_start_s === null ? null : Number(t.trim_start_s),
    trimEndS: t.trim_end_s === null ? null : Number(t.trim_end_s),
    editedAt: t.edited_at ? t.edited_at.toISOString() : null,
    mime: t.mime,
    sizeBytes: Number(t.size_bytes),
    sha256: t.sha256,
    rightsDeclared: t.rights_declared,
    isSigned: t.is_signed,
    visibleToAr: t.visible_to_ar,
    saves: t.saves,
    links: links.rows.map(linkCard),
    history: history.rows.map((h) => ({ action: h.action, actor: h.actor, at: h.created_at.toISOString(), details: h.details })),
  };
}
