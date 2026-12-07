import * as path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { CommandSemantics } from './commandSemantics';
import { isPathInside } from './pathScope';
import { isExternalNetworkTarget } from './projectLaunchArguments';

const destructiveProgram = /^(?:rm|rmdir|del|erase|unlink|remove-item|rd)(?:\.exe)?$/iu;
const forbiddenProgram = /^(?:sudo|doas|pkexec|runas|su|mkfs(?:\.[\w-]+)?|mke2fs|fdisk|diskutil|format|diskpart|shutdown|reboot|printenv)(?:\.(?:exe|com))?$/iu;
const protectedReference = /(?:^|[/\\])(?:\.ssh|\.aws|\.gnupg|\.kube|\.codex|\.env(?:\.[\w-]+)?|\.npmrc|\.netrc|id_rsa|id_ed25519)(?:[/\\]|$)/iu;
const commandWords = /"[^"]*"|'[^']*'|[^\s;|&(),<>[\]{}"']+/gu;
/** Destinations that store nothing. A descriptor duplication (`2>&1`) matches
 * neither alternative, so it never becomes a write target. */
const nullRedirectTarget = /^(?:nul|\/dev\/null|\$null)$/iu;
const redirectTarget = /(?:\d+|&)?>>?(?!&)\s*("[^"]*"|'[^']*'|[^\s;|&()<>\[\]{}"']+)/gu;

