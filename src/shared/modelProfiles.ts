import type { AgentSettings, CompressionThreshold, KeepseekModel } from './types';
import { getGuessedContextWindowTokens } from './modelContextWindowGuesses';
import {
  DEEPSEEK_FLASH_CANONICAL_MODEL_ID,
  DEEPSEEK_PRO_CANONICAL_MODEL_ID,
  DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS,
  DEEPSEEK_V4_MAX_OUTPUT_TOKENS,
  getDeepSeekModelIdentity,
  isDeepSeekFlashIdentity
} from './deepSeekModels';

export const DEEPSEEK_V4_FLASH_MODEL_ID = DEEPSEEK_FLASH_CANONICAL_MODEL_ID;
export const DEEPSEEK_V4_PRO_MODEL_ID = DEEPSEEK_PRO_CANONICAL_MODEL_ID;
export { DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS, DEEPSEEK_V4_MAX_OUTPUT_TOKENS } from './deepSeekModels';
/**
 * Capability fallback for a model whose source supplies no trustworthy metadata.
 * 32K / 8K is intentionally conservative: KeepSeek must not claim a million-token
 * window or a six-figure completion limit merely because a compatible endpoint
 * accepted an arbitrary model ID.
 */
export const DEFAULT_GENERIC_CONTEXT_WINDOW_TOKENS = 32_768;
export const DEFAULT_GENERIC_MAX_OUTPUT_TOKENS = 8_192;
export const DEFAULT_GENERIC_SUMMARY_BUDGET_TOKENS = 4_000;
export const MAX_MODEL_CONTEXT_WINDOW_TOKENS = 10_000_000;
export const MAX_MODEL_OUTPUT_TOKENS = 1_048_576;
/**
 * Per-attempt idle bound for one model response: the response-header wait, the
 * first byte and any later stall all share this bound.
 *
 * A silent connection is the one failure a reconnect can fix: with 0 the run
 * waits behind the hour-long total request budget and the UI spins forever,
 * which is exactly how a gateway that never answers a bad request behaves.
 * Every profile and the summary request read this constant, so one value here
 * bounds every model response.
 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 90_000;

export type DeepSeekV4ModelId =
  | typeof DEEPSEEK_V4_FLASH_MODEL_ID
  | typeof DEEPSEEK_V4_PRO_MODEL_ID;

export interface ContextCompressionSettings {
  keepRecentTurns: number;
  triggerRatio: number;
  forceRatio: number;
  summaryBudgetTokens: number;
}

export interface AgentRuntimeProfile {
  modelId: string;
  profileKind: 'deepseek-v4' | 'generic';
  reasoningMode: 'non-thinking' | 'high' | 'max';
  contextWindowTokens: number;
  maxTokens: number;
  streamIdleTimeoutMs: number;
  temperature: number;
  topP: number;
  contextCompression: ContextCompressionSettings;
}

export interface DeepSeekV4RuntimeProfile extends AgentRuntimeProfile {
  modelId: DeepSeekV4ModelId;
  profileKind: 'deepseek-v4';
}

export const COMPRESSION_THRESHOLDS: Record<
  CompressionThreshold,
  Pick<ContextCompressionSettings, 'triggerRatio' | 'forceRatio'>
> = {
  aggressive: { triggerRatio: 0.7, forceRatio: 0.85 },
  balanced: { triggerRatio: 0.8, forceRatio: 0.92 },
  cache: { triggerRatio: 0.85, forceRatio: 0.95 }
};

type RuntimeAgentSettings = Pick<AgentSettings, 'thinkingEnabled' | 'reasoningEffort'>
  & Partial<Pick<AgentSettings, 'compressionThreshold'>>;

const SUPPORTED_MODELS: readonly KeepseekModel[] = [
  {
    id: DEEPSEEK_V4_FLASH_MODEL_ID,
    label: 'DeepSeek-V4-Flash',
    provider: 'deepseek',
    contextWindowTokens: DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS,
    maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS
  },
  {
    id: DEEPSEEK_V4_PRO_MODEL_ID,
    label: 'DeepSeek-V4-Pro',
    provider: 'deepseek',
    contextWindowTokens: DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS,
    maxOutputTokens: DEEPSEEK_V4_MAX_OUTPUT_TOKENS
  }
];

const FLASH_PROFILES = {
  'non-thinking': {
    contextCompression: {
      keepRecentTurns: 14,
      summaryBudgetTokens: 6_000
    }
  },
  high: {
    contextCompression: {
      keepRecentTurns: 12,
      summaryBudgetTokens: 8_000
    }
  },
  max: {
    contextCompression: {
      keepRecentTurns: 10,
      summaryBudgetTokens: 10_000
    }
  }
} as const;

const PRO_PROFILES = {
  'non-thinking': {
    contextCompression: {
      keepRecentTurns: 18,
      summaryBudgetTokens: 8_000
    }
  },
  high: {
    contextCompression: {
      keepRecentTurns: 16,
      summaryBudgetTokens: 12_000
    }
  },
  max: {
    contextCompression: {
      keepRecentTurns: 12,
      summaryBudgetTokens: 16_000
    }
  }
} as const;

const GENERIC_PROFILE = {
  streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  temperature: 1,
  topP: 1,
  contextCompression: {
    keepRecentTurns: 8
  }
} as const;

export function getSupportedDeepSeekV4Models(): KeepseekModel[] {
  return SUPPORTED_MODELS.map((model) => ({ ...model }));
}

export function normalizeDeepSeekV4ModelId(modelId: string | undefined): DeepSeekV4ModelId {
  return getDeepSeekModelIdentity(modelId)?.canonicalModelId === DEEPSEEK_V4_PRO_MODEL_ID
    ? DEEPSEEK_V4_PRO_MODEL_ID
    : DEEPSEEK_V4_FLASH_MODEL_ID;
}

export function getEffectiveContextWindowTokens(
  model?: Pick<KeepseekModel, 'id' | 'provider' | 'contextWindowTokens' | 'fetchedName'>
): number {
  const declared = normalizeCapabilityTokens(
    model?.contextWindowTokens,
    MAX_MODEL_CONTEXT_WINDOW_TOKENS
  );
  if (declared) {
    return declared;
  }
  return model && isDeepSeekV4Model(model)
    ? DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS
    : getGuessedContextWindowTokens(model?.id, model?.fetchedName)
      ?? DEFAULT_GENERIC_CONTEXT_WINDOW_TOKENS;
}

/**
 * Resolves all runtime and context-budget behavior in one provider-safe place.
 * Catalog construction has already applied manual > discovered > built-in
 * metadata precedence; this layer validates and clamps the resulting evidence.
 */
