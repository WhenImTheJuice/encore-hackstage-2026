import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  AUDIO_EDIT_NORM_FORMAT,
  AUDIO_EDIT_TEMP_PREFIX,
  AudioEditValidationError,
  buildAudioEditArgs,
  checkMp3LameAvailable,
  computeSafeCrossfadeS,
  renderAudioEdit,
  renderAudioEditFromBuffers,
} from './audio-edit.js';
import {
  buildServer,
  computeWorkerSignature,
  WORKER_SIGNATURE_HEADER,
  WORKER_TIMESTAMP_HEADER,
} from './index.js';
import { resolveFfprobeBin } from './render.js';

const execFileAsync = promisify(execFile);

function synthesizeWav(
  durationSec: number,
  options?: { sampleRate?: number; channels?: 1 | 2; freqHz?: number },
): Buffer {
  const sampleRate = options?.sampleRate ?? 44_100;
  const numChannels = options?.channels ?? 2;
  const freqHz = options?.freqHz ?? 220;
  const bitsPerSample = 16;
  const numSamples = Math.floor(durationSec * sampleRate);
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const dataSize = numSamples * blockAlign;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const t = i / sampleRate;
    const sample =
      Math.sin(2 * Math.PI * 65 * t) * 0.35 +
      Math.sin(2 * Math.PI * freqHz * t) * 0.35;
    const pcm = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
    buf.writeInt16LE(pcm, offset);
    if (numChannels === 2) {
      buf.writeInt16LE(pcm, offset + 2);
    }
    offset += blockAlign;
  }

  return buf;
}

interface ProbedAudioInfo {
  streams: Array<{
    codec_type?: string;
    codec_name?: string;
    sample_rate?: string;
    channels?: number;
  }>;
  format: {
    duration?: string;
    bit_rate?: string;
  };
}

async function probeMp3(filePath: string): Promise<ProbedAudioInfo> {
  const { stdout } = await execFileAsync(
    resolveFfprobeBin(),
    ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', filePath],
    { timeout: 15_000 },
  );
  return JSON.parse(stdout) as ProbedAudioInfo;
}

async function listAudioEditTempDirs(): Promise<string[]> {
  const entries = await readdir(os.tmpdir());
  return entries.filter((name) => name.startsWith(AUDIO_EDIT_TEMP_PREFIX));
}

