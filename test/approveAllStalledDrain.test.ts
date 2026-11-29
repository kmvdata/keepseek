import './registerVscodeStub';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { createFullTextDraftEdit } from '../src/edits/draftEdit';
import { ChangeSetStore } from '../src/edits/changeSetStore';
import { KeepseekChatViewProvider } from '../src/provider/KeepseekChatViewProvider';
import { ChatSessionStore } from '../src/sessions/chatSessionStore';
import { GlobalSessionStorage } from '../src/sessions/globalSessionStorage';
import type { ChangeSetFile, ChatSession, DraftEdit } from '../src/shared/types';
import * as vscode from './stubs/vscode';

/**
 * Invariant A of approve-all: a pass may not end with a still-writable draft that
 * has neither a next attempt nor a stated stop.
 *
 * The reported failure: a 39-file ChangeSet stayed `pending` after its run ended.
 * The ledger named the gate (`prompt_generation_read_only`), but the record was a
 * stop that outlived the turn it described, so no later boundary ever tried the
 * write and the card offered no manual entry. These tests pin the two properties
 * that keep that from recurring: every exit of a pass either schedules the next
 * attempt or states why it will not, and the prompt-only veto belongs to a turn
 * rather than to the persisted user receipt.
 */

type ApproveAllGate = 'non_approve_all' | 'pending_truncation' | 'untrusted' | 'busy'
  | 'slot_unavailable' | 'preflight_failed' | 'identity_mismatch' | 'untrusted_target'
  | 'not_queue_head' | 'prompt_generation_read_only' | 'deferred_to_boundary' | 'plan_discarded'
  | 'manually_applied' | 'latched' | 'not_applicable' | 'applied' | 'apply_blocked' | 'none_pending';
type ApproveAllTrigger = 'mode_switch' | 'run_end' | 'checkpoint' | 'change_action'
  | 'session_navigation' | 'continuation' | 'slot_released' | 'manual';
interface ApproveAllLedgerEntry {
  gate: ApproveAllGate;
  trigger: ApproveAllTrigger;
  draftId?: string;
  reason?: string;
  hard?: boolean;
  at: string;
}
interface ApproveAllViewModel {
  pending: number;
  blocked: Array<{ id: string; kind: 'changeSet' | 'draftRun'; label: string; gate: ApproveAllGate; reason?: string; manual: boolean }>;
  nextTrigger: ApproveAllTrigger | 'drain';
  scheduled: boolean;
}

interface ApproveAllHost {
  changeSets: ChangeSetStore;
  approveAllAttempted: Set<string>;
  approveAllBlocked: Set<string>;
  approveAllStops: Map<string, { gate: ApproveAllGate; reason?: string; trigger: ApproveAllTrigger }>;
  approveAllLedger: ApproveAllLedgerEntry[];
  approveAllTimer?: ReturnType<typeof setTimeout>;
  approveAllInFlight: boolean;
  approveAllRerun?: ApproveAllTrigger;
  approveAllWaitRepeats: Map<string, number>;
  promptOnlyTurns: Set<string>;
  activeChangeActions: Set<string>;
  warnedApproveAllReasons: Set<string>;
  repairLoopsBySession: Map<string, { status: string; pendingDraftEditIds: string[] }>;
  drainApproveAllExecution(trigger: ApproveAllTrigger): Promise<void>;
  drainApproveAllStep(trigger: ApproveAllTrigger): Promise<void>;
  scheduleApproveAllExecution(trigger?: ApproveAllTrigger): void;
  approveAllViewModel(sessionId: string): ApproveAllViewModel;
  maybeScheduleApproveAllAfterRun(sessionId: string): void;
  handleMessage(message: unknown, webviewId?: string): Promise<void>;
}

interface Harness {
  root: string;
  provider: KeepseekChatViewProvider;
  host: ApproveAllHost;
  sessionStore: ChatSessionStore;
  session: ChatSession;
  warnings: string[];
  dispose(): Promise<void>;
}

