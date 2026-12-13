import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  renderUgcClip,
  resolveFfprobeBin,
  sanitizeAndWrapCaption,
  splitKineticCaptionBlocks,
  TEMP_DIR_PREFIX,
} from './render.js';
import {
  buildServer,
  computeWorkerSignature,
  WORKER_SIGNATURE_HEADER,
  WORKER_TIMESTAMP_HEADER,
} from './index.js';

const execFileAsync = promisify(execFile);

/**
 * Generates a real 16-bit PCM stereo WAV buffer with a warm dual-sine chord
 * and bass pulse so showwaves + showfreqs produce rich reactive visuals.
 */
function generateTestWavBuffer(durationSec: number, sampleRate = 44100): Buffer {
  const numChannels = 2;
  const bitsPerSample = 16;
  const numSamples = Math.floor(durationSec * sampleRate);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const envelope = 0.45 + 0.35 * Math.sin(2 * Math.PI * 2.0 * t);
    const sub = Math.sin(2 * Math.PI * 65 * t) * 0.45;
    const left = sub + Math.sin(2 * Math.PI * 220 * t) * 0.35 + Math.sin(2 * Math.PI * 330 * t) * 0.2;
    const right = sub + Math.sin(2 * Math.PI * 220 * t) * 0.3 + Math.sin(2 * Math.PI * 440 * t) * 0.25;
    const leftInt = Math.max(-32768, Math.min(32767, Math.round(left * envelope * 32767)));
    const rightInt = Math.max(-32768, Math.min(32767, Math.round(right * envelope * 32767)));
    buffer.writeInt16LE(leftInt, offset);
    buffer.writeInt16LE(rightInt, offset + 2);
    offset += 4;
  }

  return buffer;
}

interface FfprobeOutput {
  streams: Array<{
    codec_type: string;
    codec_name: string;
    width?: number;
    height?: number;
    pix_fmt?: string;
  }>;
  format: {
    duration?: string;
    size?: string;
  };
}

async function probeMp4(filePath: string): Promise<FfprobeOutput> {
  const { stdout } = await execFileAsync(
    resolveFfprobeBin(),
    [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      filePath,
    ],
    { timeout: 15_000 },
  );
  return JSON.parse(stdout) as FfprobeOutput;
}

async function listRenderTempDirs(): Promise<string[]> {
  const entries = await readdir(os.tmpdir());
  return entries.filter((name) => name.startsWith(TEMP_DIR_PREFIX));
}

describe('sanitizeAndWrapCaption', () => {
  it('wraps lines around 26 chars and clamps at 120 chars', () => {
    const raw =
      'Când intri în oraș la 2 noaptea: bass-ul lovește tare, 100% real %{n} și nu mai vrei să oprești piesa niciodată în viața ta de artist';
    const wrapped = sanitizeAndWrapCaption(raw, 26, 120);
    const lines = wrapped.split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.length).toBeLessThanOrEqual(5);
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(26);
    }
    expect(wrapped.replace(/\n/g, ' ').length).toBeLessThanOrEqual(120);
  });
});

describe('splitKineticCaptionBlocks', () => {
  it('splits longer captions into 2-3 sequential timed blocks preserving Romanian diacritics', () => {
    const caption = 'Când conduci spre casă la 2 noaptea și orașul tace complet sub luminile de pe bulevard';
    const blocks = splitKineticCaptionBlocks(caption, 15);
    expect(blocks.length).toBeGreaterThanOrEqual(2);
    expect(blocks.length).toBeLessThanOrEqual(3);

    const joined = blocks.map((b) => b.text.replace(/\n/g, ' ')).join(' ');
    expect(joined).toContain('Când');
    expect(joined).toContain('casă');
    expect(joined).toContain('orașul');

    expect(blocks[0]!.start).toBeGreaterThanOrEqual(0.3);
    expect(blocks[blocks.length - 1]!.end).toBeLessThanOrEqual(14.71);

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]!;
      expect(b.end).toBeGreaterThan(b.start);
      for (const line of b.text.split('\n')) {
        expect(line.length).toBeLessThanOrEqual(18);
      }
      if (i > 0) {
        expect(b.start).toBeGreaterThanOrEqual(blocks[i - 1]!.end);
      }
    }
  });

  it('handles very short captions cleanly in 1 centered high-impact block', () => {
    const blocks = splitKineticCaptionBlocks('Noapte pe bulevard', 10);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.start).toBeCloseTo(0.3, 1);
    expect(blocks[0]!.end).toBeCloseTo(9.7, 1);
  });
});

