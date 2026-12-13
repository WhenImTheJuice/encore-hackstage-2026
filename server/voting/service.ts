/**
 * Voting domain service: blind feed selection, listen lifecycle, server-side qualification
 * and vote casting. All SQL is parameterised; time rules are evaluated on the DB server clock.
 */
import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { mergeLibrary } from '@/server/encore/library';
import { getEnv } from '@/server/env';
import { getStorage } from '@/server/storage';
import {
  FeedNextResponseSchema,
  VoteResponseSchema,
  type FeedNextResponse,
  type ListenProgressResponse,
  type ListenQualifyResponse,
  type ListenStartResponse,
  type VoteResponse,
} from '@/shared/contracts';
import { PLATFORM_LIMITS, type DataOrigin } from '@/shared/taxonomy';
import { pgErrorCode, ServiceError } from './errors';

export { ServiceError } from './errors';

const FALLBACK_CAPTION = 'Un moment din viață, pus pe muzică.';

/** Minimum qualified listens a track should have before it stops being prioritised. */
export function getMinListens(): number {
  const raw = Number(getEnv().MIN_LISTENS);
  return Number.isInteger(raw) && raw > 0 ? raw : PLATFORM_LIMITS.DEFAULT_MIN_LISTENS;
}

/** Short-lived signed GET URL for a stored object. */
export async function signAudioUrl(storageKey: string): Promise<string> {
  return getStorage().getSignedGetUrl(storageKey, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS);
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function voterOriginFromKind(kind: string): 'live_room' | 'ticket' {
  return kind === 'ticket' ? 'ticket' : 'live_room';
}

/* -------------------------------------------------------------------------- */
/* Blind feed                                                                 */
/* -------------------------------------------------------------------------- */

interface FeedRow {
  id: string;
  storage_key: string;
  duration_s: string | number | null;
  hook_start_s: string | number;
  hook_end_s: string | number;
  genre: string;
  moods: unknown;
  candidate_hooks: unknown;
  ugc_captions: unknown;
  eligible_total: string | number;
  caption_override: string | null;
}

function pickCaption(row: FeedRow): string {
  if (typeof row.caption_override === 'string' && row.caption_override.trim()) {
    return row.caption_override.trim().slice(0, PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS);
  }
  const hookStart = Number(row.hook_start_s);
  let best: { dist: number; caption: string } | null = null;
  if (Array.isArray(row.candidate_hooks)) {
    for (const h of row.candidate_hooks as Array<Record<string, unknown>>) {
      const caption = typeof h.life_moment_caption === 'string' ? h.life_moment_caption.trim() : '';
      const start = typeof h.start_s === 'number' ? h.start_s : Number.NaN;
      if (!caption) continue;
      const dist = Number.isFinite(start) ? Math.abs(start - hookStart) : Number.MAX_SAFE_INTEGER;
      if (!best || dist < best.dist) best = { dist, caption };
    }
  }
  if (best) return best.caption.slice(0, PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS);
  if (Array.isArray(row.ugc_captions)) {
    const first = (row.ugc_captions as unknown[]).find((c) => typeof c === 'string' && c.trim() !== '');
    if (typeof first === 'string') return first.trim().slice(0, PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS);
  }
  return FALLBACK_CAPTION;
}

/**
 * Picks a random unheard, unvoted, ready+approved track for the voter.
 * Tracks with fewer than MIN_LISTENS qualified listens are STRICTLY prioritised.
 * The response is validated with the strict blind schema (no artistName / trackTitle).
 */
export async function getNextBlindTrackForVoter(
  voterId: string,
  excludeIds: readonly string[] = [],
  preferGenres: readonly string[] = [],
  /** An artist listening as a fan never gets their own songs (no self-votes). */
  excludeArtistId: string | null = null,
): Promise<FeedNextResponse> {
  const voter = await query<{ kind: string }>('SELECT kind FROM voters WHERE id = $1', [voterId]);
  const voterRow = voter.rows[0];
  if (!voterRow) throw new ServiceError(401, 'unauthorized', 'Sesiune de votant invalidă.');
  const voterOrigin = voterOriginFromKind(voterRow.kind);

  const res = await query<FeedRow>(
    `SELECT t.id, t.storage_key, t.duration_s, t.hook_start_s, t.hook_end_s,
            COALESCE(a.manual_genre_override, a.genre) AS genre,
            a.moods, a.candidate_hooks, a.ugc_captions, t.caption_override,
            count(*) OVER () AS eligible_total
       FROM tracks t
       JOIN analyses a ON a.sha256 = t.sha256
      WHERE t.status = 'ready'
        AND t.moderation = 'approved'
        AND NOT EXISTS (SELECT 1 FROM listens l WHERE l.voter_id = $1 AND l.track_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM votes v WHERE v.voter_id = $1 AND v.track_id = t.id)
        AND NOT (t.id = ANY($2::uuid[]))
        AND ($5::uuid IS NULL OR t.artist_id <> $5::uuid)
      ORDER BY
        -- No genres picked: songs under MIN_LISTENS strictly first (new artists reach people).
        (cardinality($4::text[]) = 0
          AND (SELECT count(*) FROM listens ql WHERE ql.track_id = t.id AND ql.qualified_at IS NOT NULL) < $3) DESC,
        -- Genres picked: both boosts blend; picked genres come up ~4x more often, under-heard songs ~1.7x.
        random()
          * (CASE WHEN COALESCE(a.manual_genre_override, a.genre) = ANY($4::text[]) THEN 0.25 ELSE 1 END)
          * (CASE WHEN (SELECT count(*) FROM listens ql WHERE ql.track_id = t.id AND ql.qualified_at IS NOT NULL) < $3
                  THEN 0.6 ELSE 1 END)
      LIMIT 1`,
    [voterId, [...excludeIds], getMinListens(), [...preferGenres], excludeArtistId],
  );

  const row = res.rows[0];
  if (!row) {
    return FeedNextResponseSchema.parse({ status: 'exhausted', remaining: 0, voterOrigin });
  }

  const hookStartS = Number(row.hook_start_s);
  const hookEndS = Number(row.hook_end_s);
  const durationS = row.duration_s === null ? hookEndS : Number(row.duration_s);
  const moods = Array.isArray(row.moods) ? (row.moods as unknown[]).slice(0, 3) : [];

  return FeedNextResponseSchema.parse({
    status: 'track',
    item: {
      trackId: row.id,
      audioUrl: await signAudioUrl(row.storage_key),
      hookStartS,
      hookEndS,
      durationS,
      lifeMomentCaption: pickCaption(row),
      aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
      genre: row.genre,
      moods,
      qualifyAfterS: PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS,
    },
    remaining: Math.max(0, Number(row.eligible_total) - 1),
    voterOrigin,
  });
}

/* -------------------------------------------------------------------------- */
/* Listen lifecycle                                                           */
/* -------------------------------------------------------------------------- */

/**
 * UPSERT of the listen. `started_at` is the DB server time and is never overwritten
 * when the row already exists (replays / retries cannot reset the 10 s clock).
 */
export async function startListen(
  voterId: string,
  trackId: string,
  dataOrigin: DataOrigin,
): Promise<ListenStartResponse> {
  try {
    const res = await query<{ id: string; track_id: string; started_at: Date | string; qualified_at: Date | string | null }>(
      `INSERT INTO listens (voter_id, track_id, data_origin, started_at, audio_version)
       SELECT $1::uuid, t.id, $3, now(), t.audio_version
         FROM tracks t
        WHERE t.id = $2::uuid AND t.status = 'ready' AND t.moderation = 'approved'
       ON CONFLICT (voter_id, track_id)
       DO UPDATE SET data_origin = listens.data_origin
       RETURNING id, track_id, started_at, qualified_at`,
      [voterId, trackId, dataOrigin],
    );
    const row = res.rows[0];
    if (!row) throw new ServiceError(404, 'not_found', 'Piesa nu este disponibilă pentru ascultare.');
    return {
      listenId: row.id,
      trackId: row.track_id,
      startedAt: toIso(row.started_at),
      qualifyAfterS: PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS,
      alreadyQualified: row.qualified_at !== null,
    };
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    if (pgErrorCode(err) === '23503') {
      throw new ServiceError(401, 'unauthorized', 'Sesiune de votant invalidă.');
    }
    throw err;
  }
}

/**
 * Monotonic progress: dropped_at_s only grows, capped at min(15 s, fragment length);
 * `completed` is sticky once true.
 */
export async function reportListenProgress(
  voterId: string,
  trackId: string,
  droppedAtS: number,
  completed: boolean,
): Promise<ListenProgressResponse> {
  const res = await query<{ id: string; track_id: string; dropped_at_s: string | number; completed: boolean; qualified_at: Date | string | null }>(
    `UPDATE listens l
        SET dropped_at_s = GREATEST(
              l.dropped_at_s,
              LEAST(
                CASE WHEN $4::boolean THEN 1000000::numeric ELSE $3::numeric END,
                $5::numeric,
                t.hook_end_s - t.hook_start_s
              )
            ),
            completed = l.completed OR $4::boolean
       FROM tracks t
      WHERE t.id = l.track_id AND l.voter_id = $1 AND l.track_id = $2
      RETURNING l.id, l.track_id, l.dropped_at_s, l.completed, l.qualified_at`,
    [voterId, trackId, droppedAtS, completed, PLATFORM_LIMITS.HOOK_DURATION_SECONDS],
  );
  const row = res.rows[0];
  if (!row) throw new ServiceError(404, 'not_found', 'Ascultarea nu a fost pornită.');
  return {
    listenId: row.id,
    trackId: row.track_id,
    droppedAtS: Number(row.dropped_at_s),
    completed: row.completed,
    qualified: row.qualified_at !== null,
  };
}

/**
 * Qualifies the listen on the SERVER clock: now() - started_at must be >= 10 s,
 * otherwise 409. Idempotent for listens that are already qualified.
 */
export async function qualifyListen(voterId: string, trackId: string): Promise<ListenQualifyResponse> {
  const res = await query<{ id: string; track_id: string; qualified_at: Date | string; elapsed_s: string | number }>(
    `UPDATE listens
        SET qualified_at = COALESCE(qualified_at, now())
      WHERE voter_id = $1
        AND track_id = $2
        AND (qualified_at IS NOT NULL
             OR EXTRACT(EPOCH FROM (now() - started_at)) >= $3::numeric)
      RETURNING id, track_id, qualified_at,
                EXTRACT(EPOCH FROM (now() - started_at)) AS elapsed_s`,
    [voterId, trackId, PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS],
  );
  const row = res.rows[0];
  if (row) {
    return {
      listenId: row.id,
      trackId: row.track_id,
      qualifiedAt: toIso(row.qualified_at),
      elapsedS: Math.max(0, Number(row.elapsed_s)),
    };
  }

  const exists = await query<{ id: string }>(
    'SELECT id FROM listens WHERE voter_id = $1 AND track_id = $2',
    [voterId, trackId],
  );
  if (!exists.rows[0]) throw new ServiceError(404, 'not_found', 'Ascultarea nu a fost pornită.');
  throw new ServiceError(409, 'conflict', 'Trebuie să asculți minim 10 secunde reale înainte de vot.');
}

/* -------------------------------------------------------------------------- */
/* Voting                                                                     */
/* -------------------------------------------------------------------------- */

const NOT_QUALIFIED_MESSAGE = 'Trebuie să asculți minim 10 secunde reale înainte de vot.';
const DUPLICATE_VOTE_MESSAGE = 'Ai votat deja această piesă.';

/**
 * Casts a vote. Requires a qualified listen (409 otherwise) and a unique (voter, track);
 * only after the vote is stored are the artist name and title revealed.
 */
export async function castVote(
  voterId: string,
  trackId: string,
  dataOrigin: DataOrigin,
): Promise<VoteResponse> {
  let voteId: string;
  try {
    const ins = await query<{ id: string }>(
      `INSERT INTO votes (voter_id, track_id, data_origin)
       SELECT l.voter_id, l.track_id, $3
         FROM listens l
        WHERE l.voter_id = $1 AND l.track_id = $2 AND l.qualified_at IS NOT NULL
       RETURNING id`,
      [voterId, trackId, dataOrigin],
    );
    const row = ins.rows[0];
    if (!row) throw new ServiceError(409, 'conflict', NOT_QUALIFIED_MESSAGE);
    voteId = row.id;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    const code = pgErrorCode(err);
    if (code === '23505') throw new ServiceError(409, 'conflict', DUPLICATE_VOTE_MESSAGE);
    if (code === '23514') throw new ServiceError(409, 'conflict', NOT_QUALIFIED_MESSAGE);
    throw err;
  }

  await appendAuditLog({
    actor: `voter:${voterId}`,
    action: 'vote_cast',
    targetType: 'track',
    targetId: trackId,
    details: { voteId, dataOrigin },
  });

  const reveal = await query<{ id: string; title: string; source_kind: string; stage_name: string }>(
    `SELECT t.id, t.title, t.source_kind, a.stage_name
       FROM tracks t
       JOIN artists a ON a.id = t.artist_id
      WHERE t.id = $1`,
    [trackId],
  );
  const r = reveal.rows[0];
  if (!r) throw new ServiceError(404, 'not_found', 'Piesa nu există.');

  return VoteResponseSchema.parse({
    voteId,
    trackId: r.id,
    voted: true,
    artistName: r.stage_name,
    trackTitle: r.title,
    sourceKind: r.source_kind,
  });
}

/* -------------------------------------------------------------------------- */
/* Fan identity upgrade merge (anonymous live_room -> verified ticket)        */
/* -------------------------------------------------------------------------- */

const MAX_PLAY_HISTORY_ROWS = 50;

/**
 * Preserves a fan's library, profile cosmetics, followed artists, and listening
 * history when upgrading from an anonymous `live_room` voterId to a `ticket` voterId.
 */
export async function mergeFanIdentityOnUpgrade(
  oldVoterId: string | null | undefined,
  newVoterId: string,
): Promise<void> {
  if (!oldVoterId || oldVoterId === newVoterId) return;

  await mergeLibrary(oldVoterId, newVoterId);

  await withTransaction(async (client) => {
    // 1. Copy fan profile cosmetics without overwriting already-customized destination fields.
    await client.query(
      `INSERT INTO fan_profiles (voter_id, display_name, avatar_color, favorite_genres, updated_at)
       SELECT $2::uuid, display_name, avatar_color, favorite_genres, now()
         FROM fan_profiles
        WHERE voter_id = $1::uuid
       ON CONFLICT (voter_id) DO UPDATE
         SET display_name = COALESCE(fan_profiles.display_name, EXCLUDED.display_name),
             avatar_color = CASE
               WHEN fan_profiles.avatar_color = 'pink' THEN EXCLUDED.avatar_color
               ELSE fan_profiles.avatar_color
             END,
             favorite_genres = CASE
               WHEN jsonb_array_length(fan_profiles.favorite_genres) = 0 THEN EXCLUDED.favorite_genres
               ELSE fan_profiles.favorite_genres
             END,
             updated_at = now()`,
      [oldVoterId, newVoterId],
    );
    await client.query('DELETE FROM fan_profiles WHERE voter_id = $1::uuid', [oldVoterId]);

    // 2. Carry over followed artists and clear old anonymous rows to avoid double-counting followers.
    await client.query(
      `INSERT INTO artist_follows (voter_id, artist_id, created_at)
       SELECT $2::uuid, artist_id, created_at
         FROM artist_follows
        WHERE voter_id = $1::uuid
       ON CONFLICT (voter_id, artist_id) DO NOTHING`,
      [oldVoterId, newVoterId],
    );
    await client.query('DELETE FROM artist_follows WHERE voter_id = $1::uuid', [oldVoterId]);

    // 3. Reassign play history to the upgraded ticket voter and enforce the 50-row cap.
    await client.query(
      `UPDATE play_history
          SET voter_id = $2::uuid
        WHERE voter_id = $1::uuid`,
      [oldVoterId, newVoterId],
    );
    await client.query(
      `DELETE FROM play_history
        WHERE voter_id = $1::uuid
          AND id NOT IN (
            SELECT id
              FROM play_history
             WHERE voter_id = $1::uuid
             ORDER BY played_at DESC
             LIMIT $2
          )`,
      [newVoterId, MAX_PLAY_HISTORY_ROWS],
    );
  });
}
