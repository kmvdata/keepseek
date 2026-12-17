import type { NonTextModelKind } from './types';
import { getDeepSeekModelIdentity } from './deepSeekModels';

interface ModelTokenGuessRule {
  aliases: readonly string[];
  tokens: number;
}

interface ModelTokenBrandRule {
  /** Case-insensitive substrings; the longest matching keyword wins. */
  keywords: readonly string[];
  tokens: number;
}

interface NonTextModelRule {
  aliases: readonly string[];
  kind: NonTextModelKind;
}

/**
 * Low-trust context-window hints for providers whose /models response omits
 * capability metadata. Rules are deliberately centralized and never persisted
 * as provider facts. A user override or discovered value always wins in the
 * model catalog.
 *
 * Aliases are model-family names, not complete wire IDs: a dated snapshot such
 * as `gpt-5-5-20261201` or `claude-opus-5-5-20261101` matches its family by
 * the leading alias. When several aliases match, the longest one wins so a
 * specific variant can never be shadowed by its broader family. Date suffixes
 * therefore do not need their own entries; only genuinely different capability
 * families do.
 */
const MODEL_CONTEXT_WINDOW_GUESS_RULES: readonly ModelTokenGuessRule[] = [
  { aliases: ['llama-4-scout', 'qwen-long'], tokens: 10_000_000 },

  // OpenAI: 1.05M flagships, while the early GPT-5 family is 400K total
  // (272K input plus 128K output).
  { aliases: ['gpt-6-2', 'gpt-6'], tokens: 1_048_576 },
  { aliases: ['gpt-5-4-mini', 'gpt-5-2-codex'], tokens: 400_000 },
  { aliases: ['gpt-5-4', 'gpt-5-5', 'gpt-5-5-pro', 'gpt-5-pro'], tokens: 1_048_576 },

  // Google Gemini 4 / Gemini 3.
  {
    aliases: [
      'gemini-4-argon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4',
      'gemini-3-1-pro', 'gemini-3-flash', 'gemini-3-5-flash', 'gemini-3-6-flash',
      'gemini-3-7-flash', 'gemini-2-5-pro', 'gemini-2-5',
      'gemini-1-5', 'gemini-2-0'
    ],
    tokens: 1_048_576
  },

  // Anthropic current 1M families.
  {
    aliases: [
      'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5',
      'claude-opus-5', 'claude-5-opus', 'claude-sonnet-5', 'claude-5-sonnet',
      'claude-fable-5', 'claude-5-fable',
      'claude-opus-4-8', 'claude-4-8-opus', 'claude-opus-4-7', 'claude-4-7-opus',
      'claude-opus-4-6', 'claude-4-6-opus', 'claude-sonnet-4-6', 'claude-4-6-sonnet'
    ],
    tokens: 1_048_576
  },
  {
    aliases: [
      'claude-3-7', 'claude-3-5', 'claude-3'
    ],
    tokens: 200_000
  },
  {
    aliases: [
      'claude-4', 'claude-4-0', 'claude-4-1',
      'claude-opus-4', 'claude-sonnet-4', 'claude-haiku-4'
    ],
    tokens: 200_000
  },
  { aliases: ['claude-2'], tokens: 100_000 },

  // Alibaba flagships and earlier Qwen3.x generations already in the registry.
  { aliases: ['qwen4-max', 'qwen-4-max'], tokens: 1_048_576 },
  {
    aliases: [
      'qwen3-8-2-4t-a95b', 'qwen-3-8-2-4t-a95b',
      'qwen3-8-max', 'qwen-3-8-max', 'qwen3-8-flash', 'qwen-3-8-flash',
      'qwen3-7-max', 'qwen-3-7-max', 'qwen3-7-plus', 'qwen-3-7-plus',
      'qwen3-6-flash', 'qwen-3-6-flash'
    ],
    tokens: 1_048_576
  },

  // DeepSeek V4.1 Flash / V4 Pro, plus the V3.2 family already tracked.
  {
    aliases: [
      'deepseek-v4-1-flash', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4',
      'deepseek-v3-2'
    ],
    tokens: 1_048_576
  },
  {
    aliases: ['deepseek-v3-1', 'deepseek-v3', 'deepseek-v2', 'deepseek-coder'],
    tokens: 128_000
  },
  { aliases: ['deepseek-r1'], tokens: 65_536 },

  // Z.ai, Moonshot, MiniMax.
  { aliases: ['glm-5-2', 'glm-5-3'], tokens: 1_048_576 },
  { aliases: ['kimi-k3-1', 'kimi-k3-1-pro', 'kimi-k3'], tokens: 1_048_576 },
  {
    aliases: ['minimax-m4', 'minimax-m3', 'minimax-m2-5-lightning'],
    tokens: 1_048_576
  },

  // Baidu.
  {
    aliases: [
      'ernie-5-5-flash-preview', 'ernie-5-5-flash', 'ernie-5-5',
      'ernie-light-dt-1-0', 'ernie-light-dt'
    ],
    tokens: 1_048_576
  },

  // xAI, Mistral, Meta.
  { aliases: ['grok-4-3', 'grok-4-fast-reasoning', 'grok-4-fast'], tokens: 1_048_576 },
  { aliases: ['mistral-large-4-0', 'mistral-large-4'], tokens: 1_048_576 },
  { aliases: ['llama-4-maverick'], tokens: 1_048_576 },
  { aliases: ['llama-3'], tokens: 131_072 },
  { aliases: ['llama-2'], tokens: 4_096 },

  // Early GPT-5 is the 400K total-window generation.
  { aliases: ['gpt-5'], tokens: 400_000 },

  { aliases: ['kimi-k2-5', 'kimi-k2-6', 'kimi-k2-7', 'kimi-k2-thinking', 'kimi-k2'], tokens: 262_144 },
  { aliases: ['qwen3-5', 'qwen-3-5'], tokens: 262_144 },
  { aliases: ['grok-4'], tokens: 262_144 },
  { aliases: ['grok-3'], tokens: 131_072 },
  { aliases: ['mistral-large-3', 'mistral-large'], tokens: 262_144 },
  { aliases: ['mistral-small'], tokens: 131_072 },
  { aliases: ['mixtral'], tokens: 32_768 },
  { aliases: ['hy3'], tokens: 256_000 },

  {
    aliases: [
      'claude-sonnet-4-5',
      'claude-4-5-sonnet',
      'claude-haiku-4-5',
      'claude-4-5-haiku',
      'glm-5-turbo',
      'glm-5-1',
      'glm-5',
      'glm-4-7',
      'glm-4-6'
    ],
    tokens: 200_000
  },
  {
    aliases: [
      'qwen3-235b', 'qwen-3-235b', 'qwen3-32b', 'qwen-3-32b', 'qwen3'
    ],
    tokens: 131_072
  },
  {
    aliases: [
      'gpt-4o',
      'gpt-4-turbo',
      'deepseek-v3-1',
      'deepseek-v3',
      'glm-4-5-air',
      'glm-4-5',
      'ernie-4-5',
      'ernie-4-0-turbo',
      'ernie-3-5-turbo',
      'qwen-2-5',
      'qwen2-5'
    ],
    tokens: 128_000
  },
  { aliases: ['gpt-3-5'], tokens: 16_385 },
  { aliases: ['gpt-4-32k'], tokens: 32_768 },
  { aliases: ['qwen-audio-3-0-realtime-plus'], tokens: 40_960 },
  { aliases: ['qwen-omni-turbo'], tokens: 32_768 },
  { aliases: ['gpt-4-8k', 'gpt-4'], tokens: 8_192 }
];

