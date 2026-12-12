"use client";
// Typed client for the HACKSTAGE backend (app/api/*). Same-origin cookies carry every session.
import type {
  ActiveBreakPollResponse,
  ArtistTrackDetail,
  BlindAuditPairResponse,
  BlindAuditSubmitResponse,
  CastBreakVoteResponse,
  CloseBreakPollResponse,
  CreateBreakPollRequest,
  DashboardMetricsResponse,
  DashboardTracksResponse,
  DemoTicketResponse,
  FeedNextResponse,
  ListenQualifyResponse,
  ShortlistResponse,
  SuggestBreakPollRequest,
  SuggestBreakPollResponse,
  TicketsImportResponse,
  TrackCompleteResponse,
  UgcExportResponse,
  UploadInitRequest,
  UploadInitResponse,
  VoteResponse,
  VoterSessionResponse,
  BreakPollView,
  CatalogGap,
} from "@/shared/contracts";
import type { BlindAuditVerdict, Genre } from "@/shared/taxonomy";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiError(0, "offline", "Fără conexiune la server.");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null)?.error;
    throw new ApiError(res.status, e?.code ?? "internal_error", e?.message ?? res.statusText, e?.details);
  }
  return data as T;
}

// ---------------------------------------------------------------- role sessions (demo switch)
export type Role = "fan" | "artist" | "label";
const roleReady = new Map<Role, Promise<void>>();
/** Establishes the cookie a role needs (localhost only). Cached per page load. */
export function ensureRole(role: Role): Promise<void> {
  if (role === "fan") return ensureVoter().then(() => undefined);
  let p = roleReady.get(role);
  if (!p) {
    p = req<unknown>("POST", "/api/demo/role", { role })
      .then(() => undefined)
      .catch((e) => {
        roleReady.delete(role);
        throw e;
      });
    roleReady.set(role, p);
  }
  return p;
}
export function forgetRoles() {
  roleReady.clear();
  voterReady = null;
}

let voterReady: Promise<VoterSessionResponse> | null = null;
/** Anonymous room session (or the stronger ticket one if already verified). */
export function ensureVoter(): Promise<VoterSessionResponse> {
  if (!voterReady) {
    voterReady = req<VoterSessionResponse>("POST", "/api/voters/session", { mode: "live_room" }).catch((e) => {
      voterReady = null;
      throw e;
    });
  }
  return voterReady;
}

export type VoterInfo = { authenticated: false; session: null } | ({ authenticated: true } & VoterSessionResponse);

/** Body of POST /api/dashboard/tracks (server/voting/dashboard.ts DashboardFiltersSchema + anti-bias). */
export interface DashboardBody {
  mode?: "unsorted" | "triaged";
  sourceKind?: "all" | "demo" | "talent_program" | "pre_release";
  dataOrigin?: "all" | "live_room" | "ticket" | "seed";
  catalogGaps?: CatalogGap[];
  antiBiasSeed?: string;
  enableAntiBias?: boolean;
}

/** Track page data: the original contract plus Encore's extra details (null only if the track vanished). */
export type TrackDetail = ArtistTrackDetail & { extra: import("@/lib/encore").TrackExtra | null };

export interface ArtistTrackRow {
  coverUrl: string | null;
  editedAt: string | null;
  saves: number;
  id: string;
  title: string;
  artistName: string;
  sourceKind: "demo" | "talent_program" | "pre_release";
  status: "uploaded" | "analyzing" | "ready" | "failed";
  moderation: "pending" | "approved" | "rejected";
  isSeed: boolean;
  createdAt: string;
  genre: Genre | null;
  qualifiedListens: number;
  votes: number;
}

const label = <T,>(fn: () => Promise<T>) => ensureRole("label").then(fn);
const artist = <T,>(fn: () => Promise<T>) => ensureRole("artist").catch(() => undefined).then(fn);

