import type {
  ChatSessionSummary,
  ProviderUsageLedgerRecord,
  UsageSource,
  WorkspaceSummary
} from '../shared/types';
import { calculateCacheHitRate } from './usageStats';
import { projectReferenceCostRecord } from './usageReferenceCosts';
import type { UsageArchiveEntry, UsageArchiveSnapshot } from './usageArchive/usageArchiveStore';

/**
 * Cross-project, cross-session usage aggregation for the Usage Telemetry panel.
 *
 * The append-only request ledger is the only data source. `session.usageStats`
 * and `subagentUsageStats` are never added on top of it: subagent requests are
 * already ledger records with `source: 'subagent'`, and `attempt_without_usage`
 * records carry no billable usage. Nothing here writes storage, touches the
 * ledger write path or runs on a startup/model hot path.
 */

export type UsageTelemetryRange = 'today' | '7d' | '30d' | '1y';

export const USAGE_TELEMETRY_RANGES: readonly UsageTelemetryRange[] = ['today', '7d', '30d', '1y'];
export const DEFAULT_USAGE_TELEMETRY_RANGE: UsageTelemetryRange = '7d';
/** Global throttle: every project and window shares one scan per window. */
export const USAGE_TELEMETRY_MIN_AGGREGATION_INTERVAL_MS = 60_000;
export const USAGE_TELEMETRY_SNAPSHOT_VERSION = 4;
/** Snapshot document version; the snapshot store shares this value. */
export const USAGE_TELEMETRY_STORE_VERSION = USAGE_TELEMETRY_SNAPSHOT_VERSION;

const HOURS_PER_DAY = 24;
const HEATMAP_DAYS = 365;
const MODEL_TOP_LIMIT = 5;
const SESSION_TITLE_SOURCE_KEY = 'session_title';

export function normalizeUsageTelemetryRange(value: unknown): UsageTelemetryRange {
  return value === 'today' || value === '7d' || value === '30d' || value === '1y'
    ? value : DEFAULT_USAGE_TELEMETRY_RANGE;
}

export interface UsageTelemetryCostEntry {
  currency: string;
  cost: number;
}

export interface UsageTelemetryTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens: number;
  requestCount: number;
  providerAttemptCount: number;
  attemptsWithoutUsage: number;
  observedAttemptCount: number;
  observedPromptTokens: number;
  observedCompletionTokens: number;
  observedTotalTokens: number;
  observedReasoningTokens: number;
  activeSessionCount: number;
  activeDayCount: number;
  cacheHitRate: number | null;
  cacheReportedRequestCount: number;
  cacheMissingRequestCount: number;
  pricedRequestCount: number;
  estimatedRequestCount: number;
  unpricedRequestCount: number;
  costByCurrency: UsageTelemetryCostEntry[];
}

export interface UsageTelemetryDailyPoint {
  date: string;
  tokens: number;
  requests: number;
  sessions: number;
  cost: number;
}

export interface UsageTelemetryDailySeries {
  /** Currency used by `cost`; empty when the range has no priced request. */
  costCurrency: string;
  points: UsageTelemetryDailyPoint[];
}

export interface UsageTelemetryHourlyPoint {
  /** Local hour of day (0-23) of the bucket start; the window may cross midnight. */
  hour: number;
  /**
   * ISO start of the local-hour-aligned bucket. Bucket i covers
   * `[startAt[i], startAt[i + 1])`; the last bucket ends at `rangeEnd`.
   */
  startAt: string;
  tokens: number;
  requests: number;
}

export interface UsageTelemetryHeatmapCell {
  date: string;
  tokens: number;
  requests: number;
}

export interface UsageTelemetryHeatmap {
  startDate: string;
  endDate: string;
  maxTokens: number;
  cells: UsageTelemetryHeatmapCell[];
}

/** Same grouping semantics as `UsageModelGroupStats`: sourceId + modelId. */
export interface UsageTelemetryModelGroup {
  key: string;
  sourceId: string;
  modelId: string;
  other: boolean;
  /** How many distinct model groups this row merges (1 for a normal row). */
  groupCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  requestCount: number;
  pricedRequestCount: number;
  estimatedRequestCount: number;
  unpricedRequestCount: number;
  cacheHitRate: number | null;
  costByCurrency: UsageTelemetryCostEntry[];
}

export interface UsageTelemetryProjectGroup {
  workspaceKey: string;
  workspaceName: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  requestCount: number;
  sessionCount: number;
  activeSessionCount: number;
  activeDayCount: number;
  cacheHitRate: number | null;
  pricedRequestCount: number;
  estimatedRequestCount: number;
  unpricedRequestCount: number;
  costByCurrency: UsageTelemetryCostEntry[];
  incomplete: boolean;
}

