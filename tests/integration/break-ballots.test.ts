/**
 * Real PostgreSQL 16 integration tests for Wave 3 DJ Console v2:
 * - 2..12 option curation, 60-minute anti-repeat exclusion, and orderByEnergyTemplate
 * - Playlist mode (picksMax=3) multi-pick ballots, duplicate 409, >picksMax 400, /vote<->/ballot parity
 * - Timer controls (add30, pause, resume, cancel) + 0-vote close never crowning a fake winner
 * - Break queue (live vote order, fitsBreakWindow, reorder+lock, next/skip/backup/unlock)
 * - Crowd pulse reactions with 20s per-voter cooldown
 * - Relaunch, 3-stage overview, stage settings, history, and RFC-4180 formula-safe setlist.csv
 */
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import type * as DbClientMod from '@/server/db/client';
import type * as AuthMod from '@/server/security/auth';
import type * as HashMod from '@/server/security/hash';
import type * as RateLimitMod from '@/server/security/rate-limit';
import type * as CuratorMod from '@/server/analysis/break-curator';
import type * as BreakPollsServiceMod from '@/server/voting/break-polls';
import type * as DjSuggestRouteMod from '@/app/api/dj/break-polls/suggest/route';
import type * as DjCreatePollRouteMod from '@/app/api/dj/break-polls/route';
import type * as DjClosePollRouteMod from '@/app/api/dj/break-polls/[id]/close/route';
import type * as DjTimerRouteMod from '@/app/api/dj/break-polls/[id]/timer/route';
import type * as DjQueueRouteMod from '@/app/api/dj/break-polls/[id]/queue/route';
import type * as DjQueueAdvanceRouteMod from '@/app/api/dj/break-polls/[id]/queue/advance/route';
import type * as DjRelaunchRouteMod from '@/app/api/dj/break-polls/[id]/relaunch/route';
import type * as DjSetlistRouteMod from '@/app/api/dj/break-polls/[id]/setlist.csv/route';
import type * as DjOverviewRouteMod from '@/app/api/dj/overview/route';
import type * as DjHistoryRouteMod from '@/app/api/dj/history/route';
import type * as DjStagesRouteMod from '@/app/api/dj/stages/[stage]/route';
import type * as ActivePollRouteMod from '@/app/api/break-polls/active/route';
import type * as BallotRouteMod from '@/app/api/break-polls/[id]/ballot/route';
import type * as VoteRouteMod from '@/app/api/break-polls/[id]/vote/route';
import type * as ReactRouteMod from '@/app/api/break-polls/[id]/react/route';
import {
  ActiveBreakPollResponseSchema,
  BreakPollViewSchema,
  CastBreakBallotResponseSchema,
  CloseBreakPollResponseSchema,
  StageSettingsViewSchema,
  SuggestBreakPollResponseSchema,
} from '@/shared/contracts';
import type { BreakStageName, Genre, Mood } from '@/shared/taxonomy';