async function createHarness(options: { approvalMode?: 'ask' | 'approve-all' } = {}): Promise<Harness> {
  const root = await mkdtemp(path.join(tmpdir(), 'keepseek-approve-all-stalled-'));
  const uri = vscode.Uri.file(root);
  const previousWorkspace = { ...(vscode.workspace as unknown as Record<string, unknown>) };
  // A real workspace folder keeps the fixture drafts inside the project; without
  // it every target would be external and ask mode would need an extra grant.
  Object.assign(vscode.workspace as unknown as Record<string, unknown>, {
    isTrusted: true,
    workspaceFolders: [{ uri, name: 'fixture', index: 0 }]
  });
  const warnings: string[] = [];
  const previousWindow = { ...vscode.window };
  Object.assign(vscode.window, {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    showWarningMessage: async (message: string) => { warnings.push(message); return undefined; },
    showErrorMessage: async (message: string) => { warnings.push(message); return undefined; },
    showInformationMessage: async () => undefined
  });
  Object.assign(vscode as unknown as Record<string, unknown>, { StatusBarAlignment: { Left: 1, Right: 2 } });

  const scope = { key: 'workspace:approve-all-stalled', name: 'Approve All Stalled', folderUris: [] };
  const storage = new GlobalSessionStorage(uri as never);
  const seed = new ChatSessionStore(storage, 'en', scope);
  await seed.initialize();
  await seed.setApprovalMode(options.approvalMode ?? 'approve-all');
  await seed.persist();

  const sessionStore = new ChatSessionStore(storage, 'en', scope);
  const initialization = sessionStore.initialize();
  await initialization.catch(() => undefined);

  const provider = new KeepseekChatViewProvider(
    uri as never,
    sessionStore,
    uri as never,
    { keys: () => [], get: (_key: string, fallback: unknown) => fallback, update: async () => undefined } as never,
    { displayName: 'KeepSeek', version: 'test', publisher: 'keepseek', author: 'keepseek', repositoryUrl: '', license: 'MIT' },
    initialization
  );
  const host = provider as unknown as ApproveAllHost & { views?: Set<unknown> };
  host.views?.add({ webview: { postMessage() { return Promise.resolve(true); } } });
  await (host as unknown as { initializeAfterWebviewReady(): Promise<void> }).initializeAfterWebviewReady();
  await host.changeSets.flush();
  return {
    root,
    provider,
    host,
    sessionStore,
    session: sessionStore.getActiveSession(),
    warnings,
    async dispose() {
      provider.dispose();
      Object.assign(vscode.window, previousWindow);
      Object.assign(vscode.workspace as unknown as Record<string, unknown>, previousWorkspace);
      await storage.flush().catch(() => undefined);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        try { await rm(root, { recursive: true, force: true }); break; } catch { await new Promise(resolve => setTimeout(resolve, 25)); }
      }
    }
  };
}

function createDraft(root: string, id: string, label: string): DraftEdit {
  return createFullTextDraftEdit({
    id,
    uri: vscode.Uri.joinPath(vscode.Uri.file(root), label).toString(),
    label,
    action: 'create',
    content: `export const ${id.replace(/-/gu, '_')} = 1;\n`,
    reason: `Create ${label}`
  });
}

function statuses(host: ApproveAllHost, sessionId: string): Array<{ id: string; status: ChangeSetFile['status'] }> {
  return host.changeSets.toWebviewState(sessionId).flatMap(set => set.files.map(file => ({ id: file.id, status: file.status })));
}

async function waitFor(check: () => boolean, timeoutMs = 60000): Promise<boolean> {
  const startedAt = Date.now();
  for (;;) {
    if (check()) return true;
    if (Date.now() - startedAt > timeoutMs) return false;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

/** Drop a scheduled timer so the next assertion is about scheduling, not a race. */
function cancelTimer(host: ApproveAllHost): void {
  if (!host.approveAllTimer) return;
  clearTimeout(host.approveAllTimer);
  host.approveAllTimer = undefined;
}

/**
 * The `busy` exit. The pass refuses to touch the disk while another write owns
 * the workspace, which is correct — but it used to return after only writing the
 * ledger, leaving nothing scheduled. That is the exact shape of the reported
 * "pending forever with no reason": the batch was never written and no attempt
 * followed.
 */
test('a busy exit schedules the next attempt instead of ending the campaign', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  h.host.changeSets.addDraftEdits({
    runId: 'run-busy', sessionId: h.session.id, messageId: 'message-busy',
    edits: [createDraft(h.root, 'edit-busy', 'busy.ts')]
  });

  // Another write owns the workspace when the boundary arrives. This is the
  // production shape: the run ends while a sibling action still holds the write
  // path, so the pass can only refuse and reschedule.
  h.host.activeChangeActions.add('applyChangeSet:other');
  try {
    await h.host.drainApproveAllExecution('run_end');
  } finally {
    h.host.activeChangeActions.delete('applyChangeSet:other');
  }

  assert.deepEqual(statuses(h.host, h.session.id).map(file => file.status), ['pending'],
    'a busy host writes nothing');
  const busy = h.host.approveAllLedger.filter(entry => entry.gate === 'busy');
  assert.equal(busy.length, 1, 'the refusal is recorded once: ' + JSON.stringify(h.host.approveAllLedger));
  assert.equal(busy[0]?.hard, undefined, 'a busy host is a wait, not a hard refusal');

  // Invariant A: the draft has a scheduled attempt, so the card says "waiting"
  // instead of ending the campaign without a trace.
  assert.notEqual(h.host.approveAllTimer, undefined, 'the pass left a retry scheduled');
  assert.equal(h.host.approveAllViewModel(h.session.id).scheduled, true, 'the card reports the retry as scheduled');

  // And the retry really writes, without the user sending another message.
  const applied = await waitFor(() => statuses(h.host, h.session.id)[0]?.status === 'applied');
  assert.equal(applied, true, 'the scheduled retry writes the draft: '
    + JSON.stringify({ statuses: statuses(h.host, h.session.id), ledger: h.host.approveAllLedger }));
});

/**
 * The `deferred` exit of an attempt made in this window.
 *
 * `attempted_in_this_window` is a legitimate reason not to try twice in one
 * boundary, but it is not a reason to stop: the draft needs a later boundary.
 * Before this fix that exit could fall through to `none` and end with nothing
 * scheduled.
 */
test('a draft already attempted in this window keeps a scheduled next attempt', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  const set = h.host.changeSets.addDraftEdits({
    runId: 'run-window', sessionId: h.session.id, messageId: 'message-window',
    edits: [createDraft(h.root, 'edit-window', 'window.ts')]
  })!;

  // First boundary: the apply produces nothing, so the draft stays pending with a
  // stated stop and no timer of its own.
  h.host.changeSets.applyAll = async () => undefined;
  await h.host.drainApproveAllExecution('run_end');
  cancelTimer(h.host);
  h.host.approveAllStops.delete(set.id);
  h.host.approveAllBlocked.delete(set.id);
  h.host.approveAllAttempted.add(set.id);

  // Second boundary inside the same window: nothing may be attempted, but the
  // draft must not be abandoned either.
  await h.host.drainApproveAllExecution('continuation');
  const deferred = h.host.approveAllLedger.filter(entry => entry.draftId === set.id
    && entry.gate === 'deferred_to_boundary' && entry.reason === 'attempted_in_this_window');
  assert.equal(deferred.length, 1, 'the in-window state is stated: ' + JSON.stringify(h.host.approveAllLedger));
  assert.notEqual(h.host.approveAllTimer, undefined,
    'the pass schedules the boundary that will try again instead of ending silently');
  assert.equal(h.host.approveAllViewModel(h.session.id).scheduled, true);
});

