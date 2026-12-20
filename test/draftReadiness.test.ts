import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftApplyAllowed, draftReadinessForMessage } from '../src/edits/draftReadiness';

test('a draft whose message is still streaming is refused and keeps its state', () => {
  const streaming = draftReadinessForMessage({ isStreaming: true });
  assert.equal(streaming, 'generating');
  assert.equal(draftApplyAllowed({ readiness: streaming, status: 'pending' }), false);
  // A running checkpoint without the live flag is the recovery window.
  const recovering = draftReadinessForMessage({ isStreaming: false, runCheckpoint: { status: 'running' } });
  assert.equal(recovering, 'generating');
  assert.equal(draftApplyAllowed({ readiness: recovering, status: 'apply_failed' }), false);
});

test('a completed generation is accepted on the awaiting-write statuses only', () => {
  const ready = draftReadinessForMessage({ isStreaming: false, runCheckpoint: { status: 'completed' } });
  assert.equal(ready, 'ready');
  assert.equal(draftApplyAllowed({ readiness: ready, status: 'pending' }), true);
  assert.equal(draftApplyAllowed({ readiness: ready, status: 'interrupted' }), true);
  // Completeness never makes a terminal file applicable again.
  assert.equal(draftApplyAllowed({ readiness: ready, status: 'applied' }), false);
  assert.equal(draftReadinessForMessage(undefined), 'ready');
});
