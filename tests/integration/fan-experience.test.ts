/**
 * Wave 4 Fan Experience integration suite:
 * - Universal Search (`GET /api/search`: `q`, `genre`, `mood`, `type`, approved-only filter, `saved` & `following`)
 * - Fan Profile (`GET`/`PATCH /api/fan/profile`: Art. 9.5 anonymous cosmetics, stats, all 6 badges, `recentPlays`)
 * - Play History (`POST /api/fan/history`: 60s dedup, 50-row per-voter cap, pending-track rejection)
 * - Artist Follow (`POST`/`DELETE /api/artists/[id]/follow`: idempotent follow/unfollow & `followerCount`)
 * - Personal Line-up (`GET /api/lineup`: merges playlist-saved artists + followed artists & upcoming concerts)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getEnv } from '@/server/env';

const REQUIRED_TABLES = [
  'fan_profiles',
  'artist_follows',
  'play_history',
  'playlists',
  'playlist_items',
  'artist_links',
  'artist_shows',
  'artists',
  'tracks',
  'analyses',
  'listens',
  'votes',
  'voters',
  'break_polls',
  'break_poll_options',
  'break_poll_votes',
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
  const msg = `[fan-experience] PostgreSQL unavailable -> ${probe.reason}`;
  if (REQUIRE_DB) throw new Error(`${msg} (REQUIRE_DB=1)`);
  console.warn(`${msg}; DB suite skipped. Re-run with REQUIRE_DB=1 on a host with DB access.`);
}

type LoadedModules = {
  query: typeof import('@/server/db/client').query;
  closePool: typeof import('@/server/db/client').closePool;
  createVoterCookieHeader: typeof import('@/server/security/auth').createVoterCookieHeader;
  saltedHash: typeof import('@/server/security/hash').saltedHash;
  resetRateLimits: typeof import('@/server/security/rate-limit').resetRateLimits;
  ensureFavorites: typeof import('@/server/encore/library').ensureFavorites;
  searchGet: typeof import('@/app/api/search/route').GET;
  fanProfileGet: typeof import('@/app/api/fan/profile/route').GET;
  fanProfilePatch: typeof import('@/app/api/fan/profile/route').PATCH;
  fanHistoryPost: typeof import('@/app/api/fan/history/route').POST;
  artistFollowPost: typeof import('@/app/api/artists/[id]/follow/route').POST;
  artistFollowDelete: typeof import('@/app/api/artists/[id]/follow/route').DELETE;
  lineupGet: typeof import('@/app/api/lineup/route').GET;
};

let m: LoadedModules;

const BASE = 'http://127.0.0.1:3000';
const RUN_TAG = randomBytes(4).toString('hex');

const cleanup = {
  voterIds: [] as string[],
  pollIds: [] as string[],
  trackIds: [] as string[],
  shas: [] as string[],
  artistIds: [] as string[],
};

function shaHex(seed: string): string {
  return createHash('sha256').update(`${seed}:${RUN_TAG}`).digest('hex');
}

function extractVoterCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie');
  expect(setCookie).toBeTruthy();
  const pair = (setCookie ?? '').split(';')[0] ?? '';
  expect(pair.startsWith('hs_voter=')).toBe(true);
  return pair;
}

function makeReq(
  method: string,
  urlPath: string,
  opts?: { cookie?: string; body?: unknown },
): Request {
  const headers = new Headers();
  if (opts?.cookie) headers.set('cookie', opts.cookie);
  if (opts?.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`${BASE}${urlPath}`, {
    method,
    headers,
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

describe.skipIf(!probe.ok)('Wave 4 Fan Experience: Search, Profile, History, Follow & Line-up', () => {
  const fx = {
    artistAId: '',
    artistBId: '',
    artistCId: '',
    trackHouseId: '',
    trackIndieId: '',
    trackPendingId: '',
    extraTrackIds: [] as string[],
    linkAId: '',
    showAId: '',
  };

  beforeAll(async () => {
    const [
      db,
      authMod,
      hashMod,
      rlMod,
      libMod,
      searchRoute,
      profileRoute,
      historyRoute,
      followRoute,
      lineupRoute,
    ] = await Promise.all([
      import('@/server/db/client'),
      import('@/server/security/auth'),
      import('@/server/security/hash'),
      import('@/server/security/rate-limit'),
      import('@/server/encore/library'),
      import('@/app/api/search/route'),
      import('@/app/api/fan/profile/route'),
      import('@/app/api/fan/history/route'),
      import('@/app/api/artists/[id]/follow/route'),
      import('@/app/api/lineup/route'),
    ]);

    m = {
      query: db.query,
      closePool: db.closePool,
      createVoterCookieHeader: authMod.createVoterCookieHeader,
      saltedHash: hashMod.saltedHash,
      resetRateLimits: rlMod.resetRateLimits,
      ensureFavorites: libMod.ensureFavorites,
      searchGet: searchRoute.GET,
      fanProfileGet: profileRoute.GET,
      fanProfilePatch: profileRoute.PATCH,
      fanHistoryPost: historyRoute.POST,
      artistFollowPost: followRoute.POST,
      artistFollowDelete: followRoute.DELETE,
      lineupGet: lineupRoute.GET,
    };

    // Seed 3 isolated test artists
    const a1 = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, 'Electro project', false) RETURNING id`,
      [`Aurora Sintetic ${RUN_TAG}`],
    );
    const a2 = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, 'Indie project', false) RETURNING id`,
      [`Valuri Târzii ${RUN_TAG}`],
    );
    const a3 = await m.query<{ id: string }>(
      `INSERT INTO artists (stage_name, bio, is_seed) VALUES ($1, 'Trap project', false) RETURNING id`,
      [`Ecoul Urban ${RUN_TAG}`],
    );
    fx.artistAId = a1.rows[0]!.id;
    fx.artistBId = a2.rows[0]!.id;
    fx.artistCId = a3.rows[0]!.id;
    cleanup.artistIds.push(fx.artistAId, fx.artistBId, fx.artistCId);

    // Seed analyses for house/festiv and indie_alternativ/melancolic
    const shaHouse = shaHex('house-festiv');
    const shaIndie = shaHex('indie-melancolic');
    const shaPending = shaHex('pending-secret');
    cleanup.shas.push(shaHouse, shaIndie, shaPending);

    const hooksJson = JSON.stringify([
      { start_s: 0, end_s: 15, reason: 'Drop principal', life_moment_caption: 'Noaptea începe aici.' },
      { start_s: 3, end_s: 18, reason: 'Sintetizator', life_moment_caption: 'Lumini peste mulțime.' },
    ]);
    const notesJson = JSON.stringify([
      'Curăță sub-basul sub 30 Hz.',
      'Deschide stereo pad-ul pe refren.',
      'Păstrează compresia lejeră pe master.',
    ]);
    const captionsJson = JSON.stringify(['Apus pe scenă', 'Vibrația serii', 'Până dimineața']);

    await m.query(
      `INSERT INTO analyses (
         sha256, provider, model, genre, secondary_genre, moods, language, vocal,
         confidence, distinctive, strengths, gaps, mentorship_notes, content_flags,
         candidate_hooks, ugc_captions
       )
       VALUES
         ($1, 'mock', 'mock-v1', 'house', NULL, '["festiv","energic"]'::jsonb, 'ro', 'female',
          'high', 'Groove solar de festival.', '["Groove clar","Refren luminos"]'::jsonb, '["Intro lung"]'::jsonb,
          $4::jsonb, '[]'::jsonb, $5::jsonb, $6::jsonb),
         ($2, 'mock', 'mock-v1', 'indie_alternativ', NULL, '["melancolic"]'::jsonb, 'ro', 'male',
          'high', 'Chitară reverbată nocturnă.', '["Atmosferă intimă","Text poetic"]'::jsonb, '["Final brusc"]'::jsonb,
          $4::jsonb, '[]'::jsonb, $5::jsonb, $6::jsonb),
         ($3, 'mock', 'mock-v1', 'trap', NULL, '["agresiv"]'::jsonb, 'ro', 'male',
          'medium', 'Beat neaprobat test.', '["808 puternic","Flow precis"]'::jsonb, '["Mix dur"]'::jsonb,
          $4::jsonb, '[]'::jsonb, $5::jsonb, $6::jsonb)`,
      [shaHouse, shaIndie, shaPending, notesJson, hooksJson, captionsJson],
    );

    const tHouse = await m.query<{ id: string }>(
      `INSERT INTO tracks (
         artist_id, title, source_kind, storage_key, mime, size_bytes, sha256,
         duration_s, hook_start_s, hook_end_s, status, moderation, artist_tags, is_seed
       )
       VALUES ($1, $2, 'demo', $3, 'audio/wav', 8192, $4, 20, 0, 15, 'ready', 'approved', $5::jsonb, false)
       RETURNING id`,
      [
        fx.artistAId,
        `Orizont Solar ${RUN_TAG}`,
        `test/house-${RUN_TAG}.wav`,
        shaHouse,
        JSON.stringify([`tag-${RUN_TAG}`, 'sunset']),
      ],
    );
    const tIndie = await m.query<{ id: string }>(
      `INSERT INTO tracks (
         artist_id, title, source_kind, storage_key, mime, size_bytes, sha256,
         duration_s, hook_start_s, hook_end_s, status, moderation, artist_tags, is_seed
       )
       VALUES ($1, $2, 'demo', $3, 'audio/wav', 8192, $4, 20, 0, 15, 'ready', 'approved', '[]'::jsonb, false)
       RETURNING id`,
      [fx.artistBId, `Ploaie De Mai ${RUN_TAG}`, `test/indie-${RUN_TAG}.wav`, shaIndie],
    );
    const tPending = await m.query<{ id: string }>(
      `INSERT INTO tracks (
         artist_id, title, source_kind, storage_key, mime, size_bytes, sha256,
         duration_s, hook_start_s, hook_end_s, status, moderation, artist_tags, is_seed
       )
       VALUES ($1, $2, 'demo', $3, 'audio/wav', 8192, $4, 20, 0, 15, 'ready', 'pending', '[]'::jsonb, false)
       RETURNING id`,
      [fx.artistCId, `Piesa Neaprobată ${RUN_TAG}`, `test/pending-${RUN_TAG}.wav`, shaPending],
    );
    fx.trackHouseId = tHouse.rows[0]!.id;
    fx.trackIndieId = tIndie.rows[0]!.id;
    fx.trackPendingId = tPending.rows[0]!.id;
    cleanup.trackIds.push(fx.trackHouseId, fx.trackIndieId, fx.trackPendingId);

    // 3 extra approved tracks so we can test discovered>=5 & favorites>=3 cleanly
    for (let i = 1; i <= 3; i++) {
      const extra = await m.query<{ id: string }>(
        `INSERT INTO tracks (
           artist_id, title, source_kind, storage_key, mime, size_bytes, sha256,
           duration_s, hook_start_s, hook_end_s, status, moderation, is_seed
         )
         VALUES ($1, $2, 'demo', $3, 'audio/wav', 4096, $4, 20, 0, 15, 'ready', 'approved', false)
         RETURNING id`,
        [fx.artistCId, `Puls Extra ${i} ${RUN_TAG}`, `test/extra-${i}-${RUN_TAG}.wav`, shaHouse],
      );
      fx.extraTrackIds.push(extra.rows[0]!.id);
      cleanup.trackIds.push(extra.rows[0]!.id);
    }

    // Standalone platform link + upcoming concert on Artist A
    const linkRes = await m.query<{ id: string }>(
      `INSERT INTO artist_links (artist_id, track_id, platform, url, embed_url, title, author)
       VALUES ($1, NULL, 'youtube', $2, $3, $4, $5)
       RETURNING id`,
      [
        fx.artistAId,
        `https://youtube.com/watch?v=${RUN_TAG}01`,
        `https://www.youtube-nocookie.com/embed/${RUN_TAG}01`,
        `Live Session ${RUN_TAG}`,
        `Aurora Sintetic ${RUN_TAG}`,
      ],
    );
    fx.linkAId = linkRes.rows[0]!.id;

    const showRes = await m.query<{ id: string }>(
      `INSERT INTO artist_shows (artist_id, starts_on, city, venue, ticket_url)
       VALUES ($1, current_date + 10, 'Cluj-Napoca', 'Form Space', 'https://example.com/tickets')
       RETURNING id`,
      [fx.artistAId],
    );
    fx.showAId = showRes.rows[0]!.id;
  });

  beforeEach(() => {
    m.resetRateLimits();
  });

  afterAll(async () => {
    if (!m) return;
    try {
      if (cleanup.pollIds.length > 0) {
        await m.query('DELETE FROM break_polls WHERE id = ANY($1::uuid[])', [cleanup.pollIds]);
      }
      if (cleanup.voterIds.length > 0) {
        await m.query('DELETE FROM voters WHERE id = ANY($1::uuid[])', [cleanup.voterIds]);
      }
      if (cleanup.trackIds.length > 0) {
        await m.query('DELETE FROM tracks WHERE id = ANY($1::uuid[])', [cleanup.trackIds]);
      }
      if (cleanup.shas.length > 0) {
        await m.query('DELETE FROM analyses WHERE sha256 = ANY($1::text[])', [cleanup.shas]);
      }
      if (cleanup.artistIds.length > 0) {
        await m.query('DELETE FROM artists WHERE id = ANY($1::uuid[])', [cleanup.artistIds]);
      }
    } finally {
      await m.closePool();
    }
  });

  it('searches approved tracks, artists, tags, links, genre & mood while excluding pending tracks', async () => {
    // 1. Query by title/artist RUN_TAG finds approved tracks & links, NEVER pending track
    const qRes = await m.searchGet(makeReq('GET', `/api/search?q=${encodeURIComponent(RUN_TAG)}`));
    expect(qRes.status).toBe(200);
    const qJson = (await qRes.json()) as {
      artists: Array<{ id: string; name: string; songCount: number; followerCount: number; nextShow: { city: string } | null }>;
      tracks: Array<{ id: string; title: string; audioUrl: string | null }>;
      links: Array<{ id: string; title: string }>;
      saved: string[];
      following: string[];
    };

    const trackIds = qJson.tracks.map((t) => t.id);
    expect(trackIds).toContain(fx.trackHouseId);
    expect(trackIds).toContain(fx.trackIndieId);
    expect(trackIds).not.toContain(fx.trackPendingId);
    expect(qJson.links.some((l) => l.id === fx.linkAId)).toBe(true);

    const artistA = qJson.artists.find((a) => a.id === fx.artistAId);
    expect(artistA).toBeDefined();
    expect(artistA!.songCount).toBe(2); // 1 approved track + 1 standalone link
    expect(artistA!.nextShow?.city).toBe('Cluj-Napoca');

    const houseSong = qJson.tracks.find((t) => t.id === fx.trackHouseId);
    expect(houseSong?.audioUrl).toBeTruthy();

    // 2. Tag search matches artist_tags JSONB
    const tagRes = await m.searchGet(
      makeReq('GET', `/api/search?q=${encodeURIComponent(`tag-${RUN_TAG}`)}`),
    );
    const tagJson = (await tagRes.json()) as { tracks: Array<{ id: string }> };
    expect(tagJson.tracks.map((t) => t.id)).toEqual([fx.trackHouseId]);

    // 3. Exact genre + mood filters & type filter
    const genreRes = await m.searchGet(
      makeReq('GET', `/api/search?q=${encodeURIComponent(RUN_TAG)}&genre=house&mood=festiv&type=tracks`),
    );
    expect(genreRes.status).toBe(200);
    const genreJson = (await genreRes.json()) as {
      artists: unknown[];
      tracks: Array<{ id: string }>;
    };
    expect(genreJson.artists).toEqual([]);
    expect(genreJson.tracks.some((t) => t.id === fx.trackHouseId)).toBe(true);
    expect(genreJson.tracks.some((t) => t.id === fx.trackIndieId)).toBe(false);

    // 4. Invalid filter values return 400
    const badGenre = await m.searchGet(makeReq('GET', '/api/search?genre=invalid_genre'));
    expect(badGenre.status).toBe(400);
  });

  it('manages anonymous fan profile GET/PATCH and computes all 6 festival badges', async () => {
    // First GET issues hs_voter cookie and default profile
    const initRes = await m.fanProfileGet(makeReq('GET', '/api/fan/profile'));
    expect(initRes.status).toBe(200);
    const voterCookie = extractVoterCookie(initRes);
    const initJson = (await initRes.json()) as {
      voterId: string;
      shortId: string;
      kind: string;
      profile: { displayName: string | null; avatarColor: string; favoriteGenres: string[] };
      stats: {
        discovered: number;
        votes: number;
        favorites: number;
        breakWinsPredicted: number;
        playlistsCount: number;
        followingCount: number;
      };
      badges: Array<{ id: string; unlocked: boolean }>;
    };
    cleanup.voterIds.push(initJson.voterId);

    expect(initJson.shortId).toBe(initJson.voterId.slice(0, 4).toUpperCase());
    expect(initJson.profile).toEqual({
      displayName: null,
      avatarColor: 'pink',
      favoriteGenres: [],
    });
    expect(initJson.badges.every((b) => b.unlocked === false)).toBe(true);

    // PATCH anonymous cosmetics
    const patchRes = await m.fanProfilePatch(
      makeReq('PATCH', '/api/fan/profile', {
        cookie: voterCookie,
        body: {
          displayName: 'Fan Nocturn',
          avatarColor: 'cyan',
          favoriteGenres: ['house', 'indie_alternativ'],
        },
      }),
    );
    expect(patchRes.status).toBe(200);
    const patchJson = (await patchRes.json()) as typeof initJson;
    expect(patchJson.profile).toEqual({
      displayName: 'Fan Nocturn',
      avatarColor: 'cyan',
      favoriteGenres: ['house', 'indie_alternativ'],
    });

    // Reject > 3 genres or 1-char handle
    const badPatch = await m.fanProfilePatch(
      makeReq('PATCH', '/api/fan/profile', {
        cookie: voterCookie,
        body: { displayName: 'X' },
      }),
    );
    expect(badPatch.status).toBe(400);

    // Upgrade voter to 'ticket' kind in DB to test all 6 badges including live_stage & early_scout
    const ticketVoterRes = await m.query<{ id: string }>(
      `INSERT INTO voters (code_hash, kind) VALUES ($1, 'ticket') RETURNING id`,
      [m.saltedHash(`ticket-fan:${randomUUID()}`)],
    );
    const ticketVoterId = ticketVoterRes.rows[0]!.id;
    cleanup.voterIds.push(ticketVoterId);
    const ticketCookie = m
      .createVoterCookieHeader(ticketVoterId, 'ticket', makeReq('GET', '/api/fan/profile'))
      .split(';')[0]!;

    // 1) 5 qualified listens -> unlocks first_wave
    const fiveTracks = [fx.trackHouseId, fx.trackIndieId, ...fx.extraTrackIds];
    for (const tid of fiveTracks) {
      await m.query(
        `INSERT INTO listens (voter_id, track_id, data_origin, started_at, qualified_at, dropped_at_s, completed)
         VALUES ($1, $2, 'ticket', now() - interval '30 seconds', now() - interval '15 seconds', 15, true)`,
        [ticketVoterId, tid],
      );
    }
    await m.query(
      `INSERT INTO votes (voter_id, track_id, data_origin) VALUES ($1, $2, 'ticket')`,
      [ticketVoterId, fx.trackHouseId],
    );

    // 2) 3 favorites + 1 custom playlist -> unlocks taste_formed & curator
    const favId = await m.ensureFavorites(ticketVoterId);
    for (const tid of [fx.trackHouseId, fx.trackIndieId, fx.extraTrackIds[0]!]) {
      await m.query(
        'INSERT INTO playlist_items (playlist_id, track_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [favId, tid],
      );
    }
    await m.query(
      `INSERT INTO playlists (voter_id, name, is_favorites) VALUES ($1, 'Set De Seară', false)`,
      [ticketVoterId],
    );

    // 3) 3 followed artists -> unlocks supporter
    for (const aid of [fx.artistAId, fx.artistBId, fx.artistCId]) {
      await m.artistFollowPost(
        makeReq('POST', `/api/artists/${aid}/follow`, { cookie: ticketCookie }),
        { params: Promise.resolve({ id: aid }) },
      );
    }

    // 4) Active break poll vote + close with winner -> unlocks live_stage & early_scout
    const pollIns = await m.query<{ id: string }>(
      `INSERT INTO break_polls (
         stage_name, question, outgoing_vibe, incoming_vibe, status, duration_s,
         starts_at, ends_at
       )
       VALUES (
         'Scena Principala', 'Ce intră în pauză?', 'Trap', 'House', 'active', 120,
         now() - interval '10 seconds', now() + interval '110 seconds'
       )
       RETURNING id`,
      [],
    );
    const pollId = pollIns.rows[0]!.id;
    cleanup.pollIds.push(pollId);

    const opt1 = await m.query<{ id: string }>(
      `INSERT INTO break_poll_options (poll_id, track_id, slot_order, is_wildcard, ai_transition_note)
       VALUES ($1, $2, 1, false, 'Tranziție solară de seară')
       RETURNING id`,
      [pollId, fx.trackHouseId],
    );
    await m.query(
      `INSERT INTO break_poll_options (poll_id, track_id, slot_order, is_wildcard, ai_transition_note)
       VALUES ($1, $2, 2, false, 'Alternativ calm')`,
      [pollId, fx.trackIndieId],
    );
    await m.query(
      `INSERT INTO break_poll_votes (poll_id, option_id, voter_id) VALUES ($1, $2, $3)`,
      [pollId, opt1.rows[0]!.id, ticketVoterId],
    );
    await m.query(
      `UPDATE break_polls
          SET status = 'closed', winner_track_id = $2, closed_at = now()
        WHERE id = $1`,
      [pollId, fx.trackHouseId],
    );

    const fullRes = await m.fanProfileGet(
      makeReq('GET', '/api/fan/profile', { cookie: ticketCookie }),
    );
    expect(fullRes.status).toBe(200);
    const fullJson = (await fullRes.json()) as typeof initJson & {
      following: Array<{ id: string; nextShow: { city: string } | null }>;
    };

    expect(fullJson.stats).toEqual({
      discovered: 5,
      votes: 2, // 1 blind vote + 1 stage vote
      favorites: 3,
      breakWinsPredicted: 1,
      playlistsCount: 1,
      followingCount: 3,
    });
    expect(fullJson.badges).toEqual([
      { id: 'first_wave', unlocked: true },
      { id: 'taste_formed', unlocked: true },
      { id: 'live_stage', unlocked: true },
      { id: 'early_scout', unlocked: true },
      { id: 'curator', unlocked: true },
      { id: 'supporter', unlocked: true },
    ]);

    // Search endpoint also reflects saved Favorites & followed artists for this voter
    const searchWithVoter = await m.searchGet(
      makeReq('GET', `/api/search?q=${encodeURIComponent(RUN_TAG)}`, { cookie: ticketCookie }),
    );
    const searchVoterJson = (await searchWithVoter.json()) as {
      saved: string[];
      following: string[];
    };
    expect(searchVoterJson.saved).toContain(fx.trackHouseId);
    expect(searchVoterJson.following).toContain(fx.artistAId);
  });

  it('deduplicates play_history within 60s, rejects pending tracks, and caps per-voter rows at 50', async () => {
    const profRes = await m.fanProfileGet(makeReq('GET', '/api/fan/profile'));
    const cookie = extractVoterCookie(profRes);
    const { voterId } = (await profRes.json()) as { voterId: string };
    cleanup.voterIds.push(voterId);

    // Pending/unapproved track is rejected with 404
    const pendingPlay = await m.fanHistoryPost(
      makeReq('POST', '/api/fan/history', {
        cookie,
        body: { trackId: fx.trackPendingId },
      }),
    );
    expect(pendingPlay.status).toBe(404);

    // First play of approved track succeeds
    const play1 = await m.fanHistoryPost(
      makeReq('POST', '/api/fan/history', {
        cookie,
        body: { trackId: fx.trackHouseId },
      }),
    );
    expect(play1.status).toBe(200);
    expect(await play1.json()).toEqual({ ok: true, recorded: true });

    // Immediate repeat play within 60s is deduplicated
    const play2 = await m.fanHistoryPost(
      makeReq('POST', '/api/fan/history', {
        cookie,
        body: { trackId: fx.trackHouseId },
      }),
    );
    expect(play2.status).toBe(200);
    expect(await play2.json()).toEqual({ ok: true, recorded: false });

    // Seed 52 older play_history rows (> 60s ago) and record 1 fresh link play -> capped to 50 rows
    await m.query(
      `INSERT INTO play_history (voter_id, track_id, played_at)
       SELECT $1, $2, now() - ((g + 2) * interval '2 minutes')
         FROM generate_series(1, 52) AS g`,
      [voterId, fx.trackIndieId],
    );

    const playLink = await m.fanHistoryPost(
      makeReq('POST', '/api/fan/history', {
        cookie,
        body: { linkId: fx.linkAId },
      }),
    );
    expect(playLink.status).toBe(200);
    expect(await playLink.json()).toEqual({ ok: true, recorded: true });

    const countRes = await m.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM play_history WHERE voter_id = $1',
      [voterId],
    );
    expect(countRes.rows[0]?.n).toBe(50);

    // Profile recentPlays returns distinct signed playable items ordered newest first
    const afterProf = await m.fanProfileGet(makeReq('GET', '/api/fan/profile', { cookie }));
    const afterJson = (await afterProf.json()) as {
      recentPlays: Array<{ kind: string; id: string }>;
    };
    expect(afterJson.recentPlays[0]).toMatchObject({ kind: 'link', id: fx.linkAId });
    expect(afterJson.recentPlays.some((p) => p.kind === 'track' && p.id === fx.trackHouseId)).toBe(
      true,
    );
    expect(afterJson.recentPlays.length).toBeLessThanOrEqual(12);
  });

  it('follows/unfollows artists idempotently and merges followed artists + concerts into GET /api/lineup', async () => {
    // Unknown artist UUID returns 404
    const missingFollow = await m.artistFollowPost(
      makeReq('POST', `/api/artists/${randomUUID()}/follow`),
      { params: Promise.resolve({ id: randomUUID() }) },
    );
    expect(missingFollow.status).toBe(404);

    // Create fresh fan who saves Artist B's track (not followed) and follows Artist A (no saved tracks)
    const profRes = await m.fanProfileGet(makeReq('GET', '/api/fan/profile'));
    const cookie = extractVoterCookie(profRes);
    const { voterId } = (await profRes.json()) as { voterId: string };
    cleanup.voterIds.push(voterId);

    const favId = await m.ensureFavorites(voterId);
    await m.query(
      'INSERT INTO playlist_items (playlist_id, track_id) VALUES ($1, $2)',
      [favId, fx.trackIndieId],
    );

    // Baseline follower count on Artist A (may already include earlier test voter)
    const f1 = await m.artistFollowPost(
      makeReq('POST', `/api/artists/${fx.artistAId}/follow`, { cookie }),
      { params: Promise.resolve({ id: fx.artistAId }) },
    );
    expect(f1.status).toBe(200);
    const f1Json = (await f1.json()) as { following: boolean; followerCount: number };
    expect(f1Json.following).toBe(true);

    // Repeat POST is idempotent (same followerCount)
    const f2 = await m.artistFollowPost(
      makeReq('POST', `/api/artists/${fx.artistAId}/follow`, { cookie }),
      { params: Promise.resolve({ id: fx.artistAId }) },
    );
    const f2Json = (await f2.json()) as { following: boolean; followerCount: number };
    expect(f2Json.followerCount).toBe(f1Json.followerCount);

    // GET /api/lineup merges saved-song Artist B AND followed Artist A + Artist A's upcoming concert
    const lineupRes = await m.lineupGet(makeReq('GET', '/api/lineup', { cookie }));
    expect(lineupRes.status).toBe(200);
    const lineupJson = (await lineupRes.json()) as {
      artists: Array<{ id: string; name: string; songs: number; shows: number; following?: boolean }>;
      shows: Array<{ id: string; artistId: string; city: string }>;
    };

    const lineupArtistIds = lineupJson.artists.map((a) => a.id);
    expect(lineupArtistIds).toContain(fx.artistAId);
    expect(lineupArtistIds).toContain(fx.artistBId);
    expect(lineupJson.shows.some((s) => s.id === fx.showAId && s.artistId === fx.artistAId)).toBe(
      true,
    );

    // DELETE unfollows Artist A and removes Artist A from personal lineup (since 0 songs saved for Artist A)
    const unfollowRes = await m.artistFollowDelete(
      makeReq('DELETE', `/api/artists/${fx.artistAId}/follow`, { cookie }),
      { params: Promise.resolve({ id: fx.artistAId }) },
    );
    expect(unfollowRes.status).toBe(200);
    const unfollowJson = (await unfollowRes.json()) as {
      following: boolean;
      followerCount: number;
    };
    expect(unfollowJson.following).toBe(false);
    expect(unfollowJson.followerCount).toBe(f1Json.followerCount - 1);

    const lineupAfter = await m.lineupGet(makeReq('GET', '/api/lineup', { cookie }));
    const lineupAfterJson = (await lineupAfter.json()) as typeof lineupJson;
    expect(lineupAfterJson.artists.map((a) => a.id)).toEqual([fx.artistBId]);
  });
});
