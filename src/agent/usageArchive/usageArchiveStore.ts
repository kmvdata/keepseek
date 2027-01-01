import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { writeJsonAtomic } from '../../shared/atomicStorage';
import { missing, SessionDeletionAuthority } from '../../sessions/sessionDeletionAuthority';
import {
  associatedSessionScope,
  withAssociatedSessionStoreGate,
  withAssociatedStoreGate
} from '../../sessions/sessionAssociatedPersistence';
import type { ProviderUsageLedgerRecord } from '../../shared/types';
import { normalizeUsageLedgerRecord, preferUsageLedgerRecord, usageLedgerRecordIdentity } from '../usageLedger';

/** Global usage archive: the fact of billable usage outlives the conversation.
 *
 * Layout under `usage-archive/v1/`:
 * - `buckets/xx.json`: 256 buckets keyed by `sha256(requestId + '\0' + attemptIndex)`.
 *   An entry keeps only the measurement projection plus its attribution.
 * - `sessions/<sha256(sessionId)>.json`: record keys per session, used to find
 *   and anonymize entries when the session is deleted. Never stores the session id.
 * - `meta.json`: backfill marker and historical session counter.
 *
 * The archive is authoritative for the Usage Telemetry panel; the session ledger
 * stays a per-session audit and is never the cross-session source of truth. */

export const USAGE_ARCHIVE_SCHEMA_VERSION = 1;
export const USAGE_ARCHIVE_BUCKET_COUNT = 256;
export const USAGE_ARCHIVE_IDENTITY = 'usage-archive-v1';

/** Fields kept per record; `cacheObservation`, `subagentId` and `requestBudget`
 * are dropped on purpose: they are session-scoped diagnostics, not usage facts. */
export type UsageArchiveEntryCore = Omit<ProviderUsageLedgerRecord, 'cacheObservation' | 'subagentId' | 'requestBudget'>;

export type UsageArchiveAttribution =
  | { anonymized?: false; sessionId: string; workspaceKey: string; workspaceName: string }
  | { anonymized: true; anonSessionId: string; workspaceKey: null; workspaceName: null };

export type UsageArchiveEntry = UsageArchiveEntryCore & { attribution: UsageArchiveAttribution };

export interface StoredUsageArchiveBucket {
  version: typeof USAGE_ARCHIVE_SCHEMA_VERSION;
  archiveIdentity: string;
  bucket: number;
  entries: UsageArchiveEntry[];
  updatedAt: string;
}

export interface StoredUsageArchiveSessionIndex {
  version: typeof USAGE_ARCHIVE_SCHEMA_VERSION;
  sessionIdentity: string;
  recordKeys: string[];
  anonymized?: boolean;
  anonSessionId?: string;
  updatedAt: string;
}

export interface StoredUsageArchiveMeta {
  version: typeof USAGE_ARCHIVE_SCHEMA_VERSION;
  backfill?: { completedAt: string; scannedSessions: number };
  /** Progress of the resumable ledger-to-archive copy, per workspace. */
  backfillProgress?: {
    /** `workspaceKey` values already walked. */
    completedWorkspaces: string[];
    scannedSessions: number;
    updatedAt: string;
  };
  counters: { historicalSessionCount: number };
}

export interface UsageArchiveSnapshot {
  entries: UsageArchiveEntry[];
  incomplete: boolean;
  damagedBucketCount: number;
}

export interface UsageArchiveAttributionInput {
  workspaceKey?: string;
  workspaceName?: string;
}

export interface UsageArchiveAppendResult {
  appended: number;
  duplicates: number;
  incomplete: boolean;
  damagedBucketCount: number;
}

