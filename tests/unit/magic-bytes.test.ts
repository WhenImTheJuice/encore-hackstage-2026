import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatForMime, verifyAudioBuffer } from '@/server/security/magic-bytes';
import { PLATFORM_LIMITS } from '@/shared/taxonomy';

const REAL_WAV_PATH = path.resolve(process.cwd(), 'seed/generated-audio/01-nocturna-rnb-ro.wav');

/** MPEG-1 Layer III, 128 kbps, 44.1 kHz, no padding -> 417-byte frames, 1152 samples each. */
function mp3Frames(count: number): Buffer {
  const frameLength = Math.floor((144 * 128_000) / 44_100);
  const buf = Buffer.alloc(frameLength * count);
  for (let i = 0; i < count; i += 1) {
    buf.set([0xff, 0xfb, 0x90, 0x00], i * frameLength);
  }
  return buf;
}

function id3v2Tag(bodyLength: number): Buffer {
  const header = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0, 0, 0, 0]);
  // syncsafe size (7 bits per byte)
  header[6] = (bodyLength >> 21) & 0x7f;
  header[7] = (bodyLength >> 14) & 0x7f;
  header[8] = (bodyLength >> 7) & 0x7f;
  header[9] = bodyLength & 0x7f;
  return Buffer.concat([header, Buffer.alloc(bodyLength)]);
}

/** Minimal valid FLAC: fLaC + last STREAMINFO block (44.1 kHz, stereo, 16 bit, N samples) + frame sync. */
function flacFile(totalSamples: number, sampleRate = 44_100): Buffer {
  const si = Buffer.alloc(34);
  si.writeUInt16BE(4096, 0);
  si.writeUInt16BE(4096, 2);
  const channels = 2;
  const bps = 16;
  si[10] = (sampleRate >> 12) & 0xff;
  si[11] = (sampleRate >> 4) & 0xff;
  si[12] = ((sampleRate & 0x0f) << 4) | ((channels - 1) << 1) | (((bps - 1) >> 4) & 0x01);
  si[13] = (((bps - 1) & 0x0f) << 4) | (Math.floor(totalSamples / 2 ** 32) & 0x0f);
  si.writeUInt32BE(totalSamples >>> 0, 14);
  const blockHeader = Buffer.from([0x80, 0x00, 0x00, 0x22]);
  const frame = Buffer.from([0xff, 0xf8, 0x69, 0x18, 0x00, 0x00]);
  return Buffer.concat([Buffer.from('fLaC', 'latin1'), blockHeader, si, frame]);
}

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);

describe('verifyAudioBuffer - accepted containers', () => {
  it('accepts the real seed WAV and computes its duration from the header', async () => {
    const buf = readFileSync(REAL_WAV_PATH);
    expect(buf.length).toBeLessThanOrEqual(PLATFORM_LIMITS.MAX_UPLOAD_BYTES);
    const res = await verifyAudioBuffer(buf, 'audio/wav');
    expect(res.valid).toBe(true);
    expect(res.detectedFormat).toBe('wav');
    expect(res.durationS).toBeGreaterThan(0);
    expect(res.durationS).toBeLessThanOrEqual(PLATFORM_LIMITS.MAX_TRACK_DURATION_SECONDS);
    expect(res.code).toBeUndefined();
  });

  it('accepts the real WAV with every WAV MIME alias and with no declared MIME', async () => {
    const buf = readFileSync(REAL_WAV_PATH);
    for (const mime of ['audio/x-wav', 'audio/wave', undefined]) {
      const res = await verifyAudioBuffer(buf, mime);
      expect(res.valid).toBe(true);
    }
  });

  it('accepts raw MPEG frame-sync MP3 and sums frame samples for duration', async () => {
    const frames = 100;
    const res = await verifyAudioBuffer(mp3Frames(frames), 'audio/mpeg');
    expect(res.valid).toBe(true);
    expect(res.detectedFormat).toBe('mp3');
    expect(res.durationS).toBeCloseTo((frames * 1152) / 44_100, 2);
  });

  it('accepts MP3 with a leading ID3v2 tag', async () => {
    const res = await verifyAudioBuffer(Buffer.concat([id3v2Tag(64), mp3Frames(50)]), 'audio/mp3');
    expect(res.valid).toBe(true);
    expect(res.detectedFormat).toBe('mp3');
  });

  it('accepts a valid FLAC header (STREAMINFO + frame sync) with exact duration', async () => {
    const res = await verifyAudioBuffer(flacFile(441_000), 'audio/flac');
    expect(res.valid).toBe(true);
    expect(res.detectedFormat).toBe('flac');
    expect(res.durationS).toBeCloseTo(10, 3);
  });
});

