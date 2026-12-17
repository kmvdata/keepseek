import type { KeepseekLanguage } from '../shared/i18n';
import type { ContextCompressionSettings } from '../shared/modelProfiles';
import type {
  ChatMessage,
  ChatMessageContextMeta,
  ContextCompressionState,
  ContextProjectionMetadata,
  HistorySummary
} from '../shared/types';
import { estimateTokenCount } from './tokenEstimate';
import { CURRENT_AGENT_PROTOCOL_VERSION } from './protocol';

export const CONTEXT_COMPRESSION_VERSION = 1;

export interface HistoryProjectionInput {
  history: ChatMessage[];
  prompt: string;
  language: KeepseekLanguage;
  contextCompression?: ContextCompressionState;
  settings: ContextCompressionSettings;
  /** Upper bound for the verbatim recent window; the latest turn is always kept. */
  recentTokenBudget?: number;
  /** Current request protocol identifier for projection diagnostics. */
  requestProtocolVersion?: number;
  /** Count provider-native replay only for a Responses request lane. */
  includeProviderReplay?: boolean;
  /** Optional fallback cap: when no summary is available (refreshes keep failing)
   *  and the projection exceeds this token budget, truncate to the recent window
   *  instead of growing without bound. Omit on normal paths. */
  maxProjectionTokens?: number;
}

export interface HistoryProjectionResult {
  history: ChatMessage[];
  syntheticSystemMessages: string[];
  metadata: ContextProjectionMetadata;
  protectedMessageIds: string[];
  recentMessageIds: string[];
  compressibleMessageIds: string[];
  usedSummaryIds: string[];
}

interface ProtectionContext {
  index: number;
  firstUserMessageId?: string;
  lastUserMessageId?: string;
  pendingMessageIds?: Set<string>;
  settledMessageIds?: Set<string>;
}