export interface UsageTelemetrySourceGroup {
  /** A `UsageSource` value, or the dedicated `session_title` bucket. */
  key: string;
  source: UsageSource | null;
  purpose: 'session_title' | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  requestCount: number;
  cacheHitRate: number | null;
  pricedRequestCount: number;
  estimatedRequestCount: number;
  unpricedRequestCount: number;
  costByCurrency: UsageTelemetryCostEntry[];
}

export interface GlobalUsageTelemetry {
  range: UsageTelemetryRange;
  rangeStart: string;
  rangeEnd: string;
  generatedAt: string;
  workspaceCount: number;
  sessionCount: number;
  incomplete: boolean;
  incompleteSessionCount: number;
  failedSessionCount: number;
  failedWorkspaceCount: number;
  damagedBucketCount: number;
  /** In-range usage-bearing requests whose session was deleted and anonymized. */
  anonymizedRecordCount: number;
  /** Distinct anonymous sessions contributing in-range usage. */
  anonymizedSessionCount: number;
  empty: boolean;
  totals: UsageTelemetryTotals;
  daily: UsageTelemetryDailySeries;
  hourly: UsageTelemetryHourlyPoint[];
  heatmap: UsageTelemetryHeatmap;
  models: UsageTelemetryModelGroup[];
  projects: UsageTelemetryProjectGroup[];
  sources: UsageTelemetrySourceGroup[];
}

export interface SessionLedgerSnapshot {
  records: ProviderUsageLedgerRecord[];
  incomplete: boolean;
  damagedBucketCount: number;
}

/** Everything the aggregation needs. All members are read-only reads. */
export interface UsageTelemetrySourceReader {
  /** Existing projects only, used to attach display names to archive rows. */
  listWorkspaces(): Promise<WorkspaceSummary[]>;
  /** Authoritative usage source: the global archive, never per-session ledgers. */
  readArchive(): Promise<UsageArchiveSnapshot>;
  /** Optional catalog used only by the one-time archive backfill. */
  listWorkspaceSessions?(workspaceKey: string): Promise<ChatSessionSummary[]>;
  readSessionLedger?(sessionId: string): Promise<SessionLedgerSnapshot>;
}

export interface GlobalUsageTelemetryServiceOptions {
  now?: () => Date;
  /** Bounded per-session ledger read concurrency. */
  concurrency?: number;
  /** Shared snapshot cache and global one-per-minute throttle; memory-only when omitted. */
  persistence?: UsageTelemetrySnapshotPersistence;
}

/** One shared display cache: last aggregated results plus the throttle clock. */
export interface UsageTelemetryPersistedSnapshot {
  version: typeof USAGE_TELEMETRY_SNAPSHOT_VERSION;
  lastAggregatedAt: number;
  generatedAt: string;
  ranges: Partial<Record<UsageTelemetryRange, GlobalUsageTelemetry>>;
}

/** Storage seam so a host or test can replace the shared snapshot document. */
export interface UsageTelemetrySnapshotPersistence {
  load(): Promise<UsageTelemetryPersistedSnapshot | undefined>;
  claim(nowMs: number): Promise<{
    claimed: boolean;
    previous?: UsageTelemetryPersistedSnapshot;
  }>;
  save(snapshot: UsageTelemetryPersistedSnapshot): Promise<void>;
}

export interface UsageTelemetryRefreshOutcome {
  refreshed: boolean;
  ranges?: Partial<Record<UsageTelemetryRange, GlobalUsageTelemetry>>;
}

export interface SessionTelemetrySnapshot {
  sessionId: string;
  workspaceKey: string;
  workspaceName: string;
  records: ProviderUsageLedgerRecord[];
  incomplete: boolean;
  damagedBucketCount: number;
  failed: boolean;
}

export interface WorkspaceTelemetrySnapshot {
  workspaceKey: string;
  workspaceName: string;
  sessionCount: number;
  listingFailed: boolean;
}

interface TelemetrySnapshot {
  workspaces: WorkspaceTelemetrySnapshot[];
  archive: UsageArchiveSnapshot;
  results: Map<UsageTelemetryRange, GlobalUsageTelemetry>;
}

interface Accumulator {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheHitTokens: number;
  cacheMissTokens: number;
  reasoningTokens: number;
  requestCount: number;
  pricedRequestCount: number;
  estimatedRequestCount: number;
  unpricedRequestCount: number;
  cacheReportedRequestCount: number;
  cacheMissingRequestCount: number;
  cacheReportedPromptTokens: number;
  cacheReportedHitTokens: number;
  costByCurrency: Record<string, number>;
}