export function toUsageArchiveEntryCore(record: ProviderUsageLedgerRecord): UsageArchiveEntryCore {
  return {
    version: 1,
    requestId: record.requestId,
    attemptIndex: record.attemptIndex,
    kind: record.kind,
    source: record.source,
    sourceId: record.sourceId,
    provider: record.provider,
    protocol: record.protocol,
    originalModelId: record.originalModelId,
    canonicalModelIdentity: record.canonicalModelIdentity,
    ...(record.canonicalPricingKey ? { canonicalPricingKey: record.canonicalPricingKey } : {}),
    ...(record.purpose === 'session_title' ? { purpose: 'session_title' as const } : {}),
    requestStartedAt: record.requestStartedAt,
    ...(record.usage ? { usage: { ...record.usage } } : {}),
    ...(record.observedUsage ? { observedUsage: { ...record.observedUsage } } : {}),
    providerCacheDataStatus: record.providerCacheDataStatus,
    priceSnapshot: record.priceSnapshot,
    cost: record.cost,
    currency: record.currency,
    pricingStatus: record.pricingStatus,
    ...(record.unpricedReason ? { unpricedReason: record.unpricedReason } : {})
  };
}

/** Bounded-write global archive. One append rewrites at most the buckets its
 * records hash to plus the session index; each shard has an in-memory serial
 * queue and a short cross-process gate. Gate order is always session -> bucket
 * (and meta separately), so writers can never form a cycle. */
export class UsageArchiveStore {
  private readonly decoder = new TextDecoder();
  private readonly queues = new Map<string, Promise<unknown>>();

  public constructor(private readonly globalStorageUri?: vscode.Uri) {}

  public async append(
    sessionId: string,
    records: readonly ProviderUsageLedgerRecord[],
    attribution: UsageArchiveAttributionInput = {}
  ): Promise<UsageArchiveAppendResult> {
    if (!this.globalStorageUri || !sessionId.trim() || !records.length) {
      return { appended: 0, duplicates: 0, incomplete: false, damagedBucketCount: 0 };
    }
    const normalized = records
      .map(normalizeUsageLedgerRecord)
      .filter((record): record is ProviderUsageLedgerRecord => Boolean(record));
    if (!normalized.length) return { appended: 0, duplicates: records.length, incomplete: false, damagedBucketCount: 0 };
    let createdIndex = false;
    const result = await this.enqueue(sessionId, () => this.withSessionGate(sessionId, async () => {
      const existingIndex = await this.readSessionIndexStrict(sessionId);
      const alreadyAnonymized = existingIndex?.anonymized === true;
      let anonSessionId = existingIndex?.anonSessionId;
      if (alreadyAnonymized && !anonSessionId) throw archiveError('archive_index_damaged');
      const deleted = alreadyAnonymized || await this.tombstoned(sessionId);
      const persistAnonId = deleted && !alreadyAnonymized && !anonSessionId;
      if (deleted && !anonSessionId) anonSessionId = randomUUID();
      let entryAttribution: UsageArchiveAttribution;
      if (deleted && anonSessionId) {
        entryAttribution = { anonymized: true, anonSessionId, workspaceKey: null, workspaceName: null };
      } else {
        entryAttribution = {
          sessionId,
          workspaceKey: attribution.workspaceKey ?? '',
          workspaceName: attribution.workspaceName ?? ''
        };
      }
      createdIndex = !existingIndex;
      const entries: UsageArchiveEntry[] = normalized.map((record) => ({
        ...toUsageArchiveEntryCore(record),
        attribution: entryAttribution
      }));
      const nextKeys = new Set(alreadyAnonymized ? [] : existingIndex?.recordKeys ?? []);
      const newKeys: string[] = [];
      if (!alreadyAnonymized) {
        for (const entry of entries) {
          const key = entryIdentity(entry);
          if (!nextKeys.has(key)) {
            nextKeys.add(key);
            newKeys.push(key);
          }
        }
      }
      // The index is written before the buckets: a crash may list a key whose
      // entry was never written (anonymization then finds nothing to rewrite),
      // but never an entry whose key is missing from the index.
      if (newKeys.length || persistAnonId) {
        await this.writeSessionIndex(hashText(sessionId), {
          version: USAGE_ARCHIVE_SCHEMA_VERSION,
          sessionIdentity: hashText(sessionId),
          recordKeys: alreadyAnonymized ? [] : [...nextKeys],
          ...(alreadyAnonymized ? { anonymized: true as const } : {}),
          ...(anonSessionId ? { anonSessionId } : {}),
          updatedAt: new Date().toISOString()
        });
      }
      const groups = new Map<number, UsageArchiveEntry[]>();
      for (const entry of entries) {
        const bucket = bucketForIdentity(entryIdentity(entry));
        const group = groups.get(bucket);
        if (group) group.push(entry);
        else groups.set(bucket, [entry]);
      }
      let appended = 0;
      let duplicates = 0;
      let damagedBucketCount = 0;
      for (const [bucket, additions] of [...groups.entries()].sort((left, right) => left[0] - right[0])) {
        await this.withBucketGate(bucket, async () => {
          const existing = await this.readBucket(bucket);
          if (existing.damaged) {
            // Never overwrite a damaged bucket: it is reported as incomplete.
            damagedBucketCount += 1;
            return;
          }
          const nextEntries = new Map(existing.entries.map((entry) => [entryIdentity(entry), entry] as const));
          const unique: UsageArchiveEntry[] = [];
          for (const entry of additions) {
            const key = entryIdentity(entry);
            const previous = nextEntries.get(key);
            const preferred = preferUsageLedgerRecord(previous, entry) as UsageArchiveEntry;
            if (preferred === previous) {
              duplicates += 1;
              continue;
            }
            nextEntries.set(key, preferred);
            unique.push(preferred);
          }
          if (!unique.length) return;
          await this.writeBucket(bucket, [...nextEntries.values()]);
          appended += unique.length;
        });
      }
      return { appended, duplicates, incomplete: damagedBucketCount > 0, damagedBucketCount };
    }));
    if (createdIndex) await this.incrementHistoricalSessionCount().catch(() => undefined);
    return result;
  }

