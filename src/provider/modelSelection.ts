import { MODEL_SOURCE_PROVIDERS, type ModelSourceProvider } from '../accounts/types';
import type {
  AgentSettings,
  BackgroundRunStatus,
  ChatMessage,
  ChatSession,
  ContextUsageEstimate,
  KeepseekModel,
  ModelSelection
} from '../shared/types';
import { getAgentRuntimeProfile } from '../shared/modelProfiles';
import type { ContextCompressionBudgetView } from '../agent/contextUsage';
import {
  getProviderRequestLane,
  hasProviderNativeReplayFidelityRisk,
  type ProviderRequestLane
} from '../agent/providerRequestProjection';

export interface PendingModelSelection extends ModelSelection {
  requestedAt: string;
  requestGeneration: number;
  /** The conversation this switch belongs to; it never applies to another one. */
  sessionId: string;
  confirmedRiskKeys: string[];
}

export interface ModelSelectionTransactionSnapshot {
  generation: number;
  currentRun?: ModelSelection;
  pending?: PendingModelSelection;
}

export function isBackgroundModelSelectionLocked(status: BackgroundRunStatus | undefined): boolean {
  return status === 'running' || status === 'waiting_for_apply' || status === 'waiting_for_authorization';
}

/**
 * Runtime-only coordination for model selection, one lane per conversation.
 *
 * The main model is session-owned: a click in one conversation must neither
 * invalidate nor be invalidated by a click in another, and a switch queued while
 * a run is in flight may only be applied to the session that asked for it. The
 * coordinator therefore keys every piece of state by session id and deliberately
 * owns no chat messages or persisted session state, so selection feedback can
 * never enter a provider request.
 */
export class ModelSelectionTransactionCoordinator {
  private readonly generations = new Map<string, number>();
  private readonly pendings = new Map<string, PendingModelSelection>();
  private currentRun: { sessionId: string; selection: ModelSelection } | undefined;

  public beginRequest(sessionId: string): number {
    const next = (this.generations.get(sessionId) ?? 0) + 1;
    this.generations.set(sessionId, next);
    return next;
  }

  public isCurrent(sessionId: string, generation: number): boolean {
    return generation === (this.generations.get(sessionId) ?? 0);
  }

  public beginRun(sessionId: string, selection: ModelSelection): void {
    this.currentRun = { sessionId, selection: { ...selection } };
  }

  public finishRun(sessionId: string): PendingModelSelection | undefined {
    if (this.currentRun?.sessionId === sessionId) this.currentRun = undefined;
    const pending = this.pendings.get(sessionId);
    return pending ? clonePending(pending) : undefined;
  }

  public queuePending(
    input: Omit<PendingModelSelection, 'requestGeneration'>,
    generation: number
  ): boolean {
    if (!this.isCurrent(input.sessionId, generation)) {
      return false;
    }
    this.pendings.set(input.sessionId, {
      ...input,
      confirmedRiskKeys: [...input.confirmedRiskKeys],
      requestGeneration: generation
    });
    return true;
  }

  public commit(sessionId: string, generation: number): boolean {
    if (!this.isCurrent(sessionId, generation)) {
      return false;
    }
    this.pendings.delete(sessionId);
    return true;
  }

  public clearPending(sessionId: string, generation = this.beginRequest(sessionId)): boolean {
    if (!this.isCurrent(sessionId, generation)) {
      return false;
    }
    this.pendings.delete(sessionId);
    return true;
  }

  public getSnapshot(sessionId: string): ModelSelectionTransactionSnapshot {
    const pending = this.pendings.get(sessionId);
    return {
      generation: this.generations.get(sessionId) ?? 0,
      currentRun: this.currentRun?.sessionId === sessionId ? { ...this.currentRun.selection } : undefined,
      pending: pending ? clonePending(pending) : undefined
    };
  }
}

function clonePending(pending: PendingModelSelection): PendingModelSelection {
  return { ...pending, confirmedRiskKeys: [...pending.confirmedRiskKeys] };
}

export interface ModelSwitchImpact {
  targetContextUsage: ContextUsageEstimate;
  contextWindowTokens: number;
  inputCapacityTokens?: number;
  usedPercent: number;
  compressionTriggerRatio: number;
  forceRatio: number;
  maxOutputTokens: number;
  currentLane?: ProviderRequestLane;
  targetLane: ProviderRequestLane;
  hasPreviousProviderRequest: boolean;
  cacheLaneChanged: boolean;
  cacheLaneChangeReasons: string[];
  providerReplayFidelityRisk: boolean;
  confirmationRiskKeys: string[];
}

