import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { access, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import * as path from 'node:path';
import { isPathInside } from '../approvals/authorization/pathScope';
import { isProtectedOperationPath } from '../approvals/authorization/protectedTargets';
import { getConfiguredProjectExecution } from '../shared/config';
import { getNativeStoragePath } from '../shared/storageRoot';
import { ACL_BACKEND_NOT_READY_MESSAGE, HOST_EXECUTION_CONSENT_MESSAGE, resolveExecutionBackendPlan } from './executionBackend';

const linuxToolRoots = [
  '/bin', '/sbin', '/lib', '/lib32', '/lib64', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib32', '/usr/lib64',
  '/usr/libexec', '/usr/share', '/usr/include', '/usr/local/bin', '/usr/local/sbin', '/usr/local/lib',
  '/usr/local/lib64', '/usr/local/libexec', '/usr/local/share', '/usr/local/include', '/nix/store'
];
const macToolRoots = [
  '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/libexec', '/usr/share', '/System/Library',
  '/System/Cryptexes/App', '/System/Cryptexes/OS', '/System/Volumes/Preboot/Cryptexes/App/System',
  '/System/Volumes/Preboot/Cryptexes/OS/System', '/private/var/db/timezone',
  '/Library/Apple/System/Library', '/Library/Developer/CommandLineTools', '/Library/Frameworks/Python.framework',
  '/Applications/Xcode.app/Contents/Developer',
  '/usr/local/bin', '/usr/local/sbin', '/usr/local/lib', '/usr/local/include', '/usr/local/share', '/usr/local/Cellar',
  '/usr/local/opt', '/opt/homebrew/bin', '/opt/homebrew/sbin', '/opt/homebrew/lib', '/opt/homebrew/share',
  '/opt/homebrew/include', '/opt/homebrew/Cellar', '/opt/homebrew/opt'
];
const linuxSystemFiles = ['/etc/ld.so.cache', '/etc/localtime', '/etc/passwd', '/etc/group', '/etc/nsswitch.conf'];
const macSystemFiles = ['/dev/null', '/dev/random', '/dev/urandom', '/private/etc/hosts', '/private/etc/localtime',
  '/private/etc/passwd', '/private/etc/group', '/private/etc/shells', '/private/var/db/xcode_select_link'];
const safeEnvKeys = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TERM', 'COLORTERM', 'CI', 'NO_COLOR', 'NODE_ENV',
  'PYTHONDONTWRITEBYTECODE', 'VIRTUAL_ENV', 'CONDA_PREFIX', 'CONDA_DEFAULT_ENV'];
const wrapperProbeTimeoutMs = 5_000;

export type ProjectExecutionMode = 'isolated' | 'host';

interface ProjectExecutionIdentity {
  root: string;
  cwd: string;
  /** Exact host spelling, including a venv or workspace symlink when applicable. */
  executable: string;
  fingerprint: string;
}

export type ProjectExecutionBoundary = ProjectExecutionIdentity & (
  | { kind: 'host'; readonlyFallback?: boolean }
  | PosixExecutionBoundary
);

interface PosixExecutionBoundary {
  kind: 'seatbelt' | 'bubblewrap';
  wrapper: string;
  toolRoots: readonly string[];
  executableRealPath: string;
}

type PosixBoundary = ProjectExecutionIdentity & PosixExecutionBoundary;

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

/** A concrete backend failure. `host_consent_required` is the Windows auto
 * fallback's write path: the host must ask before running with host permissions. */
export class ProjectExecutionBackendUnavailableError extends ProjectExecutionUnavailableError {
  public constructor(message: string,
    public readonly reason: 'host_consent_required' | 'acl_not_ready') {
    super(message);
    this.name = 'ProjectExecutionBackendUnavailableError';
  }
}

export function getProjectExecutionMode(): ProjectExecutionMode {
  return getConfiguredProjectExecution();
}

