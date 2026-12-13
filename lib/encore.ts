"use client";
// Encore additions: artist profile, live edits, platform links, concerts, fan library, Line-up.
import { ApiError, ensureRole, ensureVoter, req } from "@/lib/api";
import type {
  ArtistAnalyticsResponse,
  ArtistTrackPerformanceRow,
  AudioEditHistoryResponse,
  AudioEditItem,
  AudioEditOp,
  CreateAudioEditRequest,
  CreateAudioEditResponse,
  PublishAudioEditResponse,
  ReplacementUploadInitRequest,
  ReplacementUploadInitResponse,
} from "@/shared/contracts";
import type { Genre } from "@/shared/taxonomy";

export type {
  ArtistAnalyticsResponse,
  ArtistTrackPerformanceRow,
  AudioEditItem,
  AudioEditOp,
  CreateAudioEditRequest,
  ReplacementUploadInitRequest,
  ReplacementUploadInitResponse,
};
export type AudioEditsList = AudioEditHistoryResponse;
export type AudioEditPreview = CreateAudioEditResponse;
export type AudioEditPublishResult = PublishAudioEditResponse;
export type SocialLinks = Record<string, string>;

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
  socialLinks?: SocialLinks;
  stats: { tracks: number; listens: number; votes: number; fans: number; followers?: number };
}
export interface PublicArtist {
  artist: {
    id: string;
    name: string;
    bio: string;
    avatarUrl: string | null;
    bannerUrl: string | null;
    votes: number;
    followerCount?: number;
    socialLinks?: SocialLinks;
  };
  tracks: SongItem[];
  links: LinkItem[];
  shows: Show[];
  saved: string[];
  isFollowing?: boolean;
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

export type AvatarColor = "pink" | "green" | "gold" | "cyan" | "violet" | "white";
export interface SearchArtist {
  id: string;
  name: string;
  avatarUrl: string | null;
  songCount: number;
  followerCount: number;
  nextShow: Show | null;
}
export interface SearchResponse {
  artists: SearchArtist[];
  tracks: SongItem[];
  links: LinkItem[];
  saved: string[];
  following: string[];
}
export type FanBadgeId = "first_wave" | "taste_formed" | "live_stage" | "early_scout" | "curator" | "supporter";
export interface FanProfileResponse {
  voterId: string;
  shortId: string;
  kind: "live_room" | "ticket" | "seed";
  profile: {
    displayName: string | null;
    avatarColor: AvatarColor;
    favoriteGenres: Genre[];
  };
  stats: {
    discovered: number;
    votes: number;
    favorites: number;
    breakWinsPredicted: number;
    playlistsCount: number;
    followingCount: number;
  };
  badges: { id: FanBadgeId; unlocked: boolean }[];
  following: SearchArtist[];
  recentPlays: (SongItem | LinkItem)[];
}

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

async function uploadReplacementPut(
  url: string,
  file: Blob,
  headers: Record<string, string> = {},
  onProgress?: (p: number) => void,
): Promise<void> {
  if (onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("PUT", url);
      for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () =>
        xhr.status >= 200 && xhr.status < 300
          ? resolve()
          : reject(new ApiError(xhr.status, "upload_failed", "Încărcarea audio a eșuat."));
      xhr.onerror = () => reject(new ApiError(0, "offline", "Fără conexiune la server."));
      xhr.send(file);
    });
  }
  const res = await fetch(url, {
    method: "PUT",
    body: file,
    headers,
    credentials: "same-origin",
  }).catch(() => null);
  if (!res) throw new ApiError(0, "offline", "Fără conexiune la server.");
  if (!res.ok) throw new ApiError(res.status, "upload_failed", "Încărcarea audio a eșuat.");
}

