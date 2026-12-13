/** DELETE /api/artist/tracks/:id/audio-edits/:editId : discard an unpublished audio edit preview. */
import { discardAudioEdit } from '@/server/encore/audio-edits';
import { isUuid, ownsTrack } from '@/server/encore/common';
import { handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string; editId: string }> },
): Promise<Response> {
  return handle('artist:audio-edits:discard', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:discard:ip', 30, 60_000);
    if (limited) return limited;

    const { id, editId } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei o poate edita.');
    if (!isUuid(editId)) throw new HttpError(400, 'Identificator de editare invalid.');

    const result = await discardAudioEdit(id, editId);
    return jsonOk(result);
  });
}
