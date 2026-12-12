/**
 * HACKSTAGE 2026: Clean Demo Reset CLI (`npm run db:reset-demo`).
 *
 * Restores a deterministic, zero-residue festival showcase state:
 * 1. Loads `.env.local` / `.env` and validates `DATABASE_URL` against remote/production accidents.
 * 2. Applies any pending SQL migrations (`scripts/migrate.ts`).
 * 3. Atomically truncates all 13 runtime tables (`RESTART IDENTITY CASCADE`).
 * 4. Cleans non-seed uploaded audio and rendered MP4 artifacts from `.local-storage/tracks/`
 *    and `.local-storage/ugc/` when `STORAGE_DRIVER=local` (preserving `seed/` and `tracks/seed/`).
 * 5. Runs `runSeed()` from `seed/seed-db.ts`.
 * 6. Executes strict post-reset SQL invariant checks (0 E2E/Smoke residue, 0 live_room listens/votes,
 *    16 tracks, 16 artists, 1 closed historical Break Takeover poll) and exits 0 (or 1 on mismatch).
 */

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { runSeed } from '../seed/seed-db';
import { closePool, query, withTransaction } from '../server/db/client';
import { getEnv, getLocalStorageRoot } from '../server/env';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_SCRIPT = path.join(ROOT, 'scripts', 'migrate.ts');

const SAFE_LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'postgres',
  'db',
  'host.docker.internal',
]);

function loadEnvFiles(): void {
  if (typeof process.loadEnvFile !== 'function') return;
  for (const name of ['.env.local', '.env']) {
    const file = path.join(ROOT, name);
    if (existsSync(file)) {
      process.loadEnvFile(file);
    }
  }
}

function redactDatabaseUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) parsed.password = '***';
    return parsed.toString();
  } catch {
    return '<invalid DATABASE_URL>';
  }
}

export function assertSafeDemoDatabaseUrl(rawUrl: string | undefined, forceRemote = false): URL {
  if (!rawUrl || rawUrl.trim().length === 0) {
    throw new Error('Refusing reset: DATABASE_URL is missing (checked process.env, .env.local, .env).');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Refusing reset: DATABASE_URL is not a valid URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`Refusing reset: unsupported protocol "${parsed.protocol}" in DATABASE_URL.`);
  }

  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName) {
    throw new Error('Refusing reset: DATABASE_URL does not specify a database name.');
  }

  if (/prod(uction)?/i.test(dbName) || /prod(uction)?/i.test(parsed.hostname)) {
    throw new Error(
      `Refusing reset: DATABASE_URL points to a production-named target (${redactDatabaseUrl(rawUrl)}).`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  const isLocalHost = SAFE_LOCAL_HOSTS.has(host) || host.endsWith('.local');
  if (!isLocalHost && !forceRemote) {
    throw new Error(
      `Refusing reset on non-local host "${parsed.hostname}" without --force-remote (${redactDatabaseUrl(rawUrl)}).`,
    );
  }

  return parsed;
}

async function runMigrationsSubprocess(): Promise<void> {
  const tsxBin = path.join(
    ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsx.cmd' : 'tsx',
  );
  const runner = existsSync(tsxBin) ? tsxBin : process.execPath;
  const runnerArgs = existsSync(tsxBin) ? [MIGRATE_SCRIPT] : ['--import', 'tsx', MIGRATE_SCRIPT];

  const { stdout, stderr } = await execFileAsync(runner, runnerArgs, {
    cwd: ROOT,
    env: process.env,
    timeout: 30_000,
  });
  if (stdout.trim()) {
    for (const line of stdout.trim().split('\n')) {
      console.log(line);
    }
  }
  if (stderr.trim()) {
    console.warn(stderr.trim());
  }
}

interface LocalCleanupResult {
  removedTrackEntries: number;
  removedUgcEntries: number;
}

async function cleanLocalStorageNonSeedFiles(): Promise<LocalCleanupResult> {
  const env = getEnv();
  if (env.STORAGE_DRIVER !== 'local') {
    return { removedTrackEntries: 0, removedUgcEntries: 0 };
  }

  const storageRoot = path.resolve(getLocalStorageRoot(env));
  let removedTrackEntries = 0;
  let removedUgcEntries = 0;

  const tracksDir = path.join(storageRoot, 'tracks');
  if (existsSync(tracksDir)) {
    const entries = await readdir(tracksDir, { withFileTypes: true });
    for (const entry of entries) {
      // Keep `tracks/seed/` intact; delete all non-seed upload directories/files
      if (entry.name === 'seed') continue;
      const target = path.resolve(tracksDir, entry.name);
      if (target.startsWith(tracksDir + path.sep)) {
        await rm(target, { recursive: true, force: true });
        removedTrackEntries++;
      }
    }
  }

  const ugcDir = path.join(storageRoot, 'ugc');
  if (existsSync(ugcDir)) {
    const entries = await readdir(ugcDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === 'seed') continue;
      const target = path.resolve(ugcDir, entry.name);
      if (target.startsWith(ugcDir + path.sep)) {
        await rm(target, { recursive: true, force: true });
        removedUgcEntries++;
      }
    }
  }

  return { removedTrackEntries, removedUgcEntries };
}