export const api = {
  // fan
  voterInfo: () => req<VoterInfo>("GET", "/api/voters/session"),
  ticket: (ticketCode: string) =>
    req<VoterSessionResponse>("POST", "/api/voters/session", { mode: "ticket", ticketCode }).then((r) => {
      voterReady = Promise.resolve(r);
      return r;
    }),
  /** Claims a fresh demo ticket from the DJ's signed QR (one ticket per phone). */
  claimTicket: (token: string) =>
    req<VoterSessionResponse>("POST", "/api/demo/claim", { token }).then((r) => {
      voterReady = Promise.resolve(r);
      return r;
    }),
  feedNext: (prefer: string[] = []) =>
    ensureVoter().then(() => req<FeedNextResponse>("GET", `/api/feed/next${prefer.length ? `?prefer=${prefer.join(",")}` : ""}`)),
  listenStart: (trackId: string) => req<unknown>("POST", "/api/listens/start", { trackId }),
  listenProgress: (trackId: string, droppedAtS: number, completed: boolean) =>
    req<unknown>("POST", "/api/listens/progress", { trackId, droppedAtS: Math.max(0, Math.min(600, droppedAtS)), completed }),
  listenQualify: (trackId: string) => req<ListenQualifyResponse>("POST", "/api/listens/qualify", { trackId }),
  vote: (trackId: string) => req<VoteResponse & { artistId: string | null }>("POST", "/api/votes", { trackId }),
  shortlist: () => req<ShortlistResponse>("GET", "/api/shortlist"),
  activePoll: (stage: string) => req<ActiveBreakPollResponse>("GET", `/api/break-polls/active?stage=${encodeURIComponent(stage)}`),
  breakVote: (pollId: string, optionId: string) => req<CastBreakVoteResponse>("POST", `/api/break-polls/${pollId}/vote`, { optionId }),

  // artist
  artistTracks: () => artist(() => req<{ tracks: ArtistTrackRow[] }>("GET", "/api/artist/tracks")),
  track: (id: string) => req<TrackDetail>("GET", `/api/tracks/${id}`),
  uploadInit: (body: UploadInitRequest) => req<UploadInitResponse>("POST", "/api/uploads", body),
  complete: (id: string, body: { sha256?: string; durationS?: number }) => req<TrackCompleteResponse>("POST", `/api/tracks/${id}/complete`, body),
  contest: (id: string, body: { field: "genre" | "moods" | "language" | "vocal" | "content_flags"; proposedValue: string; reason: string }) =>
    req<{ recorded: true }>("POST", `/api/tracks/${id}/contest`, body),
  ugcExport: (id: string, body: { caption: string; hookStartS?: number; durationS?: number; accentColor?: string }) =>
    req<UgcExportResponse>("POST", `/api/tracks/${id}/ugc-export`, body),

  // label
  dashboardTracks: (body: DashboardBody) => label(() => req<DashboardTracksResponse>("POST", "/api/dashboard/tracks", body)),
  moderate: (id: string, moderation: "approved" | "rejected") =>
    label(() => req<unknown>("POST", `/api/dashboard/tracks/${id}/moderate`, { moderation })),
  override: (id: string, genre: Genre) => label(() => req<unknown>("POST", `/api/dashboard/tracks/${id}/override`, { genre })),
  blindPair: (genre?: Genre) => label(() => req<BlindAuditPairResponse>("GET", `/api/dashboard/blind-audit${genre ? `?genre=${genre}` : ""}`)),
  blindSubmit: (body: { trackAId: string; trackBId: string; verdictA: BlindAuditVerdict; verdictB: BlindAuditVerdict; preferredTrackId: string | null }) =>
    label(() => req<BlindAuditSubmitResponse>("POST", "/api/dashboard/blind-audit", { reviewerLabel: "Demo A&R", ...body })),
  metrics: () => label(() => req<DashboardMetricsResponse>("GET", "/api/dashboard/metrics")),
  importTickets: (csvText: string) => label(() => req<TicketsImportResponse>("POST", "/api/dashboard/tickets/import", { csvText })),
  labelTrack: (id: string) => label(() => req<TrackDetail>("GET", `/api/tracks/${id}`)),

  // dj / stage
  suggestPoll: (body: SuggestBreakPollRequest) => label(() => req<SuggestBreakPollResponse>("POST", "/api/dj/break-polls/suggest", body)),
  createPoll: (body: Partial<CreateBreakPollRequest> & Pick<CreateBreakPollRequest, "stageName" | "question" | "options">) =>
    label(() => req<{ poll: BreakPollView }>("POST", "/api/dj/break-polls", body)),
  closePoll: (id: string) => label(() => req<CloseBreakPollResponse>("POST", `/api/dj/break-polls/${id}/close`)),
  demoTicket: () => label(() => req<DemoTicketResponse>("GET", "/api/dj/demo-ticket")),
  claimToken: () => label(() => req<{ token: string }>("GET", "/api/dj/claim-token")),
};

/** Downloads the label CSV export (needs the label session). */
export async function downloadCsv() {
  await ensureRole("label");
  const res = await fetch("/api/dashboard/export", { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) throw new ApiError(res.status, "export_failed", "Export eșuat.");
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `encore-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** PUT to a signed upload URL with real progress (fetch has no upload progress). */
export function putWithProgress(url: string, file: Blob, headers: Record<string, string>, onProgress: (p: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new ApiError(xhr.status, "upload_failed", "Încărcarea a eșuat.")));
    xhr.onerror = () => reject(new ApiError(0, "offline", "Încărcarea a eșuat."));
    xhr.send(file);
  });
}
