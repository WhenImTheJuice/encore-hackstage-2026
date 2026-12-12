import { z } from 'zod';
import { currentArtistId } from '@/server/encore/common';
import { GenreSchema } from '@/shared/contracts';
import { GENRES } from '@/shared/taxonomy';
import { getNextBlindTrackForVoter } from '@/server/voting/service';
import {
  enforceRateLimit,
  getOrCreateVoter,
  guarded,
  jsonOk,
  withSetCookie,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ExcludeSchema = z.array(z.string().uuid()).max(100);
const PreferSchema = z.array(GenreSchema).max(GENRES.length);

/** GET /api/feed/next[?exclude=uuid,uuid] : strictly blind next track for the voter. */
export async function GET(req: Request): Promise<Response> {
  return guarded('feed.next', async () => {
    const limited = enforceRateLimit(req, 'feed-next', 600, 60_000);
    if (limited) return limited;

    const raw = new URL(req.url).searchParams.get('exclude');
    const exclude = ExcludeSchema.safeParse(
      raw ? raw.split(',').map((s) => s.trim()).filter(Boolean) : [],
    );
    const rawPrefer = new URL(req.url).searchParams.get('prefer');
    const prefer = PreferSchema.safeParse(rawPrefer ? rawPrefer.split(',').map((s) => s.trim()).filter(Boolean) : []);
    const voter = await getOrCreateVoter(req);
    const body = await getNextBlindTrackForVoter(
      voter.voterId,
      exclude.success ? exclude.data : [],
      prefer.success ? prefer.data : [],
      await currentArtistId(req),
    );
    return withSetCookie(jsonOk(body), voter.setCookie);
  });
}
