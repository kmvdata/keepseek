import type { KeepseekModel, ModelCapabilitySource } from '../../shared/types';

/**
 * Existing repository convention: one token is budgeted as four characters, the
 * same ratio `getConfiguredTotalContextBudgetTokens() * 4` uses. This module
 * reuses that convention instead of inventing a second one.
 */
const CHARS_PER_TOKEN = 4;

/**
 * Window provenances allowed to scale the thresholds. `guessed` and `fallback`
 * are omitted on purpose: the generic fallback window is a placeholder, and
 * scaling from a placeholder turns a guess into oversized messages. Those
 * sources take every lower bound instead — which still inlines small files, so
 * a degraded window never disables inlining altogether.
 */
const TRUSTED_WINDOW_SOURCES: readonly ModelCapabilitySource[] = ['manual', 'discovered', 'built-in'];

/** Below this declared window the direct-passthrough threshold stays at its floor. */
const SMALL_WINDOW_TOKENS = 16_000;
const SMALL_FILE_CHARS_TINY_WINDOW = 1_000;
const SMALL_FILE_CHARS = 2_000;

interface LimitShape {
  readonly ratio: number;
  readonly floor: number;
  readonly ceiling: number;
}

/** One line-range reference's ceiling: small enough that a single reference never dominates. */
const PER_REFERENCE: LimitShape = { ratio: 0.02, floor: 2_000, ceiling: 16_000 };
/** Everything one message may inline: scales with the window, saturating at both ends. */
const PER_MESSAGE: LimitShape = { ratio: 0.1, floor: 8_000, ceiling: 60_000 };
/** One context file. */
const CONTEXT_FILE: LimitShape = { ratio: 0.08, floor: 8_000, ceiling: 120_000 };
/** All context files together. */
const CONTEXT_TOTAL: LimitShape = { ratio: 0.25, floor: 16_000, ceiling: 200_000 };

export interface ReferenceInlineLimits {
  /** Direct-passthrough threshold for a reference without a line range. */
  smallFileChars: number;
  /** Ceiling for one line-range reference. */
  perReferenceChars: number;
  /** Total characters one message may inline across all references. */
  perMessageChars: number;
  /** Ceiling for one context file. */
  contextFileChars: number;
  /** Ceiling for all context files together. */
  contextTotalChars: number;
  /** `window` when a trusted declaration scaled it, `conservative` otherwise. */
  source: 'window' | 'conservative';
}

export type ReferenceInlineLimitsModel = Pick<KeepseekModel, 'contextWindowTokens' | 'contextWindowSource'>;

export interface ReferenceInlineLimitsInput {
  model?: ReferenceInlineLimitsModel;
}

/**
 * Derives every inline threshold from the model's declared context window.
 *
 * The declaration is the only input this decision may use: it never reads the
 * task token budget configuration, the learned/calibrated effective window
 * (`learnedEffectiveWindowTokens`), historical context-too-long observations,
 * or any other cross-turn runtime state. Those values shrink over a session
 * (context-too-long collapses the learned window by 0.8 each time), and a
 * shrinking threshold would give the same reference a different answer at
 * different times, which breaks "decide once, persist once".
 *
 * Decision unit is characters. Bytes appear only as a cheap pre-screen and as
 * an IPC size limit elsewhere.
 */
export function resolveReferenceInlineLimits(input: ReferenceInlineLimitsInput = {}): ReferenceInlineLimits {
  const declaredTokens = normalizeDeclaredTokens(input.model?.contextWindowTokens);
  // Mirrors the request-budget convention: a declared window with no recorded
  // provenance is an explicit declaration, not a guess.
  const windowSource = input.model?.contextWindowSource ?? (declaredTokens ? 'manual' : 'fallback');
  const trusted = declaredTokens !== undefined && TRUSTED_WINDOW_SOURCES.includes(windowSource);

  const clamp = (shape: LimitShape): number => {
    if (!trusted || declaredTokens === undefined) {
      return shape.floor;
    }
    // Integer math keeps the result exact and machine independent: ratio first,
    // then the token-to-character ratio, floored exactly once.
    const windowChars = Math.floor(declaredTokens * shape.ratio * CHARS_PER_TOKEN);
    return Math.min(Math.max(windowChars, shape.floor), shape.ceiling);
  };

  return {
    smallFileChars: trusted && declaredTokens >= SMALL_WINDOW_TOKENS ? SMALL_FILE_CHARS : SMALL_FILE_CHARS_TINY_WINDOW,
    perReferenceChars: clamp(PER_REFERENCE),
    perMessageChars: clamp(PER_MESSAGE),
    contextFileChars: clamp(CONTEXT_FILE),
    contextTotalChars: clamp(CONTEXT_TOTAL),
    source: trusted ? 'window' : 'conservative'
  };
}

/**
 * Transitional alias kept only while the Provider still asks for a single
 * per-message number. It derives from the same function above, so no second
 * formula exists; it is removed once the Provider passes `ReferenceInlineLimits`.
 */
export function resolveReferenceInlineBudget(input: ReferenceInlineLimitsInput = {}): {
  chars: number;
  source: 'window' | 'conservative';
} {
  const limits = resolveReferenceInlineLimits(input);
  return { chars: limits.perMessageChars, source: limits.source };
}

function normalizeDeclaredTokens(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  return Math.floor(value);
}