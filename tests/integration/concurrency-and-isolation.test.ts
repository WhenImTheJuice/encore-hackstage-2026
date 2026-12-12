/**
 * Concurrency (5x simultaneous vote race), < MIN_LISTENS feed prioritization,
 * and strict pending / rejected moderation isolation against REAL PostgreSQL 16.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import {
  BlindAuditPairResponseSchema,
  FeedNextResponseSchema,
  ListenQualifyResponseSchema,
  ListenStartResponseSchema,
  ShortlistResponseSchema,
} from '@/shared/contracts';
import type { Genre, ModerationStatus } from '@/shared/taxonomy';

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
        WHERE table_name IN ('tracks','analyses','listens','votes','voters','ar_blind_audits','audit_log')`,
    );
    if ((res.rows[0]?.n ?? 0) < 7) {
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
  const msg = `[concurrency-and-isolation] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

type Modules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  createVoterCookieHeader: typeof import('@/server/security/auth').createVoterCookieHeader;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  feedNextGet: typeof import('@/app/api/feed/next/route').GET;
  listenStartPost: typeof import('@/app/api/listens/start/route').POST;
  listenQualifyPost: typeof import('@/app/api/listens/qualify/route').POST;
  votesPost: typeof import('@/app/api/votes/route').POST;
  shortlistGet: typeof import('@/app/api/shortlist/route').GET;
  blindAuditGet: typeof import('@/app/api/dashboard/blind-audit/route').GET;
  moderatePost: typeof import('@/app/api/dashboard/tracks/[id]/moderate/route').POST;
  overridePost: typeof import('@/app/api/dashboard/tracks/[id]/override/route').POST;
};

let m: Modules;

const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');

const fx = {
  artistIds: [] as string[],
  shas: [] as string[],
  voterIds: [] as string[],
  trackConcurrent: '',
  trackHighListens: '',
  trackLowListens: '',
  trackPending: '',
  trackRejected: '',
};

function hex64(): string {
  return createHash('sha256').update(randomBytes(32)).digest('hex');
}

function cookiePair(setCookie: string): string {
  return setCookie.split(';')[0] ?? setCookie;
}

async function createVoter(): Promise<{ id: string; cookie: string }> {
  const res = await m.query<{ id: string }>(
    `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
    [hex64()],
  );
  const id = res.rows[0]!.id;
  fx.voterIds.push(id);
  return { id, cookie: cookiePair(m.createVoterCookieHeader(id, 'live_room')) };
}

async function createTrack(opts: {
  title: string;
  genre: Genre;
  moderation: ModerationStatus;
}): Promise<string> {
  const artistRes = await m.query<{ id: string }>(
    `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, $2, false) RETURNING id`,
    [`ISO Artist ${opts.title.slice(0, 20)} ${RUN_TAG}`, 'Bio privat'],
  );
  const artistId = artistRes.rows[0]!.id;
  fx.artistIds.push(artistId);

  const sha = hex64();
  fx.shas.push(sha);
  await m.query(
    `INSERT INTO analyses (sha256, provider, model, genre, secondary_genre, moods, language, vocal, confidence,
                           distinctive, strengths, gaps, mentorship_notes, content_flags, transcript_excerpt,
                           candidate_hooks, ugc_captions)
     VALUES ($1, 'mock', 'qa-fixture', $2, NULL, '["energic"]'::jsonb, 'ro', 'male', 'high',
             'Fixture QA pentru izolare și concurență.',
             '["Puls ritmic solid","Claritate vocală"]'::jsonb,
             '["Dinamică de rafinat"]'::jsonb,
             '["Nota studio unu QA.","Nota studio doi QA.","Nota studio trei QA."]'::jsonb,
             '[]'::jsonb, NULL,
             '[{"start_s":0,"end_s":15,"reason":"Hook principal QA","life_moment_caption":"Moment QA din sală."},{"start_s":20,"end_s":35,"reason":"Al doilea hook QA","life_moment_caption":"Moment secundar QA."}]'::jsonb,
             '["Caption unu QA","Caption doi QA","Caption trei QA"]'::jsonb)`,
    [sha, opts.genre],
  );

  const trackRes = await m.query<{ id: string }>(
    `INSERT INTO tracks (artist_id, source_kind, title, storage_key, sha256, mime, size_bytes, duration_s,
                         hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed)
     VALUES ($1, 'demo', $2, $3, $4, 'audio/wav', 2048, 60, 0, 15, 'ready', $5, true, false)
     RETURNING id`,
    [artistId, opts.title, `qa/iso-${RUN_TAG}/${randomUUID()}.wav`, sha, opts.moderation],
  );
  return trackRes.rows[0]!.id;
}

describe.skipIf(!probe.ok)('Concurrency, < MIN_LISTENS prioritization & moderation isolation', () => {
  let dashboardKey = '';

  beforeAll(async () => {
    const [
      db,
      auth,
      rl,
      feedNext,
      listenStart,
      listenQualify,
      votes,
      shortlist,
      blindAudit,
      moderate,
      override,
    ] = await Promise.all([
      import('@/server/db/client'),
      import('@/server/security/auth'),
      import('@/server/security/rate-limit'),
      import('@/app/api/feed/next/route'),
      import('@/app/api/listens/start/route'),
      import('@/app/api/listens/qualify/route'),
      import('@/app/api/votes/route'),
      import('@/app/api/shortlist/route'),
      import('@/app/api/dashboard/blind-audit/route'),
      import('@/app/api/dashboard/tracks/[id]/moderate/route'),
      import('@/app/api/dashboard/tracks/[id]/override/route'),
    ]);

    m = {
      query: db.query,
      closePool: db.closePool,
      createVoterCookieHeader: auth.createVoterCookieHeader,
      resetRateLimits: rl.resetRateLimits,
      feedNextGet: feedNext.GET,
      listenStartPost: listenStart.POST,
      listenQualifyPost: listenQualify.POST,
      votesPost: votes.POST,
      shortlistGet: shortlist.GET,
      blindAuditGet: blindAudit.GET,
      moderatePost: moderate.POST,
      overridePost: override.POST,
    };

    dashboardKey = getEnv().DASHBOARD_DEMO_KEY;

    fx.trackConcurrent = await createTrack({
      title: `Concurrent ${RUN_TAG}`,
      genre: 'trap',
      moderation: 'approved',
    });
    fx.trackHighListens = await createTrack({
      title: `HighListens ${RUN_TAG}`,
      genre: 'house',
      moderation: 'approved',
    });
    fx.trackLowListens = await createTrack({
      title: `LowListens ${RUN_TAG}`,
      genre: 'house',
      moderation: 'approved',
    });
    fx.trackPending = await createTrack({
      title: `Pending ${RUN_TAG}`,
      genre: 'drum_and_bass',
      moderation: 'pending',
    });
    fx.trackRejected = await createTrack({
      title: `Rejected ${RUN_TAG}`,
      genre: 'rock_metal',
      moderation: 'rejected',
    });
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    if (fx.voterIds.length > 0) {
      await m.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [fx.voterIds]);
    }
    if (fx.artistIds.length > 0) {
      await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [fx.artistIds]);
    }
    if (fx.shas.length > 0) {
      await m.query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [fx.shas]);
    }
    await m.closePool();
  });

  it('1) concurrent double-vote (Promise.all x5): exact 1x 200, 4x 409, 0x 500, 1 vote row, 1 vote_cast audit', async () => {
    const voter = await createVoter();

    const startRes = await m.listenStartPost(
      new Request(`${BASE}/api/listens/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: voter.cookie },
        body: JSON.stringify({ trackId: fx.trackConcurrent }),
      }),
    );
    expect(startRes.status).toBe(200);
    ListenStartResponseSchema.parse(await startRes.json());

    await m.query(
      `UPDATE listens
          SET started_at = now() - interval '11 seconds'
        WHERE voter_id = $1 AND track_id = $2`,
      [voter.id, fx.trackConcurrent],
    );

    const qualRes = await m.listenQualifyPost(
      new Request(`${BASE}/api/listens/qualify`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: voter.cookie },
        body: JSON.stringify({ trackId: fx.trackConcurrent }),
      }),
    );
    expect(qualRes.status).toBe(200);
    ListenQualifyResponseSchema.parse(await qualRes.json());

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        m.votesPost(
          new Request(`${BASE}/api/votes`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: voter.cookie,
              'x-forwarded-for': `198.51.100.${50 + idx}`,
            },
            body: JSON.stringify({ trackId: fx.trackConcurrent }),
          }),
        ),
      ),
    );

    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(4);
    expect(statuses.filter((s) => s >= 500)).toHaveLength(0);

    const voteCount = await m.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM votes WHERE voter_id = $1 AND track_id = $2',
      [voter.id, fx.trackConcurrent],
    );
    expect(voteCount.rows[0]?.n).toBe(1);

    const auditCount = await m.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM audit_log
        WHERE actor = $1 AND action = 'vote_cast' AND target_id = $2`,
      [`voter:${voter.id}`, fx.trackConcurrent],
    );
    expect(auditCount.rows[0]?.n).toBe(1);
  });

  it('2) prioritizes approved tracks with < MIN_LISTENS (2) ahead of >= MIN_LISTENS (6)', async () => {
    // Seed 6 qualified listens on trackHighListens and 2 on trackLowListens
    for (let i = 0; i < 6; i += 1) {
      const helper = await createVoter();
      await m.query(
        `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
         VALUES ($1, $2, 'live_room', now() - interval '20 seconds', now() - interval '10 seconds', 15, true)`,
        [helper.id, fx.trackHighListens],
      );
      if (i < 2) {
        await m.query(
          `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
           VALUES ($1, $2, 'live_room', now() - interval '20 seconds', now() - interval '10 seconds', 15, true)`,
          [helper.id, fx.trackLowListens],
        );
      }
    }

    // Isolate target voter so ONLY trackHighListens and trackLowListens remain unheard
    const targetVoter = await createVoter();
    await m.query(
      `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
       SELECT $1, t.id, 'live_room', now() - interval '20 seconds', now() - interval '10 seconds', 15, true
         FROM tracks t
        WHERE t.id <> ALL($2::uuid[])`,
      [targetVoter.id, [fx.trackHighListens, fx.trackLowListens]],
    );

    const firstRes = await m.feedNextGet(
      new Request(`${BASE}/api/feed/next`, { headers: { cookie: targetVoter.cookie } }),
    );
    expect(firstRes.status).toBe(200);
    const first = FeedNextResponseSchema.parse(await firstRes.json());
    expect(first.status).toBe('track');
    if (first.status === 'track') {
      expect(first.item.trackId).toBe(fx.trackLowListens);
    }

    // Excluding the < 5 track should now surface the >= 5 track
    const secondRes = await m.feedNextGet(
      new Request(`${BASE}/api/feed/next?exclude=${fx.trackLowListens}`, {
        headers: { cookie: targetVoter.cookie },
      }),
    );
    expect(secondRes.status).toBe(200);
    const second = FeedNextResponseSchema.parse(await secondRes.json());
    expect(second.status).toBe('track');
    if (second.status === 'track') {
      expect(second.item.trackId).toBe(fx.trackHighListens);
    }
  });

  it('3) strictly isolates pending and rejected tracks from feed, shortlist, listen/start, blind-audit, and gates moderate/override with 401', async () => {
    // 3a. Voter who has listened to every approved track must get 'exhausted' (never pending or rejected)
    const exhaustiveVoter = await createVoter();
    await m.query(
      `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
       SELECT $1, t.id, 'live_room', now() - interval '20 seconds', now() - interval '10 seconds', 15, true
         FROM tracks t
        WHERE t.moderation = 'approved'`,
      [exhaustiveVoter.id],
    );

    const feedRes = await m.feedNextGet(
      new Request(`${BASE}/api/feed/next`, { headers: { cookie: exhaustiveVoter.cookie } }),
    );
    expect(feedRes.status).toBe(200);
    const feedBody = FeedNextResponseSchema.parse(await feedRes.json());
    expect(feedBody.status).toBe('exhausted');

    // 3b. Neither pending nor rejected appears in GET /api/shortlist
    const shortlistRes = await m.shortlistGet(new Request(`${BASE}/api/shortlist`));
    expect(shortlistRes.status).toBe(200);
    const shortlistBody = ShortlistResponseSchema.parse(await shortlistRes.json());
    const shortlistIds = shortlistBody.items.map((item) => item.trackId);
    expect(shortlistIds).not.toContain(fx.trackPending);
    expect(shortlistIds).not.toContain(fx.trackRejected);

    // 3c. Direct UUID POST /api/listens/start with pending or rejected track returns 404
    const voter = await createVoter();
    for (const blockedId of [fx.trackPending, fx.trackRejected]) {
      const startRes = await m.listenStartPost(
        new Request(`${BASE}/api/listens/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: voter.cookie },
          body: JSON.stringify({ trackId: blockedId }),
        }),
      );
      expect(startRes.status).toBe(404);
    }

    // 3d. GET /api/dashboard/blind-audit never returns a rejected track (query its genre 10x)
    for (let i = 0; i < 10; i += 1) {
      const baRes = await m.blindAuditGet(
        new Request(`${BASE}/api/dashboard/blind-audit?genre=rock_metal`, {
          headers: { 'x-dashboard-key': dashboardKey },
        }),
      );
      expect(baRes.status).toBe(200);
      const baBody = BlindAuditPairResponseSchema.parse(await baRes.json());
      if (baBody.status === 'pair') {
        expect(baBody.trackA.trackId).not.toBe(fx.trackRejected);
        expect(baBody.trackB.trackId).not.toBe(fx.trackRejected);
      }
    }

    // 3e. POST /api/dashboard/tracks/[id]/moderate and /override return 401 without dashboard auth
    const unauthMod = await m.moderatePost(
      new Request(`${BASE}/api/dashboard/tracks/${fx.trackPending}/moderate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ moderation: 'approved', reason: 'Unauth test' }),
      }),
      { params: Promise.resolve({ id: fx.trackPending }) },
    );
    expect(unauthMod.status).toBe(401);

    const unauthOverride = await m.overridePost(
      new Request(`${BASE}/api/dashboard/tracks/${fx.trackPending}/override`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ genre: 'pop', reason: 'Unauth test' }),
      }),
      { params: Promise.resolve({ id: fx.trackPending }) },
    );
    expect(unauthOverride.status).toBe(401);
  });
});
