/**
 * HACKSTAGE 2026 frozen API and domain contracts.
 *
 * Every HTTP boundary, AI provider output, deterministic triage engine, and FFmpeg worker
 * validates with these Zod schemas.
 *
 * Compliance invariants:
 * - Zero PII (no emails/real names collected for voters or sent to AI; art. 9.5).
 * - Zero BPM or musical key requested from AI.
 * - Zero real artist or brand names in defaults, captions, or fixtures (art. 9.1).
 * - Strict `.strict()` schemas on blind endpoints (`FeedItemSchema`, `BlindAuditPairResponseSchema`)
 *   so artistName/trackTitle can never leak before reveal.
 */
import { z } from 'zod';
import {
  ALLOWED_AUDIO_MIME_TYPES,
  ARTIST_ROSTER_STATUSES,
  ARTIST_SOCIAL_KEYS,
  AUDIO_EDIT_OPS,
  AUDIO_EDIT_STATUSES,
  BLIND_AUDIT_VERDICTS,
  BREAK_POLL_MODES,
  BREAK_POLL_OPTION_MAX,
  BREAK_POLL_OPTION_MIN,
  BREAK_POLL_STATUSES,
  BREAK_QUEUE_ITEM_SOURCES,
  BREAK_QUEUE_ITEM_STATUSES,
  BREAK_REACTION_KINDS,
  BREAK_SCREEN_MODES,
  BREAK_STAGE_NAMES,
  CONFIDENCE_LEVELS,
  CONTENT_FLAGS,
  DATA_ORIGINS,
  ENERGY_TEMPLATES,
  FAN_AVATAR_COLORS,
  FAN_BADGE_IDS,
  GAP_PRIORITIES,
  GENRES,
  LANGUAGES,
  MODERATION_STATUSES,
  MOODS,
  PLATFORM_LIMITS,
  QR_TARGETS,
  SOURCE_KINDS,
  TRACK_STATUSES,
  VOCAL_TYPES,
} from './taxonomy';

/* -------------------------------------------------------------------------- */
/* Primitives                                                                 */
/* -------------------------------------------------------------------------- */

export const UuidSchema = z.string().uuid();
export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export const Sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/, 'expected lowercase 64-char hex SHA-256');
export const NonNegativeIntSchema = z.number().int().nonnegative();
export const UnitIntervalSchema = z.number().min(0).max(1);

export const GenreSchema = z.enum(GENRES);
export const MoodSchema = z.enum(MOODS);
export const LanguageSchema = z.enum(LANGUAGES);
export const VocalTypeSchema = z.enum(VOCAL_TYPES);
export const ConfidenceLevelSchema = z.enum(CONFIDENCE_LEVELS);
export const ContentFlagSchema = z.enum(CONTENT_FLAGS);
export const SourceKindSchema = z.enum(SOURCE_KINDS);
export const DataOriginSchema = z.enum(DATA_ORIGINS);
export const TrackStatusSchema = z.enum(TRACK_STATUSES);
export const ModerationStatusSchema = z.enum(MODERATION_STATUSES);
export const BlindAuditVerdictSchema = z.enum(BLIND_AUDIT_VERDICTS);
export const GapPrioritySchema = z.enum(GAP_PRIORITIES);
export const AudioMimeTypeSchema = z.enum(ALLOWED_AUDIO_MIME_TYPES);
export const UgcExportStatusSchema = z.enum(['processing', 'ready', 'failed']);
export type UgcExportStatus = z.infer<typeof UgcExportStatusSchema>;

/* -------------------------------------------------------------------------- */
/* Error envelope                                                             */
/* -------------------------------------------------------------------------- */

export const ApiErrorCodeSchema = z.enum([
  'bad_request',
  'validation_failed',
  'unauthorized',
  'forbidden',
  'ticket_required',
  'not_found',
  'conflict',
  'rate_limited',
  'payload_too_large',
  'unsupported_media_type',
  'upstream_failed',
  'internal_error',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string().min(1).max(500),
    details: z.record(z.unknown()).optional(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

/* -------------------------------------------------------------------------- */
/* 1. Upload & Track Completion                                               */
/* -------------------------------------------------------------------------- */

export const UploadInitRequestSchema = z.object({
  stageName: z.string().trim().min(2).max(80),
  title: z.string().trim().min(1).max(120),
  sourceKind: SourceKindSchema,
  /** Optional bio, max 500 chars; NEVER sent to AI models (art. 9.5). */
  bio: z.string().trim().max(PLATFORM_LIMITS.MAX_BIO_CHARS).optional().default(''),
  visibleToAr: z.boolean().optional().default(true),
  /** Mandatory rights confirmation checkbox at upload. */
  rightsDeclared: z.literal(true),
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^/\\\0]+$/, 'fileName must not contain path separators'),
  mime: AudioMimeTypeSchema,
  sizeBytes: z.number().int().positive().max(PLATFORM_LIMITS.MAX_UPLOAD_BYTES),
  sha256: Sha256HexSchema.optional(),
});
export type UploadInitRequest = z.infer<typeof UploadInitRequestSchema>;

export const UploadInitResponseSchema = z.object({
  trackId: UuidSchema,
  artistId: UuidSchema,
  storageKey: z.string().min(1).max(512),
  uploadUrl: z.string().min(1).max(2048),
  method: z.literal('PUT'),
  headers: z.record(z.string()),
  expiresAt: IsoDateTimeSchema,
  artistToken: z.string().min(16).max(512).optional(),
});
export type UploadInitResponse = z.infer<typeof UploadInitResponseSchema>;

export const TrackCompleteRequestSchema = z.object({
  sha256: Sha256HexSchema.optional(),
  durationS: z
    .number()
    .positive()
    .max(PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS)
    .optional(),
});
export type TrackCompleteRequest = z.infer<typeof TrackCompleteRequestSchema>;

export const TrackCompleteResponseSchema = z.object({
  trackId: UuidSchema,
  status: TrackStatusSchema,
  moderation: ModerationStatusSchema,
  sha256: Sha256HexSchema,
  durationS: z.number().positive(),
  analysisCached: z.boolean(),
});
export type TrackCompleteResponse = z.infer<typeof TrackCompleteResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 2. AI Audio Analysis Output (strictly NO BPM or musical key)               */
/* -------------------------------------------------------------------------- */

export const CandidateHookSchema = z
  .object({
    start_s: z.number().min(0),
    end_s: z.number().positive(),
    reason: z.string().trim().min(5).max(220),
    /** Short "moment din viață" overlay caption shown in blind mobile feed (labeled Generat de AI). */
    life_moment_caption: z.string().trim().min(5).max(PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS),
  })
  .strict()
  .refine((h) => h.end_s > h.start_s, {
    message: 'end_s must be greater than start_s',
    path: ['end_s'],
  })
  .refine(
    (h) => {
      const len = h.end_s - h.start_s;
      return (
        len >= PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS &&
        len <= PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS
      );
    },
    { message: 'hook duration must be between 5 and 20 seconds', path: ['end_s'] },
  );
export type CandidateHook = z.infer<typeof CandidateHookSchema>;

export const UgcCaptionSchema = z
  .string()
  .trim()
  .min(5)
  .max(PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS);

const AnalysisOutputBaseSchema = z.object({
  genre: GenreSchema,
  secondary_genre: GenreSchema.nullable(),
  moods: z.array(MoodSchema).min(1).max(3),
  language: LanguageSchema,
  vocal: VocalTypeSchema,
  confidence: ConfidenceLevelSchema,
  distinctive: z.string().trim().min(10).max(320),
  strengths: z.array(z.string().trim().min(5).max(200)).min(2).max(4),
  gaps: z.array(z.string().trim().min(5).max(200)).min(1).max(3),
  /** Auto-Mentorship Note: exactly 3 concrete, actionable studio recommendations (no real artist names). */
  mentorship_notes: z.array(z.string().trim().min(10).max(260)).length(3),
  content_flags: z.array(ContentFlagSchema).max(4),
  transcript_excerpt: z.string().trim().max(400).nullable(),
  candidate_hooks: z.array(CandidateHookSchema).min(2).max(3),
  ugc_captions: z.array(UgcCaptionSchema).length(3),
});

export const AnalysisOutputSchema = AnalysisOutputBaseSchema.strict();
export type AnalysisOutput = z.infer<typeof AnalysisOutputSchema>;

export const AnalysisViewSchema = AnalysisOutputBaseSchema.extend({
  id: UuidSchema,
  sha256: Sha256HexSchema,
  provider: z.string().min(1).max(40),
  model: z.string().min(1).max(100),
  manualGenreOverride: GenreSchema.nullable(),
  effectiveGenre: GenreSchema,
  tokensIn: NonNegativeIntSchema,
  tokensOut: NonNegativeIntSchema,
  estimatedCostUsd: z.number().nonnegative(),
  latencyMs: NonNegativeIntSchema,
  aiLabel: z.literal(PLATFORM_LIMITS.AI_GENERATED_LABEL),
  createdAt: IsoDateTimeSchema,
});
export type AnalysisView = z.infer<typeof AnalysisViewSchema>;

/* -------------------------------------------------------------------------- */
/* 3. Deterministic Triage & Catalog Gap Radar                                */
/* -------------------------------------------------------------------------- */

export const CatalogGapSchema = z.object({
  id: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9_-]+$/, 'gap id must be alphanumeric/slug'),
  label: z.string().trim().min(3).max(140),
  description: z.string().trim().max(400).optional().default(''),
  genres: z.array(GenreSchema).max(GENRES.length),
  languages: z.array(LanguageSchema).max(LANGUAGES.length).default([]),
  vocals: z.array(VocalTypeSchema).max(VOCAL_TYPES.length).default([]),
  moods: z.array(MoodSchema).max(MOODS.length).default([]),
  priority: GapPrioritySchema,
  active: z.boolean().default(true),
});
export type CatalogGap = z.infer<typeof CatalogGapSchema>;

