import type { ReadonlyCommands } from '../../runs/readonlyCommands';
import { analyzeCommandCapability, type CommandCapabilityDiagnostic } from './commandCapability';
import { realpath } from 'node:fs/promises';
import * as vscode from 'vscode';
import type { ApprovalMode, DraftRun, DraftRunSpec } from '../../shared/types';
import { hashDraftRunSpec } from '../../runs/draftRunProposal';
import { getFileReferenceAuthorizationKey } from '../../context/references/fileReference';
import { findCanonicalWorkspaceFolder } from './pathScope';
import { inspectGitCommandReplan, type GitCommandReplan } from './commandSemantics';
import type { CommandScope } from './commandScope';
import { HostExecutionConsentRequiredError } from '../../runs/executionBackend';

export class CommandCapabilityError extends Error {
  public constructor(public readonly diagnostic: CommandCapabilityDiagnostic) {
    super(diagnostic.reason);
    this.name = 'CommandCapabilityError';
  }
}

export class InvalidGitCommitError extends Error {
  public constructor(public readonly diagnosis: GitCommandReplan) {
    super(diagnosis.message);
    this.name = 'InvalidGitCommitError';
  }
}

/** One manual click binds one exact proposal. It can never authorize a different
 * command, and it is never persisted: the user's click is the whole authority. */
export interface DraftRunUserOverride {
  draftRunId: string;
  specHash: string;
}

/** Identity is not a permission: a click on a changed command authorizes nothing. */
export function bindsUserOverride(override: DraftRunUserOverride | undefined, draftRun: Pick<DraftRun, 'id' | 'specHash'>): boolean {
  return override !== undefined && override.draftRunId === draftRun.id && override.specHash === draftRun.specHash;
}

export function hasCommandAuthority(mode: ApprovalMode | undefined, run: DraftRun,
  click?: DraftRunUserOverride, investigation?: ReadonlyCommands): boolean {
  if (mode === 'readonly') return investigation?.allows(run) === true;
  return mode === 'approve-all' || bindsUserOverride(click, run);
}

export function assertValidGitCommitArguments(spec: DraftRunSpec): void {
  const diagnosis = inspectGitCommandReplan(spec);
  if (diagnosis && diagnosis.code !== 'git_status_pager_override') throw new InvalidGitCommitError(diagnosis);
}

export function getDraftRunLaunchRefusal(scope: CommandScope): string | undefined {
  const diagnostic = scope.diagnostics.find(item => ['script_entry_unverified', 'launch_scope_unverified',
    'foreign_path', 'path_resolution'].includes(item.code)
    || item.code === 'interpreter_identity' && (!scope.projectExecution || scope.projectExecution.kind === 'host'));
  // The extension host never re-reads PATH: a tool installed or added to PATH
  // after VS Code started resolves in an integrated terminal but not here, so
  // the refusal has to name the launcher and the remedy instead of staying opaque.
  const program = scope.semantics?.program;
  const unresolved = program ? `The launcher "${program}" cannot be resolved from the extension host PATH, so its exact `
    + `executable cannot be verified. The extension host keeps the PATH it started with: restart VS Code after `
    + `installing a tool or changing PATH. Nothing executed. / 启动程序 "${program}" 无法从扩展宿主的 PATH 解析，`
    + `无法核实实际可执行文件。扩展宿主沿用启动时的 PATH：安装工具或修改 PATH 后请完全重启 VS Code。尚未执行。`
    : 'The exact launch cannot be verified. / 无法核实实际启动配置。';
  return diagnostic?.message ?? scope.projectExecutionUnavailable ?? (!scope.boundLauncher ? unresolved : undefined);
}

