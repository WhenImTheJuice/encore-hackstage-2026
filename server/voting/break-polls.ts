/**
 * Break Takeover live polls domain service.
 *
 * Responsibilities:
 * - 500ms anti-spike coalescing snapshot cache per stage (10k req/s hits memory, not PostgreSQL).
 * - Atomic auto-close of expired active polls with deterministic tie-breaking
 *   (1) ticket votes DESC, (2) Wilson lower bound DESC, (3) slot_order ASC.
 * - Ticket-only voting enforced in both service layer and PostgreSQL trigger.
 * - Viewer enrichment (hasTicket, hasVoted, votedOptionId, earlyScoutWon) + 300s signed audio previews.
 * - Closed-loop Live Stage Demand & Break Takeover metrics queries.
 * - Demo ticket lookup against hashed `ticket_codes`.
 */
import { createHash } from 'node:crypto';
import type { QueryResultRow } from 'pg';
import { query, withTransaction, type Queryable } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { hashTicketCode } from '@/server/security/hash';
import { getStorage } from '@/server/storage';
import {
  ActiveBreakPollResponseSchema,
  BreakPollViewSchema,
  CastBreakVoteResponseSchema,
  CloseBreakPollResponseSchema,
  DemoTicketResponseSchema,
  LiveStageDemandSchema,
  type ActiveBreakPollResponse,
  type BreakPollOptionView,
  type BreakPollView,
  type CastBreakVoteResponse,
  type CloseBreakPollResponse,
  type CreateBreakPollRequest,
  type DemoTicketResponse,
  type LiveStageDemand,
} from '@/shared/contracts';
import {
  BREAK_STAGE_NAMES,
  PLATFORM_LIMITS,
  isGenre,
  isMood,
  type BreakPollStatus,
  type BreakStageName,
  type Genre,
  type Mood,
} from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';
import { pgErrorCode, ServiceError } from './errors';

const SNAPSHOT_CACHE_TTL_MS = 500;
const DEMO_TICKET_COUNT = 50;
const DEMO_TICKET_NOTE = 'Utilitar demo pentru scanare rapidă la stand.';
const TICKET_REQUIRED_MESSAGE =
  'TICKET_REQUIRED: Scanează biletul de festival pentru a vota în pauză.';
const DUPLICATE_BREAK_VOTE_MESSAGE = 'Ai votat deja în această rundă de pauză.';
const POLL_CLOSED_MESSAGE = 'Sondajul de pauză s-a încheiat deja.';

/* -------------------------------------------------------------------------- */
/* Snapshot & 500ms Anti-Spike Coalescing Cache                               */
/* -------------------------------------------------------------------------- */

export interface StagePollSnapshot {
  stageName: BreakStageName;
  poll: BreakPollView | null;
  lastClosedPoll: BreakPollView | null;
}

export interface SnapshotResult {
  snapshot: StagePollSnapshot;
  etag: string;
  cacheHit: boolean;
}

interface StageCacheEntry {
  expiresAtMs: number;
  etag: string;
  data: StagePollSnapshot;
  inflight?: Promise<{ snapshot: StagePollSnapshot; etag: string }>;
}

interface GlobalBreakPollCache {
  entries: Map<BreakStageName, StageCacheEntry>;
  generation: Map<BreakStageName, number>;
}

type GlobalWithBreakPollCache = typeof globalThis & {
  __hackstageBreakPollCache?: GlobalBreakPollCache;
};

function getCacheStore(): GlobalBreakPollCache {
  const g = globalThis as GlobalWithBreakPollCache;
  if (!g.__hackstageBreakPollCache) {
    g.__hackstageBreakPollCache = {
      entries: new Map(),
      generation: new Map(),
    };
  }
  return g.__hackstageBreakPollCache;
}

function getStageGeneration(stageName: BreakStageName): number {
  return getCacheStore().generation.get(stageName) ?? 0;
}

function bumpStageGeneration(stageName: BreakStageName): void {
  const store = getCacheStore();
  store.generation.set(stageName, (store.generation.get(stageName) ?? 0) + 1);
}

/**
 * Invalidates the 500ms anti-spike cache immediately upon state transitions
 * (poll create, poll close, or vote cast).
 */
export function invalidateBreakPollCache(stageName?: BreakStageName): void {
  const store = getCacheStore();
  if (stageName) {
    bumpStageGeneration(stageName);
    store.entries.delete(stageName);
    return;
  }
  for (const name of BREAK_STAGE_NAMES) {
    bumpStageGeneration(name);
  }
  store.entries.clear();
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toMs(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

function computeSnapshotEtag(snapshot: StagePollSnapshot): string {
  const summarize = (p: BreakPollView | null) =>
    p
      ? {
          id: p.id,
          status: p.status,
          endsAt: p.endsAt,
          closedAt: p.closedAt,
          totalVotes: p.totalVotes,
          winnerTrackId: p.winnerTrackId,
          options: p.options.map((o) => `${o.id}:${o.votes}`),
        }
      : null;

  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        stageName: snapshot.stageName,
        poll: summarize(snapshot.poll),
        lastClosedPoll: summarize(snapshot.lastClosedPoll),
      }),
      'utf8',
    )
    .digest('hex')
    .slice(0, 24);

  return `"bp-${digest}"`;
}

