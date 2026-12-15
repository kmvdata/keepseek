import { redactSensitiveReviewText } from '../../approvals/sensitiveText';
import { acquireWriteLease } from '../../sessions/queue/writeLeaseRegistry';
import { spawn } from 'node:child_process';
import { terminateProcessTree } from '../../runs/draftRunExecutor';
import { prepareProjectExecution, ProjectExecutionBackendUnavailableError, ProjectExecutionUnavailableError } from '../../runs/projectExecutionIsolation';
import { resolveExecutionBackendPlan } from '../../runs/executionBackend';
import { inspectValidationSnapshot, ValidationUnavailableError, type ValidationSnapshot } from './validationSnapshot';
import * as vscode from 'vscode';
import {
  getConfiguredValidationTimeoutMs
} from '../../shared/config';
import type { KeepseekLanguage } from '../../shared/i18n';
import type {
  ApprovalMode,
  AuthorizedToolScope,
  SafeNpmScript,
  ToolAuthorizationDecision,
  ValidationToolResult,
  WorkspaceDiagnosticItem,
  WorkspaceDiagnosticSummary
} from '../../shared/types';
import { RUN_VALIDATION_TOOL_NAME } from '../protocol';
import { hasValidationBlockingRisk } from './validationRisk';
import { isValidationAuthorizationValid } from './toolAuthorization';

const MAX_DIAGNOSTIC_ITEMS = 200;
const SAFE_NPM_SCRIPT_ORDER: SafeNpmScript[] = ['compile', 'lint', 'test'];
const SAFE_NPM_SCRIPTS = new Set<SafeNpmScript>(SAFE_NPM_SCRIPT_ORDER);

export interface ValidationToolAdapter {
  readWorkspaceDiagnostics(language: KeepseekLanguage): Promise<string>;
  runSafeNpmScript(input: {
    script: SafeNpmScript;
    workspaceFolder?: string;
    language: KeepseekLanguage;
    signal?: AbortSignal;
    runDeadlineAt?: number;
    authorization: ToolAuthorizationDecision;
    expectedSnapshot?: string;
    approvalMode?: ApprovalMode;
    /** Owning session; the fixed script writes build output, so it needs the lease. */
    sessionId?: string;
  }): Promise<string>;
}

export class ValidationToolService implements ValidationToolAdapter {
  public async readWorkspaceDiagnostics(_language: KeepseekLanguage): Promise<string> {
    return JSON.stringify(createWorkspaceDiagnosticSummary());
  }