describe('buildAudioEditArgs (pure CLI argument builder)', () => {
  it('builds interior cut args with 48kHz stereo normalization, acrossfade, and 320k CBR MP3 encoding', () => {
    const args = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      outputPath: '/tmp/out.mp3',
      op: 'cut',
      startS: 4,
      endS: 9,
      durationS: 20,
    });

    expect(args).toContain('-nostdin');
    expect(args).toContain('libmp3lame');
    expect(args).toContain('320k');
    expect(args).toContain('48000');
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).toContain(AUDIO_EDIT_NORM_FORMAT);
    expect(fc).toContain('asplit=2[s1][s2]');
    expect(fc).toContain('atrim=start=0.000:end=4.000');
    expect(fc).toContain('atrim=start=9.000');
    expect(fc).toContain('[h][t]acrossfade=d=0.120:c1=tri:c2=tri[out]');
  });

  it('builds head cut (startS <= 0.05) with atrim + 20ms fade-in and no acrossfade', () => {
    const args = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      outputPath: '/tmp/out.mp3',
      op: 'cut',
      startS: 0.02,
      endS: 3.5,
      durationS: 20,
    });
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).not.toContain('acrossfade');
    expect(fc).toContain('atrim=start=3.500,asetpts=PTS-STARTPTS,afade=t=in:st=0.000:d=0.020[out]');
  });

  it('builds tail cut (endS >= durationS - 0.05) with atrim + smooth fade-out and no acrossfade', () => {
    const args = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      outputPath: '/tmp/out.mp3',
      op: 'cut',
      startS: 14,
      endS: 19.98,
      durationS: 20,
    });
    const fc = args[args.indexOf('-filter_complex') + 1]!;
    expect(fc).not.toContain('acrossfade');
    expect(fc).toContain('atrim=start=0.000:end=14.000,asetpts=PTS-STARTPTS,afade=t=out:st=13.700:d=0.300[out]');
  });

  it('builds replace_range args across interior, head, and tail edges and clamps fade to short replacement clips', () => {
    const interior = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      replacementPath: '/tmp/rep.wav',
      outputPath: '/tmp/out.mp3',
      op: 'replace_range',
      startS: 4,
      endS: 8,
      durationS: 20,
      replacementDurationS: 0.16,
      fadeS: 0.3,
    });
    const interiorFc = interior[interior.indexOf('-filter_complex') + 1]!;
    // 0.16 * 0.45 = 0.072s (< half replacement duration so two crossfades never overlap)
    expect(interiorFc).toContain('[h][r]acrossfade=d=0.072:c1=tri:c2=tri[hr]');
    expect(interiorFc).toContain('[hr][t]acrossfade=d=0.072:c1=tri:c2=tri[out]');

    const headReplace = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      replacementPath: '/tmp/rep.wav',
      outputPath: '/tmp/out.mp3',
      op: 'replace_range',
      startS: 0,
      endS: 4,
      durationS: 20,
      replacementDurationS: 3,
    });
    const headFc = headReplace[headReplace.indexOf('-filter_complex') + 1]!;
    expect(headFc).not.toContain('[h]');
    expect(headFc).toContain('[r][t]acrossfade=d=0.120:c1=tri:c2=tri[out]');

    const tailReplace = buildAudioEditArgs({
      sourcePath: '/tmp/src.wav',
      replacementPath: '/tmp/rep.wav',
      outputPath: '/tmp/out.mp3',
      op: 'replace_range',
      startS: 15,
      endS: 20,
      durationS: 20,
      replacementDurationS: 3,
    });
    const tailFc = tailReplace[tailReplace.indexOf('-filter_complex') + 1]!;
    expect(tailFc).not.toContain('[t]');
    expect(tailFc).toContain('[h][r]acrossfade=d=0.120:c1=tri:c2=tri[out]');
  });

  it('builds replace_all args using replacementPath when provided or sourcePath directly', () => {
    const withRep = buildAudioEditArgs({
      sourcePath: '/tmp/old.wav',
      replacementPath: '/tmp/master.wav',
      outputPath: '/tmp/out.mp3',
      op: 'replace_all',
      durationS: 18,
    });
    expect(withRep[withRep.indexOf('-i') + 1]).toBe('/tmp/master.wav');
    expect(withRep[withRep.indexOf('-filter_complex') + 1]).toBe(
      `[0:a]${AUDIO_EDIT_NORM_FORMAT},asetpts=PTS-STARTPTS[out]`,
    );
  });

  it('rejects invalid ranges, whole-track cuts, and missing replacementPath', () => {
    expect(() =>
      buildAudioEditArgs({
        sourcePath: '/tmp/src.wav',
        outputPath: '/tmp/out.mp3',
        op: 'cut',
        startS: 0,
        endS: 20,
        durationS: 20,
      }),
    ).toThrow(AudioEditValidationError);

    expect(() =>
      buildAudioEditArgs({
        sourcePath: '/tmp/src.wav',
        outputPath: '/tmp/out.mp3',
        op: 'cut',
        startS: 8,
        endS: 4,
        durationS: 20,
      }),
    ).toThrow(AudioEditValidationError);

    expect(() =>
      buildAudioEditArgs({
        sourcePath: '/tmp/src.wav',
        outputPath: '/tmp/out.mp3',
        op: 'replace_range',
        startS: 2,
        endS: 5,
        durationS: 20,
      }),
    ).toThrow(AudioEditValidationError);

    expect(computeSafeCrossfadeS({ fadeS: 0.4, headLenS: 0.08, tailLenS: 5 })).toBeCloseTo(0.072, 3);
  });
});

