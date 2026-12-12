import { ownsTrack, trackAccess, trackExtra } from '@/server/encore/common';
import { query } from '@/server/db/client';
import { getTrackWithArtist } from '@/server/db/queries';
import { getLiveStageDemandMap } from '@/server/voting/break-polls';
import { signAudioUrl } from '@/server/voting/service';
import { analysisRowToView, ANALYSIS_COLUMNS } from '@/server/voting/dashboard';
import {
  approvalRatePct,
  getRoundMedianApprovalRatePct,
  getTrackRetention,
} from '@/server/voting/retention';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseUuidParam,
} from '@/server/voting/http';
import { ArtistTrackDetailSchema, type UgcExportRecord } from '@/shared/contracts';
import type { AnalysisRow } from '@/server/db/queries';
import { getStorage } from '@/server/storage';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type UgcRow = {
  id: string;
  track_id: string;
  caption: string;
  hook_start_s: number;
  hook_end_s: number;
  storage_key: string;
  status: UgcExportRecord['status'];
  render_ms: number | null;
  created_at: Date;
};

/**
 * GET /api/tracks/:id : artist-facing track page data.
 * Own-track audience stats only; the round median is an aggregate, so other artists' ranking is never exposed.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  return guarded('tracks.detail', async () => {
    const limited = enforceRateLimit(req, 'track-detail', 240, 60_000);
    if (limited) return limited;
    const { id: rawId } = await ctx.params;
    const trackId = parseUuidParam(rawId);

    const access = await trackAccess(req, trackId);
    if (!access) {
      return jsonError(
        401,
        'unauthorized',
        'Acces protejat: autentifică-te în Dashboard A&R sau folosește sesiunea de încărcare a piesei.',
      );
    }

    const track = await getTrackWithArtist(trackId);
    if (!track) return jsonError(404, 'not_found', 'Piesa nu a fost găsită.');

    const [analysisRes, retention, counts, contested, ugcRes, roundMedian, audioUrl, stageDemandMap] =
      await Promise.all([
        track.sha256
          ? query<AnalysisRow>(`SELECT ${ANALYSIS_COLUMNS} FROM analyses WHERE sha256 = $1`, [track.sha256])
          : Promise.resolve({ rows: [] as AnalysisRow[] }),
        getTrackRetention(trackId),
        query<{ qualified: number; votes: number }>(
          `SELECT
             (SELECT count(*) FROM listens WHERE track_id = $1 AND qualified_at IS NOT NULL) AS qualified,
             (SELECT count(*) FROM votes WHERE track_id = $1) AS votes`,
          [trackId],
        ),
        query<{ contested: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM audit_log
              WHERE action = 'contest_label' AND target_type = 'track' AND target_id = $1
           ) AS contested`,
          [trackId],
        ),
        query<UgcRow>(
          `SELECT id, track_id, caption, hook_start_s, hook_end_s, storage_key, status, render_ms, created_at
             FROM ugc_exports WHERE track_id = $1 ORDER BY created_at DESC LIMIT 20`,
          [trackId],
        ),
        getRoundMedianApprovalRatePct(),
        signAudioUrl(track.storage_key),
        getLiveStageDemandMap([trackId]),
      ]);

    const qualified = Number(counts.rows[0]?.qualified ?? 0);
    const votes = Math.min(qualified, Number(counts.rows[0]?.votes ?? 0));
    const analysisRow = analysisRes.rows[0] ?? null;

    const storage = getStorage();
    const ugcExports: UgcExportRecord[] = await Promise.all(
      ugcRes.rows.map(async (u) => ({
        id: u.id,
        trackId: u.track_id,
        caption: u.caption,
        hookStartS: Number(u.hook_start_s),
        hookEndS: Number(u.hook_end_s),
        status: u.status,
        renderMs: u.render_ms,
        videoUrl:
          u.status === 'ready'
            ? await storage.getSignedGetUrl(u.storage_key, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS)
            : null,
        createdAt: u.created_at.toISOString(),
      })),
    );

    const body = ArtistTrackDetailSchema.parse({
      track: {
        id: track.id,
        title: track.title,
        artistName: track.artist_stage_name,
        sourceKind: track.source_kind,
        status: track.status,
        moderation: track.moderation,
        durationS: track.duration_s,
        hookStartS: Number(track.hook_start_s),
        hookEndS: Number(track.hook_end_s),
        audioUrl,
        isSeed: track.is_seed,
        createdAt: track.created_at.toISOString(),
      },
      analysis: analysisRow ? analysisRowToView(analysisRow) : null,
      retention,
      approvalRatePct: approvalRatePct(votes, qualified),
      roundMedianApprovalRatePct: roundMedian,
      qualifiedListens: qualified,
      votes,
      contested: contested.rows[0]?.contested ?? false,
      ugcExports,
      liveStageDemand: stageDemandMap.get(trackId) ?? {
        pollAppearances: 0,
        verifiedTicketVotes: 0,
        stageWins: 0,
        lastWonStage: null,
        lastWonAt: null,
      },
    });
    // Owner = this browser's artist profile (a label session on the same laptop does not hide the editor).
    return jsonOk({ ...body, extra: await trackExtra(trackId, (await ownsTrack(req, trackId)) !== null) });
  });
}