export interface ResetVerificationReport {
  e2eOrSmokeTracks: number;
  e2eOrSmokeArtists: number;
  liveRoomListens: number;
  liveRoomVotes: number;
  totalTracks: number;
  totalArtists: number;
  approvedTracks: number;
  pendingTracks: number;
  seedListens: number;
  seedVotes: number;
  ticketCodes: number;
  historicalBreakPolls: number;
  activeBreakPolls: number;
  historicalBreakVotes: number;
}

async function verifyCleanDemoState(): Promise<ResetVerificationReport> {
  const res = await query<{
    e2e_or_smoke_tracks: number;
    e2e_or_smoke_artists: number;
    live_room_listens: number;
    live_room_votes: number;
    total_tracks: number;
    total_artists: number;
    approved_tracks: number;
    pending_tracks: number;
    seed_listens: number;
    seed_votes: number;
    ticket_codes: number;
    historical_break_polls: number;
    active_break_polls: number;
    historical_break_votes: number;
  }>(`
    SELECT
      (SELECT count(*)::int FROM tracks WHERE title ILIKE '%E2E%' OR title ILIKE '%Smoke%') AS e2e_or_smoke_tracks,
      (SELECT count(*)::int FROM artists WHERE stage_name ILIKE '%E2E%' OR stage_name ILIKE '%Smoke%') AS e2e_or_smoke_artists,
      (SELECT count(*)::int FROM listens WHERE data_origin = 'live_room') AS live_room_listens,
      (SELECT count(*)::int FROM votes WHERE data_origin = 'live_room') AS live_room_votes,
      (SELECT count(*)::int FROM tracks) AS total_tracks,
      (SELECT count(*)::int FROM artists) AS total_artists,
      (SELECT count(*)::int FROM tracks WHERE moderation = 'approved') AS approved_tracks,
      (SELECT count(*)::int FROM tracks WHERE moderation = 'pending') AS pending_tracks,
      (SELECT count(*)::int FROM listens WHERE data_origin = 'seed') AS seed_listens,
      (SELECT count(*)::int FROM votes WHERE data_origin = 'seed') AS seed_votes,
      (SELECT count(*)::int FROM ticket_codes WHERE is_active = true) AS ticket_codes,
      (SELECT count(*)::int FROM break_polls WHERE status = 'closed' AND created_by = 'seed-dj') AS historical_break_polls,
      (SELECT count(*)::int FROM break_polls WHERE status = 'active') AS active_break_polls,
      (SELECT count(*)::int FROM break_poll_votes) AS historical_break_votes
  `);

  const row = res.rows[0];
  if (!row) {
    throw new Error('Verification query returned no rows.');
  }

  return {
    e2eOrSmokeTracks: row.e2e_or_smoke_tracks,
    e2eOrSmokeArtists: row.e2e_or_smoke_artists,
    liveRoomListens: row.live_room_listens,
    liveRoomVotes: row.live_room_votes,
    totalTracks: row.total_tracks,
    totalArtists: row.total_artists,
    approvedTracks: row.approved_tracks,
    pendingTracks: row.pending_tracks,
    seedListens: row.seed_listens,
    seedVotes: row.seed_votes,
    ticketCodes: row.ticket_codes,
    historicalBreakPolls: row.historical_break_polls,
    activeBreakPolls: row.active_break_polls,
    historicalBreakVotes: row.historical_break_votes,
  };
}

