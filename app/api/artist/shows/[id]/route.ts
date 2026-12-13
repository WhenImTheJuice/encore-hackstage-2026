import { query } from '@/server/db/client';
import { currentArtistId, isUuid } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:shows:delete', async () => {
    const limited = enforceRateLimit(req, 'artist:shows:delete', 60, 60_000);
    if (limited) return limited;
    const { id } = await ctx.params;
    const artistId = await currentArtistId(req);
    if (!artistId || !isUuid(id)) throw new HttpError(401, 'Doar artistul poate șterge concertul.');
    await query('DELETE FROM artist_shows WHERE id = $1 AND artist_id = $2', [id, artistId]);
    return jsonOk({ ok: true });
  });
}
