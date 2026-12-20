import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { getConfiguredDraftRunTimeoutMs } from '../shared/config';
import type {
  ApprovalMode,
  DraftRunEnvironmentEntry,
  DraftRunLaunch,
  DraftRunProposal,
  DraftRunShellId,
  DraftRunSpec,
  DraftRunPrerequisite
} from '../shared/types';
import { isDraftRunShellId, resolveShell } from '../shared/shellResolve';
import { analyzeCommandCapability, proposalBlockingDiagnostic } from '../approvals/authorization/commandCapability';
import { analyzeDraftRunEffects } from '../approvals/authorization/commandEffects';
import { findCanonicalWorkspaceFolder } from '../approvals/authorization/pathScope';
import { resolvePythonEnvironment } from '../approvals/authorization/pythonEnvironment';
import { pendingBoundaryDecision } from '../runs/executionBackend';

export interface DraftRunProposalInput {
  /** Command string handed to the platform shell exactly as reviewed. */
  command?: string;
  /** Optional shell override; never changes the dialect the model wrote in. */
  shell?: string;
  /** @deprecated Legacy argv input. The tool schema no longer accepts it. */
  executable?: string;
  /** @deprecated Legacy argv input. The tool schema no longer accepts it. */
  args?: string[];
  reason: string;
  workspaceFolder?: string;
  cwd?: string;
  timeoutMs?: number;
  env?: DraftRunEnvironmentEntry[];
  prerequisites?: DraftRunPrerequisite[];
  replacesDraftRun?: { draftRunId: string; specHash: string };
}

export async function createDraftRunProposal(input: DraftRunProposalInput, mode?: ApprovalMode): Promise<DraftRunProposal> {
  const reason = validateText(input.reason, 'reason', 4_000);
  const env = normalizeEnvironment(input.env);
  const requestedCwd = resolveDraftRunCwd(input.workspaceFolder, input.cwd);
  const stat = await vscode.workspace.fs.stat(requestedCwd);
  if (stat.type !== vscode.FileType.Directory) {
    throw new Error('DraftRun working directory must be an existing directory.');
  }
  if (requestedCwd.scheme !== 'file') {
    throw new Error('DraftRun requires a local filesystem working directory.');
  }
  const cwdUri = vscode.Uri.file(await realpath(requestedCwd.fsPath));
  const workspaceFolder = await findCanonicalWorkspaceFolder(cwdUri.fsPath);
  let launch: DraftRunLaunch;
  let pythonEnvironment: DraftRunSpec['pythonEnvironment'];
  if (input.command !== undefined || input.shell !== undefined) {
    // The shell is resolved and hashed here, so the reviewed card names the
    // exact binary dispatch re-verifies. Nothing is translated between dialects.
    launch = await resolveShellLaunch(input.command, input.shell);
  } else {
    const executable = validateText(input.executable ?? '', 'executable', 16_384);
    if (!Array.isArray(input.args)) {
      throw new Error('DraftRun requires either a command string or legacy args.');
    }
    if (input.args.length > 4_096) {
      throw new Error('DraftRun cannot contain more than 4096 arguments.');
    }
    const args = input.args.map((argument, index) => validateArgument(argument, index));
    if (args.reduce((total, argument) => total + Buffer.byteLength(argument), 0) > 1_048_576) {
      throw new Error('DraftRun arguments are too large.');
    }
    // A Python command is bound to the interpreter the user selected in VS Code
    // (or their explicit machine setting / the project .venv). The resolved path
    // replaces the raw executable so the reviewed spec is exactly what launches.
    const resolvedPython = await resolvePythonEnvironment(executable, cwdUri.fsPath, workspaceFolder?.realPath);
    const launchExecutable = resolvedPython?.interpreter ?? executable;
    launch = { kind: 'argv', executable: launchExecutable, args };
    pythonEnvironment = resolvedPython ? {
      interpreter: resolvedPython.interpreter,
      kind: resolvedPython.kind,
      source: resolvedPython.source,
      ...(path.resolve(resolvedPython.interpreter) !== path.resolve(executable) ? { requestedExecutable: executable } : {})
    } : undefined;
  }
  const configuredTimeoutMs = getConfiguredDraftRunTimeoutMs();
  const requestedTimeoutMs = Number.isFinite(input.timeoutMs)
    ? Math.max(1_000, Math.floor(input.timeoutMs as number))
    : configuredTimeoutMs;
  const spec: DraftRunSpec = {
    launch,
    ...(launch.kind === 'argv' ? { executable: launch.executable, args: launch.args } : {}),
    reason,
    workspaceFolder: workspaceFolder?.folder.name,
    cwdUri: cwdUri.toString(),
    cwdLabel: workspaceFolder
      ? `${workspaceFolder.folder.name}/${path.relative(workspaceFolder.realPath, cwdUri.fsPath).split(path.sep).join('/') || '.'}`
      : 'external working directory',
    externalCwd: !workspaceFolder,
    timeoutMs: Math.min(requestedTimeoutMs, configuredTimeoutMs),
    env,
    ...(pythonEnvironment ? { pythonEnvironment } : {}),
    ...normalizeDraftRunPlan(input)
  };
  spec.executionBoundary = pendingBoundaryDecision(spec);
  return {
    id: randomUUID(),
    spec,
    specHash: hashDraftRunSpec(spec),
    effectAssessment: analyzeDraftRunEffects(spec),
    capabilityDiagnostic: proposalBlockingDiagnostic(analyzeCommandCapability(spec, undefined, mode), mode)
  };
}

