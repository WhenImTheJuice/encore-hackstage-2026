/**
 * HACKSTAGE 2026 — Deterministic Copyright-Free Seed Audio Generator (Agent 10).
 *
 * Synthesizes 16 distinct 20-second stereo WAV tracks (44,100 Hz, 16-bit PCM)
 * using a seeded PRNG and zero external audio dependencies.
 *
 * Acoustic design targets:
 * - Strong, phase-coherent mono low-end in 40-180 Hz (kicks, gliding sub-bass,
 *   plucked/Reese/acid/dub basslines with sidechain ducking) so Web Audio API
 *   BassVisualizerCanvas (20-250 Hz) pulses rhythmically with high crest contrast.
 * - Distinct harmonic progressions, scales, ADSR envelopes and stereo delay leads
 *   with an intense hook drop inside the 3s-18s window.
 * - DC-blocked, smooth fade-in/out, peak-normalized without clipping to -1.0 dBFS.
 * - 100% fictional/generic titles and slugs; zero real artist or brand names.
 */

import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { Genre, Mood } from '../shared/taxonomy';

/* -------------------------------------------------------------------------- */
/* Public manifest & types                                                    */
/* -------------------------------------------------------------------------- */

export interface SeedAudioFile {
  slug: string;
  fileName: string;
  genre: Genre;
  moodHint: Mood;
  durationSec: 20;
  hookStartS: number;
  hookEndS: number;
}

export interface GeneratedSeedAudioFile extends SeedAudioFile {
  filePath: string;
  sizeBytes: number;
  sha256: string;
  sampleRate: 44100;
  channels: 2;
  bitDepth: 16;
  durationMs: 20000;
  peakDbfs: number;
}

export const SAMPLE_RATE = 44_100 as const;
export const NUM_CHANNELS = 2 as const;
export const BIT_DEPTH = 16 as const;
export const DURATION_SEC = 20 as const;
export const TOTAL_FRAMES = SAMPLE_RATE * DURATION_SEC; // 882,000 exact frames
export const TARGET_PEAK_DBFS = -1.0;
const TARGET_PEAK_LINEAR = Math.pow(10, TARGET_PEAK_DBFS / 20); // ~0.891250938

export const DEFAULT_SEED_AUDIO_DIR = fileURLToPath(new URL('./generated-audio', import.meta.url));

/* -------------------------------------------------------------------------- */
/* Internal synthesis profile definitions                                     */
/* -------------------------------------------------------------------------- */

interface AdsrParams {
  attackS: number;
  decayS: number;
  sustain: number;
  releaseS: number;
}

interface BassNoteEvent {
  /** Step index within a 32-step (2-bar) loop. */
  step: number;
  /** Gate length in 16th-note steps. */
  durSteps: number;
  /** Semitone offset relative to profile.rootMidi. */
  semitone: number;
  /** Optional starting semitone offset for pitch glide / portamento. */
  glideFromSemitone?: number;
  /** Optional glide duration fraction (0..1 of note gate). */
  glideFraction?: number;
  /** Velocity accent (0.5..1.25). */
  accent?: number;
}

type BassStyle =
  | 'sub_glide'
  | 'reese'
  | 'pluck_bass'
  | 'acid_sub'
  | 'dub_sub'
  | 'overdrive_rock'
  | 'house_bounce';

type ChordTimbre =
  | 'electric_piano'
  | 'warm_pad'
  | 'poly_saw'
  | 'organ_stab'
  | 'power_chord'
  | 'dark_strings';

type LeadTimbre = 'fm_bell' | 'pluck' | 'reed_modal' | 'airy_flute' | 'saw_lead' | 'resonant_arp';

interface TrackProfile extends SeedAudioFile {
  bpm: number;
  /** Off-beat 16th-note swing delay fraction (0..0.22). */
  swing: number;
  /** Root bass MIDI note (28 = E1 41.2 Hz .. 36 = C2 65.4 Hz). */
  rootMidi: number;
  kick: {
    /** 16-step pattern of hit velocities (0 = off, 0.1..1 = hit). */
    pattern: readonly number[];
    startHz: number;
    endHz: number;
    pitchDecayS: number;
    ampDecayS: number;
    drive: number;
    level: number;
  };
  snare: {
    pattern: readonly number[];
    toneHz: number;
    decayS: number;
    layeredClap: boolean;
    level: number;
  };
  hat: {
    pattern: readonly number[];
    openSteps: readonly number[];
    ratchetSteps: readonly number[];
    decayClosedS: number;
    decayOpenS: number;
    level: number;
  };
  bass: {
    style: BassStyle;
    notes: readonly BassNoteEvent[];
    cutoffHz: number;
    resonance: number;
    adsr: AdsrParams;
    sidechainDepth: number;
    level: number;
  };
  chords: {
    timbre: ChordTimbre;
    /** 4 chords (1 per bar), semitone offsets above (rootMidi + 24). */
    progression: readonly (readonly number[])[];
    /** Trigger steps within each 16-step bar. */
    triggerSteps: readonly number[];
    gateSteps: number;
    adsr: AdsrParams;
    cutoffIntroHz: number;
    cutoffHookHz: number;
    level: number;
  };
  lead: {
    timbre: LeadTimbre;
    /** Scale intervals in semitones above (rootMidi + 36). */
    scale: readonly number[];
    /** 16-step motif indices into `scale` (-1 = rest). */
    motif: readonly number[];
    gateSteps: number;
    adsr: AdsrParams;
    delayMix: number;
    level: number;
  };
}

