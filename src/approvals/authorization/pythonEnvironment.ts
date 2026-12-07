import * as path from 'node:path';
import { lstat, realpath, stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import { getConfiguredPythonEnvironment, getConfiguredPythonInterpreter } from '../../shared/config';
import { inspectCondaInterpreter, installedInterpreter, isNativeExecutable } from './projectLaunchIdentity';
import { isPythonProgram } from './projectLaunchArguments';
import { isPathInside } from './pathScope';

/** The interpreter a `python` command is bound to, and why it was chosen. */
export interface PythonEnvironmentResolution {
  /** Kept as the unsymlinked launcher spelling so a venv keeps its prefix. */
  interpreter: string;
  kind: 'venv' | 'conda' | 'installed';
  source: 'user' | 'vscode' | 'project';
}

function isPythonLauncher(executable: string): boolean {
  const name = path.basename(executable).replace(/\.exe$/iu, '').toLowerCase();
  return isPythonProgram(name);
}

/** The Python extension's selected environment, read through its public API.
 * Activation is best effort: a missing or broken extension is not an error. */
async function readVscodeInterpreter(cwd: string): Promise<string | undefined> {
  try {
    const extension = vscode.extensions?.getExtension?.('ms-python.python') as {
      isActive?: boolean;
      activate?: () => Promise<unknown>;
      exports?: unknown;
    } | undefined;
    if (!extension) return undefined;
    const exports = extension.isActive ? extension.exports : await extension.activate?.();
    const environments = (exports as { environments?: {
      getActiveEnvironmentPath?: (resource?: vscode.Uri) => unknown;
    } } | undefined)?.environments;
    const active = environments?.getActiveEnvironmentPath?.(vscode.Uri.file(cwd));
    if (active && typeof active === 'object') {
      const record = active as { path?: unknown; environment?: { path?: unknown } };
      const selected = record.path ?? record.environment?.path;
      if (typeof selected === 'string' && selected.length > 0) return selected;
    }
    // An explicit user-level interpreter setting is the next best evidence.
    const configured = vscode.workspace.getConfiguration('python')
      .inspect?.('defaultInterpreterPath')?.globalValue;
    return typeof configured === 'string' && path.isAbsolute(configured) ? configured : undefined;
  } catch {
    // The Python extension is optional; its selection is only an input.
    return undefined;
  }
}

function venvLauncherDirectory(directory: string): boolean {
  const name = path.basename(directory).toLowerCase();
  return name === 'scripts' || name === 'bin';
}

async function findProjectVenv(workspaceRoot: string | undefined): Promise<string | undefined> {
  if (!workspaceRoot) return undefined;
  const interpreter = path.join(workspaceRoot, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const info = await stat(interpreter).catch(() => undefined);
  return info?.isFile() ? interpreter : undefined;
}

/** An explicit project `.venv` launcher is already the user's project choice;
 * resolving it again would override the command the user reviewed. */
function isProjectVenvLauncher(executable: string, workspaceRoot: string | undefined): boolean {
  if (!workspaceRoot || !path.isAbsolute(executable)) return false;
  const launcherDirectory = path.dirname(path.resolve(executable));
  if (!venvLauncherDirectory(launcherDirectory)) return false;
  const venv = path.dirname(launcherDirectory);
  return path.basename(venv).toLowerCase() === '.venv' && isPathInside(workspaceRoot, venv);
}

/** Only interpreters KeepSeek can verify as a project venv, a real conda
 * installation, or an installed runtime qualify for substitution. Anything
 * else keeps the raw executable so approval can report the real denial. */
async function classifyInterpreter(interpreter: string,
  workspaceRoot: string | undefined): Promise<PythonEnvironmentResolution['kind'] | undefined> {
  if (!path.isAbsolute(interpreter)) return undefined;
  const candidate = path.resolve(interpreter);
  const real = await realpath(candidate).catch(() => undefined);
  if (!real) return undefined;
  const info = await stat(real).catch(() => undefined);
  if (!info?.isFile() || !await isNativeExecutable(real, info).catch(() => false)) return undefined;
  const name = path.basename(candidate).replace(/\.exe$/iu, '').toLowerCase();
  if (!isPythonProgram(name)) return undefined;
  if (await inspectCondaInterpreter(candidate, process.env).catch(() => undefined)) return 'conda';
  const launcherDirectory = path.dirname(candidate);
  if (venvLauncherDirectory(launcherDirectory)) {
    const venv = path.dirname(launcherDirectory);
    // KeepSeek only verifies `.venv` inside the selected project; an external
    // environment cannot be bound to the reviewed launch today.
    if (workspaceRoot && path.basename(venv).toLowerCase() === '.venv' && isPathInside(workspaceRoot, venv)) {
      const config = await lstat(path.join(venv, 'pyvenv.cfg')).catch(() => undefined);
      if (config?.isFile()) return 'venv';
    }
  }
  const system = info.uid === 0 && (info.mode & 0o022) === 0;
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (home && installedInterpreter(name, real, home, system, info.uid === 0, false)) return 'installed';
  return undefined;
}

/** Resolve a Python command's interpreter from user-level choices only:
 * the explicit machine setting, then the VS Code selection, then the project
 * `.venv`. Workspace settings and repository files are never a trust source. */
export async function resolvePythonEnvironment(executable: string, cwd: string,
  workspaceRoot: string | undefined): Promise<PythonEnvironmentResolution | undefined> {
  if (!isPythonLauncher(executable)) return undefined;
  if (getConfiguredPythonEnvironment() === 'off') return undefined;
  if (isProjectVenvLauncher(executable, workspaceRoot)) return undefined;
  const candidates: { interpreter: string; source: PythonEnvironmentResolution['source'] }[] = [];
  const configured = getConfiguredPythonInterpreter();
  if (configured) candidates.push({ interpreter: configured, source: 'user' });
  const selected = await readVscodeInterpreter(cwd);
  if (selected) candidates.push({ interpreter: selected, source: 'vscode' });
  const project = await findProjectVenv(workspaceRoot);
  if (project) candidates.push({ interpreter: project, source: 'project' });
  for (const candidate of candidates) {
    const kind = await classifyInterpreter(candidate.interpreter, workspaceRoot);
    if (kind) return { interpreter: path.resolve(candidate.interpreter), kind, source: candidate.source };
  }
  return undefined;
}
