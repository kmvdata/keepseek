import {
  getAgentRuntimeProfile,
  getEffectiveContextWindowTokens
} from '../shared/modelProfiles';
import {
  resolveContextInputCapacityTokens,
  resolveContextSafetyTokens,
  resolveOutputReserveTargetTokens
} from '../shared/outputBudget';
import { DeepSeekFunctionTool, DeepSeekMessage } from './deepseek/types';
import { isRecord } from '../shared/errors';
import {
  estimateChatMessageTokens,
  estimateDeepSeekMessageTokens,
  estimateDeepSeekToolsTokens,
  formatActiveSkills,
  formatAgentContextFiles,
  formatProjectInstructionsForAgent,
  getAgentSystemPrompt
} from './protocol';
import type { KeepseekLanguage } from '../shared/i18n';
import { AgentSettings, ChatMessage, ContextCompressionState, ContextFile, ContextUsageEstimate, CurrentRunContext, KeepseekModel } from '../shared/types';
import { buildProviderRequestProjection } from './providerRequestProjection';
import type { ModelSourceProvider } from '../accounts/types';
import type { OpenAiResponsesFunctionTool, OpenAiResponsesItem } from './providers/responsesTypes';
import type { AnthropicFunctionTool, AnthropicMessage, AnthropicSystemTextBlock } from './providers/anthropicTypes';
import { estimateTokenCount } from './tokenEstimate';
import { projectImagePayloadsForTokenEstimate } from './multimodal/imageTokens';

type ContextUsageBreakdown = ContextUsageEstimate['breakdown'];

const DISPLAY_ESTIMATOR_SCALE = 1.08;

export interface DisplayedSessionContextUsageInput {
  model: KeepseekModel;
  agentSettings: AgentSettings;
  contextFiles: ContextFile[];
  currentRunContext?: CurrentRunContext;
  contextInstructions?: string;
  messages: ChatMessage[];
  contextCompression?: ContextCompressionState;
  language: KeepseekLanguage;
  prompt?: string;
  slimToolNames?: string[];
  requestProtocolVersion?: number;
  provider?: ModelSourceProvider;
  sourceId?: string;
  baseUrl?: string;
  calibration?: {
    learnedEffectiveWindowTokens: number;
    estimatorScale: number;
    lastActualInputTokens?: number;
    lastEstimatedInputTokens?: number;
  };
}

export interface ContextCompressionBudgetView {
  version: 1;
  windowTokens: number;
  inputCapacityTokens: number;
  usedInputTokens: number;
  remainingInputTokens: number;
  outputReserveTokens: number;
  safetyReserveTokens: number;
  triggerRatio: number;
  forceRatio: number;
  usedPercent: number;
}

