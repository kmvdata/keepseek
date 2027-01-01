import type { UsageTelemetrySourceReader } from '../globalUsageStats';
import type { UsageArchiveStore } from './usageArchiveStore';

export interface UsageArchiveBackfillResult {
  scannedSessions: number;
  appended: number;
}

/** One-time, resumable copy of existing session ledgers into the global archive.
 *
 * Deleted sessions cannot be recovered: the backfill only sees the ledgers that
 * still exist on disk. The marker is written only after every session was
 * visited, so an interrupted run repeats from the start; the archive identity
 * `(requestId, attemptIndex)` turns the repetition into no-ops. */
export async function backfillUsageArchive(input: {
  archive: UsageArchiveStore;
  source: Pick<UsageTelemetrySourceReader, 'listWorkspaces'> & Partial<
    Pick<UsageTelemetrySourceReader, 'listWorkspaceSessions' | 'readSessionLedger'>
  >;
  onProgress?: (progress: { scannedSessions: number }) => void;
}): Promise<UsageArchiveBackfillResult> {
  const meta = await input.archive.readMeta();
  if (meta.backfill) return { scannedSessions: 0, appended: 0 };
  if (!input.source.listWorkspaceSessions || !input.source.readSessionLedger) {
    return { scannedSessions: 0, appended: 0 };
  }
  const readSessions = input.source.listWorkspaceSessions;
  const readLedger = input.source.readSessionLedger;
  const workspaces = (await input.source.listWorkspaces()).filter((workspace) => Boolean(workspace?.workspaceKey));
  const seen = new Set<string>();
  let scannedSessions = 0;
  let appended = 0;
  for (const workspace of workspaces) {
    const workspaceName = workspace.workspaceName || workspace.workspaceKey;
    const summaries = await readSessions.call(input.source, workspace.workspaceKey);
    for (const summary of summaries) {
      if (!summary?.id || seen.has(summary.id)) continue;
      seen.add(summary.id);
      const page = await readLedger.call(input.source, summary.id);
      const records = Array.isArray(page.records) ? page.records : [];
      if (records.length) {
        const result = await input.archive.append(summary.id, records, {
          workspaceKey: workspace.workspaceKey,
          workspaceName
        });
        appended += result.appended;
      }
      scannedSessions += 1;
      input.onProgress?.({ scannedSessions });
    }
  }
  await input.archive.markBackfillCompleted(scannedSessions);
  return { scannedSessions, appended };
}
