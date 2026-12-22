import type { ContextCompressionState } from '../shared/types';

const BASE_FAILURE_RETRY_DELAY_MS = 60_000;
const MAX_FAILURE_RETRY_DELAY_MS = 30 * 60_000;
const MAX_BACKOFF_EXPONENT = 10;

/**
 * Exponential backoff for automatic summary retries after a failure. A single
 * failed refresh used to pause compaction until the force threshold; this keeps
 * the cache-protection intent while bounding the pause.
 */
export function resolveCompressionFailureBackoffMs(failureRetryCount: number | undefined): number {
  const count = Math.max(1, Math.min(MAX_BACKOFF_EXPONENT, Math.floor(failureRetryCount ?? 1)));
  return Math.min(MAX_FAILURE_RETRY_DELAY_MS, BASE_FAILURE_RETRY_DELAY_MS * (2 ** (count - 1)));
}

/** True while a recorded failure still blocks automatic retries. */
export function isCompressionFailureBackoffActive(
  state: Pick<ContextCompressionState, 'lastFailureReason' | 'lastFailureAt' | 'failureRetryCount'> | undefined,
  now = Date.now()
): boolean {
  if (!state?.lastFailureReason) {
    return false;
  }
  const failedAt = typeof state.lastFailureAt === 'string' ? Date.parse(state.lastFailureAt) : NaN;
  // Legacy state without a timestamp can retry once; the next failure records one.
  if (!Number.isFinite(failedAt)) {
    return false;
  }
  return now - failedAt < resolveCompressionFailureBackoffMs(state.failureRetryCount);
}