export function createContextUsageEstimate(input: {
  model: KeepseekModel;
  agentSettings: AgentSettings;
  contextFiles: ContextFile[];
  currentRunContext?: CurrentRunContext;
  contextInstructions?: string;
  messages: ChatMessage[];
  contextCompression?: ContextCompressionState;
  language: KeepseekLanguage;
  prompt?: string;
  includeTools?: boolean;
  outputReserveTokens?: number;
  safetyReserveTokens?: number;
  /** 会话冻结的 slim 工具集；与真实请求保持一致（缺省时按 prompt 现算） */
  slimToolNames?: string[];
  requestProtocolVersion?: number;
  provider?: ModelSourceProvider;
  sourceId?: string;
  baseUrl?: string;
}): ContextUsageEstimate {
  const prompt = input.prompt?.trim() ?? '';
  const providerProjection = buildProviderRequestProjection({
    model: input.model,
    agentSettings: input.agentSettings,
    prompt,
    contextFiles: input.contextFiles,
    currentRunContext: input.currentRunContext,
    contextInstructions: input.contextInstructions,
    history: input.messages,
    contextCompression: input.contextCompression,
    language: input.language,
    slimToolNames: input.slimToolNames,
    requestProtocolVersion: input.requestProtocolVersion,
    includeTools: input.includeTools,
    provider: input.provider ?? normalizeKnownProvider(input.model.provider),
    sourceId: input.sourceId ?? input.model.sourceId,
    baseUrl: input.baseUrl
  });
  const messages = providerProjection.messages;
  const tools = providerProjection.tools;
  const outputReserveTokens = input.outputReserveTokens ?? resolveOutputReserveTokens(
    providerProjection.runtimeProfile.maxTokens
  );
  const breakdown = estimateInitialBreakdown({
    messages,
    provider: input.provider ?? normalizeKnownProvider(input.model.provider) ?? input.model.provider,
    modelId: input.model.id,
    contextFiles: input.contextFiles,
    currentRunContext: input.currentRunContext,
    language: input.language,
    prompt,
    tools,
    requestProtocolVersion: providerProjection.requestProtocolVersion,
    outputReserveTokens,
    safetyReserveTokens: input.safetyReserveTokens ?? 0
  });

  if (providerProjection.anthropic) {
    return createContextUsageEstimateFromAnthropic({
      model: input.model,
      system: providerProjection.anthropic.system,
      messages: providerProjection.anthropic.messages,
      tools: providerProjection.anthropic.tools,
      outputReserveTokens,
      safetyReserveTokens: input.safetyReserveTokens,
      breakdown
    });
  }

  if (providerProjection.responses) {
    return createContextUsageEstimateFromResponses({
      model: input.model,
      input: providerProjection.responses.input,
      tools: providerProjection.responses.tools,
      outputReserveTokens,
      safetyReserveTokens: input.safetyReserveTokens,
      breakdown
    });
  }

  return createContextUsageEstimateFromMessages({
    model: input.model,
    messages,
    tools,
    outputReserveTokens,
    safetyReserveTokens: input.safetyReserveTokens,
    breakdown
  });
}

export function createContextUsageEstimateFromAnthropic(input: {
  model: KeepseekModel;
  system: AnthropicSystemTextBlock[];
  messages: AnthropicMessage[];
  tools?: AnthropicFunctionTool[];
  outputReserveTokens?: number;
  safetyReserveTokens?: number;
  breakdown?: Partial<ContextUsageBreakdown>;
}): ContextUsageEstimate {
  const maxTokensEstimate = getEffectiveContextWindowTokens(input.model);
  const nativeInputTokensEstimate = estimateSerializedProviderTokens({
    system: input.system,
    messages: input.messages
  }, { provider: input.model.provider, modelId: input.model.id })
    + (input.system.length + input.messages.length) * 4;
  const toolSchemaTokensEstimate = input.tools?.length
    ? estimateTokenCount(JSON.stringify(input.tools))
    : 0;
  const outputReserveTokensEstimate = Math.max(0, Math.floor(input.outputReserveTokens ?? 0));
  const safetyReserveTokensEstimate = Math.max(0, Math.floor(input.safetyReserveTokens ?? 0));
  const breakdown = scaleProviderInputBreakdown(
    input.breakdown,
    nativeInputTokensEstimate,
    toolSchemaTokensEstimate,
    outputReserveTokensEstimate,
    safetyReserveTokensEstimate
  );
  return normalizeContextUsageEstimate({
    maxTokensEstimate,
    usedTokensEstimate: nativeInputTokensEstimate
      + toolSchemaTokensEstimate
      + outputReserveTokensEstimate
      + safetyReserveTokensEstimate,
    breakdown
  });
}

export function createDisplayedSessionContextUsageEstimate(
  input: DisplayedSessionContextUsageInput
): ContextUsageEstimate {
  // The authoritative provider projection already contains every reasoning byte
  // that will be sent (tool-call reasoning). UI-only
  // v2 final reasoning must not be counted a second time.
  return toSessionContextUsageEstimate(createContextUsageEstimate(input));
}

