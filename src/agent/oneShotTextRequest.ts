import type * as vscode from 'vscode';
import type { AgentRequest } from '../shared/types';
import { ExecutionCostBudget, LogicalBudgetExceededError } from './executionPolicy';
import { getConfiguredAgentMaxCost, getConfiguredModelUsagePricing } from '../shared/config';
import { applyProviderRequestBudget, loadProviderRequestBudget } from './requestBudget';
import { getAgentRuntimeProfile } from '../shared/modelProfiles';
import { randomUUID } from 'node:crypto';
import type { ModelSourceConfigSnapshot } from '../accounts/types';
import { isOfficialAnthropicSource, isOfficialDeepSeekSource, requiresModelSourceApiKey } from '../accounts/sourceCapabilities';
import type { KeepseekLanguage } from '../shared/i18n';
import type { AgentSettings, KeepseekModel, ProviderCacheObservation, ProviderUsageLedgerRecord, UsageEvent, UsagePriceSnapshot } from '../shared/types';
import type { DeepSeekChatRequestBody } from './deepseek/types';
import { createProviderClient } from './providers/factory';
import type { AnthropicMessagesRequestBody } from './providers/anthropicTypes';
import type { OpenAiResponsesRequestBody } from './providers/responsesTypes';
import { createUsageEvent, normalizeDeepSeekUsage } from './usageStats';
import {
  createUsageLedgerRecords,
  createUsagePriceSnapshot
} from './usageLedger';
import { createProviderCacheObservation } from './cacheObservation';

export function buildOneShotTextProviderBody(input: {
  modelId: string;
  model?: KeepseekModel;
  provider: ModelSourceConfigSnapshot['provider'];
  systemPrompt: string;
  userPrompt: string;
  maxOutputTokens?: number;
  cacheControl?: AnthropicMessagesRequestBody['cache_control'];
  jsonObject?: boolean;
  /** Effort of this single request; it never changes any conversation's settings. */
  settings?: OneShotThinkingSettings;
}): DeepSeekChatRequestBody | OpenAiResponsesRequestBody | AnthropicMessagesRequestBody {
  const settings = normalizeOneShotThinkingSettings(input.settings);
  const modelMaxTokens = getAgentRuntimeProfile(input.model ?? { id: input.modelId, label: input.modelId, provider: input.provider },
    settings).maxTokens;
  const maxTokens = input.maxOutputTokens === undefined ? modelMaxTokens
    : Math.min(modelMaxTokens, Math.max(1, Math.floor(input.maxOutputTokens)));
  if (input.provider === 'openai-responses') {
    return {
      model: input.modelId,
      input: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt }
      ],
      stream: true,
      store: false,
      max_output_tokens: maxTokens,
      temperature: 0,
      top_p: 0.1,
      ...(settings.thinkingEnabled ? { reasoning: { effort: 'high' as const } } : {})
    };
  }
  if (input.provider === 'anthropic-compatible') {
    const anthropicThinking = getOneShotAnthropicThinking(input.model, settings, maxTokens);
    return {
      model: input.modelId,
      system: [{ type: 'text', text: input.systemPrompt }],
      messages: [{ role: 'user', content: [{ type: 'text', text: input.userPrompt }] }],
      stream: true,
      max_tokens: maxTokens,
      // Extended thinking requires temperature 1 on this protocol.
      temperature: anthropicThinking.thinking ? 1 : 0,
      ...(anthropicThinking.thinking ? { thinking: anthropicThinking.thinking } : {}),
      ...(anthropicThinking.outputConfig ? { output_config: anthropicThinking.outputConfig } : {}),
      ...(input.cacheControl ? { cache_control: input.cacheControl } : {})
    };
  }
  const deepseekThinking = input.provider === 'deepseek' && settings.thinkingEnabled;
  return {
    model: input.modelId,
    messages: [
      { role: 'system', content: input.systemPrompt },
      { role: 'user', content: input.userPrompt }
    ],
    stream: true,
    enable_thinking: input.provider === 'qwencloud' ? settings.thinkingEnabled : undefined,
    thinking: input.provider === 'deepseek'
      ? { type: settings.thinkingEnabled ? 'enabled' as const : 'disabled' as const }
      : undefined,
    ...(deepseekThinking ? { reasoning_effort: settings.reasoningEffort } : {}),
    temperature: deepseekThinking ? 1 : 0,
    top_p: deepseekThinking ? 1 : 0.1,
    max_tokens: maxTokens,
    ...(input.jsonObject ? { response_format: { type: 'json_object' } } : {}),
    stream_options: { include_usage: true }
  };
}

