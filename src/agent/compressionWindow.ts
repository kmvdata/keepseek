import type { KeepseekLanguage } from '../shared/i18n';
import type { ContextCompressionSettings } from '../shared/modelProfiles';
import type { ChatMessage, ContextCompressionState } from '../shared/types';
import { buildHistoryProjection } from './historyProjection';
import { resolveRecentMessageTokenBudget } from '../shared/outputBudget';

/**
 * Scales tried when the normal recent window leaves no compressible block even
 * though the compaction threshold has been reached. The latest user turn stays
 * recent by construction; only older recent groups can be released.
 */
const RELAXATION_SCALES = [1, 0.5, 0.25, 0.125] as const;
const MIN_RELAXED_RECENT_TOKENS = 1_024;

export interface CompressionSummaryInputWindow {
  newCompressibleMessages: ChatMessage[];
  recentTokenBudgetScale: number;
}

/**
 * Shared owner of "which earlier messages can be summarized now". The planner,
 * the refresh itself and the usage diagnostics all call this so a displayed
 * threshold decision and the backend decision cannot drift apart.
 *
 * When the usable input threshold is reached but the recent window swallowed
 * every remaining message, the recent token budget is relaxed stepwise until a
 * compressible block appears. Protected messages are never released here.
 */
export function createCompressionSummaryWindow(input: {
  history: ChatMessage[];
  prompt: string;
  language: KeepseekLanguage;
  contextCompression?: ContextCompressionState;
  settings: ContextCompressionSettings;
  effectiveWindowTokens: number;
  modelMaxOutputTokens: number;
  requestProtocolVersion: number;
  includeProviderReplay: boolean;
  inputBudgetTokens: number;
  triggerTokens: number;
}): CompressionSummaryInputWindow {
  const baseRecentBudget = resolveRecentMessageTokenBudget({
    effectiveWindowTokens: input.effectiveWindowTokens,
    modelMaxOutputTokens: input.modelMaxOutputTokens
  });
  const allowRelaxation = input.inputBudgetTokens >= input.triggerTokens;
  const scales = allowRelaxation ? RELAXATION_SCALES : RELAXATION_SCALES.slice(0, 1);
  let lastScale: number = scales[scales.length - 1];
  for (const scale of scales) {
    lastScale = scale;
    const recentTokenBudget = scale === 1
      ? baseRecentBudget
      : Math.max(MIN_RELAXED_RECENT_TOKENS, Math.floor(baseRecentBudget * scale));
    const projection = buildHistoryProjection({
      history: input.history,
      prompt: input.prompt,
      language: input.language,
      contextCompression: input.contextCompression,
      settings: input.settings,
      recentTokenBudget,
      requestProtocolVersion: input.requestProtocolVersion,
      includeProviderReplay: input.includeProviderReplay
    });
    const newCompressibleMessages = input.history.filter((message) => (
      projection.compressibleMessageIds.includes(message.id)
    ));
    if (newCompressibleMessages.length) {
      return { newCompressibleMessages, recentTokenBudgetScale: scale };
    }
  }
  return { newCompressibleMessages: [], recentTokenBudgetScale: lastScale };
}