function refreshPollClock(poll: BreakPollView | null, nowMs: number): BreakPollView | null {
  if (!poll) return null;
  const endsAtMs = Date.parse(poll.endsAt);
  const startsAtMs = Date.parse(poll.startsAt);
  const remainingMs = poll.status === 'active' ? Math.max(0, Math.round(endsAtMs - nowMs)) : 0;
  const endRefMs = poll.closedAt ? Date.parse(poll.closedAt) : Math.min(nowMs, endsAtMs);
  const elapsedMinutes = Math.max(1 / 60, (endRefMs - startsAtMs) / 60_000);
  const votesPerMinute =
    poll.totalVotes > 0 ? Number((poll.totalVotes / elapsedMinutes).toFixed(1)) : 0;

  return {
    ...poll,
    remainingMs,
    serverNow: new Date(nowMs).toISOString(),
    votesPerMinute,
  };
}

function refreshSnapshotClock(snapshot: StagePollSnapshot, nowMs: number): StagePollSnapshot {
  return {
    stageName: snapshot.stageName,
    poll: refreshPollClock(snapshot.poll, nowMs),
    lastClosedPoll: refreshPollClock(snapshot.lastClosedPoll, nowMs),
  };
}

/** Checks RFC 7232 If-None-Match header (supports weak prefix and comma-separated lists). */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed.split(',').some((candidate) => normalize(candidate) === target);
}

/* -------------------------------------------------------------------------- */
/* Internal DB Row Types & View Builders                                      */
/* -------------------------------------------------------------------------- */

interface BreakPollRow extends QueryResultRow {
  id: string;
  stage_name: BreakStageName;
  question: string;
  outgoing_vibe: string;
  incoming_vibe: string;
  sponsor_label: string | null;
  ai_generated_rationale: boolean;
  ai_provider: string;
  status: BreakPollStatus;
  duration_s: number;
  starts_at: Date;
  ends_at: Date;
  closed_at: Date | null;
  winner_track_id: string | null;
  created_by: string;
  created_at: Date;
}

interface BreakPollOptionRow extends QueryResultRow {
  id: string;
  poll_id: string;
  track_id: string;
  slot_order: number;
  is_wildcard: boolean;
  ai_transition_note: string;
  title: string;
  stage_name: string;
  storage_key: string;
  hook_start_s: number;
  hook_end_s: number;
  genre: string | null;
  manual_genre_override: string | null;
  moods: unknown;
  poll_votes: number;
  qualified_listens: number;
  track_votes: number;
}

function parseOptionGenre(row: BreakPollOptionRow): Genre {
  if (isGenre(row.manual_genre_override)) return row.manual_genre_override;
  if (isGenre(row.genre)) return row.genre;
  return 'altele';
}

function parseOptionMoods(raw: unknown): Mood[] {
  if (Array.isArray(raw)) {
    const valid = raw.filter((m): m is Mood => isMood(m));
    const unique = Array.from(new Set(valid)).slice(0, 3);
    if (unique.length > 0) return unique;
  }
  return ['energic'];
}

async function fetchOptionsForPoll(
  pollId: string,
  client?: Queryable,
): Promise<BreakPollOptionRow[]> {
  const { rows } = await query<BreakPollOptionRow>(
    `SELECT o.id,
            o.poll_id,
            o.track_id,
            o.slot_order,
            o.is_wildcard,
            o.ai_transition_note,
            t.title,
            ar.stage_name,
            t.storage_key,
            t.hook_start_s,
            t.hook_end_s,
            an.genre,
            an.manual_genre_override,
            an.moods,
            COALESCE(bv.poll_votes, 0) AS poll_votes,
            COALESCE(ql.qualified_listens, 0) AS qualified_listens,
            COALESCE(tv.track_votes, 0) AS track_votes
       FROM break_poll_options o
       JOIN tracks t ON t.id = o.track_id
       JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN analyses an ON an.sha256 = t.sha256
       LEFT JOIN (
         SELECT option_id, count(*) AS poll_votes
           FROM break_poll_votes
          WHERE poll_id = $1
          GROUP BY option_id
       ) bv ON bv.option_id = o.id
       LEFT JOIN (
         SELECT track_id, count(*) AS qualified_listens
           FROM listens
          WHERE qualified_at IS NOT NULL
          GROUP BY track_id
       ) ql ON ql.track_id = o.track_id
       LEFT JOIN (
         SELECT track_id, count(*) AS track_votes
           FROM votes
          GROUP BY track_id
       ) tv ON tv.track_id = o.track_id
      WHERE o.poll_id = $1
      ORDER BY o.slot_order ASC`,
    [pollId],
    client,
  );
  return rows;
}

