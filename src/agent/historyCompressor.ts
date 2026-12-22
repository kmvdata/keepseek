import { recordLocalPerformance } from './logging/performanceTrace';
import { applyProviderRequestBudget, loadProviderRequestBudget, loadProviderRequestCalibration, resolveProviderRequestBudget } from './requestBudget';
import { randomUUID, createHash } from 'node:crypto';
import * as vscode from 'vscode';
import {
  getConfiguredRequestRetryBaseMs,
  getConfiguredAgentMaxCost
} from '../shared/config';
import { MissingModelSourceApiKeyError, resolveModelSourceConfig } from '../accounts/accountResolver';
import type { ModelSourceConfigSnapshot, ModelSourceProvider } from '../accounts/types';
import { MODEL_SOURCE_PROVIDERS } from '../accounts/types';
import {
  getAgentContextCompressionSettings,
  getAgentRuntimeProfile,
  type ContextCompressionSettings
} from '../shared/modelProfiles';
import { getErrorMessage } from '../shared/errors';
import { projectDeepSeekContentText } from './multimodal/imageParts';
import type { KeepseekLanguage } from '../shared/i18n';
import type {
  ChatMessage,
  ChatSession,
  ContextCompressionState,
  ContextFile,
  HistorySummary,
  KeepseekModel,
  AgentSettings,
  CurrentRunContext,
  UsageEvent,
  ProviderUsageLedgerRecord,
  ProviderCacheObservation,
  UsagePriceSnapshot,
  UsageSource
} from '../shared/types';
import { createProviderClient } from './providers/factory';
import type { ProviderClientConfig } from './providers/types';
import type { DeepSeekChatRequestBody, DeepSeekMessage } from './deepseek/types';
import type { OpenAiResponsesRequestBody } from './providers/responsesTypes';
import type { AnthropicMessagesRequestBody } from './providers/anthropicTypes';
import {
  isOfficialAnthropicSource,
  requiresModelSourceApiKey
} from '../accounts/sourceCapabilities';
import {
  CONTEXT_COMPRESSION_VERSION,
  buildHistoryProjection,
  estimateProjectedChatMessageTokens,
  getDurableProtectedMessageIds
} from './historyProjection';
import { archiveHistoryMessageForSummary } from './historyArchive';
import { estimateTokenCount } from './tokenEstimate';
import { truncateTextToTokenBudget } from './tokenBudgetText';
import { CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION, buildProviderPayloadProjection, buildProviderRequestProjection } from './providerRequestProjection';
import {
  resolveContextCompressionThresholds,
  resolveContextInputCapacityTokens,
  resolveContextSafetyTokens,
  resolveRecentMessageTokenBudget,
  type ContextCompressionThresholds
} from '../shared/outputBudget';
import { createCompressionSummaryWindow } from './compressionWindow';
import { isCompressionFailureBackoffActive } from './compressionRetry';
import {
  estimateDeepSeekMessageTokens
} from './protocol';
import { createUsageEvent, normalizeDeepSeekUsage } from './usageStats';
import { createUsageLedgerRecords, createUsagePriceSnapshot } from './usageLedger';
import { createProviderCacheObservation } from './cacheObservation';
import { createHistorySummaryProvenance } from '../sessions/historyTruncationContext';

const SUMMARY_INCREMENTAL_CAPACITY_RATIO = 0.05;
const MINIMUM_SUMMARY_INCREMENT_TOKENS = 512;

export interface HistoryCompressionRefreshInput {
  session: ChatSession;
  prompt: string;
  model: KeepseekModel;
  agentSettings: AgentSettings;
  contextFiles: ContextFile[];
  language: KeepseekLanguage;
  settings?: ContextCompressionSettings;
  signal?: AbortSignal;
  currentRunContext?: CurrentRunContext;
  contextInstructions?: string;
  slimToolNames?: string[];
  requestProtocolVersion?: number;
  usageSource?: Extract<UsageSource, 'summary' | 'background'>;
  /** Per-run credentials shared with AgentRunner; optional for direct callers. */
  sourceConfig?: ModelSourceConfigSnapshot;
  calibration?: Parameters<typeof resolveProviderRequestBudget>[0]['calibration'];
}

export interface HistoryCompressionRefreshResult {
  state: ContextCompressionState;
  changed: boolean;
  reason: 'created' | 'updated' | 'skipped' | 'failed';
  failureReason?: string;
  usageEvents?: UsageEvent[];
  usageLedgerRecords?: ProviderUsageLedgerRecord[];
}

export type HistoryCompressionRefreshMode = 'none' | 'sync' | 'background';

export interface CompressionPlanDiagnostics {
  version: 1;
  triggerTokens: number;
  forceTokens: number;
  inputCapacityTokens: number;
  inputBudgetTokens: number;
  compressibleMessageCount: number;
  hasFailureReason: boolean;
  failureReason?: string;
  failureBackoffActive: boolean;
  triggerRatio: number;
  forceRatio: number;
  recentTokenBudgetScale: number;
}

export interface HistoryCompressionRefreshPlan {
  state: ContextCompressionState;
  changed: boolean;
  mode: HistoryCompressionRefreshMode;
  /** Exact decision inputs, shared with the usage diagnostics view. */
  diagnostics?: CompressionPlanDiagnostics;
  reason:
    | 'aborted'
    | 'no_compressible_messages'
    | 'fresh_enough'
    | 'force_context_limit'
    | 'missing_summary_near_context_limit'
    | 'background_refresh';
}