// These patterns protect durable user intent, not every sentence that happens
// to contain a common Chinese phrase. "是不是", "总是报错" and similar wording
// used to pin whole user turns forever and made a small window impossible to
// compact. Keep only explicit retention/correction forms.
const EXPLICIT_MEMORY_PATTERN = /(?:记住(?:这一点|这个|以下|这次|，|,|\s)|请记住|不要忘记|别忘记|别忘|以后都按|以后请|今后请|始终按照|始终使用|总是按照|总是使用|偏好是|约束是|\bremember\b|\bkeep this\b|\bdon't forget\b|\bdo not forget\b|\bfrom now on\b|\bpreference\b|\bconstraint\b)/iu;
const USER_CORRECTION_PATTERN = /(?:^|[，。！？；,.!?;\s])(?:不对[，,。！!？?]|不是这样|不是这个意思|你理解错了|纠正一下|更正一下|我说的是|刚才说错|刚才说错了|实际上[，,]|actually[,\s]|to be clear[,\s]|that's not\b|that is not\b|correction[:：\s])/iu;
const ERROR_MARKER_PATTERN = /(?:stack trace|traceback|assertionerror|typeerror|referenceerror|syntaxerror|npm err!|error:|exception|failed tests?|test failure|测试失败|报错|错误|异常|失败)/iu;
const STACK_FRAME_PATTERN = /(?:^\s*at\s+\S+|\n\s*at\s+\S+|\n\s*File\s+"[^"]+",\s+line\s+\d+)/u;
const DRAFT_RESULT_PATTERN = /(?:Draft edit|pending change|Prepared .*pending|待确认修改|已准备 .*修改|已写入|已删除|Wrote .*\.|Deleted .*|Draft edit created)/iu;

export function buildHistoryProjection(input: HistoryProjectionInput): HistoryProjectionResult {
  const settings = input.settings;
  const agentHistory = input.history.filter((message) => message.role === 'user' || message.role === 'assistant');

  const recentMessageIds = selectRecentTurnMessageIds(
    agentHistory,
    settings.keepRecentTurns,
    input.recentTokenBudget,
    CURRENT_AGENT_PROTOCOL_VERSION,
    input.includeProviderReplay === true
  );
  const protectedMessageIds = selectProtectedMessageIds(agentHistory, input.contextCompression);
  const summaries = getUsableSummaries(input.contextCompression);
  const coveredMessageIds = new Set(summaries.flatMap((summary) => summary.coveredMessageIds));

  // Cache-first projection: selected messages are append-only. A message enters the
  // projection when it is created and leaves only when a summary refresh covers it —
  // a deliberately low-frequency cache-invalidation point. Sliding a recent-turn
  // window would drop or rewrite mid-history messages every turn, invalidating
  // DeepSeek's prefix cache (byte-identical prefix from token 0) for everything
  // after the first changed message. recentMessageIds therefore only decides
  // compressibility, never projection membership.
  const selectedMessageIds = new Set<string>(protectedMessageIds);
  for (const message of agentHistory) {
    if (!coveredMessageIds.has(message.id)) {
      selectedMessageIds.add(message.id);
    }
  }
  const compressibleMessages = agentHistory.filter((message) => (
    !protectedMessageIds.has(message.id) &&
    !recentMessageIds.has(message.id) &&
    !coveredMessageIds.has(message.id)
  ));
  const syntheticSystemMessages = summaries.map((summary) => formatSyntheticSummaryMessage(summary, input.language));

  // Messages keep their (expandedContent ?? content) form for their whole life in
  // the projection so their serialized bytes never change between turns.
  const projectedHistory = agentHistory.filter((message) => selectedMessageIds.has(message.id));

  // Degraded-mode fallback: if no summary exists (compression refreshes keep
  // failing) and the projection would exceed the caller's token budget, keep only
  // the most recent messages instead of growing without bound until the request
  // exceeds the model context window. This truncation is a rare failure path, not
  // the normal cache-friendly append-only path.
  const history = !summaries.length && input.maxProjectionTokens && projectedHistory.length
    ? capProjectionToTokenBudget(
        projectedHistory,
        input.maxProjectionTokens,
        CURRENT_AGENT_PROTOCOL_VERSION,
        input.includeProviderReplay === true,
        new Set([...protectedMessageIds, ...recentMessageIds])
      )
    : projectedHistory;

  const metadata: ContextProjectionMetadata = {
    usedSummary: summaries.length > 0,
    summaryCount: summaries.length,
    protectedMessageCount: protectedMessageIds.size,
    recentMessageCount: recentMessageIds.size,
    fallbackReason: summaries.length || !compressibleMessages.length ? undefined : 'summary_unavailable'
  };

  return {
    history,
    syntheticSystemMessages,
    metadata,
    protectedMessageIds: Array.from(protectedMessageIds),
    recentMessageIds: Array.from(recentMessageIds),
    compressibleMessageIds: compressibleMessages.map((message) => message.id),
    usedSummaryIds: summaries.map((summary) => summary.id)
  };
}

function capProjectionToTokenBudget(
  messages: ChatMessage[],
  maxTokens: number,
  requestProtocolVersion: number,
  includeProviderReplay: boolean,
  retainedIds: ReadonlySet<string>
): ChatMessage[] {
  // Compaction failure cannot erase protected/recent context. If those alone
  // exceed capacity, request admission must refuse or reduce output explicitly.
  let tokenCount = messages.filter((message) => retainedIds.has(message.id)).reduce((sum, message) =>
    sum + estimateProjectedChatMessageTokens(message, requestProtocolVersion, includeProviderReplay), 0);
  const selected = new Set(retainedIds);
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (selected.has(message.id)) continue;
    const tokens = estimateProjectedChatMessageTokens(message, requestProtocolVersion, includeProviderReplay);
    if (tokenCount + tokens > maxTokens) break;
    selected.add(message.id);
    tokenCount += tokens;
  }
  const capped = messages.filter((message) => selected.has(message.id));
  return capped;
}

export function estimateProjectedChatMessageTokens(
  message: ChatMessage,
  _requestProtocolVersion: number,
  includeProviderReplay = false
): number {
  const content = (message.providerContent ?? message.expandedContent ?? message.content).trim();
  let tokens = estimateTokenCount(`${message.role}\n${content}`) + 4;
  if (message.role !== 'assistant') {
    return tokens;
  }
  for (const round of message.toolRounds ?? []) {
    tokens += estimateTokenCount([
      'assistant',
      round.assistantContent ?? '',
      round.reasoningContent ?? '',
      JSON.stringify(round.toolCalls)
    ].join('\n')) + 4;
    for (const result of round.toolResults) {
      tokens += estimateTokenCount(`tool\n${result.toolCallId}\n${result.content}`) + 4;
    }
  }
  const replayPayload = includeProviderReplay
    ? message.providerReplay?.protocol === 'openai-responses'
      ? message.providerReplay.items
      : message.providerReplay?.protocol === 'anthropic-messages'
        ? message.providerReplay.messages
        : undefined
    : undefined;
  const replayTokens = replayPayload?.length
    ? estimateTokenCount(JSON.stringify(replayPayload)) + replayPayload.length * 4
    : 0;
  return Math.max(tokens, replayTokens);
}

export function getAutoProtectedMessageIds(
  history: readonly ChatMessage[],
  contextCompression?: ContextCompressionState
): Set<string> {
  return selectProtectedMessageIds(
    history.filter((message) => message.role === 'user' || message.role === 'assistant'),
    contextCompression
  );
}

export function getDurableProtectedMessageIds(
  history: readonly ChatMessage[],
  contextCompression?: ContextCompressionState
): Set<string> {
  const agentHistory = history.filter((message) => message.role === 'user' || message.role === 'assistant');
  const firstUserMessageId = agentHistory.find((message) => message.role === 'user')?.id;
  const lastUserMessageId = [...agentHistory].reverse().find((message) => message.role === 'user')?.id;
  const protectedMessageIds = new Set<string>();

  agentHistory.forEach((message, index) => {
    const reason = getAutoProtectionReason(message, {
      index,
      firstUserMessageId,
      lastUserMessageId,
      pendingMessageIds: new Set(contextCompression?.protectionState?.pendingMessageIds),
      settledMessageIds: new Set(contextCompression?.protectionState?.settledMessageIds)
    });
    if (reason && reason !== 'latest_user_request') {
      protectedMessageIds.add(message.id);
    }
  });

  return protectedMessageIds;
}

export function getAutoProtectionReason(
  message: ChatMessage,
  context: ProtectionContext
): string | undefined {
  if (context.pendingMessageIds?.has(message.id) || message.runCheckpoint?.state?.pending
    || message.runCheckpoint?.stopReason === 'uncertain_tool_result'
    || message.runCheckpointArchive?.summary.stopReason === 'uncertain_tool_result') return 'unresolved_host_state';
  // Explicit user constraints and the true first/latest requests outlive artifact
  // settlement. Host receipts and finished proposals do not acquire that privilege.
  if (message.role === 'user' && message.id === context.firstUserMessageId) return 'first_user_request';
  if (message.role === 'user' && message.id === context.lastUserMessageId) return 'latest_user_request';
  if (context.settledMessageIds?.has(message.id)) return undefined;
  if (message.contextMeta?.isProtected) {
    return message.contextMeta.protectedReason?.trim() || 'stored_message_protection';
  }
  if (message.role === 'user' && message.id === context.firstUserMessageId) {
    return 'first_user_request';
  }
  if (message.role === 'user' && message.id === context.lastUserMessageId) {
    return 'latest_user_request';
  }
  if (message.role === 'user' && EXPLICIT_MEMORY_PATTERN.test(message.content)) {
    return 'explicit_user_retention_request';
  }
  if (message.role === 'user' && USER_CORRECTION_PATTERN.test(message.content)) {
    return 'user_correction';
  }
  if (hasSignificantErrorText(message.content, message.role)) {
    return 'important_error_or_test_output';
  }
  if (message.role === 'assistant' && DRAFT_RESULT_PATTERN.test(message.content)) {
    return 'draft_edit_result';
  }
  return undefined;
}

export function createProtectedContextMeta(reason: string): ChatMessageContextMeta {
  return {
    isProtected: true,
    protectedReason: reason
  };
}

function selectProtectedMessageIds(
  history: ChatMessage[],
  contextCompression: ContextCompressionState | undefined
): Set<string> {
  const firstUserMessageId = history.find((message) => message.role === 'user')?.id;
  const lastUserMessageId = [...history].reverse().find((message) => message.role === 'user')?.id;
  const protectedMessageIds = new Set<string>();

  history.forEach((message, index) => {
    const reason = getAutoProtectionReason(message, {
      index,
      firstUserMessageId,
      lastUserMessageId,
      pendingMessageIds: new Set(contextCompression?.protectionState?.pendingMessageIds),
      settledMessageIds: new Set(contextCompression?.protectionState?.settledMessageIds)
    });
    if (reason) {
      protectedMessageIds.add(message.id);
    }
  });

  return protectedMessageIds;
}

function selectRecentTurnMessageIds(
  history: ChatMessage[],
  keepRecentTurns: number,
  recentTokenBudget: number | undefined,
  requestProtocolVersion: number,
  includeProviderReplay: boolean
): Set<string> {
  const ids = new Set<string>();
  const maxTurns = Math.max(1, Math.floor(keepRecentTurns));
  const budget = typeof recentTokenBudget === 'number'
    && Number.isFinite(recentTokenBudget) && recentTokenBudget > 0
    ? Math.floor(recentTokenBudget)
    : undefined;
  let userTurns = 0;
  let usedTokens = 0;
  let end = history.length - 1;
  while (end >= 0) {
    let start = end;
    while (start >= 0 && history[start].role !== 'user') {
      start -= 1;
    }
    const groupStart = start >= 0 ? start : 0;
    const group = history.slice(groupStart, end + 1);
    const groupTokens = group.reduce((total, message) => total
      + estimateProjectedChatMessageTokens(message, requestProtocolVersion, includeProviderReplay), 0);
    if (userTurns > 0 && (userTurns >= maxTurns
      || (budget !== undefined && usedTokens + groupTokens > budget))) {
      break;
    }
    for (const message of group) {
      ids.add(message.id);
    }
    usedTokens += groupTokens;
    if (start < 0) {
      break;
    }
    userTurns += 1;
    end = start - 1;
    if (userTurns >= maxTurns && budget === undefined) {
      break;
    }
  }
  return ids;
}

function getUsableSummaries(contextCompression: ContextCompressionState | undefined): HistorySummary[] {
  return [...(contextCompression?.summaries ?? [])]
    .filter((summary) => summary.content.trim())
    .sort((left, right) => getSummaryTimestamp(left) - getSummaryTimestamp(right));
}

function getSummaryTimestamp(summary: HistorySummary): number {
  const updated = Date.parse(summary.updatedAt);
  if (Number.isFinite(updated)) {
    return updated;
  }
  const created = Date.parse(summary.createdAt);
  return Number.isFinite(created) ? created : 0;
}

function formatSyntheticSummaryMessage(summary: HistorySummary, language: KeepseekLanguage): string {
  const header = language === 'en'
    ? [
        'The following is a compressed summary of earlier KeepSeek conversation history.',
        'It is not a live copy of current workspace files.',
        'When code details matter, use the KeepSeek read-only workspace tools to reread the current files and line ranges mentioned here.'
      ]
    : [
        '以下是 KeepSeek 较早会话历史的压缩摘要。',
        '它不是当前工作区文件内容的实时副本。',
        '当代码细节重要时，请使用 KeepSeek 只读工作区工具重新读取摘要中提到的文件和行段。'
      ];

  return [...header, '', summary.content.trim()].join('\n');
}

function hasSignificantErrorText(content: string, role: ChatMessage['role']): boolean {
  const normalized = content.trim();
  if (!ERROR_MARKER_PATTERN.test(normalized)) {
    return false;
  }
  if (role === 'user') {
    // User prose often mentions "error" or "失败" while asking for a change.
    // Keep it protected only when the pasted content is itself a failure
    // artifact (stack frame or fenced output).
    return normalized.includes('```') || STACK_FRAME_PATTERN.test(normalized);
  }
  return normalized.length > 280 ||
    normalized.split('\n').length >= 3 ||
    normalized.includes('```') ||
    STACK_FRAME_PATTERN.test(normalized);
}