/** Effort settings one isolated request honors; they never touch a session. */
type OneShotThinkingSettings = Pick<AgentSettings, 'thinkingEnabled' | 'reasoningEffort'>;

const ONE_SHOT_NON_THINKING_SETTINGS: OneShotThinkingSettings = {
  thinkingEnabled: false,
  reasoningEffort: 'high'
};

function normalizeOneShotThinkingSettings(value: OneShotThinkingSettings | undefined): OneShotThinkingSettings {
  if (!value) return ONE_SHOT_NON_THINKING_SETTINGS;
  return {
    thinkingEnabled: value.thinkingEnabled === true,
    reasoningEffort: value.reasoningEffort === 'max' ? 'max' : 'high'
  };
}

function getOneShotAnthropicThinking(
  model: KeepseekModel | undefined,
  settings: OneShotThinkingSettings,
  maxTokens: number
): { thinking?: AnthropicMessagesRequestBody['thinking']; outputConfig?: AnthropicMessagesRequestBody['output_config'] } {
  if (!settings.thinkingEnabled) return {};
  const capabilities = model?.anthropicCapabilities;
  if (capabilities?.thinking === 'adaptive') {
    return {
      thinking: { type: 'adaptive', display: 'summarized' },
      ...(settings.reasoningEffort === 'max' && capabilities.effort?.includes('max')
        ? { outputConfig: { effort: 'max' as const } }
        : {})
    };
  }
  if (capabilities?.thinking === 'enabled') {
    const maximumBudget = Math.floor(maxTokens) - 1;
    if (maximumBudget < 1_024) return {};
    const target = settings.reasoningEffort === 'max' ? 32_768 : 8_192;
    return { thinking: { type: 'enabled', budget_tokens: Math.min(target, maximumBudget) } };
  }
  return {};
}

/** The admitted output cap can be far below the declared one. Keep the reasoning
 * budget strictly below `max_tokens`, degrading to non-thinking otherwise, so the
 * request is never rejected after admission. */
function clampOneShotAnthropicThinkingBudget(
  body: DeepSeekChatRequestBody | OpenAiResponsesRequestBody | AnthropicMessagesRequestBody,
  admittedMaxOutputTokens: number
): void {
  if (!('system' in body) || body.thinking?.type !== 'enabled') return;
  const limit = Math.floor(admittedMaxOutputTokens) - 1;
  if (limit < 1_024) {
    body.thinking = undefined;
    return;
  }
  body.thinking = { type: 'enabled', budget_tokens: Math.min(body.thinking.budget_tokens, limit) };
}

