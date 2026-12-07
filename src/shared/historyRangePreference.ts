import { isRecord } from './errors';

/**
 * Memento key: the history panel's date range, remembered per project.
 *
 * The panel used to reset to "last 1 day" on every open, so a user who works in
 * a two-day or five-day view had to reselect it after each reload. The range is
 * a display preference only: it never changes what the Host keeps.
 *
 * The key lives in VS Code's globalState database, not below the native data
 * root, so `scripts/reset-keepseek-data.cjs` does not clear it — that script
 * deliberately leaves shared VS Code state alone.
 */
export const HISTORY_RANGE_DAYS_STATE_KEY = 'keepseek.historyRangeDays.v1';

/** Every range the panel offers; 0 is the "all" entry, never a day count. */
export const HISTORY_RANGE_DAY_OPTIONS: readonly number[] = [0, 1, 2, 5];

/** Fallback for an unknown project, and the value of a missing preference. */
export const DEFAULT_HISTORY_RANGE_DAYS = 1;

/** Remembered projects per machine; the oldest entries are dropped first. */
export const HISTORY_RANGE_DAYS_MAX_PROJECTS = 64;

export function normalizeHistoryRangeDays(value: unknown): number {
  const days = Number(value);
  return Number.isSafeInteger(days) && HISTORY_RANGE_DAY_OPTIONS.includes(days)
    ? days
    : DEFAULT_HISTORY_RANGE_DAYS;
}

/** The right range for one project out of the machine-wide record. */
export function readHistoryRangeDays(preference: unknown, workspaceKey: string): number {
  const key = workspaceKey.trim();
  if (!key || !isRecord(preference)) return DEFAULT_HISTORY_RANGE_DAYS;
  const stored = preference[key];
  return typeof stored === 'number' && HISTORY_RANGE_DAY_OPTIONS.includes(stored)
    ? stored
    : DEFAULT_HISTORY_RANGE_DAYS;
}

/**
 * The record with one project's range replaced.
 *
 * Unknown, invalid and duplicate entries are dropped instead of carried over, so
 * a corrupted Memento value cannot grow without bound or resurrect a range the
 * panel no longer offers.
 */
export function writeHistoryRangeDays(preference: unknown, workspaceKey: string, days: number): Record<string, number> {
  const key = workspaceKey.trim();
  const next: Record<string, number> = {};
  if (isRecord(preference)) {
    for (const [entryKey, entryValue] of Object.entries(preference)) {
      const projectKey = entryKey.trim();
      if (!projectKey || projectKey === key) continue;
      if (typeof entryValue !== 'number' || !HISTORY_RANGE_DAY_OPTIONS.includes(entryValue)) continue;
      next[projectKey] = entryValue;
    }
  }
  if (key) next[key] = normalizeHistoryRangeDays(days);
  const entries = Object.entries(next);
  return entries.length > HISTORY_RANGE_DAYS_MAX_PROJECTS
    ? Object.fromEntries(entries.slice(-HISTORY_RANGE_DAYS_MAX_PROJECTS))
    : next;
}