  public async runSafeNpmScript(input: {
    script: SafeNpmScript;
    workspaceFolder?: string;
    language: KeepseekLanguage;
    signal?: AbortSignal;
    runDeadlineAt?: number;
    authorization: ToolAuthorizationDecision;
    expectedSnapshot?: string;
    approvalMode?: ApprovalMode;
    sessionId?: string;
  }): Promise<string> {
    const startedAt = Date.now();
    const createResult = (result: Partial<ValidationToolResult>): ValidationToolResult => ({
      ok: false,
      kind: 'npm_script',
      script: input.script,
      authorized: false,
      durationMs: Date.now() - startedAt,
      timedOut: false,
      authorization: input.authorization,
      ...result
    });

    if (input.approvalMode === 'readonly') {
      return JSON.stringify(createResult({ errorType: 'authorization_denied', error: localizeValidation(input.language, 'notAuthorized') }));
    }
    if (!SAFE_NPM_SCRIPTS.has(input.script)) {
      return JSON.stringify(createResult({
        errorType: 'unsupported_script',
        error: localizeValidation(input.language, 'unsupportedScript', input.script)
      }));
    }
    if (!vscode.workspace.isTrusted) {
      return JSON.stringify(createResult({
        errorType: 'untrusted_workspace',
        error: localizeValidation(input.language, 'untrusted')
      }));
    }
    if (input.signal?.aborted) {
      return JSON.stringify(createResult({
        errorType: 'validation_stopped',
        error: localizeValidation(input.language, 'stopped')
      }));
    }

    const workspaceFolder = findWorkspaceFolder(input.workspaceFolder);
    if (!workspaceFolder) {
      return JSON.stringify(createResult({
        errorType: 'workspace_missing',
        error: localizeValidation(input.language, 'workspaceMissing')
      }));
    }

    const expectedScope = input.script === 'test' ? 'validation_test' : 'validation_compile_lint';
    const approvalMode = input.approvalMode;
    const authorizationError = inspectValidationAuthorization(input.authorization, input.script, expectedScope);
    if (authorizationError) {
      return JSON.stringify(createResult({
        workspaceFolder: workspaceFolder.name,
        authorization: input.authorization,
        errorType: 'authorization_denied',
        failureCode: authorizationError,
        error: localizeValidation(input.language, 'notAuthorized')
      }));
    }

    const configuredTimeoutMs = getConfiguredValidationTimeoutMs();
    const deadlineTimeoutMs = typeof input.runDeadlineAt === 'number'
      ? Math.max(0, input.runDeadlineAt - Date.now())
      : configuredTimeoutMs;
    const timeoutMs = Math.min(configuredTimeoutMs, deadlineTimeoutMs);
    if (timeoutMs <= 0) {
      return JSON.stringify(createResult({
        workspaceFolder: workspaceFolder.name,
        authorized: true,
        timedOut: true,
        errorType: 'validation_timeout',
        error: localizeValidation(input.language, 'timedOut')
      }));
    }

    const taskName = `KeepSeek: npm run ${input.script}`;
    try {
      const snapshot = await inspectValidationSnapshot(workspaceFolder, input.script, approvalMode);
      if (!vscode.workspace.isTrusted || input.signal?.aborted || !vscode.workspace.workspaceFolders?.includes(workspaceFolder)
        || !snapshot.evidenceComplete
        || (input.expectedSnapshot && input.expectedSnapshot !== snapshot.fingerprint)) {
        throw new Error(localizeValidation(input.language, 'snapshotChanged'));
      }
      const remainingMs = input.runDeadlineAt === undefined ? timeoutMs : Math.min(timeoutMs, input.runDeadlineAt - Date.now());
      if (remainingMs <= 0) throw new Error(localizeValidation(input.language, 'timedOut'));
      // A fixed npm script writes node_modules/dist, so it is a workspace side
      // effect: it must not run while another session is applying source edits.
      const lease = input.sessionId
        ? await acquireWriteLease({ sessionId: input.sessionId, purpose: 'validation', batchId: `validation:${input.script}` })
        : { acquired: true as const, grant: { release: async () => undefined } };
      if (!lease.acquired) {
        return JSON.stringify(createResult({
          workspaceFolder: workspaceFolder.name,
          authorized: true,
          errorType: 'validation_write_locked',
          error: localizeValidation(input.language, 'writeLocked')
        }));
      }
      let outcome: Awaited<ReturnType<typeof executeValidation>>;
      try {
        outcome = await executeValidation(snapshot, remainingMs, input.signal, async () => {
          if (!vscode.workspace.workspaceFolders?.includes(workspaceFolder)) return false;
          const current = await inspectValidationSnapshot(workspaceFolder, input.script, approvalMode);
          return current.fingerprint === snapshot.fingerprint;
        }, input.language);
      } finally {
        await lease.grant.release().catch(() => undefined);
      }
      const diagnostics = createWorkspaceDiagnosticSummary();
      const ok = !outcome.timedOut && !outcome.aborted && outcome.exitCode === 0;
      return JSON.stringify(createResult({
        ok,
        workspaceFolder: workspaceFolder.name,
        taskName,
        authorized: true,
        exitCode: outcome.exitCode,
        durationMs: Date.now() - startedAt,
        timedOut: outcome.timedOut,
        diagnostics,
        output: outcome.output || undefined,
        errorType: ok
          ? undefined
          : outcome.aborted
            ? 'validation_stopped'
            : outcome.timedOut
              ? 'validation_timeout'
              : 'validation_failed',
        error: ok
          ? undefined
          : outcome.aborted
            ? localizeValidation(input.language, 'stopped')
            : outcome.timedOut
              ? localizeValidation(input.language, 'timedOut')
              : localizeValidation(input.language, 'failed', input.script, outcome.exitCode)
      }));
    } catch (error) {
      if (error instanceof ValidationUnavailableError && !input.expectedSnapshot) {
        return JSON.stringify(createResult({
          workspaceFolder: workspaceFolder.name,
          errorType: 'validation_unavailable',
          error: unavailableValidationMessage(input.language, input.script, error)
        }));
      }
      return JSON.stringify(createResult({
        workspaceFolder: workspaceFolder.name,
        authorized: true,
        durationMs: Date.now() - startedAt,
        errorType: 'validation_execution_failed',
        error: error instanceof ValidationUnavailableError
          ? localizeValidation(input.language, 'snapshotChanged')
          : error instanceof Error ? error.message : String(error)
      }));
    }
  }
}

