/**
 * Voting & blind-audit business rules against a REAL PostgreSQL 16 database.
 *
 * Exercises the actual Next.js route handlers (no HTTP server needed) plus direct SQL checks.
 * Requires DATABASE_URL (loaded from .env.local by getEnv) and a migrated schema (`npm run db:migrate`).
 *
 * - When the DB is unreachable (e.g. sandbox EPERM / ECONNREFUSED) the suite is SKIPPED with a reason,
 *   unless REQUIRE_DB=1, in which case it FAILS (use this in the orchestrator / CI run):
 *     REQUIRE_DB=1 npx vitest run tests/integration/voting-rules.test.ts
 * - All fixtures use random markers and are removed afterwards (audit_log is append-only by design
 *   and is intentionally left untouched).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import {
  BlindAuditPairResponseSchema,
  BlindAuditSubmitResponseSchema,
  FeedNextResponseSchema,
  ListenProgressResponseSchema,
  ListenQualifyResponseSchema,
  ListenStartResponseSchema,
  VoteResponseSchema,
} from '@/shared/contracts';
import { PLATFORM_LIMITS, type Genre } from '@/shared/taxonomy';

/* -------------------------------------------------------------------------- */
/* DB availability probe (top-level await, decides skip vs run at collection) */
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
        WHERE table_name IN ('tracks','analyses','listens','votes','voters','ar_blind_audits','audit_log')`,
    );
    if ((res.rows[0]?.n ?? 0) < 7) return { ok: false, reason: 'schema not migrated (run npm run db:migrate)' };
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
  const msg = `[voting-rules] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

/* -------------------------------------------------------------------------- */
/* Lazy imports (only touch the pool when the DB is reachable)                */
/* -------------------------------------------------------------------------- */

type Modules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  createVoterCookieHeader: typeof import('@/server/security/auth').createVoterCookieHeader;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  feedNext: typeof import('@/app/api/feed/next/route').GET;
  listenStart: typeof import('@/app/api/listens/start/route').POST;
  listenProgress: typeof import('@/app/api/listens/progress/route').POST;
  listenQualify: typeof import('@/app/api/listens/qualify/route').POST;
  votes: typeof import('@/app/api/votes/route').POST;
  blindAuditGet: typeof import('@/app/api/dashboard/blind-audit/route').GET;
  blindAuditPost: typeof import('@/app/api/dashboard/blind-audit/route').POST;
};

let m: Modules;

const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');
const STAGE_A = `QA Artist A ${RUN_TAG}`;
const STAGE_B = `QA Artist B ${RUN_TAG}`;
const TITLE_A = `QA Track Alpha ${RUN_TAG}`;
const TITLE_B = `QA Track Beta ${RUN_TAG}`;
const AUDIT_GENRE: Genre = 'etno_fusion';

const fx = {
  artistIds: [] as string[],
  trackA: '',
  trackB: '',
  shas: [] as string[],
  voterIds: [] as string[],
};

function hex64(): string {
  return createHash('sha256').update(randomBytes(32)).digest('hex');
}

async function insertArtist(stageName: string): Promise<string> {
  const r = await m.query<{ id: string }>(
    `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, $2, false) RETURNING id`,
    [stageName, 'Bio privat QA - nu trebuie să apară niciodată în feed.'],
  );
  const id = r.rows[0]!.id;
  fx.artistIds.push(id);
  return id;
}

async function insertReadyTrack(artistId: string, title: string, genre: Genre): Promise<string> {
  const sha = hex64();
  fx.shas.push(sha);
  await m.query(
    `INSERT INTO analyses (sha256, provider, model, genre, secondary_genre, moods, language, vocal, confidence,
                           distinctive, strengths, gaps, mentorship_notes, content_flags, transcript_excerpt,
                           candidate_hooks, ugc_captions)
     VALUES ($1, 'mock', 'qa-fixture', $2, NULL, '["melancolic"]'::jsonb, 'ro', 'female', 'high',
             'Fixture QA cu voce caldă și producție minimală.', '["Voce","Refren"]'::jsonb, '["Mix"]'::jsonb,
             '["Nota unu de studio QA.","Nota doi de studio QA.","Nota trei de studio QA."]'::jsonb, '[]'::jsonb, NULL,
             '[{"start_s":0,"end_s":15,"reason":"Refren QA","life_moment_caption":"Moment QA din viață."}]'::jsonb,
             '["Caption QA unu","Caption QA doi","Caption QA trei"]'::jsonb)`,
    [sha, genre],
  );
  const r = await m.query<{ id: string }>(
    `INSERT INTO tracks (artist_id, source_kind, title, storage_key, sha256, mime, size_bytes, duration_s,
                         hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed)
     VALUES ($1, 'demo', $2, $3, $4, 'audio/wav', 1000, 60, 0, 15, 'ready', 'approved', true, false)
     RETURNING id`,
    [artistId, title, `qa/${RUN_TAG}/${randomUUID()}.wav`, sha],
  );
  return r.rows[0]!.id;
}

