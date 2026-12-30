import { writeJsonAtomic } from '../shared/atomicStorage';
import { GATE_DEADLINE_MS, SessionDeletionAuthority } from '../sessions/sessionDeletionAuthority';
import { diag } from '../shared/diagLog';
import { hasAssociatedRecordOwner, isMissingAssociatedFile, assertManagedStoragePath, deleteAssociatedUri, readAssociatedJson, withAssociatedStoreGate, withoutDeletedSessions } from '../sessions/sessionAssociatedPersistence';
import { createHash, randomUUID } from 'node:crypto';
import { assertWriteAuthorized } from '../sessions/queue/writeGate';
import { withWriteLease, type AcquireFailReason } from '../sessions/queue/writeLeaseRegistry';
import { conflictOf } from './safeFileEditor';
import { isUserSkillScaffoldPath, isWorkspaceSkillScaffoldPath } from '../approvals/authorization/protectedTargets';
import { canonicalPath, isPathInside, resolveSelectedProjectRoot } from '../approvals/authorization/pathScope';
import { assertCleanDraftEditTarget, inspectDraftEditTarget } from '../approvals/authorization/editTargets';
import type { ApprovalDependency } from '../approvals/approvalProcessing';
import * as vscode from 'vscode';
import type { ChatSessionStore } from '../sessions/chatSessionStore';
import { isHistoryOriginRemoved, type HistoryTruncationScope } from '../sessions/historyTruncation';
import { executionSegmentId } from '../sessions/userTask';
import type {
  ChangeCheckpoint,
  ChangeSet,
  ChangeSetApplyFailure,
  ChangeSetApplyResult,
  ChangeSetFile,
  ChangeSetRevertResult,
  ChatMessage,
  DraftEdit,
  FileContentIdentity
} from '../shared/types';
import { getErrorMessage } from '../shared/errors';
import type { DraftDiffService } from './draftDiffService';
import type { DelegatedEditApproval, SafeFileEditor } from './safeFileEditor';
import { SafeFileEditError } from './safeFileEditor';
import type { DraftEditPreflight } from './safeFileEditor';
import { createChangeSet } from './changeSet';
import { ChangeArtifactStore } from './changeArtifactStore';
import { getDraftEditBase, getDraftEditKind, getDraftEditResult } from './draftEdit';
import { getConfiguredPatchSettings } from '../shared/config';
import { isTransientStorageError } from '../shared/storageErrors';

type Translator = (key: string, values?: Record<string, string | number>) => string;
type ChangeSetTraceHandler = (changeSet: ChangeSet, event: Record<string, unknown>) => void;
const MAX_COMPACT_HISTORY_CHANGE_SETS = 500;
const ARTIFACT_GC_IDLE_DELAY_MS = 2_000;
/** Artifact GC walks the whole storage root; a measured pass over a long-lived
 * root cost 88 s and 83k file operations. It therefore runs off the persistence
 * queue, at most once per cooldown, and gives up (deleting nothing) when its scan
 * budget is spent. */
const ARTIFACT_GC_COOLDOWN_MS = 10 * 60 * 1_000;
const ARTIFACT_GC_SCAN_BUDGET_MS = 20_000;
/** Orphan shards are age-gated too: a checkpoint written after this pass took its
 * index snapshot is newer than the snapshot, not an orphan. */
const ARTIFACT_GC_MIN_AGE_MS = 24 * 60 * 60 * 1_000;

export interface ChangeSetOperationProgress {
  changeSetId: string;
  editId: string;
  status: ChangeSetFile['status'];
}

export interface ChangeSetOperationOptions {
  onProgress?: (progress: ChangeSetOperationProgress) => void;
  approvalForEdit?: (edit: DraftEdit) => DelegatedEditApproval;
}

interface ChangeSetIndexEntry {
  id: string;
  sessionId: string;
  kind: 'runtime' | 'history';
  storageFile: string;
  checkpointIds: string[];
  updatedAt: string;
}

interface ChangeSetStorageIndex {
  version: 4;
  entries: ChangeSetIndexEntry[];
}

export interface WebviewChangeSetFile {
  id: string;
  uri: string;
  targetUri?: string;
  label: string;
  action: ChangeSetFile['action'];
  kind?: string;
  reason: string;
  status: ChangeSetFile['status'];

  error?: string;
  checkpointId?: string;
  patchSummary?: { hunkCount: number; baseSha256: string; resultSha256: string; changedBytes: number };
}

export type WebviewChangeSet = Omit<ChangeSet, 'files'> & {
  files: WebviewChangeSetFile[];
};

export interface PendingDeleteTarget {
  id: string;
  uri: string;
  label: string;
}

export class ChangeSetStore {
  private readonly changeSets = new Map<string, ChangeSet>();
  private readonly historicalChangeSets = new Map<string, WebviewChangeSet>();
  private readonly checkpoints = new Map<string, ChangeCheckpoint>();
  private readonly shardedRootUri: vscode.Uri;
  private readonly indexUri: vscode.Uri;
  private readonly runtimeUri: vscode.Uri;
  private readonly historyUri: vscode.Uri;
  private readonly checkpointsUri: vscode.Uri;
  private storageIndex: ChangeSetStorageIndex = { version: 4, entries: [] };
  private readonly artifactStore: ChangeArtifactStore;
  private readonly loadedSessionIds = new Set<string>();
  /** Per-session write tails. A record belongs to exactly one session, so two
   * conversations must never wait on each other's persistence. */
  private readonly sessionPersistence = new Map<string, Promise<void>>();
  private readonly scheduledFlushes = new Set<string>();
  private readonly failedSessions = new Set<string>();
  private readonly retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly retryAttempts = new Map<string, number>();
  /** Digest of the payload last written per record: steady-state writes touch only
   * what changed. */
  private readonly persistedRecordDigests = new Map<string, string>();
  private artifactGcTimer: ReturnType<typeof setTimeout> | undefined;
  private artifactGcQueued = false;
  private artifactGcRunning = false;
  private lastArtifactGcAt = 0;
  private readonly activeEditOperations = new Set<string>();
  /** Last refusal to acquire the project write lease, for diagnostics. */
  private writeLeaseRefusal: AcquireFailReason | undefined;
  private onWriteLeaseRefused?: (sessionId: string, outcome: { reason: AcquireFailReason; holderSessionId?: string }) => void;
  /** Reports drafts that just became terminal by replacement, so the host can
   * drop them from its pending bookkeeping in the same turn. */
  private onDraftSuperseded?: (sessionId: string, editIds: readonly string[], supersedingEditId: string) => void;
  private readonly historyInvalidations = new Map<string, HistoryTruncationScope[]>();
  private initialized = false;