export interface HistorySummaryCompletionResult {
  content: string;
  usageEvent?: UsageEvent;
  usageLedgerRecords?: ProviderUsageLedgerRecord[];
}

export type HistorySummaryCompletion = (input: {
  model: KeepseekModel;
  messages: DeepSeekMessage[];
  maxTokens: number;
  language: KeepseekLanguage;
  signal?: AbortSignal;
}) => Promise<string | HistorySummaryCompletionResult>;

export class HistoryCompressor {
  private readonly previousCacheObservationByScope = new Map<string, ProviderCacheObservation>();

  public constructor(
    private readonly completion?: HistorySummaryCompletion,
    private readonly globalStorageUri?: vscode.Uri
  ) {}

  public async prepareInput(input: HistoryCompressionRefreshInput): Promise<HistoryCompressionRefreshInput> {
    const measured = measureCompressionProjection(input, input.session.contextCompression);
    const calibration = await loadProviderRequestCalibration({ model: input.model,
      provider: measured.provider, sourceId: input.sourceConfig?.sourceId ?? input.model.sourceId,
      baseUrl: input.sourceConfig?.baseUrl, body: measured.body, calibration: input.calibration }, this.globalStorageUri);
    return { ...input, calibration };
  }

  public planRefresh(input: HistoryCompressionRefreshInput): HistoryCompressionRefreshPlan {
    const settings = input.settings ?? getAgentContextCompressionSettings(input.model, input.agentSettings);
    const protectedState = this.createProtectedState(input.session);

    if (input.signal?.aborted) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        mode: 'none',
        reason: 'aborted'
      };
    }

    const summaryInput = this.createSummaryRefreshInput(input, settings, protectedState.state);
    const current = measureCompressionProjection(input, protectedState.state);
    const thresholds = resolveCompressionThresholds(current.budget.modelMaxOutputTokens,
      current.budget.effectiveWindowTokens, current.budget.safetyTokens, settings);
    const previous = protectedState.state.lastCompression;
    if (previous && previous.netReleasedTokens <= current.budget.safetyTokens
      && previous.protectedCount === current.protectedCount
      && (previous.fingerprint === current.fingerprint || current.budget.estimatedInputTokens <= previous.beforeTokens + current.budget.safetyTokens)) {
      return { state: protectedState.state, changed: protectedState.changed, mode: 'none', reason: 'fresh_enough' };
    }
    if (!summaryInput.newCompressibleMessages.length) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        mode: 'none',
        reason: 'no_compressible_messages'
      };
    }

    if (!this.shouldRefreshSummary({
      input,
      settings,
      hasSummary: protectedState.state.summaries.length > 0,
      newCompressibleMessages: summaryInput.newCompressibleMessages,
      inputBudgetTokens: current.budget.inputBudgetTokens,
      thresholds
    })) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        mode: 'none',
        reason: 'fresh_enough'
      };
    }

    if (current.budget.inputBudgetTokens >= thresholds.forceTokens) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        mode: 'sync',
        reason: 'force_context_limit'
      };
    }

    if (!protectedState.state.summaries.length && current.budget.inputBudgetTokens >= thresholds.triggerTokens) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        mode: 'sync',
        reason: 'missing_summary_near_context_limit'
      };
    }

    return {
      state: protectedState.state,
      changed: protectedState.changed,
      mode: 'background',
      reason: 'background_refresh'
    };
  }

  public async refresh(input: HistoryCompressionRefreshInput): Promise<HistoryCompressionRefreshResult> {
    input = await this.prepareInput(input);
    const started = performance.now();
    const before = measureCompressionProjection(input, input.session.contextCompression);
    const settings = input.settings ?? getAgentContextCompressionSettings(input.model, input.agentSettings);
    const protectedState = this.createProtectedState(input.session);

    const previous = protectedState.state.lastCompression;
    if (previous && previous.netReleasedTokens <= before.budget.safetyTokens
      && previous.protectedCount === before.protectedCount
      && previous.fingerprint === before.fingerprint) {
      return { state: protectedState.state, changed: protectedState.changed, reason: 'skipped' };
    }

    if (input.signal?.aborted) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        reason: 'skipped'
      };
    }

    const summaryInput = this.createSummaryRefreshInput(input, settings, protectedState.state);
    const thresholds = resolveCompressionThresholds(before.budget.modelMaxOutputTokens,
      before.budget.effectiveWindowTokens, before.budget.safetyTokens, settings);

    if (!this.shouldRefreshSummary({
      input,
      settings,
      hasSummary: protectedState.state.summaries.length > 0,
      newCompressibleMessages: summaryInput.newCompressibleMessages,
      inputBudgetTokens: before.budget.inputBudgetTokens,
      thresholds
    })) {
      return {
        state: protectedState.state,
        changed: protectedState.changed,
        reason: 'skipped'
      };
    }

    try {
      const summaryBudgetTokens = resolveSummaryBudgetTokens(settings.summaryBudgetTokens, before.budget);
      const previousSummaries = protectedState.state.summaries.filter((summary) => summary.content.trim());
      const previousCoveredIds = previousSummaries.flatMap((summary) => summary.coveredMessageIds);
      const provider = resolveSummaryProvider(input);
      let selectionBudget = resolveSummaryInputTokenBudget(
        before.budget,
        summaryBudgetTokens,
        input.calibration?.estimatorScale
      );
      let summaryBatch = this.buildSummaryMessages({
        messagesToSummarize: summaryInput.newCompressibleMessages,
        summaryBudgetTokens,
        maxInputTokens: selectionBudget,
        language: input.language,
        previousSummaries,
        session: input.session
      });
      while (summaryBatch.includedMessageIds.length) {
        const budget = resolveProviderRequestBudget({
          model: input.model,
          provider,
          body: buildSummaryRequestMeasurementBody({
            provider,
            modelId: input.model.id,
            messages: summaryBatch.messages,
            maxTokens: summaryBudgetTokens
          }),
          calibration: input.calibration,
          maxOutputTokensCap: summaryBudgetTokens
        });
        if (budget.actualMaxOutputTokens >= summaryBudgetTokens) break;
        selectionBudget = Math.floor(selectionBudget * 0.8);
        if (selectionBudget < 128) {
          summaryBatch = { messages: [], includedMessageIds: [] };
          break;
        }
        summaryBatch = this.buildSummaryMessages({
          messagesToSummarize: summaryInput.newCompressibleMessages,
          summaryBudgetTokens,
          maxInputTokens: selectionBudget,
          language: input.language,
          previousSummaries,
          session: input.session
        });
      }
      if (!summaryBatch.includedMessageIds.length) {
        throw new Error('History summary input exceeds available context capacity / 历史摘要输入超出可用上下文容量');
      }
      const completion = await this.completeSummary({
        model: input.model,
        messages: summaryBatch.messages,
        maxTokens: summaryBudgetTokens,
        language: input.language,
        signal: input.signal,
        usageSource: input.usageSource ?? 'summary',
        sourceConfig: input.sourceConfig,
        calibration: input.calibration,
        sessionId: input.session.id
      });
      if (input.signal?.aborted) return {
        state: protectedState.state, changed: protectedState.changed, reason: 'skipped',
        usageEvents: completion.usageEvent ? [completion.usageEvent] : undefined,
        usageLedgerRecords: completion.usageLedgerRecords
      };
      let content = completion.content.trim();

      if (!content) {
        throw new Error('Context summary result was empty.');
      }
      const coveredMessageIds = Array.from(new Set([
        ...previousCoveredIds,
        ...summaryBatch.includedMessageIds
      ])).filter((id) => input.session.messages.some((message) => message.id === id));
      const coveredMessageIdSet = new Set(coveredMessageIds);
      const coveredMessages = input.session.messages.filter((message) => coveredMessageIdSet.has(message.id));
      const settledFacts = protectedState.state.protectionState?.settledFacts
        ?.filter((fact) => coveredMessageIdSet.has(fact.messageId));
      if (settledFacts?.length) content += `\n\nHost settled facts (audit only; never an approval):\n${JSON.stringify(settledFacts)}`;

      const now = new Date().toISOString();
      const summary: HistorySummary = {
        id: randomUUID(),
        content,
        coveredMessageIds,
        provenance: createHistorySummaryProvenance(coveredMessages),
        createdAt: now,
        updatedAt: now,
        tokenEstimate: estimateTokenCount(content),
        modelId: input.model.id,
        sourceId: input.sourceConfig?.sourceId ?? input.model.sourceId,
        provider: input.sourceConfig?.provider ?? input.model.provider,
        version: CONTEXT_COMPRESSION_VERSION
      };
      const candidate: ContextCompressionState = { ...protectedState.state,
        summaries: [summary], lastCompressedAt: now, lastFailureReason: undefined };
      const after = measureCompressionProjection(input, candidate);
      const netReleasedTokens = before.budget.estimatedInputTokens - after.budget.estimatedInputTokens;
      const lastCompression: NonNullable<ContextCompressionState['lastCompression']> = {
        version: 1, fingerprint: before.fingerprint, beforeTokens: before.budget.estimatedInputTokens,
        afterTokens: after.budget.estimatedInputTokens, netReleasedTokens, durationMs: performance.now() - started,
        protectedCount: before.protectedCount, compressibleCount: before.compressibleCount,
        costKnown: completion.usageEvent?.pricingStatus === 'priced'
      };
      recordLocalPerformance({ type: 'context_compression', sessionId: input.session.id, compression: lastCompression,
        estimatedPromptTokens: lastCompression.beforeTokens, afterEstimatedPromptTokens: lastCompression.afterTokens,
        protectedMessageCount: before.protectedCount, compressibleMessageCount: before.compressibleCount });
      if (netReleasedTokens <= 0) return {
        state: { ...protectedState.state, lastCompression, lastFailureReason: 'summary_no_net_gain' },
        changed: true, reason: 'failed', failureReason: 'summary_no_net_gain',
        usageEvents: completion.usageEvent ? [completion.usageEvent] : undefined, usageLedgerRecords: completion.usageLedgerRecords
      };
      return {
        state: {
          ...protectedState.state,
          lastCompression,
          version: CONTEXT_COMPRESSION_VERSION,
          summaries: [summary],
          protectedMessageIds: protectedState.state.protectedMessageIds,
          lastCompressedAt: now,
          lastFailureReason: undefined
        },
        changed: true,
        reason: previousSummaries.length ? 'updated' : 'created',
        usageEvents: completion.usageEvent ? [completion.usageEvent] : undefined,
        usageLedgerRecords: completion.usageLedgerRecords
      };
    } catch (error) {
      const failureReason = summarizeFailureReason(error);
      const failedCompression: NonNullable<ContextCompressionState['lastCompression']> = {
        version: 1,
        fingerprint: before.fingerprint,
        beforeTokens: before.budget.estimatedInputTokens,
        afterTokens: before.budget.estimatedInputTokens,
        netReleasedTokens: 0,
        durationMs: performance.now() - started,
        protectedCount: before.protectedCount,
        compressibleCount: before.compressibleCount,
        costKnown: error instanceof HistorySummaryRequestError
          && error.usageLedgerRecords.length > 0
          && error.usageLedgerRecords.every((record) => record.pricingStatus === 'priced')
      };
      return {
        state: {
          ...protectedState.state,
          lastCompression: failedCompression,
          lastFailureReason: failureReason
        },
        changed: true,
        reason: 'failed',
        failureReason,
        usageLedgerRecords: error instanceof HistorySummaryRequestError
          ? error.usageLedgerRecords
          : undefined
      };
    }
  }

  private createProtectedState(session: ChatSession): {
    state: ContextCompressionState;
    changed: boolean;
  } {
    const currentState = createCompressionState(session.contextCompression);
    const protectedMessageIds = getMergedProtectedMessageIds(session.messages, currentState);
    return {
      state: {
        ...currentState,
        protectedMessageIds
      },
      changed: hasProtectedMessageIdsChanged(currentState.protectedMessageIds, protectedMessageIds)
    };
  }

  private createSummaryRefreshInput(
    input: HistoryCompressionRefreshInput,
    settings: ContextCompressionSettings,
    state: ContextCompressionState
  ): {
    newCompressibleMessages: ChatMessage[];
  } {
    const profile = getAgentRuntimeProfile(input.model, input.agentSettings);
    const projection = buildHistoryProjection({
      history: input.session.messages,
      prompt: input.prompt,
      language: input.language,
      contextCompression: state,
      settings,
      recentTokenBudget: resolveRecentMessageTokenBudget({
        effectiveWindowTokens: profile.contextWindowTokens,
        modelMaxOutputTokens: profile.maxTokens
      }),
      requestProtocolVersion: input.requestProtocolVersion,
      includeProviderReplay: input.sourceConfig?.provider === 'openai-responses'
        || input.sourceConfig?.provider === 'anthropic-compatible'
    });
    const newCompressibleMessages = input.session.messages.filter((message) => (
      projection.compressibleMessageIds.includes(message.id)
    ));
    return {
      newCompressibleMessages
    };
  }

  private shouldRefreshSummary(input: {
    input: HistoryCompressionRefreshInput;
    settings: ContextCompressionSettings;
    hasSummary: boolean;
    newCompressibleMessages: ChatMessage[];
    inputBudgetTokens: number;
    thresholds: ContextCompressionThresholds;
  }): boolean {
    if (!input.newCompressibleMessages.length) {
      return false;
    }

    if (input.inputBudgetTokens < input.thresholds.triggerTokens) {
      return false;
    }

    // C3 失败自锁：上次摘要刷新失败时暂停自动刷新，避免在缓存已受伤的情况下
    // 反复触发可能再次失败的刷新（每次成功刷新都会重写前缀）。只有接近/超过
    // 强制上限时才允许重试，保护上下文窗口。
    if (input.input.session.contextCompression?.lastFailureReason
      && input.inputBudgetTokens < input.thresholds.forceTokens) {
      return false;
    }

    if (input.hasSummary && input.inputBudgetTokens < input.thresholds.forceTokens) {
      const includeProviderReplay = input.input.sourceConfig?.provider === 'openai-responses'
        || input.input.sourceConfig?.provider === 'anthropic-compatible';
      const newCompressibleTokens = input.newCompressibleMessages.reduce((total, message) => total
        + estimateProjectedChatMessageTokens(
          message,
          input.input.requestProtocolVersion ?? CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION,
          includeProviderReplay
        ), 0);
      const minimumIncrement = Math.max(
        MINIMUM_SUMMARY_INCREMENT_TOKENS,
        Math.floor(input.thresholds.inputCapacityTokens * SUMMARY_INCREMENTAL_CAPACITY_RATIO)
      );
      return newCompressibleTokens >= minimumIncrement;
    }

    return true;
  }

  private buildSummaryMessages(input: {
    messagesToSummarize: ChatMessage[];
    summaryBudgetTokens: number;
    maxInputTokens: number;
    language: KeepseekLanguage;
    previousSummaries: readonly HistorySummary[];
    session: ChatSession;
  }): { messages: DeepSeekMessage[]; includedMessageIds: string[] } {
    const system = getSummarySystemPrompt(input.language);
    const header = getSummaryInputHeader(input.language);
    const previousSummary = input.previousSummaries
      .map((summary) => summary.content.trim())
      .filter(Boolean)
      .join('\n\n');
    const previousSummaryBudget = Math.max(0, Math.floor(input.maxInputTokens * 0.3));
    const boundedPreviousSummary = truncateTextToTokenBudget(
      previousSummary,
      previousSummaryBudget,
      input.language === 'en'
        ? '[... earlier summary omitted for space ...]'
        : '[... 旧摘要因空间不足省略 ...]'
    );
    const baseUser = buildSummaryUserPrompt({
      ...input,
      formattedMessages: header,
      previousSummary: boundedPreviousSummary
    });
    const fixedTokens = estimateDeepSeekMessageTokens({ role: 'system', content: system })
      + estimateDeepSeekMessageTokens({ role: 'user', content: baseUser });
    if (fixedTokens >= input.maxInputTokens) {
      return { messages: [], includedMessageIds: [] };
    }
    const blocks: string[] = [header];
    const includedMessageIds: string[] = [];
    let remaining = input.maxInputTokens - fixedTokens;
    for (const message of input.messagesToSummarize) {
      const fullBlock = formatMessageForSummary(message);
      const fullTokens = estimateTokenCount(fullBlock) + 2;
      if (fullTokens <= remaining) {
        blocks.push(fullBlock);
        includedMessageIds.push(message.id);
        remaining -= fullTokens;
        continue;
      }
      const archive = archiveHistoryMessageForSummary(input.session, message, fullBlock);
      const marker = archive
        ? (input.language === 'en'
          ? `\n[... message content omitted; full text: keepseek-archive:${archive.id} ...]`
          : `\n[... 消息正文已省略；完整内容：keepseek-archive:${archive.id} ...]`)
        : '';
      if (remaining < estimateTokenCount(marker) + 2) {
        break;
      }
      const truncated = truncateTextToTokenBudget(fullBlock, remaining - 2, marker);
      blocks.push(truncated);
      includedMessageIds.push(message.id);
      remaining = 0;
      break;
    }
    if (!includedMessageIds.length) {
      return { messages: [], includedMessageIds: [] };
    }
    const user = buildSummaryUserPrompt({
      ...input,
      formattedMessages: blocks.join('\n\n'),
      previousSummary: boundedPreviousSummary
    });
    return {
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      includedMessageIds
    };
  }

  private async completeSummary(input: {
    model: KeepseekModel;
    messages: DeepSeekMessage[];
    maxTokens: number;
    language: KeepseekLanguage;
    signal?: AbortSignal;
    usageSource: Extract<UsageSource, 'summary' | 'background'>;
    sourceConfig?: ModelSourceConfigSnapshot;
    calibration?: HistoryCompressionRefreshInput['calibration'];
    sessionId?: string;
  }): Promise<HistorySummaryCompletionResult> {
    const runtimeProfile = getAgentRuntimeProfile(input.model, {
      thinkingEnabled: false,
      reasoningEffort: 'high',
      compressionThreshold: 'balanced'
    });
    // `input.maxTokens` is the summary budget, not the model output limit.
    const summaryMaxTokens = Math.max(1, Math.min(
      Math.floor(input.maxTokens),
      runtimeProfile.maxTokens
    ));
    // This background/pre-run compressor has no durable task reservation
    // owner. Under a positive cost limit leave history intact; the runtime's
    // epoch summarizer uses the shared task ledger and can compact safely.
    if (getConfiguredAgentMaxCost() > 0) {
      throw new Error('Standalone history summary skipped: no shared task cost reservation; runtime compaction remains available / 独立历史摘要未发送：无法共享任务费用预留，将保留历史并由运行时按任务预算压缩');
    }
    if (this.completion) {
      const provider = resolveSummaryProvider(input);
      const budget = resolveProviderRequestBudget({
        model: input.model,
        provider,
        body: buildSummaryRequestMeasurementBody({
          provider,
          modelId: input.model.id,
          messages: input.messages,
          maxTokens: summaryMaxTokens
        }),
        calibration: input.calibration,
        maxOutputTokensCap: summaryMaxTokens
      });
      if (budget.actualMaxOutputTokens < 1) throw new Error('Summary input exceeds context capacity / 摘要输入超出上下文容量');
      const result = await this.completion({ ...input, maxTokens: budget.actualMaxOutputTokens });
      return typeof result === 'string' ? { content: result } : result;
    }

    const clientConfig = await getSummaryClientConfig(
      this.globalStorageUri,
      input.language,
      input.sourceConfig,
      input.model.sourceId
    );
    const body: DeepSeekChatRequestBody | OpenAiResponsesRequestBody | AnthropicMessagesRequestBody = clientConfig.provider === 'openai-responses'
      ? {
          model: input.model.id,
          input: input.messages.map((message) => ({
            role: message.role === 'tool' ? 'user' : message.role,
            content: message.content ?? ''
          })),
          stream: true,
          store: false,
          // Deterministic summaries reduce unrelated byte drift at the
          // unavoidable summary cache-reset boundary.
          temperature: 0,
          max_output_tokens: summaryMaxTokens
        }
      : clientConfig.provider === 'anthropic-compatible'
        ? {
            model: input.model.id,
            system: input.messages
              .filter((message) => message.role === 'system' && typeof message.content === 'string')
              .map((message) => ({ type: 'text', text: projectDeepSeekContentText(message.content) })),
            messages: input.messages
              .filter((message) => message.role === 'user' && typeof message.content === 'string')
              .map((message) => ({
                role: 'user' as const,
                content: [{ type: 'text' as const, text: projectDeepSeekContentText(message.content) }]
              })),
            stream: true,
            max_tokens: summaryMaxTokens,
            temperature: 0,
            cache_control: isOfficialAnthropicSource(clientConfig)
              ? { type: 'ephemeral' }
              : undefined
          }
        : {
          model: input.model.id,
          messages: input.messages,
          stream: true,
          enable_thinking: clientConfig.provider === 'qwencloud' ? false : undefined,
          thinking: clientConfig.provider === 'deepseek' ? { type: 'disabled' } : undefined,
          // Deterministic summaries: a stable completion reduces unrelated byte drift
          // between refreshes (the covered-message change is the unavoidable part).
          temperature: 0,
          max_tokens: summaryMaxTokens,
          stream_options: {
            include_usage: true
          }
        };
    const budget = await loadProviderRequestBudget({ model: input.model, sourceId: clientConfig.sourceId,
      baseUrl: clientConfig.baseUrl, provider: clientConfig.provider, body,
      calibration: input.calibration, maxOutputTokensCap: summaryMaxTokens }, this.globalStorageUri);
    applyProviderRequestBudget(body, budget);
    const requestId = randomUUID();
    const protocol = clientConfig.provider === 'openai-responses'
      ? 'openai-responses'
      : clientConfig.provider === 'anthropic-compatible'
        ? 'anthropic-messages'
        : 'chat-completions';
    const createSnapshot = (requestStartedAt: string): UsagePriceSnapshot => createUsagePriceSnapshot({
      originalModelId: input.model.id,
      sourceId: clientConfig.sourceId,
      provider: clientConfig.provider,
      protocol,
      supportsBilling: clientConfig.supportsBilling,
      requestStartedAt
    });
    const fallbackSnapshot = createSnapshot(new Date().toISOString());
    const attemptSnapshots: UsagePriceSnapshot[] = [];
    const attemptCacheObservations: ProviderCacheObservation[] = [];
    const cacheScope = `${input.sessionId ?? 'unknown-session'}\u0000${input.usageSource}`;
    const previousCacheObservation = this.previousCacheObservationByScope.get(cacheScope);
    const createObservation = (attemptIndex: number) => createProviderCacheObservation({
      requestId,
      attemptIndex,
      source: input.usageSource,
      sourceId: clientConfig.sourceId,
      provider: clientConfig.provider,
      baseUrl: clientConfig.baseUrl,
      body,
      taskId: input.sessionId,
      runId: `summary:${input.sessionId ?? requestId}`,
      requestProtocolVersion: CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION,
      previous: attemptIndex > 0 ? attemptCacheObservations[0] ?? previousCacheObservation : previousCacheObservation,
      historyCompacted: true
    });
    const response = await createProviderClient(clientConfig.provider).createModelResponse(clientConfig, {
      body,
      language: input.language,
      signal: input.signal,
      requestId,
      onAttempt: ({ attemptIndex, startedAt }) => {
        attemptSnapshots[attemptIndex] = createSnapshot(startedAt);
        attemptCacheObservations[attemptIndex] = createObservation(attemptIndex);
      }
    });

    while (attemptSnapshots.length < (response.attemptCount ?? 1)) {
      const attemptIndex = attemptSnapshots.length;
      attemptSnapshots.push(attemptSnapshots.length === 0
        ? fallbackSnapshot
        : createSnapshot(new Date().toISOString()));
      attemptCacheObservations[attemptIndex] = createObservation(attemptIndex);
    }
    const normalizedUsage = normalizeDeepSeekUsage(response.usage);
    const usageLedgerRecords = createUsageLedgerRecords({
      requestId,
      attempts: attemptSnapshots,
      usage: normalizedUsage,
      source: input.usageSource,
      cacheObservations: attemptCacheObservations
    }).map((record) => ({ ...record, requestBudget: budget }));
    if (response.ok && normalizedUsage) {
      const observation = usageLedgerRecords.find((record) => record.kind === 'usage_response')?.cacheObservation;
      if (observation) this.previousCacheObservationByScope.set(cacheScope, observation);
    }

    if (!response.ok || response.finishReason === 'length') {
      throw new HistorySummaryRequestError(response.error ?? (response.finishReason === 'length' ? 'Context summary output was truncated; covered history was not advanced.' : 'Context summary request failed.'), usageLedgerRecords);
    }

    const billed = usageLedgerRecords.find((record) => record.kind === 'usage_response');
    return {
      content: response.message?.content ?? '',
      usageLedgerRecords,
      usageEvent: normalizedUsage
        ? createUsageEvent({
            usage: normalizedUsage,
            cost: billed?.cost ?? 0,
            currency: billed?.currency ?? '',
            sourceId: clientConfig.sourceId,
            modelId: input.model.id,
            provider: clientConfig.provider,
            protocol,
            pricingStatus: billed?.pricingStatus ?? 'unavailable',
            unpricedReason: billed?.unpricedReason,
            ledgerRecorded: true,
            providerAttemptCount: usageLedgerRecords.length,
            requestId,
            source: input.usageSource
          })
        : undefined
    };
  }
}