function createAccumulator(): Accumulator {
  return {
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    cacheHitTokens: 0,
    cacheMissTokens: 0,
    reasoningTokens: 0,
    requestCount: 0,
    pricedRequestCount: 0,
    estimatedRequestCount: 0,
    unpricedRequestCount: 0,
    cacheReportedRequestCount: 0,
    cacheMissingRequestCount: 0,
    cacheReportedPromptTokens: 0,
    cacheReportedHitTokens: 0,
    costByCurrency: {}
  };
}

/** Usage-bearing records only; `attempt_without_usage` adds nothing here. */
function addUsageRecord(accumulator: Accumulator, record: ProviderUsageLedgerRecord): void {
  const usage = record.kind === 'usage_response' ? record.usage : undefined;
  if (!usage) return;
  accumulator.requestCount += 1;
  accumulator.promptTokens += usage.promptTokens;
  accumulator.completionTokens += usage.completionTokens;
  accumulator.totalTokens += usage.totalTokens;
  accumulator.cacheHitTokens += usage.cacheHitTokens;
  accumulator.cacheMissTokens += usage.cacheMissTokens;
  accumulator.reasoningTokens += usage.reasoningTokens ?? 0;
  if (record.providerCacheDataStatus === 'reported') {
    accumulator.cacheReportedRequestCount += 1;
    accumulator.cacheReportedPromptTokens += usage.promptTokens;
    accumulator.cacheReportedHitTokens += Math.min(usage.promptTokens, Math.max(0, usage.cacheHitTokens));
  } else {
    accumulator.cacheMissingRequestCount += 1;
  }
  if (record.pricingStatus === 'priced') accumulator.pricedRequestCount += 1;
  else if (record.pricingStatus === 'estimated_upper_bound') accumulator.estimatedRequestCount += 1;
  else accumulator.unpricedRequestCount += 1;
  if (record.pricingStatus !== 'unavailable' && record.currency) {
    accumulator.costByCurrency[record.currency] = roundCost(
      (accumulator.costByCurrency[record.currency] ?? 0) + record.cost
    );
  }
}

function mergeAccumulators(target: Accumulator, source: Accumulator): void {
  target.promptTokens += source.promptTokens;
  target.completionTokens += source.completionTokens;
  target.totalTokens += source.totalTokens;
  target.cacheHitTokens += source.cacheHitTokens;
  target.cacheMissTokens += source.cacheMissTokens;
  target.reasoningTokens += source.reasoningTokens;
  target.requestCount += source.requestCount;
  target.pricedRequestCount += source.pricedRequestCount;
  target.estimatedRequestCount += source.estimatedRequestCount;
  target.unpricedRequestCount += source.unpricedRequestCount;
  target.cacheReportedRequestCount += source.cacheReportedRequestCount;
  target.cacheMissingRequestCount += source.cacheMissingRequestCount;
  target.cacheReportedPromptTokens += source.cacheReportedPromptTokens;
  target.cacheReportedHitTokens += source.cacheReportedHitTokens;
  for (const [currency, cost] of Object.entries(source.costByCurrency)) {
    target.costByCurrency[currency] = roundCost((target.costByCurrency[currency] ?? 0) + cost);
  }
}

/** `reported` requests only: hit / input prompt tokens, via the shared helper. */
function cacheHitRateOf(accumulator: Accumulator): number | null {
  if (accumulator.cacheReportedPromptTokens <= 0) return null;
  const rate = calculateCacheHitRate({
    cacheHitTokens: accumulator.cacheReportedHitTokens,
    cacheMissTokens: Math.max(0, accumulator.cacheReportedPromptTokens - accumulator.cacheReportedHitTokens),
    cacheDataStatus: 'reported'
  });
  return typeof rate === 'number' && Number.isFinite(rate) ? rate : null;
}

function costEntries(costs: Record<string, number>): UsageTelemetryCostEntry[] {
  return Object.keys(costs)
    .filter((currency) => Boolean(currency.trim()))
    .map((currency) => ({ currency, cost: roundCost(costs[currency] ?? 0) }))
    .filter((entry) => Number.isFinite(entry.cost))
    .sort((left, right) => right.cost - left.cost || left.currency.localeCompare(right.currency));
}

function roundCost(value: number): number {
  return Math.round((Number.isFinite(value) ? value : 0) * 1_000_000) / 1_000_000;
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function startOfLocalHour(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours());
}

export function localDateKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * `today` is a local-hour-aligned 24-hour window: the current local hour
 * stepped back 23 wall-clock hours, so opening at 01:42 covers yesterday
 * 02:00 through now and the hourly chart keeps 24 aligned columns. Wider
 * ranges stay aligned to local calendar days.
 */
export function usageTelemetryRangeStart(range: UsageTelemetryRange, now: Date): Date {
  if (range === 'today') {
    const start = startOfLocalHour(now);
    start.setHours(start.getHours() - (HOURS_PER_DAY - 1));
    return start;
  }
  const days = range === '7d' ? 7 : range === '30d' ? 30 : HEATMAP_DAYS;
  const start = startOfLocalDay(now);
  start.setDate(start.getDate() - (days - 1));
  return start;
}

