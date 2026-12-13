/**
 * The artist's releases on YouTube (Music) / SoundCloud / Spotify / Apple Music.
 * POST {url, preview: true} pulls title + cover without saving; POST {url, trackId?} publishes.
 */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { currentArtistId, isUuid, linkCard, type LinkRow } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { fetchLinkMeta, parseLink } from '@/server/encore/links';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handle('artist:links', async () => {
    const limited = enforceRateLimit(req, 'artist:links:get', 120, 60_000);
    if (limited) return limited;
    const artistId = await currentArtistId(req);
    if (!artistId) return jsonOk({ links: [] });
    const r = await query<LinkRow & { track_id: string | null }>(
      `SELECT l.*, a.stage_name FROM artist_links l JOIN artists a ON a.id = l.artist_id
        WHERE l.artist_id = $1 ORDER BY l.created_at DESC`,
      [artistId],
    );
    return jsonOk({ links: r.rows.map((row) => ({ ...linkCard(row), trackId: row.track_id })) });
  });
}

export async function POST(req: Request): Promise<Response> {
  return handle('artist:links:add', async () => {
    const limited = enforceRateLimit(req, 'artist:links', 30, 60_000);
    if (limited) return limited;
    const artistId = await currentArtistId(req);
    if (!artistId) throw new HttpError(401, 'Fă-ți întâi un profil de artist.');
    const input = await body(
      req,
      z.object({ url: z.string().trim().min(8).max(600), trackId: z.string().nullable().optional(), preview: z.boolean().optional() }),
    );
    const link = parseLink(input.url);
    if (!link) throw new HttpError(400, 'Merge cu linkuri de pe YouTube, SoundCloud, Spotify sau Apple Music.');
    const meta = await fetchLinkMeta(link);

    if (input.preview) {
      return jsonOk({
        preview: { platform: link.platform, url: link.url, embedUrl: link.embedUrl, title: meta.title, author: meta.author, artworkUrl: meta.artworkUrl },
      });
    }

    let trackId: string | null = null;
    if (input.trackId) {
      if (!isUuid(input.trackId)) throw new HttpError(400, 'Piesă necunoscută.');
      const own = await query('SELECT 1 FROM tracks WHERE id = $1 AND artist_id = $2', [input.trackId, artistId]);
      if (!own.rows.length) throw new HttpError(400, 'Piesa nu e a ta.');
      trackId = input.trackId;
    }
    const r = await query<LinkRow & { track_id: string | null }>(
      `WITH upserted AS (
         INSERT INTO artist_links (artist_id, track_id, platform, url, embed_url, title, author, artwork_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (artist_id, url) DO UPDATE
           SET track_id = COALESCE(EXCLUDED.track_id, artist_links.track_id), title = EXCLUDED.title,
               author = EXCLUDED.author, artwork_url = EXCLUDED.artwork_url, embed_url = EXCLUDED.embed_url
         RETURNING *
       )
       SELECT u.*, a.stage_name
         FROM upserted u
         JOIN artists a ON a.id = u.artist_id`,
      [artistId, trackId, link.platform, link.url, link.embedUrl, meta.title, meta.author, meta.artworkUrl],
    );
    const row = r.rows[0]!;
    return jsonOk({ link: { ...linkCard(row), trackId: row.track_id } }, { status: 201 });
  });
}