class HistorySummaryRequestError extends Error {
  public constructor(
    message: string,
    public readonly usageLedgerRecords: ProviderUsageLedgerRecord[]
  ) {
    super(message);
  }
}

export function measureCompressionProjection(input: HistoryCompressionRefreshInput, state?: ContextCompressionState) {
  const p = buildProviderRequestProjection({ model: input.model, agentSettings: input.agentSettings,
    contextFiles: input.contextFiles, currentRunContext: input.currentRunContext, contextInstructions: input.contextInstructions,
    history: input.session.messages, contextCompression: state, language: input.language, prompt: input.prompt,
    slimToolNames: input.slimToolNames, requestProtocolVersion: input.requestProtocolVersion,
    provider: input.sourceConfig?.provider, sourceId: input.sourceConfig?.sourceId, baseUrl: input.sourceConfig?.baseUrl });
  const provider: ModelSourceProvider = input.sourceConfig?.provider
    ?? (MODEL_SOURCE_PROVIDERS.includes(input.model.provider as ModelSourceProvider)
      ? input.model.provider as ModelSourceProvider : 'openai-compatible');
  const body = buildProviderPayloadProjection({ modelId: input.model.id, maxOutputTokens: p.runtimeProfile.maxTokens,
    provider, messages: p.messages, tools: p.tools, native: p.responses
      ? { protocol: 'openai-responses', ...p.responses }
      : p.anthropic ? { protocol: 'anthropic-messages', ...p.anthropic } : undefined });
  return { body, provider, budget: resolveProviderRequestBudget({ model: input.model, provider, body,
      sourceId: input.sourceConfig?.sourceId ?? input.model.sourceId, baseUrl: input.sourceConfig?.baseUrl,
      calibration: input.calibration }),
    fingerprint: createHash('sha256').update(JSON.stringify({ body, output: p.runtimeProfile.maxTokens,
      window: p.runtimeProfile.contextWindowTokens, calibration: input.calibration,
      source: input.sourceConfig?.sourceId ?? input.model.sourceId, endpoint: input.sourceConfig?.baseUrl })).digest('hex'),
    protectedCount: p.historyProjection.protectedMessageIds.length, compressibleCount: p.historyProjection.compressibleMessageIds.length };
}

