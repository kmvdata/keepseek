/**
 * Runtime-only completeness of one draft proposal. Never persisted, never hashed:
 * readiness and status are both runtime keys, so stored payload bytes and every
 * approval hash stay unchanged.
 */
export type DraftReadiness = 'generating' | 'ready';

/** The two fields that prove a producing message is still working. */
export interface DraftMessageLiveness {
  isStreaming?: boolean;
  runCheckpoint?: { status?: string };
}

/** A message that can still be generating: identity plus its live liveness. */
export interface DraftReadinessMessage extends DraftMessageLiveness {
  id: string;
}

/** The only slice of a session either store needs to derive readiness. */
export interface DraftReadinessSession {
  messages?: ReadonlyArray<DraftReadinessMessage>;
}

/** What both stores share: a live session lookup by id. */
export interface DraftReadinessSource {
  getSessionById(sessionId: string): DraftReadinessSession | undefined;
}

/**
 * Draft completeness is a runtime fact, never a stored one.
 *
 * It is derived from the message that produced the draft, read at the moment of
 * the decision, so the write guard and the rendered card cannot disagree and no
 * call site can flip it at the wrong time. An absent message means its run is
 * gone; the draft it left behind is complete by definition.
 */
export function draftReadinessForMessage(message: DraftMessageLiveness | undefined): DraftReadiness {
  if (!message) return 'ready';
  if (message.isStreaming === true) return 'generating';
  return message.runCheckpoint?.status === 'running' ? 'generating' : 'ready';
}

/**
 * The one live lookup both stores use: `(sessionId, messageId)` resolved against
 * the session record, never a copy kept by a store. One implementation means the
 * edit and command sides cannot drift apart again.
 */
export function liveDraftReadiness(
  source: DraftReadinessSource | undefined,
  sessionId: string,
  messageId: string
): DraftReadiness {
  if (!messageId || !source) return 'ready';
  const message = source.getSessionById(sessionId)?.messages?.find(item => item.id === messageId);
  return draftReadinessForMessage(message);
}

/**
 * The single acceptance predicate: a draft is acceptable exactly when it is
 * complete and its owner says it is still awaiting a decision. `satisfied` is
 * each store's own status vocabulary (change sets and commands differ), so the
 * shared module never carries either status union. Every refusal returns false
 * without touching the draft, so a refused click never changes its state.
 */
export function draftApplyAllowed(input: { readiness: DraftReadiness; satisfied: boolean }): boolean {
  return input.readiness === 'ready' && input.satisfied;
}
