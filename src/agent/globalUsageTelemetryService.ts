import {
  aggregateUsageTelemetry,
  USAGE_TELEMETRY_MIN_AGGREGATION_INTERVAL_MS,
  USAGE_TELEMETRY_RANGES,
  USAGE_TELEMETRY_SNAPSHOT_VERSION,
  type GlobalUsageTelemetry,
  type SessionTelemetrySnapshot,
  type UsageTelemetryPersistedSnapshot,
  type UsageTelemetryRange,
  type UsageTelemetryRefreshOutcome,
  type UsageTelemetrySnapshotPersistence,
  type UsageTelemetrySourceReader,
  type WorkspaceTelemetrySnapshot
} from './globalUsageStats';

/**
 * Panel-triggered orchestration of the global usage aggregation.
 *
 * The scan reads every workspace, every session and all 256 ledger buckets, so
 * it must never run on a startup or model hot path: only opening the telemetry
 * panel, switching its range or pressing refresh reach this service.
 *
 * Results are cached in one shared document holding all four ranges plus the
 * timestamp of the last scan. The panel therefore paints the previous result
 * immediately and refreshes in the background, and every project and window
 * shares a single scan per minute. Ledger reads are bounded and a single
 * failing session is marked incomplete instead of aborting the scan.
 */

export interface UsageTelemetryServiceOptions {
  now?: () => Date;
  /** Bounded per-session ledger read concurrency. */
  concurrency?: number;
  /** Shared snapshot cache plus the cross-window one-minute throttle window. */
  persistence?: UsageTelemetrySnapshotPersistence;
}

export interface UsageTelemetryOpenResult {
  /** Cached result for an immediate first paint; absent on a cold cache. */
  data?: GlobalUsageTelemetry;
  /** A scan is running; its numbers arrive through `settled`. */
  refreshing: boolean;
  /** Fresh results of the scan this call started, when one was started. */
  settled?: Promise<UsageTelemetryRefreshOutcome>;
}

interface TelemetrySnapshot {
  workspaces: WorkspaceTelemetrySnapshot[];
  sessions: SessionTelemetrySnapshot[];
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

export class UsageTelemetryService {
  private scan: Promise<UsageTelemetryRefreshOutcome> | undefined;
  private lastScanStartedAt = 0;
  private cache: UsageTelemetryPersistedSnapshot | undefined;
  private cacheLoaded = false;
  private readonly now: () => Date;
  private readonly concurrency: number;
  private readonly persistence?: UsageTelemetrySnapshotPersistence;

  public constructor(
    private readonly source: UsageTelemetrySourceReader,
    options: UsageTelemetryServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.concurrency = Math.max(1, Math.min(16, Math.floor(options.concurrency ?? 4)));
    this.persistence = options.persistence;
  }

  /**
   * Returns what the panel can show right now and, when a scan may start, the
   * promise of the fresh numbers.
   *
   * An explicit refresh bypasses the one-minute window; a panel with nothing
   * cached is never throttled, because there would be nothing to display while
   * it waited. A scan already in flight is shared instead of duplicated.
   */
  public async open(
    range: UsageTelemetryRange,
    options: { refresh?: boolean } = {}
  ): Promise<UsageTelemetryOpenResult> {
    const cached = await this.loadCache();
    const data = cached?.ranges[range];
    const running = this.scan;
    if (running) return { ...(data ? { data } : {}), refreshing: true, settled: running };
    const force = options.refresh === true || !data;
    if (!(await this.claimScan(force))) {
      const latest = (await this.loadCache())?.ranges[range] ?? data;
      return { ...(latest ? { data: latest } : {}), refreshing: false };
    }
    let scan!: Promise<UsageTelemetryRefreshOutcome>;
    scan = this.runScan().finally(() => {
      if (this.scan === scan) this.scan = undefined;
    });
    this.scan = scan;
    return { ...(data ? { data } : {}), refreshing: true, settled: scan };
  }

  private async loadCache(): Promise<UsageTelemetryPersistedSnapshot | undefined> {
    if (this.cacheLoaded) return this.cache;
    this.cacheLoaded = true;
    if (!this.persistence) return undefined;
    const loaded = await this.persistence.load().catch(() => undefined);
    if (loaded && !this.cache) this.cache = loaded;
    return this.cache;
  }