export function getAgentRuntimeProfile(
  model: KeepseekModel,
  settings: RuntimeAgentSettings
): AgentRuntimeProfile {
  const threshold = COMPRESSION_THRESHOLDS[settings.compressionThreshold ?? 'balanced']
    ?? COMPRESSION_THRESHOLDS.balanced;
  const reasoningMode = getReasoningMode(settings);
  const contextWindowTokens = getEffectiveContextWindowTokens(model);
  const declaredMaxOutputTokens = normalizeCapabilityTokens(
    model.maxOutputTokens,
    MAX_MODEL_OUTPUT_TOKENS
  );

  if (isDeepSeekV4Model(model)) {
    const identity = getDeepSeekModelIdentity(model.id);
    const selected = isDeepSeekFlashIdentity(identity)
      ? FLASH_PROFILES[reasoningMode]
      : PRO_PROFILES[reasoningMode];
    const maxTokens = declaredMaxOutputTokens ?? getDeepSeekModelIdentity(model.id)!.maxOutputTokens;
    return {
      modelId: model.id,
      profileKind: 'deepseek-v4',
      reasoningMode,
      contextWindowTokens,
      maxTokens,
      streamIdleTimeoutMs: DEFAULT_STREAM_IDLE_TIMEOUT_MS,
      temperature: 1,
      topP: 1,
      contextCompression: {
        ...selected.contextCompression,
        ...threshold,
        summaryBudgetTokens: Math.min(selected.contextCompression.summaryBudgetTokens, maxTokens)
      }
    };
  }

  // Thinking settings may change protocol fields where the provider supports
  // them, but they never inflate an unknown model's evidence-backed limits.
  const maxTokens = declaredMaxOutputTokens ?? DEFAULT_GENERIC_MAX_OUTPUT_TOKENS;
  return {
    modelId: model.id,
    profileKind: 'generic',
    reasoningMode,
    contextWindowTokens,
    maxTokens,
    streamIdleTimeoutMs: GENERIC_PROFILE.streamIdleTimeoutMs,
    temperature: GENERIC_PROFILE.temperature,
    topP: GENERIC_PROFILE.topP,
    contextCompression: {
      ...GENERIC_PROFILE.contextCompression,
      ...threshold,
      summaryBudgetTokens: Math.min(DEFAULT_GENERIC_SUMMARY_BUDGET_TOKENS, maxTokens)
    }
  };
}

export function getAgentContextCompressionSettings(
  model: KeepseekModel,
  settings: RuntimeAgentSettings
): ContextCompressionSettings {
  return getAgentRuntimeProfile(model, settings).contextCompression;
}

export function getDeepSeekV4RuntimeProfile(
  model: Pick<KeepseekModel, 'id'> | string,
  settings: RuntimeAgentSettings
): DeepSeekV4RuntimeProfile {
  const modelId = normalizeDeepSeekV4ModelId(typeof model === 'string' ? model : model.id);
  return getAgentRuntimeProfile({
    id: modelId,
    label: modelId,
    provider: 'deepseek',
    contextWindowTokens: DEEPSEEK_V4_CONTEXT_WINDOW_TOKENS
  }, settings) as DeepSeekV4RuntimeProfile;
}

export function getDeepSeekV4ContextCompressionSettings(
  model: Pick<KeepseekModel, 'id'> | string,
  settings: RuntimeAgentSettings
): ContextCompressionSettings {
  return getDeepSeekV4RuntimeProfile(model, settings).contextCompression;
}

function getReasoningMode(
  settings: RuntimeAgentSettings
): AgentRuntimeProfile['reasoningMode'] {
  return settings.thinkingEnabled
    ? settings.reasoningEffort === 'max' ? 'max' : 'high'
    : 'non-thinking';
}

function isDeepSeekV4Model(
  model: Pick<KeepseekModel, 'id' | 'provider'>
): model is Pick<KeepseekModel, 'id' | 'provider'> & { id: DeepSeekV4ModelId } {
  return model.provider === 'deepseek' && Boolean(getDeepSeekModelIdentity(model.id));
}

function normalizeCapabilityTokens(value: number | undefined, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max
    ? Math.floor(value)
    : undefined;
}
