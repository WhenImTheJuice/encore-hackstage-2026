/**
 * HMAC-signed HTTP client for the standalone FFmpeg UGC 9:16 video microservice.
 *
 * Security invariants:
 * - Signs `${timestamp}.${rawBody}` with HMAC-SHA256 using `UGC_WORKER_SECRET`.
 * - Sends `x-hackstage-timestamp` and `x-hackstage-signature` headers.
 * - Strict 50s request timeout (worker enforces 45s FFmpeg timeout).
 * - In dev/test only, if a localhost worker is unreachable (e.g., not started),
 *   falls back cleanly to an isolated local FFmpeg render via `execFile` (never shell)
 *   with `textfile=` + `expansion=none` and guaranteed temp cleanup; otherwise throws
 *   an explicit `UgcClientError`.
 */
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  type ApiErrorCode,
  type UgcWorkerRenderRequest,
  UgcWorkerRenderRequestSchema,
  type UgcWorkerRenderResponse,
  UgcWorkerRenderResponseSchema,
  WORKER_SIGNATURE_HEADER,
  WORKER_TIMESTAMP_HEADER,
} from '@/shared/contracts';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';
import { getEnv } from '@/server/env';
import { renderUgcClip } from '../../workers/ugc-ffmpeg/src/render';
import {
  AudioEditValidationError,
  checkMp3LameAvailable,
  renderAudioEditFromBuffers,
  type AudioEditRenderOp,
  type RenderAudioEditResult,
} from '../../workers/ugc-ffmpeg/src/audio-edit';

export { checkMp3LameAvailable, type AudioEditRenderOp };

const DEFAULT_CLIENT_TIMEOUT_MS = 50_000;
const HOMEBREW_FFMPEG_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
const HOMEBREW_FFPROBE_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffprobe';

export class UgcClientError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'UgcClientError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function signUgcWorkerRequest(
  rawBody: string,
  secret: string,
  timestampSec: string = String(Math.floor(Date.now() / 1000)),
): { timestamp: string; signature: string } {
  const signature = createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return { timestamp: timestampSec, signature };
}

function isLocalhostUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '::1' ||
      parsed.hostname === '[::1]'
    );
  } catch {
    return false;
  }
}

function isConnectionRefusedError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const cause = (err as Error & { cause?: { code?: string } }).cause;
  const code = cause?.code ?? (err as Error & { code?: string }).code;
  if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND') {
    return true;
  }
  return err.name === 'TypeError' && /fetch failed/i.test(err.message);
}

function resolveLocalFfmpegBin(envBin?: string): string {
  if (envBin?.trim()) return envBin.trim();
  if (existsSync(HOMEBREW_FFMPEG_FULL)) return HOMEBREW_FFMPEG_FULL;
  return 'ffmpeg';
}

function resolveLocalFfprobeBin(envBin?: string): string {
  if (envBin?.trim()) return envBin.trim();
  if (existsSync(HOMEBREW_FFPROBE_FULL)) return HOMEBREW_FFPROBE_FULL;
  return 'ffprobe';
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1';
}

function isPrivateOrMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === '127.0.0.1' ||
    lower === '::1' ||
    lower === '0.0.0.0' ||
    lower === 'metadata.google.internal' ||
    lower === 'fd00:ec2::254' ||
    lower.startsWith('169.254.') ||
    lower.startsWith('::ffff:169.254.') ||
    lower.startsWith('10.') ||
    lower.startsWith('127.') ||
    lower.startsWith('192.168.') ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80:')
  ) {
    return true;
  }
  const m172 = /^172\.(\d{1,3})\./.exec(lower);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function assertSafeFallbackAudioUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Fallback audioUrl is not a valid URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Fallback audioUrl must use http or https');
  }

  const env = getEnv();
  const appBase = new URL(env.APP_BASE_URL);
  const parsedHost = parsed.hostname.toLowerCase();
  const appHost = appBase.hostname.toLowerCase();
  const sameHostOrLoopback =
    parsedHost === appHost || (isLoopbackHost(parsedHost) && isLoopbackHost(appHost));
  const parsedPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const appPort = appBase.port || (appBase.protocol === 'https:' ? '443' : '80');
  const isSameAppOrigin =
    parsed.protocol === appBase.protocol &&
    sameHostOrLoopback &&
    parsedPort === appPort;

  if (isSameAppOrigin) {
    if (!parsed.pathname.startsWith('/api/storage/local-get')) {
      throw new Error('Fallback local audioUrl must target /api/storage/local-get');
    }
    return parsed;
  }

  if (env.S3_ENDPOINT) {
    try {
      const s3Origin = new URL(env.S3_ENDPOINT);
      if (
        parsed.protocol === s3Origin.protocol &&
        parsed.hostname.toLowerCase() === s3Origin.hostname.toLowerCase() &&
        parsed.port === s3Origin.port
      ) {
        return parsed;
      }
    } catch {
      // Fall through to strict public HTTPS check.
    }
  }

  if (parsed.protocol !== 'https:' || isPrivateOrMetadataHost(parsed.hostname)) {
    throw new Error(`Blocked fallback audioUrl host: ${parsed.hostname}`);
  }
  return parsed;
}

