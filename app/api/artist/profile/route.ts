/** The artist profile this browser manages: name, bio, photo, banner (+ create one with no upload yet). */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { artistCookie, currentArtistId, mediaUrl } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { ARTIST_SOCIAL_KEYS, type ArtistSocialKey } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Name = z.string().trim().min(2, 'Numele are minim 2 litere.').max(80, 'Numele are maxim 80 de litere.');
const Bio = z.string().trim().max(500, 'Maxim 500 de caractere.');

const SocialUrlField = z.union([
  z.literal(''),
  z.null(),
  z
    .string()
    .trim()
    .max(300, 'Linkul poate avea maxim 300 de caractere.')
    .url('Link social invalid.')
    .refine((v) => v.startsWith('https://'), 'Linkurile sociale trebuie să înceapă cu https://.'),
]);

const SocialLinksPatchSchema = z
  .object({
    instagram: SocialUrlField.optional(),
    tiktok: SocialUrlField.optional(),
    spotify: SocialUrlField.optional(),
    apple_music: SocialUrlField.optional(),
    youtube: SocialUrlField.optional(),
    soundcloud: SocialUrlField.optional(),
    website: SocialUrlField.optional(),
  })
  .strict();

function sanitizeSocialLinks(raw: unknown): Partial<Record<ArtistSocialKey, string>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Partial<Record<ArtistSocialKey, string>> = {};
  const record = raw as Record<string, unknown>;
  for (const key of ARTIST_SOCIAL_KEYS) {
    const val = record[key];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.startsWith('https://') && trimmed.length <= 300) {
        out[key] = trimmed;
      }
    }
  }
  return out;
}

async function load(artistId: string) {
  const r = await query<{
    id: string; stage_name: string; bio: string | null; avatar_key: string | null; banner_key: string | null;
    social_links: unknown;
    tracks: number; listens: number; votes: number; fans: number; followers: number;
  }>(
    `SELECT a.id, a.stage_name, a.bio, a.avatar_key, a.banner_key, a.social_links,
            (SELECT count(*)::int FROM tracks t WHERE t.artist_id = a.id) AS tracks,
            (SELECT count(*)::int FROM listens l JOIN tracks t ON t.id = l.track_id
              WHERE t.artist_id = a.id AND l.qualified_at IS NOT NULL) AS listens,
            (SELECT count(*)::int FROM votes v JOIN tracks t ON t.id = v.track_id WHERE t.artist_id = a.id) AS votes,
            (SELECT count(DISTINCT p.voter_id)::int FROM playlist_items pi
               JOIN playlists p ON p.id = pi.playlist_id
               LEFT JOIN tracks t ON t.id = pi.track_id
               LEFT JOIN artist_links l ON l.id = pi.link_id
              WHERE t.artist_id = a.id OR l.artist_id = a.id) AS fans,
            (SELECT count(*)::int FROM artist_follows f WHERE f.artist_id = a.id) AS followers
       FROM artists a WHERE a.id = $1`,
    [artistId],
  );
  const a = r.rows[0];
  if (!a) return null;
  return {
    id: a.id,
    name: a.stage_name,
    bio: a.bio ?? '',
    avatarUrl: await mediaUrl(a.avatar_key),
    bannerUrl: await mediaUrl(a.banner_key),
    socialLinks: sanitizeSocialLinks(a.social_links),
    stats: { tracks: a.tracks, listens: a.listens, votes: a.votes, fans: a.fans, followers: a.followers },
  };
}

export async function GET(req: Request): Promise<Response> {
  return handle('artist:profile', async () => {
    const id = await currentArtistId(req);
    return jsonOk({ artist: id ? await load(id) : null });
  });
}

export async function POST(req: Request): Promise<Response> {
  return handle('artist:profile:create', async () => {
    const limited = enforceRateLimit(req, 'artist:profile', 20, 60_000);
    if (limited) return limited;
    const existing = await currentArtistId(req);
    if (existing) return jsonOk({ artist: await load(existing) });
    const input = await body(req, z.object({ name: Name }));
    const r = await query<{ id: string }>('INSERT INTO artists (stage_name, visible_to_ar) VALUES ($1, true) RETURNING id', [input.name]);
    const id = r.rows[0]!.id;
    return jsonOk({ artist: await load(id) }, { status: 201, headers: { 'Set-Cookie': artistCookie(id, req) } });
  });
}

export async function PATCH(req: Request): Promise<Response> {
  return handle('artist:profile:update', async () => {
    const limited = enforceRateLimit(req, 'artist:profile', 60, 60_000);
    if (limited) return limited;
    const id = await currentArtistId(req);
    if (!id) throw new HttpError(401, 'Fă-ți întâi un profil de artist.');
    const input = await body(
      req,
      z.object({
        name: Name.optional(),
        bio: Bio.optional(),
        socialLinks: SocialLinksPatchSchema.optional(),
      }),
    );
    const nextSocialLinks =
      input.socialLinks !== undefined ? JSON.stringify(sanitizeSocialLinks(input.socialLinks)) : null;
    await query(
      `UPDATE artists
          SET stage_name = COALESCE($2, stage_name),
              bio = CASE WHEN $3::text IS NULL THEN bio ELSE NULLIF($3, '') END,
              social_links = COALESCE($4::jsonb, social_links)
        WHERE id = $1`,
      [id, input.name ?? null, input.bio ?? null, nextSocialLinks],
    );
    return jsonOk({ artist: await load(id) });
  });
}