async function buildBreakPollView(
  poll: BreakPollRow,
  optionRows: readonly BreakPollOptionRow[],
  signPreviews = true,
): Promise<BreakPollView> {
  const nowMs = Date.now();
  const totalVotes = optionRows.reduce((sum, r) => sum + Number(r.poll_votes ?? 0), 0);
  const storage = signPreviews ? getStorage() : null;

  const options: BreakPollOptionView[] = await Promise.all(
    optionRows.map(async (row) => {
      const votes = Math.max(0, Number(row.poll_votes ?? 0));
      const qualifiedListens = Math.max(0, Number(row.qualified_listens ?? 0));
      const trackVotes = Math.min(qualifiedListens, Math.max(0, Number(row.track_votes ?? 0)));
      const wilsonScore = wilsonLowerBound(trackVotes, qualifiedListens);
      const percentage = totalVotes > 0 ? Number(((votes / totalVotes) * 100).toFixed(1)) : 0;
      const hookStartS = Math.max(0, Number(row.hook_start_s ?? 0));
      const hookEndS = Math.max(hookStartS + 1, Number(row.hook_end_s ?? hookStartS + 15));

      let previewUrl: string | null = null;
      if (storage && row.storage_key) {
        try {
          previewUrl = await storage.getSignedGetUrl(
            row.storage_key,
            PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS,
          );
        } catch {
          previewUrl = null;
        }
      }

      return {
        id: row.id,
        trackId: row.track_id,
        slotOrder: Number(row.slot_order),
        title: row.title,
        artistName: row.stage_name,
        genre: parseOptionGenre(row),
        moods: parseOptionMoods(row.moods),
        hookStartS,
        hookEndS,
        previewUrl,
        isWildcard: Boolean(row.is_wildcard),
        aiTransitionNote: row.ai_transition_note,
        votes,
        percentage,
        wilsonScore,
      };
    }),
  );

  const startsAtMs = toMs(poll.starts_at);
  const endsAtMs = toMs(poll.ends_at);
  const closedAtMs = poll.closed_at ? toMs(poll.closed_at) : null;
  const remainingMs = poll.status === 'active' ? Math.max(0, Math.round(endsAtMs - nowMs)) : 0;
  const endRefMs = closedAtMs ?? Math.min(nowMs, endsAtMs);
  const elapsedMinutes = Math.max(1 / 60, (endRefMs - startsAtMs) / 60_000);
  const votesPerMinute = totalVotes > 0 ? Number((totalVotes / elapsedMinutes).toFixed(1)) : 0;

  return BreakPollViewSchema.parse({
    id: poll.id,
    stageName: poll.stage_name,
    question: poll.question,
    outgoingVibe: poll.outgoing_vibe,
    incomingVibe: poll.incoming_vibe,
    sponsorLabel: poll.sponsor_label,
    aiGeneratedRationale: Boolean(poll.ai_generated_rationale),
    aiProvider: poll.ai_provider,
    aiLabel: PLATFORM_LIMITS.AI_GENERATED_LABEL,
    status: poll.status,
    durationS: Number(poll.duration_s),
    startsAt: toIso(poll.starts_at),
    endsAt: toIso(poll.ends_at),
    closedAt: poll.closed_at ? toIso(poll.closed_at) : null,
    remainingMs,
    serverNow: new Date(nowMs).toISOString(),
    totalVotes,
    votesPerMinute,
    winnerTrackId: poll.winner_track_id,
    options,
  });
}