export const TriageCriteriaSchema = z.object({
  genres: z.array(GenreSchema).default([]),
  languages: z.array(LanguageSchema).default([]),
  moods: z.array(MoodSchema).default([]),
  vocal: VocalTypeSchema.nullable().optional().default(null),
  catalogGaps: z.array(CatalogGapSchema).optional().default([]),
});
export type TriageCriteria = z.infer<typeof TriageCriteriaSchema>;

export const TriageScoreResultSchema = z.object({
  /** Final score (baseScore + catalogGapBonus, clamped 0..100). */
  score: z.number().int().min(0).max(100),
  /** Base A&R criteria score (0..100). */
  baseScore: z.number().int().min(0).max(100),
  /** Catalog Gap Radar fit score (0..100) across active gaps. */
  catalogGapFitScore: z.number().int().min(0).max(100),
  /** Deterministic bonus added (+15 high, +8 medium). */
  catalogGapBonus: z.number().int().min(0).max(30),
  /** Labels of matched active catalog gaps. */
  matchedCatalogGaps: z.array(z.string()),
  /** IDs of matched active catalog gaps / needs so filtering survives label renames. */
  matchedCatalogGapIds: z.array(z.string()).optional(),
  /** Human-readable Romanian explanation lines for deterministic transparency. */
  reasons: z.array(z.string()),
  /** True when injected into top results by deterministic anti-bias rotation. */
  antiBiasInjected: z.boolean().optional().default(false),
});
export type TriageScoreResult = z.input<typeof TriageScoreResultSchema>;

/* -------------------------------------------------------------------------- */
/* 4. Blind Mobile Feed, Listens & Voting                                     */
/* -------------------------------------------------------------------------- */

export const VoterSessionRequestSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('live_room'),
  }),
  z.object({
    mode: z.literal('ticket'),
    ticketCode: z
      .string()
      .trim()
      .min(4)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'cod bilet invalid'),
  }),
]);
export type VoterSessionRequest = z.infer<typeof VoterSessionRequestSchema>;

export const VoterSessionResponseSchema = z.object({
  voterId: UuidSchema,
  kind: z.enum(['live_room', 'ticket']),
  dataOrigin: z.enum(['live_room', 'ticket']),
});
export type VoterSessionResponse = z.infer<typeof VoterSessionResponseSchema>;

/** Strictly blind feed item: NEVER contains artistName, stageName, or trackTitle. */
export const FeedItemSchema = z
  .object({
    trackId: UuidSchema,
    audioUrl: z.string().min(1).max(2048),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    durationS: z.number().positive(),
    lifeMomentCaption: z.string().min(1).max(PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS),
    aiLabel: z.literal(PLATFORM_LIMITS.AI_GENERATED_LABEL),
    genre: GenreSchema,
    moods: z.array(MoodSchema).max(3),
    qualifyAfterS: z.literal(PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS),
  })
  .strict();
export type FeedItem = z.infer<typeof FeedItemSchema>;

export const FeedNextResponseSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('track'),
      item: FeedItemSchema,
      remaining: NonNegativeIntSchema,
      voterOrigin: z.enum(['live_room', 'ticket']),
    })
    .strict(),
  z
    .object({
      status: z.literal('exhausted'),
      remaining: z.literal(0),
      voterOrigin: z.enum(['live_room', 'ticket']),
    })
    .strict(),
]);
export type FeedNextResponse = z.infer<typeof FeedNextResponseSchema>;

export const ListenStartRequestSchema = z.object({
  trackId: UuidSchema,
});
export type ListenStartRequest = z.infer<typeof ListenStartRequestSchema>;

export const ListenStartResponseSchema = z.object({
  listenId: UuidSchema,
  trackId: UuidSchema,
  startedAt: IsoDateTimeSchema,
  qualifyAfterS: z.literal(PLATFORM_LIMITS.QUALIFY_LISTEN_SECONDS),
  alreadyQualified: z.boolean(),
});
export type ListenStartResponse = z.infer<typeof ListenStartResponseSchema>;

export const ListenProgressRequestSchema = z.object({
  trackId: UuidSchema,
  droppedAtS: z.number().min(0).max(PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS),
  completed: z.boolean().optional().default(false),
});
export type ListenProgressRequest = z.infer<typeof ListenProgressRequestSchema>;

export const ListenProgressResponseSchema = z.object({
  listenId: UuidSchema,
  trackId: UuidSchema,
  droppedAtS: z.number().min(0),
  completed: z.boolean(),
  qualified: z.boolean(),
});
export type ListenProgressResponse = z.infer<typeof ListenProgressResponseSchema>;

export const ListenQualifyRequestSchema = z.object({
  trackId: UuidSchema,
});
export type ListenQualifyRequest = z.infer<typeof ListenQualifyRequestSchema>;

export const ListenQualifyResponseSchema = z.object({
  listenId: UuidSchema,
  trackId: UuidSchema,
  qualifiedAt: IsoDateTimeSchema,
  elapsedS: z.number().nonnegative(),
});
export type ListenQualifyResponse = z.infer<typeof ListenQualifyResponseSchema>;

export const VoteRequestSchema = z.object({
  trackId: UuidSchema,
});
export type VoteRequest = z.infer<typeof VoteRequestSchema>;

export const VoteResponseSchema = z.object({
  voteId: UuidSchema,
  trackId: UuidSchema,
  voted: z.literal(true),
  artistName: z.string().min(1).max(80),
  trackTitle: z.string().min(1).max(120),
  sourceKind: SourceKindSchema,
});
export type VoteResponse = z.infer<typeof VoteResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 5. Retention Curve & Artist Track Page                                     */
/* -------------------------------------------------------------------------- */

export const RetentionPointSchema = z.object({
  second: z.number().int().min(0).max(PLATFORM_LIMITS.RETENTION_WINDOW_SECONDS),
  remainingCount: NonNegativeIntSchema,
  remainingPct: z.number().min(0).max(100),
});
export type RetentionPoint = z.infer<typeof RetentionPointSchema>;

