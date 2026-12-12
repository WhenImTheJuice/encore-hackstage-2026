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
import { execFile } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

const DEFAULT_CLIENT_TIMEOUT_MS = 50_000;
const FALLBACK_FFMPEG_TIMEOUT_MS = PLATFORM_LIMITS.FFMPEG_TIMEOUT_MS;
const HOMEBREW_FFMPEG_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';

const FALLBACK_FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/System/Library/Fonts/SFNS.ttf',
] as const;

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

function resolveLocalFontPath(): string | null {
  for (const candidate of FALLBACK_FONT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function escapeLavfiPath(filePath: string): string {
  const escaped = filePath
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:');
  return `'${escaped}'`;
}

function wrapCaption(caption: string, maxPerLine = 26, maxTotal = 120): string {
  const clean = caption
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxTotal);
  const words = clean.split(' ');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    if (!line) {
      line = word.slice(0, maxPerLine);
    } else if (line.length + 1 + word.length <= maxPerLine) {
      line = `${line} ${word}`;
    } else {
      lines.push(line);
      line = word.slice(0, maxPerLine);
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, 5).join('\n');
}

function runLocalFfmpegExecFile(bin: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      {
        timeout: FALLBACK_FFMPEG_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
        killSignal: 'SIGKILL',
        windowsHide: true,
      },
      (error, _stdout, stderr) => {
        if (error) {
          reject(new Error(`Local FFmpeg fallback failed: ${(stderr || error.message).trim().slice(-800)}`));
          return;
        }
        resolve();
      },
    );
  });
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
  const isSameAppOrigin =
    parsed.protocol === appBase.protocol &&
    parsed.hostname.toLowerCase() === appBase.hostname.toLowerCase() &&
    parsed.port === appBase.port;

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
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hackstage-ugc-fallback-'));
  const startedAt = Date.now();
  try {
    let sourcePath = localAudioPath;
    if (!sourcePath) {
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
      sourcePath = path.join(tmpDir, 'source.audio');
      await writeFile(sourcePath, buf);
    }

    const captionFile = path.join(tmpDir, 'caption.txt');
    const artistFile = path.join(tmpDir, 'artist.txt');
    const aiLabelFile = path.join(tmpDir, 'ai-label.txt');
    const outputFile = path.join(tmpDir, 'output.mp4');

    const cleanArtist = payload.artistLabel
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48);

    await Promise.all([
      writeFile(captionFile, wrapCaption(payload.caption), 'utf8'),
      writeFile(artistFile, cleanArtist, 'utf8'),
      writeFile(aiLabelFile, PLATFORM_LIMITS.AI_GENERATED_LABEL, 'utf8'),
    ]);

    const accentHex = `0x${payload.accentColor.slice(1).toLowerCase()}`;
    const fontPath = resolveLocalFontPath();
    const fontArg = fontPath ? `fontfile=${escapeLavfiPath(fontPath)}:` : '';
    const durStr = payload.durationSec.toFixed(3);
    const startStr = payload.startSec.toFixed(3);

    const filterComplex = [
      `color=c=0x090a10:s=1080x1920:r=30:d=${durStr}[bg_raw]`,
      `[bg_raw]drawbox=x=0:y=0:w=1080:h=8:color=${accentHex}@0.95:t=fill,` +
        `drawbox=x=0:y=1912:w=1080:h=8:color=${accentHex}@0.95:t=fill,` +
        `drawbox=x=80:y=328:w=136:h=4:color=${accentHex}@0.90:t=fill,` +
        `drawbox=x=80:y=760:w=840:h=360:color=0x11131e@0.86:t=fill,` +
        `drawbox=x=80:y=760:w=840:h=360:color=${accentHex}@0.42:t=2,` +
        `drawbox=x=80:y=1386:w=840:h=2:color=${accentHex}@0.55:t=fill[bg_styled]`,
      `[0:a]aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asplit=2[a_out][a_vis]`,
      `[a_vis]showwaves=s=820x340:mode=cline:rate=30:colors=${accentHex}|0x38e8ff:scale=sqrt[waves]`,
      `[bg_styled][waves]overlay=x=90:y=770:shortest=1[v_waves]`,
      `[v_waves]drawtext=${fontArg}textfile=${escapeLavfiPath(aiLabelFile)}:expansion=none:x=72:y=250:fontsize=26:fontcolor=0xf0f2fa@0.94:box=1:boxcolor=0x090a10@0.78:boxborderw=14,` +
        `drawtext=${fontArg}textfile=${escapeLavfiPath(captionFile)}:expansion=none:x='80+(840-text_w)/2':y=400:fontsize=42:fontcolor=0xffffff:line_spacing=16:box=1:boxcolor=0x121523@0.84:boxborderw=26,` +
        `drawtext=${fontArg}textfile=${escapeLavfiPath(artistFile)}:expansion=none:x=80:y=1420:fontsize=30:fontcolor=0xd4d8e8@0.95:box=1:boxcolor=0x090a10@0.72:boxborderw=12[v_out]`,
    ].join(';');

    await runLocalFfmpegExecFile(ffmpegBin, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-ss',
      startStr,
      '-t',
      durStr,
      '-i',
      sourcePath,
      '-filter_complex',
      filterComplex,
      '-map',
      '[v_out]',
      '-map',
      '[a_out]',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-r',
      '30',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-ar',
      '44100',
      '-ac',
      '2',
      '-movflags',
      '+faststart',
      '-t',
      durStr,
      '-y',
      outputFile,
    ]);

    const mp4Buffer = await readFile(outputFile);
    return UgcWorkerRenderResponseSchema.parse({
      ok: true,
      mp4Base64: mp4Buffer.toString('base64'),
      renderMs: Math.max(1, Date.now() - startedAt),
      sizeBytes: mp4Buffer.length,
      width: 1080,
      height: 1920,
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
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
    (env.NODE_ENV !== 'production' || process.env.UGC_ALLOW_LOCAL_FALLBACK === '1') &&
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