export interface OneShotTextRequestInput {
  model: KeepseekModel;
  sourceConfig: ModelSourceConfigSnapshot;
  systemPrompt: string;
  userPrompt: string;
  language: KeepseekLanguage;
  /** Isolated auxiliary purpose; never a tool-enabled child task. */
  purpose: 'approval_review' | 'session_title' | 'skill_draft';
  /** Effort of this single request; absent keeps the historical non-thinking request. */
  settings?: OneShotThinkingSettings;
  /** Stable host claim ID, reused for storage retries rather than model retries. */
  requestId?: string;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Per-attempt idle bound on a stalled response; 0 keeps the historical unlimited wait. */
  streamIdleTimeoutMs?: number;
  deadlineAt?: number;
  signal?: AbortSignal;
  globalStorageUri?: vscode.Uri;
  taskCostBudget?: AgentRequest['taskCostBudget'];
  taskRunBudget?: AgentRequest['taskRunBudget'];
  onUsage?: (event: UsageEvent) => void;
  /** Real transport/model progress for a caller that renders a live status line. */
  onProgress?: (status: { base: 'thinking' | 'waiting'; phase: string; reconnectAttempt?: number;
    maxReconnectAttempts?: number; detail?: string }) => void;
  /** Real transport activity (bytes, SSE events, content) for a live status line. */
  onActivity?: (kind: 'network' | 'event' | 'content' | 'payload' | 'request' | 'retry') => void;
  onUsageLedgerRecord?: (record: ProviderUsageLedgerRecord) => Promise<void> | void;
  /** Persist shared reservations before dispatch and settled state after cleanup. */
  onBudgetChanged?: () => Promise<void> | void;
  sessionId?: string;
  taskId?: string;
  runId?: string;
}

export class OneShotTextRequestError extends Error {
  public constructor(public readonly reason: 'unavailable' | 'invalid' | 'timeout' | 'cancelled'
    | 'output_truncated' | 'budget_missing' | 'budget_exhausted' | 'unpriced_cost'
    | 'source_identity_missing' | 'model_unavailable' | 'save_failed', message: string,
  public readonly retryable = false,
  public readonly sharedServiceFailure = false) {
    super(message);
    this.name = 'OneShotTextRequestError';
  }
}

/** One physical request with no tools, retries, history replay, or format repair.
 * All dispatched attempts, including failed/cancelled ones, retain usage records.
 * Unknown usage retains conservative shared budget reservations. */
