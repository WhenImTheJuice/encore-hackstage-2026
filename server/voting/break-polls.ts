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
import { escapeCsvCell } from '@/server/csv/codecs';
import { query, withTransaction, type Queryable } from '@/server/db/client';
import { appendAuditLog } from '@/server/db/queries';
import { hashTicketCode } from '@/server/security/hash';
import { getStorage } from '@/server/storage';
import {
  ActiveBreakPollResponseSchema,
  BreakPollViewSchema,
  CastBreakBallotResponseSchema,
  CastBreakVoteResponseSchema,
  CloseBreakPollResponseSchema,
  DemoTicketResponseSchema,
  LiveStageDemandSchema,
  StageSettingsViewSchema,
  type ActiveBreakPollResponse,
  type BreakPollOptionView,
  type BreakPollPulse,
  type BreakPollView,
  type BreakQueueItemView,
  type CastBreakBallotResponse,
  type CastBreakVoteResponse,
  type CloseBreakPollResponse,
  type CreateBreakPollRequest,
  type DemoTicketResponse,
  type LiveStageDemand,
  type StageSettingsPatchRequest,
  type StageSettingsView,
} from '@/shared/contracts';
import {
  BREAK_STAGE_NAMES,
  PLATFORM_LIMITS,
  isGenre,
  isMood,
  type BreakPollMode,
  type BreakPollStatus,
  type BreakQueueItemSource,
  type BreakQueueItemStatus,
  type BreakReactionKind,
  type BreakScreenMode,
  type BreakStageName,
  type EnergyTemplate,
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
const POLL_PAUSED_MESSAGE = 'Sondajul de pauză este pus pe pauză.';
const REACTION_COOLDOWN_SECONDS = 20;

/** Strips internal "(fictiv)" marker from default sponsor labels before storing or returning. */
function sanitizeSponsorLabel(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/\s*\(fictiv\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length >= 2 ? cleaned : null;
}

const POLL_SELECT_COLUMNS = `
  id, stage_name, question, outgoing_vibe, incoming_vibe, sponsor_label,
  ai_generated_rationale, ai_provider, status, duration_s,
  starts_at, ends_at, closed_at, winner_track_id, created_by, created_at,
  mode, picks_max, break_minutes, energy_template, queue_locked, paused_at, relaunched_from
`;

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
          mode: p.mode,
          picksMax: p.picksMax,
          breakMinutes: p.breakMinutes,
          queueLocked: p.queueLocked,
          pausedAt: p.pausedAt,
          screenMode: p.screenMode,
          sponsorOn: p.sponsorOn,
          sponsorLabel: p.sponsorLabel,
          endsAt: p.endsAt,
          closedAt: p.closedAt,
          totalVotes: p.totalVotes,
          winnerTrackId: p.winnerTrackId,
          options: p.options.map((o) => `${o.id}:${o.votes}`),
          queue: (p.queue ?? []).map((q) => `${q.trackId}:${q.position}:${q.status}:${q.source}`),
          pulse: p.pulse ?? null,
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
  const pausedAtMs = poll.pausedAt ? Date.parse(poll.pausedAt) : null;
  const remainingMs =
    poll.status === 'active'
      ? pausedAtMs !== null
        ? Math.max(0, Math.round(endsAtMs - pausedAtMs))
        : Math.max(0, Math.round(endsAtMs - nowMs))
      : 0;
  const endRefMs = poll.closedAt
    ? Date.parse(poll.closedAt)
    : pausedAtMs !== null
      ? Math.min(pausedAtMs, endsAtMs)
      : Math.min(nowMs, endsAtMs);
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
  mode: BreakPollMode;
  picks_max: number;
  break_minutes: number;
  energy_template: EnergyTemplate | null;
  queue_locked: boolean;
  paused_at: Date | null;
  relaunched_from: string | null;
}

interface StageSettingsRow extends QueryResultRow {
  stage_name: BreakStageName;
  backup_track_id: string | null;
  sponsor_label: string | null;
  sponsor_on: boolean;
  screen_mode: BreakScreenMode;
  updated_at: Date;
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

interface BreakQueueItemRow extends QueryResultRow {
  id: string;
  poll_id: string;
  track_id: string;
  position: number;
  status: BreakQueueItemStatus;
  source: BreakQueueItemSource;
  started_at: Date | null;
  ended_at: Date | null;
  slot_order: number | null;
  title: string;
  stage_name: string;
  storage_key: string;
  duration_s: number | null;
  trim_start_s: number | null;
  trim_end_s: number | null;
  hook_start_s: number;
  hook_end_s: number;
  genre: string | null;
  manual_genre_override: string | null;
  moods: unknown;
  poll_votes: number;
  qualified_listens: number;
  track_votes: number;
}

interface PollPulseRow extends QueryResultRow {
  votes_last_min: number;
  more_energy: number;
  calmer: number;
  love: number;
}

function parseOptionGenre(row: {
  manual_genre_override: string | null;
  genre: string | null;
}): Genre {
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

function computeEffectiveDurationS(row: {
  duration_s: number | null;
  trim_start_s: number | null;
  trim_end_s: number | null;
}): { durationS: number | null; effectiveDurationS: number } {
  const rawDurationS =
    row.duration_s !== null && Number(row.duration_s) > 0 ? Number(row.duration_s) : null;
  const trimStartS =
    row.trim_start_s !== null && Number(row.trim_start_s) >= 0 ? Number(row.trim_start_s) : 0;
  const trimEndS =
    row.trim_end_s !== null && Number(row.trim_end_s) > trimStartS
      ? Number(row.trim_end_s)
      : rawDurationS;
  const baseDurationS = rawDurationS ?? 180;
  const clampedEndS = trimEndS !== null ? Math.min(baseDurationS, trimEndS) : baseDurationS;
  const clampedStartS = Math.min(trimStartS, Math.max(0, clampedEndS - 1));
  const effectiveDurationS = Number(Math.max(1, clampedEndS - clampedStartS).toFixed(2));
  return { durationS: rawDurationS, effectiveDurationS };
}

async function fetchStageSettingsRow(
  stageName: BreakStageName,
  client?: Queryable,
): Promise<StageSettingsRow | null> {
  const { rows } = await query<StageSettingsRow>(
    `SELECT stage_name, backup_track_id, sponsor_label, sponsor_on, screen_mode, updated_at
       FROM stage_settings
      WHERE stage_name = $1`,
    [stageName],
    client,
  );
  return rows[0] ?? null;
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

async function fetchQueueForPoll(
  pollId: string,
  client?: Queryable,
): Promise<BreakQueueItemRow[]> {
  const { rows } = await query<BreakQueueItemRow>(
    `SELECT q.id,
            q.poll_id,
            q.track_id,
            q.position,
            q.status,
            q.source,
            q.started_at,
            q.ended_at,
            o.slot_order,
            t.title,
            ar.stage_name,
            t.storage_key,
            t.duration_s,
            t.trim_start_s,
            t.trim_end_s,
            t.hook_start_s,
            t.hook_end_s,
            an.genre,
            an.manual_genre_override,
            an.moods,
            COALESCE(bv.poll_votes, 0) AS poll_votes,
            COALESCE(ql.qualified_listens, 0) AS qualified_listens,
            COALESCE(tv.track_votes, 0) AS track_votes
       FROM break_queue_items q
       JOIN tracks t ON t.id = q.track_id
       JOIN artists ar ON ar.id = t.artist_id
       LEFT JOIN analyses an ON an.sha256 = t.sha256
       LEFT JOIN break_poll_options o
         ON o.poll_id = q.poll_id AND o.track_id = q.track_id
       LEFT JOIN (
         SELECT o2.track_id, count(v.id) AS poll_votes
           FROM break_poll_options o2
           JOIN break_poll_votes v ON v.option_id = o2.id
          WHERE o2.poll_id = $1
          GROUP BY o2.track_id
       ) bv ON bv.track_id = q.track_id
       LEFT JOIN (
         SELECT track_id, count(*) AS qualified_listens
           FROM listens
          WHERE qualified_at IS NOT NULL
          GROUP BY track_id
       ) ql ON ql.track_id = q.track_id
       LEFT JOIN (
         SELECT track_id, count(*) AS track_votes
           FROM votes
          GROUP BY track_id
       ) tv ON tv.track_id = q.track_id
      WHERE q.poll_id = $1
      ORDER BY q.position ASC, q.id ASC`,
    [pollId],
    client,
  );
  return rows;
}

async function fetchPulseForPoll(pollId: string, client?: Queryable): Promise<BreakPollPulse> {
  const { rows } = await query<PollPulseRow>(
    `SELECT
       (SELECT count(*)::int FROM break_poll_votes
         WHERE poll_id = $1 AND created_at > now() - interval '60 seconds') AS votes_last_min,
       (SELECT count(*)::int FROM break_reactions
         WHERE poll_id = $1 AND kind = 'more_energy' AND created_at > now() - interval '60 seconds') AS more_energy,
       (SELECT count(*)::int FROM break_reactions
         WHERE poll_id = $1 AND kind = 'calmer' AND created_at > now() - interval '60 seconds') AS calmer,
       (SELECT count(*)::int FROM break_reactions
         WHERE poll_id = $1 AND kind = 'love' AND created_at > now() - interval '60 seconds') AS love`,
    [pollId],
    client,
  );
  const row = rows[0];
  return {
    votesPerMin: Math.max(0, Number(row?.votes_last_min ?? 0)),
    reactions: {
      moreEnergy: Math.max(0, Number(row?.more_energy ?? 0)),
      calmer: Math.max(0, Number(row?.calmer ?? 0)),
      love: Math.max(0, Number(row?.love ?? 0)),
    },
  };
}

async function buildBreakPollView(
  poll: BreakPollRow,
  optionRows: readonly BreakPollOptionRow[],
  signPreviews = true,
  extras?: {
    queueRows?: readonly BreakQueueItemRow[];
    pulse?: BreakPollPulse;
    stageSettings?: StageSettingsRow | null;
  },
): Promise<BreakPollView> {
  const [queueRows, pulse, stageSettings] = await Promise.all([
    extras?.queueRows !== undefined ? Promise.resolve(extras.queueRows) : fetchQueueForPoll(poll.id),
    extras?.pulse !== undefined ? Promise.resolve(extras.pulse) : fetchPulseForPoll(poll.id),
    extras?.stageSettings !== undefined
      ? Promise.resolve(extras.stageSettings)
      : fetchStageSettingsRow(poll.stage_name),
  ]);

  const nowMs = Date.now();
  const totalVotes = optionRows.reduce((sum, r) => sum + Number(r.poll_votes ?? 0), 0);
  const storage = signPreviews ? getStorage() : null;
  const signedCache = new Map<string, string | null>();

  const signStorageKey = async (storageKey: string | null | undefined): Promise<string | null> => {
    if (!storage || !storageKey) return null;
    if (signedCache.has(storageKey)) return signedCache.get(storageKey) ?? null;
    let url: string | null = null;
    try {
      url = await storage.getSignedGetUrl(storageKey, PLATFORM_LIMITS.MEDIA_URL_TTL_SECONDS);
    } catch {
      url = null;
    }
    signedCache.set(storageKey, url);
    return url;
  };

  const options: BreakPollOptionView[] = await Promise.all(
    optionRows.map(async (row) => {
      const votes = Math.max(0, Number(row.poll_votes ?? 0));
      const qualifiedListens = Math.max(0, Number(row.qualified_listens ?? 0));
      const trackVotes = Math.min(qualifiedListens, Math.max(0, Number(row.track_votes ?? 0)));
      const wilsonScore = wilsonLowerBound(trackVotes, qualifiedListens);
      const percentage = totalVotes > 0 ? Number(((votes / totalVotes) * 100).toFixed(1)) : 0;
      const hookStartS = Math.max(0, Number(row.hook_start_s ?? 0));
      const hookEndS = Math.max(hookStartS + 1, Number(row.hook_end_s ?? hookStartS + 15));
      const previewUrl = await signStorageKey(row.storage_key);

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

  // Build ordered BreakQueueItemView list with fitsBreakWindow calculation.
  const queueLocked = Boolean(poll.queue_locked);
  const breakMinutes = Math.max(5, Math.min(90, Number(poll.break_minutes ?? 20)));
  const breakBudgetS = breakMinutes * 60;

  const enrichedQueue = await Promise.all(
    queueRows.map(async (row) => {
      const votes = Math.max(0, Number(row.poll_votes ?? 0));
      const qualifiedListens = Math.max(0, Number(row.qualified_listens ?? 0));
      const trackVotes = Math.min(qualifiedListens, Math.max(0, Number(row.track_votes ?? 0)));
      const wilsonScore = wilsonLowerBound(trackVotes, qualifiedListens);
      const { durationS, effectiveDurationS } = computeEffectiveDurationS(row);
      const hookStartS = Math.max(0, Number(row.hook_start_s ?? 0));
      const hookEndS = Math.max(hookStartS + 1, Number(row.hook_end_s ?? hookStartS + 15));
      const signedUrl = await signStorageKey(row.storage_key);
      return {
        row,
        votes,
        wilsonScore,
        slotOrder: row.slot_order !== null ? Number(row.slot_order) : 999,
        durationS,
        effectiveDurationS,
        hookStartS,
        hookEndS,
        signedUrl,
      };
    }),
  );

  const playingItems = enrichedQueue.filter((e) => e.row.status === 'playing');
  const queuedItems = enrichedQueue
    .filter((e) => e.row.status === 'queued')
    .sort((a, b) =>
      queueLocked
        ? Number(a.row.position) - Number(b.row.position) ||
          a.slotOrder - b.slotOrder ||
          a.row.id.localeCompare(b.row.id)
        : b.votes - a.votes ||
          b.wilsonScore - a.wilsonScore ||
          a.slotOrder - b.slotOrder ||
          Number(a.row.position) - Number(b.row.position),
    );
  const finishedItems = enrichedQueue
    .filter((e) => e.row.status === 'played' || e.row.status === 'skipped')
    .sort((a, b) => {
      const ta = a.row.ended_at ? toMs(a.row.ended_at) : Number.MAX_SAFE_INTEGER;
      const tb = b.row.ended_at ? toMs(b.row.ended_at) : Number.MAX_SAFE_INTEGER;
      return ta - tb || Number(a.row.position) - Number(b.row.position);
    });

  let usedS = 0;
  for (const item of finishedItems) {
    if (item.row.status === 'played') {
      usedS += item.effectiveDurationS;
    }
  }

  const toQueueView = (
    entry: (typeof enrichedQueue)[number],
    fitsBreakWindow: boolean,
  ): BreakQueueItemView => ({
    id: entry.row.id,
    trackId: entry.row.track_id,
    title: entry.row.title,
    artistName: entry.row.stage_name,
    genre: parseOptionGenre(entry.row),
    moods: parseOptionMoods(entry.row.moods),
    durationS: entry.durationS,
    effectiveDurationS: entry.effectiveDurationS,
    audioUrl: entry.signedUrl,
    previewUrl: entry.signedUrl,
    hookStartS: entry.hookStartS,
    hookEndS: entry.hookEndS,
    position: Math.max(0, Number(entry.row.position)),
    votes: entry.votes,
    status: entry.row.status,
    source: entry.row.source,
    fitsBreakWindow,
    startedAt: entry.row.started_at ? toIso(entry.row.started_at) : null,
    endedAt: entry.row.ended_at ? toIso(entry.row.ended_at) : null,
  });

  const playingViews = playingItems.map((entry) => {
    usedS += entry.effectiveDurationS;
    return toQueueView(entry, true);
  });
  const queuedViews = queuedItems.map((entry) => {
    usedS += entry.effectiveDurationS;
    return toQueueView(entry, usedS <= breakBudgetS);
  });
  const finishedViews = finishedItems.map((entry) =>
    toQueueView(entry, entry.row.status === 'played'),
  );

  const queue: BreakQueueItemView[] = [...playingViews, ...queuedViews, ...finishedViews];
  const nowPlaying: BreakQueueItemView | null = playingViews[0] ?? null;

  const startsAtMs = toMs(poll.starts_at);
  const endsAtMs = toMs(poll.ends_at);
  const closedAtMs = poll.closed_at ? toMs(poll.closed_at) : null;
  const pausedAtMs = poll.paused_at ? toMs(poll.paused_at) : null;
  const remainingMs =
    poll.status === 'active'
      ? pausedAtMs !== null
        ? Math.max(0, Math.round(endsAtMs - pausedAtMs))
        : Math.max(0, Math.round(endsAtMs - nowMs))
      : 0;
  const endRefMs = closedAtMs ?? (pausedAtMs !== null ? Math.min(pausedAtMs, endsAtMs) : Math.min(nowMs, endsAtMs));
  const elapsedMinutes = Math.max(1 / 60, (endRefMs - startsAtMs) / 60_000);
  const votesPerMinute = totalVotes > 0 ? Number((totalVotes / elapsedMinutes).toFixed(1)) : 0;

  return BreakPollViewSchema.parse({
    id: poll.id,
    stageName: poll.stage_name,
    question: poll.question,
    outgoingVibe: poll.outgoing_vibe,
    incomingVibe: poll.incoming_vibe,
    sponsorLabel: sanitizeSponsorLabel(poll.sponsor_label ?? stageSettings?.sponsor_label ?? null),
    sponsorOn: Boolean(stageSettings?.sponsor_on ?? false),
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
    mode: poll.mode ?? 'single',
    picksMax: Number(poll.picks_max ?? 1),
    breakMinutes,
    energyTemplate: poll.energy_template ?? null,
    queueLocked,
    paused: poll.paused_at !== null,
    pausedAt: poll.paused_at ? toIso(poll.paused_at) : null,
    relaunchedFrom: poll.relaunched_from ?? null,
    screenMode: stageSettings?.screen_mode ?? 'auto',
    queue,
    nowPlaying,
    pulse,
  });
}

async function loadBreakPollById(pollId: string): Promise<BreakPollView> {
  const pollRes = await query<BreakPollRow>(
    `SELECT ${POLL_SELECT_COLUMNS}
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
 * Atomically closes or cancels a break poll with row-level `FOR UPDATE` locking and
 * deterministic tie-breaking: (1) votes DESC, (2) wilsonScore DESC, (3) slot_order ASC.
 *
 * - `opts?.cancel === true`: sets `status = 'cancelled'`, `winner_track_id = NULL`,
 *   audits `break_poll_cancelled`.
 * - Normal close with `totalVotes === 0`: sets `status = 'closed'`, `winner_track_id = NULL`,
 *   `tieBreakUsed = 'none'` (never crowns a 0-vote fake winner).
 * - Idempotent when already in the target closed/cancelled state.
 */
export async function closeBreakPoll(
  pollId: string,
  actor: string,
  opts?: { cancel?: boolean },
): Promise<CloseBreakPollResponse> {
  const cancel = Boolean(opts?.cancel);

  const outcome = await withTransaction(async (client) => {
    const lockRes = await query<BreakPollRow>(
      `SELECT ${POLL_SELECT_COLUMNS}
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

    const optionRows = await fetchOptionsForPoll(poll.id, client);

    if (cancel) {
      if (poll.status === 'cancelled') {
        return {
          poll,
          optionRows,
          winnerTrackId: null,
          tieBreakUsed: 'none' as TieBreakReason,
          wasAlreadyFinal: true,
        };
      }
      if (poll.status === 'closed') {
        throw new ServiceError(409, 'conflict', 'Sondajul de pauză a fost deja închis.');
      }

      const cancelRes = await query<BreakPollRow>(
        `UPDATE break_polls
            SET status = 'cancelled',
                closed_at = now(),
                paused_at = NULL,
                winner_track_id = NULL
          WHERE id = $1
          RETURNING ${POLL_SELECT_COLUMNS}`,
        [poll.id],
        client,
      );
      const cancelledPoll = cancelRes.rows[0]!;

      await appendAuditLog(
        {
          actor,
          action: 'break_poll_cancelled',
          targetType: 'break_poll',
          targetId: poll.id,
          details: {
            stageName: poll.stage_name,
            totalVotes: optionRows.reduce((sum, r) => sum + Number(r.poll_votes ?? 0), 0),
          },
        },
        client,
      );

      return {
        poll: cancelledPoll,
        optionRows,
        winnerTrackId: null,
        tieBreakUsed: 'none' as TieBreakReason,
        wasAlreadyFinal: false,
      };
    }

    if (poll.status === 'cancelled') {
      throw new ServiceError(409, 'conflict', 'Sondajul de pauză a fost anulat.');
    }

    const { winnerTrackId: rankedWinner, tieBreakUsed: rankedTieBreak, ranked } =
      rankOptionsDeterministically(optionRows);
    const totalVotes = ranked.reduce((sum, item) => sum + item.votes, 0);
    const winnerTrackId = totalVotes > 0 ? rankedWinner : null;
    const tieBreakUsed: TieBreakReason = totalVotes > 0 ? rankedTieBreak : 'none';

    if (poll.status === 'closed') {
      return {
        poll,
        optionRows,
        winnerTrackId: poll.winner_track_id,
        tieBreakUsed: poll.winner_track_id ? tieBreakUsed : ('none' as TieBreakReason),
        wasAlreadyFinal: true,
      };
    }

    const updateRes = await query<BreakPollRow>(
      `UPDATE break_polls
          SET status = 'closed',
              closed_at = now(),
              paused_at = NULL,
              winner_track_id = $2
        WHERE id = $1
        RETURNING ${POLL_SELECT_COLUMNS}`,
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
          totalVotes,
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
      wasAlreadyFinal: false,
    };
  });

  if (!outcome.wasAlreadyFinal) {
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
        AND paused_at IS NULL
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

  const [activeRes, closedRes, stageSettings] = await Promise.all([
    query<BreakPollRow>(
      `SELECT ${POLL_SELECT_COLUMNS}
         FROM break_polls
        WHERE stage_name = $1
          AND status = 'active'
        ORDER BY starts_at DESC
        LIMIT 1`,
      [stageName],
    ),
    query<BreakPollRow>(
      `SELECT ${POLL_SELECT_COLUMNS}
         FROM break_polls
        WHERE stage_name = $1
          AND status = 'closed'
        ORDER BY closed_at DESC NULLS LAST, ends_at DESC
        LIMIT 1`,
      [stageName],
    ),
    fetchStageSettingsRow(stageName),
  ]);

  const activeRow = activeRes.rows[0] ?? null;
  const closedRow = closedRes.rows[0] ?? null;

  const [poll, lastClosedPoll] = await Promise.all([
    activeRow
      ? fetchOptionsForPoll(activeRow.id).then((opts) =>
          buildBreakPollView(activeRow, opts, true, { stageSettings }),
        )
      : Promise.resolve(null),
    closedRow
      ? fetchOptionsForPoll(closedRow.id).then((opts) =>
          buildBreakPollView(closedRow, opts, true, { stageSettings }),
        )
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
    !existing.data.poll.paused &&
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
  input: CreateBreakPollRequest & { relaunchedFrom?: string | null },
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

  const mode: BreakPollMode = input.mode ?? 'single';
  const picksMax =
    mode === 'single' ? 1 : Math.max(1, Math.min(6, Math.floor(input.picksMax ?? 3)));
  const breakMinutes = Math.max(5, Math.min(90, Math.floor(input.breakMinutes ?? 20)));
  const energyTemplate: EnergyTemplate | null = input.energyTemplate ?? null;
  const durationS = Math.max(
    15,
    Math.min(
      5400,
      Math.floor(
        input.durationS ?? (mode === 'playlist' ? breakMinutes * 60 : 60),
      ),
    ),
  );
  const relaunchedFrom = input.relaunchedFrom ?? null;

  await autoCloseExpiredPollsForStage(input.stageName);

  const trackIds = input.options.map((o) => o.trackId);

  let createdPollId: string;
  try {
    createdPollId = await withTransaction(async (client) => {
      const existingActive = await query<{ id: string; ends_at: Date; paused_at: Date | null }>(
        `SELECT id, ends_at, paused_at
           FROM break_polls
          WHERE stage_name = $1
            AND status = 'active'
          FOR UPDATE`,
        [input.stageName],
        client,
      );
      const running = existingActive.rows[0];
      if (running) {
        if (running.paused_at !== null || running.ends_at.getTime() > Date.now()) {
          throw new ServiceError(
            409,
            'conflict',
            'Există deja un sondaj activ pe această scenă. Închide-l înainte de a porni altul.',
          );
        }
        // Expired right after auto-close check: finalize inline cleanly.
        const expiredOpts = await fetchOptionsForPoll(running.id, client);
        const { winnerTrackId: rankedWinner, tieBreakUsed: rankedTieBreak, ranked } =
          rankOptionsDeterministically(expiredOpts);
        const totalVotes = ranked.reduce((s, r) => s + r.votes, 0);
        const winnerTrackId = totalVotes > 0 ? rankedWinner : null;
        const tieBreakUsed: TieBreakReason = totalVotes > 0 ? rankedTieBreak : 'none';
        await query(
          `UPDATE break_polls
              SET status = 'closed', closed_at = now(), paused_at = NULL, winner_track_id = $2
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
            details: { stageName: input.stageName, winnerTrackId, tieBreakUsed, totalVotes },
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
           starts_at, ends_at, created_by,
           mode, picks_max, break_minutes, energy_template, relaunched_from
         )
         VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, 'active', $8::int,
           now(), now() + make_interval(secs => $8::int), $9,
           $10, $11::int, $12::int, $13, $14
         )
         RETURNING id`,
        [
          input.stageName,
          input.question,
          input.outgoingVibe,
          input.incomingVibe,
          sanitizeSponsorLabel(input.sponsorLabel ?? null),
          input.aiGeneratedRationale,
          input.aiProvider,
          durationS,
          actor,
          mode,
          picksMax,
          breakMinutes,
          energyTemplate,
          relaunchedFrom,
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
        await query(
          `INSERT INTO break_queue_items (poll_id, track_id, position, status, source)
           VALUES ($1, $2, $3, 'queued', 'vote')`,
          [pollId, opt.trackId, opt.slotOrder],
          client,
        );
      }

      await appendAuditLog(
        {
          actor,
          action: relaunchedFrom ? 'break_poll_relaunched' : 'break_poll_created',
          targetType: 'break_poll',
          targetId: pollId,
          details: {
            stageName: input.stageName,
            durationS,
            breakMinutes,
            mode,
            picksMax,
            energyTemplate,
            relaunchedFrom,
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
/* Ticket-Gated Break Voting, Multi-Pick Ballots & Live Reactions             */
/* -------------------------------------------------------------------------- */

export interface BreakVoteActor {
  voterId: string;
  kind: 'ticket' | 'live_room' | 'seed';
}

async function resolveVerifiedTicketVoterId(voter: BreakVoteActor | string): Promise<string> {
  const voterId = typeof voter === 'string' ? voter : voter.voterId;
  if (typeof voter !== 'string' && voter.kind !== 'ticket') {
    throw new ServiceError(403, 'ticket_required', TICKET_REQUIRED_MESSAGE);
  }
  const voterRes = await query<{ kind: 'ticket' | 'live_room' | 'seed' }>(
    'SELECT kind FROM voters WHERE id = $1',
    [voterId],
  );
  const voterRow = voterRes.rows[0];
  if (!voterRow || voterRow.kind !== 'ticket') {
    throw new ServiceError(403, 'ticket_required', TICKET_REQUIRED_MESSAGE);
  }
  return voterId;
}

function mapBreakVotePgError(err: unknown): never {
  if (err instanceof ServiceError) throw err;
  const code = pgErrorCode(err);
  const msg = err instanceof Error ? err.message : '';
  if (code === '23505') {
    throw new ServiceError(409, 'conflict', DUPLICATE_BREAK_VOTE_MESSAGE, {
      reason: 'ALREADY_VOTED',
    });
  }
  if (code === '23514') {
    if (/ticket/i.test(msg)) {
      throw new ServiceError(403, 'ticket_required', TICKET_REQUIRED_MESSAGE);
    }
    if (/closed|expired/i.test(msg)) {
      throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
    }
    if (/picks_max/i.test(msg)) {
      throw new ServiceError(
        400,
        'validation_failed',
        'Ai depășit numărul maxim de piese permise pentru această rundă.',
      );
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

export async function castBreakVote(
  pollId: string,
  optionId: string,
  voter: BreakVoteActor,
): Promise<CastBreakVoteResponse> {
  const voterId = await resolveVerifiedTicketVoterId(voter);

  const pollMetaRes = await query<{
    id: string;
    stage_name: BreakStageName;
    status: BreakPollStatus;
    ends_at: Date;
    paused_at: Date | null;
  }>(
    `SELECT id, stage_name, status, ends_at, paused_at
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const pollMeta = pollMetaRes.rows[0];
  if (!pollMeta) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }

  if (pollMeta.status === 'active' && pollMeta.paused_at === null && pollMeta.ends_at.getTime() <= Date.now()) {
    await closeBreakPoll(pollMeta.id, 'system:auto-close');
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.status !== 'active') {
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.paused_at !== null) {
    throw new ServiceError(409, 'conflict', POLL_PAUSED_MESSAGE);
  }

  let voteId: string;
  try {
    voteId = await withTransaction(async (client) => {
      await query(
        `INSERT INTO break_poll_ballots (poll_id, voter_id, picks)
         VALUES ($1, $2, 1)`,
        [pollId, voterId],
        client,
      );

      const ins = await query<{ id: string }>(
        `INSERT INTO break_poll_votes (poll_id, option_id, voter_id)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [pollId, optionId, voterId],
        client,
      );
      const row = ins.rows[0];
      if (!row) {
        throw new Error('break_poll_votes insert returned no id');
      }

      await appendAuditLog(
        {
          actor: `voter:${voterId}`,
          action: 'break_poll_vote_cast',
          targetType: 'break_poll',
          targetId: pollId,
          details: {
            voteId: row.id,
            optionId,
            stageName: pollMeta.stage_name,
          },
        },
        client,
      );

      return row.id;
    });
  } catch (err) {
    mapBreakVotePgError(err);
  }

  void voteId;
  invalidateBreakPollCache(pollMeta.stage_name);
  const updatedPoll = await loadBreakPollById(pollId);

  return CastBreakVoteResponseSchema.parse({
    pollId,
    optionId,
    totalVotes: updatedPoll.totalVotes,
    poll: updatedPoll,
  });
}

/**
 * Single-visit multi-pick ballot submission (`1 <= optionIds.length <= poll.picks_max`).
 * Atomically inserts the ballot row + all picked option votes in one transaction.
 */
export async function castBallot(
  pollId: string,
  voter: BreakVoteActor | string,
  optionIds: readonly string[],
): Promise<CastBreakBallotResponse> {
  const voterId = await resolveVerifiedTicketVoterId(voter);

  if (optionIds.length < 1) {
    throw new ServiceError(400, 'validation_failed', 'Alege cel puțin o piesă.');
  }
  const uniqueOptionIds = Array.from(new Set(optionIds));
  if (uniqueOptionIds.length !== optionIds.length) {
    throw new ServiceError(
      400,
      'validation_failed',
      'Nu poți selecta aceeași piesă de mai multe ori pe același buletin.',
    );
  }

  const pollMetaRes = await query<{
    id: string;
    stage_name: BreakStageName;
    status: BreakPollStatus;
    ends_at: Date;
    paused_at: Date | null;
    picks_max: number;
  }>(
    `SELECT id, stage_name, status, ends_at, paused_at, picks_max
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const pollMeta = pollMetaRes.rows[0];
  if (!pollMeta) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }

  if (pollMeta.status === 'active' && pollMeta.paused_at === null && pollMeta.ends_at.getTime() <= Date.now()) {
    await closeBreakPoll(pollMeta.id, 'system:auto-close');
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.status !== 'active') {
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.paused_at !== null) {
    throw new ServiceError(409, 'conflict', POLL_PAUSED_MESSAGE);
  }

  const picksMax = Math.max(1, Number(pollMeta.picks_max ?? 1));
  if (uniqueOptionIds.length > picksMax) {
    throw new ServiceError(
      400,
      'validation_failed',
      `Poți alege maxim ${picksMax} ${picksMax === 1 ? 'piesă' : 'piese'} în această rundă.`,
      { picksMax, received: uniqueOptionIds.length },
    );
  }

  try {
    await withTransaction(async (client) => {
      const validOptsRes = await query<{ id: string }>(
        `SELECT id
           FROM break_poll_options
          WHERE poll_id = $1
            AND id = ANY($2::uuid[])`,
        [pollId, uniqueOptionIds],
        client,
      );
      if (validOptsRes.rows.length !== uniqueOptionIds.length) {
        throw new ServiceError(
          400,
          'validation_failed',
          'Una sau mai multe opțiuni selectate nu aparțin acestui sondaj.',
        );
      }

      await query(
        `INSERT INTO break_poll_ballots (poll_id, voter_id, picks)
         VALUES ($1, $2, $3::int)`,
        [pollId, voterId, uniqueOptionIds.length],
        client,
      );

      for (const optionId of uniqueOptionIds) {
        await query(
          `INSERT INTO break_poll_votes (poll_id, option_id, voter_id)
           VALUES ($1, $2, $3)`,
          [pollId, optionId, voterId],
          client,
        );
      }

      await appendAuditLog(
        {
          actor: `voter:${voterId}`,
          action: 'break_poll_ballot',
          targetType: 'break_poll',
          targetId: pollId,
          details: {
            stageName: pollMeta.stage_name,
            optionIds: uniqueOptionIds,
            picks: uniqueOptionIds.length,
          },
        },
        client,
      );
    });
  } catch (err) {
    mapBreakVotePgError(err);
  }

  invalidateBreakPollCache(pollMeta.stage_name);
  const updatedPoll = await loadBreakPollById(pollId);

  return CastBreakBallotResponseSchema.parse({
    pollId,
    optionIds: uniqueOptionIds,
    totalVotes: updatedPoll.totalVotes,
    poll: updatedPoll,
  });
}

/**
 * Records a live crowd pulse reaction (`more_energy` | `calmer` | `love`) from a ticket holder.
 * Enforces a race-free 20-second cooldown per voter on the same poll.
 */
export async function castReaction(
  pollId: string,
  voter: BreakVoteActor | string,
  kind: BreakReactionKind,
): Promise<{ ok: true; pollId: string; kind: BreakReactionKind }> {
  const voterId = await resolveVerifiedTicketVoterId(voter);

  const pollMetaRes = await query<{
    id: string;
    stage_name: BreakStageName;
    status: BreakPollStatus;
    ends_at: Date;
    paused_at: Date | null;
  }>(
    `SELECT id, stage_name, status, ends_at, paused_at
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const pollMeta = pollMetaRes.rows[0];
  if (!pollMeta) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }
  if (pollMeta.status === 'active' && pollMeta.paused_at === null && pollMeta.ends_at.getTime() <= Date.now()) {
    await closeBreakPoll(pollMeta.id, 'system:auto-close');
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }
  if (pollMeta.status !== 'active') {
    throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
  }

  await withTransaction(async (client) => {
    await query(
      `SELECT pg_advisory_xact_lock(hashtext('break_react:' || $1 || ':' || $2))`,
      [pollId, voterId],
      client,
    );

    const recentRes = await query<{ created_at: Date }>(
      `SELECT created_at
         FROM break_reactions
        WHERE poll_id = $1
          AND voter_id = $2
          AND created_at > now() - make_interval(secs => $3::int)
        ORDER BY created_at DESC
        LIMIT 1`,
      [pollId, voterId, REACTION_COOLDOWN_SECONDS],
      client,
    );
    const recent = recentRes.rows[0];
    if (recent) {
      const elapsedMs = Date.now() - recent.created_at.getTime();
      const retryAfterS = Math.max(
        1,
        Math.ceil((REACTION_COOLDOWN_SECONDS * 1000 - elapsedMs) / 1000),
      );
      throw new ServiceError(
        429,
        'rate_limited',
        'Poți trimite o reacție la fiecare 20 de secunde.',
        { retryAfterS },
      );
    }

    await query(
      `INSERT INTO break_reactions (poll_id, voter_id, kind)
       VALUES ($1, $2, $3)`,
      [pollId, voterId, kind],
      client,
    );
  });

  invalidateBreakPollCache(pollMeta.stage_name);
  return { ok: true, pollId, kind };
}

/* -------------------------------------------------------------------------- */
/* DJ Console v2: Timer, Queue, Relaunch, Overview, History, Setlist, Stages  */
/* -------------------------------------------------------------------------- */

export type BreakTimerAction = 'add30' | 'pause' | 'resume' | 'end' | 'cancel';

export async function updatePollTimer(
  pollId: string,
  action: BreakTimerAction,
  actor: string,
): Promise<BreakPollView> {
  if (action === 'end') {
    const res = await closeBreakPoll(pollId, actor);
    return res.poll;
  }
  if (action === 'cancel') {
    const res = await closeBreakPoll(pollId, actor, { cancel: true });
    return res.poll;
  }

  const stageName = await withTransaction(async (client) => {
    const lockRes = await query<BreakPollRow>(
      `SELECT ${POLL_SELECT_COLUMNS}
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
    if (poll.status !== 'active') {
      throw new ServiceError(409, 'conflict', POLL_CLOSED_MESSAGE);
    }

    if (action === 'add30') {
      await query(
        `UPDATE break_polls
            SET ends_at = ends_at + interval '30 seconds',
                duration_s = LEAST(5400, duration_s + 30)
          WHERE id = $1`,
        [pollId],
        client,
      );
      await appendAuditLog(
        {
          actor,
          action: 'break_poll_timer_add30',
          targetType: 'break_poll',
          targetId: pollId,
          details: { stageName: poll.stage_name, addedSeconds: 30 },
        },
        client,
      );
    } else if (action === 'pause') {
      if (poll.paused_at === null) {
        await query(
          `UPDATE break_polls
              SET paused_at = now()
            WHERE id = $1`,
          [pollId],
          client,
        );
        await appendAuditLog(
          {
            actor,
            action: 'break_poll_timer_pause',
            targetType: 'break_poll',
            targetId: pollId,
            details: { stageName: poll.stage_name },
          },
          client,
        );
      }
    } else if (action === 'resume') {
      if (poll.paused_at !== null) {
        await query(
          `UPDATE break_polls
              SET ends_at = ends_at + (now() - paused_at),
                  paused_at = NULL
            WHERE id = $1`,
          [pollId],
          client,
        );
        await appendAuditLog(
          {
            actor,
            action: 'break_poll_timer_resume',
            targetType: 'break_poll',
            targetId: pollId,
            details: { stageName: poll.stage_name },
          },
          client,
        );
      }
    }

    return poll.stage_name;
  });

  invalidateBreakPollCache(stageName);
  return loadBreakPollById(pollId);
}

/**
 * Updates `break_queue_items.position` according to DJ's explicit order and locks the queue
 * (`queue_locked = true`) so late votes do not reshuffle manually arranged tracks.
 */
export async function reorderQueue(
  pollId: string,
  orderedTrackIds: readonly string[],
  actor: string,
): Promise<BreakPollView> {
  if (orderedTrackIds.length === 0) {
    throw new ServiceError(400, 'validation_failed', 'Ordinea cozii nu poate fi goală.');
  }
  if (new Set(orderedTrackIds).size !== orderedTrackIds.length) {
    throw new ServiceError(400, 'validation_failed', 'Ordinea cozii conține piese duplicate.');
  }

  const stageName = await withTransaction(async (client) => {
    const lockRes = await query<{ id: string; stage_name: BreakStageName; status: BreakPollStatus }>(
      `SELECT id, stage_name, status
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

    const itemsRes = await query<{ id: string; track_id: string; position: number }>(
      `SELECT id, track_id, position
         FROM break_queue_items
        WHERE poll_id = $1
        ORDER BY position ASC, id ASC
        FOR UPDATE`,
      [pollId],
      client,
    );
    const byTrackId = new Map(itemsRes.rows.map((r) => [r.track_id, r]));
    const byItemId = new Map(itemsRes.rows.map((r) => [r.id, r]));

    const resolvedIds: string[] = [];
    const seenItemIds = new Set<string>();
    for (const candidateId of orderedTrackIds) {
      const match = byTrackId.get(candidateId) ?? byItemId.get(candidateId);
      if (!match) {
        throw new ServiceError(
          400,
          'validation_failed',
          'Una sau mai multe piese din ordinea trimisă nu există în coada acestui sondaj.',
        );
      }
      if (seenItemIds.has(match.id)) {
        throw new ServiceError(400, 'validation_failed', 'Ordinea cozii conține piese duplicate.');
      }
      seenItemIds.add(match.id);
      resolvedIds.push(match.id);
    }

    // Preserve any queue items not explicitly included at the end in their existing relative order.
    for (const row of itemsRes.rows) {
      if (!seenItemIds.has(row.id)) {
        resolvedIds.push(row.id);
      }
    }

    for (let i = 0; i < resolvedIds.length; i += 1) {
      await query(
        `UPDATE break_queue_items
            SET position = $2
          WHERE id = $1`,
        [resolvedIds[i], i + 1],
        client,
      );
    }

    await query(
      `UPDATE break_polls
          SET queue_locked = true
        WHERE id = $1`,
      [pollId],
      client,
    );

    await appendAuditLog(
      {
        actor,
        action: 'break_queue_reordered',
        targetType: 'break_poll',
        targetId: pollId,
        details: {
          stageName: poll.stage_name,
          orderedCount: orderedTrackIds.length,
        },
      },
      client,
    );

    return poll.stage_name;
  });

  invalidateBreakPollCache(stageName);
  return loadBreakPollById(pollId);
}

export type BreakQueueAdvanceAction = 'next' | 'skip' | 'backup' | 'unlock';

/**
 * Advances playback state in the break queue (`next` | `skip` | `backup`) or unlocks live vote ordering (`unlock`).
 */
export async function advanceQueue(
  pollId: string,
  action: BreakQueueAdvanceAction,
  actor: string,
): Promise<BreakPollView> {
  const stageName = await withTransaction(async (client) => {
    const lockRes = await query<BreakPollRow>(
      `SELECT ${POLL_SELECT_COLUMNS}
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

    if (action === 'unlock') {
      await query(
        `UPDATE break_polls
            SET queue_locked = false
          WHERE id = $1`,
        [pollId],
        client,
      );
      await appendAuditLog(
        {
          actor,
          action: 'break_queue_unlocked',
          targetType: 'break_poll',
          targetId: pollId,
          details: { stageName: poll.stage_name },
        },
        client,
      );
      return poll.stage_name;
    }

    const currentPlayingRes = await query<{ id: string; track_id: string }>(
      `SELECT id, track_id
         FROM break_queue_items
        WHERE poll_id = $1
          AND status = 'playing'
        FOR UPDATE`,
      [pollId],
      client,
    );
    const currentPlaying = currentPlayingRes.rows[0] ?? null;

    if (action === 'backup') {
      if (currentPlaying) {
        await query(
          `UPDATE break_queue_items
              SET status = 'played',
                  ended_at = now()
            WHERE id = $1`,
          [currentPlaying.id],
          client,
        );
      }

      const stageSettings = await fetchStageSettingsRow(poll.stage_name, client);
      let backupTrackId: string | null = null;

      if (stageSettings?.backup_track_id) {
        const verified = await query<{ id: string }>(
          `SELECT id FROM tracks WHERE id = $1 AND status = 'ready' AND moderation = 'approved'`,
          [stageSettings.backup_track_id],
          client,
        );
        backupTrackId = verified.rows[0]?.id ?? null;
      }

      if (!backupTrackId) {
        // Fallback: highest Wilson approved track not currently in this poll's queue (or best approved overall).
        const candidatesRes = await query<{
          id: string;
          in_queue: boolean;
          qualified_listens: number;
          votes: number;
        }>(
          `SELECT t.id,
                  EXISTS (
                    SELECT 1 FROM break_queue_items q
                     WHERE q.poll_id = $1 AND q.track_id = t.id
                  ) AS in_queue,
                  COALESCE(ql.qualified_listens, 0) AS qualified_listens,
                  COALESCE(tv.votes, 0) AS votes
             FROM tracks t
             LEFT JOIN (
               SELECT track_id, count(*) AS qualified_listens
                 FROM listens
                WHERE qualified_at IS NOT NULL
                GROUP BY track_id
             ) ql ON ql.track_id = t.id
             LEFT JOIN (
               SELECT track_id, count(*) AS votes
                 FROM votes
                GROUP BY track_id
             ) tv ON tv.track_id = t.id
            WHERE t.status = 'ready'
              AND t.moderation = 'approved'`,
          [pollId],
          client,
        );

        const ranked = candidatesRes.rows
          .map((r) => {
            const q = Math.max(0, Number(r.qualified_listens ?? 0));
            const v = Math.min(q, Math.max(0, Number(r.votes ?? 0)));
            return {
              id: r.id,
              inQueue: Boolean(r.in_queue),
              wilson: wilsonLowerBound(v, q),
            };
          })
          .sort(
            (a, b) =>
              Number(a.inQueue) - Number(b.inQueue) ||
              b.wilson - a.wilson ||
              a.id.localeCompare(b.id),
          );

        backupTrackId = ranked[0]?.id ?? null;
      }

      if (!backupTrackId) {
        throw new ServiceError(
          404,
          'not_found',
          'Nu există nicio piesă de rezervă aprobată disponibilă.',
        );
      }

      await query(
        `INSERT INTO break_queue_items (poll_id, track_id, position, status, source, started_at, ended_at)
         VALUES ($1, $2, 0, 'playing', 'backup', now(), NULL)
         ON CONFLICT (poll_id, track_id)
         DO UPDATE SET status = 'playing',
                       source = 'backup',
                       started_at = now(),
                       ended_at = NULL`,
        [pollId, backupTrackId],
        client,
      );

      await appendAuditLog(
        {
          actor,
          action: 'break_queue_backup',
          targetType: 'break_poll',
          targetId: pollId,
          details: {
            stageName: poll.stage_name,
            previousTrackId: currentPlaying?.track_id ?? null,
            backupTrackId,
          },
        },
        client,
      );

      return poll.stage_name;
    }

    // 'next' or 'skip'
    if (currentPlaying) {
      await query(
        `UPDATE break_queue_items
            SET status = $2,
                ended_at = now()
          WHERE id = $1`,
        [currentPlaying.id, action === 'skip' ? 'skipped' : 'played'],
        client,
      );
    }

    const queueRows = await fetchQueueForPoll(pollId, client);
    const queuedRows = queueRows
      .filter((r) => r.status === 'queued')
      .map((r) => {
        const qualified = Math.max(0, Number(r.qualified_listens ?? 0));
        const trackVotes = Math.min(qualified, Math.max(0, Number(r.track_votes ?? 0)));
        return {
          row: r,
          votes: Math.max(0, Number(r.poll_votes ?? 0)),
          wilson: wilsonLowerBound(trackVotes, qualified),
          slotOrder: r.slot_order !== null ? Number(r.slot_order) : 999,
        };
      })
      .sort((a, b) =>
        poll.queue_locked
          ? Number(a.row.position) - Number(b.row.position) ||
            a.slotOrder - b.slotOrder ||
            a.row.id.localeCompare(b.row.id)
          : b.votes - a.votes ||
            b.wilson - a.wilson ||
            a.slotOrder - b.slotOrder ||
            Number(a.row.position) - Number(b.row.position),
      );

    const nextItem = queuedRows[0]?.row ?? null;
    if (nextItem) {
      await query(
        `UPDATE break_queue_items
            SET status = 'playing',
                started_at = now(),
                ended_at = NULL
          WHERE id = $1`,
        [nextItem.id],
        client,
      );
    }

    await appendAuditLog(
      {
        actor,
        action: 'break_queue_advanced',
        targetType: 'break_poll',
        targetId: pollId,
        details: {
          stageName: poll.stage_name,
          action,
          previousTrackId: currentPlaying?.track_id ?? null,
          nextTrackId: nextItem?.track_id ?? null,
        },
      },
      client,
    );

    return poll.stage_name;
  });

  invalidateBreakPollCache(stageName);
  return loadBreakPollById(pollId);
}

/**
 * Creates a fresh active poll on the same stage copying options & settings from an earlier poll.
 */
export async function relaunchPoll(pollId: string, actor: string): Promise<BreakPollView> {
  const sourceRes = await query<BreakPollRow>(
    `SELECT ${POLL_SELECT_COLUMNS}
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const source = sourceRes.rows[0];
  if (!source) {
    throw new ServiceError(404, 'not_found', 'Sondajul sursă nu a fost găsit.');
  }

  const optsRes = await query<{
    track_id: string;
    slot_order: number;
    is_wildcard: boolean;
    ai_transition_note: string;
  }>(
    `SELECT track_id, slot_order, is_wildcard, ai_transition_note
       FROM break_poll_options
      WHERE poll_id = $1
      ORDER BY slot_order ASC`,
    [pollId],
  );
  if (optsRes.rows.length < 2) {
    throw new ServiceError(
      400,
      'validation_failed',
      'Sondajul sursă nu are suficiente opțiuni pentru relansare.',
    );
  }

  return createBreakPoll(
    {
      stageName: source.stage_name,
      question: source.question,
      outgoingVibe: source.outgoing_vibe,
      incomingVibe: source.incoming_vibe,
      durationS: Number(source.duration_s),
      breakMinutes: Number(source.break_minutes ?? 20),
      mode: source.mode ?? 'single',
      picksMax: Number(source.picks_max ?? 1),
      energyTemplate: source.energy_template ?? null,
      sponsorLabel: sanitizeSponsorLabel(source.sponsor_label ?? null),
      aiGeneratedRationale: Boolean(source.ai_generated_rationale),
      aiProvider: source.ai_provider,
      relaunchedFrom: source.id,
      options: optsRes.rows.map((o) => ({
        trackId: o.track_id,
        slotOrder: Number(o.slot_order),
        isWildcard: Boolean(o.is_wildcard),
        aiTransitionNote: o.ai_transition_note,
      })),
    },
    actor,
  );
}

export async function getStageSettings(stageName: BreakStageName): Promise<StageSettingsView> {
  const row = await fetchStageSettingsRow(stageName);
  return StageSettingsViewSchema.parse({
    stageName,
    backupTrackId: row?.backup_track_id ?? null,
    sponsorLabel: sanitizeSponsorLabel(row?.sponsor_label ?? null),
    sponsorOn: Boolean(row?.sponsor_on ?? false),
    screenMode: row?.screen_mode ?? 'auto',
    updatedAt: row?.updated_at ? toIso(row.updated_at) : new Date().toISOString(),
  });
}

export async function updateStageSettings(
  stageName: BreakStageName,
  patch: StageSettingsPatchRequest,
  actor: string,
): Promise<StageSettingsView> {
  if (patch.backupTrackId !== undefined && patch.backupTrackId !== null) {
    const trackRes = await query<{ id: string }>(
      `SELECT id
         FROM tracks
        WHERE id = $1
          AND status = 'ready'
          AND moderation = 'approved'`,
      [patch.backupTrackId],
    );
    if (!trackRes.rows[0]) {
      throw new ServiceError(
        400,
        'validation_failed',
        'Piesa de rezervă trebuie să fie aprobată și analizată (status ready).',
      );
    }
  }

  const updated = await withTransaction(async (client) => {
    const existing = await fetchStageSettingsRow(stageName, client);
    const nextBackupTrackId =
      patch.backupTrackId !== undefined ? patch.backupTrackId : (existing?.backup_track_id ?? null);
    const nextSponsorLabel = sanitizeSponsorLabel(
      patch.sponsorLabel !== undefined ? patch.sponsorLabel : (existing?.sponsor_label ?? null),
    );
    const nextSponsorOn =
      patch.sponsorOn !== undefined ? patch.sponsorOn : Boolean(existing?.sponsor_on ?? false);
    const nextScreenMode: BreakScreenMode =
      patch.screenMode !== undefined ? patch.screenMode : (existing?.screen_mode ?? 'auto');

    const res = await query<StageSettingsRow>(
      `INSERT INTO stage_settings (stage_name, backup_track_id, sponsor_label, sponsor_on, screen_mode, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (stage_name)
       DO UPDATE SET backup_track_id = EXCLUDED.backup_track_id,
                     sponsor_label   = EXCLUDED.sponsor_label,
                     sponsor_on      = EXCLUDED.sponsor_on,
                     screen_mode     = EXCLUDED.screen_mode,
                     updated_at      = now()
       RETURNING stage_name, backup_track_id, sponsor_label, sponsor_on, screen_mode, updated_at`,
      [stageName, nextBackupTrackId, nextSponsorLabel, nextSponsorOn, nextScreenMode],
      client,
    );

    await appendAuditLog(
      {
        actor,
        action: 'stage_settings_updated',
        targetType: 'stage',
        targetId: stageName,
        details: {
          backupTrackId: nextBackupTrackId,
          sponsorLabel: nextSponsorLabel,
          sponsorOn: nextSponsorOn,
          screenMode: nextScreenMode,
        },
      },
      client,
    );

    return res.rows[0]!;
  });

  invalidateBreakPollCache(stageName);
  return StageSettingsViewSchema.parse({
    stageName: updated.stage_name,
    backupTrackId: updated.backup_track_id ?? null,
    sponsorLabel: sanitizeSponsorLabel(updated.sponsor_label ?? null),
    sponsorOn: Boolean(updated.sponsor_on),
    screenMode: updated.screen_mode,
    updatedAt: toIso(updated.updated_at),
  });
}

export interface DjOverviewStageSummary {
  stageName: BreakStageName;
  status: BreakPollStatus | 'idle';
  remainingS: number;
  remainingMs: number;
  paused: boolean;
  totalVotes: number;
  votesPerMin: number;
  nowPlaying: BreakQueueItemView | null;
  activePoll: {
    id: string;
    status: BreakPollStatus;
    mode: BreakPollMode;
    picksMax: number;
    breakMinutes: number;
    paused: boolean;
    remainingS: number;
    remainingMs: number;
    votesPerMin: number;
    totalVotes: number;
    nowPlaying: BreakQueueItemView | null;
    pulse: BreakPollPulse;
  } | null;
  settings: StageSettingsView;
}

export interface DjOverviewResponse {
  stages: DjOverviewStageSummary[];
  serverNow: string;
}

export async function getDjOverview(): Promise<DjOverviewResponse> {
  const [snapshots, settingsRes] = await Promise.all([
    Promise.all(BREAK_STAGE_NAMES.map((stageName) => getBreakPollSnapshot(stageName))),
    query<StageSettingsRow>(
      `SELECT stage_name, backup_track_id, sponsor_label, sponsor_on, screen_mode, updated_at
         FROM stage_settings`,
      [],
    ),
  ]);

  const settingsMap = new Map(settingsRes.rows.map((r) => [r.stage_name, r]));
  const nowIso = new Date().toISOString();

  const stages: DjOverviewStageSummary[] = BREAK_STAGE_NAMES.map((stageName, idx) => {
    const snap = snapshots[idx]!.snapshot;
    const poll = snap.poll;
    const row = settingsMap.get(stageName);
    const settings = StageSettingsViewSchema.parse({
      stageName,
      backupTrackId: row?.backup_track_id ?? null,
      sponsorLabel: sanitizeSponsorLabel(row?.sponsor_label ?? null),
      sponsorOn: Boolean(row?.sponsor_on ?? false),
      screenMode: row?.screen_mode ?? 'auto',
      updatedAt: row?.updated_at ? toIso(row.updated_at) : nowIso,
    });

    const pulse: BreakPollPulse = poll?.pulse ?? {
      votesPerMin: 0,
      reactions: { moreEnergy: 0, calmer: 0, love: 0 },
    };

    const activeSummary = poll
      ? {
          id: poll.id,
          status: poll.status,
          mode: poll.mode ?? 'single',
          picksMax: poll.picksMax ?? 1,
          breakMinutes: poll.breakMinutes ?? 20,
          paused: Boolean(poll.paused),
          remainingS: Math.ceil(poll.remainingMs / 1000),
          remainingMs: poll.remainingMs,
          votesPerMin: pulse.votesPerMin,
          totalVotes: poll.totalVotes,
          nowPlaying: poll.nowPlaying ?? null,
          pulse,
        }
      : null;

    return {
      stageName,
      status: activeSummary ? activeSummary.status : 'idle',
      remainingS: activeSummary?.remainingS ?? 0,
      remainingMs: activeSummary?.remainingMs ?? 0,
      paused: activeSummary?.paused ?? false,
      totalVotes: activeSummary?.totalVotes ?? 0,
      votesPerMin: activeSummary?.votesPerMin ?? 0,
      nowPlaying: activeSummary?.nowPlaying ?? null,
      activePoll: activeSummary,
      settings,
    };
  });

  return { stages, serverNow: nowIso };
}

export interface DjHistoryPlayedTrack {
  trackId: string;
  title: string;
  artistName: string;
  durationS: number | null;
  source: BreakQueueItemSource;
  status: BreakQueueItemStatus;
  startedAt: string | null;
  endedAt: string | null;
}

export interface DjHistoryItem {
  id: string;
  stageName: BreakStageName;
  question: string;
  status: BreakPollStatus;
  mode: BreakPollMode;
  picksMax: number;
  breakMinutes: number;
  totalVotes: number;
  startsAt: string;
  endsAt: string;
  closedAt: string | null;
  relaunchedFrom: string | null;
  winnerTrackId: string | null;
  winner: {
    trackId: string;
    title: string;
    artistName: string;
  } | null;
  playedTracks: DjHistoryPlayedTrack[];
  tracksPlayed: DjHistoryPlayedTrack[];
}

export interface DjHistoryResponse {
  items: DjHistoryItem[];
}

export async function getDjHistory(
  stage?: BreakStageName,
  limit = 20,
): Promise<DjHistoryResponse> {
  const clampedLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const params: unknown[] = [];
  let stageFilter = '';
  if (stage) {
    params.push(stage);
    stageFilter = `AND bp.stage_name = $${params.length}`;
  }
  params.push(clampedLimit);

  const pollsRes = await query<{
    id: string;
    stage_name: BreakStageName;
    question: string;
    status: BreakPollStatus;
    mode: BreakPollMode;
    picks_max: number;
    break_minutes: number;
    starts_at: Date;
    ends_at: Date;
    closed_at: Date | null;
    relaunched_from: string | null;
    winner_track_id: string | null;
    winner_title: string | null;
    winner_artist: string | null;
    total_votes: number;
  }>(
    `SELECT bp.id,
            bp.stage_name,
            bp.question,
            bp.status,
            bp.mode,
            bp.picks_max,
            bp.break_minutes,
            bp.starts_at,
            bp.ends_at,
            bp.closed_at,
            bp.relaunched_from,
            bp.winner_track_id,
            wt.title AS winner_title,
            wa.stage_name AS winner_artist,
            COALESCE(vc.total_votes, 0) AS total_votes
       FROM break_polls bp
       LEFT JOIN tracks wt ON wt.id = bp.winner_track_id
       LEFT JOIN artists wa ON wa.id = wt.artist_id
       LEFT JOIN (
         SELECT poll_id, count(*) AS total_votes
           FROM break_poll_votes
          GROUP BY poll_id
       ) vc ON vc.poll_id = bp.id
      WHERE bp.status IN ('closed', 'cancelled')
        ${stageFilter}
      ORDER BY COALESCE(bp.closed_at, bp.ends_at) DESC, bp.created_at DESC
      LIMIT $${params.length}::int`,
    params,
  );

  const pollIds = pollsRes.rows.map((r) => r.id);
  const playedByPoll = new Map<string, DjHistoryPlayedTrack[]>();

  if (pollIds.length > 0) {
    const playedRes = await query<{
      poll_id: string;
      track_id: string;
      title: string;
      artist_name: string;
      duration_s: number | null;
      source: BreakQueueItemSource;
      status: BreakQueueItemStatus;
      started_at: Date | null;
      ended_at: Date | null;
    }>(
      `SELECT q.poll_id,
              q.track_id,
              t.title,
              ar.stage_name AS artist_name,
              t.duration_s,
              q.source,
              q.status,
              q.started_at,
              q.ended_at
         FROM break_queue_items q
         JOIN tracks t ON t.id = q.track_id
         JOIN artists ar ON ar.id = t.artist_id
        WHERE q.poll_id = ANY($1::uuid[])
          AND (q.status IN ('played', 'playing') OR q.started_at IS NOT NULL)
        ORDER BY q.started_at ASC NULLS LAST, q.position ASC`,
      [pollIds],
    );

    for (const row of playedRes.rows) {
      const list = playedByPoll.get(row.poll_id) ?? [];
      list.push({
        trackId: row.track_id,
        title: row.title,
        artistName: row.artist_name,
        durationS: row.duration_s !== null ? Number(row.duration_s) : null,
        source: row.source,
        status: row.status,
        startedAt: row.started_at ? toIso(row.started_at) : null,
        endedAt: row.ended_at ? toIso(row.ended_at) : null,
      });
      playedByPoll.set(row.poll_id, list);
    }
  }

  return {
    items: pollsRes.rows.map((row) => {
      const playedTracks = playedByPoll.get(row.id) ?? [];
      return {
        id: row.id,
        stageName: row.stage_name,
        question: row.question,
        status: row.status,
        mode: row.mode ?? 'single',
        picksMax: Number(row.picks_max ?? 1),
        breakMinutes: Number(row.break_minutes ?? 20),
        totalVotes: Math.max(0, Number(row.total_votes ?? 0)),
        startsAt: toIso(row.starts_at),
        endsAt: toIso(row.ends_at),
        closedAt: row.closed_at ? toIso(row.closed_at) : null,
        relaunchedFrom: row.relaunched_from ?? null,
        winnerTrackId: row.winner_track_id ?? null,
        winner:
          row.winner_track_id && row.winner_title && row.winner_artist
            ? {
                trackId: row.winner_track_id,
                title: row.winner_title,
                artistName: row.winner_artist,
              }
            : null,
        playedTracks,
        tracksPlayed: playedTracks,
      };
    }),
  };
}

export interface SetlistCsvResult {
  csv: string;
  fileName: string;
  stageName: BreakStageName;
  rowCount: number;
}

const SETLIST_CSV_HEADERS = ['ora', 'scena', 'titlu', 'artist', 'durata_s', 'sursa'] as const;

/**
 * Builds an RFC-4180 formula-safe CSV setlist for royalty / performance reporting.
 * Columns: `ora,scena,titlu,artist,durata_s,sursa`.
 */
export async function buildSetlistCsv(pollId: string): Promise<SetlistCsvResult> {
  const pollRes = await query<{
    id: string;
    stage_name: BreakStageName;
    closed_at: Date | null;
    ends_at: Date;
    winner_track_id: string | null;
  }>(
    `SELECT id, stage_name, closed_at, ends_at, winner_track_id
       FROM break_polls
      WHERE id = $1`,
    [pollId],
  );
  const poll = pollRes.rows[0];
  if (!poll) {
    throw new ServiceError(404, 'not_found', 'Sondajul de pauză nu a fost găsit.');
  }

  const playedRes = await query<{
    started_at: Date | null;
    title: string;
    artist_name: string;
    duration_s: number | null;
    trim_start_s: number | null;
    trim_end_s: number | null;
    source: BreakQueueItemSource;
  }>(
    `SELECT q.started_at,
            t.title,
            ar.stage_name AS artist_name,
            t.duration_s,
            t.trim_start_s,
            t.trim_end_s,
            q.source
       FROM break_queue_items q
       JOIN tracks t ON t.id = q.track_id
       JOIN artists ar ON ar.id = t.artist_id
      WHERE q.poll_id = $1
        AND (q.status IN ('played', 'playing') OR q.started_at IS NOT NULL)
      ORDER BY q.started_at ASC NULLS LAST, q.position ASC`,
    [pollId],
  );

  const lines: string[] = [SETLIST_CSV_HEADERS.join(',')];
  const fallbackTime = toIso(poll.closed_at ?? poll.ends_at);
  let rows = playedRes.rows;

  // Fallback for single-track polls closed without clicking queue advance: include winner track.
  if (rows.length === 0 && poll.winner_track_id) {
    const winnerRes = await query<{
      title: string;
      artist_name: string;
      duration_s: number | null;
      trim_start_s: number | null;
      trim_end_s: number | null;
    }>(
      `SELECT t.title, ar.stage_name AS artist_name, t.duration_s, t.trim_start_s, t.trim_end_s
         FROM tracks t
         JOIN artists ar ON ar.id = t.artist_id
        WHERE t.id = $1`,
      [poll.winner_track_id],
    );
    const w = winnerRes.rows[0];
    if (w) {
      rows = [
        {
          started_at: poll.closed_at ?? poll.ends_at,
          title: w.title,
          artist_name: w.artist_name,
          duration_s: w.duration_s,
          trim_start_s: w.trim_start_s,
          trim_end_s: w.trim_end_s,
          source: 'vote',
        },
      ];
    }
  }

  for (const row of rows) {
    const { durationS, effectiveDurationS } = computeEffectiveDurationS(row);
    const durataCell = durationS !== null ? Math.round(effectiveDurationS) : '';
    const cells: Array<string | number> = [
      row.started_at ? toIso(row.started_at) : fallbackTime,
      poll.stage_name,
      row.title,
      row.artist_name,
      durataCell,
      row.source,
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }

  const stageSlug = poll.stage_name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const fileName = `setlist-${stageSlug}-${poll.id.slice(0, 8)}.csv`;

  return {
    csv: `${lines.join('\r\n')}\r\n`,
    fileName,
    stageName: poll.stage_name,
    rowCount: rows.length,
  };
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
    votedOptionIds: [],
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
      const votedOptionIds: string[] = [];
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
              AND v.poll_id = ANY($2::uuid[])
            ORDER BY o.slot_order ASC, v.created_at ASC`,
          [voterSession.voterId, pollIdsToCheck],
        );

        for (const vr of voteRows.rows) {
          if (snapshot.poll && vr.poll_id === snapshot.poll.id) {
            hasVoted = true;
            if (!votedOptionIds.includes(vr.option_id)) {
              votedOptionIds.push(vr.option_id);
            }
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
        votedOptionId: votedOptionIds[0] ?? null,
        votedOptionIds,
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
 * Deterministically picks the first active seeded demo ticket code
 * (preferring `ENCORE-2026-0001..0050`, falling back to legacy `HACKSTAGE-2026-0001..0050`)
 * whose salted SHA-256 hash exists in `ticket_codes`.
 */
export async function pickSeededDemoTicketCode(): Promise<DemoTicketResponse> {
  const candidates: Array<{ code: string; hash: string }> = [];
  for (const prefix of ['ENCORE-2026', 'HACKSTAGE-2026'] as const) {
    for (let i = 1; i <= DEMO_TICKET_COUNT; i += 1) {
      const code = `${prefix}-${String(i).padStart(4, '0')}`;
      candidates.push({ code, hash: hashTicketCode(code) });
    }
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
      'Nu există coduri de bilet demo active în baza de date. Importă un CSV cu bilete din Dashboard Label.',
    );
  }

  return DemoTicketResponseSchema.parse({
    code: match.code,
    isDemoUtility: true,
    note: DEMO_TICKET_NOTE,
  });
}
