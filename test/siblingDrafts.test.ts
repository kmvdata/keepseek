import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import '../test/registerVscodeStub';
import * as vscode from 'vscode';
import { ChangeSetStore } from '../src/edits/changeSetStore';
import { DraftDiffService } from '../src/edits/draftDiffService';
import { SafeFileEditor } from '../src/edits/safeFileEditor';
import { createChangeSet } from '../src/edits/changeSet';
import { prepareTextPatch, TextPatchError } from '../src/edits/textPatch';
import type { DraftEdit } from '../src/shared/types';

/**
 * Temporary on-demand test: sibling drafts for one file.
 *
 * The defect: one logical task spans several runs, and each run mints its own
 * DraftEdit ids. Two drafts of the same file on the same base could coexist, one
 * was applied, and the other became `superseded` — a state that is neither
 * applicable nor retryable, while its id stayed pending in the repair loop.
 */

interface Harness {
  store: ChangeSetStore;
  root: string;
  storage: vscode.Uri;
  file: vscode.Uri;
  cleanup(): Promise<void>;
}

const SESSION = 'session-a';
const OTHER_SESSION = 'session-b';

const sessions = new Map<string, { id: string; messages: unknown[] }>();

function sessionStoreStub(): never {
  return {
    activeSessionId: SESSION,
    getActiveSession: () => sessions.get(SESSION),
    getSessionById: (id: string) => sessions.get(id),
    persist: async () => undefined
  } as never;
}

async function createHarness(initialText: string): Promise<Harness> {
  const root = await mkdtemp(join(tmpdir(), 'keepseek-sibling-'));
  const storage = vscode.Uri.file(join(root, 'storage'));
  const workspaceRoot = join(root, 'workspace');
  await vscode.workspace.fs.createDirectory(storage);
  await vscode.workspace.fs.createDirectory(vscode.Uri.file(workspaceRoot));
  // The stub exposes its folder list as a mutable array; @types/vscode declares
  // the real API as readonly, so the cast goes through unknown.
  const folders = vscode.workspace.workspaceFolders as unknown as Array<{ uri: vscode.Uri; name?: string }>;
  folders.splice(0);
  folders.push({ uri: vscode.Uri.file(workspaceRoot), name: 'workspace' });
  const file = vscode.Uri.file(join(workspaceRoot, 'target.txt'));
  await writeFile(file.fsPath, initialText, 'utf8');

  sessions.clear();
  sessions.set(SESSION, { id: SESSION, messages: [] });
  sessions.set(OTHER_SESSION, { id: OTHER_SESSION, messages: [] });

  const store = new ChangeSetStore(
    new SafeFileEditor(),
    new DraftDiffService(),
    sessionStoreStub(),
    storage,
    (key) => key
  );
  return {
    store,
    root,
    storage,
    file,
    cleanup: async () => { await rm(root, { recursive: true, force: true }); }
  };
}

function patchEdit(id: string, uri: vscode.Uri, baseText: string, replacement: string, reason: string): DraftEdit {
  const baseBytes = Buffer.from(baseText, 'utf8');
  const patch = prepareTextPatch({
    targetUri: uri.toString(),
    baseBytes,
    edits: [{ startLine: 1, endLine: 1, replace: replacement }],
    limits: { maxPatchBytes: 200_000, maxHunks: 40, maxChangedBytes: 200_000, maxInlineBytes: 200_000 },
    normalizeReplacementEol: true
  });
  return {
    id,
    uri: uri.toString(),
    label: 'target.txt',
    kind: 'text_patch_v1',
    action: 'modify',
    patch,
    reason
  };
}

function register(store: ChangeSetStore, sessionId: string, runId: string, edit: DraftEdit): void {
  store.add(createChangeSet({
    runId,
    sessionId,
    messageId: `message-${runId}`,
    edits: [edit]
  })!);
}

function statusOf(store: ChangeSetStore, sessionId: string, editId: string): string | undefined {
  return store.toWebviewState(sessionId)
    .flatMap((set) => set.files)
    .find((file) => file.id === editId)?.status;
}

test('a second run for the same file and base leaves exactly one applicable draft', async () => {
  const harness = await createHarness('original\n');
  try {
    register(harness.store, SESSION, 'run-1', patchEdit('edit-first', harness.file, 'original\n', 'first\n', 'first run'));
    register(harness.store, SESSION, 'run-2', patchEdit('edit-second', harness.file, 'original\n', 'second\n', 'continuation run'));

    assert.equal(statusOf(harness.store, SESSION, 'edit-first'), 'superseded',
      'the earlier draft must stop offering Apply as soon as its replacement is registered');
    assert.equal(statusOf(harness.store, SESSION, 'edit-second'), 'pending');

    const applied = await harness.store.applyEdit('edit-second');
    assert.deepEqual(applied?.appliedEditIds, ['edit-second']);
    assert.equal(await readFile(harness.file.fsPath, 'utf8'), 'second\n');
    assert.equal(statusOf(harness.store, SESSION, 'edit-first'), 'superseded');
  } finally {
    await harness.cleanup();
  }
});

