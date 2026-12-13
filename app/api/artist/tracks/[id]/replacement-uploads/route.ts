/** POST /api/artist/tracks/:id/replacement-uploads : signed PUT URL for replacement audio clip or master. */
import { createReplacementUpload } from '@/server/encore/audio-edits';
import { ownsTrack } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonOk, rateLimitedResponse } from '@/server/security/api-response';
import { checkRateLimit } from '@/server/security/rate-limit';
import { ReplacementUploadInitRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:track:replacement-upload', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:upload:ip', 20, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei poate încărca înlocuiri audio.');

    const perTrack = checkRateLimit(`artist:replacement-uploads:track:${id}`, 20, DAY_MS);
    if (!perTrack.allowed) return rateLimitedResponse(perTrack);

    const input = await body(req, ReplacementUploadInitRequestSchema);
    const result = await createReplacementUpload(id, input);
    return jsonOk(result, { status: 201 });
  });
}