export const RetentionSummarySchema = z.object({
  totalListens: NonNegativeIntSchema,
  qualifiedListens: NonNegativeIntSchema,
  peakDropSecond: z.number().int().min(0).max(PLATFORM_LIMITS.RETENTION_WINDOW_SECONDS).nullable(),
  medianRetentionS: z.number().min(0).max(PLATFORM_LIMITS.RETENTION_WINDOW_SECONDS),
  points: z.array(RetentionPointSchema).length(PLATFORM_LIMITS.RETENTION_WINDOW_SECONDS + 1),
});
export type RetentionSummary = z.infer<typeof RetentionSummarySchema>;

export const UgcExportRecordSchema = z.object({
  id: UuidSchema,
  trackId: UuidSchema,
  caption: z.string().min(1).max(PLATFORM_LIMITS.UGC_MAX_CAPTION_CHARS),
  hookStartS: z.number().min(0),
  hookEndS: z.number().positive(),
  status: UgcExportStatusSchema,
  renderMs: NonNegativeIntSchema.nullable(),
  videoUrl: z.string().min(1).max(2048).nullable(),
  createdAt: IsoDateTimeSchema,
});
export type UgcExportRecord = z.infer<typeof UgcExportRecordSchema>;

export const LiveStageDemandSchema = z.object({
  pollAppearances: NonNegativeIntSchema,
  verifiedTicketVotes: NonNegativeIntSchema,
  stageWins: NonNegativeIntSchema,
  lastWonStage: z.enum(BREAK_STAGE_NAMES).nullable(),
  lastWonAt: IsoDateTimeSchema.nullable(),
});
export type LiveStageDemand = z.infer<typeof LiveStageDemandSchema>;

export const ArtistTrackDetailSchema = z.object({
  track: z.object({
    id: UuidSchema,
    title: z.string().min(1).max(120),
    artistName: z.string().min(1).max(80),
    sourceKind: SourceKindSchema,
    status: TrackStatusSchema,
    moderation: ModerationStatusSchema,
    durationS: z.number().positive().nullable(),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    audioUrl: z.string().min(1).max(2048).nullable(),
    isSeed: z.boolean(),
    createdAt: IsoDateTimeSchema,
  }),
  analysis: AnalysisViewSchema.nullable(),
  retention: RetentionSummarySchema,
  approvalRatePct: z.number().min(0).max(100),
  roundMedianApprovalRatePct: z.number().min(0).max(100),
  qualifiedListens: NonNegativeIntSchema,
  votes: NonNegativeIntSchema,
  contested: z.boolean(),
  ugcExports: z.array(UgcExportRecordSchema),
  liveStageDemand: LiveStageDemandSchema.optional(),
});
export type ArtistTrackDetail = z.infer<typeof ArtistTrackDetailSchema>;
export const TrackDetailResponseSchema = ArtistTrackDetailSchema;
export type TrackDetailResponse = ArtistTrackDetail;

export const ContestLabelRequestSchema = z.object({
  field: z.enum(['genre', 'moods', 'language', 'vocal', 'content_flags']).default('genre'),
  proposedValue: z.string().trim().min(1).max(80),
  reason: z.string().trim().min(5).max(500),
});
export type ContestLabelRequest = z.infer<typeof ContestLabelRequestSchema>;

export const ContestLabelResponseSchema = z.object({
  trackId: UuidSchema,
  recorded: z.literal(true),
  auditLogId: z.number().int().positive(),
});
export type ContestLabelResponse = z.infer<typeof ContestLabelResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 6. Private A&R / Label Dashboard, Blind Audit, CSV & Shortlist             */
/* -------------------------------------------------------------------------- */

export const DashboardTracksQuerySchema = z.object({
  sourceKind: z.union([SourceKindSchema, z.literal('all')]).optional().default('all'),
  dataOrigin: z.union([DataOriginSchema, z.literal('all')]).optional().default('all'),
  mode: z.enum(['inbox', 'triaged']).optional().default('triaged'),
  genres: z.array(GenreSchema).optional().default([]),
  languages: z.array(LanguageSchema).optional().default([]),
  moods: z.array(MoodSchema).optional().default([]),
  vocal: VocalTypeSchema.nullable().optional().default(null),
  catalogGaps: z.array(CatalogGapSchema).optional().default([]),
  antiBiasSeed: z.string().trim().max(64).optional(),
  enableAntiBias: z.boolean().optional().default(true),
});
export type DashboardTracksQuery = z.infer<typeof DashboardTracksQuerySchema>;
export const DashboardTracksRequestSchema = DashboardTracksQuerySchema;
export type DashboardTracksRequest = DashboardTracksQuery;

export const DashboardTrackItemSchema = z.object({
  trackId: UuidSchema,
  title: z.string().min(1).max(120),
  artistName: z.string().min(1).max(80),
  sourceKind: SourceKindSchema,
  status: TrackStatusSchema,
  moderation: ModerationStatusSchema,
  isSeed: z.boolean(),
  durationS: z.number().positive().nullable(),
  hookStartS: z.number().min(0),
  hookEndS: z.number().positive(),
  audioUrl: z.string().min(1).max(2048).nullable(),
  coverUrl: z.string().nullable().optional(),
  analysis: AnalysisViewSchema.nullable(),
  triage: TriageScoreResultSchema.nullable(),
  audience: z.object({
    totalListens: NonNegativeIntSchema,
    qualifiedListens: NonNegativeIntSchema,
    votes: NonNegativeIntSchema,
    wilsonScore: UnitIntervalSchema,
    medianRetentionS: z.number().min(0),
    ticketListens: NonNegativeIntSchema,
    ticketVotes: NonNegativeIntSchema,
    liveRoomListens: NonNegativeIntSchema,
    liveRoomVotes: NonNegativeIntSchema,
    seedListens: NonNegativeIntSchema,
    seedVotes: NonNegativeIntSchema,
  }),
  antiBiasInjected: z.boolean().optional().default(false),
  liveStageDemand: LiveStageDemandSchema.optional(),
  createdAt: IsoDateTimeSchema,
});
export type DashboardTrackItem = z.input<typeof DashboardTrackItemSchema>;

export const DashboardTracksResponseSchema = z.object({
  tracks: z.array(DashboardTrackItemSchema),
  total: NonNegativeIntSchema,
  minListens: z.number().int().positive(),
  aiProviderMode: z.enum(['gemini', 'mock']),
  storageDriver: z.enum(['s3', 'local']),
});
export type DashboardTracksResponse = z.input<typeof DashboardTracksResponseSchema>;

export const OverrideGenreRequestSchema = z.object({
  genre: GenreSchema,
  reason: z.string().trim().max(300).optional().default('Corecție manuală A&R'),
});
export type OverrideGenreRequest = z.infer<typeof OverrideGenreRequestSchema>;

export const OverrideGenreResponseSchema = z.object({
  trackId: UuidSchema,
  previousGenre: GenreSchema.nullable(),
  newGenre: GenreSchema,
  auditLogId: z.number().int().positive(),
});
export type OverrideGenreResponse = z.infer<typeof OverrideGenreResponseSchema>;

export const ModerateTrackRequestSchema = z.object({
  moderation: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(300).optional().default('Decizie moderare A&R'),
});
export type ModerateTrackRequest = z.infer<typeof ModerateTrackRequestSchema>;

export const ModerateTrackResponseSchema = z.object({
  trackId: UuidSchema,
  moderation: ModerationStatusSchema,
  auditLogId: z.number().int().positive(),
});
export type ModerateTrackResponse = z.infer<typeof ModerateTrackResponseSchema>;

/** Blind A&R side-by-side pair: strictly NO artistName, trackTitle, or vote counts before verdict. */
export const BlindAuditTrackSlotSchema = z
  .object({
    slot: z.enum(['A', 'B']),
    trackId: UuidSchema,
    audioUrl: z.string().min(1).max(2048),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    durationS: z.number().positive(),
    genre: GenreSchema,
    moods: z.array(MoodSchema).max(3),
    language: LanguageSchema,
    vocal: VocalTypeSchema,
  })
  .strict();
