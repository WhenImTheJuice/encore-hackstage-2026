/**
 * Real PostgreSQL 16 integration tests for Break Takeover live polls,
 * 500ms anti-spike coalescing cache, Live Stage Demand propagation, and Control Anti-Bias.
 *
 * - Runs automatically against DATABASE_URL_TEST via `tests/setup-env.ts`.
 * - Self-contained: creates isolated approved tracks, analyses, listens/votes, and voters
 *   in `beforeAll` so it passes even on a freshly migrated empty test DB.
 * - Cleans up all created test rows in `afterAll`.
 */
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import type * as DbClientMod from '@/server/db/client';
import type * as AuthMod from '@/server/security/auth';
import type * as HashMod from '@/server/security/hash';
import type * as RateLimitMod from '@/server/security/rate-limit';
import type * as BreakPollsServiceMod from '@/server/voting/break-polls';
import type * as DjCreatePollRouteMod from '@/app/api/dj/break-polls/route';
import type * as DjClosePollRouteMod from '@/app/api/dj/break-polls/[id]/close/route';
import type * as ActivePollRouteMod from '@/app/api/break-polls/active/route';
import type * as VotePollRouteMod from '@/app/api/break-polls/[id]/vote/route';
import type * as DashboardTracksRouteMod from '@/app/api/dashboard/tracks/route';
import type * as TrackDetailRouteMod from '@/app/api/tracks/[id]/route';
import {
  ActiveBreakPollResponseSchema,
  ArtistTrackDetailSchema,
  BreakPollViewSchema,
  CastBreakVoteResponseSchema,
  CloseBreakPollResponseSchema,
  DashboardTracksResponseSchema,
} from '@/shared/contracts';
import type { BreakStageName, ConfidenceLevel, Genre, Language, Mood, VocalType } from '@/shared/taxonomy';

/* -------------------------------------------------------------------------- */
/* DB availability probe                                                      */
/* -------------------------------------------------------------------------- */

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
          'artists','tracks','analyses','voters','listens','votes',
          'break_polls','break_poll_options','break_poll_votes','audit_log'
        )`,
    );
    if ((res.rows[0]?.n ?? 0) < 10) {
      return { ok: false, reason: 'schema not migrated (run npm run db:migrate)' };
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
  const msg = `[break-polls] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

interface SeededTrackFixture {
  artistId: string;
  trackId: string;
  sha256: string;
}