  /** Rewrites every entry of one session to its one-time anonymous attribution
   * and drops the index linkage. Calling it again is a no-op that returns the
   * same anonymous id; a damaged bucket fails closed before the index flips. */
  public async anonymizeSession(sessionId: string): Promise<{ anonymized: boolean; anonSessionId?: string }> {
    if (!this.globalStorageUri || !sessionId.trim()) return { anonymized: false };
    return await this.enqueue(sessionId, () => this.withSessionGate(sessionId, async () => {
      const index = await this.readSessionIndexStrict(sessionId);
      if (index?.anonymized === true) return { anonymized: false, ...(index.anonSessionId ? { anonSessionId: index.anonSessionId } : {}) };
      let anonSessionId = index?.anonSessionId;
      if (!anonSessionId) anonSessionId = randomUUID();
      const groups = new Map<number, Set<string>>();
      for (const key of index?.recordKeys ?? []) {
        const bucket = bucketForIdentity(key);
        const group = groups.get(bucket);
        if (group) group.add(key);
        else groups.set(bucket, new Set([key]));
      }
      for (const [bucket, keys] of [...groups.entries()].sort((left, right) => left[0] - right[0])) {
        await this.withBucketGate(bucket, async () => {
          const existing = await this.readBucket(bucket);
          if (existing.damaged) throw archiveError('archive_bucket_damaged');
          let changed = false;
          const rewritten = existing.entries.map((entry): UsageArchiveEntry => {
            if (!keys.has(entryIdentity(entry))) return entry;
            if (entry.attribution.anonymized === true) return entry;
            if (entry.attribution.sessionId !== sessionId) return entry;
            changed = true;
            return {
              ...entry,
              attribution: { anonymized: true, anonSessionId: anonSessionId!, workspaceKey: null, workspaceName: null }
            };
          });
          if (changed) await this.writeBucket(bucket, rewritten);
        });
      }
      await this.writeSessionIndex(hashText(sessionId), {
        version: USAGE_ARCHIVE_SCHEMA_VERSION,
        sessionIdentity: hashText(sessionId),
        recordKeys: [],
        anonymized: true,
        anonSessionId,
        updatedAt: new Date().toISOString()
      });
      return { anonymized: true, anonSessionId };
    }));
  }