/**
 * Next local hour boundary after `start`. `setHours` keeps the step on the
 * local wall clock instead of adding 3_600_000 ms, so DST transitions never
 * shift the bucket grid; a repeated or backward result advances again so the
 * bucket starts stay strictly increasing.
 */
function nextLocalHour(start: Date): Date {
  const next = new Date(start.getTime());
  next.setHours(next.getHours() + 1);
  for (let guard = 0; guard < 4 && next.getTime() <= start.getTime(); guard += 1) {
    next.setHours(next.getHours() + 1);
  }
  return next;
}

/** 24 local-hour bucket starts beginning at `start`. */
function hourlyBucketStartTimes(start: Date): number[] {
  const starts: number[] = [];
  let cursor = new Date(start.getTime());
  for (let index = 0; index < HOURS_PER_DAY; index += 1) {
    starts.push(cursor.getTime());
    cursor = nextLocalHour(cursor);
  }
  return starts;
}

/** Last bucket whose start is not after `startedMs`, clamped to the 24 buckets. */
function hourlySlotFor(starts: readonly number[], startedMs: number): number {
  let slot = 0;
  for (let index = 1; index < starts.length; index += 1) {
    if (startedMs >= starts[index]!) slot = index;
    else break;
  }
  return slot;
}

function heatmapWindowStart(now: Date): Date {
  const start = startOfLocalDay(now);
  start.setDate(start.getDate() - (HEATMAP_DAYS - 1));
  return start;
}

