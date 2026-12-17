import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

/**
 * 用户显式放进 input 的外部读取授权，R1–R3 的唯一判定权威。
 *
 * R1 来源封闭：只有 `files` 与 `roots` 两个集合能产生授权，集合只能由宿主在
 *    用户拖入、选择，或在 composer 文本里写出路径时填充。模型、配置项与审批
 *    模式都不得扩权。
 * R2 范围派生：`roots` 里的目录只派生其自身子树的只读；不向上、不横向、不跨
 *    符号链接。判定在 canonical 路径上完成，字面前缀不算授权。
 * R3 只读：本模块只回答“能否读”。它不得被写入、DraftRun cwd 或 DraftEdit 目标
 *    判定复用——`approvals/authorization/executionBoundary.ts` 对外部 cwd 继续
 *    使用精确 URI 匹配，`approvals/authorization/editTargets.ts` 继续只走
 *    protected targets。
 *
 * 本模块刻意不依赖 `approvals/authorization/pathScope`：`approvals` 已经依赖
 * `context/references`，反向 import 会形成包级循环。canonical 化在这里重新实现
 * 一次，保持 context 层自洽。
 */
export interface ExternalReadGrants {
  /** 精确授权的外部文件 URI（uri.toString()）。 */
  readonly files: ReadonlySet<string>;
  /** 用户拖入/选入 input 的外部目录根 URI（uri.toString()），只派生子树只读。 */
  readonly roots: ReadonlySet<string>;
}

export function createExternalReadGrants(
  files?: Iterable<string>,
  roots?: Iterable<string>
): ExternalReadGrants {
  return { files: collectUris(files), roots: collectUris(roots) };
}

function collectUris(values?: Iterable<string>): ReadonlySet<string> {
  const collected = new Set<string>();
  if (!values) {
    return collected;
  }
  for (const value of values) {
    if (typeof value === 'string' && value) {
      collected.add(value);
    }
  }
  return collected;
}

/**
 * 只回答“这个外部路径是否可读”。workspace 内的可读性由
 * `vscode.workspace.getWorkspaceFolder` 决定，调用方必须先做那次短路：把
 * workspace 判断混进来，会让本函数在写路径上被误用时变成放行。
 */
export async function isExternalReadAuthorized(
  grants: ExternalReadGrants,
  uri: vscode.Uri
): Promise<boolean> {
  // 只有扩展宿主上的本地文件能证明身份；provider URI 不参与派生。
  if (uri.scheme !== 'file') {
    return false;
  }
  if (grants.files.has(uri.toString())) {
    // An exact-file grant is never a directory grant. Re-check the actual
    // entry: a path that turned into a directory, a link, or vanished must not
    // silently become a listing/search root through the files set.
    try {
      const info = await lstat(uri.fsPath);
      if (info.isFile() && !info.isSymbolicLink()) {
        return true;
      }
    } catch {
      // Fall through to the canonical checks below; a vanished path grants nothing.
    }
  }

  // 目标必须能被真实解析：不存在或无法 canonical 化的路径不构成授权。
  const canonical = await canonicalPathOf(uri.fsPath);
  if (!canonical) {
    return false;
  }

  // Exact-file grants are compared on the canonical path too. This keeps a
  // Windows/macOS case variation of the same regular file usable while still
  // refusing a symlink alias: a granted path that is itself a link never
  // authorizes its target, and Linux remains case-sensitive by path identity.
  if (grants.files.size) {
    for (const value of grants.files) {
      const filePath = fsPathOf(value);
      if (!filePath) continue;
      let info;
      try {
        info = await lstat(filePath);
      } catch {
        continue;
      }
      if (!info.isFile() || info.isSymbolicLink()) continue;
      if (await canonicalPathOf(filePath) === canonical) {
        return true;
      }
    }
  }
  if (!grants.roots.size) {
    return false;
  }

  for (const root of grants.roots) {
    const rootPath = fsPathOf(root);
    if (!rootPath) {
      continue;
    }
    // 根的 canonical 解析同样必需：字面前缀会把符号链接当作子树成员。
    const canonicalRoot = await canonicalPathOf(rootPath);
    if (canonicalRoot && isPathInside(canonicalRoot, canonical)) {
      return true;
    }
  }
  return false;
}