/**
 * The context meter and every compaction threshold share one usable-input
 * denominator: declared window minus the full output target and safety reserve.
 * `usedInputTokens` includes system prompt, tool schema and dynamic context,
 * unlike the older content-only session estimate. The estimate uses the same
 * default estimator scale as admission; the authoritative runtime budget still
 * uses the learned calibration.
 */
export function createDisplayedSessionContextUsageView(
  input: DisplayedSessionContextUsageInput
): { usage: ContextUsageEstimate; budget: ContextCompressionBudgetView } {
  const profile = getAgentRuntimeProfile(input.model, input.agentSettings);
  const raw = createContextUsageEstimate({
    ...input,
    outputReserveTokens: 0,
    safetyReserveTokens: 0
  });
  const windowTokens = Math.max(1, Math.min(
    raw.maxTokensEstimate,
    input.calibration?.learnedEffectiveWindowTokens ?? raw.maxTokensEstimate
  ));
  const rawInputTokens = Math.max(0, raw.usedTokensEstimate);
  const usedInputTokens = Math.ceil(rawInputTokens * Math.max(
    1,
    input.calibration?.estimatorScale ?? DISPLAY_ESTIMATOR_SCALE
  ));
  const outputReserveTokens = resolveOutputReserveTargetTokens(profile.maxTokens, windowTokens);
  const safetyReserveTokens = resolveContextSafetyTokens(
    usedInputTokens,
    Math.abs((input.calibration?.lastActualInputTokens ?? 0)
      - (input.calibration?.lastEstimatedInputTokens ?? 0))
  );
  const inputCapacityTokens = resolveContextInputCapacityTokens({
    effectiveWindowTokens: windowTokens,
    modelMaxOutputTokens: profile.maxTokens,
    safetyTokens: safetyReserveTokens
  });
  const usedPercent = Math.min(100, (usedInputTokens / inputCapacityTokens) * 100);
  return {
    usage: toSessionContextUsageEstimate(raw),
    budget: {
      version: 1,
      windowTokens,
      inputCapacityTokens,
      usedInputTokens,
      remainingInputTokens: Math.max(0, inputCapacityTokens - usedInputTokens),
      outputReserveTokens,
      safetyReserveTokens,
      triggerRatio: profile.contextCompression.triggerRatio,
      forceRatio: profile.contextCompression.forceRatio,
      usedPercent
    }
  };
}

/**
 * 显示口径不变量：只有真实发送给 provider 的字节才算“已用”。会话尚未发出任何请求时，
 * 静态系统提示词、工具 schema、输出/安全预留，以及动态上下文前缀（项目指令 AGENTS.md /
 * 激活 Skills / 显式上下文文件）都还没有参与任何请求，因此一律不计入
 * “已用”。仅保留窗口上限，使百分比、剩余量与压缩阈值仍可正常展示。
 */
export function createUnsentSessionContextUsageEstimate(
  usage: ContextUsageEstimate
): ContextUsageEstimate {
  return normalizeContextUsageEstimate({
    maxTokensEstimate: usage.maxTokensEstimate,
    usedTokensEstimate: 0,
    breakdown: {}
  });
}

export function createContextUsageEstimateFromMessages(input: {
  model: KeepseekModel;
  messages: DeepSeekMessage[];
  tools?: DeepSeekFunctionTool[];
  outputReserveTokens?: number;
  safetyReserveTokens?: number;
  breakdown?: Partial<ContextUsageBreakdown>;
}): ContextUsageEstimate {
  const maxTokensEstimate = getEffectiveContextWindowTokens(input.model);
  const messageTokenOptions = { provider: input.model.provider, modelId: input.model.id };
  const messageTokensEstimate = input.messages.reduce(
    (total, message) => total + estimateProjectedMessageTokens(message, messageTokenOptions),
    0
  );
  const toolSchemaTokensEstimate = estimateDeepSeekToolsTokens(input.tools);
  const outputReserveTokensEstimate = Math.max(0, Math.floor(input.outputReserveTokens ?? 0));
  const safetyReserveTokensEstimate = Math.max(0, Math.floor(input.safetyReserveTokens ?? 0));
  const usedTokensEstimate = messageTokensEstimate +
    toolSchemaTokensEstimate +
    outputReserveTokensEstimate +
    safetyReserveTokensEstimate;

  return normalizeContextUsageEstimate({
    maxTokensEstimate,
    usedTokensEstimate,
    breakdown: {
      ...createEmptyBreakdown(),
      ...input.breakdown,
      toolSchemaTokensEstimate: input.breakdown?.toolSchemaTokensEstimate ?? toolSchemaTokensEstimate,
      outputReserveTokensEstimate,
      safetyReserveTokensEstimate
    }
  });
}

