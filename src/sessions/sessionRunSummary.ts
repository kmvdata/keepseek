import { isRecord } from '../shared/errors';
import type { ChatMessage, ChatSession, ChatSessionSummary } from '../shared/types';

/**
 * The durable run conclusion the history list carries for a conversation whose
 * body is not in memory.
 *
 * `ChatSessionSummary.runStatus` travels with the workspace index entry, so a row
 * that was never opened can still show what its last run proved. This module is
 * the one derivation of that value, and it mirrors the durable branches of
 * `projectSessionRunStatuses()` in `provider/sessionRunStatus.ts` rule for rule:
 *
 *   waiting → failed → stopped → completed → no conclusion
 *
 * `running` never appears here: it is a live observation, not a durable one, so a
 * summary written while a run streams still stores the conclusion a reload would
 * reach.
 *
 * The dismissal identity helpers live here, not in the provider, so the writer of
 * the index and the reader of the badge share one predicate;
 * `provider/sessionRunStatus.ts` re-exports them unchanged.
 */
export type SessionRunSummaryStatus = NonNullable<ChatSessionSummary['runStatus']>;

/** Durable identity of one run: which message proves it and when it was last seen. */
export interface SessionRunEvidence {
  messageId: string;
  /** Newest timestamp the durable proof still carries; absent when it carries none. */
  proofAt?: string;
}

/** The session header's "the user already dismissed this run" marker. */
export type SessionRunStatusDismissal = NonNullable<ChatSession['runStatusDismissal']>;

/**
 * The single derivation of "which run is this session's newest durable proof".
 *
 * Reading the badge and writing the dismissal marker both go through here, so a
 * marker can never describe a different message than the one the projection reads.
 * The archived projection drops `updatedAt`, so an archived run carries no
 * `proofAt` and its identity rests on the message id alone.
 */
export function deriveSessionRunEvidence(message: ChatMessage): SessionRunEvidence {
  const proofAt = message.runCheckpoint?.updatedAt;
  return { messageId: message.id, ...(proofAt ? { proofAt } : {}) };
}

/**
 * True when the user already left exactly this run.
 *
 * Identity is the message id, so a new run — a new assistant message — always
 * re-surfaces the row. A known timestamp must still match, which is what makes a
 * refreshed checkpoint on the same message visible again. An archived run keeps no
 * timestamp, so a dismissal recorded against the checkpoint form still covers the
 * archived form of the same message; otherwise a completed and already archived
 * row could never leave the list. Two forms that both lack a timestamp match on
 * identity alone: that is the remaining looseness, and it is deliberate, because
 * such a run can only be re-dated by a new checkpoint on the same message.
 */
export function isSessionRunDismissed(
  dismissal: SessionRunStatusDismissal | undefined,
  evidence: SessionRunEvidence | undefined
): boolean {
  if (!dismissal || !evidence) return false;
  if (dismissal.messageId !== evidence.messageId) return false;
  if (!dismissal.proofAt) return !evidence.proofAt;
  return !evidence.proofAt || dismissal.proofAt === evidence.proofAt;
}

/**
 * The row's durable conclusion, or `undefined` when there is none to show.
 *
 * Evidence is the newest assistant message carrying a checkpoint or an archived
 * summary — the same message `readLastRunObservation()` reads, and the same one a
 * dismissal marker names. A dismissed run has no conclusion, so the row stays
 * hollow exactly like a live projection would leave it.
 *
 * The priority is the provider's durable priority, not a new one: a blocker that
 * did not end in `completed`, then an error, then an unfinished status, then a
 * conclusion. `blocked` counts as a conclusion because whatever it was waiting for
 * is no longer pending here; live pending work is added separately by the provider.
 */
export function deriveSessionRunSummaryStatus(session: ChatSession): ChatSessionSummary['runStatus'] {
  const message = lastRunMessage(session);
  if (!message) return undefined;
  if (isSessionRunDismissed(session.runStatusDismissal, deriveSessionRunEvidence(message))) return undefined;

  const checkpoint = message.runCheckpoint;
  // An archived summary is a historical projection: only a status this view
  // understands is adopted, so an unknown value degrades to "no conclusion".
  const archived = checkpoint ? undefined : message.runCheckpointArchive?.summary;
  if (!checkpoint && !archived) return undefined;

  const status = checkpoint ? checkpoint.status : archivedStatus(archived?.status);
  // `blocker` describes why a run could not resume on its own, so it exists only
  // on the archived projection; "already completed" is one of its values, which is
  // why a concluded status outranks it.
  const blocker = archived?.blocker;
  const error = checkpoint?.error ?? archived?.error;
  const updatedAt = checkpoint?.updatedAt;
  const stamp = updatedAt ? { updatedAt } : {};

  if (blocker && status !== 'completed') return { version: 1, kind: 'waiting', detail: blocker, ...stamp };
  if (error) return { version: 1, kind: 'failed', detail: error, ...stamp };
  // A checkpoint still marked `running` outlived the process that wrote it, so it
  // is stored as interrupted rather than claiming a live run forever.
  if (status === 'interrupted' || status === 'running') return { version: 1, kind: 'stopped', ...stamp };
  if (status === 'completed' || status === 'blocked') return { version: 1, kind: 'completed', ...stamp };
  return undefined;
}

/**
 * Validate one index value: anything unusable degrades to "no conclusion".
 *
 * The field is optional and additive, so a missing value, a future `version`, an
 * unknown `kind` or a non-object entry all mean the row has no stored status. An
 * unusable `detail` (or `updatedAt`) is dropped on its own instead: the colour is
 * still known, only the tooltip reason is lost.
 */
export function normalizeSessionRunSummaryStatus(value: unknown): ChatSessionSummary['runStatus'] {
  if (!isRecord(value) || value.version !== 1) return undefined;
  const kind = RUN_SUMMARY_KINDS.find(candidate => candidate === value.kind);
  if (!kind) return undefined;
  const detail = nonEmptyString(value.detail);
  const updatedAt = nonEmptyString(value.updatedAt);
  return { version: 1, kind, ...(detail ? { detail } : {}), ...(updatedAt ? { updatedAt } : {}) };
}

const RUN_SUMMARY_KINDS: readonly SessionRunSummaryStatus['kind'][] = ['waiting', 'failed', 'stopped', 'completed'];

type DurableRunStatus = 'running' | 'interrupted' | 'completed' | 'blocked';

/** Statuses the archived projection may carry; an unknown value is no status. */
function archivedStatus(value: string | undefined): DurableRunStatus | undefined {
  return value === 'running' || value === 'interrupted' || value === 'completed' || value === 'blocked'
    ? value : undefined;
}

/** The newest assistant message that carries this conversation's durable proof. */
function lastRunMessage(session: ChatSession): ChatMessage | undefined {
  const messages = Array.isArray(session.messages) ? session.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'assistant' && (message.runCheckpoint || message.runCheckpointArchive?.summary)) return message;
  }
  return undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}