/**
 * Low-trust max-output hints used only when a source supplies no manual,
 * discovered, or built-in capability. Models with no published value are
 * deliberately absent and continue to use the conservative generic fallback.
 * As with context windows, dated snapshots inherit their family alias.
 */
const MODEL_MAX_OUTPUT_GUESS_RULES: readonly ModelTokenGuessRule[] = [
  { aliases: ['qwen3-5-397b', 'qwen-3-5-397b'], tokens: 81_920 },
  { aliases: ['qwen3-5', 'qwen-3-5'], tokens: 65_536 },
  { aliases: ['qwen4-max', 'qwen-4-max'], tokens: 65_536 },
  {
    aliases: [
      'qwen3-8-2-4t-a95b', 'qwen-3-8-2-4t-a95b',
      'qwen3-8-max', 'qwen-3-8-max', 'qwen3-8-flash', 'qwen-3-8-flash',
      'qwen3-7-max', 'qwen-3-7-max', 'qwen3-7-plus', 'qwen-3-7-plus'
    ],
    tokens: 131_072
  },
  { aliases: ['qwen3-6-flash', 'qwen-3-6-flash'], tokens: 65_536 },
  { aliases: ['qwen2-5', 'qwen-2-5'], tokens: 8_192 },
  {
    aliases: ['qwen3-235b', 'qwen-3-235b', 'qwen3-32b', 'qwen-3-32b', 'qwen3'],
    tokens: 16_384
  },
  { aliases: ['qwen-audio-3-0-realtime-plus'], tokens: 8_192 },

  {
    aliases: [
      'gemini-4-argon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4',
      'gemini-3-1-pro', 'gemini-3-flash', 'gemini-3-5-flash', 'gemini-3-6-flash',
      'gemini-3-7-flash', 'gemini-2-5-pro'
    ],
    tokens: 65_536
  },
  { aliases: ['gemini-1-5', 'gemini-2-0'], tokens: 8_192 },

  { aliases: ['gpt-4o'], tokens: 16_384 },
  {
    aliases: ['gpt-4', 'gpt-4-turbo', 'gpt-4-32k', 'gpt-4-8k'],
    tokens: 8_192
  },
  { aliases: ['gpt-3-5'], tokens: 4_096 },
  { aliases: ['gpt-5', 'gpt-6'], tokens: 131_072 },
  {
    aliases: [
      'claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5',
      'claude-opus-5', 'claude-5-opus', 'claude-sonnet-5', 'claude-5-sonnet',
      'claude-fable-5', 'claude-5-fable',
      'claude-opus-4-8', 'claude-4-8-opus', 'claude-opus-4-7', 'claude-4-7-opus',
      'claude-opus-4-6', 'claude-4-6-opus', 'claude-sonnet-4-6', 'claude-4-6-sonnet'
    ],
    tokens: 131_072
  },
  {
    aliases: [
      'claude-4-5-sonnet', 'claude-sonnet-4-5',
      'claude-4-5-haiku', 'claude-haiku-4-5'
    ],
    tokens: 65_536
  },
  { aliases: ['claude-3-7'], tokens: 65_536 },
  { aliases: ['claude-3-5', 'claude-3'], tokens: 8_192 },
  { aliases: ['claude-2'], tokens: 4_096 },

  {
    aliases: [
      'deepseek-v4-1-flash', 'deepseek-v4-flash', 'deepseek-v4-pro', 'deepseek-v4'
    ],
    tokens: 393_216
  },
  {
    aliases: [
      'deepseek-v3-2', 'deepseek-v3-1', 'deepseek-v3',
      'deepseek-v2', 'deepseek-r1', 'deepseek-coder'
    ],
    tokens: 8_192
  },

  {
    aliases: ['kimi-k3-1-pro', 'kimi-k3-1', 'kimi-k3'],
    tokens: 1_048_576
  },
  { aliases: ['kimi-k2-thinking'], tokens: 16_384 },
  { aliases: ['kimi-k2-5', 'kimi-k2-6', 'kimi-k2-7', 'kimi-k2'], tokens: 16_384 },

  { aliases: ['minimax-m4'], tokens: 262_144 },
  { aliases: ['minimax-m3'], tokens: 131_072 },
  { aliases: ['minimax-m2-5-lightning'], tokens: 8_192 },

  { aliases: ['glm-4-5-air', 'glm-4-5'], tokens: 96_000 },
  {
    aliases: [
      'glm-5-3', 'glm-5-2', 'glm-5-turbo', 'glm-5-1', 'glm-5',
      'glm-4-7', 'glm-4-6'
    ],
    tokens: 131_072
  },

  {
    aliases: ['ernie-5-5-flash-preview', 'ernie-5-5-flash', 'ernie-5-5'],
    tokens: 1_048_576
  },
  { aliases: ['ernie-light-dt-1-0', 'ernie-light-dt'], tokens: 131_072 },
  {
    aliases: ['ernie-4-5', 'ernie-4-0-turbo', 'ernie-3-5-turbo'],
    tokens: 8_192
  },

  {
    aliases: ['grok-4-3', 'grok-4-fast-reasoning', 'grok-4-fast'],
    tokens: 131_072
  },
  { aliases: ['grok-4'], tokens: 8_192 },

  { aliases: ['mistral-large-4-0', 'mistral-large-4'], tokens: 262_144 },
  { aliases: ['mistral-large-3', 'mistral-large'], tokens: 32_768 },
  { aliases: ['mistral-small'], tokens: 8_192 },
  { aliases: ['mixtral'], tokens: 8_192 },

  { aliases: ['llama-4-maverick'], tokens: 8_192 },
  { aliases: ['llama-3'], tokens: 8_192 },
  { aliases: ['llama-2'], tokens: 4_096 }
];

