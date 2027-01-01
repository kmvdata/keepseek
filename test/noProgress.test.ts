import assert from 'node:assert/strict';
import { test } from 'node:test';
import './registerVscodeStub';
import { observeNoProgress, validEpochProgressState, visibleProgressFingerprint } from '../src/agent/contextEpoch';
import { createRunCheckpoint, recoverNoProgressWithUserTurn, type RunCheckpoint } from '../src/agent/runCheckpoint';
import type { AgentRequest } from '../src/shared/types';

test('no-progress first observation is not a repeat; then warn, recover once and stop', () => {
  // Nothing was observed before, so the first batch cannot repeat anything.
  const first = observeNoProgress(undefined, 'fp-1');
  assert.equal(first.action, 'none');
  assert.equal(first.state.repeats, 0);

  const warned = observeNoProgress(first.state, 'fp-1');
  assert.equal(warned.action, 'warn');
  assert.equal(warned.state.repeats, 1);
  let state = warned.state;

  const recover = observeNoProgress(state, 'fp-1');
  assert.equal(recover.action, 'recover');
  assert.equal(recover.state.strategyRecoveries, 1);
  assert.equal(recover.state.repeats, 2);
  state = recover.state;

  const stop = observeNoProgress(state, 'fp-1');
  assert.equal(stop.action, 'stop');
  assert.equal(stop.state.strategyRecoveries, 1);
  assert.equal(stop.state.repeats, 3);

  // A different fingerprint makes progress again.
  const changed = observeNoProgress(stop.state, 'fp-2');
  assert.equal(changed.action, 'none');
  assert.equal(changed.state.repeats, 0);
});

test('legacy checkpoints without strategyRecoveries stay valid; bad values fail', () => {
  const base = { fingerprint: 'f', repeats: 1, strategyWarningIssued: false } as const;
  assert.equal(validEpochProgressState({ noProgress: base } as never), true);
  assert.equal(validEpochProgressState({ noProgress: { ...base, strategyRecoveries: 1 } } as never), true);
  assert.equal(validEpochProgressState({ noProgress: { ...base, strategyRecoveries: 0 } } as never), true);
  assert.equal(validEpochProgressState({ noProgress: { ...base, strategyRecoveries: 2 } } as never), true);
  for (const bad of [-1, 1.5, 3, Number.NaN]) {
    assert.equal(validEpochProgressState({ noProgress: { ...base, strategyRecoveries: bad } } as never), false);
  }
});

const NO_OP_ERROR = 'edits[1]: Patch hunk would not change any byte; a no-op patch is not a valid DraftEdit.';

function failureFingerprint(toolName: string, errorType = 'tool_execution_failed', error = NO_OP_ERROR): string {
  const fingerprint = visibleProgressFingerprint(toolName, JSON.stringify({ ok: false, errorType, error }));
  assert.ok(fingerprint, 'a tool execution failure must still produce a fingerprint');
  return fingerprint;
}

test('four identical no-op rejections still go warn, recover and then stop', () => {
  const fingerprint = failureFingerprint('keepseek_apply_patch');
  assert.equal(fingerprint.length, 64);

  // One canonical observation per tool batch, exactly as the runner submits it.
  let state = observeNoProgress(undefined, fingerprint).state;
  const actions: string[] = [];
  for (let batch = 0; batch < 4; batch += 1) {
    const observation = observeNoProgress(state, fingerprint);
    actions.push(observation.action);
    state = observation.state;
  }
  assert.deepEqual(actions, ['warn', 'recover', 'stop', 'stop']);
  assert.equal(state.repeats, 4);
  assert.equal(state.strategyRecoveries, 1);
});