export function aggregateUsageTelemetry(input: {
  range: UsageTelemetryRange;
  now: Date;
  workspaces: readonly WorkspaceTelemetrySnapshot[];
  archive: UsageArchiveSnapshot;
}): GlobalUsageTelemetry {
  const nowMs = input.now.getTime();
  const rangeStartDate = usageTelemetryRangeStart(input.range, input.now);
  const rangeStartMs = rangeStartDate.getTime();
  const rangeEndMs = nowMs + 60_000;
  const heatStartDate = heatmapWindowStart(input.now);
  const heatStartMs = heatStartDate.getTime();

  const dayKeys: string[] = [];
  const cursor = new Date(rangeStartDate.getTime());
  while (cursor.getTime() <= nowMs) {
    dayKeys.push(localDateKey(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  const daily = new Map<string, { accumulator: Accumulator; sessions: Set<string> }>();
  for (const key of dayKeys) daily.set(key, { accumulator: createAccumulator(), sessions: new Set<string>() });
  // Hourly buckets always describe the 24 local hours of the `today` window,
  // independent of the selected range: bucket i covers
  // [hourlyStarts[i], hourlyStarts[i + 1]) and the last bucket starts at the
  // current local hour and ends at `rangeEnd`.
  const hourlyStarts = hourlyBucketStartTimes(usageTelemetryRangeStart('today', input.now));
  const hourlyStartMs = hourlyStarts[0]!;
  const hourly: Accumulator[] = Array.from({ length: HOURS_PER_DAY }, createAccumulator);

  const heatCells = new Map<string, UsageTelemetryHeatmapCell>();
  const heatCursor = new Date(heatStartDate.getTime());
  for (let index = 0; index < HEATMAP_DAYS; index += 1) {
    const key = localDateKey(heatCursor);
    heatCells.set(key, { date: key, tokens: 0, requests: 0 });
    heatCursor.setDate(heatCursor.getDate() + 1);
  }

  const totals = createAccumulator();
  const activeSessions = new Set<string>();
  const activeDays = new Set<string>();
  const models = new Map<string, { sourceId: string; modelId: string; accumulator: Accumulator }>();
  const sources = new Map<string, Accumulator>();
  const projects = new Map<string, {
    workspaceKey: string;
    workspaceName: string;
    sessionCount: number;
    activeSessions: Set<string>;
    activeDays: Set<string>;
    accumulator: Accumulator;
    incomplete: boolean;
    listingFailed: boolean;
  }>();
  for (const workspace of input.workspaces) {
    projects.set(workspace.workspaceKey, {
      workspaceKey: workspace.workspaceKey,
      workspaceName: workspace.workspaceName || workspace.workspaceKey,
      sessionCount: workspace.sessionCount,
      activeSessions: new Set<string>(),
      activeDays: new Set<string>(),
      accumulator: createAccumulator(),
      incomplete: workspace.listingFailed,
      listingFailed: workspace.listingFailed
    });
  }

  let providerAttemptCount = 0;
  let attemptsWithoutUsage = 0;
  let observedAttemptCount = 0;
  const observed = { promptTokens: 0, completionTokens: 0, totalTokens: 0, reasoningTokens: 0 };
  // Archive reads are already deduplicated by identity; the aggregation keeps a
  // second guard so a merged reader can never double count an upgraded record.
  const deduped = new Map<string, UsageArchiveEntry>();
  for (const entry of input.archive.entries) {
    const key = `${entry.requestId}\u0000${entry.attemptIndex}`;
    if (!deduped.has(key)) deduped.set(key, entry);
  }
  const entries = [...deduped.values()];
  const historicalSessions = new Set<string>();
  for (const entry of entries) {
    historicalSessions.add(sessionKeyOf(entry));
  }
  let anonymizedRecordCount = 0;
  const anonymizedSessions = new Set<string>();
  let incompleteSessionCount = 0;
  let failedSessionCount = 0;
  const damagedBucketCount = Math.max(0, Number(input.archive.damagedBucketCount) || 0);
  let failedWorkspaceCount = 0;

  for (const workspace of input.workspaces) {
    if (workspace.listingFailed) failedWorkspaceCount += 1;
  }

  for (const entry of entries) {
    const record = entry;
    const sessionKey = sessionKeyOf(entry);
    const anonymized = entry.attribution.anonymized === true;
    const workspaceKey = anonymized ? '' : entry.attribution.workspaceKey;
    const workspaceName = anonymized ? '' : entry.attribution.workspaceName;
    let project = workspaceKey ? projects.get(workspaceKey) : undefined;
    if (!workspaceKey) project = undefined;
    {
      const startedMs = Date.parse(record.requestStartedAt);
      if (!Number.isFinite(startedMs)) continue;
      const usage = record.kind === 'usage_response' ? record.usage : undefined;

      // The yearly heatmap is independent of the selected range.
      if (startedMs >= heatStartMs && startedMs <= rangeEndMs) {
        const heatKey = localDateKey(new Date(startedMs));
        const cell = heatCells.get(heatKey);
        if (cell) {
          if (usage) {
            cell.tokens += usage.totalTokens;
            cell.requests += 1;
          }
        }
      }

      if (startedMs < rangeStartMs || startedMs > rangeEndMs) continue;
      if (anonymized && usage) {
        anonymizedRecordCount += 1;
        anonymizedSessions.add(sessionKey);
      }
      const startedAt = new Date(startedMs);
      const dateKey = localDateKey(startedAt);
      // Display-only projection, identical to the per-session "reference cost":
      // a record whose source is not official billing is repriced against the
      // reference price table, so this panel matches what each session already
      // shows. Never persisted, never billed, never fed to cost budgets.
      const pricedRecord = projectReferenceCostRecord(record);

      providerAttemptCount += 1;
      if (!usage) {
        attemptsWithoutUsage += 1;
        if (record.observedUsage) {
          observedAttemptCount += 1;
          const observedUsage = record.observedUsage;
          if (typeof observedUsage.promptTokens === 'number') observed.promptTokens += observedUsage.promptTokens;
          if (typeof observedUsage.completionTokens === 'number') observed.completionTokens += observedUsage.completionTokens;
          if (typeof observedUsage.totalTokens === 'number') observed.totalTokens += observedUsage.totalTokens;
          if (typeof observedUsage.reasoningTokens === 'number') observed.reasoningTokens += observedUsage.reasoningTokens;
        }
      }

      activeSessions.add(sessionKey);
      activeDays.add(dateKey);
      addUsageRecord(totals, pricedRecord);

      const dayBucket = daily.get(dateKey);
      if (dayBucket) {
        addUsageRecord(dayBucket.accumulator, pricedRecord);
        if (usage) dayBucket.sessions.add(sessionKey);
      }
      if (startedMs >= hourlyStartMs) {
        // The `now + 60s` tolerance may cross into the next local hour; those
        // records stay in the last bucket.
        const hourlySlot = hourlySlotFor(hourlyStarts, startedMs);
        addUsageRecord(hourly[hourlySlot]!, pricedRecord);
      }
      if (project) {
        addUsageRecord(project.accumulator, pricedRecord);
        if (usage) project.activeSessions.add(sessionKey);
        project.activeDays.add(dateKey);
      }

      const sourceId = record.sourceId ?? '';
      const modelId = (record.originalModelId || record.canonicalModelIdentity || 'unknown').trim() || 'unknown';
      const modelKey = `${sourceId}\u0000${modelId}`;
      let model = models.get(modelKey);
      if (!model) {
        model = { sourceId, modelId, accumulator: createAccumulator() };
        models.set(modelKey, model);
      }
      addUsageRecord(model.accumulator, pricedRecord);

      const sourceKey = record.purpose === 'session_title' ? SESSION_TITLE_SOURCE_KEY : record.source;
      let source = sources.get(sourceKey);
      if (!source) {
        source = createAccumulator();
        sources.set(sourceKey, source);
      }
      addUsageRecord(source, pricedRecord);
    }
  }

  const totalCosts = costEntries(totals.costByCurrency);
  const displayCurrency = totalCosts[0]?.currency ?? '';

  const sortedModels = [...models.entries()]
    .map(([key, value]) => ({ key, ...value }))
    .sort((left, right) => right.accumulator.totalTokens - left.accumulator.totalTokens
      || right.accumulator.requestCount - left.accumulator.requestCount
      || left.key.localeCompare(right.key));
  const modelGroups: UsageTelemetryModelGroup[] = sortedModels.slice(0, MODEL_TOP_LIMIT)
    .map((entry) => toModelGroup(entry.key, entry.sourceId, entry.modelId, entry.accumulator, false, 1));
  const restModels = sortedModels.slice(MODEL_TOP_LIMIT);
  if (restModels.length) {
    const otherAccumulator = createAccumulator();
    for (const entry of restModels) mergeAccumulators(otherAccumulator, entry.accumulator);
    modelGroups.push(toModelGroup('__other__', '', '', otherAccumulator, true, restModels.length));
  }

  const projectGroups: UsageTelemetryProjectGroup[] = [...projects.values()]
    .map((project): UsageTelemetryProjectGroup => ({
      workspaceKey: project.workspaceKey,
      workspaceName: project.workspaceName,
      promptTokens: project.accumulator.promptTokens,
      completionTokens: project.accumulator.completionTokens,
      totalTokens: project.accumulator.totalTokens,
      cacheHitTokens: project.accumulator.cacheHitTokens,
      cacheMissTokens: project.accumulator.cacheMissTokens,
      requestCount: project.accumulator.requestCount,
      sessionCount: Math.max(project.sessionCount, project.activeSessions.size),
      activeSessionCount: project.activeSessions.size,
      activeDayCount: project.activeDays.size,
      cacheHitRate: cacheHitRateOf(project.accumulator),
      pricedRequestCount: project.accumulator.pricedRequestCount,
      estimatedRequestCount: project.accumulator.estimatedRequestCount,
      unpricedRequestCount: project.accumulator.unpricedRequestCount,
      costByCurrency: costEntries(project.accumulator.costByCurrency),
      incomplete: project.incomplete
    }))
    .sort((left, right) => right.totalTokens - left.totalTokens
      || right.requestCount - left.requestCount
      || left.workspaceKey.localeCompare(right.workspaceKey));

  const sourceGroups: UsageTelemetrySourceGroup[] = [...sources.entries()]
    .map(([key, accumulator]): UsageTelemetrySourceGroup => ({
      key,
      source: key === SESSION_TITLE_SOURCE_KEY ? null : key as UsageSource,
      purpose: key === SESSION_TITLE_SOURCE_KEY ? 'session_title' : null,
      promptTokens: accumulator.promptTokens,
      completionTokens: accumulator.completionTokens,
      totalTokens: accumulator.totalTokens,
      cacheHitTokens: accumulator.cacheHitTokens,
      cacheMissTokens: accumulator.cacheMissTokens,
      requestCount: accumulator.requestCount,
      cacheHitRate: cacheHitRateOf(accumulator),
      pricedRequestCount: accumulator.pricedRequestCount,
      estimatedRequestCount: accumulator.estimatedRequestCount,
      unpricedRequestCount: accumulator.unpricedRequestCount,
      costByCurrency: costEntries(accumulator.costByCurrency)
    }))
    .sort((left, right) => right.totalTokens - left.totalTokens
      || right.requestCount - left.requestCount
      || left.key.localeCompare(right.key));

  let maxHeatTokens = 0;
  const heatmapCells = [...heatCells.values()];
  for (const cell of heatmapCells) maxHeatTokens = Math.max(maxHeatTokens, cell.tokens);

  const dailyPoints: UsageTelemetryDailyPoint[] = dayKeys.map((date) => {
    const bucket = daily.get(date)!;
    return {
      date,
      tokens: bucket.accumulator.totalTokens,
      requests: bucket.accumulator.requestCount,
      sessions: bucket.sessions.size,
      cost: displayCurrency ? roundCost(bucket.accumulator.costByCurrency[displayCurrency] ?? 0) : 0
    };
  });

  const incomplete = input.archive.incomplete || incompleteSessionCount > 0
    || damagedBucketCount > 0 || failedWorkspaceCount > 0;

  return {
    range: input.range,
    rangeStart: rangeStartDate.toISOString(),
    rangeEnd: new Date(nowMs).toISOString(),
    generatedAt: new Date(nowMs).toISOString(),
    workspaceCount: input.workspaces.length,
    sessionCount: historicalSessions.size,
    incomplete,
    incompleteSessionCount,
    failedSessionCount,
    failedWorkspaceCount,
    damagedBucketCount,
    anonymizedRecordCount,
    anonymizedSessionCount: anonymizedSessions.size,
    empty: activeSessions.size === 0,
    totals: {
      promptTokens: totals.promptTokens,
      completionTokens: totals.completionTokens,
      totalTokens: totals.totalTokens,
      cacheHitTokens: totals.cacheHitTokens,
      cacheMissTokens: totals.cacheMissTokens,
      reasoningTokens: totals.reasoningTokens,
      requestCount: totals.requestCount,
      providerAttemptCount,
      attemptsWithoutUsage,
      observedAttemptCount,
      observedPromptTokens: observed.promptTokens,
      observedCompletionTokens: observed.completionTokens,
      observedTotalTokens: observed.totalTokens,
      observedReasoningTokens: observed.reasoningTokens,
      activeSessionCount: activeSessions.size,
      activeDayCount: activeDays.size,
      cacheHitRate: cacheHitRateOf(totals),
      cacheReportedRequestCount: totals.cacheReportedRequestCount,
      cacheMissingRequestCount: totals.cacheMissingRequestCount,
      pricedRequestCount: totals.pricedRequestCount,
      estimatedRequestCount: totals.estimatedRequestCount,
      unpricedRequestCount: totals.unpricedRequestCount,
      costByCurrency: totalCosts
    },
    daily: { costCurrency: displayCurrency, points: dailyPoints },
    hourly: hourly.map((accumulator, index) => {
      const bucketStart = new Date(hourlyStarts[index]!);
      return {
        hour: bucketStart.getHours(),
        startAt: bucketStart.toISOString(),
        tokens: accumulator.totalTokens,
        requests: accumulator.requestCount
      };
    }),
    heatmap: {
      startDate: heatmapCells[0]?.date ?? localDateKey(heatStartDate),
      endDate: heatmapCells[heatmapCells.length - 1]?.date ?? localDateKey(input.now),
      maxTokens: maxHeatTokens,
      cells: heatmapCells
    },
    models: modelGroups,
    projects: projectGroups,
    sources: sourceGroups
  };
}

function sessionKeyOf(entry: UsageArchiveEntry): string {
  return entry.attribution.anonymized === true
    ? `anon:${entry.attribution.anonSessionId}`
    : entry.attribution.sessionId;
}

function toModelGroup(
  key: string,
  sourceId: string,
  modelId: string,
  accumulator: Accumulator,
  other: boolean,
  groupCount: number
): UsageTelemetryModelGroup {
  return {
    key,
    sourceId,
    modelId,
    other,
    groupCount,
    promptTokens: accumulator.promptTokens,
    completionTokens: accumulator.completionTokens,
    totalTokens: accumulator.totalTokens,
    cacheHitTokens: accumulator.cacheHitTokens,
    cacheMissTokens: accumulator.cacheMissTokens,
    requestCount: accumulator.requestCount,
    pricedRequestCount: accumulator.pricedRequestCount,
    estimatedRequestCount: accumulator.estimatedRequestCount,
    unpricedRequestCount: accumulator.unpricedRequestCount,
    cacheHitRate: cacheHitRateOf(accumulator),
    costByCurrency: costEntries(accumulator.costByCurrency)
  };
}

async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  const size = Math.max(1, Math.min(Math.max(1, limit), items.length || 1));
  await Promise.all(Array.from({ length: size }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index]!, index);
    }
  }));
  return results;
}

