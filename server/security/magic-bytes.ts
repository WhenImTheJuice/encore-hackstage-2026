/**
 * Strict audio container verification by magic bytes + header parsing.
 *
 * Accepts only real WAV (RIFF/WAVE + fmt + data), FLAC (fLaC + STREAMINFO + frame sync) and
 * MPEG audio (optional ID3v2 + >= 3 consecutive valid frame headers). Text, HTML, PNG, ZIP etc.
 * renamed to .mp3/.wav are rejected because none of them carry a valid container structure.
 * Also enforces the 25 MB size limit and the 600 s duration limit.
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

export type DetectedAudioFormat = 'mp3' | 'wav' | 'flac';

export type AudioRejectCode =
  | 'empty'
  | 'too_large'
  | 'unsupported_format'
  | 'mime_mismatch'
  | 'corrupt'
  | 'duration_unknown'
  | 'duration_exceeded';

export interface AudioVerificationResult {
  valid: boolean;
  detectedFormat?: DetectedAudioFormat;
  durationS?: number;
  reason?: string;
  /** Machine-readable rejection code (present when valid=false). */
  code?: AudioRejectCode;
}

const MIME_TO_FORMAT: Readonly<Record<string, DetectedAudioFormat>> = {
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

export function formatForMime(mime: string): DetectedAudioFormat | undefined {
  return MIME_TO_FORMAT[mime.split(';')[0]?.trim().toLowerCase() ?? ''];
}

function reject(code: AudioRejectCode, reason: string, detectedFormat?: DetectedAudioFormat): AudioVerificationResult {
  return { valid: false, code, reason, ...(detectedFormat ? { detectedFormat } : {}) };
}

function ascii(buf: Buffer, offset: number, length: number): string {
  if (offset < 0 || offset + length > buf.length) return '';
  return buf.toString('latin1', offset, offset + length);
}

/* -------------------------------------------------------------------------- */
/* ID3v2                                                                       */
/* -------------------------------------------------------------------------- */

/** Returns byte length of a leading ID3v2 tag (header + body + footer), 0 if none, -1 if malformed. */
function id3v2Length(buf: Buffer, offset = 0): number {
  if (ascii(buf, offset, 3) !== 'ID3') return 0;
  if (buf.length < offset + 10) return -1;
  const major = buf[offset + 3]!;
  const flags = buf[offset + 5]!;
  if (major < 2 || major > 4 || buf[offset + 4] === 0xff) return -1;
  let size = 0;
  for (let i = 6; i < 10; i++) {
    const b = buf[offset + i]!;
    if (b & 0x80) return -1; // syncsafe integers never set the top bit
    size = (size << 7) | b;
  }
  const footer = major === 4 && flags & 0x10 ? 10 : 0;
  return 10 + size + footer;
}

/* -------------------------------------------------------------------------- */
/* WAV                                                                         */
/* -------------------------------------------------------------------------- */

const WAV_FORMAT_CODES = new Set([0x0001, 0x0003, 0x0006, 0x0007, 0xfffe]);

function parseWav(buf: Buffer): AudioVerificationResult {
  if (buf.length < 44) return reject('corrupt', 'Fișier WAV prea scurt pentru un header valid.', 'wav');
  const riffSize = buf.readUInt32LE(4);
  if (riffSize < 36) return reject('corrupt', 'Header RIFF invalid.', 'wav');

  let offset = 12;
  let byteRate = 0;
  let sawFmt = false;
  let dataSize = -1;

  while (offset + 8 <= buf.length) {
    const id = ascii(buf, offset, 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (!/^[\x20-\x7e]{4}$/.test(id)) return reject('corrupt', 'Chunk RIFF invalid.', 'wav');

    if (id === 'fmt ') {
      if (size < 16 || body + 16 > buf.length) return reject('corrupt', 'Chunk fmt invalid.', 'wav');
      const audioFormat = buf.readUInt16LE(body);
      const channels = buf.readUInt16LE(body + 2);
      const sampleRate = buf.readUInt32LE(body + 4);
      byteRate = buf.readUInt32LE(body + 8);
      const blockAlign = buf.readUInt16LE(body + 12);
      const bitsPerSample = buf.readUInt16LE(body + 14);
      if (!WAV_FORMAT_CODES.has(audioFormat)) return reject('unsupported_format', 'Codec WAV nesuportat.', 'wav');
      if (channels < 1 || channels > 8) return reject('corrupt', 'Număr de canale WAV invalid.', 'wav');
      if (sampleRate < 8_000 || sampleRate > 384_000) return reject('corrupt', 'Sample rate WAV invalid.', 'wav');
      if (bitsPerSample < 8 || bitsPerSample > 64 || blockAlign < 1) {
        return reject('corrupt', 'Format eșantion WAV invalid.', 'wav');
      }
      if (byteRate < 1 || byteRate > sampleRate * blockAlign * 2) {
        return reject('corrupt', 'Byte rate WAV invalid.', 'wav');
      }
      sawFmt = true;
    } else if (id === 'data') {
      if (!sawFmt) return reject('corrupt', 'Chunk data apare înaintea chunk-ului fmt.', 'wav');
      // Streamed/truncated WAVs may declare 0xFFFFFFFF or more than present; trust the bytes we have.
      dataSize = Math.min(size, buf.length - body);
      break;
    }

    const next = body + size + (size % 2);
    if (next <= offset) return reject('corrupt', 'Structură RIFF invalidă.', 'wav');
    offset = next;
  }

  if (!sawFmt) return reject('corrupt', 'Lipsește chunk-ul fmt din WAV.', 'wav');
  if (dataSize <= 0) return reject('corrupt', 'Lipsește chunk-ul data din WAV.', 'wav');
  return { valid: true, detectedFormat: 'wav', durationS: dataSize / byteRate };
}

/* -------------------------------------------------------------------------- */
/* FLAC                                                                        */
/* -------------------------------------------------------------------------- */

interface FlacParse {
  result: AudioVerificationResult;
  needsProbe: boolean;
}

function parseFlac(buf: Buffer, start: number): FlacParse {
  const fail = (code: AudioRejectCode, reason: string): FlacParse => ({
    result: reject(code, reason, 'flac'),
    needsProbe: false,
  });
  let offset = start + 4;
  if (offset + 4 + 34 > buf.length) return fail('corrupt', 'Fișier FLAC prea scurt.');

  const firstHeader = buf[offset]!;
  const firstType = firstHeader & 0x7f;
  const firstLen = buf.readUIntBE(offset + 1, 3);
  if (firstType !== 0 || firstLen !== 34) return fail('corrupt', 'Primul bloc FLAC nu este STREAMINFO.');

  const si = offset + 4;
  const minBlock = buf.readUInt16BE(si);
  const maxBlock = buf.readUInt16BE(si + 2);
  const sampleRate = (buf[si + 10]! << 12) | (buf[si + 11]! << 4) | (buf[si + 12]! >> 4);
  const channels = ((buf[si + 12]! >> 1) & 0x07) + 1;
  const bitsPerSample = (((buf[si + 12]! & 0x01) << 4) | (buf[si + 13]! >> 4)) + 1;
  const totalSamples = (buf[si + 13]! & 0x0f) * 2 ** 32 + buf.readUInt32BE(si + 14);

  if (minBlock < 16 || maxBlock < minBlock) return fail('corrupt', 'STREAMINFO FLAC invalid (block size).');
  if (sampleRate < 1 || sampleRate > 655_350) return fail('corrupt', 'Sample rate FLAC invalid.');
  if (channels < 1 || channels > 8 || bitsPerSample < 4) return fail('corrupt', 'Format FLAC invalid.');

  // Walk all metadata blocks to the first audio frame and verify its sync code.
  let last = (firstHeader & 0x80) !== 0;
  offset = si + 34;
  let guard = 0;
  while (!last) {
    if (offset + 4 > buf.length || ++guard > 1024) return fail('corrupt', 'Metadate FLAC trunchiate.');
    const header = buf[offset]!;
    const type = header & 0x7f;
    if (type === 127) return fail('corrupt', 'Bloc de metadate FLAC invalid.');
    last = (header & 0x80) !== 0;
    offset += 4 + buf.readUIntBE(offset + 1, 3);
  }
  if (offset + 2 > buf.length) return fail('corrupt', 'FLAC fără cadre audio.');
  if (buf[offset] !== 0xff || (buf[offset + 1]! & 0xfe) !== 0xf8) {
    return fail('corrupt', 'Sincronizare cadru FLAC invalidă.');
  }

  if (totalSamples === 0) {
    return { result: { valid: true, detectedFormat: 'flac' }, needsProbe: true };
  }
  return {
    result: { valid: true, detectedFormat: 'flac', durationS: totalSamples / sampleRate },
    needsProbe: false,
  };
}

/* -------------------------------------------------------------------------- */
/* MPEG audio (MP3 / MP2)                                                      */
/* -------------------------------------------------------------------------- */

// Bitrates in kbps indexed [versionKey][layer][index]
const BITRATES: Record<'v1' | 'v2', Record<1 | 2 | 3, readonly number[]>> = {
  v1: {
    1: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
    2: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
    3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  },
  v2: {
    1: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
    2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
    3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  },
};
const SAMPLE_RATES: Record<0 | 2 | 3, readonly number[]> = {
  3: [44_100, 48_000, 32_000], // MPEG-1
  2: [22_050, 24_000, 16_000], // MPEG-2
  0: [11_025, 12_000, 8_000], // MPEG-2.5
};

interface MpegFrame {
  version: 0 | 2 | 3;
  layer: 1 | 2 | 3;
  bitrateKbps: number;
  sampleRate: number;
  frameLength: number;
  samplesPerFrame: number;
  mono: boolean;
}

function parseMpegFrame(buf: Buffer, offset: number): MpegFrame | null {
  if (offset + 4 > buf.length) return null;
  const b0 = buf[offset]!;
  const b1 = buf[offset + 1]!;
  const b2 = buf[offset + 2]!;
  const b3 = buf[offset + 3]!;
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0) return null;
  const versionBits = (b1 >> 3) & 0x03;
  const layerBits = (b1 >> 1) & 0x03;
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const srIndex = (b2 >> 2) & 0x03;
  const padding = (b2 >> 1) & 0x01;
  const emphasis = b3 & 0x03;
  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || srIndex === 3) return null;
  if (emphasis === 2) return null; // reserved
  const version = versionBits as 0 | 2 | 3;
  const layer = (4 - layerBits) as 1 | 2 | 3;
  const bitrateKbps = BITRATES[version === 3 ? 'v1' : 'v2'][layer][bitrateIndex]!;
  const sampleRate = SAMPLE_RATES[version][srIndex]!;
  let frameLength: number;
  let samplesPerFrame: number;
  if (layer === 1) {
    frameLength = (Math.floor((12 * bitrateKbps * 1000) / sampleRate) + padding) * 4;
    samplesPerFrame = 384;
  } else if (layer === 2 || version === 3) {
    frameLength = Math.floor((144 * bitrateKbps * 1000) / sampleRate) + padding;
    samplesPerFrame = 1152;
  } else {
    frameLength = Math.floor((72 * bitrateKbps * 1000) / sampleRate) + padding;
    samplesPerFrame = 576;
  }
  if (frameLength < 21) return null;
  return { version, layer, bitrateKbps, sampleRate, frameLength, samplesPerFrame, mono: ((b3 >> 6) & 0x03) === 3 };
}

