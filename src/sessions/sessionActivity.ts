import type { ChatMessage, ChatSession } from '../shared/types';

/**
 * The one formula behind the history list's optional "last completed" order.
 *
 * `updatedAt` cannot answer that question. Streaming deltas, usage and title
 * refreshes, and change-set writes all move it, and a `running` checkpoint moves
 * forward in the middle of a tool round as well — so a list ordered by it jumps
 * while the model is still thinking. This walk accepts only evidence that a
 * round reached a resting point:
 *
 * - a persisted user message proves its send succeeded, so its `createdAt` is a
 *   resting point by itself;
 * - an assistant message counts only when its run ended (`runDetails.endedAt`)
 *   or, without that record, when its checkpoint is `completed`.
 *
 * The scan starts at the tail and stops at the first accepted message, so a turn
 * that is still streaming is skipped and the row lands on the send that started
 * it. A conversation with no such evidence returns an empty string; the caller
 * sorts it as 0 instead of inventing a time.
 */
export function deriveSessionLastCompletedAt(session: ChatSession): string {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const evidence = restingEvidence(messages[index]);
    if (evidence) return evidence;
  }
  return '';
}

function restingEvidence(message: ChatMessage | undefined): string {
  if (!message) return '';
  if (message.role === 'user') return message.createdAt || '';
  if (message.role !== 'assistant') return '';
  // A live stream or a checkpoint still marked running is work in progress: it
  // is skipped, so the row keeps the send that started this turn.
  if (message.isStreaming) return '';
  const checkpoint = message.runCheckpoint;
  if (checkpoint?.status === 'running') return '';
  const endedAt = message.runDetails?.endedAt;
  if (endedAt) return endedAt;
  if (checkpoint?.status === 'completed' && checkpoint.updatedAt) return checkpoint.updatedAt;
  // A round that ended without an end record (stopped, interrupted, older shard)
  // still finished here, so its own timestamp is the last available evidence.
  return message.createdAt || '';
}