export function analyzeModelSwitchImpact(input: {
  session: Pick<ChatSession, 'messages' | 'requestProtocol' | 'contextCompression'>;
  targetModel: KeepseekModel;
  targetProvider: ModelSourceProvider;
  targetSourceId: string;
  targetBaseUrl: string;
  settings: AgentSettings;
  targetContextUsage: ContextUsageEstimate;
  targetContextBudget?: Pick<
    ContextCompressionBudgetView,
    'usedPercent' | 'usedInputTokens' | 'inputCapacityTokens' | 'windowTokens'
  >;
  /** Exact target history projection, when already computed by the caller. */
  targetProjectedHistory?: ChatMessage[];
}): ModelSwitchImpact {
  const profile = getAgentRuntimeProfile(input.targetModel, input.settings);
  const targetLane = getProviderRequestLane({
    provider: input.targetProvider,
    sourceId: input.targetSourceId,
    baseUrl: input.targetBaseUrl,
    modelId: input.targetModel.id
  });
  const previousProtocol = input.session.requestProtocol;
  const currentProvider = normalizeModelSourceProvider(previousProtocol?.providerId);
  const currentLane = currentProvider
    ? getProviderRequestLane({
        provider: currentProvider,
        sourceId: previousProtocol?.sourceId ?? '',
        baseUrl: previousProtocol?.baseUrl ?? '',
        modelId: previousProtocol?.modelId ?? ''
      })
    : undefined;
  const hasPreviousProviderRequest = hasSessionProviderRequest(input.session);
  const cacheLaneChangeReasons = hasPreviousProviderRequest && currentLane
    ? getCacheLaneChangeReasons(currentLane, targetLane)
    : [];
  const providerReplayFidelityRisk = hasProviderNativeReplayFidelityRisk(
    input.targetProjectedHistory ?? filterSummaryCoveredMessages(input.session),
    targetLane
  );
  const usedPercent = input.targetContextBudget?.usedPercent
    ?? input.targetContextUsage.usedPercent;
  const ratio = usedPercent / 100;
  const confirmationRiskKeys: string[] = [];
  if (ratio >= profile.contextCompression.forceRatio) {
    confirmationRiskKeys.push('context_force_range');
  } else if (ratio >= profile.contextCompression.triggerRatio) {
    confirmationRiskKeys.push('context_compression_range');
  }
  const contextWindowExceeded = input.targetContextBudget
    ? input.targetContextBudget.usedInputTokens >= input.targetContextBudget.windowTokens
    : input.targetContextUsage.usedTokensEstimate >= profile.contextWindowTokens;
  if (contextWindowExceeded) {
    confirmationRiskKeys.push('context_window_exceeded');
  }
  if (providerReplayFidelityRisk) {
    confirmationRiskKeys.push('provider_replay_fidelity');
  }

  return {
    targetContextUsage: input.targetContextUsage,
    contextWindowTokens: profile.contextWindowTokens,
    inputCapacityTokens: input.targetContextBudget?.inputCapacityTokens,
    usedPercent,
    compressionTriggerRatio: profile.contextCompression.triggerRatio,
    forceRatio: profile.contextCompression.forceRatio,
    maxOutputTokens: profile.maxTokens,
    currentLane,
    targetLane,
    hasPreviousProviderRequest,
    cacheLaneChanged: cacheLaneChangeReasons.length > 0,
    cacheLaneChangeReasons,
    providerReplayFidelityRisk,
    confirmationRiskKeys
  };
}

function filterSummaryCoveredMessages(
  session: Pick<ChatSession, 'messages' | 'contextCompression'>
): ChatMessage[] {
  const coveredMessageIds = new Set(
    (session.contextCompression?.summaries ?? []).flatMap((summary) => summary.coveredMessageIds)
  );
  return session.messages.filter((message) => !coveredMessageIds.has(message.id));
}

function normalizeModelSourceProvider(value: string | undefined): ModelSourceProvider | undefined {
  return MODEL_SOURCE_PROVIDERS.includes(value as ModelSourceProvider)
    ? value as ModelSourceProvider
    : undefined;
}

export function getCacheLaneChangeReasons(
  current: ProviderRequestLane,
  target: ProviderRequestLane
): string[] {
  const reasons: string[] = [];
  if (current.modelId && target.modelId && current.modelId !== target.modelId) {
    reasons.push('model_changed');
  }
  if (current.sourceId && target.sourceId && current.sourceId !== target.sourceId) {
    reasons.push('source_changed');
  }
  if (current.protocol !== target.protocol) {
    reasons.push('protocol_changed');
  }
  if (current.endpointLane !== target.endpointLane) {
    reasons.push('endpoint_lane_changed');
  }
  return reasons;
}

/**
 * 会话是否已经把至少一条请求真正发给 provider。显示层用它决定是否统计尚未发送的
 * 动态上下文前缀；模型切换用它决定缓存车道归因。
 */
export function hasSessionProviderRequest(
  session: Pick<ChatSession, 'messages' | 'requestProtocol'>
): boolean {
  if (session.requestProtocol?.lastProviderRequestAt) {
    return true;
  }
  return session.messages.some((message: ChatMessage) => (
    message.role === 'assistant' && Boolean(message.modelId || message.runDetails)
  ));
}
