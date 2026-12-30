import type { ChatSession, ContextCompressionState, HistorySummary } from '../shared/types';
import type { RunCheckpoint } from './runCheckpoint';
import { CONTEXT_COMPRESSION_VERSION, buildHistoryProjection } from './historyProjection';
import { getAgentRuntimeProfile } from '../shared/modelProfiles';
import { resolveRecentMessageTokenBudget } from '../shared/outputBudget';
import {
  addContextCompactionStats,
  createEpochCompactionSummary,
  isSameCompactionSummary,
  normalizeContextCompressionStats
} from './contextCompressionStats';

/**
 * A runtime Context Epoch rollover replaces older history with its seed inside a
 * run, and that fact used to live only in the run checkpoint. The session's
 * compression state therefore never learned about it: the next turn projected
 * the whole history again and the meter stayed above the trigger with no trace
 * of any compaction. Recording the covered boundary here is what makes the
 * display and the next request follow the compaction that really happened.
 */
export function recordEpochCompaction(input: {
  session: ChatSession;
  checkpoint: RunCheckpoint;
  now?: string;
}): ContextCompressionState | undefined {
  const epoch = input.checkpoint.state?.epoch;
  if (!epoch || !(epoch.totalRollovers > 0)) return undefined;
  const current = input.session.contextCompression;
  const stats = normalizeContextCompressionStats(current?.stats);
  // The same rollover can reach many checkpoint barriers; count it once.
  if ((stats?.epochCount ?? 0) >= epoch.totalRollovers) return undefined;
  const request = input.checkpoint.request;
  const profile = getAgentRuntimeProfile(request.model, request.settings);
  const projection = buildHistoryProjection({
    history: input.session.messages,
    prompt: request.prompt,
    language: request.language,
    contextCompression: current,
    settings: profile.contextCompression,
    recentTokenBudget: resolveRecentMessageTokenBudget({
      effectiveWindowTokens: profile.contextWindowTokens,
      modelMaxOutputTokens: profile.maxTokens
    }),
    requestProtocolVersion: request.requestProtocolVersion,
    includeProviderReplay: input.checkpoint.source.provider === 'openai-responses'
      || input.checkpoint.source.provider === 'anthropic-compatible'
  });
  const compressible = new Set(projection.compressibleMessageIds);
  const coveredMessages = input.session.messages.filter((message) => compressible.has(message.id));
  if (!coveredMessages.length) return undefined;
  const now = input.now ?? new Date().toISOString();
  const previous = current?.summaries.find((summary) => summary.origin === 'epoch_compaction');
  const summary = createEpochCompactionSummary({
    epochIndex: epoch.index,
    seed: epoch.seed,
    coveredMessages,
    now,
    modelId: request.model.id,
    sourceId: request.model.sourceId,
    provider: request.model.provider
  });
  if (isSameCompactionSummary(previous, summary)) return undefined;
  const compression = epoch.compression;
  const keptSummaries: HistorySummary[] = (current?.summaries ?? [])
    .filter((item) => item.origin !== 'epoch_compaction');
  return {
    ...(current ?? {
      version: CONTEXT_COMPRESSION_VERSION,
      summaries: [],
      protectedMessageIds: []
    }),
    summaries: [...keptSummaries, summary],
    lastCompressedAt: now,
    lastFailureReason: undefined,
    lastDeferredReason: undefined,
    stats: addContextCompactionStats(stats, {
      epochCount: Math.max(1, epoch.totalRollovers - (stats?.epochCount ?? 0)),
      beforeTokens: compression?.beforeTokens ?? 0,
      afterTokens: compression?.afterTokens ?? 0,
      lastEpochIndex: epoch.index
    })
  };
}