  public constructor(
    private readonly safeFileEditor: SafeFileEditor,
    private readonly diffService: DraftDiffService,
    private readonly sessionStore: ChatSessionStore,
    private readonly globalStorageUri: vscode.Uri,
    private readonly t: Translator,
    private readonly onTraceEvent?: ChangeSetTraceHandler
  ) {
    this.shardedRootUri = vscode.Uri.joinPath(globalStorageUri, 'change-sets', 'v4');
    this.indexUri = vscode.Uri.joinPath(this.shardedRootUri, 'index.json');
    this.runtimeUri = vscode.Uri.joinPath(this.shardedRootUri, 'runtime');
    this.historyUri = vscode.Uri.joinPath(this.shardedRootUri, 'history');
    this.checkpointsUri = vscode.Uri.joinPath(this.shardedRootUri, 'checkpoints');
    this.artifactStore = new ChangeArtifactStore(globalStorageUri);
    this.safeFileEditor.configureArtifactStore?.(this.artifactStore);
  }

  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }
    this.initialized = true;
    diag('change-sets:initialize:begin');
    try {
      const shardedIndex = await this.readShardedIndex(true);
      if (shardedIndex) {
        this.storageIndex = await this.reconcileShardedIndex(shardedIndex);
        await this.loadSession(this.sessionStore.activeSessionId || this.sessionStore.getActiveSession().id);
        await this.reconcileInterruptedFiles();
        this.resolveDuplicateDraftRegistrations();
        this.supersedeStaleDrafts();
        this.scheduleArtifactGarbageCollection();
        return;
      }
      this.scheduleArtifactGarbageCollection();
    } finally { diag('change-sets:initialize:end'); }
  }

  /**
   * Drain one conversation's own writes.
   *
   * Waiting for the queue was not enough: a failed flush removes its error
   * record, so a later barrier used to report success while the records were
   * still only in memory. Every call now triggers a fresh digest-compared
   * flush pass of that conversation's dirty records.
   */
  public async flushPending(sessionId: string): Promise<void> {
    const started = performance.now();
    await this.flushSession(sessionId);
    const elapsed = performance.now() - started;
    if (elapsed > 1_000) diag('change-sets:flush:slow', { ms: Math.round(elapsed), sessionId: sessionId.slice(0, 8) });
  }

  /** Shutdown/startup barrier over every conversation this process knows about. */
  public async flush(): Promise<void> {
    const started = performance.now();
    const sessions = new Set<string>([
      ...this.sessionPersistence.keys(),
      ...this.scheduledFlushes,
      ...this.failedSessions,
      ...[...this.changeSets.values(), ...this.historicalChangeSets.values()].map((changeSet) => changeSet.sessionId)
    ]);
    for (const sessionId of sessions) await this.flushSession(sessionId);
    const elapsed = performance.now() - started;
    if (elapsed > 1_000) diag('change-sets:flush:slow', { ms: Math.round(elapsed), all: true });
  }

  /** Startup/shutdown barrier under its explicit name. */
  public async flushAll(): Promise<void> {
    await this.flush();
  }

  private async flushSession(sessionId: string): Promise<void> {
    const pending = this.sessionPersistence.get(sessionId);
    if (pending) await pending.catch(() => undefined);
    try {
      await this.enqueueSessionPersistence(sessionId, () => this.flushDirtyRecords(sessionId));
      this.failedSessions.delete(sessionId);
      this.clearSessionRetry(sessionId);
    } catch (error) {
      this.failedSessions.add(sessionId);
      throw error;
    }
  }

  public add(changeSet: ChangeSet): ChangeSet | undefined {
    // A checkpoint/model callback can arrive after its branch was replaced.
    // Keep its evidence for audit, but never merge it back into active history.
    const invalidation = this.findHistoryInvalidation(changeSet);
    if (invalidation) changeSet = { ...changeSet, historyInvalidationId: invalidation.id };
    const registeredBefore = this.changeSets.get(changeSet.id) ?? this.historicalChangeSets.get(changeSet.id);
    if (registeredBefore && !hasActiveHistory(registeredBefore)) return undefined;
    this.assertChangeSetArtifactQuota(changeSet);
    const existing = this.findActiveChangeSetForRun(changeSet);
    if (existing) {
      const candidate = cloneChangeSet(existing);
      this.mergeIntoActiveChangeSet(candidate, changeSet);
      this.assertChangeSetArtifactQuota(candidate);
      const result = this.mergeIntoActiveChangeSet(existing, changeSet);
      const mergedIdentity = existing.id !== changeSet.id;
      if (result.changed || mergedIdentity) {
        this.recordTrace(existing, {
          type: 'change_set_merged',
          changeSetId: existing.id,
          incomingChangeSetId: changeSet.id,
          addedEditIds: result.addedEditIds,
          fileCount: existing.fileCount,
          operationSummary: existing.operationSummary
        });
      }
      if (result.changed) {
        this.schedulePersist(existing.sessionId || changeSet.sessionId);
      }
      this.resolveDuplicateDraftRegistrations(existing.sessionId);
      this.supersedeStaleDrafts(existing.sessionId);
      return cloneChangeSet(existing);
    }

    const known = this.collectKnownEditIds(changeSet.id);
    const files = changeSet.files.filter((file) => !known.has(file.id));
    if (!files.length) return undefined;
    const registered = cloneChangeSet({ ...changeSet, files, fileCount: files.length });
    if (registered.sessionId) this.loadedSessionIds.add(registered.sessionId);
    this.changeSets.set(registered.id, registered);
    this.historicalChangeSets.delete(registered.id);
    this.recordTrace(registered, {
      type: 'change_set_registered',
      changeSetId: registered.id,
      fileCount: registered.fileCount,
      operationSummary: registered.operationSummary
    });
    this.resolveDuplicateDraftRegistrations(registered.sessionId);
    this.supersedeStaleDrafts(registered.sessionId);
    this.schedulePersist(registered.sessionId);
    return hasActiveHistory(registered) ? cloneChangeSet(registered) : undefined;
  }

  public addDraftEdits(input: {
    edits: readonly DraftEdit[];
    runId?: string;
    sessionId?: string;
    messageId?: string;
    traceLogUri?: string;
    operationSummary?: string;
  }): ChangeSet | undefined {
    const changeSet = createChangeSet({
      runId: input.runId ?? randomUUID(),
      sessionId: input.sessionId,
      messageId: input.messageId,
      traceLogUri: input.traceLogUri,
      edits: input.edits,
      operationSummary: input.operationSummary
    });
    return changeSet ? this.add(changeSet) : undefined;
  }

  private findActiveChangeSetForRun(changeSet: ChangeSet): ChangeSet | undefined {
    if (!hasActiveHistory(changeSet)) return undefined;
    const byId = this.changeSets.get(changeSet.id);
    if (byId && hasActiveHistory(byId)) {
      return byId;
    }
    return Array.from(this.changeSets.values()).find((existing) => (
      Boolean(changeSet.runId)
      && hasActiveHistory(existing)
      && existing.runId === changeSet.runId
      && existing.sessionId === changeSet.sessionId
      && existing.messageId === changeSet.messageId
    ));
  }

  private collectKnownEditIds(excludedChangeSetId: string): Set<string> {
    return new Set([...this.changeSets.values(), ...this.historicalChangeSets.values()]
      .filter((existing) => existing.id !== excludedChangeSetId)
      .flatMap((existing) => existing.files.map((file) => file.id)));
  }

  private mergeIntoActiveChangeSet(
    target: ChangeSet,
    incoming: ChangeSet
  ): { changed: boolean; addedEditIds: string[] } {
    const knownElsewhere = this.collectKnownEditIds(target.id);
    const targetFilesById = new Map(target.files.map((file) => [file.id, file]));
    const addedEditIds: string[] = [];
    let changed = false;

    for (const incomingFile of incoming.files) {
      const existingFile = targetFilesById.get(incomingFile.id);
      if (existingFile) {
        changed = refreshStoredDraftEdit(existingFile, incomingFile) || changed;
        continue;
      }
      if (knownElsewhere.has(incomingFile.id)) {
        continue;
      }
      const nextFile = { ...incomingFile };
      target.files.push(nextFile);
      targetFilesById.set(nextFile.id, nextFile);
      addedEditIds.push(nextFile.id);
      changed = true;
    }

    if (incoming.operationSummary.trim() && incoming.operationSummary !== target.operationSummary) {
      target.operationSummary = incoming.operationSummary;
      changed = true;
    }
    if (incoming.traceLogUri && incoming.traceLogUri !== target.traceLogUri) {
      target.traceLogUri = incoming.traceLogUri;
      changed = true;
    }
    if (target.fileCount !== target.files.length) {
      target.fileCount = target.files.length;
      changed = true;
    }
    if (changed) {
      this.updateChangeSetStatus(target);
    }
    return { changed, addedEditIds };
  }

  public toWebviewState(sessionId: string): WebviewChangeSet[] {
    const merged = new Map<string, WebviewChangeSet>();
    for (const changeSet of this.historicalChangeSets.values()) {
      merged.set(changeSet.id, cloneWebviewChangeSet(changeSet));
    }
    for (const changeSet of this.changeSets.values()) {
      merged.set(changeSet.id, toWebviewChangeSet(changeSet));
    }
    return Array.from(merged.values())
      .filter((changeSet) => changeSet.sessionId === sessionId && hasActiveHistory(changeSet))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
  }

  public hasPendingForSession(sessionId: string): boolean {
    return Array.from(this.changeSets.values()).some((changeSet) =>
      changeSet.sessionId === sessionId && hasActiveHistory(changeSet) && changeSet.files.some(isApplicable)
    );
  }

  /**
   * Drafts this session holds that became terminal without being written.
   *
   * A replaced draft is neither applicable nor a failed apply, so a host pending
   * list that still names its id would wait forever for work that can never be
   * attempted again. The store only answers which ids are in that state; the
   * host retires them from the durable records it owns.
   */
  public getSupersededEditIds(sessionId: string): string[] {
    // Both stores are consulted: as soon as every file of a ChangeSet is
    // terminal, `compactTerminalChangeSet()` moves it out of the runtime map
    // into the compacted history, and a replaced draft lives in exactly that
    // state. Scanning only the runtime map would lose every retired id.
    return [
      ...Array.from(this.changeSets.values()),
      ...Array.from(this.historicalChangeSets.values())
    ]
      .filter((changeSet) => changeSet.sessionId === sessionId && hasActiveHistory(changeSet))
      .flatMap((changeSet) => changeSet.files
        .filter((file) => file.status === 'superseded')
        .map((file) => file.id));
  }

  /** Whether this session's stored drafts are already visible in memory. */
  public isSessionLoaded(sessionId: string): boolean {
    return this.loadedSessionIds.has(sessionId);
  }

  /**
   * Cheap storage-index answer: this session still owns runtime draft state.
   *
   * Used only to decide whether an unloaded session is worth reading at all. It
   * deliberately says nothing about status (the shard is what holds it), so it
   * must never be read as "a draft is pending".
   */
  public hasStoredRuntimeForSession(sessionId: string): boolean {
    return this.storageIndex.entries.some((entry) => entry.kind === 'runtime' && entry.sessionId === sessionId);
  }


  public async loadSession(sessionId: string): Promise<void> {
    if (!sessionId || this.loadedSessionIds.has(sessionId)) return;
    const entries = this.storageIndex.entries.filter((entry) => entry.sessionId === sessionId);
    // Startup opens a brand-new conversation, which has no stored ChangeSet and
    // therefore cannot have been deleted. Probing its tombstone first meant every
    // launch read `session-deletions/.../deleted/<hash>.json` for a session id
    // generated in memory this launch: pointless I/O, and one misread of that
    // absent record aborted all history recovery. Only a session that actually
    // references stored state is worth a tombstone check.
    if (entries.length && await new SessionDeletionAuthority(this.globalStorageUri).isSessionIdDeleted(sessionId)) return;
    for (const entry of entries) {
      const value = await readJsonFile(entry.kind === 'runtime'
        ? vscode.Uri.joinPath(this.runtimeUri, fileNameForId(entry.id))
        : vscode.Uri.joinPath(this.historyUri, fileNameForId(entry.id)));
      if (!isRecordWithChangeSet(value)) continue;
      if (entry.kind === 'runtime' && isStoredChangeSet(value.changeSet)) {
        const changeSet = normalizeStoredChangeSet(value.changeSet);
        this.changeSets.set(changeSet.id, changeSet);
        const checkpointIds = new Set([
          ...entry.checkpointIds,
          ...changeSet.files.map((file) => file.checkpointId).filter((id): id is string => Boolean(id))
        ]);
        for (const checkpointId of checkpointIds) {
          const checkpointValue = await readJsonFile(vscode.Uri.joinPath(this.checkpointsUri, fileNameForId(checkpointId)));
          if (isRecordWithCheckpoint(checkpointValue) && isStoredCheckpoint(checkpointValue.checkpoint)) {
            this.checkpoints.set(checkpointId, { ...checkpointValue.checkpoint });
          }
        }
      } else if (entry.kind === 'history' && isStoredHistoricalChangeSet(value.changeSet)) {
        this.historicalChangeSets.set(entry.id, cloneWebviewChangeSet(value.changeSet));
      }
    }
    this.loadedSessionIds.add(sessionId);
    await this.reconcileInterruptedFiles(sessionId);
    this.resolveDuplicateDraftRegistrations(sessionId);
    this.supersedeStaleDrafts(sessionId);
    // The shards just loaded are the comparison basis for later writes.
    this.seedRecordDigests();
  }

  public getProtectedSessionIds(): string[] {
    return Array.from(new Set([
      ...this.storageIndex.entries.filter((entry) => entry.kind === 'runtime').map((entry) => entry.sessionId),
      ...Array.from(this.changeSets.values()).filter(requiresRuntimeState).map((changeSet) => changeSet.sessionId)
    ]
      .filter(Boolean)));
  }

  public getLatestChangeSetId(sessionId: string): string | undefined {
    return Array.from(this.changeSets.values())
      .filter((changeSet) => changeSet.sessionId === sessionId && hasActiveHistory(changeSet))
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]?.id;
  }

  public getChangeSetStatus(changeSetId: string): ChangeSet['status'] | undefined {
    const changeSet = this.changeSets.get(changeSetId) ?? this.historicalChangeSets.get(changeSetId);
    return changeSet && hasActiveHistory(changeSet) ? changeSet.status : undefined;
  }

  public hasActiveOperations(sessionId: string): boolean {
    return Array.from(this.changeSets.values()).some(changeSet => changeSet.sessionId === sessionId
      && changeSet.files.some(file => this.activeEditOperations.has(file.id)));
  }

  /** Only full host history is suitable here: a paged Webview is not evidence of deletion. */
  public reconcileHistoryOrigins(sessionId: string, fullMessages: readonly ChatMessage[]): void {
    const messageIds = new Set(fullMessages.map(message => message.id));
    const segmentIds = new Set(fullMessages.map(executionSegmentId).filter((id): id is string => Boolean(id)));
    let changed = false;
    for (const changeSet of [...this.changeSets.values(), ...this.historicalChangeSets.values()]) {
      if (changeSet.sessionId !== sessionId || changeSet.historyInvalidationId) continue;
      const unverified = !changeSet.messageId.startsWith('skill:')
        && !messageIds.has(changeSet.messageId) && !segmentIds.has(changeSet.runId);
      if (Boolean(changeSet.historyOriginUnverified) !== unverified) {
        changeSet.historyOriginUnverified = unverified || undefined;
        changed = true;
      }
    }
    if (changed) this.schedulePersist(sessionId);
  }

  /** Detach origin-owned records without changing the execution facts or journals. */
  public invalidateHistory(scope: HistoryTruncationScope): string[] {
    const affected = [...this.changeSets.values(), ...this.historicalChangeSets.values()]
      .filter(changeSet => changeSet.sessionId === scope.sessionId && isHistoryOriginRemoved(scope, changeSet));
    if (affected.some(changeSet => changeSet.files.some(file => this.activeEditOperations.has(file.id)))) {
      throw new Error('Cannot edit history while a file operation is still running.');
    }
    const scopes = this.historyInvalidations.get(scope.sessionId) ?? [];
    if (!scopes.some(existing => existing.id === scope.id)) {
      scopes.push(structuredClone(scope));
      // Persisted records carry their own permanent membership marker. The
      // recent scopes only fence late callbacks in this extension lifetime.
      if (scopes.length > MAX_COMPACT_HISTORY_CHANGE_SETS) scopes.splice(0, scopes.length - MAX_COMPACT_HISTORY_CHANGE_SETS);
      this.historyInvalidations.set(scope.sessionId, scopes);
    }
    for (const changeSet of affected) {
      if (changeSet.historyInvalidationId) continue;
      changeSet.historyInvalidationId = scope.id;
    }
    // Re-enqueue on an idempotent retry too: the earlier write may have failed
    // after the in-memory marker was installed.
    if (affected.length) this.schedulePersist(scope.sessionId);
    return affected.flatMap(changeSet => [changeSet.id, ...changeSet.files.map(file => file.id)]);
  }

  private findHistoryInvalidation(changeSet: Pick<ChangeSet, 'sessionId' | 'messageId' | 'runId'>): HistoryTruncationScope | undefined {
    return this.historyInvalidations.get(changeSet.sessionId)?.find(scope => isHistoryOriginRemoved(scope, changeSet));
  }

  public getPendingDeleteTargetsForEdit(editId: string): PendingDeleteTarget[] {
    const found = this.findEdit(editId);
    return found && found.edit.action === 'delete' && isApplicable(found.edit)
      ? [toPendingDeleteTarget(found.edit)]
      : [];
  }

  private isUserSkillScaffold(set: ChangeSet, edit: DraftEdit): boolean {
    if (edit.kind !== 'full_text_v1' || edit.action !== 'create') return false;
    const uri = vscode.Uri.parse(edit.uri);
    if (uri.scheme !== 'file' || !isWorkspaceSkillScaffoldPath(uri.fsPath)) return false;
    if (!vscode.workspace.getWorkspaceFolder(uri) && !isUserSkillScaffoldPath(uri.fsPath)) return false;
    const session = this.sessionStore.getActiveSession();
    const origin = session.id === set.sessionId ? session.messages?.find(message => message.id === set.messageId) : undefined;
    // The explicit Create Skill dialog has a host-authored timeline message,
    // unlike a DraftEdit issued by an Agent execution segment. This flag no
    // longer decides writability: inside a workspace folder .agents/skills is an
    // ordinary L1 content write. It only marks the Create Skill origin for the
    // approval and revert path.
    return origin?.role === 'assistant' && origin.contextMeta?.protectedReason === 'draft_edit_result'
      && origin.contextMeta.isProtected === true && !origin.runDetails && !origin.runState && !origin.runCheckpoint && !origin.runCheckpointArchive;
  }

  /** Full current-format payloads retained for checking older refusal records. */
  public findEditEffects(sessionId: string, matches: (edit: DraftEdit) => boolean): DraftEdit[] {
    return [...this.changeSets.values()].filter(set => set.sessionId === sessionId && hasActiveHistory(set))
      .flatMap(set => set.files.filter(matches).map(edit => structuredClone(edit)));
  }

  public getPendingEdit(editId: string): { edit: DraftEdit; runId: string; sessionId: string; skillScaffold?: boolean } | undefined {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit)) return undefined;
    return {
      edit: structuredClone(found.edit),
      runId: found.changeSet.runId,
      sessionId: found.changeSet.sessionId,
      skillScaffold: this.isUserSkillScaffold(found.changeSet, found.edit) || undefined
    };
  }

  /** Owning conversation of an edit, pending or applied, without exposing the edit. */
  public getEditSessionId(editId: string): string | undefined {
    return this.findEdit(editId)?.changeSet.sessionId;
  }

  /** Owning conversation of a ChangeSet; a missing or compacted set answers undefined. */
  public getChangeSetSessionId(changeSetId: string): string | undefined {
    return this.changeSets.get(changeSetId)?.sessionId;
  }

  public getEditUris(editIds: readonly string[]): string[] {
    const requested = new Set(editIds);
    const uris = new Set<string>();
    for (const changeSet of this.changeSets.values()) {
      if (!hasActiveHistory(changeSet)) continue;
      for (const file of changeSet.files) {
        if (!requested.has(file.id)) continue;
        uris.add(file.uri);
        if (file.kind === 'move_v1') uris.add(file.targetUri);
      }
    }
    return [...uris];
  }

  public hasCommandEditCandidates(sessionId: string, segments: ReadonlySet<string>): boolean {
    const matches = (set: ChangeSet | WebviewChangeSet) => set.sessionId === sessionId && segments.has(set.runId)
      && hasActiveHistory(set) && set.files.some(file => file.status !== 'superseded');
    return [...this.changeSets.values()].some(matches)
      || [...this.historicalChangeSets.values()].some(set => !this.changeSets.has(set.id) && matches(set));
  }

  /** Match only task-owned edits to concrete command inputs. An applied journal
   * and current on-disk result are required before the input can be used. */
  public async inspectCommandEditDependencies(sessionId: string, segments: ReadonlySet<string>, targets: ReadonlySet<string>,
    observedEntry?: { uri: string; identity: FileContentIdentity; stat?: string },
    scope: { selectedProjectUri?: string; authorizedUris?: ReadonlySet<string> } = {}): Promise<{
    allowed: boolean; fingerprint: string; dependency?: ApprovalDependency; pendingExternalProof?: true;
  }> {
    type Binding = { setId: string; file: WebviewChangeSetFile; removed: boolean; appliedAt?: string };
    const bindings = new Map<string, { latestProposal: Binding; latestApplied?: Binding }>();
    const bind = (target: string, binding: Binding) => {
      const previous = bindings.get(target)?.latestApplied;
      // Proposals for the same path may be applied in a different order. A
      // later unresolved proposal still needs its own Apply result.
      const latestApplied = binding.appliedAt && (!previous?.appliedAt || binding.appliedAt >= previous.appliedAt) ? binding : previous;
      bindings.set(target, { latestProposal: binding, latestApplied });
    };
    const match = async (value: string): Promise<string | undefined> => {
      const uri = vscode.Uri.parse(value);
      if (uri.scheme !== 'file') return undefined;
      const canonical = await canonicalPath(uri.fsPath).catch(() => undefined);
      const exact = canonical ? vscode.Uri.file(canonical).toString() : value;
      return targets.has(exact) ? exact : targets.has(value) ? value : undefined;
    };
    if (targets.size) {
      for (const set of this.toWebviewState(sessionId)) {
        if (!segments.has(set.runId)) continue;
        for (const file of set.files) {
          if (file.status === 'superseded') continue;
          const appliedAt = file.status === 'applied' && file.checkpointId
            ? this.checkpoints.get(file.checkpointId)?.appliedAt : undefined;
          const source = await match(file.uri);
          if (source) bind(source, { setId: set.id, file, appliedAt, removed: file.action === 'delete' || file.action === 'move' });
          const target = file.targetUri && await match(file.targetUri);
          if (target) bind(target, { setId: set.id, file, appliedAt, removed: false });
        }
      }
    }
    const verified = [];
    const selectedRoot = bindings.size && scope.selectedProjectUri ? await resolveSelectedProjectRoot(scope.selectedProjectUri) : undefined;
    let pendingExternalProof: true | undefined;
    for (const [target, { latestProposal, latestApplied }] of bindings) {
      const { setId, file, removed } = latestProposal.appliedAt && latestApplied ? latestApplied : latestProposal;
      const reject = (reason: string) => ({ allowed: false, fingerprint: '', dependency: { targetId: file.id, label: file.label, reason } });
      if (removed) return reject('A task edit removes the required command input. / 本任务的文件变更移除了命令所需的输入。');
      const live = this.findEdit(file.id);
      const checkpoint = file.checkpointId ? this.checkpoints.get(file.checkpointId) : undefined;
      if (!live || live.changeSet.id !== setId || live.edit.status !== 'applied' || !checkpoint
        || checkpoint.state !== 'applied' || checkpoint.operation !== 'apply' || checkpoint.changeSetId !== setId
        || checkpoint.editId !== file.id || checkpoint.uri !== file.uri || checkpoint.targetUri !== file.targetUri
        || this.activeEditOperations.has(file.id)) {
        return reject('The required file edit has no completed Apply with read-back evidence. / 命令所需的文件变更尚无完成 Apply 并核验落盘的证据。');
      }
      const result = live.edit.kind === 'move_v1' ? live.edit.base : getDraftEditResult(live.edit);
      if (!result || checkpoint.appliedTextHash !== result.sha256 || checkpoint.appliedSizeBytes !== result.sizeBytes) {
        return reject('The applied file identity does not match the required edit. / 已落盘文件的身份与所需变更不匹配。');
      }
      verified.push([target, setId, file.id, checkpoint.id, result.sha256, result.sizeBytes]);
      try {
        const uri = vscode.Uri.parse(file.targetUri ?? file.uri);
        const metadata = await inspectDraftEditTarget(uri, false, this.isUserSkillScaffold(live.changeSet, live.edit));
        assertCleanDraftEditTarget(uri, 'The required command input has unsaved changes. / 命令所需的输入包含未保存的修改。', metadata.canonical);
        const source = file.targetUri ? await inspectDraftEditTarget(vscode.Uri.parse(file.uri), true) : undefined;
        if (source?.fileIdentity) return reject('The source of the required move changed after Apply. / 所需移动的源文件在 Apply 后发生变化。');
        const canonicalUri = vscode.Uri.file(metadata.canonical).toString();
        const fileIdentity = metadata.fileIdentity;
        if (!fileIdentity || fileIdentity[3] !== result.sizeBytes) {
          return reject('The required command input changed after Apply. / 命令所需的输入在 Apply 后发生变化。');
        }
        const local = metadata.root && (!scope.selectedProjectUri || selectedRoot && isPathInside(selectedRoot, metadata.canonical));
        if (!local && !scope.authorizedUris?.has(canonicalUri)) {
          // The old Apply grant does not authorize reading current external bytes.
          pendingExternalProof = true;
          continue;
        }
        if (!vscode.workspace.isTrusted) return reject('The workspace is no longer trusted. / 工作区已不受信任。');
        const stat = [fileIdentity[0], fileIdentity[1], ...fileIdentity.slice(3)].join(':');
        const verifiedResult = observedEntry?.uri === canonicalUri && observedEntry.stat === stat
          ? observedEntry.identity.sha256 === result.sha256 && observedEntry.identity.sizeBytes === result.sizeBytes
          : await this.safeFileEditor.matchesAppliedFileIdentity(vscode.Uri.parse(canonicalUri), result, stat);
        if (!verifiedResult || this.checkpoints.get(checkpoint.id) !== checkpoint || this.activeEditOperations.has(file.id)
          || live.edit.status !== 'applied' || !hasActiveHistory(live.changeSet)) {
          return reject('The required command input changed after Apply. / 命令所需的输入在 Apply 后发生变化。');
        }
      } catch {
        return reject('The required command input could not be verified after Apply. / 无法核实命令所需输入在 Apply 后的状态。');
      }
    }
    return { allowed: true, pendingExternalProof, fingerprint: createHash('sha256').update(JSON.stringify(verified)).digest('hex') };
  }

  public getChangeSetEditUris(changeSetId: string): string[] {
    const changeSet = this.changeSets.get(changeSetId);
    if (!changeSet || !hasActiveHistory(changeSet)) return [];
    const uris = new Set<string>();
    for (const file of changeSet.files) {
      uris.add(file.uri);
      if (file.kind === 'move_v1') uris.add(file.targetUri);
    }
    return [...uris];
  }

  public async preflightEdit(editId: string, approval?: DelegatedEditApproval): Promise<DraftEditPreflight> {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit)) throw new Error('Pending DraftEdit was not found.');
    if (found.changeSet.sessionId) await new SessionDeletionAuthority(this.globalStorageUri).assertSessionIdWritable(found.changeSet.sessionId);
    return await this.safeFileEditor.preflightDraftEdit(found.edit, approval);
  }

  public async preflightEditOutput(editId: string, scanSensitive = false): Promise<void> {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit)) throw new Error('Pending DraftEdit was not found.');
    if (found.changeSet.sessionId) await new SessionDeletionAuthority(this.globalStorageUri).assertSessionIdWritable(found.changeSet.sessionId);
    await this.safeFileEditor.preflightDraftEditOutput(found.edit, scanSensitive);
  }


  public getPendingDeleteTargetsForChangeSet(changeSetId: string): PendingDeleteTarget[] {
    const changeSet = this.changeSets.get(changeSetId);
    return changeSet && hasActiveHistory(changeSet)
      ? changeSet.files
        .filter((file) => file.action === 'delete' && isApplicable(file))
        .map(toPendingDeleteTarget)
      : [];
  }

  public isChangeSetFullyApplied(changeSetId: string): boolean {
    const changeSet = this.changeSets.get(changeSetId);
    return !!changeSet && hasActiveHistory(changeSet) && Boolean(changeSet.files.length) && changeSet?.files.every((file) => file.status === 'applied') === true;
  }

  public async openDiff(editId: string): Promise<boolean> {
    const found = this.findEdit(editId);
    if (!found) {
      return false;
    }
    const checkpoint = found.edit.checkpointId
      ? this.checkpoints.get(found.edit.checkpointId)
      : undefined;
    await this.diffService.openDiff(found.edit, checkpoint);
    return true;
  }

  public async openEditFile(editId: string): Promise<boolean> {
    const found = this.findEdit(editId);
    if (!found) {
      return false;
    }
    const uri = vscode.Uri.parse(found.edit.uri);
    if (!vscode.workspace.getWorkspaceFolder(uri)) {
      throw new Error(this.t('cannotOpenDraftEditOutsideWorkspace', { label: found.edit.label }));
    }
    try {
      await vscode.workspace.fs.stat(uri);
    } catch {
      throw new Error(this.t('draftEditFileNotFound', { label: found.edit.label }));
    }
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(document, { preview: true });
    return true;
  }

  public async applyEdit(
    editId: string,
    approval?: DelegatedEditApproval,
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetApplyResult | undefined> {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit)) {
      return undefined;
    }
    // The lease is a batch claim: acquired before the first file write and
    // released only after the whole batch and its journal are durable. The gate
    // is re-checked inside the claim because the gate itself now reads the lease:
    // checking it first would deadlock against the claim it is meant to guard.
    const result = await this.withProjectWriteLease(found.changeSet.sessionId, `edits:${found.changeSet.id}`,
      async () => {
        assertWriteAuthorized(found.changeSet.sessionId, 'edit');
        return this.applyFiles(found.changeSet, [found.edit], approval, options);
      });
    if (!result.ran) return undefined;
    if (result.value.appliedEditIds.length) {
      await this.recordAppliedResult(found.changeSet, result.value).catch(() => undefined);
    }
    return result.value;
  }

  public async applyAll(
    changeSetId: string,
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetApplyResult | undefined> {
    const changeSet = this.changeSets.get(changeSetId);
    if (!changeSet || !hasActiveHistory(changeSet)) {
      return undefined;
    }
    const files = changeSet.files.filter(isApplicable);
    if (!files.length) {
      return undefined;
    }
    // Claim first, then verify: the gate is lease-aware, so checking it before the
    // claim would refuse every write that the claim is about to authorize.
    const result = await this.withProjectWriteLease(changeSet.sessionId, `edits:${changeSet.id}`,
      async () => {
        assertWriteAuthorized(changeSet.sessionId, 'edit');
        return this.applyFiles(changeSet, files, undefined, options);
      });
    if (!result.ran) return undefined;
    if (result.value.appliedEditIds.length) {
      await this.recordAppliedResult(changeSet, result.value).catch(() => undefined);
    }
    return result.value;
  }

  /**
   * Run one file batch while holding the project write lease.
   *
   * A refusal runs nothing: the caller sees `undefined` and the refused lease is
   * reported to the UI. Drafts themselves are never guarded, so a session may
   * always prepare proposals while another session is writing.
   */
  private async withProjectWriteLease<T>(
    sessionId: string | undefined,
    batchId: string,
    work: () => Promise<T>
  ): Promise<{ ran: true; value: T } | { ran: false }> {
    if (!sessionId) return { ran: true, value: await work() };
    const outcome = await withWriteLease({ sessionId, purpose: 'edit', batchId }, work);
    if (outcome.ran) return outcome;
    this.writeLeaseRefusal = outcome.outcome.reason;
    this.onWriteLeaseRefused?.(sessionId, outcome.outcome);
    return { ran: false };
  }

  /** Report a refused write so the host can name the holder. */
  public setWriteLeaseRefusalHandler(
    handler: (sessionId: string, outcome: { reason: AcquireFailReason; holderSessionId?: string }) => void
  ): void {
    this.onWriteLeaseRefused = handler;
  }

  /**
   * Report drafts that became terminal without being applied or discarded.
   *
   * A superseded sibling is neither applicable nor written, so a host that kept
   * its id in a pending list would wait forever for a draft that can never be
   * attempted again. The handler lets the host retire those ids as they happen.
   */
  public setDraftSupersededHandler(
    handler: (sessionId: string, editIds: readonly string[], supersedingEditId: string) => void
  ): void {
    this.onDraftSuperseded = handler;
  }

  /** Last refusal reason, for diagnostics. */
  public get lastWriteLeaseRefusal(): AcquireFailReason | undefined {
    return this.writeLeaseRefusal;
  }

  /**
   * Mark a conflicted draft as blocked after its one regeneration also failed.
   *
   * The draft stays pending in the store (so the user still sees the card and can
   * act on it) but carries the conflict reason, which is what tells the UI and the
   * automatic pass to stop retrying it.
   */
  public markEditBlockedByConflict(editId: string, reason: string): boolean {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit)) return false;
    found.edit.error = reason;
    this.recordTrace(found.changeSet, {
      type: 'change_set_file_discarded',
      changeSetId: found.changeSet.id,
      editId: found.edit.id,
      label: found.edit.label
    });
    this.schedulePersist(found.changeSet.sessionId);
    return true;
  }

  public discardEdit(editId: string, automaticStopReason?: string): boolean {
    const found = this.findEdit(editId);
    if (!found || !isApplicable(found.edit) || this.activeEditOperations.has(found.edit.id)
      || (automaticStopReason && found.edit.status !== 'pending')) {
      return false;
    }
    found.edit.status = 'discarded';
    found.edit.error = automaticStopReason;
    this.updateChangeSetStatus(found.changeSet);
    this.recordTrace(found.changeSet, {
      type: 'change_set_file_discarded',
      changeSetId: found.changeSet.id,
      editId: found.edit.id,
      label: found.edit.label
    });
    this.compactTerminalChangeSet(found.changeSet);
    this.schedulePersist(found.changeSet.sessionId);
    return true;
  }

  public discardAll(changeSetId: string): boolean {
    const changeSet = this.changeSets.get(changeSetId);
    if (!changeSet || !hasActiveHistory(changeSet)) {
      return false;
    }
    if (changeSet.files.some((file) => isApplicable(file) && this.activeEditOperations.has(file.id))) {
      return false;
    }
    let changed = false;
    for (const file of changeSet.files) {
      if (!isApplicable(file)) {
        continue;
      }
      file.status = 'discarded';
      file.error = undefined;
      changed = true;
    }
    if (!changed) {
      return false;
    }
    this.updateChangeSetStatus(changeSet);
    this.recordTrace(changeSet, {
      type: 'change_set_discarded',
      changeSetId: changeSet.id
    });
    this.compactTerminalChangeSet(changeSet);
    this.schedulePersist(changeSet.sessionId);
    return true;
  }

  public async revertEdit(
    editId: string,
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetRevertResult | undefined> {
    const found = this.findEdit(editId);
    if (!found || !isRevertible(found.edit)) {
      return undefined;
    }
    const result = await this.revertFiles(found.changeSet, [found.edit], options);
    if (result.revertedEditIds.length) {
      await this.recordRevertedResult(found.changeSet, result).catch(() => undefined);
    }
    return result;
  }

  public async revertAll(
    changeSetId: string,
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetRevertResult | undefined> {
    const changeSet = this.changeSets.get(changeSetId);
    if (!changeSet || !hasActiveHistory(changeSet)) {
      return undefined;
    }
    const files = changeSet.files.filter(isRevertible).reverse();
    if (!files.length) {
      return undefined;
    }
    const result = await this.revertFiles(changeSet, files, options);
    if (result.revertedEditIds.length) {
      await this.recordRevertedResult(changeSet, result).catch(() => undefined);
    }
    return result;
  }

  public async deleteSession(sessionId: string): Promise<void> {
    if ([...this.changeSets.values()].some(changeSet => changeSet.sessionId === sessionId
      && changeSet.files.some(file => this.activeEditOperations.has(file.id)))) throw new Error('Session file operation is still in use.');
    this.clearSession(sessionId);
    await this.flushPending(sessionId);
    await deleteStoredChangeSetsForSession(this.globalStorageUri, sessionId);
    this.storageIndex.entries = this.storageIndex.entries.filter(entry => entry.sessionId !== sessionId);
  }

  public clearSession(sessionId: string): void {
    this.historyInvalidations.delete(sessionId);
    if (sessionId) this.loadedSessionIds.add(sessionId);
    for (const [changeSetId, changeSet] of this.changeSets) {
      if (changeSet.sessionId !== sessionId) {
        continue;
      }
      this.changeSets.delete(changeSetId);
      this.historicalChangeSets.delete(changeSetId);
      for (const file of changeSet.files) {
        if (file.checkpointId) {
          this.checkpoints.delete(file.checkpointId);
        }
      }
    }
    for (const [changeSetId, changeSet] of this.historicalChangeSets) {
      if (changeSet.sessionId === sessionId) {
        this.historicalChangeSets.delete(changeSetId);
      }
    }
    this.schedulePersist(sessionId);
    this.scheduleArtifactGarbageCollection();
  }

  public discardPendingForSession(sessionId: string): void {
    let changed = false;
    for (const changeSet of this.changeSets.values()) {
      if (changeSet.sessionId !== sessionId || !hasActiveHistory(changeSet)) {
        continue;
      }
      let changeSetChanged = false;
      for (const file of changeSet.files) {
        if (!isApplicable(file)) {
          continue;
        }
        file.status = 'discarded';
        file.error = undefined;
        changed = true;
        changeSetChanged = true;
      }
      this.updateChangeSetStatus(changeSet);
      if (changeSetChanged) {
        this.recordTrace(changeSet, {
          type: 'change_set_discarded',
          changeSetId: changeSet.id
        });
        this.compactTerminalChangeSet(changeSet);
      }
    }
    if (changed) {
      this.schedulePersist(sessionId);
    }
  }

  public clear(): void {
    this.historyInvalidations.clear();
    for (const entry of this.storageIndex.entries) this.loadedSessionIds.add(entry.sessionId);
    this.changeSets.clear();
    this.historicalChangeSets.clear();
    this.checkpoints.clear();
    this.schedulePersist();
    this.scheduleArtifactGarbageCollection();
  }

  private async applyFiles(
    changeSet: ChangeSet,
    files: ChangeSetFile[],
    approval?: DelegatedEditApproval,
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetApplyResult> {
    const appliedEditIds: string[] = [];
    const failed: ChangeSetApplyFailure[] = [];
    const acquiredEditIds = new Set<string>();
    for (const file of files) {
      if (!this.activeEditOperations.has(file.id)) {
        this.activeEditOperations.add(file.id);
        acquiredEditIds.add(file.id);
      }
    }
    // The project write gate is synchronous by contract: settle admission before
    // any await so a rejected batch never starts a single file operation.
    if (changeSet.sessionId) assertWriteAuthorized(changeSet.sessionId, 'edit');
    try {
      // Deletion admission is a read, not a lease. Holding a cross-process use
      // record across the whole batch charged every other writer of this session
      // (message saves, usage ledger, evidence, traces) a file-lock round trip
      // per write, and a competing caller that waited on the session gate for
      // 30 s reported "Storage gate is busy" on an unrelated ChangeSet file.
      // Per-edit state is journaled instead: a deletion that lands after this
      // point is what reclaim walks over. Requiring the tombstone to stay absent
      // for the whole batch would not make that safer, only later: every recycled
      // store (evidence, subagent results, traces, usage, command runs) has its
      // own last writer, so a lease on any one of them cannot close this window.
      // The recycler therefore settles this store's own shards by their recorded
      // status before removing anything.
      const assertAdmission = async (): Promise<void> => {
        if (changeSet.sessionId) await new SessionDeletionAuthority(this.globalStorageUri).assertSessionIdWritable(changeSet.sessionId);
      };
      for (const file of files) {
        if (!acquiredEditIds.has(file.id)) {
          failed.push({ editId: file.id, label: file.label, error: 'This DraftEdit is already being applied.' });
          continue;
        }
        try {
          await assertAdmission();
          let fileApproval = approval ?? options.approvalForEdit?.(file);
          if (this.isUserSkillScaffold(changeSet, file)) {
            fileApproval = { authorizedUri: file.uri, isAuthorized: () => vscode.workspace.isTrusted,
              ...fileApproval, skillScaffold: true };
          }

          const checkpoint = await this.safeFileEditor.applyDraftEdit(file, changeSet.id, fileApproval, {
            persist: async (next) => {
              this.assertChangeSetArtifactQuota(changeSet, next);
              this.checkpoints.set(next.id, { ...next });
              file.checkpointId = next.id;
              file.status = next.state === 'prepared' ? 'prepared'
                : next.state === 'applying' ? 'applying'
                  : next.state === 'applied' ? 'applied'
                    : next.state === 'interrupted' ? 'interrupted'
                      : 'uncertain';
              this.updateChangeSetStatus(changeSet);
              await this.persistJournalIncremental(changeSet, next);
              options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
            }
          });
          this.checkpoints.set(checkpoint.id, checkpoint);
          file.checkpointId = checkpoint.id;
          file.status = 'applied';
          file.error = undefined;
          appliedEditIds.push(file.id);
          options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
        } catch (error) {
          const message = getErrorMessage(error);
          const interruptedCheckpoint = error instanceof SafeFileEditError ? error.checkpoint : undefined;
          if (interruptedCheckpoint) {
            this.checkpoints.set(interruptedCheckpoint.id, interruptedCheckpoint);
            file.checkpointId = interruptedCheckpoint.id;
          }
          file.status = interruptedCheckpoint?.state === 'uncertain' ? 'uncertain'
            : interruptedCheckpoint?.state === 'interrupted' ? 'interrupted'
              : 'apply_failed';
          file.error = message;
          // A conflict with the file on disk is retryable with a fresh draft;
          // every other failure is a refusal that a retry cannot fix.
          const conflict = conflictOf(error);
          failed.push({
            editId: file.id,
            label: file.label,
            error: message,
            ...(conflict ? {
              conflict: {
                code: conflict.code,
                uri: conflict.uri,
                ...(conflict.expected?.sha256 ? { expectedSha256: conflict.expected.sha256 } : {}),
                ...(conflict.actual?.sha256 ? { actualSha256: conflict.actual.sha256 } : {})
              }
            } : {})
          });
          options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
        } finally {
          this.activeEditOperations.delete(file.id);
        }
      }
      const result: ChangeSetApplyResult = {
        changeSetId: changeSet.id,
        attempted: files.length,
        appliedEditIds,
        failed,
        completedAt: new Date().toISOString()
      };
      changeSet.lastApplyResult = result;
      this.updateChangeSetStatus(changeSet);
      this.supersedeStaleDrafts(changeSet.sessionId);
      this.recordTrace(changeSet, {
        type: 'change_set_apply_result',
        result
      });
      await this.persistRuntimeChangeSetIncremental(changeSet);
      return result;
    } finally {
      for (const id of acquiredEditIds) this.activeEditOperations.delete(id);
    }
  }

  private async revertFiles(
    changeSet: ChangeSet,
    files: ChangeSetFile[],
    options: ChangeSetOperationOptions = {}
  ): Promise<ChangeSetRevertResult> {
    const revertedEditIds: string[] = [];
    const failed: ChangeSetApplyFailure[] = [];
    const acquiredEditIds = new Set<string>();
    for (const file of files) {
      if (!this.activeEditOperations.has(file.id)) {
        this.activeEditOperations.add(file.id);
        acquiredEditIds.add(file.id);
      }
    }
    if (changeSet.sessionId) assertWriteAuthorized(changeSet.sessionId, 'edit');
    try {
      // Same rule as apply: the project write gate admits the batch, and the
      // session tombstone is checked here instead of holding a cross-process
      // use lease that blocks every other writer of this session.
      if (changeSet.sessionId) await new SessionDeletionAuthority(this.globalStorageUri).assertSessionIdWritable(changeSet.sessionId);
      for (const file of files) {
        if (!acquiredEditIds.has(file.id)) {
          failed.push({ editId: file.id, label: file.label, error: 'This DraftEdit is already being changed.' });
          continue;
        }
        const checkpoint = file.checkpointId ? this.checkpoints.get(file.checkpointId) : undefined;
        if (!checkpoint) {
          const error = this.t('changeCheckpointUnavailable', { label: file.label });
          file.status = 'revert_failed';
          file.error = error;
          failed.push({ editId: file.id, label: file.label, error });
          options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
          this.activeEditOperations.delete(file.id);
          continue;
        }
        try {
          const revertedCheckpoint = await this.safeFileEditor.revertCheckpoint(checkpoint, {
            persist: async (next) => {
              this.checkpoints.set(next.id, { ...next });
              file.status = next.state === 'reverted' ? 'reverted'
                : next.state === 'uncertain' ? 'uncertain'
                  : next.state === 'interrupted' ? 'interrupted'
                    : 'applying';
              this.updateChangeSetStatus(changeSet);
              await this.persistJournalIncremental(changeSet, next);
              options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
            }
          }, this.isUserSkillScaffold(changeSet, file));
          this.checkpoints.set(revertedCheckpoint.id, revertedCheckpoint);
          file.status = 'reverted';
          file.error = undefined;
          revertedEditIds.push(file.id);
          options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
        } catch (error) {
          const message = getErrorMessage(error);
          const interruptedCheckpoint = error instanceof SafeFileEditError ? error.checkpoint : undefined;
          if (interruptedCheckpoint) {
            this.checkpoints.set(interruptedCheckpoint.id, interruptedCheckpoint);
            file.checkpointId = interruptedCheckpoint.id;
          }
          file.status = interruptedCheckpoint?.state === 'uncertain' ? 'uncertain'
            : interruptedCheckpoint?.state === 'interrupted' ? 'interrupted'
              : 'revert_failed';
          file.error = message;
          failed.push({ editId: file.id, label: file.label, error: message });
          options.onProgress?.({ changeSetId: changeSet.id, editId: file.id, status: file.status });
        } finally {
          this.activeEditOperations.delete(file.id);
        }
      }
      const result: ChangeSetRevertResult = {
        changeSetId: changeSet.id,
        attempted: files.length,
        revertedEditIds,
        failed,
        completedAt: new Date().toISOString()
      };
      this.updateChangeSetStatus(changeSet);
      this.recordTrace(changeSet, {
        type: 'change_set_revert_result',
        result
      });
      const remainsRuntime = requiresRuntimeState(changeSet);
      this.compactTerminalChangeSet(changeSet);
      if (remainsRuntime) {
        await this.persistRuntimeChangeSetIncremental(changeSet);
      } else {
        await this.persistTerminalHistoryIncremental(changeSet);
      }
      return result;
    } finally {
      for (const id of acquiredEditIds) this.activeEditOperations.delete(id);
    }
  }

  private async recordAppliedResult(changeSet: ChangeSet, result: ChangeSetApplyResult): Promise<void> {
    const session = this.sessionStore.getActiveSession();
    if (session.id !== changeSet.sessionId) {
      return;
    }
    session.messages.push({
      id: randomUUID(),
      role: 'assistant',
      content: result.failed.length
        ? this.t('changeSetAppliedPartial', {
            applied: result.appliedEditIds.length,
            failed: result.failed.length
          })
        : this.t('changeSetApplied', { count: result.appliedEditIds.length }),
      createdAt: new Date().toISOString(),
      contextMeta: {
        isProtected: true,
        protectedReason: 'draft_edit_result'
      }
    });
    session.updatedAt = new Date().toISOString();
    await this.sessionStore.persist();
  }

  private async recordRevertedResult(changeSet: ChangeSet, result: ChangeSetRevertResult): Promise<void> {
    const session = this.sessionStore.getActiveSession();
    if (session.id !== changeSet.sessionId) {
      return;
    }
    session.messages.push({
      id: randomUUID(),
      role: 'assistant',
      content: result.failed.length
        ? this.t('changeSetRevertedPartial', {
            reverted: result.revertedEditIds.length,
            failed: result.failed.length
          })
        : this.t('changeSetReverted', { count: result.revertedEditIds.length }),
      createdAt: new Date().toISOString(),
      contextMeta: {
        isProtected: true,
        protectedReason: 'draft_edit_result'
      }
    });
    session.updatedAt = new Date().toISOString();
    await this.sessionStore.persist();
  }

  private updateChangeSetStatus(changeSet: ChangeSet): void {
    const statuses = changeSet.files.map((file) => file.status);
    const isInactive = (status: ChangeSetFile['status']) => status === 'discarded' || status === 'superseded';
    if (statuses.every(isInactive)) {
      changeSet.status = statuses.some((status) => status === 'superseded') ? 'superseded' : 'discarded';
    } else if (statuses.some((status) => status === 'uncertain' || status === 'prepared' || status === 'applying')) {
      changeSet.status = 'uncertain';
    } else if (statuses.every((status) => status === 'reverted' || isInactive(status))) {
      changeSet.status = 'reverted';
    } else if (statuses.every((status) => status === 'applied' || isInactive(status))) {
      changeSet.status = 'applied';
    } else if (statuses.some((status) => status === 'apply_failed' || status === 'revert_failed')) {
      changeSet.status = 'partially_failed';
    } else if (statuses.some((status) => status === 'applied' || status === 'reverted')) {
      changeSet.status = 'partially_applied';
    } else {
      changeSet.status = 'pending';
    }
    changeSet.updatedAt = new Date().toISOString();
  }

  /**
   * Invariant: one applicable DraftEdit per session, URI and base identity.
   *
   * A logical task spans several runs — a continuation, a repair round, a
   * conflict rebuild, a checkpoint re-registration after recovery — and each run
   * mints its own DraftEdit ids. The same file can therefore arrive again on the
   * same base. Keeping both left two cards where only one could ever reach the
   * disk, and the loser was then destroyed after the fact with no path back. The
   * newcomer is the newer intent for that base, so it wins here and the
   * incumbent becomes terminal immediately, with the reason recorded.
   */
  private resolveDuplicateDraftRegistrations(sessionId?: string): boolean {
    const groups = new Map<string, Array<{ changeSet: ChangeSet; file: ChangeSetFile }>>();
    for (const changeSet of this.changeSets.values()) {
      if (!hasActiveHistory(changeSet)) continue;
      if (sessionId && changeSet.sessionId !== sessionId) continue;
      for (const file of changeSet.files) {
        if (!isApplicable(file) || this.activeEditOperations.has(file.id)) continue;
        const key = draftSiblingKey(changeSet.sessionId, file);
        if (!key) continue;
        const entries = groups.get(key) ?? [];
        entries.push({ changeSet, file });
        groups.set(key, entries);
      }
    }

    const changed = new Map<ChangeSet, Array<{ editId: string; supersedingEditId: string }>>();
    for (const entries of groups.values()) {
      if (entries.length < 2) continue;
      const ordered = [...entries].sort((left, right) => (
        compareDraftRegistration(left.changeSet, right.changeSet)
      ));
      const winner = ordered[ordered.length - 1];
      for (const entry of ordered.slice(0, -1)) {
        entry.file.status = 'superseded';
        entry.file.error = this.t('changeFileSupersededByNewerReason');
        const list = changed.get(entry.changeSet) ?? [];
        list.push({ editId: entry.file.id, supersedingEditId: winner.file.id });
        changed.set(entry.changeSet, list);
      }
    }
    return this.completeSupersededDrafts(changed, sessionId);
  }

  /**
   * Two drafts for the same URI and the same base identity are alternatives,
   * not sequential edits. Once either one is applied, every still-applicable
   * sibling is guaranteed to fail its baseline check and must stop presenting
   * an Apply action.
   *
   * A sibling is only an alternative while its own base is still the base the
   * applied draft started from *and* it was registered no later than that
   * apply. A draft prepared after the write is a follow-up on the new content —
   * merely landing on a previously seen hash does not make it stale.
   */
  private supersedeStaleDrafts(sessionId?: string): boolean {
    const applied = Array.from(this.changeSets.values())
      .filter(hasActiveHistory)
      .filter((changeSet) => !sessionId || changeSet.sessionId === sessionId)
      .flatMap((changeSet) => changeSet.files
        .filter((file) => file.status === 'applied')
        .map((file) => ({ changeSet, file })));
    if (!applied.length) return false;

    const changed = new Map<ChangeSet, Array<{ editId: string; supersedingEditId: string }>>();
    for (const changeSet of this.changeSets.values()) {
      if (!hasActiveHistory(changeSet)) continue;
      if (sessionId && changeSet.sessionId !== sessionId) continue;
      for (const file of changeSet.files) {
        if (!isApplicable(file) || this.activeEditOperations.has(file.id)) continue;
        const winner = applied.find((candidate) => candidate.changeSet.sessionId === changeSet.sessionId
          && candidate.file.id !== file.id
          && sharesDraftBase(candidate.file, file)
          && draftRegisteredAt(changeSet) <= appliedAtOf(this.checkpoints, candidate));
        if (!winner) continue;
        file.status = 'superseded';
        file.error = this.t('changeFileSupersededReason');
        const entries = changed.get(changeSet) ?? [];
        entries.push({ editId: file.id, supersedingEditId: winner.file.id });
        changed.set(changeSet, entries);
      }
    }
    return this.completeSupersededDrafts(changed, sessionId);
  }

  /** Turn one batch of replacement decisions into status, audit and a durable write. */
  private completeSupersededDrafts(
    changed: Map<ChangeSet, Array<{ editId: string; supersedingEditId: string }>>,
    sessionId?: string
  ): boolean {
    const sessionIds = new Set<string>();
    for (const [changeSet, entries] of changed) {
      this.updateChangeSetStatus(changeSet);
      this.recordTrace(changeSet, {
        type: 'change_set_files_superseded',
        changeSetId: changeSet.id,
        files: entries
      });
      this.compactTerminalChangeSet(changeSet);
      if (changeSet.sessionId) sessionIds.add(changeSet.sessionId);
      this.onDraftSuperseded?.(changeSet.sessionId, entries.map((entry) => entry.editId),
        entries[entries.length - 1].supersedingEditId);
    }
    if (!changed.size) return false;
    if (sessionId) this.schedulePersist(sessionId);
    else if (sessionIds.size) for (const id of sessionIds) this.schedulePersist(id);
    else this.schedulePersist();
    return true;
  }

  private findEdit(editId: string): { changeSet: ChangeSet; edit: ChangeSetFile } | undefined {
    for (const changeSet of this.changeSets.values()) {
      if (!hasActiveHistory(changeSet)) continue;
      const edit = changeSet.files.find((file) => file.id === editId);
      if (edit) {
        return { changeSet, edit };
      }
    }
    return undefined;
  }

  private recordTrace(changeSet: ChangeSet, event: Record<string, unknown>): void {
    this.onTraceEvent?.(cloneChangeSet(changeSet), event);
  }

  private compactTerminalChangeSet(changeSet: ChangeSet): void {
    if (requiresRuntimeState(changeSet)) {
      return;
    }
    this.historicalChangeSets.set(changeSet.id, toWebviewChangeSet(changeSet));
    this.changeSets.delete(changeSet.id);
    for (const file of changeSet.files) {
      if (file.checkpointId) {
        this.checkpoints.delete(file.checkpointId);
      }
    }
    this.scheduleArtifactGarbageCollection();
  }

  /**
   * Queue a digest-compared write for one conversation. Without a session the
   * call conservatively marks every record currently in memory.
   */
  private schedulePersist(sessionId?: string): void {
    if (sessionId === undefined) {
      for (const changeSet of this.changeSets.values()) this.schedulePersist(changeSet.sessionId);
      for (const changeSet of this.historicalChangeSets.values()) this.schedulePersist(changeSet.sessionId);
      for (const failed of this.failedSessions) this.schedulePersist(failed);
      return;
    }
    if (this.scheduledFlushes.has(sessionId)) return;
    this.scheduledFlushes.add(sessionId);
    void this.enqueueSessionPersistence(sessionId, async () => {
      this.scheduledFlushes.delete(sessionId);
      await this.flushDirtyRecords(sessionId);
      this.failedSessions.delete(sessionId);
      this.clearSessionRetry(sessionId);
    }).catch((error: unknown) => {
      this.failedSessions.add(sessionId);
      this.scheduleSessionRetry(sessionId, error);
      diag('change-sets:persist-failed', {
        sessionId: sessionId.slice(0, 8),
        message: error instanceof Error ? error.message : String(error)
      });
    });
  }

  private async persistShardedNow(sessionId?: string): Promise<void> {
    if (sessionId !== undefined) {
      await this.enqueueSessionPersistence(sessionId, () => this.flushDirtyRecords(sessionId));
      return;
    }
    const sessions = new Set([...this.changeSets.values(), ...this.historicalChangeSets.values()]
      .map((changeSet) => changeSet.sessionId));
    for (const owner of sessions) await this.enqueueSessionPersistence(owner, () => this.flushDirtyRecords(owner));
  }

  /**
   * Steady state writes only the records whose payload changed.
   *
   * `writeShardedSnapshot` rewrites every runtime, history and checkpoint shard
   * (416 files on the measured store) for a single edit; it is now reserved for
   * startup repair. The snapshot capture stays because it owns the in-memory
   * history trimming, but nothing reaches the disk unless its bytes differ from
   * what this process last wrote.
   */
  private async flushDirtyRecords(sessionId?: string): Promise<void> {
    const snapshot = this.captureShardedSnapshot(sessionId);
    const checkpointById = new Map(snapshot.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint]));
    const written: Array<{ id: string; digest: string }> = [];
    const indexEntries: ChangeSetIndexEntry[] = [];
    for (const changeSet of snapshot.changeSets) {
      const checkpoints = changeSet.files
        .map((file) => file.checkpointId ? checkpointById.get(file.checkpointId) : undefined)
        .filter((checkpoint): checkpoint is ChangeCheckpoint => Boolean(checkpoint));
      const digest = recordDigest(changeSet, checkpoints);
      if (this.persistedRecordDigests.get(changeSet.id) === digest) continue;
      if (await this.isSessionTombstoned(changeSet)) {
        // A committed tombstone is authoritative and permanent; the record is
        // gone, so there is nothing left to write and no reason to recheck it.
        this.persistedRecordDigests.set(changeSet.id, digest);
        continue;
      }
      const entry = await this.writeRuntimeRecord(changeSet, checkpoints);
      if (entry) indexEntries.push(entry);
      written.push({ id: changeSet.id, digest });
    }
    for (const changeSet of snapshot.history) {
      const digest = recordDigest(changeSet, []);
      if (this.persistedRecordDigests.get(changeSet.id) === digest) continue;
      if (await this.isSessionTombstoned(changeSet)) {
        this.persistedRecordDigests.set(changeSet.id, digest);
        continue;
      }
      const entry = await this.writeHistoryRecord(changeSet);
      if (entry) indexEntries.push(entry);
      written.push({ id: changeSet.id, digest });
    }
    // Records are durable before their index links. If the index write fails,
    // none of the digests are committed, so the next flush retries both.
    if (indexEntries.length) await this.commitIncrementalIndexEntries(indexEntries);
    for (const record of written) this.persistedRecordDigests.set(record.id, record.digest);
  }

  /** The loaded bytes are what is on disk: seed the comparison basis so a freshly
   * opened session does not rewrite its own records. */
  private seedRecordDigests(): void {
    for (const changeSet of this.changeSets.values()) {
      if (!requiresRuntimeState(changeSet)) continue;
      const checkpoints = changeSet.files
        .map((file) => file.checkpointId ? this.checkpoints.get(file.checkpointId) : undefined)
        .filter((checkpoint): checkpoint is ChangeCheckpoint => Boolean(checkpoint));
      this.persistedRecordDigests.set(changeSet.id, recordDigest(changeSet, checkpoints));
    }
    for (const changeSet of this.historicalChangeSets.values()) {
      this.persistedRecordDigests.set(changeSet.id, recordDigest(changeSet, []));
    }
  }

  private captureShardedSnapshot(sessionId?: string): {
    changeSets: ChangeSet[];
    history: WebviewChangeSet[];
    checkpoints: ChangeCheckpoint[];
    loadedSessionIds: Set<string>;
  } {
    const changeSets = Array.from(this.changeSets.values())
      .filter(requiresRuntimeState)
      .filter((changeSet) => sessionId === undefined || changeSet.sessionId === sessionId)
      .map(cloneChangeSet);
    const historyById = new Map(this.historicalChangeSets);
    for (const changeSet of this.changeSets.values()) {
      if (requiresRuntimeState(changeSet)) historyById.delete(changeSet.id);
      else historyById.set(changeSet.id, toWebviewChangeSet(changeSet));
    }
    const selectedHistory = Array.from(historyById.values())
      .filter((changeSet) => sessionId === undefined || changeSet.sessionId === sessionId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, MAX_COMPACT_HISTORY_CHANGE_SETS)
      .map(cloneWebviewChangeSet);
    // One conversation's flush must not compact away another conversation's
    // in-memory history (which may still be dirty and waiting for its own write).
    if (sessionId === undefined) {
      this.historicalChangeSets.clear();
      for (const changeSet of selectedHistory) this.historicalChangeSets.set(changeSet.id, changeSet);
    }
    const checkpointIds = new Set(changeSets.flatMap((changeSet) => changeSet.files
      .map((file) => file.checkpointId).filter((id): id is string => Boolean(id))));
    const checkpoints = Array.from(this.checkpoints.values())
      .filter((checkpoint) => checkpointIds.has(checkpoint.id)).map((checkpoint) => ({ ...checkpoint }));
    return {
      changeSets,
      history: selectedHistory,
      checkpoints,
      loadedSessionIds: new Set(this.loadedSessionIds)
    };
  }

  private async persistJournalIncremental(changeSet: ChangeSet, checkpoint: ChangeCheckpoint): Promise<void> {
    const stored = { changeSet: cloneChangeSet(changeSet), checkpoint: { ...checkpoint } };
    await this.enqueueSessionPersistence(stored.changeSet.sessionId, async () => {
      if (await this.isSessionTombstoned(stored.changeSet)) return;
      // The checkpoint is committed before its owning runtime shard. The
      // prepared callback cannot return (and mutation cannot begin) until both
      // records are durable; the index link follows outside the gate.
      const entry = await this.withSessionStoreGate(stored.changeSet.sessionId, async () => {
        if (await this.isSessionTombstoned(stored.changeSet)) return undefined;
        await writeJsonAtomic(
          vscode.Uri.joinPath(this.checkpointsUri, fileNameForId(stored.checkpoint.id)),
          { version: 4, checkpoint: stored.checkpoint }
        );
        await writeJsonAtomic(
          vscode.Uri.joinPath(this.runtimeUri, fileNameForId(stored.changeSet.id)),
          { version: 4, changeSet: stored.changeSet }
        );
        return this.changedRuntimeIndexEntry(stored.changeSet,
          stored.changeSet.files.map((file) => file.checkpointId).filter((id): id is string => Boolean(id)));
      });
      if (entry) await this.commitIncrementalIndexEntry(entry);
      this.persistedRecordDigests.set(stored.changeSet.id, recordDigest(stored.changeSet, [stored.checkpoint]));
    });
  }

  private async persistRuntimeChangeSetIncremental(changeSet: ChangeSet): Promise<void> {
    const storedChangeSet = cloneChangeSet(changeSet);
    const checkpoints = storedChangeSet.files
      .map((file) => file.checkpointId ? this.checkpoints.get(file.checkpointId) : undefined)
      .filter((checkpoint): checkpoint is ChangeCheckpoint => Boolean(checkpoint))
      .map((checkpoint) => ({ ...checkpoint }));
    await this.enqueueSessionPersistence(storedChangeSet.sessionId, async () => {
      if (await this.isSessionTombstoned(storedChangeSet)) return;
      const entry = await this.writeRuntimeRecord(storedChangeSet, checkpoints);
      if (entry) await this.commitIncrementalIndexEntry(entry);
      this.persistedRecordDigests.set(storedChangeSet.id, recordDigest(storedChangeSet, checkpoints));
    });
  }

  private async persistTerminalHistoryIncremental(changeSet: ChangeSet): Promise<void> {
    const stored = cloneWebviewChangeSet(toWebviewChangeSet(changeSet));
    await this.enqueueSessionPersistence(stored.sessionId, async () => {
      if (await this.isSessionTombstoned({ sessionId: stored.sessionId })) return;
      const entry = await this.writeHistoryRecord(stored);
      if (entry) await this.commitIncrementalIndexEntry(entry);
      this.persistedRecordDigests.set(stored.id, recordDigest(stored, []));
    });
  }

  private async isSessionTombstoned(record: { sessionId?: string }): Promise<boolean> {
    if (!record.sessionId) return false;
    return new SessionDeletionAuthority(this.globalStorageUri).isSessionIdDeleted(record.sessionId);
  }

  /** Runtime shard plus its checkpoints, inside this session's own gate. Returns
   * the index entry when the link changed; the caller commits it outside the gate. */
  private async writeRuntimeRecord(changeSet: ChangeSet,
    checkpoints: readonly ChangeCheckpoint[]): Promise<ChangeSetIndexEntry | undefined> {
    return this.withSessionStoreGate(changeSet.sessionId, async () => {
      // The tombstone check belongs inside the gate: the reclaim takes the same
      // session scope, so a committed tombstone can no longer be overtaken by a
      // writer that read it a moment earlier.
      if (await this.isSessionTombstoned(changeSet)) return undefined;
      for (const checkpoint of checkpoints) {
        await writeJsonAtomic(
          vscode.Uri.joinPath(this.checkpointsUri, fileNameForId(checkpoint.id)),
          { version: 4, checkpoint }
        );
      }
      await writeJsonAtomic(
        vscode.Uri.joinPath(this.runtimeUri, fileNameForId(changeSet.id)),
        { version: 4, changeSet }
      );
      return this.changedRuntimeIndexEntry(changeSet, checkpoints.map((checkpoint) => checkpoint.id));
    });
  }

  private async writeHistoryRecord(changeSet: WebviewChangeSet): Promise<ChangeSetIndexEntry | undefined> {
    const written = await this.withSessionStoreGate(changeSet.sessionId, async () => {
      if (await this.isSessionTombstoned(changeSet)) return false;
      await writeJsonAtomic(
        vscode.Uri.joinPath(this.historyUri, fileNameForId(changeSet.id)),
        { version: 4, changeSet }
      );
      return true;
    });
    if (!written) return undefined;
    return {
      id: changeSet.id,
      sessionId: changeSet.sessionId,
      kind: 'history',
      storageFile: `history/${fileNameForId(changeSet.id)}`,
      checkpointIds: [],
      updatedAt: changeSet.updatedAt
    };
  }

  /** Undefined when the stored link already matches, so a rewrite writes no index. */
  private changedRuntimeIndexEntry(changeSet: ChangeSet, checkpointIds: readonly string[]): ChangeSetIndexEntry | undefined {
    const current = this.storageIndex.entries.find((entry) => entry.id === changeSet.id);
    if (current && current.kind === 'runtime' && current.sessionId === changeSet.sessionId
      && sameStringSet(current.checkpointIds, checkpointIds)) return undefined;
    return {
      id: changeSet.id,
      sessionId: changeSet.sessionId,
      kind: 'runtime',
      storageFile: `runtime/${fileNameForId(changeSet.id)}`,
      checkpointIds: [...checkpointIds],
      updatedAt: changeSet.updatedAt
    };
  }

  private async commitIncrementalIndexEntry(entry: ChangeSetIndexEntry): Promise<void> {
    await this.commitIncrementalIndexEntries([entry]);
  }

  /**
   * The change-set index is one shared document across every conversation and
   * workspace. Its read-merge-write therefore has its own gate, never the
   * record-scope gate (the two must not be held together).
   */
  private async commitIncrementalIndexEntries(entries: readonly ChangeSetIndexEntry[]): Promise<void> {
    if (!entries.length) return;
    await withAssociatedStoreGate(this.globalStorageUri, 'change-sets-index', 'global', async () => {
      const latest = await this.readShardedIndex() ?? this.storageIndex;
      const byId = new Map(latest.entries.map((entry) => [entry.id, entry]));
      for (const entry of entries) byId.set(entry.id, entry);
      const index: ChangeSetStorageIndex = {
        version: 4,
        entries: dedupeIndexEntries([...byId.values()])
      };
      await writeJsonAtomic(this.indexUri, index);
      this.storageIndex = index;
    });
  }

  /** In-process sequencing for one conversation only. The cross-process scope
   * of a write is the session whose records it touches, taken inside the
   * operation; a failure resolves the tail so later work can retry. */
  private enqueueSessionPersistence<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionPersistence.get(sessionId) ?? Promise.resolve();
    const pending = previous.catch(() => undefined).then(operation);
    const tail = pending.then(() => undefined, () => undefined);
    this.sessionPersistence.set(sessionId, tail);
    void tail.then(() => {
      if (this.sessionPersistence.get(sessionId) === tail) this.sessionPersistence.delete(sessionId);
    });
    return pending;
  }

  private hasPendingPersistence(): boolean {
    return this.sessionPersistence.size > 0 || this.scheduledFlushes.size > 0 || this.retryTimers.size > 0;
  }

  private scheduleSessionRetry(sessionId: string, error: unknown): void {
    if (!isTransientStorageError(error) || this.retryTimers.has(sessionId)) return;
    const attempt = this.retryAttempts.get(sessionId) ?? 0;
    if (attempt >= 4) return;
    this.retryAttempts.set(sessionId, attempt + 1);
    const timer = setTimeout(() => {
      this.retryTimers.delete(sessionId);
      this.schedulePersist(sessionId);
    }, Math.min(1_000 * 2 ** attempt, 15_000));
    timer.unref?.();
    this.retryTimers.set(sessionId, timer);
  }

  private clearSessionRetry(sessionId: string): void {
    const timer = this.retryTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.retryTimers.delete(sessionId);
    this.retryAttempts.delete(sessionId);
  }

  /** One session's shard is the only cross-process scope a write needs. */
  private withSessionStoreGate<T>(sessionId: string | undefined, work: () => Promise<T>): Promise<T> {
    return withAssociatedStoreGate(this.globalStorageUri, 'change-sets', changeSetStoreScope(sessionId), work,
      sessionId ? { sessionId } : undefined);
  }

  private async readShardedIndex(recordDiagnostics = false): Promise<ChangeSetStorageIndex | undefined> {
    try {
      const bytes = await vscode.workspace.fs.readFile(this.indexUri);
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const record = value as Record<string, unknown>;
      if (record.version !== 4 || !Array.isArray(record.entries)) return undefined;
      const entries = record.entries.map(normalizeIndexEntry).filter((entry): entry is ChangeSetIndexEntry => Boolean(entry));
      if (recordDiagnostics) {
        console.debug('KeepSeek startup: change-set-index-read', {
          bytesRead: bytes.byteLength,
          entries: entries.length,
          checkpoints: entries.reduce((sum, entry) => sum + entry.checkpointIds.length, 0)
        });
      }
      return { version: 4, entries: dedupeIndexEntries(await withoutDeletedSessions(this.globalStorageUri, entries)) };
    } catch {
      return undefined;
    }
  }

  private async reconcileShardedIndex(index: ChangeSetStorageIndex): Promise<ChangeSetStorageIndex> {
    const known = new Set(index.entries.map((entry) => entry.storageFile));
    let changed = false;
    for (const kind of ['runtime', 'history'] as const) {
      const directory = kind === 'runtime' ? this.runtimeUri : this.historyUri;
      for (const file of await listJsonFiles(directory)) {
        const storageFile = `${kind}/${file}`;
        if (known.has(storageFile)) continue;
        const value = await readJsonFile(vscode.Uri.joinPath(directory, file));
        if (!isRecordWithChangeSet(value)) continue;
        const changeSet = value.changeSet;
        if (changeSet && typeof changeSet === 'object' && 'sessionId' in changeSet && typeof changeSet.sessionId === 'string'
          && await new SessionDeletionAuthority(this.globalStorageUri).isSessionIdDeleted(changeSet.sessionId)) continue;
        if (kind === 'runtime' && isStoredChangeSet(changeSet)) {
          const normalized = normalizeStoredChangeSet(changeSet);
          if (index.entries.some((entry) => entry.id === normalized.id)) continue;
          index.entries.push({
            id: normalized.id,
            sessionId: normalized.sessionId,
            kind,
            storageFile,
            checkpointIds: normalized.files.map((item) => item.checkpointId).filter((id): id is string => Boolean(id)),
            updatedAt: normalized.updatedAt
          });
          changed = true;
        } else if (kind === 'history' && isStoredHistoricalChangeSet(changeSet)) {
          if (index.entries.some((entry) => entry.id === changeSet.id)) continue;
          index.entries.push({
            id: changeSet.id,
            sessionId: changeSet.sessionId,
            kind,
            storageFile,
            checkpointIds: [],
            updatedAt: changeSet.updatedAt
          });
          changed = true;
        }
      }
    }
    if (changed) {
      index.entries = dedupeIndexEntries(index.entries);
      let merged = index;
      await withAssociatedStoreGate(this.globalStorageUri, 'change-sets-index', 'global', async () => {
        const latest = await this.readShardedIndex() ?? { version: 4, entries: [] };
        const byId = new Map(latest.entries.map((entry) => [entry.id, entry]));
        // Startup repair adds discovered links; it must not overwrite links a
        // concurrently running window committed while this scan was in flight.
        for (const entry of index.entries) if (!byId.has(entry.id)) byId.set(entry.id, entry);
        merged = { version: 4, entries: dedupeIndexEntries([...byId.values()]) };
        await writeJsonAtomic(this.indexUri, merged);
        this.storageIndex = merged;
      });
      index = merged;
    }
    return index;
  }

  private async reconcileInterruptedFiles(sessionId?: string): Promise<void> {
    let changed = false;
    for (const changeSet of this.changeSets.values()) {
      if (sessionId && changeSet.sessionId !== sessionId) continue;
      for (const file of changeSet.files) {
        if (file.status !== 'prepared' && file.status !== 'applying' && file.status !== 'interrupted') continue;
        const checkpoint = file.checkpointId ? this.checkpoints.get(file.checkpointId) : undefined;
        if (!checkpoint) {
          file.status = 'uncertain';
          file.error = 'Prepared DraftEdit checkpoint is unavailable after restart.';
          changed = true;
          continue;
        }
        const state = await this.safeFileEditor.classifyCheckpoint(checkpoint).catch(() => 'unknown' as const);
        if (checkpoint.operation === 'revert') {
          if (state === 'base') {
            file.status = 'reverted';
            checkpoint.state = 'reverted';
            checkpoint.revertedAt ??= new Date().toISOString();
            file.error = undefined;
          } else if (state === 'result') {
            file.status = 'applied';
            checkpoint.state = 'interrupted';
            file.error = undefined;
          } else {
            file.status = 'uncertain';
            checkpoint.state = 'uncertain';
            file.error = 'DraftEdit revert is uncertain after restart; target matches neither base nor result hash.';
          }
        } else if (state === 'base') {
          file.status = 'pending';
          checkpoint.state = 'interrupted';
          file.error = undefined;
        } else if (state === 'result') {
          file.status = 'applied';
          checkpoint.state = 'applied';
          checkpoint.appliedAt ??= new Date().toISOString();
          file.error = undefined;
        } else {
          file.status = 'uncertain';
          checkpoint.state = 'uncertain';
          file.error = 'DraftEdit state is uncertain after restart; target matches neither base nor result hash.';
        }
        changed = true;
      }
      if (changed) this.updateChangeSetStatus(changeSet);
    }
    if (changed) await this.persistShardedNow(sessionId);
  }

  private scheduleArtifactGarbageCollection(): void {
    this.artifactGcQueued = true;
    if (this.artifactGcTimer) clearTimeout(this.artifactGcTimer);
    this.artifactGcTimer = setTimeout(() => {
      this.artifactGcTimer = undefined;
      if (!this.artifactGcQueued) return;
      if (this.activeEditOperations.size) {
        this.scheduleArtifactGarbageCollection();
        return;
      }
      this.artifactGcQueued = false;
      void this.garbageCollectArtifactsOutsideGate().catch(() => {
        // GC is fail-closed and best effort. A later startup/terminal-state
        // trigger retries it; journal durability errors remain observable.
      });
    }, ARTIFACT_GC_IDLE_DELAY_MS);
    (this.artifactGcTimer as NodeJS.Timeout).unref?.();
  }

  /** Artifact GC walks the checkpoints directory, reads shards and deletes blobs.
   * None of that may happen inside the cross-process store gate: the gate's whole
   * cost is the work it wraps. In-process sequencing keeps it out of the writers'
   * way, which is all the old queue provided. */
  private async garbageCollectArtifactsOutsideGate(): Promise<void> {
    if (this.artifactGcRunning) return;
    if (this.activeEditOperations.size || this.hasPendingPersistence()) {
      this.scheduleArtifactGarbageCollection();
      return;
    }
    if (Date.now() - this.lastArtifactGcAt < ARTIFACT_GC_COOLDOWN_MS) return;
    this.artifactGcRunning = true;
    try {
      await this.garbageCollectArtifacts(this.storageIndex);
    } finally {
      // Whatever the outcome, one attempt per cooldown: a pass that gave up must
      // not retry in a loop while the store is busy.
      this.artifactGcRunning = false;
      this.lastArtifactGcAt = Date.now();
    }
  }

  private async garbageCollectArtifacts(index: ChangeSetStorageIndex): Promise<void> {
    // One pass may spend at most this long collecting references; when the budget
    // is gone it deletes nothing at all (fail-closed) and the next idle window
    // tries again.
    const deadline = Date.now() + ARTIFACT_GC_SCAN_BUDGET_MS;
    const shouldAbort = () => this.activeEditOperations.size > 0
      || this.hasPendingPersistence() || Date.now() > deadline;
    const liveCheckpointIds = new Set(index.entries.flatMap((entry) => entry.checkpointIds));
    for (const file of await listJsonFiles(this.checkpointsUri)) {
      if (shouldAbort()) { this.scheduleArtifactGarbageCollection(); return; }
      const uri = vscode.Uri.joinPath(this.checkpointsUri, file);
      const checkpointId = Array.from(liveCheckpointIds).find((id) => fileNameForId(id) === file);
      if (checkpointId) continue;
      // Age-gated: a checkpoint written after this pass took its index snapshot is
      // newer than the snapshot, not an orphan.
      const stat = await Promise.resolve(vscode.workspace.fs.stat(uri)).catch(() => undefined);
      if (!stat || Date.now() - stat.mtime < ARTIFACT_GC_MIN_AGE_MS) continue;
      await vscode.workspace.fs.delete(uri, { useTrash: false }).then(undefined, () => undefined);
    }
    const referencedBlobs = new Set<string>();
    for (const entry of index.entries.filter((item) => item.kind === 'runtime')) {
      if (shouldAbort()) { this.scheduleArtifactGarbageCollection(); return; }
      const inMemory = this.changeSets.get(entry.id);
      const stored = inMemory ? undefined : await readJsonFile(vscode.Uri.joinPath(this.shardedRootUri, entry.storageFile));
      const changeSet = inMemory ?? (isRecordWithChangeSet(stored) && isStoredChangeSet(stored.changeSet)
        ? normalizeStoredChangeSet(stored.changeSet) : undefined);
      for (const file of changeSet?.files ?? []) {
        if (file.kind === 'full_text_v1' && file.contentBlobHash) referencedBlobs.add(file.contentBlobHash);
      }
    }
    for (const checkpointId of liveCheckpointIds) {
      if (shouldAbort()) { this.scheduleArtifactGarbageCollection(); return; }
      const checkpoint = this.checkpoints.get(checkpointId)
        ?? await readJsonFile(vscode.Uri.joinPath(this.checkpointsUri, fileNameForId(checkpointId)))
          .then((value) => isRecordWithCheckpoint(value) && isStoredCheckpoint(value.checkpoint) ? value.checkpoint : undefined);
      if (checkpoint?.originalBlobHash) referencedBlobs.add(checkpoint.originalBlobHash);
    }
    await this.artifactStore.garbageCollect(referencedBlobs, {
      shouldAbort
    });
    if (this.activeEditOperations.size) this.scheduleArtifactGarbageCollection();
  }

  private assertChangeSetArtifactQuota(changeSet: ChangeSet, nextCheckpoint?: ChangeCheckpoint): void {
    const checkpointById = new Map(this.checkpoints);
    if (nextCheckpoint) checkpointById.set(nextCheckpoint.id, nextCheckpoint);
    const checkpointBytes = changeSet.files.reduce((total, file) => {
      const checkpoint = file.id === nextCheckpoint?.editId
        ? nextCheckpoint
        : file.checkpointId ? checkpointById.get(file.checkpointId) : undefined;
      return total + (checkpoint?.originalBlobHash ? checkpoint.originalSizeBytes ?? 0 : 0)
        + (checkpoint?.inversePatch ? Buffer.byteLength(JSON.stringify(checkpoint.inversePatch), 'utf8') : 0);
    }, 0);
    const payloadBytes = Buffer.byteLength(JSON.stringify(changeSet.files), 'utf8');
    const contentBlobBytes = changeSet.files.reduce((total, file) => total
      + (file.kind === 'full_text_v1' && file.contentBlobHash ? file.result.sizeBytes : 0), 0);
    if (checkpointBytes + payloadBytes + contentBlobBytes > getConfiguredPatchSettings().maxChangeSetArtifactBytes) {
      throw new Error('ChangeSet checkpoint/blob quota exceeded; no workspace mutation occurred.');
    }
  }
}