const TRACK_PROFILES: readonly TrackProfile[] = [
  // 01: R&B / Soul (Gap 1 candidate: R&B/Trap RO)
  {
    slug: '01-nocturna-rnb-ro',
    fileName: '01-nocturna-rnb-ro.wav',
    genre: 'rnb_soul',
    moodHint: 'melancolic',
    durationSec: 20,
    hookStartS: 3.2,
    hookEndS: 17.6,
    bpm: 92,
    swing: 0.14,
    rootMidi: 29, // F1 = 43.65 Hz
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.75, 0, 0, 0, 0.95, 0, 0, 0, 0.65, 0],
      startHz: 145,
      endHz: 48,
      pitchDecayS: 0.048,
      ampDecayS: 0.22,
      drive: 1.45,
      level: 0.86,
    },
    snare: {
      pattern: [0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0.25, 0, 0, 0.95, 0, 0, 0.2],
      toneHz: 195,
      decayS: 0.11,
      layeredClap: false,
      level: 0.36,
    },
    hat: {
      pattern: [0.7, 0.35, 0.8, 0.4, 0.7, 0.35, 0.85, 0.45, 0.7, 0.35, 0.8, 0.4, 0.75, 0.4, 0.9, 0.5],
      openSteps: [14],
      ratchetSteps: [7],
      decayClosedS: 0.032,
      decayOpenS: 0.16,
      level: 0.17,
    },
    bass: {
      style: 'sub_glide',
      notes: [
        { step: 0, durSteps: 3.8, semitone: 0, accent: 1.05 },
        { step: 6, durSteps: 2.6, semitone: 3, glideFromSemitone: 0, glideFraction: 0.28, accent: 0.94 },
        { step: 10, durSteps: 3.8, semitone: 7, glideFromSemitone: 3, glideFraction: 0.22, accent: 1.08 },
        { step: 16, durSteps: 3.8, semitone: 8, accent: 1.02 },
        { step: 22, durSteps: 2.6, semitone: 5, glideFromSemitone: 8, glideFraction: 0.3, accent: 0.92 },
        { step: 26, durSteps: 3.6, semitone: 10, glideFromSemitone: 7, glideFraction: 0.25, accent: 1.05 },
      ],
      cutoffHz: 195,
      resonance: 1.15,
      adsr: { attackS: 0.008, decayS: 0.28, sustain: 0.22, releaseS: 0.07 },
      sidechainDepth: 0.65,
      level: 0.86,
    },
    chords: {
      timbre: 'electric_piano',
      progression: [
        [0, 3, 7, 10, 14], // Fm9
        [8, 12, 15, 19], // Dbmaj7
        [3, 7, 10, 14], // Abmaj7
        [10, 14, 17, 20], // Cm7/Eb
      ],
      triggerSteps: [0, 6, 10],
      gateSteps: 5.2,
      adsr: { attackS: 0.012, decayS: 0.35, sustain: 0.48, releaseS: 0.22 },
      cutoffIntroHz: 780,
      cutoffHookHz: 2300,
      level: 0.28,
    },
    lead: {
      timbre: 'fm_bell',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [7, -1, 5, 3, -1, 2, 3, -1, 7, -1, 9, 7, -1, 5, 3, -1],
      gateSteps: 1.4,
      adsr: { attackS: 0.005, decayS: 0.16, sustain: 0.25, releaseS: 0.18 },
      delayMix: 0.32,
      level: 0.21,
    },
  },

  // 02: Trap (Gap 1 candidate: dark urban trap)
  {
    slug: '02-asfalt-ud-trap',
    fileName: '02-asfalt-ud-trap.wav',
    genre: 'trap',
    moodHint: 'intunecat',
    durationSec: 20,
    hookStartS: 3.4,
    hookEndS: 17.4,
    bpm: 140,
    swing: 0.03,
    rootMidi: 36, // C2 = 65.41 Hz (drops to G1 = 49.0 Hz & Ab1 = 51.9 Hz)
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.88, 0, 0, 0, 0.95, 0, 0, 0.78, 0, 0],
      startHz: 162,
      endHz: 50,
      pitchDecayS: 0.052,
      ampDecayS: 0.24,
      drive: 1.85,
      level: 0.9,
    },
    snare: {
      pattern: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0.35],
      toneHz: 205,
      decayS: 0.15,
      layeredClap: true,
      level: 0.44,
    },
    hat: {
      pattern: [0.85, 0.55, 0.75, 0.6, 0.85, 0.55, 0.8, 0.7, 0.85, 0.5, 0.75, 0.65, 0.9, 0.6, 0.85, 0.75],
      openSteps: [6],
      ratchetSteps: [3, 7, 11, 15],
      decayClosedS: 0.026,
      decayOpenS: 0.14,
      level: 0.19,
    },
    bass: {
      style: 'sub_glide',
      notes: [
        { step: 0, durSteps: 3.8, semitone: 0, accent: 1.1 },
        { step: 6, durSteps: 2.6, semitone: 0, glideFromSemitone: 7, glideFraction: 0.2, accent: 0.98 },
        { step: 10, durSteps: 3.8, semitone: -4, glideFromSemitone: 0, glideFraction: 0.25, accent: 1.08 },
        { step: 16, durSteps: 3.8, semitone: -5, accent: 1.12 },
        { step: 22, durSteps: 3.2, semitone: -2, glideFromSemitone: -5, glideFraction: 0.3, accent: 0.98 },
        { step: 27, durSteps: 3.2, semitone: 3, glideFromSemitone: -2, glideFraction: 0.35, accent: 1.06 },
      ],
      cutoffHz: 185,
      resonance: 1.3,
      adsr: { attackS: 0.005, decayS: 0.26, sustain: 0.2, releaseS: 0.06 },
      sidechainDepth: 0.65,
      level: 0.9,
    },
    chords: {
      timbre: 'dark_strings',
      progression: [
        [0, 3, 7, 12], // Cm
        [-4, 0, 3, 8], // Ab
        [-5, -1, 2, 7], // G7sus/min
        [-2, 3, 7, 10], // Bb6/Cm
      ],
      triggerSteps: [0, 8],
      gateSteps: 7.5,
      adsr: { attackS: 0.04, decayS: 0.3, sustain: 0.65, releaseS: 0.25 },
      cutoffIntroHz: 620,
      cutoffHookHz: 1950,
      level: 0.24,
    },
    lead: {
      timbre: 'fm_bell',
      scale: [0, 1, 3, 5, 7, 8, 10, 12, 13, 15],
      motif: [7, -1, 8, -1, 7, 4, -1, 2, 0, -1, 4, -1, 7, -1, 5, 4],
      gateSteps: 1.1,
      adsr: { attackS: 0.003, decayS: 0.14, sustain: 0.18, releaseS: 0.15 },
      delayMix: 0.28,
      level: 0.22,
    },
  },

  // 03: Drill (sliding sub glides + tresillo counter-snare)
  {
    slug: '03-beton-rece-drill',
    fileName: '03-beton-rece-drill.wav',
    genre: 'drill',
    moodHint: 'agresiv',
    durationSec: 20,
    hookStartS: 3.3,
    hookEndS: 17.8,
    bpm: 144,
    swing: 0.04,
    rootMidi: 28, // E1 = 41.20 Hz
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.9, 0, 0, 0, 0, 0.88, 0, 0, 0.95, 0],
      startHz: 172,
      endHz: 49,
      pitchDecayS: 0.045,
      ampDecayS: 0.21,
      drive: 2.0,
      level: 0.92,
    },
    snare: {
      // Signature drill snare on step 6 (beat 2.5) and step 12 (beat 4)
      pattern: [0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      toneHz: 215,
      decayS: 0.12,
      layeredClap: true,
      level: 0.45,
    },
    hat: {
      // Signature drill tresillo counter-hat pulse (0, 3, 6, 9, 12, 14)
      pattern: [0.95, 0.3, 0.4, 0.9, 0.3, 0.4, 0.95, 0.35, 0.4, 0.9, 0.35, 0.45, 0.95, 0.4, 0.88, 0.55],
      openSteps: [11],
      ratchetSteps: [6, 14, 15],
      decayClosedS: 0.024,
      decayOpenS: 0.13,
      level: 0.21,
    },
    bass: {
      style: 'sub_glide',
      notes: [
        { step: 0, durSteps: 3.8, semitone: 0, accent: 1.12 },
        { step: 6, durSteps: 3.2, semitone: 1, glideFromSemitone: 0, glideFraction: 0.35, accent: 1.02 },
        { step: 11, durSteps: 1.8, semitone: 12, glideFromSemitone: 1, glideFraction: 0.55, accent: 1.14 },
        { step: 14, durSteps: 1.4, semitone: 7, glideFromSemitone: 12, glideFraction: 0.5, accent: 1.06 },
        { step: 16, durSteps: 3.8, semitone: 0, accent: 1.12 },
        { step: 22, durSteps: 2.8, semitone: 3, glideFromSemitone: 0, glideFraction: 0.35, accent: 1.0 },
        { step: 26, durSteps: 2.2, semitone: 13, glideFromSemitone: 3, glideFraction: 0.6, accent: 1.16 },
        { step: 29, durSteps: 2.0, semitone: 8, glideFromSemitone: 13, glideFraction: 0.5, accent: 1.08 },
      ],
      cutoffHz: 210,
      resonance: 1.45,
      adsr: { attackS: 0.004, decayS: 0.24, sustain: 0.22, releaseS: 0.06 },
      sidechainDepth: 0.64,
      level: 0.9,
    },
    chords: {
      timbre: 'dark_strings',
      progression: [
        [0, 3, 7, 11], // Em(maj7)/dark
        [1, 5, 8, 12], // Fm
        [0, 3, 7, 10], // Em7
        [8, 12, 15, 19], // Cmaj7#5
      ],
      triggerSteps: [0, 6, 12],
      gateSteps: 4.8,
      adsr: { attackS: 0.025, decayS: 0.25, sustain: 0.58, releaseS: 0.2 },
      cutoffIntroHz: 580,
      cutoffHookHz: 1850,
      level: 0.23,
    },
    lead: {
      timbre: 'pluck',
      scale: [0, 1, 3, 5, 7, 8, 10, 12, 13, 15],
      motif: [0, -1, 1, 4, -1, 0, -1, 7, -1, 5, 4, -1, 1, -1, 4, 0],
      gateSteps: 0.95,
      adsr: { attackS: 0.003, decayS: 0.11, sustain: 0.15, releaseS: 0.12 },
      delayMix: 0.24,
      level: 0.2,
    },
  },

  // 04: Hip-Hop (90 BPM boom-bap swing + warm Dorian walking bassline)
  {
    slug: '04-bulevard-clasic-hiphop',
    fileName: '04-bulevard-clasic-hiphop.wav',
    genre: 'hip_hop',
    moodHint: 'relaxat',
    durationSec: 20,
    hookStartS: 3.8,
    hookEndS: 17.5,
    bpm: 90,
    swing: 0.18,
    rootMidi: 33, // A1 = 55.00 Hz
    kick: {
      pattern: [1, 0, 0, 0.45, 0, 0, 0, 0.82, 0, 0, 0.95, 0, 0, 0, 0, 0.55],
      startHz: 138,
      endHz: 54,
      pitchDecayS: 0.042,
      ampDecayS: 0.19,
      drive: 1.5,
      level: 0.88,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0.2, 0, 0.22, 0, 0, 1, 0, 0, 0.18],
      toneHz: 185,
      decayS: 0.13,
      layeredClap: false,
      level: 0.42,
    },
    hat: {
      pattern: [0.8, 0.35, 0.9, 0.4, 0.75, 0.35, 0.9, 0.45, 0.8, 0.35, 0.9, 0.4, 0.75, 0.4, 0.92, 0.45],
      openSteps: [2, 10],
      ratchetSteps: [],
      decayClosedS: 0.035,
      decayOpenS: 0.15,
      level: 0.18,
    },
    bass: {
      style: 'pluck_bass',
      notes: [
        { step: 0, durSteps: 3.2, semitone: 0, accent: 1.05 },
        { step: 3, durSteps: 2.4, semitone: 3, accent: 0.85 },
        { step: 7, durSteps: 2.8, semitone: 5, accent: 0.95 },
        { step: 10, durSteps: 3.5, semitone: 7, accent: 1.02 },
        { step: 14, durSteps: 1.8, semitone: 5, accent: 0.85 },
        { step: 16, durSteps: 3.2, semitone: 5, accent: 1.04 },
        { step: 19, durSteps: 2.4, semitone: 7, accent: 0.88 },
        { step: 23, durSteps: 2.8, semitone: 3, accent: 0.94 },
        { step: 26, durSteps: 3.5, semitone: -2, accent: 1.0 },
        { step: 30, durSteps: 1.8, semitone: -1, accent: 0.88 },
      ],
      cutoffHz: 230,
      resonance: 1.05,
      adsr: { attackS: 0.008, decayS: 0.16, sustain: 0.56, releaseS: 0.08 },
      sidechainDepth: 0.48,
      level: 0.8,
    },
    chords: {
      timbre: 'electric_piano',
      progression: [
        [0, 3, 7, 10, 14], // Am9
        [5, 9, 12, 16], // D9/F#m
        [3, 7, 10, 14], // Cmaj7
        [-2, 2, 5, 9], // G6
      ],
      triggerSteps: [0, 7, 12],
      gateSteps: 4.5,
      adsr: { attackS: 0.01, decayS: 0.32, sustain: 0.45, releaseS: 0.2 },
      cutoffIntroHz: 850,
      cutoffHookHz: 2400,
      level: 0.29,
    },
    lead: {
      timbre: 'pluck',
      scale: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15], // Dorian
      motif: [4, 5, 7, -1, 5, 4, 2, -1, 3, 4, -1, 2, 0, -1, 2, 4],
      gateSteps: 1.3,
      adsr: { attackS: 0.006, decayS: 0.15, sustain: 0.25, releaseS: 0.14 },
      delayMix: 0.26,
      level: 0.2,
    },
  },

  // 05: Pop (118 BPM modern synth-pop with octave-bouncing bass)
  {
    slug: '05-neon-de-vara-pop',
    fileName: '05-neon-de-vara-pop.wav',
    genre: 'pop',
    moodHint: 'energic',
    durationSec: 20,
    hookStartS: 3.5,
    hookEndS: 17.7,
    bpm: 118,
    swing: 0.06,
    rootMidi: 32, // Ab1 = 51.91 Hz
    kick: {
      pattern: [1, 0, 0, 0, 0.96, 0, 0, 0, 1, 0, 0, 0, 0.96, 0, 0, 0.45],
      startHz: 155,
      endHz: 53,
      pitchDecayS: 0.044,
      ampDecayS: 0.18,
      drive: 1.55,
      level: 0.88,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
      toneHz: 210,
      decayS: 0.13,
      layeredClap: true,
      level: 0.4,
    },
    hat: {
      pattern: [0.5, 0.4, 0.9, 0.4, 0.5, 0.4, 0.9, 0.45, 0.5, 0.4, 0.9, 0.4, 0.5, 0.45, 0.95, 0.5],
      openSteps: [2, 6, 10, 14],
      ratchetSteps: [],
      decayClosedS: 0.028,
      decayOpenS: 0.14,
      level: 0.17,
    },
    bass: {
      style: 'house_bounce',
      notes: [
        { step: 0, durSteps: 1.6, semitone: 0, accent: 1.0 },
        { step: 2, durSteps: 1.6, semitone: 12, accent: 0.88 },
        { step: 4, durSteps: 1.6, semitone: 0, accent: 0.95 },
        { step: 6, durSteps: 1.8, semitone: 7, accent: 0.92 },
        { step: 8, durSteps: 1.6, semitone: -3, accent: 1.02 },
        { step: 10, durSteps: 1.6, semitone: 9, accent: 0.88 },
        { step: 12, durSteps: 1.6, semitone: -3, accent: 0.96 },
        { step: 14, durSteps: 1.8, semitone: 4, accent: 0.92 },
        { step: 16, durSteps: 1.6, semitone: 5, accent: 1.02 },
        { step: 18, durSteps: 1.6, semitone: 17, accent: 0.86 },
        { step: 20, durSteps: 1.6, semitone: 5, accent: 0.96 },
        { step: 22, durSteps: 1.8, semitone: 12, accent: 0.9 },
        { step: 24, durSteps: 1.6, semitone: 7, accent: 1.04 },
        { step: 26, durSteps: 1.6, semitone: 14, accent: 0.88 },
        { step: 28, durSteps: 1.6, semitone: 7, accent: 0.98 },
        { step: 30, durSteps: 1.8, semitone: 11, accent: 0.94 },
      ],
      cutoffHz: 250,
      resonance: 1.25,
      adsr: { attackS: 0.005, decayS: 0.12, sustain: 0.5, releaseS: 0.06 },
      sidechainDepth: 0.68,
      level: 0.8,
    },
    chords: {
      timbre: 'poly_saw',
      progression: [
        [0, 4, 7, 12], // Ab
        [-3, 0, 4, 7], // Fm7
        [5, 9, 12, 16], // Db
        [7, 11, 14, 19], // Eb
      ],
      triggerSteps: [0, 3, 6, 10, 12],
      gateSteps: 2.4,
      adsr: { attackS: 0.008, decayS: 0.2, sustain: 0.55, releaseS: 0.14 },
      cutoffIntroHz: 900,
      cutoffHookHz: 3100,
      level: 0.27,
    },
    lead: {
      timbre: 'saw_lead',
      scale: [0, 2, 4, 5, 7, 9, 11, 12, 14, 16],
      motif: [4, 4, 5, 7, -1, 5, 4, 2, 0, -1, 2, 4, 7, -1, 6, 4],
      gateSteps: 1.25,
      adsr: { attackS: 0.006, decayS: 0.14, sustain: 0.45, releaseS: 0.12 },
      delayMix: 0.3,
      level: 0.22,
    },
  },

  // 06: Indie / Alternativ (Gap 3 candidate: Indie/Alternativ melancolic)
  {
    slug: '06-ploaie-pe-geam-indie',
    fileName: '06-ploaie-pe-geam-indie.wav',
    genre: 'indie_alternativ',
    moodHint: 'melancolic',
    durationSec: 20,
    hookStartS: 3.6,
    hookEndS: 17.6,
    bpm: 112,
    swing: 0.04,
    rootMidi: 35, // B1 = 61.74 Hz (drops to G1 = 49.0 Hz & A1 = 55.0 Hz)
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.78, 0, 0.95, 0, 0.72, 0, 0, 0, 0, 0.4],
      startHz: 135,
      endHz: 56,
      pitchDecayS: 0.04,
      ampDecayS: 0.17,
      drive: 1.35,
      level: 0.85,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0.25, 0, 0, 0, 0, 1, 0, 0.3, 0],
      toneHz: 190,
      decayS: 0.14,
      layeredClap: false,
      level: 0.4,
    },
    hat: {
      pattern: [0.8, 0.4, 0.85, 0.4, 0.8, 0.4, 0.85, 0.45, 0.8, 0.4, 0.85, 0.4, 0.8, 0.45, 0.9, 0.5],
      openSteps: [14],
      ratchetSteps: [],
      decayClosedS: 0.034,
      decayOpenS: 0.18,
      level: 0.16,
    },
    bass: {
      style: 'pluck_bass',
      notes: [
        // Bar 1: Bm -> G (driving 8th-note post-punk bass)
        { step: 0, durSteps: 1.7, semitone: 0, accent: 1.0 },
        { step: 2, durSteps: 1.7, semitone: 0, accent: 0.85 },
        { step: 4, durSteps: 1.7, semitone: 0, accent: 0.92 },
        { step: 6, durSteps: 1.7, semitone: 3, accent: 0.88 },
        { step: 8, durSteps: 1.7, semitone: -4, accent: 1.04 },
        { step: 10, durSteps: 1.7, semitone: -4, accent: 0.86 },
        { step: 12, durSteps: 1.7, semitone: -4, accent: 0.94 },
        { step: 14, durSteps: 1.7, semitone: -2, accent: 0.9 },
        // Bar 2: D -> A
        { step: 16, durSteps: 1.7, semitone: 3, accent: 1.02 },
        { step: 18, durSteps: 1.7, semitone: 3, accent: 0.85 },
        { step: 20, durSteps: 1.7, semitone: 3, accent: 0.92 },
        { step: 22, durSteps: 1.7, semitone: 7, accent: 0.88 },
        { step: 24, durSteps: 1.7, semitone: -2, accent: 1.02 },
        { step: 26, durSteps: 1.7, semitone: -2, accent: 0.85 },
        { step: 28, durSteps: 1.7, semitone: -2, accent: 0.92 },
        { step: 30, durSteps: 1.7, semitone: 2, accent: 0.9 },
      ],
      cutoffHz: 265,
      resonance: 1.1,
      adsr: { attackS: 0.005, decayS: 0.13, sustain: 0.48, releaseS: 0.06 },
      sidechainDepth: 0.45,
      level: 0.8,
    },
    chords: {
      timbre: 'warm_pad',
      progression: [
        [0, 3, 7, 10], // Bm7
        [-4, 0, 3, 7], // Gmaj7
        [3, 7, 10, 14], // Dadd9
        [-2, 2, 5, 9], // A6
      ],
      triggerSteps: [0, 8],
      gateSteps: 7.8,
      adsr: { attackS: 0.08, decayS: 0.35, sustain: 0.68, releaseS: 0.3 },
      cutoffIntroHz: 750,
      cutoffHookHz: 2200,
      level: 0.25,
    },
    lead: {
      timbre: 'pluck',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [0, 4, 7, 4, 2, 4, 8, 4, 3, 5, 9, 5, 2, 4, 7, 2],
      gateSteps: 0.9,
      adsr: { attackS: 0.004, decayS: 0.16, sustain: 0.22, releaseS: 0.18 },
      delayMix: 0.36,
      level: 0.21,
    },
  },

  // 07: House (Gap 2 candidate: House/Electronic festiv summer)
  {
    slug: '07-rasarit-la-mal-house',
    fileName: '07-rasarit-la-mal-house.wav',
    genre: 'house',
    moodHint: 'festiv',
    durationSec: 20,
    hookStartS: 3.8,
    hookEndS: 18.0,
    bpm: 124,
    swing: 0.1,
    rootMidi: 31, // G1 = 49.00 Hz
    kick: {
      pattern: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      startHz: 160,
      endHz: 52,
      pitchDecayS: 0.046,
      ampDecayS: 0.2,
      drive: 1.65,
      level: 0.9,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.25],
      toneHz: 205,
      decayS: 0.12,
      layeredClap: true,
      level: 0.38,
    },
    hat: {
      pattern: [0.35, 0.3, 1, 0.35, 0.35, 0.3, 1, 0.35, 0.35, 0.3, 1, 0.35, 0.35, 0.35, 1, 0.45],
      openSteps: [2, 6, 10, 14],
      ratchetSteps: [],
      decayClosedS: 0.025,
      decayOpenS: 0.17,
      level: 0.2,
    },
    bass: {
      style: 'house_bounce',
      notes: [
        { step: 2, durSteps: 1.8, semitone: 0, accent: 1.05 },
        { step: 5, durSteps: 1.4, semitone: 3, accent: 0.9 },
        { step: 6, durSteps: 1.8, semitone: 5, accent: 0.98 },
        { step: 10, durSteps: 1.8, semitone: 7, accent: 1.04 },
        { step: 14, durSteps: 1.8, semitone: 5, accent: 0.96 },
        { step: 18, durSteps: 1.8, semitone: 3, accent: 1.05 },
        { step: 21, durSteps: 1.4, semitone: 5, accent: 0.92 },
        { step: 22, durSteps: 1.8, semitone: 7, accent: 1.0 },
        { step: 26, durSteps: 1.8, semitone: 10, accent: 1.06 },
        { step: 29, durSteps: 1.2, semitone: 7, accent: 0.92 },
        { step: 30, durSteps: 1.8, semitone: 5, accent: 0.98 },
      ],
      cutoffHz: 235,
      resonance: 1.4,
      adsr: { attackS: 0.005, decayS: 0.14, sustain: 0.52, releaseS: 0.06 },
      sidechainDepth: 0.76,
      level: 0.84,
    },
    chords: {
      timbre: 'organ_stab',
      progression: [
        [0, 3, 7, 10], // Gm7
        [3, 7, 10, 14], // Bbmaj7
        [5, 8, 12, 15], // Cm7
        [7, 10, 14, 17], // Dm7
      ],
      triggerSteps: [0, 3, 6, 11, 14],
      gateSteps: 1.9,
      adsr: { attackS: 0.006, decayS: 0.16, sustain: 0.42, releaseS: 0.1 },
      cutoffIntroHz: 820,
      cutoffHookHz: 2900,
      level: 0.28,
    },
    lead: {
      timbre: 'saw_lead',
      scale: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15],
      motif: [7, -1, 6, 4, -1, 2, 4, -1, 7, 8, -1, 7, 4, -1, 2, 0],
      gateSteps: 1.2,
      adsr: { attackS: 0.005, decayS: 0.13, sustain: 0.4, releaseS: 0.11 },
      delayMix: 0.3,
      level: 0.21,
    },
  },

  // 08: Techno (132 BPM warehouse kick + rolling 16th resonant acid sub)
  {
    slug: '08-uzina-subterana-techno',
    fileName: '08-uzina-subterana-techno.wav',
    genre: 'techno',
    moodHint: 'intunecat',
    durationSec: 20,
    hookStartS: 3.6,
    hookEndS: 17.9,
    bpm: 132,
    swing: 0.04,
    rootMidi: 30, // F#1 = 46.25 Hz
    kick: {
      pattern: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
      startHz: 175,
      endHz: 47,
      pitchDecayS: 0.05,
      ampDecayS: 0.22,
      drive: 2.1,
      level: 0.93,
    },
    snare: {
      pattern: [0, 0, 0, 0, 0.78, 0, 0, 0, 0, 0, 0, 0, 0.82, 0, 0, 0.28],
      toneHz: 200,
      decayS: 0.1,
      layeredClap: true,
      level: 0.34,
    },
    hat: {
      pattern: [0.4, 0.5, 0.95, 0.55, 0.4, 0.5, 0.95, 0.55, 0.4, 0.5, 0.95, 0.55, 0.4, 0.55, 1, 0.65],
      openSteps: [2, 6, 10, 14],
      ratchetSteps: [15],
      decayClosedS: 0.024,
      decayOpenS: 0.15,
      level: 0.21,
    },
    bass: {
      style: 'acid_sub',
      notes: [
        // Rolling off-kick 16th warehouse bassline
        { step: 1, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 2, durSteps: 0.9, semitone: 12, accent: 1.0 },
        { step: 3, durSteps: 0.85, semitone: 0, accent: 0.9 },
        { step: 5, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 6, durSteps: 0.9, semitone: 3, accent: 1.02 },
        { step: 7, durSteps: 0.85, semitone: 1, accent: 0.92 },
        { step: 9, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 10, durSteps: 0.9, semitone: 7, accent: 1.04 },
        { step: 11, durSteps: 0.85, semitone: 0, accent: 0.9 },
        { step: 13, durSteps: 0.85, semitone: 1, accent: 0.88 },
        { step: 14, durSteps: 0.9, semitone: 13, accent: 1.06 },
        { step: 15, durSteps: 0.85, semitone: 7, accent: 0.95 },
        // Bar 2
        { step: 17, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 18, durSteps: 0.9, semitone: 12, accent: 1.0 },
        { step: 19, durSteps: 0.85, semitone: 0, accent: 0.9 },
        { step: 21, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 22, durSteps: 0.9, semitone: 6, accent: 1.05 },
        { step: 23, durSteps: 0.85, semitone: 3, accent: 0.92 },
        { step: 25, durSteps: 0.85, semitone: 0, accent: 0.85 },
        { step: 26, durSteps: 0.9, semitone: 10, accent: 1.05 },
        { step: 27, durSteps: 0.85, semitone: 7, accent: 0.92 },
        { step: 29, durSteps: 0.85, semitone: 1, accent: 0.9 },
        { step: 30, durSteps: 0.9, semitone: 12, accent: 1.08 },
        { step: 31, durSteps: 0.85, semitone: 1, accent: 0.96 },
      ],
      cutoffHz: 245,
      resonance: 2.35,
      adsr: { attackS: 0.003, decayS: 0.08, sustain: 0.35, releaseS: 0.04 },
      sidechainDepth: 0.78,
      level: 0.82,
    },
    chords: {
      timbre: 'organ_stab',
      progression: [
        [0, 3, 7, 10], // F#m7
        [1, 5, 8, 12], // Gdim/Phrygian stab
        [0, 3, 6, 10], // F#m7b5
        [-2, 1, 5, 8], // Em/F#
      ],
      triggerSteps: [2, 11],
      gateSteps: 2.2,
      adsr: { attackS: 0.005, decayS: 0.2, sustain: 0.35, releaseS: 0.16 },
      cutoffIntroHz: 540,
      cutoffHookHz: 2150,
      level: 0.23,
    },
    lead: {
      timbre: 'resonant_arp',
      scale: [0, 1, 3, 5, 6, 8, 10, 12, 13, 15],
      motif: [0, 7, 1, 0, 4, 0, 7, 1, 0, 8, 4, 1, 7, 0, 5, 1],
      gateSteps: 0.75,
      adsr: { attackS: 0.003, decayS: 0.09, sustain: 0.2, releaseS: 0.08 },
      delayMix: 0.34,
      level: 0.2,
    },
  },

  // 09: Manele Trap (102 BPM Balkan dembow bounce + Phrygian Dominant / Hijaz ornament)
  {
    slug: '09-aur-si-bas-manele-trap',
    fileName: '09-aur-si-bas-manele-trap.wav',
    genre: 'manele_trap',
    moodHint: 'festiv',
    durationSec: 20,
    hookStartS: 3.2,
    hookEndS: 17.5,
    bpm: 102,
    swing: 0.07,
    rootMidi: 38, // D2 = 73.42 Hz (drops to G1 = 49.0 Hz & A1 = 55.0 Hz)
    kick: {
      // Syncopated Balkan-dembow trap kick
      pattern: [1, 0, 0, 0.78, 0, 0, 0.92, 0, 1, 0, 0, 0.75, 0, 0, 0.88, 0],
      startHz: 158,
      endHz: 52,
      pitchDecayS: 0.046,
      ampDecayS: 0.21,
      drive: 1.75,
      level: 0.9,
    },
    snare: {
      // Dembow/oriental clap-snare on steps 3, 6, 11, 14
      pattern: [0, 0, 0, 0.85, 0, 0, 0.92, 0, 0, 0, 0, 0.85, 0, 0, 0.95, 0],
      toneHz: 220,
      decayS: 0.11,
      layeredClap: true,
      level: 0.42,
    },
    hat: {
      pattern: [0.85, 0.45, 0.75, 0.5, 0.85, 0.45, 0.8, 0.6, 0.85, 0.45, 0.75, 0.55, 0.85, 0.5, 0.9, 0.65],
      openSteps: [10],
      ratchetSteps: [7, 15],
      decayClosedS: 0.026,
      decayOpenS: 0.13,
      level: 0.18,
    },
    bass: {
      style: 'sub_glide',
      notes: [
        { step: 0, durSteps: 2.0, semitone: 0, accent: 1.08 },
        { step: 3, durSteps: 1.8, semitone: 0, accent: 0.95 },
        { step: 6, durSteps: 1.4, semitone: 1, glideFromSemitone: 0, glideFraction: 0.3, accent: 0.98 },
        { step: 8, durSteps: 2.0, semitone: -7, accent: 1.1 }, // G1 = 49.0 Hz
        { step: 11, durSteps: 1.8, semitone: -7, accent: 0.96 },
        { step: 14, durSteps: 1.4, semitone: -4, glideFromSemitone: -7, glideFraction: 0.3, accent: 1.0 },
        { step: 16, durSteps: 2.0, semitone: -5, accent: 1.1 }, // A1 = 55.0 Hz
        { step: 19, durSteps: 1.8, semitone: -5, accent: 0.96 },
        { step: 22, durSteps: 1.4, semitone: -2, accent: 1.0 },
        { step: 24, durSteps: 2.0, semitone: 0, accent: 1.08 },
        { step: 27, durSteps: 1.8, semitone: -4, accent: 0.98 },
        { step: 30, durSteps: 1.4, semitone: -5, accent: 1.02 },
      ],
      cutoffHz: 205,
      resonance: 1.3,
      adsr: { attackS: 0.004, decayS: 0.2, sustain: 0.22, releaseS: 0.05 },
      sidechainDepth: 0.64,
      level: 0.88,
    },
    chords: {
      timbre: 'organ_stab',
      progression: [
        [0, 4, 7, 10], // D7 (Hijaz tonic)
        [-7, -4, 0, 3], // Gm
        [-4, 0, 3, 7], // Bb
        [-5, -1, 2, 5], // A7b9
      ],
      triggerSteps: [0, 3, 6, 8, 11, 14],
      gateSteps: 1.7,
      adsr: { attackS: 0.006, decayS: 0.15, sustain: 0.45, releaseS: 0.1 },
      cutoffIntroHz: 900,
      cutoffHookHz: 2800,
      level: 0.26,
    },
    lead: {
      timbre: 'reed_modal',
      // Phrygian Dominant / Hijaz: 0, 1 (b2), 4 (3), 5 (4), 7 (5), 8 (b6), 10 (b7)
      scale: [0, 1, 4, 5, 7, 8, 10, 12, 13, 16],
      motif: [4, 5, 4, 3, 2, 1, 2, -1, 4, 6, 5, 4, 3, 2, 1, 0],
      gateSteps: 0.92,
      adsr: { attackS: 0.008, decayS: 0.1, sustain: 0.62, releaseS: 0.08 },
      delayMix: 0.25,
      level: 0.24,
    },
  },

  // 10: Etno Fusion (116 BPM modern electro-folklore with airy pan-flute & hammered pluck)
  {
    slug: '10-hora-din-nori-etno',
    fileName: '10-hora-din-nori-etno.wav',
    genre: 'etno_fusion',
    moodHint: 'energic',
    durationSec: 20,
    hookStartS: 3.5,
    hookEndS: 17.7,
    bpm: 116,
    swing: 0.08,
    rootMidi: 33, // A1 = 55.00 Hz
    kick: {
      // Folk toba + electronic pulse
      pattern: [1, 0, 0, 0.6, 0.85, 0, 0, 0.6, 1, 0, 0, 0.65, 0.88, 0, 0.72, 0],
      startHz: 142,
      endHz: 56,
      pitchDecayS: 0.042,
      ampDecayS: 0.19,
      drive: 1.5,
      level: 0.87,
    },
    snare: {
      pattern: [0, 0, 0.45, 0, 0.9, 0, 0.45, 0, 0, 0, 0.45, 0, 0.95, 0, 0.5, 0],
      toneHz: 225,
      decayS: 0.09,
      layeredClap: false,
      level: 0.34,
    },
    hat: {
      pattern: [0.8, 0.5, 0.85, 0.55, 0.8, 0.5, 0.85, 0.55, 0.8, 0.5, 0.85, 0.55, 0.8, 0.55, 0.9, 0.6],
      openSteps: [6, 14],
      ratchetSteps: [],
      decayClosedS: 0.025,
      decayOpenS: 0.14,
      level: 0.16,
    },
    bass: {
      style: 'pluck_bass',
      notes: [
        { step: 0, durSteps: 2.6, semitone: 0, accent: 1.05 },
        { step: 3, durSteps: 1.4, semitone: 7, accent: 0.9 },
        { step: 4, durSteps: 2.6, semitone: 0, accent: 0.98 },
        { step: 7, durSteps: 1.4, semitone: 5, accent: 0.9 },
        { step: 8, durSteps: 2.6, semitone: 3, accent: 1.02 },
        { step: 11, durSteps: 1.4, semitone: 7, accent: 0.9 },
        { step: 12, durSteps: 2.4, semitone: 5, accent: 0.98 },
        { step: 14, durSteps: 1.6, semitone: -2, accent: 0.94 },
        { step: 16, durSteps: 2.6, semitone: 5, accent: 1.04 },
        { step: 19, durSteps: 1.4, semitone: 12, accent: 0.9 },
        { step: 20, durSteps: 2.6, semitone: 3, accent: 0.98 },
        { step: 23, durSteps: 1.4, semitone: 2, accent: 0.88 },
        { step: 24, durSteps: 2.6, semitone: -2, accent: 1.02 },
        { step: 27, durSteps: 1.4, semitone: 2, accent: 0.9 },
        { step: 28, durSteps: 3.6, semitone: 0, accent: 1.06 },
      ],
      cutoffHz: 240,
      resonance: 1.15,
      adsr: { attackS: 0.005, decayS: 0.14, sustain: 0.52, releaseS: 0.07 },
      sidechainDepth: 0.55,
      level: 0.82,
    },
    chords: {
      timbre: 'warm_pad',
      progression: [
        [0, 3, 7, 12], // Am
        [3, 7, 10, 14], // Cmaj7
        [5, 9, 12, 16], // D (Dorian IV)
        [-2, 2, 5, 9], // G
      ],
      triggerSteps: [0, 4, 8, 12],
      gateSteps: 3.6,
      adsr: { attackS: 0.015, decayS: 0.22, sustain: 0.5, releaseS: 0.16 },
      cutoffIntroHz: 880,
      cutoffHookHz: 2600,
      level: 0.25,
    },
    lead: {
      timbre: 'airy_flute',
      // Ukrainian/Romanian Dorian (#4 = +6 semitones): 0, 2, 3, 6, 7, 9, 10
      scale: [0, 2, 3, 6, 7, 9, 10, 12, 14, 15],
      motif: [4, 5, 4, 3, 4, -1, 2, 1, 2, 3, 4, 6, 5, 4, 2, 0],
      gateSteps: 1.15,
      adsr: { attackS: 0.018, decayS: 0.12, sustain: 0.65, releaseS: 0.14 },
      delayMix: 0.32,
      level: 0.24,
    },
  },

  // 11: Rock / Metal (136 BPM industrial alt-rock riff with Drop-E overdriven bass)
  {
    slug: '11-scantei-de-fier-rock',
    fileName: '11-scantei-de-fier-rock.wav',
    genre: 'rock_metal',
    moodHint: 'agresiv',
    durationSec: 20,
    hookStartS: 3.3,
    hookEndS: 17.6,
    bpm: 136,
    swing: 0.0,
    rootMidi: 28, // E1 = 41.20 Hz
    kick: {
      // Double-kick rock/metal punch
      pattern: [1, 0, 0.82, 0, 0, 0, 0.92, 0.8, 1, 0, 0.85, 0, 0, 0, 0.9, 0.85],
      startHz: 168,
      endHz: 58,
      pitchDecayS: 0.038,
      ampDecayS: 0.16,
      drive: 1.95,
      level: 0.9,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.35],
      toneHz: 195,
      decayS: 0.15,
      layeredClap: false,
      level: 0.46,
    },
    hat: {
      pattern: [0.9, 0.5, 0.85, 0.5, 0.9, 0.5, 0.85, 0.5, 0.9, 0.5, 0.85, 0.5, 0.9, 0.5, 0.95, 0.6],
      openSteps: [0, 4, 8, 12],
      ratchetSteps: [],
      decayClosedS: 0.035,
      decayOpenS: 0.19,
      level: 0.19,
    },
    bass: {
      style: 'overdrive_rock',
      notes: [
        { step: 0, durSteps: 1.6, semitone: 0, accent: 1.1 },
        { step: 2, durSteps: 1.6, semitone: 0, accent: 0.95 },
        { step: 4, durSteps: 1.6, semitone: 12, accent: 0.96 },
        { step: 6, durSteps: 0.9, semitone: 3, accent: 1.04 },
        { step: 7, durSteps: 0.9, semitone: 5, accent: 1.02 },
        { step: 8, durSteps: 1.6, semitone: 0, accent: 1.1 },
        { step: 10, durSteps: 1.6, semitone: 0, accent: 0.95 },
        { step: 12, durSteps: 1.6, semitone: 7, accent: 1.02 },
        { step: 14, durSteps: 0.9, semitone: 8, accent: 1.05 },
        { step: 15, durSteps: 0.9, semitone: 7, accent: 1.0 },
        // Bar 2
        { step: 16, durSteps: 1.6, semitone: 8, accent: 1.08 },
        { step: 18, durSteps: 1.6, semitone: 8, accent: 0.94 },
        { step: 20, durSteps: 1.6, semitone: 8, accent: 0.98 },
        { step: 22, durSteps: 1.6, semitone: 10, accent: 1.02 },
        { step: 24, durSteps: 1.6, semitone: 3, accent: 1.08 },
        { step: 26, durSteps: 1.6, semitone: 3, accent: 0.94 },
        { step: 28, durSteps: 1.6, semitone: 5, accent: 1.04 },
        { step: 30, durSteps: 1.6, semitone: 1, accent: 1.06 },
      ],
      cutoffHz: 275,
      resonance: 1.25,
      adsr: { attackS: 0.004, decayS: 0.11, sustain: 0.62, releaseS: 0.05 },
      sidechainDepth: 0.46,
      level: 0.82,
    },
    chords: {
      timbre: 'power_chord',
      progression: [
        [0, 7, 12], // E5
        [8, 15, 20], // C5
        [3, 10, 15], // G5
        [5, 12, 17], // A5
      ],
      triggerSteps: [0, 3, 6, 8, 12, 14],
      gateSteps: 2.3,
      adsr: { attackS: 0.005, decayS: 0.18, sustain: 0.65, releaseS: 0.1 },
      cutoffIntroHz: 750,
      cutoffHookHz: 2700,
      level: 0.28,
    },
    lead: {
      timbre: 'saw_lead',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [7, -1, 7, 8, 7, 5, 4, -1, 5, -1, 5, 7, 5, 4, 2, 0],
      gateSteps: 1.1,
      adsr: { attackS: 0.005, decayS: 0.12, sustain: 0.5, releaseS: 0.09 },
      delayMix: 0.22,
      level: 0.21,
    },
  },

  // 12: Electronic / Experimental (Gap 2 candidate: House/Electronic festiv)
  {
    slug: '12-prisma-solara-electronic',
    fileName: '12-prisma-solara-electronic.wav',
    genre: 'electronic_experimental',
    moodHint: 'festiv',
    durationSec: 20,
    hookStartS: 3.7,
    hookEndS: 18.0,
    bpm: 122,
    swing: 0.08,
    rootMidi: 36, // C2 = 65.41 Hz (drops to Ab1 = 51.9 Hz & F1 = 43.65 Hz)
    kick: {
      pattern: [1, 0, 0, 0, 0.94, 0, 0, 0.45, 1, 0, 0, 0, 0.94, 0, 0.55, 0],
      startHz: 158,
      endHz: 50,
      pitchDecayS: 0.045,
      ampDecayS: 0.2,
      drive: 1.6,
      level: 0.89,
    },
    snare: {
      pattern: [0, 0, 0, 0, 0.92, 0, 0, 0, 0, 0.3, 0, 0, 0.96, 0, 0, 0.25],
      toneHz: 205,
      decayS: 0.12,
      layeredClap: true,
      level: 0.38,
    },
    hat: {
      pattern: [0.55, 0.4, 0.92, 0.45, 0.55, 0.4, 0.92, 0.5, 0.55, 0.4, 0.92, 0.45, 0.6, 0.45, 0.96, 0.55],
      openSteps: [2, 10, 14],
      ratchetSteps: [7],
      decayClosedS: 0.026,
      decayOpenS: 0.16,
      level: 0.18,
    },
    bass: {
      style: 'reese',
      notes: [
        { step: 0, durSteps: 3.6, semitone: 0, accent: 1.06 },
        { step: 6, durSteps: 3.2, semitone: 3, glideFromSemitone: 0, glideFraction: 0.25, accent: 0.98 },
        { step: 11, durSteps: 3.4, semitone: -4, glideFromSemitone: 3, glideFraction: 0.3, accent: 1.08 },
        { step: 16, durSteps: 3.6, semitone: -7, accent: 1.1 }, // F1 = 43.65 Hz
        { step: 22, durSteps: 3.2, semitone: -2, glideFromSemitone: -7, glideFraction: 0.25, accent: 1.02 },
        { step: 27, durSteps: 3.4, semitone: 2, glideFromSemitone: -2, glideFraction: 0.25, accent: 1.04 },
      ],
      cutoffHz: 220,
      resonance: 1.35,
      adsr: { attackS: 0.01, decayS: 0.24, sustain: 0.28, releaseS: 0.07 },
      sidechainDepth: 0.78,
      level: 0.88,
    },
    chords: {
      timbre: 'poly_saw',
      progression: [
        [0, 3, 7, 10, 14], // Cm9
        [-4, 0, 3, 7, 12], // Abmaj7
        [-7, -4, 0, 3, 7], // Fm9
        [-2, 2, 5, 10, 14], // Bbadd9
      ],
      triggerSteps: [0, 6, 11],
      gateSteps: 5.0,
      adsr: { attackS: 0.015, decayS: 0.26, sustain: 0.58, releaseS: 0.2 },
      cutoffIntroHz: 850,
      cutoffHookHz: 3200,
      level: 0.27,
    },
    lead: {
      timbre: 'fm_bell',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [0, 4, 7, 9, 7, 4, 2, 4, 0, 5, 8, 7, 4, 9, 7, 4],
      gateSteps: 0.85,
      adsr: { attackS: 0.003, decayS: 0.14, sustain: 0.24, releaseS: 0.15 },
      delayMix: 0.36,
      level: 0.22,
    },
  },

  // 13: Altele (84 BPM downtempo dub / chillwave fusion)
  {
    slug: '13-ceata-violet-altele',
    fileName: '13-ceata-violet-altele.wav',
    genre: 'altele',
    moodHint: 'relaxat',
    durationSec: 20,
    hookStartS: 4.0,
    hookEndS: 17.4,
    bpm: 84,
    swing: 0.15,
    rootMidi: 31, // G1 = 49.00 Hz
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.75, 0, 0, 0.88, 0, 0, 0, 0, 0.6, 0],
      startHz: 132,
      endHz: 47,
      pitchDecayS: 0.05,
      ampDecayS: 0.25,
      drive: 1.35,
      level: 0.86,
    },
    snare: {
      // Half-time dub rimshot/snare with ghost echoes
      pattern: [0, 0, 0, 0, 0, 0, 0, 0, 0.92, 0, 0, 0.3, 0, 0, 0.22, 0],
      toneHz: 215,
      decayS: 0.14,
      layeredClap: false,
      level: 0.36,
    },
    hat: {
      pattern: [0.65, 0.3, 0.75, 0.35, 0.65, 0.3, 0.8, 0.35, 0.65, 0.3, 0.75, 0.35, 0.7, 0.35, 0.82, 0.4],
      openSteps: [6, 14],
      ratchetSteps: [],
      decayClosedS: 0.032,
      decayOpenS: 0.18,
      level: 0.15,
    },
    bass: {
      style: 'dub_sub',
      notes: [
        { step: 0, durSteps: 3.0, semitone: 0, accent: 1.08 },
        { step: 6, durSteps: 2.0, semitone: 3, accent: 0.96 },
        { step: 9, durSteps: 3.0, semitone: 5, accent: 1.04 },
        { step: 14, durSteps: 1.4, semitone: 7, accent: 0.9 },
        { step: 16, durSteps: 3.0, semitone: 3, accent: 1.06 },
        { step: 22, durSteps: 2.0, semitone: 5, accent: 0.94 },
        { step: 25, durSteps: 3.0, semitone: 2, accent: 1.0 },
        { step: 30, durSteps: 1.4, semitone: 0, accent: 0.92 },
      ],
      cutoffHz: 175,
      resonance: 1.1,
      adsr: { attackS: 0.01, decayS: 0.28, sustain: 0.24, releaseS: 0.08 },
      sidechainDepth: 0.6,
      level: 0.88,
    },
    chords: {
      timbre: 'warm_pad',
      progression: [
        [0, 3, 7, 10, 14], // Gm9
        [5, 9, 12, 15], // Cm6/F9
        [3, 7, 10, 14], // Bbmaj7
        [2, 5, 9, 12], // Am7b5/D
      ],
      triggerSteps: [2, 10], // Classic dub offbeat skank pads
      gateSteps: 4.8,
      adsr: { attackS: 0.03, decayS: 0.35, sustain: 0.55, releaseS: 0.28 },
      cutoffIntroHz: 700,
      cutoffHookHz: 2050,
      level: 0.27,
    },
    lead: {
      timbre: 'fm_bell',
      scale: [0, 2, 3, 5, 7, 9, 10, 12, 14, 15],
      motif: [-1, 4, -1, 6, 4, -1, 2, -1, -1, 7, -1, 5, 4, -1, 2, 0],
      gateSteps: 1.3,
      adsr: { attackS: 0.008, decayS: 0.2, sustain: 0.28, releaseS: 0.22 },
      delayMix: 0.4,
      level: 0.2,
    },
  },

  // 14: Trap Soul (Gap 1 candidate: female R&B/Trap RO mood)
  {
    slug: '14-catifea-tarzie-rnb-trap',
    fileName: '14-catifea-tarzie-rnb-trap.wav',
    genre: 'trap',
    moodHint: 'melancolic',
    durationSec: 20,
    hookStartS: 3.1,
    hookEndS: 17.5,
    bpm: 128,
    swing: 0.06,
    rootMidi: 32, // G#1 = 51.91 Hz (drops to E1 = 41.2 Hz & F#1 = 46.25 Hz)
    kick: {
      pattern: [1, 0, 0, 0, 0, 0, 0.82, 0, 0, 0, 0.94, 0, 0, 0, 0.72, 0],
      startHz: 152,
      endHz: 49,
      pitchDecayS: 0.048,
      ampDecayS: 0.23,
      drive: 1.65,
      level: 0.89,
    },
    snare: {
      pattern: [0, 0, 0, 0, 0, 0, 0, 0, 0.96, 0, 0, 0, 0, 0, 0, 0.28],
      toneHz: 200,
      decayS: 0.14,
      layeredClap: true,
      level: 0.41,
    },
    hat: {
      pattern: [0.8, 0.45, 0.75, 0.5, 0.8, 0.45, 0.85, 0.6, 0.8, 0.45, 0.75, 0.5, 0.85, 0.5, 0.9, 0.65],
      openSteps: [14],
      ratchetSteps: [6, 15],
      decayClosedS: 0.028,
      decayOpenS: 0.15,
      level: 0.18,
    },
    bass: {
      style: 'sub_glide',
      notes: [
        { step: 0, durSteps: 3.6, semitone: 0, accent: 1.08 },
        { step: 6, durSteps: 2.6, semitone: 3, glideFromSemitone: 0, glideFraction: 0.3, accent: 0.96 },
        { step: 10, durSteps: 3.6, semitone: -4, glideFromSemitone: 3, glideFraction: 0.28, accent: 1.1 }, // E1
        { step: 16, durSteps: 3.6, semitone: 5, accent: 1.05 },
        { step: 22, durSteps: 2.6, semitone: 2, glideFromSemitone: 5, glideFraction: 0.3, accent: 0.96 },
        { step: 26, durSteps: 3.6, semitone: -2, glideFromSemitone: 2, glideFraction: 0.28, accent: 1.08 }, // F#1
      ],
      cutoffHz: 190,
      resonance: 1.2,
      adsr: { attackS: 0.006, decayS: 0.26, sustain: 0.2, releaseS: 0.07 },
      sidechainDepth: 0.65,
      level: 0.88,
    },
    chords: {
      timbre: 'electric_piano',
      progression: [
        [0, 3, 7, 10, 14], // G#m9
        [-4, 0, 3, 7, 11], // Emaj9
        [5, 8, 12, 15], // C#m7
        [-2, 2, 5, 9], // F#6
      ],
      triggerSteps: [0, 10],
      gateSteps: 7.2,
      adsr: { attackS: 0.02, decayS: 0.35, sustain: 0.52, releaseS: 0.25 },
      cutoffIntroHz: 720,
      cutoffHookHz: 2250,
      level: 0.27,
    },
    lead: {
      timbre: 'airy_flute',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [4, -1, 6, 7, -1, 6, 4, 2, -1, 3, 4, -1, 2, 1, 0, -1],
      gateSteps: 1.5,
      adsr: { attackS: 0.02, decayS: 0.16, sustain: 0.58, releaseS: 0.18 },
      delayMix: 0.34,
      level: 0.21,
    },
  },

  // 15: Indie Synthwave / Darkwave (Gap 3 candidate: Indie/Alternativ melancolic)
  {
    slug: '15-amurg-magnetic-indie',
    fileName: '15-amurg-magnetic-indie.wav',
    genre: 'indie_alternativ',
    moodHint: 'melancolic',
    durationSec: 20,
    hookStartS: 3.5,
    hookEndS: 17.8,
    bpm: 104,
    swing: 0.05,
    rootMidi: 28, // E1 = 41.20 Hz
    kick: {
      pattern: [1, 0, 0, 0, 0.9, 0, 0, 0, 1, 0, 0.72, 0, 0.9, 0, 0, 0],
      startHz: 148,
      endHz: 51,
      pitchDecayS: 0.044,
      ampDecayS: 0.2,
      drive: 1.5,
      level: 0.87,
    },
    snare: {
      pattern: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0.22],
      toneHz: 185,
      decayS: 0.17,
      layeredClap: false,
      level: 0.42,
    },
    hat: {
      pattern: [0.75, 0.45, 0.85, 0.45, 0.75, 0.45, 0.85, 0.45, 0.75, 0.45, 0.85, 0.45, 0.75, 0.45, 0.9, 0.5],
      openSteps: [6, 14],
      ratchetSteps: [],
      decayClosedS: 0.03,
      decayOpenS: 0.17,
      level: 0.16,
    },
    bass: {
      style: 'acid_sub',
      notes: [
        // Warm analog 8th/16th synth-indie pulse: Em -> C -> G -> D
        { step: 0, durSteps: 1.6, semitone: 0, accent: 1.04 },
        { step: 2, durSteps: 1.6, semitone: 12, accent: 0.9 },
        { step: 4, durSteps: 1.6, semitone: 0, accent: 0.98 },
        { step: 6, durSteps: 1.6, semitone: 7, accent: 0.94 },
        { step: 8, durSteps: 1.6, semitone: 8, accent: 1.05 }, // C2 = 65.4 Hz
        { step: 10, durSteps: 1.6, semitone: 8, accent: 0.9 },
        { step: 12, durSteps: 1.6, semitone: 8, accent: 0.96 },
        { step: 14, durSteps: 1.6, semitone: 10, accent: 0.94 },
        { step: 16, durSteps: 1.6, semitone: 3, accent: 1.05 }, // G1 = 49.0 Hz
        { step: 18, durSteps: 1.6, semitone: 15, accent: 0.88 },
        { step: 20, durSteps: 1.6, semitone: 3, accent: 0.96 },
        { step: 22, durSteps: 1.6, semitone: 7, accent: 0.92 },
        { step: 24, durSteps: 1.6, semitone: 10, accent: 1.04 }, // D2 = 73.4 Hz
        { step: 26, durSteps: 1.6, semitone: 10, accent: 0.9 },
        { step: 28, durSteps: 1.6, semitone: 7, accent: 0.96 },
        { step: 30, durSteps: 1.6, semitone: 2, accent: 0.94 },
      ],
      cutoffHz: 230,
      resonance: 1.35,
      adsr: { attackS: 0.005, decayS: 0.12, sustain: 0.5, releaseS: 0.06 },
      sidechainDepth: 0.62,
      level: 0.82,
    },
    chords: {
      timbre: 'poly_saw',
      progression: [
        [0, 3, 7, 11], // Em(add9/maj7)
        [8, 12, 15, 19], // Cmaj7
        [3, 7, 10, 14], // Gmaj7
        [10, 14, 17, 21], // D6
      ],
      triggerSteps: [0, 8],
      gateSteps: 7.6,
      adsr: { attackS: 0.06, decayS: 0.3, sustain: 0.66, releaseS: 0.28 },
      cutoffIntroHz: 680,
      cutoffHookHz: 2350,
      level: 0.26,
    },
    lead: {
      timbre: 'saw_lead',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [7, 6, 4, -1, 2, 4, 5, -1, 4, 2, 0, -1, 2, 4, 7, -1],
      gateSteps: 1.35,
      adsr: { attackS: 0.01, decayS: 0.16, sustain: 0.48, releaseS: 0.16 },
      delayMix: 0.35,
      level: 0.21,
    },
  },

  // 16: Drum & Bass (174 BPM two-step breakbeat + deep modulated Reese sub-bass)
  {
    slug: '16-frecventa-dnb',
    fileName: '16-frecventa-dnb.wav',
    genre: 'drum_and_bass',
    moodHint: 'energic',
    durationSec: 20,
    hookStartS: 3.4,
    hookEndS: 17.9,
    bpm: 174,
    swing: 0.02,
    rootMidi: 29, // F1 = 43.65 Hz
    kick: {
      // Classic 2-step DnB breakbeat kick: beat 1 (step 0) and beat 3.5 (step 10)
      pattern: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0.96, 0, 0, 0, 0, 0],
      startHz: 175,
      endHz: 52,
      pitchDecayS: 0.04,
      ampDecayS: 0.16,
      drive: 1.85,
      level: 0.91,
    },
    snare: {
      // Classic DnB snare on beat 2 (step 4) and beat 4 (step 12) + ghost shuffle (7, 9, 15)
      pattern: [0, 0, 0, 0, 1, 0, 0, 0.28, 0, 0.32, 0, 0, 1, 0, 0, 0.25],
      toneHz: 225,
      decayS: 0.1,
      layeredClap: false,
      level: 0.46,
    },
    hat: {
      pattern: [0.85, 0.55, 0.9, 0.6, 0.8, 0.55, 0.92, 0.65, 0.85, 0.6, 0.9, 0.55, 0.8, 0.6, 0.95, 0.7],
      openSteps: [2, 10],
      ratchetSteps: [],
      decayClosedS: 0.022,
      decayOpenS: 0.11,
      level: 0.19,
    },
    bass: {
      style: 'reese',
      notes: [
        { step: 0, durSteps: 3.8, semitone: 0, accent: 1.1 },
        { step: 6, durSteps: 2.6, semitone: 3, glideFromSemitone: 0, glideFraction: 0.25, accent: 1.02 },
        { step: 10, durSteps: 3.8, semitone: 7, glideFromSemitone: 3, glideFraction: 0.22, accent: 1.08 },
        { step: 16, durSteps: 3.8, semitone: 8, accent: 1.1 },
        { step: 22, durSteps: 2.6, semitone: 5, glideFromSemitone: 8, glideFraction: 0.25, accent: 1.02 },
        { step: 26, durSteps: 3.8, semitone: 3, glideFromSemitone: 5, glideFraction: 0.25, accent: 1.06 },
      ],
      cutoffHz: 225,
      resonance: 1.5,
      adsr: { attackS: 0.006, decayS: 0.22, sustain: 0.26, releaseS: 0.06 },
      sidechainDepth: 0.75,
      level: 0.9,
    },
    chords: {
      timbre: 'warm_pad',
      progression: [
        [0, 3, 7, 10, 14], // Fm9
        [3, 7, 10, 14], // Abmaj7
        [8, 12, 15, 19], // Dbmaj7
        [7, 10, 14, 17], // Cm7
      ],
      triggerSteps: [0],
      gateSteps: 15.5,
      adsr: { attackS: 0.09, decayS: 0.35, sustain: 0.72, releaseS: 0.3 },
      cutoffIntroHz: 740,
      cutoffHookHz: 2500,
      level: 0.24,
    },
    lead: {
      timbre: 'resonant_arp',
      scale: [0, 2, 3, 5, 7, 8, 10, 12, 14, 15],
      motif: [0, 2, 4, 7, 4, 2, 8, 7, 4, 2, 7, 9, 7, 5, 4, 2],
      gateSteps: 0.85,
      adsr: { attackS: 0.003, decayS: 0.09, sustain: 0.26, releaseS: 0.09 },
      delayMix: 0.34,
      level: 0.21,
    },
  },
];