export async function validateDraftRunBeforeApproval(
  draftRun: DraftRun,
  authorizedExternalReferenceUris: ReadonlySet<string>,
  scope?: CommandScope,
  mode?: ApprovalMode,
  userOverride?: DraftRunUserOverride,
  investigation?: ReadonlyCommands
): Promise<void> {
  // Full access: a click in ask mode, or the approve-all mode itself, is the
  // whole authority. Launch evidence, execution-profile availability and static
  // capability reports are advisory. Identity, trust and cancellation stay hard.
  const fullAccess = hasCommandAuthority(mode, draftRun, userOverride, investigation);
  if (mode === 'readonly' && !fullAccess) throw new Error('Read-only command authorization expired.');
  // Approve all is a straight-through mode: it neither verifies the launch
  // profile nor waits for an external-directory authorization.
  if (mode !== 'approve-all') checkDraftRunApprovalBoundary(draftRun, authorizedExternalReferenceUris);
  // Windows auto without an isolation backend: a write command never falls
  // through to host execution; the provider asks for one explicit consent.
  if (scope?.hostExecutionConsentRequired && !fullAccess) {
    throw new HostExecutionConsentRequiredError(scope.projectExecutionUnavailable);
  }
  if (!scope) {
    const cwdUri = vscode.Uri.parse(draftRun.spec.cwdUri);
    const stat = await vscode.workspace.fs.stat(cwdUri);
    if (stat.type !== vscode.FileType.Directory || cwdUri.scheme !== 'file') {
      throw new Error('DraftRun working directory is no longer an executable local directory.');
    }
    const canonicalCwd = await realpath(cwdUri.fsPath);
    if (!fullAccess && !await findCanonicalWorkspaceFolder(canonicalCwd)
      && !authorizedExternalReferenceUris.has(vscode.Uri.file(canonicalCwd).toString())
      && !authorizedExternalReferenceUris.has(cwdUri.toString())) {
      throw new Error(`Authorize the exact external working directory before running this DraftRun: ${cwdUri.toString()}`);
    }
  } else if (!fullAccess) {
    const launchFailure = getDraftRunLaunchRefusal(scope);
    if (launchFailure) throw new Error(launchFailure);
  }
  if (mode === 'ask' && !draftRun.spec.restricted && !scope?.semantics?.gitRemote && !scope?.projectExecution && !fullAccess) {
    throw new Error(scope?.projectExecutionUnavailable
      ?? 'The project execution boundary is missing. / 缺少工程执行边界。');
  }
  if (mode !== 'approve-all') checkDraftRunApprovalBoundary(draftRun, authorizedExternalReferenceUris);
  const diagnosis = fullAccess ? undefined
    : analyzeCommandCapability(draftRun.spec, scope?.semantics, mode).diagnostics.find(item => item.blocking);
  if (diagnosis) throw new CommandCapabilityError(diagnosis);
}

export function checkDraftRunApprovalIdentity(draftRun: DraftRun, expectedSpecHash?: string): void {
  if (!vscode.workspace.isTrusted) {
    throw new Error('DraftRun is disabled because the workspace is not trusted.');
  }
  if (hashDraftRunSpec(draftRun.spec) !== draftRun.specHash || (expectedSpecHash !== undefined && expectedSpecHash !== draftRun.specHash)) {
    throw new Error('DraftRun command changed after review and cannot be executed.');
  }
  const cwdUri = vscode.Uri.parse(draftRun.spec.cwdUri);
  if (cwdUri.scheme !== 'file') throw new Error('DraftRun requires a local working directory.');
}

export function checkDraftRunApprovalBoundary(draftRun: DraftRun, authorizedExternalReferenceUris: ReadonlySet<string>, expectedSpecHash?: string): void {
  checkDraftRunApprovalIdentity(draftRun, expectedSpecHash);
  const cwdUri = vscode.Uri.parse(draftRun.spec.cwdUri);
  // 刻意只用精确 URI 匹配，不派生 authorizedExternalReadRoots：目录读取授权绝不
  // 能推出“外部目录可作为 cwd”，否则 approve-all 就能在外部目录执行命令。
  if (draftRun.spec.externalCwd
    && !authorizedExternalReferenceUris.has(getFileReferenceAuthorizationKey(cwdUri))) {
    throw new Error(`Authorize the exact external working directory before running this DraftRun: ${draftRun.spec.cwdLabel}`);
  }
}