export const enc = {
  // artist
  profile: () => asArtist(() => req<{ artist: ArtistProfile | null }>("GET", "/api/artist/profile")),
  createProfile: (name: string) => asArtist(() => req<{ artist: ArtistProfile }>("POST", "/api/artist/profile", { name })),
  updateProfile: (body: { name?: string; bio?: string; socialLinks?: SocialLinks }) =>
    asArtist(() => req<{ artist: ArtistProfile }>("PATCH", "/api/artist/profile", body)),
  artistAnalytics: () => asArtist(() => req<ArtistAnalyticsResponse>("GET", "/api/artist/analytics")),
  uploadImage,
  uploadReplacementPut,
  editTrack: (id: string, patch: TrackPatch) =>
    asArtist(() => req<{ ok: true; hookStartS: number; hookEndS: number; trimStartS: number; trimEndS: number }>("PATCH", `/api/artist/tracks/${id}`, patch)),
  deleteTrack: (id: string) => asArtist(() => req<{ ok: true }>("DELETE", `/api/artist/tracks/${id}`)),
  audioEdits: (trackId: string) => asArtist(() => req<AudioEditsList>("GET", `/api/artist/tracks/${trackId}/audio-edits`)),
  createReplacementUpload: (trackId: string, body: ReplacementUploadInitRequest) =>
    asArtist(() => req<ReplacementUploadInitResponse>("POST", `/api/artist/tracks/${trackId}/replacement-uploads`, body)),
  createAudioEdit: (trackId: string, body: CreateAudioEditRequest) =>
    asArtist(() => req<AudioEditPreview>("POST", `/api/artist/tracks/${trackId}/audio-edits`, body)),
  publishAudioEdit: (trackId: string, editId: string) =>
    asArtist(() => req<AudioEditPublishResult>("POST", `/api/artist/tracks/${trackId}/audio-edits/${editId}/publish`)),
  discardAudioEdit: (trackId: string, editId: string) =>
    asArtist(() => req<{ ok: true }>("DELETE", `/api/artist/tracks/${trackId}/audio-edits/${editId}`)),
  revertAudioEdit: (trackId: string, toEditId: string | null) =>
    asArtist(() => req<AudioEditPublishResult>("POST", `/api/artist/tracks/${trackId}/audio-edits/revert`, { toEditId })),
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
  search: (params: { q?: string; genre?: string; mood?: string; type?: "all" | "tracks" | "artists" } = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set("q", params.q);
    if (params.genre) qs.set("genre", params.genre);
    if (params.mood) qs.set("mood", params.mood);
    if (params.type) qs.set("type", params.type);
    const query = qs.toString();
    return req<SearchResponse>("GET", query ? `/api/search?${query}` : "/api/search");
  },
  fanProfile: () => asFan(() => req<FanProfileResponse>("GET", "/api/fan/profile")),
  updateFanProfile: (body: { displayName?: string | null; avatarColor?: AvatarColor; favoriteGenres?: string[] }) =>
    asFan(() => req<{ profile: FanProfileResponse["profile"] }>("PATCH", "/api/fan/profile", body)),
  recordPlay: (ref: { trackId: string } | { linkId: string }) =>
    asFan(() => req<{ ok: true }>("POST", "/api/fan/history", ref)),
  followArtist: (artistId: string) =>
    asFan(() => req<{ following: boolean; followerCount: number }>("POST", `/api/artists/${encodeURIComponent(artistId)}/follow`)),
  unfollowArtist: (artistId: string) =>
    asFan(() => req<{ following: boolean; followerCount: number }>("DELETE", `/api/artists/${encodeURIComponent(artistId)}/follow`)),
};

/** Fires when any library change happens (hearts, playlists) so every view refreshes. */
export const LIB_EVENT = "encore:library";
export const libChanged = () => window.dispatchEvent(new Event(LIB_EVENT));

/** Fires when follow state changes so Profile, Library, Line-up, Search, and Artist pages refresh. */
export const FOLLOW_EVENT = "encore:follows";
export const followChanged = () => window.dispatchEvent(new Event(FOLLOW_EVENT));