export type BlindAuditTrackSlot = z.infer<typeof BlindAuditTrackSlotSchema>;

export const BlindAuditPairResponseSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('pair'),
      genre: GenreSchema,
      trackA: BlindAuditTrackSlotSchema,
      trackB: BlindAuditTrackSlotSchema,
    })
    .strict(),
  z
    .object({
      status: z.literal('exhausted'),
    })
    .strict(),
]);
export type BlindAuditPairResponse = z.infer<typeof BlindAuditPairResponseSchema>;

export const BlindAuditSubmitRequestSchema = z.object({
  reviewerLabel: z.string().trim().min(2).max(64).default('A&R Demo Reviewer'),
  trackAId: UuidSchema,
  trackBId: UuidSchema,
  verdictA: BlindAuditVerdictSchema,
  verdictB: BlindAuditVerdictSchema,
  preferredTrackId: UuidSchema.nullable().optional().default(null),
  notes: z.string().trim().max(500).optional().default(''),
});
export type BlindAuditSubmitRequest = z.infer<typeof BlindAuditSubmitRequestSchema>;

export const BlindAuditTrackRevealSchema = z.object({
  trackId: UuidSchema,
  artistName: z.string().min(1).max(80),
  trackTitle: z.string().min(1).max(120),
  sourceKind: SourceKindSchema,
  wilsonScore: UnitIntervalSchema,
  qualifiedListens: NonNegativeIntSchema,
  votes: NonNegativeIntSchema,
  verdict: BlindAuditVerdictSchema,
});
export type BlindAuditTrackReveal = z.infer<typeof BlindAuditTrackRevealSchema>;

export const BlindAuditSubmitResponseSchema = z.object({
  auditId: UuidSchema,
  auditLogId: z.number().int().positive(),
  preferredTrackId: UuidSchema.nullable(),
  revealA: BlindAuditTrackRevealSchema,
  revealB: BlindAuditTrackRevealSchema,
});
export type BlindAuditSubmitResponse = z.infer<typeof BlindAuditSubmitResponseSchema>;

export const AuditLogRowSchema = z.object({
  id: z.number().int().positive(),
  actor: z.string().min(1).max(120),
  action: z.string().min(1).max(80),
  targetType: z.string().min(1).max(60),
  targetId: z.string().min(1).max(120),
  details: z.record(z.unknown()),
  createdAt: IsoDateTimeSchema,
});
export type AuditLogRow = z.infer<typeof AuditLogRowSchema>;

export const QrMetricsSummarySchema = z
  .object({
    scansToday: NonNegativeIntSchema,
    uniqueToday: NonNegativeIntSchema,
    totalScans: NonNegativeIntSchema.optional(),
    uniqueTotal: NonNegativeIntSchema.optional(),
    per5min: z.array(NonNegativeIntSchema),
    byCode: z.array(
      z
        .object({
          code: z.string().min(3).max(32),
          label: z.string().min(2).max(60),
          scans: NonNegativeIntSchema,
          unique: NonNegativeIntSchema,
        })
        .strict(),
    ),
  })
  .strict();
export type QrMetricsSummary = z.infer<typeof QrMetricsSummarySchema>;

export const DashboardMetricsResponseSchema = z.object({
  analysesCount: NonNegativeIntSchema,
  medianLatencyMs: NonNegativeIntSchema,
  maxLatencyMs: NonNegativeIntSchema,
  avgCostUsd: z.number().nonnegative(),
  totalCostUsd: z.number().nonnegative(),
  projectedCost10kUsd: z.number().nonnegative(),
  totalTracks: NonNegativeIntSchema,
  approvedTracks: NonNegativeIntSchema,
  pendingModerationTracks: NonNegativeIntSchema,
  totalQualifiedListens: NonNegativeIntSchema,
  liveRoomListens: NonNegativeIntSchema,
  ticketListens: NonNegativeIntSchema,
  seedListens: NonNegativeIntSchema,
  blindAuditsCompleted: NonNegativeIntSchema,
  aiProviderMode: z.enum(['gemini', 'mock']),
  storageDriver: z.enum(['s3', 'local']),
  aiRuntimeStatus: z.enum(['gemini_live', 'fallback_mock', 'mock_configured']).optional(),
  aiRuntimeLabel: z.string().max(120).optional(),
  activeTickets: NonNegativeIntSchema.optional(),
  qr: QrMetricsSummarySchema.optional(),
  breakTakeover: z
    .object({
      totalPolls: NonNegativeIntSchema,
      activePolls: NonNegativeIntSchema,
      totalTicketVotes: NonNegativeIntSchema,
      wildcardWins: NonNegativeIntSchema,
    })
    .optional(),
  auditLog: z.array(AuditLogRowSchema).max(100),
});
export type DashboardMetricsResponse = z.infer<typeof DashboardMetricsResponseSchema>;

export const TicketsImportRequestSchema = z.object({
  csvText: z.string().min(1).max(2_000_000),
});
export type TicketsImportRequest = z.infer<typeof TicketsImportRequestSchema>;

export const TicketsImportResponseSchema = z.object({
  received: NonNegativeIntSchema,
  imported: NonNegativeIntSchema,
  duplicates: NonNegativeIntSchema,
  invalid: NonNegativeIntSchema,
});
export type TicketsImportResponse = z.infer<typeof TicketsImportResponseSchema>;

/** Public shortlist: exact top 5 approved tracks in randomized order, STRICTLY NO vote counts. */
export const ShortlistItemSchema = z
  .object({
    trackId: UuidSchema,
    artistName: z.string().min(1).max(80),
    trackTitle: z.string().min(1).max(120),
    sourceKind: SourceKindSchema,
    genre: GenreSchema,
    moods: z.array(MoodSchema).max(3),
    audioUrl: z.string().min(1).max(2048).nullable(),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    distinctive: z.string().max(320).nullable(),
    aiLabel: z.literal(PLATFORM_LIMITS.AI_GENERATED_LABEL),
  })
  .strict();
export type ShortlistItem = z.infer<typeof ShortlistItemSchema>;

export const ShortlistResponseSchema = z
  .object({
    items: z.array(ShortlistItemSchema).max(PLATFORM_LIMITS.SHORTLIST_SIZE),
    partner: z.object({
      badge: z.literal('Partener fictiv al rundei'),
      name: z.string().min(1).max(80),
      description: z.string().min(1).max(240),
    }),
    aggregateStats: z.object({
      totalListens: NonNegativeIntSchema,
      completionRatePct: z.number().min(0).max(100),
      totalApprovedTracks: NonNegativeIntSchema,
    }),
  })
  .strict();
export type ShortlistResponse = z.infer<typeof ShortlistResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 7. UGC 9:16 FFmpeg Export                                                  */
/* -------------------------------------------------------------------------- */

export const UgcExportRequestSchema = z.object({
  caption: UgcCaptionSchema,
  hookStartS: z.number().min(0).optional(),
  durationS: z
    .number()
    .min(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS)
    .max(PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS)
    .optional()
    .default(PLATFORM_LIMITS.UGC_DEFAULT_CLIP_SECONDS),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'accentColor must be hex #RRGGBB')
    .optional()
    .default('#ff4d2e'),
  showAiBadge: z.boolean().optional(),
});
export type UgcExportRequest = z.infer<typeof UgcExportRequestSchema>;

