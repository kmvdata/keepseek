/**
 * Global Memento keys KeepSeek owns in VS Code's `globalState` database.
 *
 * These keys are not paths below the native data root (`shared/storageRoot.ts`):
 * `scripts/reset-keepseek-data.cjs` removes that root and the per-extension
 * `globalStorage` directories, and deliberately leaves the shared VS Code state
 * databases alone. A value stored here therefore survives a data reset, so this
 * file only lists keys that are safe to lose — a display hint, not history.
 *
 * The history panel's per-project range lives here too; see
 * `shared/historyRangePreference.ts` for its key, normalize and recovery.
 */

/** Memento key: the Windows "hold Shift to drop" hint was dismissed. */
export const IMAGE_DROP_HINT_DISMISSED_KEY = 'keepseek.imageDropHintDismissed.v1';
