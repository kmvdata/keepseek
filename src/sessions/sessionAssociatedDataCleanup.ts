import * as vscode from 'vscode';
import { ToolEvidenceStore } from '../agent/evidence/store';
import { SubagentStore } from '../agent/subagents/store';
import { UsageLedgerStore } from '../agent/usageLedgerStore';
import { UsageArchiveStore } from '../agent/usageArchive/usageArchiveStore';
import { ensureSessionArchived } from '../agent/usageArchive/lifecycle';
import { InteractionTraceCleanup } from '../agent/logging/interactionTrace';
import { ChangeSetStore, deleteStoredChangeSetsForSession, hasStoredChangeSetsForSession } from '../edits/changeSetStore';
import { DraftRunStore } from '../runs/draftRunStore';
import { AttachmentPreviewStore, PREVIEW_ROOT_SEGMENTS } from '../attachments/attachmentPreviewStore';
import { SessionDeletionAuthority } from './sessionDeletionAuthority';
import { assertManagedStoragePath } from './sessionAssociatedPersistence';

export interface SessionAssociatedCleanupStores {
  changeSets?: ChangeSetStore;
  draftRuns?: DraftRunStore;
  usageLedgerStore?: UsageLedgerStore;
}
export interface SessionAssociatedCleanupResult {
  pendingReasons: string[];
  completedStores: string[];
  unverifiedSources: number;
}

/** Session-owned physical cleanup. Call after the durable tombstone, outside
 * the session gate. Every store serializes recycling with its own writers.
 * Shared artifacts are reclaimed exclusively by the existing reference GC. */
export class SessionAssociatedDataCleanup {
  private readonly traces: InteractionTraceCleanup;
  public constructor(private readonly root: vscode.Uri, private readonly live: SessionAssociatedCleanupStores = {}) { this.traces = new InteractionTraceCleanup(root); }

  public async hasSessionHistory(sessionId: string, workspaceKey: string): Promise<boolean> {
    const stores = [
      () => new ToolEvidenceStore(this.root).hasSessionHistory(sessionId),
      () => new SubagentStore(this.root, workspaceKey).hasSessionHistory(sessionId),
      () => this.traces.hasSessionHistory(sessionId),
      () => (this.live.usageLedgerStore ?? new UsageLedgerStore(this.root)).hasSessionHistory(sessionId),
      () => hasStoredChangeSetsForSession(this.root, sessionId),
      () => (this.live.draftRuns ?? new DraftRunStore(this.root)).hasSessionHistory(sessionId),
      () => new AttachmentPreviewStore(this.root).hasSession(sessionId)
    ];
    for (const has of stores) if (await has()) return true;
    return false;
  }

  public async cleanup(sessionId: string, workspaceKey: string): Promise<SessionAssociatedCleanupResult> {
    const record = await new SessionDeletionAuthority(this.root).readRecord(sessionId);
    if (!record || record.workspaceKey !== workspaceKey) throw new Error('A matching durable deletion intent is required.');
    const result: SessionAssociatedCleanupResult = { pendingReasons: [], completedStores: [], unverifiedSources: 0 };
    const evidence = new ToolEvidenceStore(this.root), subagents = new SubagentStore(this.root, workspaceKey);
    const runs = this.live.draftRuns ?? new DraftRunStore(this.root);
    const ledger = this.live.usageLedgerStore ?? new UsageLedgerStore(this.root);
    const previews = new AttachmentPreviewStore(this.root);
    const archive = new UsageArchiveStore(this.root);
    const stores: Array<[string, string[], () => Promise<unknown>]> = [
      ['evidence', ['chat-sessions'], () => evidence.deleteSessionEvidence(sessionId)],
      ['subagents', ['chat-sessions'], () => subagents.deleteSession(sessionId)],
      ['change-sets', ['change-sets', 'change-sets.json'], () => this.live.changeSets
        ? this.live.changeSets.deleteSession(sessionId) : deleteStoredChangeSetsForSession(this.root, sessionId)],
      // Per-session shards live under the store directory; the deleted session's
      // shard is the whole record.
      ['draft-runs', ['draft-runs'], () => runs.deleteSession(sessionId)],
      ['attachments', [...PREVIEW_ROOT_SEGMENTS], () => previews.deleteSession(sessionId)],
      ['interaction-traces', ['interaction-logs'], async () => {
        const traces = await this.traces.cleanup(sessionId);
        if (traces.unverifiedSources) {
          result.unverifiedSources += traces.unverifiedSources;
          result.pendingReasons.push('interaction-traces:ownership_unverified');
        }
      }],
      // Must run last: the usage fact is copied into the global archive and
      // anonymized before the session ledger itself may be reclaimed. Any
      // failure keeps the ledger bytes so a later pass retries the whole step.
      ['usage-ledger', ['usage-archive', 'usage-ledger'], async () => {
        await ensureSessionArchived({ archive, ledger }, sessionId, workspaceKey);
        await archive.anonymizeSession(sessionId);
        await ledger.deleteSession(sessionId);
      }]
    ];
    for (const [name, paths, reclaim] of stores) {
      try {
        for (const path of paths) await assertManagedStoragePath(this.root, vscode.Uri.joinPath(this.root, path));
        await reclaim();
        result.completedStores.push(name);
      } catch (error) {
        const code = typeof error === 'object' && error ? String((error as { code?: unknown }).code ?? 'unavailable') : 'unavailable';
        result.pendingReasons.push(`${name}:${/^[A-Za-z_]+$/u.test(code) ? code : 'unavailable'}`);
      }
    }
    return result;
  }
}