async function probeDatabase(): Promise<{ ok: true } | { ok: false; reason: string }> {
  let url: string;
  try {
    url = getEnv().DATABASE_URL;
  } catch (err) {
    return { ok: false, reason: `env invalid: ${(err as Error).message}` };
  }
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    const res = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables
        WHERE table_name IN (
          'break_polls','break_poll_options','break_poll_votes',
          'break_poll_ballots','break_queue_items','stage_settings','break_reactions'
        )`,
    );
    if ((res.rows[0]?.n ?? 0) < 7) {
      return { ok: false, reason: '0004_encore_v2 schema not migrated (run npm run db:migrate)' };
    }
    return { ok: true };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    return { ok: false, reason: `${e.code ?? 'ERR'}: ${e.message}` };
  } finally {
    await client.end().catch(() => undefined);
  }
}

const probe = await probeDatabase();
const REQUIRE_DB = process.env.REQUIRE_DB === '1';
if (!probe.ok) {
  const msg = `[break-ballots] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

interface SeededTrack {
  artistId: string;
  trackId: string;
  sha256: string;
  title: string;
  artistName: string;
  moods: Mood[];
  durationS: number;
}

describe.skipIf(!probe.ok)('DJ Console v2: 2-12 polls, ballots, timer, queue, reactions, relaunch, overview, history & setlist CSV', () => {
  let query: typeof DbClientMod.query;
  let closePool: typeof DbClientMod.closePool;
  let createDashboardCookieHeader: typeof AuthMod.createDashboardCookieHeader;
  let createVoterCookieHeader: typeof AuthMod.createVoterCookieHeader;
  let saltedHash: typeof HashMod.saltedHash;
  let resetRateLimits: typeof RateLimitMod.resetRateLimits;
  let orderByEnergyTemplate: typeof CuratorMod.orderByEnergyTemplate;
  let suggestBreakPoll: typeof CuratorMod.suggestBreakPoll;
  let invalidateBreakPollCache: typeof BreakPollsServiceMod.invalidateBreakPollCache;

  let djSuggestPost: typeof DjSuggestRouteMod.POST;
  let djCreatePollPost: typeof DjCreatePollRouteMod.POST;
  let djClosePollPost: typeof DjClosePollRouteMod.POST;
  let djTimerPost: typeof DjTimerRouteMod.POST;
  let djQueuePut: typeof DjQueueRouteMod.PUT;
  let djQueueAdvancePost: typeof DjQueueAdvanceRouteMod.POST;
  let djRelaunchPost: typeof DjRelaunchRouteMod.POST;
  let djSetlistGet: typeof DjSetlistRouteMod.GET;
  let djOverviewGet: typeof DjOverviewRouteMod.GET;
  let djHistoryGet: typeof DjHistoryRouteMod.GET;
  let djStagePatch: typeof DjStagesRouteMod.PATCH;
  let djStageGet: typeof DjStagesRouteMod.GET;
  let activePollGet: typeof ActivePollRouteMod.GET;
  let ballotPost: typeof BallotRouteMod.POST;
  let votePost: typeof VoteRouteMod.POST;
  let reactPost: typeof ReactRouteMod.POST;

  const runTag = randomUUID().slice(0, 8);
  const fixtures: SeededTrack[] = [];
  const createdPollIds: string[] = [];
  const createdVoterIds: string[] = [];
  let dashCookie = '';
  let liveRoomVoterId = '';
  const ticketVoterIds: string[] = [];

  async function seedTrack(spec: {
    index: number;
    title?: string;
    genre: Genre;
    moods: Mood[];
    durationS: number;
    isSigned: boolean;
  }): Promise<SeededTrack> {
    const artistName = `Ballot Artist ${runTag}-${spec.index}`;
    const artistRes = await query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
       VALUES ($1, NULL, $2, true, false)
       RETURNING id`,
      [artistName, spec.isSigned],
    );
    const artistId = artistRes.rows[0]!.id;
    const trackId = randomUUID();
    const sha256 = createHash('sha256').update(`bb-test-${runTag}-${spec.index}`).digest('hex');
    const title = spec.title ?? `Ballot Track ${runTag}-${spec.index}`;

    await query(
      `INSERT INTO analyses (
         sha256, provider, model, genre, secondary_genre, manual_genre_override,
         moods, language, vocal, confidence, distinctive, strengths, gaps,
         mentorship_notes, content_flags, transcript_excerpt, candidate_hooks, ugc_captions,
         tokens_in, tokens_out, estimated_cost_usd, latency_ms
       )
       VALUES (
         $1, 'mock', 'ballot-test-v1', $2, NULL, NULL,
         $3::jsonb, 'ro', 'female', 'high',
         'Piesă de test pregătită pentru consola DJ v2.',
         '["Energie curată","Hook clar"]'::jsonb, '["Spațiu pe bridge"]'::jsonb,
         '["Curăță joasele","Ridică vocea +1 dB","Adaugă spațiu stereo"]'::jsonb,
         '[]'::jsonb, NULL,
         '[{"start_s":0,"end_s":15,"reason":"Hook clar","life_moment_caption":"Moment de scenă live."},{"start_s":5,"end_s":20,"reason":"Refren plin","life_moment_caption":"Luminile urcă pe scenă."}]'::jsonb,
         '["15 secunde de energie live.","Pauza care aprinde scena.","Hook curat pentru festival."]'::jsonb,
         400, 150, 0.001, 100
       )
       ON CONFLICT (sha256) DO NOTHING`,
      [sha256, spec.genre, JSON.stringify(spec.moods)],
    );

    await query(
      `INSERT INTO tracks (
         id, artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
         duration_s, hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed
       )
       VALUES ($1, $2, 'demo', $3, $4, $5, 'audio/wav', 88200, $6, 0, 15, 'ready', 'approved', true, false)`,
      [trackId, artistId, title, `tracks/${trackId}/fixture.wav`, sha256, spec.durationS],
    );

    return { artistId, trackId, sha256, title, artistName, moods: spec.moods, durationS: spec.durationS };
  }

  async function createVoter(kind: 'live_room' | 'ticket', label: string): Promise<string> {
    const res = await query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, $2) RETURNING id`,
      [saltedHash(`bb-voter-${runTag}-${label}`), kind],
    );
    const id = res.rows[0]!.id;
    createdVoterIds.push(id);
    return id;
  }

  async function closeActiveOnStage(stage: BreakStageName): Promise<void> {
    await query(
      `UPDATE break_polls SET status = 'cancelled', closed_at = now(), paused_at = NULL
        WHERE stage_name = $1 AND status = 'active'`,
      [stage],
    );
    invalidateBreakPollCache(stage);
  }

  beforeAll(async () => {
    const db = await import('@/server/db/client');
    query = db.query;
    closePool = db.closePool;
    const auth = await import('@/server/security/auth');
    createDashboardCookieHeader = auth.createDashboardCookieHeader;
    createVoterCookieHeader = auth.createVoterCookieHeader;
    saltedHash = (await import('@/server/security/hash')).saltedHash;
    resetRateLimits = (await import('@/server/security/rate-limit')).resetRateLimits;
    const curator = await import('@/server/analysis/break-curator');
    orderByEnergyTemplate = curator.orderByEnergyTemplate;
    suggestBreakPoll = curator.suggestBreakPoll;
    invalidateBreakPollCache = (await import('@/server/voting/break-polls')).invalidateBreakPollCache;

    djSuggestPost = (await import('@/app/api/dj/break-polls/suggest/route')).POST;
    djCreatePollPost = (await import('@/app/api/dj/break-polls/route')).POST;
    djClosePollPost = (await import('@/app/api/dj/break-polls/[id]/close/route')).POST;
    djTimerPost = (await import('@/app/api/dj/break-polls/[id]/timer/route')).POST;
    djQueuePut = (await import('@/app/api/dj/break-polls/[id]/queue/route')).PUT;
    djQueueAdvancePost = (await import('@/app/api/dj/break-polls/[id]/queue/advance/route')).POST;
    djRelaunchPost = (await import('@/app/api/dj/break-polls/[id]/relaunch/route')).POST;
    djSetlistGet = (await import('@/app/api/dj/break-polls/[id]/setlist.csv/route')).GET;
    djOverviewGet = (await import('@/app/api/dj/overview/route')).GET;
    djHistoryGet = (await import('@/app/api/dj/history/route')).GET;
    const stagesMod = await import('@/app/api/dj/stages/[stage]/route');
    djStagePatch = stagesMod.PATCH;
    djStageGet = stagesMod.GET;
    activePollGet = (await import('@/app/api/break-polls/active/route')).GET;
    ballotPost = (await import('@/app/api/break-polls/[id]/ballot/route')).POST;
    votePost = (await import('@/app/api/break-polls/[id]/vote/route')).POST;
    reactPost = (await import('@/app/api/break-polls/[id]/react/route')).POST;

    dashCookie = createDashboardCookieHeader('dj-v2-test').split(';')[0]!;

    await closeActiveOnStage('Scena Principala');
    await closeActiveOnStage('Scena Apus');
    await closeActiveOnStage('Scena Noapte');

    // Seed 14 tracks (12 for full-range poll + 1 formula-title track + 1 dedicated backup track)
    const genres: Genre[] = [
      'house', 'trap', 'pop', 'rnb_soul', 'techno', 'drum_and_bass',
      'indie_alternativ', 'hip_hop', 'drill', 'electronic_experimental',
      'etno_fusion', 'rock_metal', 'house', 'pop',
    ];
    const moodCycle: Mood[][] = [
      ['relaxat'],
      ['melancolic'],
      ['intunecat'],
      ['festiv'],
      ['energic'],
      ['agresiv'],
    ];

    for (let i = 0; i < 14; i += 1) {
      fixtures.push(
        await seedTrack({
          index: i,
          title: i === 12 ? '=HYPERLINK("http://evil") Formula Track' : undefined,
          genre: genres[i]!,
          moods: moodCycle[i % moodCycle.length]!,
          durationS: 120 + i * 15, // 120s .. 315s
          isSigned: i % 3 !== 0,
        }),
      );
    }

    liveRoomVoterId = await createVoter('live_room', 'live-1');
    for (let i = 0; i < 6; i += 1) {
      ticketVoterIds.push(await createVoter('ticket', `ticket-${i}`));
    }
  });

  beforeEach(() => {
    resetRateLimits();
  });

  afterAll(async () => {
    if (createdPollIds.length > 0) {
      await query('DELETE FROM break_polls WHERE id = ANY($1::uuid[])', [createdPollIds]).catch(() => undefined);
    }
    if (createdVoterIds.length > 0) {
      await query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [createdVoterIds]).catch(() => undefined);
    }
    await query(
      `DELETE FROM stage_settings WHERE stage_name IN ('Scena Principala','Scena Apus','Scena Noapte')`,
    ).catch(() => undefined);
    const artistIds = fixtures.map((f) => f.artistId);
    if (artistIds.length > 0) {
      await query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [artistIds]).catch(() => undefined);
    }
    const shas = fixtures.map((f) => f.sha256);
    if (shas.length > 0) {
      await query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [shas]).catch(() => undefined);
    }
    invalidateBreakPollCache();
    await closePool();
  });

  it('1: supports 2..12 curator options, energy templates, and 2-option + 12-option poll creation', async () => {
    // Curator 2-option & 12-option via API
    const suggest2Res = await djSuggestPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Apus',
          outgoingVibe: { genre: 'trap', energy: 3 },
          incomingVibe: { genre: 'house', energy: 5 },
          optionCount: 2,
        }),
      }),
    );
    expect(suggest2Res.status).toBe(200);
    const suggest2 = SuggestBreakPollResponseSchema.parse(await suggest2Res.json());
    expect(suggest2.options).toHaveLength(2);
    expect(suggest2.options.filter((o) => o.isWildcard).length).toBeLessThanOrEqual(1);

    const suggest12Res = await djSuggestPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls/suggest', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Apus',
          outgoingVibe: { genre: 'trap', energy: 3 },
          incomingVibe: { genre: 'house', energy: 5 },
          optionCount: 12,
        }),
      }),
    );
    expect(suggest12Res.status).toBe(200);
    const suggest12 = SuggestBreakPollResponseSchema.parse(await suggest12Res.json());
    expect(suggest12.options).toHaveLength(12);
    expect(suggest12.options.filter((o) => o.isWildcard)).toHaveLength(1);

    // Energy templates produce distinct deterministic orderings
    const sample = [
      { trackId: 'a', moods: ['agresiv'] as Mood[] },
      { trackId: 'b', moods: ['relaxat'] as Mood[] },
      { trackId: 'c', moods: ['intunecat'] as Mood[] },
      { trackId: 'd', moods: ['energic'] as Mood[] },
    ];
    expect(orderByEnergyTemplate(sample, 'rise').map((x) => x.trackId)).toEqual(['b', 'c', 'd', 'a']);
    expect(orderByEnergyTemplate(sample, 'fall').map((x) => x.trackId)).toEqual(['a', 'd', 'c', 'b']);
    expect(orderByEnergyTemplate(sample, 'wave')[0]!.trackId).toBe('b');
    expect(['a', 'd']).toContain(orderByEnergyTemplate(sample, 'wave')[1]!.trackId);
    expect(orderByEnergyTemplate(sample, 'steady')[0]!.trackId).toBe('c');

    // Create 2-option single poll -> close with 0 votes -> winnerTrackId MUST be null!
    const create2Res = await djCreatePollPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Apus',
          question: `Duel 2 piese (${runTag})?`,
          outgoingVibe: 'Trap 3/5',
          incomingVibe: 'House 5/5',
          mode: 'single',
          picksMax: 3, // MUST be forced to 1 in single mode
          options: fixtures.slice(0, 2).map((f, idx) => ({
            trackId: f.trackId,
            slotOrder: idx + 1,
            isWildcard: idx === 0,
            aiTransitionNote: `Tranziție curată pentru opțiunea ${idx + 1}.`,
          })),
        }),
      }),
    );
    expect(create2Res.status).toBe(201);
    const poll2 = BreakPollViewSchema.parse(await create2Res.json());
    createdPollIds.push(poll2.id);
    expect(poll2.options).toHaveLength(2);
    expect(poll2.mode).toBe('single');
    expect(poll2.picksMax).toBe(1);
    expect(poll2.durationS).toBe(60);
    expect(poll2.queue).toHaveLength(2);

    const zeroCloseRes = await djClosePollPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll2.id}/close`, {
        method: 'POST',
        headers: { cookie: dashCookie },
      }),
      { params: Promise.resolve({ id: poll2.id }) },
    );
    expect(zeroCloseRes.status).toBe(200);
    const zeroClosed = CloseBreakPollResponseSchema.parse(await zeroCloseRes.json());
    expect(zeroClosed.winnerTrackId).toBeNull();
    expect(zeroClosed.tieBreakUsed).toBe('none');

    // Create 12-option playlist poll (without explicit durationS -> defaults to breakMinutes * 60)
    const create12Res = await djCreatePollPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Apus',
          question: `Playlist 12 piese (${runTag})?`,
          outgoingVibe: 'Trap 3/5',
          incomingVibe: 'House 5/5',
          mode: 'playlist',
          picksMax: 3,
          breakMinutes: 10, // 600s budget -> early tracks fit, tail tracks exceed break window!
          energyTemplate: 'wave',
          options: fixtures.slice(0, 12).map((f, idx) => ({
            trackId: f.trackId,
            slotOrder: idx + 1,
            isWildcard: idx === 0,
            aiTransitionNote: `Punte playlist #${idx + 1} calibrată pe energie.`,
          })),
        }),
      }),
    );
    expect(create12Res.status).toBe(201);
    const poll12 = BreakPollViewSchema.parse(await create12Res.json());
    createdPollIds.push(poll12.id);
    expect(poll12.options).toHaveLength(12);
    expect(poll12.mode).toBe('playlist');
    expect(poll12.picksMax).toBe(3);
    expect(poll12.breakMinutes).toBe(10);
    expect(poll12.durationS).toBe(600);
    expect(poll12.energyTemplate).toBe('wave');
    expect(poll12.queue).toHaveLength(12);
    expect(poll12.queue!.some((q) => q.fitsBreakWindow === true)).toBe(true);
    expect(poll12.queue!.some((q) => q.fitsBreakWindow === false)).toBe(true);
    expect(poll12.queue![0]!.audioUrl).toBeTruthy();
    expect(poll12.queue![0]!.durationS).toBeGreaterThan(0);

    // Cleanly cancel poll12 via /close { cancel: true }
    const cancelRes = await djClosePollPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll12.id}/close`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ cancel: true }),
      }),
      { params: Promise.resolve({ id: poll12.id }) },
    );
    expect(cancelRes.status).toBe(200);
    const cancelled = CloseBreakPollResponseSchema.parse(await cancelRes.json());
    expect(cancelled.poll.status).toBe('cancelled');
    expect(cancelled.winnerTrackId).toBeNull();
  });

  it('2: playlist ballot (picksMax=3), duplicate 409, >picksMax 400, /vote parity, and reactions 20s cooldown', async () => {
    await closeActiveOnStage('Scena Principala');

    const createRes = await djCreatePollPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Principala',
          question: `Playlist Principală (${runTag})?`,
          outgoingVibe: 'Pop 3/5',
          incomingVibe: 'Techno 5/5',
          mode: 'playlist',
          picksMax: 3,
          breakMinutes: 15,
          durationS: 300,
          options: fixtures.slice(0, 5).map((f, idx) => ({
            trackId: f.trackId,
            slotOrder: idx + 1,
            isWildcard: idx === 0,
            aiTransitionNote: `Opțiune playlist principală #${idx + 1}.`,
          })),
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const poll = BreakPollViewSchema.parse(await createRes.json());
    createdPollIds.push(poll.id);

    const optIds = poll.options.map((o) => o.id);
    const pollCtx = { params: Promise.resolve({ id: poll.id }) };
    const liveCookie = createVoterCookieHeader(liveRoomVoterId, 'live_room').split(';')[0]!;
    const ticket0 = createVoterCookieHeader(ticketVoterIds[0]!, 'ticket').split(';')[0]!;
    const ticket1 = createVoterCookieHeader(ticketVoterIds[1]!, 'ticket').split(';')[0]!;
    const ticket2 = createVoterCookieHeader(ticketVoterIds[2]!, 'ticket').split(';')[0]!;

    // live_room voter gets 403 ticket_required on /ballot and /react
    const liveBallotRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: liveCookie },
        body: JSON.stringify({ optionIds: [optIds[0]!] }),
      }),
      pollCtx,
    );
    expect(liveBallotRes.status).toBe(403);

    const liveReactRes = await reactPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/react`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: liveCookie },
        body: JSON.stringify({ kind: 'more_energy' }),
      }),
      pollCtx,
    );
    expect(liveReactRes.status).toBe(403);

    // > picksMax (4 picks when picksMax=3) -> 400 validation_failed
    const tooManyRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ optionIds: optIds.slice(0, 4) }),
      }),
      pollCtx,
    );
    expect(tooManyRes.status).toBe(400);

    // Valid 3-pick ballot -> 201
    const ballotRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ optionIds: [optIds[2]!, optIds[0]!, optIds[4]!] }),
      }),
      pollCtx,
    );
    expect(ballotRes.status).toBe(201);
    const ballotBody = CastBreakBallotResponseSchema.parse(await ballotRes.json());
    expect(ballotBody.optionIds).toHaveLength(3);
    expect(ballotBody.totalVotes).toBe(3);

    // Duplicate ballot by same voter -> 409 ALREADY_VOTED
    const dupBallotRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ optionIds: [optIds[1]!] }),
      }),
      pollCtx,
    );
    expect(dupBallotRes.status).toBe(409);

    // Calling legacy /vote after /ballot by same voter ALSO returns 409!
    const voteAfterBallotRes = await votePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ optionId: optIds[1]! }),
      }),
      pollCtx,
    );
    expect(voteAfterBallotRes.status).toBe(409);

    // Calling /vote first with ticket1 succeeds (201), then /ballot returns 409!
    const singleVoteRes = await votePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket1 },
        body: JSON.stringify({ optionId: optIds[2]! }),
      }),
      pollCtx,
    );
    expect(singleVoteRes.status).toBe(201);

    const ballotAfterVoteRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket1 },
        body: JSON.stringify({ optionIds: [optIds[3]!] }),
      }),
      pollCtx,
    );
    expect(ballotAfterVoteRes.status).toBe(409);

    // Concurrent burst of 5 ballots by ticket2 -> 1x 201, 4x 409, 0x 500
    const burst = await Promise.all(
      Array.from({ length: 5 }, () =>
        ballotPost(
          new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ticket2 },
            body: JSON.stringify({ optionIds: [optIds[2]!, optIds[3]!] }),
          }),
          pollCtx,
        ),
      ),
    );
    const burstStatuses = burst.map((r) => r.status);
    expect(burstStatuses.filter((s) => s === 201)).toHaveLength(1);
    expect(burstStatuses.filter((s) => s === 409)).toHaveLength(4);
    expect(burstStatuses.filter((s) => s >= 500)).toHaveLength(0);

    // Viewer enrichment reports all 3 votedOptionIds for ticket0
    const activeRes = await activePollGet(
      new Request('http://127.0.0.1:3000/api/break-polls/active?stage=Scena%20Principala', {
        headers: { cookie: ticket0 },
      }),
    );
    expect(activeRes.status).toBe(200);
    const activeBody = ActiveBreakPollResponseSchema.parse(await activeRes.json());
    expect(activeBody.viewer.hasVoted).toBe(true);
    expect(activeBody.viewer.votedOptionIds).toHaveLength(3);
    expect(activeBody.viewer.votedOptionIds).toContain(optIds[0]!);
    expect(activeBody.viewer.votedOptionIds).toContain(optIds[2]!);
    expect(activeBody.viewer.votedOptionIds).toContain(optIds[4]!);

    // Reactions: 1st returns 204, immediate repeat within 20s returns 429 rate_limited
    const r1 = await reactPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/react`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ kind: 'more_energy' }),
      }),
      pollCtx,
    );
    expect(r1.status).toBe(204);

    const r2 = await reactPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/react`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket0 },
        body: JSON.stringify({ kind: 'love' }),
      }),
      pollCtx,
    );
    expect(r2.status).toBe(429);

    const rOtherVoter = await reactPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/react`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket1 },
        body: JSON.stringify({ kind: 'love' }),
      }),
      pollCtx,
    );
    expect(rOtherVoter.status).toBe(204);

    // Verify pulse reflects votes + reactions
    const activeAfterReact = ActiveBreakPollResponseSchema.parse(
      await (
        await activePollGet(
          new Request('http://127.0.0.1:3000/api/break-polls/active?stage=Scena%20Principala'),
        )
      ).json(),
    );
    expect(activeAfterReact.poll!.pulse!.votesPerMin).toBeGreaterThanOrEqual(6);
    expect(activeAfterReact.poll!.pulse!.reactions.moreEnergy).toBe(1);
    expect(activeAfterReact.poll!.pulse!.reactions.love).toBe(1);
    expect(activeAfterReact.poll!.pulse!.reactions.calmer).toBe(0);

    // Cleanup this poll via timer end
    const endRes = await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'end' }),
      }),
      pollCtx,
    );
    expect(endRes.status).toBe(200);
    const ended = BreakPollViewSchema.parse(await endRes.json());
    expect(ended.status).toBe('closed');
    // Option index 2 got 3 votes -> must be winner
    expect(ended.winnerTrackId).toBe(fixtures[2]!.trackId);
  });

  it('3: timer add30/pause/resume/cancel, queue reorder/advance/backup/unlock, 60m anti-repeat, relaunch, overview, history & setlist CSV', async () => {
    await closeActiveOnStage('Scena Noapte');

    // Configure stage settings (backupTrackId = fixtures[13], sponsor, screenMode)
    const patchStageRes = await djStagePatch(
      new Request('http://127.0.0.1:3000/api/dj/stages/Scena%20Noapte', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          backupTrackId: fixtures[13]!.trackId,
          sponsorLabel: 'Scena Sonora Partener Test',
          sponsorOn: true,
          screenMode: 'queue',
        }),
      }),
      { params: Promise.resolve({ stage: 'Scena Noapte' }) },
    );
    expect(patchStageRes.status).toBe(200);
    const stageSettings = StageSettingsViewSchema.parse(await patchStageRes.json());
    expect(stageSettings.backupTrackId).toBe(fixtures[13]!.trackId);
    expect(stageSettings.screenMode).toBe('queue');
    expect(stageSettings.sponsorOn).toBe(true);

    const getStageRes = await djStageGet(
      new Request('http://127.0.0.1:3000/api/dj/stages/Scena%20Noapte', {
        headers: { cookie: dashCookie },
      }),
      { params: Promise.resolve({ stage: 'Scena%20Noapte' }) },
    );
    expect(getStageRes.status).toBe(200);
    expect(StageSettingsViewSchema.parse(await getStageRes.json()).screenMode).toBe('queue');

    // Include formula-injection track (fixtures[12]) in poll so setlist.csv tests escaping!
    const pollTracks = [fixtures[12]!, fixtures[1]!, fixtures[2]!, fixtures[3]!];
    const createRes = await djCreatePollPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName: 'Scena Noapte',
          question: `Noapte Queue Test (${runTag})?`,
          outgoingVibe: 'House 4/5',
          incomingVibe: 'Techno 5/5',
          mode: 'playlist',
          picksMax: 2,
          breakMinutes: 20,
          durationS: 120,
          options: pollTracks.map((f, idx) => ({
            trackId: f.trackId,
            slotOrder: idx + 1,
            isWildcard: idx === 0,
            aiTransitionNote: `Opțiune coadă noapte #${idx + 1}.`,
          })),
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const poll = BreakPollViewSchema.parse(await createRes.json());
    createdPollIds.push(poll.id);
    expect(poll.screenMode).toBe('queue');
    expect(poll.sponsorOn).toBe(true);
    expect(poll.sponsorLabel).toBe('Scena Sonora Partener Test');

    const pollCtx = { params: Promise.resolve({ id: poll.id }) };
    const ticket3 = createVoterCookieHeader(ticketVoterIds[3]!, 'ticket').split(';')[0]!;

    // Vote for fixtures[2] so live order puts fixtures[2] #1 before lock
    const opt2 = poll.options.find((o) => o.trackId === fixtures[2]!.trackId)!;
    expect(
      (
        await ballotPost(
          new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ticket3 },
            body: JSON.stringify({ optionIds: [opt2.id] }),
          }),
          pollCtx,
        )
      ).status,
    ).toBe(201);

    // Timer +30s
    const endsBefore = Date.parse(poll.endsAt);
    const add30Res = await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'add30' }),
      }),
      pollCtx,
    );
    expect(add30Res.status).toBe(200);
    const afterAdd30 = BreakPollViewSchema.parse(await add30Res.json());
    expect(afterAdd30.durationS).toBe(150);
    expect(Date.parse(afterAdd30.endsAt) - endsBefore).toBeGreaterThanOrEqual(29_000);

    // Timer pause -> paused: true, blocks ballot with 409
    const pauseRes = await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'pause' }),
      }),
      pollCtx,
    );
    expect(pauseRes.status).toBe(200);
    const pausedPoll = BreakPollViewSchema.parse(await pauseRes.json());
    expect(pausedPoll.paused).toBe(true);
    expect(pausedPoll.pausedAt).toBeTruthy();

    const ticket4 = createVoterCookieHeader(ticketVoterIds[4]!, 'ticket').split(';')[0]!;
    const pausedBallotRes = await ballotPost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/ballot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticket4 },
        body: JSON.stringify({ optionIds: [opt2.id] }),
      }),
      pollCtx,
    );
    expect(pausedBallotRes.status).toBe(409);

    // Timer resume -> paused: false, endsAt shifted forward
    const resumeRes = await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'resume' }),
      }),
      pollCtx,
    );
    expect(resumeRes.status).toBe(200);
    const resumedPoll = BreakPollViewSchema.parse(await resumeRes.json());
    expect(resumedPoll.paused).toBe(false);
    expect(resumedPoll.pausedAt).toBeNull();

    // Reorder queue -> puts fixtures[12] (formula track) FIRST and locks queue
    const customOrder = [
      fixtures[12]!.trackId,
      fixtures[3]!.trackId,
      fixtures[1]!.trackId,
      fixtures[2]!.trackId,
    ];
    const reorderRes = await djQueuePut(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/queue`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ order: customOrder }),
      }),
      pollCtx,
    );
    expect(reorderRes.status).toBe(200);
    const reordered = BreakPollViewSchema.parse(await reorderRes.json());
    expect(reordered.queueLocked).toBe(true);
    expect(reordered.queue!.map((q) => q.trackId)).toEqual(customOrder);

    // Advance 'next' -> fixtures[12] starts playing (respects locked order over votes!)
    const next1Res = await djQueueAdvancePost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/queue/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'next' }),
      }),
      pollCtx,
    );
    expect(next1Res.status).toBe(200);
    const afterNext1 = BreakPollViewSchema.parse(await next1Res.json());
    expect(afterNext1.nowPlaying?.trackId).toBe(fixtures[12]!.trackId);
    expect(afterNext1.nowPlaying?.status).toBe('playing');

    // Overview shows Scena Noapte active with nowPlaying === fixtures[12]
    const overviewRes = await djOverviewGet(
      new Request('http://127.0.0.1:3000/api/dj/overview', {
        headers: { cookie: dashCookie },
      }),
    );
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      stages: Array<{
        stageName: string;
        activePoll: { id: string; remainingS: number; nowPlaying: { trackId: string } | null } | null;
        settings: { screenMode: string; backupTrackId: string | null };
      }>;
    };
    expect(overview.stages).toHaveLength(3);
    const noapteOverview = overview.stages.find((s) => s.stageName === 'Scena Noapte')!;
    expect(noapteOverview.activePoll?.id).toBe(poll.id);
    expect(noapteOverview.activePoll?.remainingS).toBeGreaterThan(0);
    expect(noapteOverview.activePoll?.nowPlaying?.trackId).toBe(fixtures[12]!.trackId);
    expect(noapteOverview.settings.screenMode).toBe('queue');

    // Advance 'unlock' -> unlocks queue so live votes take over again!
    const unlockRes = await djQueueAdvancePost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/queue/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'unlock' }),
      }),
      pollCtx,
    );
    expect(unlockRes.status).toBe(200);
    expect(BreakPollViewSchema.parse(await unlockRes.json()).queueLocked).toBe(false);

    // Advance 'skip' -> fixtures[12] becomes 'skipped', fixtures[2] (highest votes!) starts playing
    const skipRes = await djQueueAdvancePost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/queue/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'skip' }),
      }),
      pollCtx,
    );
    expect(skipRes.status).toBe(200);
    const afterSkip = BreakPollViewSchema.parse(await skipRes.json());
    expect(afterSkip.nowPlaying?.trackId).toBe(fixtures[2]!.trackId);
    expect(afterSkip.queue!.find((q) => q.trackId === fixtures[12]!.trackId)?.status).toBe('skipped');

    // Advance 'backup' -> fixtures[2] becomes 'played', fixtures[13] (configured backupTrackId) plays with source='backup'
    const backupRes = await djQueueAdvancePost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/queue/advance`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'backup' }),
      }),
      pollCtx,
    );
    expect(backupRes.status).toBe(200);
    const afterBackup = BreakPollViewSchema.parse(await backupRes.json());
    expect(afterBackup.nowPlaying?.trackId).toBe(fixtures[13]!.trackId);
    expect(afterBackup.nowPlaying?.source).toBe('backup');
    expect(afterBackup.queue!.find((q) => q.trackId === fixtures[2]!.trackId)?.status).toBe('played');

    // Verify 60-minute anti-repeat exclusion in suggestBreakPoll excludes recently played tracks on Scena Noapte
    const curatorExcludeRes = await suggestBreakPoll({
      stageName: 'Scena Noapte',
      outgoingVibe: { genre: 'house', energy: 4 },
      incomingVibe: { genre: 'techno', energy: 5 },
      optionCount: 3,
      excludeRecentlyPlayed: true,
      candidates: fixtures.slice(0, 14).map((f) => ({
        trackId: f.trackId,
        title: f.title,
        artistName: f.artistName,
        genre: 'house',
        moods: f.moods,
        wilsonScore: f.trackId === fixtures[13]!.trackId ? 0.99 : 0.5,
        isUnsigned: f.trackId === fixtures[0]!.trackId,
        catalogGapMatched: false,
      })),
    });
    const suggestedIds = curatorExcludeRes.options.map((o) => o.trackId);
    expect(suggestedIds).not.toContain(fixtures[13]!.trackId);
    expect(suggestedIds).not.toContain(fixtures[2]!.trackId);

    // Download setlist.csv -> RFC-4180 headers + formula escaping on '=HYPERLINK...' + backup source
    const csvRes = await djSetlistGet(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/setlist.csv`, {
        headers: { cookie: dashCookie },
      }),
      pollCtx,
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');
    const csvText = await csvRes.text();
    const csvLines = csvText.trim().split('\r\n');
    expect(csvLines[0]).toBe('ora,scena,titlu,artist,durata_s,sursa');
    expect(csvLines.length).toBeGreaterThanOrEqual(4); // header + 3 started items (12, 2, 13)
    expect(csvText).toContain("'=HYPERLINK"); // formula injection neutralized
    expect(csvText).toContain(',backup');

    // Cancel or end poll via timer -> then relaunch!
    const cancelRes = await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'cancel' }),
      }),
      pollCtx,
    );
    expect(cancelRes.status).toBe(200);
    expect(BreakPollViewSchema.parse(await cancelRes.json()).status).toBe('cancelled');

    // History returns our closed/cancelled poll on Scena Noapte with played tracks
    const historyRes = await djHistoryGet(
      new Request('http://127.0.0.1:3000/api/dj/history?stage=Scena%20Noapte&limit=10', {
        headers: { cookie: dashCookie },
      }),
    );
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as {
      items: Array<{
        id: string;
        status: string;
        mode: string;
        totalVotes: number;
        playedTracks: Array<{ trackId: string; source: string }>;
      }>;
    };
    const histEntry = historyBody.items.find((i) => i.id === poll.id);
    expect(histEntry).toBeDefined();
    expect(histEntry!.status).toBe('cancelled');
    expect(histEntry!.mode).toBe('playlist');
    expect(histEntry!.totalVotes).toBe(1);
    expect(histEntry!.playedTracks.some((t) => t.trackId === fixtures[13]!.trackId && t.source === 'backup')).toBe(true);

    // Relaunch poll -> creates a brand-new active poll with relaunchedFrom === poll.id
    const relaunchRes = await djRelaunchPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/relaunch`, {
        method: 'POST',
        headers: { cookie: dashCookie },
      }),
      pollCtx,
    );
    expect(relaunchRes.status).toBe(201);
    const relaunched = BreakPollViewSchema.parse(await relaunchRes.json());
    createdPollIds.push(relaunched.id);
    expect(relaunched.id).not.toBe(poll.id);
    expect(relaunched.relaunchedFrom).toBe(poll.id);
    expect(relaunched.mode).toBe('playlist');
    expect(relaunched.picksMax).toBe(2);
    expect(relaunched.options).toHaveLength(4);
    expect(relaunched.queue).toHaveLength(4);
    expect(relaunched.totalVotes).toBe(0);

    // Cleanly cancel relaunched poll
    await djTimerPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${relaunched.id}/timer`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({ action: 'cancel' }),
      }),
      { params: Promise.resolve({ id: relaunched.id }) },
    );
  });
});
