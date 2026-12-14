import './registerVscodeStub';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp } from 'node:fs/promises';
import * as vscode from 'vscode';
import { GlobalSessionStorage } from '../src/sessions/globalSessionStorage';
import { ChatSessionStore } from '../src/sessions/chatSessionStore';

const realRoot = join(process.env.LOCALAPPDATA!, 'com.kmvdata.keepseek');
const WORKSPACE_KEY = 'folders:file:///d%3A/Projects/keepseek';
const started = Date.now();
const mark = (label: string) => console.log(`${String(Date.now() - started).padStart(6)} ms  ${label}`);

async function withWatchdog<T>(label: string, work: () => Promise<T>, budgetMs = 30_000): Promise<T | 'timeout'> {
  mark(`-> ${label}`);
  const timer = new Promise<'timeout'>((resolve) => { const handle = setTimeout(() => resolve('timeout'), budgetMs); handle.unref?.(); });
  const result = await Promise.race([work().then((value) => { mark(`<- ${label}`); return value; }), timer]);
  if (result === 'timeout') mark(`!! ${label} DID NOT FINISH in ${budgetMs} ms`);
  return result;
}

async function main(): Promise<void> {
  const copy = process.env.KEEPSEEK_PROBE_COPY ?? await mkdtemp(join(tmpdir(), 'keepseek-select-'));
  if (!process.env.KEEPSEEK_PROBE_COPY) {
    const source = process.env.LOCALAPPDATA! + '/com.kmvdata.keepseek';
    for (const name of ['change-sets', 'draft-runs', 'chat-sessions', 'session-deletions', 'usage-ledger', 'interaction-logs', 'change-artifacts', 'attachments']) {
      await cp(join(source, name), join(copy, name), { recursive: true });
    }
    mark(`fixture at ${copy}`);
  }
  const stages: Array<Record<string, unknown>> = [];
  const originalInfo = console.info;
  console.info = (tag: unknown, payload?: unknown) => {
    if (payload && typeof payload === 'object' && 'stage' in (payload as Record<string, unknown>)) {
      stages.push(payload as Record<string, unknown>);
      mark(`stage ${String((payload as Record<string, unknown>).stage)} ${String((payload as Record<string, unknown>).event)}`);
    }
  };
  try {
    const storage = new GlobalSessionStorage(vscode.Uri.file(copy));
    const store = new ChatSessionStore(storage, 'zh-CN',
      { key: WORKSPACE_KEY, name: 'keepseek', folderUris: ['file:///d%3A/Projects/keepseek'] } as never);
    await withWatchdog('sessionStore.initialize', () => store.initialize({ fresh: true }));
    mark(`active session ${store.activeSessionId}`);
    const target = process.env.KEEPSEEK_PROBE_SESSION ?? '06f2598e-d807-4273-ac87-c1e037199e5e';
    const selection = await withWatchdog(`selectSessionBounded(${target})`,
      () => store.selectSessionBounded(target, { timeoutMs: 15_000 }), 40_000);
    if (selection !== 'timeout') mark(`selection status ${(selection as { status: string }).status}`);
    mark(`stages: ${stages.map(stage => `${String(stage.stage)}:${String(stage.event)}`).join(', ')}`);
    store.dispose();
  } finally {
    console.info = originalInfo;
  }
  process.exit(0);
}

void main().catch((error) => { console.error('PROBE FAILURE', error); process.exit(1); });