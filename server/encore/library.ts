/** Fan library: the auto "Favorites" playlist plus custom playlists, keyed by voter. */
import type { PoolClient } from 'pg';
import { query, withTransaction } from '@/server/db/client';
import {
  linkCard,
  trackCard,
  TRACK_CARD_JOIN,
  TRACK_CARD_SQL,
  type LinkRow,
  type TrackCardRow,
} from '@/server/encore/common';

type Q = Pick<PoolClient, 'query'>;

export async function ensureFavorites(voterId: string, client?: Q): Promise<string> {
  const run = client ? client.query.bind(client) : query;
  const found = await run<{ id: string }>('SELECT id FROM playlists WHERE voter_id = $1 AND is_favorites', [voterId]);
  if (found.rows[0]) return found.rows[0].id;
  const made = await run<{ id: string }>(
    `INSERT INTO playlists (voter_id, name, is_favorites) VALUES ($1, 'Favorite', true)
     ON CONFLICT DO NOTHING RETURNING id`,
    [voterId],
  );
  if (made.rows[0]) return made.rows[0].id;
  const again = await run<{ id: string }>('SELECT id FROM playlists WHERE voter_id = $1 AND is_favorites', [voterId]);
  return again.rows[0]!.id;
}

/** A liked hook lands in Favorites as the full song. */
export async function addToFavorites(voterId: string, trackId: string): Promise<void> {
  const fav = await ensureFavorites(voterId);
  await query('INSERT INTO playlist_items (playlist_id, track_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [fav, trackId]);
}

/** A ticket check swaps the voter id: carry the library over so nothing disappears. */
export async function mergeLibrary(fromVoter: string | null | undefined, toVoter: string): Promise<void> {
  if (!fromVoter || fromVoter === toVoter) return;
  await withTransaction(async (c) => {
    const old = await c.query<{ id: string; is_favorites: boolean }>(
      'SELECT id, is_favorites FROM playlists WHERE voter_id = $1',
      [fromVoter],
    );
    if (!old.rows.length) return;
    const fav = await ensureFavorites(toVoter, c);
    for (const p of old.rows) {
      if (p.is_favorites) {
        await c.query(
          `INSERT INTO playlist_items (playlist_id, track_id, link_id, added_at)
           SELECT $1, track_id, link_id, added_at FROM playlist_items WHERE playlist_id = $2
           ON CONFLICT DO NOTHING`,
          [fav, p.id],
        );
        await c.query('DELETE FROM playlists WHERE id = $1', [p.id]);
      } else {
        await c.query('UPDATE playlists SET voter_id = $1 WHERE id = $2', [toVoter, p.id]);
      }
    }
  });
}

export async function playlistItems(playlistIds: string[]) {
  if (!playlistIds.length) return new Map<string, Array<{ itemId: string; addedAt: string } & Record<string, unknown>>>();
  const tracks = await query<TrackCardRow & { item_id: string; playlist_id: string; added_at: Date }>(
    `SELECT pi.id AS item_id, pi.playlist_id, pi.added_at, ${TRACK_CARD_SQL}
       FROM playlist_items pi JOIN tracks t ON t.id = pi.track_id ${TRACK_CARD_JOIN}
      WHERE pi.playlist_id = ANY($1::uuid[]) AND t.moderation = 'approved' AND t.status = 'ready'`,
    [playlistIds],
  );
  const links = await query<LinkRow & { item_id: string; playlist_id: string; added_at: Date }>(
    `SELECT pi.id AS item_id, pi.playlist_id, pi.added_at, l.*, ar.stage_name
       FROM playlist_items pi JOIN artist_links l ON l.id = pi.link_id JOIN artists ar ON ar.id = l.artist_id
      WHERE pi.playlist_id = ANY($1::uuid[])`,
    [playlistIds],
  );
  const embeds = await linksForTracks(tracks.rows.map((r) => r.id));
  const out = new Map<string, Array<{ itemId: string; addedAt: string } & Record<string, unknown>>>();
  const push = (pid: string, v: { itemId: string; addedAt: string } & Record<string, unknown>) => {
    const arr = out.get(pid) ?? [];
    arr.push(v);
    out.set(pid, arr);
  };
  for (const r of tracks.rows) {
    push(r.playlist_id, {
      ...(await trackCard(r)),
      embed: embeds.get(r.id) ?? null,
      itemId: r.item_id,
      addedAt: r.added_at.toISOString(),
    });
  }
  for (const r of links.rows) {
    push(r.playlist_id, { ...linkCard(r), itemId: r.item_id, addedAt: r.added_at.toISOString() });
  }
  for (const arr of out.values()) arr.sort((a, b) => (a.addedAt < b.addedAt ? 1 : -1));
  return out;
}

/** The newest platform link an artist attached to each track (played instead of our copy). */
export async function linksForTracks(trackIds: string[]) {
  const map = new Map<string, ReturnType<typeof linkCard>>();
  if (!trackIds.length) return map;
  const r = await query<LinkRow & { track_id: string }>(
    `SELECT DISTINCT ON (l.track_id) l.*, ar.stage_name
       FROM artist_links l JOIN artists ar ON ar.id = l.artist_id
      WHERE l.track_id = ANY($1::uuid[])
      ORDER BY l.track_id, l.created_at DESC`,
    [trackIds],
  );
  for (const row of r.rows) map.set(row.track_id, linkCard(row));
  return map;
}
