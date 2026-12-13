/**
 * Integration tests for Wave 2 Backend APIs against a REAL PostgreSQL 16 database + local storage + FFmpeg:
 * - Non-destructive Artist Audio Section Editor (replacement-uploads, cut, replace_range, replace_all,
 *   preview discard, publish + optimistic concurrency 409, analyses JOIN preservation + manual_genre_override,
 *   replace_all moderation reset, zero-FFmpeg revert to edit & original, version history)
 * - listens.audio_version recorded on startListen
 * - Artist profile socialLinks GET/PATCH + public artist followerCount/socialLinks/isFollowing
 * - GET /api/artist/analytics real SQL aggregations
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import {
  CreateAudioEditResponseSchema,
  PublishAudioEditResponseSchema,
  ReplacementUploadInitResponseSchema,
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
        WHERE table_name IN ('tracks','analyses','track_audio_edits','artist_follows','listens','votes','playlists','playlist_items')`,
    );
    if ((res.rows[0]?.n ?? 0) < 8) {
      return { ok: false, reason: 'schema missing Wave 1/2 migration 0004_encore_v2.sql (run npm run db:migrate)' };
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
  const msg = `[audio-edits] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

function generateTestWav(durationSec: number, freqHz = 261.63): Buffer {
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
    const sample = Math.round(Math.sin((2 * Math.PI * freqHz * i) / sampleRate) * 14000);
    buf.writeInt16LE(sample, 44 + i * 2);
  }
  return buf;
}

function sha256Hex(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

type Modules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  getStorage: typeof import('@/server/storage').getStorage;
  artistCookie: typeof import('@/server/encore/common').artistCookie;
  createVoterCookieHeader: typeof import('@/server/security/auth').createVoterCookieHeader;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  startListen: typeof import('@/server/voting/service').startListen;
  localPut: typeof import('@/app/api/storage/local-put/route').PUT;
  replacementUploadsPost: typeof import('@/app/api/artist/tracks/[id]/replacement-uploads/route').POST;
  audioEditsGet: typeof import('@/app/api/artist/tracks/[id]/audio-edits/route').GET;
  audioEditsPost: typeof import('@/app/api/artist/tracks/[id]/audio-edits/route').POST;
  audioEditDelete: typeof import('@/app/api/artist/tracks/[id]/audio-edits/[editId]/route').DELETE;
  audioEditPublishPost: typeof import('@/app/api/artist/tracks/[id]/audio-edits/[editId]/publish/route').POST;
  audioEditRevertPost: typeof import('@/app/api/artist/tracks/[id]/audio-edits/revert/route').POST;
  artistProfileGet: typeof import('@/app/api/artist/profile/route').GET;
  artistProfilePatch: typeof import('@/app/api/artist/profile/route').PATCH;
  publicArtistGet: typeof import('@/app/api/artists/[id]/route').GET;
  artistAnalyticsGet: typeof import('@/app/api/artist/analytics/route').GET;
};

let m: Modules;
const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');

const cleanup = {
  artistIds: [] as string[],
  voterIds: [] as string[],
  shas: [] as string[],
  storageKeys: [] as string[],
};

function extractCookiePair(setCookie: string): string {
  return setCookie.split(';')[0]!;
}

function jsonReq(
  method: string,
  path: string,
  opts: { body?: unknown; cookie?: string } = {},
): Request {
  const headers: Record<string, string> = { 'x-forwarded-for': '198.51.100.42' };
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe.skipIf(!probe.ok)('Wave 2 backend APIs: audio edits, analytics, social links, listen version', () => {
  let artistId = '';
  let otherArtistId = '';
  let artistCookiePair = '';
  let otherArtistCookiePair = '';
  let trackId = '';
  let originalStorageKey = '';
  let originalSha = '';

  beforeAll(async () => {
    process.env.AI_PROVIDER = 'mock';
    m = {
      query: (await import('@/server/db/client')).query,
      closePool: (await import('@/server/db/client')).closePool,
      getStorage: (await import('@/server/storage')).getStorage,
      artistCookie: (await import('@/server/encore/common')).artistCookie,
      createVoterCookieHeader: (await import('@/server/security/auth')).createVoterCookieHeader,
      resetRateLimits: (await import('@/server/security/rate-limit')).resetRateLimits,
      startListen: (await import('@/server/voting/service')).startListen,
      localPut: (await import('@/app/api/storage/local-put/route')).PUT,
      replacementUploadsPost: (await import('@/app/api/artist/tracks/[id]/replacement-uploads/route')).POST,
      audioEditsGet: (await import('@/app/api/artist/tracks/[id]/audio-edits/route')).GET,
      audioEditsPost: (await import('@/app/api/artist/tracks/[id]/audio-edits/route')).POST,
      audioEditDelete: (await import('@/app/api/artist/tracks/[id]/audio-edits/[editId]/route')).DELETE,
      audioEditPublishPost: (await import('@/app/api/artist/tracks/[id]/audio-edits/[editId]/publish/route')).POST,
      audioEditRevertPost: (await import('@/app/api/artist/tracks/[id]/audio-edits/revert/route')).POST,
      artistProfileGet: (await import('@/app/api/artist/profile/route')).GET,
      artistProfilePatch: (await import('@/app/api/artist/profile/route')).PATCH,
      publicArtistGet: (await import('@/app/api/artists/[id]/route')).GET,
      artistAnalyticsGet: (await import('@/app/api/artist/analytics/route')).GET,
    };

    const a1 = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, 'Bio QA', false) RETURNING id`,
      [`QA Audio Artist ${RUN_TAG}`],
    );
    artistId = a1.rows[0]!.id;
    cleanup.artistIds.push(artistId);

    const a2 = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, 'Other Bio', false) RETURNING id`,
      [`QA Other Artist ${RUN_TAG}`],
    );
    otherArtistId = a2.rows[0]!.id;
    cleanup.artistIds.push(otherArtistId);

    const dummyReq = new Request(BASE);
    artistCookiePair = extractCookiePair(m.artistCookie(artistId, dummyReq));
    otherArtistCookiePair = extractCookiePair(m.artistCookie(otherArtistId, dummyReq));

    // Create a real 24s WAV track stored in local storage + matching analysis row with manual_genre_override.
    const wavBuf = generateTestWav(24, 261.63);
    originalSha = sha256Hex(wavBuf);
    cleanup.shas.push(originalSha);
    trackId = randomUUID();
    originalStorageKey = `tracks/${trackId}/${randomUUID()}.wav`;
    cleanup.storageKeys.push(originalStorageKey);
    await m.getStorage().putObjectBuffer(originalStorageKey, wavBuf, 'audio/wav');

    await m.query(
      `INSERT INTO analyses (
         sha256, provider, model, genre, secondary_genre, manual_genre_override, moods,
         language, vocal, confidence, distinctive, strengths, gaps, mentorship_notes,
         content_flags, transcript_excerpt, candidate_hooks, ugc_captions
       )
       VALUES (
         $1, 'mock', 'mock-test-v1', 'pop', NULL, 'house', '["energic","festiv"]'::jsonb,
         'ro', 'female', 'high', 'Refren clar pentru testarea editorului audio live.',
         '["Groove bun","Mix curat"]'::jsonb, '["Intro lung"]'::jsonb,
         '["Scurtează intro-ul cu 2 secunde","Păstrează vocea în față","Testează refrenul live"]'::jsonb,
         '[]'::jsonb, NULL,
         '[{"start_s":2,"end_s":17,"reason":"Hook principal clar.","life_moment_caption":"După miezul nopții la festival."}]'::jsonb,
         '["Caption unu","Caption doi","Caption trei"]'::jsonb
       )
       ON CONFLICT (sha256) DO UPDATE SET manual_genre_override = 'house'`,
      [originalSha],
    );

    await m.query(
      `INSERT INTO tracks (
         id, artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
         duration_s, hook_start_s, hook_end_s, trim_start_s, trim_end_s,
         artist_tags, status, moderation, rights_declared, is_seed
       )
       VALUES (
         $1, $2, 'demo', $3, $4, $5, 'audio/wav', $6,
         24, 6, 21, 1, 23,
         '["synth","festival"]'::jsonb, 'ready', 'approved', true, false
       )`,
      [trackId, artistId, `QA Editable Track ${RUN_TAG}`, originalStorageKey, originalSha, wavBuf.length],
    );
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    try {
      // Collect any generated edit keys and shas before removing rows.
      if (trackId) {
        const edits = await m.query<{ result_key: string | null; replacement_key: string | null; result_sha256: string | null }>(
          'SELECT result_key, replacement_key, result_sha256 FROM track_audio_edits WHERE track_id = $1',
          [trackId],
        );
        for (const r of edits.rows) {
          if (r.result_key) cleanup.storageKeys.push(r.result_key);
          if (r.replacement_key) cleanup.storageKeys.push(r.replacement_key);
          if (r.result_sha256) cleanup.shas.push(r.result_sha256);
        }
      }
      if (cleanup.voterIds.length) {
        await m.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [cleanup.voterIds]);
      }
      if (cleanup.artistIds.length) {
        await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [cleanup.artistIds]);
      }
      if (cleanup.shas.length) {
        await m.query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [[...new Set(cleanup.shas)]]);
      }
      const storage = m.getStorage();
      for (const key of new Set(cleanup.storageKeys)) {
        await storage.deleteObject(key).catch(() => undefined);
      }
    } finally {
      await m.closePool();
    }
  });

  it('enforces ownsTrack authentication on audio-edit routes', async () => {
    const unauth = await m.audioEditsGet(
      jsonReq('GET', `/api/artist/tracks/${trackId}/audio-edits`),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(unauth.status).toBe(401);

    const wrongOwner = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: otherArtistCookiePair,
        body: { op: 'cut', startS: 2, endS: 5 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(wrongOwner.status).toBe(401);
  });

  it('validates bounds and rejects cuts leaving < 15s on a >= 15s track', async () => {
    const badRange = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'cut', startS: 2, endS: 15 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(badRange.status).toBe(400);

    const tooShort = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'cut', startS: 2, endS: 2.1 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(tooShort.status).toBe(400);

    // Reject non-audio bytes disguised as WAV via verifyAudioBuffer (415)
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3, 4]);
    const initFakeRes = await m.replacementUploadsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/replacement-uploads`, {
        cookie: artistCookiePair,
        body: { fileName: 'fake.wav', mime: 'audio/wav', sizeBytes: fakePng.length, purpose: 'range' },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(initFakeRes.status).toBe(201);
    const initFake = ReplacementUploadInitResponseSchema.parse(await initFakeRes.json());
    if (initFake.storageKey) cleanup.storageKeys.push(initFake.storageKey);

    const putFakeRes = await m.localPut(
      new Request(`${BASE}${initFake.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav', 'x-forwarded-for': '198.51.100.42' },
        body: toArrayBuffer(fakePng),
      }),
    );
    expect(putFakeRes.status).toBe(200);

    const badAudioRes = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'replace_range', startS: 2, endS: 5, uploadId: initFake.uploadId },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(badAudioRes.status).toBe(415);
  });

  it('renders cut preview, discards preview, publishes cut with analysis clone, handles 409 conflict, replace_range, replace_all moderation, and instant revert', async () => {
    // 1. Render a preview and discard it.
    const prev1Res = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'cut', startS: 1, endS: 3 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(prev1Res.status).toBe(201);
    const prev1 = CreateAudioEditResponseSchema.parse(await prev1Res.json());
    expect(prev1.durationS).toBeGreaterThan(20);
    expect(prev1.durationS).toBeLessThan(23);
    expect(prev1.joinAtS).toBe(1);

    const discardRes = await m.audioEditDelete(
      jsonReq('DELETE', `/api/artist/tracks/${trackId}/audio-edits/${prev1.editId}`, {
        cookie: artistCookiePair,
      }),
      { params: Promise.resolve({ id: trackId, editId: prev1.editId }) },
    );
    expect(discardRes.status).toBe(200);

    // 2. Render cut [2, 6] preview and publish it.
    const cutRes = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'cut', startS: 2, endS: 6 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(cutRes.status).toBe(201);
    const cutPreview = CreateAudioEditResponseSchema.parse(await cutRes.json());

    const pubCutRes = await m.audioEditPublishPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/${cutPreview.editId}/publish`, {
        cookie: artistCookiePair,
        body: {},
      }),
      { params: Promise.resolve({ id: trackId, editId: cutPreview.editId }) },
    );
    expect(pubCutRes.status).toBe(200);
    const pubCut = PublishAudioEditResponseSchema.parse(await pubCutRes.json());
    expect(pubCut.audioVersion).toBe(1);
    expect(pubCut.moderation).toBe('approved');
    expect(pubCut.hookEndS - pubCut.hookStartS).toBeCloseTo(15, 1);

    // Verify tracks snapshot + analyses JOIN integrity (provider='edit-copy', cost=0, manual_genre_override kept).
    const trackRow1 = await m.query<{
      sha256: string;
      mime: string;
      audio_version: number;
      original_storage_key: string;
      original_sha256: string;
      provider: string;
      manual_genre_override: string | null;
      tokens_in: number;
      estimated_cost_usd: number;
    }>(
      `SELECT t.sha256, t.mime, t.audio_version, t.original_storage_key, t.original_sha256,
              a.provider, a.manual_genre_override, a.tokens_in, a.estimated_cost_usd
         FROM tracks t
         JOIN analyses a ON a.sha256 = t.sha256
        WHERE t.id = $1`,
      [trackId],
    );
    expect(trackRow1.rows).toHaveLength(1);
    expect(trackRow1.rows[0]!.mime).toBe('audio/mpeg');
    expect(trackRow1.rows[0]!.audio_version).toBe(1);
    expect(trackRow1.rows[0]!.original_storage_key).toBe(originalStorageKey);
    expect(trackRow1.rows[0]!.original_sha256).toBe(originalSha);
    expect(trackRow1.rows[0]!.provider).toBe('edit-copy');
    expect(trackRow1.rows[0]!.manual_genre_override).toBe('house');
    expect(trackRow1.rows[0]!.tokens_in).toBe(0);
    expect(trackRow1.rows[0]!.estimated_cost_usd).toBe(0);

    // 3. Verify listens.audio_version captures current tracks.audio_version (= 1).
    const voterRes = await m.query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
      [sha256Hex(randomBytes(16))],
    );
    const voter1Id = voterRes.rows[0]!.id;
    cleanup.voterIds.push(voter1Id);
    await m.startListen(voter1Id, trackId, 'live_room');
    const listenVer = await m.query<{ audio_version: number }>(
      'SELECT audio_version FROM listens WHERE voter_id = $1 AND track_id = $2',
      [voter1Id, trackId],
    );
    expect(listenVer.rows[0]!.audio_version).toBe(1);

    // 4. Optimistic concurrency conflict (409) when base_version != tracks.audio_version.
    const stalePreviewRes = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'cut', startS: 1, endS: 2 },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(stalePreviewRes.status).toBe(201);
    const stalePreview = CreateAudioEditResponseSchema.parse(await stalePreviewRes.json());

    // Simulate concurrent version change before publishing stalePreview.
    await m.query('UPDATE tracks SET audio_version = audio_version + 1 WHERE id = $1', [trackId]);
    const conflictRes = await m.audioEditPublishPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/${stalePreview.editId}/publish`, {
        cookie: artistCookiePair,
        body: {},
      }),
      { params: Promise.resolve({ id: trackId, editId: stalePreview.editId }) },
    );
    expect(conflictRes.status).toBe(409);
    // Restore version to 1 and discard stale preview.
    await m.query('UPDATE tracks SET audio_version = 1 WHERE id = $1', [trackId]);
    await m.audioEditDelete(
      jsonReq('DELETE', `/api/artist/tracks/${trackId}/audio-edits/${stalePreview.editId}`, {
        cookie: artistCookiePair,
      }),
      { params: Promise.resolve({ id: trackId, editId: stalePreview.editId }) },
    );

    // 5. Replacement upload + replace_range publish (re-analysis + manual_genre_override preserved).
    const repClipBuf = generateTestWav(4, 392.0);
    const initRangeRes = await m.replacementUploadsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/replacement-uploads`, {
        cookie: artistCookiePair,
        body: {
          fileName: 'fix-chorus.wav',
          mime: 'audio/wav',
          sizeBytes: repClipBuf.length,
          purpose: 'range',
        },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(initRangeRes.status).toBe(201);
    const initRange = ReplacementUploadInitResponseSchema.parse(await initRangeRes.json());
    if (initRange.storageKey) cleanup.storageKeys.push(initRange.storageKey);

    const putRangeRes = await m.localPut(
      new Request(`${BASE}${initRange.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav', 'x-forwarded-for': '198.51.100.42' },
        body: toArrayBuffer(repClipBuf),
      }),
    );
    expect(putRangeRes.status).toBe(200);

    const replaceRangeRes = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'replace_range', startS: 4, endS: 7, uploadId: initRange.uploadId },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(replaceRangeRes.status).toBe(201);
    const replaceRangePreview = CreateAudioEditResponseSchema.parse(await replaceRangeRes.json());

    const pubRangeRes = await m.audioEditPublishPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/${replaceRangePreview.editId}/publish`, {
        cookie: artistCookiePair,
        body: {},
      }),
      { params: Promise.resolve({ id: trackId, editId: replaceRangePreview.editId }) },
    );
    expect(pubRangeRes.status).toBe(200);
    const pubRange = PublishAudioEditResponseSchema.parse(await pubRangeRes.json());
    expect(pubRange.audioVersion).toBe(2);

    const rangeAnalysis = await m.query<{ manual_genre_override: string | null }>(
      `SELECT a.manual_genre_override FROM tracks t JOIN analyses a ON a.sha256 = t.sha256 WHERE t.id = $1`,
      [trackId],
    );
    expect(rangeAnalysis.rows[0]?.manual_genre_override).toBe('house');

    // 6. replace_all sets moderation='pending' and audio_replaced_at.
    const masterBuf = generateTestWav(18, 440.0);
    const initMasterRes = await m.replacementUploadsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/replacement-uploads`, {
        cookie: artistCookiePair,
        body: {
          fileName: 'new-master.wav',
          mime: 'audio/wav',
          sizeBytes: masterBuf.length,
          purpose: 'master',
        },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(initMasterRes.status).toBe(201);
    const initMaster = ReplacementUploadInitResponseSchema.parse(await initMasterRes.json());
    if (initMaster.storageKey) cleanup.storageKeys.push(initMaster.storageKey);

    const putMasterRes = await m.localPut(
      new Request(`${BASE}${initMaster.uploadUrl}`, {
        method: 'PUT',
        headers: { 'content-type': 'audio/wav', 'x-forwarded-for': '198.51.100.42' },
        body: toArrayBuffer(masterBuf),
      }),
    );
    expect(putMasterRes.status).toBe(200);

    const replaceAllRes = await m.audioEditsPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits`, {
        cookie: artistCookiePair,
        body: { op: 'replace_all', replacementKey: initMaster.storageKey },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(replaceAllRes.status).toBe(201);
    const replaceAllPreview = CreateAudioEditResponseSchema.parse(await replaceAllRes.json());
    expect(replaceAllPreview.trimStartS).toBeNull();
    expect(replaceAllPreview.trimEndS).toBeNull();

    const pubAllRes = await m.audioEditPublishPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/${replaceAllPreview.editId}/publish`, {
        cookie: artistCookiePair,
        body: {},
      }),
      { params: Promise.resolve({ id: trackId, editId: replaceAllPreview.editId }) },
    );
    expect(pubAllRes.status).toBe(200);
    const pubAll = PublishAudioEditResponseSchema.parse(await pubAllRes.json());
    expect(pubAll.audioVersion).toBe(3);
    expect(pubAll.moderation).toBe('pending');

    const replacedMeta = await m.query<{ audio_replaced_at: Date | null }>(
      'SELECT audio_replaced_at FROM tracks WHERE id = $1',
      [trackId],
    );
    expect(replacedMeta.rows[0]?.audio_replaced_at).not.toBeNull();

    // 7. Instant revert to a prior edit, then revert back to original (toEditId: null).
    const revertToCutRes = await m.audioEditRevertPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/revert`, {
        cookie: artistCookiePair,
        body: { toEditId: cutPreview.editId },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(revertToCutRes.status).toBe(200);
    const revCut = PublishAudioEditResponseSchema.parse(await revertToCutRes.json());
    expect(revCut.audioVersion).toBe(4);

    const revertOrigRes = await m.audioEditRevertPost(
      jsonReq('POST', `/api/artist/tracks/${trackId}/audio-edits/revert`, {
        cookie: artistCookiePair,
        body: { toEditId: null },
      }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(revertOrigRes.status).toBe(200);
    const revOrig = PublishAudioEditResponseSchema.parse(await revertOrigRes.json());
    expect(revOrig.audioVersion).toBe(5);
    expect(revOrig.durationS).toBe(24);

    const restoredTrack = await m.query<{ storage_key: string; sha256: string }>(
      'SELECT t.storage_key, t.sha256 FROM tracks t JOIN analyses a ON a.sha256 = t.sha256 WHERE t.id = $1',
      [trackId],
    );
    expect(restoredTrack.rows[0]?.storage_key).toBe(originalStorageKey);
    expect(restoredTrack.rows[0]?.sha256).toBe(originalSha);

    // 8. List version history.
    const histRes = await m.audioEditsGet(
      jsonReq('GET', `/api/artist/tracks/${trackId}/audio-edits`, { cookie: artistCookiePair }),
      { params: Promise.resolve({ id: trackId }) },
    );
    expect(histRes.status).toBe(200);
    const hist = (await histRes.json()) as {
      original: { durationS: number; createdAt: string };
      currentVersion: number;
      items: Array<{ editId: string; status: string; op: string }>;
    };
    expect(hist.original.durationS).toBe(24);
    expect(hist.currentVersion).toBe(5);
    expect(hist.items.some((i) => i.status === 'live' && i.op === 'revert')).toBe(true);
    expect(hist.items.some((i) => i.editId === cutPreview.editId && i.status === 'superseded')).toBe(true);
  }, 60_000);

  it('supports artist socialLinks, public artist followerCount/isFollowing, and GET /api/artist/analytics', async () => {
    // Reject non-https social URL
    const badPatch = await m.artistProfilePatch(
      jsonReq('PATCH', '/api/artist/profile', {
        cookie: artistCookiePair,
        body: { socialLinks: { instagram: 'http://insecure.example.com/artist' } },
      }),
    );
    expect(badPatch.status).toBe(400);

    // Save valid socialLinks
    const goodPatch = await m.artistProfilePatch(
      jsonReq('PATCH', '/api/artist/profile', {
        cookie: artistCookiePair,
        body: {
          socialLinks: {
            instagram: 'https://instagram.com/qa-encore-artist',
            website: 'https://encore-demo.example.com',
          },
        },
      }),
    );
    expect(goodPatch.status).toBe(200);
    const patchData = (await goodPatch.json()) as { artist: { socialLinks: Record<string, string> } };
    expect(patchData.artist.socialLinks).toEqual({
      instagram: 'https://instagram.com/qa-encore-artist',
      website: 'https://encore-demo.example.com',
    });

    // Seed follower, ticket listen, vote, favorites save, and custom playlist add for analytics.
    const ticketVoterRes = await m.query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket') RETURNING id`,
      [sha256Hex(randomBytes(16))],
    );
    const ticketVoterId = ticketVoterRes.rows[0]!.id;
    cleanup.voterIds.push(ticketVoterId);

    await m.query('INSERT INTO artist_follows (voter_id, artist_id) VALUES ($1, $2)', [ticketVoterId, artistId]);
    await m.query(
      `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
       VALUES ($1, $2, 'ticket', now() - interval '20 seconds', now(), 15, true)`,
      [ticketVoterId, trackId],
    );
    await m.query(
      `INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'ticket')`,
      [ticketVoterId, trackId],
    );
    const favPl = await m.query<{ id: string }>(
      `INSERT INTO playlists (voter_id, name, is_favorites) VALUES ($1, 'Favorite', true) RETURNING id`,
      [ticketVoterId],
    );
    const customPl = await m.query<{ id: string }>(
      `INSERT INTO playlists (voter_id, name, is_favorites) VALUES ($1, 'Warmup', false) RETURNING id`,
      [ticketVoterId],
    );
    await m.query('INSERT INTO playlist_items (playlist_id, track_id) VALUES ($1, $2)', [favPl.rows[0]!.id, trackId]);
    await m.query('INSERT INTO playlist_items (playlist_id, track_id) VALUES ($1, $2)', [customPl.rows[0]!.id, trackId]);

    // Check GET /api/artists/[id] includes followerCount, socialLinks, isFollowing
    const voterCookiePair = extractCookiePair(
      m.createVoterCookieHeader(ticketVoterId, 'ticket', new Request(BASE)),
    );
    const pubRes = await m.publicArtistGet(
      jsonReq('GET', `/api/artists/${artistId}`, { cookie: voterCookiePair }),
      { params: Promise.resolve({ id: artistId }) },
    );
    expect(pubRes.status).toBe(200);
    const pubJson = (await pubRes.json()) as {
      artist: { followerCount: number; socialLinks: Record<string, string> };
      isFollowing: boolean;
    };
    expect(pubJson.artist.followerCount).toBe(1);
    expect(pubJson.artist.socialLinks.instagram).toBe('https://instagram.com/qa-encore-artist');
    expect(pubJson.isFollowing).toBe(true);

    // Check GET /api/artist/analytics
    const analyticsUnauth = await m.artistAnalyticsGet(jsonReq('GET', '/api/artist/analytics'));
    expect(analyticsUnauth.status).toBe(401);

    const analyticsRes = await m.artistAnalyticsGet(
      jsonReq('GET', '/api/artist/analytics', { cookie: artistCookiePair }),
    );
    expect(analyticsRes.status).toBe(200);
    const analytics = (await analyticsRes.json()) as {
      kpis: {
        totalListens: number;
        favoritesSaves: number;
        playlistAdds: number;
        completionRatePct: number;
        stageWins: number;
        stageAppearances: number;
        followers: number;
      };
      tracks: Array<{ trackId: string; listens: number; votes: number; favoritesSaves: number; playlistAdds: number }>;
      retentionAll: { points: Array<{ second: number }>; completionPct: number; recommendedActionTrackId: string | null };
      retentionByTrack: Record<string, { points: Array<{ second: number }> }>;
      audience: {
        liveRoomCount: number;
        ticketCount: number;
        repeatListenersCount: number;
        repeatRatePct: number;
        topMoods: Array<{ mood: string; count: number; approvalPct: number }>;
        topTags: Array<{ tag: string; count: number }>;
      };
    };

    expect(analytics.kpis.totalListens).toBeGreaterThanOrEqual(1);
    expect(analytics.kpis.favoritesSaves).toBe(1);
    expect(analytics.kpis.playlistAdds).toBe(1);
    expect(analytics.kpis.followers).toBe(1);
    expect(analytics.tracks).toHaveLength(1);
    expect(analytics.tracks[0]!.trackId).toBe(trackId);
    expect(analytics.tracks[0]!.votes).toBe(1);
    expect(analytics.retentionAll.points).toHaveLength(16);
    expect(analytics.retentionByTrack[trackId]?.points).toHaveLength(16);
    expect(analytics.audience.ticketCount).toBe(1);
    expect(analytics.audience.repeatListenersCount).toBe(1);
    expect(analytics.audience.topMoods.length).toBeGreaterThan(0);
    expect(analytics.audience.topTags.map((t) => t.tag)).toContain('synth');
  });
});
