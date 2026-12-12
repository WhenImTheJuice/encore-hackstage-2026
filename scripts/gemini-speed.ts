/**
 * npx tsx scripts/gemini-speed.ts [model:thinking ...]
 * Times the app's REAL analysis (same prompt + schema) on one 20 s demo song for several model / thinking
 * combinations, and says which ones return a valid analysis under the app's time limit.
 * Uses the key saved in .env.local; never prints it.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { GeminiAudioAnalysisProvider, type GeminiThinking } from '../server/analysis/gemini-provider';
import { AnalysisOutputSchema } from '../shared/contracts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (typeof process.loadEnvFile === 'function') process.loadEnvFile(path.join(ROOT, '.env.local'));

async function main() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('GEMINI_API_KEY missing in .env.local');
  const ai = new GoogleGenAI({ apiKey });
  const names: string[] = [];
  for await (const m of await ai.models.list({ config: { pageSize: 200 } })) {
    const n = (m.name ?? '').replace(/^models\//, '');
    if (/^gemini-[\d.]+-flash(-lite)?$/.test(n)) names.push(n);
  }
  console.log('flash models:', names.join(', '));

  const combos = process.argv.slice(2).length
    ? process.argv.slice(2).map((c) => c.split(':') as [string, GeminiThinking])
    : ([] as [string, GeminiThinking][]);
  const audioPath = path.join(ROOT, 'seed/generated-audio/01-nocturna-rnb-ro.wav');
  const audioBuffer = await readFile(audioPath);
  const sha256 = createHash('sha256').update(audioBuffer).digest('hex');

  for (const [model, thinking] of combos) {
    const provider = new GeminiAudioAnalysisProvider({ apiKey, model, thinking: thinking ?? '', timeoutMs: 90_000 });
    const t0 = Date.now();
    try {
      const r = await provider.analyze({ audioBuffer, mime: 'audio/wav', sha256, durationS: 20 });
      const ok = AnalysisOutputSchema.strict().safeParse(r.rawJson);
      const g = ok.success ? `${ok.data.genre} / ${ok.data.moods.join(',')}` : `INVALID: ${ok.error.issues[0]?.path.join('.')} ${ok.error.issues[0]?.message}`;
      console.log(`${model.padEnd(24)} thinking=${(thinking || 'default').padEnd(8)} ${String(Date.now() - t0).padStart(6)} ms  out=${r.tokensOut}  ${g}`);
    } catch (e) {
      console.log(`${model.padEnd(24)} thinking=${(thinking || 'default').padEnd(8)} ${String(Date.now() - t0).padStart(6)} ms  ERROR ${(e as Error).message.slice(0, 160)}`);
    }
  }
}
void main();
