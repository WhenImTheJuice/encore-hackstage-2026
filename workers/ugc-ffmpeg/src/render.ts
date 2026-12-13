import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const UGC_WIDTH = 1080 as const;
export const UGC_HEIGHT = 1920 as const;
export const UGC_FPS = 30 as const;
export const FFMPEG_TIMEOUT_MS = 45_000;
export const AI_GENERATED_LABEL = 'Generat de AI';
export const TEMP_DIR_PREFIX = 'hackstage-ugc-';

const HOMEBREW_FFMPEG_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg';
const HOMEBREW_FFPROBE_FULL = '/opt/homebrew/opt/ffmpeg-full/bin/ffprobe';

const LINUX_BOLD_FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
] as const;

const LINUX_MEDIUM_FONT_CANDIDATES = [
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
] as const;

const MACOS_BOLD_FONT_CANDIDATES = [
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Helvetica.ttc',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/System/Library/Fonts/SFNS.ttf',
] as const;

const MACOS_MEDIUM_FONT_CANDIDATES = [
  '/System/Library/Fonts/Helvetica.ttc',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/System/Library/Fonts/SFNS.ttf',
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export interface KineticCaptionBlock {
  text: string;
  start: number;
  end: number;
}

export interface RenderUgcClipParams {
  audioPath: string;
  startSec: number;
  durationSec: number;
  caption: string;
  artistLabel: string;
  accentColor: string;
  trackTitle?: string;
  genreLabel?: string;
  showAiBadge?: boolean;
  ffmpegBin?: string;
  signal?: AbortSignal;
}

export interface RenderUgcClipResult {
  mp4Buffer: Buffer;
  renderMs: number;
  width: typeof UGC_WIDTH;
  height: typeof UGC_HEIGHT;
  sizeBytes: number;
}

export function resolveFfmpegBin(): string {
  const fromEnv = process.env.FFMPEG_BIN?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (existsSync(HOMEBREW_FFMPEG_FULL)) {
    return HOMEBREW_FFMPEG_FULL;
  }
  return 'ffmpeg';
}

export function resolveFfprobeBin(): string {
  const fromEnv = process.env.FFPROBE_BIN?.trim();
  if (fromEnv) {
    return fromEnv;
  }
  if (existsSync(HOMEBREW_FFPROBE_FULL)) {
    return HOMEBREW_FFPROBE_FULL;
  }
  return 'ffprobe';
}

function getWorkerPackageDirs(): string[] {
  const dirs: string[] = [];
  try {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    dirs.push(path.resolve(currentDir, '..'));
  } catch {
    // Fallback when bundled by Next.js
  }
  dirs.push(path.resolve(process.cwd(), 'workers', 'ugc-ffmpeg'));
  return [...new Set(dirs)];
}

function resolveBundledFont(weight: 'bold' | 'medium'): string | null {
  for (const pkgDir of getWorkerPackageDirs()) {
    const bundledFontsDir = path.join(pkgDir, 'fonts');
    if (!existsSync(bundledFontsDir)) {
      continue;
    }
    try {
      const files = readdirSync(bundledFontsDir).filter((name) => /\.(ttf|otf)$/i.test(name));
      if (files.length === 0) continue;

      const preferredName =
        weight === 'bold' ? 'SpaceGrotesk-Bold.ttf' : 'SpaceGrotesk-Medium.ttf';
      if (files.includes(preferredName)) {
        return path.join(bundledFontsDir, preferredName);
      }

      const pattern = weight === 'bold' ? /bold/i : /medium|regular/i;
      const sorted = [...files].sort((a, b) => {
        const aMatch = pattern.test(a) ? 0 : 1;
        const bMatch = pattern.test(b) ? 0 : 1;
        if (aMatch !== bMatch) return aMatch - bMatch;
        return a.localeCompare(b);
      });
      const first = sorted[0];
      if (first) return path.join(bundledFontsDir, first);
    } catch {
      // Try next candidate package dir
    }
  }
  return null;
}

export function resolveFontPath(): string | null {
  const fromEnv = process.env.UGC_FONT_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  const bundled = resolveBundledFont('bold');
  if (bundled) {
    return bundled;
  }

  for (const candidate of LINUX_BOLD_FONT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  for (const candidate of MACOS_BOLD_FONT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveMediumFontPath(): string | null {
  const fromEnv = process.env.UGC_MEDIUM_FONT_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  const bundled = resolveBundledFont('medium');
  if (bundled) {
    return bundled;
  }

  for (const candidate of LINUX_MEDIUM_FONT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  for (const candidate of MACOS_MEDIUM_FONT_CANDIDATES) {
    if (existsSync(candidate)) return candidate;
  }
  return resolveFontPath();
}

export function resolveBrollPath(): string | null {
  const fromEnv = process.env.UGC_BROLL_PATH?.trim();
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }

  for (const pkgDir of getWorkerPackageDirs()) {
    const assetsDir = path.join(pkgDir, 'assets');
    if (!existsSync(assetsDir)) {
      continue;
    }
    try {
      const mp4s = readdirSync(assetsDir)
        .filter((name) => /\.mp4$/i.test(name))
        .sort((a, b) => {
          if (a.toLowerCase() === 'broll.mp4') return -1;
          if (b.toLowerCase() === 'broll.mp4') return 1;
          return a.localeCompare(b);
        });
      const first = mp4s[0];
      if (first) return path.join(assetsDir, first);
    } catch {
      // Try next candidate package dir
    }
  }
  return null;
}

export function sanitizeLabel(input: string, maxChars = 120): string {
  return input
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string {
  const words = text.split(' ').filter(Boolean);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (word.length > maxCharsPerLine) {
      if (current) {
        lines.push(current);
        current = '';
      }
      for (let i = 0; i < word.length; i += maxCharsPerLine) {
        const chunk = word.slice(i, i + maxCharsPerLine);
        if (chunk.length === maxCharsPerLine && i + maxCharsPerLine < word.length) {
          lines.push(chunk);
        } else {
          current = chunk;
        }
      }
      continue;
    }

    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }

  if (current) {
    lines.push(current);
  }

  return lines.slice(0, maxLines).join('\n');
}

export function sanitizeAndWrapCaption(
  caption: string,
  maxCharsPerLine = 26,
  maxTotalChars = 120,
): string {
  const clean = sanitizeLabel(caption, maxTotalChars);
  if (!clean) {
    return '';
  }
  return wrapLines(clean, maxCharsPerLine, 5);
}

/**
 * Splits a sanitized caption (max 120 chars, Romanian diacritics preserved) into
 * 1-3 punchy sequential kinetic caption blocks distributed smoothly across
 * [0.30s .. durationSec - 0.30s].
 */
export function splitKineticCaptionBlocks(
  caption: string,
  durationSec: number,
): KineticCaptionBlock[] {
  const clean = sanitizeLabel(caption, 120);
  if (!clean) {
    return [];
  }

  const safeDur = Math.max(2, Number.isFinite(durationSec) ? durationSec : 15);
  const margin = 0.3;
  const winStart = margin;
  const winEnd = Math.max(winStart + 0.5, safeDur - margin);
  const totalWindow = winEnd - winStart;

  const words = clean.split(' ').filter(Boolean);

  let targetBlocks: number;
  if (clean.length <= 28 && words.length <= 4) {
    targetBlocks = 1;
  } else if (words.length >= 10 || clean.length >= 64) {
    targetBlocks = 3;
  } else if (words.length >= 4) {
    targetBlocks = 2;
  } else {
    targetBlocks = 1;
  }

  const rawChunks: string[] = [];
  if (targetBlocks === 1) {
    rawChunks.push(clean);
  } else {
    const totalChars = clean.length;
    const targetCharsPerBlock = totalChars / targetBlocks;
    let cursor = 0;

    for (let b = 0; b < targetBlocks; b++) {
      const remainingBlocks = targetBlocks - b;
      const remainingWords = words.length - cursor;
      if (remainingWords <= 0) break;

      if (remainingBlocks === 1) {
        rawChunks.push(words.slice(cursor).join(' '));
        cursor = words.length;
        break;
      }

      const maxTake = remainingWords - (remainingBlocks - 1);
      let chunk = words[cursor] ?? '';
      let taken = 1;

      while (taken < maxTake) {
        const nextWord = words[cursor + taken] ?? '';
        const candidate = `${chunk} ${nextWord}`;
        const curDiff = Math.abs(chunk.length - targetCharsPerBlock);
        const nextDiff = Math.abs(candidate.length - targetCharsPerBlock);
        if (nextDiff <= curDiff || chunk.length < targetCharsPerBlock * 0.65) {
          chunk = candidate;
          taken += 1;
        } else {
          break;
        }
      }

      rawChunks.push(chunk);
      cursor += taken;
    }
  }

  const wrappedChunks = rawChunks.map((chunk) => wrapLines(chunk, 18, 3));
  const weights = wrappedChunks.map((chunk) => Math.max(8, chunk.replace(/\s+/g, '').length));
  const weightSum = weights.reduce((acc, w) => acc + w, 0);

  const blocks: KineticCaptionBlock[] = [];
  let t = winStart;
  for (let i = 0; i < wrappedChunks.length; i++) {
    const isLast = i === wrappedChunks.length - 1;
    const share = (weights[i]! / weightSum) * totalWindow;
    const blockEnd = isLast ? winEnd : Number((t + share).toFixed(2));
    blocks.push({
      text: wrappedChunks[i]!,
      start: Number(t.toFixed(2)),
      end: Math.max(Number((t + 0.25).toFixed(2)), blockEnd),
    });
    t = blockEnd;
  }

  return blocks;
}

function escapeLavfiPath(filePath: string): string {
  const escaped = filePath
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/:/g, '\\:');
  return `'${escaped}'`;
}

function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function runExecFile(
  bin: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('FFmpeg execution aborted before start'));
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
          const wrapped = new Error(`FFmpeg execution failed: ${detail}`) as Error & {
            code?: string | number | null;
            killed?: boolean;
          };
          wrapped.code = error.code;
          wrapped.killed = error.killed;
          reject(wrapped);
          return;
        }
        resolve({ stdout, stderr });
      },
    );
  });
}