  private async claimScan(force: boolean): Promise<boolean> {
    const nowMs = this.now().getTime();
    if (!this.persistence) {
      if (!force && this.lastScanStartedAt > 0
        && nowMs - this.lastScanStartedAt < USAGE_TELEMETRY_MIN_AGGREGATION_INTERVAL_MS) return false;
      this.lastScanStartedAt = nowMs;
      return true;
    }
    const fallback: { claimed: boolean; previous?: UsageTelemetryPersistedSnapshot } = { claimed: true };
    const claim = await this.persistence.claim(nowMs, { force }).catch(() => fallback);
    if (claim.previous) {
      // Another window scanned inside the shared window, or we just reserved the
      // next one: its results are newer than anything held in memory.
      this.cache = claim.previous;
      this.cacheLoaded = true;
    }
    if (!claim.claimed) return false;
    this.lastScanStartedAt = nowMs;
    return true;
  }

  private async runScan(): Promise<UsageTelemetryRefreshOutcome> {
    const snapshot = await this.buildSnapshot();
    const now = this.now();
    const ranges: Partial<Record<UsageTelemetryRange, GlobalUsageTelemetry>> = {};
    for (const range of USAGE_TELEMETRY_RANGES) {
      ranges[range] = aggregateUsageTelemetry({
        range,
        now,
        workspaces: snapshot.workspaces,
        sessions: snapshot.sessions
      });
    }
    const record: UsageTelemetryPersistedSnapshot = {
      version: USAGE_TELEMETRY_SNAPSHOT_VERSION,
      lastAggregatedAt: now.getTime(),
      generatedAt: now.toISOString(),
      ranges
    };
    this.cache = record;
    this.cacheLoaded = true;
    try {
      await this.persistence?.save(record);
    } catch {
      // A failed write only costs the next window its first paint; the numbers
      // stay usable in memory and the next scan rewrites the document.
    }
    return { refreshed: true, ranges };
  }

  private async buildSnapshot(): Promise<TelemetrySnapshot> {
    const summaries = await this.source.listWorkspaces().catch(() => []);
    const workspaceList = summaries.filter((workspace) => Boolean(workspace?.workspaceKey));
    const listed = await mapLimit(workspaceList, this.concurrency, async (workspace) => {
      try {
        return { workspace, sessions: await this.source.listWorkspaceSessions(workspace.workspaceKey), failed: false };
      } catch {
        return { workspace, sessions: [], failed: true };
      }
    });

    const workspaces: WorkspaceTelemetrySnapshot[] = [];
    const catalog: Array<{ sessionId: string; workspaceKey: string; workspaceName: string }> = [];
    const seenSessions = new Set<string>();
    for (const entry of listed) {
      const workspaceName = entry.workspace.workspaceName || entry.workspace.workspaceKey;
      workspaces.push({
        workspaceKey: entry.workspace.workspaceKey,
        workspaceName,
        sessionCount: Math.max(Number(entry.workspace.sessionCount) || 0, entry.sessions.length),
        listingFailed: entry.failed
      });
      if (entry.failed) continue;
      for (const summary of entry.sessions) {
        if (!summary?.id || seenSessions.has(summary.id)) continue;
        seenSessions.add(summary.id);
        catalog.push({ sessionId: summary.id, workspaceKey: entry.workspace.workspaceKey, workspaceName });
      }
    }

    const sessions = await mapLimit(catalog, this.concurrency, async (entry): Promise<SessionTelemetrySnapshot> => {
      try {
        const page = await this.source.readSessionLedger(entry.sessionId);
        const damagedBucketCount = Math.max(0, Number(page.damagedBucketCount) || 0);
        return {
          sessionId: entry.sessionId,
          workspaceKey: entry.workspaceKey,
          workspaceName: entry.workspaceName,
          records: Array.isArray(page.records) ? page.records : [],
          incomplete: page.incomplete === true || damagedBucketCount > 0,
          damagedBucketCount,
          failed: false
        };
      } catch {
        return {
          sessionId: entry.sessionId,
          workspaceKey: entry.workspaceKey,
          workspaceName: entry.workspaceName,
          records: [],
          incomplete: true,
          damagedBucketCount: 0,
          failed: true
        };
      }
    });

    return { workspaces, sessions };
  }
}
