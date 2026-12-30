import type { KeepseekLanguage } from './i18n';
import type { ModelSourceConfigSnapshot } from '../accounts/types';
import type { AnthropicModelCapabilities } from '../accounts/types';

export interface KeepseekModel {
  id: string;
  label: string;
  provider: string;
  contextWindowTokens?: number;
  /** Provenance for the effective context window shown in model settings. */
  contextWindowSource?: ModelCapabilitySource;
  maxOutputTokens?: number;
  /** Provenance for the effective max output shown in model settings. */
  maxOutputSource?: ModelCapabilitySource;
  /** False for known image-generation or speech-synthesis resources that the text Agent cannot call. */
  agentCompatible?: boolean;
  /** User-declared vision lane for this source + model. */
  vision?: boolean;
  nonTextModelKind?: NonTextModelKind;
  anthropicCapabilities?: AnthropicModelCapabilities;
  /** Display name returned by the selected provider's /models endpoint. */
  fetchedName?: string;
  /** Every selectable catalog model has these fields; profile-only fixtures may omit them. */
  sourceId?: string;
  sourceName?: string;
  supportsBilling?: boolean;
}

export type ModelCapabilitySource = 'manual' | 'discovered' | 'built-in' | 'guessed' | 'fallback';

export type NonTextModelKind = 'image-generation' | 'speech-synthesis';

export interface ModelSelection {
  sourceId: string;
  modelId: string;
}

export interface KeepseekExtensionInfo {
  displayName: string;
  version: string;
  publisher: string;
  author: string;
  repositoryUrl: string;
  license: string;
  /** Formatted local packaging time (`YYYY-MM-DD HH:mm`); present only in `reinstall:vsix` builds. */
  localBuildTime?: string;
}

export type ReasoningEffort = 'high' | 'max';

export type CompressionThreshold = 'aggressive' | 'balanced' | 'cache';

export interface AgentSettings {
  thinkingEnabled: boolean;
  reasoningEffort: ReasoningEffort;
  compressionThreshold: CompressionThreshold;
}

export type ContextFileSource = 'workspace' | 'external';

export type SkillSource = 'admin' | 'workspace' | 'agentsWorkspace' | 'user' | 'agentsUser' | 'builtin' | 'codexPlugin';

export type SkillActivationSource = 'explicit' | 'session' | 'workspace-default' | 'implicit';

export interface SkillActivationInfo {
  source: SkillActivationSource;
  reason: string;
  score?: number;
}

export interface ContextFile {
  id: string;
  uri: string;
  label: string;
  fsPath: string;
  languageId: string;
  content: string;
  sizeBytes: number;
  source: ContextFileSource;
}

export interface ContextUsageEstimate {
  usedTokensEstimate: number;
  maxTokensEstimate: number;
  remainingTokensEstimate: number;
  usedPercent: number;
  remainingPercent: number;
  breakdown: {
    systemTokensEstimate: number;
    contextFileTokensEstimate: number;
    historyTokensEstimate: number;
    inputTokensEstimate: number;
    toolSchemaTokensEstimate: number;
    toolCallTokensEstimate: number;
    toolResultTokensEstimate: number;
    reasoningTokensEstimate: number;
    outputReserveTokensEstimate: number;
    safetyReserveTokensEstimate: number;
  };
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens?: number;
  /** Whether cache token fields were actually returned by the provider. */
  cacheDataStatus?: UsageCacheDataStatus;
}

export type UsageCacheDataStatus = 'reported' | 'partial' | 'unavailable';
export type UsagePricingStatus = 'priced' | 'estimated_upper_bound' | 'unavailable';
export type AggregateUsagePricingStatus = UsagePricingStatus | 'partial';

export interface UsageCostRates {
  // 空闲时段或单一档价格；没有高峰定价的模型始终使用此档。
  cacheHitPrice: number; // 输入·缓存命中 (¥/M tokens)
  inputPrice: number; // 输入·缓存未命中 (¥/M tokens)
  outputPrice: number; // 输出 (¥/M tokens)
  currency: string;
  // DeepSeek 峰谷定价:高峰时段可选,缺省时回退到上面空闲档
  peakCacheHitPrice?: number;
  peakInputPrice?: number;
  peakOutputPrice?: number;
}

export interface UsageEvent {
  /** Isolated auxiliary request attribution when applicable. */
  purpose?: 'session_title';
  usage: Usage;
  cost: number;
  currency: string;
  sourceId?: string;
  modelId: string;
  provider?: string;
  protocol?: string;
  pricingStatus?: UsagePricingStatus;
  requestId?: string;
  source: UsageSource;
  /** Usage-bearing responses represented by this event. Defaults to one. */
  requestCount?: number;
  /** Physical attempts ending in this usage response, including retries. */
  providerAttemptCount?: number;
  /** Why a response with usage could not be priced. */
  unpricedReason?: string;
  /** Attempt/response counters were already appended to the request ledger. */
  ledgerRecorded?: boolean;
  /** Runtime-only child attribution used to prevent nested double counting. */
  subagentId?: string;
}

export interface UsagePriceSnapshot {
  readonly version: 1;
  readonly originalModelId: string;
  readonly canonicalModelIdentity: string;
  readonly canonicalPricingKey?: string;
  readonly sourceId: string;
  readonly provider: string;
  readonly protocol: string;
  readonly requestStartedAt: string;
  readonly currency: string;
  readonly cacheHitRate?: number;
  readonly inputRate?: number;
  readonly outputRate?: number;
  readonly pricingPeriod: 'offPeak' | 'peak';
  readonly priceTableVersion: string;
  readonly supportsBilling: boolean;
  readonly unavailableReason?: 'unsupported_source' | 'price_not_configured' | 'invalid_price';
}

export type CacheObservationReason =
  | 'cold_start'
  | 'append_only_prefix_preserved'
  | 'family_common_prefix_preserved'
  | 'retry_projection_unchanged'
  | 'model_lane_changed'
  | 'source_lane_changed'
  | 'protocol_lane_changed'
  | 'endpoint_lane_changed'
  | 'system_prompt_changed'
  | 'context_instructions_changed'
  | 'tools_schema_changed'
  | 'history_rewritten'
  | 'history_compacted'
  | 'context_epoch_rollover'
  | 'protocol_migration'
  | 'provider_context_too_long'
  | 'stale_capacity_calibration'
  | 'provider_cache_eviction_possible'
  | 'provider_cache_metrics_unavailable'
  | 'unexpected_local_prefix_break';

export type CacheObservationReasonCategory = 'normal' | 'controlled_boundary' | 'provider' | 'local_anomaly';

export interface CacheProjectionFingerprint {
  hash: string;
  byteLength: number;
  tokensEstimate: number;
}

/**
 * A content-free description of the exact provider-native projection used by
 * one physical request. Hashes and sizes are local telemetry only; prompt
 * bytes, credentials and endpoint URLs are deliberately excluded.
 */
export interface ProviderCacheObservation {
  version: 2;
  requestId: string;
  attemptIndex: number;
  source: UsageSource;
  sourceId: string;
  provider: string;
  protocol: string;
  /** SHA-256 identity of the normalized endpoint lane, never the URL itself. */
  endpointLaneIdentity: string;
  laneKey: string;
  /** Stable sibling family; hashed and content-free. */
  cacheFamilyKey?: string;
  cacheFamilyId?: string;
  subagentProfile?: string;
  subagentLane?: string;
  subagentDepth?: number;
  originalModelId: string;
  canonicalModelIdentity: string;
  taskId?: string;
  conversationId?: string;
  runId?: string;
  contextEpochIndex: number;
  requestProtocolVersion: number;
  system: CacheProjectionFingerprint;
  contextInstructions: CacheProjectionFingerprint;
  tools: CacheProjectionFingerprint;
  providerHistory: CacheProjectionFingerprint;
  newTail: CacheProjectionFingerprint;
  cacheableProjection: CacheProjectionFingerprint;
  /** Prefix before task-specific provider history. */
  stablePrefix?: CacheProjectionFingerprint;
  estimatedPromptTokens: number;
  previousPromptTokensEstimate?: number;
  previousRequestIdentity?: string;
  previousSameLaneRequestIdentity?: string;
  prefixRelation: 'cold' | 'strict_prefix' | 'identical_retry' | 'family_common_prefix' | 'broken';
  comparisonScope?: 'conversation' | 'family';
  inheritsPreviousCacheablePrefix: boolean;
  firstChangedSegment?: 'lane' | 'system' | 'context_instructions' | 'tools' | 'provider_history';
  commonPrefixTokensEstimate: number;
  reusablePrefixTokensEstimate: number;
  unavoidableNewTokensEstimate: number;
  expectedRawHitRateCeiling?: number;
  reuseEfficiencyRaw?: number;
  eligibleForHealthTarget: boolean;
  reason: CacheObservationReason;
  reasonCategory: CacheObservationReasonCategory;
  boundary: {
    historyCompacted: boolean;
    historyRewritten: boolean;
    contextEpochRollover: boolean;
    protocolMigration: boolean;
  };
}

export interface CacheSourceMetrics {
  source: UsageSource;
  rawHitRate?: number;
  expectedRawHitRateCeiling?: number;
  reuseEfficiency?: number;
  reuseEfficiencyRaw?: number;
  cacheDataResponseCount: number;
  cacheDataMissingResponseCount: number;
  comparableRequestCount: number;
  healthyReusableRequestCount: number;
  anomalousReusableRequestCount: number;
  requestCount?: number;
  promptTokens?: number;
  reusablePrefixTokens?: number;
  unavoidableNewTokens?: number;
  localEstimateLowCount?: number;
}

