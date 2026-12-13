import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FFMPEG_TIMEOUT_MS, resolveFfmpegBin, resolveFfprobeBin } from './render';

export type AudioEditRenderOp = 'cut' | 'replace_range' | 'replace_all';

export const AUDIO_EDIT_TEMP_PREFIX = 'encore-audio-edit-';
export const AUDIO_EDIT_TIMEOUT_MS = FFMPEG_TIMEOUT_MS;
export const AUDIO_EDIT_MAX_DURATION_S = 600;
export const AUDIO_EDIT_DEFAULT_FADE_S = 0.12;
export const AUDIO_EDIT_MIN_FADE_S = 0.015;
export const AUDIO_EDIT_MAX_FADE_S = 0.5;
export const AUDIO_EDIT_EDGE_EPSILON_S = 0.05;
export const AUDIO_EDIT_NORM_FORMAT =
  'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';

export class AudioEditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AudioEditValidationError';
  }
}

export interface BuildAudioEditArgsInput {
  sourcePath: string;
  outputPath: string;
  replacementPath?: string;
  op: AudioEditRenderOp;
  startS?: number;
  endS?: number;
  durationS: number;
  replacementDurationS?: number;
  fadeS?: number;
}

export interface RenderAudioEditInput {
  sourcePath: string;
  replacementPath?: string;
  op: AudioEditRenderOp;
  startS?: number;
  endS?: number;
  durationS: number;
  fadeS?: number;
  ffmpegBin?: string;
  ffprobeBin?: string;
  signal?: AbortSignal;
}

export interface RenderAudioEditFromBuffersInput {
  sourceBuf: Buffer;
  sourceExt: string;
  replacementBuf?: Buffer;
  replacementExt?: string;
  op: AudioEditRenderOp;
  startS?: number;
  endS?: number;
  durationS: number;
  fadeS?: number;
  ffmpegBin?: string;
  ffprobeBin?: string;
  signal?: AbortSignal;
}

export interface RenderAudioEditResult {
  buffer: Buffer;
  durationS: number;
  sizeBytes: number;
  sha256: string;
  renderMs: number;
}

