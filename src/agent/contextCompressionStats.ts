import type {
  ChatMessage,
  ContextCompressionState,
  ContextCompressionStats,
  HistorySummary
} from '../shared/types';
import { isRecord } from '../shared/errors';
import { CONTEXT_COMPRESSION_VERSION } from './historyProjection';
import { createHistorySummaryProvenance } from '../sessions/historyTruncationContext';
import { estimateTokenCount } from './tokenEstimate';

/**
 * Only successful compactions are counted. A failure keeps the last failure
 * reason and never increments these totals, so the number the user reads is the
 * number of compactions that really released context.
 */
export function createEmptyContextCompressionStats(): ContextCompressionStats {
  return { version: 1, summaryCount: 0, epochCount: 0, beforeTokens: 0, afterTokens: 0, netReleasedTokens: 0 };
}

function readNonNegativeInteger(value: unknown): number | undefined {
  const number = Number(value);
  return typeof value === 'number' && Number.isFinite(number) && number >= 0 ? Math.floor(number) : undefined;
}

/** Legacy sessions have no stats. Malformed values degrade to absent, never fail loading. */
export function normalizeContextCompressionStats(value: unknown): ContextCompressionStats | undefined {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const summaryCount = readNonNegativeInteger(value.summaryCount);
  const epochCount = readNonNegativeInteger(value.epochCount);
  const beforeTokens = readNonNegativeInteger(value.beforeTokens);
  const afterTokens = readNonNegativeInteger(value.afterTokens);
  const netReleasedTokens = readNonNegativeInteger(value.netReleasedTokens);
  if ([summaryCount, epochCount, beforeTokens, afterTokens, netReleasedTokens]
    .some((count): boolean => count === undefined)) return undefined;
  const lastEpochIndex = readNonNegativeInteger(value.lastEpochIndex);
  return {
    version: 1,
    summaryCount: summaryCount!,
    epochCount: epochCount!,
    beforeTokens: beforeTokens!,
    afterTokens: afterTokens!,
    netReleasedTokens: netReleasedTokens!,
    ...(lastEpochIndex === undefined ? {} : { lastEpochIndex })
  };
}

export interface ContextCompactionDelta {
  summaryCount?: number;
  epochCount?: number;
  beforeTokens: number;
  afterTokens: number;
  lastEpochIndex?: number;
}

export function addContextCompactionStats(
  current: ContextCompressionStats | undefined,
  delta: ContextCompactionDelta
): ContextCompressionStats {
  const base = current ?? createEmptyContextCompressionStats();
  const beforeTokens = Math.max(0, Math.floor(Number(delta.beforeTokens) || 0));
  const afterTokens = Math.max(0, Math.floor(Number(delta.afterTokens) || 0));
  const lastEpochIndex = delta.lastEpochIndex === undefined
    ? base.lastEpochIndex
    : Math.max(base.lastEpochIndex ?? 0, delta.lastEpochIndex);
  return {
    version: 1,
    summaryCount: base.summaryCount + (delta.summaryCount ?? 0),
    epochCount: base.epochCount + (delta.epochCount ?? 0),
    beforeTokens: base.beforeTokens + beforeTokens,
    afterTokens: base.afterTokens + afterTokens,
    netReleasedTokens: base.netReleasedTokens + Math.max(0, beforeTokens - afterTokens),
    ...(lastEpochIndex === undefined ? {} : { lastEpochIndex })
  };
}

/**
 * A runtime Context Epoch rollover replaced older history with its seed. The
 * seed carries the narrative summary the model wrote for that boundary (or the
 * deterministic host fallback), so the persisted summary reuses those exact
 * bytes instead of inventing a second description of the same work.
 */
export function resolveEpochCompactionContent(input: {
  seed?: string;
  epochIndex: number;
  compactedMessageCount: number;
}): string {
  const fromSeed = readSeedSemanticSummary(input.seed);
  if (fromSeed) return fromSeed;
  return JSON.stringify({
    kind: 'keepseek_context_epoch_compaction',
    epochIndex: input.epochIndex,
    compactedMessageCount: input.compactedMessageCount
  });
}

function readSeedSemanticSummary(seed: string | undefined): string | undefined {
  if (!seed?.trim()) return undefined;
  try {
    const parsed: unknown = JSON.parse(seed);
    if (isRecord(parsed) && typeof parsed.semanticSummary === 'string') {
      const summary = parsed.semanticSummary.trim();
      return summary ? summary : undefined;
    }
  } catch {
    // A malformed seed degrades to the deterministic host record below.
  }
  return undefined;
}

export function createEpochCompactionSummary(input: {
  epochIndex: number;
  seed?: string;
  coveredMessages: readonly ChatMessage[];
  previous?: HistorySummary;
  now: string;
  modelId?: string;
  sourceId?: string;
  provider?: string;
}): HistorySummary {
  const content = resolveEpochCompactionContent({
    seed: input.seed,
    epochIndex: input.epochIndex,
    compactedMessageCount: input.coveredMessages.length
  });
  return {
    id: input.previous?.id ?? input.now,
    content,
    coveredMessageIds: input.coveredMessages.map((message) => message.id),
    provenance: createHistorySummaryProvenance(input.coveredMessages),
    createdAt: input.previous?.createdAt ?? input.now,
    updatedAt: input.now,
    tokenEstimate: estimateTokenCount(content),
    ...(input.modelId ? { modelId: input.modelId } : {}),
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    version: CONTEXT_COMPRESSION_VERSION,
    origin: 'epoch_compaction'
  };
}

/** Byte-stable comparison: an unchanged compaction summary must not rewrite the
 * persisted projection, because rewrapping that prefix invalidates the cache. */
export function isSameCompactionSummary(
  previous: HistorySummary | undefined,
  next: HistorySummary
): boolean {
  if (!previous) return false;
  return previous.id === next.id
    && previous.content === next.content
    && previous.version === next.version
    && previous.origin === next.origin
    && previous.coveredMessageIds.length === next.coveredMessageIds.length
    && previous.coveredMessageIds.every((id, index) => id === next.coveredMessageIds[index]);
}

/**
 * The persisted compaction record a display projection needs: what was
 * compacted, how much, how often, and why nothing was compacted when the meter
 * crossed the trigger.
 */
export interface ContextCompressionUsageView {
  summaryCount: number;
  epochCount: number;
  totalCount: number;
  beforeTokens: number;
  afterTokens: number;
  netReleasedTokens: number;
  lastCompressedAt?: string;
  lastFailureReason?: string;
  lastDeferredReason?: string;
}

export function createContextCompressionUsageView(
  state: ContextCompressionState | undefined
): ContextCompressionUsageView {
  const stats = normalizeContextCompressionStats(state?.stats) ?? createEmptyContextCompressionStats();
  return {
    summaryCount: stats.summaryCount,
    epochCount: stats.epochCount,
    totalCount: stats.summaryCount + stats.epochCount,
    beforeTokens: stats.beforeTokens,
    afterTokens: stats.afterTokens,
    netReleasedTokens: stats.netReleasedTokens,
    ...(state?.lastCompressedAt ? { lastCompressedAt: state.lastCompressedAt } : {}),
    ...(state?.lastFailureReason ? { lastFailureReason: state.lastFailureReason } : {}),
    ...(state?.lastDeferredReason ? { lastDeferredReason: state.lastDeferredReason } : {})
  };
}
