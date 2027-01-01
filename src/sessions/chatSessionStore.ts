import { normalizeProviderReplay } from './providerReplayNormalization';
import { normalizePendingHistoryTruncation } from './historyTruncation';
import { normalizeUserTaskBudgets } from './userTaskBudget';
import { normalizeUserTask } from './userTask';
import { deriveSessionLastCompletedAt } from './sessionActivity';
import { deriveSessionRunSummaryStatus } from './sessionRunSummary';
import { executionTimeView, reconcileExecutionTime } from './executionTimeStats';
import { normalizeRequestBudget } from '../agent/requestBudget';
import { normalizeRunDetailsDelegation } from '../agent/logging/subagentDetails';
import { buildActivityNodes, type ActivityNode } from '../agent/logging/activityNodes';
import { isResumableToolBudgetCheckpoint, normalizeRunCheckpoint, recoveryBlocker } from '../agent/runCheckpoint';
import { normalizeHandoffPromptBlock } from '../agent/handoffPrompt';
import { normalizeHistoryWorkFacts } from '../agent/historyProtection';
import { snapshotSession } from './persistenceSnapshot';
import { recordLocalPerformance } from '../agent/logging/performanceTrace';
import { isTransientStorageError } from '../shared/storageErrors';
import { createHash, randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import {
  AgentToolCall,
  AgentToolResult,
  AgentToolRound,
  ChatMessage,
  ChatMessageContextMeta,
  ChatSession,
  ChatSessionSummary,
  ContextCompressionState,
  HistorySummary,
  HistoryArchiveEntry,
  type AgentSettings,
  type ApprovalMode,
  type ModelSelection,
  RepairLoopState,
  SessionRequestProtocol,
  WorkspaceSummary,
  MAX_STORED_EXTERNAL_READ_ROOTS,
  MAX_STORED_EXTERNAL_READ_FILES,
} from '../shared/types';
import {
  DEFAULT_SESSION_AGENT_SETTINGS,
  SESSION_COMMAND_SETTINGS_VERSION,
  cloneSessionCommandSettings,
  normalizeSessionAgentSettings,
  isApprovalMode,
  normalizeSessionApprovalMode,
  normalizeSessionModelSelection,
  resolveSessionCommandSettings,
  type SessionCommandSettings
} from '../shared/sessionCommandSettings';
import type { ProjectQueueService } from './queue/queueService';
import { moveToIndex, promoteToFront } from './queue/projectQueue';
import type { ProjectSessionQueue } from './queue/types';
import {
  CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION,
  CURRENT_PROVIDER_TOOL_SCHEMA_VERSION
} from '../agent/providerRequestProjection';
import { getConfiguredKeepseekLanguage, localize, type KeepseekLanguage } from '../shared/i18n';
import { isRecord } from '../shared/errors';
import { boundedWait } from '../shared/boundedWait';
import { normalizeContextUsageEstimateValue } from '../agent/contextUsage';
import { normalizeSubagentSessionUsageStatsValue } from '../agent/subagentUsageStats';
import {
  normalizeBalanceStateValue,
  normalizePromptCacheDiagnosticsValue,
  normalizeSessionUsageStatsValue,
  normalizeTurnUsageStatsValue
} from '../agent/usageStats';
import { normalizeUsageLedgerValue } from '../agent/usageLedger';
import { cloneSessionTitleMetadata, lockSessionTitleMetadata, normalizeSessionTitle, recordSessionTitleAttempt, sessionTitleTaskWasAttempted, sessionTitleTaskBasisMatches,
  type SessionTitleBasis, type SessionTitleMetadata } from './sessionTitle';

export const HISTORY_SESSION_LOAD_TIMEOUT_MS = 15_000;
const MAX_STORED_SESSIONS = 50;
/** Main state is fail-closed; a momentarily busy gate gets bounded retries
 * before the checkpoint reports a real failure. */
const MAIN_STATE_RETRY_DELAYS_MS = [250, 750, 2_000] as const;
function sessionPersistenceDigest(snapshot: ChatSession): string {
  return createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}
const MAX_MESSAGE_ATTACHMENTS = 8;
const ATTACHMENT_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
export type BoundedSessionSelection =
  | { status: 'selected'; session: ChatSession }
  | { status: 'missing' }
  | { status: 'timeout' };
export interface StoredWorkspaceSessionState {
  activeSessionId: string;
  /**
   * Pre-session-scope project approval mode, read once from an old workspace
   * index so conversations written by that design keep their behaviour. It is
   * never written again: the mode belongs to each session now.
   */
  legacyApprovalMode?: ApprovalMode;
  sessions: ChatSession[];
  /** Small index records. Sharded adapters return these without loading message bodies. */
  sessionSummaries?: ChatSessionSummary[];
}

export interface ChatSessionStorageAdapter {
  /** Cleanup and every execution admission share the persistent deletion authority. */
  isSessionDeleted?(workspaceKey: string, sessionId: string): Promise<boolean>;
  assertSessionWritable?(workspaceKey: string, sessionId: string): Promise<void>;
  isSessionInUse?(workspaceKey: string, sessionId: string, onlyExclusive?: boolean): Promise<boolean>;
  acquireSessionUse?(workspaceKey: string, sessionId: string, exclusive?: boolean): Promise<{ release(): Promise<void> }>;
  loadMessageCheckpoint?(workspaceKey: string, sessionId: string, messageId: string): Promise<unknown>;
  loadWorkspace(workspaceScope: WorkspaceSessionScope, options?: { fresh?: boolean }): Promise<StoredWorkspaceSessionState>;
  /** `selectionOnly` commits just the catalog (active id + summaries) and skips
   * rewriting any session shard. Navigation must not cost a full graph rewrite. */
  saveWorkspace(workspaceScope: WorkspaceSessionScope, state: StoredWorkspaceSessionState,
    options?: { selectionOnly?: boolean }): Promise<void>;
  listAllWorkspaceSummaries(): Promise<WorkspaceSummary[]>;
  loadWorkspaceSessions(workspaceKey: string): Promise<ChatSession[]>;
  /** Detached selection reads must not reconcile or rewrite the stored active selection. */
  loadSession?(workspaceKey: string, sessionId: string, options?: { readOnly?: boolean }): Promise<ChatSession | undefined>;
  listWorkspaceSessionSummaries?(workspaceKey: string): Promise<ChatSessionSummary[]>;
  /** Durable location of the per-project write lease, when the host persists one. */
  getProjectWriteLeaseUri?(workspaceKey: string): vscode.Uri;
  deleteWorkspaceSessions(workspaceKey: string, sessionIds: string[]): Promise<void>;
  deleteEntireWorkspace(workspaceKey: string): Promise<void>;
  cleanupExpiredSessions(options: {
    currentWorkspaceKey: string;
    currentActiveSessionId: string;
    protectedSessionIds?: readonly string[];
    now?: number;
    force?: boolean;
  }): Promise<boolean>;
}

export interface WorkspaceSessionScope {
  key: string;
  name: string;
  folderUris: string[];
}

export interface DeleteSessionsResult {
  deletedCount: number;
  activeSessionChanged: boolean;
}

interface StagedSessionTitle {
  token: string;
  revision: number;
  title: string;
  metadata: SessionTitleMetadata;
  clearCustomTitle?: boolean;
}

export class ChatSessionStore {
  private sessions: ChatSession[] = [];
  private sessionSummaries = new Map<string, ChatSessionSummary>();
  private activeSessionIdValue = '';
  private readonly stagedTitles = new Map<string, StagedSessionTitle>();
  private readonly titleSessionPins = new Map<string, number>();
  private readonly deletedSessionKeys = new Set<string>();

  /** Loaded sessions only: background naming must never load an entire old history. */
  public getSessionById(sessionId: string): ChatSession | undefined {
    if (this.deletedSessionKeys.has(this.sessionIdentity(sessionId))) return undefined;
    return this.sessions.find(session => session.id === sessionId && this.isInCurrentWorkspace(session));
  }

  /**
   * Make one session body resident without changing the active conversation.
   *
   * A project-wide decision (approve-all, a queued click) must be able to serve
   * a conversation the user is not reading, including one that was compacted out
   * of memory or never loaded since startup. Callers pass only sessions they have
   * already proven carry pending work, so this never hydrates a whole history.
   */
  public async ensureResidentSession(sessionId: string): Promise<ChatSession | undefined> {
    const resident = this.getSessionById(sessionId);
    if (resident) return resident;
    if (!sessionId) return undefined;
    try {
      return await this.loadSessionById(sessionId, true);
    } catch {
      // A failed read is not a deletion: the caller records it and leaves the
      // draft pending instead of pretending the conversation holds no work.
      return undefined;
    }
  }

  /** Call at a user action boundary; a stale idle window must not reuse deleted
   * proposals, approvals or a conversation removed by another process. */
  public async assertSessionWritable(sessionId = this.activeSessionIdValue): Promise<void> {
    const workspaceKey = this.workspaceScope.key;
    if (this.deletedSessionKeys.has(this.sessionIdentity(sessionId))) throw new Error('session_deleted');
    if (this.sessionStorage.assertSessionWritable) {
      await this.sessionStorage.assertSessionWritable(workspaceKey, sessionId);
    } else if (await this.sessionStorage.isSessionDeleted?.(workspaceKey, sessionId)) {
      throw new Error('session_deleted');
    }
    if (workspaceKey !== this.workspaceScope.key) throw new Error('session_workspace_changed');
  }

  /** Acquisition checks deletion and registers use under the same storage gate.
   * The caller keeps the handle until queued work and its final save settle. */
  public async acquireSessionUse(sessionId = this.activeSessionIdValue): Promise<{ release(): Promise<void> }> {
    const workspaceKey = this.workspaceScope.key;
    if (this.deletedSessionKeys.has(this.sessionIdentity(sessionId))) throw new Error('session_deleted');
    if (this.sessionStorage.acquireSessionUse) {
      const acquire = () => this.sessionStorage.acquireSessionUse!(workspaceKey, sessionId);
      const use = this.projectQueue ? await this.projectQueue.acquireSessionUse(workspaceKey, this.queueSeeds(), acquire) : await acquire();
      if (workspaceKey !== this.workspaceScope.key) {
        await use.release();
        throw new Error('session_workspace_changed');
      }
      return use;
    }
    await this.assertSessionWritable(sessionId);
    return { release: async () => {} };
  }

  private sessionIdentity(sessionId: string): string {
    return JSON.stringify([this.workspaceScope.key, sessionId]);
  }

  /** Keep only sessions with observed title work resident; never hydrate here. */
  public pinSessionForTitle(sessionId: string): () => void {
    const key = JSON.stringify([this.workspaceScope.key, sessionId]);
    this.titleSessionPins.set(key, (this.titleSessionPins.get(key) ?? 0) + 1);
    return () => {
      const remaining = (this.titleSessionPins.get(key) ?? 1) - 1;
      if (remaining > 0) this.titleSessionPins.set(key, remaining);
      else this.titleSessionPins.delete(key);
    };
  }

  /** Explicit history-row requests load only that session and keep it resident
   * through commit/notification, without changing the active conversation. */
  public async withSessionForTitle<T>(sessionId: string, action: (session: ChatSession) => Promise<T>): Promise<T | undefined> {
    const workspaceKey = this.workspaceScope.key;
    const release = this.pinSessionForTitle(sessionId);
    try {
      // Resident targets accept and freeze material in this same turn.
      const session = this.getSessionById(sessionId) ?? await this.loadSessionById(sessionId);
      if (!session || this.workspaceScope.key !== workspaceKey || this.getSessionById(sessionId) !== session) return undefined;
      return await action(session);
    } finally { release(); }
  }

  /** Destructive edits and explicit title intent retire only the current claim.
   * Ordinary appends and navigation must not call this method. */
  public invalidateSessionTitle(sessionId: string): void {
    const session = this.getSessionById(sessionId);
    if (!session) return;
    const state = normalizeSessionTitle(session.autoTitle, session.customTitle, { preserveRunning: true });
    this.stagedTitles.delete(sessionId);
    if (state.status !== 'running' && !state.manualAttempt) return;
    session.autoTitle = { ...state, status: state.status === 'running' ? 'pending' : state.status,
      revision: state.status === 'running' ? state.revision + 1 : state.revision,
      manualAttempt: undefined, attempt: undefined,
      lastOutcome: state.manualAttempt ? state.lastOutcome : 'stale' };
    // A completed candidate may already be in an adapter write. Queue its
    // invalidation behind that write even when no subsequent user turn saves.
    void this.persist('session_title_invalidated').catch(() => { /* next normal barrier / load normalization */ });
  }

  public async claimSessionTitle(sessionId: string, taskId: string, basis: SessionTitleBasis,
    mode: 'automatic' | 'manual' = 'automatic', orderedObservedPrefix = false): Promise<{
    token: string; revision: number;
  } | undefined> {
    const session = this.getSessionById(sessionId);
    if (!session || (session.customTitle && mode === 'automatic') || session.pendingHistoryTruncation
      && basis.messages.some(ref => !session.pendingHistoryTruncation!.retainedMessageIds.includes(ref.id))) return undefined;
    const state = normalizeSessionTitle(session.autoTitle, session.customTitle, { preserveRunning: true });
    if (state.manualAttempt || state.status === 'running'
      || (mode === 'automatic' && (state.stopped || state.status !== 'pending' || sessionTitleTaskWasAttempted(state, session.messages, taskId)))
      || !sessionTitleTaskBasisMatches(session.messages, taskId, basis)) return undefined;
    const token = randomUUID();
    // A manual claim keeps the committed revision intact. Its token provides
    // isolation; only a successful new title advances the revision. Otherwise a
    // failed claim-index write could invalidate the previously committed title.
    const revision = mode === 'manual' ? state.revision : state.revision + 1;
    const consumed = recordSessionTitleAttempt(state, session.messages, taskId, mode, orderedObservedPrefix);
    session.autoTitle = mode === 'manual'
      ? { ...state, revision, ...consumed, lastAttemptTaskId: taskId, manualAttempt: { token, taskId, basis } }
      : { ...state, status: 'running', revision, ...consumed, lastAttemptTaskId: taskId,
        attempt: { token, taskId, basis }, completed: undefined };
    try { await this.persist('session_title_claim'); }
    catch (error) {
      if (session.autoTitle?.manualAttempt?.token === token) session.autoTitle = {
        ...session.autoTitle, manualAttempt: undefined };
      else if (session.autoTitle?.attempt?.token === token) session.autoTitle = {
        ...session.autoTitle, status: 'pending', attempt: undefined, lastOutcome: 'save_failed' };
      throw error;
    }
    if (this.matchesTitleAttempt(sessionId, token, revision)) return { token, revision };
    if (session.autoTitle?.attempt?.token === token || session.autoTitle?.manualAttempt?.token === token) {
      this.invalidateSessionTitle(sessionId);
    }
    return undefined;
  }

  /** Only a committed candidate is exposed to memory/UI. Retries save the same candidate. */
  public async finishSessionTitle(sessionId: string, token: string, result: {
    title?: string; outcome: SessionTitleMetadata['lastOutcome'];
  }): Promise<boolean> {
    return await this.finishSessionTitleResult(sessionId, token, result) === 'committed';
  }

  /** A valid no-title decision and a stale candidate both used to return false.
   * Keep their durable outcomes distinct for explicit user actions. */
  public async finishSessionTitleResult(sessionId: string, token: string, result: {
    title?: string; outcome: SessionTitleMetadata['lastOutcome'];
  }): Promise<'committed' | 'recorded' | 'stale' | 'save_failed'> {
    if (this.deletedSessionKeys.has(this.sessionIdentity(sessionId))
      || await this.sessionStorage.isSessionDeleted?.(this.workspaceScope.key, sessionId)) return 'stale';
    const session = this.getSessionById(sessionId);
    const manual = session?.autoTitle?.manualAttempt?.token === token;
    const attempt = manual ? session?.autoTitle?.manualAttempt : session?.autoTitle?.attempt;
    if (!session || !attempt || !this.matchesTitleAttempt(sessionId, token, session.autoTitle!.revision)) return 'stale';
    if (!result.title) {
      const settled = session.autoTitle = manual ? { ...session.autoTitle!, manualAttempt: undefined, lastOutcome: result.outcome }
        : { ...session.autoTitle!, status: 'pending', attempt: undefined, lastOutcome: result.outcome };
      try { await this.persist('session_title_result'); }
      catch {
        if (session.autoTitle === settled) session.autoTitle = { ...settled, lastOutcome: 'save_failed' };
        return 'save_failed';
      }
      return this.getSessionById(sessionId) === session && session.autoTitle === settled ? 'recorded' : 'stale';
    }
    const revision = session.autoTitle!.revision;
    const prior = session.autoTitle!;
    const priorMetadata = { version: prior.version, status: prior.status, stopped: prior.stopped, revision: prior.revision,
      lastAttemptTaskId: prior.lastAttemptTaskId, attemptedTaskIds: prior.attemptedTaskIds, attemptedThrough: prior.attemptedThrough, lastOutcome: prior.lastOutcome, completed: prior.completed };
    const candidate = { token, revision, title: result.title, clearCustomTitle: manual, metadata: {
      ...session.autoTitle!, version: 2 as const, status: 'completed' as const, stopped: 'named' as const, attempt: undefined, manualAttempt: undefined,
      revision: manual ? revision + 1 : revision,
      completed: { taskId: attempt.taskId, basis: attempt.basis }, lastOutcome: result.outcome,
      regenerationPrevious: manual ? { title: session.title, customTitle: session.customTitle, metadata: priorMetadata } : undefined
    } };
    for (let save = 0; save < 2; save += 1) {
      if (!this.matchesTitleAttempt(sessionId, token, revision)) return 'stale';
      this.stagedTitles.set(sessionId, candidate);
      try {
        await this.persist('session_title_commit');
        return this.getSessionById(sessionId)?.autoTitle === candidate.metadata ? 'committed' : 'stale';
      } catch {
        if (this.stagedTitles.get(sessionId) === candidate) this.stagedTitles.delete(sessionId);
      }
    }
    if (!this.matchesTitleAttempt(sessionId, token, revision)) return 'stale';
    session.autoTitle = manual
      ? { ...session.autoTitle!, manualAttempt: undefined, lastOutcome: 'save_failed' }
      : { ...session.autoTitle!, status: 'pending', attempt: undefined, lastOutcome: 'save_failed' };
    return 'save_failed';
  }

  private matchesTitleAttempt(sessionId: string, token: string, revision: number): boolean {
    const session = this.getSessionById(sessionId);
    const manual = session?.autoTitle?.manualAttempt?.token === token;
    const attempt = manual ? session?.autoTitle?.manualAttempt : session?.autoTitle?.attempt;
    return !!session && !!attempt && (manual || !session.customTitle) && (!session.pendingHistoryTruncation || attempt.basis.messages.every(ref =>
        session.pendingHistoryTruncation!.retainedMessageIds.includes(ref.id)))
      && (manual || session.autoTitle?.status === 'running') && session.autoTitle?.revision === revision
      && attempt.token === token && sessionTitleTaskBasisMatches(session.messages, attempt.taskId, attempt.basis);
  }

  public constructor(
    private readonly sessionStorage: ChatSessionStorageAdapter,
    private language: KeepseekLanguage = getConfiguredKeepseekLanguage(),
    private workspaceScope: WorkspaceSessionScope = getCurrentWorkspaceSessionScope(),
    /** Project queue authority for fairness order and cross-window write serialization. */    private readonly projectQueue?: ProjectQueueService
  ) {
    if (sessionStorage.listWorkspaceSessionSummaries) {
      projectQueue?.setSessionCatalog(key => sessionStorage.listWorkspaceSessionSummaries!(key),
        sessionStorage.isSessionInUse ? (key, id) => sessionStorage.isSessionInUse!(key, id, true) : undefined);
    }
  }

  /** Removed on disposal so a startup warm-up read cannot outlive the store. */
  private readonly warmUpLifetime = new AbortController();
  /** Incremented by every final load; a warm-up that lost this race stays passive. */
  private loadGeneration = 0;
  private warmUpSummaryProjection?: Promise<void>;

  public dispose(): void {
    this.warmUpLifetime.abort();
  }

  public async initialize(options: { fresh?: boolean } = {}): Promise<void> {
    await this.load(options);
  }

  /** Warm the history list before the final session load resolves.
   *
   * Display-only: it publishes no active session, writes nothing and caches no
   * session body, so the composer can show its previous conversations while the
   * final load still runs. Every final load invalidates it: a warm-up that lost
   * that race keeps its result private instead of overwriting the final store. */
  public warmUpHistorySummaries(): Promise<void> {
    if (this.warmUpSummaryProjection) return this.warmUpSummaryProjection;
    const generation = this.loadGeneration;
    const scope = this.workspaceScope;
    const projection = (async () => {
      const stored = await this.sessionStorage.loadWorkspace(scope, { fresh: true });
      if (this.warmUpLifetime.signal.aborted || generation !== this.loadGeneration
        || scope.key !== this.workspaceScope.key) return;
      for (const summary of stored.sessionSummaries ?? []) {
        if (summary.workspaceKey === scope.key && !this.sessionSummaries.has(summary.id)) {
          this.sessionSummaries.set(summary.id, summary);
        }
      }
    })().catch(() => undefined).finally(() => {
      if (this.warmUpSummaryProjection === projection) this.warmUpSummaryProjection = undefined;
    });
    this.warmUpSummaryProjection = projection;
    return projection;
  }

  public get activeSessionId(): string {
    return this.activeSessionIdValue;
  }

  public get workspaceKey(): string {
    return this.workspaceScope.key;
  }

  /**
   * Approval mode for a session that may not be resident.
   *
   * The project-wide approve-all pass needs to skip `ask` conversations without
   * decoding their bodies, so the durable summary carries a mirror. A resident
   * session's own field always wins; `undefined` means "unknown", which makes the
   * caller hydrate the body instead of guessing.
   */
  public getSessionApprovalMode(sessionId: string): ApprovalMode | undefined {
    const session = this.getSessionById(sessionId);
    if (session) return normalizeSessionApprovalMode(session.approvalMode);
    const summary = this.sessionSummaries.get(sessionId);
    return summary?.approvalMode ? normalizeSessionApprovalMode(summary.approvalMode) : undefined;
  }

  /**
   * Runtime authority for the active session's mode.
   *
   * P2: the project queue is authoritative once it is loaded. The stored
   * per-session field remains as a fallback only for projects whose queue has not
   * loaded yet (for example before the first save), so behaviour never silently
   * flips to plan just because the queue file is missing.
   */
  public get messages(): ChatMessage[] {
    return this.getActiveSession().messages;
  }

  /** A submitted user message counts even when no model reply has arrived. */
  public get hasUserMessages(): boolean {
    return this.messages.some(message => message.role === 'user');
  }

  public setLanguage(language: KeepseekLanguage): void {
    this.language = language;
  }

  public async setWorkspaceScope(workspaceScope: WorkspaceSessionScope, options: { fresh?: boolean } = {}): Promise<boolean> {
    if (workspaceScope.key === this.workspaceScope.key) {
      return false;
    }

    this.workspaceScope = workspaceScope;
    await this.load(options);
    return true;
  }

  public getActiveSession(): ChatSession {
    return this.ensureActiveSession();
  }

  /** Caller holds ordinary source use. A late Plan decision in another window
   * cannot promote its stale source before discovering a committed handoff. */
  public async createNewSession(language: KeepseekLanguage = this.language, onSaving?: (sessionId: string) => void): Promise<ChatSession> {
    this.language = language;
    // Keep the unused conversation (and its settings) in place. In particular,
    // do not persist it as a history entry just because New was clicked again.
    if (!this.hasUserMessages) return this.getActiveSession();
    // A new conversation inherits the four command-menu values of the one the user
    // is leaving, as a snapshot: later changes to that parent never move it.
    const inherited = cloneSessionCommandSettings(resolveSessionCommandSettings(this.getActiveSession()));
    const session = createEmptySession(language, this.workspaceScope, inherited);
    this.sessions.unshift(session);
    this.setActiveSessionId(session.id);
    onSaving?.(session.id);
    await this.persist();
    // A blank session is a transient composer: it is neither persisted nor queued,
    // so it never occupies a queue position or takes the head. It joins the queue
    // only once it receives its first user message (see ensureProjectQueue).
    return session;
  }

  public async setApprovalMode(approvalMode: ApprovalMode): Promise<boolean> {
    if (!isApprovalMode(approvalMode)) return false;
    const session = this.getActiveSession();
    if (normalizeSessionApprovalMode(session.approvalMode) === approvalMode
      && session.commandSettingsVersion === SESSION_COMMAND_SETTINGS_VERSION) {
      return false;
    }

    const previous = { approvalMode: session.approvalMode, commandSettingsVersion: session.commandSettingsVersion,
      updatedAt: session.updatedAt };
    session.approvalMode = approvalMode;
    session.commandSettingsVersion = SESSION_COMMAND_SETTINGS_VERSION;
    session.updatedAt = new Date().toISOString();
    try {
      await this.persist();
    } catch (error) {
      Object.assign(session, previous);
      throw error;
    }
    return true;
  }

  /** Thinking / effort / auto-compact threshold of the active conversation. */
  public async setActiveSessionAgentSettings(settings: AgentSettings): Promise<boolean> {
    const session = this.getActiveSession();
    const next = normalizeSessionAgentSettings(settings);
    const current = normalizeSessionAgentSettings(session.agentSettings);
    if (session.commandSettingsVersion === SESSION_COMMAND_SETTINGS_VERSION
      && current.thinkingEnabled === next.thinkingEnabled
      && current.reasoningEffort === next.reasoningEffort
      && current.compressionThreshold === next.compressionThreshold) {
      return false;
    }

    session.agentSettings = next;
    session.commandSettingsVersion = SESSION_COMMAND_SETTINGS_VERSION;
    session.updatedAt = new Date().toISOString();
    await this.persist();
    return true;
  }

  /**
   * Main model of one conversation.
   *
   * `undefined` returns the session to the system default model. The value is a
   * user decision; a model that is merely unavailable is never written here, so it
   * can come back when the source does.
   */
  public async setSessionModelSelection(sessionId: string, selection: ModelSelection | undefined): Promise<boolean> {
    const session = this.getSessionById(sessionId);
    if (!session) return false;
    const next = normalizeSessionModelSelection(selection);
    const current = normalizeSessionModelSelection(session.modelSelection);
    if (session.commandSettingsVersion === SESSION_COMMAND_SETTINGS_VERSION
      && (next?.sourceId ?? '') === (current?.sourceId ?? '')
      && (next?.modelId ?? '') === (current?.modelId ?? '')) {
      return false;
    }

    session.modelSelection = next;
    session.commandSettingsVersion = SESSION_COMMAND_SETTINGS_VERSION;
    session.updatedAt = new Date().toISOString();
    await this.persist();
    return true;
  }

  public async selectSession(sessionId: string, onSaving?: (sessionId: string) => void): Promise<ChatSession | undefined> {
    const result = await this.selectSessionBounded(sessionId, { onSaving });
    return result.status === 'selected' ? result.session : undefined;
  }

  public async selectSessionBounded(sessionId: string, options: {
    timeoutMs?: number;
    onSaving?: (sessionId: string) => void;
  } = {}): Promise<BoundedSessionSelection> {
    const workspaceKey = this.workspaceScope.key;
    // Reading must remain detached: after timeout the underlying storage Promise
    // may still settle, but it must never cache a body or commit this selection.
    const result = await measureSessionSelection('session-body', sessionId, async () => {
      const loaded = await boundedWait(this.loadSessionById(sessionId, false),
        options.timeoutMs ?? HISTORY_SESSION_LOAD_TIMEOUT_MS);
      if (loaded.status === 'failed') throw loaded.error;
      return loaded;
    });
    if (result.status === 'timeout') return { status: 'timeout' };
    if (!result.value || workspaceKey !== this.workspaceScope.key
      || this.deletedSessionKeys.has(this.sessionIdentity(sessionId))) return { status: 'missing' };

    const session = this.getSessionById(sessionId) ?? result.value;
    if (!this.getSessionById(sessionId)) this.sessions.push(session);

    // The commit is deliberately outside the read deadline. Once memory active
    // has switched, reversing it during persist would create an uncertain state
    // between memory and disk; that is more dangerous than a slow save barrier.
    //
    // Opening a conversation is not a content change: `updatedAt` orders the
    // sidebar by last activity, so bumping it here would both reorder the list
    // on every click and force the shard's header (and therefore every stale
    // byte beneath it) to be rewritten. Only the catalog's active id changes.
    //
    // The command-menu values are NOT copied from anywhere: they belong to this
    // conversation and survive navigating away from it.
    this.setActiveSessionId(session.id);
    options.onSaving?.(session.id);
    await measureSessionSelection('active-selection-save', session.id, () => this.persistSelection());
    return { status: 'selected', session };
  }

  public async copyOtherWorkspaceSession(workspaceKey: string, sessionId: string): Promise<ChatSession | undefined> {
    const normalizedWorkspaceKey = workspaceKey.trim();
    const normalizedSessionId = sessionId.trim();
    if (!normalizedWorkspaceKey || normalizedWorkspaceKey === this.workspaceScope.key || !normalizedSessionId) {
      return undefined;
    }

    const source = this.sessionStorage.loadSession
      ? await this.sessionStorage.loadSession(normalizedWorkspaceKey, normalizedSessionId)
      : (await this.sessionStorage.loadWorkspaceSessions(normalizedWorkspaceKey))
        .find((session) => session.id === normalizedSessionId);
    if (!source) {
      return undefined;
    }
    // The source intent owns independent operation-store commits in its original
    // workspace. Copying either side before recovery can expose deleted history,
    // and carrying its session-bound journal to a new ID cannot recover safely.
    if (source.pendingHistoryTruncation !== undefined) {
      throw new Error(this.language === 'en'
        ? 'Open this session in its original workspace and finish history recovery before copying it.'
        : '请先在原工作区打开此会话并完成历史恢复，再复制会话。');
    }

    const now = new Date().toISOString();
    const copied: ChatSession = {
      ...source,
      pendingHistoryTruncation: undefined,
      // The copy keeps the source conversation's command-menu values: a copy is
      // a copy, and switching its model or approval mode would silently change
      // what the copied history was produced under.
      id: randomUUID(),
      messages: source.messages.map(copyMessage),
      contextCompression: undefined,
      requestProtocol: createNewSessionRequestProtocol(now),
      repairLoop: undefined,
      lastTraceLogUri: undefined,
      createdAt: now,
      updatedAt: now,
      workspaceKey: this.workspaceScope.key,
      workspaceName: this.workspaceScope.name,
      workspaceFolders: this.workspaceScope.folderUris
    };
    const copiedIds = new Map(source.messages.map((message, index) => [message.id, copied.messages[index].id]));
    for (const message of copied.messages) {
      const task = message.userTask;
      if (!task) continue;
      const originMessageId = copiedIds.get(task.originMessageId);
      if (!originMessageId) { message.userTask = undefined; continue; }
      const taskId = copiedIds.get(task.id) ?? originMessageId;
      copiedIds.set(task.id, taskId);
      message.userTask = { ...task, id: taskId, originMessageId };
    }
    // Copy spent root allowances under the new identities. Explicit title
    // refresh budgets are one-shot auxiliary claims whose keys contain request
    // tokens; neither those claims nor their token identities belong to a copy.
    const copiedBudgets: NonNullable<ChatSession['userTaskBudgets']> = Object.create(null);
    for (const [sourceTaskId, budget] of Object.entries(normalizeUserTaskBudgets(source.userTaskBudgets))) {
      if (sourceTaskId.startsWith('session_title_manual_')) continue;
      const taskId = copiedIds.get(sourceTaskId) ?? randomUUID();
      copiedIds.set(sourceTaskId, taskId);
      // Proposal and response identities belong to the original session. Keep
      // its spent budget and historical stops without making that work resumable.
      copiedBudgets[taskId] = { ...budget, commandRecoveryObservations: undefined };
    }
    copied.userTaskBudgets = copiedBudgets;
    copied.autoTitle = cloneSessionTitleMetadata(source.autoTitle, source.customTitle, copiedIds, copied.messages);

    this.sessions.unshift(copied);
    this.setActiveSessionId(copied.id);
    await this.persist();
    return copied;
  }

  public async toggleSessionFavorite(sessionId: string): Promise<ChatSession | undefined> {
    const session = await this.loadSessionById(sessionId);
    if (!session) {
      return undefined;
    }

    session.isFavorite = !session.isFavorite;
    await this.persist();
    return session;
  }

  /**
   * Records that the user left this run in the history list.
   *
   * The marker is session header state, not history: `session.messages` stays
   * append-only, so the checkpoint and its recovery state are untouched and a
   * reload keeps the row idle until a new run or checkpoint proves otherwise.
   * Writing it here also covers an unloaded conversation, so the row can leave the
   * list exactly like a loaded one.
   */
  public async markSessionRunStatusDismissed(
    sessionId: string,
    marker: NonNullable<ChatSession['runStatusDismissal']>
  ): Promise<ChatSession | undefined> {
    const session = await this.loadSessionById(sessionId);
    if (!session) {
      return undefined;
    }

    session.runStatusDismissal = marker;
    await this.persist();
    return session;
  }

  public async renameSession(sessionId: string, title: string): Promise<ChatSession | undefined> {
    const session = await this.loadSessionById(sessionId);
    if (!session) {
      return undefined;
    }

    const normalizedTitle = title.replace(/\s+/gu, ' ').trim();
    if (!normalizedTitle) {
      return undefined;
    }

    session.title = normalizedTitle;
    session.customTitle = normalizedTitle;
    session.autoTitle = lockSessionTitleMetadata(session.autoTitle);
    this.stagedTitles.delete(sessionId);
    session.updatedAt = new Date().toISOString();
    await this.persist();
    return session;
  }

  public async deleteSessions(sessionIds: string[]): Promise<DeleteSessionsResult> {
    const ids = new Set(sessionIds.filter((id) => typeof id === 'string' && id.trim()));
    if (!ids.size) {
      return { deletedCount: 0, activeSessionChanged: false };
    }

    const previousActiveSessionId = this.activeSessionIdValue;
    const deletedSummaryIds = new Set(Array.from(ids).filter((id) => this.sessionSummaries.has(id) || this.getSessionById(id)));
    const deletedActiveSession = deletedSummaryIds.has(previousActiveSessionId);
    const deletedCount = deletedSummaryIds.size;
    this.sessions = this.sessions.filter((session) => {
      if (!this.isInCurrentWorkspace(session) || !ids.has(session.id)) {
        return true;
      }
      return false;
    });
    for (const id of ids) {
      this.sessionSummaries.delete(id);
      this.stagedTitles.delete(id);
    }

    if (deletedActiveSession) {
      const session = createEmptySession(this.language, this.workspaceScope, undefined);
      this.sessions.unshift(session);
      this.setActiveSessionId(session.id);
    } else {
      this.ensureActiveSession();
    }
    this.compact();
    // An already-started title snapshot must finish before deleting its shard;
    // otherwise that adapter write could recreate the deleted session.
    await this.persistenceDrain?.catch(() => {});
    await this.sessionStorage.deleteWorkspaceSessions(this.workspaceScope.key, Array.from(ids));
    for (const id of deletedSummaryIds) {
      await this.projectQueue?.remove(this.workspaceScope.key, id, this.queueSeeds());
    }
    await this.persist();
    return {
      deletedCount,
      activeSessionChanged: previousActiveSessionId !== this.activeSessionIdValue
    };
  }

  /** Retire cancellable title work only after Host confirmation. This does not
   * delete, hydrate or save a session; an in-flight save is allowed to settle
   * before the cleanup service performs its final version check. */
  public async settleHistoryCleanup(sessionIds: readonly string[]): Promise<void> {
    for (const id of new Set(sessionIds)) {
      this.stagedTitles.delete(id);
      const session = this.getSessionById(id);
      if (!session) continue;
      const state = normalizeSessionTitle(session.autoTitle, session.customTitle, { preserveRunning: true });
      if (state.status === 'running' || state.manualAttempt) session.autoTitle = {
        ...state, status: state.status === 'running' ? 'pending' : state.status,
        revision: state.revision + 1, attempt: undefined, manualAttempt: undefined, lastOutcome: 'stale'
      };
    }
    while (this.persistenceDrain || this.pendingPersistence) {
      this.startPersistenceDrain();
      await this.persistenceDrain;
    }
  }

  /** Forget only IDs already committed to the durable deletion authority. Disk
   * reclamation belongs to the cleanup service. Never select another history or
   * prepare context when replacing the deleted active session. */
  public async forgetHistoryCleanup(sessionIds: readonly string[]): Promise<DeleteSessionsResult> {
    const ids = new Set(sessionIds.filter(id => typeof id === 'string' && !!id.trim()));
    if (!ids.size) return { deletedCount: 0, activeSessionChanged: false };
    const workspaceKey = this.workspaceScope.key;
    if (this.sessionStorage.isSessionDeleted) {
      for (const id of ids) if (!await this.sessionStorage.isSessionDeleted(workspaceKey, id)) {
        throw new Error('history_cleanup_not_committed');
      }
    }
    if (workspaceKey !== this.workspaceScope.key) throw new Error('session_workspace_changed');
    const previousActive = this.activeSessionIdValue;
    const deletedCount = [...ids].filter(id => this.sessionSummaries.has(id)
      || this.sessions.some(session => this.isInCurrentWorkspace(session) && session.id === id)).length;
    for (const id of ids) {
      this.deletedSessionKeys.add(this.sessionIdentity(id));
      this.sessionSummaries.delete(id);
      this.stagedTitles.delete(id);
      this.titleSessionPins.delete(this.sessionIdentity(id));
    }
    this.sessions = this.sessions.filter(session => !this.isInCurrentWorkspace(session) || !ids.has(session.id));
    const pending = this.pendingPersistence;
    if (pending?.scope.key === this.workspaceScope.key) {
      pending.snapshot.sessions = pending.snapshot.sessions.filter(session => !ids.has(session.id));
      pending.snapshot.sessionSummaries = pending.snapshot.sessionSummaries?.filter(session => !ids.has(session.id));
    }
    if (ids.has(previousActive)) {
      const blank = createEmptySession(this.language, this.workspaceScope, undefined);
      this.sessions.unshift(blank);
      this.setActiveSessionId(blank.id);
    }
    // The store transaction already removed non-active targets from disk. Avoid
    // rewriting every survivor for each item in a large cleanup batch.
    if (previousActive !== this.activeSessionIdValue) await this.persist('history_cleanup_selection');
    return { deletedCount, activeSessionChanged: previousActive !== this.activeSessionIdValue };
  }

  public async cleanupExpiredSessions(
    now = Date.now(),
    protectedSessionIds: readonly string[] = [],
    force = false
  ): Promise<boolean> {
    const changed = await this.sessionStorage.cleanupExpiredSessions({
      currentWorkspaceKey: this.workspaceScope.key,
      currentActiveSessionId: this.activeSessionIdValue,
      protectedSessionIds,
      now,
      force
    });
    if (changed) {
      const scope = this.workspaceScope;
      const stored = await this.sessionStorage.loadWorkspace(scope, { fresh: true });
      if (scope.key !== this.workspaceScope.key) return changed;
      // Automatic retention refreshes only the history list. A fresh, unsaved
      // blank and any user selection made during the read keep their identity.
      this.sessionSummaries = new Map((stored.sessionSummaries ?? [])
        .filter(summary => summary.workspaceKey === scope.key).map(summary => [summary.id, summary]));
      this.sessions = this.sessions.filter(session => session.id === this.activeSessionIdValue
        || !this.isInCurrentWorkspace(session) || this.sessionSummaries.has(session.id));
      this.compact();
    }
    return changed;
  }

  private persistRevision = 0;
  private persistedRevision = 0;
  private pendingPersistence?: {
    revision: number;
    scope: WorkspaceSessionScope;
    snapshot: StoredWorkspaceSessionState;
    checkpointSources: Map<string, ChatMessage['runCheckpoint']>;
    queuedAt: number;
    reason: string;
    /** Catalog-only commit: skips every shard rewrite. */
    selectionOnly?: boolean;
  };
  private persistenceDrain?: Promise<void>;
  /** Digest of the last durable shard snapshot per session. Unchanged sessions
   * commit only through the workspace index, never through their own gate. */
  private readonly persistedSessionDigests = new Map<string, string>();
  private readonly persistenceWaiters: Array<{
    revision: number;
    resolve: () => void;
    reject: (error: unknown) => void;
  }> = [];

  public async persist(reason = 'session_barrier'): Promise<void> {
    return this.withMainStateRetry(() => this.persistInternal({ reason }));
  }

  /** Commit only the selection state: the active id and the catalog list.
   *
   * Switching conversations changes no message bytes, so re-encoding every
   * shard is pure cost — on a real 15-message session it dominated the click at
   * ~640 ms of a ~760 ms open. This writes the index (which is where the active
   * id actually lives) and leaves each shard's revision untouched.
   *
   * It must never overtake a queued full save: that save carries journal and
   * checkpoint state, and a later selection commit would still rewrite the
   * index around it but could not replace it. So a pending full save is honoured
   * first, and the selection is folded into it. */
  public async persistSelection(reason = 'session_navigation'): Promise<void> {
    const queued = this.pendingPersistence;
    if (queued && !queued.selectionOnly) return this.withMainStateRetry(() => this.persistInternal({ reason }));
    return this.withMainStateRetry(() => this.persistInternal({ reason, selectionOnly: true }));
  }

  private async withMainStateRetry(run: () => Promise<void>): Promise<void> {
    for (let attempt = 0; ; attempt += 1) {
      try { return await run(); }
      catch (error) {
        const delay = MAIN_STATE_RETRY_DELAYS_MS[attempt];
        if (!isTransientStorageError(error) || delay === undefined) throw error;
        recordLocalPerformance({ type: 'storage_persist_deferred', store: 'session', attempt: attempt + 1, status: 'retrying' });
        await new Promise<void>((resolve) => { const timer = setTimeout(resolve, delay); timer.unref?.(); });
      }
    }
  }

  private async persistInternal(options: { reason: string; selectionOnly?: boolean }): Promise<void> {
    const { reason, selectionOnly } = options;
    const started = performance.now();
    for (const session of this.sessions) session.executionTime = reconcileExecutionTime(session.executionTime, session.messages);
    this.compact();
    const revision = ++this.persistRevision;
    const snapshots = selectionOnly ? [] : this.sessions
      .filter(session => session.messages.length > 0 && this.isInCurrentWorkspace(session))
      .map(session => snapshotSession(session))
      .filter(snapshot => this.stagedTitles.has(snapshot.id)
        || this.persistedSessionDigests.get(snapshot.id) !== sessionPersistenceDigest(snapshot));
    const includedIds = new Set(snapshots.map(snapshot => snapshot.id));
    const snapshot: StoredWorkspaceSessionState = {
      activeSessionId: this.activeSessionIdValue,
      // A usable composer is not yet a historical conversation. Settings and
      // navigation still save their metadata without serializing blank shards.
      sessions: snapshots,
      sessionSummaries: this.getSessionSummaries()
    };
    const checkpointSources = selectionOnly ? new Map<string, ChatMessage['runCheckpoint']>()
      : new Map(this.sessions.filter(session => includedIds.has(session.id))
        .flatMap(session => session.messages.map(message => [message.id, message.runCheckpoint] as const)));
    this.pendingPersistence = { revision, scope: { ...this.workspaceScope, folderUris: [...this.workspaceScope.folderUris] }, snapshot, checkpointSources,
      queuedAt: performance.now(), reason, ...(selectionOnly ? { selectionOnly: true } : {}) };
    for (const session of this.sessions) recordLocalPerformance({ type: 'checkpoint_snapshot', sessionId: session.id,
      snapshotMs: performance.now() - started, reason, queueDepth: Number(Boolean(this.persistenceDrain)) + 1 });
    const completed = new Promise<void>((resolve, reject) => {
      this.persistenceWaiters.push({ revision, resolve, reject });
    });
    this.startPersistenceDrain();
    await completed;
    // Keep the queue aligned after every save: a session that just received its
    // first user message joins the queue (at the tail), and a blank composer is
    // dropped from it. A queue failure must never fail the session save.
    if (this.projectQueue) {
      try { await this.syncProjectQueue(); } catch { /* ordering stays advisory until the next save */ }
    }
  }

  public async getRecoveryCheckpoint(messageId: string): Promise<import('../agent/runCheckpoint').RunCheckpoint | undefined> {
    const session = this.getActiveSession();
    const message = session.messages.at(-1);
    if (message?.id !== messageId) return undefined;
    if (message.runCheckpoint) return message.runCheckpoint;
    if (!message.runCheckpointArchive) return undefined;
    const stored = await this.sessionStorage.loadSession?.(this.workspaceScope.key, session.id);
    // Recheck the live tail after asynchronous I/O. Never attach stale recovery.
    if (this.getActiveSession() !== session || session.messages.at(-1) !== message) return undefined;
    const cp = stored?.messages.at(-1);
    return cp?.id === messageId ? cp.runCheckpoint : undefined;
  }

  public async getTaskCheckpoint(messageId: string, sessionId?: string): Promise<import('../agent/runCheckpoint').RunCheckpoint | undefined> {
    const session = sessionId ? this.getSessionById(sessionId) : this.getActiveSession();
    if (!session) return undefined;
    const message = session.messages.find(item => item.id === messageId);
    if (message?.runCheckpoint) return message.runCheckpoint;
    if (!message?.runCheckpointArchive) return undefined;
    const stored = await this.sessionStorage.loadMessageCheckpoint?.(this.workspaceScope.key, session.id, messageId);
    if ((sessionId ? this.getSessionById(sessionId) : this.getActiveSession()) !== session || !session.messages.includes(message)) return undefined;
    const cp = normalizeRunCheckpoint(stored);
    return cp?.taskId === message.runCheckpointArchive.summary.taskId ? cp : undefined;
  }

  private startPersistenceDrain(): void {
    if (this.persistenceDrain) return;
    const drain = this.drainPersistence();
    this.persistenceDrain = drain;
    void drain.then(
      () => this.finishPersistenceDrain(drain),
      () => this.finishPersistenceDrain(drain)
    );
  }

  private finishPersistenceDrain(drain: Promise<void>): void {
    if (this.persistenceDrain !== drain) return;
    this.persistenceDrain = undefined;
    if (this.pendingPersistence) this.startPersistenceDrain();
  }

  private async drainPersistence(): Promise<void> {
    while (this.pendingPersistence) {
      const next = this.pendingPersistence;
      this.pendingPersistence = undefined;
      const processing = performance.now();
      const titleWrites = new Map<string, StagedSessionTitle>();
      try {
        // A title candidate stays out of live memory until this write commits.
        // Re-evaluate at the queue boundary: newer turns/renames may have
        // invalidated a candidate while an earlier save was in flight.
        for (const saved of next.snapshot.sessions) {
          const live = this.getSessionById(saved.id);
          if (!live || live.workspaceKey !== next.scope.key) continue;
          const staged = this.stagedTitles.get(saved.id);
          const valid = staged && this.matchesTitleAttempt(saved.id, staged.token, staged.revision);
          if (valid) titleWrites.set(saved.id, staged);
          saved.title = valid ? staged.title : live.title;
          saved.customTitle = valid && staged.clearCustomTitle ? undefined : live.customTitle;
          saved.autoTitle = structuredClone(valid ? staged.metadata : live.autoTitle);
          const summary = next.snapshot.sessionSummaries?.find(item => item.id === saved.id);
          if (summary) { summary.title = saved.title; summary.customTitle = saved.customTitle; }
        }
        await this.sessionStorage.saveWorkspace(next.scope, next.snapshot,
          next.selectionOnly ? { selectionOnly: true } : undefined);
        for (const saved of next.snapshot.sessions) {
          const staged = this.stagedTitles.get(saved.id);
          if (staged && titleWrites.get(saved.id) === staged && saved.autoTitle?.status === 'completed'
            && saved.autoTitle.revision === staged.metadata.revision
            && saved.autoTitle.completed?.taskId === staged.metadata.completed?.taskId
            && this.matchesTitleAttempt(saved.id, staged.token, staged.revision)) {
            if (await this.sessionStorage.isSessionDeleted?.(next.scope.key, saved.id)) {
              this.stagedTitles.delete(saved.id);
              continue;
            }
            const live = this.getSessionById(saved.id)!;
            live.title = staged.title;
            if (staged.clearCustomTitle) live.customTitle = undefined;
            live.autoTitle = staged.metadata;
            this.sessionSummaries.set(live.id, toSessionSummary(live, this.language));
            this.stagedTitles.delete(live.id);
          }
        }
        for (const saved of next.snapshot.sessions) this.persistedSessionDigests.set(saved.id, sessionPersistenceDigest(saved));
        // Release archived bodies only after the object graph AND manifest commit.
        // An in-flight newer checkpoint wins; never detach its recovery state.
        for (const savedSession of next.snapshot.sessions) {
          const live = this.sessions.find(session => session.id === savedSession.id);
          for (const saved of savedSession.messages) {
            if (!saved.runCheckpointArchive) continue;
            const message = live?.messages.find(item => item.id === saved.id);
            if (message?.runCheckpoint && message.runCheckpoint.status !== 'running'
              && message.runCheckpoint === next.checkpointSources.get(saved.id)) {
              message.runCheckpointArchive = saved.runCheckpointArchive;
              message.runCheckpoint = undefined;
            }
          }
        }
      } catch (error) {
        // Pending generic saves are re-projected from live titles above. They
        // cannot resurrect a rejected staged candidate.
        for (const [sessionId, staged] of titleWrites) {
          if (this.stagedTitles.get(sessionId) === staged) this.stagedTitles.delete(sessionId);
        }
        this.rejectPersistenceWaitersThrough(next.revision, error);
        throw error;
      }
      this.persistedRevision = Math.max(this.persistedRevision, next.revision);
      for (const session of next.snapshot.sessions) recordLocalPerformance({ type: 'checkpoint_session_commit', sessionId: session.id,
        reason: next.reason, queueMs: processing - next.queuedAt, processingMs: performance.now() - processing,
        durationMs: performance.now() - next.queuedAt });
      this.settlePersistenceWaiters();
    }
  }

  private rejectPersistenceWaitersThrough(revision: number, error: unknown): void {
    for (let index = this.persistenceWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.persistenceWaiters[index];
      if (waiter.revision <= revision) {
        this.persistenceWaiters.splice(index, 1);
        waiter.reject(error);
      }
    }
  }

  private settlePersistenceWaiters(): void {
    for (let index = this.persistenceWaiters.length - 1; index >= 0; index -= 1) {
      const waiter = this.persistenceWaiters[index];
      if (waiter.revision <= this.persistedRevision) {
        this.persistenceWaiters.splice(index, 1);
        waiter.resolve();
      }
    }
  }

  public async relocalizeEmptySessionTitles(language: KeepseekLanguage): Promise<void> {
    this.language = language;
    const defaultTitles = new Set([
      localize('zh-CN', 'defaultSessionTitle'),
      localize('en', 'defaultSessionTitle')
    ]);
    let changed = false;
    for (const session of this.sessions) {
      if (!session.customTitle && !session.messages.length && defaultTitles.has(session.title)) {
        session.title = localize(language, 'defaultSessionTitle');
        changed = true;
      }
    }
    if (changed) {
      await this.persist();
    }
  }

  /** Sessions currently known for this project, in creation-agnostic shape. */
  private queueSeeds(): Array<{ id: string; createdAt: string }> {
    const seeds = new Map<string, { id: string; createdAt: string }>();
    for (const session of this.sessions) {
      // A blank session is a transient composer, never a queue member: it must
      // not occupy a position, hold the head, or leak into history.
      if (this.isInCurrentWorkspace(session) && session.messages.length > 0) {
        seeds.set(session.id, { id: session.id, createdAt: session.createdAt });
      }
    }
    for (const summary of this.sessionSummaries.values()) {
      if (summary.workspaceKey === this.workspaceScope.key && !seeds.has(summary.id)) {
        seeds.set(summary.id, { id: summary.id, createdAt: summary.createdAt });
      }
    }
    return [...seeds.values()];
  }

  /** Load (or rebuild) the project queue and align it with stored sessions. */
  /** Align the queue with the sessions that have content; blank sessions are excluded. */
  private async syncProjectQueue(now = new Date().toISOString()): Promise<ProjectSessionQueue | undefined> {
    if (!this.projectQueue) return undefined;
    const seeds = this.queueSeeds();
    await this.projectQueue.ensureLoaded(this.workspaceScope.key, seeds);
    return this.projectQueue.sync(this.workspaceScope.key, seeds, now);
  }

  public async ensureProjectQueue(): Promise<ProjectSessionQueue | undefined> {
    if (!this.projectQueue) return undefined;
    await this.projectQueue.ensureLoaded(this.workspaceScope.key, this.queueSeeds());
    return this.projectQueue.sync(this.workspaceScope.key, this.queueSeeds());
  }

  public getProjectQueue(): ProjectSessionQueue | undefined {
    return this.projectQueue?.peek(this.workspaceScope.key);
  }

  /**
   * Durable location of this project's write lease.
   *
   * Exposed through the store so the provider never needs to know which storage
   * adapter is in use; a host that does not persist a lease falls back to the
   * extension's own storage root.
   */
  public getProjectWriteLeaseUri(): vscode.Uri | undefined {
    return this.sessionStorage.getProjectWriteLeaseUri?.(this.workspaceScope.key);
  }

  /**
   * Move a session to the tail so the next queued session becomes the head.
   * Used when the user switches a normal session back to plan.
   */
  public async demoteSessionInQueue(
    sessionId: string,
    seeds: Array<{ id: string; createdAt: string }> = this.queueSeeds()
  ): Promise<ProjectSessionQueue | undefined> {
    if (!this.projectQueue) return undefined;
    return this.projectQueue.mutate(
      this.workspaceScope.key,
      seeds,
      (queue) => moveToIndex(queue, sessionId, queue.entries.length - 1),
      new Date().toISOString()
    );
  }

  public async promoteSessionInQueue(sessionId: string): Promise<ProjectSessionQueue | undefined> {
    if (!this.projectQueue) return undefined;
    return this.projectQueue.mutate(
      this.workspaceScope.key,
      this.queueSeeds(),
      (queue) => promoteToFront(queue, sessionId),
      new Date().toISOString()
    );
  }

  public getSessionSummaries(): ChatSessionSummary[] {
    for (const session of this.getCurrentWorkspaceSessions()) {
      if (session.messages.length) this.sessionSummaries.set(session.id, toSessionSummary(session, this.language));
      else this.sessionSummaries.delete(session.id);
    }
    return sortSessionSummariesByCreatedAt(Array.from(this.sessionSummaries.values())
      .filter((summary) => summary.workspaceKey === this.workspaceScope.key));
  }

  /**
   * "本次时间" of a conversation whose body is not resident, from its index row.
   *
   * A resident session is read through `executionTimeView()` instead, because the
   * live host clock is authoritative for it; this is only the last measured value
   * the row was saved with, and never a reason to load a body.
   */
  public getSessionExecutionMs(sessionId: string): number | undefined {
    if (!sessionId) return undefined;
    const value = this.sessionSummaries.get(sessionId)?.executionMs;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
  }

  public async getAllWorkspaceSummaries(): Promise<WorkspaceSummary[]> {
    return this.sessionStorage.listAllWorkspaceSummaries();
  }

  public async getOtherWorkspaceSessionSummaries(workspaceKey: string): Promise<ChatSessionSummary[]> {
    const normalizedWorkspaceKey = workspaceKey.trim();
    if (!normalizedWorkspaceKey || normalizedWorkspaceKey === this.workspaceScope.key) {
      return [];
    }

    if (this.sessionStorage.listWorkspaceSessionSummaries) {
      return await this.sessionStorage.listWorkspaceSessionSummaries(normalizedWorkspaceKey);
    }
    const sessions = await this.sessionStorage.loadWorkspaceSessions(normalizedWorkspaceKey);
    return sessions.filter(session => session.messages.length > 0).map((session) => toSessionSummary(session, this.language));
  }

  /** Display-only summary listing for any project, including the current one.
   * Read-only: never loads a session body or writes storage. */
  public async getWorkspaceSessionSummaries(workspaceKey: string): Promise<ChatSessionSummary[]> {
    const normalizedWorkspaceKey = workspaceKey.trim();
    if (!normalizedWorkspaceKey) return [];
    if (this.sessionStorage.listWorkspaceSessionSummaries) {
      return await this.sessionStorage.listWorkspaceSessionSummaries(normalizedWorkspaceKey);
    }
    if (normalizedWorkspaceKey !== this.workspaceScope.key) {
      const sessions = await this.sessionStorage.loadWorkspaceSessions(normalizedWorkspaceKey);
      return sessions.filter(session => session.messages.length > 0).map((session) => toSessionSummary(session, this.language));
    }
    return this.getSessionSummaries();
  }

  public async deleteOtherWorkspaceSessions(workspaceKey: string, sessionIds: string[]): Promise<number> {
    const normalizedWorkspaceKey = workspaceKey.trim();
    if (!normalizedWorkspaceKey || normalizedWorkspaceKey === this.workspaceScope.key) {
      return 0;
    }

    const ids = new Set(sessionIds.filter((sessionId) => typeof sessionId === 'string' && sessionId.trim()));
    if (!ids.size) {
      return 0;
    }

    const summaries = await this.getOtherWorkspaceSessionSummaries(normalizedWorkspaceKey);
    const deletedCount = summaries.filter((session) => ids.has(session.id)).length;
    if (!deletedCount) {
      return 0;
    }

    await this.sessionStorage.deleteWorkspaceSessions(normalizedWorkspaceKey, Array.from(ids));
    return deletedCount;
  }

  public async deleteOtherWorkspace(workspaceKey: string): Promise<void> {
    const normalizedWorkspaceKey = workspaceKey.trim();
    if (!normalizedWorkspaceKey || normalizedWorkspaceKey === this.workspaceScope.key) {
      return;
    }

    await this.sessionStorage.deleteEntireWorkspace(normalizedWorkspaceKey);
  }

  private async load(options: { fresh?: boolean } = {}): Promise<void> {
    // Any in-flight startup warm-up becomes passive before this read starts.
    this.loadGeneration += 1;
    const stored = await this.sessionStorage.loadWorkspace(this.workspaceScope, options);
    // Production activation explicitly starts blank. Adapters may return bodies
    // for deliberate restore callers, but they cannot select them in fresh mode.
    const sessions = options.fresh ? [] : normalizeStoredSessions(
      { sessions: stored.sessions },
      this.workspaceScope,
      { legacyApprovalMode: stored.legacyApprovalMode }
    );

    this.sessions = sessions.filter((session) => this.isInCurrentWorkspace(session));
    this.sessionSummaries = new Map((stored.sessionSummaries ?? this.sessions.map((session) => toSessionSummary(session, this.language)))
      .filter((summary) => summary.workspaceKey === this.workspaceScope.key)
      .map((summary) => [summary.id, summary]));
    this.activeSessionIdValue = !options.fresh && typeof stored.activeSessionId === 'string' ? stored.activeSessionId : '';
    this.ensureActiveSession();
    this.compact();
    // Align the project queue with what is actually on disk. A queue failure must
    // never block session loading; the derived mode simply stays unavailable.
    if (this.projectQueue) {
      try { await this.ensureProjectQueue(); } catch { /* ordering stays advisory until the next save */ }
    }
  }

  private ensureActiveSession(): ChatSession {
    const currentSessions = this.getCurrentWorkspaceSessions();
    const existing = currentSessions.find((session) => session.id === this.activeSessionIdValue);
    if (existing) {
      this.setActiveSessionId(existing.id);
      return existing;
    }

    // No conversation to inherit from: the documented defaults apply (Ask, 80 %,
    // Effort Off) and the model follows the system default.
    const fallback = currentSessions[0]
      ?? createEmptySession(this.language, this.workspaceScope, undefined);
    if (!currentSessions.length) {
      this.sessions.unshift(fallback);
    }
    this.setActiveSessionId(fallback.id);
    return fallback;
  }

  private compact(): void {
    const activeSession = this.ensureActiveSession();
    const sessionsByWorkspace = new Map<string, ChatSession[]>();
    for (const session of this.sessions) {
      if (!session.workspaceKey) {
        session.workspaceKey = this.workspaceScope.key;
        session.workspaceName = this.workspaceScope.name;
        session.workspaceFolders = this.workspaceScope.folderUris;
      }

      const isActive = session.id === activeSession.id;
      if (!isActive && !session.messages.length) {
        this.sessionSummaries.delete(session.id);
        continue;
      }

      const sessions = sessionsByWorkspace.get(session.workspaceKey) ?? [];
      sessions.push(session);
      sessionsByWorkspace.set(session.workspaceKey, sessions);
    }

    const compacted: ChatSession[] = [];
    for (const sessions of sessionsByWorkspace.values()) {
      const sorted = sortSessionsByUpdatedAt(sessions);
      let storedNonFavoriteContentSessions = 0;
      for (const session of sorted) {
        const isActive = session.id === activeSession.id;
        if (isActive || session.isFavorite || this.titleSessionPins.has(JSON.stringify([session.workspaceKey, session.id]))) {
          compacted.push(session);
          continue;
        }

        if (session.messages.length && storedNonFavoriteContentSessions < MAX_STORED_SESSIONS) {
          compacted.push(session);
          storedNonFavoriteContentSessions += 1;
        }
      }
    }

    this.sessions = sortSessionsByUpdatedAt(compacted);
    for (const session of this.sessions) {
      if (session.messages.length) this.sessionSummaries.set(session.id, toSessionSummary(session, this.language));
      else this.sessionSummaries.delete(session.id);
    }
    this.setActiveSessionId(activeSession.id);
  }

  private async loadSessionById(sessionId: string, cacheLoadedSession = true): Promise<ChatSession | undefined> {
    const workspaceKey = this.workspaceScope.key;
    if (this.deletedSessionKeys.has(this.sessionIdentity(sessionId))
      || await this.sessionStorage.isSessionDeleted?.(workspaceKey, sessionId)) return undefined;
    if (workspaceKey !== this.workspaceScope.key) return undefined;
    const loaded = this.sessions.find((item) => item.id === sessionId && this.isInCurrentWorkspace(item));
    if (loaded) {
      return loaded;
    }
    if (!this.sessionSummaries.has(sessionId) || !this.sessionStorage.loadSession) {
      return undefined;
    }
    const session = await this.sessionStorage.loadSession(workspaceKey, sessionId,
      cacheLoadedSession ? undefined : { readOnly: true });
    if (!session || session.id !== sessionId || workspaceKey !== this.workspaceScope.key
      || !this.sessionSummaries.has(sessionId) || !this.isInCurrentWorkspace(session)) {
      return undefined;
    }
    const current = this.getSessionById(sessionId);
    if (current) return current;
    if (cacheLoadedSession) this.sessions.push(session);
    return session;
  }

  private getCurrentWorkspaceSessions(): ChatSession[] {
    return sortSessionsByUpdatedAt(this.sessions.filter((session) => this.isInCurrentWorkspace(session)));
  }

  private isInCurrentWorkspace(session: ChatSession): boolean {
    return session.workspaceKey === this.workspaceScope.key;
  }

  private setActiveSessionId(sessionId: string): void {
    this.activeSessionIdValue = sessionId;
  }
}

/**
 * A new conversation.
 *
 * `inherited` is the resolved snapshot of the conversation it was created from
 * (the one the user is leaving); `undefined` means there was nothing to inherit,
 * so the documented defaults apply: Ask, 80 % (balanced), Effort Off, and the
 * system default model.
 */
export function createEmptySession(
  language: KeepseekLanguage = getConfiguredKeepseekLanguage(),
  workspaceScope: WorkspaceSessionScope = getCurrentWorkspaceSessionScope(),
  inherited?: SessionCommandSettings
): ChatSession {
  const now = new Date().toISOString();
  const commandSettings = inherited
    ? cloneSessionCommandSettings(inherited)
    : {
      approvalMode: normalizeSessionApprovalMode(undefined),
      agentSettings: { ...DEFAULT_SESSION_AGENT_SETTINGS }
    };
  return {
    id: randomUUID(),
    title: localize(language, 'defaultSessionTitle'),
    autoTitle: normalizeSessionTitle(undefined, undefined),
    messages: [],
    executionTime: { version: 2, byTask: {}, incomplete: false },
    approvalMode: commandSettings.approvalMode,
    agentSettings: commandSettings.agentSettings,
    ...(commandSettings.modelSelection ? { modelSelection: commandSettings.modelSelection } : {}),
    commandSettingsVersion: SESSION_COMMAND_SETTINGS_VERSION,
    activeSkillIds: [],
    requestProtocol: createNewSessionRequestProtocol(now),
    createdAt: now,
    updatedAt: now,
    workspaceKey: workspaceScope.key,
    workspaceName: workspaceScope.name,
    workspaceFolders: workspaceScope.folderUris,
    isFavorite: false
  };
}

export function createSessionTitle(prompt: string, language: KeepseekLanguage = getConfiguredKeepseekLanguage()): string {
  const normalized = prompt.replace(/\s+/gu, ' ').trim();
  if (!normalized) {
    return localize(language, 'defaultSessionTitle');
  }
  return normalized.length > 48 ? `${normalized.slice(0, 48)}...` : normalized;
}

function toSessionSummary(session: ChatSession, language: KeepseekLanguage): ChatSessionSummary {
  return {
    id: session.id,
    title: session.title || localize(language, 'defaultSessionTitle'),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    workspaceKey: session.workspaceKey,
    workspaceName: session.workspaceName,
    isFavorite: Boolean(session.isFavorite),
    customTitle: session.customTitle,
    // The one derivation shared with the workspace index: the list's optional
    // order must never be computed a second way.
    lastCompletedAt: deriveSessionLastCompletedAt(session) || undefined,
    // The durable run conclusion travels with the row, so the index can still
    // describe a conversation whose body is not resident.
    runStatus: deriveSessionRunSummaryStatus(session),
    // "本次时间" travels with the row too: a history row that is not resident
    // still reports the length of its current task instead of a date.
    executionMs: executionTimeView(session).currentMs,
    // Derived mirror only: the project-wide approve-all pass reads it to skip
    // `ask` conversations without decoding their bodies.
    approvalMode: normalizeSessionApprovalMode(session.approvalMode)
  };
}

function copyMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    id: randomUUID(),
    isStreaming: undefined,
    runCheckpoint: undefined,
    runCheckpointArchive: undefined,
    runDetails: message.runDetails ? cloneRunDetails(message.runDetails) : undefined
  };
}