function fmtSec(value: number): string {
  if (!Number.isFinite(value)) {
    throw new AudioEditValidationError('Audio timestamp must be a finite number');
  }
  return Math.max(0, value).toFixed(3);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizeAudioExt(rawExt: string | undefined): string {
  if (!rawExt) return '.audio';
  const cleaned = rawExt.trim().toLowerCase().replace(/^\.+/, '');
  if (cleaned === 'wav' || cleaned === 'mp3' || cleaned === 'flac' || cleaned === 'ogg' || cleaned === 'm4a') {
    return `.${cleaned}`;
  }
  return '.audio';
}

/**
 * Computes a safe triangular crossfade duration in seconds, clamped to [0.015, 0.5]
 * and strictly bounded below the available head, tail, and half-replacement durations
 * so FFmpeg `acrossfade` never fails on short segments.
 */
export function computeSafeCrossfadeS(params: {
  fadeS?: number;
  headLenS?: number;
  tailLenS?: number;
  replacementDurationS?: number;
  twoJoins?: boolean;
}): number {
  const requested = params.fadeS ?? AUDIO_EDIT_DEFAULT_FADE_S;
  if (!Number.isFinite(requested) || requested < 0) {
    throw new AudioEditValidationError('fadeS must be a non-negative finite number');
  }

  let cap: number = AUDIO_EDIT_MAX_FADE_S;
  if (params.headLenS !== undefined && Number.isFinite(params.headLenS)) {
    cap = Math.min(cap, params.headLenS, params.headLenS * 0.9);
  }
  if (params.tailLenS !== undefined && Number.isFinite(params.tailLenS)) {
    cap = Math.min(cap, params.tailLenS, params.tailLenS * 0.9);
  }
  if (
    params.replacementDurationS !== undefined &&
    Number.isFinite(params.replacementDurationS) &&
    params.replacementDurationS > 0
  ) {
    const ratio = params.twoJoins ? 0.45 : 0.85;
    cap = Math.min(cap, params.replacementDurationS * ratio);
  }

  if (cap <= AUDIO_EDIT_MIN_FADE_S) {
    return Math.max(0.005, cap);
  }
  return clamp(Math.min(requested, cap), AUDIO_EDIT_MIN_FADE_S, AUDIO_EDIT_MAX_FADE_S);
}

/**
 * Pure, deterministic builder for FFmpeg CLI arguments (passed directly to `execFile`, zero shell).
 * Normalizes audio to 48 kHz stereo `fltp` and encodes 320 kbps CBR MP3 (`libmp3lame`) with stripped metadata.
 */
export function buildAudioEditArgs(input: BuildAudioEditArgsInput): string[] {
  const { sourcePath, outputPath, replacementPath, op, durationS } = input;

  if (!sourcePath || typeof sourcePath !== 'string') {
    throw new AudioEditValidationError('sourcePath must be a non-empty string');
  }
  if (!outputPath || typeof outputPath !== 'string') {
    throw new AudioEditValidationError('outputPath must be a non-empty string');
  }
  if (!Number.isFinite(durationS) || durationS <= 0 || durationS > AUDIO_EDIT_MAX_DURATION_S) {
    throw new AudioEditValidationError(
      `durationS must be a finite number in (0, ${AUDIO_EDIT_MAX_DURATION_S}]`,
    );
  }

  const encodeTail = [
    '-map',
    '[out]',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '320k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-id3v2_version',
    '0',
    '-map_metadata',
    '-1',
    outputPath,
  ];

  if (op === 'replace_all') {
    const masterInput = replacementPath && replacementPath.trim() ? replacementPath : sourcePath;
    const filterComplex = `[0:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[out]`;
    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-i',
      masterInput,
      '-filter_complex',
      filterComplex,
      ...encodeTail,
    ];
  }

  if (op !== 'cut' && op !== 'replace_range') {
    throw new AudioEditValidationError(`Unsupported audio edit operation: ${String(op)}`);
  }

  if (
    input.startS === undefined ||
    input.endS === undefined ||
    !Number.isFinite(input.startS) ||
    !Number.isFinite(input.endS)
  ) {
    throw new AudioEditValidationError(`${op} requires finite startS and endS`);
  }

  if (input.startS < 0 || input.endS <= input.startS || input.startS >= durationS) {
    throw new AudioEditValidationError(
      `Invalid range [${input.startS}, ${input.endS}] for track duration ${durationS}s`,
    );
  }
  if (input.endS > durationS + AUDIO_EDIT_EDGE_EPSILON_S) {
    throw new AudioEditValidationError(
      `endS (${input.endS}s) exceeds track duration (${durationS}s)`,
    );
  }

  const startS = Math.max(0, input.startS);
  const endS = Math.min(durationS, input.endS);
  if (endS - startS < 0.05) {
    throw new AudioEditValidationError('Selected audio section must be at least 0.05s');
  }

  const isHead = startS <= AUDIO_EDIT_EDGE_EPSILON_S;
  const isTail = endS >= durationS - AUDIO_EDIT_EDGE_EPSILON_S;

  if (op === 'cut') {
    if (isHead && isTail) {
      throw new AudioEditValidationError('Cannot cut the entire audio track');
    }

    const remainingRaw = (isHead ? 0 : startS) + (isTail ? 0 : durationS - endS);
    if (remainingRaw <= 0.1) {
      throw new AudioEditValidationError('Cut leaves insufficient remaining audio duration');
    }

    let filterComplex: string;
    if (isHead) {
      const rem = Math.max(0.05, durationS - endS);
      const fadeIn = Math.min(0.02, rem * 0.5);
      filterComplex =
        `[0:a]${AUDIO_EDIT_NORM_FORMAT},` +
        `atrim=start=${fmtSec(endS)},asetpts=PTS-STARTPTS,` +
        `afade=t=in:st=${fmtSec(0)}:d=${fmtSec(fadeIn)}[out]`;
    } else if (isTail) {
      const fadeOut = Math.min(0.3, Math.max(AUDIO_EDIT_MIN_FADE_S, startS * 0.25));
      const fadeOutStart = Math.max(0, startS - fadeOut);
      filterComplex =
        `[0:a]${AUDIO_EDIT_NORM_FORMAT},` +
        `atrim=start=${fmtSec(0)}:end=${fmtSec(startS)},asetpts=PTS-STARTPTS,` +
        `afade=t=out:st=${fmtSec(fadeOutStart)}:d=${fmtSec(fadeOut)}[out]`;
    } else {
      const f = computeSafeCrossfadeS({
        fadeS: input.fadeS,
        headLenS: startS,
        tailLenS: durationS - endS,
      });
      filterComplex =
        `[0:a]${AUDIO_EDIT_NORM_FORMAT},asplit=2[s1][s2];` +
        `[s1]atrim=start=${fmtSec(0)}:end=${fmtSec(startS)},asetpts=PTS-STARTPTS[h];` +
        `[s2]atrim=start=${fmtSec(endS)},asetpts=PTS-STARTPTS[t];` +
        `[h][t]acrossfade=d=${fmtSec(f)}:c1=tri:c2=tri[out]`;
    }

    return [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-y',
      '-i',
      sourcePath,
      '-filter_complex',
      filterComplex,
      ...encodeTail,
    ];
  }

  // op === 'replace_range'
  if (!replacementPath || typeof replacementPath !== 'string') {
    throw new AudioEditValidationError('replace_range requires replacementPath');
  }
  if (
    input.replacementDurationS !== undefined &&
    (!Number.isFinite(input.replacementDurationS) || input.replacementDurationS <= 0.03)
  ) {
    throw new AudioEditValidationError('replacementDurationS must be > 0.03s');
  }

  let filterComplex: string;
  if (isHead && isTail) {
    filterComplex = `[1:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[out]`;
  } else if (isHead) {
    const f = computeSafeCrossfadeS({
      fadeS: input.fadeS,
      tailLenS: durationS - endS,
      replacementDurationS: input.replacementDurationS,
      twoJoins: false,
    });
    filterComplex =
      `[1:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[r];` +
      `[0:a]${AUDIO_EDIT_NORM_FORMAT},atrim=start=${fmtSec(endS)},asetpts=PTS-STARTPTS[t];` +
      `[r][t]acrossfade=d=${fmtSec(f)}:c1=tri:c2=tri[out]`;
  } else if (isTail) {
    const f = computeSafeCrossfadeS({
      fadeS: input.fadeS,
      headLenS: startS,
      replacementDurationS: input.replacementDurationS,
      twoJoins: false,
    });
    filterComplex =
      `[0:a]${AUDIO_EDIT_NORM_FORMAT},atrim=start=${fmtSec(0)}:end=${fmtSec(startS)},asetpts=PTS-STARTPTS[h];` +
      `[1:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[r];` +
      `[h][r]acrossfade=d=${fmtSec(f)}:c1=tri:c2=tri[out]`;
  } else {
    const f = computeSafeCrossfadeS({
      fadeS: input.fadeS,
      headLenS: startS,
      tailLenS: durationS - endS,
      replacementDurationS: input.replacementDurationS,
      twoJoins: true,
    });
    filterComplex =
      `[0:a]${AUDIO_EDIT_NORM_FORMAT},asplit=2[s1][s2];` +
      `[s1]atrim=start=${fmtSec(0)}:end=${fmtSec(startS)},asetpts=PTS-STARTPTS[h];` +
      `[s2]atrim=start=${fmtSec(endS)},asetpts=PTS-STARTPTS[t];` +
      `[1:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[r];` +
      `[h][r]acrossfade=d=${fmtSec(f)}:c1=tri:c2=tri[hr];` +
      `[hr][t]acrossfade=d=${fmtSec(f)}:c1=tri:c2=tri[out]`;
  }

  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    '-y',
    '-i',
    sourcePath,
    '-i',
    replacementPath,
    '-filter_complex',
    filterComplex,
    ...encodeTail,
  ];
}