function createCompressionState(state: ContextCompressionState | undefined): ContextCompressionState {
  return {
    version: CONTEXT_COMPRESSION_VERSION,
    summaries: [...(state?.summaries ?? [])]
      .filter((summary) => summary.content.trim())
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt)),
    protectedMessageIds: Array.from(new Set(state?.protectedMessageIds ?? [])),
    lastCompressedAt: state?.lastCompressedAt,
    lastFailureReason: state?.lastFailureReason,
    protectionState: state?.protectionState, lastCompression: state?.lastCompression
  };
}

function getMergedProtectedMessageIds(
  messages: readonly ChatMessage[],
  state: ContextCompressionState
): string[] {
  return Array.from(getDurableProtectedMessageIds(messages, state));
}

function hasProtectedMessageIdsChanged(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) {
    return true;
  }
  const leftIds = new Set(left);
  return right.some((id) => !leftIds.has(id));
}

function resolveCompressionThresholds(
  modelMaxOutputTokens: number,
  effectiveWindowTokens: number,
  safetyTokens: number,
  settings: ContextCompressionSettings
): ContextCompressionThresholds {
  return resolveContextCompressionThresholds({
    effectiveWindowTokens,
    modelMaxOutputTokens,
    safetyTokens,
    triggerRatio: settings.triggerRatio,
    forceRatio: settings.forceRatio
  });
}

