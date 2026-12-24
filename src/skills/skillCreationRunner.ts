import type { KeepseekLanguage } from '../shared/i18n';
import type { ActivatedSkill, AgentRequest, AgentResponse, AgentRunCallbacks, ChatMessage, KeepseekModel } from '../shared/types';
import type { ModelSourceConfigSnapshot } from '../accounts/types';
import { SKILL_DRAFT_SYSTEM_PROMPT } from './skillCreateInstructions';
import { buildSkillDraftUserPrompt, parseSkillDraftModelOutput } from './skillDraftGenerator';
import { normalizeSkillDraftContent } from './skillDraftContent';
import { normalizeSkillNameInput } from '../shared/skillName';
import type {
  SkillCreationFailureReason,
  SkillCreationLogEntry,
  SkillCreationPhase,
  SkillCreationTaskEventType
} from './skillCreationTask';

/**
 * Create Skill execution: one user submission, one multi-round Agent task.
 *
 * The generation reuses the conversation Agent runtime (`AgentLoop`): streaming,
 * tool loop, retries, cancellation, cancellation cleanup and model-source
 * resolution all come from the shared runtime. This module owns only the
 * Skill-specific policy: the system prompt, the read-only tool allowlist, the
 * phased progress reporting, the per-phase idle bound, the draft format gate
 * and one bounded repair round. It never writes a file.
 */

/** Read-only inspection tools the generation may use to inspect the workspace.
 * No draft, command, validation or delegation capability is exposed: the task
 * only decides draft content, the host owns every path and every write. */
export const SKILL_CREATION_TOOL_NAMES: readonly string[] = [
  'keepseek_list_workspace_files',
  'keepseek_list_workspace_directory',
  'keepseek_search_workspace',
  'keepseek_read_workspace_file',
  'keepseek_read_workspace_file_range',
  'keepseek_find_symbol',
  'keepseek_get_document_symbols',
  'keepseek_get_workspace_symbols',
  'keepseek_git_status',
  'keepseek_git_diff',
  'keepseek_git_current_branch'
];

/** A generation is a background task, not a dialog RPC: the idle bound protects
 * one stalled step, the total bound protects the task as a whole. Both end in an
 * explicit terminal state, never in "maybe still reasoning". */
export const SKILL_CREATION_STEP_IDLE_TIMEOUT_MS = 180_000;
export const SKILL_CREATION_TOTAL_TIMEOUT_MS = 900_000;

/** Automatic retries after the first failed model attempt. Only an exhausted
 * automatic retry budget hands the task back to a human. */
export const SKILL_DRAFT_MAX_AUTO_RETRIES = 5;

export interface SkillCreationEmit {
  (event: { type: SkillCreationTaskEventType; phase: SkillCreationPhase;
    toolName?: string; contentChars?: number; reasoningChars?: number; preview?: string;
    attempt?: number; retryAttempt?: number; retryMax?: number; retryReason?: string;
    reason?: SkillCreationFailureReason; error?: string }): void;
}

export interface SkillCreationGenerationInput {
  taskId: string;
  requestId: string;
  name: string;
  description: string;
  scope: 'workspace' | 'global';
  language: KeepseekLanguage;
  model: KeepseekModel;
  settings: AgentRequest['settings'];
  sourceConfig?: ModelSourceConfigSnapshot;
  sessionId: string;
  signal: AbortSignal;
  emit: SkillCreationEmit;
  onLog?: (entry: SkillCreationLogEntry) => void;
  /** Injected for tests; production passes a fresh AgentLoop per run. */
  runAgent: (request: AgentRequest, callbacks: AgentRunCallbacks) => Promise<AgentResponse>;
  stepIdleTimeoutMs?: number;
  totalTimeoutMs?: number;
  maxAttempts?: number;
  /** Automatic retries after the first failure; defaults to 5. */
  maxAutoRetries?: number;
  /** Injected for tests; production uses the bounded jittered backoff. */
  retryDelayMs?: (retry: number) => number;
  now?: () => number;
}

export type SkillCreationGenerationResult =
  | { ok: true; name: string; description: string; skillMarkdown: string; openaiYaml: string; attempts: number }
  | { ok: false; reason: SkillCreationFailureReason; error: string; attempts: number };