export function getVisibleMessages(
  messages: ChatMessage[],
  models: readonly import('../shared/types').KeepseekModel[] = [],
  options: { includeActivityNodes?: boolean } = {}
): ChatMessage[] {
  const language = getConfiguredKeepseekLanguage();
  const includeActivityNodes = options.includeActivityNodes !== false;
  return messages.map(({
    runCheckpoint,
    runCheckpointArchive,
    dynamicContextHash: _dynamicContextHash,
    expandedContent: _expandedContent,
    providerReplay: _providerReplay,
    toolRounds: _toolRounds,
    ...message
  }) => {
    // Tool durations come from the recorded run details exactly once, then feed
    // both the duration projection below and the derived activity nodes.
    const toolDurations = projectToolDurations(message.runDetails);
    return {
      ...message,
      ...(includeActivityNodes ? buildVisibleActivityNodes({
        message,
        toolRounds: _toolRounds,
        runCheckpoint,
        toolDurations,
        language
      }) : {}),
      runState: runCheckpoint ? (() => {
        const resumableBudgetPause = isResumableToolBudgetCheckpoint(runCheckpoint);
        return {
          taskId: runCheckpoint.taskId,
          status: resumableBudgetPause ? 'interrupted' : runCheckpoint.status,
          stopReason: resumableBudgetPause ? 'budget_pause' : runCheckpoint.stopReason,
          usedMs: runCheckpoint.usedMs, maxExecutionMs: runCheckpoint.maxExecutionMs, limitSource: runCheckpoint.limitSource,
          attempt: runCheckpoint.attempt, modelRequests: runCheckpoint.modelRequests, retries: runCheckpoint.retries,
          lastNetworkAt: runCheckpoint.lastNetworkAt, lastEventAt: runCheckpoint.lastEventAt, lastContentAt: runCheckpoint.lastContentAt,
          requestStartedAt: runCheckpoint.requestStartedAt, lastStepAt: runCheckpoint.lastStepAt, steps: (runCheckpoint.state?.toolRounds.reduce((count, round) => count + round.toolResults.length, 0) ?? 0) + Object.keys(runCheckpoint.state?.pending?.results ?? {}).length,
          outputBudget: runCheckpoint.lastRequestBudget,
          outputFailure: runCheckpoint.outputFailure ? { finishReason: runCheckpoint.outputFailure.finishReason,
            requestId: runCheckpoint.outputFailure.requestId, toolsExecuted: 0 as const } : undefined,
          outputBudgetMigrations: runCheckpoint.outputBudgetMigrations,
          canResume: runCheckpoint.status !== 'running' && !recoveryBlocker(runCheckpoint, models.find((model) => model.sourceId === runCheckpoint.source.sourceId && model.id === runCheckpoint.source.modelId)),
          blocker: recoveryBlocker(runCheckpoint, models.find((model) => model.sourceId === runCheckpoint.source.sourceId && model.id === runCheckpoint.source.modelId)), error: runCheckpoint.error
        };
      })() : runCheckpointArchive?.summary,
      ...(message.runDetails ? { runDetails: {
        ...message.runDetails,
        toolCalls: message.runDetails.toolCalls.map((tool) => {
          if (!['keepseek_delegate_task', 'keepseek_delegate_parallel', 'keepseek_read_subagent_result'].includes(tool.name)) {
            return tool;
          }
          return {
            id: tool.id, name: tool.name, status: tool.status,
            startedAt: tool.startedAt, endedAt: tool.endedAt, durationMs: tool.durationMs,
            riskLevel: tool.riskLevel, scope: tool.scope, truncated: tool.truncated
          };
        })
      } } : {})
    };
  });
}