/**
 * Brand-level defaults are a last resort when no versioned family rule
 * matched. They intentionally use substring matching on both the wire model ID
 * and the discovered display name, so `vendor/DeepSeek-V4.1-Flash-1214` or a
 * local alias still receives the DeepSeek V4 defaults. Manual and discovered
 * metadata remain authoritative over every guess.
 *
 * Values are the conservative representative defaults from the capability
 * table (the newest family for vendors with a single current family, otherwise
 * the lowest common denominator of the listed range).
 */
const MODEL_CONTEXT_WINDOW_BRAND_RULES: readonly ModelTokenBrandRule[] = [
  { keywords: ['deepseek'], tokens: 1_048_576 },
  { keywords: ['gpt'], tokens: 1_048_576 },
  { keywords: ['claude'], tokens: 1_048_576 },
  { keywords: ['gemini'], tokens: 1_048_576 },
  { keywords: ['qwen4', 'qwen-4'], tokens: 1_048_576 },
  { keywords: ['qwen'], tokens: 131_072 },
  { keywords: ['kimi'], tokens: 262_144 },
  { keywords: ['glm'], tokens: 200_000 },
  { keywords: ['minimax'], tokens: 1_048_576 },
  { keywords: ['ernie'], tokens: 1_048_576 },
  { keywords: ['grok'], tokens: 262_144 },
  { keywords: ['llama'], tokens: 1_048_576 },
  { keywords: ['mistral'], tokens: 262_144 }
];

