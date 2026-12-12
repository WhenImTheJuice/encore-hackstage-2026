/**
 * Upload security, signed local storage, and track owner-auth integration tests
 * against a REAL PostgreSQL 16 database + local storage driver.
 *
 * Covers:
 * - Gap #3: local-put / local-get op confusion, expired/tampered HMAC, MIME mismatch,
 *   chunked byte-cap overflow (413), single-use replay protection (409), Range 206 & 416.
 * - Gap #1: malicious PNG disguised as WAV rejected with 415 + storage cleanup + failed + audit;
 *   sha256 mismatch rejected with 400 + storage cleanup.
 * - SEC-01/02/03/06: unauthenticated and voter-only callers get 401 on GET /api/tracks/[id],
 *   POST /complete, POST /contest, POST /ugc-export; valid artistToken, hs_artist_tracks cookie,
 *   and dashboard cookie succeed.
 */
import { createHash, createHmac, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import type * as DbClientMod from '@/server/db/client';
import type * as StorageMod from '@/server/storage';
import type * as LocalDriverMod from '@/server/storage/local-driver';
import type * as RateLimitMod from '@/server/security/rate-limit';
import type * as AuthMod from '@/server/security/auth';
import type * as UploadsRouteMod from '@/app/api/uploads/route';
import type * as LocalPutRouteMod from '@/app/api/storage/local-put/route';
import type * as LocalGetRouteMod from '@/app/api/storage/local-get/route';
import type * as CompleteRouteMod from '@/app/api/tracks/[id]/complete/route';
import type * as TrackDetailRouteMod from '@/app/api/tracks/[id]/route';
import type * as ContestRouteMod from '@/app/api/tracks/[id]/contest/route';
import type * as UgcExportRouteMod from '@/app/api/tracks/[id]/ugc-export/route';
import {
  ArtistTrackDetailSchema,
  TrackCompleteResponseSchema,
  UploadInitResponseSchema,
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
        WHERE table_name IN ('artists','tracks','analyses','voters','audit_log')`,
    );
    if ((res.rows[0]?.n ?? 0) < 5) return { ok: false, reason: 'schema not migrated (run npm run db:migrate)' };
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
  const msg = `[upload-security-and-storage] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

function generateTestWav(durationSec: number, seedHz = 220): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const numSamples = Math.floor(sampleRate * durationSec);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * seedHz * i) / sampleRate) * 16000);
    buf.writeInt16LE(v, 44 + i * 2);
  }
  return buf;
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function forgeExpiredStorageToken(op: 'put' | 'get', key: string, secret: string): string {
  const now = Math.floor(Date.now() / 1000);
  const body = { typ: 'storage', op, key, ct: 'audio/wav', max: 1024 * 1024, iat: now - 600, exp: now - 10 };
  const payloadPart = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(payloadPart, 'utf8').digest('base64url');
  return `${payloadPart}.${sig}`;
}