async function resolveShellLaunch(command: string | undefined, shell: string | undefined): Promise<DraftRunLaunch> {
  if (typeof command !== 'string') {
    throw new Error('DraftRun requires a command string.');
  }
  const normalized = validateString(command, 'command', 131_072);
  if (!normalized.trim()) {
    throw new Error('DraftRun command cannot be empty.');
  }
  if (shell !== undefined && !isDraftRunShellId(shell)) {
    throw new Error(`Unsupported DraftRun shell: ${shell}`);
  }
  const resolved = await resolveShell(process.platform, { preferred: shell as DraftRunShellId | undefined });
  return { kind: 'shell', shell: resolved.id, command: normalized,
    shellPath: resolved.path, shellSha256: resolved.sha256 };
}

export function hashDraftRunSpec(spec: DraftRunSpec): string {
  const tail = {
    cwdLabel: spec.cwdLabel,
    cwdUri: spec.cwdUri,
    env: spec.env,
    externalCwd: spec.externalCwd,
    reason: spec.reason,
    timeoutMs: spec.timeoutMs,
    workspaceFolder: spec.workspaceFolder ?? '',
    restricted: spec.restricted,
    ...(spec.pythonEnvironment ? { pythonEnvironment: spec.pythonEnvironment } : {}),
    ...(spec.prerequisites ? { prerequisites: spec.prerequisites } : {}),
    ...(spec.replacesDraftRun ? { replacesDraftRun: spec.replacesDraftRun } : {})
  };
  if (spec.launch?.kind === 'argv' || spec.launch === undefined && spec.executable !== undefined) {
    const executable = spec.launch?.kind === 'argv' ? spec.launch.executable : spec.executable!;
    const args = spec.launch?.kind === 'argv' ? spec.launch.args : spec.args ?? [];
    // Key order matches the pre-`launch` hash so a stored legacy draft keeps
    // the approval identity it was created with.
    return createHash('sha256').update(JSON.stringify({
      args,
      cwdLabel: spec.cwdLabel,
      cwdUri: spec.cwdUri,
      env: spec.env,
      executable,
      externalCwd: spec.externalCwd,
      reason: spec.reason,
      timeoutMs: spec.timeoutMs,
      workspaceFolder: spec.workspaceFolder ?? '',
      restricted: spec.restricted,
      ...(spec.pythonEnvironment ? { pythonEnvironment: spec.pythonEnvironment } : {}),
      ...(spec.prerequisites ? { prerequisites: spec.prerequisites } : {}),
      ...(spec.replacesDraftRun ? { replacesDraftRun: spec.replacesDraftRun } : {})
    })).digest('hex');
  }
  const launch = spec.launch?.kind === 'shell' ? {
    kind: 'shell',
    shell: spec.launch.shell,
    command: spec.launch.command,
    shellPath: spec.launch.shellPath,
    shellSha256: spec.launch.shellSha256
  } : undefined;
  return createHash('sha256').update(JSON.stringify({ ...tail, launch })).digest('hex');
}