test('another tool or another rejection error is a new observation, not a repeat', () => {
  const fingerprint = failureFingerprint('keepseek_apply_patch');
  const otherTool = failureFingerprint('keepseek_create_incremental_draft_edit');
  const otherError = failureFingerprint('keepseek_apply_patch', 'tool_execution_failed',
    'edits[0]: Patch search text did not match the exact base bytes.');
  const otherErrorType = failureFingerprint('keepseek_apply_patch', 'validation_failed');
  for (const variant of [otherTool, otherError, otherErrorType]) {
    assert.notEqual(variant, fingerprint);
  }

  let state = observeNoProgress(undefined, fingerprint).state;
  state = observeNoProgress(state, fingerprint).state;
  state = observeNoProgress(state, fingerprint).state;
  const stopped = observeNoProgress(state, fingerprint);
  assert.equal(stopped.action, 'stop');

  for (const variant of [otherTool, otherError, otherErrorType]) {
    const changed = observeNoProgress(stopped.state, variant);
    assert.equal(changed.action, 'none', 'a different failure must not reuse the stopped window');
    assert.equal(changed.state.repeats, 0);
  }
});

type CheckpointState = NonNullable<RunCheckpoint['state']>;

test('a new user turn keeps the repeat window but restores one strategy recovery', () => {
  const workspaceFolders = ['file:///workspace'];
  const request = {
    prompt: 'fix it',
    history: [
      { id: 'm1', role: 'user', content: 'first turn' },
      { id: 'm2', role: 'assistant', content: 'working' }
    ],
    model: { id: 'model-1', sourceId: 'source-1', provider: 'deepseek' },
    settings: {},
    contextFiles: [],
    language: 'en',
    approvalMode: 'ask',
    sourceConfig: { sourceId: 'source-1', provider: 'deepseek', baseUrl: 'https://example.test', apiKey: 'k' }
  } as unknown as AgentRequest;
  const fingerprint = failureFingerprint('keepseek_apply_patch');
  let state = observeNoProgress(undefined, fingerprint).state;
  state = observeNoProgress(state, fingerprint).state;
  state = observeNoProgress(state, fingerprint).state;
  const stopped = observeNoProgress(state, fingerprint);
  assert.equal(stopped.action, 'stop');
  assert.equal(stopped.state.strategyRecoveries, 1);

  const cp = createRunCheckpoint(request, 0, 'default', workspaceFolders, 0);
  cp.status = 'interrupted';
  cp.stopReason = 'no_progress_loop';
  const stoppedState = {
    messages: [], toolRounds: [], draftEdits: [], draftRuns: [], reasoningParts: [],
    turn: 0, toolCallCount: 0, validationRunCount: 0, toolResultTokens: 0,
    repairLoop: {},
    epoch: { version: 1, index: 0, noProgress: stopped.state }
  } as unknown as CheckpointState;
  cp.state = stoppedState;

  const nextRequest = {
    ...(request as unknown as Record<string, unknown>),
    history: [
      { id: 'm1', role: 'user', content: 'first turn' },
      { id: 'm2', role: 'assistant', content: 'working' },
      { id: 'm3', role: 'user', content: 'try another edit' }
    ]
  } as unknown as AgentRequest;
  const recovered = recoverNoProgressWithUserTurn(cp, nextRequest, workspaceFolders);
  assert.equal(recovered.stopReason, undefined);
  const recoveredEpoch = recovered.state!.epoch!;
  const progress = recoveredEpoch.noProgress!;
  assert.equal(progress.repeats, stopped.state.repeats, 'the repeat window survives the new turn');
  assert.deepEqual(progress.recent, stopped.state.recent);
  assert.equal(progress.strategyRecoveries, 0, 'the new turn gets exactly one strategy change');
  assert.equal(validEpochProgressState(recoveredEpoch), true);
  assert.equal(cp.state!.epoch!.noProgress!.strategyRecoveries, 1, 'the stopped checkpoint stays immutable');

  const firstRepeat = observeNoProgress(progress, fingerprint);
  assert.equal(firstRepeat.action, 'recover', 'the first repeat after a user turn must not stop');
  const secondRepeat = observeNoProgress(firstRepeat.state, fingerprint);
  assert.equal(secondRepeat.action, 'stop', 'the second repeat after that recovery still stops');
});