/**
 * Duration lookup for one message: `runDetails.toolCalls` is the only recorded
 * source, so an id that is missing simply has no duration.
 */
function projectToolDurations(runDetails: ChatMessage['runDetails']): Record<string, number> {
  const durations: Record<string, number> = {};
  for (const tool of runDetails?.toolCalls ?? []) {
    if (typeof tool.durationMs === 'number') durations[tool.id] = tool.durationMs;
  }
  return durations;
}

/**
 * Derived nodes are recomputed only when their inputs change. `postState()`
 * projects every visible message on each checkpoint, and a completed message
 * has immutable rounds, so caching by input identity keeps tool-result parsing
 * off that hot path without ever serving a stale list.
 *
 * The key is the message's rounds array itself. `getVisibleMessages()` creates a
 * new message object on every projection, so the rounds array it destructures is
 * the only identity that survives between projections (keying on the message
 * would miss every time); a rounds array is also a proper object key for the
 * WeakMap.
 */
const activityNodeCache = new WeakMap<object, {
  content: string;
  language: KeepseekLanguage;
  runDetails: unknown;
  nodes: ActivityNode[];
}>();

/**
 * Derived, render-only step list for one assistant message.
 *
 * A finished message derives its nodes from the recorded rounds; a streaming
 * message additionally shows the tool that is executing right now, which the
 * checkpoint already carries. Messages with nothing derived (DSML fallback,
 * historical transcripts) contribute no field at all, so the Webview keeps its
 * original whole-message rendering.
 */