test('a checkpoint re-registration of the same DraftEdit id stays a single draft', async () => {
  const harness = await createHarness('original\n');
  try {
    const edit = patchEdit('edit-stable', harness.file, 'original\n', 'changed\n', 'one run');
    register(harness.store, SESSION, 'run-1', edit);
    register(harness.store, SESSION, 'run-1', { ...edit });

    const statuses = harness.store.toWebviewState(SESSION).flatMap((set) => set.files)
      .filter((file) => file.id === 'edit-stable').map((file) => file.status);
    assert.deepEqual(statuses, ['pending'], 'the same id must be merged, never duplicated or retired');

    const applied = await harness.store.applyEdit('edit-stable');
    assert.deepEqual(applied?.appliedEditIds, ['edit-stable']);
    assert.equal(await readFile(harness.file.fsPath, 'utf8'), 'changed\n');
  } finally {
    await harness.cleanup();
  }
});

test('cross-session isolation: another session keeps its own draft applicable', async () => {
  const harness = await createHarness('original\n');
  try {
    register(harness.store, SESSION, 'run-a', patchEdit('edit-a', harness.file, 'original\n', 'a\n', 'session a'));
    register(harness.store, OTHER_SESSION, 'run-b', patchEdit('edit-b', harness.file, 'original\n', 'b\n', 'session b'));

    assert.equal(statusOf(harness.store, SESSION, 'edit-a'), 'pending');
    assert.equal(statusOf(harness.store, OTHER_SESSION, 'edit-b'), 'pending');
  } finally {
    await harness.cleanup();
  }
});

test('a follow-up draft on new content is not retired by an earlier apply', async () => {
  const harness = await createHarness('original\n');
  try {
    register(harness.store, SESSION, 'run-1', patchEdit('edit-first', harness.file, 'original\n', 'step one\n', 'step one'));
    const applied = await harness.store.applyEdit('edit-first');
    assert.deepEqual(applied?.appliedEditIds, ['edit-first']);

    const onDisk = await readFile(harness.file.fsPath, 'utf8');
    register(harness.store, SESSION, 'run-2', patchEdit('edit-next', harness.file, onDisk, 'step two\n', 'step two'));
    assert.equal(statusOf(harness.store, SESSION, 'edit-next'), 'pending',
      'a draft prepared after the write starts from the new content and must stay applicable');
  } finally {
    await harness.cleanup();
  }
});

test('a file that returns to a previously seen hash does not invalidate a fresh draft', async () => {
  const harness = await createHarness('original\n');
  try {
    register(harness.store, SESSION, 'run-1', patchEdit('edit-first', harness.file, 'original\n', 'temporary\n', 'make a change'));
    assert.deepEqual((await harness.store.applyEdit('edit-first'))?.appliedEditIds, ['edit-first']);

    // The user rolls the content back by hand: same hash as the first base.
    await writeFile(harness.file.fsPath, 'original\n', 'utf8');

    register(harness.store, SESSION, 'run-2', patchEdit('edit-fresh', harness.file, 'original\n', 'fresh\n', 'retry on the same content'));
    assert.equal(statusOf(harness.store, SESSION, 'edit-fresh'), 'pending',
      'content identity alone is not evidence that a draft is stale');

    const applied = await harness.store.applyEdit('edit-fresh');
    assert.deepEqual(applied?.appliedEditIds, ['edit-fresh'],
      'the fresh draft applies because the on-disk base matches again');
    assert.equal(await readFile(harness.file.fsPath, 'utf8'), 'fresh\n');
  } finally {
    await harness.cleanup();
  }
});

test('a reload keeps one applicable draft and reports the retired id', async () => {
  const harness = await createHarness('original\n');
  try {
    register(harness.store, SESSION, 'run-1', patchEdit('edit-first', harness.file, 'original\n', 'first\n', 'first run'));
    register(harness.store, SESSION, 'run-2', patchEdit('edit-second', harness.file, 'original\n', 'second\n', 'second run'));
    await harness.store.flush();

    const reloaded = new ChangeSetStore(
      new SafeFileEditor(),
      new DraftDiffService(),
      sessionStoreStub(),
      harness.storage,
      (key) => key
    );
    await reloaded.initialize();
    await reloaded.loadSession(SESSION);

    assert.equal(statusOf(reloaded, SESSION, 'edit-second'), 'pending');
    assert.equal(statusOf(reloaded, SESSION, 'edit-first'), 'superseded');
    assert.deepEqual(reloaded.getSupersededEditIds(SESSION), ['edit-first'],
      'the host needs the retired id so it can stop waiting for it');
  } finally {
    await harness.cleanup();
  }
});