function isApplicable(file: ChangeSetFile): boolean {
  return file.status === 'pending' || file.status === 'apply_failed' || file.status === 'interrupted';
}

function sharesDraftBase(applied: ChangeSetFile, pending: ChangeSetFile): boolean {
  if (applied.uri !== pending.uri) return false;
  const appliedBase = getDraftEditBase(applied);
  const pendingBase = getDraftEditBase(pending);
  if (appliedBase?.sha256 && pendingBase?.sha256) {
    return appliedBase.sha256 === pendingBase.sha256;
  }
  return applied.action === 'create' && pending.action === 'create' && !appliedBase && !pendingBase;
}

/**
 * Identity two drafts must share to be alternatives of each other: the same
 * session (isolation is never relaxed), the same target, and the same base
 * content. A draft with no comparable base is never grouped, because nothing
 * proves it started from the content another draft saw.
 */
function draftSiblingKey(sessionId: string, file: ChangeSetFile): string | undefined {
  if (!sessionId) return undefined;
  const base = getDraftEditBase(file);
  const identity = base?.sha256 ?? (file.action === 'create' ? 'create' : undefined);
  if (!identity) return undefined;
  return `${sessionId}\u0000${file.uri}\u0000${identity}`;
}

/** Registration order of every draft in one ChangeSet. */
function draftRegisteredAt(changeSet: ChangeSet): string {
  return changeSet.createdAt || changeSet.updatedAt;
}

