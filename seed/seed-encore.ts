/**
 * Encore seed extras (100% Art. 9.1 fictional Romanian venues, festival, catalog needs,
 * QR tracking zones + sample scans, and initial artist follows).
 *
 * Every function is idempotent so repeated `runSeed()` invocations preserve live_room/ticket
 * data without duplicating seed records.
 */
import type { PoolClient } from 'pg';
import { saltedHash } from '../server/security/hash';
import { DEFAULT_CATALOG_GAPS, type BreakStageName } from '../shared/taxonomy';

type Queryable = Pick<PoolClient, 'query'>;
type Show = [artist: string, daysAhead: number, city: string, venue: string, ticket: string | null];

const FESTIVAL_STAGE = 'Festivalul de Vară · Scena Encore';

const SHOWS: readonly Show[] = [
  ['Daria Prisma', 9, 'București', 'Hala Nord', null],
  ['Daria Prisma', 63, 'Constanța', FESTIVAL_STAGE, null],
  ['Sora Nocturnă', 16, 'Cluj-Napoca', 'Curtea Electrică', null],
  ['Sora Nocturnă', 62, 'Constanța', FESTIVAL_STAGE, null],
  ['Kardo 04', 6, 'București', 'Atelier Sunet', null],
  ['Kardo 04', 34, 'Iași', 'Depoul de Seară', null],
  ['Nordul Gri', 21, 'Timișoara', 'Uzina de Frecvențe', null],
  ['Vasile Cadru', 27, 'Brașov', 'Casa Ritmului', null],
  ['Linia de Nord', 12, 'București', 'Grădina de Beton', null],
  ['Marea Electrică', 41, 'Constanța', 'Terasa Apus', null],
  ['Marea Electrică', 64, 'Constanța', FESTIVAL_STAGE, null],
  ['Stator IX', 19, 'Cluj-Napoca', 'Subsolul de Sticlă', null],
  ['Ritm de Cartier', 4, 'București', 'Pavilionul 7', null],
  ['Ritm de Cartier', 48, 'Craiova', 'Hala Sud', null],
  ['Zori de Plai', 25, 'Sibiu', 'Curtea Veche Audio', null],
  ['Voltaj Brut', 14, 'Timișoara', 'Atelierul de Bas', null],
  ['Helios Modul', 30, 'București', 'Scena Atelier', null],
  ['Orizont Difuz', 38, 'Iași', 'Camera de Ecou', null],
  ['Mina Velur', 11, 'București', 'Sala de Lumină', null],
  ['Mina Velur', 65, 'Constanța', FESTIVAL_STAGE, null],
  ['Ecou de Seară', 23, 'Oradea', 'Galeria de Seară', null],
  ['Puls Rapid', 8, 'Cluj-Napoca', 'Clubul de Casete', null],
];

interface SeedQrZone {
  code: string;
  label: string;
  target: 'vote' | 'break' | 'pass' | 'demo_claim';
  stageName: BreakStageName | null;
  scanCount: number;
  uniqueDevices: number;
  deviceOffset: number;
}

const DEFAULT_QR_ZONES: readonly SeedQrZone[] = [
  { code: 'stand', label: 'Stand Encore', target: 'vote', stageName: null, scanCount: 18, uniqueDevices: 12, deviceOffset: 0 },
  { code: 'scena-principala', label: 'Scena Principală', target: 'break', stageName: 'Scena Principala', scanCount: 14, uniqueDevices: 10, deviceOffset: 6 },
  { code: 'scena-apus', label: 'Scena Apus', target: 'break', stageName: 'Scena Apus', scanCount: 8, uniqueDevices: 6, deviceOffset: 14 },
  { code: 'scena-noapte', label: 'Scena Noapte', target: 'break', stageName: 'Scena Noapte', scanCount: 6, uniqueDevices: 5, deviceOffset: 20 },
];

