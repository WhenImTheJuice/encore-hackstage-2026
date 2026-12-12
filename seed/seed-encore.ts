/**
 * Encore seed extras: upcoming concerts for the demo artists, so a fan who saves a few songs
 * immediately sees a real Line-up. Club dates are relative to today; Beach, Please! keeps its
 * real 2027 dates (7-11 July, Costinești).
 */
import type { PoolClient } from 'pg';

type Show = [artist: string, when: number | string, city: string, venue: string, ticket: string | null];

const BP = 'https://beach-please.ro';
const SHOWS: Show[] = [
  ['Daria Prisma', 9, 'București', 'Control Club', null],
  ['Daria Prisma', '2027-07-09', 'Costinești', 'Beach, Please! · Encore Stage', BP],
  ['Sora Nocturnă', 16, 'Cluj-Napoca', 'Form Space', null],
  ['Sora Nocturnă', '2027-07-08', 'Costinești', 'Beach, Please! · Encore Stage', BP],
  ['Kardo 04', 6, 'București', 'Expirat', null],
  ['Kardo 04', 34, 'Iași', 'Fabrica de Bere Gambrinus', null],
  ['Nordul Gri', 21, 'Timișoara', 'Daos Club', null],
  ['Vasile Cadru', 27, 'Brașov', 'Kruhnen Musik Halle', null],
  ['Linia de Nord', 12, 'București', 'Quantic', null],
  ['Marea Electrică', 41, 'Constanța', 'Fratelli Beach', null],
  ['Marea Electrică', '2027-07-10', 'Costinești', 'Beach, Please! · Encore Stage', BP],
  ['Stator IX', 19, 'Cluj-Napoca', 'Flying Circus', null],
  ['Ritm de Cartier', 4, 'București', 'Club Fabrica', null],
  ['Ritm de Cartier', 48, 'Craiova', 'Hangar', null],
  ['Zori de Plai', 25, 'Sibiu', 'Habitat', null],
  ['Voltaj Brut', 14, 'Timișoara', 'Fabric', null],
  ['Helios Modul', 30, 'București', 'Form Space', null],
  ['Orizont Difuz', 38, 'Iași', 'Underground', null],
  ['Mina Velur', 11, 'București', 'Berăria H', null],
  ['Mina Velur', '2027-07-11', 'Costinești', 'Beach, Please! · Encore Stage', BP],
  ['Ecou de Seară', 23, 'Oradea', 'Moszkva Café', null],
  ['Puls Rapid', 8, 'Cluj-Napoca', 'Euphoria', null],
];

export async function seedEncoreShows(client: Pick<PoolClient, 'query'>): Promise<number> {
  let n = 0;
  for (const [artist, when, city, venue, ticket] of SHOWS) {
    const r = await client.query(
      `INSERT INTO artist_shows (artist_id, starts_on, city, venue, ticket_url)
       SELECT a.id, ${typeof when === 'number' ? 'current_date + $2::int' : '$2::date'}, $3, $4, $5
         FROM artists a WHERE a.stage_name = $1
        ORDER BY a.created_at LIMIT 1`,
      [artist, when, city, venue, ticket],
    );
    n += r.rowCount ?? 0;
  }
  return n;
}