function assertCleanVerification(report: ResetVerificationReport): void {
  const failures: string[] = [];

  if (report.e2eOrSmokeTracks !== 0) {
    failures.push(`expected 0 E2E/Smoke tracks, found ${report.e2eOrSmokeTracks}`);
  }
  if (report.e2eOrSmokeArtists !== 0) {
    failures.push(`expected 0 E2E/Smoke artists, found ${report.e2eOrSmokeArtists}`);
  }
  if (report.liveRoomListens !== 0) {
    failures.push(`expected 0 live_room listens, found ${report.liveRoomListens}`);
  }
  if (report.liveRoomVotes !== 0) {
    failures.push(`expected 0 live_room votes, found ${report.liveRoomVotes}`);
  }
  if (report.totalTracks !== 16) {
    failures.push(`expected 16 seeded tracks, found ${report.totalTracks}`);
  }
  if (report.totalArtists !== 16) {
    failures.push(`expected 16 seeded artists, found ${report.totalArtists}`);
  }
  if (report.historicalBreakPolls !== 1) {
    failures.push(
      `expected 1 closed historical Break Takeover poll, found ${report.historicalBreakPolls}`,
    );
  }
  if (report.activeBreakPolls !== 0) {
    failures.push(`expected 0 active Break Takeover polls, found ${report.activeBreakPolls}`);
  }

  if (failures.length > 0) {
    throw new Error(`Post-reset verification failed:\n  - ${failures.join('\n  - ')}`);
  }
}

export async function runResetDemo(options?: { forceRemote?: boolean }): Promise<ResetVerificationReport> {
  const startedAt = Date.now();
  loadEnvFiles();

  const dbUrl = process.env.DATABASE_URL;
  assertSafeDemoDatabaseUrl(dbUrl, options?.forceRemote ?? false);
  const env = getEnv();

  console.log(`[reset-demo] Target DB: ${redactDatabaseUrl(env.DATABASE_URL)}`);

  // 1. Ensure all SQL migrations (0001_init.sql + 0002_break_polls.sql) are applied
  await runMigrationsSubprocess();

  // 2. Truncate all runtime demo tables atomically
  await withTransaction(async (client) => {
    await client.query(`
      TRUNCATE TABLE
        break_poll_votes,
        break_poll_options,
        break_polls,
        ugc_exports,
        ar_blind_audits,
        votes,
        listens,
        tracks,
        artists,
        analyses,
        voters,
        ticket_codes,
        audit_log
      RESTART IDENTITY CASCADE
    `);
  });
  console.log('[reset-demo] Truncated all 13 runtime tables (RESTART IDENTITY CASCADE).');

  // 3. Clean non-seed files from .local-storage/tracks/ and .local-storage/ugc/
  const storageCleanup = await cleanLocalStorageNonSeedFiles();
  if (env.STORAGE_DRIVER === 'local') {
    console.log(
      `[reset-demo] Cleaned local storage residue: removed ${storageCleanup.removedTrackEntries} non-seed track dir(s) and ${storageCleanup.removedUgcEntries} UGC file(s) (kept seed/ intact).`,
    );
  }

  // 3b. Encore: uploaded photos / banners / covers belong to the run being reset.
  if (env.STORAGE_DRIVER === 'local') {
    await rm(path.join(getLocalStorageRoot(), 'images'), { recursive: true, force: true });
  }

  // 4. Re-seed deterministic baseline
  await runSeed();

  // 5. Strict SQL verification
  const report = await verifyCleanDemoState();
  assertCleanVerification(report);

  console.log(
    `[reset-demo] Clean demo state verified in ${Date.now() - startedAt} ms:`,
    JSON.stringify(report, null, 2),
  );
  return report;
}

const isDirectExecution =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
  const forceRemote = process.argv.includes('--force-remote');
  runResetDemo({ forceRemote })
    .catch((err: unknown) => {
      console.error(
        `[reset-demo] ERROR: ${err instanceof Error ? err.message : String(err)}`,
      );
      process.exitCode = 1;
    })
    .finally(async () => {
      await closePool().catch(() => undefined);
    });
}
