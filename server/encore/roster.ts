/**
 * Label Workspace domain services:
 * - Server-persisted Catalog Needs (`catalog_needs`) seeded from `DEFAULT_CATALOG_GAPS`
 * - Artist Roster (`artist_roster`) with `artists.is_signed` synchronization
 * - Internal Label Artist Notes (`artist_notes`)
 */
import { randomBytes } from 'node:crypto';
import { query, withTransaction } from '@/server/db/client';
import { appendAuditLog, isUuid } from '@/server/db/queries';
import { mediaUrl } from '@/server/encore/common';
import { HttpError } from '@/server/encore/http';
import {
  ArtistNoteSchema,
  ArtistRosterStatusSchema,
  CatalogNeedSchema,
  type ArtistNote,
  type ArtistRosterStatus,
  type CatalogNeed,
} from '@/shared/contracts';
import {
  DEFAULT_CATALOG_GAPS,
  type Genre,
  type Language,
  type Mood,
  type VocalType,
} from '@/shared/taxonomy';
import { wilsonLowerBound } from '@/shared/wilson';

/* -------------------------------------------------------------------------- */
/* 1. Catalog Needs (`catalog_needs`)                                         */
/* -------------------------------------------------------------------------- */

const NEED_ID_RE = /^[a-z0-9_-]{2,64}$/;

interface CatalogNeedRow {
  id: string;
  label: string;
  genres: unknown;
  languages: unknown;
  vocals: unknown;
  moods: unknown;
  urgent: boolean;
  hidden: boolean;
  sort_order: number;
  updated_at: Date;
  updated_by: string;
}

function slugifyNeedId(label: string): string {
  const base = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[ăâ]/gi, 'a')
    .replace(/î/gi, 'i')
    .replace(/[șş]/gi, 's')
    .replace(/[țţ]/gi, 't')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 44);

  const suffix = randomBytes(2).toString('hex');
  return `need-${base || 'custom'}-${suffix}`.slice(0, 64);
}

function rowToCatalogNeed(row: CatalogNeedRow): CatalogNeed {
  return CatalogNeedSchema.parse({
    id: row.id,
    label: row.label,
    genres: Array.isArray(row.genres) ? (row.genres as Genre[]) : [],
    languages: Array.isArray(row.languages) ? (row.languages as Language[]) : [],
    vocals: Array.isArray(row.vocals) ? (row.vocals as VocalType[]) : [],
    moods: Array.isArray(row.moods) ? (row.moods as Mood[]) : [],
    urgent: Boolean(row.urgent),
    hidden: Boolean(row.hidden),
    sortOrder: Number(row.sort_order ?? 0),
    updatedAt: row.updated_at.toISOString(),
    updatedBy: row.updated_by,
  });
}