/**
 * Registration order for two sibling ChangeSets.
 *
 * The timestamps decide it, and an exact tie (two drafts prepared in the same
 * millisecond) is left to the caller's stable sort: the candidates arrive in
 * registration order, so the newcomer still wins instead of a random id
 * comparison flipping which sibling the user is about to apply.
 */
function compareDraftRegistration(left: ChangeSet, right: ChangeSet): number {
  return draftRegisteredAt(left).localeCompare(draftRegisteredAt(right))
    || left.updatedAt.localeCompare(right.updatedAt);
}

/** When an applied draft reached the disk, for the sibling ordering guard. */
function appliedAtOf(
  checkpoints: ReadonlyMap<string, ChangeCheckpoint>,
  candidate: { changeSet: ChangeSet; file: ChangeSetFile }
): string {
  const checkpoint = candidate.file.checkpointId ? checkpoints.get(candidate.file.checkpointId) : undefined;
  return checkpoint?.appliedAt ?? candidate.changeSet.updatedAt;
}

function isRevertible(file: ChangeSetFile): boolean {
  return file.status === 'applied' || file.status === 'revert_failed';
}

function requiresRuntimeState(changeSet: ChangeSet): boolean {
  return changeSet.files.some((file) => isApplicable(file) || isRevertible(file)
    || file.status === 'prepared' || file.status === 'applying' || file.status === 'uncertain');
}

