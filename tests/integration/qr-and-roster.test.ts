/**
 * Privacy-safe QR redirector (`/q/[code]`), QR metrics, Catalog Needs CRUD,
 * Artist Roster + `artists.is_signed` synchronization, internal Artist Notes,
 * custom QR creation/deactivation, and ticket deactivation tests.
 */
import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  computeDeviceHash,
  DEVICE_COOKIE_NAME,
  getOrCreateDeviceIdentity,
  slugifyQrCode,
} from '@/server/encore/qr';
import { getEnv } from '@/server/env';
import {
  CatalogNeedsResponseSchema,
  DashboardMetricsResponseSchema,
} from '@/shared/contracts';

const REQUIRED_TABLES = [
  'qr_codes',
  'qr_scans',
  'catalog_needs',
  'artist_roster',
  'artist_notes',
  'artist_follows',
  'ticket_codes',
  'artists',
  'tracks',
  'audit_log',
] as const;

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
      `SELECT count(*)::int AS n
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])`,
      [REQUIRED_TABLES],
    );
    if ((res.rows[0]?.n ?? 0) < REQUIRED_TABLES.length) {
      return { ok: false, reason: 'schema 0004_encore_v2 not migrated (run npm run db:migrate)' };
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
  const msg = `[qr-and-roster] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; DB suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

describe('QR privacy & slug pure helpers', () => {
  it('computes deterministic 64-char hex HMAC device hash without leaking raw UUID', () => {
    const uuid = '6f1c2b0e-9d7a-4c1e-8f3b-2a5d6e7f8a90';
    const h1 = computeDeviceHash(uuid, 'salt-alpha-1234567890');
    const h2 = computeDeviceHash(uuid, 'salt-alpha-1234567890');
    const h3 = computeDeviceHash(uuid, 'salt-beta-1234567890');

    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1).not.toContain(uuid.slice(0, 8));
  });

  it('issues 1-year HttpOnly hs_device cookie on first scan and reuses existing UUID cookie', () => {
    const firstReq = new Request('http://127.0.0.1:3000/q/stand');
    const first = getOrCreateDeviceIdentity(firstReq);
    expect(first.deviceHash).toMatch(/^[0-9a-f]{64}$/);
    expect(first.setCookieHeader).toBeTruthy();
    expect(first.setCookieHeader).toContain(`${DEVICE_COOKIE_NAME}=`);
    expect(first.setCookieHeader).toContain('HttpOnly');
    expect(first.setCookieHeader).toContain('SameSite=Lax');
    expect(first.setCookieHeader).toContain('Max-Age=31536000');

    const pair = (first.setCookieHeader ?? '').split(';')[0] ?? '';
    const secondReq = new Request('http://127.0.0.1:3000/q/stand', {
      headers: { cookie: pair },
    });
    const second = getOrCreateDeviceIdentity(secondReq);
    expect(second.setCookieHeader).toBeNull();
    expect(second.deviceHash).toBe(first.deviceHash);
  });

  it('slugifies Romanian labels cleanly into lowercase QR slugs', () => {
    expect(slugifyQrCode('Scena Principală — Intrarea Șud-Țară')).toBe(
      'scena-principala-intrarea',
    );
    expect(slugifyQrCode('Stand Merch')).toBe('stand-merch');
    expect(slugifyQrCode('!!')).toMatch(/^qr-[0-9a-f]{4}$/);
  });
});

type LoadedModules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  hashTicketCode: typeof import('@/server/security/hash').hashTicketCode;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  qrRedirectGet: typeof import('@/app/q/[code]/route').GET;
  metricsGet: typeof import('@/app/api/dashboard/metrics/route').GET;
  needsGet: typeof import('@/app/api/dashboard/needs/route').GET;
  needsPut: typeof import('@/app/api/dashboard/needs/route').PUT;
  needDelete: typeof import('@/app/api/dashboard/needs/[id]/route').DELETE;
  artistsGet: typeof import('@/app/api/dashboard/artists/route').GET;
  artistDetailGet: typeof import('@/app/api/dashboard/artists/[id]/route').GET;
  artistPatch: typeof import('@/app/api/dashboard/artists/[id]/route').PATCH;
  artistNotePost: typeof import('@/app/api/dashboard/artists/[id]/notes/route').POST;
  qrListGet: typeof import('@/app/api/dashboard/qr/route').GET;
  qrCreatePost: typeof import('@/app/api/dashboard/qr/route').POST;
  qrUpdatePatch: typeof import('@/app/api/dashboard/qr/[id]/route').PATCH;
  ticketsImportPost: typeof import('@/app/api/dashboard/tickets/import/route').POST;
  ticketDeactivatePost: typeof import('@/app/api/dashboard/tickets/deactivate/route').POST;
  voterSessionPost: typeof import('@/app/api/voters/session/route').POST;
};

let m: LoadedModules;

const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');

const cleanup = {
  deviceHashes: [] as string[],
  qrIds: [] as string[],
  needIds: [] as string[],
  artistIds: [] as string[],
  trackIds: [] as string[],
  ticketHashes: [] as string[],
};

function dashHeaders(extra?: Record<string, string>): Headers {
  return new Headers({
    'x-dashboard-key': getEnv().DASHBOARD_DEMO_KEY,
    ...extra,
  });
}

function makeDashReq(
  method: string,
  urlPath: string,
  body?: unknown,
): Request {
  const headers = dashHeaders(
    body !== undefined ? { 'content-type': 'application/json' } : undefined,
  );
  return new Request(`${BASE}${urlPath}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function extractCookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return (setCookie ?? '').split(';')[0] ?? '';
}

