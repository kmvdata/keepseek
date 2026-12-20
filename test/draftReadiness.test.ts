import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftApplyAllowed, draftReadinessForMessage } from '../src/draft/readiness';

test('a draft whose message is still streaming is refused and keeps its state', () => {
  const streaming = draftReadinessForMessage({ isStreaming: true });
  assert.equal(streaming, 'generating');
  assert.equal(draftApplyAllowed({ readiness: streaming, satisfied: true }), false);
  // A running checkpoint without the live flag is the recovery window.
  const recovering = draftReadinessForMessage({ isStreaming: false, runCheckpoint: { status: 'running' } });
  assert.equal(recovering, 'generating');
  assert.equal(draftApplyAllowed({ readiness: recovering, satisfied: true }), false);
});

test('a completed generation is accepted on the awaiting-write statuses only', () => {
  const ready = draftReadinessForMessage({ isStreaming: false, runCheckpoint: { status: 'completed' } });
  assert.equal(ready, 'ready');
  // Completeness alone does not make a draft acceptable: each store supplies
  // its own awaiting-decision predicate, so a terminal status stays refused.
  assert.equal(draftApplyAllowed({ readiness: ready, satisfied: true }), true);
  assert.equal(draftApplyAllowed({ readiness: ready, satisfied: false }), false);
  assert.equal(draftReadinessForMessage(undefined), 'ready');
});
