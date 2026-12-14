import './registerVscodeStub';
import { cp, mkdtemp, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as vscode from 'vscode';
import { GlobalSessionStorage } from '../src/sessions/globalSessionStorage';
import { ChatSessionStore } from '../src/sessions/chatSessionStore';
import { ProjectQueueService } from '../src/sessions/queue/queueService';
import { ChangeSetStore, deleteStoredChangeSetsForSession } from '../src/edits/changeSetStore';
import { DraftRunStore } from '../src/runs/draftRunStore';
import { SafeFileEditor } from '../src/edits/safeFileEditor';
import { DraftDiffService } from '../src/edits/draftDiffService';

const realRoot = join(process.env.LOCALAPPDATA!, 'com.kmvdata.keepseek');
const WORKSPACE_KEY = 'folders:file:///d%3A/Projects/keepseek';
const started = Date.now();
const mark = (label: string) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);

/** Resolves with the label of whatever finishes first, so a stuck step is named. */
async function stage<T>(label: string, work: () => Promise<T>, budgetMs = 25_000): Promise<T | 'timeout'> {
  mark(`-> ${label}`);
  const timer = new Promise<'timeout'>((resolve) => { const handle = setTimeout(() => resolve('timeout'), budgetMs); handle.unref?.(); });
  const result = await Promise.race([work().then((value) => { mark(`<- ${label}`); return value; }), timer]);
  if (result === 'timeout') mark(`!! ${label} DID NOT FINISH in ${budgetMs} ms`);
  return result;
}

async function main(): Promise<void> {
  const copy = process.env.KEEPSEEK_PROBE_COPY ?? await mkdtemp(join(tmpdir(), 'keepseek-full-'));
  if (!process.env.KEEPSEEK_PROBE_COPY) {
    for (const name of ['change-sets', 'draft-runs', 'chat-sessions', 'session-deletions', 'usage-ledger', 'interaction-logs', 'change-artifacts', 'attachments', 'text-references', 'dropped-file-references', 'model-calibration', 'subagent-settings', 'accounts']) {
      if (existsSync(join(realRoot, name))) await cp(join(realRoot, name), join(copy, name), { recursive: true });
    }
    await cp(join(realRoot, 'approval-reviews.json'), join(copy, 'approval-reviews.json'));
    mark(`fixture at ${copy}`);
  }
  const root = vscode.Uri.file(copy);
  const storage = new GlobalSessionStorage(root);
  const queue = new ProjectQueueService((workspaceKey) => storage.getProjectQueueUri(workspaceKey));
  const store = new ChatSessionStore(storage, 'zh-CN',
    { key: WORKSPACE_KEY, name: 'keepseek', folderUris: ['file:///d%3A/Projects/keepseek'] } as never, queue);

  // Exactly what extension.ts does: warm-up and initialize overlap.
  void store.warmUpHistorySummaries();
  await stage('sessionStore.initialize', () => store.initialize({ fresh: true }));
  const activeSessionId = store.activeSessionId;
  mark(`active session ${activeSessionId}`);

  const fakeSessions = {
    activeSessionId,
    getActiveSession: () => store.getActiveSession(),
    getSessionById: (id: string) => store.getSessionById(id)
  } as unknown as ConstructorParameters<typeof ChangeSetStore>[2];
  const changeSets = new ChangeSetStore(new SafeFileEditor(), new DraftDiffService(), fakeSessions, root, (key: string) => key);
  const draftRuns = new DraftRunStore(root);
  await Promise.race([
    stage('changeSets.initialize', () => changeSets.initialize()),
    stage('draftRuns.initialize', () => draftRuns.initialize())
  ]);
  mark('both initialize calls launched (race shows only the first finisher)');

  await stage('changeSets.loadSession(active)', () => changeSets.loadSession(activeSessionId));
  await stage('draftRuns.loadSession(active)', () => draftRuns.loadSession(activeSessionId));
  await stage('changeSets.flush', () => changeSets.flush());
  await stage('draftRuns.flush', () => draftRuns.flush());

  // Session switch: a real history entry with stored drafts.
  const index = JSON.parse(await readFile(join(copy, 'chat-sessions/v2/workspaces/e8b790eeae8138142a7aae81d3bef0c9/index.json'), 'utf8')) as
    { sessions: Array<{ id: string; messageCount?: number }> };
  const target = index.sessions.find(entry => (entry.messageCount ?? 0) >= 4)?.id ?? index.sessions[0]!.id;
  mark(`select ${target}`);
  await stage('selectSessionBounded', () => store.selectSessionBounded(target, { timeoutMs: 15_000 }), 40_000);
  await stage('changeSets.loadSession(target)', () => changeSets.loadSession(target));
  await stage('draftRuns.loadSession(target)', () => draftRuns.loadSession(target));
  await stage('changeSets.flush(2)', () => changeSets.flush());
  await stage('draftRuns.flush(2)', () => draftRuns.flush());
  await stage('artifact gc window', () => new Promise<void>(resolve => setTimeout(resolve, 6_000)));

  // Reclaim path (delete a session's stored change sets while writers may run).
  const victim = index.sessions[index.sessions.length - 1]!.id;
  await stage(`deleteStoredChangeSetsForSession(${victim})`, () => deleteStoredChangeSetsForSession(root, victim), 60_000);
  mark('done');
  process.exit(0);
}

void main().catch((error) => { console.error('PROBE FAILURE', error); process.exit(1); });