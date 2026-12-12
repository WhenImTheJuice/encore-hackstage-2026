/**
 * Live end-to-end smoke test against running servers (Core Upload/AI/UGC + Break Takeover + Atomic Teardown).
 *
 *   APP_BASE_URL     (default http://127.0.0.1:3000)  Next.js app
 *   UGC_WORKER_URL   (default http://127.0.0.1:4100)  FFmpeg UGC worker
 *   SMOKE_AUDIO      (optional) path to a WAV, default seed/generated-audio/01-nocturna-rnb-ro.wav
 *   SMOKE_KEEP_DATA  (optional) set '1' to skip post-run DB/storage teardown
 *   FFPROBE_BIN      (optional) ffprobe binary
 *
 * Usage: npm run smoke   (or: npx tsx tests/smoke/e2e-smoke.ts)
 * Exit code 0 only when every step passes.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import {
  ActiveBreakPollResponseSchema,
  ArtistTrackDetailSchema,
  BreakPollViewSchema,
  CastBreakVoteResponseSchema,
  CloseBreakPollResponseSchema,
  DemoTicketResponseSchema,
  SuggestBreakPollResponseSchema,
  TrackCompleteResponseSchema,
  UgcExportResponseSchema,
  UploadInitResponseSchema,
} from '../../shared/contracts';

const execFileAsync = promisify(execFile);

function loadEnvFiles(): void {
  if (typeof process.loadEnvFile !== 'function') return;
  for (const name of ['.env.local', '.env']) {
    const file = path.resolve(process.cwd(), name);
    if (existsSync(file)) {
      process.loadEnvFile(file);
    }
  }
}

loadEnvFiles();

const APP = (process.env.APP_BASE_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const WORKER = (process.env.UGC_WORKER_URL ?? 'http://127.0.0.1:4100').replace(/\/$/, '');
const AUDIO = path.resolve(process.cwd(), process.env.SMOKE_AUDIO ?? 'seed/generated-audio/01-nocturna-rnb-ro.wav');
const STEP_TIMEOUT_MS = 120_000;

type Result = { step: string; ok: boolean; ms: number; detail: string };
const results: Result[] = [];

class SmokeError extends Error {}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new SmokeError(message);
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  try {
    const value = await fn();
    const detail = typeof value === 'string' ? value : '';
    results.push({ step: name, ok: true, ms: Date.now() - t0, detail });
    console.log(`  PASS  ${name} (${Date.now() - t0} ms)${detail ? ` - ${detail}` : ''}`);
    return value;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    results.push({ step: name, ok: false, ms: Date.now() - t0, detail });
    console.error(`  FAIL  ${name} (${Date.now() - t0} ms) - ${detail}`);
    throw err;
  }
}

async function http(url: string, init: RequestInit = {}): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(STEP_TIMEOUT_MS) });
}

async function readJson(res: Response, label: string): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new SmokeError(`${label}: non-JSON response (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
}

function abs(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `${APP}${url.startsWith('/') ? '' : '/'}${url}`;
}

function extractCookiePair(res: Response, cookieName: string): string {
  const getSetCookie = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const list = typeof getSetCookie === 'function' ? getSetCookie.call(res.headers) : [res.headers.get('set-cookie') ?? ''];
  for (const raw of list) {
    const pair = raw.split(';')[0]?.trim() ?? '';
    if (pair.startsWith(`${cookieName}=`)) return pair;
  }
  return '';
}

function resolveFfprobe(): string {
  const candidates = [process.env.FFPROBE_BIN, '/opt/homebrew/opt/ffmpeg-full/bin/ffprobe', '/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'];
  for (const c of candidates) if (c && existsSync(c)) return c;
  return 'ffprobe';
}

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
}

interface SmokeArtifacts {
  trackId?: string;
  artistId?: string;
  trackStorageKey?: string;
  ugcExportId?: string;
  pollId?: string;
  createdVoterIds: string[];
}

async function teardownSmokeArtifacts(artifacts: SmokeArtifacts): Promise<void> {
  if (process.env.SMOKE_KEEP_DATA === '1') {
    console.log('  INFO  SMOKE_KEEP_DATA=1 -> skipping teardown');
    return;
  }

  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.warn('  WARN  DATABASE_URL unavailable; skipping smoke DB teardown');
    return;
  }

  const client = new pg.Client({ connectionString: databaseUrl, connectionTimeoutMillis: 5_000 });
  const storageKeysToDelete: string[] = [];
  if (artifacts.trackStorageKey) storageKeysToDelete.push(artifacts.trackStorageKey);

  try {
    await client.connect();

    if (artifacts.trackId) {
      const ugcKeys = await client.query<{ storage_key: string }>(
        'SELECT storage_key FROM ugc_exports WHERE track_id = $1',
        [artifacts.trackId],
      );
      for (const row of ugcKeys.rows) {
        if (row.storage_key) storageKeysToDelete.push(row.storage_key);
      }
    }

    if (artifacts.pollId) {
      await client.query('DELETE FROM break_polls WHERE id = $1', [artifacts.pollId]);
    }
    if (artifacts.createdVoterIds.length > 0) {
      await client.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [artifacts.createdVoterIds]);
    }
    if (artifacts.trackId) {
      await client.query('DELETE FROM tracks WHERE id = $1', [artifacts.trackId]);
    }
    if (artifacts.artistId) {
      await client.query('DELETE FROM artists WHERE id = $1', [artifacts.artistId]);
    }

    // Delete local storage files if using local driver
    const storageDriver = (process.env.STORAGE_DRIVER ?? 'local').trim().toLowerCase();
    if (storageDriver === 'local') {
      const storageRoot = path.resolve(process.cwd(), process.env.LOCAL_STORAGE_DIR?.trim() || '.local-storage');
      for (const key of storageKeysToDelete) {
        const full = path.resolve(storageRoot, key);
        if (full.startsWith(storageRoot + path.sep)) {
          await unlink(full).catch(() => undefined);
        }
      }
    }

    console.log(
      `  CLEANUP removed smoke artifacts (poll=${artifacts.pollId ?? 'none'}, track=${artifacts.trackId ?? 'none'}, voters=${artifacts.createdVoterIds.length}, files=${storageKeysToDelete.length})`,
    );
  } catch (err) {
    console.warn(`  WARN  smoke teardown error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await client.end().catch(() => undefined);
  }
}

async function main(): Promise<void> {
  console.log(`HACKSTAGE smoke -> app ${APP}, worker ${WORKER}`);
  assert(existsSync(AUDIO), `audio fixture missing: ${AUDIO}`);
  const audio = readFileSync(AUDIO);
  const sha256 = createHash('sha256').update(audio).digest('hex');

  const artifacts: SmokeArtifacts = { createdVoterIds: [] };

  try {
    // 1. App health
    await step('GET /api/health (app)', async () => {
      const res = await http(`${APP}/api/health`);
      const body = (await readJson(res, 'health')) as { status?: string; checks?: Record<string, { ok?: boolean }> };
      assert(res.status === 200, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      assert(body.status === 'ok', `status=${body.status}`);
      return Object.entries(body.checks ?? {})
        .map(([k, v]) => `${k}:${v.ok ? 'ok' : 'FAIL'}`)
        .join(' ');
    });

    // 2. Worker health
    await step('GET /health (UGC worker)', async () => {
      const res = await http(`${WORKER}/health`);
      assert(res.ok, `HTTP ${res.status}`);
      return (await res.text()).slice(0, 120);
    });

    // 3. Upload init
    const init = await step('POST /api/uploads', async () => {
      const res = await http(`${APP}/api/uploads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          stageName: 'Smoke Test Artist',
          title: `Smoke ${new Date().toISOString().slice(0, 19)}`,
          sourceKind: 'demo',
          bio: 'Bio de test (nu se trimite la AI).',
          rightsDeclared: true,
          fileName: path.basename(AUDIO),
          mime: 'audio/wav',
          sizeBytes: audio.length,
          sha256,
        }),
      });
      const body = await readJson(res, 'uploads');
      assert(res.status === 201, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const parsed = UploadInitResponseSchema.parse(body);
      assert(parsed.artistToken, 'artistToken missing from POST /api/uploads response');
      artifacts.trackId = parsed.trackId;
      artifacts.artistId = parsed.artistId;
      artifacts.trackStorageKey = parsed.storageKey;
      return parsed;
    });

    const artistAuthHeaders = { 'x-artist-token': init.artistToken! };

    // 4. Signed PUT
    await step('PUT signed upload URL', async () => {
      const headers = new Headers(init.headers);
      if (!headers.has('content-type')) headers.set('content-type', 'audio/wav');
      const res = await http(abs(init.uploadUrl), { method: 'PUT', headers, body: audio });
      assert(res.status >= 200 && res.status < 300, `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      return `${audio.length} bytes`;
    });

    // 5. Complete + AI analysis
    await step(`POST /api/tracks/${init.trackId}/complete`, async () => {
      const res = await http(`${APP}/api/tracks/${init.trackId}/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...artistAuthHeaders },
        body: JSON.stringify({ sha256 }),
      });
      const body = await readJson(res, 'complete');
      assert(res.status === 200, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const parsed = TrackCompleteResponseSchema.parse(body);
      assert(parsed.sha256 === sha256, 'sha256 mismatch');
      assert(parsed.status === 'ready', `status=${parsed.status}`);
      return `status=${parsed.status} cached=${parsed.analysisCached} duration=${parsed.durationS}s`;
    });

    // 6. Auth guard 401 check
    await step('auth guard: unauthenticated GET /tracks & POST /ugc-export return 401', async () => {
      const unauthDetail = await http(`${APP}/api/tracks/${init.trackId}`);
      assert(unauthDetail.status === 401, `expected 401 on unauth GET /tracks, got ${unauthDetail.status}`);

      const unauthUgc = await http(`${APP}/api/tracks/${init.trackId}/ugc-export`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ caption: 'Unauth smoke check caption', durationS: 15 }),
      });
      assert(unauthUgc.status === 401, `expected 401 on unauth POST /ugc-export, got ${unauthUgc.status}`);
      return '401/401 enforced';
    });

    // 7. Track detail
    const detail = await step(`GET /api/tracks/${init.trackId}`, async () => {
      const res = await http(`${APP}/api/tracks/${init.trackId}`, { headers: artistAuthHeaders });
      const body = await readJson(res, 'track detail');
      assert(res.status === 200, `HTTP ${res.status}`);
      const parsed = ArtistTrackDetailSchema.parse(body);
      assert(parsed.analysis, 'analysis missing');
      assert(parsed.analysis.mentorship_notes.length === 3, 'expected exactly 3 mentorship notes');
      assert(parsed.analysis.aiLabel === 'Generat de AI', 'AI label missing');
      assert(!/"bpm"|"musical_key"/i.test(JSON.stringify(body)), 'BPM/key leaked into analysis');
      return parsed;
    });

    // 8. UGC FFmpeg 9:16 export
    const exported = await step(`POST /api/tracks/${init.trackId}/ugc-export`, async () => {
      const caption = detail.analysis?.ugc_captions[0] ?? 'Smoke test clip vertical';
      const res = await http(`${APP}/api/tracks/${init.trackId}/ugc-export`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...artistAuthHeaders },
        body: JSON.stringify({ caption, hookStartS: detail.track.hookStartS, durationS: 15 }),
      });
      const body = await readJson(res, 'ugc-export');
      assert(res.status === 201, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const parsed = UgcExportResponseSchema.parse(body);
      assert(parsed.export.status === 'ready', `export status=${parsed.export.status}`);
      assert(parsed.export.videoUrl, 'videoUrl missing');
      artifacts.ugcExportId = parsed.export.id;
      return parsed.export;
    });

    // 9-10. Download MP4 & verify with ffprobe
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'hs-smoke-'));
    try {
      const mp4Path = path.join(tmp, 'clip.mp4');
      await step('download MP4', async () => {
        const res = await http(abs(exported.videoUrl!));
        assert(res.ok, `HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        assert(buf.length > 10_000, `MP4 too small (${buf.length} bytes)`);
        assert(buf.toString('latin1', 4, 8) === 'ftyp', 'not an MP4 (missing ftyp box)');
        await writeFile(mp4Path, buf);
        return `${buf.length} bytes`;
      });

      await step('ffprobe: 1080x1920 h264 + aac, valid duration', async () => {
        const bin = resolveFfprobe();
        const { stdout } = await execFileAsync(bin, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', mp4Path], {
          timeout: 30_000,
        });
        const probe = JSON.parse(stdout) as { streams?: ProbeStream[]; format?: { duration?: string } };
        const streams = probe.streams ?? [];
        const video = streams.filter((s) => s.codec_type === 'video');
        const audioStreams = streams.filter((s) => s.codec_type === 'audio');
        assert(video.length === 1, `expected 1 video stream, got ${video.length}`);
        assert(audioStreams.length === 1, `expected 1 audio stream, got ${audioStreams.length}`);
        const v = video[0]!;
        const a = audioStreams[0]!;
        assert(v.width === 1080 && v.height === 1920, `resolution ${v.width}x${v.height}, expected 1080x1920`);
        assert(v.codec_name === 'h264', `video codec ${v.codec_name}, expected h264`);
        assert(a.codec_name === 'aac', `audio codec ${a.codec_name}, expected aac`);
        const duration = Number.parseFloat(probe.format?.duration ?? 'NaN');
        const expected = exported.hookEndS - exported.hookStartS;
        assert(Number.isFinite(duration) && duration >= 5 && duration <= 20.5, `duration ${duration}s outside 5..20 s`);
        assert(Math.abs(duration - expected) <= 1.0, `duration ${duration}s vs requested ${expected}s`);
        return `${v.width}x${v.height} ${v.codec_name}/${a.codec_name} ${duration.toFixed(2)}s`;
      });
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }

    // 11. Dashboard / DJ authentication
    const dashboardCookie = await step('POST /api/dashboard/auth (DJ/A&R login)', async () => {
      const demoKey = process.env.DASHBOARD_DEMO_KEY?.trim();
      assert(demoKey, 'DASHBOARD_DEMO_KEY missing from environment / .env.local');
      const res = await http(`${APP}/api/dashboard/auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key: demoKey, actor: 'smoke-dj' }),
      });
      const body = (await readJson(res, 'dashboard auth')) as { authenticated?: boolean };
      assert(res.status === 200 && body.authenticated === true, `HTTP ${res.status}: ${JSON.stringify(body)}`);
      const cookie = extractCookiePair(res, 'hs_dashboard');
      assert(cookie, 'hs_dashboard cookie missing');
      return cookie;
    });

    const djHeaders = { 'content-type': 'application/json', cookie: dashboardCookie };

    // 12. AI Bridge Curator suggestion on 'Scena Noapte'
    const suggestion = await step('POST /api/dj/break-polls/suggest (Scena Noapte)', async () => {
      const res = await http(`${APP}/api/dj/break-polls/suggest`, {
        method: 'POST',
        headers: djHeaders,
        body: JSON.stringify({
          stageName: 'Scena Noapte',
          outgoingVibe: { genre: 'trap', energy: 3 },
          incomingVibe: { genre: 'house', energy: 5 },
          optionCount: 4,
        }),
      });
      const body = await readJson(res, 'break-poll suggest');
      assert(res.status === 200, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const parsed = SuggestBreakPollResponseSchema.parse(body);
      assert(parsed.aiLabel === 'Generat de AI', 'aiLabel mismatch');
      const wildcards = parsed.options.filter((o) => o.isWildcard);
      assert(wildcards.length === 1, `expected exact 1 wildcard, got ${wildcards.length}`);
      return parsed;
    });

    // 13. Create live 60s Break Takeover poll on 'Scena Noapte'
    const createdPoll = await step('POST /api/dj/break-polls (create 60s poll)', async () => {
      const res = await http(`${APP}/api/dj/break-polls`, {
        method: 'POST',
        headers: djHeaders,
        body: JSON.stringify({
          stageName: 'Scena Noapte',
          question: suggestion.question,
          outgoingVibe: suggestion.outgoingVibeLabel,
          incomingVibe: suggestion.incomingVibeLabel,
          durationS: 60,
          aiGeneratedRationale: true,
          aiProvider: suggestion.provider,
          options: suggestion.options.map((opt, idx) => ({
            trackId: opt.trackId,
            slotOrder: idx + 1,
            isWildcard: opt.isWildcard,
            aiTransitionNote: opt.aiTransitionNote,
          })),
        }),
      });
      const raw = (await readJson(res, 'create break poll')) as { poll?: unknown };
      assert(res.status === 201, `HTTP ${res.status}: ${JSON.stringify(raw).slice(0, 300)}`);
      const poll = BreakPollViewSchema.parse(raw.poll ?? raw);
      artifacts.pollId = poll.id;
      return poll;
    });

    const firstOptionId = createdPoll.options[0]!.id;

    // 14. GET active break poll + ETag + viewer.hasTicket === false
    await step('GET /api/break-polls/active?stage=Scena%20Noapte (ETag + active)', async () => {
      const res = await http(`${APP}/api/break-polls/active?stage=${encodeURIComponent('Scena Noapte')}`);
      const body = await readJson(res, 'active break poll');
      assert(res.status === 200, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const etag = res.headers.get('etag');
      assert(etag && etag.length > 0, 'ETag header missing on active break poll');
      const parsed = ActiveBreakPollResponseSchema.parse(body);
      assert(parsed.poll?.id === createdPoll.id, 'active poll id mismatch');
      assert(parsed.poll?.status === 'active', `expected status=active, got ${parsed.poll?.status}`);
      assert(parsed.viewer.hasTicket === false, 'expected viewer.hasTicket === false for unauthenticated viewer');
      return `etag=${etag}`;
    });

    // 15. Unverified live_room voter gets 403 ticket_required on break vote
    await step('POST /api/break-polls/:id/vote (live_room voter -> 403 ticket_required)', async () => {
      const sessionRes = await http(`${APP}/api/voters/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'live_room' }),
      });
      const sessionBody = (await readJson(sessionRes, 'live_room session')) as { voterId?: string };
      assert(sessionRes.status === 201 || sessionRes.status === 200, `HTTP ${sessionRes.status}`);
      if (sessionBody.voterId) artifacts.createdVoterIds.push(sessionBody.voterId);
      const liveCookie = extractCookiePair(sessionRes, 'hs_voter');
      assert(liveCookie, 'hs_voter cookie missing for live_room');

      const voteRes = await http(`${APP}/api/break-polls/${createdPoll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: liveCookie },
        body: JSON.stringify({ optionId: firstOptionId }),
      });
      const voteBody = (await readJson(voteRes, 'unverified break vote')) as { error?: { code?: string } };
      assert(voteRes.status === 403, `expected 403, got ${voteRes.status}: ${JSON.stringify(voteBody)}`);
      assert(voteBody.error?.code === 'ticket_required', `expected error.code=ticket_required, got ${voteBody.error?.code}`);
      return '403 ticket_required enforced';
    });

    // 16. Demo ticket -> ticket voter session -> vote 201 -> duplicate vote 409
    await step('GET /api/dj/demo-ticket -> ticket vote 201 -> duplicate 409', async () => {
      const ticketRes = await http(`${APP}/api/dj/demo-ticket`, {
        headers: { cookie: dashboardCookie },
      });
      const ticketBody = await readJson(ticketRes, 'demo ticket');
      assert(ticketRes.status === 200, `HTTP ${ticketRes.status}: ${JSON.stringify(ticketBody).slice(0, 300)}`);
      const demoTicket = DemoTicketResponseSchema.parse(ticketBody);

      const voterRes = await http(`${APP}/api/voters/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'ticket', ticketCode: demoTicket.code }),
      });
      const voterBody = (await readJson(voterRes, 'ticket voter session')) as { voterId?: string };
      assert(voterRes.status === 200 || voterRes.status === 201, `HTTP ${voterRes.status}`);
      if (voterRes.status === 201 && voterBody.voterId) {
        artifacts.createdVoterIds.push(voterBody.voterId);
      }
      const ticketCookie = extractCookiePair(voterRes, 'hs_voter');
      assert(ticketCookie, 'hs_voter cookie missing for ticket voter');

      const vote1 = await http(`${APP}/api/break-polls/${createdPoll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticketCookie },
        body: JSON.stringify({ optionId: firstOptionId }),
      });
      const vote1Body = await readJson(vote1, 'ticket break vote');
      assert(vote1.status === 201, `expected 201, got ${vote1.status}: ${JSON.stringify(vote1Body).slice(0, 300)}`);
      const parsedVote = CastBreakVoteResponseSchema.parse(vote1Body);
      assert(parsedVote.totalVotes >= 1, 'totalVotes should be >= 1');

      const vote2 = await http(`${APP}/api/break-polls/${createdPoll.id}/vote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: ticketCookie },
        body: JSON.stringify({ optionId: firstOptionId }),
      });
      assert(vote2.status === 409, `expected 409 on duplicate break vote, got ${vote2.status}`);
      return `ticket=${demoTicket.code} vote=201 dup=409`;
    });

    // 17. Close Break Takeover poll -> 200 + winnerTrackId populated
    await step(`POST /api/dj/break-polls/${createdPoll.id}/close`, async () => {
      const res = await http(`${APP}/api/dj/break-polls/${createdPoll.id}/close`, {
        method: 'POST',
        headers: djHeaders,
      });
      const body = await readJson(res, 'close break poll');
      assert(res.status === 200, `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
      const parsed = CloseBreakPollResponseSchema.parse(body);
      assert(parsed.winnerTrackId, 'winnerTrackId missing after poll close');
      assert(parsed.poll.status === 'closed', `expected status=closed, got ${parsed.poll.status}`);
      return `winner=${parsed.winnerTrackId} tieBreak=${parsed.tieBreakUsed}`;
    });
  } finally {
    await teardownSmokeArtifacts(artifacts);
  }
}

main()
  .then(() => {
    console.log(`\nSMOKE OK: ${results.length}/${results.length} steps passed`);
    process.exit(0);
  })
  .catch((err: unknown) => {
    const failed = results.filter((r) => !r.ok).length || 1;
    if (!(err instanceof SmokeError) && !results.some((r) => !r.ok)) {
      console.error(err);
    }
    console.error(`\nSMOKE FAILED: ${failed} failing step(s), ${results.filter((r) => r.ok).length} passed`);
    process.exit(1);
  });
