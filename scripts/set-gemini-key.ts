/**
 * npm run key: paste the Gemini API key once (hidden). The script asks Google which models this key
 * may use, picks the best Flash model that actually answers (new accounts can't use older ones), saves
 * GEMINI_API_KEY + GEMINI_MODEL + AI_PROVIDER=gemini to .env.local, then runs one real audio analysis on a
 * demo song. If that analysis fails, the app stays on the offline demo analysis, so the demo never breaks.
 * `npm run key -- --off` goes back to the offline analysis. Restart the server afterwards (npm run demo).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = path.join(ROOT, '.env.local');

function setVars(vars: Record<string, string>) {
  let text = existsSync(ENV) ? readFileSync(ENV, 'utf8') : '';
  for (const [k, v] of Object.entries(vars)) {
    const line = `${k}=${v}`;
    const re = new RegExp(`^${k}=.*$`, 'm');
    text = re.test(text) ? text.replace(re, line) : `${text.replace(/\n?$/, '\n')}${line}\n`;
  }
  writeFileSync(ENV, text, { mode: 0o600 });
}

function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    if (!stdin.isTTY) {
      // Piped input (e.g. `pbpaste | npm run key`): read it all.
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (c) => (buf += c));
      stdin.on('end', () => resolve(buf.trim()));
      return;
    }
    let buf = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(buf.trim());
        }
        if (c === '\u0003') {
          process.stdout.write('\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') {
          if (buf.length) {
            buf = buf.slice(0, -1);
            process.stdout.write('\b \b');
          }
          continue;
        }
        buf += c;
        process.stdout.write('•');
      }
    };
    stdin.on('data', onData);
  });
}

/** Stable before preview; Flash-Lite first (2x faster on audio, measured), then Flash, then Pro; newest first. */
function score(name: string): number | null {
  if (/(tts|image|live|embedding|audio|native|robotics|computer|thinking|exp|learnlm|gemma|aqa|vision)/i.test(name)) return null;
  const m = name.match(/^gemini-(\d+(?:\.\d+)?)-(flash|pro)(-lite)?(?:-(.+))?$/);
  if (!m) return null;
  const version = Number(m[1]);
  const tier = m[2] === 'flash' ? (m[3] ? 2 : 1) : 0;
  const stable = m[4] && m[4] !== 'latest' ? 0 : 1;
  return stable * 1000 + tier * 100 + version;
}

async function candidates(ai: GoogleGenAI): Promise<string[]> {
  const names: string[] = [];
  try {
    const pager = await ai.models.list({ config: { pageSize: 200 } });
    for await (const m of pager) {
      const name = (m.name ?? '').replace(/^models\//, '');
      if (m.supportedActions && !m.supportedActions.includes('generateContent')) continue;
      if (score(name) !== null) names.push(name);
    }
  } catch {
    /* listing is optional: fall back to well-known names */
  }
  const fallback = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3-flash'];
  const all = [...new Set([...names, ...fallback])];
  return all.sort((a, b) => (score(b) ?? 0) - (score(a) ?? 0));
}

type Attempt = { ok: true } | { ok: false; fatal: boolean; message: string; suggested?: string };

async function tryModel(ai: GoogleGenAI, model: string): Promise<Attempt> {
  try {
    const r = await ai.models.generateContent({ model, contents: 'Reply with the single word OK.' });
    return r.text ? { ok: true } : { ok: false, fatal: false, message: 'răspuns gol' };
  } catch (err) {
    const message = (err as Error).message ?? String(err);
    // A wrong or blocked key won't get better with another model; quota / "not for new users" might.
    const fatal = /API_KEY_INVALID|API key not valid|API_KEY_SERVICE_BLOCKED|API key expired|PERMISSION_DENIED/i.test(message);
    const suggested = message.match(/use models\/([\w.-]+)/i)?.[1];
    return { ok: false, fatal, message, suggested };
  }
}

const short = (s: string) => {
  const m = s.match(/"message":\s*"([^"]+)"/);
  return (m?.[1] ?? s).slice(0, 220);
};

async function main() {
  if (process.argv.includes('--off')) {
    setVars({ AI_PROVIDER: 'mock' });
    console.log('Analiza demo (fără cheie) e pornită din nou. Repornește serverul: npm run demo');
    return;
  }
  const key = await readHidden('Lipește cheia Gemini (nu se afișează) și apasă Enter: ');
  if (key.length < 20 || /\s/.test(key)) {
    console.error('Asta nu pare o cheie Gemini. Nimic nu s-a schimbat.');
    process.exit(1);
  }

  const ai = new GoogleGenAI({ apiKey: key });
  process.stdout.write('Caut modelele disponibile pentru cheia ta… ');
  const queue = await candidates(ai);
  console.log(queue.slice(0, 6).join(', '));

  let chosen: string | null = null;
  let lastError = '';
  const tried = new Set<string>();
  while (queue.length && tried.size < 8) {
    const model = queue.shift()!;
    if (tried.has(model)) continue;
    tried.add(model);
    process.stdout.write(`Testez ${model}… `);
    const r = await tryModel(ai, model);
    if (r.ok) {
      console.log('merge.');
      chosen = model;
      break;
    }
    console.log('nu.');
    lastError = r.message;
    if (r.fatal) {
      console.error(`Google refuză cheia: ${short(r.message)}\nNimic nu s-a schimbat.`);
      process.exit(1);
    }
    if (r.suggested && !tried.has(r.suggested)) queue.unshift(r.suggested);
  }
  if (!chosen) {
    console.error(`Niciun model nu a răspuns cu cheia asta. Ultima eroare: ${short(lastError)}\nNimic nu s-a schimbat.`);
    process.exit(1);
  }

  // A live audio analysis takes 30-60 s on busy days; the app runs it in the background.
  setVars({ GEMINI_API_KEY: key, GEMINI_MODEL: chosen, AI_PROVIDER: 'gemini', AI_TIMEOUT_MS: '90000' });
  console.log(`Salvată în .env.local (model: ${chosen}).`);

  console.log('\nVerific o analiză audio reală pe o piesă demo (≈30–60 s)…');
  const check = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/tsx/dist/cli.mjs'), path.join(ROOT, 'scripts/verify-gemini.ts')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, GEMINI_API_KEY: key, GEMINI_MODEL: chosen, AI_PROVIDER: 'gemini', AI_TIMEOUT_MS: '90000' },
  });
  if (check.status === 0) {
    console.log('\nGata: piesele încărcate de acum sunt analizate de Gemini (gen, stare, note de studio, sugestii de taguri).');
  } else {
    setVars({ AI_PROVIDER: 'mock' });
    console.log(`\nCheia e salvată, dar analiza audio cu ${chosen} nu a mers (vezi mai sus).`);
    console.log('Ca demo-ul să nu se strice, aplicația rămâne pe analiza demo. Rulează din nou `npm run key` mai târziu.');
  }
  console.log('Repornește serverul ca să se aplice: npm run demo');
}

void main();