function resolveSummaryProvider(input: {
  model: KeepseekModel;
  sourceConfig?: ModelSourceConfigSnapshot;
}): ModelSourceProvider {
  if (input.sourceConfig) {
    return input.sourceConfig.provider;
  }
  return MODEL_SOURCE_PROVIDERS.includes(input.model.provider as ModelSourceProvider)
    ? input.model.provider as ModelSourceProvider
    : 'openai-compatible';
}

function resolveSummaryBudgetTokens(
  configuredBudget: number,
  budget: {
    effectiveWindowTokens: number;
    modelMaxOutputTokens: number;
    safetyTokens: number;
  }
): number {
  const capacity = resolveContextInputCapacityTokens({
    effectiveWindowTokens: budget.effectiveWindowTokens,
    modelMaxOutputTokens: budget.modelMaxOutputTokens,
    safetyTokens: budget.safetyTokens
  });
  const byWindow = Math.max(512, Math.floor(capacity * 0.25));
  return Math.max(1, Math.min(
    Math.max(1, Math.floor(configuredBudget)),
    budget.modelMaxOutputTokens,
    byWindow
  ));
}

function resolveSummaryInputTokenBudget(
  budget: { effectiveWindowTokens: number; modelMaxOutputTokens: number },
  summaryBudgetTokens: number,
  estimatorScale: number | undefined
): number {
  const safety = resolveContextSafetyTokens(Math.ceil(budget.effectiveWindowTokens * 1.08));
  // The summary request reserves only its own output budget, not the main
  // model's full output target. Using the main input capacity here would
  // reserve that target twice and force needlessly small summary batches.
  const raw = Math.max(1, Math.floor(budget.effectiveWindowTokens)
    - summaryBudgetTokens
    - safety);
  return Math.max(1, Math.floor(raw / Math.max(1, estimatorScale ?? 1.08)));
}