/** Deterministic follow targets (sums to 18 follows across seeded voters & artists). */
const ARTIST_FOLLOW_COUNTS: readonly [stageName: string, count: number][] = [
  ['Daria Prisma', 4],
  ['Sora Nocturnă', 3],
  ['Marea Electrică', 3],
  ['Kardo 04', 2],
  ['Linia de Nord', 2],
  ['Mina Velur', 2],
  ['Puls Rapid', 1],
  ['Vasile Cadru', 1],
];

/** Clean fictional social links per seeded artist (100% Art. 9.1 compliant, zero real people/brands). */
const SEED_ARTIST_SOCIAL_LINKS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'Sora Nocturnă': {
    instagram: 'https://instagram.com/sora.nocturna.music',
    spotify: 'https://open.spotify.com/artist/soranocturna-demo',
    youtube: 'https://youtube.com/@soranocturnamusic',
  },
  'Kardo 04': {
    instagram: 'https://instagram.com/kardo04.beats',
    soundcloud: 'https://soundcloud.com/kardo04-beats',
    youtube: 'https://youtube.com/@kardo04beats',
  },
  'Nordul Gri': {
    instagram: 'https://instagram.com/nordul.gri.audio',
    soundcloud: 'https://soundcloud.com/nordulgri-audio',
  },
  'Vasile Cadru': {
    instagram: 'https://instagram.com/vasile.cadru.beats',
    spotify: 'https://open.spotify.com/artist/vasilecadru-demo',
    soundcloud: 'https://soundcloud.com/vasilecadru',
  },
  'Daria Prisma': {
    instagram: 'https://instagram.com/daria.prisma.music',
    spotify: 'https://open.spotify.com/artist/dariaprisma-demo',
    youtube: 'https://youtube.com/@dariaprismamusic',
    tiktok: 'https://tiktok.com/@daria.prisma.music',
  },
  'Linia de Nord': {
    instagram: 'https://instagram.com/liniadenord.music',
    spotify: 'https://open.spotify.com/artist/liniadenord-demo',
    youtube: 'https://youtube.com/@liniadenordmusic',
  },
  'Marea Electrică': {
    instagram: 'https://instagram.com/marea.electrica.live',
    spotify: 'https://open.spotify.com/artist/marea-electrica-demo',
    soundcloud: 'https://soundcloud.com/marea-electrica-live',
  },
  'Stator IX': {
    instagram: 'https://instagram.com/stator.ix.live',
    soundcloud: 'https://soundcloud.com/stator-ix-live',
    youtube: 'https://youtube.com/@statorixlive',
  },
  'Ritm de Cartier': {
    instagram: 'https://instagram.com/ritmdecartier.music',
    tiktok: 'https://tiktok.com/@ritmdecartier.music',
    youtube: 'https://youtube.com/@ritmdecartiermusic',
  },
  'Zori de Plai': {
    instagram: 'https://instagram.com/zorideplai.music',
    spotify: 'https://open.spotify.com/artist/zorideplai-demo',
    youtube: 'https://youtube.com/@zorideplaimusic',
  },
  'Voltaj Brut': {
    instagram: 'https://instagram.com/voltajbrut.audio',
    youtube: 'https://youtube.com/@voltajbrutaudio',
    soundcloud: 'https://soundcloud.com/voltajbrut-audio',
  },
  'Helios Modul': {
    instagram: 'https://instagram.com/helios.modul.synth',
    spotify: 'https://open.spotify.com/artist/heliosmodul-demo',
    soundcloud: 'https://soundcloud.com/helios-modul',
  },
  'Orizont Difuz': {
    instagram: 'https://instagram.com/orizont.difuz.ambient',
    soundcloud: 'https://soundcloud.com/orizont-difuz',
  },
  'Mina Velur': {
    instagram: 'https://instagram.com/mina.velur.music',
    spotify: 'https://open.spotify.com/artist/minavelur-demo',
    tiktok: 'https://tiktok.com/@mina.velur.music',
  },
  'Ecou de Seară': {
    instagram: 'https://instagram.com/ecoudeseara.music',
    spotify: 'https://open.spotify.com/artist/ecoudeseara-demo',
    youtube: 'https://youtube.com/@ecoudesearamusic',
  },
  'Puls Rapid': {
    instagram: 'https://instagram.com/pulsrapid.dnb',
    soundcloud: 'https://soundcloud.com/pulsrapid-dnb',
    youtube: 'https://youtube.com/@pulsrapiddnb',
  },
};