  /** Bounded full enumeration for the telemetry panel (panel-triggered only). */
  public async readAll(): Promise<UsageArchiveSnapshot> {
    if (!this.globalStorageUri) return { entries: [], incomplete: false, damagedBucketCount: 0 };
    const { buckets, directoryFailed } = await this.enumerateBuckets();
    const unique = new Map<string, UsageArchiveEntry>();
    let damagedBucketCount = 0;
    for (const bucket of buckets) {
      const stored = await this.readBucket(bucket);
      if (stored.damaged) damagedBucketCount += 1;
      for (const entry of stored.entries) {
        const key = entryIdentity(entry);
        const preferred = preferUsageLedgerRecord(unique.get(key), entry) as UsageArchiveEntry;
        unique.set(key, preferred);
      }
    }
    return {
      entries: [...unique.values()],
      incomplete: damagedBucketCount > 0 || directoryFailed,
      damagedBucketCount
    };
  }

  public async readSessionIndex(sessionId: string): Promise<StoredUsageArchiveSessionIndex | undefined> {
    if (!this.globalStorageUri || !sessionId.trim()) return undefined;
    try {
      return await this.readSessionIndexStrict(sessionId);
    } catch {
      return undefined;
    }
  }

  public async readMeta(): Promise<StoredUsageArchiveMeta> {
    const empty: StoredUsageArchiveMeta = { version: USAGE_ARCHIVE_SCHEMA_VERSION, counters: { historicalSessionCount: 0 } };
    if (!this.globalStorageUri) return empty;
    try {
      const bytes = await vscode.workspace.fs.readFile(this.metaUri());
      const normalized = normalizeMeta(JSON.parse(this.decoder.decode(bytes)));
      if (normalized) return normalized;
      console.warn('[KeepSeek] Usage archive meta is invalid; treating it as empty.');
    } catch (error) {
      if (!missing(error)) console.warn('[KeepSeek] Usage archive meta is unreadable; treating it as empty.', error);
    }
    return empty;
  }

  /** Records that one workspace's ledgers have been walked. The marker stays
   * resumable: a run that stops halfway only repeats the unfinished
   * workspaces, and the archive identity `(requestId, attemptIndex)` makes the
   * repetition a no-op per record. */
  public async markWorkspaceBackfilled(
    workspaceKey: string,
    scannedSessions: number
  ): Promise<{ scannedSessions: number }> {
    if (!this.globalStorageUri || !workspaceKey.trim()) return { scannedSessions };
    return await this.withMetaGate(async () => {
      const meta = await this.readMeta();
      const completed = new Set(meta.backfillProgress?.completedWorkspaces ?? []);
      completed.add(workspaceKey);
      const next: StoredUsageArchiveMeta = {
        version: USAGE_ARCHIVE_SCHEMA_VERSION,
        ...(meta.backfill ? { backfill: meta.backfill } : {}),
        backfillProgress: {
          completedWorkspaces: [...completed],
          scannedSessions: Math.max(meta.backfillProgress?.scannedSessions ?? 0, scannedSessions),
          updatedAt: new Date().toISOString()
        },
        counters: { historicalSessionCount: Math.max(meta.counters.historicalSessionCount, scannedSessions) }
      };
      await writeJsonAtomic(this.metaUri(), next);
      return { scannedSessions: next.backfillProgress!.scannedSessions };
    });
  }