/** Maps the shared runtime's activity onto the Skill task's own phase vocabulary. */
export function mapActivityToSkillPhase(activity: { phase?: string } | undefined): SkillCreationPhase {
  switch (activity?.phase) {
    case 'preparing':
    case 'saving_state':
    case 'finalizing':
    case 'saving_result':
      return 'validating';
    case 'expanding_references':
    case 'reading_file':
    case 'reading_file_range':
    case 'searching_workspace':
    case 'listing_files':
    case 'listing_directory':
    case 'reading_diagnostics':
    case 'reading_semantic_context':
    case 'reading_git_state':
    case 'planning_tool':
    case 'executing_tool':
      return 'reading_context';
    case 'requester_model':
    case 'requesting_model':
    case 'reconnecting':
    case 'reasoning':
    case 'generating':
      return 'generating';
    default:
      return 'generating';
  }
}

class SkillCreationCancelledError extends Error {
  public constructor(public readonly failure: SkillCreationFailureReason, message: string) {
    super(message);
    this.name = 'SkillCreationCancelledError';
  }
}

const RETRYABLE_DRAFT_ERROR = /(timeout|timed out|network|econnreset|econnrefused|socket|fetch failed|connection|stream[ _-]?idle|checkpoint|检查点|execution fragment|执行片段|approvalidentity|storage gate|busy|temporarily)/i;
const NON_RETRYABLE_DRAFT_ERROR = /(cancel|aborted by user|user stop|permission|denied|readonly|read-only|api key|credential|凭据|unauthori[sz]ed|forbidden|invalid_skill_name)/i;

/** Classifies a draft generation failure: recoverable transport/checkpoint/timeout
 * faults retry automatically; cancellation, permission and credential refusals do not. */
export function isRetryableSkillDraftError(error: unknown): boolean {
  const message = errorMessage(error);
  if (!message) return false;
  if (NON_RETRYABLE_DRAFT_ERROR.test(message)) return false;
  const reason = classifyRunFailure(error);
  if (reason === 'cancelled' || reason === 'model_source_unavailable') return false;
  if (reason === 'stream_idle_timeout') return true;
  return RETRYABLE_DRAFT_ERROR.test(message);
}

/** Exponential backoff with bounded jitter so retries never storm the source. */
export function skillDraftRetryDelay(retry: number): number {
  const base = Math.min(8_000, 500 * 2 ** Math.max(0, retry - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, Math.floor(base * 0.25)));
  return base + jitter;
}

/** One recorded automatic retry decision: the attempt index, the reason, whether
 * the fault was recoverable and the backoff that follows. */
export interface SkillDraftRetryRecord {
  /** 1-based automatic retry this decision is about. */
  attempt: number;
  maxAutoRetries: number;
  reason: string;
  retryable: boolean;
  willRetry: boolean;
  nextDelayMs: number;
}

export interface SkillDraftRetryOptions<T> {
  maxAutoRetries: number;
  signal: AbortSignal;
  isRetryable?: (error: unknown) => boolean;
  retryDelayMs?: (retry: number) => number;
  onRetry?: (record: SkillDraftRetryRecord) => void;
  /** `retry` is the automatic retry index: 0 for the first attempt. */
  run: (retry: number) => Promise<T>;
}

export type SkillDraftRetryOutcome<T> =
  | { ok: true; value: T; retries: number }
  | { ok: false; error: unknown; retries: number; retryable: boolean };

/** Runs one recoverable operation with at most `maxAutoRetries` automatic
 * retries. The decision never inspects an approval mode, and a cancelled task
 * never retries. Every decision is reported through `onRetry`. */