function buildVisibleActivityNodes(input: {
  message: Omit<ChatMessage, 'runCheckpoint' | 'runCheckpointArchive' | 'toolRounds'>;
  toolRounds: ChatMessage['toolRounds'];
  runCheckpoint: ChatMessage['runCheckpoint'];
  toolDurations: Record<string, number>;
  language: KeepseekLanguage;
}): { activityNodes?: ActivityNode[] } {
  const { message, toolRounds, runCheckpoint, toolDurations, language } = input;
  if (message.role !== 'assistant') return {};
  if (!toolRounds?.length && !message.isStreaming) return {};
  // Only id and name are durable in `pending.executing`; the arguments are not
  // recorded, so the live row never claims a target it cannot prove.
  const pendingExecuting = message.isStreaming ? runCheckpoint?.state?.pending?.executing : undefined;
  // A streaming message changes on every delta and owns a live row; only a
  // settled message can be reused from the cache, keyed by its immutable rounds.
  const cacheable = !message.isStreaming;
  // The early return above already proves that a settled message has rounds, but
  // the type still admits `undefined`; `cacheRounds` turns that runtime invariant
  // into a compiler-visible object key without widening the WeakMap key type.
  const cacheRounds = cacheable ? toolRounds : undefined;
  if (cacheRounds) {
    const cached = activityNodeCache.get(cacheRounds);
    // runDetails supplies the durations, so it is part of the cache key too.
    if (cached && cached.content === message.content && cached.language === language
      && cached.runDetails === message.runDetails) {
      return { activityNodes: cached.nodes };
    }
  }
  const nodes = buildActivityNodes({
    content: message.content,
    toolRounds,
    toolDurations,
    language,
    ...(pendingExecuting ? { liveTool: { id: pendingExecuting.id, name: pendingExecuting.name } } : {})
  });
  if (nodes?.length && cacheRounds) {
    activityNodeCache.set(cacheRounds, {
      content: message.content, language, runDetails: message.runDetails, nodes
    });
  }
  return nodes?.length ? { activityNodes: nodes } : {};
}

