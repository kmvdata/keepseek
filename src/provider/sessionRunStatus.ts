import type { BackgroundRunStatus, ChatSessionSummary } from '../shared/types';

/**
 * Run evidence identity and the "user left this run" test are shared with the
 * index writer, so they live one layer down: `sessions/sessionRunSummary.ts`
 * derives them for the summary and re-exports nothing the provider has to know
 * about. Re-exported here because this module is the badge's public surface.
 */
export { deriveSessionRunEvidence, isSessionRunDismissed } from '../sessions/sessionRunSummary';
export type { SessionRunEvidence, SessionRunStatusDismissal } from '../sessions/sessionRunSummary';

/**
 * Display-only projection of one conversation's run status for the history list.
 *
 * Ordering and status are deliberately unrelated: the list is ordered by
 * creation time, and a badge only *describes* a row. Nothing here persists,
 * approves, writes or re-sorts; `running` and `failed` are live host
 * observations, so a reload degrades them to whatever the last durable
 * checkpoint still proves.
 *
 * "Waiting for the user" is decided by *live* pending work only. A checkpoint
 * that ended in `blocked` also records which drafts were pending at that moment,
 * and those ids are not proof that the user still owes an answer: an approve-all
 * round applies the ChangeSet by itself, so the durable set can outlive the work
 * it described. Trusting it kept a settled row blue forever.
 *
 * A durable `blocker` is a *resume* reason, not proof that the user still owes an
 * answer: `recoveryBlocker()` reports "Task already completed" for a finished
 * checkpoint, so a completed run carries a blocker that must never outrank its
 * own conclusion. A row whose last run concluded stays green.
 *
 * A restart is a boundary, not a conclusion. Checkpoints, archived summaries and
 * persisted pending drafts written by the previous extension host are still the
 * recovery state this window must honour, but they describe work this window never
 * ran: `currentLaunchSessionIds` tells the projection which sessions have written
 * run evidence since this launch, and a session that has not is left idle instead
 * of inheriting the last launch's colour.
 */
export type SessionRunStatusKind = 'running' | 'waiting' | 'failed' | 'stopped' | 'completed' | 'idle';

export interface SessionRunStatusView {
  kind: SessionRunStatusKind;
  /** Untrusted short reason (stop reason, blocker, error) for the tooltip. */
  detail?: string;
  updatedAt?: string;
  source: 'live' | 'checkpoint' | 'archive';
  /**
   * "本次时间" of this conversation's current user task: the same number the usage
   * panel shows, not a timestamp. The history row replaces its date with it for
   * every non-idle row, so a run reports how long it took instead of when it was
   * last touched. Display accounting only, never an ordering or budget authority.
   */
  currentMs?: number;
}

/** Durable proof of how one session's last run ended. */
export interface SessionLastRunObservation {
  /** Omitted when the recorded status is not one this view understands. */
  status?: 'running' | 'interrupted' | 'completed' | 'blocked';
  stopReason?: string;
  error?: string;
  /** Why the run cannot resume on its own. "Already completed" is such a reason,
   * so it never counts as waiting work: a concluded status outranks it. */
  blocker?: string;
  updatedAt?: string;
  source?: 'checkpoint' | 'archive';
}

export interface SessionRunStatusInput {
  /** Session ids to project, usually the current workspace's history summaries. */
  sessionIds: readonly string[];
  runningSessionIds?: readonly string[];
  backgroundRun?: { sessionId: string; status: BackgroundRunStatus };
  /** Session that owns the command (DraftRun) currently executing. */
  commandRunSessionId?: string;
  /**
   * Sessions whose pending work still owes the user an action, read from the
   * live stores (pending ChangeSets, pending command approvals, a blocked repair
   * loop). This — not a durable checkpoint — is what "waiting" means.
   */
  awaitingUserSessionIds?: ReadonlySet<string>;
  /** Live failure marks; only host memory holds them. */
  liveFailures?: ReadonlyMap<string, { at: string; detail?: string }>;
  /** Durable last-run lookup; `undefined` means "this session has no run". */
  readLastRun: (sessionId: string) => SessionLastRunObservation | undefined;
  /**
   * Durable conclusion stored with the index entry, for sessions whose body is not
   * resident. It is the same conclusion in summary form — the checkpoint the row
   * would read if the conversation were loaded — so it is only consulted when
   * `readLastRun` returns `undefined`; live messages stay authoritative.
   */
  durableStatus?: ReadonlyMap<string, ChatSessionSummary['runStatus']>;
  /**
   * Sessions that recorded run evidence in the current extension-host launch.
   *
   * Omitting the set keeps the historical behaviour: every durable conclusion
   * counts. Supplying it makes the launch the boundary — a session absent from it
   * projects idle instead of inheriting a conclusion, a durable summary or
   * persisted pending work from an earlier launch. Live signals
   * (`runningSessionIds`, `backgroundRun`, `liveFailures`) come from host memory
   * and are therefore never gated, and nothing durable is written or discarded:
   * checkpoints, archives and pending drafts stay exactly as recovery needs them.
   */
  currentLaunchSessionIds?: ReadonlySet<string>;
  /**
   * "本次时间" lookup, in milliseconds of the conversation's current user task.
   *
   * Read for every row this projection does not leave idle, and only for display:
   * the row shows the run's length instead of a date. An absent value is honest
   * ("this row cannot say how long the run took"), so the row keeps its date.
   */
  readCurrentMs?: (sessionId: string) => number | undefined;
}