  /** Only call once every workspace's ledgers were walked in this run (or in
   * an earlier, interrupted run). Earlier progress is kept, never reset. */
  public async markBackfillCompleted(scannedSessions: number): Promise<void> {
    if (!this.globalStorageUri) return;
    await this.withMetaGate(async () => {
      const meta = await this.readMeta();
      const next: StoredUsageArchiveMeta = {
        version: USAGE_ARCHIVE_SCHEMA_VERSION,
        backfill: { completedAt: new Date().toISOString(), scannedSessions },
        ...(meta.backfillProgress ? { backfillProgress: meta.backfillProgress } : {}),
        counters: { historicalSessionCount: Math.max(meta.counters.historicalSessionCount, scannedSessions) }
      };
      await writeJsonAtomic(this.metaUri(), next);
    });
  }

  private async incrementHistoricalSessionCount(): Promise<void> {
    if (!this.globalStorageUri) return;
    await this.withMetaGate(async () => {
      const meta = await this.readMeta();
      const next: StoredUsageArchiveMeta = {
        version: USAGE_ARCHIVE_SCHEMA_VERSION,
        ...(meta.backfill ? { backfill: meta.backfill } : {}),
        ...(meta.backfillProgress ? { backfillProgress: meta.backfillProgress } : {}),
        counters: { historicalSessionCount: meta.counters.historicalSessionCount + 1 }
      };
      await writeJsonAtomic(this.metaUri(), next);
    });
  }

  private async tombstoned(sessionId: string): Promise<boolean> {
    if (!this.globalStorageUri) return false;
    try {
      return await new SessionDeletionAuthority(this.globalStorageUri).isSessionIdDeleted(sessionId);
    } catch (error) {
      throw archiveError('archive_deletion_probe_failed', error);
    }
  }

  private async readSessionIndexStrict(sessionId: string): Promise<StoredUsageArchiveSessionIndex | undefined> {
    const sessionIdentity = hashText(sessionId);
    let bytes: Uint8Array;
    try {
      bytes = await vscode.workspace.fs.readFile(this.sessionIndexUri(sessionIdentity));
    } catch (error) {
      if (missing(error)) return undefined;
      throw archiveError('archive_index_unavailable', error);
    }
    let value: unknown;
    try {
      value = JSON.parse(this.decoder.decode(bytes));
    } catch (error) {
      throw archiveError('archive_index_damaged', error);
    }
    if (!isSessionIndex(value, sessionIdentity)) throw archiveError('archive_index_damaged');
    return value;
  }

  private async writeSessionIndex(sessionIdentity: string, index: StoredUsageArchiveSessionIndex): Promise<void> {
    await writeJsonAtomic(this.sessionIndexUri(sessionIdentity), index, { durable: true });
  }

  private async enumerateBuckets(): Promise<{ buckets: number[]; directoryFailed: boolean }> {
    try {
      const entries = await vscode.workspace.fs.readDirectory(this.bucketDirectoryUri());
      const buckets = entries
        .filter(([name, type]) => type === vscode.FileType.File && /^[0-9a-f]{2}\.json$/u.test(name))
        .map(([name]) => Number.parseInt(name.slice(0, 2), 16))
        .filter((bucket) => Number.isInteger(bucket) && bucket >= 0 && bucket < USAGE_ARCHIVE_BUCKET_COUNT);
      return { buckets: [...new Set(buckets)].sort((left, right) => left - right), directoryFailed: false };
    } catch (error) {
      if (missing(error)) return { buckets: [], directoryFailed: false };
      return {
        buckets: Array.from({ length: USAGE_ARCHIVE_BUCKET_COUNT }, (_, index) => index),
        directoryFailed: true
      };
    }
  }