export function getCurrentWorkspaceSessionScope(): WorkspaceSessionScope {
  const workspaceFolders = vscode.workspace.workspaceFolders ?? [];
  const folderUris = workspaceFolders.map((folder) => folder.uri.toString());
  if (vscode.workspace.workspaceFile) {
    return {
      key: `workspace:${vscode.workspace.workspaceFile.toString()}`,
      name: vscode.workspace.name || getUriLabel(vscode.workspace.workspaceFile),
      folderUris
    };
  }

  if (workspaceFolders.length) {
    return {
      key: `folders:${[...folderUris].sort().join('|')}`,
      name: vscode.workspace.name || workspaceFolders.map((folder) => folder.name).join(', '),
      folderUris
    };
  }

  return {
    key: 'no-workspace',
    name: vscode.workspace.name || 'No workspace',
    folderUris: []
  };
}

export interface StoredSessionNormalizationOptions {
  /**
   * Project approval mode of an old workspace index.
   *
   * A body written by the old design carries only a mirror of that project
   * decision, so it is not a per-conversation choice: adopting the project value
   * once keeps the conversation behaving exactly as it did before the switch to
   * session-scoped settings. Never consulted for a versioned body.
   */
  legacyApprovalMode?: ApprovalMode;
}

export function normalizeStoredSessions(
  value: unknown,
  workspaceScope: WorkspaceSessionScope,
  options: StoredSessionNormalizationOptions = {}
): ChatSession[] {
  if (!isRecord(value) || !Array.isArray(value.sessions)) {
    return [];
  }

  const language = getConfiguredKeepseekLanguage();
  const sessions: ChatSession[] = [];
  const seen = new Set<string>();
  const now = new Date().toISOString();

  for (const item of value.sessions) {
    if (!isRecord(item) || typeof item.id !== 'string' || seen.has(item.id)) {
      continue;
    }

    const messages = Array.isArray(item.messages)
      ? item.messages.map(normalizeStoredMessage).filter((message): message is ChatMessage => Boolean(message))
      : [];
    const createdAt = normalizeSessionTimestamp(item.createdAt, now);
    const updatedAt = normalizeSessionTimestamp(item.updatedAt, createdAt);
    const customTitle = typeof item.customTitle === 'string' && item.customTitle.trim()
      ? item.customTitle.trim()
      : undefined;
    const title = customTitle
      ?? (typeof item.title === 'string' && item.title.trim()
        ? item.title.trim()
        : createTitleFromMessages(messages, language));
    const workspaceKey = typeof item.workspaceKey === 'string' && item.workspaceKey.trim()
      ? item.workspaceKey.trim()
      : workspaceScope.key;
    const workspaceName = typeof item.workspaceName === 'string' && item.workspaceName.trim()
      ? item.workspaceName.trim()
      : workspaceScope.name;
    const workspaceFolders = Array.isArray(item.workspaceFolders)
      ? item.workspaceFolders.filter((folder): folder is string => typeof folder === 'string' && Boolean(folder))
      : workspaceScope.folderUris;
    const autoTitle = normalizeSessionTitle(item.autoTitle, customTitle, { messages });
    const requestProtocol = normalizeSessionRequestProtocol(item.requestProtocol);
    const commandSettings = resolveStoredCommandSettings(item, requestProtocol, options.legacyApprovalMode);

    sessions.push({
      id: item.id,
      title,
      autoTitle,
      messages,
      approvalMode: commandSettings.approvalMode,
      agentSettings: commandSettings.agentSettings,
      ...(commandSettings.modelSelection ? { modelSelection: commandSettings.modelSelection } : {}),
      commandSettingsVersion: SESSION_COMMAND_SETTINGS_VERSION,
      pendingHistoryTruncation: normalizePendingHistoryTruncation(item.pendingHistoryTruncation, item.id, normalizeStoredMessage),
      activeSkillIds: normalizeStringArray(item.activeSkillIds),
      externalReadRoots: normalizeStoredExternalReadRoots(item.externalReadRoots),
      externalReadFiles: normalizeStoredExternalReadFiles(item.externalReadFiles),
      projectScopeUri: normalizeProjectScopeUri(item.projectScopeUri),
      frozenImplicitSkillIds: normalizeStringArray(item.frozenImplicitSkillIds),
      requestProtocol,
      historyArchive: normalizeHistoryArchive(item.historyArchive),
      contextCompression: normalizeContextCompressionState(item.contextCompression),
      contextInstructions: typeof item.contextInstructions === 'string'
        ? item.contextInstructions
        : undefined,
      repairLoop: normalizeRepairLoopState(item.repairLoop),
      runStatusDismissal: normalizeRunStatusDismissal(item.runStatusDismissal),
      contextUsage: normalizeContextUsageEstimateValue(item.contextUsage),
      executionTime: reconcileExecutionTime(item.executionTime, messages),
      userTaskBudgets: normalizeUserTaskBudgets(item.userTaskBudgets),
      usageStats: normalizeSessionUsageStatsValue(item.usageStats),
      usageLedger: normalizeUsageLedgerValue(item.usageLedger),
      usageLedgerRef: normalizeUsageLedgerRef(item.usageLedgerRef, item.id),
      lastTurnUsage: normalizeTurnUsageStatsValue(item.lastTurnUsage),
      subagentUsageStats: normalizeSubagentSessionUsageStatsValue(item.subagentUsageStats),
      balance: normalizeBalanceStateValue(item.balance),
      promptCacheDiagnostics: normalizePromptCacheDiagnosticsValue(item.promptCacheDiagnostics),
      lastTraceLogUri: typeof item.lastTraceLogUri === 'string' && item.lastTraceLogUri.trim()
        ? item.lastTraceLogUri.trim()
        : undefined,
      createdAt,
      updatedAt,
      workspaceKey,
      workspaceName,
      workspaceFolders,
      isFavorite: item.isFavorite === true,
      customTitle
    });
    seen.add(item.id);
  }

  return sortSessionsByUpdatedAt(sessions);
}