describe.skipIf(!probe.ok)('Break Takeover polls, anti-spike cache, stage demand & anti-bias (real PG)', () => {
  let query: typeof DbClientMod.query;
  let closePool: typeof DbClientMod.closePool;
  let createDashboardCookieHeader: typeof AuthMod.createDashboardCookieHeader;
  let createVoterCookieHeader: typeof AuthMod.createVoterCookieHeader;
  let saltedHash: typeof HashMod.saltedHash;
  let resetRateLimits: typeof RateLimitMod.resetRateLimits;
  let getBreakPollSnapshot: typeof BreakPollsServiceMod.getBreakPollSnapshot;
  let invalidateBreakPollCache: typeof BreakPollsServiceMod.invalidateBreakPollCache;

  let djCreatePollPost: typeof DjCreatePollRouteMod.POST;
  let djClosePollPost: typeof DjClosePollRouteMod.POST;
  let activePollGet: typeof ActivePollRouteMod.GET;
  let breakVotePost: typeof VotePollRouteMod.POST;
  let dashboardTracksGet: typeof DashboardTracksRouteMod.GET;
  let dashboardTracksPost: typeof DashboardTracksRouteMod.POST;
  let trackDetailGet: typeof TrackDetailRouteMod.GET;

  const fixtures: SeededTrackFixture[] = [];
  const createdPollIds: string[] = [];
  const createdVoterIds: string[] = [];
  let liveRoomVoterId = '';
  const ticketVoterIds: string[] = [];
  let dashCookie = '';

  const runTag = randomUUID().slice(0, 8);

  async function seedApprovedTrack(spec: {
    index: number;
    genre: Genre;
    moods: Mood[];
    language: Language;
    vocal: VocalType;
    confidence: ConfidenceLevel;
  }): Promise<SeededTrackFixture> {
    const artistRes = await query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
       VALUES ($1, NULL, false, true, false)
       RETURNING id`,
      [`Break Test Artist ${runTag}-${spec.index}`],
    );
    const artistId = artistRes.rows[0]!.id;
    const trackId = randomUUID();
    const sha256 = createHash('sha256').update(`bp-test-${runTag}-${spec.index}`).digest('hex');

    await query(
      `INSERT INTO analyses (
         sha256, provider, model, genre, secondary_genre, manual_genre_override,
         moods, language, vocal, confidence, distinctive, strengths, gaps,
         mentorship_notes, content_flags, transcript_excerpt, candidate_hooks, ugc_captions,
         tokens_in, tokens_out, estimated_cost_usd, latency_ms
       )
       VALUES (
         $1, 'mock', 'break-test-v1', $2, NULL, NULL,
         $3::jsonb, $4, $5, $6,
         'Textură clară de studio pregătită pentru scenă mare.',
         $7::jsonb, $8::jsonb, $9::jsonb, '[]'::jsonb, NULL, $10::jsonb, $11::jsonb,
         500, 200, 0.001, 150
       )
       ON CONFLICT (sha256) DO NOTHING`,
      [
        sha256,
        spec.genre,
        JSON.stringify(spec.moods),
        spec.language,
        spec.vocal,
        spec.confidence,
        JSON.stringify(['Atac curat pe refren', 'Echilibru bun între voce și bas']),
        JSON.stringify(['Se poate deschide stereo-ul în ultimul refren']),
        JSON.stringify([
          'Curăță frecvențele de 240 Hz pe pad-uri cu un EQ dinamic discret.',
          'Aplică compresie paralelă ușoară pe magistrala de tobe înainte de drop.',
          'Adaugă o automatizare de +1 dB pe linia principală din refren.',
        ]),
        JSON.stringify([
          { start_s: 0, end_s: 15, reason: 'Hook principal energic', life_moment_caption: 'Când luminile scenei pornesc.' },
          { start_s: 5, end_s: 20, reason: 'Drop cu energie ridicată', life_moment_caption: 'Noapte de festival sub cer liber.' },
        ]),
        JSON.stringify([
          '15 secunde de energie pură pentru scenă.',
          'Descoperire nouă pentru pauza dintre seturi.',
          'Refren gata de ridicat publicul în picioare.',
        ]),
      ],
    );

    await query(
      `INSERT INTO tracks (
         id, artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
         duration_s, hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed
       )
       VALUES ($1, $2, 'demo', $3, $4, $5, 'audio/wav', 88200, 20, 0, 15, 'ready', 'approved', true, false)`,
      [
        trackId,
        artistId,
        `Break Test Track ${runTag}-${spec.index}`,
        `tracks/${trackId}/fixture.wav`,
        sha256,
      ],
    );

    return { artistId, trackId, sha256 };
  }

  async function createVoter(kind: 'live_room' | 'ticket' | 'seed', label: string): Promise<string> {
    const res = await query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, $2) RETURNING id`,
      [saltedHash(`bp-voter-${runTag}-${label}`), kind],
    );
    const id = res.rows[0]!.id;
    createdVoterIds.push(id);
    return id;
  }

  async function createPollViaApi(
    stageName: BreakStageName,
    options: Array<{ trackId: string; slotOrder: number; isWildcard: boolean; aiTransitionNote: string }>,
    durationS = 60,
  ) {
    const res = await djCreatePollPost(
      new Request('http://127.0.0.1:3000/api/dj/break-polls', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          stageName,
          question: `Ce aprinde ${stageName} (${runTag})?`,
          outgoingVibe: 'Trap · Energie 3/5',
          incomingVibe: 'House · Energie 5/5',
          durationS,
          aiGeneratedRationale: true,
          aiProvider: 'mock',
          options,
        }),
      }),
    );
    return res;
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
    const bp = await import('@/server/voting/break-polls');
    getBreakPollSnapshot = bp.getBreakPollSnapshot;
    invalidateBreakPollCache = bp.invalidateBreakPollCache;

    djCreatePollPost = (await import('@/app/api/dj/break-polls/route')).POST;
    djClosePollPost = (await import('@/app/api/dj/break-polls/[id]/close/route')).POST;
    activePollGet = (await import('@/app/api/break-polls/active/route')).GET;
    breakVotePost = (await import('@/app/api/break-polls/[id]/vote/route')).POST;
    const dashTracksMod = await import('@/app/api/dashboard/tracks/route');
    dashboardTracksGet = dashTracksMod.GET;
    dashboardTracksPost = dashTracksMod.POST;
    trackDetailGet = (await import('@/app/api/tracks/[id]/route')).GET;

    dashCookie = createDashboardCookieHeader('break-test-ar').split(';')[0]!;

    // Close any pre-existing active polls on our test stages in the isolated test DB
    await query(
      `UPDATE break_polls SET status = 'cancelled', closed_at = now()
        WHERE stage_name IN ('Scena Noapte', 'Scena Apus') AND status = 'active'`,
    );
    invalidateBreakPollCache();

    // Seed 6 isolated approved tracks with distinct genres/moods/confidences for triage & anti-bias
    const specs: Array<{
      genre: Genre;
      moods: Mood[];
      language: Language;
      vocal: VocalType;
      confidence: ConfidenceLevel;
    }> = [
      { genre: 'rnb_soul', moods: ['melancolic', 'relaxat'], language: 'ro', vocal: 'female', confidence: 'high' },
      { genre: 'trap', moods: ['energic', 'agresiv'], language: 'ro', vocal: 'male', confidence: 'high' },
      { genre: 'house', moods: ['festiv', 'energic'], language: 'en', vocal: 'female', confidence: 'high' },
      { genre: 'indie_alternativ', moods: ['melancolic'], language: 'ro', vocal: 'male', confidence: 'medium' },
      { genre: 'techno', moods: ['intunecat'], language: 'instrumental', vocal: 'instrumental', confidence: 'low' },
      { genre: 'rock_metal', moods: ['agresiv'], language: 'en', vocal: 'group', confidence: 'low' },
    ];

    for (let i = 0; i < specs.length; i += 1) {
      fixtures.push(await seedApprovedTrack({ index: i, ...specs[i]! }));
    }

    // Populate deterministic Wilson contrast: Track A (index 0) = 9/10, Track B (index 1) = 1/10
    const wilsonVoters: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      wilsonVoters.push(await createVoter('seed', `wilson-${i}`));
    }

    const trackA = fixtures[0]!;
    const trackB = fixtures[1]!;

    for (let i = 0; i < 10; i += 1) {
      const vid = wilsonVoters[i]!;
      await query(
        `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
         VALUES ($1, $2, 'seed', now() - interval '30 seconds', now() - interval '15 seconds', 15, true)`,
        [vid, trackA.trackId],
      );
      if (i < 9) {
        await query(
          `INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'seed')`,
          [vid, trackA.trackId],
        );
      }

      await query(
        `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
         VALUES ($1, $2, 'seed', now() - interval '30 seconds', now() - interval '15 seconds', 15, true)`,
        [vid, trackB.trackId],
      );
      if (i < 1) {
        await query(
          `INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'seed')`,
          [vid, trackB.trackId],
        );
      }
    }

    // Create test voters for Break Takeover voting
    liveRoomVoterId = await createVoter('live_room', 'live-room-blocked');
    for (let i = 0; i < 4; i += 1) {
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

  it('1-3: enforces ticket-only voting (API 403 + SQL 23514), duplicate/concurrent race (1x201 + 4x409), and PG clock expiry (SQL 23514 + API 409)', async () => {
    const createRes = await createPollViaApi('Scena Noapte', [
      { trackId: fixtures[0]!.trackId, slotOrder: 1, isWildcard: true, aiTransitionNote: 'Wildcard emergent pentru tranziție nocturnă.' },
      { trackId: fixtures[1]!.trackId, slotOrder: 2, isWildcard: false, aiTransitionNote: 'Punte energică trap cu bas precis.' },
      { trackId: fixtures[2]!.trackId, slotOrder: 3, isWildcard: false, aiTransitionNote: 'Puls house pregătit pentru următorul set.' },
    ]);
    expect(createRes.status).toBe(201);
    const poll = BreakPollViewSchema.parse(await createRes.json());
    createdPollIds.push(poll.id);

    const opt0 = poll.options[0]!.id;
    const voteCtx = { params: Promise.resolve({ id: poll.id }) };

    // 1a. live_room voter gets 403 ticket_required via API
    const liveCookie = createVoterCookieHeader(liveRoomVoterId, 'live_room').split(';')[0]!;
    const liveApiRes = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: liveCookie },
        body: JSON.stringify({ optionId: opt0 }),
      }),
      voteCtx,
    );
    expect(liveApiRes.status).toBe(403);
    const liveBody = (await liveApiRes.json()) as { error?: { code?: string } };
    expect(liveBody.error?.code).toBe('ticket_required');

    // 1b. Direct SQL INSERT with live_room voter triggers PostgreSQL 23514
    let sqlErrCode: string | undefined;
    try {
      await query(
        'INSERT INTO break_poll_votes (poll_id, option_id, voter_id) VALUES ($1, $2, $3)',
        [poll.id, opt0, liveRoomVoterId],
      );
    } catch (err) {
      sqlErrCode = (err as { code?: string }).code;
    }
    expect(sqlErrCode).toBe('23514');

    // 2a. Valid ticket voter votes once (201), repeat returns 409
    const ticketCookie0 = createVoterCookieHeader(ticketVoterIds[0]!, 'ticket').split(';')[0]!;
    const firstVote = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticketCookie0 },
        body: JSON.stringify({ optionId: opt0 }),
      }),
      voteCtx,
    );
    expect(firstVote.status).toBe(201);
    CastBreakVoteResponseSchema.parse(await firstVote.json());

    const dupVote = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticketCookie0 },
        body: JSON.stringify({ optionId: opt0 }),
      }),
      voteCtx,
    );
    expect(dupVote.status).toBe(409);

    // 2b. Fresh verified ticket voter fires 5 simultaneous votes via Promise.all -> 1x 201, 4x 409, 0x 500
    const ticketCookie1 = createVoterCookieHeader(ticketVoterIds[1]!, 'ticket').split(';')[0]!;
    const burstResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        breakVotePost(
          new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: ticketCookie1 },
            body: JSON.stringify({ optionId: opt0 }),
          }),
          voteCtx,
        ),
      ),
    );
    const statuses = burstResponses.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(4);
    expect(statuses.filter((s) => s >= 500)).toHaveLength(0);

    const rowCount = await query<{ n: number }>(
      'SELECT count(*)::int AS n FROM break_poll_votes WHERE poll_id = $1 AND voter_id = $2',
      [poll.id, ticketVoterIds[1]!],
    );
    expect(rowCount.rows[0]?.n).toBe(1);

    // 3. Backdate ends_at on PostgreSQL clock -> SQL trigger rejects with 23514 AND API returns 409
    await query(
      `UPDATE break_polls SET starts_at = now() - interval '65 seconds', ends_at = now() - interval '5 seconds' WHERE id = $1`,
      [poll.id],
    );

    let expiredSqlCode: string | undefined;
    try {
      await query(
        'INSERT INTO break_poll_votes (poll_id, option_id, voter_id) VALUES ($1, $2, $3)',
        [poll.id, opt0, ticketVoterIds[2]!],
      );
    } catch (err) {
      expiredSqlCode = (err as { code?: string }).code;
    }
    expect(expiredSqlCode).toBe('23514');

    const ticketCookie2 = createVoterCookieHeader(ticketVoterIds[2]!, 'ticket').split(';')[0]!;
    const expiredApiRes = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticketCookie2 },
        body: JSON.stringify({ optionId: opt0 }),
      }),
      voteCtx,
    );
    expect(expiredApiRes.status).toBe(409);
  });

  it('4: enforces one active poll per stage via API 409 and PostgreSQL unique index 23505', async () => {
    const opts = [
      { trackId: fixtures[0]!.trackId, slotOrder: 1, isWildcard: true, aiTransitionNote: 'Wildcard emergent de apus.' },
      { trackId: fixtures[1]!.trackId, slotOrder: 2, isWildcard: false, aiTransitionNote: 'Groove urban echilibrat.' },
      { trackId: fixtures[2]!.trackId, slotOrder: 3, isWildcard: false, aiTransitionNote: 'House luminos pentru tranziție.' },
    ];

    const first = await createPollViaApi('Scena Apus', opts, 60);
    expect(first.status).toBe(201);
    const firstPoll = BreakPollViewSchema.parse(await first.json());
    createdPollIds.push(firstPoll.id);

    // Second active poll on same stage via API -> 409
    const second = await createPollViaApi('Scena Apus', opts, 60);
    expect(second.status).toBe(409);

    // Direct SQL INSERT of second active poll on same stage -> 23505 unique_violation
    let uniqueCode: string | undefined;
    try {
      await query(
        `INSERT INTO break_polls (
           stage_name, question, outgoing_vibe, incoming_vibe, status, duration_s, starts_at, ends_at
         )
         VALUES ('Scena Apus', 'Test duplicat activ', 'Trap 3/5', 'House 4/5', 'active', 60, now(), now() + interval '60 seconds')`,
      );
    } catch (err) {
      uniqueCode = (err as { code?: string }).code;
    }
    expect(uniqueCode).toBe('23505');

    // Cleanly close Scena Apus poll
    const closeRes = await djClosePollPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${firstPoll.id}/close`, {
        method: 'POST',
        headers: { cookie: dashCookie },
      }),
      { params: Promise.resolve({ id: firstPoll.id }) },
    );
    expect(closeRes.status).toBe(200);
  });

  it('5-7: deterministic Wilson tie-breaker, earlyScoutWon, 500ms anti-spike cache, and Live Stage Demand propagation', async () => {
    const trackA = fixtures[0]!; // 9/10 Wilson (high) -> placed at slot 2 + isWildcard: true
    const trackB = fixtures[1]!; // 1/10 Wilson (low)  -> placed at slot 1 + isWildcard: false
    const trackC = fixtures[2]!; // 0 break votes      -> placed at slot 3

    const createRes = await createPollViaApi('Scena Noapte', [
      { trackId: trackB.trackId, slotOrder: 1, isWildcard: false, aiTransitionNote: 'Slot 1 cu Wilson mai mic.' },
      { trackId: trackA.trackId, slotOrder: 2, isWildcard: true, aiTransitionNote: 'Slot 2 Wildcard cu Wilson superior.' },
      { trackId: trackC.trackId, slotOrder: 3, isWildcard: false, aiTransitionNote: 'Slot 3 alternativ pentru tranziție.' },
    ]);
    expect(createRes.status).toBe(201);
    const poll = BreakPollViewSchema.parse(await createRes.json());
    createdPollIds.push(poll.id);

    const optB = poll.options.find((o) => o.trackId === trackB.trackId)!;
    const optA = poll.options.find((o) => o.trackId === trackA.trackId)!;
    const voteCtx = { params: Promise.resolve({ id: poll.id }) };

    // 6. Verify 500ms anti-spike coalescing cache (MISS -> HIT with same ETag -> invalidate -> MISS)
    invalidateBreakPollCache('Scena Noapte');
    const snap1 = await getBreakPollSnapshot('Scena Noapte');
    const snap2 = await getBreakPollSnapshot('Scena Noapte');
    expect(snap1.cacheHit).toBe(false);
    expect(snap2.cacheHit).toBe(true);
    expect(snap2.etag).toBe(snap1.etag);

    invalidateBreakPollCache('Scena Noapte');
    const snap3 = await getBreakPollSnapshot('Scena Noapte');
    expect(snap3.cacheHit).toBe(false);

    // 5a. Cast 1 vote for Track B and 1 vote for Track A (exact 1-1 tie)
    const voterBCookie = createVoterCookieHeader(ticketVoterIds[2]!, 'ticket').split(';')[0]!;
    const voterACookie = createVoterCookieHeader(ticketVoterIds[3]!, 'ticket').split(';')[0]!;

    const voteBRes = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: voterBCookie },
        body: JSON.stringify({ optionId: optB.id }),
      }),
      voteCtx,
    );
    expect(voteBRes.status).toBe(201);

    // Voting also invalidated the cache -> next snapshot is a cache MISS
    const snapAfterVote = await getBreakPollSnapshot('Scena Noapte');
    expect(snapAfterVote.cacheHit).toBe(false);

    const voteARes = await breakVotePost(
      new Request(`http://127.0.0.1:3000/api/break-polls/${poll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: voterACookie },
        body: JSON.stringify({ optionId: optA.id }),
      }),
      voteCtx,
    );
    expect(voteARes.status).toBe(201);

    // 5b. Close poll -> Track A MUST win via exact Wilson tie-breaker despite being slot 2
    const closeRes = await djClosePollPost(
      new Request(`http://127.0.0.1:3000/api/dj/break-polls/${poll.id}/close`, {
        method: 'POST',
        headers: { cookie: dashCookie },
      }),
      { params: Promise.resolve({ id: poll.id }) },
    );
    expect(closeRes.status).toBe(200);
    const closed = CloseBreakPollResponseSchema.parse(await closeRes.json());
    expect(closed.winnerTrackId).toBe(trackA.trackId);
    expect(closed.tieBreakUsed).toBe('wilson');

    // 5c. Verify earlyScoutWon === true for voterA (voted winning wildcard) and false for voterB
    const activeForA = await activePollGet(
      new Request('http://127.0.0.1:3000/api/break-polls/active?stage=Scena%20Noapte', {
        headers: { cookie: voterACookie },
      }),
    );
    expect(activeForA.status).toBe(200);
    const parsedA = ActiveBreakPollResponseSchema.parse(await activeForA.json());
    expect(parsedA.viewer.earlyScoutWon).toBe(true);

    const activeForB = await activePollGet(
      new Request('http://127.0.0.1:3000/api/break-polls/active?stage=Scena%20Noapte', {
        headers: { cookie: voterBCookie },
      }),
    );
    expect(activeForB.status).toBe(200);
    const parsedB = ActiveBreakPollResponseSchema.parse(await activeForB.json());
    expect(parsedB.viewer.earlyScoutWon).toBe(false);

    // 7. Live Stage Demand propagation on GET /api/tracks/[winnerTrackId] and GET /api/dashboard/tracks
    const detailRes = await trackDetailGet(
      new Request(`http://127.0.0.1:3000/api/tracks/${trackA.trackId}`, {
        headers: { cookie: dashCookie },
      }),
      { params: Promise.resolve({ id: trackA.trackId }) },
    );
    expect(detailRes.status).toBe(200);
    const detail = ArtistTrackDetailSchema.parse(await detailRes.json());
    expect(detail.liveStageDemand).toBeDefined();
    expect(detail.liveStageDemand!.stageWins).toBeGreaterThanOrEqual(1);
    expect(detail.liveStageDemand!.pollAppearances).toBeGreaterThanOrEqual(1);
    expect(detail.liveStageDemand!.verifiedTicketVotes).toBeGreaterThanOrEqual(1);

    const dashRes = await dashboardTracksGet(
      new Request('http://127.0.0.1:3000/api/dashboard/tracks?limit=200', {
        headers: { cookie: dashCookie },
      }),
    );
    expect(dashRes.status).toBe(200);
    const dashBody = DashboardTracksResponseSchema.parse(await dashRes.json());
    const winnerInDash = dashBody.tracks.find((t) => t.trackId === trackA.trackId);
    expect(winnerInDash).toBeDefined();
    expect(winnerInDash!.liveStageDemand?.stageWins).toBeGreaterThanOrEqual(1);
    expect(winnerInDash!.liveStageDemand?.pollAppearances).toBeGreaterThanOrEqual(1);
    expect(winnerInDash!.liveStageDemand?.verifiedTicketVotes).toBeGreaterThanOrEqual(1);
  });

  it('8: Control Anti-Bias in POST /api/dashboard/tracks injects exact 2 tracks strictly from lower half', async () => {
    const baseCriteria = {
      genres: ['rnb_soul'],
      languages: ['ro'],
      moods: ['melancolic'],
      vocal: 'female',
    };

    const baselineRes = await dashboardTracksPost(
      new Request('http://127.0.0.1:3000/api/dashboard/tracks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          mode: 'triaged',
          criteria: baseCriteria,
          enableAntiBias: false,
          limit: 200,
        }),
      }),
    );
    expect(baselineRes.status).toBe(200);
    const baseline = DashboardTracksResponseSchema.parse(await baselineRes.json());
    const scoredBaseline = baseline.tracks.filter((t) => t.triage !== null);
    expect(scoredBaseline.length).toBeGreaterThanOrEqual(6);

    const mid = Math.floor(scoredBaseline.length / 2);
    const lowerHalfIds = new Set(scoredBaseline.slice(mid).map((t) => t.trackId));

    const antiBiasRes = await dashboardTracksPost(
      new Request('http://127.0.0.1:3000/api/dashboard/tracks', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: dashCookie },
        body: JSON.stringify({
          mode: 'triaged',
          sortView: 'ai_triaged',
          criteria: baseCriteria,
          enableAntiBias: true,
          antiBiasSeed: 'test-session-1',
          limit: 200,
        }),
      }),
    );
    expect(antiBiasRes.status).toBe(200);
    const rotated = DashboardTracksResponseSchema.parse(await antiBiasRes.json());

    const injected = rotated.tracks.filter((t) => t.triage?.antiBiasInjected === true);
    expect(injected).toHaveLength(2);
    for (const track of injected) {
      expect(track.antiBiasInjected).toBe(true);
      expect(lowerHalfIds.has(track.trackId)).toBe(true);
    }
  });
});