export interface CacheLaneMetrics extends Omit<CacheSourceMetrics, 'source'> {
  source: UsageSource;
  sourceId: string;
  provider: string;
  protocol: string;
  originalModelId: string;
  cacheFamilyId?: string;
  profile?: string;
  subagentLane?: string;
  coldRequestCount?: number;
  continuedRequestCount?: number;
  siblingRequestCount?: number;
}

export interface CacheDiagnosticsMetrics {
  rawHitRate?: number;
  mainAgentRawHitRate?: number;
  expectedRawHitRateCeiling?: number;
  mainAgentExpectedRawHitRateCeiling?: number;
  reuseEfficiency?: number;
  reuseEfficiencyRaw?: number;
  mainAgentReuseEfficiency?: number;
  mainAgentReuseEfficiencyRaw?: number;
  cacheDataResponseCount: number;
  cacheDataMissingResponseCount: number;
  coldStartRequestCount: number;
  controlledBoundaryRequestCount: number;
  comparableRequestCount: number;
  healthyReusableRequestCount: number;
  anomalousReusableRequestCount: number;
  providerCacheEvictionPossibleCount: number;
  estimatedReusableTokensNotHit: number;
  estimatedLocalBoundaryLossTokens: number;
  estimatedLocalBoundaryExtraCostByCurrency: Record<string, number>;
  reusablePrefixTokens?: number;
  unavoidableNewTokens?: number;
  localEstimateLowCount?: number;
  lastAnomalyReason?: CacheObservationReason;
  bySource: CacheSourceMetrics[];
  byLane: CacheLaneMetrics[];
  incomplete: boolean;
}

export interface ProviderUsageLedgerRecord {
  /** Isolated auxiliary request attribution; never a synthetic child task. */
  purpose?: 'session_title';
  /** Stable task owner; old records may only have cacheObservation.taskId. */
  subagentId?: string;
  requestBudget?: import('../agent/requestBudget').RequestBudgetSnapshot;
  version: 1;
  requestId: string;
  attemptIndex: number;
  kind: 'usage_response' | 'attempt_without_usage';
  source: UsageSource;
  sourceId: string;
  provider: string;
  protocol: string;
  originalModelId: string;
  canonicalModelIdentity: string;
  canonicalPricingKey?: string;
  requestStartedAt: string;
  usage?: Usage;
  /** Provider counters received without a complete billable usage report.
   * Omitted counters remain unknown; they are never synthesized as zero. */
  observedUsage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; reasoningTokens?: number };
  providerCacheDataStatus: UsageCacheDataStatus;
  priceSnapshot: UsagePriceSnapshot;
  cost: number;
  currency: string;
  pricingStatus: UsagePricingStatus;
  unpricedReason?: string;
  cacheObservation?: ProviderCacheObservation;
}

export interface ProviderUsageLedger {
  version: 1;
  records: ProviderUsageLedgerRecord[];
  incomplete: boolean;
}

export type UsageSource =
  | 'executor'
  | 'summary'
  | 'retry'
  | 'continuation'
  | 'background'
  | 'reviewer'
  | 'subagent'
  | 'retrieval'
  | 'router';

export interface UsageSourceStats extends Usage {
  requestCount: number;
  providerAttemptCount?: number;
  usageResponseCount?: number;
  attemptStatsIncomplete?: boolean;
  cost: number;
  pricedRequestCount?: number;
  unpricedRequestCount?: number;
  estimatedRequestCount?: number;
  /** Accounted provider cost split by currency. Different currencies are never summed. */
  costByCurrency?: Record<string, number>;
  /** Requests for which the provider returned cache token fields. */
  cacheDataRequestCount?: number;
  /** Requests for which provider cache token fields were absent. */
  cacheDataMissingRequestCount?: number;
}

export interface UsageModelGroupStats extends Usage {
  sourceId: string;
  modelId: string;
  provider?: string;
  protocol?: string;
  requestCount: number;
  pricedRequestCount: number;
  unpricedRequestCount: number;
  estimatedRequestCount?: number;
  cacheDataRequestCount: number;
  cacheDataMissingRequestCount: number;
  costByCurrency?: Record<string, number>;
  bySource?: Partial<Record<UsageSource, UsageSourceStats>>;
}

export interface TurnUsageStats extends Usage {
  requestCount: number;
  providerAttemptCount?: number;
  usageResponseCount?: number;
  attemptStatsIncomplete?: boolean;
  cost: number;
  currency: string;
  sourceId?: string;
  modelId?: string;
  provider?: string;
  protocol?: string;
  pricingStatus?: AggregateUsagePricingStatus;
  pricedRequestCount?: number;
  unpricedRequestCount?: number;
  estimatedRequestCount?: number;
  cacheDataRequestCount?: number;
  cacheDataMissingRequestCount?: number;
  costByCurrency?: Record<string, number>;
  updatedAt?: string;
  bySource?: Partial<Record<UsageSource, UsageSourceStats>>;
}

export interface SessionUsageStats extends Usage {
  requestCount: number;
  providerAttemptCount?: number;
  usageResponseCount?: number;
  sessionCost: number;
  currency: string;
  pricingStatus?: AggregateUsagePricingStatus;
  pricedRequestCount?: number;
  unpricedRequestCount?: number;
  estimatedRequestCount?: number;
  cacheDataRequestCount?: number;
  cacheDataMissingRequestCount?: number;
  costByCurrency?: Record<string, number>;
  byModelSource?: UsageModelGroupStats[];
  attemptStatsIncomplete?: boolean;
  updatedAt?: string;
  bySource?: Partial<Record<UsageSource, UsageSourceStats>>;
  cacheDiagnostics?: CacheDiagnosticsMetrics;
}

export type SubagentTerminalStatus = 'completed' | 'failed' | 'stopped';
export type SubagentHandoffKind = 'delegate' | 'parallel' | 'read-result';

/** Accepted task lifecycle, independent of Provider billing and terminal totals. */
export interface SubagentActivity {
  id: string;
  parentSessionId: string;
  parentRunId: string;
  rootRunId: string;
  treeId: string;
  profile: string;
  lane: string;
  status: 'queued' | 'running' | SubagentTerminalStatus;
  sourceId?: string;
  modelId?: string;
  provider?: string;
  updatedAt: string;
  reused?: boolean;
  interrupted?: boolean;
}

/** Numeric-only summary of one isolated child run. No task, result, reasoning, or tool content is stored here. */
export interface SubagentRunUsageSummary {
  subagentId: string;
  parentRunId: string;
  rootRunId: string;
  depth: number;
  profile: string;
  lane: string;
  status: SubagentTerminalStatus;
  sourceId: string;
  modelId: string;
  provider: string;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  usage?: TurnUsageStats;
  toolCallTokensEstimate: number;
  toolResultTokensEstimate: number;
  reasoningTokensEstimate: number;
  isolatedIntermediateTokensEstimate: number;
  estimatorVersion: string;
}

export interface SubagentUsageGroup {
  sourceId?: string;
  modelId?: string;
  provider?: string;
  profile?: string;
  lane?: string;
  taskCount: number;
  completedCount: number;
  failedCount: number;
  stoppedCount: number;
  usage?: TurnUsageStats;
}

export interface SubagentHandoffEstimate {
  handoffId: string;
  rootRunId: string;
  kind: SubagentHandoffKind;
  tokensEstimate: number;
  createdAt: string;
}

export interface SubagentSessionUsageStats {
  schemaVersion: 1;
  totalCount: number;
  completedCount: number;
  failedCount: number;
  stoppedCount: number;
  byModel: SubagentUsageGroup[];
  byProfileLane: SubagentUsageGroup[];
  recentRuns: SubagentRunUsageSummary[];
  /** Minimal idempotency ledger; unlike recentRuns it is not a user-facing detail list. */
  countedSubagentIds: string[];
  isolatedIntermediateTokensEstimate: number;
  rootHandoffTokensEstimate: number;
  rootHandoffCount: number;
  handoffCountByKind: Record<SubagentHandoffKind, number>;
  countedHandoffIds: string[];
  updatedAt: string;
}

export interface ModelSourceBalanceState {
  totalBalance?: number;
  cashBalance?: number;
  voucherBalance?: number;
  currency: string;
  isAvailable?: boolean;
  updatedAt?: string;
  error?: string;
}

export interface PromptCacheDiagnostics {
  systemPromptHash?: string;
  toolsSchemaHash?: string;
  /** 历史消息（非 system 段）序列的指纹；变化即该段之后的前缀缓存全部失效 */
  historyPrefixHash?: string;
  modelId?: string;
  protocol?: string;
  sourceId?: string;
  baseUrl?: string;
  historyCompacted?: boolean;
  historyRewriteReason?: string;
  cacheMissPossibleReasons?: string[];
  updatedAt?: string;
}

export type ChatRole = 'user' | 'assistant' | 'system';

export interface ChatMessageContextMeta {
  isProtected?: boolean;
  protectedReason?: string;
  /** `budget_auto_continue` is deserialization-only for old transcripts. New
   * runs never create it or any capacity-continuation user message. */
  displayKind?: 'draft_run_auto_continue' | 'delegated_auto_continue' | 'plan_execution_continuation' | 'budget_auto_continue';
}

export type DraftRunStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'running'
  | 'done'
  | 'needs_replan'
  | 'no_changes'
  | 'cancelled'
  | 'failed';