/**
 * The command-menu values of a stored body.
 *
 * A versioned body is authoritative. A body from the old project-wide design
 * adopts the values that were actually in effect for it: the project approval
 * mode from the workspace index and the model lane its last provider request
 * used. Thinking / effort and the compact threshold had no per-conversation
 * source (they were workspace settings that no longer exist), so they take the
 * documented defaults.
 */
function resolveStoredCommandSettings(
  item: Record<string, unknown>,
  requestProtocol: SessionRequestProtocol | undefined,
  legacyApprovalMode: ApprovalMode | undefined
): { approvalMode: ApprovalMode; agentSettings: AgentSettings; modelSelection?: ModelSelection } {
  if (item.commandSettingsVersion === SESSION_COMMAND_SETTINGS_VERSION) {
    return {
      approvalMode: normalizeSessionApprovalMode(item.approvalMode),
      agentSettings: normalizeSessionAgentSettings(item.agentSettings),
      modelSelection: normalizeSessionModelSelection(item.modelSelection)
    };
  }
  return {
    approvalMode: normalizeSessionApprovalMode(legacyApprovalMode ?? item.approvalMode),
    agentSettings: { ...DEFAULT_SESSION_AGENT_SETTINGS },
    modelSelection: normalizeSessionModelSelection({
      sourceId: requestProtocol?.sourceId,
      modelId: requestProtocol?.modelId
    })
  };
}

/** Unknown shapes degrade to "no marker" instead of throwing: old data simply has none. */
function normalizeRunStatusDismissal(value: unknown): ChatSession['runStatusDismissal'] {
  if (!isRecord(value) || value.version !== 1) return undefined;
  if (typeof value.messageId !== 'string' || !value.messageId.trim()) return undefined;
  if (typeof value.dismissedAt !== 'string' || !value.dismissedAt.trim()) return undefined;
  return {
    version: 1,
    messageId: value.messageId,
    ...(typeof value.proofAt === 'string' && value.proofAt.trim() ? { proofAt: value.proofAt } : {}),
    dismissedAt: value.dismissedAt
  };
}

function normalizeUsageLedgerRef(value: unknown, sessionId: string): ChatSession['usageLedgerRef'] {
  if (!isRecord(value) || value.version !== 2 || value.sessionId !== sessionId) return undefined;
  return {
    version: 2,
    sessionId,
    incomplete: value.incomplete === true,
    ...(Number.isSafeInteger(value.damagedBucketCount) && Number(value.damagedBucketCount) > 0
      ? { damagedBucketCount: Number(value.damagedBucketCount) } : {})
  };
}

function normalizeStoredMessage(value: unknown): ChatMessage | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.content !== 'string') {
    return undefined;
  }

  const role = value.role === 'user' || value.role === 'assistant' || value.role === 'system'
    ? value.role
    : undefined;
  if (!role) {
    return undefined;
  }

  return {
    id: value.id,
    userTask: normalizeUserTask(value.userTask),
    role,
    content: value.content,
    ...(value.externalHandoffContext !== undefined ? { externalHandoffContext: value.externalHandoffContext !== false } : {}),
    // Host-only frozen prompt. An unverifiable block is dropped while the message
    // itself is kept, so a tampered hash never surfaces as the frozen output.
    ...(normalizeHandoffPromptBlock(value.handoffPrompt) ? { handoffPrompt: normalizeHandoffPromptBlock(value.handoffPrompt) } : {}),
    expandedContent: typeof value.expandedContent === 'string' ? value.expandedContent : undefined,
    createdAt: normalizeSessionTimestamp(value.createdAt, new Date().toISOString()),
    modelId: typeof value.modelId === 'string' ? value.modelId : undefined,
    reasoningContent: typeof value.reasoningContent === 'string' ? value.reasoningContent : undefined,
    providerContent: typeof value.providerContent === 'string' ? value.providerContent : undefined,
    dynamicContextHash: typeof value.dynamicContextHash === 'string' && /^[a-f0-9]{64}$/u.test(value.dynamicContextHash)
      ? value.dynamicContextHash : undefined,
    contextMeta: normalizeMessageContextMeta(value.contextMeta),
    usedSkills: normalizeMessageUsedSkills(value.usedSkills),
    attachments: normalizeMessageAttachments(value.attachments),
    runCheckpoint: normalizeRunCheckpoint(value.runCheckpoint),
    runCheckpointArchive: normalizeCheckpointArchive(value.runCheckpointArchive),
    runDetails: normalizeRunDetails(value.runDetails, true),
    toolRounds: normalizeAgentToolRounds(value.toolRounds),
    providerReplay: normalizeProviderReplay(value.providerReplay)
  };
}

function normalizeCheckpointArchive(value: unknown): ChatMessage['runCheckpointArchive'] {
  if (!isRecord(value) || value.version !== 1 || typeof value.objectHash !== 'string'
    || !/^[a-f0-9]{64}$/u.test(value.objectHash) || !isRecord(value.summary)) return undefined;
  const s = value.summary;
  if (typeof s.taskId !== 'string' || !['running', 'interrupted', 'completed', 'blocked'].includes(String(s.status))) return undefined;
  const count = (key: string) => typeof s[key] === 'number' && Number.isFinite(s[key]) ? Math.max(0, Math.floor(s[key] as number)) : 0;
  return { version: 1, objectHash: value.objectHash,
    pendingTool: typeof value.pendingTool === 'boolean' ? value.pendingTool : undefined, summary: {
    taskId: s.taskId, status: s.status === 'running' ? 'interrupted' : String(s.status),
    stopReason: s.status === 'running' ? 'extension_restart' : typeof s.stopReason === 'string' ? s.stopReason : undefined,
    usedMs: count('usedMs'), maxExecutionMs: count('maxExecutionMs'), attempt: count('attempt'),
    modelRequests: count('modelRequests'), retries: count('retries'), steps: count('steps'),
    limitSource: typeof s.limitSource === 'string' ? s.limitSource : '', canResume: false,
    error: typeof s.error === 'string' ? s.error : undefined
  } };
}

function createNewSessionRequestProtocol(now: string): SessionRequestProtocol {
  return {
    version: CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION,
    serializationStrategy: 'provider-projection-v2',
    toolSchemaVersion: CURRENT_PROVIDER_TOOL_SCHEMA_VERSION,
    toolNames: [],
    createdAt: now
  };
}

function normalizeSessionRequestProtocol(value: unknown): SessionRequestProtocol | undefined {
  if (!isRecord(value) || value.version !== CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION
    || value.toolSchemaVersion !== CURRENT_PROVIDER_TOOL_SCHEMA_VERSION
    || value.serializationStrategy !== 'provider-projection-v2') return undefined;
  return {
    version: CURRENT_PROVIDER_REQUEST_PROTOCOL_VERSION,
    serializationStrategy: 'provider-projection-v2',
    toolSchemaVersion: CURRENT_PROVIDER_TOOL_SCHEMA_VERSION,
    toolNames: normalizeStringArray(value.toolNames),
    modelId: typeof value.modelId === 'string' && value.modelId.trim() ? value.modelId.trim() : undefined,
    sourceId: typeof value.sourceId === 'string' && value.sourceId.trim() ? value.sourceId.trim() : undefined,
    providerId: typeof value.providerId === 'string' && value.providerId.trim() ? value.providerId.trim() : undefined,
    baseUrl: typeof value.baseUrl === 'string' && value.baseUrl.trim() ? value.baseUrl.trim() : undefined,
    createdAt: normalizeSessionTimestamp(value.createdAt, new Date().toISOString()),
    lastProviderRequestAt: normalizeOptionalTimestamp(value.lastProviderRequestAt),
    lastDynamicContextHash: typeof value.lastDynamicContextHash === 'string' && value.lastDynamicContextHash.trim()
      ? value.lastDynamicContextHash.trim()
      : undefined
  };
}

function normalizeHistoryArchive(value: unknown): HistoryArchiveEntry[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const entries: HistoryArchiveEntry[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isRecord(raw)
      || typeof raw.id !== 'string'
      || typeof raw.messageId !== 'string'
      || typeof raw.content !== 'string'
      || typeof raw.contentHash !== 'string'
      || seen.has(raw.id)) {
      continue;
    }
    const role = raw.role === 'user' || raw.role === 'assistant' || raw.role === 'system' || raw.role === 'tool'
      ? raw.role
      : undefined;
    if (!role) {
      continue;
    }
    seen.add(raw.id);
    entries.push({
      id: raw.id,
      messageId: raw.messageId,
      toolCallId: typeof raw.toolCallId === 'string' ? raw.toolCallId : undefined,
      toolName: typeof raw.toolName === 'string' ? raw.toolName : undefined,
      role,
      content: raw.content,
      contentHash: raw.contentHash,
      createdAt: normalizeSessionTimestamp(raw.createdAt, new Date().toISOString())
    });
  }
  return entries.length ? entries : undefined;
}

function normalizeAgentToolRounds(value: unknown): AgentToolRound[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const rounds = value.map(normalizeAgentToolRound).filter((round): round is AgentToolRound => Boolean(round));
  return rounds.length ? rounds : undefined;
}

function normalizeAgentToolRound(value: unknown): AgentToolRound | undefined {
  if (!isRecord(value) || !Array.isArray(value.toolCalls)) {
    return undefined;
  }
  const toolCalls = value.toolCalls.map(normalizeAgentToolCall).filter((call): call is AgentToolCall => Boolean(call));
  const toolResults = Array.isArray(value.toolResults)
    ? value.toolResults.map(normalizeAgentToolResult).filter((result): result is AgentToolResult => Boolean(result))
    : [];
  if (!toolCalls.length) {
    return undefined;
  }
  return {
    assistantContent: typeof value.assistantContent === 'string' ? value.assistantContent : null,
    reasoningContent: typeof value.reasoningContent === 'string' ? value.reasoningContent : null,
    toolCalls,
    toolResults
  };
}

function normalizeAgentToolCall(value: unknown): AgentToolCall | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || !isRecord(value.function)) {
    return undefined;
  }
  return {
    id: value.id,
    type: 'function',
    function: {
      name: typeof value.function.name === 'string' ? value.function.name : '',
      arguments: typeof value.function.arguments === 'string' ? value.function.arguments : ''
    }
  };
}

function normalizeAgentToolResult(value: unknown): AgentToolResult | undefined {
  if (!isRecord(value) || typeof value.toolCallId !== 'string' || typeof value.content !== 'string') {
    return undefined;
  }
  return {
    toolCallId: value.toolCallId,
    content: value.content
  };
}