test('a hunk that rewrites its own bytes is refused at draft creation', () => {
  const baseBytes = Buffer.from('fn main() {\n    run();\n}\n', 'utf8');
  assert.throws(() => prepareTextPatch({
    targetUri: 'file:///tmp/app.rs',
    baseBytes,
    edits: [{ search: '    run();\n', replace: '    run();\n' }],
    limits: { maxPatchBytes: 200_000, maxHunks: 40, maxChangedBytes: 200_000, maxInlineBytes: 200_000 },
    normalizeReplacementEol: false
  }), (error: unknown) => error instanceof TextPatchError && error.code === 'no_change');
});

test('a checkpoint whose base and result are the same bytes is settled by intent, not by content', async () => {
  const harness = await createHarness('hello\n');
  try {
    const bytes = Buffer.from('hello\n', 'utf8');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const editor = new SafeFileEditor();
    const checkpoint = {
      version: 2 as const,
      id: 'checkpoint-noop', changeSetId: 'set-noop', editId: 'edit-noop', uri: harness.file.toString(),
      label: 'target.txt', action: 'modify' as const, draftKind: 'text_patch_v1' as const,
      state: 'applying' as const, operation: 'apply' as const,
      originalExists: true, originalTextHash: sha256, originalSizeBytes: bytes.byteLength,
      hashMode: 'utf8_bytes' as const,
      appliedExists: true, appliedTextHash: sha256, appliedSizeBytes: bytes.byteLength,
      createdAt: new Date().toISOString(), preparedAt: new Date().toISOString()
    };
    assert.equal(await editor.classifyCheckpoint(checkpoint), 'unknown',
      'content alone cannot tell an untouched file from a written no-op');
    assert.equal(await editor.classifyCheckpoint(checkpoint, 'base'), 'base');
    assert.equal(await editor.classifyCheckpoint(checkpoint, 'result'), 'result');
  } finally {
    await harness.cleanup();
  }
});

test('a persisted no-op patch draft still applies instead of reporting a changed target', async () => {
  const harness = await createHarness('hello\n');
  try {
    const oldBytes = Buffer.from('hello', 'utf8');
    const sha256 = createHash('sha256').update(oldBytes).digest('hex');
    const baseIdentity = {
      sha256: createHash('sha256').update(Buffer.from('hello\n', 'utf8')).digest('hex'),
      sizeBytes: 6
    };
    // Hand-built because prepareTextPatch now refuses such a patch.
    const edit: DraftEdit = {
      id: 'edit-noop',
      uri: harness.file.toString(),
      label: 'target.txt',
      kind: 'text_patch_v1',
      action: 'modify',
      reason: 'no-op',
      patch: {
        version: 'text_patch_v1',
        targetUri: harness.file.toString(),
        base: baseIdentity,
        result: baseIdentity,
        encoding: { name: 'utf-8', bom: 'none', eol: 'lf', finalEol: true },
        hunks: [{
          startByte: 0, endByte: 5, startLine: 1,
          oldText: 'hello', newText: 'hello',
          oldSha256: sha256, newSha256: sha256,
          oldSizeBytes: 5, newSizeBytes: 5
        }],
        canonicalHash: ''
      }
    };
    if (edit.kind !== 'text_patch_v1') throw new Error('unexpected kind');
    edit.patch.canonicalHash = createHash('sha256').update(JSON.stringify({
      version: edit.patch.version,
      targetUri: edit.patch.targetUri,
      base: { sha256: edit.patch.base.sha256, sizeBytes: edit.patch.base.sizeBytes },
      result: { sha256: edit.patch.result.sha256, sizeBytes: edit.patch.result.sizeBytes },
      encoding: edit.patch.encoding,
      hunks: edit.patch.hunks.map((hunk) => ({
        startByte: hunk.startByte, endByte: hunk.endByte, startLine: hunk.startLine,
        oldText: hunk.oldText, newText: hunk.newText,
        oldSha256: hunk.oldSha256, newSha256: hunk.newSha256,
        oldSizeBytes: hunk.oldSizeBytes, newSizeBytes: hunk.newSizeBytes
      }))
    }), 'utf8').digest('hex');

    const editor = new SafeFileEditor();
    const checkpoint = await editor.applyDraftEdit(edit, 'set-noop');
    assert.equal(checkpoint.state, 'applied',
      'a persisted no-op draft must not be reported as a changed target');
    assert.equal(await readFile(harness.file.fsPath, 'utf8'), 'hello\n');
  } finally {
    await harness.cleanup();
  }
});
