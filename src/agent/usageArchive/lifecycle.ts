import type { ProviderUsageLedgerRecord } from '../../shared/types';
import type { UsageLedgerStore } from '../usageLedgerStore';
import type { UsageArchiveStore } from './usageArchiveStore';

export interface SessionUsageArchiveContext {
  archive: UsageArchiveStore;
  ledger: UsageLedgerStore;
}

/** Copies every ledger record of one session into the global archive before the
 * session is physically reclaimed. The ledger read ignores the deletion
 * tombstone on purpose: cleanup runs after the tombstone was committed. The
 * append is idempotent on `(requestId, attemptIndex)`, so a crash halfway only
 * repeats work that dedupes to nothing. */
export async function ensureSessionArchived(
  context: SessionUsageArchiveContext,
  sessionId: string,
  workspaceKey: string,
  workspaceName = ''
): Promise<{ records: number; incomplete: boolean }> {
  const page = await context.ledger.readAll(sessionId, undefined, { includeDeleted: true });
  const incomplete = page.incomplete || page.damagedBucketCount > 0;
  if (!page.records.length) return { records: 0, incomplete };
  const result = await context.archive.append(sessionId, page.records, { workspaceKey, workspaceName });
  return { records: result.appended, incomplete: incomplete || result.incomplete };
}

export { } from './usageArchiveStore';