function fileNameForId(id: string): string {
  return `${createHash('sha256').update(id).digest('hex').slice(0, 32)}.json`;
}

/** Cross-process scope of one session's records. Hashed: an id never shapes a
 * gate name, and records without a session share one explicit scope. */
function changeSetStoreScope(sessionId: string | undefined): string {
  return createHash('sha256').update(sessionId ?? '').digest('hex').slice(0, 32);
}

/** Content identity of one stored record, used to skip rewrites. */
function recordDigest(record: unknown, checkpoints: readonly ChangeCheckpoint[]): string {
  return createHash('sha256').update(JSON.stringify([record, checkpoints])).digest('hex');
}

function normalizeIndexEntry(value: unknown): ChangeSetIndexEntry | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.sessionId !== 'string'
    || (record.kind !== 'runtime' && record.kind !== 'history')) return undefined;
  return {
    id: record.id,
    sessionId: record.sessionId,
    kind: record.kind,
    storageFile: typeof record.storageFile === 'string'
      ? record.storageFile
      : `${record.kind}/${fileNameForId(record.id)}`,
    checkpointIds: Array.isArray(record.checkpointIds)
      ? record.checkpointIds.filter((id): id is string => typeof id === 'string' && Boolean(id))
      : [],
    updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date(0).toISOString()
  };
}