function resolveDraftRunCwd(
  requestedWorkspaceFolder: string | undefined,
  rawCwd: string | undefined
): vscode.Uri {
  const folders = vscode.workspace.workspaceFolders ?? [];
  if (!folders.length) {
    throw new Error('Open a workspace folder before creating a DraftRun.');
  }
  const requested = requestedWorkspaceFolder?.trim();
  const baseFolder = requested
    ? folders.find((folder) => folder.name === requested
      || folder.uri.fsPath === requested
      || folder.uri.toString() === requested)
    : folders[0];
  if (!baseFolder) {
    throw new Error(`Workspace folder "${requested}" was not found.`);
  }

  const cwd = rawCwd?.trim();
  let uri: vscode.Uri;
  if (!cwd) {
    uri = baseFolder.uri;
  } else if (/^file:/iu.test(cwd) || /^[a-z][a-z\d+.-]*:\/\//iu.test(cwd)) {
    uri = vscode.Uri.parse(cwd);
  } else if (path.isAbsolute(cwd)) {
    uri = vscode.Uri.file(cwd);
  } else {
    uri = vscode.Uri.file(path.resolve(baseFolder.uri.fsPath, cwd));
  }
  return uri;
}

function normalizeEnvironment(value: DraftRunEnvironmentEntry[] | undefined): DraftRunEnvironmentEntry[] {
  if ((value?.length ?? 0) > 128) {
    throw new Error('DraftRun cannot override more than 128 environment variables.');
  }
  const seen = new Set<string>();
  const normalized = (value ?? []).map((entry) => {
    const name = validateText(entry.name, 'environment name', 256);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
      throw new Error(`Invalid DraftRun environment variable name: ${name}`);
    }
    const key = process.platform === 'win32' ? name.toUpperCase() : name;
    if (seen.has(key)) {
      throw new Error(`Duplicate DraftRun environment variable: ${name}`);
    }
    seen.add(key);
    return { name, value: validateString(entry.value, 'environment value', 65_536) };
  });
  if (normalized.reduce((total, entry) => total + Buffer.byteLength(entry.name) + Buffer.byteLength(entry.value), 0) > 262_144) {
    throw new Error('DraftRun environment overrides are too large.');
  }
  return normalized;
}

function validateArgument(value: string, index: number): string {
  return validateString(value, `args[${index}]`, 131_072);
}

function validateText(value: string, label: string, maxLength: number): string {
  const normalized = validateString(value, label, maxLength).trim();
  if (!normalized) {
    throw new Error(`DraftRun ${label} cannot be empty.`);
  }
  return normalized;
}

function validateString(value: string, label: string, maxLength: number): string {
  if (typeof value !== 'string') {
    throw new Error(`DraftRun ${label} must be a string.`);
  }
  if (value.includes('\0')) {
    throw new Error(`DraftRun ${label} cannot contain NUL.`);
  }
  if (value.length > maxLength) {
    throw new Error(`DraftRun ${label} is too long.`);
  }
  return value;
}

/** Strict validation for the host-generated Python launch identity. Unknown or
 * malformed metadata rejects the stored spec instead of being dropped, because
 * the field is hash-bound together with the executable it replaced. */
export function normalizePythonEnvironment(value: unknown): DraftRunSpec['pythonEnvironment'] {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid Python environment metadata.');
  const record = value as Partial<NonNullable<DraftRunSpec['pythonEnvironment']>>;
  const interpreter = record.interpreter;
  if (typeof interpreter !== 'string' || !interpreter || interpreter.length > 16_384 || !path.isAbsolute(interpreter)) {
    throw new Error('Invalid Python environment interpreter.');
  }
  if (!['venv', 'conda', 'installed'].includes(record.kind ?? '')) throw new Error('Invalid Python environment kind.');
  if (!['user', 'vscode', 'project'].includes(record.source ?? '')) throw new Error('Invalid Python environment source.');
  const requested = record.requestedExecutable;
  if (requested !== undefined && (typeof requested !== 'string' || !requested || requested.length > 16_384)) {
    throw new Error('Invalid Python environment requested executable.');
  }
  return { interpreter,
    kind: record.kind as NonNullable<DraftRunSpec['pythonEnvironment']>['kind'],
    source: record.source as NonNullable<DraftRunSpec['pythonEnvironment']>['source'],
    ...(requested !== undefined ? { requestedExecutable: requested } : {}) };
}