/**
 * Process-local cache: one catalog + ledger snapshot per instance, reused for
 * range switches until the user refreshes. Ledger reads are bounded and a
 * single failing session is marked incomplete instead of aborting the scan.
 */
export class GlobalUsageTelemetryService {
  private snapshot: TelemetrySnapshot | undefined;
  private building: Promise<TelemetrySnapshot> | undefined;
  private readonly now: () => Date;
  private readonly concurrency: number;

  public constructor(
    private readonly source: UsageTelemetrySourceReader,
    options: GlobalUsageTelemetryServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.concurrency = Math.max(1, Math.min(16, Math.floor(options.concurrency ?? 4)));
  }

  public clearCache(): void {
    this.snapshot = undefined;
  }

  public async collect(
    range: UsageTelemetryRange,
    options: { refresh?: boolean } = {}
  ): Promise<GlobalUsageTelemetry> {
    if (options.refresh === true) this.clearCache();
    const snapshot = await this.ensureSnapshot();
    const cached = snapshot.results.get(range);
    if (cached) return cached;
    const result = aggregateUsageTelemetry({
      range,
      now: this.now(),
      workspaces: snapshot.workspaces,
      archive: snapshot.archive
    });
    snapshot.results.set(range, result);
    return result;
  }

  private async ensureSnapshot(): Promise<TelemetrySnapshot> {
    if (this.snapshot) return this.snapshot;
    if (this.building) return await this.building;
    const building = this.buildSnapshot().then((snapshot) => {
      // A refresh during the build wins: the newer snapshot replaces this one.
      if (this.building === building) {
        this.snapshot = snapshot;
        this.building = undefined;
      }
      return snapshot;
    }).catch((error: unknown) => {
      if (this.building === building) this.building = undefined;
      throw error;
    });
    this.building = building;
    return await building;
  }