function buildSummaryRequestMeasurementBody(input: {
  provider: ModelSourceProvider;
  modelId: string;
  messages: DeepSeekMessage[];
  maxTokens: number;
}): DeepSeekChatRequestBody | OpenAiResponsesRequestBody | AnthropicMessagesRequestBody {
  if (input.provider === 'openai-responses') {
    return {
      model: input.modelId,
      input: input.messages.map((message) => ({
        role: message.role === 'tool' ? 'user' : message.role,
        content: message.content ?? ''
      })),
      stream: true,
      store: false,
      temperature: 0,
      max_output_tokens: input.maxTokens
    };
  }
  if (input.provider === 'anthropic-compatible') {
    return {
      model: input.modelId,
      system: input.messages
        .filter((message) => message.role === 'system' && typeof message.content === 'string')
        .map((message) => ({ type: 'text' as const, text: projectDeepSeekContentText(message.content) })),
      messages: input.messages
        .filter((message) => message.role === 'user' && typeof message.content === 'string')
        .map((message) => ({
          role: 'user' as const,
          content: [{ type: 'text' as const, text: projectDeepSeekContentText(message.content) }]
        })),
      stream: true,
      max_tokens: input.maxTokens,
      temperature: 0
    };
  }
  return {
    model: input.modelId,
    messages: input.messages,
    stream: true,
    enable_thinking: input.provider === 'qwencloud' ? false : undefined,
    thinking: input.provider === 'deepseek' ? { type: 'disabled' } : undefined,
    temperature: 0,
    max_tokens: input.maxTokens,
    stream_options: { include_usage: true }
  };
}

