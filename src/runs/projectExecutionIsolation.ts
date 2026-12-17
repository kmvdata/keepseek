import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { isPathInside } from '../approvals/authorization/pathScope';

interface ProjectExecutionIdentity {
  root: string;
  cwd: string;
  /** Exact host spelling, including a venv or workspace symlink when applicable. */
  executable: string;
  fingerprint: string;
}

export type ProjectExecutionBoundary = ProjectExecutionIdentity & { kind: 'host' };

export interface PreparedProjectExecution {
  executable: string;
  args: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  extraFds?: readonly number[];
  cleanup?: () => Promise<void>;
}

export class ProjectExecutionUnavailableError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'ProjectExecutionUnavailableError';
  }
}

function identity(info: Stats): readonly number[] {
  return [info.dev, info.ino, info.mode, info.size, info.mtimeMs, info.ctimeMs];
}

function binding(...values: unknown[]): string {
  return createHash('sha256').update(JSON.stringify([2, ...values])).digest('hex');
}

function isUsablePath(value: string): boolean {
  return path.isAbsolute(value) && Array.from(value).every(character => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127);
}

/** Bind the concrete host execution identity: the project root, the exact
 * working directory and the launcher, all resolved to their real paths. */
export async function inspectProjectExecution(root: string, cwd: string, executable: string): Promise<ProjectExecutionBoundary> {
  if (!isUsablePath(root) || !isUsablePath(cwd)) throw new ProjectExecutionUnavailableError(
    'Project execution requires local absolute paths. / 工程执行需要本地绝对路径。');
  const [projectRoot, canonicalCwd] = await Promise.all([realpath(root), realpath(cwd)]);
  const [rootInfo, cwdInfo] = await Promise.all([stat(projectRoot), stat(canonicalCwd)]);
  if (!rootInfo.isDirectory() || !cwdInfo.isDirectory() || !isPathInside(projectRoot, canonicalCwd)) {
    throw new ProjectExecutionUnavailableError('Project execution requires a verified project directory. / 工程执行需要已核实的工程目录。');
  }
  if (!isUsablePath(executable)) throw new ProjectExecutionUnavailableError(
    'Host execution needs an exact executable. / 宿主执行需要确切的启动器。');
  const executableRealPath = await realpath(executable);
  const executableIdentity = identity(await stat(executableRealPath));
  const location = [projectRoot, rootInfo.dev, rootInfo.ino, canonicalCwd, cwdInfo.dev, cwdInfo.ino];
  return {
    root: projectRoot,
    cwd: canonicalCwd,
    executable,
    kind: 'host',
    fingerprint: binding('host', location, executable, executableRealPath, executableIdentity)
  };
}

/** Revalidate the reviewed environment before constructing the exact literal launch. */
export async function prepareProjectExecution(boundary: ProjectExecutionBoundary, executable: string, args: readonly string[],
  env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<PreparedProjectExecution> {
  signal?.throwIfAborted();
  const live = await inspectProjectExecution(boundary.root, boundary.cwd, executable);
  if (live.fingerprint !== boundary.fingerprint || live.executable !== boundary.executable) throw new ProjectExecutionUnavailableError(
    'The reviewed execution environment changed. / 已审批的执行环境发生变化。');
  signal?.throwIfAborted();
  return { executable, args, cwd: live.cwd, env };
}