async function readFetchBodyCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Fallback audio file exceeds max upload limit');
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Fallback audio file exceeds max upload limit');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

async function renderLocallyFallback(
  payload: UgcWorkerRenderRequest,
  ffmpegBin: string,
  localAudioPath?: string,
): Promise<UgcWorkerRenderResponse> {
  let dlTmpDir: string | null = null;
  try {
    let sourcePath = localAudioPath;
    if (!sourcePath) {
      dlTmpDir = await mkdtemp(path.join(os.tmpdir(), 'encore-ugc-dl-'));
      const safeUrl = assertSafeFallbackAudioUrl(payload.audioUrl);
      const audioRes = await fetch(safeUrl.toString(), {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!audioRes.ok) {
        throw new Error(`Fallback audio fetch failed with HTTP ${audioRes.status}`);
      }
      const buf = await readFetchBodyCapped(audioRes, PLATFORM_LIMITS.MAX_UPLOAD_BYTES);
      if (buf.length === 0) {
        throw new Error('Fallback audio file is empty');
      }
      sourcePath = path.join(dlTmpDir, 'source.audio');
      await writeFile(sourcePath, buf);
    }

    const rendered = await renderUgcClip({
      audioPath: sourcePath,
      startSec: payload.startSec,
      durationSec: payload.durationSec,
      caption: payload.caption,
      artistLabel: payload.artistLabel,
      accentColor: payload.accentColor,
      trackTitle: payload.trackTitle,
      genreLabel: payload.genreLabel,
      showAiBadge: payload.showAiBadge ?? true,
      ffmpegBin,
    });

    return UgcWorkerRenderResponseSchema.parse({
      ok: true,
      mp4Base64: rendered.mp4Buffer.toString('base64'),
      renderMs: rendered.renderMs,
      sizeBytes: rendered.sizeBytes,
      width: rendered.width,
      height: rendered.height,
    });
  } finally {
    if (dlTmpDir) {
      await rm(dlTmpDir, { recursive: true, force: true });
    }
  }
}

export interface RequestUgcRenderOptions {
  /** Optional local file path used only if localhost dev/test worker fallback triggers. */
  localAudioPath?: string;
  /** Request timeout in ms (defaults to 50000ms). */
  timeoutMs?: number;
}

export async function requestUgcRender(
  input: UgcWorkerRenderRequest,
  options?: RequestUgcRenderOptions,
): Promise<UgcWorkerRenderResponse> {
  const payload = UgcWorkerRenderRequestSchema.parse(input);
  const env = getEnv();
  const workerBaseUrl = env.UGC_WORKER_URL.replace(/\/+$/, '');
  const renderUrl = `${workerBaseUrl}/render`;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_CLIENT_TIMEOUT_MS;
  // Encore: UGC_ALLOW_LOCAL_FALLBACK=1 lets a single-laptop demo (`next start`) render with local FFmpeg
  // when the worker is not running. Same allowlist and execFile path as the dev fallback.
  const canFallbackLocally =
    (env.NODE_ENV !== 'production' ||
      env.UGC_ALLOW_LOCAL_FALLBACK ||
      process.env.UGC_ALLOW_LOCAL_FALLBACK === '1') &&
    isLocalhostUrl(workerBaseUrl);

  const secret = env.UGC_WORKER_SECRET;
  if (!secret) {
    if (canFallbackLocally) {
      try {
        return await renderLocallyFallback(
          payload,
          resolveLocalFfmpegBin(env.FFMPEG_BIN),
          options?.localAudioPath,
        );
      } catch (fallbackErr) {
        throw new UgcClientError(
          503,
          'upstream_failed',
          'UGC_WORKER_SECRET lipsește și fallback-ul local FFmpeg a eșuat.',
          {
            reason:
              fallbackErr instanceof Error ? fallbackErr.message : 'fallback_failed',
          },
        );
      }
    }
    throw new UgcClientError(
      503,
      'internal_error',
      'UGC_WORKER_SECRET nu este configurat pentru comunicarea cu worker-ul FFmpeg.',
    );
  }

  const rawBody = JSON.stringify(payload);
  const { timestamp, signature } = signUgcWorkerRequest(rawBody, secret);

  let response: Response;
  try {
    response = await fetch(renderUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [WORKER_TIMESTAMP_HEADER]: timestamp,
        [WORKER_SIGNATURE_HEADER]: signature,
      },
      body: rawBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (canFallbackLocally && isConnectionRefusedError(err)) {
      try {
        return await renderLocallyFallback(
          payload,
          resolveLocalFfmpegBin(env.FFMPEG_BIN),
          options?.localAudioPath,
        );
      } catch (fallbackErr) {
        throw new UgcClientError(
          502,
          'upstream_failed',
          'Worker-ul FFmpeg nu răspunde pe localhost și fallback-ul local a eșuat.',
          {
            workerUrl: renderUrl,
            fallbackError:
              fallbackErr instanceof Error ? fallbackErr.message : 'unknown',
          },
        );
      }
    }

    const isTimeout = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new UgcClientError(
      isTimeout ? 504 : 502,
      'upstream_failed',
      isTimeout
        ? 'Randarea video UGC a depășit limita de timp (50s).'
        : 'Nu s-a putut contacta serviciul de randare UGC FFmpeg.',
      { workerUrl: renderUrl },
    );
  }

  if (!response.ok) {
    let upstreamMessage = `Worker-ul FFmpeg a returnat HTTP ${response.status}.`;
    try {
      const errJson = (await response.json()) as { error?: { message?: string } };
      if (errJson?.error?.message) {
        upstreamMessage = errJson.error.message;
      }
    } catch {
      // Non-JSON error body.
    }
    const isClientPayloadError =
      response.status >= 400 &&
      response.status < 500 &&
      response.status !== 401 &&
      response.status !== 403;
    throw new UgcClientError(
      isClientPayloadError ? 400 : 502,
      isClientPayloadError ? 'bad_request' : 'upstream_failed',
      upstreamMessage,
      { workerStatus: response.status },
    );
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new UgcClientError(
      502,
      'upstream_failed',
      'Răspuns JSON invalid de la worker-ul FFmpeg.',
    );
  }

  const parsed = UgcWorkerRenderResponseSchema.safeParse(data);
  if (!parsed.success) {
    throw new UgcClientError(
      502,
      'upstream_failed',
      'Răspunsul worker-ului FFmpeg nu respectă contractul UgcWorkerRenderResponseSchema.',
    );
  }

  return parsed.data;
}

export interface RequestAudioEditInput {
  sourceBuf: Buffer;
  sourceExt: string;
  replacementBuf?: Buffer;
  replacementExt?: string;
  op: AudioEditRenderOp;
  startS?: number;
  endS?: number;
  durationS: number;
  fadeS?: number;
  signal?: AbortSignal;
}

export type RequestAudioEditResult = RenderAudioEditResult;

/**
 * Executes an artist live audio edit (`cut`, `replace_range`, `replace_all`) directly on buffers
 * using the canonical FFmpeg `execFile` engine (320 kbps CBR MP3, zero shell, zero base64 bloat).
 */
export async function requestAudioEdit(
  input: RequestAudioEditInput,
): Promise<RequestAudioEditResult> {
  let envFfmpeg = process.env.FFMPEG_BIN;
  let envFfprobe = process.env.FFPROBE_BIN;
  try {
    const env = getEnv();
    envFfmpeg = env.FFMPEG_BIN ?? envFfmpeg;
    envFfprobe = env.FFPROBE_BIN ?? envFfprobe;
  } catch {
    // Allow execution in isolated unit tests without full DB env variables.
  }

  try {
    return await renderAudioEditFromBuffers({
      ...input,
      ffmpegBin: resolveLocalFfmpegBin(envFfmpeg),
      ffprobeBin: resolveLocalFfprobeBin(envFfprobe),
    });
  } catch (err) {
    if (err instanceof AudioEditValidationError) {
      throw new UgcClientError(400, 'validation_failed', err.message);
    }
    throw new UgcClientError(
      502,
      'upstream_failed',
      err instanceof Error ? err.message : 'Editarea audio FFmpeg a eșuat.',
    );
  }
}