function dedupeIndexEntries(entries: ChangeSetIndexEntry[]): ChangeSetIndexEntry[] {
  const byId = new Map<string, ChangeSetIndexEntry>();
  for (const entry of entries) {
    const previous = byId.get(entry.id);
    if (!previous || entry.updatedAt.localeCompare(previous.updatedAt) >= 0) byId.set(entry.id, entry);
  }
  return Array.from(byId.values()).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const values = new Set(left);
  return values.size === new Set(right).size && right.every((value) => values.has(value));
}

async function readJsonFile(uri: vscode.Uri): Promise<unknown | undefined> {
  try {
    return JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(uri)));
  } catch {
    return undefined;
  }
}

async function listJsonFiles(uri: vscode.Uri): Promise<string[]> {
  try {
    return (await vscode.workspace.fs.readDirectory(uri))
      .filter(([name, type]) => type === vscode.FileType.File && /^[a-f0-9]{32}\.json$/u.test(name))
      .map(([name]) => name);
  } catch {
    return [];
  }
}

function isRecordWithChangeSet(value: unknown): value is { changeSet: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && 'changeSet' in value;
}

function isRecordWithCheckpoint(value: unknown): value is { checkpoint: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && 'checkpoint' in value;
}

function cloneChangeSet(changeSet: ChangeSet): ChangeSet {
  return {
    ...changeSet,
    historyInvalidationId: normalizeHistoryInvalidationId(changeSet.historyInvalidationId),
    historyOriginUnverified: changeSet.historyOriginUnverified === true || undefined,
    files: changeSet.files.map((file) => structuredClone(file)),
    lastApplyResult: changeSet.lastApplyResult
      ? {
          ...changeSet.lastApplyResult,
          appliedEditIds: [...changeSet.lastApplyResult.appliedEditIds],
          failed: changeSet.lastApplyResult.failed.map((failure) => ({ ...failure }))
        }
      : undefined
  };
}