  private async readBucket(bucket: number): Promise<{ entries: UsageArchiveEntry[]; damaged: boolean }> {
    try {
      const bytes = await vscode.workspace.fs.readFile(this.bucketUri(bucket));
      const value: unknown = JSON.parse(this.decoder.decode(bytes));
      if (!isArchiveBucket(value, bucket)) return { entries: [], damaged: true };
      const entries: UsageArchiveEntry[] = [];
      let mismatch = false;
      for (const raw of value.entries) {
        const entry = normalizeArchiveEntry(raw);
        if (!entry || bucketForIdentity(entryIdentity(entry)) !== bucket) {
          mismatch = true;
          continue;
        }
        entries.push(entry);
      }
      const unique = new Map<string, UsageArchiveEntry>();
      for (const entry of entries) {
        const key = entryIdentity(entry);
        const preferred = preferUsageLedgerRecord(unique.get(key), entry) as UsageArchiveEntry;
        unique.set(key, preferred);
      }
      return { entries: [...unique.values()], damaged: mismatch };
    } catch (error) {
      return missing(error) ? { entries: [], damaged: false } : { entries: [], damaged: true };
    }
  }

  private async writeBucket(bucket: number, entries: UsageArchiveEntry[]): Promise<void> {
    await writeJsonAtomic(this.bucketUri(bucket), {
      version: USAGE_ARCHIVE_SCHEMA_VERSION,
      archiveIdentity: USAGE_ARCHIVE_IDENTITY,
      bucket,
      entries,
      updatedAt: new Date().toISOString()
    } satisfies StoredUsageArchiveBucket, { durable: true });
  }

  private withSessionGate<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    return withAssociatedSessionStoreGate(this.globalStorageUri!, 'usage-archive', sessionId, work);
  }

  private withBucketGate<T>(bucket: number, work: () => Promise<T>): Promise<T> {
    return withAssociatedStoreGate(
      this.globalStorageUri!, 'usage-archive', associatedSessionScope(`usage-archive-bucket:${bucket}`), work
    );
  }

  private withMetaGate<T>(work: () => Promise<T>): Promise<T> {
    return withAssociatedStoreGate(
      this.globalStorageUri!, 'usage-archive', associatedSessionScope('usage-archive:meta'), work
    );
  }

  private async enqueue<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    this.queues.set(sessionId, current);
    try {
      return await current;
    } finally {
      if (this.queues.get(sessionId) === current) this.queues.delete(sessionId);
    }
  }

  private bucketDirectoryUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.globalStorageUri!, 'usage-archive', 'v1', 'buckets');
  }

  private bucketUri(bucket: number): vscode.Uri {
    return vscode.Uri.joinPath(this.bucketDirectoryUri(), `${bucket.toString(16).padStart(2, '0')}.json`);
  }

  private sessionIndexUri(sessionIdentity: string): vscode.Uri {
    return vscode.Uri.joinPath(this.globalStorageUri!, 'usage-archive', 'v1', 'sessions', `${sessionIdentity}.json`);
  }

  private metaUri(): vscode.Uri {
    return vscode.Uri.joinPath(this.globalStorageUri!, 'usage-archive', 'v1', 'meta.json');
  }
}

function entryIdentity(entry: Pick<UsageArchiveEntry, 'requestId' | 'attemptIndex'>): string {
  return usageLedgerRecordIdentity(entry);
}

function bucketForIdentity(identity: string): number {
  return createHash('sha256').update(identity, 'utf8').digest()[0] ?? 0;
}

