/** POST /api/artist/tracks/:id/audio-edits/revert : instant zero-FFmpeg revert to original or a previous version. */
import { revertAudioEdit } from '@/server/encore/audio-edits';
import { ownsTrack } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk } from '@/server/security/api-response';
import { RevertAudioEditRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:audio-edits:revert', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:revert:ip', 20, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei o poate reveni la o versiune anterioară.');

    const input = await body(req, RevertAudioEditRequestSchema);
    const result = await revertAudioEdit(id, input.toEditId, `artist:${artistId}`);
    return jsonOk(result);
  });
}
