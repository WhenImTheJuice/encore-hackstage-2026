/**
 * Seed idempotency integration test against a REAL PostgreSQL 16 database.
 *
 * Covers Gap #8:
 * - Inserts synthetic live_room & ticket voters + an `is_seed = false` artist/track + live listens & votes.
 * - Executes `runSeed()` TWICE consecutively.
 * - Verifies all non-seed live_room/ticket rows survive untouched AND seed counts stay exact
 *   (16 seed artists, 16 seed tracks, 120 seed listens, 50 seeded ticket codes).
 * - Cleans up only the synthetic test live rows in `afterAll`.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';
import type * as DbClientMod from '@/server/db/client';
import type * as HashMod from '@/server/security/hash';
import type * as SeedMod from '@/seed/seed-db';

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
        WHERE table_name IN ('artists','tracks','analyses','voters','listens','votes','ticket_codes')`,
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
  const msg = `[seed-idempotency] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

describe.skipIf(!probe.ok)('seed idempotency & live data preservation (real PG)', () => {
  let query: typeof DbClientMod.query;
  let closePool: typeof DbClientMod.closePool;
  let hashTicketCode: typeof HashMod.hashTicketCode;
  let saltedHash: typeof HashMod.saltedHash;
  let runSeed: typeof SeedMod.runSeed;

  let liveArtistId: string | null = null;
  let liveTrackId: string | null = null;
  const liveVoterIds: string[] = [];

  beforeAll(async () => {
    const db = await import('@/server/db/client');
    query = db.query;
    closePool = db.closePool;
    const hashMod = await import('@/server/security/hash');
    hashTicketCode = hashMod.hashTicketCode;
    saltedHash = hashMod.saltedHash;
    runSeed = (await import('@/seed/seed-db')).runSeed;
  });

  afterAll(async () => {
    if (liveVoterIds.length > 0) {
      await query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [liveVoterIds]).catch(() => undefined);
    }
    if (liveArtistId) {
      await query('DELETE FROM artists WHERE id = $1', [liveArtistId]).catch(() => undefined);
    }
    await closePool();
  });

  it('running runSeed() twice preserves live_room/ticket data and maintains exact seed counts', async () => {
    const tag = randomUUID().slice(0, 8);

    // 1. Insert synthetic live (non-seed) artist + track + live_room voter + ticket voter + listens + votes
    const artistRes = await query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_signed, visible_to_ar, is_seed)
       VALUES ($1, 'Live artist bio', false, true, false)
       RETURNING id`,
      [`Live Survive ${tag}`],
    );
    liveArtistId = artistRes.rows[0]!.id;

    const trackId = randomUUID();
    liveTrackId = trackId;
    await query(
      `INSERT INTO tracks (
         id, artist_id, source_kind, title, storage_key, sha256, mime, size_bytes,
         duration_s, hook_start_s, hook_end_s, status, moderation, rights_declared, is_seed
       )
       VALUES ($1, $2, 'demo', $3, $4, $5, 'audio/wav', 44100, 20, 0, 15, 'ready', 'approved', true, false)`,
      [
        trackId,
        liveArtistId,
        `Live Track ${tag}`,
        `tracks/${trackId}/live-test.wav`,
        'b'.repeat(64),
      ],
    );

    const liveRoomVoterRes = await query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'live_room') RETURNING id`,
      [saltedHash(`live-idempotency-room-${tag}`)],
    );
    const liveRoomVoterId = liveRoomVoterRes.rows[0]!.id;
    liveVoterIds.push(liveRoomVoterId);

    const ticketVoterRes = await query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket') RETURNING id`,
      [saltedHash(`live-idempotency-ticket-${tag}`)],
    );
    const ticketVoterId = ticketVoterRes.rows[0]!.id;
    liveVoterIds.push(ticketVoterId);

    for (const [voterId, origin] of [
      [liveRoomVoterId, 'live_room'],
      [ticketVoterId, 'ticket'],
    ] as const) {
      await query(
        `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
         VALUES ($1, $2, $3, now() - interval '20 seconds', now() - interval '5 seconds', 15, true)`,
        [voterId, trackId, origin],
      );
      await query(
        `INSERT INTO votes (voter_id, track_id, data_origin)
         VALUES ($1, $2, $3)`,
        [voterId, trackId, origin],
      );
    }

    // 2. Run runSeed() TWICE consecutively
    await runSeed();
    await runSeed();

    // 3. Assert live_room & ticket rows survived untouched
    const trackCheck = await query<{ id: string; is_seed: boolean }>(
      'SELECT id, is_seed FROM tracks WHERE id = $1',
      [liveTrackId],
    );
    expect(trackCheck.rows).toEqual([{ id: liveTrackId, is_seed: false }]);

    const voterCheck = await query<{ id: string; kind: string }>(
      'SELECT id, kind FROM voters WHERE id = ANY($1::uuid[]) ORDER BY kind',
      [liveVoterIds],
    );
    expect(voterCheck.rows).toHaveLength(2);
    expect(voterCheck.rows.map((r) => r.kind).sort()).toEqual(['live_room', 'ticket']);

    const liveListensCheck = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM listens WHERE track_id = $1 AND data_origin IN ('live_room', 'ticket')`,
      [liveTrackId],
    );
    expect(liveListensCheck.rows[0]?.n).toBe(2);

    const liveVotesCheck = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM votes WHERE track_id = $1 AND data_origin IN ('live_room', 'ticket')`,
      [liveTrackId],
    );
    expect(liveVotesCheck.rows[0]?.n).toBe(2);

    // 4. Assert exact seed counts remain idempotent (no duplication)
    const [seedArtists, seedTracks, seedListens, seedTickets] = await Promise.all([
      query<{ n: number }>('SELECT count(*)::int AS n FROM artists WHERE is_seed = true'),
      query<{ n: number }>('SELECT count(*)::int AS n FROM tracks WHERE is_seed = true'),
      query<{ n: number }>(`SELECT count(*)::int AS n FROM listens WHERE data_origin = 'seed'`),
      query<{ n: number }>(
        'SELECT count(*)::int AS n FROM ticket_codes WHERE code_hash = ANY($1::text[])',
        [Array.from({ length: 50 }, (_, i) => hashTicketCode(`HACKSTAGE-2026-${String(i + 1).padStart(4, '0')}`))],
      ),
    ]);

    expect(seedArtists.rows[0]?.n).toBe(16);
    expect(seedTracks.rows[0]?.n).toBe(16);
    expect(seedListens.rows[0]?.n).toBe(120);
    expect(seedTickets.rows[0]?.n).toBe(50);
  }, 60_000);
});