export type DraftRunEffect =
  | 'workspace_read'
  | 'workspace_write'
  | 'external_write'
  | 'network'
  | 'package_install'
  | 'git_mutation'
  | 'publish_or_deploy'
  | 'credential_access'
  | 'privilege_escalation'
  | 'shell_interpreter'
  | 'arbitrary_code'
  | 'long_running'
  | 'unknown';

export interface DraftRunEnvironmentEntry {
  name: string;
  value: string;
}

export interface DraftRunPrerequisite {
  draftRunId: string;
  specHash: string;
  condition: 'completed' | 'predicate_true';
}

/** The host-resolved Python environment bound into an immutable DraftRun spec.
 * Only the host may generate it; tool arguments cannot set it. */
export interface DraftRunPythonEnvironment {
  /** Exact interpreter path the DraftRun launches (never a bare program name). */
  interpreter: string;
  kind: 'venv' | 'conda' | 'installed';
  source: 'user' | 'vscode' | 'project';
  /** The executable the proposal originally named, when the host replaced it. */
  requestedExecutable?: string;
}

/** The platform shell that receives a DraftRun command string. */
export type DraftRunShellId = 'pwsh' | 'powershell' | 'cmd' | 'bash' | 'sh';

/** What a DraftRun launches. New proposals use `shell`; `argv` is the legacy
 * literal form kept for drafts created before shell dispatch and for the
 * verified Git transport lane. */
export type DraftRunLaunch =
  | {
    kind: 'shell';
    shell: DraftRunShellId;
    /** Command string handed to the shell exactly as reviewed. */
    command: string;
    /** Absolute shell binary resolved and hashed at proposal time. */
    shellPath: string;
    /** sha256 of that binary; dispatch re-verifies it before spawning. */
    shellSha256: string;
  }
  | { kind: 'argv'; executable: string; args: string[] };

export interface DraftRunSpec {
  /** Immutable, hash-bound evidence gates; never authorizes the referenced action. */
  prerequisites?: DraftRunPrerequisite[];
  replacesDraftRun?: { draftRunId: string; specHash: string };
  /** Immutable launch plan. The only executable content of the spec; exactly
   * one of `launch` or the legacy argv pair describes what will run. */
  launch?: DraftRunLaunch;
  /** @deprecated Legacy argv mirror. Kept only while an `argv` launch is loaded. */
  executable?: string;
  /** @deprecated Legacy argv mirror. Kept only while an `argv` launch is loaded. */
  args?: string[];
  reason: string;
  workspaceFolder?: string;
  /** Exact resolved working-directory URI used for approval and execution. */
  cwdUri: string;
  cwdLabel: string;
  externalCwd: boolean;
  timeoutMs: number;
  env: DraftRunEnvironmentEntry[];
  /** Host-generated capability. DraftRun tool arguments cannot set it. */
  restricted?: import('../runs/restrictedPythonSyntax').RestrictedPythonSyntaxSpec;
  /** Host-generated Python launch identity. DraftRun tool arguments cannot set it. */
  pythonEnvironment?: DraftRunPythonEnvironment;
  /** Host-resolved backend boundary at preparation time. Not hash-bound and
   * never tool input; approval records the verified dispatch separately. Legacy
   * persisted decisions may still carry the removed isolation boundaries. */
  executionBoundary?: DraftRunBoundaryDecision;
}

export interface DraftRunEffectAssessment {
  version: number;
  verdict: 'enforced_readonly' | 'likely_readonly' | 'mutating_or_sensitive' | 'unknown';
  effects: DraftRunEffect[];
  evidence: string[];
}

export interface DraftRunProposal {
  capabilityDiagnostic?: import('../approvals/authorization/commandCapability').CommandCapabilityDiagnostic;
  /** Host-only identity for a diagnostic discovered after the tool loop. */
  commandRecoveryResponse?: import('../runs/commandRecovery').CommandRecoveryResponse;
  id: string;
  spec: DraftRunSpec;
  specHash: string;
  effectAssessment: DraftRunEffectAssessment;
  /** Host-internal: a never-started replacement this proposal swaps in. Not a tool argument. */
  pendingReplacement?: import('../runs/draftRunPendingReplacement').DraftRunPendingReplacement;
}

export interface ExecutionPermit {
  draftRunId: string;
  specHash: string;
  source: 'user_click' | 'readonly_policy' | 'delegated_approver';
  allowedEffects: DraftRunEffect[];
  policyVersion: number;
  expiresAt: number;
  nonce: string;
}

/** UI review snapshot; never contains an executable command body. */
export interface DraftRunBatchSnapshot {
  snapshotId: string;
  sessionId: string;
  agentRunId: string;
  entries: Array<{ draftRunId: string; specHash: string }>;
}

/** Volatile host state. Neither approval nor continuation survives restart. */
export interface DraftRunBatchState extends DraftRunBatchSnapshot {
  operationId: string;
  sourceId: string;
  modelId: string;
  phase: 'queued' | 'running' | 'waiting' | 'continuing' | 'completed' | 'failed' | 'cancelled';
  completed: number;
  currentIndex: number;
  remaining: number;
  currentCommand?: string;
  reason?: string;
  failureStage?: 'continuation';
}

/** Read-only presentation history. Never restores approval or continuation authority. */
export type DraftRunBatchDisplay = Pick<DraftRunBatchState,
  'snapshotId' | 'sessionId' | 'agentRunId' | 'entries' | 'operationId'
  | 'completed' | 'currentIndex' | 'remaining' | 'currentCommand' | 'reason' | 'failureStage'> & {
  phase: DraftRunBatchState['phase'] | 'interrupted';
};

/** Recovery explanation only. No request token, approval or permit is stored here. */
export interface DraftRunApprovalHold {
  status: 'waiting_user' | 'paused';
  reason?: string;
  failureCode?: string;
  updatedAt: string;
  pauseCause?: 'host_interrupted';
}

/** Host-only audit of one manual override of an overridable static denial. It is
 * history, not authority: no mode, pass or restart reads it back as consent. */
export interface DraftRunTargetOverrideAudit {
  code: 'protected_root_target';
  reason: string;
  confirmedAt: string;
}

export type DraftRunBoundaryKind = 'host' | 'seatbelt' | 'bubblewrap' | 'acl' | 'git_transport' | 'restricted_python';
/** How much of the background process boundary is actually enforced. */
export type DraftRunEnforcement = 'full' | 'partial' | 'none';
export type DraftRunBoundarySource = 'project_execution_host' | 'execution_backend_auto' | 'execution_backend_acl'
  | 'readonly_no_backend' | 'git_transport' | 'restricted_python';

/** Host-resolved boundary at preparation/approval time. Never a tool argument. */
export interface DraftRunBoundaryDecision {
  version: 1;
  boundary: DraftRunBoundaryKind;
  enforcement: DraftRunEnforcement;
  boundarySource: DraftRunBoundarySource;
  /** Legacy persisted fact: host fallback valid only for a read-only command. */
  readonlyOnly?: true;
  /** Legacy persisted fact: write command that needed explicit host consent. */
  requiresConsent?: true;
}

/** Recovery explanation for one dispatch. Missing fields mean unknown. */
export interface DraftRunDispatch {
  boundary: DraftRunBoundaryKind;
  executable?: string;
  /** Present when verified dispatch changes the immutable proposal's argv. */
  args?: string[];
  enforcement?: DraftRunEnforcement;
  boundarySource?: DraftRunBoundarySource;
  /** Legacy persisted fact from the removed Windows read-only host fallback. */
  readonly?: true;
}