/**
 * A campaign whose precondition never clears must become a manual-eligible stop
 * rather than an endless chain of self-scheduling passes. This is what makes the
 * backstop safe to add on every exit.
 */
test('a campaign that never advances becomes a stated stop with a manual entry', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  const set = h.host.changeSets.addDraftEdits({
    runId: 'run-stall', sessionId: h.session.id, messageId: 'message-stall',
    edits: [createDraft(h.root, 'edit-stall', 'stall.ts')]
  })!;

  // A write that never lands and never reports: the pending set cannot shrink.
  h.host.changeSets.applyAll = async () => undefined;
  h.host.activeChangeActions.add('applyChangeSet:other');
  try {
    for (let pass = 0; pass < 40; pass += 1) {
      cancelTimer(h.host);
      await h.host.drainApproveAllExecution('continuation');
    }
  } finally {
    h.host.activeChangeActions.delete('applyChangeSet:other');
  }

  const stop = h.host.approveAllStops.get(set.id);
  assert.equal(stop?.reason, 'stalled_without_attempt',
    'the chain is bounded by a stated stop: ' + JSON.stringify({ stop, ledger: h.host.approveAllLedger.slice(-4) }));
  assert.equal(h.host.approveAllBlocked.has(set.id), true, 'the draft is latched for manual handling');
  assert.equal(h.host.approveAllTimer, undefined, 'a stalled campaign does not reschedule itself');

  const blocked = h.host.approveAllViewModel(h.session.id).blocked.find(item => item.id === set.id);
  assert.equal(blocked?.gate, 'preflight_failed', 'the view model carries the exact gate');
  assert.equal(blocked?.reason, 'stalled_without_attempt');
  assert.equal(blocked?.manual, true, 'a stalled file draft offers the manual entry');
});

/**
 * The reported production case: a prompt-generation turn ends, and the drafts
 * prepared *before* it must be writable again.
 *
 * The old predicate read the last user message's receipt, which is persisted
 * forever, so the veto never ended. It is now turn state: cleared by the same
 * run-end boundary that releases the next attempt.
 */
