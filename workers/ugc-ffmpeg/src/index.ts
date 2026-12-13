import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  renderUgcClip,
  resolveFfmpegBin,
  resolveFfprobeBin,
  resolveFontPath,
  TEMP_DIR_PREFIX,
  UGC_HEIGHT,
  UGC_WIDTH,
} from './render.js';
import {
  AUDIO_EDIT_TEMP_PREFIX,
  AudioEditValidationError,
  checkMp3LameAvailable,
  probeAudioDurationS,
  renderAudioEdit,
} from './audio-edit.js';

export const WORKER_SIGNATURE_HEADER = 'x-hackstage-signature';
export const WORKER_TIMESTAMP_HEADER = 'x-hackstage-timestamp';

const MAX_TIMESTAMP_SKEW_MS = 5 * 60 * 1000;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const AUDIO_FETCH_TIMEOUT_MS = 15_000;

export const UgcWorkerRenderRequestSchema = z.object({
  audioUrl: z.string().min(1).max(2048),
  startSec: z.number().min(0),
  durationSec: z.number().min(5).max(20).default(15),
  caption: z.string().trim().min(5).max(120),
  artistLabel: z.string().trim().min(1).max(120),
  trackTitle: z.string().trim().min(1).max(120).optional(),
  genreLabel: z.string().trim().min(1).max(80).optional(),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#ff4d2e'),
  showAiBadge: z.boolean().optional(),
});

export const UgcWorkerRenderResponseSchema = z.object({
  ok: z.literal(true),
  mp4Base64: z.string().min(1),
  renderMs: z.number().int().nonnegative(),
  sizeBytes: z.number().int().positive(),
  width: z.literal(UGC_WIDTH),
  height: z.literal(UGC_HEIGHT),
});

export const WorkerAudioEditRequestSchema = z
  .object({
    sourceUrl: z.string().min(1).max(2048),
    replacementUrl: z.string().min(1).max(2048).optional(),
    op: z.enum(['cut', 'replace_range', 'replace_all']),
    startS: z.number().min(0).optional(),
    endS: z.number().positive().optional(),
    durationS: z.number().positive().max(600).optional(),
    fadeS: z.number().min(0).max(0.5).default(0.12),
    resultPutUrl: z.string().min(1).max(2048).optional(),
  })
  .strict();

export const WorkerAudioEditResponseSchema = z.object({
  ok: z.literal(true),
  durationS: z.number().positive(),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  renderMs: z.number().int().nonnegative(),
  mp3Base64: z.string().min(1).optional(),
});

export function computeWorkerSignature(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  return createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
}

export function verifyWorkerSignature(params: {
  secret: string;
  timestampHeader: string | undefined;
  signatureHeader: string | undefined;
  rawBody: string;
  nowMs?: number;
}): { valid: boolean; reason?: string } {
  const { secret, timestampHeader, signatureHeader, rawBody } = params;
  if (!secret) {
    return { valid: false, reason: 'worker_secret_not_configured' };
  }
  if (!timestampHeader || !signatureHeader) {
    return { valid: false, reason: 'missing_signature_headers' };
  }

  const trimmedTs = timestampHeader.trim();
  if (!/^\d{10,13}$/.test(trimmedTs)) {
    return { valid: false, reason: 'invalid_timestamp_format' };
  }
  const tsNum = Number(trimmedTs);
  const tsMs = trimmedTs.length <= 10 ? tsNum * 1000 : tsNum;
  const nowMs = params.nowMs ?? Date.now();
  if (Math.abs(nowMs - tsMs) > MAX_TIMESTAMP_SKEW_MS) {
    return { valid: false, reason: 'timestamp_out_of_window' };
  }

  const normalizedSig = signatureHeader.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(normalizedSig)) {
    return { valid: false, reason: 'invalid_signature_format' };
  }

  const expected = computeWorkerSignature(secret, trimmedTs, rawBody);
  const actualBuf = Buffer.from(normalizedSig, 'hex');
  const expectedBuf = Buffer.from(expected, 'hex');
  if (actualBuf.length !== expectedBuf.length || !timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  return { valid: true };
}