export interface DraftRun extends DraftRunProposal {
  /** Host execution facts. Missing execution facts mean unknown. */
  executionStarted?: boolean;
  executionPhase?: 'not_dispatched' | 'spawn_failed' | 'exited' | 'result_unknown';
  dispatch?: DraftRunDispatch;
  gitQueryResult?: import('../runs/gitQueryResult').GitQueryResult;
  /** Audit retained, but missing host origin cannot authorize execution or result delivery. */
  historyOriginUnverified?: boolean;
  /** Host-only history membership; never replaces the real execution outcome. */
  historyInvalidationId?: string;
  agentRunId: string;
  sessionId: string;
  messageId: string;
  status: DraftRunStatus;
  authorizationSource?: ExecutionPermit['source'];
  approvalHold?: DraftRunApprovalHold;
  /** One confirmed manual override of an overridable static denial. */
  targetOverrideAudit?: DraftRunTargetOverrideAudit;
  /** Explicit reproposal of a historical approval failure. Never confers authority. */
  reproposedFromDraftRunId?: string;
  replacementDraftRunId?: string;
  /** A never-started replacement already swapped in for this pending proposal. */
  pendingReplacement?: import('../runs/draftRunPendingReplacement').DraftRunPendingReplacement;
  /** Host-verified explanation for a terminal, never-dispatched command. */
  commandRecoveryOutcome?: { kind: 'repeated'; priorDraftRunId: string } | { kind: 'git_tag_verified'; ref: string; commit: string };
  replan?: import('../approvals/approvalProcessing').DraftRunReplanResult;
  dependency?: import('../approvals/approvalProcessing').ApprovalDependency;
  gitCommitPlan?: import('../runs/localGitCommit').LocalGitCommitPlan;
  gitCommitEvidence?: import('../runs/localGitCommit').LocalGitCommitEvidence;
  gitReusedDraftRunId?: string;
  gitPushAttempt?: import('../runs/gitReleaseEvidence').GitPushAttempt;
  gitReleaseEvidence?: import('../runs/gitReleaseEvidence').GitReleaseEvidence;
  gitStageEvidence?: import('../runs/localGitCommit').LocalGitStageEvidence;
  approvedAt?: string;
  startedAt?: string;
  finishedAt?: string;
  exitCode?: number;
  signal?: string;
  timedOut?: boolean;
  outputHead: string;
  outputTail: string;
  outputBytes: number;
  outputTruncated: boolean;
  omittedOutputBytes: number;
  error?: string;
  resultBoundMessageId?: string;
  /** Set only by the explicit "run and continue" user action. */
  autoContinueRequested?: boolean;
  /** Persisted before dispatch so an extension restart cannot duplicate a model request. */
  autoContinueClaimedAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** Frozen gen-prompt output. Host-only: never provider-visible, never a request field. */
export interface HandoffPromptBlock {
  version: 1;
  body: string;
  bodyHash: string;
  /** Present only when the turn declared the request executable before answering.
   * Absent for legacy blocks and for answers that never declared a verdict, which
   * keeps them copyable but withholds every execution affordance. */
  verdict?: 'feasible';
}

/** One image attachment. Bytes live only in the content-addressed attachment
 * store; the message keeps identity, geometry and provenance. */
export interface MessageAttachment {
  id: string;
  kind: 'image';
  scope: 'user' | 'tool';
  sha256: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  width: number;
  height: number;
  originalBytes?: number;
  originalWidth?: number;
  originalHeight?: number;
  sourceName?: string;
  createdAt: string;
}

export interface ChatMessage {
  /** Host-only provenance for portable prompt export. Absence predates the receipt. */
  externalHandoffContext?: boolean;
  /** Host-only frozen prompt of a prompt-generation turn: shown as the message
   * body and copied byte-exact. Never enters a provider request or projection. */
  handoffPrompt?: HandoffPromptBlock;
  /** Host-only user task membership; never grants authority or changes provider bytes. */
  userTask?: import('../sessions/userTask').UserTaskLink;
  runCheckpoint?: import('../agent/runCheckpoint').RunCheckpoint;
  /** V3 immutable archive, scoped to this session's object directory. Never sent to Webview. */
  runCheckpointArchive?: { version: 1; objectHash: string; pendingTool?: boolean; summary: NonNullable<ChatMessage['runState']> };
  runState?: {
    taskId: string; status: string; stopReason?: string; usedMs: number; maxExecutionMs: number; limitSource: string;
    attempt: number; modelRequests: number; retries: number; lastNetworkAt?: string; lastEventAt?: string;
    outputBudget?: import('../agent/requestBudget').RequestBudgetSnapshot;
    outputFailure?: { finishReason: string; requestId: string; toolsExecuted: 0 };
    outputBudgetMigrations?: import('../agent/runCheckpoint').RunCheckpoint['outputBudgetMigrations'];
    requestStartedAt?: string; lastContentAt?: string; lastStepAt?: string; steps: number; canResume: boolean; blocker?: string; error?: string;
  };
  id: string;
  role: ChatRole;
  content: string;
  expandedContent?: string;
  createdAt: string;
  modelId?: string;
  reasoningContent?: string;
  /** Exact provider-visible user content when a cache-safe tail (for example
   * archive recall) was appended without changing the text shown in the UI. */
  providerContent?: string;
  /** Host-only proof of a dynamic context tail appended to this message; never provider-visible itself. */
  dynamicContextHash?: string;
  isStreaming?: boolean;
  contextMeta?: ChatMessageContextMeta;
  usedSkills?: ChatMessageSkill[];
  /** Image attachments by content hash. Bytes never enter the message body or a provider string. */
  attachments?: MessageAttachment[];
  runDetails?: RunDetailsSummary;
  /**
   * 本 assistant 消息对应的工具轮序列（跨轮重建时逐字节还原）。
   * 每个 round = 一条带 tool_calls 的 assistant 消息 + 其后的 tool 结果消息。
   * 只对 native 工具协议收集；DSML 兑底路径不收集。
   */
  toolRounds?: AgentToolRound[];
  /**
   * 派生视图：assistant 消息的可视步骤序列（旁白 + 工具节点）。
   * 仅用于渲染，不持久化、不进入 Provider 请求，也不改变 content 字节。
   * 由 getVisibleMessages() 生成；缺少 toolRounds 时为 undefined。
   */
  activityNodes?: import('../agent/logging/activityNodes').ActivityNode[];
  /** Provider-native replay, valid only inside the recorded protocol/source/endpoint lane. */
  providerReplay?: ProviderReplayState;
}

export type OpenAiResponsesReplayJsonValue =
  | string
  | number
  | boolean
  | null
  | OpenAiResponsesReplayJsonValue[]
  | { [key: string]: OpenAiResponsesReplayJsonValue };

export interface OpenAiResponsesReplayItem {
  type?: string;
  role?: string;
  [key: string]: OpenAiResponsesReplayJsonValue | undefined;
}

export interface OpenAiResponsesReplayState {
  protocol: 'openai-responses';
  sourceId: string;
  baseUrl: string;
  items: OpenAiResponsesReplayItem[];
}

export type AnthropicReplayJsonValue = OpenAiResponsesReplayJsonValue;

export type AnthropicReplayContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string; signature: string }
  | { type: 'redacted_thinking'; data: string }
  | { type: 'tool_use'; id: string; name: string; input: { [key: string]: AnthropicReplayJsonValue } }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean };

export type AnthropicReplayAssistantContentBlock = Exclude<
  AnthropicReplayContentBlock,
  { type: 'tool_result' }
>;
export type AnthropicReplayUserContentBlock = Extract<
  AnthropicReplayContentBlock,
  { type: 'text' | 'tool_result' }
>;
export type AnthropicReplayMessage =
  | { role: 'assistant'; content: AnthropicReplayAssistantContentBlock[] }
  | { role: 'user'; content: AnthropicReplayUserContentBlock[] };

export interface AnthropicMessagesReplayState {
  protocol: 'anthropic-messages';
  sourceId: string;
  baseUrl: string;
  messages: AnthropicReplayMessage[];
}

export type ProviderReplayState = OpenAiResponsesReplayState | AnthropicMessagesReplayState;

export interface AgentToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface AgentToolResult {
  toolCallId: string;
  content: string;
}

/**
 * 一个工具轮的原样字节快照，用于跨轮重建与上一轮请求序列完全一致。
 */
export interface AgentToolRound {
  /** 工具轮 assistant 消息的 content 原样（null 表示原请求中为 null） */
  assistantContent: string | null;
  /** 工具轮 assistant 消息的 reasoning_content 原样 */
  reasoningContent: string | null;
  toolCalls: AgentToolCall[];
  toolResults: AgentToolResult[];
}

export interface ChatMessageSkill {
  id: string;
  name: string;
  source: SkillSource;
  activation?: SkillActivationSource;
}

export interface HistorySummary {
  id: string;
  content: string;
  coveredMessageIds: string[];
  createdAt: string;
  updatedAt: string;
  tokenEstimate: number;
  modelId?: string;
  sourceId?: string;
  provider?: string;
  version: number;
  /**
   * Which producer wrote this summary. A runtime context-epoch record covers the
   * history a rollover replaced with its seed; it keeps the historical bytes for
   * token accounting but is never fed back as narrative to a later summary
   * request. Absent for ordinary session-level summaries (older data included).
   */
  origin?: 'epoch_compaction';
  /** Host-only source proof for safely retaining a summary after a suffix edit. */
  provenance?: {
    version: 1;
    messageHashes: Record<string, string>;
    summaryHashes: Record<string, string>;
  };
}

/**
 * Persisted compaction accounting for one session. Only successful compactions
 * are counted; a failure keeps `lastFailureReason` and never increments these
 * totals. `beforeTokens`/`afterTokens` describe the whole request projection at
 * each compaction, so `netReleasedTokens` is the real reduction the meter shows.
 */
export interface ContextCompressionStats {
  version: 1;
  /** Successful session-level `HistoryCompressor` summary refreshes. */
  summaryCount: number;
  /** Successful runtime Context Epoch compactions (`rolloverEpoch`). */
  epochCount: number;
  beforeTokens: number;
  afterTokens: number;
  netReleasedTokens: number;
  /** Last counted epoch rollover index; one rollover can never count twice. */
  lastEpochIndex?: number;
}

export interface ContextCompressionState {
  version: number;
  summaries: HistorySummary[];
  protectedMessageIds: string[];
  lastCompressedAt?: string;
  lastFailureReason?: string;
  /**
   * The compaction threshold was reached but no compaction ran. Persisted so a
   * restart still explains a meter that sits above the trigger, instead of
   * leaving 100% with neither a compaction nor a reason.
   */
  lastDeferredReason?: string;
  /** Host-derived lifecycle; missing lifecycle facts retain conservative protection. */
  protectionState?: { version: 1; pendingMessageIds: string[]; settledMessageIds: string[]; settledFacts?: HistoryWorkFact[] };
  lastCompression?: { version: 1; fingerprint: string; beforeTokens: number; afterTokens: number;
    netReleasedTokens: number; durationMs: number; protectedCount: number; compressibleCount: number; costKnown: boolean };
  /** Cumulative session compaction totals. Missing on older sessions. */
  stats?: ContextCompressionStats;
}