export const UgcWorkerRenderRequestSchema = z.object({
  audioUrl: z.string().min(1).max(2048),
  startSec: z.number().min(0),
  durationSec: z
    .number()
    .min(PLATFORM_LIMITS.UGC_MIN_CLIP_SECONDS)
    .max(PLATFORM_LIMITS.UGC_MAX_CLIP_SECONDS)
    .default(PLATFORM_LIMITS.UGC_DEFAULT_CLIP_SECONDS),
  caption: UgcCaptionSchema,
  artistLabel: z.string().trim().min(1).max(120),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#ff4d2e'),
  trackTitle: z.string().trim().min(1).max(120).optional(),
  genreLabel: z.string().trim().min(1).max(80).optional(),
  showAiBadge: z.boolean().optional(),
});
export type UgcWorkerRenderRequest = z.infer<typeof UgcWorkerRenderRequestSchema>;
export const UgcRenderRequestSchema = UgcWorkerRenderRequestSchema;
export type UgcRenderRequest = UgcWorkerRenderRequest;

export const UgcWorkerRenderResponseSchema = z.object({
  ok: z.literal(true),
  mp4Base64: z.string().min(1),
  renderMs: NonNegativeIntSchema,
  sizeBytes: z.number().int().positive(),
  width: z.literal(1080),
  height: z.literal(1920),
});
export type UgcWorkerRenderResponse = z.infer<typeof UgcWorkerRenderResponseSchema>;

export const UgcExportResponseSchema = z.object({
  export: UgcExportRecordSchema,
});
export type UgcExportResponse = z.infer<typeof UgcExportResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 8. Break Takeover Live Polls (strict schemas, ticket-gated voting)         */
/* -------------------------------------------------------------------------- */

export const BreakStageNameSchema = z.enum(BREAK_STAGE_NAMES);
export const BreakPollStatusSchema = z.enum(BREAK_POLL_STATUSES);
export const BreakPollModeSchema = z.enum(BREAK_POLL_MODES);
export const EnergyTemplateSchema = z.enum(ENERGY_TEMPLATES);
export const BreakScreenModeSchema = z.enum(BREAK_SCREEN_MODES);
export const BreakReactionKindSchema = z.enum(BREAK_REACTION_KINDS);
export const BreakQueueItemStatusSchema = z.enum(BREAK_QUEUE_ITEM_STATUSES);
export const BreakQueueItemSourceSchema = z.enum(BREAK_QUEUE_ITEM_SOURCES);

export const BreakVibeInputSchema = z
  .object({
    genre: GenreSchema,
    energy: z.number().int().min(1).max(5),
  })
  .strict();
export type BreakVibeInput = z.infer<typeof BreakVibeInputSchema>;

export const SuggestBreakPollRequestSchema = z
  .object({
    stageName: BreakStageNameSchema,
    outgoingVibe: BreakVibeInputSchema,
    incomingVibe: BreakVibeInputSchema,
    optionCount: z
      .number()
      .int()
      .min(BREAK_POLL_OPTION_MIN)
      .max(BREAK_POLL_OPTION_MAX)
      .default(4),
  })
  .strict();
export type SuggestBreakPollRequest = z.infer<typeof SuggestBreakPollRequestSchema>;

export const SuggestedBreakOptionSchema = z
  .object({
    trackId: UuidSchema,
    title: z.string().min(1).max(120),
    artistName: z.string().min(1).max(80),
    genre: GenreSchema,
    moods: z.array(MoodSchema).min(1).max(3),
    wilsonScore: UnitIntervalSchema,
    isWildcard: z.boolean(),
    aiTransitionNote: z.string().trim().min(5).max(220),
  })
  .strict();
export type SuggestedBreakOption = z.infer<typeof SuggestedBreakOptionSchema>;

export const SuggestBreakPollResponseSchema = z
  .object({
    question: z.string().trim().min(5).max(140),
    outgoingVibeLabel: z.string().min(2).max(120),
    incomingVibeLabel: z.string().min(2).max(120),
    provider: z.string().min(1).max(40),
    model: z.string().min(1).max(100),
    aiLabel: z.literal(PLATFORM_LIMITS.AI_GENERATED_LABEL),
    options: z
      .array(SuggestedBreakOptionSchema)
      .min(BREAK_POLL_OPTION_MIN)
      .max(BREAK_POLL_OPTION_MAX),
  })
  .strict();
export type SuggestBreakPollResponse = z.infer<typeof SuggestBreakPollResponseSchema>;

export const CreateBreakPollOptionInputSchema = z
  .object({
    trackId: UuidSchema,
    slotOrder: z.number().int().min(1).max(BREAK_POLL_OPTION_MAX),
    isWildcard: z.boolean().default(false),
    aiTransitionNote: z.string().trim().min(5).max(220),
  })
  .strict();
export type CreateBreakPollOptionInput = z.infer<typeof CreateBreakPollOptionInputSchema>;

export const CreateBreakPollRequestSchema = z
  .object({
    stageName: BreakStageNameSchema,
    question: z.string().trim().min(5).max(140),
    outgoingVibe: z.string().trim().min(2).max(120),
    incomingVibe: z.string().trim().min(2).max(120),
    durationS: z.number().int().min(15).max(5400).default(60),
    breakMinutes: z.number().int().min(5).max(90).optional().default(20),
    mode: BreakPollModeSchema.optional(),
    picksMax: z.number().int().min(1).max(6).optional(),
    energyTemplate: EnergyTemplateSchema.nullable().optional(),
    sponsorLabel: z.string().trim().min(2).max(100).nullable().optional().default(null),
    aiGeneratedRationale: z.boolean().optional().default(true),
    aiProvider: z.string().trim().min(1).max(40).optional().default('gemini'),
    options: z
      .array(CreateBreakPollOptionInputSchema)
      .min(BREAK_POLL_OPTION_MIN)
      .max(BREAK_POLL_OPTION_MAX),
  })
  .strict();
export type CreateBreakPollRequest = z.infer<typeof CreateBreakPollRequestSchema>;

export const BreakPollOptionViewSchema = z
  .object({
    id: UuidSchema,
    trackId: UuidSchema,
    slotOrder: z.number().int().min(1).max(BREAK_POLL_OPTION_MAX),
    title: z.string().min(1).max(120),
    artistName: z.string().min(1).max(80),
    genre: GenreSchema,
    moods: z.array(MoodSchema).min(1).max(3),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    previewUrl: z.string().min(1).max(2048).nullable(),
    isWildcard: z.boolean(),
    aiTransitionNote: z.string().min(5).max(220),
    votes: NonNegativeIntSchema,
    percentage: z.number().min(0).max(100),
    wilsonScore: UnitIntervalSchema,
  })
  .strict();
export type BreakPollOptionView = z.infer<typeof BreakPollOptionViewSchema>;

export const BreakQueueItemViewSchema = z
  .object({
    id: UuidSchema,
    trackId: UuidSchema,
    title: z.string().min(1).max(120),
    artistName: z.string().min(1).max(80),
    genre: GenreSchema.optional(),
    moods: z.array(MoodSchema).max(3).optional(),
    durationS: z.number().positive().nullable().optional(),
    effectiveDurationS: z.number().positive().optional(),
    audioUrl: z.string().min(1).max(2048).nullable().optional(),
    previewUrl: z.string().min(1).max(2048).nullable().optional(),
    hookStartS: z.number().min(0).optional(),
    hookEndS: z.number().positive().optional(),
    position: z.number().int().nonnegative(),
    votes: NonNegativeIntSchema.optional(),
    status: BreakQueueItemStatusSchema,
    source: BreakQueueItemSourceSchema,
    fitsBreakWindow: z.boolean().optional(),
    startedAt: IsoDateTimeSchema.nullable().optional(),
    endedAt: IsoDateTimeSchema.nullable().optional(),
  })
  .strict();
export type BreakQueueItemView = z.infer<typeof BreakQueueItemViewSchema>;

export const BreakPollPulseSchema = z
  .object({
    votesPerMin: z.number().nonnegative(),
    reactions: z
      .object({
        moreEnergy: NonNegativeIntSchema,
        calmer: NonNegativeIntSchema,
        love: NonNegativeIntSchema,
      })
      .strict(),
  })
  .strict();
export type BreakPollPulse = z.infer<typeof BreakPollPulseSchema>;

