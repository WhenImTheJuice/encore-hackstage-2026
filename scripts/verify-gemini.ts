/**
 * Strict live Gemini 2.5 Flash audio verification CLI.
 *
 * Usage:
 *   npx tsx scripts/verify-gemini.ts [path/to/audio.wav]
 *
 * Guarantees:
 * - Loads `.env.local` then `.env` without overriding process.env.
 * - Requires GEMINI_API_KEY (exits 1 immediately if missing; NEVER falls back to mock).
 * - Invokes GeminiAudioAnalysisProvider directly and validates output with AnalysisOutputSchema.strict().
 * - Prints real token counts, latency, cost, classification, primary hook, and 3 studio mentorship notes.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AnalysisOutputSchema } from '@/shared/contracts';
import {
  DEFAULT_GEMINI_MODEL,
  GeminiAudioAnalysisProvider,
} from '@/server/analysis/gemini-provider';
import { verifyAudioBuffer } from '@/server/security/magic-bytes';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_AUDIO = 'seed/generated-audio/01-nocturna-rnb-ro.wav';

function loadEnvFiles(): void {
  if (typeof process.loadEnvFile !== 'function') return;
  for (const name of ['.env.local', '.env']) {
    const filePath = path.join(ROOT, name);
    if (existsSync(filePath)) {
      process.loadEnvFile(filePath);
    }
  }
}

function inferMime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.mp3') return 'audio/mpeg';
  if (ext === '.flac') return 'audio/flac';
  return 'audio/wav';
}

async function main(): Promise<void> {
  loadEnvFiles();

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error('[verify-gemini] ERROR: GEMINI_API_KEY is missing in environment / .env.local.');
    console.error('[verify-gemini] Refusing to fall back to mock. Set GEMINI_API_KEY and re-run.');
    process.exit(1);
  }

  const audioArg = process.argv[2] ?? DEFAULT_AUDIO;
  const audioPath = path.isAbsolute(audioArg) ? audioArg : path.resolve(ROOT, audioArg);
  if (!existsSync(audioPath)) {
    console.error(`[verify-gemini] ERROR: Audio file not found: ${audioPath}`);
    process.exit(1);
  }

  const audioBuffer = await readFile(audioPath);
  const mime = inferMime(audioPath);
  const sha256 = createHash('sha256').update(audioBuffer).digest('hex');

  const verified = await verifyAudioBuffer(audioBuffer, mime);
  if (!verified.valid || !verified.durationS) {
    console.error(`[verify-gemini] ERROR: Invalid audio file (${verified.reason ?? 'unknown'}).`);
    process.exit(1);
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const provider = new GeminiAudioAnalysisProvider({ apiKey, model });

  if (provider.name !== 'gemini') {
    console.error(`[verify-gemini] ERROR: Expected provider === 'gemini', got '${provider.name}'.`);
    process.exit(1);
  }

  console.log(`[verify-gemini] Calling live Gemini (${provider.model}) on ${path.relative(ROOT, audioPath)} (${verified.durationS}s)...`);

  const rawResult = await provider.analyze({
    audioBuffer,
    mime,
    sha256,
    durationS: verified.durationS,
  });

  const parsed = AnalysisOutputSchema.strict().parse(rawResult.rawJson);
  const primaryHook = parsed.candidate_hooks[0]!;

  console.log('\n=== GEMINI LIVE VERIFICATION PASS ===');
  console.log(`provider         : ${provider.name}`);
  console.log(`model            : ${provider.model}`);
  console.log(`file             : ${path.relative(ROOT, audioPath)} (${audioBuffer.length} bytes, ${verified.durationS}s)`);
  console.log(`sha256           : ${sha256}`);
  console.log(`genre            : ${parsed.genre} (secondary: ${parsed.secondary_genre ?? 'null'})`);
  console.log(`vocal / language : ${parsed.vocal} / ${parsed.language}`);
  console.log(`confidence       : ${parsed.confidence}`);
  console.log(`moods            : ${parsed.moods.join(', ')}`);
  console.log(`primary hook     : ${primaryHook.start_s}s .. ${primaryHook.end_s}s (${parsed.candidate_hooks.length} hooks total)`);
  console.log(`mentorship_notes : (${parsed.mentorship_notes.length})`);
  parsed.mentorship_notes.forEach((note, idx) => {
    console.log(`  ${idx + 1}. ${note}`);
  });
  console.log(`tokensIn / Out   : ${rawResult.tokensIn} / ${rawResult.tokensOut}`);
  console.log(`latencyMs        : ${rawResult.latencyMs} ms`);
  console.log(`estimatedCostUsd : $${rawResult.estimatedCostUsd.toFixed(6)}`);
}

main().catch((err: unknown) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[verify-gemini] FAILED: ${msg}`);
  process.exit(1);
});