describe('renderAudioEdit & renderAudioEditFromBuffers (real FFmpeg execution)', () => {
  it('detects libmp3lame availability', async () => {
    expect(await checkMp3LameAvailable()).toBe(true);
  });

  it('executes interior, head, and tail cuts into valid 48kHz stereo 320k MP3s with zero temp leaks', async () => {
    const fixtureDir = await mkdtemp(path.join(os.tmpdir(), 'encore-ae-fixture-'));
    const beforeTemps = new Set(await listAudioEditTempDirs());

    try {
      const srcPath = path.join(fixtureDir, 'src-12s.wav');
      await writeFile(srcPath, synthesizeWav(12, { sampleRate: 44_100, channels: 2, freqHz: 220 }));

      // 1. Interior cut: 12s - (7 - 3) - 0.12 crossfade = ~7.88s
      const interior = await renderAudioEdit({
        sourcePath: srcPath,
        op: 'cut',
        startS: 3,
        endS: 7,
        durationS: 12,
        fadeS: 0.12,
      });

      expect(interior.sizeBytes).toBe(interior.buffer.length);
      expect(interior.sizeBytes).toBeGreaterThan(100_000);
      expect(interior.sha256).toBe(createHash('sha256').update(interior.buffer).digest('hex'));
      expect(interior.durationS).toBeGreaterThanOrEqual(7.65);
      expect(interior.durationS).toBeLessThanOrEqual(8.1);

      const interiorMp3Path = path.join(fixtureDir, 'interior.mp3');
      await writeFile(interiorMp3Path, interior.buffer);
      const probed = await probeMp3(interiorMp3Path);
      const audioStream = probed.streams.find((s) => s.codec_type === 'audio');
      expect(audioStream?.codec_name).toBe('mp3');
      expect(audioStream?.sample_rate).toBe('48000');
      expect(audioStream?.channels).toBe(2);

      // 2. Head cut: 12s - 2.5s = ~9.5s
      const head = await renderAudioEdit({
        sourcePath: srcPath,
        op: 'cut',
        startS: 0,
        endS: 2.5,
        durationS: 12,
      });
      expect(head.durationS).toBeGreaterThanOrEqual(9.3);
      expect(head.durationS).toBeLessThanOrEqual(9.7);

      // 3. Tail cut: keep [0, 8.0] = ~8.0s
      const tail = await renderAudioEdit({
        sourcePath: srcPath,
        op: 'cut',
        startS: 8,
        endS: 12,
        durationS: 12,
      });
      expect(tail.durationS).toBeGreaterThanOrEqual(7.85);
      expect(tail.durationS).toBeLessThanOrEqual(8.2);

      const afterTemps = await listAudioEditTempDirs();
      expect(afterTemps.filter((d) => !beforeTemps.has(d))).toEqual([]);
    } finally {
      await rm(fixtureDir, { recursive: true, force: true });
    }
  }, 45_000);

  it('splices replace_range (normal + ultra-short replacement) and replace_all from buffers cleanly', async () => {
    const beforeTemps = new Set(await listAudioEditTempDirs());
    const sourceBuf = synthesizeWav(10, { sampleRate: 44_100, channels: 2, freqHz: 220 });
    const repBuf2s = synthesizeWav(2, { sampleRate: 22_050, channels: 1, freqHz: 440 });
    const repBufTiny = synthesizeWav(0.18, { sampleRate: 44_100, channels: 1, freqHz: 330 });
    const newMasterBuf = synthesizeWav(6.5, { sampleRate: 22_050, channels: 1, freqHz: 330 });

    // 1. Interior replace_range: 10 - (6 - 3) + 2 - 2*0.12 = ~8.76s
    const spliced = await renderAudioEditFromBuffers({
      sourceBuf,
      sourceExt: 'wav',
      replacementBuf: repBuf2s,
      replacementExt: '.wav',
      op: 'replace_range',
      startS: 3,
      endS: 6,
      durationS: 10,
      fadeS: 0.12,
    });
    expect(spliced.durationS).toBeGreaterThanOrEqual(8.55);
    expect(spliced.durationS).toBeLessThanOrEqual(9.0);
    expect(spliced.sizeBytes).toBeGreaterThan(100_000);

    // 2. Short replacement clip (0.18s) never fails acrossfade
    const shortSplice = await renderAudioEditFromBuffers({
      sourceBuf,
      sourceExt: 'wav',
      replacementBuf: repBufTiny,
      replacementExt: 'wav',
      op: 'replace_range',
      startS: 2,
      endS: 5,
      durationS: 10,
      fadeS: 0.3,
    });
    expect(shortSplice.durationS).toBeGreaterThanOrEqual(6.85);
    expect(shortSplice.durationS).toBeLessThanOrEqual(7.35);

    // 3. replace_all normalizes mono 22.05kHz WAV into 48kHz stereo MP3 (~6.5s)
    const replacedAll = await renderAudioEditFromBuffers({
      sourceBuf: newMasterBuf,
      sourceExt: 'wav',
      op: 'replace_all',
      durationS: 6.5,
    });
    expect(replacedAll.durationS).toBeGreaterThanOrEqual(6.35);
    expect(replacedAll.durationS).toBeLessThanOrEqual(6.7);

    const afterTemps = await listAudioEditTempDirs();
    expect(afterTemps.filter((d) => !beforeTemps.has(d))).toEqual([]);
  }, 45_000);
});