export async function withSkillDraftRetry<T>(options: SkillDraftRetryOptions<T>): Promise<SkillDraftRetryOutcome<T>> {
  const retryableError = options.isRetryable ?? isRetryableSkillDraftError;
  const delayFor = options.retryDelayMs ?? skillDraftRetryDelay;
  const maxAutoRetries = Math.max(0, options.maxAutoRetries);
  let retries = 0;
  for (;;) {
    if (options.signal.aborted) {
      return { ok: false, error: new Error('skill_creation_cancelled'), retries, retryable: false };
    }
    try {
      return { ok: true, value: await options.run(retries), retries };
    } catch (error) {
      const retryable = !options.signal.aborted && retryableError(error);
      const willRetry = retryable && retries < maxAutoRetries;
      options.onRetry?.({
        attempt: retries + 1,
        maxAutoRetries,
        reason: errorMessage(error),
        retryable,
        willRetry,
        nextDelayMs: willRetry ? delayFor(retries + 1) : 0
      });
      if (!willRetry) return { ok: false, error, retries, retryable };
      const nextDelayMs = delayFor(retries + 1);
      retries += 1;
      await delayMs(nextDelayMs, options.signal);
    }
  }
}

function delayMs(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    timer.unref?.();
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs the multi-round generation and returns the validated draft content.
 *
 * Every timer is owned by this call and cleared in `finally`; cancellation aborts
 * the run's signal and always resolves into a terminal result.
 */
export async function runSkillCreationGeneration(
  input: SkillCreationGenerationInput
): Promise<SkillCreationGenerationResult> {
  const now = input.now ?? (() => Date.now());
  const startedAt = now();
  const stepIdleTimeoutMs = input.stepIdleTimeoutMs ?? SKILL_CREATION_STEP_IDLE_TIMEOUT_MS;
  const totalTimeoutMs = input.totalTimeoutMs ?? SKILL_CREATION_TOTAL_TIMEOUT_MS;
  const maxAttempts = Math.max(1, input.maxAttempts ?? 2);
  const maxAutoRetries = Math.max(0, input.maxAutoRetries ?? SKILL_DRAFT_MAX_AUTO_RETRIES);
  const log = (entry: Omit<SkillCreationLogEntry, 'taskId' | 'elapsedMs'>): void => {
    input.onLog?.({ ...entry, taskId: input.taskId, elapsedMs: now() - startedAt });
  };

  const requestedName = normalizeSkillNameInput(input.name);
  if (!requestedName.ok) {
    return { ok: false, reason: 'validation_failed', error: `invalid_skill_name:${requestedName.code}`, attempts: 0 };
  }
  const name = requestedName.name;

  const history: ChatMessage[] = [];
  let lastOutput = '';
  let attempts = 0;
  let autoRetries = 0;

  // The dialog shows one rolling line of the newest upstream text. Emission is
  // throttled and capped so a fast reasoning stream cannot flood IPC, and the
  // tail is what a user reads, never the whole model output.
  let streamTail = '';
  let streamLastEmitAt = 0;
  let streamEmitTimer: ReturnType<typeof setTimeout> | undefined;
  const flushStreamTail = (): void => {
    streamLastEmitAt = now();
    input.emit({ type: 'streamDelta', phase: 'generating', preview: streamTail });
  };
  const pushDelta = (delta: string): void => {
    if (!delta) return;
    streamTail = `${streamTail}${delta}`.slice(-240);
    const elapsed = now() - streamLastEmitAt;
    if (elapsed >= 120) { flushStreamTail(); return; }
    if (streamEmitTimer) return;
    streamEmitTimer = setTimeout(() => {
      streamEmitTimer = undefined;
      flushStreamTail();
    }, Math.max(1, 120 - elapsed));
    streamEmitTimer.unref?.();
  };

  // One internal controller per attempt set: the caller's signal cancels the
  // whole task, an idle/total bound cancels the same run for a readable reason.
  let runController = new AbortController();
  const forwardAbort = (): void => runController.abort();
  const attachAbort = (): void => {
    if (input.signal.aborted) runController.abort();
    else input.signal.addEventListener('abort', forwardAbort, { once: true });
  };
  // A retry re-arms the idle bound: the aborted controller of the failed attempt
  // must not poison the next one.
  const resetRunController = (): void => {
    input.signal.removeEventListener('abort', forwardAbort);
    runController = new AbortController();
    attachAbort();
  };
  attachAbort();

  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let failure: SkillCreationCancelledError | undefined;
  const fail = (reason: SkillCreationFailureReason, message: string): void => {
    if (failure) return;
    failure = new SkillCreationCancelledError(reason, message);
    runController.abort();
  };
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      log({ type: 'stream_idle', phase: 'generating', reason: 'stream_idle_timeout' });
      fail('stream_idle_timeout', 'skill_creation_stream_idle_timeout');
    }, Math.max(1, stepIdleTimeoutMs));
    idleTimer.unref?.();
  };
  const totalTimer = setTimeout(() => {
    fail('task_timeout', 'skill_creation_task_timeout');
  }, Math.max(1, totalTimeoutMs));
  totalTimer.unref?.();

  try {
    armIdle();
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      attempts = attempt + autoRetries;
      if (runController.signal.aborted) break;
      const prompt = attempt === 1
        ? buildSkillDraftUserPrompt({
            name, description: input.description, language: input.language, scope: input.scope
          })
        : buildRepairPrompt(lastOutput, input.language);
      history.push({
        id: `skill-create-${input.taskId}-${attempt}`,
        role: 'user',
        content: prompt,
        createdAt: new Date(now()).toISOString()
      });
      input.emit({ type: 'phaseChanged', phase: attempt === 1 ? 'generating' : 'repairing', attempt });
      // One logical round: the prompt and its single user message stay stable
      // across automatic retries, so history is never duplicated or polluted.
      const outcome = await withSkillDraftRetry<AgentResponse>({
        maxAutoRetries: Math.max(0, maxAutoRetries - autoRetries),
        signal: input.signal,
        ...(input.retryDelayMs ? { retryDelayMs: input.retryDelayMs } : {}),
        isRetryable: (error) => failure?.failure === 'stream_idle_timeout'
          ? true
          : !failure && isRetryableSkillDraftError(error),
        onRetry: (record) => {
          log({ type: 'auto_retry', phase: attempt === 1 ? 'generating' : 'repairing',
            reason: `retryable=${record.retryable} willRetry=${record.willRetry} reason=${record.reason}`,
            attempt: record.attempt });
          if (!record.willRetry) return;
          if (failure?.failure === 'stream_idle_timeout') {
            failure = undefined;
            resetRunController();
          }
          autoRetries += 1;
          input.emit({ type: 'phaseChanged', phase: attempt === 1 ? 'generating' : 'repairing',
            attempt: autoRetries, retryAttempt: record.attempt, retryMax: maxAutoRetries,
            retryReason: record.reason });
        },
        run: () => {
          armIdle();
          return input.runAgent(buildRequest(input, prompt, history, runController.signal), {
            onStatus: (status) => {
              armIdle();
              const phase = mapActivityToSkillPhase(status);
              if (phase === 'reading_context' || phase === 'generating' || phase === 'validating') {
                input.emit({ type: 'phaseChanged', phase });
              }
            },
            // A heartbeat comment or an empty frame proves the socket is alive,
            // not that the model advanced. Only a real payload or content delta
            // re-arms the idle bound, so a silent model still fails on time.
            onActivity: (kind) => { if (kind === 'payload' || kind === 'content') armIdle(); },
            onDelta: (event) => {
              armIdle();
              pushDelta(event.delta);
            }
          });
        }
      });
      attempts = attempt + autoRetries;
      if (!outcome.ok) {
        if (runController.signal.aborted || failure) break;
        const text = errorMessage(outcome.error);
        log({ type: 'failure', phase: attempt === 1 ? 'generating' : 'repairing',
          reason: classifyRunFailure(outcome.error), attempt });
        return { ok: false, reason: classifyRunFailure(outcome.error), error: text, attempts };
      }
      const response = outcome.value;
      lastOutput = response.message ?? '';
      // The previous round becomes history so a repair round sees its own output.
      history.push({
        id: `skill-create-assistant-${input.taskId}-${attempt}`,
        role: 'assistant',
        content: lastOutput,
        createdAt: new Date(now()).toISOString()
      });
      const parsed = parseAttempt(lastOutput, name, input.language);
      if (parsed.ok) {
        input.emit({ type: 'draftUpdated', phase: 'validating', attempt });
        log({ type: 'draft_ready', phase: 'draft_ready', attempt });
        return { ok: true, ...parsed.value, attempts };
      }
      if (attempt < maxAttempts) {
        log({ type: 'phase_changed', phase: 'repairing', attempt });
        continue;
      }
      log({ type: 'failure', phase: 'validating', reason: 'validation_failed', attempt });
      return { ok: false, reason: 'validation_failed', error: parsed.error, attempts };
    }
    if (failure) {
      log({ type: 'failure', phase: 'generating', reason: failure.failure });
      return { ok: false, reason: failure.failure, error: failure.message, attempts };
    }
    log({ type: 'cancel', phase: 'cancelled', reason: 'cancelled' });
    return { ok: false, reason: 'cancelled', error: 'skill_creation_cancelled', attempts };
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (totalTimer) clearTimeout(totalTimer);
    if (streamEmitTimer) clearTimeout(streamEmitTimer);
    input.signal.removeEventListener('abort', forwardAbort);
  }
}

