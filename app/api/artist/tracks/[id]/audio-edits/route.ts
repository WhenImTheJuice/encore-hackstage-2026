/**
 * GET  /api/artist/tracks/:id/audio-edits : version history + original metadata.
 * POST /api/artist/tracks/:id/audio-edits : render non-destructive audio edit preview (`cut`, `replace_range`, `replace_all`).
 */
import { createAudioEditPreview, listAudioEdits } from '@/server/encore/audio-edits';
import { ownsTrack } from '@/server/encore/common';
import { body, handle, HttpError } from '@/server/encore/http';
import { enforceRateLimit, jsonError, jsonOk, rateLimitedResponse } from '@/server/security/api-response';
import { checkRateLimit } from '@/server/security/rate-limit';
import { UgcClientError } from '@/server/ugc/client';
import { CreateAudioEditRequestSchema } from '@/shared/contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:audio-edits:list', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:list', 60, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei poate vedea istoricul versiunilor.');

    const history = await listAudioEdits(id);
    return jsonOk(history);
  });
}

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return handle('artist:audio-edits:create', async () => {
    const limited = enforceRateLimit(req, 'artist:audio-edits:render:ip', 10, 60_000);
    if (limited) return limited;

    const { id } = await ctx.params;
    const artistId = await ownsTrack(req, id);
    if (!artistId) throw new HttpError(401, 'Doar artistul piesei o poate edita.');

    const perTrack = checkRateLimit(`artist:audio-edits:track:${id}`, 20, DAY_MS);
    if (!perTrack.allowed) return rateLimitedResponse(perTrack);

    const input = await body(req, CreateAudioEditRequestSchema);
    try {
      const preview = await createAudioEditPreview(id, input);
      return jsonOk(preview, { status: 201 });
    } catch (err) {
      if (err instanceof UgcClientError) {
        return jsonError(err.status, err.code, err.message, err.details);
      }
      throw err;
    }
  });
}