function hashText(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function archiveError(code: string, cause?: unknown): Error {
  return Object.assign(
    new Error(`Usage archive error: ${code}`, cause === undefined ? undefined : { cause }),
    { code }
  );
}

function normalizeArchiveEntry(value: unknown): UsageArchiveEntry | undefined {
  if (!isRecord(value)) return undefined;
  const attribution = normalizeArchiveAttribution(value.attribution);
  if (!attribution) return undefined;
  const record = normalizeUsageLedgerRecord(value);
  if (!record) return undefined;
  return { ...toUsageArchiveEntryCore(record), attribution };
}

function normalizeArchiveAttribution(value: unknown): UsageArchiveAttribution | undefined {
  if (!isRecord(value)) return undefined;
  if (value.anonymized === true) {
    if (typeof value.anonSessionId !== 'string' || !value.anonSessionId.trim() || value.anonSessionId.length > 256) return undefined;
    if (value.workspaceKey !== null || value.workspaceName !== null) return undefined;
    return { anonymized: true, anonSessionId: value.anonSessionId, workspaceKey: null, workspaceName: null };
  }
  if (value.anonymized !== undefined && value.anonymized !== false) return undefined;
  if (typeof value.sessionId !== 'string' || !value.sessionId.trim() || value.sessionId.length > 4096) return undefined;
  if (typeof value.workspaceKey !== 'string' || typeof value.workspaceName !== 'string') return undefined;
  if (value.workspaceKey.length > 16384 || value.workspaceName.length > 4096) return undefined;
  return { sessionId: value.sessionId, workspaceKey: value.workspaceKey, workspaceName: value.workspaceName };
}

function isArchiveBucket(value: unknown, bucket: number): value is StoredUsageArchiveBucket {
  if (!isRecord(value)) return false;
  return value.version === USAGE_ARCHIVE_SCHEMA_VERSION
    && value.archiveIdentity === USAGE_ARCHIVE_IDENTITY
    && value.bucket === bucket
    && Array.isArray(value.entries);
}

function isSessionIndex(value: unknown, sessionIdentity: string): value is StoredUsageArchiveSessionIndex {
  if (!isRecord(value)) return false;
  if (value.version !== USAGE_ARCHIVE_SCHEMA_VERSION || value.sessionIdentity !== sessionIdentity) return false;
  if (!Array.isArray(value.recordKeys) || value.recordKeys.some((key) => typeof key !== 'string' || !key)) return false;
  if (value.anonymized !== undefined && value.anonymized !== true) return false;
  if (value.anonymized === true && (typeof value.anonSessionId !== 'string' || !value.anonSessionId.trim())) return false;
  if (value.anonSessionId !== undefined && (typeof value.anonSessionId !== 'string' || !value.anonSessionId.trim())) return false;
  return true;
}

function normalizeMeta(value: unknown): StoredUsageArchiveMeta | undefined {
  if (!isRecord(value) || value.version !== USAGE_ARCHIVE_SCHEMA_VERSION) return undefined;
  const counters = isRecord(value.counters) ? value.counters : undefined;
  const historical = counters?.historicalSessionCount;
  if (typeof historical !== 'number' || !Number.isSafeInteger(historical) || historical < 0) return undefined;
  let backfill: StoredUsageArchiveMeta['backfill'];
  if (value.backfill !== undefined) {
    const raw = value.backfill;
    if (!isRecord(raw) || typeof raw.completedAt !== 'string' || !Number.isFinite(Date.parse(raw.completedAt))
      || typeof raw.scannedSessions !== 'number' || !Number.isSafeInteger(raw.scannedSessions) || raw.scannedSessions < 0) {
      return undefined;
    }
    backfill = { completedAt: raw.completedAt, scannedSessions: raw.scannedSessions };
  }
  let backfillProgress: StoredUsageArchiveMeta['backfillProgress'];
  if (value.backfillProgress !== undefined) {
    const raw = value.backfillProgress;
    if (!isRecord(raw) || !Array.isArray(raw.completedWorkspaces)
      || raw.completedWorkspaces.some((key) => typeof key !== 'string' || !key.trim())
      || typeof raw.scannedSessions !== 'number' || !Number.isSafeInteger(raw.scannedSessions) || raw.scannedSessions < 0
      || typeof raw.updatedAt !== 'string' || !Number.isFinite(Date.parse(raw.updatedAt))) {
      return undefined;
    }
    backfillProgress = {
      completedWorkspaces: [...new Set(raw.completedWorkspaces)],
      scannedSessions: raw.scannedSessions,
      updatedAt: raw.updatedAt
    };
  }
  return {
    version: USAGE_ARCHIVE_SCHEMA_VERSION,
    ...(backfill ? { backfill } : {}),
    ...(backfillProgress ? { backfillProgress } : {}),
    counters: { historicalSessionCount: historical }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
