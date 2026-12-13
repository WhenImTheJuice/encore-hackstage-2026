/**
 * HACKSTAGE 2026 shared taxonomy and platform constants.
 * Single source of truth for enum values used by Zod contracts, SQL CHECK constraints,
 * the AI analysis prompt, deterministic triage/Catalog Gap Radar, and Romanian UI labels.
 * Zero real artist or brand names appear anywhere in this module.
 */

export const GENRES = [
  'trap',
  'drill',
  'hip_hop',
  'pop',
  'indie_alternativ',
  'rnb_soul',
  'house',
  'techno',
  'drum_and_bass',
  'manele_trap',
  'etno_fusion',
  'rock_metal',
  'electronic_experimental',
  'altele',
] as const;
export type Genre = (typeof GENRES)[number];

export const GENRE_LABELS: Readonly<Record<Genre, string>> = {
  trap: 'Trap',
  drill: 'Drill',
  hip_hop: 'Hip-Hop',
  pop: 'Pop',
  indie_alternativ: 'Indie / Alternativ',
  rnb_soul: 'R&B / Soul',
  house: 'House',
  techno: 'Techno',
  drum_and_bass: 'Drum & Bass',
  manele_trap: 'Manele Trap',
  etno_fusion: 'Etno Fusion',
  rock_metal: 'Rock / Metal',
  electronic_experimental: 'Electronic / Experimental',
  altele: 'Altele',
};

export const MOODS = [
  'energic',
  'melancolic',
  'agresiv',
  'relaxat',
  'festiv',
  'intunecat',
] as const;
export type Mood = (typeof MOODS)[number];

export const MOOD_LABELS: Readonly<Record<Mood, string>> = {
  energic: 'Energic',
  melancolic: 'Melancolic',
  agresiv: 'Agresiv',
  relaxat: 'Relaxat',
  festiv: 'Festiv',
  intunecat: 'Întunecat',
};

export const LANGUAGES = ['ro', 'en', 'ro_en', 'instrumental', 'other'] as const;
export type Language = (typeof LANGUAGES)[number];

export const LANGUAGE_LABELS: Readonly<Record<Language, string>> = {
  ro: 'Română',
  en: 'Engleză',
  ro_en: 'Română + Engleză',
  instrumental: 'Instrumental',
  other: 'Altă limbă',
};

export const VOCAL_TYPES = ['male', 'female', 'duet', 'group', 'instrumental'] as const;
export type VocalType = (typeof VOCAL_TYPES)[number];

export const VOCAL_TYPE_LABELS: Readonly<Record<VocalType, string>> = {
  male: 'Voce masculină',
  female: 'Voce feminină',
  duet: 'Duet',
  group: 'Grup',
  instrumental: 'Fără voce (instrumental)',
};

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

export const CONFIDENCE_LABELS: Readonly<Record<ConfidenceLevel, string>> = {
  high: 'Încredere ridicată',
  medium: 'Încredere medie',
  low: 'Încredere scăzută (necesită verificare)',
};

export const CONTENT_FLAGS = [
  'explicit',
  'hate_suspected',
  'low_audio_quality',
  'copyright_suspected',
] as const;
export type ContentFlag = (typeof CONTENT_FLAGS)[number];

export const CONTENT_FLAG_LABELS: Readonly<Record<ContentFlag, string>> = {
  explicit: 'Limbaj explicit',
  hate_suspected: 'Suspect discurs instigator',
  low_audio_quality: 'Calitate audio scăzută',
  copyright_suspected: 'Risc potențial drepturi',
};

