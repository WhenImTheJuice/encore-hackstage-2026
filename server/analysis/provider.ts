/**
 * AI audio analysis provider abstraction, live runtime circuit-breaker state,
 * and environment-driven factory.
 *
 * Compliance invariants:
 * - Never accepts artist bio, stage name, or personal data (art. 9.5).
 * - Never requests BPM or musical key.
 */
import { DEFAULT_GEMINI_MODEL, GeminiAudioAnalysisProvider } from './gemini-provider';
import { MockAudioAnalysisProvider } from './mock-provider';

export type AiProviderName = 'gemini' | 'mock';
export type AiRuntimeStatusCode = 'gemini_live' | 'fallback_mock' | 'mock_configured';

export interface AiRuntimeStatus {
  status: AiRuntimeStatusCode;
  label: string;
  configuredProvider: AiProviderName;
  effectiveProvider: AiProviderName;
  model: string;
  lastFallbackReason: string | null;
}

export interface AudioAnalysisInput {
  audioBuffer: Buffer;
  mime: string;
  sha256: string;
  durationS: number;
  retryErrorSummary?: string;
}

export interface AudioAnalysisResult {
  rawJson: unknown;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface AudioAnalysisProvider {
  readonly name: AiProviderName;
  readonly model: string;
  analyze(input: AudioAnalysisInput): Promise<AudioAnalysisResult>;
}

interface GlobalAiRuntimeState {
  fallbackActive: boolean;
  lastFallbackReason: string | null;
  warnedMissingGeminiKey: boolean;
}

type GlobalWithAiState = typeof globalThis & {
  __hackstageAiRuntimeState?: GlobalAiRuntimeState;
};

function runtimeState(): GlobalAiRuntimeState {
  const g = globalThis as GlobalWithAiState;
  if (!g.__hackstageAiRuntimeState) {
    g.__hackstageAiRuntimeState = {
      fallbackActive: false,
      lastFallbackReason: null,
      warnedMissingGeminiKey: false,
    };
  }
  return g.__hackstageAiRuntimeState;
}

/**
 * Marks the Gemini circuit-breaker fallback as active so runtime status
 * honestly reports fallback to deterministic mock.
 */
export function recordGeminiFallback(reason: string): void {
  const state = runtimeState();
  state.fallbackActive = true;
  state.lastFallbackReason = reason.trim().slice(0, 240) || 'Gemini indisponibil';
}

/**
 * Clears any prior fallback state after a live Gemini call succeeds.
 */
export function recordGeminiSuccess(): void {
  const state = runtimeState();
  state.fallbackActive = false;
  state.lastFallbackReason = null;
}

/** Test helper: resets runtime status to clean initial state. */
export function resetAiRuntimeStatus(): void {
  const state = runtimeState();
  state.fallbackActive = false;
  state.lastFallbackReason = null;
  state.warnedMissingGeminiKey = false;
}

/**
 * Resolves the effective AI provider mode from environment variables.
 * Uses 'gemini' only when AI_PROVIDER='gemini' AND GEMINI_API_KEY is present;
 * otherwise logs a clear warning once and safely falls back to 'mock'.
 */
export function resolveAiProviderMode(
  env: NodeJS.ProcessEnv = process.env,
): AiProviderName {
  const configured = (env.AI_PROVIDER ?? '').trim().toLowerCase();
  const hasGeminiKey = Boolean(env.GEMINI_API_KEY?.trim());

  if (configured === 'gemini') {
    if (hasGeminiKey) return 'gemini';
    const state = runtimeState();
    if (!state.warnedMissingGeminiKey) {
      state.warnedMissingGeminiKey = true;
      console.warn(
        '[analysis:provider] AI_PROVIDER=gemini dar GEMINI_API_KEY lipsește; se folosește fallback-ul determinist mock.',
      );
    }
    return 'mock';
  }
  return 'mock';
}

/**
 * Returns honest live runtime AI status for badges, health checks, and A&R metrics.
 */
export function getAiRuntimeStatus(
  env: NodeJS.ProcessEnv = process.env,
): AiRuntimeStatus {
  const configuredRaw = (env.AI_PROVIDER ?? '').trim().toLowerCase();
  const configuredProvider: AiProviderName = configuredRaw === 'gemini' ? 'gemini' : 'mock';
  const hasGeminiKey = Boolean(env.GEMINI_API_KEY?.trim());
  const geminiModel = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const state = runtimeState();

  if (configuredProvider === 'gemini' && hasGeminiKey) {
    if (state.fallbackActive) {
      return {
        status: 'fallback_mock',
        label: 'Fallback Mock Activ (Gemini indisponibil)',
        configuredProvider: 'gemini',
        effectiveProvider: 'mock',
        model: 'mock-fallback-v1',
        lastFallbackReason: state.lastFallbackReason,
      };
    }
    return {
      status: 'gemini_live',
      label: 'AI: Gemini 2.5 Flash Live',
      configuredProvider: 'gemini',
      effectiveProvider: 'gemini',
      model: geminiModel,
      lastFallbackReason: null,
    };
  }

  return {
    status: 'mock_configured',
    label: 'AI: Mock (determinist)',
    configuredProvider,
    effectiveProvider: 'mock',
    model: 'mock-deterministic-v1',
    lastFallbackReason: configuredProvider === 'gemini' ? 'GEMINI_API_KEY lipsește' : null,
  };
}

export function getAudioAnalysisProvider(
  env: NodeJS.ProcessEnv = process.env,
): AudioAnalysisProvider {
  const mode = resolveAiProviderMode(env);
  if (mode === 'gemini') {
    const apiKey = env.GEMINI_API_KEY!.trim();
    const model = env.GEMINI_MODEL?.trim() || undefined;
    return new GeminiAudioAnalysisProvider({ apiKey, model });
  }
  return new MockAudioAnalysisProvider();
}