const MODEL_MAX_OUTPUT_BRAND_RULES: readonly ModelTokenBrandRule[] = [
  { keywords: ['deepseek'], tokens: 393_216 },
  { keywords: ['gpt'], tokens: 131_072 },
  { keywords: ['claude'], tokens: 65_536 },
  { keywords: ['gemini'], tokens: 65_536 },
  { keywords: ['qwen4', 'qwen-4'], tokens: 65_536 },
  { keywords: ['qwen'], tokens: 8_192 },
  { keywords: ['kimi'], tokens: 16_384 },
  { keywords: ['glm'], tokens: 131_072 },
  { keywords: ['minimax'], tokens: 262_144 },
  { keywords: ['ernie'], tokens: 131_072 },
  { keywords: ['grok'], tokens: 8_192 },
  { keywords: ['llama'], tokens: 8_192 },
  { keywords: ['mistral'], tokens: 32_768 }
];

const NON_TEXT_MODEL_RULES: readonly NonTextModelRule[] = [
  {
    aliases: ['wan2-7-image-pro', 'wan2-7-image'],
    kind: 'image-generation'
  },
  {
    aliases: ['qwen-audio-3-0-tts-plus'],
    kind: 'speech-synthesis'
  }
];

export function getGuessedContextWindowTokens(
  modelId: string | undefined,
  modelName?: string
): number | undefined {
  const idIdentity = getDeepSeekModelIdentity(modelId)?.contextWindowTokens;
  if (idIdentity !== undefined) return idIdentity;
  const idFamily = bestFamilyGuess(
    normalizeModelIdForGuess(modelId),
    MODEL_CONTEXT_WINDOW_GUESS_RULES
  );
  if (idFamily !== undefined) return idFamily;
  const nameIdentity = getDeepSeekModelIdentity(modelName)?.contextWindowTokens;
  if (nameIdentity !== undefined) return nameIdentity;
  return getGuessedTokens({
    modelId,
    modelName,
    rules: MODEL_CONTEXT_WINDOW_GUESS_RULES,
    brandRules: MODEL_CONTEXT_WINDOW_BRAND_RULES
  });
}