export async function ensureDefaultCatalogNeeds(): Promise<void> {
  const countRes = await query<{ n: number }>('SELECT count(*)::int AS n FROM catalog_needs', []);
  if (Number(countRes.rows[0]?.n ?? 0) > 0) {
    return;
  }

  const deletedBefore = await query<{ touched: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM audit_log WHERE target_type = 'catalog_need' AND action = 'catalog_need.delete'
     ) AS touched`,
    [],
  );
  if (deletedBefore.rows[0]?.touched) {
    return;
  }

  for (let i = 0; i < DEFAULT_CATALOG_GAPS.length; i++) {
    const gap = DEFAULT_CATALOG_GAPS[i]!;
    await query(
      `INSERT INTO catalog_needs (
         id, label, genres, languages, vocals, moods, urgent, hidden, sort_order, updated_by
       )
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9, 'system')
       ON CONFLICT (id) DO NOTHING`,
      [
        gap.id,
        gap.label,
        JSON.stringify(gap.genres),
        JSON.stringify(gap.languages),
        JSON.stringify(gap.vocals),
        JSON.stringify(gap.moods),
        gap.priority === 'high',
        !gap.active,
        i,
      ],
    );
  }
}

export async function listCatalogNeeds(): Promise<CatalogNeed[]> {
  await ensureDefaultCatalogNeeds();
  const res = await query<CatalogNeedRow>(
    `SELECT id, label, genres, languages, vocals, moods, urgent, hidden, sort_order, updated_at, updated_by
       FROM catalog_needs
      ORDER BY urgent DESC, sort_order ASC, updated_at ASC`,
    [],
  );
  return res.rows.map(rowToCatalogNeed);
}

export interface UpsertCatalogNeedInput {
  id?: string;
  label: string;
  genres?: Genre[];
  languages?: Language[];
  vocals?: VocalType[];
  moods?: Mood[];
  urgent?: boolean;
  hidden?: boolean;
  sortOrder?: number;
}

export async function upsertCatalogNeed(
  input: UpsertCatalogNeedInput,
  actor = 'label',
): Promise<CatalogNeed> {
  await ensureDefaultCatalogNeeds();

  const label = input.label.trim();
  if (label.length < 3 || label.length > 140) {
    throw new HttpError(400, 'Titlul nevoii trebuie să aibă între 3 și 140 de caractere.');
  }

  const id = input.id?.trim() ? input.id.trim().toLowerCase() : slugifyNeedId(label);
  if (!NEED_ID_RE.test(id)) {
    throw new HttpError(400, 'Identificator nevoie invalid.');
  }

  const genres = input.genres ?? [];
  const languages = input.languages ?? [];
  const vocals = input.vocals ?? [];
  const moods = input.moods ?? [];
  const urgent = Boolean(input.urgent ?? false);
  const hidden = Boolean(input.hidden ?? false);
  const sortOrder = Number.isInteger(input.sortOrder) ? Number(input.sortOrder) : 0;

  const row = await withTransaction(async (client) => {
    const res = await client.query<CatalogNeedRow>(
      `INSERT INTO catalog_needs (
         id, label, genres, languages, vocals, moods, urgent, hidden, sort_order, updated_at, updated_by
       )
       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9, now(), $10)
       ON CONFLICT (id) DO UPDATE
         SET label      = EXCLUDED.label,
             genres     = EXCLUDED.genres,
             languages  = EXCLUDED.languages,
             vocals     = EXCLUDED.vocals,
             moods      = EXCLUDED.moods,
             urgent     = EXCLUDED.urgent,
             hidden     = EXCLUDED.hidden,
             sort_order = EXCLUDED.sort_order,
             updated_at = now(),
             updated_by = EXCLUDED.updated_by
       RETURNING id, label, genres, languages, vocals, moods, urgent, hidden, sort_order, updated_at, updated_by`,
      [
        id,
        label,
        JSON.stringify(genres),
        JSON.stringify(languages),
        JSON.stringify(vocals),
        JSON.stringify(moods),
        urgent,
        hidden,
        sortOrder,
        actor,
      ],
    );
    const saved = res.rows[0];
    if (!saved) throw new Error('catalog_needs upsert returned no row');

    await appendAuditLog(
      {
        actor,
        action: 'catalog_need.upsert',
        targetType: 'catalog_need',
        targetId: saved.id,
        details: {
          label: saved.label,
          urgent: saved.urgent,
          hidden: saved.hidden,
        },
      },
      client,
    );
    return saved;
  });

  return rowToCatalogNeed(row);
}

export async function deleteCatalogNeed(
  id: string,
  actor = 'label',
): Promise<{ deleted: true; id: string }> {
  const cleanId = (id ?? '').trim().toLowerCase();
  if (!NEED_ID_RE.test(cleanId)) {
    throw new HttpError(400, 'Identificator nevoie invalid.');
  }

  await ensureDefaultCatalogNeeds();

  await withTransaction(async (client) => {
    const del = await client.query<{ id: string }>(
      'DELETE FROM catalog_needs WHERE id = $1 RETURNING id',
      [cleanId],
    );
    if (del.rows.length === 0) {
      throw new HttpError(404, 'Nevoia de catalog nu a fost găsită.');
    }

    await appendAuditLog(
      {
        actor,
        action: 'catalog_need.delete',
        targetType: 'catalog_need',
        targetId: cleanId,
        details: {},
      },
      client,
    );
  });

  return { deleted: true, id: cleanId };
}

/* -------------------------------------------------------------------------- */
/* 2. Artist Roster (`artist_roster`) & Notes (`artist_notes`)                */
/* -------------------------------------------------------------------------- */

export interface RosterBestTrack {
  trackId: string;
  title: string;
  votes: number;
  qualifiedListens: number;
  wilsonScore: number;
}

export interface RosterArtistEntry {
  artistId: string;
  stageName: string;
  bio: string;
  avatarUrl: string | null;
  isSigned: boolean;
  visibleToAr: boolean;
  status: ArtistRosterStatus;
  trackCount: number;
  approvedCount: number;
  followerCount: number;
  bestTrack: RosterBestTrack | null;
  topTrack: RosterBestTrack | null;
  latestNote: ArtistNote | null;
  notes: ArtistNote[];
  updatedAt: string;
}

interface RosterArtistSqlRow {
  id: string;
  stage_name: string;
  bio: string | null;
  avatar_key: string | null;
  is_signed: boolean;
  visible_to_ar: boolean;
  created_at: Date;
  roster_status: ArtistRosterStatus | null;
  roster_updated_at: Date | null;
  follower_count: number;
}

interface RosterTrackSqlRow {
  id: string;
  artist_id: string;
  title: string;
  status: string;
  moderation: string;
  created_at: Date;
  qualified: number;
  votes: number;
}

interface ArtistNoteSqlRow {
  id: string | number;
  artist_id: string;
  body: string;
  author: string;
  created_at: Date;
}

const GENERIC_LABEL_ACTORS = new Set([
  '',
  'demo-ar',
  'ar-demo',
  'demo ar',
  'demo a&r',
  'dashboard',
  'label',
]);

/** Normalizes generic/internal demo dashboard actor labels to clean Romanian UI copy. */
export function normalizeLabelActor(actor: string | null | undefined): string {
  const trimmed = (actor ?? '').trim();
  const key = trimmed.toLowerCase().replace(/\s+/g, ' ');
  if (GENERIC_LABEL_ACTORS.has(key)) {
    return 'Echipa Label';
  }
  return trimmed;
}

function rowToArtistNote(row: ArtistNoteSqlRow): ArtistNote {
  return ArtistNoteSchema.parse({
    id: Number(row.id),
    artistId: row.artist_id,
    body: row.body,
    author: normalizeLabelActor(row.author),
    createdAt: row.created_at.toISOString(),
  });
}

export async function listRoster(
  statusFilter?: ArtistRosterStatus,
): Promise<RosterArtistEntry[]> {
  if (statusFilter !== undefined) {
    const parsed = ArtistRosterStatusSchema.safeParse(statusFilter);
    if (!parsed.success) {
      throw new HttpError(400, 'Filtru de stare invalid.');
    }
  }

  const artistsRes = await query<RosterArtistSqlRow>(
    `SELECT
       a.id,
       a.stage_name,
       a.bio,
       a.avatar_key,
       a.is_signed,
       a.visible_to_ar,
       a.created_at,
       ar.status     AS roster_status,
       ar.updated_at AS roster_updated_at,
       (SELECT count(*)::int FROM artist_follows af WHERE af.artist_id = a.id) AS follower_count
     FROM artists a
     LEFT JOIN artist_roster ar ON ar.artist_id = a.id
     WHERE a.visible_to_ar = true
       AND ($1::text IS NULL OR COALESCE(ar.status, 'new') = $1)
     ORDER BY COALESCE(ar.updated_at, a.created_at) DESC, a.stage_name ASC`,
    [statusFilter ?? null],
  );

  if (artistsRes.rows.length === 0) {
    return [];
  }

  const artistIds = artistsRes.rows.map((a) => a.id);

  const [tracksRes, notesRes] = await Promise.all([
    query<RosterTrackSqlRow>(
      `SELECT
         t.id,
         t.artist_id,
         t.title,
         t.status,
         t.moderation,
         t.created_at,
         (SELECT count(*)::int FROM listens l WHERE l.track_id = t.id AND l.qualified_at IS NOT NULL) AS qualified,
         (SELECT count(*)::int FROM votes v WHERE v.track_id = t.id) AS votes
       FROM tracks t
       WHERE t.artist_id = ANY($1::uuid[])`,
      [artistIds],
    ),
    query<ArtistNoteSqlRow>(
      `SELECT id, artist_id, body, author, created_at
         FROM (
           SELECT id, artist_id, body, author, created_at,
                  row_number() OVER (PARTITION BY artist_id ORDER BY created_at DESC, id DESC) AS rn
             FROM artist_notes
            WHERE artist_id = ANY($1::uuid[])
         ) ranked
        WHERE rn <= 20
        ORDER BY artist_id, created_at DESC, id DESC`,
      [artistIds],
    ),
  ]);

  const tracksByArtist = new Map<string, RosterTrackSqlRow[]>();
  for (const t of tracksRes.rows) {
    const list = tracksByArtist.get(t.artist_id);
    if (list) list.push(t);
    else tracksByArtist.set(t.artist_id, [t]);
  }

  const notesByArtist = new Map<string, ArtistNote[]>();
  for (const n of notesRes.rows) {
    const parsed = rowToArtistNote(n);
    const list = notesByArtist.get(n.artist_id);
    if (list) list.push(parsed);
    else notesByArtist.set(n.artist_id, [parsed]);
  }

  return Promise.all(
    artistsRes.rows.map(async (a) => {
      const artistTracks = tracksByArtist.get(a.id) ?? [];
      const approvedCount = artistTracks.filter(
        (t) => t.status === 'ready' && t.moderation === 'approved',
      ).length;

      let bestTrack: RosterBestTrack | null = null;
      const readyTracks = artistTracks.filter((t) => t.status === 'ready');
      const candidates = readyTracks.length > 0 ? readyTracks : artistTracks;
      if (candidates.length > 0) {
        const scored = candidates
          .map((t) => {
            const qualified = Math.max(0, Number(t.qualified ?? 0));
            const votes = Math.min(qualified, Math.max(0, Number(t.votes ?? 0)));
            const wilsonScore = Number(wilsonLowerBound(votes, qualified).toFixed(4));
            return { t, qualified, votes, wilsonScore };
          })
          .sort(
            (x, y) =>
              y.wilsonScore - x.wilsonScore ||
              y.votes - x.votes ||
              y.qualified - x.qualified ||
              y.t.created_at.getTime() - x.t.created_at.getTime(),
          );
        const top = scored[0]!;
        bestTrack = {
          trackId: top.t.id,
          title: top.t.title,
          votes: top.votes,
          qualifiedListens: top.qualified,
          wilsonScore: top.wilsonScore,
        };
      }

      const notes = notesByArtist.get(a.id) ?? [];
      const status: ArtistRosterStatus = a.roster_status ?? 'new';

      return {
        artistId: a.id,
        stageName: a.stage_name,
        bio: a.bio ?? '',
        avatarUrl: await mediaUrl(a.avatar_key),
        isSigned: a.is_signed,
        visibleToAr: a.visible_to_ar,
        status,
        trackCount: artistTracks.length,
        approvedCount,
        followerCount: Number(a.follower_count ?? 0),
        bestTrack,
        topTrack: bestTrack,
        latestNote: notes[0] ?? null,
        notes,
        updatedAt: (a.roster_updated_at ?? a.created_at).toISOString(),
      };
    }),
  );
}

export async function updateRosterStatus(
  artistId: string,
  status: ArtistRosterStatus,
  actor = 'label',
): Promise<{
  artistId: string;
  status: ArtistRosterStatus;
  isSigned: boolean;
  updatedAt: string;
  updatedBy: string;
}> {
  if (!isUuid(artistId)) {
    throw new HttpError(400, 'Identificator artist invalid.');
  }
  const parsedStatus = ArtistRosterStatusSchema.safeParse(status);
  if (!parsedStatus.success) {
    throw new HttpError(400, 'Stare roster invalidă.');
  }

  const nextStatus = parsedStatus.data;
  const nextIsSigned = nextStatus === 'signed';

  return withTransaction(async (client) => {
    const artistRes = await client.query<{ id: string }>(
      'SELECT id FROM artists WHERE id = $1 FOR UPDATE',
      [artistId],
    );
    if (artistRes.rows.length === 0) {
      throw new HttpError(404, 'Artistul nu a fost găsit.');
    }

    const rosterRes = await client.query<{
      status: ArtistRosterStatus;
      updated_at: Date;
      updated_by: string;
    }>(
      `INSERT INTO artist_roster (artist_id, status, updated_at, updated_by)
       VALUES ($1, $2, now(), $3)
       ON CONFLICT (artist_id) DO UPDATE
         SET status     = EXCLUDED.status,
             updated_at = now(),
             updated_by = EXCLUDED.updated_by
       RETURNING status, updated_at, updated_by`,
      [artistId, nextStatus, actor],
    );
    const saved = rosterRes.rows[0];
    if (!saved) throw new Error('artist_roster upsert returned no row');

    await client.query(
      'UPDATE artists SET is_signed = $2 WHERE id = $1',
      [artistId, nextIsSigned],
    );

    await appendAuditLog(
      {
        actor,
        action: 'artist_roster.status_updated',
        targetType: 'artist',
        targetId: artistId,
        details: {
          status: nextStatus,
          isSigned: nextIsSigned,
        },
      },
      client,
    );

    return {
      artistId,
      status: saved.status,
      isSigned: nextIsSigned,
      updatedAt: saved.updated_at.toISOString(),
      updatedBy: saved.updated_by,
    };
  });
}

export async function addArtistNote(
  artistId: string,
  rawBody: string,
  actor = 'label',
): Promise<ArtistNote> {
  if (!isUuid(artistId)) {
    throw new HttpError(400, 'Identificator artist invalid.');
  }
  const trimmed = (rawBody ?? '').trim();
  if (trimmed.length < 1 || trimmed.length > 1000) {
    throw new HttpError(400, 'Notița trebuie să aibă între 1 și 1000 de caractere.');
  }

  const normalizedAuthor = normalizeLabelActor(actor);

  const row = await withTransaction(async (client) => {
    const exists = await client.query<{ id: string }>(
      'SELECT id FROM artists WHERE id = $1',
      [artistId],
    );
    if (exists.rows.length === 0) {
      throw new HttpError(404, 'Artistul nu a fost găsit.');
    }

    const ins = await client.query<ArtistNoteSqlRow>(
      `INSERT INTO artist_notes (artist_id, body, author)
       VALUES ($1, $2, $3)
       RETURNING id, artist_id, body, author, created_at`,
      [artistId, trimmed, normalizedAuthor],
    );
    const saved = ins.rows[0];
    if (!saved) throw new Error('artist_notes insert returned no row');

    await appendAuditLog(
      {
        actor: normalizedAuthor,
        action: 'artist_roster.note_added',
        targetType: 'artist',
        targetId: artistId,
        details: {
          noteId: Number(saved.id),
        },
      },
      client,
    );
    return saved;
  });

  return rowToArtistNote(row);
}
