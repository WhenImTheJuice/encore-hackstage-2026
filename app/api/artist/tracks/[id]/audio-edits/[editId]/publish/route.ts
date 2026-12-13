/** POST /api/artist/tracks/:id/audio-edits/:editId/publish : atomically publish a rendered audio edit preview. */
import { z } from 'zod';
import { publishAudioEdit } from '@/server/encore/audio-edits';
import { isUuid, ownsTrack } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const EmptyPublishBodySchema = z.object({}).strict();

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string; editId: string }> },
): Promise<Response> {
  return handle('artist:audio-edits:publish', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:publish:ip', 20, 60_000);
    if (limited) return limited;

    const { id, editId } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei o poate publica.');
    if (!isUuid(editId)) throw new HttpError(400, 'Identificator de editare invalid.');

    await body(req, EmptyPublishBodySchema);
    const result = await publishAudioEdit(id, editId, `artist:${artistId}`);
    return jsonOk(result);
  });
}
