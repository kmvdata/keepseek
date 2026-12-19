import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeNoProgress, validEpochProgressState } from '../src/agent/contextEpoch';

test('no-progress first recovery is automatic, second stops', () => {
  let state = observeNoProgress(undefined, 'fp-1').state;
  assert.equal(state.repeats, 1);

  const warned = observeNoProgress(state, 'fp-1');
  assert.equal(warned.action, 'warn');
  state = warned.state;

  const recover = observeNoProgress(state, 'fp-1');
  assert.equal(recover.action, 'recover');
  assert.equal(recover.state.strategyRecoveries, 1);
  assert.equal(recover.state.repeats, 3);
  state = recover.state;

  const stop = observeNoProgress(state, 'fp-1');
  assert.equal(stop.action, 'stop');
  assert.equal(stop.state.strategyRecoveries, 1);
  assert.equal(stop.state.repeats, 4);

  // A different fingerprint makes progress again.
  const changed = observeNoProgress(state, 'fp-2');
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