export async function getAvailableSafeValidationScripts(approvalMode?: ApprovalMode): Promise<SafeNpmScript[]> {
  if (approvalMode === 'readonly' || !vscode.workspace.isTrusted) {
    return [];
  }
  const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (!workspaceFolder) {
    return [];
  }
  const scripts = await readNpmScripts(workspaceFolder);
  const isolated = approvalMode === 'ask' && resolveExecutionBackendPlan().kind !== 'host';
  const definitions = SAFE_NPM_SCRIPT_ORDER.map((script) => ({ script, definition: scripts?.[script] }));
  return definitions
    .filter((entry): entry is { script: SafeNpmScript; definition: string } =>
      typeof entry.definition === 'string' && (isolated || !hasValidationBlockingRisk(entry.definition))
    )
    .map(({ script }) => script);
}

async function readNpmScripts(workspaceFolder: vscode.WorkspaceFolder): Promise<Partial<Record<SafeNpmScript, string>> | undefined> {
  try {
    const packageJsonUri = vscode.Uri.joinPath(workspaceFolder.uri, 'package.json');
    const bytes = await vscode.workspace.fs.readFile(packageJsonUri);
    if (bytes.byteLength > 1_000_000) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const value = (parsed as Record<string, unknown>).scripts;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const result: Partial<Record<SafeNpmScript, string>> = {};
    for (const script of SAFE_NPM_SCRIPT_ORDER) {
      const definition = (value as Record<string, unknown>)[script];
      if (typeof definition === 'string' && definition.trim()) result[script] = definition.trim();
    }
    return result;
  } catch {
    return undefined;
  }
}

export type ValidationPreflightResult =
  | { status: 'ready'; script: SafeNpmScript; workspaceRootId: string; snapshot: ValidationSnapshot }
  | { status: 'unavailable'; script: SafeNpmScript; error: string }
  | { status: 'blocked'; error: string; failureCode?: 'insufficient_launch_evidence' };

