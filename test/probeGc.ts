import './registerVscodeStub';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { ChangeSetStore } from '../src/edits/changeSetStore';
import { SafeFileEditor } from '../src/edits/safeFileEditor';
import { DraftDiffService } from '../src/edits/draftDiffService';

/** Does the artifact GC still block flushes? It used to sit in the persistence
 * queue, where one 88 s scan made every checkpoint wait behind it. */
async function main(): Promise<void> {
  const copy = process.env.KEEPSEEK_PROBE_COPY;
  if (!copy) throw new Error('KEEPSEEK_PROBE_COPY is required');
  const root = vscode.Uri.file(copy);
  const sessions = { activeSessionId: '', getActiveSession: () => ({ id: '', messages: [] }) } as
    unknown as ConstructorParameters<typeof ChangeSetStore>[2];
  const store = new ChangeSetStore(new SafeFileEditor(), new DraftDiffService(), sessions, root, (key: string) => key);
  const started = performance.now();
  await store.initialize();
  console.log(`initialize ${Math.round(performance.now() - started)} ms`);
  // The GC timer fires 2 s after initialize and used to occupy the queue for ~88 s.
  await new Promise<void>(resolve => setTimeout(resolve, 2_500));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const flushStarted = performance.now();
    await store.flush();
    console.log(`flush ${attempt + 1}: ${Math.round(performance.now() - flushStarted)} ms`);
    await new Promise<void>(resolve => setTimeout(resolve, 400));
  }
  // Let the background scan drain so the process does not exit mid-scan.
  await new Promise<void>(resolve => setTimeout(resolve, 25_000));
  console.log('done', join(copy, 'change-sets'));
  process.exit(0);
}

void main().catch((error) => { console.error('PROBE FAILURE', error); process.exit(1); });