function sameStream(a: MpegFrame, b: MpegFrame): boolean {
  return a.version === b.version && a.layer === b.layer && a.sampleRate === b.sampleRate;
}

/** Xing/Info or VBRI frame count from the first frame, if present. */
function vbrFrameCount(buf: Buffer, offset: number, frame: MpegFrame): number | null {
  const sideInfo = frame.version === 3 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const xing = offset + 4 + sideInfo;
  const tag = ascii(buf, xing, 4);
  if ((tag === 'Xing' || tag === 'Info') && xing + 12 <= buf.length) {
    const flags = buf.readUInt32BE(xing + 4);
    if (flags & 0x01) {
      const frames = buf.readUInt32BE(xing + 8);
      return frames > 0 ? frames : null;
    }
  }
  const vbri = offset + 4 + 32;
  if (ascii(buf, vbri, 4) === 'VBRI' && vbri + 18 <= buf.length) {
    const frames = buf.readUInt32BE(vbri + 14);
    return frames > 0 ? frames : null;
  }
  return null;
}

const MIN_CONSECUTIVE_FRAMES = 3;
const MAX_LEADING_PADDING = 4096;

function parseMpeg(buf: Buffer, start: number): AudioVerificationResult {
  // After an ID3v2 tag some encoders leave zero padding; tolerate a bounded run of 0x00 only.
  let offset = start;
  const paddingLimit = Math.min(buf.length, start + MAX_LEADING_PADDING);
  while (start > 0 && offset < paddingLimit && buf[offset] === 0x00) offset++;

  const first = parseMpegFrame(buf, offset);
  if (!first) return reject('unsupported_format', 'Nu s-a găsit un cadru MPEG audio valid.');

  // Require several consecutive, consistent frames: random/renamed data essentially never passes.
  let pos = offset;
  let consecutive = 0;
  let frame: MpegFrame | null = first;
  while (frame && consecutive < MIN_CONSECUTIVE_FRAMES) {
    if (!sameStream(first, frame)) break;
    consecutive++;
    pos += frame.frameLength;
    if (pos === buf.length) break;
    frame = parseMpegFrame(buf, pos);
  }
  const reachedEnd = pos >= buf.length;
  if (consecutive < MIN_CONSECUTIVE_FRAMES && !(reachedEnd && consecutive >= 1)) {
    return reject('corrupt', 'Flux MP3 invalid (cadre inconsistente).', 'mp3');
  }

  const xingFrames = vbrFrameCount(buf, offset, first);
  if (xingFrames !== null) {
    return { valid: true, detectedFormat: 'mp3', durationS: (xingFrames * first.samplesPerFrame) / first.sampleRate };
  }

  // No VBR header: walk every frame and sum samples (exact for CBR and VBR alike).
  let walkPos = offset;
  let samples = 0;
  let frames = 0;
  while (walkPos + 4 <= buf.length) {
    const f = parseMpegFrame(buf, walkPos);
    if (!f || !sameStream(first, f)) break;
    samples += f.samplesPerFrame;
    frames++;
    walkPos += f.frameLength;
  }
  let audioEnd = buf.length;
  if (ascii(buf, buf.length - 128, 3) === 'TAG') audioEnd -= 128;
  const audioBytes = Math.max(0, audioEnd - offset);
  const coverage = audioBytes > 0 ? Math.min(walkPos, audioEnd) - offset : 0;

  if (frames > 0 && coverage >= audioBytes * 0.9) {
    return { valid: true, detectedFormat: 'mp3', durationS: samples / first.sampleRate };
  }
  // Fallback CBR estimate from the first frame bitrate.
  return { valid: true, detectedFormat: 'mp3', durationS: (audioBytes * 8) / (first.bitrateKbps * 1000) };
}