export const BreakPollViewSchema = z
  .object({
    id: UuidSchema,
    stageName: BreakStageNameSchema,
    question: z.string().min(5).max(140),
    outgoingVibe: z.string().min(2).max(120),
    incomingVibe: z.string().min(2).max(120),
    sponsorLabel: z.string().nullable(),
    sponsorOn: z.boolean().optional(),
    aiGeneratedRationale: z.boolean(),
    aiProvider: z.string(),
    aiLabel: z.literal(PLATFORM_LIMITS.AI_GENERATED_LABEL),
    status: BreakPollStatusSchema,
    durationS: z.number().int(),
    startsAt: IsoDateTimeSchema,
    endsAt: IsoDateTimeSchema,
    closedAt: IsoDateTimeSchema.nullable(),
    remainingMs: NonNegativeIntSchema,
    serverNow: IsoDateTimeSchema,
    totalVotes: NonNegativeIntSchema,
    votesPerMinute: z.number().nonnegative(),
    winnerTrackId: UuidSchema.nullable(),
    options: z
      .array(BreakPollOptionViewSchema)
      .min(BREAK_POLL_OPTION_MIN)
      .max(BREAK_POLL_OPTION_MAX),
    mode: BreakPollModeSchema.optional(),
    picksMax: z.number().int().min(1).max(6).optional(),
    breakMinutes: z.number().int().min(5).max(90).optional(),
    energyTemplate: EnergyTemplateSchema.nullable().optional(),
    queueLocked: z.boolean().optional(),
    paused: z.boolean().optional(),
    pausedAt: IsoDateTimeSchema.nullable().optional(),
    relaunchedFrom: UuidSchema.nullable().optional(),
    screenMode: BreakScreenModeSchema.optional(),
    queue: z.array(BreakQueueItemViewSchema).optional(),
    nowPlaying: BreakQueueItemViewSchema.nullable().optional(),
    pulse: BreakPollPulseSchema.optional(),
  })
  .strict();
export type BreakPollView = z.infer<typeof BreakPollViewSchema>;

export const ActiveBreakPollResponseSchema = z
  .object({
    stageName: BreakStageNameSchema,
    poll: BreakPollViewSchema.nullable(),
    lastClosedPoll: BreakPollViewSchema.nullable(),
    viewer: z
      .object({
        hasSession: z.boolean(),
        voterKind: z.enum(['ticket', 'live_room', 'seed']).nullable(),
        hasTicket: z.boolean(),
        hasVoted: z.boolean(),
        votedOptionId: UuidSchema.nullable(),
        votedOptionIds: z.array(UuidSchema).optional(),
        earlyScoutWon: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type ActiveBreakPollResponse = z.infer<typeof ActiveBreakPollResponseSchema>;

export const CastBreakVoteRequestSchema = z
  .object({
    optionId: UuidSchema,
  })
  .strict();
export type CastBreakVoteRequest = z.infer<typeof CastBreakVoteRequestSchema>;

export const CastBreakVoteResponseSchema = z
  .object({
    pollId: UuidSchema,
    optionId: UuidSchema,
    totalVotes: NonNegativeIntSchema,
    poll: BreakPollViewSchema,
  })
  .strict();
export type CastBreakVoteResponse = z.infer<typeof CastBreakVoteResponseSchema>;

export const CloseBreakPollResponseSchema = z
  .object({
    poll: BreakPollViewSchema,
    winnerTrackId: UuidSchema.nullable(),
    tieBreakUsed: z.enum(['votes', 'wilson', 'slot_order', 'none']),
  })
  .strict();
export type CloseBreakPollResponse = z.infer<typeof CloseBreakPollResponseSchema>;

export const DemoTicketResponseSchema = z
  .object({
    code: z.string().min(4).max(64),
    isDemoUtility: z.literal(true),
    note: z.string().min(5).max(240),
  })
  .strict();
export type DemoTicketResponse = z.infer<typeof DemoTicketResponseSchema>;

export const WORKER_SIGNATURE_HEADER = 'x-hackstage-signature';
export const WORKER_TIMESTAMP_HEADER = 'x-hackstage-timestamp';

/* -------------------------------------------------------------------------- */
/* 9. DJ Console v2 Extensions (Ballots, Reactions, Timer, Queue, Settings)   */
/* -------------------------------------------------------------------------- */

export const CastBreakBallotRequestSchema = z
  .object({
    optionIds: z.array(UuidSchema).min(1).max(6),
  })
  .strict();
export type CastBreakBallotRequest = z.infer<typeof CastBreakBallotRequestSchema>;

export const CastBreakBallotResponseSchema = z
  .object({
    pollId: UuidSchema,
    optionIds: z.array(UuidSchema).min(1).max(6),
    totalVotes: NonNegativeIntSchema,
    poll: BreakPollViewSchema,
  })
  .strict();
export type CastBreakBallotResponse = z.infer<typeof CastBreakBallotResponseSchema>;

export const BreakReactionRequestSchema = z
  .object({
    kind: BreakReactionKindSchema,
  })
  .strict();
export type BreakReactionRequest = z.infer<typeof BreakReactionRequestSchema>;

export const BreakTimerActionRequestSchema = z
  .object({
    action: z.enum(['add30', 'pause', 'resume', 'end']),
  })
  .strict();
export type BreakTimerActionRequest = z.infer<typeof BreakTimerActionRequestSchema>;

export const BreakQueueReorderRequestSchema = z
  .object({
    order: z.array(UuidSchema).min(1).max(64),
  })
  .strict();
export type BreakQueueReorderRequest = z.infer<typeof BreakQueueReorderRequestSchema>;

export const BreakQueueAdvanceRequestSchema = z
  .object({
    action: z.enum(['next', 'skip', 'backup', 'unlock']),
  })
  .strict();
export type BreakQueueAdvanceRequest = z.infer<typeof BreakQueueAdvanceRequestSchema>;

export const StageSettingsPatchRequestSchema = z
  .object({
    backupTrackId: UuidSchema.nullable().optional(),
    sponsorLabel: z.string().trim().min(2).max(100).nullable().optional(),
    sponsorOn: z.boolean().optional(),
    screenMode: BreakScreenModeSchema.optional(),
  })
  .strict();
export type StageSettingsPatchRequest = z.infer<typeof StageSettingsPatchRequestSchema>;

export const StageSettingsViewSchema = z
  .object({
    stageName: BreakStageNameSchema,
    backupTrackId: UuidSchema.nullable(),
    sponsorLabel: z.string().nullable(),
    sponsorOn: z.boolean(),
    screenMode: BreakScreenModeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type StageSettingsView = z.infer<typeof StageSettingsViewSchema>;

/* -------------------------------------------------------------------------- */
/* 10. Non-Destructive Artist Audio Section Editor (Wave 2)                   */
/* -------------------------------------------------------------------------- */

export const AudioEditOpSchema = z.enum(AUDIO_EDIT_OPS);
export type AudioEditOp = z.infer<typeof AudioEditOpSchema>;

export const AudioEditStatusSchema = z.enum(AUDIO_EDIT_STATUSES);
export type AudioEditStatus = z.infer<typeof AudioEditStatusSchema>;

export const ReplacementUploadPurposeSchema = z.enum(['range', 'master']);
export type ReplacementUploadPurpose = z.infer<typeof ReplacementUploadPurposeSchema>;

export const ReplacementUploadInitRequestSchema = z
  .object({
    fileName: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^/\\\0]+$/, 'fileName must not contain path separators'),
    mime: AudioMimeTypeSchema,
    sizeBytes: z.number().int().positive().max(PLATFORM_LIMITS.MAX_UPLOAD_BYTES),
    purpose: ReplacementUploadPurposeSchema,
  })
  .strict();
export type ReplacementUploadInitRequest = z.infer<typeof ReplacementUploadInitRequestSchema>;

export const ReplacementUploadInitResponseSchema = z
  .object({
    uploadId: UuidSchema,
    storageKey: z.string().min(1).max(512).optional(),
    uploadUrl: z.string().min(1).max(2048),
    method: z.literal('PUT'),
    headers: z.record(z.string()),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type ReplacementUploadInitResponse = z.infer<typeof ReplacementUploadInitResponseSchema>;

export const CreateAudioEditRequestSchema = z
  .object({
    op: z.enum(['cut', 'replace_range', 'replace_all']),
    startS: z.number().min(0).optional(),
    endS: z.number().positive().optional(),
    fadeMs: z.number().int().min(0).max(500).optional(),
    uploadId: UuidSchema.optional(),
    replacementKey: z.string().min(1).max(512).optional(),
  })
  .strict();
export type CreateAudioEditRequest = z.infer<typeof CreateAudioEditRequestSchema>;

export const CreateAudioEditResponseSchema = z
  .object({
    editId: UuidSchema,
    previewUrl: z.string().min(1).max(2048),
    durationS: z.number().positive(),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive().optional(),
    trimStartS: z.number().min(0).nullable(),
    trimEndS: z.number().positive().nullable(),
    joinAtS: z.number().min(0),
    renderMs: NonNegativeIntSchema.optional(),
  })
  .strict();
export type CreateAudioEditResponse = z.infer<typeof CreateAudioEditResponseSchema>;

export const PublishAudioEditResponseSchema = z
  .object({
    audioVersion: NonNegativeIntSchema,
    durationS: z.number().positive(),
    hookStartS: z.number().min(0),
    hookEndS: z.number().positive(),
    moderation: ModerationStatusSchema,
  })
  .strict();
export type PublishAudioEditResponse = z.infer<typeof PublishAudioEditResponseSchema>;

export const RevertAudioEditRequestSchema = z
  .object({
    toEditId: UuidSchema.nullable(),
  })
  .strict();
export type RevertAudioEditRequest = z.infer<typeof RevertAudioEditRequestSchema>;

export const AudioEditItemSchema = z
  .object({
    editId: UuidSchema,
    version: NonNegativeIntSchema.nullable().optional(),
    baseVersion: NonNegativeIntSchema.optional(),
    op: AudioEditOpSchema,
    startS: z.number().min(0).nullable(),
    endS: z.number().positive().nullable(),
    durationS: z.number().positive().nullable(),
    status: AudioEditStatusSchema,
    createdAt: IsoDateTimeSchema.optional(),
    publishedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AudioEditItem = z.infer<typeof AudioEditItemSchema>;
export const AudioEditSchema = AudioEditItemSchema;
export type AudioEdit = AudioEditItem;

export const AudioEditHistoryResponseSchema = z
  .object({
    audioVersion: NonNegativeIntSchema.optional(),
    original: z
      .object({
        durationS: z.number().positive().nullable(),
        createdAt: IsoDateTimeSchema,
      })
      .strict(),
    items: z.array(AudioEditItemSchema),
  })
  .strict();
export type AudioEditHistoryResponse = z.infer<typeof AudioEditHistoryResponseSchema>;

export const WorkerAudioEditRequestSchema = z
  .object({
    sourceUrl: z.string().min(1).max(2048),
    replacementUrl: z.string().min(1).max(2048).optional(),
    op: z.enum(['cut', 'replace_range', 'replace_all']),
    startS: z.number().min(0).optional(),
    endS: z.number().positive().optional(),
    fadeS: z.number().min(0).max(0.5).default(0.12),
    resultPutUrl: z.string().min(1).max(2048).optional(),
  })
  .strict();
export type WorkerAudioEditRequest = z.infer<typeof WorkerAudioEditRequestSchema>;

export const WorkerAudioEditResponseSchema = z
  .object({
    ok: z.literal(true),
    durationS: z.number().positive(),
    sizeBytes: z.number().int().positive(),
    sha256: Sha256HexSchema,
    renderMs: NonNegativeIntSchema,
  })
  .strict();
export type WorkerAudioEditResponse = z.infer<typeof WorkerAudioEditResponseSchema>;

/* -------------------------------------------------------------------------- */
/* 11. Label Workspace: Catalog Needs, Artist Roster & Notes, QR Codes        */
/* -------------------------------------------------------------------------- */

export const CatalogNeedSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9_-]+$/, 'need id must be alphanumeric/slug'),
    label: z.string().trim().min(3).max(140),
    description: z.string().trim().max(400).optional(),
    genres: z.array(GenreSchema).max(GENRES.length).default([]),
    languages: z.array(LanguageSchema).max(LANGUAGES.length).default([]),
    vocals: z.array(VocalTypeSchema).max(VOCAL_TYPES.length).default([]),
    moods: z.array(MoodSchema).max(MOODS.length).default([]),
    urgent: z.boolean().default(false),
    hidden: z.boolean().default(false),
    sortOrder: z.number().int().default(0),
    updatedAt: IsoDateTimeSchema.optional(),
    updatedBy: z.string().min(1).max(80).optional(),
  })
  .strict();
export type CatalogNeed = z.infer<typeof CatalogNeedSchema>;

export const CatalogNeedUpsertRequestSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9_-]+$/)
      .optional(),
    label: z.string().trim().min(3).max(140),
    description: z.string().trim().max(400).optional(),
    genres: z.array(GenreSchema).max(GENRES.length).default([]),
    languages: z.array(LanguageSchema).max(LANGUAGES.length).default([]),
    vocals: z.array(VocalTypeSchema).max(VOCAL_TYPES.length).default([]),
    moods: z.array(MoodSchema).max(MOODS.length).default([]),
    urgent: z.boolean().optional().default(false),
    hidden: z.boolean().optional().default(false),
    sortOrder: z.number().int().optional().default(0),
  })
  .strict();
