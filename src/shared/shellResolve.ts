import { createHash } from 'node:crypto';
import { access, constants, open, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { DraftRunLaunch, DraftRunShellId, DraftRunSpec } from './types';

/** The shell binary a DraftRun command string is handed to. */
export const DRAFT_RUN_SHELL_IDS: readonly DraftRunShellId[] = ['pwsh', 'powershell', 'cmd', 'bash', 'sh'];

const WINDOWS_SHELL_IDS: readonly DraftRunShellId[] = ['pwsh', 'powershell', 'cmd'];

/** Keep behavior and termination policy identical on both platform families. */
const POWERSHELL_UTF8_PRELUDE =
  '[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $OutputEncoding=[Text.UTF8Encoding]::new($false); '
  // With a redirected stderr, PowerShell serializes progress records as CLIXML.
  // Suppress them so the reviewed command's real diagnostics stay readable.
  + "$ProgressPreference='SilentlyContinue'; ";

export function isDraftRunShellId(value: unknown): value is DraftRunShellId {
  return typeof value === 'string' && (DRAFT_RUN_SHELL_IDS as readonly string[]).includes(value);
}

export function isWindowsShell(id: DraftRunShellId): boolean {
  return WINDOWS_SHELL_IDS.includes(id);
}

export interface ShellCandidate {
  id: DraftRunShellId;
  /** Absolute or PATH-relative candidate the resolver probes in order. */
  path: string;
}

export interface ResolvedShell {
  id: DraftRunShellId;
  /** Absolute, realpath'd binary that will actually be spawned. */
  path: string;
  /** sha256 of the binary; dispatch re-verifies it before spawning. */
  sha256: string;
}

export interface ShellProbe {
  probe(candidate: ShellCandidate): Promise<ResolvedShell | undefined>;
}

/** Ordered fallback chain: pwsh (7) → Windows PowerShell 5.1 → cmd on Windows,
 * bash → sh on Linux and macOS. The first candidate that probes as a real
 * executable wins, and the resolved identity is recorded on the spec. */
export function shellCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv = process.env): ShellCandidate[] {
  const candidates: ShellCandidate[] = [];
  if (platform === 'win32') {
    const systemRoot = env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows';
    const pathDirs = (env.PATH ?? '').split(';').filter(Boolean);
    const pwshPaths = [
      ...pathDirs.map(directory => path.win32.join(directory, 'pwsh.exe')),
      ...(env.ProgramFiles ? [path.win32.join(env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe')] : []),
      ...(env.LOCALAPPDATA ? [path.win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe')] : [])
    ];
    candidates.push(...pwshPaths.map(value => ({ id: 'pwsh' as const, path: value })));
    candidates.push({ id: 'powershell', path: path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') });
    candidates.push({ id: 'cmd', path: path.win32.join(systemRoot, 'System32', 'cmd.exe') });
  } else {
    const bashPaths = platform === 'darwin'
      ? ['/bin/bash', '/usr/local/bin/bash', '/opt/homebrew/bin/bash']
      : ['/bin/bash', '/usr/bin/bash'];
    candidates.push(...bashPaths.map(value => ({ id: 'bash' as const, path: value })));
    candidates.push({ id: 'sh', path: '/bin/sh' });
  }
  const seen = new Set<string>();
  return candidates.filter(candidate => {
    const key = platform === 'win32' ? candidate.path.toLowerCase() : candidate.path;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function hashFile(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

/** Default probe: realpath, regular file, executable bit on POSIX, sha256. */
const defaultShellProbe: ShellProbe = {
  async probe(candidate): Promise<ResolvedShell | undefined> {
    try {
      const resolved = await realpath(candidate.path);
      const info = await stat(resolved);
      if (!info.isFile()) return undefined;
      if (process.platform !== 'win32') await access(resolved, constants.X_OK);
      return { id: candidate.id, path: resolved, sha256: await hashFile(resolved) };
    } catch {
      return undefined;
    }
  }
};

/** Resolve the platform shell once, at proposal time. An explicit `preferred`
 * id never falls back to another dialect: a missing shell is a proposal error
 * so the reviewed card can name the shell that will really run. */
export async function resolveShell(platform: NodeJS.Platform = process.platform,
  options: { preferred?: DraftRunShellId; env?: NodeJS.ProcessEnv; probe?: ShellProbe } = {}): Promise<ResolvedShell> {
  const probe = options.probe ?? defaultShellProbe;
  const candidates = shellCandidates(platform, options.env);
  const ordered = options.preferred ? candidates.filter(candidate => candidate.id === options.preferred) : candidates;
  for (const candidate of ordered) {
    const resolved = await probe.probe(candidate);
    if (resolved) return resolved;
  }
  throw new Error(options.preferred
    ? `The requested shell "${options.preferred}" was not found on this platform. Nothing prepared. / 本平台找不到所请求的 shell "${options.preferred}"，尚未准备任何草稿。`
    : `No supported shell (pwsh/powershell/cmd or bash/sh) was found on this platform. Nothing prepared. / 本平台找不到受支持的 shell（pwsh/powershell/cmd 或 bash/sh），尚未准备任何草稿。`);
}

/** Re-verify the reviewed shell immediately before dispatch. A changed binary
 * is a refusal, never a silent substitution. */
export async function verifyShellLaunch(launch: Extract<DraftRunLaunch, { kind: 'shell' }>): Promise<void> {
  const changed = () => new Error(
    'The reviewed shell changed after approval. Nothing executed. / 已审批的 shell 在审批后发生变化，尚未执行。');
  let resolved: string;
  try {
    resolved = await realpath(launch.shellPath);
  } catch {
    throw changed();
  }
  const same = process.platform === 'win32'
    ? resolved.toLowerCase() === launch.shellPath.toLowerCase()
    : resolved === launch.shellPath;
  if (!same) throw changed();
  const info = await stat(resolved).catch(() => undefined);
  if (!info?.isFile()) throw changed();
  let sha256: string;
  try {
    sha256 = await hashFile(resolved);
  } catch {
    throw changed();
  }
  if (sha256 !== launch.shellSha256) throw changed();
}

export interface DraftRunLaunchPlan {
  executable: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** cmd.exe needs the exact `/d /s /c "<command>"` line without re-quoting. */
  windowsVerbatimArguments?: true;
}

/** Controlled environment plus the variables a shell itself needs to start and
 * to emit UTF-8. Only missing keys are filled in; reviewed overrides win. */
export function withLaunchEnvironment(id: DraftRunShellId, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...env };
  const fill = (name: string, value: string | undefined) => {
    if (next[name] === undefined && value !== undefined) next[name] = value;
  };
  if (isWindowsShell(id)) {
    const systemRoot = process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows';
    fill('SystemRoot', systemRoot);
    fill('WINDIR', systemRoot);
    fill('PATHEXT', process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD');
    fill('COMSPEC', process.env.ComSpec ?? process.env.COMSPEC ?? path.win32.join(systemRoot, 'System32', 'cmd.exe'));
    fill('TEMP', process.env.TEMP ?? path.win32.join(systemRoot, 'Temp'));
    fill('TMP', process.env.TMP ?? process.env.TEMP ?? path.win32.join(systemRoot, 'Temp'));
    fill('PATH', process.env.PATH ?? '');
  } else {
    fill('PATH', process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin');
    fill('HOME', process.env.HOME ?? process.env.USERPROFILE ?? '/');
    fill('TMPDIR', process.env.TMPDIR ?? '/tmp');
    fill('LANG', 'C.UTF-8');
    fill('LC_ALL', 'C.UTF-8');
  }
  return next;
}

/** One place where "command string" becomes a process launch. The card shows
 * the human-readable command; this function owns the encoding/dispatch form. */
export function buildLaunchPlan(launch: DraftRunLaunch, env: NodeJS.ProcessEnv): DraftRunLaunchPlan {
  if (launch.kind === 'argv') {
    return { executable: launch.executable, args: [...launch.args], env };
  }
  const environment = withLaunchEnvironment(launch.shell, env);
  switch (launch.shell) {
    case 'pwsh':
    case 'powershell': {
      // UTF-16LE Base64 bypasses CreateProcess quoting entirely and fixes the
      // OEM code page problem for Chinese output in one step.
      const script = POWERSHELL_UTF8_PRELUDE + launch.command;
      return { executable: launch.shellPath,
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
          Buffer.from(script, 'utf16le').toString('base64')],
        env: environment };
    }
    case 'cmd':
      return { executable: launch.shellPath, args: ['/d', '/s', '/c', `"chcp 65001>nul & ${launch.command}"`],
        env: environment, windowsVerbatimArguments: true };
    case 'bash':
      return { executable: launch.shellPath, args: ['--noprofile', '--norc', '-c', launch.command], env: environment };
    case 'sh':
      return { executable: launch.shellPath, args: ['-c', launch.command], env: environment };
  }
}

export function shellDisplayName(id: DraftRunShellId): string {
  switch (id) {
    case 'pwsh': return 'PowerShell 7 (pwsh)';
    case 'powershell': return 'Windows PowerShell 5.1';
    case 'cmd': return 'cmd.exe';
    case 'bash': return 'bash';
    case 'sh': return 'sh';
  }
}

/** Human-readable launch summary for audit logs and batch status. */
export function describeLaunch(launch: DraftRunLaunch | undefined): string {
  if (!launch) return '';
  return launch.kind === 'shell'
    ? `${launch.shell}: ${launch.command}`
    : [launch.executable, ...launch.args].join(' ');
}

/** The legacy argv pair, only when the spec really carries an argv launch. */
export function argvPartsOf(spec: DraftRunSpec): { executable: string; args: string[] } | undefined {
  if (spec.launch?.kind === 'argv') return { executable: spec.launch.executable, args: spec.launch.args };
  if (spec.launch?.kind === 'shell') return undefined;
  return spec.executable !== undefined ? { executable: spec.executable, args: spec.args ?? [] } : undefined;
}