function getSummarySystemPrompt(language: KeepseekLanguage): string {
  if (language === 'en') {
    return [
      'You summarize earlier KeepSeek chat history for a coding agent.',
      'Do not invent file contents, decisions, errors, or user preferences.',
      'Compress large code blocks into file paths, symbols, line ranges, intent, and unresolved questions.',
      'Preserve user constraints, confirmed decisions, important errors/test failures, completed work, blockers, and paths that should be reread with workspace tools.',
      'Return structured plain text only.'
    ].join('\n');
  }

  return [
    '你负责为 KeepSeek 代码 Agent 压缩较早的对话历史。',
    '不要编造文件内容、决策、错误信息或用户偏好。',
    '把大段代码压缩成文件路径、符号、行段、关注点和未解决问题。',
    '必须保留用户约束、已确认决策、重要错误/测试失败、已完成事项、阻塞项，以及需要用工作区工具重新读取的路径线索。',
    '只输出结构化纯文本。'
  ].join('\n');
}

function buildSummaryUserPrompt(input: {
  messagesToSummarize: ChatMessage[];
  summaryBudgetTokens: number;
  language: KeepseekLanguage;
  formattedMessages: string;
  previousSummary?: string;
}): string {
  const headings = input.language === 'en'
    ? [
        'User goals',
        'Confirmed decisions and constraints',
        'Important errors or test failures',
        'Relevant files, symbols, directories, and line ranges',
        'Completed work',
        'Current blockers and todos',
        'Paths or references to reread with KeepSeek tools'
      ]
    : [
        '用户核心需求',
        '已确认决策与约束',
        '重要错误或测试失败',
        '相关文件、符号、目录与行段',
        '已完成事项',
        '当前阻塞项与待办',
        '需要用 KeepSeek 工具重新读取的路径或引用'
      ];
  const instruction = input.language === 'en'
    ? `Update the conversation summary. Keep it near ${input.summaryBudgetTokens} tokens or less. If a current summary is provided, merge and replace it rather than repeating or appending to it. Use these headings:\n${headings.map((heading) => `- ${heading}`).join('\n')}`
    : `请更新会话摘要，尽量控制在 ${input.summaryBudgetTokens} token 以内。若提供了当前摘要，请合并替换旧摘要，不要重复或追加。使用这些标题：\n${headings.map((heading) => `- ${heading}`).join('\n')}`;
  const previous = input.previousSummary?.trim()
    ? (input.language === 'en'
      ? `Current summary to update:\n${input.previousSummary}`
      : `需要更新的当前摘要：\n${input.previousSummary}`)
    : '';
  return [instruction, previous, input.formattedMessages].filter(Boolean).join('\n\n');
}