const INTERNAL_APP_HOSTS = new Set<string>([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'host.docker.internal',
  'app',
  'web',
]);

function getAllowedAudioHosts(): Set<string> {
  const hosts = new Set<string>([
    ...INTERNAL_APP_HOSTS,
    'minio',
    's3',
  ]);

  for (const envUrl of [process.env.APP_BASE_URL, process.env.S3_ENDPOINT]) {
    if (!envUrl) continue;
    try {
      const parsed = new URL(envUrl);
      hosts.add(parsed.hostname.toLowerCase());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[ugc-ffmpeg] Ignoring malformed env URL (${envUrl.slice(0, 60)}): ${msg}`);
    }
  }

  const extra = process.env.UGC_ALLOWED_AUDIO_HOSTS;
  if (extra) {
    for (const host of extra.split(',')) {
      const trimmed = host.trim().toLowerCase();
      if (trimmed) hosts.add(trimmed);
    }
  }

  return hosts;
}

function isBlockedMetadataHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === '169.254.169.254' ||
    lower.startsWith('169.254.') ||
    lower.startsWith('::ffff:169.254.') ||
    lower === 'metadata.google.internal' ||
    lower === 'fd00:ec2::254'
  );
}

async function readResponseBodyCapped(response: Response, maxBytes: number): Promise<Buffer> {
  if (!response.body) {
    return Buffer.alloc(0);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Audio exceeds maximum allowed size of 25 MB');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

async function resolveAudioSource(
  audioUrl: string,
  tmpDir: string,
  fileStem = 'source',
): Promise<string> {
  if (audioUrl.includes('\0')) {
    throw new Error('audioUrl contains invalid null byte');
  }

  if (/^https?:\/\//i.test(audioUrl)) {
    let parsed: URL;
    try {
      parsed = new URL(audioUrl);
    } catch {
      throw new Error('audioUrl is not a valid HTTP(S) URL');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only http and https audioUrl protocols are allowed');
    }

    const hostname = parsed.hostname.toLowerCase();
    if (isBlockedMetadataHost(hostname)) {
      throw new Error('Blocked audioUrl host');
    }

    const allowedHosts = getAllowedAudioHosts();
    if (!allowedHosts.has(hostname)) {
      throw new Error(`audioUrl host "${hostname}" is not in the allowed list`);
    }

    if (
      INTERNAL_APP_HOSTS.has(hostname) &&
      process.env.UGC_ALLOW_ANY_LOCAL_PATH !== 'true' &&
      !parsed.pathname.startsWith('/api/storage/local-get')
    ) {
      throw new Error('Internal audioUrl must target the signed storage endpoint (/api/storage/local-get)');
    }

    const response = await fetch(parsed.toString(), {
      method: 'GET',
      redirect: 'error',
      signal: AbortSignal.timeout(AUDIO_FETCH_TIMEOUT_MS),
    });

    if (!response.ok) {
      throw new Error(`Failed to fetch audioUrl (HTTP ${response.status})`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredBytes = Number(contentLengthHeader);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_AUDIO_BYTES) {
        throw new Error('Audio exceeds maximum allowed size of 25 MB');
      }
    }

    const audioBuffer = await readResponseBodyCapped(response, MAX_AUDIO_BYTES);
    if (audioBuffer.byteLength === 0) {
      throw new Error('Downloaded audio file is empty');
    }

    const extFromPath = path.extname(parsed.pathname).toLowerCase();
    const safeExt = ['.mp3', '.wav', '.flac', '.m4a', '.ogg'].includes(extFromPath)
      ? extFromPath
      : '.audio';
    const targetPath = path.join(tmpDir, `${fileStem}${safeExt}`);
    await writeFile(targetPath, audioBuffer);
    return targetPath;
  }

  // Local path mode: strictly confined inside allowed local directory (no path traversal).
  const allowedBaseRaw =
    process.env.UGC_ALLOWED_AUDIO_DIR?.trim() ||
    process.env.LOCAL_STORAGE_DIR?.trim();

  if (!allowedBaseRaw) {
    throw new Error(
      'Local audioPath requires UGC_ALLOWED_AUDIO_DIR or LOCAL_STORAGE_DIR to be configured',
    );
  }

  const allowedBase = await realpath(path.resolve(allowedBaseRaw));
  const candidate = path.isAbsolute(audioUrl)
    ? path.resolve(audioUrl)
    : path.resolve(allowedBase, audioUrl);
  const resolvedCandidate = await realpath(candidate);

  if (
    resolvedCandidate !== allowedBase &&
    !resolvedCandidate.startsWith(`${allowedBase}${path.sep}`)
  ) {
    throw new Error('audioUrl path traversal outside allowed audio directory is forbidden');
  }

  const info = await stat(resolvedCandidate);
  if (!info.isFile() || info.size === 0 || info.size > MAX_AUDIO_BYTES) {
    throw new Error('Local audio file is invalid or exceeds size limit');
  }

  return resolvedCandidate;
}

function assertSafeResultPutUrl(rawUrl: string): URL {
  if (rawUrl.includes('\0')) {
    throw new Error('resultPutUrl contains invalid null byte');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('resultPutUrl is not a valid HTTP(S) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https resultPutUrl protocols are allowed');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (isBlockedMetadataHost(hostname)) {
    throw new Error('Blocked resultPutUrl host');
  }
  const allowedHosts = getAllowedAudioHosts();
  if (!allowedHosts.has(hostname)) {
    throw new Error(`resultPutUrl host "${hostname}" is not in the allowed list`);
  }
  if (
    INTERNAL_APP_HOSTS.has(hostname) &&
    process.env.UGC_ALLOW_ANY_LOCAL_PATH !== 'true' &&
    !parsed.pathname.startsWith('/api/storage/local-put')
  ) {
    throw new Error('Internal resultPutUrl must target /api/storage/local-put');
  }
  return parsed;
}

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export function buildServer(options?: { secret?: string; logger?: boolean }): FastifyInstance {
  const app = Fastify({
    logger: options?.logger ?? false,
    bodyLimit: 1024 * 1024,
  });

  // Preserve exact UTF-8 raw body string for HMAC verification.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser(
    'application/json',
    { parseAs: 'string' },
    (req, body, done) => {
      const raw = typeof body === 'string' ? body : body.toString('utf8');
      req.rawBody = raw;
      if (!raw.trim()) {
        done(null, {});
        return;
      }
      try {
        done(null, JSON.parse(raw));
      } catch (err) {
        done(err as Error, undefined);
      }
    },
  );

  const healthPayload = async () => ({
    ok: true as const,
    service: 'ugc-ffmpeg',
    ffmpegBin: resolveFfmpegBin(),
    ffprobeBin: resolveFfprobeBin(),
    fontPath: resolveFontPath(),
    encoders: {
      mp3lame: await checkMp3LameAvailable(),
    },
    uptimeSec: Math.round(process.uptime()),
  });

  app.get('/health', async () => healthPayload());
  app.get('/healthz', async () => healthPayload());

  app.post('/render', async (request, reply) => {
    const secret = options?.secret ?? process.env.UGC_WORKER_SECRET ?? '';
    const timestampHeader = request.headers[WORKER_TIMESTAMP_HEADER];
    const signatureHeader = request.headers[WORKER_SIGNATURE_HEADER];

    const verification = verifyWorkerSignature({
      secret,
      timestampHeader: Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader,
      signatureHeader: Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader,
      rawBody: request.rawBody ?? '',
    });

    if (!verification.valid) {
      const statusCode =
        verification.reason === 'worker_secret_not_configured' ? 503 : 401;
      return reply.status(statusCode).send({
        error: {
          code: statusCode === 503 ? 'internal_error' : 'unauthorized',
          message:
            statusCode === 503
              ? 'UGC worker secret is not configured'
              : 'Invalid or expired HMAC signature',
          details: { reason: verification.reason },
        },
      });
    }

    const parsed = UgcWorkerRenderRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: 'Invalid UGC render request payload',
          details: { issues: parsed.error.flatten() },
        },
      });
    }

    const payload = parsed.data;
    const downloadTmpDir = await mkdtemp(path.join(os.tmpdir(), `${TEMP_DIR_PREFIX}dl-`));
    const renderAbort = new AbortController();
    const onRequestClose = () => {
      if (!reply.raw.writableEnded) {
        renderAbort.abort(new Error('Client disconnected during UGC render'));
      }
    };
    request.raw.once('close', onRequestClose);
    request.raw.once('aborted', onRequestClose);

    try {
      let localAudioPath: string;
      try {
        localAudioPath = await resolveAudioSource(payload.audioUrl, downloadTmpDir);
      } catch (err) {
        return reply.status(400).send({
          error: {
            code: 'bad_request',
            message: err instanceof Error ? err.message : 'Unable to fetch audio source',
          },
        });
      }

      const rendered = await renderUgcClip({
        audioPath: localAudioPath,
        startSec: payload.startSec,
        durationSec: payload.durationSec,
        caption: payload.caption,
        artistLabel: payload.artistLabel,
        trackTitle: payload.trackTitle,
        genreLabel: payload.genreLabel,
        accentColor: payload.accentColor,
        showAiBadge: payload.showAiBadge,
        signal: renderAbort.signal,
      });

      const responseBody = UgcWorkerRenderResponseSchema.parse({
        ok: true,
        mp4Base64: rendered.mp4Buffer.toString('base64'),
        renderMs: rendered.renderMs,
        sizeBytes: rendered.sizeBytes,
        width: rendered.width,
        height: rendered.height,
      });

      return reply.status(200).send(responseBody);
    } catch (err) {
      request.log.error({ err }, 'UGC render failed');
      return reply.status(502).send({
        error: {
          code: 'upstream_failed',
          message: err instanceof Error ? err.message : 'FFmpeg render failed',
        },
      });
    } finally {
      request.raw.off('close', onRequestClose);
      request.raw.off('aborted', onRequestClose);
      await rm(downloadTmpDir, { recursive: true, force: true });
    }
  });

  app.post('/audio-edit', async (request, reply) => {
    const secret = options?.secret ?? process.env.UGC_WORKER_SECRET ?? '';
    const timestampHeader = request.headers[WORKER_TIMESTAMP_HEADER];
    const signatureHeader = request.headers[WORKER_SIGNATURE_HEADER];

    const verification = verifyWorkerSignature({
      secret,
      timestampHeader: Array.isArray(timestampHeader) ? timestampHeader[0] : timestampHeader,
      signatureHeader: Array.isArray(signatureHeader) ? signatureHeader[0] : signatureHeader,
      rawBody: request.rawBody ?? '',
    });

    if (!verification.valid) {
      const statusCode =
        verification.reason === 'worker_secret_not_configured' ? 503 : 401;
      return reply.status(statusCode).send({
        error: {
          code: statusCode === 503 ? 'internal_error' : 'unauthorized',
          message:
            statusCode === 503
              ? 'UGC worker secret is not configured'
              : 'Invalid or expired HMAC signature',
          details: { reason: verification.reason },
        },
      });
    }

    const parsed = WorkerAudioEditRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({
        error: {
          code: 'validation_failed',
          message: 'Invalid audio-edit request payload',
          details: { issues: parsed.error.flatten() },
        },
      });
    }

    const payload = parsed.data;
    let safePutUrl: URL | null = null;
    if (payload.resultPutUrl) {
      try {
        safePutUrl = assertSafeResultPutUrl(payload.resultPutUrl);
      } catch (err) {
        return reply.status(400).send({
          error: {
            code: 'bad_request',
            message: err instanceof Error ? err.message : 'Invalid resultPutUrl',
          },
        });
      }
    }

    const downloadTmpDir = await mkdtemp(path.join(os.tmpdir(), `${AUDIO_EDIT_TEMP_PREFIX}dl-`));
    const editAbort = new AbortController();
    const onRequestClose = () => {
      if (!reply.raw.writableEnded) {
        editAbort.abort(new Error('Client disconnected during audio edit'));
      }
    };
    request.raw.once('close', onRequestClose);
    request.raw.once('aborted', onRequestClose);

    try {
      let sourcePath: string;
      let replacementPath: string | undefined;
      try {
        sourcePath = await resolveAudioSource(payload.sourceUrl, downloadTmpDir, 'source');
        if (payload.replacementUrl) {
          replacementPath = await resolveAudioSource(
            payload.replacementUrl,
            downloadTmpDir,
            'replacement',
          );
        }
      } catch (err) {
        return reply.status(400).send({
          error: {
            code: 'bad_request',
            message: err instanceof Error ? err.message : 'Unable to fetch audio source',
          },
        });
      }

      const sourceDurationS =
        payload.durationS ??
        (await probeAudioDurationS(sourcePath, resolveFfprobeBin(), editAbort.signal));

      const rendered = await renderAudioEdit({
        sourcePath,
        replacementPath,
        op: payload.op,
        startS: payload.startS,
        endS: payload.endS,
        durationS: sourceDurationS,
        fadeS: payload.fadeS,
        signal: editAbort.signal,
      });

      if (safePutUrl) {
        const putBody = new Uint8Array(
          rendered.buffer.buffer,
          rendered.buffer.byteOffset,
          rendered.buffer.byteLength,
        );
        const putRes = await fetch(safePutUrl.toString(), {
          method: 'PUT',
          headers: { 'content-type': 'audio/mpeg' },
          body: putBody,
          redirect: 'error',
          signal: AbortSignal.timeout(AUDIO_FETCH_TIMEOUT_MS),
        });
        if (!putRes.ok) {
          throw new Error(`Uploading edited MP3 failed (HTTP ${putRes.status})`);
        }
      }

      const responseBody = WorkerAudioEditResponseSchema.parse({
        ok: true,
        durationS: rendered.durationS,
        sizeBytes: rendered.sizeBytes,
        sha256: rendered.sha256,
        renderMs: rendered.renderMs,
        ...(safePutUrl ? {} : { mp3Base64: rendered.buffer.toString('base64') }),
      });

      return reply.status(200).send(responseBody);
    } catch (err) {
      if (err instanceof AudioEditValidationError) {
        return reply.status(400).send({
          error: {
            code: 'validation_failed',
            message: err.message,
          },
        });
      }
      request.log.error({ err }, 'Audio edit failed');
      return reply.status(502).send({
        error: {
          code: 'upstream_failed',
          message: err instanceof Error ? err.message : 'FFmpeg audio edit failed',
        },
      });
    } finally {
      request.raw.off('close', onRequestClose);
      request.raw.off('aborted', onRequestClose);
      await rm(downloadTmpDir, { recursive: true, force: true });
    }
  });

  return app;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const port = Number(process.env.UGC_WORKER_PORT || 4100);
  const host = process.env.UGC_WORKER_HOST || '0.0.0.0';
  const server = buildServer({ logger: true });

  server
    .listen({ port, host })
    .then(() => {
      server.log.info(
        { port, host, ffmpegBin: resolveFfmpegBin() },
        'UGC FFmpeg worker listening',
      );
    })
    .catch((err) => {
      server.log.error({ err }, 'Failed to start UGC FFmpeg worker');
      process.exit(1);
    });
}