describe('verifyAudioBuffer - rejections', () => {
  const html = Buffer.from('<!DOCTYPE html><html><head><title>x</title></head><body>not audio</body></html>');
  const text = Buffer.from('Acesta este un fisier text redenumit in piesa.mp3, nu audio.\n'.repeat(4));
  const png = Buffer.concat([PNG_HEADER, Buffer.alloc(256)]);

  it.each([
    ['text as .mp3', text, 'audio/mpeg'],
    ['text as .wav', text, 'audio/wav'],
    ['HTML as .mp3', html, 'audio/mpeg'],
    ['HTML as .wav', html, 'audio/wav'],
    ['PNG as .mp3', png, 'audio/mpeg'],
    ['PNG as .wav', png, 'audio/wav'],
    ['PNG as .flac', png, 'audio/flac'],
  ])('rejects %s', async (_label, buf, mime) => {
    const res = await verifyAudioBuffer(buf, mime);
    expect(res.valid).toBe(false);
    expect(res.code).toBe('unsupported_format');
  });

  it('rejects a fake RIFF/WAVE header with no fmt/data chunks', async () => {
    const fake = Buffer.alloc(64);
    fake.write('RIFF', 0, 'latin1');
    fake.writeUInt32LE(56, 4);
    fake.write('WAVE', 8, 'latin1');
    fake.write('junk', 12, 'latin1');
    fake.writeUInt32LE(40, 16);
    const res = await verifyAudioBuffer(fake, 'audio/wav');
    expect(res.valid).toBe(false);
    expect(res.code).toBe('corrupt');
  });

  it('rejects a lone frame-sync byte pair followed by garbage', async () => {
    const buf = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.from('garbage'.repeat(200))]);
    const res = await verifyAudioBuffer(buf, 'audio/mpeg');
    expect(res.valid).toBe(false);
  });

  it('rejects files larger than 25 MB before parsing', async () => {
    const res = await verifyAudioBuffer(Buffer.alloc(PLATFORM_LIMITS.MAX_UPLOAD_BYTES + 1), 'audio/wav');
    expect(res.valid).toBe(false);
    expect(res.code).toBe('too_large');
  });

  it('rejects a real WAV larger than 25 MB (padding appended)', async () => {
    const wav = readFileSync(REAL_WAV_PATH);
    const padded = Buffer.concat([wav, Buffer.alloc(PLATFORM_LIMITS.MAX_UPLOAD_BYTES - wav.length + 1)]);
    const res = await verifyAudioBuffer(padded, 'audio/wav');
    expect(res.code).toBe('too_large');
  });

  it('rejects empty buffers', async () => {
    const res = await verifyAudioBuffer(Buffer.alloc(0), 'audio/wav');
    expect(res.code).toBe('empty');
  });

  it('rejects a real WAV declared as MP3 (mime mismatch)', async () => {
    const res = await verifyAudioBuffer(readFileSync(REAL_WAV_PATH), 'audio/mpeg');
    expect(res.valid).toBe(false);
    expect(res.code).toBe('mime_mismatch');
  });

  it('rejects unsupported declared MIME types', async () => {
    const res = await verifyAudioBuffer(readFileSync(REAL_WAV_PATH), 'text/html');
    expect(res.code).toBe('unsupported_format');
  });

  it('rejects FLAC that exceeds the 600 s duration limit', async () => {
    const res = await verifyAudioBuffer(flacFile(44_100 * 601), 'audio/flac');
    expect(res.valid).toBe(false);
    expect(res.code).toBe('duration_exceeded');
  });
});

describe('formatForMime', () => {
  it('maps MIME aliases and ignores parameters', () => {
    expect(formatForMime('audio/mpeg')).toBe('mp3');
    expect(formatForMime('audio/x-wav; codecs=1')).toBe('wav');
    expect(formatForMime('AUDIO/FLAC')).toBe('flac');
    expect(formatForMime('image/png')).toBeUndefined();
  });
});