function runExecFile(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Audio edit process aborted before start'));
      return;
    }
    execFile(
      bin,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        killSignal: 'SIGKILL',
        windowsHide: true,
        signal,
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr ? stderr.trim().slice(-1200) : error.message;
          reject(new Error(`FFmpeg audio-edit execution failed: ${detail}`));
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

interface FfprobeDurationPayload {
  format?: { duration?: string };
  streams?: Array<{ codec_type?: string; duration?: string }>;
}

/**
 * Reads authoritative audio duration in seconds via `ffprobe` (strictly `execFile`, zero shell).
 * Rejects non-finite, zero/negative, or >600s outputs.
 */
export async function probeAudioDurationS(
  filePath: string,
  ffprobeBin: string = resolveFfprobeBin(),
  signal?: AbortSignal,
): Promise<number> {
  const { stdout } = await runExecFile(
    ffprobeBin,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    15_000,
    signal,
  );
  let parsed: FfprobeDurationPayload;
  try {
    parsed = JSON.parse(stdout) as FfprobeDurationPayload;
  } catch {
    throw new Error('ffprobe returned invalid JSON');
  }

  const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');
  const rawDur = parsed.format?.duration ?? audioStream?.duration;
  const durationS = rawDur !== undefined ? Number.parseFloat(rawDur) : Number.NaN;

  if (!Number.isFinite(durationS) || durationS <= 0 || durationS > AUDIO_EDIT_MAX_DURATION_S) {
    throw new Error(
      `Probed audio duration (${String(rawDur)}) is outside (0, ${AUDIO_EDIT_MAX_DURATION_S}]s`,
    );
  }
  return Number(durationS.toFixed(3));
}

const mp3LameCache = new Map<string, boolean>();

/**
 * Checks whether the configured FFmpeg binary includes the `libmp3lame` encoder.
 * Result is cached per binary path for fast `/health` responses.
 */
export async function checkMp3LameAvailable(
  ffmpegBin: string = resolveFfmpegBin(),
): Promise<boolean> {
  const cached = mp3LameCache.get(ffmpegBin);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const { stdout } = await runExecFile(ffmpegBin, ['-hide_banner', '-encoders'], 5_000);
    const available = /\blibmp3lame\b/.test(stdout);
    mp3LameCache.set(ffmpegBin, available);
    return available;
  } catch {
    return false;
  }
}