/**
 * One status per session, resolved by strict priority:
 *
 *   running → waiting → failed → stopped → completed → idle
 *
 * The first matching rule wins, so two live signals can never stack two badges
 * on one row. A status never feeds back into the order.
 */
export function projectSessionRunStatuses(
  input: SessionRunStatusInput
): Record<string, SessionRunStatusView> {
  const running = new Set(input.runningSessionIds ?? []);
  const statuses: Record<string, SessionRunStatusView> = {};
  for (const sessionId of input.sessionIds) {
    if (!sessionId) continue;
    /** Only a row that records a run replaces its date with the run's length. */
    const timed = (view: SessionRunStatusView): SessionRunStatusView => {
      if (view.kind === 'idle' || !input.readCurrentMs) return view;
      const currentMs = input.readCurrentMs(sessionId);
      return currentMs !== undefined ? { ...view, currentMs } : view;
    };
    const background = input.backgroundRun?.sessionId === sessionId ? input.backgroundRun.status : undefined;
    // Evidence written before this launch is recovery state, not this window's
    // history, so nothing durable may describe the row until the session writes
    // run evidence again. Live observations are host memory and always count.
    const launchFresh = launchEvidenceVisible(input, sessionId);
    const lastRun = launchFresh ? input.readLastRun(sessionId) : undefined;
    // A conversation that is not resident has no message array to read, so the
    // index entry carries the same conclusion in summary form. It is a fallback,
    // never an override: resident messages stay authoritative.
    const durable = lastRun || !launchFresh ? undefined : input.durableStatus?.get(sessionId);
    const failure = input.liveFailures?.get(sessionId);
    const durableSource: SessionRunStatusView['source'] = lastRun?.source === 'archive' ? 'archive' : 'checkpoint';
    const updatedAt = lastRun?.updatedAt ?? durable?.updatedAt;
    const updated = updatedAt ? { updatedAt } : {};

    if (running.has(sessionId) || background === 'running' || input.commandRunSessionId === sessionId) {
      statuses[sessionId] = timed({ kind: 'running', source: 'live', ...updated });
      continue;
    }

    const waiting = waitingDetail(background, lastRun, launchFresh && input.awaitingUserSessionIds?.has(sessionId) === true);
    const durableWaiting = durable?.kind === 'waiting';
    if (waiting || durableWaiting) {
      const detail = waiting ?? durable?.detail;
      statuses[sessionId] = timed({ kind: 'waiting', ...(detail ? { detail } : {}), source: durableSource, ...updated });
      continue;
    }

    if (failure || lastRun?.error || durable?.kind === 'failed') {
      const detail = failure?.detail ?? lastRun?.error ?? durable?.detail;
      statuses[sessionId] = timed({
        kind: 'failed',
        ...(detail ? { detail } : {}),
        source: failure ? 'live' : durableSource,
        ...updated
      });
      continue;
    }

    if (lastRun?.status === 'interrupted' || lastRun?.status === 'running' || durable?.kind === 'stopped') {
      // A checkpoint still marked `running` outlived the process that wrote it, so
      // it is reported as interrupted instead of claiming a live run forever.
      statuses[sessionId] = timed({ kind: 'stopped', source: durableSource, ...updated });
      continue;
    }

    if (lastRun?.status === 'completed' || lastRun?.status === 'blocked' || durable?.kind === 'completed') {
      // `blocked` records a run that paused for the user (pending apply, budget
      // stop). Nothing is pending here any more, so the run is finished — this is
      // the auto-approved case that used to stay blue.
      statuses[sessionId] = timed({ kind: 'completed', source: durableSource, ...updated });
      continue;
    }

    statuses[sessionId] = { kind: 'idle', source: durableSource };
  }
  return statuses;
}

/** Why this session is waiting for the user, or `undefined` when it is not. */
function waitingDetail(
  background: BackgroundRunStatus | undefined,
  lastRun: SessionLastRunObservation | undefined,
  awaitingUser: boolean
): string | undefined {
  if (background === 'waiting_for_apply' || background === 'waiting_for_authorization') return background;
  // A blocker explains why the run cannot resume by itself, and one of its values
  // is "the task is already completed". Only a run that did not conclude can still
  // owe the user an answer, so the conclusion outranks its resume blocker.
  if (lastRun && lastRun.blocker && lastRun.status !== 'completed') return lastRun.blocker;
  if (awaitingUser) return 'pending_user_action';
  return undefined;
}

/**
 * True while this session may still show evidence it recorded before this launch.
 *
 * The boundary is opt-in: a caller that omits `currentLaunchSessionIds` keeps the
 * historical behaviour, because only the caller knows when a launch began.
 */
function launchEvidenceVisible(input: SessionRunStatusInput, sessionId: string): boolean {
  const live = input.currentLaunchSessionIds;
  return !live || live.has(sessionId);
}