/** Hard checks that must pass before a validation request reaches a model reviewer. */
export async function preflightSafeValidation(input: {
  script: SafeNpmScript;
  workspaceFolder?: string;
  language: KeepseekLanguage;
  approvalMode?: ApprovalMode;
}): Promise<ValidationPreflightResult> {
  if (input.approvalMode === 'readonly') return { status: 'blocked', error: localizeValidation(input.language, 'notAuthorized') };
  if (!SAFE_NPM_SCRIPTS.has(input.script)) {
    return { status: 'blocked', error: localizeValidation(input.language, 'unsupportedScript', input.script) };
  }
  if (!vscode.workspace.isTrusted) {
    return { status: 'blocked', error: localizeValidation(input.language, 'untrusted') };
  }
  const workspaceFolder = findWorkspaceFolder(input.workspaceFolder);
  if (!workspaceFolder) {
    return { status: 'blocked', error: localizeValidation(input.language, 'workspaceMissing') };
  }
  try {
    const snapshot = await inspectValidationSnapshot(workspaceFolder, input.script, input.approvalMode);
    if (!snapshot.evidenceComplete) return { status: 'blocked', failureCode: 'insufficient_launch_evidence',
      error: input.language === 'en' ? 'The fixed validation launch is missing required evidence. Nothing executed.'
        : '固定验证的启动证据不足，尚未执行。' };
    const index = (vscode.workspace.workspaceFolders ?? []).findIndex(folder => folder.uri.toString() === workspaceFolder.uri.toString());
    return { status: 'ready', script: input.script, workspaceRootId: `root-${index + 1}:${workspaceFolder.name}`, snapshot };
  } catch (error) {
    if (error instanceof ValidationUnavailableError) {
      return { status: 'unavailable', script: input.script, error: unavailableValidationMessage(input.language, input.script, error) };
    }
    const hostConsentHint = error instanceof ProjectExecutionBackendUnavailableError
      && error.reason === 'host_consent_required'
      ? (input.language === 'en'
        ? ' Fixed validation writes to the workspace, so it needs an explicit host choice: run "KeepSeek: Use Host Execution for Project Commands (This Machine)" and retry.'
        : ' 固定验证会写入工作区，需要显式选择宿主权限：请运行 “KeepSeek: Use Host Execution for Project Commands (This Machine)” 后重试。')
      : '';
    return { status: 'blocked', failureCode: error instanceof ProjectExecutionUnavailableError ? 'insufficient_launch_evidence' : undefined,
      error: (error instanceof Error ? error.message : String(error)) + hostConsentHint };
  }
}

function unavailableValidationMessage(language: KeepseekLanguage, script: SafeNpmScript, error: ValidationUnavailableError): string {
  return localizeValidation(language, error.reason === 'manifest_missing' ? 'manifestMissing' : 'scriptMissing', script);
}

/**
 * Exported for the runner's contract tests: the exact gate `runSafeNpmScript`
 * applies before it starts a process. Returns a reason code, or undefined when
 * the decision may execute.
 */
export function validateToolDecisionBeforeExecution(
  authorization: ToolAuthorizationDecision,
  script: SafeNpmScript
): string | undefined {
  return inspectValidationAuthorization(
    authorization,
    script,
    script === 'test' ? 'validation_test' : 'validation_compile_lint'
  );
}

/**
 * The execution-side half of the validation gate. The runner already validated
 * the host-issued decision and consumed its decision id exactly once before
 * persisting a durable intent; this re-check runs immediately before the process
 * starts so a decision cannot be widened between those two points.
 *
 * It deliberately does NOT require the id to be still available: consumption
 * happened one step earlier and is what authorizes this execution. Requiring
 * availability here would reject every legitimate run.
 */
function inspectValidationAuthorization(
  authorization: ToolAuthorizationDecision,
  script: SafeNpmScript,
  expectedScope: AuthorizedToolScope
): string | undefined {
  if (!authorization.allowed) return 'authorization_not_allowed';
  if (authorization.toolName !== RUN_VALIDATION_TOOL_NAME) return 'authorization_tool_mismatch';
  if (authorization.riskLevel !== 'medium') return 'authorization_risk_mismatch';
  if (authorization.scope !== expectedScope) return 'authorization_scope_mismatch';
  if (authorization.source !== 'host_signed' && authorization.source !== 'user_confirmed') {
    return 'authorization_source_untrusted';
  }
  if (!authorization.decisionId) return 'authorization_decision_missing';
  if (!authorization.executionSnapshot) return 'authorization_snapshot_missing';
  if (!isValidationAuthorizationValid(authorization, {
    script,
    scope: expectedScope,
    fingerprint: authorization.executionSnapshot,
    consume: false
  })) return 'authorization_decision_invalid';
  // The snapshot must still be the one the executor is about to verify.
  return undefined;
}

