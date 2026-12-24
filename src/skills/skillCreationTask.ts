import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { writeJsonAtomic } from '../shared/atomicStorage';
import type { KeepseekLanguage } from '../shared/i18n';
import type { SkillDraftWarning } from './skillDraftGenerator';

/**
 * Create Skill is a task, not a request.
 *
 * One user submission starts a multi-round background Agent run that owns its
 * own phase state, cancellation, timeouts and terminal outcome. The dialog
 * subscribes by `taskId` instead of guessing liveness from "did my single
 * blocking request return yet".
 */

/** `draft_ready` ends the generation run while the pending draft still needs the
 * user's Apply; `applied` ends the whole task. */
export type SkillCreationTaskStatus =
  | 'queued'
  | 'running'
  | 'draft_ready'
  | 'applying'
  | 'applied'
  | 'failed'
  | 'cancelled';

export type SkillCreationPhase =
  | 'queued'
  | 'resolving_model_source'
  | 'reading_context'
  | 'generating'
  | 'validating'
  | 'repairing'
  | 'draft_ready'
  | 'applying'
  | 'applied'
  | 'failed'
  | 'cancelled';

/** Stable failure vocabulary: the dialog renders one readable line per reason. */
export type SkillCreationFailureReason =
  | 'no_model'
  | 'model_source_unavailable'
  | 'workspace_untrusted'
  | 'readonly_blocked'
  | 'stream_idle_timeout'
  | 'phase_timeout'
  | 'task_timeout'
  | 'validation_failed'
  | 'draft_conflict'
  | 'apply_failed'
  | 'cancelled'
  | 'unexpected';

export type SkillCreationTaskEventType =
  | 'taskStarted'
  | 'phaseChanged'
  | 'streamDelta'
  | 'toolCall'
  | 'draftUpdated'
  | 'draftReady'
  | 'taskFailed'
  | 'taskCancelled'
  | 'taskApplied';

/** Statuses after which the dialog stops waiting for more generation events. */
export const SKILL_CREATION_SETTLED_STATUSES: readonly SkillCreationTaskStatus[] =
  ['draft_ready', 'applied', 'failed', 'cancelled'];

export interface SkillCreationFileSnapshot {
  uri: string;
  label: string;
  sha256: string;
  chars: number;
}

/** Durable, content-free snapshot of one task. It never stores the requirement
 * text, the model output or credentials: only identity, phase, draft file
 * digests and the terminal reason. */
export interface SkillCreationTaskSnapshot {
  version: 1;
  taskId: string;
  requestId: string;
  status: SkillCreationTaskStatus;
  phase: SkillCreationPhase;
  sequence: number;
  name: string;
  scope: 'workspace' | 'global';
  label?: string;
  changeSetId?: string;
  files?: SkillCreationFileSnapshot[];
  warning?: SkillDraftWarning;
  error?: string;
  reason?: SkillCreationFailureReason;
  attempts?: number;
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
}

/** One host -> Webview task event. Counters and names only. */
export interface SkillCreationTaskEvent {
  taskId: string;
  requestId: string;
  sequence: number;
  type: SkillCreationTaskEventType;
  status: SkillCreationTaskStatus;
  phase: SkillCreationPhase;
  at: string;
  reason?: SkillCreationFailureReason;
  error?: string;
  toolName?: string;
  contentChars?: number;
  reasoningChars?: number;
  /** Tail of the latest upstream stream text, for the dialog's rolling line. */
  preview?: string;
  label?: string;
  attempt?: number;
  /** Automatic retry progress: the retry index and the retry budget. */
  retryAttempt?: number;
  retryMax?: number;
  retryReason?: string;
}

/** Structured, content-free observability record. */
export interface SkillCreationLogEntry {
  type: 'task_started' | 'phase_changed' | 'tool_call' | 'stream_idle' | 'cancel' | 'failure'
    | 'auto_retry' | 'draft_ready' | 'apply_started' | 'apply_finished';
  taskId: string;
  phase: SkillCreationPhase;
  elapsedMs: number;
  reason?: string;
  terminal?: boolean;
  attempt?: number;
  toolName?: string;
}