/** Only the redirection's own destination carries a write effect. */
function redirectWriteTargets(code: string): Set<string> {
  const targets = new Set<string>();
  for (const match of code.matchAll(redirectTarget)) {
    const raw = match[1].replace(/^(['"])(.*)\1$/su, '$2');
    if (!raw || nullRedirectTarget.test(raw)) continue;
    targets.add(raw);
  }
  return targets;
}

function visibleWords(code: string): string[] {
  const words = code.match(commandWords) ?? [];
  return words.flatMap(word => {
    const value = word.replace(/^(['"])(.*)\1$/su, '$2');
    const nestedCommand = /^(?:[^\s]+[/\\])?(?:rm|rmdir|del|remove-item|sudo|doas|pkexec|runas|su|mkfs(?:\.[\w-]+)?|diskutil|format)\s/iu.test(value);
    return nestedCommand ? value.match(commandWords) ?? [] : [word];
  });
}

/** Two refusal layers, mirroring `protectedTargets.ts`. A write target at a
 * volume root or at/above the home directory is a scope denial one explicit
 * manual confirmation may relax; protected programs, credential targets and OS
 * authority stay L2 and relax for no mode, no confirmation and no author. */
export type CommandTargetDenialCode = 'protected_root_target' | 'protected_program_or_credential';

export const ROOT_TARGET_DENIAL_MESSAGE =
  'Protected root or home directory target. Nothing executed. / 禁止修改根目录、用户主目录或其上级目录，尚未执行。';
export const PROGRAM_TARGET_DENIAL_MESSAGE =
  'Protected command or credential target. Nothing executed. / 操作涉及受保护的命令或凭据目标，尚未执行。';

export class CommandTargetDenial extends Error {
  public readonly overridable: boolean;
  public constructor(public readonly code: CommandTargetDenialCode) {
    super(code === 'protected_root_target' ? ROOT_TARGET_DENIAL_MESSAGE : PROGRAM_TARGET_DENIAL_MESSAGE);
    this.name = 'CommandTargetDenial';
    this.overridable = code === 'protected_root_target';
  }
}

export function isOverridableCommandTargetDenial(error: unknown): error is CommandTargetDenial {
  return error instanceof CommandTargetDenial && error.overridable;
}

/** Process-local consent for exactly one overridable denial. It binds one exact
 * DraftRun identity, is never persisted and never reloaded, and only a manual
 * click of that run builds it. */
export interface CommandTargetOverride {
  draftRunId: string;
  specHash: string;
  code: CommandTargetDenialCode;
  reason: string;
  confirmedAt: string;
}

export function commandTargetOverrideAllows(override: CommandTargetOverride | undefined, error: unknown): boolean {
  if (!override || !isOverridableCommandTargetDenial(error)) return false;
  return override.code === error.code;
}

/** The guard applies only to writes, so a read-only target never reaches it. */
export function assertCommandTarget(target: string, writes: boolean): void {
  if (!writes) return;
  const normalized = path.resolve(target);
  const home = homedir();
  const parentOfHome = home && isPathInside(normalized, home);
  if (normalized === path.parse(normalized).root || parentOfHome) throw new CommandTargetDenial('protected_root_target');
}

/** Extract visible targets from explicit shell and interpreter arguments. This
 * provides concrete denial evidence. Dynamic subprocess effects remain unknown. */
export function inspectVisibleCommandTargets(semantics: CommandSemantics,
  collectNetworkTarget?: (value: string) => void, isolated = false): Array<{ value: string; write: boolean }> {
  const targets: Array<{ value: string; write: boolean }> = [];
  const fail = () => { throw new CommandTargetDenial('protected_program_or_credential'); };
  if (forbiddenProgram.test(semantics.program)) fail();
  for (const arg of semantics.arguments) {
    if (arg.role === 'option' && /^(?:powershell|pwsh)$/u.test(semantics.program)
      && /^-(?:e|ec|enc|encodedcommand)$/iu.test(arg.value)) fail();
    if (arg.role === 'text' && !semantics.effects.includes('arbitrary_code')) continue;
    if (arg.role === 'option' || arg.role === 'subcommand' || arg.role === 'revision') continue;
    if (arg.role !== 'inline_code') {
      if (protectedReference.test(arg.value)) fail();
      if (arg.role === 'text') {
        const raw = arg.value.replace(/^--[\w-]+=/u, '');
        if (/^file:/iu.test(raw)) {
          try { targets.push({ value: fileURLToPath(raw), write: false }); }
          catch { fail(); }
          continue;
        }
        const value = arg.value.replace(/^--[\w-]+=/u, '').replace(/^file:(?!\/\/)/iu, '');
        const isCache = /^(?:npm|pnpm|yarn|bun)$/u.test(semantics.program) && arg.value.startsWith('--cache=');
        if (isCache || /^(?:\/[^/]|[A-Za-z]:[/\\]|\\\\|\.\.?[/\\]|~[/\\])/u.test(value)) {
          targets.push({ value: value.startsWith('~') ? path.join(homedir(), value.slice(2)) : value, write: isCache });
        }
      }
      continue;
    }
    const code = arg.value;
    const destructive = /\b(?:rm|rmdir|rd|del|erase|unlink|rmtree|Remove-Item|rimraf|removeSync)\b/iu.test(code);
    // A block-wide write flag needs a known destructive program or a named
    // filesystem-writing API, whose operand order cannot be proven per token.
    // Redirection is classified on its own destination instead of promoting
    // every other path word in the same inline block to a write target.
    const blockWrite = destructive || /\b(?:writeFile(?:Sync)?|mkdir|rename|mv|cp|touch|tee)\b|\.write_text\(|\bopen\([^,]+,\s*['"][wax]/u.test(code);
    const redirects = redirectWriteTargets(code);
    for (const word of visibleWords(code)) {
      const value = word.replace(/^(['"])(.*)\1$/su, '$2').replace(/^--[\w-]+=/u, '');
      const program = path.win32.basename(path.posix.basename(value));
      if (forbiddenProgram.test(program) || protectedReference.test(value)
        || /^(?:\/etc\/(?:shadow|sudoers)|\/proc\/(?:self|\d+)\/environ)$/u.test(value)) fail();
      if (destructive && /^(?:~|~\/|\$(?:\{HOME\}|HOME|\{USERPROFILE\}|USERPROFILE)(?:[/\\].*)?|%USERPROFILE%(?:[/\\].*)?|\/(?:[*?]+)?|[A-Za-z]:[/\\](?:[*?]+)?)$/iu.test(value)) fail();
      if (/^of=(?:\/dev\/|\\\\\.\\)/iu.test(value) && /\bdd\b/u.test(code)) fail();
      if (isExternalNetworkTarget(value)) collectNetworkTarget?.(value);
      if (/^(?:\/|[A-Za-z]:[/\\]|\\\\|\.\.[/\\]|~[/\\])/u.test(value)) {
        targets.push({ value: value.startsWith('~') ? path.join(homedir(), value.slice(2)) : value,
          write: blockWrite || redirects.has(value) });
      }
    }
    if (!isolated && (/\bgit\b[^\n;&|]*(?:\b(?:push|fetch|pull|clone|worktree|reset|rebase|filter-branch|commit|config)\b|\s(?:-C|-c|--git-dir|--work-tree|--exec-path)\b)/u.test(code)
      || /\b(?:curl|wget|scp|sftp|ssh)\b[^\n;&|]*(?:https?:\/\/|@)/iu.test(code)
      || /\b(?:npm|pnpm|yarn|bun)\b[^\n;&|]*\bpublish\b|\b(?:socket\.create_connection|child_process\.execSync)\s*\(\s*['"](?:curl|wget|ssh)\b/u.test(code)
      || /\bsocket\.create_connection\s*\(\s*\(\s*['"](?!localhost['"]|127\.0\.0\.1['"]|::1['"])/u.test(code))) fail();
    for (const match of code.matchAll(/\b(?:writeFile(?:Sync)?|appendFile(?:Sync)?|unlink(?:Sync)?|rmtree|mkdir(?:Sync)?|rmSync|removeSync)\s*\(\s*(['"])([^'"]+)\1/gu)) {
      targets.push({ value: match[2], write: true });
    }
    if (/(?:^|[/\\])(?:bash|sh|zsh|fish|dash|ksh|cmd|powershell|pwsh)$/u.test(semantics.program)) {
      for (const segment of code.split(/[;|&\n]/u)) {
        const command = segment.match(/^\s*(?:command\s+)?(?:[\w/.-]*\/)?(?:rm|rmdir|mkdir|touch|tee)\s+(.+)$/u);
        for (const operand of command?.[1].match(/"[^"]*"|'[^']*'|\S+/gu) ?? []) {
          const value = operand.replace(/^(['"])(.*)\1$/su, '$2');
          if (!/^[-$~*?]|[<>]/u.test(value)) targets.push({ value, write: true });
        }
      }
    }
  }
  if (destructiveProgram.test(semantics.program)) {
    for (const arg of semantics.arguments) if (/^(?:~|~[/\\].*|\$(?:\{HOME\}|HOME)(?:[/\\].*)?)$/u.test(arg.value)) fail();
  }
  return targets;
}