function createWorkspaceDiagnosticSummary(): WorkspaceDiagnosticSummary {
  const items: WorkspaceDiagnosticItem[] = [];
  const counts = {
    errors: 0,
    warnings: 0,
    information: 0,
    hints: 0
  };
  let total = 0;

  for (const [uri, diagnostics] of vscode.languages?.getDiagnostics() ?? []) {
    if (!vscode.workspace.getWorkspaceFolder(uri)) {
      continue;
    }
    for (const diagnostic of diagnostics) {
      total += 1;
      const severity = getDiagnosticSeverity(diagnostic.severity);
      counts[severity === 'error'
        ? 'errors'
        : severity === 'warning'
          ? 'warnings'
          : severity === 'information'
            ? 'information'
            : 'hints'] += 1;
      if (items.length >= MAX_DIAGNOSTIC_ITEMS) {
        continue;
      }
      items.push({
        uri: uri.toString(),
        path: vscode.workspace.asRelativePath(uri, false),
        severity,
        message: compactText(diagnostic.message, 800),
        source: diagnostic.source,
        code: getDiagnosticCode(diagnostic.code),
        startLine: diagnostic.range.start.line + 1,
        startColumn: diagnostic.range.start.character + 1,
        endLine: diagnostic.range.end.line + 1,
        endColumn: diagnostic.range.end.character + 1
      });
    }
  }

  return {
    ok: true,
    total,
    ...counts,
    truncated: total > items.length,
    items
  };
}

function getDiagnosticSeverity(severity: vscode.DiagnosticSeverity): WorkspaceDiagnosticItem['severity'] {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return 'error';
    case vscode.DiagnosticSeverity.Warning:
      return 'warning';
    case vscode.DiagnosticSeverity.Information:
      return 'information';
    default:
      return 'hint';
  }
}

function getDiagnosticCode(code: vscode.Diagnostic['code']): string | undefined {
  if (typeof code === 'string' || typeof code === 'number') {
    return String(code);
  }
  return code && (typeof code.value === 'string' || typeof code.value === 'number')
    ? String(code.value)
    : undefined;
}

function findWorkspaceFolder(requested: string | undefined): vscode.WorkspaceFolder | undefined {
  const folders = vscode.workspace.workspaceFolders ?? [];
  const target = requested?.trim();
  if (!target) {
    return folders[0];
  }
  return folders.find((folder) =>
    folder.name === target
    || folder.uri.fsPath === target
    || folder.uri.toString() === target
  );
}

async function executeValidation(snapshot: ValidationSnapshot, timeoutMs: number, signal: AbortSignal | undefined,
  verifySnapshot: () => Promise<boolean>, language: KeepseekLanguage):