export const SEED_SHOW_COUNT = SHOWS.length;
export const SEED_QR_CODES_COUNT = DEFAULT_QR_ZONES.length;
export const SEED_ARTIST_FOLLOWS_COUNT = ARTIST_FOLLOW_COUNTS.reduce((sum, [, c]) => sum + c, 0);

async function tableExists(client: Queryable, tableName: string): Promise<boolean> {
  const res = await client.query<{ reg: string | null }>('SELECT to_regclass($1)::text AS reg', [
    `public.${tableName}`,
  ]);
  return Boolean(res.rows[0]?.reg);
}

async function seedCatalogNeeds(client: Queryable): Promise<number> {
  if (!(await tableExists(client, 'catalog_needs'))) return 0;
  let inserted = 0;
  for (let idx = 0; idx < DEFAULT_CATALOG_GAPS.length; idx += 1) {
    const gap = DEFAULT_CATALOG_GAPS[idx]!;
    const res = await client.query(
      `INSERT INTO catalog_needs (
         id, label, genres, languages, vocals, moods, urgent, hidden, sort_order, updated_by
       )
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, false, $8, 'seed')
       ON CONFLICT (id) DO NOTHING`,
      [
        gap.id,
        gap.label,
        JSON.stringify(gap.genres),
        JSON.stringify(gap.languages),
        JSON.stringify(gap.vocals),
        JSON.stringify(gap.moods),
        gap.priority === 'high',
        idx,
      ],
    );
    inserted += res.rowCount ?? 0;
  }
  return inserted;
}

async function seedQrCodesAndScans(client: Queryable): Promise<{ codes: number; scans: number }> {
  if (!(await tableExists(client, 'qr_codes')) || !(await tableExists(client, 'qr_scans'))) {
    return { codes: 0, scans: 0 };
  }

  let codesInserted = 0;
  for (const zone of DEFAULT_QR_ZONES) {
    const res = await client.query(
      `INSERT INTO qr_codes (code, label, target, stage_name, active)
       VALUES ($1, $2, $3, $4, true)
       ON CONFLICT (code) DO NOTHING`,
      [zone.code, zone.label, zone.target, zone.stageName],
    );
    codesInserted += res.rowCount ?? 0;
  }

  const qrRows = await client.query<{ id: string; code: string }>(
    'SELECT id, code FROM qr_codes WHERE code = ANY($1::text[])',
    [DEFAULT_QR_ZONES.map((z) => z.code)],
  );
  const qrIdByCode = new Map(qrRows.rows.map((r) => [r.code, r.id]));

  // Deterministic salted device hashes (Art. 9.5 zero PII); clean only seed scans so live scans survive re-seed.
  const seedDeviceHashes = Array.from({ length: 30 }, (_, i) =>
    saltedHash(`seed-qr-device-${String(i + 1).padStart(3, '0')}`),
  );
  await client.query('DELETE FROM qr_scans WHERE device_hash = ANY($1::text[])', [seedDeviceHashes]);

  let scansInserted = 0;
  for (let zIdx = 0; zIdx < DEFAULT_QR_ZONES.length; zIdx += 1) {
    const zone = DEFAULT_QR_ZONES[zIdx]!;
    const qrId = qrIdByCode.get(zone.code);
    if (!qrId) continue;

    for (let i = 0; i < zone.scanCount; i += 1) {
      const deviceIdx = (zone.deviceOffset + (i % zone.uniqueDevices)) % seedDeviceHashes.length;
      const deviceHash = seedDeviceHashes[deviceIdx]!;
      const minutesAgo = 6 + ((zIdx * 19 + i * 9) % 165);
      const res = await client.query(
        `INSERT INTO qr_scans (qr_id, device_hash, scanned_at)
         VALUES ($1, $2, now() - make_interval(mins => $3::int))`,
        [qrId, deviceHash, minutesAgo],
      );
      scansInserted += res.rowCount ?? 0;
    }
  }

  return { codes: codesInserted, scans: scansInserted };
}