export type CatalogNeedUpsertRequest = z.infer<typeof CatalogNeedUpsertRequestSchema>;

export const CatalogNeedsResponseSchema = z
  .object({
    needs: z.array(CatalogNeedSchema),
  })
  .strict();
export type CatalogNeedsResponse = z.infer<typeof CatalogNeedsResponseSchema>;

export const ArtistRosterStatusSchema = z.enum(ARTIST_ROSTER_STATUSES);
export type ArtistRosterStatus = z.infer<typeof ArtistRosterStatusSchema>;

export const ArtistNoteSchema = z
  .object({
    id: z.number().int().positive(),
    artistId: UuidSchema,
    body: z.string().trim().min(1).max(1000),
    author: z.string().min(1).max(80),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ArtistNote = z.infer<typeof ArtistNoteSchema>;

export const CreateArtistNoteRequestSchema = z
  .object({
    body: z.string().trim().min(1).max(1000),
  })
  .strict();
export type CreateArtistNoteRequest = z.infer<typeof CreateArtistNoteRequestSchema>;

export const UpdateArtistRosterRequestSchema = z
  .object({
    status: ArtistRosterStatusSchema,
  })
  .strict();
export type UpdateArtistRosterRequest = z.infer<typeof UpdateArtistRosterRequestSchema>;

export const ArtistRosterItemSchema = z
  .object({
    artistId: UuidSchema,
    stageName: z.string().min(1).max(80),
    avatarUrl: z.string().nullable().optional(),
    isSigned: z.boolean(),
    visibleToAr: z.boolean().optional(),
    status: ArtistRosterStatusSchema,
    trackCount: NonNegativeIntSchema,
    followerCount: NonNegativeIntSchema.optional(),
    topTrack: z
      .object({
        trackId: UuidSchema,
        title: z.string().min(1).max(120),
        votes: NonNegativeIntSchema,
        qualifiedListens: NonNegativeIntSchema,
        wilsonScore: UnitIntervalSchema.optional(),
      })
      .strict()
      .nullable(),
    latestNote: ArtistNoteSchema.nullable(),
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type ArtistRosterItem = z.infer<typeof ArtistRosterItemSchema>;
export const ArtistRosterSchema = ArtistRosterItemSchema;
export type ArtistRoster = ArtistRosterItem;

export const ArtistRosterListResponseSchema = z
  .object({
    artists: z.array(ArtistRosterItemSchema),
  })
  .strict();
export type ArtistRosterListResponse = z.infer<typeof ArtistRosterListResponseSchema>;

export const QrTargetSchema = z.enum(QR_TARGETS);
export type QrTarget = z.infer<typeof QrTargetSchema>;

export const QrCodeSchema = z
  .object({
    id: UuidSchema,
    code: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{3,32}$/, 'qr code must be 3..32 lowercase alphanumeric/hyphen chars'),
    label: z.string().trim().min(2).max(60),
    target: QrTargetSchema,
    stageName: BreakStageNameSchema.nullable(),
    active: z.boolean(),
    scansToday: NonNegativeIntSchema.optional(),
    uniqueToday: NonNegativeIntSchema.optional(),
    totalScans: NonNegativeIntSchema.optional(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type QrCode = z.infer<typeof QrCodeSchema>;

export const CreateQrCodeRequestSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[a-z0-9-]{3,32}$/)
      .optional(),
    label: z.string().trim().min(2).max(60),
    target: QrTargetSchema,
    stageName: BreakStageNameSchema.nullable().optional().default(null),
  })
  .strict();
export type CreateQrCodeRequest = z.infer<typeof CreateQrCodeRequestSchema>;

export const UpdateQrCodeRequestSchema = z
  .object({
    label: z.string().trim().min(2).max(60).optional(),
    active: z.boolean().optional(),
  })
  .strict();
export type UpdateQrCodeRequest = z.infer<typeof UpdateQrCodeRequestSchema>;

/* -------------------------------------------------------------------------- */
/* 12. Fan Profile (Art. 9.5 Anonymous) & Artist Studio Analytics             */
/* -------------------------------------------------------------------------- */

export const FanAvatarColorSchema = z.enum(FAN_AVATAR_COLORS);
export type FanAvatarColor = z.infer<typeof FanAvatarColorSchema>;

export const FanBadgeIdSchema = z.enum(FAN_BADGE_IDS);
export type FanBadgeId = z.infer<typeof FanBadgeIdSchema>;

export const FanProfileCosmeticsSchema = z
  .object({
    displayName: z.string().trim().min(2).max(24).nullable(),
    avatarColor: FanAvatarColorSchema,
    favoriteGenres: z.array(GenreSchema).max(3),
  })
  .strict();
export type FanProfileCosmetics = z.infer<typeof FanProfileCosmeticsSchema>;

export const UpdateFanProfileRequestSchema = z
  .object({
    displayName: z.string().trim().min(2).max(24).nullable().optional(),
    avatarColor: FanAvatarColorSchema.optional(),
    favoriteGenres: z.array(GenreSchema).max(3).optional(),
  })
  .strict();
export type UpdateFanProfileRequest = z.infer<typeof UpdateFanProfileRequestSchema>;

export const FanBadgeStatusSchema = z
  .object({
    id: z.string().min(2).max(40),
    unlocked: z.boolean(),
  })
  .strict();
export type FanBadgeStatus = z.infer<typeof FanBadgeStatusSchema>;

export const FollowedArtistSummarySchema = z
  .object({
    id: UuidSchema,
    stageName: z.string().min(1).max(80),
    avatarUrl: z.string().nullable(),
    trackCount: NonNegativeIntSchema,
    nextShowDate: z.string().nullable().optional(),
    nextShowCity: z.string().nullable().optional(),
  })
  .strict();
export type FollowedArtistSummary = z.infer<typeof FollowedArtistSummarySchema>;

export const FanProfileSchema = z
  .object({
    voterId: UuidSchema,
    shortId: z.string().min(2).max(16),
    kind: z.enum(['live_room', 'ticket', 'seed']),
    profile: FanProfileCosmeticsSchema,
    stats: z
      .object({
        discovered: NonNegativeIntSchema,
        votes: NonNegativeIntSchema,
        favorites: NonNegativeIntSchema,
        breakWinsPredicted: NonNegativeIntSchema,
        playlistsCount: NonNegativeIntSchema,
        followingCount: NonNegativeIntSchema,
      })
      .strict(),
    badges: z.array(FanBadgeStatusSchema),
    following: z.array(FollowedArtistSummarySchema),
    recentPlays: z.array(z.record(z.unknown())).optional(),
  })
  .strict();
export type FanProfile = z.infer<typeof FanProfileSchema>;

export const RecordPlayHistoryRequestSchema = z
  .object({
    trackId: UuidSchema.optional(),
    linkId: UuidSchema.optional(),
  })
  .strict()
  .refine((v) => Boolean(v.trackId) !== Boolean(v.linkId), {
    message: 'Provide exactly one of trackId or linkId',
  });
export type RecordPlayHistoryRequest = z.infer<typeof RecordPlayHistoryRequestSchema>;

export const ArtistSocialKeySchema = z.enum(ARTIST_SOCIAL_KEYS);
export type ArtistSocialKey = z.infer<typeof ArtistSocialKeySchema>;

export const ArtistSocialLinksSchema = z
  .object({
    instagram: z.string().url().max(300).startsWith('https://').optional(),
    tiktok: z.string().url().max(300).startsWith('https://').optional(),
    spotify: z.string().url().max(300).startsWith('https://').optional(),
    apple_music: z.string().url().max(300).startsWith('https://').optional(),
    youtube: z.string().url().max(300).startsWith('https://').optional(),
    soundcloud: z.string().url().max(300).startsWith('https://').optional(),
    website: z.string().url().max(300).startsWith('https://').optional(),
  })
  .strict();
export type ArtistSocialLinks = z.infer<typeof ArtistSocialLinksSchema>;

export const ArtistTrackPerformanceRowSchema = z
  .object({
    trackId: UuidSchema,
    title: z.string().min(1).max(120),
    coverUrl: z.string().nullable().optional(),
    status: TrackStatusSchema,
    moderation: ModerationStatusSchema,
    qualifiedListens: NonNegativeIntSchema,
    votes: NonNegativeIntSchema,
    approvalRatePct: z.number().min(0).max(100),
    favoritesSaves: NonNegativeIntSchema,
    playlistAdds: NonNegativeIntSchema,
    completionRatePct: z.number().min(0).max(100),
    stageWins: NonNegativeIntSchema,
    stageAppearances: NonNegativeIntSchema.optional(),
  })
  .strict();
export type ArtistTrackPerformanceRow = z.infer<typeof ArtistTrackPerformanceRowSchema>;

export const ArtistAnalyticsSchema = z
  .object({
    kpis: z
      .object({
        totalListens: NonNegativeIntSchema,
        favoritesSaves: NonNegativeIntSchema,
        playlistAdds: NonNegativeIntSchema,
        completionRatePct: z.number().min(0).max(100),
        stageWins: NonNegativeIntSchema,
        stageAppearances: NonNegativeIntSchema,
        followers: NonNegativeIntSchema,
      })
      .strict(),
    tracks: z.array(ArtistTrackPerformanceRowSchema),
    retentionAll: RetentionSummarySchema,
    retentionByTrack: z.record(UuidSchema, RetentionSummarySchema),
    audience: z
      .object({
        liveRoomCount: NonNegativeIntSchema,
        ticketCount: NonNegativeIntSchema,
        repeatListenersCount: NonNegativeIntSchema,
        repeatRatePct: z.number().min(0).max(100),
        topMoods: z.array(
          z
            .object({
              mood: MoodSchema,
              count: NonNegativeIntSchema,
              approvalPct: z.number().min(0).max(100),
            })
            .strict(),
        ),
        topTags: z.array(
          z
            .object({
              tag: GenreSchema,
              count: NonNegativeIntSchema,
            })
            .strict(),
        ),
      })
      .strict(),
  })
  .strict();
export type ArtistAnalytics = z.infer<typeof ArtistAnalyticsSchema>;
export const ArtistAnalyticsResponseSchema = ArtistAnalyticsSchema;
export type ArtistAnalyticsResponse = ArtistAnalytics;