export function createContextUsageEstimateFromResponses(input: {
  model: KeepseekModel;
  input: OpenAiResponsesItem[];
  tools?: OpenAiResponsesFunctionTool[];
  outputReserveTokens?: number;
  safetyReserveTokens?: number;
  breakdown?: Partial<ContextUsageBreakdown>;
}): ContextUsageEstimate {
  const maxTokensEstimate = getEffectiveContextWindowTokens(input.model);
  const inputTokensEstimate = estimateSerializedProviderTokens(input.input, {
    provider: input.model.provider,
    modelId: input.model.id
  }) + input.input.length * 4;
  const toolSchemaTokensEstimate = input.tools?.length
    ? estimateTokenCount(JSON.stringify(input.tools))
    : 0;
  const outputReserveTokensEstimate = Math.max(0, Math.floor(input.outputReserveTokens ?? 0));
  const safetyReserveTokensEstimate = Math.max(0, Math.floor(input.safetyReserveTokens ?? 0));
  const breakdown = scaleProviderInputBreakdown(
    input.breakdown,
    inputTokensEstimate,
    toolSchemaTokensEstimate,
    outputReserveTokensEstimate,
    safetyReserveTokensEstimate
  );
  return normalizeContextUsageEstimate({
    maxTokensEstimate,
    usedTokensEstimate: inputTokensEstimate
      + toolSchemaTokensEstimate
      + outputReserveTokensEstimate
      + safetyReserveTokensEstimate,
    breakdown
  });
}

function scaleProviderInputBreakdown(
  inputBreakdown: Partial<ContextUsageBreakdown> | undefined,
  inputTokensEstimate: number,
  toolSchemaTokensEstimate: number,
  outputReserveTokensEstimate: number,
  safetyReserveTokensEstimate: number
): ContextUsageBreakdown {
  const breakdown = normalizeBreakdown({
    ...createEmptyBreakdown(),
    ...inputBreakdown,
    toolSchemaTokensEstimate,
    outputReserveTokensEstimate,
    safetyReserveTokensEstimate
  });
  const responseInputKeys: Array<keyof ContextUsageBreakdown> = [
    'systemTokensEstimate',
    'contextFileTokensEstimate',
    'historyTokensEstimate',
    'inputTokensEstimate',
    'toolCallTokensEstimate',
    'toolResultTokensEstimate',
    'reasoningTokensEstimate'
  ];
  const previousInputEstimate = responseInputKeys.reduce((total, key) => total + breakdown[key], 0);
  const scale = previousInputEstimate > 0 ? inputTokensEstimate / previousInputEstimate : 0;
  for (const key of responseInputKeys) {
    breakdown[key] = Math.max(0, Math.floor(breakdown[key] * scale));
  }
  const scaledInput = responseInputKeys.reduce((total, key) => total + breakdown[key], 0);
  breakdown.historyTokensEstimate = Math.max(
    0,
    breakdown.historyTokensEstimate + inputTokensEstimate - scaledInput
  );
  return breakdown;
}

/**
 * Replaces the character-based prompt estimate with usage returned by the
 * provider, without issuing another request. Breakdown categories are scaled so
 * the UI, hard-limit telemetry and the recorded prompt total remain consistent.
 */