  private async buildSnapshot(): Promise<TelemetrySnapshot> {
    // The archive is the authoritative usage source; existing projects only
    // add their display names and never change the measured numbers.
    const [summaries, archive] = await Promise.all([
      this.source.listWorkspaces().catch(() => [] as WorkspaceSummary[]),
      this.source.readArchive()
    ]);
    const workspaces: WorkspaceTelemetrySnapshot[] = summaries
      .filter((workspace) => Boolean(workspace?.workspaceKey))
      .map((workspace) => ({
        workspaceKey: workspace.workspaceKey,
        workspaceName: workspace.workspaceName || workspace.workspaceKey,
        sessionCount: Math.max(0, Number(workspace.sessionCount) || 0),
        listingFailed: false
      }));
    return { workspaces, archive, results: new Map() };
  }
}

/**
 * Drops damaged or unknown-version cache documents. A rejected document is not
 * an error: the next scan simply rewrites the file.
 */
export function normalizeUsageTelemetryPersistedSnapshot(
  value: unknown
): UsageTelemetryPersistedSnapshot | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Partial<UsageTelemetryPersistedSnapshot>;
  if (record.version !== USAGE_TELEMETRY_SNAPSHOT_VERSION) return undefined;
  if (typeof record.lastAggregatedAt !== 'number' || !Number.isFinite(record.lastAggregatedAt)
    || record.lastAggregatedAt < 0) return undefined;
  const stored = record.ranges && typeof record.ranges === 'object' ? record.ranges : {};
  const ranges: Partial<Record<UsageTelemetryRange, GlobalUsageTelemetry>> = {};
  for (const range of USAGE_TELEMETRY_RANGES) {
    const entry = (stored as Partial<Record<UsageTelemetryRange, GlobalUsageTelemetry>>)[range];
    if (isUsageTelemetryRangeResult(entry, range)) ranges[range] = entry;
  }
  return {
    version: USAGE_TELEMETRY_SNAPSHOT_VERSION,
    lastAggregatedAt: record.lastAggregatedAt,
    generatedAt: typeof record.generatedAt === 'string' ? record.generatedAt : '',
    ranges
  };
}

