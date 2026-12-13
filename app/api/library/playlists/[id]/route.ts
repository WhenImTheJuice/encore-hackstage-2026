import { z } from 'zod';
import { query } from '@/server/db/client';
import { currentVoterId, isUuid } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function mine(req: Request, id: string) {
  const voterId = await currentVoterId(req);
  if (!voterId || !isUuid(id)) throw new HttpError(404, 'Playlistul nu există.');
  const r = await query<{ is_favorites: boolean }>('SELECT is_favorites FROM playlists WHERE id = $1 AND voter_id = $2', [id, voterId]);
  if (!r.rows[0]) throw new HttpError(404, 'Playlistul nu există.');
  return r.rows[0];
}

export async function PATCH(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('library:rename', async () => {
    const limited = enforceRateLimit(req, 'library:rename', 60, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    const p = await mine(req, id);
    if (p.is_favorites) throw new HttpError(400, 'Favorite nu se redenumește.');
    const input = await body(req, z.object({ name: z.string().trim().min(1, 'Dă-i un nume.').max(60) }));
    await query('UPDATE playlists SET name = $2 WHERE id = $1', [id, input.name]);
    return jsonOk({ ok: true });
  });
}

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('library:delete', async () => {
    const limited = enforceRateLimit(req, 'library:delete', 60, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    const p = await mine(req, id);
    if (p.is_favorites) throw new HttpError(400, 'Favorite rămâne mereu.');
    await query('DELETE FROM playlists WHERE id = $1', [id]);
    return jsonOk({ ok: true });
  });
}