/**
 * Exported manifest of all 16 deterministic seed audio tracks, ready for import
 * by `seed/seed-db.ts` and tests.
 */
export const SEED_AUDIO_FILES: SeedAudioFile[] = TRACK_PROFILES.map((p) => ({
  slug: p.slug,
  fileName: p.fileName,
  genre: p.genre,
  moodHint: p.moodHint,
  durationSec: p.durationSec,
  hookStartS: p.hookStartS,
  hookEndS: p.hookEndS,
}));

/* -------------------------------------------------------------------------- */
/* Seeded PRNG & DSP primitives                                               */
/* -------------------------------------------------------------------------- */

const GLOBAL_PRNG_SEED = 0x4853_2026; // 'HS' 2026

function fnv1a32(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministic Mulberry32 PRNG returning floats in [0, 1). */
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** Band-limited PolyBLEP residual for anti-aliased sawtooth/pulse waveforms. */
function polyBlep(phase: number, dt: number): number {
  if (dt <= 0) {
    return 0;
  }
  if (phase < dt) {
    const x = phase / dt;
    return x + x - x * x - 1;
  }
  if (phase > 1 - dt) {
    const x = (phase - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

function oscSaw(phase: number, dt: number): number {
  return 2 * phase - 1 - polyBlep(phase, dt);
}

function oscPulse(phase: number, dt: number, duty: number): number {
  let v = phase < duty ? 1 : -1;
  v += polyBlep(phase, dt);
  let shifted = phase + 1 - duty;
  if (shifted >= 1) {
    shifted -= 1;
  }
  v -= polyBlep(shifted, dt);
  return v;
}

function oscTriangle(phase: number): number {
  return 1 - 4 * Math.abs(phase - 0.5);
}

function levelDuringAdsrGate(t: number, att: number, dec: number, sustain: number): number {
  if (t < att) {
    return t / att;
  }
  const decAge = t - att;
  if (decAge < dec) {
    return 1 - (1 - sustain) * (decAge / dec);
  }
  return sustain;
}

/** Continuous click-free ADSR envelope with smooth quadratic release tail. */
function evaluateAdsr(ageS: number, gateS: number, adsr: AdsrParams): number {
  if (ageS < 0) {
    return 0;
  }
  const att = adsr.attackS > 0.0015 ? adsr.attackS : 0.0015;
  const dec = adsr.decayS > 0.002 ? adsr.decayS : 0.002;
  const rel = adsr.releaseS > 0.003 ? adsr.releaseS : 0.003;

  if (ageS <= gateS) {
    return levelDuringAdsrGate(ageS, att, dec, adsr.sustain);
  }
  const relAge = ageS - gateS;
  if (relAge >= rel) {
    return 0;
  }
  const releaseStartLevel = levelDuringAdsrGate(gateS, att, dec, adsr.sustain);
  const norm = 1 - relAge / rel;
  return releaseStartLevel * norm * norm;
}

/**
 * Cytomic trapezoidal-integrated State Variable Filter (unconditionally stable).
 * Coefficient updates occur every 64 samples for speed and smooth modulation.
 */
class StateVariableFilter {
  private ic1eq = 0;
  private ic2eq = 0;
  private a1 = 0;
  private a2 = 0;
  private a3 = 0;
  private k = 1;

  public setParams(cutoffHz: number, resonanceQ: number): void {
    const fc = clamp(cutoffHz, 24, 18_000);
    const q = clamp(resonanceQ, 0.5, 8.0);
    const g = Math.tan((Math.PI * fc) / SAMPLE_RATE);
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }

  public processLowPass(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v2;
  }

  public processBandPass(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v1;
  }

  public processHighPass(v0: number): number {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    return v0 - this.k * v1 - v2;
  }
}

/* -------------------------------------------------------------------------- */
/* Arrangement & stem synthesis                                               */
/* -------------------------------------------------------------------------- */

function stepToTimeSec(globalStep: number, stepSec: number, swing: number): number {
  const wholeStep = Math.floor(globalStep);
  const frac = globalStep - wholeStep;
  const swingOffset = wholeStep % 2 === 1 ? swing * stepSec : 0;
  return globalStep * stepSec + swingOffset * (1 - frac);
}

/** Smooth section energy multiplier favoring the hook window (3s-18s). */
function hookSectionGain(timeS: number, hookStartS: number, hookEndS: number, introFloor: number, outroFloor: number): number {
  const rampInS = 0.25;
  const rampOutS = 0.45;
  if (timeS < hookStartS - rampInS) {
    const introProgress = clamp(timeS / Math.max(hookStartS - rampInS, 0.5), 0, 1);
    return introFloor + 0.15 * (1 - introFloor) * introProgress;
  }
  if (timeS < hookStartS) {
    const u = (timeS - (hookStartS - rampInS)) / rampInS;
    const base = introFloor + 0.15 * (1 - introFloor);
    return base + (1 - base) * (u * u * (3 - 2 * u));
  }
  if (timeS <= hookEndS) {
    return 1.0;
  }
  if (timeS < hookEndS + rampOutS) {
    const u = (timeS - hookEndS) / rampOutS;
    return 1.0 - (1.0 - outroFloor) * (u * u * (3 - 2 * u));
  }
  return outroFloor;
}

function renderKickHit(
  kickBuf: Float32Array,
  duckBuf: Float32Array,
  startFrame: number,
  velocity: number,
  kick: TrackProfile['kick'],
  sidechainDepth: number,
): void {
  const totalDurS = kick.ampDecayS + 0.07;
  const lenFrames = Math.min(Math.ceil(totalDurS * SAMPLE_RATE), TOTAL_FRAMES - startFrame);
  if (lenFrames <= 0) {
    return;
  }

  let phase = 0;
  const driveNorm = Math.tanh(kick.drive);
  const duckRecoverS = Math.min(kick.ampDecayS * 0.85, 0.15);
  const duckFrames = Math.min(Math.ceil(duckRecoverS * SAMPLE_RATE), TOTAL_FRAMES - startFrame);

  for (let i = 0; i < lenFrames; i++) {
    const t = i / SAMPLE_RATE;
    const freq = kick.endHz + (kick.startHz - kick.endHz) * Math.exp(-t / kick.pitchDecayS);
    phase += freq / SAMPLE_RATE;
    if (phase >= 1) {
      phase -= 1;
    }

    const attackEnv = t < 0.0025 ? t / 0.0025 : 1.0;
    const bodyEnv = Math.exp(-t / (kick.ampDecayS * 0.52));
    // Fundamental + controlled 2nd harmonic punch in 45-160 Hz + brief transient click
    const fundamental = Math.sin(2 * Math.PI * phase);
    const secondHarm = 0.22 * Math.sin(4 * Math.PI * phase) * Math.exp(-t / 0.055);
    const transientClick = t < 0.008 ? 0.28 * Math.sin(2 * Math.PI * 1150 * t) * (1 - t / 0.008) : 0;

    const raw = (fundamental + secondHarm + transientClick) * attackEnv * bodyEnv;
    const saturated = (Math.tanh(raw * kick.drive) / driveNorm) * velocity * kick.level;
    const idx = startFrame + i;
    kickBuf[idx] = (kickBuf[idx] ?? 0) + saturated;
  }

  for (let i = 0; i < duckFrames; i++) {
    const u = i / duckFrames;
    // Fast 4ms duck attack, smooth quadratic recovery
    const duckCurve = u < 0.04 ? 1 - sidechainDepth * velocity * (u / 0.04) : 1 - sidechainDepth * velocity * (1 - u) * (1 - u);
    const idx = startFrame + i;
    const current = duckBuf[idx] ?? 1;
    if (duckCurve < current) {
      duckBuf[idx] = duckCurve;
    }
  }
}

function renderSnareHit(
  percL: Float32Array,
  percR: Float32Array,
  startFrame: number,
  velocity: number,
  snare: TrackProfile['snare'],
  prng: () => number,
): void {
  const durS = snare.decayS + 0.08;
  const lenFrames = Math.min(Math.ceil(durS * SAMPLE_RATE), TOTAL_FRAMES - startFrame);
  if (lenFrames <= 0) {
    return;
  }

  const bpL = new StateVariableFilter();
  const bpR = new StateVariableFilter();
  bpL.setParams(snare.layeredClap ? 1650 : 2100, snare.layeredClap ? 1.35 : 0.95);
  bpR.setParams(snare.layeredClap ? 1850 : 2350, snare.layeredClap ? 1.35 : 0.95);

  let tonePhase = 0;
  for (let i = 0; i < lenFrames; i++) {
    const t = i / SAMPLE_RATE;
    const bodyFreq = snare.toneHz * (1 + 0.45 * Math.exp(-t / 0.018));
    tonePhase += bodyFreq / SAMPLE_RATE;
    const body = Math.sin(2 * Math.PI * tonePhase) * Math.exp(-t / 0.045) * 0.52;

    // Clap multi-burst micro-envelope vs crisp single-hit snare noise
    let noiseEnv = Math.exp(-t / (snare.decayS * 0.55));
    if (snare.layeredClap && t < 0.026) {
      const burst = Math.sin(2 * Math.PI * 115 * t);
      noiseEnv *= 0.65 + 0.35 * Math.abs(burst);
    }

    const n1 = prng() * 2 - 1;
    const n2 = prng() * 2 - 1;
    const sL = (body + bpL.processBandPass(n1) * noiseEnv * 0.95) * velocity * snare.level;
    const sR = (body + bpR.processBandPass(n2) * noiseEnv * 0.95) * velocity * snare.level;
    const idx = startFrame + i;
    percL[idx] = (percL[idx] ?? 0) + sL;
    percR[idx] = (percR[idx] ?? 0) + sR;
  }
}

function renderHatHit(
  percL: Float32Array,
  percR: Float32Array,
  startFrame: number,
  velocity: number,
  decayS: number,
  level: number,
  pan: number,
  prng: () => number,
): void {
  const lenFrames = Math.min(Math.ceil(decayS * 2.4 * SAMPLE_RATE), TOTAL_FRAMES - startFrame);
  if (lenFrames <= 0) {
    return;
  }

  const hp = new StateVariableFilter();
  hp.setParams(6800, 1.15);
  const gainL = Math.cos(((pan + 1) * Math.PI) / 4);
  const gainR = Math.sin(((pan + 1) * Math.PI) / 4);

  let metalPhaseA = prng();
  let metalPhaseB = prng();

  for (let i = 0; i < lenFrames; i++) {
    const t = i / SAMPLE_RATE;
    metalPhaseA = (metalPhaseA + 3520 / SAMPLE_RATE) % 1;
    metalPhaseB = (metalPhaseB + 5190 / SAMPLE_RATE) % 1;
    const metallic = ((metalPhaseA < 0.5 ? 1 : -1) ^ (metalPhaseB < 0.5 ? 1 : -1)) * 0.18;
    const noise = prng() * 2 - 1;
    const env = (t < 0.0015 ? t / 0.0015 : 1) * Math.exp(-t / (decayS * 0.42));
    const sig = hp.processHighPass(noise * 0.85 + metallic) * env * velocity * level;

    const idx = startFrame + i;
    percL[idx] = (percL[idx] ?? 0) + sig * gainL;
    percR[idx] = (percR[idx] ?? 0) + sig * gainR;
  }
}

function renderBassStem(
  bassBuf: Float32Array,
  duckBuf: Float32Array,
  profile: TrackProfile,
  stepSec: number,
): void {
  const loopSteps = 32;
  const totalSteps = Math.ceil(DURATION_SEC / stepSec) + 2;
  const numLoops = Math.ceil(totalSteps / loopSteps);

  let phase1 = 0;
  let phase2 = 0.25;
  let phaseSub = 0;

  for (let loopIdx = 0; loopIdx < numLoops; loopIdx++) {
    const baseStep = loopIdx * loopSteps;
    for (const note of profile.bass.notes) {
      const absStep = baseStep + note.step;
      const startS = stepToTimeSec(absStep, stepSec, profile.swing);
      if (startS >= DURATION_SEC) {
        continue;
      }

      const gateS = note.durSteps * stepSec;
      const totalS = gateS + profile.bass.adsr.releaseS + 0.02;
      const startFrame = Math.max(0, Math.floor(startS * SAMPLE_RATE));
      const endFrame = Math.min(TOTAL_FRAMES, Math.ceil((startS + totalS) * SAMPLE_RATE));

      const targetMidi = profile.rootMidi + note.semitone;
      const startMidi =
        note.glideFromSemitone !== undefined ? profile.rootMidi + note.glideFromSemitone : targetMidi;
      const glideDurS = Math.max(0.015, gateS * (note.glideFraction ?? 0.25));
      const accent = note.accent ?? 1.0;

      // Reset sub phase gently on non-gliding attacks for consistent punch
      if (note.glideFromSemitone === undefined) {
        phaseSub = 0;
      }

      for (let idx = startFrame; idx < endFrame; idx++) {
        const t = idx / SAMPLE_RATE;
        const ageS = t - startS;
        const env = evaluateAdsr(ageS, gateS, profile.bass.adsr);
        if (env <= 0.0001) {
          continue;
        }

        let currentMidi = targetMidi;
        if (startMidi !== targetMidi && ageS < glideDurS) {
          const u = clamp(ageS / glideDurS, 0, 1);
          const smooth = u * u * (3 - 2 * u);
          currentMidi = startMidi + (targetMidi - startMidi) * smooth;
        }

        const freq = midiToHz(currentMidi);
        const dt = freq / SAMPLE_RATE;
        phaseSub = (phaseSub + dt) % 1;
        phase1 = (phase1 + dt) % 1;

        let sample = 0;
        switch (profile.bass.style) {
          case 'sub_glide': {
            // Pure phase-locked sub fundamental (41-100 Hz) + warm saturated 2nd & 3rd harmonics (82-220 Hz)
            const sub = Math.sin(2 * Math.PI * phaseSub);
            const h2 = 0.36 * Math.sin(4 * Math.PI * phaseSub);
            const h3 = 0.16 * oscTriangle(phase1);
            sample = Math.tanh((sub + h2 + h3) * 1.55);
            break;
          }
          case 'reese': {
            // Dual detuned band-limited saws + solid sine sub anchor
            const dt2 = (freq * 1.009) / SAMPLE_RATE;
            phase2 = (phase2 + dt2) % 1;
            const sub = 0.68 * Math.sin(2 * Math.PI * phaseSub);
            const saws = 0.38 * (oscSaw(phase1, dt) + oscSaw(phase2, dt2));
            sample = Math.tanh((sub + saws) * 1.35);
            break;
          }
          case 'pluck_bass': {
            // Plucky electric/upright bass with decaying upper harmonics (90-220 Hz)
            const pluckBright = Math.exp(-ageS / 0.09);
            const sub = 0.62 * Math.sin(2 * Math.PI * phaseSub);
            const body = 0.42 * oscSaw(phase1, dt) * (0.35 + 0.65 * pluckBright);
            sample = Math.tanh((sub + body) * 1.4);
            break;
          }
          case 'acid_sub': {
            // Punchy saw/pulse hybrid + sub anchor
            const sub = 0.58 * Math.sin(2 * Math.PI * phaseSub);
            const acid = 0.48 * (0.6 * oscSaw(phase1, dt) + 0.4 * oscPulse(phase1, dt, 0.38));
            sample = Math.tanh((sub + acid) * 1.5);
            break;
          }
          case 'dub_sub': {
            // Deep warm dub sine + soft triangle 2nd harmonic
            const sub = 0.78 * Math.sin(2 * Math.PI * phaseSub);
            const warm = 0.3 * oscTriangle((phase1 * 2) % 1);
            sample = Math.tanh((sub + warm) * 1.35);
            break;
          }
          case 'overdrive_rock': {
            // Picked rock/metal bass with strong 2nd & 3rd harmonics + sub body
            const sub = 0.55 * Math.sin(2 * Math.PI * phaseSub);
            const grit = 0.55 * oscSaw(phase1, dt) + 0.25 * oscPulse((phase1 * 2) % 1, dt * 2, 0.45);
            sample = Math.tanh((sub + grit) * 1.95);
            break;
          }
          case 'house_bounce': {
            // FM-tinged punchy club bass
            const fmMod = 0.75 * Math.exp(-ageS / 0.075) * Math.sin(4 * Math.PI * phase1);
            const sub = 0.65 * Math.sin(2 * Math.PI * phaseSub + fmMod);
            const punch = 0.35 * oscPulse(phase1, dt, 0.48);
            sample = Math.tanh((sub + punch) * 1.45);
            break;
          }
        }

        const sectionMult = hookSectionGain(t, profile.hookStartS, profile.hookEndS, 0.58, 0.62);
        bassBuf[idx] = (bassBuf[idx] ?? 0) + sample * env * accent * profile.bass.level * sectionMult;
      }
    }
  }

  // Filter bass stem through SVF low-pass (concentrating energy cleanly in 40-220 Hz) and apply kick sidechain
  const svf = new StateVariableFilter();
  svf.setParams(profile.bass.cutoffHz, profile.bass.resonance);
  for (let i = 0; i < TOTAL_FRAMES; i++) {
    if ((i & 63) === 0) {
      const t = i / SAMPLE_RATE;
      const hookOpen = hookSectionGain(t, profile.hookStartS, profile.hookEndS, 0.78, 0.8);
      svf.setParams(profile.bass.cutoffHz * hookOpen, profile.bass.resonance);
    }
    const filtered = svf.processLowPass(bassBuf[i] ?? 0);
    bassBuf[i] = filtered * (duckBuf[i] ?? 1);
  }
}

function renderChordsStem(
  harmL: Float32Array,
  harmR: Float32Array,
  duckBuf: Float32Array,
  profile: TrackProfile,
  stepSec: number,
): void {
  const stepsPerBar = 16;
  const totalBars = Math.ceil(DURATION_SEC / (stepsPerBar * stepSec)) + 1;
  const chordBaseMidi = profile.rootMidi + 24; // Octave 3-4 (~165-660 Hz, clear of 40-180 Hz sub band)

  const chordL = new Float32Array(TOTAL_FRAMES);
  const chordR = new Float32Array(TOTAL_FRAMES);

  for (let bar = 0; bar < totalBars; bar++) {
    const chord = profile.chords.progression[bar % profile.chords.progression.length] ?? [0, 3, 7];
    for (const trigStep of profile.chords.triggerSteps) {
      const absStep = bar * stepsPerBar + trigStep;
      const startS = stepToTimeSec(absStep, stepSec, profile.swing);
      if (startS >= DURATION_SEC) {
        continue;
      }

      const gateS = profile.chords.gateSteps * stepSec;
      const totalS = gateS + profile.chords.adsr.releaseS + 0.02;
      const startFrame = Math.max(0, Math.floor(startS * SAMPLE_RATE));
      const endFrame = Math.min(TOTAL_FRAMES, Math.ceil((startS + totalS) * SAMPLE_RATE));
      const voiceScale = 1 / Math.sqrt(Math.max(chord.length, 1));

      for (let vIdx = 0; vIdx < chord.length; vIdx++) {
        const semi = chord[vIdx] ?? 0;
        const freq = midiToHz(chordBaseMidi + semi);
        const dtL = (freq * 0.9975) / SAMPLE_RATE;
        const dtR = (freq * 1.0025) / SAMPLE_RATE;
        let pL = (vIdx * 0.19) % 1;
        let pR = (vIdx * 0.19 + 0.37) % 1;
        const pan = chord.length > 1 ? ((vIdx / (chord.length - 1)) * 2 - 1) * 0.45 : 0;
        const gL = (1 - pan * 0.35) * voiceScale;
        const gR = (1 + pan * 0.35) * voiceScale;

        for (let idx = startFrame; idx < endFrame; idx++) {
          const ageS = idx / SAMPLE_RATE - startS;
          const env = evaluateAdsr(ageS, gateS, profile.chords.adsr);
          if (env <= 0.0001) {
            continue;
          }

          pL = (pL + dtL) % 1;
          pR = (pR + dtR) % 1;

          let sigL = 0;
          let sigR = 0;
          switch (profile.chords.timbre) {
            case 'electric_piano': {
              const tineDecay = Math.exp(-ageS / 0.18);
              const modL = 0.65 * tineDecay * Math.sin(2 * Math.PI * pL * 3);
              const modR = 0.65 * tineDecay * Math.sin(2 * Math.PI * pR * 3);
              sigL = Math.sin(2 * Math.PI * pL + modL);
              sigR = Math.sin(2 * Math.PI * pR + modR);
              break;
            }
            case 'warm_pad': {
              sigL = 0.55 * oscSaw(pL, dtL) + 0.45 * oscTriangle(pL);
              sigR = 0.55 * oscSaw(pR, dtR) + 0.45 * oscTriangle(pR);
              break;
            }
            case 'poly_saw': {
              sigL = 0.7 * oscSaw(pL, dtL) + 0.3 * oscPulse(pL, dtL, 0.52);
              sigR = 0.7 * oscSaw(pR, dtR) + 0.3 * oscPulse(pR, dtR, 0.48);
              break;
            }
            case 'organ_stab': {
              sigL = 0.55 * Math.sin(2 * Math.PI * pL) + 0.3 * Math.sin(4 * Math.PI * pL) + 0.22 * Math.sin(6 * Math.PI * pL);
              sigR = 0.55 * Math.sin(2 * Math.PI * pR) + 0.3 * Math.sin(4 * Math.PI * pR) + 0.22 * Math.sin(6 * Math.PI * pR);
              break;
            }
            case 'power_chord': {
              sigL = Math.tanh(2.1 * (0.65 * oscSaw(pL, dtL) + 0.35 * oscPulse(pL, dtL, 0.42)));
              sigR = Math.tanh(2.1 * (0.65 * oscSaw(pR, dtR) + 0.35 * oscPulse(pR, dtR, 0.58)));
              break;
            }
            case 'dark_strings': {
              sigL = 0.6 * oscSaw(pL, dtL) + 0.4 * oscPulse(pL, dtL, 0.3);
              sigR = 0.6 * oscSaw(pR, dtR) + 0.4 * oscPulse(pR, dtR, 0.7);
              break;
            }
          }

          const gain = env * profile.chords.level;
          chordL[idx] = (chordL[idx] ?? 0) + sigL * gain * gL;
          chordR[idx] = (chordR[idx] ?? 0) + sigR * gain * gR;
        }
      }
    }
  }

  // Automated low-pass filter opening dramatically for the hook (3s-18s) + light kick sidechain
  const filterL = new StateVariableFilter();
  const filterR = new StateVariableFilter();
  const hpL = new StateVariableFilter();
  const hpR = new StateVariableFilter();
  hpL.setParams(190, 0.71);
  hpR.setParams(190, 0.71);

  for (let i = 0; i < TOTAL_FRAMES; i++) {
    if ((i & 63) === 0) {
      const t = i / SAMPLE_RATE;
      const hookLift = hookSectionGain(t, profile.hookStartS, profile.hookEndS, 0.0, 0.2);
      const cutoff = profile.chords.cutoffIntroHz + (profile.chords.cutoffHookHz - profile.chords.cutoffIntroHz) * hookLift;
      filterL.setParams(cutoff, 0.95);
      filterR.setParams(cutoff, 0.95);
    }
    // Keep chords high-passed above 190 Hz so 40-180 Hz stays 100% crisp for kick + bass
    const duck = 0.45 + 0.55 * (duckBuf[i] ?? 1);
    harmL[i] = (harmL[i] ?? 0) + hpL.processHighPass(filterL.processLowPass(chordL[i] ?? 0)) * duck;
    harmR[i] = (harmR[i] ?? 0) + hpR.processHighPass(filterR.processLowPass(chordR[i] ?? 0)) * duck;
  }
}

function renderLeadStem(
  harmL: Float32Array,
  harmR: Float32Array,
  profile: TrackProfile,
  stepSec: number,
  prng: () => number,
): void {
  const totalSteps = Math.ceil(DURATION_SEC / stepSec);
  const leadBaseMidi = profile.rootMidi + 36; // Octave 4-5 (~260-1100 Hz)
  const leadDryL = new Float32Array(TOTAL_FRAMES);
  const leadDryR = new Float32Array(TOTAL_FRAMES);

  for (let step = 0; step < totalSteps; step++) {
    const startS = stepToTimeSec(step, stepSec, profile.swing);
    if (startS >= DURATION_SEC - 0.15) {
      break;
    }

    const inHook = startS >= profile.hookStartS - 0.05 && startS <= profile.hookEndS;
    // In intro/outro play a sparser atmospheric tease (every 4th motif note)
    if (!inHook && step % 4 !== 0) {
      continue;
    }

    let degree = profile.lead.motif[step % profile.lead.motif.length] ?? -1;
    if (degree < 0) {
      continue;
    }

    // Subtle deterministic variation on alternate 2-bar phrases
    if (inHook && Math.floor(step / 16) % 2 === 1 && step % 8 === 6) {
      const shift = prng() > 0.5 ? 1 : -1;
      degree = clamp(degree + shift, 0, profile.lead.scale.length - 1);
    }

    const semitone = profile.lead.scale[degree] ?? 0;
    const freq = midiToHz(leadBaseMidi + semitone);
    const gateS = profile.lead.gateSteps * stepSec;
    const totalS = gateS + profile.lead.adsr.releaseS + 0.02;
    const startFrame = Math.max(0, Math.floor(startS * SAMPLE_RATE));
    const endFrame = Math.min(TOTAL_FRAMES, Math.ceil((startS + totalS) * SAMPLE_RATE));

    const sectionAmp = inHook ? 1.0 : 0.42;
    const pan = ((step % 5) - 2) * 0.18;
    const gL = 1 - pan * 0.4;
    const gR = 1 + pan * 0.4;
    let phase = 0;
    let modPhase = 0;

    const noteFilter = new StateVariableFilter();
    noteFilter.setParams(Math.min(freq * 4.5, 4200), profile.lead.timbre === 'resonant_arp' ? 2.2 : 1.0);

    for (let idx = startFrame; idx < endFrame; idx++) {
      const ageS = idx / SAMPLE_RATE - startS;
      const env = evaluateAdsr(ageS, gateS, profile.lead.adsr);
      if (env <= 0.0001) {
        continue;
      }

      // Gentle vibrato after 80 ms on sustained reed/flute/saw leads
      const vibrato =
        profile.lead.timbre === 'reed_modal' || profile.lead.timbre === 'airy_flute'
          ? 1 + 0.0055 * Math.min(ageS / 0.09, 1) * Math.sin(2 * Math.PI * 5.6 * ageS)
          : 1;
      const dt = (freq * vibrato) / SAMPLE_RATE;
      phase = (phase + dt) % 1;

      let raw = 0;
      switch (profile.lead.timbre) {
        case 'fm_bell': {
          modPhase = (modPhase + dt * 2.0) % 1;
          const fmIndex = 1.6 * Math.exp(-ageS / 0.14);
          raw = Math.sin(2 * Math.PI * phase + fmIndex * Math.sin(2 * Math.PI * modPhase));
          break;
        }
        case 'pluck': {
          const cutSweep = freq * (1.5 + 4.0 * Math.exp(-ageS / 0.07));
          if ((idx & 31) === 0) {
            noteFilter.setParams(cutSweep, 1.25);
          }
          raw = noteFilter.processLowPass(0.65 * oscSaw(phase, dt) + 0.35 * oscPulse(phase, dt, 0.35));
          break;
        }
        case 'reed_modal': {
          // Clarinet/accordion-like odd-harmonic pulse + warm nasal formant filter
          raw = noteFilter.processLowPass(0.65 * oscPulse(phase, dt, 0.46) + 0.35 * oscSaw(phase, dt));
          break;
        }
        case 'airy_flute': {
          const breath = (prng() * 2 - 1) * 0.08 * Math.exp(-ageS / 0.08);
          raw = 0.78 * Math.sin(2 * Math.PI * phase) + 0.22 * oscTriangle(phase) + breath;
          break;
        }
        case 'saw_lead': {
          modPhase = (modPhase + dt * 1.006) % 1;
          raw = noteFilter.processLowPass(0.5 * (oscSaw(phase, dt) + oscSaw(modPhase, dt * 1.006)));
          break;
        }
        case 'resonant_arp': {
          const cutSweep = freq * (1.4 + 4.8 * Math.exp(-ageS / 0.06));
          if ((idx & 15) === 0) {
            noteFilter.setParams(cutSweep, 2.3);
          }
          raw = noteFilter.processLowPass(oscSaw(phase, dt));
          break;
        }
      }

      const amp = raw * env * profile.lead.level * sectionAmp;
      leadDryL[idx] = (leadDryL[idx] ?? 0) + amp * gL;
      leadDryR[idx] = (leadDryR[idx] ?? 0) + amp * gR;
    }
  }

  // Dotted-8th (3 * 16th-step) stereo ping-pong echo delay
  const delayFrames = Math.max(1, Math.min(Math.round(3 * stepSec * SAMPLE_RATE), SAMPLE_RATE));
  const delBufL = new Float32Array(delayFrames);
  const delBufR = new Float32Array(delayFrames);
  const feedback = 0.36;
  const wet = profile.lead.delayMix;
  let ptr = 0;

  for (let i = 0; i < TOTAL_FRAMES; i++) {
    const dL = leadDryL[i] ?? 0;
    const dR = leadDryR[i] ?? 0;
    const tapL = delBufL[ptr] ?? 0;
    const tapR = delBufR[ptr] ?? 0;

    // Cross-feed L -> R and R -> L for stereo ping-pong depth
    delBufL[ptr] = dL + tapR * feedback;
    delBufR[ptr] = dR + tapL * feedback;
    ptr++;
    if (ptr >= delayFrames) {
      ptr = 0;
    }

    harmL[i] = (harmL[i] ?? 0) + dL + tapL * wet;
    harmR[i] = (harmR[i] ?? 0) + dR + tapR * wet;
  }
}

function renderHookTransitionRiser(
  percL: Float32Array,
  percR: Float32Array,
  hookStartS: number,
  prng: () => number,
): void {
  const riserDurS = 1.15;
  const startS = Math.max(0, hookStartS - riserDurS);
  const startFrame = Math.floor(startS * SAMPLE_RATE);
  const endFrame = Math.min(TOTAL_FRAMES, Math.floor(hookStartS * SAMPLE_RATE));
  if (endFrame <= startFrame) {
    return;
  }

  const bpL = new StateVariableFilter();
  const bpR = new StateVariableFilter();

  for (let idx = startFrame; idx < endFrame; idx++) {
    const u = (idx - startFrame) / (endFrame - startFrame);
    if ((idx & 63) === 0) {
      const sweepHz = 450 + 3800 * u * u;
      bpL.setParams(sweepHz, 2.2);
      bpR.setParams(sweepHz * 1.06, 2.2);
    }
    const env = u * u * 0.16;
    percL[idx] = (percL[idx] ?? 0) + bpL.processBandPass(prng() * 2 - 1) * env;
    percR[idx] = (percR[idx] ?? 0) + bpR.processBandPass(prng() * 2 - 1) * env;
  }
}

/* -------------------------------------------------------------------------- */
/* Full track synthesis & WAV encoding                                        */
/* -------------------------------------------------------------------------- */

function synthesizeProfileToWavBuffer(profile: TrackProfile): { buffer: Buffer; peakDbfs: number } {
  const seed = (GLOBAL_PRNG_SEED ^ fnv1a32(profile.slug)) >>> 0;
  const prng = createPrng(seed);

  const stepSec = 60 / profile.bpm / 4; // 16th-note duration in seconds
  const totalSteps = Math.ceil(DURATION_SEC / stepSec);

  const kickStem = new Float32Array(TOTAL_FRAMES);
  const duckEnv = new Float32Array(TOTAL_FRAMES);
  duckEnv.fill(1.0);

  const bassStem = new Float32Array(TOTAL_FRAMES);
  const percL = new Float32Array(TOTAL_FRAMES);
  const percR = new Float32Array(TOTAL_FRAMES);
  const harmL = new Float32Array(TOTAL_FRAMES);
  const harmR = new Float32Array(TOTAL_FRAMES);

  const openSet = new Set(profile.hat.openSteps);
  const ratchetSet = new Set(profile.hat.ratchetSteps);

  // 1. Drums & Percussion (with intro build, hook full groove, outro release)
  for (let step = 0; step < totalSteps; step++) {
    const barStep = step % 16;
    const hitS = stepToTimeSec(step, stepSec, profile.swing);
    if (hitS >= DURATION_SEC - 0.08) {
      break;
    }

    const startFrame = Math.max(0, Math.floor(hitS * SAMPLE_RATE));
    const inIntro = hitS < profile.hookStartS - 0.04;
    const inOutro = hitS > profile.hookEndS;
    const preDropFill = hitS >= profile.hookStartS - 0.55 && hitS < profile.hookStartS - 0.02;

    // Kick
    const kickVel = profile.kick.pattern[barStep] ?? 0;
    if (kickVel > 0) {
      if (!inIntro || barStep === 0 || barStep === 8) {
        const mult = inIntro ? 0.56 : inOutro ? 0.68 : 1.0;
        renderKickHit(kickStem, duckEnv, startFrame, kickVel * mult, profile.kick, profile.bass.sidechainDepth);
      }
    }

    // Snare / Clap + pre-hook snare fill
    const snareVel = profile.snare.pattern[barStep] ?? 0;
    if (preDropFill && barStep % 2 === 0) {
      const fillRamp = clamp(1 - (profile.hookStartS - hitS) / 0.55, 0.35, 0.95);
      renderSnareHit(percL, percR, startFrame, fillRamp, profile.snare, prng);
    } else if (snareVel > 0 && !inIntro && (!inOutro || barStep === 4 || barStep === 8 || barStep === 12)) {
      const mult = inOutro ? 0.65 : 1.0;
      renderSnareHit(percL, percR, startFrame, snareVel * mult, profile.snare, prng);
    }

    // Hi-hats + triplet/32nd ratchet rolls
    const hatVel = profile.hat.pattern[barStep] ?? 0;
    if (hatVel > 0 && (!inIntro || barStep % 2 === 0)) {
      const isOpen = openSet.has(barStep) && !inIntro;
      const mult = inIntro ? 0.45 : inOutro ? 0.55 : 1.0;
      const pan = ((barStep % 3) - 1) * 0.22;

      if (!inIntro && !inOutro && ratchetSet.has(barStep)) {
        const subRolls = 3;
        for (let r = 0; r < subRolls; r++) {
          const rFrame = Math.min(TOTAL_FRAMES - 1, startFrame + Math.floor(((r * stepSec) / subRolls) * SAMPLE_RATE));
          renderHatHit(
            percL,
            percR,
            rFrame,
            hatVel * (0.72 + 0.12 * r),
            profile.hat.decayClosedS * 0.78,
            profile.hat.level,
            -pan,
            prng,
          );
        }
      } else {
        renderHatHit(
          percL,
          percR,
          startFrame,
          hatVel * mult,
          isOpen ? profile.hat.decayOpenS : profile.hat.decayClosedS,
          profile.hat.level,
          pan,
          prng,
        );
      }
    }
  }

  renderHookTransitionRiser(percL, percR, profile.hookStartS, prng);

  // 2. Bassline (40-180 Hz, mono centered, kick-sidechained)
  renderBassStem(bassStem, duckEnv, profile, stepSec);

  // 3. Harmonic Chords & Melodic Hook Lead
  renderChordsStem(harmL, harmR, duckEnv, profile, stepSec);
  renderLeadStem(harmL, harmR, profile, stepSec, prng);

  // 4. Master Mix, 18 Hz DC Blocker, Gentle Bus Glue, Click-Free Fade In/Out
  const mixL = new Float32Array(TOTAL_FRAMES);
  const mixR = new Float32Array(TOTAL_FRAMES);

  const dcR = 0.9975; // ~17.5 Hz 1-pole high-pass DC blocker (preserves 40-180 Hz at >99% amplitude)
  let prevInL = 0;
  let prevOutL = 0;
  let prevInR = 0;
  let prevOutR = 0;

  const busDrive = 1.28;
  const busDriveNorm = Math.tanh(busDrive);
  const fadeInFrames = Math.floor(0.015 * SAMPLE_RATE); // 15 ms cosine fade-in
  const fadeOutFrames = Math.floor(0.18 * SAMPLE_RATE); // 180 ms cosine fade-out
  const fadeOutStart = TOTAL_FRAMES - fadeOutFrames;

  let maxPeak = 0;

  for (let i = 0; i < TOTAL_FRAMES; i++) {
    const monoLow = (kickStem[i] ?? 0) + (bassStem[i] ?? 0);
    const rawL = monoLow + (percL[i] ?? 0) + (harmL[i] ?? 0);
    const rawR = monoLow + (percR[i] ?? 0) + (harmR[i] ?? 0);

    // DC blocker
    const dcOutL = rawL - prevInL + dcR * prevOutL;
    prevInL = rawL;
    prevOutL = dcOutL;

    const dcOutR = rawR - prevInR + dcR * prevOutR;
    prevInR = rawR;
    prevOutR = dcOutR;

    // Gentle master soft-knee saturation for musical crest factor
    let outL = Math.tanh(dcOutL * busDrive) / busDriveNorm;
    let outR = Math.tanh(dcOutR * busDrive) / busDriveNorm;

    // Smooth raised-cosine fade-in & fade-out
    if (i < fadeInFrames) {
      const fade = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInFrames));
      outL *= fade;
      outR *= fade;
    } else if (i >= fadeOutStart) {
      const rem = TOTAL_FRAMES - 1 - i;
      const fade = rem <= 0 ? 0 : 0.5 * (1 - Math.cos((Math.PI * rem) / fadeOutFrames));
      outL *= fade;
      outR *= fade;
    }

    mixL[i] = outL;
    mixR[i] = outR;

    const absL = Math.abs(outL);
    const absR = Math.abs(outR);
    if (absL > maxPeak) {
      maxPeak = absL;
    }
    if (absR > maxPeak) {
      maxPeak = absR;
    }
  }

  // 5. Peak Normalization to -1.0 dBFS without clipping & RIFF/WAVE PCM16 encoding
  const normGain = maxPeak > 1e-9 ? TARGET_PEAK_LINEAR / maxPeak : 1.0;

  const bytesPerSample = BIT_DEPTH / 8;
  const blockAlign = NUM_CHANNELS * bytesPerSample;
  const byteRate = SAMPLE_RATE * blockAlign;
  const dataByteLength = TOTAL_FRAMES * blockAlign;
  const buffer = Buffer.allocUnsafe(44 + dataByteLength);

  // RIFF chunk descriptor
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write('WAVE', 8, 'ascii');

  // fmt sub-chunk (16-byte PCM)
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // AudioFormat = 1 (Linear PCM)
  buffer.writeUInt16LE(NUM_CHANNELS, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(BIT_DEPTH, 34);

  // data sub-chunk
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataByteLength, 40);

  let maxIntSample = 0;
  let offset = 44;
  for (let i = 0; i < TOTAL_FRAMES; i++) {
    const sL = clamp((mixL[i] ?? 0) * normGain, -1, 1);
    const sR = clamp((mixR[i] ?? 0) * normGain, -1, 1);

    const pcmL = clamp(Math.round(sL * 32767), -32767, 32767);
    const pcmR = clamp(Math.round(sR * 32767), -32767, 32767);

    const absPcmL = Math.abs(pcmL);
    const absPcmR = Math.abs(pcmR);
    if (absPcmL > maxIntSample) {
      maxIntSample = absPcmL;
    }
    if (absPcmR > maxIntSample) {
      maxIntSample = absPcmR;
    }

    buffer.writeInt16LE(pcmL, offset);
    buffer.writeInt16LE(pcmR, offset + 2);
    offset += 4;
  }

  const peakDbfs = maxIntSample > 0 ? Number((20 * Math.log10(maxIntSample / 32767)).toFixed(3)) : -Infinity;
  return { buffer, peakDbfs };
}

/**
 * Synthesizes a single seed track WAV buffer in memory by slug.
 */
export function synthesizeSeedTrackWav(slug: string): Buffer {
  const profile = TRACK_PROFILES.find((p) => p.slug === slug);
  if (!profile) {
    throw new Error(`Unknown seed audio slug: ${slug}`);
  }
  return synthesizeProfileToWavBuffer(profile).buffer;
}

/**
 * Deterministically generates all 16 WAV files into `outputDir`
 * (defaults to `seed/generated-audio/`, created automatically if missing).
 */
export async function generateAllSeedAudio(outputDir: string = DEFAULT_SEED_AUDIO_DIR): Promise<GeneratedSeedAudioFile[]> {
  const resolvedDir = resolve(outputDir);
  mkdirSync(resolvedDir, { recursive: true });

  const results: GeneratedSeedAudioFile[] = [];

  for (const profile of TRACK_PROFILES) {
    const { buffer, peakDbfs } = synthesizeProfileToWavBuffer(profile);
    const filePath = join(resolvedDir, profile.fileName);
    writeFileSync(filePath, buffer);

    const sha256 = createHash('sha256').update(buffer).digest('hex');

    results.push({
      slug: profile.slug,
      fileName: profile.fileName,
      genre: profile.genre,
      moodHint: profile.moodHint,
      durationSec: profile.durationSec,
      hookStartS: profile.hookStartS,
      hookEndS: profile.hookEndS,
      filePath,
      sizeBytes: buffer.byteLength,
      sha256,
      sampleRate: SAMPLE_RATE,
      channels: NUM_CHANNELS,
      bitDepth: BIT_DEPTH,
      durationMs: 20_000,
      peakDbfs,
    });
  }

  return results;
}

/* -------------------------------------------------------------------------- */
/* Direct CLI execution                                                       */
/* -------------------------------------------------------------------------- */

function isExecutedDirectly(): boolean {
  const entryArg = process.argv[1];
  if (!entryArg) {
    return false;
  }
  try {
    const selfPath = realpathSync(fileURLToPath(import.meta.url));
    const invokedPath = realpathSync(resolve(entryArg));
    return selfPath === invokedPath;
  } catch {
    return import.meta.url === pathToFileURL(resolve(entryArg)).href;
  }
}

if (isExecutedDirectly()) {
  const customDir = process.argv[2];
  const startedAt = Date.now();
  generateAllSeedAudio(customDir)
    .then((generated) => {
      const elapsedMs = Date.now() - startedAt;
      console.log(
        `[seed:audio] Generated ${generated.length} WAV tracks (${SAMPLE_RATE} Hz, ${BIT_DEPTH}-bit PCM, ${DURATION_SEC}s) in ${elapsedMs}ms:`,
      );
      for (const item of generated) {
        console.log(
          `  - ${item.fileName} | ${item.genre} (${item.moodHint}) | hook ${item.hookStartS}s-${item.hookEndS}s | peak ${item.peakDbfs} dBFS | sha256 ${item.sha256.slice(0, 12)}`,
        );
      }
    })
    .catch((err: unknown) => {
      console.error('[seed:audio] Failed to generate seed audio:', err);
      process.exitCode = 1;
    });
}
