"use client";
// Encore additions: artist profile, live edits, platform links, concerts, fan library, Line-up.
import { ApiError, ensureRole, ensureVoter, req } from "@/lib/api";
import type { Genre } from "@/shared/taxonomy";

export type Platform = "youtube" | "soundcloud" | "spotify" | "apple_music";
export const PLATFORM_NAME: Record<Platform, string> = {
  youtube: "YouTube",
  soundcloud: "SoundCloud",
  spotify: "Spotify",
  apple_music: "Apple Music",
};

export interface LinkItem {
  kind: "link";
  id: string;
  title: string;
  artistId: string;
  artistName: string;
  platform: Platform;
  url: string;
  embedUrl: string;
  artworkUrl: string | null;
  trackId?: string | null;
}
export interface SongItem {
  kind: "track";
  id: string;
  title: string;
  artistId: string;
  artistName: string;
  genre: Genre | null;
  genreLabel: string | null;
  coverUrl: string | null;
  audioUrl: string | null;
  startS: number;
  endS: number;
  durationS: number;
  hookStartS: number;
  hookEndS: number;
  embed: LinkItem | null;
  votes?: number;
}
export type LibItem = (SongItem | LinkItem) & { itemId: string; addedAt: string };
export interface Playlist {
  id: string;
  name: string;
  isFavorites: boolean;
  items: LibItem[];
}
export interface Show {
  id: string;
  date: string;
  city: string;
  venue: string;
  ticketUrl: string | null;
  artistId?: string;
  artistName?: string;
}
export interface ArtistProfile {
  id: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  bannerUrl: string | null;
  stats: { tracks: number; listens: number; votes: number; fans: number };
}
export interface PublicArtist {
  artist: { id: string; name: string; bio: string; avatarUrl: string | null; bannerUrl: string | null; votes: number };
  tracks: SongItem[];
  links: LinkItem[];
  shows: Show[];
  saved: string[];
}
export interface TrackExtra {
  owner: boolean;
  artistId: string;
  artistBio: string;
  avatarUrl: string | null;
  coverUrl: string | null;
  artistTags: string[];
  captionOverride: string | null;
  trimStartS: number | null;
  trimEndS: number | null;
  editedAt: string | null;
  mime: string;
  sizeBytes: number;
  sha256: string | null;
  rightsDeclared: boolean;
  isSigned: boolean;
  visibleToAr: boolean;
  saves: number;
  links: LinkItem[];
  history: { action: string; actor: string; at: string; details: unknown }[];
}
export interface LinkPreview {
  platform: Platform;
  url: string;
  embedUrl: string;
  title: string;
  author: string | null;
  artworkUrl: string | null;
}
export interface TrackPatch {
  title?: string;
  tags?: string[];
  caption?: string | null;
  hookStartS?: number;
  trimStartS?: number | null;
  trimEndS?: number | null;
}
export type Ref = { trackId: string } | { linkId: string };

const asArtist = <T,>(fn: () => Promise<T>) => ensureRole("artist").catch(() => undefined).then(fn);
const asFan = <T,>(fn: () => Promise<T>) => ensureVoter().catch(() => undefined).then(fn);

async function uploadImage(kind: "avatar" | "banner" | "cover", file: File, trackId?: string): Promise<string | null> {
  if (file.size > 5 * 1024 * 1024) throw new ApiError(413, "too_large", "Imaginea are peste 5 MB.");
  await ensureRole("artist").catch(() => undefined);
  const qs = new URLSearchParams({ kind, ...(trackId ? { trackId } : {}) });
  const res = await fetch(`/api/artist/image?${qs}`, {
    method: "POST",
    body: file,
    headers: { "content-type": file.type || "application/octet-stream" },
    credentials: "same-origin",
  }).catch(() => null);
  if (!res) throw new ApiError(0, "offline", "Fără conexiune la server.");
  const data = (await res.json().catch(() => null)) as { url?: string; error?: { message?: string } } | null;
  if (!res.ok) throw new ApiError(res.status, "image", data?.error?.message ?? "Imaginea nu a mers.");
  return data?.url ?? null;
}

export const enc = {
  // artist
  profile: () => asArtist(() => req<{ artist: ArtistProfile | null }>("GET", "/api/artist/profile")),
  createProfile: (name: string) => asArtist(() => req<{ artist: ArtistProfile }>("POST", "/api/artist/profile", { name })),
  updateProfile: (body: { name?: string; bio?: string }) => asArtist(() => req<{ artist: ArtistProfile }>("PATCH", "/api/artist/profile", body)),
  uploadImage,
  editTrack: (id: string, patch: TrackPatch) =>
    asArtist(() => req<{ ok: true; hookStartS: number; hookEndS: number; trimStartS: number; trimEndS: number }>("PATCH", `/api/artist/tracks/${id}`, patch)),
  deleteTrack: (id: string) => asArtist(() => req<{ ok: true }>("DELETE", `/api/artist/tracks/${id}`)),
  links: () => asArtist(() => req<{ links: LinkItem[] }>("GET", "/api/artist/links")),
  previewLink: (url: string) => asArtist(() => req<{ preview: LinkPreview }>("POST", "/api/artist/links", { url, preview: true })),
  addLink: (url: string, trackId?: string | null) => asArtist(() => req<{ link: LinkItem }>("POST", "/api/artist/links", { url, trackId: trackId ?? null })),
  attachLink: (id: string, trackId: string | null) => asArtist(() => req<{ ok: true }>("PATCH", `/api/artist/links/${id}`, { trackId })),
  deleteLink: (id: string) => asArtist(() => req<{ ok: true }>("DELETE", `/api/artist/links/${id}`)),
  shows: () => asArtist(() => req<{ shows: Show[] }>("GET", "/api/artist/shows")),
  addShow: (body: { date: string; city: string; venue: string; ticketUrl?: string }) => asArtist(() => req<{ show: Show }>("POST", "/api/artist/shows", body)),
  deleteShow: (id: string) => asArtist(() => req<{ ok: true }>("DELETE", `/api/artist/shows/${id}`)),

  // fan
  artist: (id: string) => req<PublicArtist>("GET", `/api/artists/${id}`),
  library: () => asFan(() => req<{ playlists: Playlist[] }>("GET", "/api/library")),
  createPlaylist: (name: string, ref?: Ref) => asFan(() => req<{ id: string; name: string }>("POST", "/api/library", { name, ...ref })),
  renamePlaylist: (id: string, name: string) => asFan(() => req<{ ok: true }>("PATCH", `/api/library/playlists/${id}`, { name })),
  deletePlaylist: (id: string) => asFan(() => req<{ ok: true }>("DELETE", `/api/library/playlists/${id}`)),
  add: (playlist: string, ref: Ref) => asFan(() => req<{ ok: true; added: boolean; playlistId: string }>("POST", `/api/library/playlists/${playlist}/items`, ref)),
  remove: (playlist: string, by: { item: string } | Ref) =>
    asFan(() => req<{ ok: true }>("DELETE", `/api/library/playlists/${playlist}/items?${new URLSearchParams(by as Record<string, string>)}`)),
  lineup: () => asFan(() => req<{ artists: { id: string; name: string; avatarUrl: string | null; songs: number; shows: number }[]; shows: Show[] }>("GET", "/api/lineup")),
};

/** Fires when any library change happens (hearts, playlists) so every view refreshes. */
export const LIB_EVENT = "encore:library";
export const libChanged = () => window.dispatchEvent(new Event(LIB_EVENT));