function getSummaryInputHeader(language: KeepseekLanguage): string {
  return language === 'en'
    ? 'New older messages to compress. Prefer original file/reference text over expanded file bodies:'
    : '需要压缩的新增较早消息。优先保留原始文件/目录引用文本，不要保留展开后的大段文件正文：';
}

function formatMessageForSummary(message: ChatMessage): string {
  const content = message.content.replace(/\r\n?/gu, '\n').trim();
  const referenceHints = message.expandedContent && message.expandedContent !== message.content
    ? extractReferenceHints(message.expandedContent)
    : [];
  const toolRounds = (message.toolRounds ?? []).map((round, index) => [
    `Tool round ${index + 1} assistant reasoning:`,
    round.reasoningContent ?? '',
    `Tool calls: ${JSON.stringify(round.toolCalls)}`,
    ...round.toolResults.map((result) => `Tool result ${result.toolCallId}:\n${result.content}`)
  ].filter(Boolean).join('\n')).join('\n\n');
  return [
    `Message ${message.id}`,
    `Role: ${message.role}`,
    `Created: ${message.createdAt}`,
    message.modelId ? `Model: ${message.modelId}` : '',
    'Content:',
    content,
    toolRounds,
    referenceHints.length ? `Reference hints:\n${referenceHints.join('\n')}` : ''
  ].filter(Boolean).join('\n');
}

function extractReferenceHints(content: string): string[] {
  const hints = new Set<string>();
  const pattern = /[^\n<>]{0,120}<[^>\n]+>/gu;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(content)) && hints.size < 20) {
    hints.add(match[0].trim());
  }
  return Array.from(hints);
}

interface SummaryClientConfig extends ProviderClientConfig {
  sourceId: string;
  provider: ModelSourceProvider;
  supportsBilling: boolean;
}

async function getSummaryClientConfig(
  globalStorageUri: vscode.Uri | undefined,
  language: KeepseekLanguage,
  sourceConfig: ModelSourceConfigSnapshot | undefined,
  sourceId: string | undefined
): Promise<SummaryClientConfig> {
  const resolvedSource = sourceConfig ?? await resolveModelSourceConfig(sourceId, globalStorageUri, {
    language,
    requireApiKey: false
  });
  // Local/private compatible endpoints may omit keys; canonical hosted APIs may not.
  if (!resolvedSource.apiKey.trim() && requiresModelSourceApiKey(resolvedSource)) {
    throw new MissingModelSourceApiKeyError(language);
  }
  return {
    sourceId: resolvedSource.sourceId,
    provider: resolvedSource.provider,
    apiKey: resolvedSource.apiKey,
    baseUrl: resolvedSource.baseUrl,
    supportsBilling: resolvedSource.supportsBilling,
    streamIdleTimeoutMs: 0,
    maxRequestRetries: 0,
    requestRetryBaseMs: getConfiguredRequestRetryBaseMs()
  };
}

function summarizeFailureReason(error: unknown): string {
  const message = getErrorMessage(error).replace(/\s+/gu, ' ').trim();
  return message.length > 500 ? `${message.slice(0, 500)}...` : message;
}