/** 纯路径判定，调用方必须传入 canonical 值。根自身视为“在内部”。 */
export function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return !relative || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function fsPathOf(value: string): string | undefined {
  try {
    const uri = vscode.Uri.parse(value);
    return uri.scheme === 'file' ? uri.fsPath : undefined;
  } catch {
    return undefined;
  }
}

async function canonicalPathOf(value: string): Promise<string | undefined> {
  try {
    return await realpath(value);
  } catch {
    return undefined;
  }
}

/**
 * 外部读取别名：`ext-` 加根 URI 的 sha256 前 12 位十六进制。
 *
 * 别名会被持久化进会话并重放给之后的每一条请求，所以它必须是纯函数、不含
 * 主机路径、跨会话稳定。渲染侧（引用指针）与解析侧（读取工具）都从同一份
 * 根集合派生，因此两边得到同一个别名。
 */
export function getExternalReadAlias(uri: vscode.Uri | string): string {
  const value = typeof uri === 'string' ? uri : uri.toString();
  return `ext-${createHash('sha256').update(value).digest('hex').slice(0, 12)}`;
}

export interface ExternalReadAliasTarget {
  alias: string;
  /** 别名之后的相对路径分段；空数组表示别名本身。 */
  segments: string[];
}

/**
 * 解析 `ext-<12hex>` 或 `ext-<12hex>/相对/路径`。
 *
 * 只接受纯小写十六进制别名；`.`、`..` 与空字节一律拒绝，且解析结果之后仍要
 * 经过 `isExternalReadAuthorized`——别名本身从来不构成授权。
 */
export function parseExternalReadAlias(value: string): ExternalReadAliasTarget | undefined {
  const match = /^(ext-[0-9a-f]{12})(?:\/(.*))?$/u.exec(value.trim());
  if (!match) {
    return undefined;
  }
  const segments = (match[2] ?? '').split('/').filter((segment) => Boolean(segment));
  if (segments.some((segment) => segment === '.' || segment === '..' || segment.includes('\0'))) {
    return undefined;
  }
  return { alias: match[1], segments };
}

/**
 * 外部目标的别名路径标签：`ext-<alias>` 或 `ext-<alias>/相对/路径`。
 *
 * 这是展示与解析用的标签，不是授权判定；允许与拒绝始终由
 * `isExternalReadAuthorized` 回答。最深命中根胜出，使一个文件在多个
 * 授权根下都有稳定标签；精确授权的文件以自身为根。
 */
export function getExternalReadAliasPath(uri: vscode.Uri, roots?: Iterable<string>): string | undefined {
  if (uri.scheme !== 'file') {
    return undefined;
  }
  const root = findExternalReadRoot(uri, roots);
  if (root) {
    const relative = path.relative(root.fsPath, uri.fsPath).split(path.sep).join('/');
    const alias = getExternalReadAlias(root);
    return relative ? `${alias}/${relative}` : alias;
  }
  return getExternalReadAlias(uri);
}

function findExternalReadRoot(uri: vscode.Uri, roots?: Iterable<string>): vscode.Uri | undefined {
  let best: vscode.Uri | undefined;
  let bestLength = -1;
  for (const value of roots ?? []) {
    let root: vscode.Uri;
    try {
      root = vscode.Uri.parse(value);
    } catch {
      continue;
    }
    if (root.scheme !== 'file' || !isPathInside(root.fsPath, uri.fsPath)) {
      continue;
    }
    if (root.fsPath.length > bestLength) {
      best = root;
      bestLength = root.fsPath.length;
    }
  }
  return best;
}