/** Host facts for projection only. They never authorize or replay an action. */
export interface HistoryWorkFact {
  messageId: string; status: string; artifactId?: string; target?: string;
  baseHash?: string; resultHash?: string; specHash?: string; approval?: string;
}

export interface ContextProjectionMetadata {
  usedSummary: boolean;
  summaryCount: number;
  protectedMessageCount: number;
  recentMessageCount: number;
  fallbackReason?: string;
}

export interface ProjectInstructionContext {
  id: string;
  uri: string;
  workspaceFolder: string;
  scopeUri?: string;
  order?: number;
  content: string;
  characterCount: number;
  tokenEstimate: number;
  contentHash: string;
  truncated: boolean;
}

export type RunContextSourceKind = 'project-instructions' | 'skill';

export interface RunContextSourceSummary {
  id: string;
  kind: RunContextSourceKind;
  label: string;
  uri?: string;
  source?: string;
  scopeUri?: string;
  order?: number;
  activation?: SkillActivationSource;
  reason?: string;
  characterCount: number;
  tokenEstimate: number;
  contentHash: string;
  truncated: boolean;
  scriptsPresent?: boolean;
}

export interface RunContextDiscardedSource {
  id: string;
  kind: RunContextSourceKind;
  uri?: string;
  reason: 'duplicate_uri' | 'duplicate_content' | 'duplicate_skill' | 'budget_exhausted' | 'workspace_untrusted' | 'disabled' | 'implicit_not_allowed' | 'not_matched' | 'implicit_limit' | 'load_failed' | 'ambiguous_name';
  keptId?: string;
}

export interface RunContextProjectionMetadata {
  precedence: string[];
  beforeDeduplicationCount: number;
  afterDeduplicationCount: number;
  totalCharacterCount: number;
  totalTokenEstimate: number;
  truncated: boolean;
  sources: RunContextSourceSummary[];
  discarded: RunContextDiscardedSource[];
  possibleConflicts: Array<{ leftId: string; rightId: string; reason: string }>;
}

export interface CurrentRunContext {
  projectInstructions: ProjectInstructionContext[];
  skills: ActivatedSkill[];
  metadata: RunContextProjectionMetadata;
}

export type ApprovalMode = 'readonly' | 'ask' | 'approve-all';

/**
 * 会话外部读取目录根（`ChatSession.externalReadRoots`）的条数上限。
 *
 * 持久化校验（`sessions/chatSessionStore`）与序列化截断（Provider）共用这一个值：
 * 写侧无上限、读侧截断会让超限会话的别名在重启后整体失效（指针变死链）。
 */
export const MAX_STORED_EXTERNAL_READ_ROOTS = 64;

/**
 * 会话外部读取精确文件（`ChatSession.externalReadFiles`）的条数上限。
 *
 * 与目录根分开存储：文件授权只等于该精确文件，不能派生子树。数量上限同时
 * 用于序列化截断与读取校验，避免写侧无上限、读侧丢弃整张表。
 */
export const MAX_STORED_EXTERNAL_READ_FILES = 256;

export interface ChatSession {
  /** Host-only automatic naming state; never part of Provider history. */
  autoTitle?: import('../sessions/sessionTitle').SessionTitleMetadata;
  /** Durable edit/resend intent; actions stay blocked until it is reconciled. */
  pendingHistoryTruncation?: import('../sessions/historyTruncation').PendingHistoryTruncation;
  userTaskBudgets?: Record<string, import('../sessions/userTaskBudget').UserTaskBudget>;
  executionTime?: import('../sessions/executionTimeStats').SessionExecutionTime;
  /** Approval mode of this conversation. Session-owned since `commandSettingsVersion: 1`. */
  approvalMode?: ApprovalMode;
  /**
   * Version of the session-owned command-menu values.
   *
   * `1` means this body was written by the session-scoped design: `approvalMode`,
   * `agentSettings` and `modelSelection` are this conversation's own decisions.
   * Absent means a body from the old project-wide design, whose `approvalMode`
   * was only a mirror of the project choice; loading adopts the legacy value once.
   */
  commandSettingsVersion?: number;
  /** Thinking / effort and the auto-compact threshold of this conversation. */
  agentSettings?: AgentSettings;
  /**
   * Main model of this conversation; absent follows the system default model.
   * A fallback is never persisted: an unavailable model is resolved at use time.
   */
  modelSelection?: ModelSelection;
  /**
   * 本轮 input 产生的外部目录根别名表（持久化）。它只派生子树只读，永不参与写
   * 路径、DraftEdit 目标或 DraftRun cwd（R3）。别名只是展示与解析标签，不构成
   * 授权：恢复时仍要逐项复查 scheme 与禁止根（R2）。
   */
  externalReadRoots?: Array<{ alias: string; uri: string }>;
  /**
   * 本轮 input 产生的外部精确文件别名表（持久化）。只等于该文件本身，不派生
   * 目录子树、不参与写入；恢复时仍需复查 scheme、归属会话与普通文件类型。
   */
  externalReadFiles?: Array<{ alias: string; uri: string }>;
  id: string;
  title: string;
  messages: ChatMessage[];
  activeSkillIds?: string[];
  /** Explicit session task scope; never follows editor focus. */
  projectScopeUri?: string;
  /**
   * 会话内冻结的 implicit skill 激活结果（仅存 id 引用，不复制内容）。
   * 首个真实用户请求确定后写入；后续轮次不再随 prompt 波动重新匹配，
   * 保证 Skills 上下文块字节稳定（system 段前缀缓存可命中）。
   * 显式使用/移除 Skill、Skill 列表刷新时失效并重新计算。
   */
  frozenImplicitSkillIds?: string[];
  requestProtocol?: SessionRequestProtocol;
  historyArchive?: HistoryArchiveEntry[];
  contextCompression?: ContextCompressionState;
  /**
   * 持久化的稳定上下文块（AGENTS.md / Skills / Context Files 的
   * 格式化结果）。字节不变时跨轮复用，保证 system 段前缀稳定；变化时整体重写
   * （一次可接受的缓存代价）。
   */
  contextInstructions?: string;
  contextUsage?: ContextUsageEstimate;
  usageStats?: SessionUsageStats;
  usageLedger?: ProviderUsageLedger;
  usageLedgerRef?: {
    version: 2;
    sessionId: string;
    incomplete: boolean;
    damagedBucketCount?: number;
  };
  lastTurnUsage?: TurnUsageStats;
  subagentUsageStats?: SubagentSessionUsageStats;
  balance?: ModelSourceBalanceState;
  promptCacheDiagnostics?: PromptCacheDiagnostics;
  lastTraceLogUri?: string;
  repairLoop?: RepairLoopState;
  /**
   * 用户把这一行退出“进行时”的持久标记（会话头部，不是消息历史）。
   *
   * 当会话最新的运行证据仍是同一 `messageId`（且已知时间戳一致）时，读取端把它
   * 视为“没有运行结论”，于是重启后这一行仍是空闲；新运行或新 checkpoint 改变身份
   * 后自然恢复显示。checkpoint/archive 是 Provider 可见的恢复状态，append-only 历史
   * 不得为了显示而改写。
   */
  runStatusDismissal?: {
    version: 1;
    /** 最新运行证据所在的那条 assistant 消息。 */
    messageId: string;
    /** 存档投影没有 `updatedAt`，因此允许缺省（见 isSessionRunDismissed 的取舍）。 */
    proofAt?: string;
    dismissedAt: string;
  };
  createdAt: string;
  updatedAt: string;
  workspaceKey: string;
  workspaceName: string;
  workspaceFolders: string[];
  isFavorite: boolean;
  customTitle?: string;
}

export interface HistoryArchiveEntry {
  id: string;
  messageId: string;
  toolCallId?: string;
  toolName?: string;
  role: ChatRole | 'tool';
  content: string;
  contentHash: string;
  createdAt: string;
}

export interface SessionRequestProtocol {
  /** v1 replays ordinary final-answer reasoning; v2+ keeps it local-only. */
  version: number;
  serializationStrategy: 'provider-projection-v2';
  toolSchemaVersion: number;
  toolNames: string[];
  modelId?: string;
  sourceId?: string;
  providerId?: string;
  baseUrl?: string;
  createdAt: string;
  lastProviderRequestAt?: string;
  lastDynamicContextHash?: string;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /**
   * When this conversation last reached a resting point: its last accepted send
   * or its last fully finished run. Derived by `deriveSessionLastCompletedAt()`,
   * never the streaming, title or usage churn that moves `updatedAt`. Absence
   * means the optional history order has no evidence for the row yet.
   */
  lastCompletedAt?: string;
  /**
   * The durable conclusion of this conversation's last run, stored with the row in
   * the workspace index so a conversation whose body is not in memory still shows
   * its real status. Derived by `deriveSessionRunSummaryStatus()`, which follows
   * the same priority as the live projection's durable branches.
   *
   * Only a *durable* conclusion belongs here: `running` is a live observation and
   * never enters the summary, so a row saved mid-run stores the conclusion a
   * reload would reach. `lastCompletedAt` answers "when did this conversation last
   * rest", while this answers "how did its last run end"; neither is derived from
   * the other, and neither moves the order on its own.
   *
   * The header marker `runStatusDismissal` outranks it: once the user leaves a run,
   * the derived value is omitted, so restarting keeps the row hollow until a new
   * message or checkpoint changes the proof.
   */
  runStatus?: {
    version: 1;
    kind: 'waiting' | 'failed' | 'stopped' | 'completed';
    /** Untrusted short reason (blocker, error) for the row's tooltip. */
    detail?: string;
    /** Newest timestamp the durable proof carried; the archive form has none. */
    updatedAt?: string;
  };
  /**
   * "本次时间" of this conversation's current user task, in milliseconds, from
   * `executionTimeView().currentMs` — the same number the usage panel shows.
   *
   * It travels with the row so a conversation whose body is not resident can
   * still report how long its run took instead of falling back to a date. Display
   * accounting only: never a budget, approval or ordering authority.
   */
  executionMs?: number;
  messageCount: number;
  workspaceKey: string;
  workspaceName: string;
  isFavorite: boolean;
  customTitle?: string;
  /**
   * Approval-mode mirror of the session row.
   *
   * The project-wide approve-all pass reads it to skip `ask` conversations whose
   * body is not resident. It is derived from the session (`toSessionSummary`) and
   * is never a second authority: a resident session's own field decides.
   */
  approvalMode?: ApprovalMode;
}

