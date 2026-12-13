import { z } from 'zod';
import { query } from '@/server/db/client';
import { currentArtistId, isUuid } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function owner(req: Request, id: string): Promise<string> {
  const artistId = await currentArtistId(req);
  if (!artistId || !isUuid(id)) throw new HttpError(401, 'Doar artistul poate schimba linkul.');
  const r = await query('SELECT 1 FROM artist_links WHERE id = $1 AND artist_id = $2', [id, artistId]);
  if (!r.rows.length) throw new HttpError(404, 'Linkul nu mai există.');
  return artistId;
}

/** Attach the link to one of the artist's songs (or detach with null). */
export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:links:patch', async () => {
    const limited = enforceRateLimit(req, 'artist:links:patch', 60, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    const artistId = await owner(req, id);
    const input = await body(req, z.object({ trackId: z.string().nullable() }));
    if (input.trackId) {
      if (!isUuid(input.trackId)) throw new HttpError(400, 'Piesă necunoscută.');
      const own = await query('SELECT 1 FROM tracks WHERE id = $1 AND artist_id = $2', [input.trackId, artistId]);
      if (!own.rows.length) throw new HttpError(400, 'Piesa nu e a ta.');
    }
    await query('UPDATE artist_links SET track_id = $2 WHERE id = $1', [id, input.trackId]);
    return jsonOk({ ok: true });
  });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:links:delete', async () => {
    const limited = enforceRateLimit(req, 'artist:links:delete', 60, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    await owner(req, id);
    await query('DELETE FROM artist_links WHERE id = $1', [id]);
    return jsonOk({ ok: true });
  });
}