function normalizeRunDetails(value: unknown, _restoring = false): ChatMessage['runDetails'] {
  if (!isRecord(value) || typeof value.runId !== 'string' || typeof value.modelId !== 'string') {
    return undefined;
  }
  const status = value.status === 'running'
    || value.status === 'succeeded'
    || value.status === 'waiting'
    || value.status === 'blocked'
    || value.status === 'failed'
    || value.status === 'stopped'
    ? value.status
    : 'failed';
  const modelRequests = isRecord(value.modelRequests) ? value.modelRequests : {};
  return {
    runId: value.runId,
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
    assistantMessageId: typeof value.assistantMessageId === 'string' ? value.assistantMessageId : undefined,
    backgroundRunId: typeof value.backgroundRunId === 'string' ? value.backgroundRunId : undefined,
    modelId: value.modelId,
    sourceId: typeof value.sourceId === 'string' ? value.sourceId : undefined,
    provider: typeof value.provider === 'string' ? value.provider : undefined,
    protocol: typeof value.protocol === 'string' ? value.protocol : undefined,
    status,
    startedAt: normalizeSessionTimestamp(value.startedAt, new Date().toISOString()),
    endedAt: normalizeOptionalTimestamp(value.endedAt),
    durationMs: typeof value.durationMs === 'number' ? Math.max(0, value.durationMs) : undefined,
    taskPlan: normalizeRunDetailsTaskPlan(value.taskPlan),
    delegation: normalizeRunDetailsDelegation(value.delegation),
    modelRequests: {
      requestCount: normalizeNonNegativeInteger(modelRequests.requestCount),
      // Attempt/response counters are part of the stored type and are rendered by
      // the usage panel. Rebuild them here or the round-trip drops them, which
      // both loses statistics and re-hashes the object on every load — turning a
      // read-only session open into a full graph rewrite.
      ...(normalizeOptionalNonNegativeInteger(modelRequests.providerAttemptCount) !== undefined
        ? { providerAttemptCount: normalizeOptionalNonNegativeInteger(modelRequests.providerAttemptCount) } : {}),
      ...(normalizeOptionalNonNegativeInteger(modelRequests.usageResponseCount) !== undefined
        ? { usageResponseCount: normalizeOptionalNonNegativeInteger(modelRequests.usageResponseCount) } : {}),
      messageCount: normalizeNonNegativeInteger(modelRequests.messageCount),
      exposedToolCount: normalizeNonNegativeInteger(modelRequests.exposedToolCount),
      maxOutputTokens: typeof modelRequests.maxOutputTokens === 'number' ? Math.max(0, modelRequests.maxOutputTokens) : undefined,
      thinkingEnabled: modelRequests.thinkingEnabled === true
    },
    toolCallCount: normalizeNonNegativeInteger(value.toolCallCount ?? (Array.isArray(value.toolCalls) ? value.toolCalls.length : 0)),
    toolCalls: Array.isArray(value.toolCalls)
      ? value.toolCalls.filter(isRecord).slice(0, 80).map((tool, index) => ({
          id: typeof tool.id === 'string' ? tool.id : `tool-${index + 1}`,
          name: typeof tool.name === 'string' ? tool.name : 'unknown_tool',
          startedAt: normalizeSessionTimestamp(tool.startedAt, new Date().toISOString()),
          endedAt: normalizeOptionalTimestamp(tool.endedAt),
          durationMs: typeof tool.durationMs === 'number' ? Math.max(0, tool.durationMs) : undefined,
          status: tool.status === 'succeeded' || tool.status === 'failed' || tool.status === 'denied' ? tool.status : 'running',
          argumentsSummary: typeof tool.argumentsSummary === 'string' ? tool.argumentsSummary.slice(0, 500) : undefined,
          resultSummary: typeof tool.resultSummary === 'string' ? tool.resultSummary.slice(0, 500) : undefined,
          riskLevel: tool.riskLevel === 'low' || tool.riskLevel === 'medium' || tool.riskLevel === 'high' ? tool.riskLevel : undefined,
          scope: typeof tool.scope === 'string' ? tool.scope as NonNullable<ChatMessage['runDetails']>['toolCalls'][number]['scope'] : undefined,
          truncated: tool.truncated === true
        }))
      : [],
    authorizations: Array.isArray(value.authorizations)
      ? value.authorizations.filter(isRecord).slice(0, 80).map((authorization) => ({
          toolName: typeof authorization.toolName === 'string' ? authorization.toolName : 'unknown_tool',
          allowed: authorization.allowed === true,
          riskLevel: authorization.riskLevel === 'low' || authorization.riskLevel === 'medium' ? authorization.riskLevel : 'high',
          scope: typeof authorization.scope === 'string' ? authorization.scope as NonNullable<ChatMessage['runDetails']>['authorizations'][number]['scope'] : 'workspace_write',
          source: normalizeAuthorizationSource(authorization.source),
          reason: typeof authorization.reason === 'string' ? authorization.reason.slice(0, 240) : undefined
        }))
      : [],
    changeSets: Array.isArray(value.changeSets)
      ? value.changeSets.filter(isRecord).slice(0, 20).map((changeSet) => ({
          id: typeof changeSet.id === 'string' ? changeSet.id : '',
          fileCount: normalizeNonNegativeInteger(changeSet.fileCount),
          status: normalizeChangeSetStatus(changeSet.status),
          operationSummary: typeof changeSet.operationSummary === 'string'
            ? changeSet.operationSummary.slice(0, 320)
            : undefined,
          labels: normalizeStringArray(changeSet.labels).slice(0, 256),
          files: Array.isArray(changeSet.files)
            ? changeSet.files.filter(isRecord).slice(0, 256).map((file, index) => ({
                id: typeof file.id === 'string' ? file.id : `file-${index + 1}`,
                label: typeof file.label === 'string' ? file.label.slice(0, 240) : `File ${index + 1}`,
                action: normalizeDraftEditAction(file.action),
                status: normalizeChangeSetFileStatus(file.status),
                error: typeof file.error === 'string' ? file.error.slice(0, 500) : undefined
              }))
            : undefined,
          appliedCount: normalizeNonNegativeInteger(changeSet.appliedCount),
          failedCount: normalizeNonNegativeInteger(changeSet.failedCount)
        })).filter((changeSet) => Boolean(changeSet.id))
      : [],
    validations: Array.isArray(value.validations)
      ? value.validations.filter(isRecord).slice(0, 20).map((validation) => ({
          script: validation.script === 'compile' || validation.script === 'lint' || validation.script === 'test' ? validation.script : undefined,
          ok: typeof validation.ok === 'boolean' ? validation.ok : undefined,
          exitCode: typeof validation.exitCode === 'number' ? validation.exitCode : undefined,
          durationMs: typeof validation.durationMs === 'number' ? Math.max(0, validation.durationMs) : undefined,
          errors: typeof validation.errors === 'number' ? Math.max(0, validation.errors) : undefined,
          warnings: typeof validation.warnings === 'number' ? Math.max(0, validation.warnings) : undefined,
          error: typeof validation.error === 'string' ? validation.error.slice(0, 500) : undefined
        }))
      : [],
    contextSources: Array.isArray(value.contextSources)
      ? value.contextSources.filter(isRecord).filter(source => source.kind === 'project-instructions' || source.kind === 'skill').slice(0, 40).map((source, index) => ({
          id: typeof source.id === 'string' ? source.id : `context-${index + 1}`,
          kind: source.kind === 'project-instructions' || source.kind === 'skill'
            ? source.kind
            : 'skill',
          label: typeof source.label === 'string' ? source.label.slice(0, 160) : 'Context source',
          uri: typeof source.uri === 'string' ? source.uri : undefined,
          source: typeof source.source === 'string' ? source.source.slice(0, 80) : undefined,
          scopeUri: normalizeProjectScopeUri(source.scopeUri),
          order: typeof source.order === 'number' && Number.isSafeInteger(source.order) && source.order >= 0 ? source.order : undefined,
          activation: source.activation === 'explicit' || source.activation === 'session'
            || source.activation === 'workspace-default' || source.activation === 'implicit'
            ? source.activation
            : undefined,
          reason: typeof source.reason === 'string' ? source.reason.slice(0, 240) : undefined,
          characterCount: normalizeNonNegativeInteger(source.characterCount),
          tokenEstimate: normalizeNonNegativeInteger(source.tokenEstimate),
          contentHash: typeof source.contentHash === 'string' ? source.contentHash.slice(0, 128) : '',
          truncated: source.truncated === true,
          scriptsPresent: source.scriptsPresent === true
        }))
      : [],
    contextDiscarded: Array.isArray(value.contextDiscarded)
      ? value.contextDiscarded.filter(isRecord).filter(source => source.kind === 'project-instructions' || source.kind === 'skill').slice(0, 80).map((source, index) => ({
          id: typeof source.id === 'string' ? source.id : `discarded-context-${index + 1}`,
          kind: source.kind === 'project-instructions' || source.kind === 'skill'
            ? source.kind
            : 'skill',
          uri: typeof source.uri === 'string' ? source.uri : undefined,
          reason: normalizeRunContextDiscardReason(source.reason),
          keptId: typeof source.keptId === 'string' ? source.keptId : undefined
        }))
      : [],
    contextDeduplication: isRecord(value.contextDeduplication)
      ? {
          before: normalizeNonNegativeInteger(value.contextDeduplication.before),
          after: normalizeNonNegativeInteger(value.contextDeduplication.after),
          discarded: normalizeNonNegativeInteger(value.contextDeduplication.discarded),
          truncated: value.contextDeduplication.truncated === true
      }
      : undefined,
    outputBudgets: Array.isArray(value.outputBudgets)
      ? value.outputBudgets.slice(-32).flatMap((item) => { const budget = normalizeRequestBudget(item); return budget ? [budget] : []; }) : undefined,
    outputTruncation: isRecord(value.outputTruncation) && value.outputTruncation.toolsExecuted === 0
      && typeof value.outputTruncation.finishReason === 'string' && typeof value.outputTruncation.requestId === 'string'
      ? { finishReason: value.outputTruncation.finishReason.slice(0, 80), requestId: value.outputTruncation.requestId.slice(0, 256), toolsExecuted: 0 } : undefined,
    cache: normalizeRunDetailsCache(value.cache),
    historySummaries: Array.isArray(value.historySummaries)
      ? value.historySummaries.filter(isRecord).slice(0, 32).map((summary) => ({
          modelId: typeof summary.modelId === 'string' && summary.modelId.trim() ? summary.modelId.trim() : undefined,
          sourceId: typeof summary.sourceId === 'string' && summary.sourceId.trim() ? summary.sourceId.trim() : undefined,
          provider: typeof summary.provider === 'string' && summary.provider.trim() ? summary.provider.trim() : undefined,
          createdAt: normalizeSessionTimestamp(summary.createdAt, new Date().toISOString())
        }))
      : undefined,
    contextEpochs: Array.isArray(value.contextEpochs)
      ? value.contextEpochs.filter(isRecord).slice(0, 128).map((epoch) => ({
          index: normalizeNonNegativeInteger(epoch.index),
          reason: typeof epoch.reason === 'string' ? epoch.reason.slice(0, 120) : 'unknown',
          estimatedPromptTokens: normalizeNonNegativeInteger(epoch.estimatedPromptTokens),
          afterEstimatedPromptTokens: typeof epoch.afterEstimatedPromptTokens === 'number'
            ? normalizeNonNegativeInteger(epoch.afterEstimatedPromptTokens) : undefined,
          actualPromptTokens: typeof epoch.actualPromptTokens === 'number'
            ? normalizeNonNegativeInteger(epoch.actualPromptTokens) : undefined,
          declaredWindowTokens: normalizeNonNegativeInteger(epoch.declaredWindowTokens),
          learnedEffectiveWindowTokens: normalizeNonNegativeInteger(epoch.learnedEffectiveWindowTokens),
          reusablePrefixTokensEstimate: typeof epoch.reusablePrefixTokensEstimate === 'number'
            ? normalizeNonNegativeInteger(epoch.reusablePrefixTokensEstimate) : undefined,
          estimatedCacheResetTokens: typeof epoch.estimatedCacheResetTokens === 'number'
            ? normalizeNonNegativeInteger(epoch.estimatedCacheResetTokens) : undefined,
          summaryKind: epoch.summaryKind === 'model' ? 'model' as const : 'host_fallback' as const
        }))
      : undefined,
    budgetStopReason: typeof value.budgetStopReason === 'string' ? value.budgetStopReason.slice(0, 120) : undefined,
    budgetPause: isRecord(value.budgetPause)
      && value.budgetPause.kind === 'explicit_tool_budget'
      && value.budgetPause.resumable === true
      ? {
          kind: 'explicit_tool_budget' as const,
          resumable: true as const,
          segment: normalizeNonNegativeInteger(value.budgetPause.segment)
        }
      : undefined,
    failureReason: typeof value.failureReason === 'string' ? value.failureReason.slice(0, 500) : undefined,
    traceLogUri: typeof value.traceLogUri === 'string' ? value.traceLogUri : undefined,
    truncated: value.truncated === true
  };
}

function normalizeRunDetailsCache(
  value: unknown
): NonNullable<ChatMessage['runDetails']>['cache'] {
  if (!isRecord(value)) {
    return undefined;
  }
  const providerDataStatus = value.providerDataStatus === 'reported'
    || value.providerDataStatus === 'partial'
    || value.providerDataStatus === 'unavailable'
    ? value.providerDataStatus
    : 'unavailable';
  return {
    cacheHitTokens: typeof value.cacheHitTokens === 'number' && value.cacheHitTokens >= 0
      ? Math.floor(value.cacheHitTokens)
      : undefined,
    cacheMissTokens: typeof value.cacheMissTokens === 'number' && value.cacheMissTokens >= 0
      ? Math.floor(value.cacheMissTokens)
      : undefined,
    hitRate: typeof value.hitRate === 'number' && value.hitRate >= 0
      ? Math.min(100, value.hitRate)
      : undefined,
    providerDataStatus,
    cacheLaneChanged: value.cacheLaneChanged === true,
    cacheMissPossibleReasons: Array.isArray(value.cacheMissPossibleReasons)
      ? value.cacheMissPossibleReasons.filter((reason): reason is string => typeof reason === 'string' && Boolean(reason.trim())).slice(0, 16)
      : [],
    // Cache-health metrics belong to the stored type. Dropping them makes the
    // re-encoded body differ from what was read even when nothing changed.
    ...cacheHealthCounts(value)
  };
}

/** Optional non-negative counters/ratios, preserved only when the source had a
 * valid value so that absent stays absent and the round-trip is stable. */
function cacheHealthCounts(value: Record<string, unknown>): Partial<NonNullable<ChatMessage['runDetails']>['cache']> {
  const result: Partial<NonNullable<ChatMessage['runDetails']>['cache']> = {};
  const ceiling = value.expectedRawHitRateCeiling;
  if (typeof ceiling === 'number' && Number.isFinite(ceiling) && ceiling >= 0) {
    result.expectedRawHitRateCeiling = Math.min(100, ceiling);
  }
  const efficiency = value.reuseEfficiency;
  if (typeof efficiency === 'number' && Number.isFinite(efficiency) && efficiency >= 0) {
    result.reuseEfficiency = Math.min(100, efficiency);
  }
  for (const key of ['healthyReusableRequestCount', 'anomalousReusableRequestCount',
    'controlledBoundaryRequestCount', 'providerCacheEvictionPossibleCount'] as const) {
    const count = normalizeOptionalNonNegativeInteger(value[key]);
    if (count !== undefined) result[key] = count;
  }
  return result;
}

function normalizeRunContextDiscardReason(
  value: unknown
): NonNullable<ChatMessage['runDetails']>['contextDiscarded'][number]['reason'] {
  switch (value) {
    case 'duplicate_uri':
    case 'duplicate_content':
    case 'duplicate_skill':
    case 'ambiguous_name':
    case 'budget_exhausted':
    case 'workspace_untrusted':
    case 'disabled':
    case 'implicit_not_allowed':
    case 'not_matched':
    case 'implicit_limit':
    case 'load_failed':
      return value;
    default:
      return 'load_failed';
  }
}

function normalizeRunDetailsTaskPlan(value: unknown): NonNullable<ChatMessage['runDetails']>['taskPlan'] {
  if (!isRecord(value) || typeof value.goal !== 'string') {
    return undefined;
  }
  const status = value.status === 'running'
    || value.status === 'blocked'
    || value.status === 'completed'
    || value.status === 'failed'
    || value.status === 'stopped'
    ? value.status
    : 'failed';
  return {
    status,
    goal: value.goal.slice(0, 320),
    updateCount: normalizeNonNegativeInteger(value.updateCount),
    completedSteps: normalizeNonNegativeInteger(value.completedSteps),
    totalSteps: normalizeNonNegativeInteger(value.totalSteps),
    blockers: normalizeStringArray(value.blockers).slice(0, 10)
  };
}

function normalizeAuthorizationSource(value: unknown): NonNullable<ChatMessage['runDetails']>['authorizations'][number]['source'] {
  return value === 'low_risk' || value === 'user_denied' ? value : 'user_denied';
}

function normalizeChangeSetStatus(value: unknown): NonNullable<ChatMessage['runDetails']>['changeSets'][number]['status'] {
  return value === 'pending'
    || value === 'partially_applied'
    || value === 'applied'
    || value === 'partially_failed'
    || value === 'uncertain'
    || value === 'reverted'
    || value === 'superseded'
    || value === 'discarded'
    ? value
    : 'pending';
}

function normalizeChangeSetFileStatus(value: unknown): NonNullable<NonNullable<ChatMessage['runDetails']>['changeSets'][number]['files']>[number]['status'] {
  return value === 'applied'
    || value === 'superseded'
    || value === 'discarded'
    || value === 'apply_failed'
    || value === 'reverted'
    || value === 'revert_failed'
    ? value
    : 'pending';
}

function normalizeDraftEditAction(value: unknown): NonNullable<NonNullable<ChatMessage['runDetails']>['changeSets'][number]['files']>[number]['action'] {
  return value === 'create' || value === 'delete' || value === 'move' ? value : 'modify';
}

function cloneRunDetails(details: NonNullable<ChatMessage['runDetails']>): NonNullable<ChatMessage['runDetails']> {
  return normalizeRunDetails(details) ?? details;
}

function normalizeNonNegativeInteger(value: unknown): number {
  return normalizePositiveInteger(value, 0);
}