/** Invalid plan metadata is rejected, never silently dropped from a hashed spec. */
export function normalizeDraftRunPlan(input: { prerequisites?: unknown; replacesDraftRun?: unknown }):
  Pick<DraftRunSpec, 'prerequisites' | 'replacesDraftRun'> {
  const result: Pick<DraftRunSpec, 'prerequisites' | 'replacesDraftRun'> = {};
  const identity = (value: unknown): value is { draftRunId: string; specHash: string } => {
    const v = value as { draftRunId?: unknown; specHash?: unknown } | undefined;
    return !!v && typeof v.draftRunId === 'string' && v.draftRunId.length > 0 && v.draftRunId.length <= 256
      && typeof v.specHash === 'string' && /^[a-f0-9]{64}$/u.test(v.specHash);
  };
  if (input.prerequisites !== undefined) {
    if (!Array.isArray(input.prerequisites) || input.prerequisites.length > 32) throw new Error('Invalid command prerequisites.');
    const seen = new Set<string>();
    result.prerequisites = input.prerequisites.map(value => {
      if (!identity(value) || !['completed', 'predicate_true'].includes((value as DraftRunPrerequisite).condition) || seen.has(value.draftRunId)) {
        throw new Error('Invalid or duplicate command prerequisite.');
      }
      seen.add(value.draftRunId);
      return { draftRunId: value.draftRunId, specHash: value.specHash, condition: (value as DraftRunPrerequisite).condition } as DraftRunPrerequisite;
    });
  }
  if (input.replacesDraftRun !== undefined) {
    if (!identity(input.replacesDraftRun)) throw new Error('Invalid command replacement identity.');
    result.replacesDraftRun = { draftRunId: input.replacesDraftRun.draftRunId, specHash: input.replacesDraftRun.specHash };
  }
  return result;
}

/** Validate a persisted launch. Malformed metadata throws, so the record is not
 * loaded at all; a spec with no executable content normalizes to `undefined`
 * and the store marks it failed instead of guessing a command. */
export function normalizeDraftRunLaunch(value: unknown): DraftRunLaunch | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid DraftRun launch.');
  const record = value as { kind?: unknown; shell?: unknown; command?: unknown; shellPath?: unknown;
    shellSha256?: unknown; executable?: unknown; args?: unknown };
  if (record.kind === 'shell') {
    if (!isDraftRunShellId(record.shell)) throw new Error('Invalid DraftRun shell.');
    if (typeof record.command !== 'string') throw new Error('Invalid DraftRun command.');
    const command = validateString(record.command, 'command', 131_072);
    if (!command.trim()) throw new Error('Invalid DraftRun command.');
    if (typeof record.shellPath !== 'string' || !path.isAbsolute(record.shellPath)
      || record.shellPath.includes('\0') || record.shellPath.length > 16_384) {
      throw new Error('Invalid DraftRun shell path.');
    }
    if (typeof record.shellSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(record.shellSha256)) {
      throw new Error('Invalid DraftRun shell identity.');
    }
    return { kind: 'shell', shell: record.shell, command, shellPath: record.shellPath, shellSha256: record.shellSha256 };
  }
  if (record.kind === 'argv') {
    if (typeof record.executable !== 'string') throw new Error('Invalid DraftRun executable.');
    const executable = validateText(record.executable, 'executable', 16_384);
    if (!Array.isArray(record.args) || record.args.length > 4_096
      || !record.args.every(argument => typeof argument === 'string')) {
      throw new Error('Invalid DraftRun arguments.');
    }
    const args = record.args.map((argument, index) => validateArgument(argument, index));
    if (args.reduce((total, argument) => total + Buffer.byteLength(argument), 0) > 1_048_576) {
      throw new Error('DraftRun arguments are too large.');
    }
    return { kind: 'argv', executable, args };
  }
  throw new Error('Invalid DraftRun launch kind.');
}

/** Load-time normalization: fold a legacy `{executable,args}` draft into the
 * launch union, keep both forms at one hash position, and never invent one. */
export function normalizeDraftRunSpecForLoad(spec: DraftRunSpec): DraftRunSpec {
  const launch = normalizeDraftRunLaunch(spec.launch);
  if (launch?.kind === 'argv') {
    return { ...spec, launch, executable: launch.executable, args: [...launch.args] };
  }
  if (launch) {
    return { ...spec, launch, executable: undefined, args: undefined };
  }
  if (typeof spec.executable === 'string' && spec.executable) {
    if (!Array.isArray(spec.args) || !spec.args.every(argument => typeof argument === 'string')) {
      throw new Error('Invalid legacy DraftRun arguments.');
    }
    const legacy: DraftRunLaunch = { kind: 'argv', executable: spec.executable, args: [...spec.args] };
    return { ...spec, launch: legacy, executable: legacy.executable, args: legacy.args };
  }
  if (spec.args !== undefined) throw new Error('Invalid legacy DraftRun spec.');
  return { ...spec, executable: undefined, args: undefined };
}