/**
 * Hourly buckets must be the local-hour-aligned series: exactly 24 strictly
 * increasing buckets that each start on a local hour boundary.
 */
function isHourlyBucketSeries(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== HOURS_PER_DAY) return false;
  let previousMs = Number.NEGATIVE_INFINITY;
  for (const point of value) {
    if (!point || typeof point !== 'object') return false;
    const candidate = point as Partial<UsageTelemetryHourlyPoint>;
    if (typeof candidate.hour !== 'number' || !Number.isInteger(candidate.hour)
      || candidate.hour < 0 || candidate.hour > 23) return false;
    if (typeof candidate.startAt !== 'string') return false;
    const startMs = Date.parse(candidate.startAt);
    if (!Number.isFinite(startMs) || startMs <= previousMs) return false;
    const date = new Date(startMs);
    if (date.getMinutes() !== 0 || date.getSeconds() !== 0 || date.getMilliseconds() !== 0) return false;
    if (date.getHours() !== candidate.hour) return false;
    previousMs = startMs;
  }
  return true;
}

/** A cached range value is usable only when every section the panel reads exists. */
function isUsageTelemetryRangeResult(
  value: unknown,
  range: UsageTelemetryRange
): value is GlobalUsageTelemetry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const result = value as Partial<GlobalUsageTelemetry>;
  const totals = result.totals;
  return result.range === range
    && typeof result.generatedAt === 'string'
    && typeof result.empty === 'boolean'
    && Boolean(totals) && typeof totals === 'object'
    && Array.isArray(totals.costByCurrency)
    && typeof totals.totalTokens === 'number'
    && Boolean(result.daily) && typeof result.daily === 'object'
    && Array.isArray(result.daily.points)
    && isHourlyBucketSeries(result.hourly)
    && Boolean(result.heatmap) && typeof result.heatmap === 'object'
    && Array.isArray(result.heatmap.cells)
    && Array.isArray(result.models)
    && Array.isArray(result.projects)
    && Array.isArray(result.sources);
}