export function calibrateContextUsageEstimate(
  estimate: ContextUsageEstimate,
  actualPromptTokens: number
): ContextUsageEstimate {
  const promptTokens = Math.max(0, Math.floor(actualPromptTokens));
  const reserveKeys: Array<keyof ContextUsageBreakdown> = [
    'outputReserveTokensEstimate',
    'safetyReserveTokensEstimate'
  ];
  const promptKeys = (Object.keys(estimate.breakdown) as Array<keyof ContextUsageBreakdown>)
    .filter((key) => !reserveKeys.includes(key));
  const estimatedPromptTokens = promptKeys.reduce((total, key) => total + estimate.breakdown[key], 0);
  const ratio = estimatedPromptTokens > 0 ? promptTokens / estimatedPromptTokens : 1;
  const breakdown = { ...estimate.breakdown };
  for (const key of promptKeys) {
    breakdown[key] = Math.max(0, Math.floor(breakdown[key] * ratio));
  }
  const scaledTotal = promptKeys.reduce((total, key) => total + breakdown[key], 0);
  const adjustmentKey: keyof ContextUsageBreakdown = 'historyTokensEstimate';
  breakdown[adjustmentKey] = Math.max(0, breakdown[adjustmentKey] + promptTokens - scaledTotal);
  return normalizeContextUsageEstimate({
    maxTokensEstimate: estimate.maxTokensEstimate,
    usedTokensEstimate: promptTokens
      + breakdown.outputReserveTokensEstimate
      + breakdown.safetyReserveTokensEstimate,
    breakdown
  });
}

/**
 * 会话“已用”口径：只统计当前会进入下一次请求的上下文（上下文前缀、未摘要历史、待发送输入
 * 与本轮工具调用/结果/推理），不含窗口外的输出与安全预留。
 */
export function toSessionContextUsageEstimate(usage: ContextUsageEstimate): ContextUsageEstimate {
  const breakdown = normalizeBreakdown({
    ...usage.breakdown,
    systemTokensEstimate: 0,
    toolSchemaTokensEstimate: 0,
    outputReserveTokensEstimate: 0,
    safetyReserveTokensEstimate: 0
  });

  return normalizeContextUsageEstimate({
    maxTokensEstimate: usage.maxTokensEstimate,
    usedTokensEstimate: sumSessionBreakdownTokens(breakdown),
    breakdown
  });
}

/**
 * 显示口径不变量：上下文压缩会在阈值（软阈值约 80%）处把已摘要历史移出请求投影，
 * 因此“已用”必须跟随压缩后的真实投影，而不是会话累积量。
 *
 * 输入若已是“下一次请求”口径（`toSessionContextUsageEstimate` 的结果），原样返回；
 * 请求口径（含输出/安全预留、system 与工具 schema、未定稿的 `inputTokensEstimate`）
 * 则先折算成同一口径。旧版按 `pickLarger` 取历史最大值，压缩后仍停留在 100%，已移除。
 */
export function toDisplayedSessionContextUsageEstimate(usage: ContextUsageEstimate): ContextUsageEstimate {
  const inProjection: Array<keyof ContextUsageBreakdown> = [
    'systemTokensEstimate',
    'inputTokensEstimate',
    'toolSchemaTokensEstimate'
  ];
  const reserves: Array<keyof ContextUsageBreakdown> = [
    'outputReserveTokensEstimate',
    'safetyReserveTokensEstimate'
  ];
  const breakdown = normalizeBreakdown(usage.breakdown);
  if (inProjection.some((key) => breakdown[key] > 0) || reserves.some((key) => breakdown[key] > 0)) {
    return toSessionContextUsageEstimate(usage);
  }
  return normalizeContextUsageEstimate({
    maxTokensEstimate: usage.maxTokensEstimate,
    usedTokensEstimate: sumSessionBreakdownTokens(breakdown),
    breakdown
  });
}