function extractRawDeviceId(cookiePair: string): string {
  const prefix = `${DEVICE_COOKIE_NAME}=`;
  expect(cookiePair.startsWith(prefix)).toBe(true);
  return decodeURIComponent(cookiePair.slice(prefix.length));
}

describe.skipIf(!probe.ok)('Wave 3 Label Workspace: QR, Catalog Needs, Roster & Ticket Deactivation', () => {
  beforeAll(async () => {
    const [
      db,
      hashMod,
      rlMod,
      qrRedirectRoute,
      metricsRoute,
      needsRoute,
      needIdRoute,
      artistsRoute,
      artistIdRoute,
      artistNotesRoute,
      qrRoute,
      qrIdRoute,
      ticketsImportRoute,
      ticketDeactivateRoute,
      voterSessionRoute,
    ] = await Promise.all([
      import('@/server/db/client'),
      import('@/server/security/hash'),
      import('@/server/security/rate-limit'),
      import('@/app/q/[code]/route'),
      import('@/app/api/dashboard/metrics/route'),
      import('@/app/api/dashboard/needs/route'),
      import('@/app/api/dashboard/needs/[id]/route'),
      import('@/app/api/dashboard/artists/route'),
      import('@/app/api/dashboard/artists/[id]/route'),
      import('@/app/api/dashboard/artists/[id]/notes/route'),
      import('@/app/api/dashboard/qr/route'),
      import('@/app/api/dashboard/qr/[id]/route'),
      import('@/app/api/dashboard/tickets/import/route'),
      import('@/app/api/dashboard/tickets/deactivate/route'),
      import('@/app/api/voters/session/route'),
    ]);

    m = {
      query: db.query,
      closePool: db.closePool,
      hashTicketCode: hashMod.hashTicketCode,
      resetRateLimits: rlMod.resetRateLimits,
      qrRedirectGet: qrRedirectRoute.GET,
      metricsGet: metricsRoute.GET,
      needsGet: needsRoute.GET,
      needsPut: needsRoute.PUT,
      needDelete: needIdRoute.DELETE,
      artistsGet: artistsRoute.GET,
      artistDetailGet: artistIdRoute.GET,
      artistPatch: artistIdRoute.PATCH,
      artistNotePost: artistNotesRoute.POST,
      qrListGet: qrRoute.GET,
      qrCreatePost: qrRoute.POST,
      qrUpdatePatch: qrIdRoute.PATCH,
      ticketsImportPost: ticketsImportRoute.POST,
      ticketDeactivatePost: ticketDeactivateRoute.POST,
      voterSessionPost: voterSessionRoute.POST,
    };
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    try {
      if (cleanup.deviceHashes.length > 0) {
        await m.query(
          'DELETE FROM qr_scans WHERE device_hash = ANY($1::char(64)[])',
          [cleanup.deviceHashes],
        );
      }
      if (cleanup.qrIds.length > 0) {
        await m.query('DELETE FROM qr_codes WHERE id = ANY($1::uuid[])', [cleanup.qrIds]);
      }
      if (cleanup.needIds.length > 0) {
        await m.query('DELETE FROM catalog_needs WHERE id = ANY($1::text[])', [cleanup.needIds]);
      }
      if (cleanup.trackIds.length > 0) {
        await m.query('DELETE FROM tracks WHERE id = ANY($1::uuid[])', [cleanup.trackIds]);
      }
      if (cleanup.artistIds.length > 0) {
        await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [cleanup.artistIds]);
      }
      if (cleanup.ticketHashes.length > 0) {
        await m.query('DELETE FROM ticket_codes WHERE code_hash = ANY($1::char(64)[])', [
          cleanup.ticketHashes,
        ]);
      }
    } finally {
      await m.closePool();
    }
  });

  it('redirects /q/stand -> /vote, tracks scans vs unique devices, preserves ?claim=, and stores zero IP/UA', async () => {
    // Verify qr_scans schema has zero IP or User-Agent columns
    const colsRes = await m.query<{ column_name: string }>(
      `SELECT column_name
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'qr_scans'
        ORDER BY ordinal_position`,
      [],
    );
    const colNames = colsRes.rows.map((r) => r.column_name);
    expect(colNames).toEqual(['id', 'qr_id', 'device_hash', 'scanned_at']);

    // Baseline metrics before scans
    const baseMetricsRes = await m.metricsGet(makeDashReq('GET', '/api/dashboard/metrics'));
    expect(baseMetricsRes.status).toBe(200);
    const baseMetrics = (await baseMetricsRes.json()) as {
      qr: {
        scansToday: number;
        uniqueToday: number;
        per5min: number[];
        byCode: Array<{ code: string; scans: number; unique: number }>;
      };
    };
    const standBefore = baseMetrics.qr.byCode.find((c) => c.code === 'stand') ?? {
      code: 'stand',
      scans: 0,
      unique: 0,
    };

    // Device 1, Scan 1 (with spoofed IP and UA to assert neither is persisted)
    const testIp = '203.0.113.199';
    const testUa = 'EncorePrivacyProbe/2.0';
    const res1 = await m.qrRedirectGet(
      new Request(`${BASE}/q/stand`, {
        headers: { 'x-forwarded-for': testIp, 'user-agent': testUa },
      }),
      { params: Promise.resolve({ code: 'stand' }) },
    );
    expect(res1.status).toBe(302);
    expect(res1.headers.get('location')).toBe('/vote');
    const cookie1 = extractCookiePair(res1.headers.get('set-cookie'));
    const rawUuid1 = extractRawDeviceId(cookie1);
    const hash1 = computeDeviceHash(rawUuid1.toLowerCase());
    cleanup.deviceHashes.push(hash1);

    // Device 1, Scan 2 (repeat scan from same phone cookie -> +1 scan, +0 unique)
    const res2 = await m.qrRedirectGet(
      new Request(`${BASE}/q/stand`, { headers: { cookie: cookie1 } }),
      { params: Promise.resolve({ code: 'stand' }) },
    );
    expect(res2.status).toBe(302);
    expect(res2.headers.get('location')).toBe('/vote');
    expect(res2.headers.get('set-cookie')).toBeNull();

    // Device 2, Scan 1 -> +1 scan, +1 unique
    const res3 = await m.qrRedirectGet(
      new Request(`${BASE}/q/stand`),
      { params: Promise.resolve({ code: 'stand' }) },
    );
    expect(res3.status).toBe(302);
    const cookie2 = extractCookiePair(res3.headers.get('set-cookie'));
    const rawUuid2 = extractRawDeviceId(cookie2);
    const hash2 = computeDeviceHash(rawUuid2.toLowerCase());
    cleanup.deviceHashes.push(hash2);

    // Stage QR redirect preserving ?claim= parameter
    const stageRes = await m.qrRedirectGet(
      new Request(`${BASE}/q/scena-apus?claim=tok_claim_${RUN_TAG}`, {
        headers: { cookie: cookie1 },
      }),
      { params: Promise.resolve({ code: 'scena-apus' }) },
    );
    expect(stageRes.status).toBe(302);
    expect(stageRes.headers.get('location')).toBe(
      `/break?stage=Scena+Apus&claim=tok_claim_${RUN_TAG}`,
    );

    // Unknown QR code redirects cleanly to /vote without throwing
    const unknownRes = await m.qrRedirectGet(
      new Request(`${BASE}/q/unknown-${RUN_TAG}`, { headers: { cookie: cookie1 } }),
      { params: Promise.resolve({ code: `unknown-${RUN_TAG}` }) },
    );
    expect(unknownRes.status).toBe(302);
    expect(unknownRes.headers.get('location')).toBe('/vote');

    // Verify stored rows contain zero IP, zero UA, and zero raw cookie UUID
    const storedScans = await m.query<Record<string, unknown>>(
      'SELECT * FROM qr_scans WHERE device_hash = $1',
      [hash1],
    );
    expect(storedScans.rows.length).toBe(3); // 2 on stand + 1 on scena-apus
    const serialized = JSON.stringify(storedScans.rows);
    expect(serialized).not.toContain(testIp);
    expect(serialized).not.toContain(testUa);
    expect(serialized).not.toContain(rawUuid1);

    // Verify /api/dashboard/metrics reflects exact deltas & preserves canonical contract
    const unauthMetrics = await m.metricsGet(new Request(`${BASE}/api/dashboard/metrics`));
    expect(unauthMetrics.status).toBe(401);

    const afterMetricsRes = await m.metricsGet(makeDashReq('GET', '/api/dashboard/metrics'));
    expect(afterMetricsRes.status).toBe(200);
    const afterMetrics = (await afterMetricsRes.json()) as Record<string, unknown> & {
      activeTickets: number;
      stagePollVotes: number;
      qr: {
        scansToday: number;
        uniqueToday: number;
        per5min: number[];
        byCode: Array<{
          id: string;
          code: string;
          label: string;
          target: string;
          stageName: string | null;
          active: boolean;
          scans: number;
          unique: number;
        }>;
      };
    };

    // Canonical fields still parse cleanly under DashboardMetricsResponseSchema (omitting extended qr.byCode keys)
    const { qr: qrPayload, stagePollVotes, ...canonicalRest } = afterMetrics;
    expect(() => DashboardMetricsResponseSchema.parse(canonicalRest)).not.toThrow();
    expect(typeof afterMetrics.activeTickets).toBe('number');
    expect(typeof stagePollVotes).toBe('number');
    expect(qrPayload.per5min).toHaveLength(12);

    const standAfter = qrPayload.byCode.find((c) => c.code === 'stand');
    expect(standAfter).toBeDefined();
    expect(standAfter!.scans - standBefore.scans).toBe(3);
    expect(standAfter!.unique - standBefore.unique).toBe(2);
    expect(standAfter!.target).toBe('vote');
    expect(standAfter!.active).toBe(true);
  });

  it('supports catalog_needs CRUD with auth protection and audit_log recording', async () => {
    const unauth = await m.needsGet(new Request(`${BASE}/api/dashboard/needs`));
    expect(unauth.status).toBe(401);

    const initialRes = await m.needsGet(makeDashReq('GET', '/api/dashboard/needs'));
    expect(initialRes.status).toBe(200);
    const initialData = CatalogNeedsResponseSchema.parse(await initialRes.json());
    expect(initialData.needs.length).toBeGreaterThanOrEqual(3);

    const customId = `test-need-${RUN_TAG}`;
    cleanup.needIds.push(customId);

    // Create custom need
    const createRes = await m.needsPut(
      makeDashReq('PUT', '/api/dashboard/needs', {
        id: customId,
        label: 'Electro-pop întunecat în română',
        genres: ['pop', 'electronic_experimental'],
        languages: ['ro'],
        vocals: ['female'],
        moods: ['intunecat', 'energic'],
        urgent: true,
        hidden: false,
        sortOrder: 1,
      }),
    );
    expect(createRes.status).toBe(200);
    const createdJson = (await createRes.json()) as {
      ok: boolean;
      need: { id: string; urgent: boolean; hidden: boolean; genres: string[] };
    };
    expect(createdJson.ok).toBe(true);
    expect(createdJson.need.id).toBe(customId);
    expect(createdJson.need.urgent).toBe(true);
    expect(createdJson.need.genres).toEqual(['pop', 'electronic_experimental']);

    // Update urgent/hidden flags
    const updateRes = await m.needsPut(
      makeDashReq('PUT', '/api/dashboard/needs', {
        id: customId,
        label: 'Electro-pop întunecat în română (arhivat)',
        genres: ['pop'],
        languages: ['ro'],
        vocals: ['female'],
        moods: ['intunecat'],
        urgent: false,
        hidden: true,
      }),
    );
    expect(updateRes.status).toBe(200);
    const updatedJson = (await updateRes.json()) as {
      need: { id: string; urgent: boolean; hidden: boolean; label: string };
    };
    expect(updatedJson.need.urgent).toBe(false);
    expect(updatedJson.need.hidden).toBe(true);

    // Delete custom need
    const delRes = await m.needDelete(
      makeDashReq('DELETE', `/api/dashboard/needs/${customId}`),
      { params: Promise.resolve({ id: customId }) },
    );
    expect(delRes.status).toBe(200);

    // Deleting again returns 404
    const delAgain = await m.needDelete(
      makeDashReq('DELETE', `/api/dashboard/needs/${customId}`),
      { params: Promise.resolve({ id: customId }) },
    );
    expect(delAgain.status).toBe(404);

    // Audit log captured both upsert and delete
    const audits = await m.query<{ action: string }>(
      `SELECT action FROM audit_log
        WHERE target_type = 'catalog_need' AND target_id = $1
        ORDER BY id ASC`,
      [customId],
    );
    expect(audits.rows.map((r) => r.action)).toEqual([
      'catalog_need.upsert',
      'catalog_need.upsert',
      'catalog_need.delete',
    ]);
  });

  it('manages artist_roster status, syncs artists.is_signed, filters by status, and stores artist_notes', async () => {
    const artistIns = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
       VALUES ($1, 'Proiect indie din Cluj', false, true, false)
       RETURNING id`,
      [`Test Roster ${RUN_TAG}`],
    );
    const artistId = artistIns.rows[0]!.id;
    cleanup.artistIds.push(artistId);

    const sha = createHash('sha256').update(`roster-track-${RUN_TAG}`).digest('hex');
    const trackIns = await m.query<{ id: string }>(
      `INSERT INTO tracks (
         artist_id, title, source_kind, storage_key, mime, size_bytes, sha256,
         duration_s, status, moderation, rights_declared, is_seed
       )
       VALUES ($1, $2, 'demo', $3, 'audio/wav', 4096, $4, 20, 'ready', 'approved', true, false)
       RETURNING id`,
      [artistId, `Piesa Roster ${RUN_TAG}`, `test/${RUN_TAG}.wav`, sha],
    );
    cleanup.trackIds.push(trackIns.rows[0]!.id);

    // Initial listing defaults status to 'new' and isSigned=false
    const listRes = await m.artistsGet(makeDashReq('GET', '/api/dashboard/artists'));
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      artists: Array<{
        artistId: string;
        status: string;
        isSigned: boolean;
        trackCount: number;
        approvedCount: number;
        bestTrack: { trackId: string; title: string } | null;
      }>;
    };
    const foundInitial = listJson.artists.find((a) => a.artistId === artistId);
    expect(foundInitial).toBeDefined();
    expect(foundInitial!.status).toBe('new');
    expect(foundInitial!.isSigned).toBe(false);
    expect(foundInitial!.trackCount).toBe(1);
    expect(foundInitial!.approvedCount).toBe(1);
    expect(foundInitial!.bestTrack?.trackId).toBe(trackIns.rows[0]!.id);

    // Transition to 'signed' -> syncs artists.is_signed = true
    const signRes = await m.artistPatch(
      makeDashReq('PATCH', `/api/dashboard/artists/${artistId}`, { status: 'signed' }),
      { params: Promise.resolve({ id: artistId }) },
    );
    expect(signRes.status).toBe(200);
    const signJson = (await signRes.json()) as { status: string; isSigned: boolean };
    expect(signJson.status).toBe('signed');
    expect(signJson.isSigned).toBe(true);

    const dbSigned = await m.query<{ is_signed: boolean }>(
      'SELECT is_signed FROM artists WHERE id = $1',
      [artistId],
    );
    expect(dbSigned.rows[0]?.is_signed).toBe(true);

    // Transition to 'watching' -> syncs artists.is_signed = false
    const watchRes = await m.artistPatch(
      makeDashReq('PATCH', `/api/dashboard/artists/${artistId}`, { status: 'watching' }),
      { params: Promise.resolve({ id: artistId }) },
    );
    expect(watchRes.status).toBe(200);
    const dbUnsigned = await m.query<{ is_signed: boolean }>(
      'SELECT is_signed FROM artists WHERE id = $1',
      [artistId],
    );
    expect(dbUnsigned.rows[0]?.is_signed).toBe(false);

    // Add internal note
    const noteText = `Timbru vocal cald la proba live (${RUN_TAG}).`;
    const noteRes = await m.artistNotePost(
      makeDashReq('POST', `/api/dashboard/artists/${artistId}/notes`, { body: noteText }),
      { params: Promise.resolve({ id: artistId }) },
    );
    expect(noteRes.status).toBe(201);
    const noteJson = (await noteRes.json()) as {
      ok: boolean;
      note: { id: number; artistId: string; body: string };
    };
    expect(noteJson.ok).toBe(true);
    expect(noteJson.note.body).toBe(noteText);

    // Filtered GET ?status=watching finds artist + note; ?status=signed excludes artist
    const watchingRes = await m.artistsGet(
      makeDashReq('GET', '/api/dashboard/artists?status=watching'),
    );
    expect(watchingRes.status).toBe(200);
    const watchingJson = (await watchingRes.json()) as {
      artists: Array<{
        artistId: string;
        latestNote: { body: string } | null;
        notes: Array<{ body: string }>;
      }>;
    };
    const watchedArtist = watchingJson.artists.find((a) => a.artistId === artistId);
    expect(watchedArtist).toBeDefined();
    expect(watchedArtist!.latestNote?.body).toBe(noteText);
    expect(watchedArtist!.notes[0]?.body).toBe(noteText);

    const signedFilterRes = await m.artistsGet(
      makeDashReq('GET', '/api/dashboard/artists?status=signed'),
    );
    const signedFilterJson = (await signedFilterRes.json()) as {
      artists: Array<{ artistId: string }>;
    };
    expect(signedFilterJson.artists.some((a) => a.artistId === artistId)).toBe(false);

    // Detail GET returns the artist with notes
    const detailRes = await m.artistDetailGet(
      makeDashReq('GET', `/api/dashboard/artists/${artistId}`),
      { params: Promise.resolve({ id: artistId }) },
    );
    expect(detailRes.status).toBe(200);
  });

  it('creates custom QR codes with auto-slugified code, tracks scans, and blocks inactive QR codes', async () => {
    const createRes = await m.qrCreatePost(
      makeDashReq('POST', '/api/dashboard/qr', {
        label: `Poarta Acces ${RUN_TAG}`,
        target: 'pass',
      }),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      qr: { id: string; code: string; target: string; active: boolean };
    };
    expect(created.ok).toBe(true);
    expect(created.qr.code).toBe(`poarta-acces-${RUN_TAG}`);
    expect(created.qr.active).toBe(true);
    cleanup.qrIds.push(created.qr.id);

    // Scan active custom QR code -> redirects to /pass preserving ?claim=
    const scan1 = await m.qrRedirectGet(
      new Request(`${BASE}/q/${created.qr.code}?claim=vip_${RUN_TAG}`),
      { params: Promise.resolve({ code: created.qr.code }) },
    );
    expect(scan1.status).toBe(302);
    expect(scan1.headers.get('location')).toBe(`/pass?claim=vip_${RUN_TAG}`);
    const scanCookie = extractCookiePair(scan1.headers.get('set-cookie'));
    cleanup.deviceHashes.push(computeDeviceHash(extractRawDeviceId(scanCookie).toLowerCase()));

    // Deactivate QR code via PATCH /api/dashboard/qr/[id]
    const patchRes = await m.qrUpdatePatch(
      makeDashReq('PATCH', `/api/dashboard/qr/${created.qr.id}`, { active: false }),
      { params: Promise.resolve({ id: created.qr.id }) },
    );
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      qr: { active: boolean; scans: number };
    };
    expect(patched.qr.active).toBe(false);
    expect(patched.qr.scans).toBe(1);

    // Scanning deactivated QR redirects safely to /vote without recording a new scan
    const scanInactive = await m.qrRedirectGet(
      new Request(`${BASE}/q/${created.qr.code}`, { headers: { cookie: scanCookie } }),
      { params: Promise.resolve({ code: created.qr.code }) },
    );
    expect(scanInactive.status).toBe(302);
    expect(scanInactive.headers.get('location')).toBe('/vote');

    const listRes = await m.qrListGet(makeDashReq('GET', '/api/dashboard/qr'));
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as {
      codes: Array<{ id: string; scans: number; active: boolean }>;
    };
    const listedQr = listJson.codes.find((c) => c.id === created.qr.id);
    expect(listedQr?.active).toBe(false);
    expect(listedQr?.scans).toBe(1);
  });

  it('deactivates ticket codes by hash without storing plaintext and blocks voter ticket redemption', async () => {
    const rawTicket = `ENCORE-W3-${RUN_TAG.toUpperCase()}`;
    const ticketHash = m.hashTicketCode(rawTicket);
    cleanup.ticketHashes.push(ticketHash);

    const importRes = await m.ticketsImportPost(
      makeDashReq('POST', '/api/dashboard/tickets/import', {
        csvText: `ticket_code\n${rawTicket}\n`,
      }),
    );
    expect(importRes.status).toBe(200);

    // Deactivate ticket code
    const deactRes = await m.ticketDeactivatePost(
      makeDashReq('POST', '/api/dashboard/tickets/deactivate', { code: rawTicket }),
    );
    expect(deactRes.status).toBe(200);
    const deactJson = (await deactRes.json()) as {
      ok: boolean;
      deactivated: boolean;
      activeTickets: number;
    };
    expect(deactJson.ok).toBe(true);
    expect(deactJson.deactivated).toBe(true);
    expect(typeof deactJson.activeTickets).toBe('number');

    // DB shows is_active = false
    const dbRow = await m.query<{ is_active: boolean }>(
      'SELECT is_active FROM ticket_codes WHERE code_hash = $1',
      [ticketHash],
    );
    expect(dbRow.rows[0]?.is_active).toBe(false);

    // Audit log never stores plaintext ticket code
    const auditRes = await m.query<{ target_id: string; details: Record<string, unknown> }>(
      `SELECT target_id, details FROM audit_log
        WHERE action = 'ticket.deactivate' AND target_id = $1`,
      [ticketHash.slice(0, 16)],
    );
    expect(auditRes.rows.length).toBe(1);
    expect(JSON.stringify(auditRes.rows[0])).not.toContain(rawTicket);

    // Voter session redemption with deactivated ticket returns 401
    const redeemRes = await m.voterSessionPost(
      new Request(`${BASE}/api/voters/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'ticket', ticketCode: rawTicket }),
      }),
    );
    expect(redeemRes.status).toBe(401);
  });
});