export async function renderUgcClip(
  params: RenderUgcClipParams,
): Promise<RenderUgcClipResult> {
  if (!params.audioPath || typeof params.audioPath !== 'string') {
    throw new Error('audioPath must be a non-empty string');
  }
  if (!Number.isFinite(params.startSec) || params.startSec < 0) {
    throw new Error('startSec must be a non-negative finite number');
  }
  if (
    !Number.isFinite(params.durationSec) ||
    params.durationSec < 5 ||
    params.durationSec > 20
  ) {
    throw new Error('durationSec must be between 5 and 20 seconds');
  }
  if (!HEX_COLOR_RE.test(params.accentColor)) {
    throw new Error('accentColor must match #RRGGBB');
  }

  const audioStat = await stat(params.audioPath);
  if (!audioStat.isFile() || audioStat.size === 0) {
    throw new Error('audioPath does not point to a non-empty file');
  }

  const captionBlocks = splitKineticCaptionBlocks(params.caption, params.durationSec);
  if (captionBlocks.length === 0) {
    throw new Error('caption is empty after sanitization');
  }

  const cleanArtist = sanitizeLabel(params.artistLabel, 44);
  if (!cleanArtist) {
    throw new Error('artistLabel is empty after sanitization');
  }
  const cleanTitle = params.trackTitle ? sanitizeLabel(params.trackTitle, 44) : '';
  const editorialHeadline = cleanTitle
    ? sanitizeLabel(`${cleanArtist} · ${cleanTitle}`, 44)
    : cleanArtist;
  const editorialSubline = sanitizeLabel(
    params.genreLabel || 'ENCORE',
    54,
  );
  const showAiBadge = params.showAiBadge ?? true;

  const accentHex = `0x${params.accentColor.slice(1).toLowerCase()}`;
  const { r: ar, g: ag, b: ab } = parseHexRgb(params.accentColor);
  const relLuminance = (0.2126 * ar + 0.7152 * ag + 0.0722 * ab) / 255;
  const isHighLuminanceAccent = relLuminance > 0.82;
  // Prevent near-white accents (#ffffff) from washing out the dark backdrop or merging waves_body into waves_peak.
  const glowR = isHighLuminanceAccent ? Math.round(ar * 0.34) : ar;
  const glowG = isHighLuminanceAccent ? Math.round(ag * 0.36) : ag;
  const glowB = isHighLuminanceAccent ? Math.round(ab * 0.44) : ab;
  const waveBodyHex = isHighLuminanceAccent ? '0x8e95a8' : accentHex;
  const wavePeakHex = isHighLuminanceAccent ? '0xffffff' : '0xf3f2ee';
  const freqHex = isHighLuminanceAccent ? '0xd8dce8' : accentHex;

  const ffmpegBin = params.ffmpegBin?.trim() || resolveFfmpegBin();
  const boldFontPath = resolveFontPath();
  const mediumFontPath = resolveMediumFontPath();
  const boldFontArg = boldFontPath ? `fontfile=${escapeLavfiPath(boldFontPath)}:` : '';
  const mediumFontArg = mediumFontPath ? `fontfile=${escapeLavfiPath(mediumFontPath)}:` : '';
  const brollPath = resolveBrollPath();

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
  const startedAt = Date.now();

  try {
    const artistFile = path.join(tmpDir, 'artist.txt');
    const sublineFile = path.join(tmpDir, 'subline.txt');
    const aiLabelFile = path.join(tmpDir, 'ai-label.txt');
    const outputFile = path.join(tmpDir, 'output.mp4');

    const captionFiles = captionBlocks.map((_, idx) => path.join(tmpDir, `caption-${idx}.txt`));

    const fileWrites: Array<Promise<void>> = [
      writeFile(artistFile, editorialHeadline, 'utf8'),
      writeFile(sublineFile, editorialSubline, 'utf8'),
      ...captionBlocks.map((block, idx) => writeFile(captionFiles[idx]!, block.text, 'utf8')),
    ];
    if (showAiBadge) {
      fileWrites.push(writeFile(aiLabelFile, AI_GENERATED_LABEL, 'utf8'));
    }
    await Promise.all(fileWrites);

    const durStr = params.durationSec.toFixed(3);
    const startStr = params.startSec.toFixed(3);
    const totalFrames = Math.max(1, Math.ceil(params.durationSec * UGC_FPS));

    // 1. Dynamic studio backdrop (optional local vertical B-roll or fast 1-frame low-res radial glow).
    const backdropGraph = brollPath
      ? [
          `[1:v]scale=${UGC_WIDTH}:${UGC_HEIGHT}:force_original_aspect_ratio=increase,` +
            `crop=${UGC_WIDTH}:${UGC_HEIGHT},fps=${UGC_FPS},trim=duration=${durStr},setpts=PTS-STARTPTS,` +
            `drawbox=x=0:y=0:w=${UGC_WIDTH}:h=${UGC_HEIGHT}:color=0x09090b@0.55:t=fill,` +
            `vignette=PI/3.4[bg_styled]`,
        ]
      : [
          // Single 108x192 frame radial studio lighting computed once (<20ms), scaled smoothly to 1080x1920,
          // looped for the exact finite frame count at 30fps (never loop=-1), then finished with vignette + grain.
          `color=c=0x0a0b0e:s=108x192:r=${UGC_FPS}:d=0.04,format=rgb24,` +
            `geq=` +
            `r='clip(10+${glowR}*(0.34*exp(-(pow((X-0.50*W)/(0.65*W),2)+pow((Y-0.50*H)/(0.34*H),2)))+0.16*exp(-(pow((X-0.16*W)/(0.55*W),2)+pow((Y-0.16*H)/(0.26*H),2)))+0.08*exp(-(pow((X-0.84*W)/(0.55*W),2)+pow((Y-0.82*H)/(0.26*H),2)))),0,255)':` +
            `g='clip(11+${glowG}*(0.34*exp(-(pow((X-0.50*W)/(0.65*W),2)+pow((Y-0.50*H)/(0.34*H),2)))+0.16*exp(-(pow((X-0.16*W)/(0.55*W),2)+pow((Y-0.16*H)/(0.26*H),2)))+0.08*exp(-(pow((X-0.84*W)/(0.55*W),2)+pow((Y-0.82*H)/(0.26*H),2)))),0,255)':` +
            `b='clip(15+${glowB}*(0.34*exp(-(pow((X-0.50*W)/(0.65*W),2)+pow((Y-0.50*H)/(0.34*H),2)))+0.16*exp(-(pow((X-0.16*W)/(0.55*W),2)+pow((Y-0.16*H)/(0.26*H),2)))+0.08*exp(-(pow((X-0.84*W)/(0.55*W),2)+pow((Y-0.82*H)/(0.26*H),2)))),0,255)',` +
            `scale=${UGC_WIDTH}:${UGC_HEIGHT}:flags=bicubic,` +
            `loop=loop=${totalFrames}:size=1:start=0,setpts=N/${UGC_FPS}/TB,` +
            `vignette=PI/3.2,noise=alls=4:allf=t+u[bg_styled]`,
        ];

    // 2. Kinetic sequential caption drawtext layers (all via UTF-8 textfile + expansion=none).
    const captionDrawFilters = captionBlocks.map((block, idx) => {
      const longestLine = Math.max(...block.text.split('\n').map((l) => l.length));
      const fontSize = longestLine > 16 ? 56 : 62;
      const enableExpr = `between(t,${block.start.toFixed(2)},${block.end.toFixed(2)})`;
      return (
        `drawtext=${boldFontArg}textfile=${escapeLavfiPath(captionFiles[idx]!)}:expansion=none:` +
        `x='max(80,min(920-text_w,(w-text_w)/2))':y=450:` +
        `fontsize=${fontSize}:fontcolor=0xf3f2ee:line_spacing=14:text_align=C:` +
        `box=1:boxcolor=0x09090b@0.68:boxborderw=26:` +
        `shadowcolor=0x000000@0.75:shadowx=0:shadowy=4:` +
        `enable='${enableExpr}'`
      );
    });

    const uiBoxes = [
      ...(showAiBadge ? [`drawbox=x=80:y=248:w=6:h=48:color=${accentHex}:t=fill`] : []),
      `drawbox=x=80:y=1335:w=64:h=4:color=${accentHex}:t=fill`,
      `drawbox=x=80:y=1490:w=840:h=6:color=0xf3f2ee@0.18:t=fill`,
    ].join(',');

    const textLayers = [
      ...(showAiBadge
        ? [
            // EU AI Act mandatory badge (top-left safe zone x >= 80, y >= 240)
            `drawtext=${mediumFontArg}textfile=${escapeLavfiPath(aiLabelFile)}:expansion=none:` +
              `x=102:y=259:fontsize=26:fontcolor=0xf3f2ee:` +
              `box=1:boxcolor=0x111216@0.82:boxborderw=14`,
          ]
        : []),
      ...captionDrawFilters,
      // Editorial artist / title + subline anchored above progress bar
      `drawtext=${boldFontArg}textfile=${escapeLavfiPath(artistFile)}:expansion=none:` +
        `x=80:y=1355:fontsize=36:fontcolor=0xf3f2ee:` +
        `shadowcolor=0x000000@0.75:shadowx=0:shadowy=2`,
      `drawtext=${mediumFontArg}textfile=${escapeLavfiPath(sublineFile)}:expansion=none:` +
        `x=80:y=1408:fontsize=26:fontcolor=0xa1a4ad:` +
        `shadowcolor=0x000000@0.65:shadowx=0:shadowy=2`,
    ].join(',');

    // Safe margins for vertical 9:16 video (1080x1920):
    // top >= 240px, bottom >= 380px (y <= 1540), left >= 80px, right >= 160px (x <= 920).
    const filterComplex = [
      ...backdropGraph,
      // Normalize audio PTS to 0 (critical when -ss > 0), then split into stereo output + mono visualizers
      `[0:a]asetpts=PTS-STARTPTS,aformat=sample_fmts=fltp:sample_rates=44100:channel_layouts=stereo,asplit=2[a_out][a_vis_st]`,
      `[a_vis_st]pan=mono|c0=0.5*c0+0.5*c1,asplit=3[a_wave_body][a_wave_peak][a_freq]`,
      `[a_wave_body]showwaves=s=920x340:mode=cline:draw=full:rate=${UGC_FPS}:colors=${waveBodyHex}:scale=sqrt,setpts=PTS-STARTPTS,format=rgba,colorkey=0x000000:0.06:0.14,colorchannelmixer=aa=0.88[waves_body]`,
      `[a_wave_peak]showwaves=s=920x240:mode=p2p:draw=full:rate=${UGC_FPS}:colors=${wavePeakHex}:scale=sqrt,setpts=PTS-STARTPTS,format=rgba,colorkey=0x000000:0.06:0.14,colorchannelmixer=aa=0.90[waves_peak]`,
      `[a_freq]showfreqs=s=920x110:mode=bar:ascale=cbrt:fscale=log:colors=${freqHex}:win_size=2048,setpts=PTS-STARTPTS,format=rgba,colorkey=0x000000:0.08:0.15,colorchannelmixer=aa=0.72[freqs]`,
      // Animated 840x6 clip progress fill (clipped inside its 840x6 rail from 0% to 100%)
      `color=c=0x000000@0.0:s=840x6:r=${UGC_FPS}:d=${durStr},format=rgba[prog_rail]`,
      `color=c=${accentHex}:s=840x6:r=${UGC_FPS}:d=${durStr},format=rgba[prog_bar]`,
      `[prog_rail][prog_bar]overlay=x='-840+840*min(t/${durStr},1)':y=0:eof_action=pass[prog_anim]`,
      // Composite frameless visualizers + animated progress bar onto finite studio backdrop (eof_action=pass avoids asplit deadlocks when -ss > 0)
      `[bg_styled][waves_body]overlay=x='(W-w)/2':y=810:eof_action=pass[v_wb]`,
      `[v_wb][waves_peak]overlay=x='(W-w)/2':y=860:eof_action=pass[v_w]`,
      `[v_w][freqs]overlay=x='(W-w)/2':y=1180:eof_action=pass[v_wf]`,
      `[v_wf]${uiBoxes}[v_ui]`,
      `[v_ui][prog_anim]overlay=x=80:y=1490:eof_action=pass[v_prog]`,
      `[v_prog]${textLayers}[v_out]`,
    ].join(';');

    const inputArgs = [
      '-hide_banner',
      '-loglevel',
      'error',
      '-nostdin',
      '-ss',
      startStr,
      '-t',
      durStr,
      '-i',
      params.audioPath,
    ];

    if (brollPath) {
      inputArgs.push('-stream_loop', '-1', '-t', durStr, '-an', '-i', brollPath);
    }

    const args = [
      ...inputArgs,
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
      String(UGC_FPS),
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
    ];

    await runExecFile(ffmpegBin, args, FFMPEG_TIMEOUT_MS, params.signal);

    const mp4Buffer = await readFile(outputFile);
    if (mp4Buffer.length === 0) {
      throw new Error('FFmpeg produced an empty MP4 output');
    }

    const renderMs = Math.max(1, Date.now() - startedAt);
    return {
      mp4Buffer,
      renderMs,
      width: UGC_WIDTH,
      height: UGC_HEIGHT,
      sizeBytes: mp4Buffer.length,
    };
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}