async function seedArtistFollows(client: Queryable): Promise<number> {
  if (!(await tableExists(client, 'artist_follows'))) return 0;

  const [votersRes, artistsRes] = await Promise.all([
    client.query<{ id: string }>(`SELECT id FROM voters WHERE kind = 'seed' ORDER BY code_hash`),
    client.query<{ id: string; stage_name: string }>(
      `SELECT id, stage_name FROM artists WHERE is_seed = true ORDER BY created_at, stage_name`,
    ),
  ]);
  const voters = votersRes.rows.map((r) => r.id);
  if (voters.length === 0 || artistsRes.rows.length === 0) return 0;

  const artistIdByName = new Map(artistsRes.rows.map((r) => [r.stage_name, r.id]));
  let inserted = 0;
  let cursor = 0;

  for (const [stageName, count] of ARTIST_FOLLOW_COUNTS) {
    const artistId = artistIdByName.get(stageName);
    if (!artistId) continue;
    for (let i = 0; i < count; i += 1) {
      const voterId = voters[(cursor * 3 + i) % voters.length];
      cursor += 1;
      if (!voterId) continue;
      const minutesAgo = 15 + ((cursor * 11) % 150);
      const res = await client.query(
        `INSERT INTO artist_follows (voter_id, artist_id, created_at)
         VALUES ($1, $2, now() - make_interval(mins => $3::int))
         ON CONFLICT (voter_id, artist_id) DO NOTHING`,
        [voterId, artistId, minutesAgo],
      );
      inserted += res.rowCount ?? 0;
    }
  }
  return inserted;
}

async function columnExists(
  client: Queryable,
  tableName: string,
  columnName: string,
): Promise<boolean> {
  const res = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = $1
          AND column_name = $2
     ) AS exists`,
    [tableName, columnName],
  );
  return Boolean(res.rows[0]?.exists);
}

async function seedArtistSocialLinks(client: Queryable): Promise<number> {
  if (!(await columnExists(client, 'artists', 'social_links'))) return 0;
  let updated = 0;
  for (const [stageName, links] of Object.entries(SEED_ARTIST_SOCIAL_LINKS)) {
    const res = await client.query(
      `UPDATE artists
          SET social_links = $2::jsonb
        WHERE is_seed = true
          AND stage_name = $1`,
      [stageName, JSON.stringify(links)],
    );
    updated += res.rowCount ?? 0;
  }
  return updated;
}

export async function seedEncoreShows(client: Queryable): Promise<number> {
  let showsInserted = 0;
  for (const [artist, daysAhead, city, venue, ticket] of SHOWS) {
    const r = await client.query(
      `INSERT INTO artist_shows (artist_id, starts_on, city, venue, ticket_url)
       SELECT a.id, current_date + $2::int, $3, $4, $5
         FROM artists a WHERE a.stage_name = $1
        ORDER BY a.created_at LIMIT 1`,
      [artist, daysAhead, city, venue, ticket],
    );
    showsInserted += r.rowCount ?? 0;
  }

  await seedArtistSocialLinks(client);
  await seedCatalogNeeds(client);
  await seedQrCodesAndScans(client);
  await seedArtistFollows(client);

  return showsInserted;
}