async function newVoter(): Promise<{ id: string; cookie: string }> {
  const r = await m.query<{ id: string }>(
    `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
    [hex64()],
  );
  const id = r.rows[0]!.id;
  fx.voterIds.push(id);
  const cookie = m.createVoterCookieHeader(id, 'live_room').split(';')[0]!;
  return { id, cookie };
}

function req(pathname: string, init: { method?: string; cookie?: string; body?: unknown; dashboard?: boolean } = {}): Request {
  const headers = new Headers({ 'x-forwarded-for': `10.77.${RUN_TAG.length}.1` });
  if (init.body !== undefined) headers.set('content-type', 'application/json');
  if (init.cookie) headers.set('cookie', init.cookie);
  if (init.dashboard) headers.set('x-dashboard-key', getEnv().DASHBOARD_DEMO_KEY);
  return new Request(`${BASE}${pathname}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

async function json(res: Response): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const text = await res.text();
  return { status: res.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {}, text };
}

async function backdateListen(voterId: string, trackId: string, seconds: number): Promise<void> {
  await m.query(
    `UPDATE listens SET started_at = now() - make_interval(secs => $3) WHERE voter_id = $1 AND track_id = $2`,
    [voterId, trackId, seconds],
  );
}

/* -------------------------------------------------------------------------- */
/* Suite                                                                      */
/* -------------------------------------------------------------------------- */

describe.skipIf(!probe.ok)('voting rules on real PostgreSQL', () => {
  beforeAll(async () => {
    const db = await import('@/server/db/client');
    const auth = await import('@/server/security/auth');
    const rl = await import('@/server/security/rate-limit');
    const feed = await import('@/app/api/feed/next/route');
    const start = await import('@/app/api/listens/start/route');
    const progress = await import('@/app/api/listens/progress/route');
    const qualify = await import('@/app/api/listens/qualify/route');
    const votes = await import('@/app/api/votes/route');
    const blind = await import('@/app/api/dashboard/blind-audit/route');
    m = {
      query: db.query,
      closePool: db.closePool,
      createVoterCookieHeader: auth.createVoterCookieHeader,
      resetRateLimits: rl.resetRateLimits,
      feedNext: feed.GET,
      listenStart: start.POST,
      listenProgress: progress.POST,
      listenQualify: qualify.POST,
      votes: votes.POST,
      blindAuditGet: blind.GET,
      blindAuditPost: blind.POST,
    };

    const artistA = await insertArtist(STAGE_A);
    const artistB = await insertArtist(STAGE_B);
    fx.trackA = await insertReadyTrack(artistA, TITLE_A, AUDIT_GENRE);
    fx.trackB = await insertReadyTrack(artistB, TITLE_B, AUDIT_GENRE);
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    try {
      if (fx.artistIds.length) await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [fx.artistIds]);
      if (fx.shas.length) await m.query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [fx.shas]);
      if (fx.voterIds.length) await m.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [fx.voterIds]);
    } finally {
      await m.closePool();
    }
  });

  /* ------------------------------ blind feed ------------------------------ */

  describe('blind feed', () => {
    it('never exposes artistName / trackTitle (strict schema + raw body scan)', async () => {
      const voter = await newVoter();
      const { status, body, text } = await json(await m.feedNext(req('/api/feed/next', { cookie: voter.cookie })));
      expect(status).toBe(200);
      const parsed = FeedNextResponseSchema.parse(body);
      if (parsed.status === 'track') {
        const item = body.item as Record<string, unknown>;
        for (const k of ['artistName', 'trackTitle', 'stageName', 'title', 'bio', 'votes']) expect(item).not.toHaveProperty(k);
        const ident = await m.query<{ title: string; stage_name: string; bio: string | null }>(
          `SELECT t.title, a.stage_name, a.bio FROM tracks t JOIN artists a ON a.id = t.artist_id WHERE t.id = $1`,
          [parsed.item.trackId],
        );
        const row = ident.rows[0]!;
        expect(text).not.toContain(row.title);
        expect(text).not.toContain(row.stage_name);
        if (row.bio) expect(text).not.toContain(row.bio);
        expect(parsed.item.aiLabel).toBe(PLATFORM_LIMITS.AI_GENERATED_LABEL);
        expect(parsed.item.qualifyAfterS).toBe(10);
      }
    });

    it('never serves a track the voter has already listened to', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      for (let i = 0; i < 5; i += 1) {
        const { body } = await json(await m.feedNext(req('/api/feed/next', { cookie: voter.cookie })));
        const parsed = FeedNextResponseSchema.parse(body);
        if (parsed.status === 'exhausted') break;
        expect(parsed.item.trackId).not.toBe(fx.trackA);
      }
    });
  });

  /* --------------------------- 10-second rule ----------------------------- */

  describe('server-side 10 s qualification rule', () => {
    it('rejects qualify < 10 s with 409 and accepts after 10 s (server clock, backdated)', async () => {
      const voter = await newVoter();
      const start = await json(await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(start.status).toBe(200);
      const started = ListenStartResponseSchema.parse(start.body);
      expect(started.alreadyQualified).toBe(false);
      expect(start.text).not.toContain(STAGE_A);
      expect(start.text).not.toContain(TITLE_A);

      const early = await json(await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(early.status).toBe(409);
      expect((early.body.error as Record<string, unknown>).code).toBe('conflict');

      await backdateListen(voter.id, fx.trackA, 9);
      const stillEarly = await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      expect(stillEarly.status).toBe(409);

      await backdateListen(voter.id, fx.trackA, 10.5);
      const ok = await json(await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(ok.status).toBe(200);
      const q = ListenQualifyResponseSchema.parse(ok.body);
      expect(q.elapsedS).toBeGreaterThanOrEqual(10);
    });

    it('accepts qualify after a REAL 10 s wait', { timeout: 30_000 }, async () => {
      const voter = await newVoter();
      expect((await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackB } }))).status).toBe(200);
      expect((await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackB } }))).status).toBe(409);
      await new Promise((r) => setTimeout(r, 10_300));
      const ok = await json(await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackB } })));
      expect(ok.status).toBe(200);
      expect(ListenQualifyResponseSchema.parse(ok.body).elapsedS).toBeGreaterThanOrEqual(10);
    });

    it('re-starting a listen never resets started_at (replay cannot restart the clock)', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      await backdateListen(voter.id, fx.trackA, 11);
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      const ok = await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      expect(ok.status).toBe(200);
    });

    it('qualify without a started listen is 404; without a session is 401', async () => {
      const voter = await newVoter();
      expect((await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackB } }))).status).toBe(404);
      expect((await m.listenQualify(req('/api/listens/qualify', { body: { trackId: fx.trackB } }))).status).toBe(401);
    });
  });

  /* ------------------------- monotonic progress --------------------------- */

  describe('dropped_at_s progress', () => {
    it('only grows, is capped at the 15 s fragment, and completed is sticky', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      const send = async (droppedAtS: number, completed = false) => {
        const r = await json(
          await m.listenProgress(req('/api/listens/progress', { cookie: voter.cookie, body: { trackId: fx.trackA, droppedAtS, completed } })),
        );
        expect(r.status).toBe(200);
        return ListenProgressResponseSchema.parse(r.body);
      };
      expect((await send(8)).droppedAtS).toBe(8);
      expect((await send(3)).droppedAtS).toBe(8);
      expect((await send(12.5)).droppedAtS).toBe(12.5);
      expect((await send(400)).droppedAtS).toBe(15);
      const done = await send(2, true);
      expect(done.completed).toBe(true);
      expect(done.droppedAtS).toBe(15);
      expect((await send(1, false)).completed).toBe(true);

      const db = await m.query<{ dropped_at_s: number; completed: boolean }>(
        'SELECT dropped_at_s, completed FROM listens WHERE voter_id = $1 AND track_id = $2',
        [voter.id, fx.trackA],
      );
      expect(Number(db.rows[0]!.dropped_at_s)).toBe(15);
      expect(db.rows[0]!.completed).toBe(true);
    });
  });

  /* ------------------------------- votes ---------------------------------- */

  describe('voting', () => {
    it('vote before qualification is 409 and nothing is stored', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      const r = await json(await m.votes(req('/api/votes', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(r.status).toBe(409);
      expect(r.text).not.toContain(STAGE_A);
      expect(r.text).not.toContain(TITLE_A);
      const n = await m.query<{ n: number }>('SELECT count(*)::int AS n FROM votes WHERE voter_id = $1', [voter.id]);
      expect(n.rows[0]!.n).toBe(0);
    });

    it('reveals artist + title only after a valid vote; the second vote is 409', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackA } }));
      await backdateListen(voter.id, fx.trackA, 10.5);
      expect((await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackA } }))).status).toBe(200);

      const first = await json(await m.votes(req('/api/votes', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(first.status).toBe(200);
      const vote = VoteResponseSchema.parse(first.body);
      expect(vote).toMatchObject({ trackId: fx.trackA, voted: true, artistName: STAGE_A, trackTitle: TITLE_A, sourceKind: 'demo' });
      expect(first.text).not.toContain('Bio privat QA');

      const second = await json(await m.votes(req('/api/votes', { cookie: voter.cookie, body: { trackId: fx.trackA } })));
      expect(second.status).toBe(409);
      expect((second.body.error as Record<string, unknown>).code).toBe('conflict');

      const rows = await m.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM votes WHERE voter_id = $1 AND track_id = $2',
        [voter.id, fx.trackA],
      );
      expect(rows.rows[0]!.n).toBe(1);

      const audit = await m.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log WHERE action = 'vote_cast' AND target_id = $1 AND actor = $2`,
        [fx.trackA, `voter:${voter.id}`],
      );
      expect(audit.rows[0]!.n).toBe(1);
    });

    it('DB trigger refuses a vote without a qualified listen even via raw SQL (23514)', async () => {
      const voter = await newVoter();
      const err = await m
        .query(`INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'live_room')`, [voter.id, fx.trackB])
        .catch((e: unknown) => e as { code?: string });
      expect((err as { code?: string }).code).toBe('23514');
    });

    it('UNIQUE (voter_id, track_id) holds at the DB level (23505)', async () => {
      const voter = await newVoter();
      await m.listenStart(req('/api/listens/start', { cookie: voter.cookie, body: { trackId: fx.trackB } }));
      await backdateListen(voter.id, fx.trackB, 11);
      await m.listenQualify(req('/api/listens/qualify', { cookie: voter.cookie, body: { trackId: fx.trackB } }));
      await m.query(`INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'live_room')`, [voter.id, fx.trackB]);
      const err = await m
        .query(`INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'live_room')`, [voter.id, fx.trackB])
        .catch((e: unknown) => e as { code?: string });
      expect((err as { code?: string }).code).toBe('23505');
    });

    it('audit_log is append-only (UPDATE and DELETE are rejected)', async () => {
      const last = await m.query<{ id: number }>('SELECT id FROM audit_log ORDER BY id DESC LIMIT 1');
      const id = last.rows[0]?.id;
      expect(id).toBeDefined();
      await expect(m.query(`UPDATE audit_log SET actor = 'tampered' WHERE id = $1`, [id])).rejects.toBeTruthy();
      await expect(m.query('DELETE FROM audit_log WHERE id = $1', [id])).rejects.toBeTruthy();
    });
  });

  /* ------------------------- Blind Audit A&R ------------------------------ */

  describe('Blind Audit A&R', () => {
    it('requires dashboard auth', async () => {
      expect((await m.blindAuditGet(req(`/api/dashboard/blind-audit?genre=${AUDIT_GENRE}`))).status).toBe(401);
      expect(
        (
          await m.blindAuditPost(
            req('/api/dashboard/blind-audit', {
              body: { trackAId: fx.trackA, trackBId: fx.trackB, verdictA: 'sign', verdictB: 'pass' },
            }),
          )
        ).status,
      ).toBe(401);
    });

    it('serves an anonymous same-genre pair without names, titles or vote data', async () => {
      const r = await json(await m.blindAuditGet(req(`/api/dashboard/blind-audit?genre=${AUDIT_GENRE}`, { dashboard: true })));
      expect(r.status).toBe(200);
      const pair = BlindAuditPairResponseSchema.parse(r.body);
      expect(pair.status).toBe('pair');
      if (pair.status !== 'pair') return;
      expect(pair.trackA.trackId).not.toBe(pair.trackB.trackId);
      expect(pair.trackA.genre).toBe(AUDIT_GENRE);
      expect(pair.trackB.genre).toBe(AUDIT_GENRE);
      expect(r.text).not.toMatch(/artistName|trackTitle|stage_name|"votes"|wilson|qualifiedListens/i);
      const ids = [pair.trackA.trackId, pair.trackB.trackId];
      const ident = await m.query<{ title: string; stage_name: string }>(
        'SELECT t.title, a.stage_name FROM tracks t JOIN artists a ON a.id = t.artist_id WHERE t.id = ANY($1::uuid[])',
        [ids],
      );
      for (const row of ident.rows) {
        expect(r.text).not.toContain(row.title);
        expect(r.text).not.toContain(row.stage_name);
      }
    });

    it('rejects comparing a track with itself and a preferred track outside the pair', async () => {
      const same = await m.blindAuditPost(
        req('/api/dashboard/blind-audit', { dashboard: true, body: { trackAId: fx.trackA, trackBId: fx.trackA, verdictA: 'sign', verdictB: 'pass' } }),
      );
      expect(same.status).toBe(400);
      const outside = await m.blindAuditPost(
        req('/api/dashboard/blind-audit', {
          dashboard: true,
          body: { trackAId: fx.trackA, trackBId: fx.trackB, verdictA: 'sign', verdictB: 'pass', preferredTrackId: randomUUID() },
        }),
      );
      expect(outside.status).toBe(400);
    });

    it('submit stores ar_blind_audits + audit_log and only then reveals identities and Wilson', async () => {
      const r = await json(
        await m.blindAuditPost(
          req('/api/dashboard/blind-audit', {
            dashboard: true,
            body: {
              reviewerLabel: `QA Reviewer ${RUN_TAG}`,
              trackAId: fx.trackA,
              trackBId: fx.trackB,
              verdictA: 'sign',
              verdictB: 'studio_session',
              preferredTrackId: fx.trackA,
              notes: 'Verdict QA automat.',
            },
          }),
        ),
      );
      expect(r.status).toBe(200);
      const res = BlindAuditSubmitResponseSchema.parse(r.body);
      expect(res.revealA).toMatchObject({ trackId: fx.trackA, artistName: STAGE_A, trackTitle: TITLE_A, verdict: 'sign' });
      expect(res.revealB).toMatchObject({ trackId: fx.trackB, artistName: STAGE_B, trackTitle: TITLE_B, verdict: 'studio_session' });
      expect(res.revealA.votes).toBeLessThanOrEqual(res.revealA.qualifiedListens);
      expect(res.revealA.wilsonScore).toBeGreaterThanOrEqual(0);
      expect(res.revealA.wilsonScore).toBeLessThanOrEqual(1);

      const stored = await m.query<{ track_a_id: string; track_b_id: string; verdict_a: string; verdict_b: string; preferred_track_id: string }>(
        'SELECT track_a_id, track_b_id, verdict_a, verdict_b, preferred_track_id FROM ar_blind_audits WHERE id = $1',
        [res.auditId],
      );
      expect(stored.rows[0]).toMatchObject({
        track_a_id: fx.trackA,
        track_b_id: fx.trackB,
        verdict_a: 'sign',
        verdict_b: 'studio_session',
        preferred_track_id: fx.trackA,
      });

      const log = await m.query<{ action: string; target_type: string; target_id: string; details: Record<string, unknown> }>(
        'SELECT action, target_type, target_id, details FROM audit_log WHERE id = $1',
        [res.auditLogId],
      );
      expect(log.rows[0]).toMatchObject({ action: 'blind_audit_submit', target_type: 'ar_blind_audit', target_id: res.auditId });
      expect(log.rows[0]!.details).toMatchObject({ trackAId: fx.trackA, trackBId: fx.trackB, verdictA: 'sign' });
    });
  });
});

describe.skipIf(probe.ok)('voting rules on real PostgreSQL (skipped)', () => {
  it.skip(`DB unavailable: ${probe.ok ? '' : probe.reason}`, () => undefined);
});