function refreshStoredDraftEdit(target: ChangeSetFile, incoming: ChangeSetFile): boolean {
  const runtimeKeys = new Set(['status', 'error', 'checkpointId']);
  const payload = (value: ChangeSetFile) => Object.fromEntries(
    Object.entries(value).filter(([key]) => !runtimeKeys.has(key))
  );
  const next = payload(incoming);
  const changed = JSON.stringify(payload(target)) !== JSON.stringify(next);
  if (changed) {
    throw new Error(`Versioned DraftEdit payload changed for stable id ${target.id}. Create a new DraftEdit id and approval actionHash.`);
  }
  return changed;
}

function normalizeStoredChangeSet(changeSet: ChangeSet): ChangeSet {
  return cloneChangeSet({
    ...changeSet,
    messageId: typeof changeSet.messageId === 'string' ? changeSet.messageId : ''
  });
}

function toWebviewChangeSet(changeSet: ChangeSet): WebviewChangeSet {
  return {
    ...changeSet,
    files: changeSet.files.map(toWebviewChangeSetFile),
    lastApplyResult: changeSet.lastApplyResult
      ? {
          ...changeSet.lastApplyResult,
          appliedEditIds: [...changeSet.lastApplyResult.appliedEditIds],
          failed: changeSet.lastApplyResult.failed.map((failure) => ({ ...failure }))
        }
      : undefined
  };
}

function toPendingDeleteTarget(file: ChangeSetFile): PendingDeleteTarget {
  return {
    id: file.id,
    uri: file.uri,
    label: file.label
  };
}

function cloneWebviewChangeSet(changeSet: WebviewChangeSet): WebviewChangeSet {
  return {
    ...changeSet,
    historyInvalidationId: normalizeHistoryInvalidationId(changeSet.historyInvalidationId),
    historyOriginUnverified: changeSet.historyOriginUnverified === true || undefined,
    messageId: typeof changeSet.messageId === 'string' ? changeSet.messageId : '',
    files: changeSet.files.map((file) => ({
      id: file.id,
      uri: file.uri,
      targetUri: file.kind === 'move_v1' && typeof file.targetUri === 'string' && file.targetUri.length <= 16_384
        && !file.targetUri.includes('\0') ? file.targetUri : undefined,
      label: file.label,
      action: file.action,
      kind: file.kind,
      reason: file.reason,
      status: file.status,
      error: file.error,
      checkpointId: file.checkpointId,
      patchSummary: file.patchSummary ? { ...file.patchSummary } : undefined
    })),
    lastApplyResult: changeSet.lastApplyResult
      ? {
          ...changeSet.lastApplyResult,
          appliedEditIds: [...changeSet.lastApplyResult.appliedEditIds],
          failed: changeSet.lastApplyResult.failed.map((failure) => ({ ...failure }))
        }
      : undefined
  };
}