export interface WorkspaceSummary {
  workspaceKey: string;
  workspaceName: string;
  workspaceFolders: string[];
  sessionCount: number;
  updatedAt: string;
}

export type DraftEditAction = 'create' | 'modify' | 'delete' | 'move';

export interface FileContentIdentity {
  sha256: string;
  sizeBytes: number;
}

export interface TextFileEncoding {
  name: 'utf-8';
  bom: 'none' | 'utf8';
  eol: 'none' | 'lf' | 'crlf' | 'mixed';
  finalEol: boolean;
}

export interface TextPatchHunkV1 {
  /** Inclusive byte offset in the exact base file. */
  startByte: number;
  /** Exclusive byte offset in the exact base file. */
  endByte: number;
  /** Informational, one-based location captured when the patch was prepared. */
  startLine: number;
  oldText: string;
  newText: string;
  oldSha256: string;
  newSha256: string;
  oldSizeBytes: number;
  newSizeBytes: number;
}

export interface TextPatchV1 {
  version: 'text_patch_v1';
  targetUri: string;
  base: FileContentIdentity;
  result: FileContentIdentity;
  encoding: TextFileEncoding;
  hunks: TextPatchHunkV1[];
  canonicalHash: string;
}

interface DraftEditBase {
  id: string;
  uri: string;
  label: string;
  action: DraftEditAction;
  reason: string;
}

export interface FullTextDraftEditV1 extends DraftEditBase {
  kind: 'full_text_v1';
  action: 'create' | 'modify';
  content?: string;
  contentBlobHash?: string;
  base?: FileContentIdentity;
  result: FileContentIdentity;
  encoding: TextFileEncoding;
}

export interface TextPatchDraftEditV1 extends DraftEditBase {
  kind: 'text_patch_v1';
  action: 'modify';
  patch: TextPatchV1;
}

export interface DeleteDraftEditV1 extends DraftEditBase {
  kind: 'delete_v1';
  action: 'delete';
  base: FileContentIdentity;
  encoding: TextFileEncoding;
}

export interface MoveDraftEditV1 extends DraftEditBase {
  kind: 'move_v1';
  action: 'move';
  sourceUri: string;
  targetUri: string;
  base: FileContentIdentity;
}

export type DraftEdit = FullTextDraftEditV1 | TextPatchDraftEditV1
  | DeleteDraftEditV1 | MoveDraftEditV1;

export type TaskPlanStatus = 'running' | 'blocked' | 'completed' | 'failed' | 'stopped';

export type TaskPlanStepStatus = 'pending' | 'in_progress' | 'completed' | 'blocked' | 'failed' | 'skipped';

export interface TaskPlanStep {
  id: string;
  title: string;
  status: TaskPlanStepStatus;
  detail?: string;
  updatedAt: string;
}

export interface TaskPlan {
  id: string;
  runId: string;
  sessionId?: string;
  goal: string;
  status: TaskPlanStatus;
  steps: TaskPlanStep[];
  currentStepId?: string;
  blockers: string[];
  completionSummary?: string;
  createdAt: string;
  updatedAt: string;
  /** V11 bounded host observations and model decisions; never hidden reasoning. */
  delegation?: import('../agent/delegation').DelegationStateV1;
}

export type ChangeSetStatus =
  | 'pending'
  | 'partially_applied'
  | 'applied'
  | 'partially_failed'
  | 'uncertain'
  | 'reverted'
  | 'superseded'
  | 'discarded';

export type ChangeSetFileStatus =
  | 'pending'
  | 'prepared'
  | 'applying'
  | 'applied'
  | 'superseded'
  | 'discarded'
  | 'apply_failed'
  | 'uncertain'
  | 'interrupted'
  | 'reverted'
  | 'revert_failed';

export type ChangeSetFile = DraftEdit & {
  status: ChangeSetFileStatus;
  error?: string;
  checkpointId?: string;
};

export interface ChangeSetApplyFailure {
  editId: string;
  label: string;
  error: string;
  /**
   * Set when the file moved under the draft, so the caller can offer one
   * bounded regeneration instead of asking the user to redo the work.
   */
  conflict?: {
    code: import('../edits/safeFileEditor').WriteConflictCode;
    uri: string;
    expectedSha256?: string;
    actualSha256?: string;
  };
}

export interface ChangeSetApplyResult {
  changeSetId: string;
  attempted: number;
  appliedEditIds: string[];
  failed: ChangeSetApplyFailure[];
  completedAt: string;
}

export interface ChangeSetRevertResult {
  changeSetId: string;
  attempted: number;
  revertedEditIds: string[];
  failed: ChangeSetApplyFailure[];
  completedAt: string;
}

export interface ChangeCheckpoint {
  version: 2;
  /** Exact external target explicitly authorized when this checkpoint was applied. */
  authorizedExternalUri?: string;
  id: string;
  changeSetId: string;
  editId: string;
  uri: string;
  targetUri?: string;
  label: string;
  action: DraftEditAction;
  draftKind: 'full_text_v1' | 'text_patch_v1' | 'delete_v1' | 'move_v1';
  state: 'prepared' | 'applying' | 'applied' | 'uncertain' | 'interrupted' | 'reverted';
  /** Direction of the last journaled mutation. */
  operation: 'apply' | 'revert';
  originalExists: boolean;
  /** Inline rollback content when no artifact store is configured; patches use inversePatch. */
  originalText?: string;
  originalTextHash?: string;
  hashMode: 'utf8_bytes';
  originalSizeBytes?: number;
  originalBlobHash?: string;
  appliedExists: boolean;
  appliedTextHash?: string;
  appliedSizeBytes?: number;
  inversePatch?: TextPatchV1;
  createdAt: string;
  preparedAt?: string;
  applyingAt?: string;
  appliedAt?: string;
  revertedAt?: string;
}

export interface ChangeSet {
  /** Detached by edit/resend; blobs, journals and execution results remain audit evidence. */
  historyInvalidationId?: string;
  /** Legacy source cannot be verified against full host history; audit only. */
  historyOriginUnverified?: boolean;
  id: string;
  runId: string;
  sessionId: string;
  messageId: string;
  traceLogUri?: string;
  fileCount: number;
  operationSummary: string;
  files: ChangeSetFile[];
  status: ChangeSetStatus;
  lastApplyResult?: ChangeSetApplyResult;
  createdAt: string;
  updatedAt: string;
}

export type RunDetailsStatus = 'running' | 'succeeded' | 'waiting' | 'blocked' | 'failed' | 'stopped';

export interface RunDetailsTaskPlanSummary {
  status: TaskPlanStatus;
  goal: string;
  updateCount: number;
  completedSteps: number;
  totalSteps: number;
  blockers: string[];
}

export interface RunDetailsModelRequestSummary {
  requestCount: number;
  providerAttemptCount?: number;
  usageResponseCount?: number;
  messageCount: number;
  exposedToolCount: number;
  maxOutputTokens?: number;
  thinkingEnabled: boolean;
}

export interface RunDetailsToolCallSummary {
  id: string;
  name: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  status: 'running' | 'succeeded' | 'failed' | 'denied';
  argumentsSummary?: string;
  resultSummary?: string;
  riskLevel?: ToolRiskLevel;
  scope?: AuthorizedToolScope;
  truncated?: boolean;
}

export interface RunDetailsAuthorizationRecord {
  toolName: string;
  allowed: boolean;
  riskLevel: ToolRiskLevel;
  scope: AuthorizedToolScope;
  source: ToolAuthorizationDecision['source'];
  reason?: string;
}

export interface RunDetailsChangeSetSummary {
  id: string;
  fileCount: number;
  status: ChangeSetStatus;
  operationSummary?: string;
  labels: string[];
  files?: RunDetailsChangeSetFileSummary[];
  appliedCount: number;
  failedCount: number;
}

export interface RunDetailsChangeSetFileSummary {
  id: string;
  label: string;
  action: DraftEditAction;
  status: ChangeSetFileStatus;
  error?: string;
}

export interface RunDetailsValidationSummary {
  script?: SafeNpmScript;
  ok?: boolean;
  exitCode?: number;
  durationMs?: number;
  errors?: number;
  warnings?: number;
  error?: string;
}

export type RunDetailsContextSourceSummary = RunContextSourceSummary;

