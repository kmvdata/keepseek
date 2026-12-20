/** Runtime-only completeness of one draft file. Never persisted, never hashed. */
export type ChangeSetReadiness = 'generating' | 'ready';

/** The two fields that prove a producing message is still working. */
export interface DraftMessageLiveness {
  isStreaming?: boolean;
  runCheckpoint?: { status?: string };
}

/**
 * Draft completeness is a runtime fact, never a stored one.
 *
 * It is derived from the message that produced the draft, read at the moment of
 * the decision, so the write guard and the rendered card cannot disagree and no
 * call site can flip it at the wrong time. An absent message means its run is
 * gone; the draft it left behind is complete by definition.
 */
export function draftReadinessForMessage(message: DraftMessageLiveness | undefined): ChangeSetReadiness {
  if (!message) return 'ready';
  if (message.isStreaming === true) return 'generating';
  return message.runCheckpoint?.status === 'running' ? 'generating' : 'ready';
}

/**
 * The single acceptance predicate: a file is applicable exactly when it is
 * complete and still awaiting a write. Every refusal returns false without
 * touching the file, so a refused click never changes its state.
 */
export function draftApplyAllowed(input: { readiness: ChangeSetReadiness; status: string }): boolean {
  if (input.readiness !== 'ready') return false;
  return input.status === 'pending' || input.status === 'apply_failed' || input.status === 'interrupted';
}