Promise<{ exitCode?: number; timedOut: boolean; aborted: boolean; output?: string }> {
  if (signal?.aborted) return { timedOut: false, aborted: true };
  const deadline = Date.now() + timeoutMs;
  const prepared = snapshot.projectExecution
    ? await prepareProjectExecution(snapshot.projectExecution, snapshot.executable, snapshot.argv, snapshot.env, signal)
    : undefined;
  try {
    if (signal?.aborted) return { timedOut: false, aborted: true };
    if ((prepared && !await verifySnapshot()) || !vscode.workspace.isTrusted) {
      throw new Error(localizeValidation(language, 'snapshotChanged'));
    }
    if (signal?.aborted) return { timedOut: false, aborted: true };
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return { timedOut: true, aborted: false };
    return await new Promise((resolve, reject) => {
      const child = spawn(prepared?.executable ?? snapshot.executable, prepared?.args ?? snapshot.argv, {
        cwd: prepared?.cwd ?? snapshot.cwd, env: prepared?.env ?? snapshot.env,
        shell: false, stdio: ['ignore', 'pipe', 'pipe', ...(prepared?.extraFds ?? [])], detached: process.platform !== 'win32'
      });
      let output = '';
      const capture = (text: string) => { output = (output + text).slice(-8_000); };
      child.stdout?.setEncoding('utf8').on('data', capture);
      child.stderr?.setEncoding('utf8').on('data', capture);
      const cleanUp = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      };
      const stop = () => {
        terminateProcessTree(child);
        cleanUp();
        resolve({ timedOut: false, aborted: true });
      };
      const timer = setTimeout(() => {
        terminateProcessTree(child);
        cleanUp();
        resolve({ timedOut: true, aborted: false });
      }, remainingMs);
      signal?.addEventListener('abort', stop, { once: true });
      child.once('error', error => { cleanUp(); reject(error); });
      child.once('close', code => {
        cleanUp();
        resolve({ exitCode: code ?? undefined, timedOut: false, aborted: false, output: redactSensitiveReviewText(output, 8_000) });
      });
    });
  } finally {
    await prepared?.cleanup?.();
  }
}

function localizeValidation(
  language: KeepseekLanguage,
  key: 'unsupportedScript' | 'untrusted' | 'stopped' | 'workspaceMissing' | 'manifestMissing' | 'scriptMissing' | 'snapshotChanged' | 'notAuthorized' | 'timedOut' | 'failed' | 'writeLocked',
  script?: string,
  exitCode?: number
): string {
  const en: Record<typeof key, string> = {
    unsupportedScript: `Validation script "${script ?? ''}" is not in KeepSeek's fixed allowlist.`,
    untrusted: 'Controlled validation is disabled because the workspace is not trusted.',
    stopped: 'The validation task was stopped.',
    workspaceMissing: 'Open a workspace folder before running validation.',
    manifestMissing: 'Fixed npm validation is unavailable because this workspace folder has no package.json. No script ran. Continue with the remaining work if this check is optional.',
    scriptMissing: `package.json does not define "${script ?? ''}". No script ran. Continue with the remaining work if this check is optional.`,
    snapshotChanged: 'Validation launch snapshot changed or authorization was revoked.',
    notAuthorized: 'The user did not authorize this validation task.',
    timedOut: 'The validation task reached its time limit and was stopped.',
    writeLocked: 'Another session is writing the workspace. Validation was not started; retry when the project write lock is released.',
    failed: `The "${script ?? ''}" validation task exited with code ${exitCode ?? 'unknown'}.`
  };
  const zh: Record<typeof key, string> = {
    unsupportedScript: `验证脚本“${script ?? ''}”不在 KeepSeek 的固定允许列表中。`,
    untrusted: '当前工作区未受信任，不能运行受控验证。',
    stopped: '验证任务已停止。',
    workspaceMissing: '请先打开工作区文件夹，再运行验证。',
    manifestMissing: '当前工作区文件夹没有 package.json，无法使用固定 npm 验证。未运行脚本。如果该验证不是任务必需项，请继续处理剩余工作。',
    scriptMissing: `package.json 未定义脚本“${script ?? ''}”。未运行脚本。如果该验证不是任务必需项，请继续处理剩余工作。`,
    snapshotChanged: '验证启动快照已变化或授权已撤销。',
    writeLocked: '另一个会话正在写入工作区，验证未启动；请等项目写锁释放后重试。',
    notAuthorized: '用户未授权本次验证任务。',
    timedOut: '验证任务达到时间上限，已停止。',
    failed: `验证任务“${script ?? ''}”退出，代码为 ${exitCode ?? '未知'}。`
  };
  return (language === 'en' ? en : zh)[key];
}

function compactText(value: string, maxLength: number): string {
  const compacted = String(value || '').replace(/\s+/gu, ' ').trim();
  return compacted.length <= maxLength ? compacted : `${compacted.slice(0, maxLength - 1)}…`;
}