async function loadBreakPollById(pollId: string): Promise<BreakPollView> {
  const pollRes = await query<BreakPollRow>(
    `SELECT id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
            ai_generated_rationale, ai_provider, status, duration_s,
            starts_at, ends_at, closed_at, winner_track_id, created_by, created_at
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const poll = pollRes.rows[0];
  if (!poll) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }
  const optionRows = await fetchOptionsForPoll(poll.id);
  return buildBreakPollView(poll, optionRows, true);
}

/* -------------------------------------------------------------------------- */
/* Deterministic Tie-Break & Poll Closing                                     */
/* -------------------------------------------------------------------------- */

export type TieBreakReason = 'votes' | 'wilson' | 'slot_order' | 'none';

interface RankedOption {
  optionId: string;
  trackId: string;
  slotOrder: number;
  votes: number;
  wilsonScore: number;
}

function rankOptionsDeterministically(rows: readonly BreakPollOptionRow[]): {
  winnerTrackId: string | null;
  tieBreakUsed: TieBreakReason;
  ranked: RankedOption[];
} {
  const ranked: RankedOption[] = rows.map((r) => {
    const qualified = Math.max(0, Number(r.qualified_listens ?? 0));
    const trackVotes = Math.min(qualified, Math.max(0, Number(r.track_votes ?? 0)));
    return {
      optionId: r.id,
      trackId: r.track_id,
      slotOrder: Number(r.slot_order),
      votes: Math.max(0, Number(r.poll_votes ?? 0)),
      wilsonScore: wilsonLowerBound(trackVotes, qualified),
    };
  });

  ranked.sort(
    (a, b) =>
      b.votes - a.votes ||
      b.wilsonScore - a.wilsonScore ||
      a.slotOrder - b.slotOrder,
  );

  const first = ranked[0];
  if (!first) {
    return { winnerTrackId: null, tieBreakUsed: 'none', ranked };
  }

  const second = ranked[1];
  if (!second) {
    return {
      winnerTrackId: first.trackId,
      tieBreakUsed: first.votes > 0 ? 'votes' : 'none',
      ranked,
    };
  }

  let tieBreakUsed: TieBreakReason;
  if (first.votes > second.votes) {
    tieBreakUsed = 'votes';
  } else if (first.wilsonScore > second.wilsonScore) {
    tieBreakUsed = 'wilson';
  } else {
    tieBreakUsed = 'slot_order';
  }

  return { winnerTrackId: first.trackId, tieBreakUsed, ranked };
}

/**
 * Atomically closes a break poll with row-level `FOR UPDATE` locking and
 * deterministic tie-breaking: (1) votes DESC, (2) wilsonScore DESC, (3) slot_order ASC.
 * Idempotent if the poll is already closed.
 */
export async function closeBreakPoll(
  pollId: string,
  actor: string,
): Promise<CloseBreakPollResponse> {
  const outcome = await withTransaction(async (client) => {
    const lockRes = await query<BreakPollRow>(
      `SELECT id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
              ai_generated_rationale, ai_provider, status, duration_s,
              starts_at, ends_at, closed_at, winner_track_id, created_by, created_at
         FROM break_polls
        WHERE id = $1
        FOR UPDATE`,
      [pollId],
      client,
    );
    const poll = lockRes.rows[0];
    if (!poll) {
      throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
    }
    if (poll.status === 'cancelled') {
      throw new ServiceError(409, 'conflict', 'Sondajul de pauză a fost anulat.');
    }

    const optionRows = await fetchOptionsForPoll(poll.id, client);
    const { winnerTrackId, tieBreakUsed, ranked } = rankOptionsDeterministically(optionRows);

    if (poll.status === 'closed') {
      return {
        poll,
        optionRows,
        winnerTrackId: poll.winner_track_id,
        tieBreakUsed: poll.winner_track_id ? tieBreakUsed : ('none' as TieBreakReason),
        wasAlreadyClosed: true,
      };
    }

    const updateRes = await query<BreakPollRow>(
      `UPDATE break_polls
          SET status = 'closed',
              closed_at = now(),
              winner_track_id = $2
        WHERE id = $1
        RETURNING id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
                  ai_generated_rationale, ai_provider, status, duration_s,
                  starts_at, ends_at, closed_at, winner_track_id, created_by, created_at`,
      [poll.id, winnerTrackId],
      client,
    );
    const closedPoll = updateRes.rows[0]!;

    await appendAuditLog(
      {
        actor,
        action: 'break_poll_closed',
        targetType: 'break_poll',
        targetId: poll.id,
        details: {
          stageName: poll.stage_name,
          winnerTrackId,
          tieBreakUsed,
          totalVotes: ranked.reduce((sum, item) => sum + item.votes, 0),
          topTwo: ranked.slice(0, 2).map((item) => ({
            trackId: item.trackId,
            votes: item.votes,
            wilsonScore: Number(item.wilsonScore.toFixed(4)),
            slotOrder: item.slotOrder,
          })),
        },
      },
      client,
    );

    return {
      poll: closedPoll,
      optionRows,
      winnerTrackId,
      tieBreakUsed,
      wasAlreadyClosed: false,
    };
  });

  if (!outcome.wasAlreadyClosed) {
    invalidateBreakPollCache(outcome.poll.stage_name);
  }

  const pollView = await buildBreakPollView(outcome.poll, outcome.optionRows, true);
  return CloseBreakPollResponseSchema.parse({
    poll: pollView,
    winnerTrackId: outcome.winnerTrackId,
    tieBreakUsed: outcome.tieBreakUsed,
  });
}

async function autoCloseExpiredPollsForStage(stageName: BreakStageName): Promise<boolean> {
  const expired = await query<{ id: string }>(
    `SELECT id
       FROM break_polls
      WHERE stage_name = $1
        AND status = 'active'
        AND ends_at <= now()`,
    [stageName],
  );
  if (expired.rows.length === 0) return false;

  for (const row of expired.rows) {
    try {
      await closeBreakPoll(row.id, 'system:auto-close');
    } catch (err) {
      // Ignore if another concurrent request already closed/cancelled it.
      if (!(err instanceof ServiceError && err.status === 409)) {
        throw err;
      }
    }
  }
  return true;
}

/* -------------------------------------------------------------------------- */
/* Snapshot Loader + Coalescing Cache API                                     */
/* -------------------------------------------------------------------------- */

async function loadStagePollSnapshot(
  stageName: BreakStageName,
): Promise<{ snapshot: StagePollSnapshot; etag: string }> {
  await autoCloseExpiredPollsForStage(stageName);

  const [activeRes, closedRes] = await Promise.all([
    query<BreakPollRow>(
      `SELECT id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
              ai_generated_rationale, ai_provider, status, duration_s,
              starts_at, ends_at, closed_at, winner_track_id, created_by, created_at
         FROM break_polls
        WHERE stage_name = $1
          AND status = 'active'
        ORDER BY starts_at DESC
        LIMIT 1`,
      [stageName],
    ),
    query<BreakPollRow>(
      `SELECT id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
              ai_generated_rationale, ai_provider, status, duration_s,
              starts_at, ends_at, closed_at, winner_track_id, created_by, created_at
         FROM break_polls
        WHERE stage_name = $1
          AND status = 'closed'
        ORDER BY closed_at DESC NULLS LAST, ends_at DESC
        LIMIT 1`,
      [stageName],
    ),
  ]);

  const activeRow = activeRes.rows[0] ?? null;
  const closedRow = closedRes.rows[0] ?? null;

  const [poll, lastClosedPoll] = await Promise.all([
    activeRow
      ? fetchOptionsForPoll(activeRow.id).then((opts) => buildBreakPollView(activeRow, opts, true))
      : Promise.resolve(null),
    closedRow
      ? fetchOptionsForPoll(closedRow.id).then((opts) => buildBreakPollView(closedRow, opts, true))
      : Promise.resolve(null),
  ]);

  const snapshot: StagePollSnapshot = {
    stageName,
    poll,
    lastClosedPoll,
  };
  const etag = computeSnapshotEtag(snapshot);
  return { snapshot, etag };
}

/**
 * Returns the stage's current Break Poll snapshot through the 500ms anti-spike coalescing cache.
 * Concurrent callers share a single DB read; subsequent callers within 500ms hit memory.
 */
export async function getBreakPollSnapshot(
  stageName: BreakStageName,
): Promise<SnapshotResult> {
  const store = getCacheStore();
  const now = Date.now();
  const existing = store.entries.get(stageName);

  const cachedActiveExpired =
    existing?.data.poll !== null &&
    existing?.data.poll !== undefined &&
    existing.data.poll.status === 'active' &&
    Date.parse(existing.data.poll.endsAt) <= now;

  if (existing && existing.expiresAtMs > now && !cachedActiveExpired) {
    return {
      snapshot: refreshSnapshotClock(existing.data, now),
      etag: existing.etag,
      cacheHit: true,
    };
  }

  if (existing?.inflight) {
    const coalesced = await existing.inflight;
    return {
      snapshot: refreshSnapshotClock(coalesced.snapshot, Date.now()),
      etag: coalesced.etag,
      cacheHit: true,
    };
  }

  const genAtStart = getStageGeneration(stageName);
  const inflight = loadStagePollSnapshot(stageName);

  store.entries.set(stageName, {
    expiresAtMs: 0,
    etag: existing?.etag ?? '',
    data: existing?.data ?? { stageName, poll: null, lastClosedPoll: null },
    inflight,
  });

  try {
    const loaded = await inflight;
    if (getStageGeneration(stageName) === genAtStart) {
      store.entries.set(stageName, {
        expiresAtMs: Date.now() + SNAPSHOT_CACHE_TTL_MS,
        etag: loaded.etag,
        data: loaded.snapshot,
      });
    } else {
      const current = store.entries.get(stageName);
      if (current?.inflight === inflight) {
        store.entries.delete(stageName);
      }
    }
    return {
      snapshot: loaded.snapshot,
      etag: loaded.etag,
      cacheHit: false,
    };
  } catch (err) {
    const current = store.entries.get(stageName);
    if (current?.inflight === inflight) {
      store.entries.delete(stageName);
    }
    throw err;
  }
}

/* -------------------------------------------------------------------------- */
/* Poll Creation                                                              */
/* -------------------------------------------------------------------------- */

export async function createBreakPoll(
  input: CreateBreakPollRequest,
  actor: string,
): Promise<BreakPollView> {
  const uniqueTracks = new Set(input.options.map((o) => o.trackId));
  if (uniqueTracks.size !== input.options.length) {
    throw new ServiceError(
      400,
      'validation_failed',
      'Opțiunile sondajului trebuie să conțină piese distincte.',
    );
  }
  const uniqueSlots = new Set(input.options.map((o) => o.slotOrder));
  if (uniqueSlots.size !== input.options.length) {
    throw new ServiceError(
      400,
      'validation_failed',
      'Pozițiile (slotOrder) ale opțiunilor trebuie să fie unice.',
    );
  }

  await autoCloseExpiredPollsForStage(input.stageName);

  const trackIds = input.options.map((o) => o.trackId);

  let createdPollId: string;
  try {
    createdPollId = await withTransaction(async (client) => {
      const existingActive = await query<{ id: string; ends_at: Date }>(
        `SELECT id, ends_at
           FROM break_polls
          WHERE stage_name = $1
            AND status = 'active'
          FOR UPDATE`,
        [input.stageName],
        client,
      );
      const running = existingActive.rows[0];
      if (running) {
        if (running.ends_at.getTime() > Date.now()) {
          throw new ServiceError(
            409,
            'conflict',
            'Există deja un sondaj activ pe această scenă. Închide-l înainte de a porni altul.',
          );
        }
        // Expired right after auto-close check: finalize inline cleanly.
        const expiredOpts = await fetchOptionsForPoll(running.id, client);
        const { winnerTrackId, tieBreakUsed } = rankOptionsDeterministically(expiredOpts);
        await query(
          `UPDATE break_polls
              SET status = 'closed', closed_at = now(), winner_track_id = $2
            WHERE id = $1`,
          [running.id, winnerTrackId],
          client,
        );
        await appendAuditLog(
          {
            actor: 'system:auto-close',
            action: 'break_poll_closed',
            targetType: 'break_poll',
            targetId: running.id,
            details: { stageName: input.stageName, winnerTrackId, tieBreakUsed },
          },
          client,
        );
      }

      const approvedRes = await query<{ id: string }>(
        `SELECT id
           FROM tracks
          WHERE id = ANY($1::uuid[])
            AND status = 'ready'
            AND moderation = 'approved'`,
        [trackIds],
        client,
      );
      if (approvedRes.rows.length !== trackIds.length) {
        throw new ServiceError(
          400,
          'validation_failed',
          'Toate piesele selectate trebuie să fie aprobate și analizate (status ready).',
        );
      }

      const pollInsert = await query<{ id: string }>(
        `INSERT INTO break_polls (
           stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
           ai_generated_rationale, ai_provider, status, duration_s,
           starts_at, ends_at, created_by
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, 'active', $8::int,
           now(), now() + make_interval(secs => $8::int), $9
         )
         RETURNING id`,
        [
          input.stageName,
          input.question,
          input.outgoingVibe,
          input.incomingVibe,
          input.sponsorLabel ?? null,
          input.aiGeneratedRationale,
          input.aiProvider,
          input.durationS,
          actor,
        ],
        client,
      );
      const pollId = pollInsert.rows[0]?.id;
      if (!pollId) {
        throw new Error('break_polls insert returned no id');
      }

      const sortedOptions = [...input.options].sort((a, b) => a.slotOrder - b.slotOrder);
      for (const opt of sortedOptions) {
        await query(
          `INSERT INTO break_poll_options (poll_id, track_id, slot_order, is_wildcard, ai_transition_note)
           VALUES ($1, $2, $3, $4, $5)`,
          [pollId, opt.trackId, opt.slotOrder, opt.isWildcard, opt.aiTransitionNote],
          client,
        );
      }

      await appendAuditLog(
        {
          actor,
          action: 'break_poll_created',
          targetType: 'break_poll',
          targetId: pollId,
          details: {
            stageName: input.stageName,
            durationS: input.durationS,
            breakMinutes: input.breakMinutes,
            optionCount: sortedOptions.length,
            trackIds,
            aiGeneratedRationale: input.aiGeneratedRationale,
            aiProvider: input.aiProvider,
          },
        },
        client,
      );

      return pollId;
    });
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    if (pgErrorCode(err) === '23505') {
      throw new ServiceError(
        409,
        'conflict',
        'Există deja un sondaj activ pe această scenă. Închide-l înainte de a porni altul.',
      );
    }
    throw err;
  }

  invalidateBreakPollCache(input.stageName);
  return loadBreakPollById(createdPollId);
}

/* -------------------------------------------------------------------------- */
/* Ticket-Gated Break Voting                                                  */
/* -------------------------------------------------------------------------- */

export interface BreakVoteActor {
  voterId: string;
  kind: 'ticket' | 'live_room' | 'seed';
}

export async function castBreakVote(
  pollId: string,
  optionId: string,
  voter: BreakVoteActor,
): Promise<CastBreakVoteResponse> {
  if (voter.kind !== 'ticket') {
    throw new ServiceError(403, 'ticket_required', TICKET_REQUIRED_MESSAGE);
  }

  const pollMetaRes = await query<{
    id: string;
    stage_name: BreakStageName;
    status: BreakPollStatus;
    ends_at: Date;
  }>(
    `SELECT id, stage_name, status, ends_at
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const pollMeta = pollMetaRes.rows[0];
  if (!pollMeta) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }

  if (pollMeta.status === 'active' && pollMeta.ends_at.getTime() <= Date.now()) {
    await closeBreakPoll(pollMeta.id, 'system:auto-close');
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.status !== 'active') {
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }

  let voteId: string;
  try {
    const ins = await query<{ id: string }>(
      `INSERT INTO break_poll_votes (poll_id, option_id, voter_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [pollId, optionId, voter.voterId],
    );
    const row = ins.rows[0];
    if (!row) {
      throw new Error('break_poll_votes insert returned no id');
    }
    voteId = row.id;
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    const code = pgErrorCode(err);
    const msg = err instanceof Error ? err.message : '';
    if (code === '23505') {
      throw new ServiceError(409, 'conflict', DUPLICATE_BREAK_VOTE_MESSAGE);
    }
    if (code === '23514') {
      if (/ticket/i.test(msg)) {
        throw new ServiceError(403, 'ticket_required', TICKET_REQUIRED_MESSAGE);
      }
      if (/closed|expired/i.test(msg)) {
        throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
      }
      throw new ServiceError(
        400,
        'validation_failed',
        'Opțiunea selectată nu aparține acestui sondaj.',
      );
    }
    if (code === '23503') {
      throw new ServiceError(
        400,
        'validation_failed',
        'Opțiunea sau sesiunea de votant este invalidă.',
      );
    }
    throw err;
  }

  await appendAuditLog({
    actor: `voter:${voter.voterId}`,
    action: 'break_poll_vote_cast',
    targetType: 'break_poll',
    targetId: pollId,
    details: {
      voteId,
      optionId,
      stageName: pollMeta.stage_name,
    },
  });

  invalidateBreakPollCache(pollMeta.stage_name);
  const updatedPoll = await loadBreakPollById(pollId);

  return CastBreakVoteResponseSchema.parse({
    pollId,
    optionId,
    totalVotes: updatedPoll.totalVotes,
    poll: updatedPoll,
  });
}

/* -------------------------------------------------------------------------- */
/* Viewer Enrichment                                                          */
/* -------------------------------------------------------------------------- */

export interface ActivePollForViewerResult {
  response: ActiveBreakPollResponse;
  etag: string;
  cacheHit: boolean;
  isAnonymous: boolean;
}

export async function getActiveBreakPollForViewer(
  stageName: BreakStageName,
  voterSession: { voterId: string; kind: 'live_room' | 'ticket' } | null,
): Promise<ActivePollForViewerResult> {
  const { snapshot, etag, cacheHit } = await getBreakPollSnapshot(stageName);

  let viewer: ActiveBreakPollResponse['viewer'] = {
    hasSession: false,
    voterKind: null,
    hasTicket: false,
    hasVoted: false,
    votedOptionId: null,
    earlyScoutWon: false,
  };

  if (voterSession) {
    const voterRes = await query<{ kind: 'ticket' | 'live_room' | 'seed' }>(
      'SELECT kind FROM voters WHERE id = $1',
      [voterSession.voterId],
    );
    const voterRow = voterRes.rows[0];
    if (voterRow) {
      const pollIdsToCheck: string[] = [];
      if (snapshot.poll) pollIdsToCheck.push(snapshot.poll.id);
      if (snapshot.lastClosedPoll) pollIdsToCheck.push(snapshot.lastClosedPoll.id);

      let hasVoted = false;
      let votedOptionId: string | null = null;
      let earlyScoutWon = false;

      if (pollIdsToCheck.length > 0) {
        const voteRows = await query<{
          poll_id: string;
          option_id: string;
          is_wildcard: boolean;
          track_id: string;
        }>(
          `SELECT v.poll_id, v.option_id, o.is_wildcard, o.track_id
             FROM break_poll_votes v
             JOIN break_poll_options o ON o.id = v.option_id
            WHERE v.voter_id = $1
              AND v.poll_id = ANY($2::uuid[])`,
          [voterSession.voterId, pollIdsToCheck],
        );

        for (const vr of voteRows.rows) {
          if (snapshot.poll && vr.poll_id === snapshot.poll.id) {
            hasVoted = true;
            votedOptionId = vr.option_id;
          }
          if (
            snapshot.lastClosedPoll &&
            vr.poll_id === snapshot.lastClosedPoll.id &&
            vr.is_wildcard &&
            snapshot.lastClosedPoll.winnerTrackId !== null &&
            vr.track_id === snapshot.lastClosedPoll.winnerTrackId
          ) {
            earlyScoutWon = true;
          }
        }
      }

      viewer = {
        hasSession: true,
        voterKind: voterRow.kind,
        hasTicket: voterRow.kind === 'ticket',
        hasVoted,
        votedOptionId,
        earlyScoutWon,
      };
    }
  }

  const response = ActiveBreakPollResponseSchema.parse({
    stageName: snapshot.stageName,
    poll: snapshot.poll,
    lastClosedPoll: snapshot.lastClosedPoll,
    viewer,
  });

  return {
    response,
    etag,
    cacheHit,
    isAnonymous: !viewer.hasSession,
  };
}

/* -------------------------------------------------------------------------- */
/* Closed-Loop Metrics Helpers                                                */
/* -------------------------------------------------------------------------- */

interface LiveStageDemandRow extends QueryResultRow {
  track_id: string;
  poll_appearances: number;
  verified_ticket_votes: number;
  stage_wins: number;
  last_won_stage: BreakStageName | null;
  last_won_at: Date | null;
}

/**
 * Aggregates Live Stage Demand (poll appearances, verified ticket votes, stage wins,
 * last won stage & timestamp) for a batch of tracks in one parameterized SQL query.
 */
export async function getLiveStageDemandMap(
  trackIds: readonly string[],
): Promise<Map<string, LiveStageDemand>> {
  const uniqueIds = Array.from(new Set(trackIds));
  const result = new Map<string, LiveStageDemand>();
  if (uniqueIds.length === 0) return result;

  const { rows } = await query<LiveStageDemandRow>(
    `WITH appearances AS (
       SELECT o.track_id,
              count(DISTINCT o.poll_id) AS poll_appearances,
              count(v.id) AS verified_ticket_votes
         FROM break_poll_options o
         LEFT JOIN break_poll_votes v ON v.option_id = o.id
        WHERE o.track_id = ANY($1::uuid[])
        GROUP BY o.track_id
     ),
     wins AS (
       SELECT bp.winner_track_id AS track_id,
              count(*) AS stage_wins,
              (array_agg(bp.stage_name ORDER BY bp.closed_at DESC NULLS LAST, bp.ends_at DESC))[1] AS last_won_stage,
              max(COALESCE(bp.closed_at, bp.ends_at)) AS last_won_at
         FROM break_polls bp
        WHERE bp.status = 'closed'
          AND bp.winner_track_id = ANY($1::uuid[])
        GROUP BY bp.winner_track_id
     )
     SELECT COALESCE(a.track_id, w.track_id) AS track_id,
            COALESCE(a.poll_appearances, 0) AS poll_appearances,
            COALESCE(a.verified_ticket_votes, 0) AS verified_ticket_votes,
            COALESCE(w.stage_wins, 0) AS stage_wins,
            w.last_won_stage,
            w.last_won_at
       FROM appearances a
       FULL OUTER JOIN wins w ON w.track_id = a.track_id`,
    [uniqueIds],
  );

  for (const row of rows) {
    result.set(
      row.track_id,
      LiveStageDemandSchema.parse({
        pollAppearances: Math.max(0, Number(row.poll_appearances ?? 0)),
        verifiedTicketVotes: Math.max(0, Number(row.verified_ticket_votes ?? 0)),
        stageWins: Math.max(0, Number(row.stage_wins ?? 0)),
        lastWonStage: row.last_won_stage ?? null,
        lastWonAt: row.last_won_at ? toIso(row.last_won_at) : null,
      }),
    );
  }

  return result;
}

export interface BreakTakeoverMetrics {
  totalPolls: number;
  activePolls: number;
  totalTicketVotes: number;
  wildcardWins: number;
}

export async function getBreakTakeoverMetrics(): Promise<BreakTakeoverMetrics> {
  const { rows } = await query<{
    total_polls: number;
    active_polls: number;
    total_ticket_votes: number;
    wildcard_wins: number;
  }>(
    `SELECT
       (SELECT count(*) FROM break_polls) AS total_polls,
       (SELECT count(*) FROM break_polls WHERE status = 'active' AND ends_at > now()) AS active_polls,
       (SELECT count(*) FROM break_poll_votes) AS total_ticket_votes,
       (SELECT count(*)
          FROM break_polls bp
          JOIN break_poll_options o
            ON o.poll_id = bp.id AND o.track_id = bp.winner_track_id
         WHERE bp.status = 'closed' AND o.is_wildcard = true) AS wildcard_wins`,
    [],
  );

  const row = rows[0];
  return {
    totalPolls: Math.max(0, Number(row?.total_polls ?? 0)),
    activePolls: Math.max(0, Number(row?.active_polls ?? 0)),
    totalTicketVotes: Math.max(0, Number(row?.total_ticket_votes ?? 0)),
    wildcardWins: Math.max(0, Number(row?.wildcard_wins ?? 0)),
  };
}

/* -------------------------------------------------------------------------- */
/* Seeded Demo Ticket Utility                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Deterministically picks the first active seeded demo ticket code in
 * `HACKSTAGE-2026-0001..0050` whose salted SHA-256 hash exists in `ticket_codes`.
 */
export async function pickSeededDemoTicketCode(): Promise<DemoTicketResponse> {
  const candidates: Array<{ code: string; hash: string }> = [];
  for (let i = 1; i <= DEMO_TICKET_COUNT; i += 1) {
    const code = `HACKSTAGE-2026-${String(i).padStart(4, '0')}`;
    candidates.push({ code, hash: hashTicketCode(code) });
  }

  const { rows } = await query<{ code_hash: string }>(
    `SELECT code_hash
       FROM ticket_codes
      WHERE code_hash = ANY($1::text[])
        AND is_active = true`,
    [candidates.map((c) => c.hash)],
  );

  const activeHashes = new Set(rows.map((r) => r.code_hash));
  const match = candidates.find((c) => activeHashes.has(c.hash));
  if (!match) {
    throw new ServiceError(
      404,
      'not_found',
      'Nu există coduri de bilet demo active în baza de date. Importă un CSV cu bilete din Dashboard A&R.',
    );
  }

  return DemoTicketResponseSchema.parse({
    code: match.code,
    isDemoUtility: true,
    note: DEMO_TICKET_NOTE,
  });
}
