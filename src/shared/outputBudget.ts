/** Versioned, phase-independent single-request admission. Not a task budget. */
export const OUTPUT_BUDGET_POLICY_VERSION = 2;

/**
 * Some models advertise a maximum output equal to (or above) their whole
 * context window, for example Kimi K3 and ERNIE 5.5 Preview. Reserving that
 * advertised maximum forever would keep `needsCompaction` permanently true, so
 * no request could ever fit. In that infeasible case use a bounded
 * quarter-window target for compaction only; the request still asks for the
 * largest output that actually fits (`min(modelMax, remaining)`).
 */
const INFEASIBLE_OUTPUT_RESERVE_RATIO = 0.25;
const MIN_SAFETY_TOKENS = 384;
const MAX_SAFETY_TOKENS = 8_192;
const SAFETY_INPUT_RATIO = 0.015;
const RECENT_WINDOW_CAPACITY_RATIO = 0.25;

/** The output reservation compaction must preserve before it can call a request safe. */
export function resolveOutputReserveTargetTokens(
  modelMaxOutputTokens: number,
  effectiveWindowTokens: number
): number {
  if (!(modelMaxOutputTokens > 0) || !(effectiveWindowTokens > 0)) {
    return 0;
  }
  return modelMaxOutputTokens >= effectiveWindowTokens
    ? Math.max(1, Math.floor(effectiveWindowTokens * INFEASIBLE_OUTPUT_RESERVE_RATIO))
    : Math.floor(modelMaxOutputTokens);
}

/**
 * Safety reservation shared by request admission, compression thresholds and
 * display budgets. It accounts for estimator error and observed estimate drift.
 */
export function resolveContextSafetyTokens(
  inputBudgetTokens: number,
  uncertaintyTokens = 0
): number {
  return Math.max(MIN_SAFETY_TOKENS, Math.min(
    MAX_SAFETY_TOKENS,
    Math.ceil(Math.max(0, uncertaintyTokens) * 1.25 + Math.max(0, inputBudgetTokens) * SAFETY_INPUT_RATIO)
  ));
}

/**
 * The input capacity that can be used while still reserving the full output
 * target and the safety margin. This is the single denominator for all
 * compression thresholds: pre-run summaries, epoch rollovers, hard admission,
 * fallback caps and the context meter.
 */
export function resolveContextInputCapacityTokens(input: {
  effectiveWindowTokens: number;
  modelMaxOutputTokens: number;
  safetyTokens: number;
}): number {
  return Math.max(1, Math.floor(input.effectiveWindowTokens)
    - resolveOutputReserveTargetTokens(input.modelMaxOutputTokens, input.effectiveWindowTokens)
    - Math.max(0, Math.floor(input.safetyTokens)));
}

export interface ContextCompressionThresholds {
  inputCapacityTokens: number;
  triggerTokens: number;
  forceTokens: number;
}

/**
 * `triggerRatio` and `forceRatio` are fractions of usable input capacity, not
 * of the declared context window. The old mixed denominator made an 8K output
 * reservation consume 25% of a 32K window while the 80% trigger still included
 * that reservation in its numerator.
 */
export function resolveContextCompressionThresholds(input: {
  effectiveWindowTokens: number;
  modelMaxOutputTokens: number;
  safetyTokens: number;
  triggerRatio: number;
  forceRatio: number;
}): ContextCompressionThresholds {
  const inputCapacityTokens = resolveContextInputCapacityTokens(input);
  const clampRatio = (ratio: number): number => {
    const value = Number.isFinite(ratio) ? ratio : 0;
    return Math.max(0, Math.min(1, value));
  };
  return {
    inputCapacityTokens,
    triggerTokens: Math.floor(inputCapacityTokens * clampRatio(input.triggerRatio)),
    forceTokens: Math.floor(inputCapacityTokens * clampRatio(input.forceRatio))
  };
}

/** Recent turns stay verbatim up to this share of usable input capacity. */
export function resolveRecentMessageTokenBudget(input: {
  effectiveWindowTokens: number;
  modelMaxOutputTokens: number;
}): number {
  const safetyTokens = resolveContextSafetyTokens(Math.ceil(input.effectiveWindowTokens * 1.08));
  const capacity = resolveContextInputCapacityTokens({ ...input, safetyTokens });
  return Math.max(1_024, Math.floor(capacity * RECENT_WINDOW_CAPACITY_RATIO));
}

export interface OutputBudget {
  policyVersion: number;
  modelMaxOutputTokens: number;
  estimatedInputTokens: number;
  inputBudgetTokens: number;
  effectiveWindowTokens: number;
  safetyTokens: number;
  actualMaxOutputTokens: number;
  limitSource: 'model' | 'context_remaining';
  needsCompaction: boolean;
}

export function calculateOutputBudget(input: {
  modelMaxOutputTokens: number;
  estimatedInputTokens: number;
  effectiveWindowTokens: number;
  estimatorScale?: number;
  uncertaintyTokens?: number;
}): OutputBudget {
  if (![input.modelMaxOutputTokens, input.effectiveWindowTokens].every((n) => Number.isSafeInteger(n) && n > 0)
    || !Number.isFinite(input.estimatedInputTokens) || input.estimatedInputTokens < 0) {
    throw new Error('Invalid model output/context capability / 模型输出或上下文能力无效');
  }
  const inputBudgetTokens = Math.ceil(input.estimatedInputTokens * Math.max(1, input.estimatorScale ?? 1.08));
  const safetyTokens = resolveContextSafetyTokens(inputBudgetTokens, input.uncertaintyTokens);
  const remaining = Math.floor(input.effectiveWindowTokens - inputBudgetTokens - safetyTokens);
  const actualMaxOutputTokens = Math.max(0, Math.min(input.modelMaxOutputTokens, remaining));
  const outputReserveTarget = resolveOutputReserveTargetTokens(
    input.modelMaxOutputTokens,
    input.effectiveWindowTokens
  );
  return {
    policyVersion: OUTPUT_BUDGET_POLICY_VERSION,
    modelMaxOutputTokens: input.modelMaxOutputTokens,
    estimatedInputTokens: input.estimatedInputTokens,
    inputBudgetTokens, effectiveWindowTokens: input.effectiveWindowTokens, safetyTokens,
    actualMaxOutputTokens,
    limitSource: actualMaxOutputTokens < input.modelMaxOutputTokens ? 'context_remaining' : 'model',
    needsCompaction: remaining < outputReserveTarget
  };
}