export async function requestOneShotText(input: OneShotTextRequestInput): Promise<string> {
  const isTitle = input.purpose === 'session_title';
  // Attribution only: both isolated purposes are recorded, approval review is not.
  const auxiliaryPurpose = input.purpose === 'session_title' ? 'session_title' as const
    : input.purpose === 'skill_draft' ? 'skill_draft' as const : undefined;
  const source = isTitle ? 'subagent' : 'reviewer';
  if (isTitle && (!input.taskCostBudget || !input.taskRunBudget)) {
    throw new OneShotTextRequestError('budget_missing', 'Session title requires the owning task budget / 会话标题需要所属任务预算');
  }
  if (!input.sourceConfig.apiKey.trim() && requiresModelSourceApiKey(input.sourceConfig)) {
    throw new OneShotTextRequestError(isTitle ? 'model_unavailable' : 'unavailable', input.language === 'en'
      ? (isTitle ? 'The configured subagent model credentials are invalid or missing.' : 'The configured approval model credentials are invalid or missing.')
      : (isTitle ? '子代理模型的凭据无效或缺失。' : '审批模型的凭据无效或缺失。'));
  }
  const requestId = input.requestId ?? `${auxiliaryPurpose ?? 'approval'}_${randomUUID()}`;
  const protocol = input.sourceConfig.provider === 'openai-responses'
    ? 'openai-responses'
    : input.sourceConfig.provider === 'anthropic-compatible' ? 'anthropic-messages' : 'chat-completions';
  const createSnapshot = (requestStartedAt: string): UsagePriceSnapshot => createUsagePriceSnapshot({
    originalModelId: input.model.id, sourceId: input.sourceConfig.sourceId,
    provider: input.sourceConfig.provider, protocol,
    supportsBilling: input.sourceConfig.supportsBilling, requestStartedAt
  });
  const maxOutputTokens = isTitle ? Math.min(input.maxOutputTokens ?? 512, 512) : input.maxOutputTokens;
  const body = buildOneShotTextProviderBody({
    modelId: input.model.id, model: input.model, provider: input.sourceConfig.provider,
    systemPrompt: input.systemPrompt, userPrompt: input.userPrompt, maxOutputTokens,
    // Match the existing main/summary policy only on the canonical Anthropic
    // endpoint. Compatible gateways retain their existing text contract.
    cacheControl: isTitle && isOfficialAnthropicSource(input.sourceConfig) ? { type: 'ephemeral' } : undefined,
    // Only the approval-review prompt asks for JSON. Skill drafts follow the
    // bundled create-skill Skill's plain-text delimiter contract.
    jsonObject: input.purpose === 'approval_review' && isOfficialDeepSeekSource(input.sourceConfig),
    settings: input.settings
  });
  // Use the same admission estimator/calibration as all other Provider requests,
  // while respecting this auxiliary request's smaller output cap.
  const admittedModel = maxOutputTokens === undefined ? input.model
    : { ...input.model, maxOutputTokens: Math.min(getAgentRuntimeProfile(input.model,
      normalizeOneShotThinkingSettings(input.settings)).maxTokens, Math.max(1, Math.floor(maxOutputTokens))) };
  const budget = await loadProviderRequestBudget({ model: admittedModel, sourceId: input.sourceConfig.sourceId,
    baseUrl: input.sourceConfig.baseUrl, provider: input.sourceConfig.provider, body }, input.globalStorageUri);
  if (isTitle && input.taskRunBudget) {
    const { state, limits, tree } = input.taskRunBudget;
    const available = Math.min(limits.maxUpstreamTokens > 0 ? limits.maxUpstreamTokens - state.upstreamTokens : Infinity,
      tree.limit > 0 ? tree.limit - tree.usedTokens : Infinity);
    budget.actualMaxOutputTokens = Math.min(budget.actualMaxOutputTokens, available - budget.inputBudgetTokens);
    if (budget.actualMaxOutputTokens < 1) throw new OneShotTextRequestError('budget_exhausted', 'Insufficient title token budget');
  }
  clampOneShotAnthropicThinkingBudget(body, budget.actualMaxOutputTokens);
  applyProviderRequestBudget(body, budget);
  const attemptSnapshots: UsagePriceSnapshot[] = [];
  const attemptCacheObservations: ProviderCacheObservation[] = [];
  const costBudget = input.taskCostBudget ?? new ExecutionCostBudget(getConfiguredAgentMaxCost());
  let costReservation: ReturnType<ExecutionCostBudget['reserve']> | undefined;
  let tokenReservation: ReturnType<NonNullable<AgentRequest['taskRunBudget']>['reservePhysicalRequest']> | undefined;
  let dispatchAccepted = false;
  const timeoutMs = isTitle ? Math.min(30_000, Math.max(1, input.timeoutMs ?? 30_000)) : input.timeoutMs;
  const deadlines = [input.taskRunBudget?.deadlineAt,
    input.deadlineAt, timeoutMs === undefined ? undefined : Date.now() + timeoutMs].filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  const runDeadlineAt = deadlines.length ? Math.min(...deadlines) : undefined;
  let response: import('./providers/types').ProviderClientResult | undefined;
  let transportFailure: { error: unknown } | undefined;
  try {
    response = await createProviderClient(input.sourceConfig.provider).createModelResponse({
      apiKey: input.sourceConfig.apiKey, baseUrl: input.sourceConfig.baseUrl,
      streamIdleTimeoutMs: input.streamIdleTimeoutMs ?? 0, maxRequestRetries: 0, requestRetryBaseMs: 250
    }, {
      body, language: input.language, signal: input.signal, requestId, runDeadlineAt, preserveRetryability: !isTitle,
      callbacks: {
        onStatus: (status) => input.onProgress?.({
          base: status.base === 'waiting' ? 'waiting' : 'thinking',
          phase: status.phase,
          reconnectAttempt: status.reconnectAttempt,
          maxReconnectAttempts: status.maxReconnectAttempts,
          detail: status.detail
        }),
        onActivity: (kind) => input.onActivity?.(kind),
        onDelta: (event) => input.onProgress?.({
          base: 'thinking',
          phase: event.type === 'reasoning' ? 'reasoning' : 'generating'
        }),
        beforeModelRequest: async () => {
        input.taskRunBudget?.assertCanDispatch();
        if (costBudget.limit > 0) {
          const price = createSnapshot(new Date().toISOString());
          const rates = getConfiguredModelUsagePricing(input.model.id);
          const inputBound = isTitle ? budget.inputBudgetTokens : getAgentRuntimeProfile(input.model,
            normalizeOneShotThinkingSettings(input.settings)).contextWindowTokens;
          const upperCost = (inputBound
            * Math.max(price.inputRate ?? NaN, price.cacheHitRate ?? NaN, rates?.peakInputPrice ?? 0, rates?.peakCacheHitPrice ?? 0)
            + budget.actualMaxOutputTokens * Math.max(price.outputRate ?? NaN, rates?.peakOutputPrice ?? 0)) / 1_000_000;
          if (!price.supportsBilling || price.unavailableReason || !Number.isFinite(upperCost) || !price.currency) {
            throw new OneShotTextRequestError('unpriced_cost', isTitle
              ? 'Session title model cannot be priced under the task cost limit / 标题模型无法在任务费用上限内计价'
              : 'Approval reviewer cannot be priced under the configured task cost limit / 审批模型无法在任务费用上限内计价');
          }
          costReservation = costBudget.reserve(upperCost, price.currency);
        }
        try { tokenReservation = input.taskRunBudget?.reservePhysicalRequest(budget.inputBudgetTokens, budget.actualMaxOutputTokens); }
        catch (error) { if (costReservation) costBudget.settle(costReservation, 0); costReservation = undefined; throw error; }
        try { await input.onBudgetChanged?.(); }
        catch (error) {
          if (isTitle) throw new OneShotTextRequestError('save_failed', 'Title budget reservation could not be saved');
          throw error;
        }
      } },
      onAttempt: async ({ attemptIndex, startedAt }) => {
        attemptSnapshots[attemptIndex] = createSnapshot(startedAt);
        attemptCacheObservations[attemptIndex] = createProviderCacheObservation({
          requestId, attemptIndex, source, sourceId: input.sourceConfig.sourceId,
          provider: input.sourceConfig.provider, baseUrl: input.sourceConfig.baseUrl,
          body, taskId: input.taskId, runId: input.runId, requestProtocolVersion: 1
        });
        if (input.onUsageLedgerRecord) {
          // Durable dispatch intent survives a host crash. The final callback
          // upgrades this same request/attempt identity instead of adding a
          // second Provider attempt. A failed write prevents the POST.
          const attempt = createUsageLedgerRecords({ requestId, attempts: attemptSnapshots,
            source, cacheObservations: attemptCacheObservations })[attemptIndex];
          try { await input.onUsageLedgerRecord({ ...attempt, requestBudget: budget,
            ...(auxiliaryPurpose ? { purpose: auxiliaryPurpose } : {}) }); }
          catch { throw new OneShotTextRequestError('save_failed', isTitle
            ? 'Title attempt persistence unavailable'
            : 'Approval reviewer attempt could not be recorded. / 审批模型请求无法记账。'); }
        }
        dispatchAccepted = true;
      }
    });
  } catch (error) {
    transportFailure = { error: isTitle && error instanceof LogicalBudgetExceededError
      ? new OneShotTextRequestError('budget_exhausted', error.message) : error };
  }
  {
    // Cleanup/settlement is independent of a late stale result or a ledger write
    // failure. No missing Provider counters are synthesized from response text.
    const usage = normalizeDeepSeekUsage(response?.usage);
    const undispatched = !dispatchAccepted;
    const records = createUsageLedgerRecords({
      requestId, attempts: undispatched ? [] : attemptSnapshots, usage, source,
      observedUsage: response?.usage ? { promptTokens: response.usage.prompt_tokens,
        completionTokens: response.usage.completion_tokens, totalTokens: response.usage.total_tokens,
        reasoningTokens: response.usage.completion_tokens_details?.reasoning_tokens } : undefined,
      cacheObservations: attemptCacheObservations
    }).map((record): ProviderUsageLedgerRecord => ({ ...record, requestBudget: budget,
      ...(auxiliaryPurpose ? { purpose: auxiliaryPurpose } : {}) }));
    if (tokenReservation) {
      if (undispatched) input.taskRunBudget?.releaseUndispatchedRequest(tokenReservation);
      else input.taskRunBudget?.settlePhysicalRequest(tokenReservation, response?.usage ?? undefined, response?.ok === true);
    }
    if (undispatched && costReservation) costBudget.settle(costReservation, 0);
    const billed = records.find((record) => record.kind === 'usage_response');
    if (costReservation && response?.ok && billed?.cost !== undefined
      && (billed.pricingStatus === 'priced' || billed.pricingStatus === 'estimated_upper_bound')) costBudget.settle(costReservation, billed.cost);
    if (isTitle && !costReservation && billed?.cost !== undefined
      && (billed.pricingStatus === 'priced' || billed.pricingStatus === 'estimated_upper_bound')) costBudget.record(billed.cost, billed.currency);
    try {
      for (const record of records) await input.onUsageLedgerRecord?.(record);
      if (usage) input.onUsage?.({ ...createUsageEvent({
        usage, cost: billed?.cost ?? 0, currency: billed?.currency ?? '',
        pricingStatus: billed?.pricingStatus ?? 'unavailable', unpricedReason: billed?.unpricedReason,
        ledgerRecorded: true, providerAttemptCount: records.length,
        sourceId: input.sourceConfig.sourceId, modelId: input.model.id,
        provider: input.sourceConfig.provider, protocol, requestId, source
      }), ...(auxiliaryPurpose ? { purpose: auxiliaryPurpose } : {}) });
    } catch (error) {
      if (!isTitle) throw new OneShotTextRequestError('save_failed', 'Approval reviewer usage could not be recorded. / 审批模型用量无法保存。');
      throw error;
    } finally { await input.onBudgetChanged?.(); }
  }
  if (transportFailure) throw transportFailure.error;
  if (!response) throw new Error('One-shot text request returned no transport result.');
  const hasTools = Boolean(response.finishReason === 'tool_calls' || response.message?.tool_calls?.length
    || response.nativeOutputItems?.some(item => item.type === 'function_call')
    || response.nativeAnthropicContentBlocks?.some(block => block.type === 'tool_use'));
  if (!response.ok || response.finishReason === 'length' || hasTools || !response.message?.content?.trim()) {
    if (!isTitle && response.failureKind === 'run_time_limit' && input.taskRunBudget?.deadlineAt === runDeadlineAt) {
      throw new LogicalBudgetExceededError('run_time_budget_exhausted');
    }
    const reason = input.signal?.aborted ? 'cancelled'
      : response.failureKind === 'run_time_limit' || response.failureKind === 'request_timeout' ? 'timeout'
        : isTitle && response.finishReason === 'length' ? 'output_truncated'
          : response.ok || response.failureKind === 'protocol' ? 'invalid' : 'unavailable';
    throw new OneShotTextRequestError(reason, isTitle
      ? 'Session title returned no usable response / 会话标题未返回可用响应'
      : response.error ?? (input.language === 'en' ? 'Approval reviewer returned no usable response.' : '审批模型未返回可用响应。'),
    response.retryable, reason === 'unavailable' && (response.failureKind === 'network'
      || (response.failureKind === 'http' && [401, 502, 503, 504].includes(response.status ?? 0))));
  }
  // Provider reasoning is intentionally ignored and never leaves this call.
  return response.message.content.trim();
}