/** Absent stays absent. Coercing through `Number()` would turn a missing
 * counter into an explicit 0, which changes the encoded bytes and defeats
 * content-addressed reuse between the read and the next write. */
function normalizeOptionalNonNegativeInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

/**
 * 外部读取目录根的持久化别名表。
 *
 * 只做「当前格式可读」的形状校验：必须是数组，每项 alias 与 uri 都是字符串，
 * alias 匹配 `^ext-[0-9a-f]{12}$`，uri 可被 Uri.parse 且 scheme 为 file；任何一项
 * 不合法就整体降级为 undefined（不抛错、不阻塞加载）。授权判定不在这里——恢复时
 * 仍要逐项复查 scheme 与禁止根（R2）。
 */
function normalizeStoredExternalReadRoots(value: unknown): Array<{ alias: string; uri: string }> | undefined {
  return normalizeStoredExternalReadGrantTable(value, MAX_STORED_EXTERNAL_READ_ROOTS);
}

/** 外部精确文件授权表；与目录根分开存储，校验规则相同但上限独立。 */
function normalizeStoredExternalReadFiles(value: unknown): Array<{ alias: string; uri: string }> | undefined {
  return normalizeStoredExternalReadGrantTable(value, MAX_STORED_EXTERNAL_READ_FILES);
}

function normalizeStoredExternalReadGrantTable(value: unknown, maxEntries: number): Array<{ alias: string; uri: string }> | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  if (value.length > maxEntries) {
    return undefined;
  }
  const roots: Array<{ alias: string; uri: string }> = [];
  for (const item of value) {
    // 严格形状校验：任何一项不合法就整体降级，不保留「看起来能用」的子集。
    if (!isRecord(item) || typeof item.alias !== 'string' || typeof item.uri !== 'string') {
      return undefined;
    }
    const alias = item.alias.trim();
    const uri = item.uri.trim();
    if (!EXTERNAL_READ_ALIAS_PATTERN.test(alias) || !isLocalFileUri(uri)) {
      return undefined;
    }
    roots.push({ alias, uri });
  }
  return roots.length ? roots : undefined;
}

/** 外部读取根目录别名：`ext-` 加根 URI sha256 的前 12 位十六进制（同 getExternalReadAlias）。 */
const EXTERNAL_READ_ALIAS_PATTERN = /^ext-[0-9a-f]{12}$/u;

/** 别名表的 uri 必须是扩展宿主上的本地文件：可被 Uri.parse 且 scheme 为 file。 */
function isLocalFileUri(value: string): boolean {
  if (!value) {
    return false;
  }
  try {
    return vscode.Uri.parse(value).scheme === 'file';
  } catch {
    return false;
  }
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') {
      continue;
    }
    const normalized = item.trim();
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }
  return result;
}

function normalizeMessageUsedSkills(value: unknown): ChatMessage['usedSkills'] {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const usedSkills = value
    .filter(isRecord)
    .map((item) => {
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const source = item.source === 'workspace'
        || item.source === 'agentsWorkspace'
        || item.source === 'user'
        || item.source === 'agentsUser'
        || item.source === 'admin'
        || item.source === 'builtin'
        || item.source === 'codexPlugin'
        ? item.source
        : undefined;
      return id && name && source ? { id, name, source } : undefined;
    })
    .filter((item): item is NonNullable<ChatMessage['usedSkills']>[number] => Boolean(item));
  return usedSkills.length ? usedSkills : undefined;
}

function normalizeMessageAttachments(value: unknown): ChatMessage['attachments'] {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const attachments: NonNullable<ChatMessage['attachments']> = [];
  const seenIds = new Set<string>();
  for (const item of value) {
    if (attachments.length >= MAX_MESSAGE_ATTACHMENTS) {
      break;
    }
    if (!isRecord(item)) {
      continue;
    }
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const sha256 = typeof item.sha256 === 'string' ? item.sha256 : '';
    const rawMimeType = item.mimeType;
    const mimeType = typeof rawMimeType === 'string'
      ? ATTACHMENT_MIME_TYPES.find((candidate) => candidate === rawMimeType)
      : undefined;
    const scope = item.scope === 'user' || item.scope === 'tool' ? item.scope : undefined;
    const bytes = normalizeAttachmentCount(item.bytes);
    const width = normalizeAttachmentCount(item.width);
    const height = normalizeAttachmentCount(item.height);
    const createdAt = typeof item.createdAt === 'string' && item.createdAt.trim()
      ? item.createdAt
      : undefined;
    if (!id || id.length > 128 || seenIds.has(id) || item.kind !== 'image' || !scope || !mimeType
      || !/^[a-f0-9]{64}$/u.test(sha256) || bytes === undefined || width === undefined
      || height === undefined || !createdAt) {
      continue;
    }
    const originalBytes = normalizeAttachmentCount(item.originalBytes);
    const originalWidth = normalizeAttachmentCount(item.originalWidth);
    const originalHeight = normalizeAttachmentCount(item.originalHeight);
    const sourceName = typeof item.sourceName === 'string' && item.sourceName.trim()
      ? item.sourceName.trim().slice(0, 260)
      : undefined;
    seenIds.add(id);
    attachments.push({
      id,
      kind: 'image',
      scope,
      sha256,
      mimeType,
      bytes,
      width,
      height,
      ...(originalBytes === undefined ? {} : { originalBytes }),
      ...(originalWidth === undefined ? {} : { originalWidth }),
      ...(originalHeight === undefined ? {} : { originalHeight }),
      ...(sourceName ? { sourceName } : {}),
      createdAt
    });
  }
  return attachments.length ? attachments : undefined;
}

function normalizeAttachmentCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function normalizeMessageContextMeta(value: unknown): ChatMessageContextMeta | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const isProtected = value.isProtected === true;
  const protectedReason = typeof value.protectedReason === 'string' && value.protectedReason.trim()
    ? value.protectedReason.trim()
    : undefined;
  const displayKind = value.displayKind === 'draft_run_auto_continue'
    || value.displayKind === 'delegated_auto_continue'
    || value.displayKind === 'plan_execution_continuation'
    || value.displayKind === 'budget_auto_continue'
    ? value.displayKind
    : undefined;
  return isProtected || protectedReason || displayKind
    ? {
        isProtected,
        protectedReason,
        displayKind
      }
    : undefined;
}

function normalizeContextCompressionState(value: unknown): ContextCompressionState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const summaries = Array.isArray(value.summaries)
    ? value.summaries.map(normalizeHistorySummary).filter((summary): summary is HistorySummary => Boolean(summary))
    : [];
  const protectedMessageIds = Array.isArray(value.protectedMessageIds)
    ? Array.from(new Set(value.protectedMessageIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))))
    : [];
  const lastCompressedAt = normalizeOptionalTimestamp(value.lastCompressedAt);
  const lastFailureReason = typeof value.lastFailureReason === 'string' && value.lastFailureReason.trim()
    ? value.lastFailureReason.trim()
    : undefined;

  const lifecycle = isRecord(value.protectionState) && value.protectionState.version === 1 ? value.protectionState : undefined;
  const ids = (v: unknown) => Array.isArray(v) ? [...new Set(v.filter((id): id is string => typeof id === 'string' && !!id))] : [];
  const protectionState = lifecycle ? { version: 1 as const, pendingMessageIds: ids(lifecycle.pendingMessageIds), settledMessageIds: ids(lifecycle.settledMessageIds),
    settledFacts: normalizeHistoryWorkFacts(lifecycle.settledFacts) } : undefined;
  const attempt = value.lastCompression;
  const lastCompression = isRecord(attempt) && attempt.version === 1 && typeof attempt.fingerprint === 'string'
    && /^[a-f0-9]{64}$/u.test(attempt.fingerprint)
    && ['beforeTokens', 'afterTokens', 'netReleasedTokens', 'durationMs', 'protectedCount', 'compressibleCount'].every(key => typeof attempt[key] === 'number' && Number.isFinite(attempt[key]))
    ? { version: 1 as const, fingerprint: attempt.fingerprint, beforeTokens: Number(attempt.beforeTokens), afterTokens: Number(attempt.afterTokens),
      netReleasedTokens: Number(attempt.netReleasedTokens), durationMs: Number(attempt.durationMs), protectedCount: Number(attempt.protectedCount),
      compressibleCount: Number(attempt.compressibleCount), costKnown: attempt.costKnown === true } : undefined;
  if (!summaries.length && !protectedMessageIds.length && !lastCompressedAt && !lastFailureReason && !protectionState && !lastCompression) {
    return undefined;
  }

  return {
    version: normalizePositiveInteger(value.version, 1),
    summaries,
    protectedMessageIds,
    lastCompressedAt,
    lastFailureReason,
    protectionState, lastCompression
  };
}

function normalizeRepairLoopState(value: unknown): RepairLoopState | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const statuses: RepairLoopState['status'][] = [
    'idle',
    'validation_failed',
    'reading_problems',
    'generating_repair',
    'waiting_for_apply',
    'ready_for_validation',
    'running_validation',
    'completed',
    'blocked'
  ];
  const status = statuses.includes(value.status as RepairLoopState['status'])
    ? value.status as RepairLoopState['status']
    : undefined;
  if (!status) {
    return undefined;
  }
  const scripts = ['compile', 'lint', 'test'];
  const stopReasons: NonNullable<RepairLoopState['stopReason']>[] = [
    'waiting_for_apply',
    'repair_iteration_limit',
    'validation_passed',
    'authorization_denied',
    'repair_discarded'
  ];
  return {
    status,
    iteration: normalizePositiveInteger(value.iteration, 0),
    maxIterations: normalizePositiveInteger(value.maxIterations, 2),
    lastValidationScript: scripts.includes(String(value.lastValidationScript))
      ? value.lastValidationScript as RepairLoopState['lastValidationScript']
      : undefined,
    lastFailureSummary: typeof value.lastFailureSummary === 'string'
      ? value.lastFailureSummary.slice(0, 1000)
      : undefined,
    pendingDraftEditIds: normalizeStringArray(value.pendingDraftEditIds),
    stopReason: stopReasons.includes(value.stopReason as NonNullable<RepairLoopState['stopReason']>)
      ? value.stopReason as RepairLoopState['stopReason']
      : undefined
  };
}

function normalizeHistorySummary(value: unknown): HistorySummary | undefined {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.content !== 'string') {
    return undefined;
  }
  const now = new Date().toISOString();
  const content = value.content.trim();
  if (!content) {
    return undefined;
  }
  return {
    id: value.id,
    content,
    coveredMessageIds: Array.isArray(value.coveredMessageIds)
      ? Array.from(new Set(value.coveredMessageIds.filter((id): id is string => typeof id === 'string' && Boolean(id.trim()))))
      : [],
    createdAt: normalizeSessionTimestamp(value.createdAt, now),
    updatedAt: normalizeSessionTimestamp(value.updatedAt, normalizeSessionTimestamp(value.createdAt, now)),
    tokenEstimate: normalizePositiveInteger(value.tokenEstimate, 0),
    modelId: typeof value.modelId === 'string' && value.modelId.trim() ? value.modelId.trim() : undefined,
    sourceId: typeof value.sourceId === 'string' && value.sourceId.trim() ? value.sourceId.trim() : undefined,
    provider: typeof value.provider === 'string' && value.provider.trim() ? value.provider.trim() : undefined,
    provenance: normalizeSummaryProvenance(value.provenance),
    version: normalizePositiveInteger(value.version, 1)
  };
}

function normalizeSummaryProvenance(value: unknown): HistorySummary['provenance'] {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.messageHashes) || !isRecord(value.summaryHashes)) return undefined;
  const hashes = (input: Record<string, unknown>): Record<string, string> | undefined => {
    const entries = Object.entries(input);
    if (entries.some(([id, hash]) => !id || typeof hash !== 'string' || !/^[a-f0-9]{64}$/u.test(hash))) return undefined;
    return Object.fromEntries(entries) as Record<string, string>;
  };
  const messageHashes = hashes(value.messageHashes);
  const summaryHashes = hashes(value.summaryHashes);
  return messageHashes && summaryHashes ? { version: 1, messageHashes, summaryHashes } : undefined;
}

function createTitleFromMessages(messages: ChatMessage[], language: KeepseekLanguage = getConfiguredKeepseekLanguage()): string {
  const firstUserMessage = messages.find((message) => message.role === 'user');
  return firstUserMessage ? createSessionTitle(firstUserMessage.content, language) : localize(language, 'defaultSessionTitle');
}

/**
 * Display order for the history list: only `createdAt` moves a row, newest first,
 * with the id as a tie-break so two sessions created in the same millisecond
 * never swap places.
 *
 * Browsing, streaming, saving or favouriting a conversation changes `updatedAt`,
 * and a list that followed it reshuffled itself under the user's cursor — so
 * creation time is the only key here. When the user moves a row to the top, that
 * order lives in the Webview's memory alone: the Host keeps writing the creation
 * order, so a reload lands every row back where `createdAt` says. "Which
 * conversations are kept" is a separate question and keeps using
 * `sortSessionsByUpdatedAt`, as do the cross-workspace index and the retention pass.
 */
export function sortSessionSummariesByCreatedAt(sessions: ChatSessionSummary[]): ChatSessionSummary[] {
  return [...sessions].sort((left, right) => {
    const byCreation = getSessionCreatedTimestamp(right) - getSessionCreatedTimestamp(left);
    if (byCreation) return byCreation;
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
}

export function getSessionCreatedTimestamp(session: ChatSessionSummary): number {
  const createdAt = Date.parse(session.createdAt);
  if (Number.isFinite(createdAt)) return createdAt;
  const updatedAt = Date.parse(session.updatedAt);
  return Number.isFinite(updatedAt) ? updatedAt : 0;
}

export function sortSessionsByUpdatedAt(sessions: ChatSession[]): ChatSession[] {
  return [...sessions].sort((a, b) => getSessionUpdatedTimestamp(b) - getSessionUpdatedTimestamp(a));
}

export function getSessionUpdatedTimestamp(session: ChatSession): number {
  const updatedAt = Date.parse(session.updatedAt);
  if (Number.isFinite(updatedAt)) {
    return updatedAt;
  }

  const createdAt = Date.parse(session.createdAt);
  return Number.isFinite(createdAt) ? createdAt : 0;
}

function normalizeSessionTimestamp(value: unknown, fallback: string): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  return Number.isFinite(Date.parse(value)) ? value : fallback;
}

function normalizeOptionalTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  return Number.isFinite(Date.parse(value)) ? value : undefined;
}

function normalizePositiveInteger(value: unknown, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return fallback;
  }
  return Math.floor(number);
}

function getUriLabel(uri: vscode.Uri): string {
  const path = uri.fsPath || uri.path;
  const normalized = path.replace(/[\\/]+$/u, '');
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  return index >= 0 ? normalized.slice(index + 1) : normalized || uri.toString();
}

function normalizeProjectScopeUri(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 8192) return undefined;
  try { const uri = vscode.Uri.parse(value); return uri.scheme === 'file' && uri.path.startsWith('/') ? uri.toString() : undefined; }
  catch { return undefined; }
}

async function measureSessionSelection<T>(stage: string, sessionId: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const session = createHash('sha256').update(sessionId).digest('hex').slice(0, 12);
  console.info('[KeepSeek] interaction_stage', { stage, session, event: 'begin' });
  try {
    const result = await work();
    console.info('[KeepSeek] interaction_stage', { stage, session, event: 'end', elapsedMs: Math.max(0, performance.now() - started) });
    return result;
  } catch (error) {
    console.info('[KeepSeek] interaction_stage', { stage, session, event: 'failed', elapsedMs: Math.max(0, performance.now() - started) });
    throw error;
  }
}