test('a prompt-only turn only blocks its own turn, then the drafts are applied', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  const set = h.host.changeSets.addDraftEdits({
    runId: 'run-prompt', sessionId: h.session.id, messageId: 'message-prompt',
    edits: [createDraft(h.root, 'edit-prompt', 'prompt.ts')]
  })!;

  // The session is inside a prompt-generation turn.
  h.host.promptOnlyTurns.add(h.session.id);
  await h.host.drainApproveAllExecution('run_end');

  assert.equal(statuses(h.host, h.session.id)[0]?.status, 'pending', 'a prompt-only turn never writes');
  const veto = h.host.approveAllLedger.find(entry => entry.draftId === set.id
    && entry.gate === 'prompt_generation_read_only');
  assert.ok(veto, 'the veto is recorded: ' + JSON.stringify(h.host.approveAllLedger));
  assert.equal(veto?.hard, undefined, 'a turn veto is not a hard precondition');
  assert.equal(h.host.approveAllStops.get(set.id)?.gate, 'prompt_generation_read_only',
    'the veto is a wait, not a refusal');
  assert.equal(h.host.approveAllBlocked.has(set.id), false, 'a wait never latches the draft as failed');
  // Read the timer before cancelling it: the assertion is about what the pass
  // scheduled, and the retry must not be allowed to race this test.
  assert.notEqual(h.host.approveAllTimer, undefined, 'the wait schedules its own next attempt');
  assert.equal(h.host.approveAllViewModel(h.session.id).scheduled, true,
    'the card reports the wait as scheduled rather than as a dead end');

  // The turn ends. That boundary must both clear the veto and try the write.
  cancelTimer(h.host);
  h.host.maybeScheduleApproveAllAfterRun(h.session.id);
  const applied = await waitFor(() => statuses(h.host, h.session.id)[0]?.status === 'applied');
  assert.equal(applied, true, 'the boundary after the turn writes the pending draft: '
    + JSON.stringify({ statuses: statuses(h.host, h.session.id), ledger: h.host.approveAllLedger }));
});

/**
 * The same transition for a large batch, which is the shape that was reported:
 * one ChangeSet, many files, one run end.
 */
test('a forty-file batch converges to fully applied on its own', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  const edits = Array.from({ length: 40 }, (_unused, index) =>
    createDraft(h.root, `edit-batch-${index}`, `batch-${index}.ts`));
  h.host.changeSets.addDraftEdits({
    runId: 'run-batch', sessionId: h.session.id, messageId: 'message-batch', edits
  });

  h.host.maybeScheduleApproveAllAfterRun(h.session.id);
  // The fixture's writes are slow, so this asserts convergence rather than a
  // single-pass time bound: what matters is that nothing has to wake the drain
  // up again once it has started.
  const applied = await waitFor(() => statuses(h.host, h.session.id).every(file => file.status === 'applied'), 180000);
  assert.equal(applied, true, 'the batch keeps advancing until every file is written: '
    + JSON.stringify({ statuses: statuses(h.host, h.session.id).filter(file => file.status !== 'applied').slice(0, 3),
      ledger: h.host.approveAllLedger }));
  assert.equal(h.host.approveAllViewModel(h.session.id).pending, 0);
  assert.equal(h.host.approveAllTimer, undefined, 'a finished batch leaves no retry behind');
});

/** A hard gate stays hard: it is reported, and it offers no way to force it. */
test('a hard gate records its reason without offering a manual entry', async t => {
  const h = await createHarness();
  t.after(() => {
    Object.assign(vscode.workspace as unknown as Record<string, unknown>, { isTrusted: true });
    return h.dispose();
  });
  h.host.changeSets.addDraftEdits({
    runId: 'run-hard', sessionId: h.session.id, messageId: 'message-hard',
    edits: [createDraft(h.root, 'edit-hard', 'hard.ts')]
  });
  Object.assign(vscode.workspace as unknown as Record<string, unknown>, { isTrusted: false });
  await h.host.drainApproveAllExecution('run_end');

  const view = h.host.approveAllViewModel(h.session.id);
  assert.equal(view.blocked.length, 1, 'the pending draft still reports why it did not advance');
  assert.equal(view.blocked[0]?.gate, 'untrusted');
  assert.equal(view.blocked[0]?.manual, false, 'a hard precondition never offers a manual fallback');
  assert.equal(h.host.approveAllLedger.at(-1)?.hard, true, 'the ledger marks it hard');
  assert.equal(h.host.approveAllTimer, undefined, 'a hard gate is not retried by the backstop');
});

/** Prompt-only safety is unchanged: inside the turn, nothing is written. */
test('a live prompt-only turn writes nothing even under approve-all', async t => {
  const h = await createHarness();
  t.after(() => h.dispose());
  h.host.changeSets.addDraftEdits({
    runId: 'run-veto', sessionId: h.session.id, messageId: 'message-veto',
    edits: [createDraft(h.root, 'edit-veto', 'veto.ts')]
  });
  h.host.promptOnlyTurns.add(h.session.id);

  await h.host.drainApproveAllExecution('run_end');
  cancelTimer(h.host);
  await h.host.drainApproveAllExecution('manual');
  cancelTimer(h.host);

  assert.deepEqual(statuses(h.host, h.session.id).map(file => file.status), ['pending'],
    'the veto holds for every boundary while the turn is live');
  assert.equal(h.host.approveAllLedger.some(entry => entry.gate === 'applied'), false);
});