export function normalizeContextUsageEstimateValue(value: unknown): ContextUsageEstimate | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  return normalizeContextUsageEstimate({
    maxTokensEstimate: readFiniteNumber(value.maxTokensEstimate, 0),
    usedTokensEstimate: readFiniteNumber(value.usedTokensEstimate, 0),
    breakdown: isRecord(value.breakdown) ? value.breakdown : {}
  });
}

export function resolveOutputReserveTokens(maxTokens: number): number {
  return Math.max(0, Math.floor(maxTokens));
}

/**
 * Image-aware companion of `estimateDeepSeekMessageTokens`. Message content is a
 * string until the multimodal wire stage widens it; the array branch is written
 * here already so a projected image part is priced by geometry and its base64
 * payload is never fed to `estimateTokenCount`.
 */
function estimateProjectedMessageTokens(
  message: DeepSeekMessage,
  options: { provider?: string; modelId?: string }
): number {
  const content = message.content as unknown;
  if (content === null || content === undefined || typeof content === 'string') {
    return estimateDeepSeekMessageTokens(message);
  }
  const projection = projectImagePayloadsForTokenEstimate(JSON.stringify(content), options);
  const parts = [
    message.role,
    projection.text,
    message.reasoning_content ?? '',
    message.tool_call_id ?? '',
    message.tool_calls ? JSON.stringify(message.tool_calls) : ''
  ];
  return estimateChatMessageTokens(message.role, parts.join('\n')) + projection.imageTokens;
}

/** Serialized native payload (Anthropic messages, OpenAI Responses input) with
 * image payloads priced by geometry instead of characters. */
function estimateSerializedProviderTokens(
  value: unknown,
  options: { provider?: string; modelId?: string }
): number {
  const projection = projectImagePayloadsForTokenEstimate(JSON.stringify(value), options);
  return estimateTokenCount(projection.text) + projection.imageTokens;
}

function estimateInitialBreakdown(input: {
  messages: DeepSeekMessage[];
  provider?: string;
  modelId?: string;
  contextFiles: ContextFile[];
  currentRunContext?: CurrentRunContext;
  language: KeepseekLanguage;
  prompt: string;
  tools: DeepSeekFunctionTool[];
  requestProtocolVersion: number;
  outputReserveTokens: number;
  safetyReserveTokens: number;
}): ContextUsageBreakdown {
  const breakdown = createEmptyBreakdown();
  const systemMessage = input.messages[0];
  const fullSystemTokens = systemMessage
    ? estimateProjectedMessageTokens(systemMessage, { provider: input.provider, modelId: input.modelId })
    : 0;
  const systemOnlyTokens = estimateChatMessageTokens(
    'system',
    getAgentSystemPrompt({
      language: input.language,
      requestProtocolVersion: input.requestProtocolVersion
    })
  );

  const dynamicContextContent = [
    formatAgentContextFiles({
      contextFiles: input.contextFiles,
      language: input.language
    }),
    formatActiveSkills({
      skills: input.currentRunContext?.skills,
      language: input.language,
      requestProtocolVersion: input.requestProtocolVersion
    }),
    formatProjectInstructionsForAgent(input.currentRunContext, input.language),
  ].filter(Boolean).join('\n\n');

  breakdown.systemTokensEstimate = Math.min(fullSystemTokens, systemOnlyTokens);
  breakdown.contextFileTokensEstimate = dynamicContextContent
    ? estimateChatMessageTokens('user', dynamicContextContent)
    : 0;
  breakdown.toolSchemaTokensEstimate = estimateDeepSeekToolsTokens(input.tools);
  breakdown.outputReserveTokensEstimate = input.outputReserveTokens;
  breakdown.safetyReserveTokensEstimate = input.safetyReserveTokens;

  const promptIndex = findPromptMessageIndex(input.messages, input.prompt);
  for (let index = 1; index < input.messages.length; index += 1) {
    const message = input.messages[index];
    const tokens = estimateProjectedMessageTokens(message, {
      provider: input.provider,
      modelId: input.modelId
    });
    if (index === promptIndex) {
      breakdown.inputTokensEstimate += Math.max(0, tokens - breakdown.contextFileTokensEstimate);
    } else {
      breakdown.historyTokensEstimate += tokens;
    }
  }

  return breakdown;
}