function tamperTokenSignature(token: string): string {
  const last = token.slice(-1);
  const replacement = last === 'A' ? 'B' : 'A';
  return `${token.slice(0, -1)}${replacement}`;
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

describe.skipIf(!probe.ok)('upload security, local storage & track owner auth (real PG)', () => {
  const createdArtistIds: string[] = [];
  const createdAnalysisShas: string[] = [];
  const createdStorageKeys: string[] = [];

  let query: typeof DbClientMod.query;
  let closePool: typeof DbClientMod.closePool;
  let getStorage: typeof StorageMod.getStorage;
  let createLocalStorageToken: typeof LocalDriverMod.createLocalStorageToken;
  let resetRateLimits: typeof RateLimitMod.resetRateLimits;
  let createVoterCookieHeader: typeof AuthMod.createVoterCookieHeader;
  let createDashboardCookieHeader: typeof AuthMod.createDashboardCookieHeader;
  let uploadsPost: typeof UploadsRouteMod.POST;
  let localPut: typeof LocalPutRouteMod.PUT;
  let localGet: typeof LocalGetRouteMod.GET;
  let trackCompletePost: typeof CompleteRouteMod.POST;
  let trackDetailGet: typeof TrackDetailRouteMod.GET;
  let trackContestPost: typeof ContestRouteMod.POST;
  let trackUgcExportPost: typeof UgcExportRouteMod.POST;

  beforeAll(async () => {
    const db = await import('@/server/db/client');
    query = db.query;
    closePool = db.closePool;
    getStorage = (await import('@/server/storage')).getStorage;
    createLocalStorageToken = (await import('@/server/storage/local-driver')).createLocalStorageToken;
    resetRateLimits = (await import('@/server/security/rate-limit')).resetRateLimits;
    const auth = await import('@/server/security/auth');
    createVoterCookieHeader = auth.createVoterCookieHeader;
    createDashboardCookieHeader = auth.createDashboardCookieHeader;

    uploadsPost = (await import('@/app/api/uploads/route')).POST;
    localPut = (await import('@/app/api/storage/local-put/route')).PUT;
    localGet = (await import('@/app/api/storage/local-get/route')).GET;
    trackCompletePost = (await import('@/app/api/tracks/[id]/complete/route')).POST;
    trackDetailGet = (await import('@/app/api/tracks/[id]/route')).GET;
    trackContestPost = (await import('@/app/api/tracks/[id]/contest/route')).POST;
    trackUgcExportPost = (await import('@/app/api/tracks/[id]/ugc-export/route')).POST;
  });

  beforeEach(() => {
    resetRateLimits();
  });

  afterAll(async () => {
    const storage = getStorage();
    for (const key of createdStorageKeys) {
      await storage.deleteObject(key).catch(() => undefined);
    }
    if (createdArtistIds.length > 0) {
      await query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [createdArtistIds]).catch(() => undefined);
    }
    if (createdAnalysisShas.length > 0) {
      await query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [createdAnalysisShas]).catch(() => undefined);
    }
    await closePool();
  });

  async function initUpload(fileBytes: Buffer, titleSuffix: string) {
    const req = new Request('http://127.0.0.1:3000/api/uploads', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        stageName: `Test Artist ${titleSuffix.slice(0, 8)}`,
        title: `Test Track ${titleSuffix}`,
        sourceKind: 'demo',
        bio: 'Private artist bio never sent to AI',
        rightsDeclared: true,
        fileName: `${titleSuffix}.wav`,
        mime: 'audio/wav',
        sizeBytes: fileBytes.length,
      }),
    });
    const res = await uploadsPost(req);
    expect(res.status).toBe(201);
    const setCookie = res.headers.get('set-cookie') ?? '';
    const parsed = UploadInitResponseSchema.parse(await res.json());
    createdArtistIds.push(parsed.artistId);
    createdStorageKeys.push(parsed.storageKey);
    return { init: parsed, setCookie };
  }

  it('Gap #3: local-put / local-get enforce op binding, TTL, HMAC, MIME, chunked byte cap, single-use replay, and Range 206/416', async () => {
    const env = getEnv();
    expect(env.STORAGE_DRIVER).toBe('local');
    const secret = env.LOCAL_STORAGE_SIGNING_SECRET!;

    const key = `tracks/${randomUUID()}/${randomUUID()}.wav`;
    createdStorageKeys.push(key);
    const wav = generateTestWav(6, 240);

    // 1. Op confusion: 'get' token on local-put -> 403; 'put' token on local-get -> 403
    const getTok = createLocalStorageToken('get', key, 'audio/wav', 300);
    const putTok = createLocalStorageToken('put', key, 'audio/wav', 300);

    const confusedPut = await localPut(
      new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(getTok)}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(wav),
      }),
    );
    expect(confusedPut.status).toBe(403);

    const confusedGet = await localGet(
      new Request(`http://127.0.0.1:3000/api/storage/local-get?token=${encodeURIComponent(putTok)}`),
    );
    expect(confusedGet.status).toBe(403);

    // 2. Expired TTL & tampered signature -> 403 on both routes
    const expiredPutTok = forgeExpiredStorageToken('put', key, secret);
    const expiredGetTok = forgeExpiredStorageToken('get', key, secret);

    expect(
      (
        await localPut(
          new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(expiredPutTok)}`, {
            method: 'PUT',
            headers: { 'content-type': 'audio/wav' },
            body: toArrayBuffer(wav),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await localGet(
          new Request(`http://127.0.0.1:3000/api/storage/local-get?token=${encodeURIComponent(expiredGetTok)}`),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await localPut(
          new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(tamperTokenSignature(putTok))}`, {
            method: 'PUT',
            headers: { 'content-type': 'audio/wav' },
            body: toArrayBuffer(wav),
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await localGet(
          new Request(`http://127.0.0.1:3000/api/storage/local-get?token=${encodeURIComponent(tamperTokenSignature(getTok))}`),
        )
      ).status,
    ).toBe(403);

    // 3. Wrong Content-Type -> 415; chunked stream exceeding maxBytes without Content-Length -> 413
    const wrongMimeRes = await localPut(
      new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(putTok)}`, {
        method: 'PUT',
        headers: { 'content-type': 'text/plain' },
        body: 'not wav',
      }),
    );
    expect(wrongMimeRes.status).toBe(415);

    const smallCapKey = `tracks/${randomUUID()}/${randomUUID()}.wav`;
    createdStorageKeys.push(smallCapKey);
    const smallCapTok = createLocalStorageToken('put', smallCapKey, 'audio/wav', 300, 1024);
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(600).fill(1));
        controller.enqueue(new Uint8Array(600).fill(2));
        controller.close();
      },
    });
    const chunkedRes = await localPut(
      new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(smallCapTok)}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: oversizedStream,
        // @ts-expect-error Node fetch RequestInit requires duplex for ReadableStream bodies
        duplex: 'half',
      }),
    );
    expect(chunkedRes.status).toBe(413);

    // 4. Single-use replay protection (SEC-03): first PUT succeeds (200), second PUT returns 409
    const firstPut = await localPut(
      new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(putTok)}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(wav),
      }),
    );
    expect(firstPut.status).toBe(200);

    const replayPut = await localPut(
      new Request(`http://127.0.0.1:3000/api/storage/local-put?token=${encodeURIComponent(putTok)}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(wav),
      }),
    );
    expect(replayPut.status).toBe(409);

    // 5. GET Range: bytes=0-99 -> 206 Partial Content (exact 100 bytes), bytes=99999999- -> 416
    const range206 = await localGet(
      new Request(`http://127.0.0.1:3000/api/storage/local-get?token=${encodeURIComponent(getTok)}`, {
        headers: { range: 'bytes=0-99' },
      }),
    );
    expect(range206.status).toBe(206);
    expect(range206.headers.get('content-range')).toBe(`bytes 0-99/${wav.length}`);
    const rangeBytes = Buffer.from(await range206.arrayBuffer());
    expect(rangeBytes.length).toBe(100);
    expect(rangeBytes.equals(wav.subarray(0, 100))).toBe(true);

    const range416 = await localGet(
      new Request(`http://127.0.0.1:3000/api/storage/local-get?token=${encodeURIComponent(getTok)}`, {
        headers: { range: 'bytes=99999999-' },
      }),
    );
    expect(range416.status).toBe(416);
  });

  it('Gap #1: PNG masquerading as WAV returns 415, deletes object, marks failed, and audits rejection', async () => {
    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(2048, 0x42),
    ]);
    const { init, setCookie } = await initUpload(fakePng, `png-${randomUUID().slice(0, 6)}`);
    expect(init.artistToken).toBeTruthy();
    expect(setCookie).toContain('hs_artist_tracks=');

    const putRes = await localPut(
      new Request(`http://127.0.0.1:3000${init.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(fakePng),
      }),
    );
    expect(putRes.status).toBe(200);

    const completeRes = await trackCompletePost(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/complete`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-artist-token': init.artistToken!,
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: init.trackId }) },
    );
    expect(completeRes.status).toBe(415);

    expect(await getStorage().objectExists(init.storageKey)).toBe(false);

    const trackRow = await query<{ status: string }>('SELECT status FROM tracks WHERE id = $1', [init.trackId]);
    expect(trackRow.rows[0]?.status).toBe('failed');

    const auditRow = await query<{ action: string }>(
      `SELECT action FROM audit_log WHERE target_type = 'track' AND target_id = $1 AND action = 'track.upload_rejected'`,
      [init.trackId],
    );
    expect(auditRow.rows.length).toBeGreaterThanOrEqual(1);
  });

  it('Gap #1: altered sha256 on /complete returns 400 and deletes uploaded object', async () => {
    const wav = generateTestWav(6, 311);
    const { init } = await initUpload(wav, `sha-${randomUUID().slice(0, 6)}`);

    const putRes = await localPut(
      new Request(`http://127.0.0.1:3000${init.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(wav),
      }),
    );
    expect(putRes.status).toBe(200);

    const completeRes = await trackCompletePost(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/complete`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-artist-token': init.artistToken!,
        },
        body: JSON.stringify({ sha256: '0'.repeat(64) }),
      }),
      { params: Promise.resolve({ id: init.trackId }) },
    );
    expect(completeRes.status).toBe(400);
    expect(await getStorage().objectExists(init.storageKey)).toBe(false);

    const trackRow = await query<{ status: string }>('SELECT status FROM tracks WHERE id = $1', [init.trackId]);
    expect(trackRow.rows[0]?.status).toBe('failed');
  });

  it('SEC-01/02/03/06: blocks unauthenticated & voter-only callers with 401 while allowing artistToken, artist cookie, and dashboard cookie', async () => {
    const wav = generateTestWav(6, 377 + (Date.now() % 100));
    const wavSha = sha256(wav);
    createdAnalysisShas.push(wavSha);

    const { init, setCookie } = await initUpload(wav, `auth-${randomUUID().slice(0, 6)}`);
    const artistCookiePair = setCookie.split(';')[0]!;
    expect(artistCookiePair.startsWith('hs_artist_tracks=')).toBe(true);

    const putRes = await localPut(
      new Request(`http://127.0.0.1:3000${init.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav' },
        body: toArrayBuffer(wav),
      }),
    );
    expect(putRes.status).toBe(200);

    // Complete cleanly with x-artist-token
    const completeRes = await trackCompletePost(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/complete`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-artist-token': init.artistToken!,
        },
        body: JSON.stringify({ sha256: wavSha }),
      }),
      { params: Promise.resolve({ id: init.trackId }) },
    );
    expect(completeRes.status).toBe(200);
    const completed = TrackCompleteResponseSchema.parse(await completeRes.json());
    expect(completed.status).toBe('ready');

    const ctx = { params: Promise.resolve({ id: init.trackId }) };
    const voterCookiePair = createVoterCookieHeader(randomUUID(), 'live_room').split(';')[0]!;
    const dashCookiePair = createDashboardCookieHeader('audit-ar').split(';')[0]!;

    // Unauthenticated & voter-only callers MUST receive 401 on all 4 protected routes
    for (const headers of [
      new Headers(),
      new Headers({ cookie: voterCookiePair }),
    ]) {
      const getRes = await trackDetailGet(
        new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}`, { headers }),
        ctx,
      );
      expect(getRes.status).toBe(401);

      const contestHeaders = new Headers(headers);
      contestHeaders.set('content-type', 'application/json');
      const contestRes = await trackContestPost(
        new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/contest`, {
          method: 'POST',
          headers: contestHeaders,
          body: JSON.stringify({ field: 'genre', proposedValue: 'trap', reason: 'Test contestation reason' }),
        }),
        ctx,
      );
      expect(contestRes.status).toBe(401);

      const ugcHeaders = new Headers(headers);
      ugcHeaders.set('content-type', 'application/json');
      const ugcRes = await trackUgcExportPost(
        new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/ugc-export`, {
          method: 'POST',
          headers: ugcHeaders,
          body: JSON.stringify({ caption: 'Unauth UGC attempt caption', durationS: 15 }),
        }),
        ctx,
      );
      expect(ugcRes.status).toBe(401);

      const completeHeaders = new Headers(headers);
      completeHeaders.set('content-type', 'application/json');
      const unauthComplete = await trackCompletePost(
        new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/complete`, {
          method: 'POST',
          headers: completeHeaders,
          body: JSON.stringify({}),
        }),
        ctx,
      );
      expect(unauthComplete.status).toBe(401);
    }

    // Valid x-artist-token -> 200 on GET /api/tracks/[id] and POST /contest
    const detailByToken = await trackDetailGet(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}`, {
        headers: { 'x-artist-token': init.artistToken! },
      }),
      ctx,
    );
    expect(detailByToken.status).toBe(200);
    const detailParsed = ArtistTrackDetailSchema.parse(await detailByToken.json());
    expect(detailParsed.track.id).toBe(init.trackId);

    const contestByToken = await trackContestPost(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}/contest`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-artist-token': init.artistToken!,
        },
        body: JSON.stringify({ field: 'genre', proposedValue: 'trap', reason: 'Artist owner contestation' }),
      }),
      ctx,
    );
    expect(contestByToken.status).toBe(200);

    // Valid hs_artist_tracks cookie -> 200 on GET /api/tracks/[id]
    const detailByArtistCookie = await trackDetailGet(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}`, {
        headers: { cookie: artistCookiePair },
      }),
      ctx,
    );
    expect(detailByArtistCookie.status).toBe(200);

    // Valid hs_dashboard cookie -> 200 on GET /api/tracks/[id]
    const detailByDashCookie = await trackDetailGet(
      new Request(`http://127.0.0.1:3000/api/tracks/${init.trackId}`, {
        headers: { cookie: dashCookiePair },
      }),
      ctx,
    );
    expect(detailByDashCookie.status).toBe(200);
  });
});
