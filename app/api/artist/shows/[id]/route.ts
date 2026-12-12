import { query } from '@/server/db/client';
import { currentArtistId, isUuid } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:shows:delete', async () => {
    const { id } = await ctx.params;
    const artistId = await currentArtistId(req);
    if (!artistId || !isUuid(id)) throw new HttpError(401, 'Doar artistul poate șterge concertul.');
    await query('DELETE FROM artist_shows WHERE id = $1 AND artist_id = $2', [id, artistId]);
    return jsonOk({ ok: true });
  });
}