function buildRequest(
  input: SkillCreationGenerationInput,
  prompt: string,
  history: ChatMessage[],
  signal: AbortSignal
): AgentRequest {
  return {
    prompt,
    model: input.model,
    settings: input.settings,
    contextFiles: [],
    history: [...history],
    language: input.language,
    sessionId: input.sessionId,
    slimToolNames: [...SKILL_CREATION_TOOL_NAMES],
    executionLimits: {
      maxToolIterations: 8,
      maxToolCalls: 16,
      maxRunMs: input.totalTimeoutMs ?? SKILL_CREATION_TOTAL_TIMEOUT_MS,
      timeLimitSource: 'skill creation task'
    },
    approvalMode: 'ask',
    sourceConfig: input.sourceConfig,
    persona: { kind: 'subagent', systemPrompt: SKILL_DRAFT_SYSTEM_PROMPT },
    signal
  };
}

function buildRepairPrompt(previousOutput: string, language: KeepseekLanguage): string {
  const body = previousOutput.length > 8_000 ? previousOutput.slice(0, 8_000) : previousOutput;
  return language === 'en'
    ? [
        'Your previous reply did not match the required Skill draft structure.',
        'Return the complete draft again using exactly the delimited sections (---SKILL_MD---, ---OPENAI_YAML---, ---DESCRIPTION---, ---END---), with no extra commentary.',
        '',
        'Previous reply:',
        body
      ].join('\n')
    : [
        '上一次回复不符合 Skill 草案的格式要求。',
        '请使用约定的分隔符（---SKILL_MD---、---OPENAI_YAML---、---DESCRIPTION---、---END---）重新完整输出，不要添加任何额外说明。',
        '',
        '上一次回复：',
        body
      ].join('\n');
}

