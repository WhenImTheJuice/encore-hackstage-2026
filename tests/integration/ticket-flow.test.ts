/**
 * Ticket import, live_room -> ticket upgrade, uniform anti-enumeration, rate-limit,
 * and ticket-origin voting attribution against a REAL PostgreSQL 16 database.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import {
  DashboardTracksResponseSchema,
  ListenQualifyResponseSchema,
  ListenStartResponseSchema,
  TicketsImportResponseSchema,
  VoterSessionResponseSchema,
  VoteResponseSchema,
} from '@/shared/contracts';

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
        WHERE table_name IN ('tracks','analyses','listens','votes','voters','ticket_codes','audit_log')`,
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
  const msg = `[ticket-flow] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

type Modules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  hashTicketCode: typeof import('@/server/security/hash').hashTicketCode;
  getVoterSessionFromRequest: typeof import('@/server/security/auth').getVoterSessionFromRequest;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  ticketsImportPost: typeof import('@/app/api/dashboard/tickets/import/route').POST;
  voterSessionPost: typeof import('@/app/api/voters/session/route').POST;
  listenStartPost: typeof import('@/app/api/listens/start/route').POST;
  listenQualifyPost: typeof import('@/app/api/listens/qualify/route').POST;
  votesPost: typeof import('@/app/api/votes/route').POST;
  dashboardTracksGet: typeof import('@/app/api/dashboard/tracks/route').GET;
};

let m: Modules;

const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');
const TEST_CODES = ['TEST-TKT-0001', 'TEST-TKT-0002', 'TEST-TKT-0003'] as const;

const fx = {
  artistIds: [] as string[],
  trackId: '',
  shas: [] as string[],
  voterIds: [] as string[],
  ticketHashes: [] as string[],
};

function hex64(): string {
  return createHash('sha256').update(randomBytes(32)).digest('hex');
}

function cookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return (setCookie ?? '').split(';')[0] ?? '';
}

function makeJsonReq(
  urlPath: string,
  body: unknown,
  opts?: { cookie?: string; dashboardKey?: string; ip?: string },
): Request {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (opts?.cookie) headers.set('cookie', opts.cookie);
  if (opts?.dashboardKey) headers.set('x-dashboard-key', opts.dashboardKey);
  if (opts?.ip) headers.set('x-forwarded-for', opts.ip);
  return new Request(`${BASE}${urlPath}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe.skipIf(!probe.ok)('Ticket import, upgrade, anti-enumeration, rate-limit & attribution', () => {
  let dashboardKey = '';

  beforeAll(async () => {
    const [
      db,
      hash,
      auth,
      rl,
      ticketsImport,
      voterSession,
      listenStart,
      listenQualify,
      votes,
      dashboardTracks,
    ] = await Promise.all([
      import('@/server/db/client'),
      import('@/server/security/hash'),
      import('@/server/security/auth'),
      import('@/server/security/rate-limit'),
      import('@/app/api/dashboard/tickets/import/route'),
      import('@/app/api/voters/session/route'),
      import('@/app/api/listens/start/route'),
      import('@/app/api/listens/qualify/route'),
      import('@/app/api/votes/route'),
      import('@/app/api/dashboard/tracks/route'),
    ]);

    m = {
      query: db.query,
      closePool: db.closePool,
      hashTicketCode: hash.hashTicketCode,
      getVoterSessionFromRequest: auth.getVoterSessionFromRequest,
      resetRateLimits: rl.resetRateLimits,
      ticketsImportPost: ticketsImport.POST,
      voterSessionPost: voterSession.POST,
      listenStartPost: listenStart.POST,
      listenQualifyPost: listenQualify.POST,
      votesPost: votes.POST,
      dashboardTracksGet: dashboardTracks.GET,
    };

    dashboardKey = getEnv().DASHBOARD_DEMO_KEY;
    fx.ticketHashes = TEST_CODES.map((c) => m.hashTicketCode(c));

    // Clean any leftovers from previous aborted runs for these exact ticket codes.
    await m.query('DELETE FROM voters WHERE code_hash = ANY($1::text[])', [fx.ticketHashes]);
    await m.query('DELETE FROM ticket_codes WHERE code_hash = ANY($1::text[])', [fx.ticketHashes]);

    // Insert an isolated ready + approved track for ticket attribution testing.
    const artistRes = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, $2, false) RETURNING id`,
      [`Ticket QA Artist ${RUN_TAG}`, 'Bio QA privat'],
    );
    const artistId = artistRes.rows[0]!.id;
    fx.artistIds.push(artistId);

    const sha = hex64();
    fx.shas.push(sha);
    await m.query(
      `INSERT INTO analyses (sha256, provider, model, genre, secondary_genre, moods, language, vocal, confidence,
                             distinctive, strengths, gaps, mentorship_notes, content_flags, transcript_excerpt,
                             candidate_hooks, ugc_captions)
       VALUES ($1, 'mock', 'qa-fixture', 'pop', NULL, '["festiv"]'::jsonb, 'ro', 'female', 'high',
               'Piesă izolată pentru testul de atribuire bilet.',
               '["Refren memorabil","Energie constantă"]'::jsonb,
               '["Mixaj ușor încărcat"]'::jsonb,
               '["Nota studio unu QA.","Nota studio doi QA.","Nota studio trei QA."]'::jsonb,
               '[]'::jsonb, NULL,
               '[{"start_s":0,"end_s":15,"reason":"Refren clar și direct","life_moment_caption":"Moment din sală live."},{"start_s":20,"end_s":35,"reason":"Al doilea refren puternic","life_moment_caption":"Seara pe drumul spre casă."}]'::jsonb,
               '["Caption unu valid","Caption doi valid","Caption trei valid"]'::jsonb)`,
      [sha],
    );

    const trackRes = await m.query<{ id: string }>(
      `INSERT INTO tracks (artist_id, source_kind, title, storage_key, sha256, mime, size_bytes, duration_s,
                           hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed)
       VALUES ($1, 'demo', $2, $3, $4, 'audio/wav', 2048, 60, 0, 15, 'ready', 'approved', true, false)
       RETURNING id`,
      [artistId, `Ticket QA Track ${RUN_TAG}`, `qa/ticket-${RUN_TAG}/${randomUUID()}.wav`, sha],
    );
    fx.trackId = trackRes.rows[0]!.id;
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    if (fx.voterIds.length > 0) {
      await m.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [fx.voterIds]);
    }
    if (fx.ticketHashes.length > 0) {
      await m.query('DELETE FROM voters WHERE code_hash = ANY($1::text[])', [fx.ticketHashes]);
      await m.query('DELETE FROM ticket_codes WHERE code_hash = ANY($1::text[])', [fx.ticketHashes]);
    }
    if (fx.artistIds.length > 0) {
      await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [fx.artistIds]);
    }
    if (fx.shas.length > 0) {
      await m.query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [fx.shas]);
    }
    await m.closePool();
  });

  let upgradedTicketVoterId = '';
  let upgradedTicketCookie = '';

  it('1) imports 3 fresh ticket codes via dashboard auth without storing plaintext in DB or audit_log', async () => {
    const csvText = ['ticket_code', ...TEST_CODES].join('\n');
    const res = await m.ticketsImportPost(
      makeJsonReq('/api/dashboard/tickets/import', { csvText }, { dashboardKey }),
    );
    expect(res.status).toBe(200);
    const parsed = TicketsImportResponseSchema.parse(await res.json());
    expect(parsed.imported).toBe(3);
    expect(parsed.invalid).toBe(0);

    const stored = await m.query<{ code_hash: string }>(
      'SELECT code_hash FROM ticket_codes WHERE code_hash = ANY($1::text[])',
      [fx.ticketHashes],
    );
    expect(stored.rows).toHaveLength(3);
    for (const row of stored.rows) {
      for (const plain of TEST_CODES) {
        expect(row.code_hash).not.toContain(plain);
      }
    }

    const audits = await m.query<{ details: unknown }>(
      `SELECT details FROM audit_log WHERE action = 'import_tickets' ORDER BY id DESC LIMIT 5`,
    );
    const auditBlob = JSON.stringify(audits.rows);
    for (const plain of TEST_CODES) {
      expect(auditBlob).not.toContain(plain);
      expect(auditBlob.toLowerCase()).not.toContain(plain.toLowerCase());
    }
  });

  it('2) upgrades a live_room voter to ticket with normalized code and audits upgradedFromLiveRoom=true', async () => {
    const liveRes = await m.voterSessionPost(
      makeJsonReq('/api/voters/session', { mode: 'live_room' }, { ip: '198.51.100.11' }),
    );
    expect(liveRes.status).toBe(201);
    const liveBody = VoterSessionResponseSchema.parse(await liveRes.json());
    fx.voterIds.push(liveBody.voterId);
    const liveCookie = cookiePair(liveRes.headers.get('set-cookie'));

    const upgradeRes = await m.voterSessionPost(
      makeJsonReq(
        '/api/voters/session',
        { mode: 'ticket', ticketCode: '  test-tkt-0001  ' },
        { cookie: liveCookie, ip: '198.51.100.11' },
      ),
    );
    expect(upgradeRes.status).toBe(201);
    const ticketBody = VoterSessionResponseSchema.parse(await upgradeRes.json());
    expect(ticketBody.kind).toBe('ticket');
    expect(ticketBody.dataOrigin).toBe('ticket');
    upgradedTicketVoterId = ticketBody.voterId;
    fx.voterIds.push(upgradedTicketVoterId);

    const setCookie = upgradeRes.headers.get('set-cookie');
    upgradedTicketCookie = cookiePair(setCookie);
    const decoded = m.getVoterSessionFromRequest(
      new Request(`${BASE}/api/voters/session`, { headers: { cookie: upgradedTicketCookie } }),
    );
    expect(decoded).not.toBeNull();
    expect(decoded?.kind).toBe('ticket');
    expect(decoded?.voterId).toBe(upgradedTicketVoterId);

    const audit = await m.query<{ details: { upgradedFromLiveRoom?: boolean } }>(
      `SELECT details
         FROM audit_log
        WHERE target_id = $1 AND action = 'voter.ticket_verified'
        ORDER BY id DESC LIMIT 1`,
      [upgradedTicketVoterId],
    );
    expect(audit.rows[0]?.details?.upgradedFromLiveRoom).toBe(true);
  });

  it('3) re-authenticates the same ticket with HTTP 200 and identical voterId', async () => {
    const res = await m.voterSessionPost(
      makeJsonReq(
        '/api/voters/session',
        { mode: 'ticket', ticketCode: 'TEST-TKT-0001' },
        { ip: '198.51.100.12' },
      ),
    );
    expect(res.status).toBe(200);
    const body = VoterSessionResponseSchema.parse(await res.json());
    expect(body.voterId).toBe(upgradedTicketVoterId);
    expect(body.kind).toBe('ticket');
  });

  it('4) returns identical 401 response for unknown ticket code and inactive ticket code (zero enumeration)', async () => {
    const deactivatedHash = m.hashTicketCode('TEST-TKT-0002');
    await m.query('UPDATE ticket_codes SET is_active = false WHERE code_hash = $1', [deactivatedHash]);

    const invalidRes = await m.voterSessionPost(
      makeJsonReq(
        '/api/voters/session',
        { mode: 'ticket', ticketCode: 'NONEXISTENT-9999' },
        { ip: '198.51.100.21' },
      ),
    );
    const inactiveRes = await m.voterSessionPost(
      makeJsonReq(
        '/api/voters/session',
        { mode: 'ticket', ticketCode: 'TEST-TKT-0002' },
        { ip: '198.51.100.22' },
      ),
    );

    expect(invalidRes.status).toBe(401);
    expect(inactiveRes.status).toBe(401);
    const invalidJson = await invalidRes.json();
    const inactiveJson = await inactiveRes.json();
    expect(inactiveJson).toEqual(invalidJson);
  });

  it('5) rate-limits voters:ticket so the 11th bad attempt returns 429', async () => {
    const syntheticIp = '198.51.100.77';
    for (let i = 1; i <= 10; i += 1) {
      const res = await m.voterSessionPost(
        makeJsonReq(
          '/api/voters/session',
          { mode: 'ticket', ticketCode: `BAD-CODE-${i}` },
          { ip: syntheticIp },
        ),
      );
      expect(res.status).toBe(401);
    }

    const eleventh = await m.voterSessionPost(
      makeJsonReq(
        '/api/voters/session',
        { mode: 'ticket', ticketCode: 'BAD-CODE-11' },
        { ip: syntheticIp },
      ),
    );
    expect(eleventh.status).toBe(429);
    const errJson = (await eleventh.json()) as { error?: { code?: string } };
    expect(errJson.error?.code).toBe('rate_limited');
  });

  it('6) attributes qualified listen and vote from ticket voter to ticketListens=1, ticketVotes=1, liveRoomVotes=0', async () => {
    const startRes = await m.listenStartPost(
      makeJsonReq('/api/listens/start', { trackId: fx.trackId }, { cookie: upgradedTicketCookie }),
    );
    expect(startRes.status).toBe(200);
    ListenStartResponseSchema.parse(await startRes.json());

    await m.query(
      `UPDATE listens
          SET started_at = now() - interval '11 seconds'
        WHERE voter_id = $1 AND track_id = $2`,
      [upgradedTicketVoterId, fx.trackId],
    );

    const qualRes = await m.listenQualifyPost(
      makeJsonReq('/api/listens/qualify', { trackId: fx.trackId }, { cookie: upgradedTicketCookie }),
    );
    expect(qualRes.status).toBe(200);
    ListenQualifyResponseSchema.parse(await qualRes.json());

    const voteRes = await m.votesPost(
      makeJsonReq('/api/votes', { trackId: fx.trackId }, { cookie: upgradedTicketCookie }),
    );
    expect(voteRes.status).toBe(200);
    VoteResponseSchema.parse(await voteRes.json());

    const dashRes = await m.dashboardTracksGet(
      new Request(`${BASE}/api/dashboard/tracks?dataOrigin=ticket`, {
        method: 'GET',
        headers: { 'x-dashboard-key': dashboardKey },
      }),
    );
    expect(dashRes.status).toBe(200);
    const dashData = DashboardTracksResponseSchema.parse(await dashRes.json());
    const found = dashData.tracks.find((t) => t.trackId === fx.trackId);
    expect(found).toBeDefined();
    expect(found?.audience.ticketListens).toBe(1);
    expect(found?.audience.ticketVotes).toBe(1);
    expect(found?.audience.liveRoomVotes).toBe(0);
  });
});