export const SOURCE_KINDS = ['demo', 'talent_program', 'pre_release'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** Regulation art. 9.1 compliant generic labels only. */
export const SOURCE_KIND_LABELS: Readonly<Record<SourceKind, string>> = {
  demo: 'Artiști noi',
  talent_program: 'Din concursuri',
  pre_release: 'Lansările noastre',
};

export const UPLOAD_SOURCE_LABELS: Readonly<Record<SourceKind, string>> = {
  demo: 'Artiști noi',
  talent_program: 'Din concursuri',
  pre_release: 'Lansările noastre',
};

export const DATA_ORIGINS = ['live_room', 'ticket', 'seed'] as const;
export type DataOrigin = (typeof DATA_ORIGINS)[number];

export const DATA_ORIGIN_LABELS: Readonly<Record<DataOrigin, string>> = {
  live_room: 'Date reale din sală',
  ticket: 'Bilet verificat',
  seed: 'Date de test',
};

export const TRACK_STATUSES = ['uploaded', 'analyzing', 'ready', 'failed'] as const;
export type TrackStatus = (typeof TRACK_STATUSES)[number];

export const MODERATION_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

export const BLIND_AUDIT_VERDICTS = ['sign', 'studio_session', 'pass'] as const;
export type BlindAuditVerdict = (typeof BLIND_AUDIT_VERDICTS)[number];

export const BLIND_AUDIT_VERDICT_LABELS: Readonly<Record<BlindAuditVerdict, string>> = {
  sign: 'Semnare',
  studio_session: 'Sesiune studio',
  pass: 'Nu acum',
};

export const GAP_PRIORITIES = ['high', 'medium'] as const;
export type GapPriority = (typeof GAP_PRIORITIES)[number];

export const GAP_PRIORITY_LABELS: Readonly<Record<GapPriority, string>> = {
  high: 'Urgent',
  medium: 'Normal',
};

export const GAP_PRIORITY_BONUS: Readonly<Record<GapPriority, number>> = {
  high: 15,
  medium: 8,
};

/** Break Takeover live poll taxonomy (Art. 9.1 compliant generic stage names only). */
export const BREAK_STAGE_NAMES = [
  'Scena Principala',
  'Scena Apus',
  'Scena Noapte',
] as const;
export type BreakStageName = (typeof BREAK_STAGE_NAMES)[number];

export const BREAK_STAGE_LABELS: Readonly<Record<BreakStageName, string>> = {
  'Scena Principala': 'Scena Principală',
  'Scena Apus': 'Scena Apus',
  'Scena Noapte': 'Scena Noapte',
};

export const BREAK_POLL_STATUSES = ['active', 'closed', 'cancelled'] as const;
export type BreakPollStatus = (typeof BREAK_POLL_STATUSES)[number];

export const BREAK_POLL_DURATIONS_S = [30, 60, 90, 120] as const;

export const BREAK_POLL_OPTION_MIN = 2 as const;
export const BREAK_POLL_OPTION_MAX = 12 as const;

export const ENERGY_TEMPLATES = ['rise', 'fall', 'wave', 'steady'] as const;
export type EnergyTemplate = (typeof ENERGY_TEMPLATES)[number];

export const ENERGY_TEMPLATE_LABELS: Readonly<Record<EnergyTemplate, string>> = {
  rise: 'Urcă',
  fall: 'Coboară',
  wave: 'Val',
  steady: 'Constant',
};

export const BREAK_POLL_MODES = ['single', 'playlist'] as const;
export type BreakPollMode = (typeof BREAK_POLL_MODES)[number];

export const BREAK_SCREEN_MODES = ['auto', 'vote', 'queue', 'sponsor', 'qr'] as const;
export type BreakScreenMode = (typeof BREAK_SCREEN_MODES)[number];

export const BREAK_REACTION_KINDS = ['more_energy', 'calmer', 'love'] as const;
export type BreakReactionKind = (typeof BREAK_REACTION_KINDS)[number];

export const BREAK_QUEUE_ITEM_STATUSES = ['queued', 'playing', 'played', 'skipped'] as const;
export type BreakQueueItemStatus = (typeof BREAK_QUEUE_ITEM_STATUSES)[number];

export const BREAK_QUEUE_ITEM_SOURCES = ['vote', 'dj', 'backup'] as const;
export type BreakQueueItemSource = (typeof BREAK_QUEUE_ITEM_SOURCES)[number];

export const AUDIO_EDIT_OPS = ['cut', 'replace_range', 'replace_all', 'revert'] as const;
export type AudioEditOp = (typeof AUDIO_EDIT_OPS)[number];

export const AUDIO_EDIT_STATUSES = ['preview', 'live', 'superseded', 'discarded', 'failed'] as const;
export type AudioEditStatus = (typeof AUDIO_EDIT_STATUSES)[number];

export const ARTIST_ROSTER_STATUSES = ['new', 'watching', 'talking', 'signed', 'not_now'] as const;
export type ArtistRosterStatus = (typeof ARTIST_ROSTER_STATUSES)[number];

export const QR_TARGETS = ['vote', 'break', 'pass', 'demo_claim'] as const;
export type QrTarget = (typeof QR_TARGETS)[number];

export const FAN_AVATAR_COLORS = ['pink', 'green', 'gold', 'cyan', 'violet', 'white'] as const;
export type FanAvatarColor = (typeof FAN_AVATAR_COLORS)[number];

export const FAN_BADGE_IDS = [
  'first_wave',
  'formed_taste',
  'live_stage',
  'discoverer',
  'curator',
  'supporter',
] as const;
export type FanBadgeId = (typeof FAN_BADGE_IDS)[number];

export const ARTIST_SOCIAL_KEYS = [
  'instagram',
  'tiktok',
  'spotify',
  'apple_music',
  'youtube',
  'soundcloud',
  'website',
] as const;
export type ArtistSocialKey = (typeof ARTIST_SOCIAL_KEYS)[number];

export const DEFAULT_BREAK_SPONSOR_LABEL =
  'Break oferit de Scena Sonora Partner (fictiv)';

export interface CatalogGapDefinition {
  id: string;
  label: string;
  description: string;
  genres: Genre[];
  languages: Language[];
  vocals: VocalType[];
  moods: Mood[];
  priority: GapPriority;
  active: boolean;
}

/** Three editable default needs shown in Inbox on first load. */
export const DEFAULT_CATALOG_GAPS: readonly CatalogGapDefinition[] = [
  {
    id: 'gap-female-rnb-trap-ro',
    label: 'Voce feminină R&B/Trap în română',
    description:
      'Voci feminine R&B/Soul sau Trap cu versuri în română.',
    genres: ['rnb_soul', 'trap'],
    languages: ['ro', 'ro_en'],
    vocals: ['female'],
    moods: [],
    priority: 'high',
    active: true,
  },
  {
    id: 'gap-house-electronic-festiv-summer',
    label: 'House/Electronic festiv pentru scenele de vară',
    description:
      'Piese House, Techno sau Electronic cu energie de vară pentru scenele mari de festival.',
    genres: ['house', 'electronic_experimental', 'techno'],
    languages: [],
    vocals: [],
    moods: ['festiv', 'energic'],
    priority: 'medium',
    active: true,
  },
  {
    id: 'gap-indie-alternativ-melancolic',
    label: 'Indie/Alternativ melancolic',
    description:
      'Piese Indie/Alternativ cu atmosferă melancolică pentru seară și live.',
    genres: ['indie_alternativ'],
    languages: [],
    vocals: [],
    moods: ['melancolic'],
    priority: 'medium',
    active: true,
  },
];

/** Exact specification limits shared across API, DB, worker, and UI. */
export const PLATFORM_LIMITS = {
  /** EU AI Act mandatory label text. */
  AI_GENERATED_LABEL: 'Generat de AI',
  /** Server-side minimum playback duration before a vote can be cast (10 seconds). */
  QUALIFY_LISTEN_SECONDS: 10,
  QUALIFY_LISTEN_MS: 10_000,
  /** Hook fragment playback window and retention curve span (0..15s). */
  HOOK_DURATION_SECONDS: 15,
  RETENTION_WINDOW_SECONDS: 15,
  /** Priority threshold for under-sampled tracks in blind feed. */
  DEFAULT_MIN_LISTENS: 5,
  /** Public shortlist size (exact top 5 randomized without vote counts). */
  SHORTLIST_SIZE: 5,
  /** Max audio upload size: 25 MB. */
  MAX_UPLOAD_BYTES: 25 * 1024 * 1024,
  /** Max audio track duration: 10 minutes (600 seconds). */
  MAX_TRACK_DURATION_SECONDS: 600,
  /** Optional artist bio max length (never sent to AI). */
  MAX_BIO_CHARS: 500,
  /** UGC clip bounds: default 15s, max 20s, caption max 120 chars. */
  UGC_MIN_CLIP_SECONDS: 5,
  UGC_DEFAULT_CLIP_SECONDS: 15,
  UGC_MAX_CLIP_SECONDS: 20,
  UGC_MAX_CAPTION_CHARS: 120,
  /** Signed storage URL expiry: 5 minutes (300 seconds). */
  SIGNED_URL_TTL_SECONDS: 300,
  /** Encore: playback/download links live 1 h so a page left open before the pitch still plays. */
  MEDIA_URL_TTL_SECONDS: 3600,
  /** AI provider hard timeout: 30 seconds. */
  AI_TIMEOUT_MS: 30_000,
  /** FFmpeg render hard timeout: 45 seconds. */
  FFMPEG_TIMEOUT_MS: 45_000,
  /** Max ticket codes per CSV import batch. */
  MAX_TICKET_IMPORT: 10_000,
  /** Number of under-represented tracks injected per anti-bias triage rotation. */
  ANTI_BIAS_INJECT_COUNT: 2,
} as const;

export const ALLOWED_AUDIO_MIME_TYPES = [
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/flac',
  'audio/x-flac',
] as const;
export type AllowedAudioMimeType = (typeof ALLOWED_AUDIO_MIME_TYPES)[number];

export function isGenre(value: unknown): value is Genre {
  return typeof value === 'string' && (GENRES as readonly string[]).includes(value);
}

export function isMood(value: unknown): value is Mood {
  return typeof value === 'string' && (MOODS as readonly string[]).includes(value);
}

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value);
}

export function isVocalType(value: unknown): value is VocalType {
  return typeof value === 'string' && (VOCAL_TYPES as readonly string[]).includes(value);
}