export function isProjectExecutionEnvNameSupported(name: string): boolean {
  return safeEnvKeys.includes(name);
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

function isVolumeRoot(value: string): boolean {
  return path.parse(value).root === value
    || (process.platform === 'linux' && /^\/mnt\/[A-Za-z]$/u.test(value))
    || (process.platform === 'darwin' && (value.toLowerCase() === '/volumes' || path.dirname(value).toLowerCase() === '/volumes'));
}

function isProtectedProjectRoot(value: string, home: string, temporary: string): boolean {
  value = protectionPath(value);
  home = protectionPath(home);
  temporary = protectionPath(temporary);
  if (isVolumeRoot(value) || isPathInside(value, home) || [temporary, '/tmp', '/private/tmp'].includes(value)
    || isProtectedOperationPath(value, true)) return true;
  const related = (protectedPath: string) => isPathInside(value, protectedPath) || isPathInside(protectedPath, value);
  if (process.platform === 'darwin') {
    return ['/applications', '/private/etc', '/private/var/db', '/private/var/root', '/opt/homebrew',
      path.join(home, 'library', 'launchagents')].some(related);
  }
  if (process.platform === 'linux') {
    return ['/etc', '/boot', '/run', '/nix/store', path.join(home, '.config', 'autostart')].some(related);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    return Boolean(appData && isUsablePath(appData)
      && related(protectionPath(path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'))));
  }
  return false;
}

function protectionPath(value: string): string {
  // macOS realpath preserves caller casing on a case-insensitive volume.
  return process.platform === 'darwin' || process.platform === 'win32' ? value.normalize('NFC').toLowerCase() : value;
}

const ready = new Map<string, Promise<void>>();

async function checkWrapper(key: string, check: () => Promise<void>): Promise<void> {
  let pending = ready.get(key);
  if (!pending) {
    if (ready.size >= 8) ready.clear();
    pending = check();
    ready.set(key, pending);
  }
  try { await pending; }
  catch (error) {
    if (ready.get(key) === pending) ready.delete(key);
    throw error;
  }
}

async function findWrapper(candidates: readonly string[]): Promise<{ file: string; info: Stats } | undefined> {
  for (const candidate of candidates) {
    try {
      const file = await realpath(candidate);
      const info = await stat(file);
      await access(file, constants.X_OK);
      if (info.isFile() && (process.platform === 'win32' || info.uid === 0 && !(info.mode & 0o022))) return { file, info };
    } catch {
      // Missing or untrusted installations are unavailable, never PATH fallbacks.
    }
  }
  return undefined;
}

function toolRootsFor(executable: string, root: string, home = homedir()): string[] {
  const roots = process.platform === 'darwin' ? macToolRoots : linuxToolRoots;
  const relative = path.relative(home, executable).replace(/\\/gu, '/');
  const installed = /^(\.nvm\/versions\/node\/[^/]+|\.pyenv\/versions\/[^/]+|\.bun\/bin|(?:miniconda3|anaconda3|miniforge3|mambaforge)(?:\/envs\/[^/]+)?\/bin)\//u.exec(relative)?.[1];
  const installationRoot = installed?.endsWith('/bin') && installed !== '.bun/bin' ? path.dirname(installed) : installed;
  // A named conda environment is self-contained, but its distribution root is
  // still read for shared metadata, so both prefixes stay readable.
  const distributionRoot = installationRoot && /^(?:miniconda3|anaconda3|miniforge3|mambaforge)\/envs\/[^/]+$/u.test(installationRoot)
    ? path.join(home, installationRoot.replace(/\/envs\/[^/]+$/u, '')) : undefined;
  return [...roots, ...(installationRoot ? [path.join(home, installationRoot)] : []),
    ...(distributionRoot ? [distributionRoot] : [])]
    .filter(candidate => !isPathInside(root, candidate));
}

export async function inspectProjectExecution(root: string, cwd: string, executable: string,
  options: { allowReadOnlyHost?: boolean } = {}): Promise<ProjectExecutionBoundary> {
  if (!isUsablePath(root) || !isUsablePath(cwd)) throw new ProjectExecutionUnavailableError(
    'Project execution requires local absolute paths. / 工程执行需要本地绝对路径。');
  const [projectRoot, canonicalCwd] = await Promise.all([realpath(root), realpath(cwd)]);
  const [rootInfo, cwdInfo] = await Promise.all([stat(projectRoot), stat(canonicalCwd)]);
  const storagePath = getNativeStoragePath();
  const [storage, home, temporary] = await Promise.all([
    realpath(storagePath).catch(() => storagePath),
    realpath(homedir()).catch(() => homedir()),
    realpath(tmpdir()).catch(() => tmpdir())
  ]);
  const protectedRoot = protectionPath(projectRoot);
  const protectedStorage = protectionPath(storage);
  if (!rootInfo.isDirectory() || !cwdInfo.isDirectory() || !isPathInside(projectRoot, canonicalCwd)
    || isProtectedProjectRoot(projectRoot, home, temporary)
    || isPathInside(protectedRoot, protectedStorage) || isPathInside(protectedStorage, protectedRoot)) {
    throw new ProjectExecutionUnavailableError('Project execution requires a verified project directory. / 工程执行需要已核实的工程目录。');
  }
  const location = [projectRoot, rootInfo.dev, rootInfo.ino, canonicalCwd, cwdInfo.dev, cwdInfo.ino];
  const base = { root: projectRoot, cwd: canonicalCwd, executable };
  const plan = resolveExecutionBackendPlan();
  if (plan.kind === 'host') {
    if (!plan.explicitHost && options.allowReadOnlyHost !== true) {
      // Windows auto without the ACL backend: a write command never runs on the
      // host without the user's explicit choice.
      throw new ProjectExecutionBackendUnavailableError(
        HOST_EXECUTION_CONSENT_MESSAGE, 'host_consent_required');
    }
    const executableRealPath = isUsablePath(executable) ? await realpath(executable) : '';
    if (!executableRealPath) throw new ProjectExecutionUnavailableError('Host execution needs an exact executable. / 宿主执行需要确切的启动器。');
    const executableIdentity = identity(await stat(executableRealPath));
    return plan.explicitHost
      ? { ...base, kind: 'host', fingerprint: binding('host', location, executable, executableRealPath, executableIdentity) }
      : { ...base, kind: 'host', readonlyFallback: true,
        fingerprint: binding('host-readonly', location, executable, executableRealPath, executableIdentity) };
  }
  if (plan.kind === 'acl') {
    // The phase-2 Windows ACL backend is design-only. It never falls back to
    // another backend because the user explicitly selected it.
    throw new ProjectExecutionBackendUnavailableError(ACL_BACKEND_NOT_READY_MESSAGE, 'acl_not_ready');
  }
  if (!isUsablePath(executable)) throw new ProjectExecutionUnavailableError(
    'Isolated execution needs an exact executable. / 隔离执行需要确切的启动器。');
  const executableRealPath = await realpath(executable);
  const executableInfo = await stat(executableRealPath);
  if (!executableInfo.isFile()) throw new ProjectExecutionUnavailableError('Invalid execution entry. / 执行入口无效。');
  const toolRoots = toolRootsFor(executableRealPath, projectRoot, home);
  const kind = plan.kind;
  const wrapper = await findWrapper(kind === 'seatbelt' ? ['/usr/bin/sandbox-exec']
    : ['/usr/bin/bwrap', '/bin/bwrap']);
  if (!wrapper) throw new ProjectExecutionUnavailableError(
    'The platform isolation backend is unavailable. / 当前平台的工程隔离后端不可用。');
  if (kind === 'bubblewrap') {
    if (!['x64', 'arm64'].includes(process.arch)) throw new ProjectExecutionUnavailableError(
      'Linux socket isolation is unavailable on this architecture. / 此 Linux 架构不支持套接字隔离。');
    await assertNoNestedMounts([projectRoot, ...toolRoots]);
  }
  const wrapperKey = binding(kind, wrapper.file, identity(wrapper.info));
  await checkWrapper(wrapperKey, () => probePosixBoundary(kind, wrapper.file));
  return { ...base, kind, wrapper: wrapper.file, toolRoots, executableRealPath,
    fingerprint: binding(wrapperKey, location, executable, executableRealPath, identity(executableInfo), toolRoots) };
}

function isolatedEnvironment(env: NodeJS.ProcessEnv, temporary: string, toolRoots: readonly string[],
  launcherBin?: string): NodeJS.ProcessEnv {
  const locale = Object.fromEntries(safeEnvKeys.filter(key => env[key] !== undefined).map(key => [key, env[key]]));
  const searchPath = new Set([...(launcherBin ? [launcherBin] : []), ...toolRoots.filter(root => /\/(?:s?bin)$/u.test(root))]);
  return { ...locale, PATH: [...searchPath].join(':'), HOME: temporary, TMPDIR: temporary, TMP: temporary, TEMP: temporary,
    XDG_CACHE_HOME: temporary, XDG_CONFIG_HOME: temporary, XDG_DATA_HOME: temporary, GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1' };
}

function posixEnvironment(boundary: PosixBoundary, env: NodeJS.ProcessEnv, temporary: string): NodeJS.ProcessEnv {
  const launcherDir = path.dirname(boundary.executable);
  const venv = isPathInside(boundary.root, launcherDir) && /\/\.venv\/bin$/u.test(launcherDir);
  const installed = /\/bin$/u.test(launcherDir) && boundary.toolRoots.some(root => isPathInside(root, launcherDir));
  return isolatedEnvironment(env, temporary, boundary.toolRoots, venv || installed ? launcherDir : undefined);
}

function seatbeltArgs(boundary: PosixBoundary,
  temporary: string, args: readonly string[]): string[] {
  const writableRoots = [boundary.root, temporary];
  const readableRoots = [...writableRoots, ...boundary.toolRoots];
  const readableFiles = [...macSystemFiles, boundary.executableRealPath, boundary.executable];
  const ancestors = new Set<string>();
  for (const candidate of [...readableRoots, ...readableFiles]) {
    let parent = path.dirname(candidate);
    while (!ancestors.has(parent)) {
      ancestors.add(parent);
      parent = path.dirname(parent);
    }
  }
  const predicates = (scope: 'subpath' | 'literal', locations: Iterable<string>) => Array.from(locations,
    location => `(${scope} ${JSON.stringify(location)})`).join(' ');
  const readable = `${predicates('subpath', readableRoots)} ${predicates('literal', readableFiles)}`;
  const profile = [
    '(version 1)', '(deny default)', '(allow process-fork)', '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))', '(allow sysctl-read)', '(allow ipc-posix-sem)',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo"))',
    `(allow file-read-metadata ${predicates('literal', ancestors)})`,
    `(allow file-read* file-map-executable process-exec ${readable})`,
    '(deny process-exec (literal "/usr/bin/open") (literal "/usr/bin/osascript") (literal "/bin/launchctl"))',
    `(allow file-write* ${predicates('subpath', writableRoots)})`,
    '(allow file-write-data (require-all (literal "/dev/null") (vnode-type CHARACTER-DEVICE)))',
    '(deny file-write-setugid file-write-mount file-write-unmount)'
  ].join('\n');
  return ['-p', profile, boundary.executable, ...args];
}

function bubblewrapArgs(boundary: PosixBoundary,
  args: readonly string[]): string[] {
  const readonlyMounts = [...boundary.toolRoots, ...linuxSystemFiles, boundary.executableRealPath, boundary.executable]
    .filter(value => !isPathInside(boundary.root, value));
  return ['--unshare-all', '--unshare-user', '--disable-userns', '--die-with-parent', '--new-session', '--cap-drop', 'ALL', '--seccomp', '3',
    '--proc', '/proc', '--dev', '/dev',
    '--tmpfs', '/tmp', ...[...new Set(readonlyMounts)].flatMap(p => ['--ro-bind-try', p, p]),
    '--bind', boundary.root, boundary.root, '--chdir', boundary.cwd, '--', boundary.executable, ...args];
}

async function assertNoNestedMounts(roots: readonly string[]): Promise<void> {
  const table = await readFile('/proc/self/mountinfo', 'utf8');
  for (const line of table.split('\n')) {
    const mountedAt = line.split(' ')[4]?.replace(/\\([0-7]{3})/gu, (_, value: string) => String.fromCharCode(parseInt(value, 8)));
    if (mountedAt && roots.some(root => root !== mountedAt && isPathInside(root, mountedAt))) {
      throw new ProjectExecutionUnavailableError('A project or toolchain has nested host mounts. / 工程或工具链包含宿主嵌套挂载。');
    }
  }
}

function linuxSocketFilter(): Buffer {
  // A mount namespace hides host paths but a socket under a shared project
  // bind can still reach a host service. Deny creation of sockets and io_uring
  // while keeping socketpair available for subprocess IPC.
  const x64 = process.arch === 'x64';
  const architecture = x64 ? 0xc000003e : 0xc00000b7;
  const socket = x64 ? 41 : 198;
  const load = 0x20, equal = 0x15, atLeast = 0x35, result = 0x06;
  const kill = 0x80000000, allow = 0x7fff0000, operationNotPermitted = 0x00050001;
  const instructions = [
    [load, 0, 0, 4], [equal, 1, 0, architecture], [result, 0, 0, kill],
    [load, 0, 0, 0], [atLeast, 2, 0, 0x40000000], [equal, 1, 0, socket], [equal, 0, 1, 425],
    [result, 0, 0, operationNotPermitted], [result, 0, 0, allow]
  ];
  const bytes = Buffer.alloc(instructions.length * 8);
  instructions.forEach(([op, yes, no, value], index) => {
    const offset = index * 8;
    bytes.writeUInt16LE(op, offset);
    bytes.writeUInt8(yes, offset + 2);
    bytes.writeUInt8(no, offset + 3);
    bytes.writeUInt32LE(value, offset + 4);
  });
  return bytes;
}

async function prepareBubblewrap(boundary: PosixBoundary,
  args: readonly string[], env: NodeJS.ProcessEnv): Promise<PreparedProjectExecution> {
  const temporary = await mkdtemp(path.join(tmpdir(), 'keepseek-seccomp-'));
  const file = path.join(temporary, 'filter');
  try {
    await writeFile(file, linuxSocketFilter(), { mode: 0o600, flag: 'wx' });
    const handle = await open(file, 'r');
    return { executable: boundary.wrapper, args: bubblewrapArgs(boundary, args), cwd: boundary.cwd,
      env: posixEnvironment(boundary, env, '/tmp'), extraFds: [handle.fd],
      cleanup: async () => {
        try { await handle.close(); }
        finally { await rm(temporary, { recursive: true, force: true }); }
      } };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

async function prepareSeatbelt(boundary: PosixBoundary, args: readonly string[],
  env: NodeJS.ProcessEnv): Promise<PreparedProjectExecution> {
  const temporary = await realpath(await mkdtemp(path.join(tmpdir(), 'keepseek-execution-')));
  return { executable: boundary.wrapper, args: seatbeltArgs(boundary, temporary, args), cwd: boundary.cwd,
    env: posixEnvironment(boundary, env, temporary), cleanup: () => rm(temporary, { recursive: true, force: true }) };
}

async function probePosixBoundary(kind: PosixExecutionBoundary['kind'], wrapper: string): Promise<void> {
  const project = await realpath(await mkdtemp(path.join(tmpdir(), 'keepseek-isolation-probe-')));
  let launch: PreparedProjectExecution | undefined;
  try {
    const executable = '/usr/bin/true';
    const executableRealPath = await realpath(executable);
    const boundary = { kind, wrapper, executable, executableRealPath, root: project, cwd: project,
      toolRoots: toolRootsFor(executableRealPath, project), fingerprint: '' };
    launch = kind === 'seatbelt' ? await prepareSeatbelt(boundary, [], {}) : await prepareBubblewrap(boundary, [], {});
    await runPosixProbe(launch);
  } catch {
    throw new ProjectExecutionUnavailableError(kind === 'seatbelt'
      ? 'macOS Seatbelt could not create an isolated process. / macOS Seatbelt 无法创建隔离进程。'
      : 'Bubblewrap could not create an isolated process. / Bubblewrap 无法创建隔离进程。');
  } finally {
    try { await launch?.cleanup?.(); }
    finally { await rm(project, { recursive: true, force: true }); }
  }
}

async function runPosixProbe(launch: PreparedProjectExecution): Promise<void> {
  return await new Promise((resolve, reject) => {
    const child = spawn(launch.executable, launch.args, {
      cwd: launch.cwd, env: launch.env, shell: false, timeout: wrapperProbeTimeoutMs, killSignal: 'SIGKILL',
      stdio: ['ignore', 'ignore', 'ignore', ...(launch.extraFds ?? [])]
    });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('The isolation probe failed.')));
  });
}

/** Revalidate the reviewed environment before constructing the exact literal launch. */
export async function prepareProjectExecution(boundary: ProjectExecutionBoundary, executable: string, args: readonly string[],
  env: NodeJS.ProcessEnv, signal?: AbortSignal): Promise<PreparedProjectExecution> {
  signal?.throwIfAborted();
  // The backend plan is resolved again here. A changed setting changes the live
  // kind/fingerprint, so a reviewed boundary can never silently dispatch through
  // a different backend. The read-only host fallback is the only host boundary
  // that is allowed while projectExecution still says `isolated`.
  const allowReadOnlyHost = boundary.kind === 'host' && boundary.readonlyFallback === true;
  const live = await inspectProjectExecution(boundary.root, boundary.cwd, executable, { allowReadOnlyHost });
  if (live.fingerprint !== boundary.fingerprint || live.executable !== boundary.executable) throw new ProjectExecutionUnavailableError(
    'The reviewed execution environment changed. / 已审批的执行环境发生变化。');
  signal?.throwIfAborted();
  if (live.kind === 'host') return { executable, args, cwd: live.cwd, env };
  return live.kind === 'bubblewrap' ? await prepareBubblewrap(live, args, env) : await prepareSeatbelt(live, args, env);
}