export interface RunDetailsSummary {
  runId: string;
  sessionId?: string;
  assistantMessageId?: string;
  backgroundRunId?: string;
  modelId: string;
  sourceId?: string;
  provider?: string;
  protocol?: string;
  status: RunDetailsStatus;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  taskPlan?: RunDetailsTaskPlanSummary;
  delegation?: import('../agent/logging/subagentDetails').RunDetailsDelegationSummary;
  modelRequests: RunDetailsModelRequestSummary;
  toolCallCount: number;
  toolCalls: RunDetailsToolCallSummary[];
  authorizations: RunDetailsAuthorizationRecord[];
  changeSets: RunDetailsChangeSetSummary[];
  validations: RunDetailsValidationSummary[];
  contextSources: RunDetailsContextSourceSummary[];
  contextDiscarded: RunContextDiscardedSource[];
  contextDeduplication?: {
    before: number;
    after: number;
    discarded: number;
    truncated: boolean;
  };
  cache?: RunDetailsCacheSummary;
  historySummaries?: RunDetailsHistorySummaryProvenance[];
  contextEpochs?: Array<{
    index: number;
    reason: string;
    estimatedPromptTokens: number;
    afterEstimatedPromptTokens?: number;
    actualPromptTokens?: number;
    declaredWindowTokens: number;
    learnedEffectiveWindowTokens: number;
    reusablePrefixTokensEstimate?: number;
    estimatedCacheResetTokens?: number;
    necessity?: 'necessary' | 'controlled_policy';
    summaryKind: 'model' | 'host_fallback';
  }>;
  outputBudgets?: Array<import('../agent/requestBudget').RequestBudgetSnapshot>;
  outputTruncation?: { finishReason: string; requestId: string; toolsExecuted: 0 };
  capacityAdjustments?: Array<{
    reason: 'stale_capacity_calibration';
    beforeWindowTokens: number;
    afterWindowTokens: number;
    evidence: string;
  }>;
  budgetStopReason?: string;
  /** Present only for a user-configured tool-budget boundary that can receive
   * another segment through the existing Continue action. */
  budgetPause?: {
    kind: 'explicit_tool_budget';
    resumable: true;
    segment: number;
  };
  failureReason?: string;
  traceLogUri?: string;
  truncated: boolean;
}

export interface RunDetailsCacheSummary {
  cacheHitTokens?: number;
  cacheMissTokens?: number;
  hitRate?: number;
  providerDataStatus: UsageCacheDataStatus;
  cacheLaneChanged: boolean;
  cacheMissPossibleReasons: string[];
  expectedRawHitRateCeiling?: number;
  reuseEfficiency?: number;
  healthyReusableRequestCount?: number;
  anomalousReusableRequestCount?: number;
  controlledBoundaryRequestCount?: number;
  providerCacheEvictionPossibleCount?: number;
}

export interface RunDetailsHistorySummaryProvenance {
  modelId?: string;
  sourceId?: string;
  provider?: string;
  createdAt: string;
}

export type ToolRiskLevel = 'low' | 'medium' | 'high';

export type AuthorizedToolScope =
  | 'workspace_read'
  | 'web_read'
  | 'diagnostics_read'
  | 'semantic_read'
  | 'validation_compile_lint'
  | 'validation_test'
  | 'draft_edit_prepare'
  | 'draft_run_prepare'
  | 'draft_run_execute'
  | 'workspace_write'
  | 'git_read'
  | 'git_patch_create'
  | 'subagent_delegate'
  | 'git_commit'
  | 'git_push';

export interface ToolAuthorizationDecision {
  failureCode?: string;
  allowed: boolean;
  toolName: string;
  riskLevel: ToolRiskLevel;
  scope: AuthorizedToolScope;
  /**
   * `low_risk` is the in-loop read-only class. `host_signed` / `user_confirmed`
   * are issued only by the host for the fixed validation scripts, after the
   * workspace snapshot is frozen; `user_denied` never executes anything.
   */
  source: 'low_risk' | 'user_denied' | 'host_signed' | 'user_confirmed';
  requiresExplicitConfirmation: boolean;
  reason?: string;
  executionSnapshot?: string;
  /** Opaque one-shot token for host-issued validation authority. Never persisted. */
  decisionId?: string;
  /** Structured denial reason for host-issued validation authority. */
  denialReason?: 'host_authorization_unavailable' | 'no_response' | 'user_denied'
    | 'untrusted_workspace' | 'snapshot_changed' | 'scope_mismatch';
}

/**
 * A host-issued, fingerprint-bound authorization request for one fixed
 * validation script. The runner sends it after the on-disk snapshot is frozen,
 * so the host can decide without re-reading the workspace.
 */
export interface ValidationAuthorizationRequest {
  sessionId: string;
  rootTaskId: string;
  segmentId: string;
  script: SafeNpmScript;
  workspaceFolder?: string;
  fingerprint: string;
  approvalMode: ApprovalMode;
}

export interface ValidationAuthorizationResult {
  decision: ToolAuthorizationDecision;
  /** Machine-readable reason for a denial; never a model-authored string. */
  denialReason?: 'host_authorization_unavailable' | 'no_response' | 'user_denied'
    | 'untrusted_workspace' | 'snapshot_changed' | 'scope_mismatch';
}

export type SafeNpmScript = 'compile' | 'lint' | 'test';

export interface WorkspaceDiagnosticItem {
  uri: string;
  path: string;
  severity: 'error' | 'warning' | 'information' | 'hint';
  message: string;
  source?: string;
  code?: string;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
}

export interface WorkspaceDiagnosticSummary {
  ok: boolean;
  total: number;
  errors: number;
  warnings: number;
  information: number;
  hints: number;
  truncated: boolean;
  items: WorkspaceDiagnosticItem[];
}

export interface ValidationToolResult {
  ok: boolean;
  errorType?: string;
  /** Structured denial reason for authorization/precondition failures. */
  failureCode?: string;
  kind: 'npm_script';
  script: SafeNpmScript;
  workspaceFolder?: string;
  taskName?: string;
  authorized: boolean;
  exitCode?: number;
  durationMs: number;
  timedOut: boolean;
  authorization?: ToolAuthorizationDecision;
  diagnostics?: WorkspaceDiagnosticSummary;
  output?: string;
  error?: string;
}

export type RepairLoopStatus =
  | 'idle'
  | 'validation_failed'
  | 'reading_problems'
  | 'generating_repair'
  | 'waiting_for_apply'
  | 'ready_for_validation'
  | 'running_validation'
  | 'completed'
  | 'blocked';

export interface RepairLoopState {
  status: RepairLoopStatus;
  iteration: number;
  maxIterations: number;
  lastValidationScript?: SafeNpmScript;
  lastFailureSummary?: string;
  pendingDraftEditIds: string[];
  stopReason?: 'waiting_for_apply' | 'repair_iteration_limit' | 'validation_passed' | 'authorization_denied' | 'repair_discarded';
}

export interface ReferenceResource {
  uri: string;
  path: string;
  label: string;
  description: string;
  workspaceFolder: string;
  kind: 'file' | 'directory';
}

export interface AgentRequest {
  /** Host-resolved, scoped to this real user submission and its checkpoint. */
  turnIntent?: 'generate_prompt';
  /** Host-observed slash command; no authorization or child history is implied. */
  explicitSubagentSelection?: { kind: 'single' | 'parallel'; profile: 'research' | 'review' | 'proposal' };
  approvalMode?: ApprovalMode;
  /** Root of approval and command-correction accounting. */
  approvalRootTaskId?: string;
  /** Host-selected targets with concrete diagnostics in the approval continuation. */
  commandRecoveryContinuation?: { targetIds: string[] };
  checkpoint?: import('../agent/runCheckpoint').RunCheckpoint;
  taskClock?: import('../agent/executionPolicy').ExecutionClock;
  /** Runtime-only shared cost ledger; excluded from persisted request bytes. */
  taskCostBudget?: import('../agent/executionPolicy').ExecutionCostBudget;
  /** Runtime-only logical/tree budget ledger; excluded from persisted request bytes. */
  taskRunBudget?: import('../agent/executionPolicy').LogicalRunBudget;
  /** Original root allowance prepared at durable input acceptance. Runtime
   * only; never a serialized checkpoint or Provider request field. */
  preparedTaskBudget?: import('../agent/taskBudget').PreparedAgentTaskBudget;
  prompt: string;
  model: KeepseekModel;
  settings: AgentSettings;
  contextFiles: ContextFile[];
  currentRunContext?: CurrentRunContext;
  /** Host-only controlled inheritance; never projected into Provider messages. */
  subagentHostContext?: import('../agent/subagents/contextCapsule').SubagentHostContextV1;
  /** 持久化的稳定上下文块；跨轮字节不变时由调用方原样复用 */
  contextInstructions?: string;
  /**
   * 会话冻结的 slim 工具集（工具名列表）：首轮请求确定后跨轮复用，
   * 避免工具 schema 随每轮 prompt 变化导致 tools 段前缀失效。
   * 未提供时按 prompt 现算。
   */
  slimToolNames?: string[];
  requestProtocolVersion?: number;
  historyArchive?: HistoryArchiveEntry[];
  history: ChatMessage[];
  contextCompression?: ContextCompressionState;
  historyRewriteReason?: string;
  /** 用户显式引用（input 组件/右键/拖拽）已授权的外部文件/目录 URI（uri.toString()）。只读工具对这些路径放行，不弹确认。 */
  authorizedExternalReferenceUris?: string[];
  /** 用户显式放入 input 的外部目录根（uri.toString()），只派生其子树只读；写路径与 DraftRun cwd 永不读取。 */
  authorizedExternalReadRoots?: string[];
  language: KeepseekLanguage;
  sessionId?: string;
  assistantMessageId?: string;
  repairLoop?: RepairLoopState;
  executionLimits?: AgentExecutionLimits;
  backgroundRunId?: string;
  /** Credentials frozen once at run start so summaries and the main request cannot diverge. */
  sourceConfig?: ModelSourceConfigSnapshot;
  /** Undefined preserves the byte-stable main-agent system prompt. */
  persona?: {
    kind: 'subagent';
    systemPrompt: string;
  };
  /** Runtime-only child lineage. It is stored by the subagent store, not in the
   * parent chat transcript or provider-visible parent context. */
  subagentContext?: {
    id: string;
    /** Immediate predecessor conversation when this child continues a stored child session. */
    previousConversationId?: string;
    treeId: string;
    parentSessionId: string;
    parentRunId: string;
    rootRunId: string;
    depth: number;
    profile: string;
    lane: 'research-read' | 'review-read' | 'proposal' | 'nested-read';
    /** Content-free identity of the byte-stable sibling prefix. */
    cacheFamilyKey?: string;
  };
  signal?: AbortSignal;
}