export function getGuessedMaxOutputTokens(
  modelId: string | undefined,
  modelName?: string
): number | undefined {
  const idIdentity = getDeepSeekModelIdentity(modelId)?.maxOutputTokens;
  if (idIdentity !== undefined) return idIdentity;
  const idFamily = bestFamilyGuess(
    normalizeModelIdForGuess(modelId),
    MODEL_MAX_OUTPUT_GUESS_RULES
  );
  if (idFamily !== undefined) return idFamily;
  const nameIdentity = getDeepSeekModelIdentity(modelName)?.maxOutputTokens;
  if (nameIdentity !== undefined) return nameIdentity;
  return getGuessedTokens({
    modelId,
    modelName,
    rules: MODEL_MAX_OUTPUT_GUESS_RULES,
    brandRules: MODEL_MAX_OUTPUT_BRAND_RULES
  });
}

export function getKnownNonTextModelKind(
  modelId: string | undefined
): NonTextModelKind | undefined {
  const normalizedId = normalizeModelIdForGuess(modelId);
  if (!normalizedId) {
    return undefined;
  }
  for (const rule of NON_TEXT_MODEL_RULES) {
    if (rule.aliases.some((alias) => matchesNormalizedModelFamily(normalizedId, alias))) {
      return rule.kind;
    }
  }
  return undefined;
}

function getGuessedTokens(input: {
  modelId: string | undefined;
  modelName?: string;
  rules: readonly ModelTokenGuessRule[];
  brandRules: readonly ModelTokenBrandRule[];
}): number | undefined {
  const normalizedId = normalizeModelIdForGuess(input.modelId);
  const normalizedName = normalizeModelIdForGuess(input.modelName);
  const family = bestFamilyGuess(normalizedId, input.rules)
    ?? bestFamilyGuess(normalizedName, input.rules);
  if (family !== undefined) {
    return family;
  }
  return bestBrandGuess(normalizedId, input.brandRules)
    ?? bestBrandGuess(normalizedName, input.brandRules);
}

function bestFamilyGuess(
  normalizedId: string,
  rules: readonly ModelTokenGuessRule[]
): number | undefined {
  if (!normalizedId) {
    return undefined;
  }
  let best: { tokens: number; aliasLength: number } | undefined;
  for (const rule of rules) {
    for (const alias of rule.aliases) {
      const normalizedAlias = normalizeModelIdForGuess(alias);
      if (!normalizedAlias || !matchesNormalizedModelFamily(normalizedId, normalizedAlias)) {
        continue;
      }
      if (!best || normalizedAlias.length > best.aliasLength) {
        best = { tokens: rule.tokens, aliasLength: normalizedAlias.length };
      }
    }
  }
  return best?.tokens;
}

function bestBrandGuess(
  normalizedId: string,
  rules: readonly ModelTokenBrandRule[]
): number | undefined {
  if (!normalizedId) {
    return undefined;
  }
  let best: { tokens: number; keywordLength: number } | undefined;
  for (const rule of rules) {
    for (const keyword of rule.keywords) {
      const normalizedKeyword = normalizeModelIdForGuess(keyword);
      if (!normalizedKeyword || !normalizedId.includes(normalizedKeyword)) {
        continue;
      }
      if (!best || normalizedKeyword.length > best.keywordLength) {
        best = { tokens: rule.tokens, keywordLength: normalizedKeyword.length };
      }
    }
  }
  return best?.tokens;
}

function normalizeModelIdForGuess(modelId: string | undefined): string {
  return (modelId ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .replace(/-{2,}/gu, '-');
}

function matchesNormalizedModelFamily(normalizedId: string, alias: string): boolean {
  let offset = normalizedId.indexOf(alias);
  while (offset >= 0) {
    const beforeMatches = offset === 0 || normalizedId[offset - 1] === '-';
    const afterOffset = offset + alias.length;
    const afterMatches = afterOffset === normalizedId.length || normalizedId[afterOffset] === '-';
    if (beforeMatches && afterMatches) {
      return true;
    }
    offset = normalizedId.indexOf(alias, offset + 1);
  }
  return false;
}