function findPromptMessageIndex(messages: DeepSeekMessage[], prompt: string): number {
  if (!prompt.trim()) {
    return -1;
  }
  for (let index = messages.length - 1; index >= 1; index -= 1) {
    const message = messages[index];
    if (message.role === 'user') {
      return index;
    }
  }
  return -1;
}

export function normalizeContextUsageEstimate(input: {
  maxTokensEstimate: number;
  usedTokensEstimate: number;
  breakdown: Partial<ContextUsageBreakdown>;
}): ContextUsageEstimate {
  const maxTokensEstimate = Math.max(1, Math.floor(input.maxTokensEstimate));
  const usedTokensEstimate = Math.max(0, Math.floor(input.usedTokensEstimate));
  const remainingTokensEstimate = Math.max(0, maxTokensEstimate - usedTokensEstimate);
  const usedPercent = Math.min(100, (usedTokensEstimate / maxTokensEstimate) * 100);
  const breakdown = normalizeBreakdown(input.breakdown);

  return {
    usedTokensEstimate,
    maxTokensEstimate,
    remainingTokensEstimate,
    usedPercent,
    remainingPercent: Math.max(0, 100 - usedPercent),
    breakdown
  };
}

function createEmptyBreakdown(): ContextUsageBreakdown {
  return {
    systemTokensEstimate: 0,
    contextFileTokensEstimate: 0,
    historyTokensEstimate: 0,
    inputTokensEstimate: 0,
    toolSchemaTokensEstimate: 0,
    toolCallTokensEstimate: 0,
    toolResultTokensEstimate: 0,
    reasoningTokensEstimate: 0,
    outputReserveTokensEstimate: 0,
    safetyReserveTokensEstimate: 0
  };
}

function normalizeBreakdown(input: Partial<ContextUsageBreakdown>): ContextUsageBreakdown {
  return {
    systemTokensEstimate: normalizeTokenEstimate(input.systemTokensEstimate),
    contextFileTokensEstimate: normalizeTokenEstimate(input.contextFileTokensEstimate),
    historyTokensEstimate: normalizeTokenEstimate(input.historyTokensEstimate),
    inputTokensEstimate: normalizeTokenEstimate(input.inputTokensEstimate),
    toolSchemaTokensEstimate: normalizeTokenEstimate(input.toolSchemaTokensEstimate),
    toolCallTokensEstimate: normalizeTokenEstimate(input.toolCallTokensEstimate),
    toolResultTokensEstimate: normalizeTokenEstimate(input.toolResultTokensEstimate),
    reasoningTokensEstimate: normalizeTokenEstimate(input.reasoningTokensEstimate),
    outputReserveTokensEstimate: normalizeTokenEstimate(input.outputReserveTokensEstimate),
    safetyReserveTokensEstimate: normalizeTokenEstimate(input.safetyReserveTokensEstimate)
  };
}

function normalizeTokenEstimate(value: unknown): number {
  const number = Number(value);
  return Math.max(0, Math.floor(Number.isFinite(number) ? number : 0));
}

function readFiniteNumber(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function sumSessionBreakdownTokens(breakdown: ContextUsageBreakdown): number {
  return breakdown.contextFileTokensEstimate +
    breakdown.historyTokensEstimate +
    breakdown.inputTokensEstimate +
    breakdown.toolCallTokensEstimate +
    breakdown.toolResultTokensEstimate +
    breakdown.reasoningTokensEstimate;
}

function normalizeKnownProvider(value: string): ModelSourceProvider | undefined {
  return value === 'deepseek'
    || value === 'kimi'
    || value === 'glm'
    || value === 'qwencloud'
    || value === 'ollama'
    || value === 'openai-compatible'
    || value === 'openai-responses'
    || value === 'anthropic-compatible'
    ? value
    : undefined;
}