export interface AgentExecutionLimits {
  /** Controls schema exposure independently from numeric budgets. */
  toolsEnabled?: boolean;
  maxValidationRuns?: number;
  maxToolIterations?: number;
  maxToolCalls?: number;
  maxRunMs?: number;
  maxCost?: number;
  timeLimitSource?: string;
  maxRepairIterations?: number;
  maxModelRequests?: number;
  maxContinuations?: number;
  maxContextEpochRollovers?: number;
  maxUpstreamTokens?: number;
  maxTreeUpstreamTokens?: number;
}

export interface ActivatedSkill {
  id: string;
  name: string;
  source: SkillSource;
  rootUri: string;
  skillUri: string;
  content: string;
  loadedResourceUris?: string[];
  activation?: SkillActivationInfo;
  description?: string;
  hasScripts?: boolean;
  /** Task-scoped plugin package pin. Never grants general workspace access. */
  pluginSnapshot?: import('../skills/codexPluginResources').CodexPluginSnapshot;
  pluginPolicyCwd?: string;
  /** Full instructions for these skills are omitted from the parent context and
   * loaded only in an isolated child run. */
  runAs?: 'subagent';
  subagentProfile?: {
    id: string;
    tools?: string[];
    maxSteps?: number;
    timeoutMs?: number;
    canDelegate?: boolean;
    resultMaxChars?: number;
  };
}

export interface AgentResponse {
  runId: string;
  message: string;
  reasoningContent?: string;
  /** Frozen prompt of a generate_prompt turn. It stays out of `message` so this
   * turn's own answer and the copyable prompt bytes cannot be conflated. */
  handoffPrompt?: HandoffPromptBlock;
  draftEdits: DraftEdit[];
  draftRuns?: DraftRunProposal[];
  taskPlan: TaskPlan;
  repairLoop: RepairLoopState;
  changeSet?: ChangeSet;
  usage?: TurnUsageStats;
  promptCacheDiagnostics?: PromptCacheDiagnostics;
  /** 本 run 内工具轮的原样字节快照，调用方持久化到 assistant 消息后跨轮还原 */
  toolRounds?: AgentToolRound[];
  providerReplay?: ProviderReplayState;
  traceLog?: AgentTraceLogInfo;
  runDetails: RunDetailsSummary;
}

export type AgentActivityBase = 'idle' | 'thinking' | 'executing' | 'waiting' | 'complete' | 'error' | 'stopped';

export type AgentActivityPhase =
  | 'idle'
  | 'preparing'
  | 'expanding_references'
  | 'requesting_model'
  | 'saving_state'
  | 'reconnecting'
  | 'reasoning'
  | 'planning_tool'
  | 'executing_tool'
  | 'reading_file'
  | 'reading_file_range'
  | 'searching_workspace'
  | 'listing_files'
  | 'listing_directory'
  | 'creating_draft_edit'
  | 'creating_draft_run'
  | 'running_draft_run'
  | 'reading_diagnostics'
  | 'reading_semantic_context'
  | 'reading_git_state'
  | 'opening_browser_page'
  | 'reading_browser_page'
  | 'awaiting_browser_handoff'
  | 'awaiting_authorization'
  | 'generating_repair'
  | 'waiting_for_apply'
  | 'running_validation'
  | 'generating'
  | 'delegating'
  | 'waiting_for_subagent'
  | 'finalizing'
  | 'saving_result'
  | 'failed';

export interface AgentActivityInput {
  base: AgentActivityBase;
  phase: AgentActivityPhase;
  toolName?: string;
  detail?: string;
  /** Reconnects within one model round, independent of the task run attempt. */
  reconnectAttempt?: number;
  maxReconnectAttempts?: number;
  retryDelayMs?: number;
}

export interface AgentActivityState extends AgentActivityInput {
  updatedAt: string;
  sequence: number;
}

export type AgentProgressEvent =
  | { type: 'content'; delta: string }
  | { type: 'reasoning'; delta: string };

export interface AgentTraceLogInfo {
  runId: string;
  uri: string;
}

/** Runtime-only root allowance shared with bounded auxiliary work. Never
 * serialized into Provider requests, checkpoints or child task capsules. */
export interface AgentTaskBudgetAuthority {
  run: import('../agent/executionPolicy').LogicalRunBudget;
  cost: import('../agent/executionPolicy').ExecutionCostBudget;
  snapshot: () => import('../sessions/userTaskBudget').UserTaskBudget;
  persist: () => Promise<void>;
}

export interface AgentRunCallbacks {
  /** Runtime-only check of the physical first request when accepting a plan handoff. */
  beforeFirstDispatch?: (payload: import('../agent/providers/types').ProviderClientRequest['body']) => Promise<void>;
  /** Published after the initial root allowance is durable, including /draft. */
  onTaskBudgetReady?: (budget: AgentTaskBudgetAuthority) => Promise<void> | void;
  /** The first main request owns its slot before auxiliary work may dispatch. */
  onFirstModelRequestAdmitted?: () => Promise<void> | void;
  /** Releases auxiliary preparation when the main segment made no request. */
  onTaskBudgetSettled?: () => Promise<void> | void;
  beforeModelRequest?: () => Promise<void>;
  beforeRetry?: () => Promise<void>;
  onCheckpoint?: (checkpoint: import('../agent/runCheckpoint').RunCheckpoint) => Promise<void>;
  onActivity?: (kind: 'network' | 'event' | 'content' | 'request' | 'retry') => void;
  onDelta?: (event: AgentProgressEvent) => void;
  /** Discard only the current uncommitted model attempt's displayed deltas. */
  onAttemptReset?: () => void;
  /** Mark the boundary after previously completed model output. */
  onModelRoundStart?: () => void;
  onStatus?: (status: AgentActivityInput) => void;
  onToolRejected?: (event: { toolName: string; errorType: 'subagent_tool_not_exposed' | 'prompt_generation_read_only' | 'readonly_edit_forbidden' }) => void;
  onUsageEstimate?: (usage: ContextUsageEstimate) => void;
  onUsage?: (event: UsageEvent) => void;
  onUsageLedgerRecord?: (record: ProviderUsageLedgerRecord) => Promise<void> | void;
  getPreviousCacheObservation?: (input: {
    sessionId: string;
    source: UsageSource;
    taskId?: string;
  }) => Promise<ProviderCacheObservation | undefined>;
  getCacheObservationCandidates?: (input: {
    sessionId: string;
    source: UsageSource;
    conversationId?: string;
    cacheFamilyKey?: string;
  }) => Promise<{
    conversationPrevious?: ProviderCacheObservation;
    familyCandidates: ProviderCacheObservation[];
  }>;
  onSubagentRunSummary?: (summary: SubagentRunUsageSummary) => void;
  onSubagentHandoffEstimate?: (estimate: SubagentHandoffEstimate) => void;
  onPromptCacheDiagnostics?: (diagnostics: PromptCacheDiagnostics) => void;
  onTraceLog?: (traceLog: AgentTraceLogInfo) => void;
  onTaskPlan?: (taskPlan: TaskPlan) => void;
  onRunDetails?: (runDetails: RunDetailsSummary) => void;
  /**
   * Host-issued authorization for one fixed validation script. Omitted callbacks
   * fail closed: the runner never executes validation on its own authority.
   */
  onValidationAuthorizationRequest?: (
    request: ValidationAuthorizationRequest
  ) => Promise<ValidationAuthorizationResult>;
}

export type BackgroundRunStatus =
  | 'running'
  | 'waiting_for_apply'
  | 'waiting_for_authorization'
  | 'completed'
  | 'failed'
  | 'stopped';

export interface BackgroundRunGoal {
  kind: 'repair_until_validation_passes';
  script: SafeNpmScript;
  description: string;
}

export interface BackgroundRunLimits {
  maxRounds: number;
  /** Cumulative hard limit across every AgentRunner invocation in the background task. */
  maxToolCalls: number;
}

export interface BackgroundRunProgress {
  usedMs?: number;
  round: number;
  toolCalls: number;
  runIds: string[];
  lastRunId?: string;
}

export interface BackgroundRun {
  id: string;
  sessionId: string;
  workspaceKey: string;
  status: BackgroundRunStatus;
  goal: BackgroundRunGoal;
  limits: BackgroundRunLimits;
  progress: BackgroundRunProgress;
  startedAt: string;
  updatedAt: string;
  endedAt?: string;
  waitingReason?: string;
  stopReason?: string;
}