/**
 * Executes a non-destructive audio edit (`cut`, `replace_range`, `replace_all`) via `execFile`,
 * probes the output MP3 with `ffprobe`, computes SHA-256, and guarantees temp cleanup.
 */
export async function renderAudioEdit(
  input: RenderAudioEditInput,
): Promise<RenderAudioEditResult> {
  const ffmpegBin = input.ffmpegBin?.trim() || resolveFfmpegBin();
  const ffprobeBin = input.ffprobeBin?.trim() || resolveFfprobeBin();

  const srcStat = await stat(input.sourcePath);
  if (!srcStat.isFile() || srcStat.size === 0) {
    throw new AudioEditValidationError('sourcePath does not point to a non-empty file');
  }

  let replacementDurationS: number | undefined;
  if (input.op === 'replace_range' || (input.op === 'replace_all' && input.replacementPath)) {
    if (!input.replacementPath) {
      throw new AudioEditValidationError('replace_range requires replacementPath');
    }
    const repStat = await stat(input.replacementPath);
    if (!repStat.isFile() || repStat.size === 0) {
      throw new AudioEditValidationError('replacementPath does not point to a non-empty file');
    }
    replacementDurationS = await probeAudioDurationS(
      input.replacementPath,
      ffprobeBin,
      input.signal,
    );
  }

  const effectiveSourceDurationS =
    Number.isFinite(input.durationS) && input.durationS > 0
      ? input.durationS
      : await probeAudioDurationS(input.sourcePath, ffprobeBin, input.signal);

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), AUDIO_EDIT_TEMP_PREFIX));
  const startedAt = Date.now();

  try {
    const outputPath = path.join(tmpDir, 'edited.mp3');
    const args = buildAudioEditArgs({
      sourcePath: input.sourcePath,
      outputPath,
      replacementPath: input.replacementPath,
      op: input.op,
      startS: input.startS,
      endS: input.endS,
      durationS: effectiveSourceDurationS,
      replacementDurationS,
      fadeS: input.fadeS,
    });

    await runExecFile(ffmpegBin, args, AUDIO_EDIT_TIMEOUT_MS, input.signal);

    const buffer = await readFile(outputPath);
    if (buffer.length === 0) {
      throw new Error('FFmpeg produced an empty MP3 output');
    }

    const probedDurationS = await probeAudioDurationS(outputPath, ffprobeBin, input.signal);
    const sha256 = createHash('sha256').update(buffer).digest('hex');

    return {
      buffer,
      durationS: probedDurationS,
      sizeBytes: buffer.length,
      sha256,
      renderMs: Math.max(1, Date.now() - startedAt),
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Buffer-in / buffer-out wrapper around `renderAudioEdit` so Next.js API routes and
 * `server/ugc/client.ts` can edit audio buffers without managing temporary files.
 */
export async function renderAudioEditFromBuffers(
  input: RenderAudioEditFromBuffersInput,
): Promise<RenderAudioEditResult> {
  if (!Buffer.isBuffer(input.sourceBuf) || input.sourceBuf.length === 0) {
    throw new AudioEditValidationError('sourceBuf must be a non-empty Buffer');
  }
  if (input.op === 'replace_range') {
    if (!Buffer.isBuffer(input.replacementBuf) || input.replacementBuf.length === 0) {
      throw new AudioEditValidationError('replace_range requires a non-empty replacementBuf');
    }
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), `${AUDIO_EDIT_TEMP_PREFIX}buf-`));
  try {
    const sourcePath = path.join(tmpDir, `source${normalizeAudioExt(input.sourceExt)}`);
    await writeFile(sourcePath, input.sourceBuf);

    let replacementPath: string | undefined;
    if (input.replacementBuf && input.replacementBuf.length > 0) {
      replacementPath = path.join(
        tmpDir,
        `replacement${normalizeAudioExt(input.replacementExt)}`,
      );
      await writeFile(replacementPath, input.replacementBuf);
    }

    return await renderAudioEdit({
      sourcePath,
      replacementPath,
      op: input.op,
      startS: input.startS,
      endS: input.endS,
      durationS: input.durationS,
      fadeS: input.fadeS,
      ffmpegBin: input.ffmpegBin,
      ffprobeBin: input.ffprobeBin,
      signal: input.signal,
    });
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