export const MAX_STORED_SKILL_CREATION_TASKS = 16;
const RECORD_DIRECTORY = 'skill-creation-tasks';

/** One readable line for a terminal reason; the detail is the host message. */
export function skillCreationReasonMessage(
  language: KeepseekLanguage,
  reason: SkillCreationFailureReason,
  detail?: string
): string {
  return localizeReason(language, reason, detail);
}

function localizeReason(language: KeepseekLanguage, reason: SkillCreationFailureReason, detail?: string): string {
  // Kept local so this module stays free of the Provider's translation helper.
  return localizeFor(language, `skillCreationReason_${reason}`, { detail: detail ?? '' });
}

/** Injected by the Provider; the default keeps unit tests dependency-free. */
let localizeFor: (language: KeepseekLanguage, key: string, values?: Record<string, string | number>) => string =
  (language, key, values) => (values && Object.keys(values).length
    ? `${key}:${JSON.stringify(values)}`
    : key);

export function setSkillCreationLocalizer(
  localizer: (language: KeepseekLanguage, key: string, values?: Record<string, string | number>) => string
): void {
  localizeFor = localizer;
}

/**
 * Task snapshots are persisted per workspace so a reconnected dialog can query
 * the current state instead of waiting on a message it may have missed.
 * Writes are bounded to the most recent tasks and serialized through the shared
 * atomic store.
 */
export class SkillCreationTaskStore {
  private queue: Promise<void> = Promise.resolve();
  private readonly key: string;

  public constructor(
    private readonly globalStorageUri: vscode.Uri | undefined,
    workspaceKey: string
  ) {
    // The record name is derived, never a raw path: workspace keys are arbitrary.
    this.key = createHash('sha256').update(workspaceKey || 'default').digest('hex').slice(0, 32);
  }

  private get recordUri(): vscode.Uri | undefined {
    if (!this.globalStorageUri) return undefined;
    return vscode.Uri.joinPath(this.globalStorageUri, RECORD_DIRECTORY, `${this.key}.json`);
  }

  public async readAll(): Promise<SkillCreationTaskSnapshot[]> {
    const uri = this.recordUri;
    if (!uri) return [];
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      const list = Array.isArray(parsed) ? parsed : (parsed as { tasks?: unknown })?.tasks;
      if (!Array.isArray(list)) return [];
      return list.filter(isSkillCreationTaskSnapshot).map(snapshot => ({ ...snapshot }));
    } catch {
      // A missing or unreadable record is an empty history, never an error: the
      // dialog can still start a new task.
      return [];
    }
  }

  public async read(taskId: string): Promise<SkillCreationTaskSnapshot | undefined> {
    const all = await this.readAll();
    return all.find(snapshot => snapshot.taskId === taskId);
  }

  public async save(snapshot: SkillCreationTaskSnapshot): Promise<void> {
    const uri = this.recordUri;
    if (!uri) return;
    this.queue = this.queue.then(async () => {
      try {
        const existing = (await this.readAll()).filter(item => item.taskId !== snapshot.taskId);
        const next = [snapshot, ...existing]
          .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
          .slice(0, MAX_STORED_SKILL_CREATION_TASKS);
        await writeJsonAtomic(uri, { version: 1, tasks: next });
      } catch {
        // Persistence is best effort: the live in-memory snapshot is authoritative
        // for this run and the dialog never blocks on disk.
      }
    }).catch(() => undefined);
    return this.queue;
  }
}

function isSkillCreationTaskSnapshot(value: unknown): value is SkillCreationTaskSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<SkillCreationTaskSnapshot>;
  return candidate.version === 1
    && typeof candidate.taskId === 'string' && candidate.taskId.length > 0
    && typeof candidate.requestId === 'string'
    && typeof candidate.status === 'string'
    && typeof candidate.phase === 'string'
    && typeof candidate.sequence === 'number'
    && typeof candidate.createdAt === 'string'
    && typeof candidate.updatedAt === 'string';
}