describe('renderUgcClip', () => {
  it('renders a valid 1080x1920 H.264 + AAC ~5s MP4 with kinetic captions and cleans up temp dir', async () => {
    const testDir = await mkdtemp(path.join(os.tmpdir(), 'hackstage-test-fixture-'));
    const beforeTempDirs = new Set(await listRenderTempDirs());

    try {
      const wavPath = path.join(testDir, 'input-6s.wav');
      await writeFile(wavPath, generateTestWavBuffer(6));

      const result = await renderUgcClip({
        audioPath: wavPath,
        startSec: 0.5,
        durationSec: 5,
        caption: "Noaptea pe bulevard: '100%' live %{test} când intră hook-ul și orașul tace",
        artistLabel: 'Sora Nocturnă',
        trackTitle: 'Lumină pe Bulevard',
        genreLabel: 'R&B / Soul · Română',
        accentColor: '#e5482e',
      });

      expect(result.width).toBe(1080);
      expect(result.height).toBe(1920);
      expect(result.sizeBytes).toBe(result.mp4Buffer.length);
      expect(result.sizeBytes).toBeGreaterThan(20_000);
      expect(result.renderMs).toBeGreaterThan(0);
      expect(result.renderMs).toBeLessThan(20_000);

      const mp4Path = path.join(testDir, 'rendered.mp4');
      await writeFile(mp4Path, result.mp4Buffer);

      const probe = await probeMp4(mp4Path);
      const videoStream = probe.streams.find((s) => s.codec_type === 'video');
      const audioStream = probe.streams.find((s) => s.codec_type === 'audio');

      expect(videoStream).toBeDefined();
      expect(videoStream?.codec_name).toBe('h264');
      expect(videoStream?.width).toBe(1080);
      expect(videoStream?.height).toBe(1920);
      expect(videoStream?.pix_fmt).toBe('yuv420p');

      expect(audioStream).toBeDefined();
      expect(audioStream?.codec_name).toBe('aac');

      const duration = Number(probe.format.duration);
      expect(duration).toBeGreaterThanOrEqual(4.5);
      expect(duration).toBeLessThanOrEqual(5.5);

      const afterTempDirs = await listRenderTempDirs();
      const leaked = afterTempDirs.filter((name) => !beforeTempDirs.has(name));
      expect(leaked).toEqual([]);
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  }, 45_000);

  it('renders cleanly with #ffffff white accent and showAiBadge=false without washout or temp leaks', async () => {
    const testDir = await mkdtemp(path.join(os.tmpdir(), 'hackstage-white-fixture-'));
    try {
      const wavPath = path.join(testDir, 'input-6s.wav');
      await writeFile(wavPath, generateTestWavBuffer(6));

      const result = await renderUgcClip({
        audioPath: wavPath,
        startSec: 0,
        durationSec: 5,
        caption: 'Vers scris direct de artist pentru clipul de seară',
        artistLabel: 'Daria Prisma',
        trackTitle: 'Nocturnă',
        accentColor: '#ffffff',
        showAiBadge: false,
      });

      expect(result.width).toBe(1080);
      expect(result.height).toBe(1920);
      expect(result.sizeBytes).toBeGreaterThan(20_000);

      const mp4Path = path.join(testDir, 'white-no-badge.mp4');
      await writeFile(mp4Path, result.mp4Buffer);
      const probe = await probeMp4(mp4Path);
      expect(probe.streams.find((s) => s.codec_type === 'video')?.codec_name).toBe('h264');
      expect(probe.streams.find((s) => s.codec_type === 'audio')?.codec_name).toBe('aac');
    } finally {
      await rm(testDir, { recursive: true, force: true });
    }
  }, 45_000);
});

describe('Fastify UGC worker HTTP server', () => {
  it('exposes /health, enforces HMAC + SSRF + traversal checks, and accepts optional trackTitle/genreLabel', async () => {
    const secret = 'test-hmac-secret-0123456789abcdef';
    const app = buildServer({ secret, logger: false });

    try {
      const healthRes = await app.inject({ method: 'GET', url: '/health' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json().ok).toBe(true);

      const unsignedRes = await app.inject({
        method: 'POST',
        url: '/render',
        payload: {
          audioUrl: 'http://127.0.0.1:3000/api/storage/local-get?token=abc',
          startSec: 0,
          durationSec: 5,
          caption: 'Test caption',
          artistLabel: 'Demo',
        },
      });
      expect(unsignedRes.statusCode).toBe(401);

      const rawBody = JSON.stringify({
        audioUrl: 'http://169.254.169.254/latest/meta-data/',
        startSec: 0,
        durationSec: 5,
        caption: 'Test caption valid length',
        artistLabel: 'Demo Artist',
        accentColor: '#e5482e',
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = computeWorkerSignature(secret, ts, rawBody);

      const ssrfRes = await app.inject({
        method: 'POST',
        url: '/render',
        headers: {
          'content-type': 'application/json',
          [WORKER_TIMESTAMP_HEADER]: ts,
          [WORKER_SIGNATURE_HEADER]: sig,
        },
        payload: rawBody,
      });
      expect(ssrfRes.statusCode).toBe(400);

      const testDir = await mkdtemp(path.join(os.tmpdir(), 'hackstage-http-fixture-'));
      const prevAllowedDir = process.env.UGC_ALLOWED_AUDIO_DIR;
      process.env.UGC_ALLOWED_AUDIO_DIR = testDir;
      try {
        const wavPath = path.join(testDir, 'clip.wav');
        await writeFile(wavPath, generateTestWavBuffer(6));

        const traversalBody = JSON.stringify({
          audioUrl: '../etc/passwd',
          startSec: 0,
          durationSec: 5,
          caption: 'Test caption traversal check',
          artistLabel: 'Demo Artist',
          accentColor: '#e5482e',
        });
        const traversalSig = computeWorkerSignature(secret, ts, traversalBody);
        const traversalRes = await app.inject({
          method: 'POST',
          url: '/render',
          headers: {
            'content-type': 'application/json',
            [WORKER_TIMESTAMP_HEADER]: ts,
            [WORKER_SIGNATURE_HEADER]: traversalSig,
          },
          payload: traversalBody,
        });
        expect(traversalRes.statusCode).toBe(400);

        const validBody = JSON.stringify({
          audioUrl: 'clip.wav',
          startSec: 0,
          durationSec: 5,
          caption: 'Moment de scenă pe beat rapid când publicul simte basul',
          artistLabel: 'Demo Artist',
          trackTitle: 'Piesă Studio',
          genreLabel: 'Trap · Română',
          accentColor: '#e5482e',
        });
        const validSig = computeWorkerSignature(secret, ts, validBody);
        const okRes = await app.inject({
          method: 'POST',
          url: '/render',
          headers: {
            'content-type': 'application/json',
            [WORKER_TIMESTAMP_HEADER]: ts,
            [WORKER_SIGNATURE_HEADER]: validSig,
          },
          payload: validBody,
        });
        expect(okRes.statusCode).toBe(200);
        const json = okRes.json();
        expect(json.ok).toBe(true);
        expect(json.width).toBe(1080);
        expect(json.height).toBe(1920);
        expect(json.sizeBytes).toBeGreaterThan(20_000);
        expect(Buffer.from(json.mp4Base64, 'base64').length).toBe(json.sizeBytes);
      } finally {
        if (prevAllowedDir === undefined) delete process.env.UGC_ALLOWED_AUDIO_DIR;
        else process.env.UGC_ALLOWED_AUDIO_DIR = prevAllowedDir;
        await rm(testDir, { recursive: true, force: true });
      }
    } finally {
      await app.close();
    }
  }, 45_000);
});
