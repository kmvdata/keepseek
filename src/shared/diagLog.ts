import { appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Temporary startup/interaction diagnostics.
 *
 * One JSON line per event, appended best-effort to the system temp directory so a
 * stuck startup can be attributed to an exact step without a debugger attached.
 * Values are step names, durations and counts only: no message text, no paths,
 * no credentials. */
const file = (): string => join(tmpdir(), 'keepseek-diag.log');

export function diag(event: string, detail: Record<string, unknown> = {}): void {
  const line = `${JSON.stringify({ at: new Date().toISOString(), event, ...detail })}\n`;
  void appendFile(file(), line, 'utf8').catch(() => undefined);
}

export async function diagStage<T>(event: string, work: () => Promise<T>): Promise<T> {
  const started = performance.now();
  diag(`${event}:begin`);
  try {
    const value = await work();
    diag(`${event}:end`, { ms: Math.round(performance.now() - started) });
    return value;
  } catch (error) {
    diag(`${event}:error`, {
      ms: Math.round(performance.now() - started),
      message: String((error as { message?: unknown })?.message ?? error)
    });
    throw error;
  }
}

/** Bounded wait: never lets one storage step hold the window forever. */
export async function diagBounded<T>(event: string, work: () => Promise<T>, budgetMs: number): Promise<T | 'timeout'> {
  const timer = new Promise<'timeout'>((resolve) => {
    const handle = setTimeout(() => resolve('timeout'), budgetMs);
    handle.unref?.();
  });
  const result = await Promise.race([diagStage(event, work), timer]);
  if (result === 'timeout') diag(`${event}:timeout`, { budgetMs });
  return result;
}