function normalizeHistoryInvalidationId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function hasActiveHistory(changeSet: Pick<ChangeSet, 'historyInvalidationId' | 'historyOriginUnverified'>): boolean {
  return !changeSet.historyInvalidationId && !changeSet.historyOriginUnverified;
}

function toWebviewChangeSetFile(file: ChangeSetFile): WebviewChangeSetFile {
  const base = getDraftEditBase(file);
  const result = getDraftEditResult(file);
  return {
    id: file.id,
    uri: file.uri,
    targetUri: file.kind === 'move_v1' ? file.targetUri : undefined,
    label: file.label,
    action: file.action,
    kind: getDraftEditKind(file),
    reason: file.reason,
    status: file.status,
    error: file.error,
    checkpointId: file.checkpointId,
    patchSummary: file.kind === 'text_patch_v1' ? {
      hunkCount: file.patch.hunks.length,
      baseSha256: base?.sha256 ?? '',
      resultSha256: result?.sha256 ?? '',
      changedBytes: file.patch.hunks.reduce((sum, hunk) => sum + hunk.oldSizeBytes + hunk.newSizeBytes, 0)
    } : undefined
  };
}

function isStoredChangeSet(value: unknown): value is ChangeSet {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string'
    && typeof record.runId === 'string'
    && typeof record.sessionId === 'string'
    && Array.isArray(record.files) && record.files.every(file => !!file && typeof file === 'object'
      && ['full_text_v1', 'text_patch_v1', 'delete_v1', 'move_v1'].includes(String(file.kind)));
}

function isStoredCheckpoint(value: unknown): value is ChangeCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.version === 2 && record.hashMode === 'utf8_bytes'
    && ['full_text_v1', 'text_patch_v1', 'delete_v1', 'move_v1'].includes(String(record.draftKind))
    && ['prepared', 'applying', 'applied', 'uncertain', 'interrupted', 'reverted'].includes(String(record.state))
    && ['apply', 'revert'].includes(String(record.operation))
    && typeof record.id === 'string'
    && typeof record.changeSetId === 'string'
    && typeof record.editId === 'string'
    && typeof record.uri === 'string';
}

function isStoredHistoricalChangeSet(value: unknown): value is WebviewChangeSet {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record.id === 'string'
    && typeof record.runId === 'string'
    && typeof record.sessionId === 'string'
    && Array.isArray(record.files) && record.files.every(file => !!file && typeof file === 'object'
      && ['full_text_v1', 'text_patch_v1', 'delete_v1', 'move_v1'].includes(String(file.kind)));
}

/** Reclaim unloaded session records too. Shared content-addressed blobs are
 * deliberately left to ChangeArtifactStore's whole-reference, age-gated GC. */
export async function deleteStoredChangeSetsForSession(root: vscode.Uri, sessionId: string): Promise<void> {
  // The settle window now runs outside every gate, so it may be as long as its own
  // budget allows. If it ever grew back past the gate deadline, each phase would
  // time out exactly like the code this replaced.
  if (RECLAIM_GATED_PHASE_BUDGET_MS >= GATE_DEADLINE_MS) {
    throw new Error('ChangeSet reclaim gated phases must stay below the storage gate deadline');
  }
  const directory = vscode.Uri.joinPath(root, 'change-sets', 'v4');
  const indexUri = vscode.Uri.joinPath(directory, 'index.json');
  const markerUri = vscode.Uri.joinPath(directory, 'reclaim', fileNameForId(sessionId));
  const operationId = randomUUID();
  // The reclaim and every writer of this session's records share one scope, so a
  // writer can never slip a shard in between the tombstone and the removal.
  const scope = changeSetStoreScope(sessionId);
  // Phase 1 — one short gate: verify the layout and publish the reclaim marker.
  // It deletes nothing, so it cannot be long.
  await withAssociatedStoreGate(root, 'change-sets', scope, async () => {
    await assertManagedStoragePath(root, indexUri);
    await assertManagedStoragePath(root, vscode.Uri.joinPath(directory, 'checkpoints'));
    const value = await readAssociatedJson(indexUri);
    if (value && (value.version !== 4 || !Array.isArray(value.entries))) throw new Error('ChangeSet index is damaged.');
    await writeJsonAtomic(markerUri, { version: 1, sessionId, operationId, startedAt: new Date().toISOString() }, { durable: true });
  }, { sessionId });
  // Phase 2 — outside every gate: Recycling may begin while an approved batch is
  // still applying its last edits. That batch holds no long-lived use lease, so
  // the tombstone is the boundary it checks before every edit, and this settle
  // step is the last writer of these shards: it waits for the batch to stop
  // before anything is removed.
  await settleOwnedChangeSetsForDeletion(directory, sessionId);
  // Phase 3 — discover and verify owned shards outside every gate. The tombstone
  // is already durable, so no writer can add records for this session anymore;
  // a second reclaimer only deletes the same files.
  const currentValue = await readAssociatedJson(indexUri);
  if (currentValue && (currentValue.version !== 4 || !Array.isArray(currentValue.entries))) throw new Error('ChangeSet index is damaged.');
  const currentRaw = currentValue?.entries as unknown[] ?? [];
  const currentEntries = currentRaw.map(normalizeIndexEntry).filter((entry): entry is ChangeSetIndexEntry => !!entry);
  if (currentEntries.length !== currentRaw.length) throw new Error('ChangeSet index ownership is damaged.');
  const owned = await collectOwnedChangeSets(root, directory, sessionId, currentEntries);
  const retainedCheckpoints = new Set(currentEntries.filter(entry => entry.sessionId !== sessionId)
    .flatMap(entry => entry.checkpointIds));
  // An index link alone cannot prove that a corrupt collision names the target's
  // shard. Verify every existing generated shard before unlinking (outside gates).
  for (const entry of owned.values()) {
    const stored = await readAssociatedJson(vscode.Uri.joinPath(directory, entry.kind, fileNameForId(entry.id)));
    const record = stored?.changeSet;
    if (stored && (!record || typeof record !== 'object' || (record as ChangeSet).id !== entry.id
      || (record as ChangeSet).sessionId !== sessionId)) throw new Error('ChangeSet owner identity changed.');
    for (const checkpointId of entry.checkpointIds) if (!retainedCheckpoints.has(checkpointId)) {
      const checkpoint = await readAssociatedJson(vscode.Uri.joinPath(directory, 'checkpoints', fileNameForId(checkpointId)));
      const record = checkpoint?.checkpoint;
      if (checkpoint && (!record || typeof record !== 'object' || (record as ChangeCheckpoint).id !== checkpointId
        || (record as ChangeCheckpoint).changeSetId !== entry.id)) throw new Error('Checkpoint owner identity changed.');
    }
  }
  // Phase 4 — index removal under the dedicated index gate only. Re-reading the
  // latest index merges concurrent updates from other sessions and workspace
  // scopes; the marker identity decides which reclaimer owns the removal.
  let claimed = false;
  await withAssociatedStoreGate(root, 'change-sets-index', 'global', async () => {
    const marker = await readAssociatedJson(markerUri);
    // A second window took over this reclamation; it will finish the same work.
    if (!marker || marker.operationId !== operationId) return;
    const value = await readAssociatedJson(indexUri);
    if (value && (value.version !== 4 || !Array.isArray(value.entries))) throw new Error('ChangeSet index is damaged.');
    const rawEntries = value?.entries as unknown[] ?? [];
    const entries = rawEntries.map(normalizeIndexEntry).filter((entry): entry is ChangeSetIndexEntry => !!entry);
    if (entries.length !== rawEntries.length) throw new Error('ChangeSet index ownership is damaged.');
    if (value) await writeJsonAtomic(indexUri, { ...value, entries: rawEntries.filter(raw => normalizeIndexEntry(raw)!.sessionId !== sessionId) });
    claimed = true;
  });
  if (!claimed) return;
  // Phase 5 — unlink outside every gate. Deletion is idempotent for missing files.
  for (const entry of owned.values()) {
    await deleteAssociatedUri(vscode.Uri.joinPath(directory, entry.kind, fileNameForId(entry.id)));
    for (const checkpointId of entry.checkpointIds) if (!retainedCheckpoints.has(checkpointId)) {
      await deleteAssociatedUri(vscode.Uri.joinPath(directory, 'checkpoints', fileNameForId(checkpointId)));
    }
  }
  // Phase 6 — only the current marker owner removes its marker.
  await withAssociatedStoreGate(root, 'change-sets', scope, async () => {
    const marker = await readAssociatedJson(markerUri);
    if (marker?.operationId === operationId) await deleteAssociatedUri(markerUri);
  }, { sessionId });
}

export async function hasStoredChangeSetsForSession(root: vscode.Uri, sessionId: string): Promise<boolean> {
  if (await hasAssociatedRecordOwner(vscode.Uri.joinPath(root, 'change-sets', 'v4', 'index.json'), sessionId, ['entries'], [4])) return true;
  // The index is a cache, not the authority: a lost entry must not be read as
  // "this session has no stored drafts", because the caller deletes everything
  // else on the strength of a blank proof. This is the low-frequency deletion
  // path, so one directory scan is the right price.
  const directory = vscode.Uri.joinPath(root, 'change-sets', 'v4');
  for (const kind of ['runtime', 'history'] as const) {
    for (const name of await listCleanupJsonFiles(vscode.Uri.joinPath(directory, kind))) {
      const stored = await readAssociatedJson(vscode.Uri.joinPath(directory, kind, name));
      const record = stored?.changeSet;
      if (record && typeof record === 'object' && (record as { sessionId?: unknown }).sessionId === sessionId) return true;
    }
  }
  return false;
}

/** Owned shards: verified index links plus unlinked shards left by an
 * interrupted save, which carry their owner inside the generated file. */
async function collectOwnedChangeSets(root: vscode.Uri, directory: vscode.Uri, sessionId: string,
  entries: readonly ChangeSetIndexEntry[]): Promise<Map<string, ChangeSetIndexEntry>> {
  const owned = new Map(entries.filter(entry => entry.sessionId === sessionId).map(entry => [entry.id, entry]));
  for (const kind of ['runtime', 'history'] as const) {
    await assertManagedStoragePath(root, vscode.Uri.joinPath(directory, kind));
    for (const name of await listCleanupJsonFiles(vscode.Uri.joinPath(directory, kind))) {
      const stored = await readAssociatedJson(vscode.Uri.joinPath(directory, kind, name));
      const record = stored?.changeSet;
      if (!record || typeof record !== 'object') continue;
      const changeSet = record as ChangeSet;
      if (changeSet.sessionId !== sessionId || typeof changeSet.id !== 'string' || name !== fileNameForId(changeSet.id)) continue;
      owned.set(changeSet.id, { id: changeSet.id, sessionId, kind,
        storageFile: `${kind}/${name}`, updatedAt: changeSet.updatedAt,
        checkpointIds: Array.isArray(changeSet.files) ? changeSet.files.flatMap(file => file.checkpointId ? [file.checkpointId] : []) : [] });
    }
  }
  return owned;
}

const SETTLE_WINDOW_MS = 30_000;
const SETTLE_PASS_MS = 100;
/** Settling no longer holds a gate, so the only gated work left in a reclaim is
 * one marker write and one index commit. This is the budget they must fit in,
 * and it must stay well below the gate deadline it is measured against. */
const RECLAIM_GATED_PHASE_BUDGET_MS = 5_000;
function isUnsettledFile(file: unknown): boolean {
  return !!file && typeof file === 'object'
    && ['prepared', 'applying'].includes(String((file as { status?: unknown }).status));
}

/** Waits until no runtime shard of this session is mid-apply, then discards
 * whatever is still pending so the tombstone and the stored records agree.
 * Completed work keeps its audit status. A writer that vanished leaves a file
 * in 'applying'; that is settled here instead of keeping the session forever. */
async function settleOwnedChangeSetsForDeletion(directory: vscode.Uri, sessionId: string): Promise<boolean> {
  const deadline = Date.now() + SETTLE_WINDOW_MS;
  let changed = false;
  for (;;) {
    let writable = false;
    const pending: Array<[vscode.Uri, ChangeSet]> = [];
    for (const name of await listCleanupJsonFiles(vscode.Uri.joinPath(directory, 'runtime'))) {
      const uri = vscode.Uri.joinPath(directory, 'runtime', name);
      const stored = await readAssociatedJson(uri);
      const record = stored?.changeSet;
      if (!record || typeof record !== 'object') continue;
      const changeSet = record as ChangeSet;
      if (changeSet.sessionId !== sessionId || !Array.isArray(changeSet.files)) continue;
      if (changeSet.files.some(isUnsettledFile)) writable = true;
      else if (changeSet.files.some(file => !!file && typeof file === 'object' && (file as ChangeSetFile).status === 'pending')) pending.push([uri, changeSet]);
    }
    if (writable && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, SETTLE_PASS_MS));
      continue;
    }
    for (const [uri, changeSet] of pending) {
      const files = changeSet.files.map(file => isUnsettledFile(file) || (file as ChangeSetFile).status === 'pending'
        ? { ...file, status: 'discarded' as const, error: undefined } : file);
      await writeJsonAtomic(uri, { version: 4, changeSet: { ...changeSet, files, lastApplyResult: undefined, updatedAt: new Date().toISOString() } });
      changed = true;
    }
    return changed;
  }
}

async function listCleanupJsonFiles(uri: vscode.Uri): Promise<string[]> {
  try {
    return (await vscode.workspace.fs.readDirectory(uri))
      .filter(([name, type]) => type === vscode.FileType.File && /^[a-f0-9]{32}\.json$/u.test(name))
      .map(([name]) => name);
  } catch (error) { if (isMissingAssociatedFile(error)) return []; throw error; }
}