type ParsedAttempt =
  | { ok: true; value: { name: string; description: string; skillMarkdown: string; openaiYaml: string } }
  | { ok: false; error: string };

function parseAttempt(output: string, name: string, language: KeepseekLanguage): ParsedAttempt {
  const parsed = parseSkillDraftModelOutput(output, { name, language });
  if (parsed.warning || !parsed.skillMarkdown.trim() || !parsed.openaiYaml.trim()) {
    return { ok: false, error: `incomplete_format:${parsed.warning ?? 'empty'}` };
  }
  if (parsed.name !== name) return { ok: false, error: 'skill_draft_name_mismatch' };
  try {
    const normalized = normalizeSkillDraftContent({
      name, skillMarkdown: parsed.skillMarkdown, openaiYaml: parsed.openaiYaml, language
    });
    return {
      ok: true,
      value: {
        name,
        description: parsed.description,
        skillMarkdown: normalized.skillMarkdown,
        openaiYaml: normalized.openaiYaml
      }
    };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

export function classifyRunFailure(error: unknown): SkillCreationFailureReason {
  const message = errorMessage(error).toLowerCase();
  if (message.includes('cancel') || message.includes('abort')) return 'cancelled';
  if (message.includes('timeout') || message.includes('timed out')) return 'stream_idle_timeout';
  if (message.includes('api key') || message.includes('credential') || message.includes('凭据')) {
    return 'model_source_unavailable';
  }
  return 'unexpected';
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'skill_creation_failed';
}

/** The Skill prompt overrides the system prompt; the shared runtime treats a
 * persona as an isolated turn, so the active skill set must stay empty here. */
export function skillCreationSkillSet(): ActivatedSkill[] {
  return [];
}
