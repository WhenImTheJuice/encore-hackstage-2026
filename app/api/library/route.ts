/** Fan library: Favorites (filled by likes) + own playlists, each with full songs or platform players. */
import { z } from 'zod';
import { query } from '@/server/db/client';
import { isUuid } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { ensureFavorites, playlistItems } from '@/server/encore/library';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { getOrCreateVoter, withSetCookie } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request): Promise<Response> {
  return handle('library', async () => {
    const limited = enforceRateLimit(req, 'library:get', 180, 60_000);
    if (limited) return limited;
    const voter = await getOrCreateVoter(req);
    await ensureFavorites(voter.voterId);
    const p = await query<{ id: string; name: string; is_favorites: boolean; created_at: Date }>(
      'SELECT id, name, is_favorites, created_at FROM playlists WHERE voter_id = $1 ORDER BY is_favorites DESC, created_at',
      [voter.voterId],
    );
    const items = await playlistItems(p.rows.map((r) => r.id));
    return withSetCookie(
      jsonOk({
        playlists: p.rows.map((r) => ({
          id: r.id,
          name: r.is_favorites ? 'Favorite' : r.name,
          isFavorites: r.is_favorites,
          items: items.get(r.id) ?? [],
        })),
      }),
      voter.setCookie,
    );
  });
}

/** Create a playlist (optionally with its first song). */
export async function POST(req: Request): Promise<Response> {
  return handle('library:create', async () => {
    const limited = enforceRateLimit(req, 'library:create', 30, 60_000);
    if (limited) return limited;
    const voter = await getOrCreateVoter(req);
    const input = await body(
      req,
      z.object({
        name: z.string().trim().min(1, 'Dă-i un nume.').max(60, 'Maxim 60 de litere.'),
        trackId: z.string().optional(),
        linkId: z.string().optional(),
      }),
    );
    const count = await query<{ n: number }>('SELECT count(*)::int AS n FROM playlists WHERE voter_id = $1', [voter.voterId]);
    if ((count.rows[0]?.n ?? 0) >= 50) throw new HttpError(400, 'Ai deja 50 de playlisturi.');
    const r = await query<{ id: string }>('INSERT INTO playlists (voter_id, name) VALUES ($1, $2) RETURNING id', [voter.voterId, input.name]);
    const id = r.rows[0]!.id;
    if (input.trackId && isUuid(input.trackId)) {
      await query(
        `INSERT INTO playlist_items (playlist_id, track_id)
         SELECT $1, id FROM tracks WHERE id = $2 AND moderation = 'approved' AND status = 'ready' ON CONFLICT DO NOTHING`,
        [id, input.trackId],
      );
    } else if (input.linkId && isUuid(input.linkId)) {
      await query(
        'INSERT INTO playlist_items (playlist_id, link_id) SELECT $1, id FROM artist_links WHERE id = $2 ON CONFLICT DO NOTHING',
        [id, input.linkId],
      );
    }
    return withSetCookie(jsonOk({ id, name: input.name }, { status: 201 }), voter.setCookie);
  });
}
