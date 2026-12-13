import { z } from 'zod';
import { query } from '@/server/db/client';
import { currentVoterId, isUuid } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { ensureFavorites } from '@/server/encore/library';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { getOrCreateVoter, withSetCookie } from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** `id` may be a playlist id or the word "favorites". */
async function resolve(voterId: string, id: string): Promise<string> {
  if (id === 'favorites') return ensureFavorites(voterId);
  if (!isUuid(id)) throw new HttpError(404, 'Playlistul nu există.');
  const r = await query('SELECT 1 FROM playlists WHERE id = $1 AND voter_id = $2', [id, voterId]);
  if (!r.rows.length) throw new HttpError(404, 'Playlistul nu există.');
  return id;
}

const Ref = z.object({ trackId: z.string().optional(), linkId: z.string().optional() });

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('library:add', async () => {
    const limited = enforceRateLimit(req, 'library:add', 120, 60_000);
    if (limited) return limited;
    const voter = await getOrCreateVoter(req);
    const { id } = await ctx.params;
    const pid = await resolve(voter.voterId, id);
    const input = await body(req, Ref);
    let added = 0;
    if (input.trackId && isUuid(input.trackId)) {
      const r = await query(
        `INSERT INTO playlist_items (playlist_id, track_id)
         SELECT $1, id FROM tracks WHERE id = $2 AND moderation = 'approved' AND status = 'ready'
         ON CONFLICT DO NOTHING`,
        [pid, input.trackId],
      );
      added = r.rowCount ?? 0;
    } else if (input.linkId && isUuid(input.linkId)) {
      const r = await query(
        'INSERT INTO playlist_items (playlist_id, link_id) SELECT $1, id FROM artist_links WHERE id = $2 ON CONFLICT DO NOTHING',
        [pid, input.linkId],
      );
      added = r.rowCount ?? 0;
    } else throw new HttpError(400, 'Alege o piesă.');
    return withSetCookie(jsonOk({ ok: true, added: added > 0, playlistId: pid }), voter.setCookie);
  });
}

/** Remove by item id, or by trackId / linkId (the heart toggle). */
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('library:remove', async () => {
    const limited = enforceRateLimit(req, 'library:remove', 120, 60_000);
    if (limited) return limited;
    const voterId = await currentVoterId(req);
    if (!voterId) throw new HttpError(404, 'Playlistul nu există.');
    const { id } = await ctx.params;
    const pid = await resolve(voterId, id);
    const url = new URL(req.url);
    const item = url.searchParams.get('item');
    const track = url.searchParams.get('trackId');
    const link = url.searchParams.get('linkId');
    if (item && isUuid(item)) await query('DELETE FROM playlist_items WHERE id = $1 AND playlist_id = $2', [item, pid]);
    else if (track && isUuid(track)) await query('DELETE FROM playlist_items WHERE track_id = $1 AND playlist_id = $2', [track, pid]);
    else if (link && isUuid(link)) await query('DELETE FROM playlist_items WHERE link_id = $1 AND playlist_id = $2', [link, pid]);
    else throw new HttpError(400, 'Alege o piesă.');
    return jsonOk({ ok: true });
  });
}