describe('Fastify /health encoders.mp3lame & POST /audio-edit', () => {
  it('reports encoders.mp3lame on /health and enforces HMAC on POST /audio-edit', async () => {
    const secret = 'test-hmac-secret-0123456789abcdef';
    const app = buildServer({ secret, logger: false });
    const fixtureDir = await mkdtemp(path.join(os.tmpdir(), 'encore-ae-http-'));
    const prevAllowedDir = process.env.UGC_ALLOWED_AUDIO_DIR;
    process.env.UGC_ALLOWED_AUDIO_DIR = fixtureDir;

    try {
      const healthRes = await app.inject({ method: 'GET', url: '/health' });
      expect(healthRes.statusCode).toBe(200);
      const healthJson = healthRes.json();
      expect(healthJson.ok).toBe(true);
      expect(healthJson.encoders).toEqual({ mp3lame: true });

      const unauthRes = await app.inject({
        method: 'POST',
        url: '/audio-edit',
        payload: { sourceUrl: 'src.wav', op: 'cut', startS: 1, endS: 3 },
      });
      expect(unauthRes.statusCode).toBe(401);

      await writeFile(path.join(fixtureDir, 'src.wav'), synthesizeWav(8));
      const rawBody = JSON.stringify({
        sourceUrl: 'src.wav',
        op: 'cut',
        startS: 2,
        endS: 5,
        fadeS: 0.12,
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const sig = computeWorkerSignature(secret, ts, rawBody);

      const okRes = await app.inject({
        method: 'POST',
        url: '/audio-edit',
        headers: {
          'content-type': 'application/json',
          [WORKER_TIMESTAMP_HEADER]: ts,
          [WORKER_SIGNATURE_HEADER]: sig,
        },
        payload: rawBody,
      });
      expect(okRes.statusCode).toBe(200);
      const body = okRes.json();
      expect(body.ok).toBe(true);
      expect(body.durationS).toBeGreaterThanOrEqual(4.65);
      expect(body.durationS).toBeLessThanOrEqual(5.1);
      expect(body.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(Buffer.from(body.mp3Base64, 'base64').length).toBe(body.sizeBytes);
    } finally {
      if (prevAllowedDir === undefined) delete process.env.UGC_ALLOWED_AUDIO_DIR;
      else process.env.UGC_ALLOWED_AUDIO_DIR = prevAllowedDir;
      await app.close();
      await rm(fixtureDir, { recursive: true, force: true });
    }
  }, 45_000);
});
