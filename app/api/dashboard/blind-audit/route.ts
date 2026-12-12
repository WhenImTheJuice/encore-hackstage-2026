import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import {
  BlindAuditPairResponseSchema,
  BlindAuditSubmitRequestSchema,
  BlindAuditSubmitResponseSchema,
  GenreSchema,
  type BlindAuditSubmitResponse,
  type BlindAuditTrackReveal,
} from '@/shared/contracts';
import type { Genre, Language, Mood, SourceKind, VocalType } from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';
import { signAudioUrl } from '@/server/voting/service';
import {
  enforceRateLimit,
  guarded,
  jsonError,
  jsonOk,
  parseJsonBody,
  requireDashboard,
} from '@/server/voting/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type PairRow = {
  id: string;
  storage_key: string;
  duration_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  genre: Genre;
  moods: Mood[];
  language: Language;
  vocal: VocalType;
};

/**
 * GET /api/dashboard/blind-audit?genre=... : two different tracks of the same effective genre.
 * Never selects or returns artist name, title, vote counts or Wilson score.
 */
export async function GET(req: Request): Promise<Response> {
  return guarded('dashboard.blind-audit.get', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-blind-audit', 120, 60_000);
    if (limited) return limited;

    const rawGenre = new URL(req.url).searchParams.get('genre');
    let genre: Genre | null = null;
    if (rawGenre !== null && rawGenre !== '') {
      const g = GenreSchema.safeParse(rawGenre);
      if (!g.success) return jsonError(400, 'validation_failed', 'Gen invalid.');
      genre = g.data;
    }

    // Pick the genre (given, or the one with the most eligible tracks), then two random tracks of it.
    const pickedGenre =
      genre ??
      (
        await query<{ genre: Genre }>(
          `SELECT COALESCE(an.manual_genre_override, an.genre) AS genre
             FROM tracks t JOIN analyses an ON an.sha256 = t.sha256
            WHERE t.status = 'ready' AND t.moderation <> 'rejected'
            GROUP BY 1 HAVING count(*) >= 2
            ORDER BY random() LIMIT 1`,
          [],
        )
      ).rows[0]?.genre ??
      null;

    if (!pickedGenre) return jsonOk(BlindAuditPairResponseSchema.parse({ status: 'exhausted' }));

    const res = await query<PairRow>(
      `SELECT t.id, t.storage_key, t.duration_s, t.hook_start_s, t.hook_end_s,
              COALESCE(an.manual_genre_override, an.genre) AS genre,
              an.moods, an.language, an.vocal
         FROM tracks t
         JOIN analyses an ON an.sha256 = t.sha256
        WHERE t.status = 'ready'
          AND t.moderation <> 'rejected'
          AND COALESCE(an.manual_genre_override, an.genre) = $1
        ORDER BY (EXISTS (SELECT 1 FROM ar_blind_audits b WHERE b.track_a_id = t.id OR b.track_b_id = t.id)) ASC,
                 random()
        LIMIT 2`,
      [pickedGenre],
    );
    const [a, b] = res.rows;
    if (!a || !b) return jsonOk(BlindAuditPairResponseSchema.parse({ status: 'exhausted' }));

    const slot = async (slotName: 'A' | 'B', r: PairRow) => ({
      slot: slotName,
      trackId: r.id,
      audioUrl: await signAudioUrl(r.storage_key),
      hookStartS: Number(r.hook_start_s),
      hookEndS: Number(r.hook_end_s),
      durationS: r.duration_s === null ? Number(r.hook_end_s) : Number(r.duration_s),
      genre: r.genre,
      moods: r.moods.slice(0, 3),
      language: r.language,
      vocal: r.vocal,
    });

    return jsonOk(
      BlindAuditPairResponseSchema.parse({
        status: 'pair',
        genre: pickedGenre,
        trackA: await slot('A', a),
        trackB: await slot('B', b),
      }),
    );
  });
}

type RevealRow = {
  id: string;
  title: string;
  stage_name: string;
  source_kind: SourceKind;
  qualified: number;
  votes: number;
};

/** POST /api/dashboard/blind-audit : stores the verdicts, then reveals identities + audience data. */
export async function POST(req: Request): Promise<Response> {
  return guarded('dashboard.blind-audit.post', async () => {
    const gate = requireDashboard(req);
    if (!gate.ok) return gate.response;
    const limited = enforceRateLimit(req, 'dashboard-blind-audit', 120, 60_000);
    if (limited) return limited;
    const parsed = await parseJsonBody(req, BlindAuditSubmitRequestSchema);
    if (!parsed.ok) return parsed.response;
    const d = parsed.data;

    if (d.trackAId === d.trackBId) {
      return jsonError(400, 'validation_failed', 'Piesele comparate trebuie să fie diferite.');
    }
    if (d.preferredTrackId !== null && d.preferredTrackId !== d.trackAId && d.preferredTrackId !== d.trackBId) {
      return jsonError(400, 'validation_failed', 'Piesa preferată trebuie să fie A sau B.');
    }

    const result = await withTransaction<BlindAuditSubmitResponse | null>(async (client) => {
      const reveal = await client.query<RevealRow>(
        `SELECT t.id, t.title, ar.stage_name, t.source_kind,
                (SELECT count(*) FROM listens l WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL) AS qualified,
                (SELECT count(*) FROM votes v WHERE v.track_id = t.id) AS votes
           FROM tracks t JOIN artists ar ON ar.id = t.artist_id
          WHERE t.id = ANY($1::uuid[])`,
        [[d.trackAId, d.trackBId]],
      );
      const byId = new Map(reveal.rows.map((r) => [r.id, r]));
      const ra = byId.get(d.trackAId);
      const rb = byId.get(d.trackBId);
      if (!ra || !rb) return null;

      const ins = await client.query<{ id: string }>(
        `INSERT INTO ar_blind_audits
           (reviewer_label, track_a_id, track_b_id, verdict_a, verdict_b, preferred_track_id, notes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [d.reviewerLabel, d.trackAId, d.trackBId, d.verdictA, d.verdictB, d.preferredTrackId, d.notes || null],
      );
      const auditId = ins.rows[0]?.id;
      if (!auditId) throw new Error('blind audit insert returned no id');

      const auditLogId = await appendAuditLog(
        {
          actor: gate.auth.actor,
          action: 'blind_audit_submit',
          targetType: 'ar_blind_audit',
          targetId: auditId,
          details: {
            reviewerLabel: d.reviewerLabel,
            trackAId: d.trackAId,
            trackBId: d.trackBId,
            verdictA: d.verdictA,
            verdictB: d.verdictB,
            preferredTrackId: d.preferredTrackId,
          },
        },
        client,
      );

      const toReveal = (r: RevealRow, verdict: BlindAuditTrackReveal['verdict']): BlindAuditTrackReveal => {
        const qualified = Number(r.qualified);
        const votes = Math.min(qualified, Number(r.votes));
        return {
          trackId: r.id,
          artistName: r.stage_name,
          trackTitle: r.title,
          sourceKind: r.source_kind,
          wilsonScore: wilsonLowerBound(votes, qualified),
          qualifiedListens: qualified,
          votes,
          verdict,
        };
      };

      return {
        auditId,
        auditLogId,
        preferredTrackId: d.preferredTrackId,
        revealA: toReveal(ra, d.verdictA),
        revealB: toReveal(rb, d.verdictB),
      };
    });

    if (!result) return jsonError(404, 'not_found', 'Una dintre piese nu a fost găsită.');
    return jsonOk(BlindAuditSubmitResponseSchema.parse(result));
  });
}