/* -------------------------------------------------------------------------- */
/* ffprobe fallback                                                            */
/* -------------------------------------------------------------------------- */

function resolveFfprobeBin(): string | null {
  const configured = process.env.FFPROBE_BIN?.trim();
  if (configured && existsSync(configured)) return configured;
  return null;
}

/** Duration via ffprobe on a temp copy (used only when headers cannot provide it). */
export async function probeDurationWithFfprobe(buf: Buffer, ext: DetectedAudioFormat): Promise<number | null> {
  const bin = resolveFfprobeBin();
  if (!bin) return null;
  const tmp = path.join(os.tmpdir(), `hs-probe-${randomUUID()}.${ext}`);
  try {
    await writeFile(tmp, buf, { mode: 0o600 });
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        bin,
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', tmp],
        { timeout: 10_000, maxBuffer: 64 * 1024 },
        (err, out) => (err ? reject(err) : resolve(out)),
      );
    });
    const value = Number.parseFloat(stdout.trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/* -------------------------------------------------------------------------- */
/* Public API                                                                  */
/* -------------------------------------------------------------------------- */

export async function verifyAudioBuffer(buf: Buffer, declaredMime?: string): Promise<AudioVerificationResult> {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return reject('empty', 'Fișierul este gol.');
  if (buf.length > PLATFORM_LIMITS.MAX_UPLOAD_BYTES) {
    return reject('too_large', 'Fișierul depășește limita de 25 MB.');
  }
  if (buf.length < 12) return reject('unsupported_format', 'Fișierul este prea mic pentru a fi audio.');

  let expected: DetectedAudioFormat | undefined;
  if (declaredMime !== undefined) {
    expected = formatForMime(declaredMime);
    if (!expected) return reject('unsupported_format', 'Tip MIME nesuportat. Acceptăm doar MP3, WAV sau FLAC.');
  }

  let result: AudioVerificationResult;
  let needsProbe = false;

  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 4) === 'WAVE') {
    result = parseWav(buf);
  } else if (ascii(buf, 0, 4) === 'fLaC') {
    ({ result, needsProbe } = parseFlac(buf, 0));
  } else {
    const tagLen = id3v2Length(buf);
    if (tagLen < 0 || tagLen >= buf.length) {
      return reject('corrupt', 'Tag ID3 invalid sau fișier fără date audio.');
    }
    if (tagLen > 0 && ascii(buf, tagLen, 4) === 'fLaC') {
      ({ result, needsProbe } = parseFlac(buf, tagLen));
    } else if (tagLen > 0 || (buf[0] === 0xff && (buf[1]! & 0xe0) === 0xe0)) {
      result = parseMpeg(buf, tagLen);
    } else {
      return reject(
        'unsupported_format',
        'Conținutul nu este un fișier audio MP3, WAV sau FLAC valid (semnătură binară necunoscută).',
      );
    }
  }

  if (!result.valid) return result;
  const format = result.detectedFormat!;

  if (expected && expected !== format) {
    return reject('mime_mismatch', `Conținutul real (${format.toUpperCase()}) nu corespunde tipului declarat.`, format);
  }

  let durationS = result.durationS;
  if (needsProbe || durationS === undefined || !Number.isFinite(durationS) || durationS <= 0) {
    durationS = (await probeDurationWithFfprobe(buf, format)) ?? undefined;
  }
  if (durationS === undefined || !Number.isFinite(durationS) || durationS <= 0) {
    return reject('duration_unknown', 'Durata fișierului audio nu a putut fi determinată.', format);
  }
  durationS = Math.round(durationS * 1000) / 1000;
  if (durationS > PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS) {
    return {
      valid: false,
      code: 'duration_exceeded',
      detectedFormat: format,
      durationS,
      reason: 'Piesa depășește durata maximă de 10 minute (600 s).',
    };
  }
  return { valid: true, detectedFormat: format, durationS };
}
