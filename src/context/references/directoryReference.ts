import * as vscode from 'vscode';
import { getConfiguredWorkspaceToolFileLimit } from '../../shared/config';
import { resolveFileReferenceUri } from './fileReference';
import { createExternalReadGrants, getExternalReadAliasPath, isExternalReadAuthorized, type ExternalReadGrants } from './referenceAuthorization';
import { normalizeKeepseekLanguage, type KeepseekLanguage } from '../../shared/i18n';
import { isInsideMarkdownFence, isStandaloneReferenceLine } from './referenceSyntax';
import {
  getWorkspaceDirectoryName,
  getWorkspaceResourcePath,
  listWorkspaceDirectoryEntries,
  type WorkspaceDirectoryEntry
} from '../../workspace/workspaceDirectory';

export const DIRECTORY_REFERENCE_TARGET_PREFIX = 'keepseek-dir:';

const DIRECTORY_REFERENCE_PATTERN = /<([^<>\n]+)>/gu;
const DIRECTORY_REFERENCE_PREVIEW_LIMIT = 100;

interface PromptDirectoryReference {
  matchStart: number;
  matchEnd: number;
  replacementStart: number;
  target: string;
  uri: vscode.Uri;
}

export interface ExpandDirectoryReferencesOptions {
  authorizedExternalReferenceUris?: Iterable<string>;
  /**
   * 用户拖入/选入 input 的外部目录根（uri.toString()），只派生其子树只读。
   * 不放宽写入、DraftRun cwd 或 DraftEdit 目标。
   */
  authorizedExternalReadRoots?: Iterable<string>;
  language?: KeepseekLanguage;
}

export async function expandDirectoryReferencesInPrompt(
  prompt: string,
  options: ExpandDirectoryReferencesOptions = {}
): Promise<string> {
  const language = normalizeKeepseekLanguage(options.language);
  const references = findPromptDirectoryReferences(prompt, language);
  if (!references.length) {
    return prompt;
  }

  const grants = createExternalReadGrants(options.authorizedExternalReferenceUris, options.authorizedExternalReadRoots);
  let expandedPrompt = '';
  let cursor = 0;

  for (const reference of references) {
    if (reference.replacementStart < cursor) {
      continue;
    }

    const expandedReference = await expandPromptDirectoryReference(reference, grants, language);
    if (!expandedReference) {
      continue;
    }

    expandedPrompt += prompt.slice(cursor, reference.replacementStart);
    expandedPrompt += withPromptBlockBoundaries(prompt, reference.replacementStart, reference.matchEnd, expandedReference);
    cursor = reference.matchEnd;
  }

  return expandedPrompt + prompt.slice(cursor);
}

export function parseDirectoryReferenceTarget(target: string): vscode.Uri | undefined {
  const trimmedTarget = target.trim();
  if (!trimmedTarget.toLowerCase().startsWith(DIRECTORY_REFERENCE_TARGET_PREFIX)) {
    return undefined;
  }

  const referencePath = trimmedTarget.slice(DIRECTORY_REFERENCE_TARGET_PREFIX.length).trim();
  if (!referencePath) {
    return undefined;
  }

  return resolveFileReferenceUri(referencePath);
}

function findPromptDirectoryReferences(prompt: string, language: KeepseekLanguage): PromptDirectoryReference[] {
  const references: PromptDirectoryReference[] = [];

  for (const match of prompt.matchAll(DIRECTORY_REFERENCE_PATTERN)) {
    const target = match[1]?.trim();
    const matchStart = match.index;
    if (!target || matchStart === undefined) {
      continue;
    }
    if (isInsideMarkdownFence(prompt, matchStart)) {
      continue;
    }

    const uri = parseDirectoryReferenceTarget(target);
    if (!uri) {
      continue;
    }

    const matchEnd = matchStart + match[0].length;
    const replacementStart = getDirectoryReferenceReplacementStart(prompt, matchStart, uri, language);
    if (replacementStart > matchStart) {
      continue;
    }
    if (!isStandaloneReferenceLine(prompt, replacementStart, matchEnd)) {
      continue;
    }
    references.push({
      matchStart,
      matchEnd,
      replacementStart,
      target,
      uri
    });
  }

  return references;
}

function getDirectoryReferenceReplacementStart(
  prompt: string,
  matchStart: number,
  uri: vscode.Uri,
  language: KeepseekLanguage
): number {
  const directoryName = getWorkspaceDirectoryName(uri);
  const prefix = prompt.slice(0, matchStart);
  const labels = [
    `${directoryName}/ `,
    `${directoryName} (${getDirectoryReferenceLabel(language)}) `,
    `${directoryName} (目录) `,
    `${directoryName} (directory) `,
    `${directoryName} `
  ];

  for (const label of labels) {
    if (prefix.endsWith(label)) {
      return matchStart - label.length;
    }
  }

  return matchStart;
}

async function expandPromptDirectoryReference(
  reference: PromptDirectoryReference,
  grants: ExternalReadGrants,
  language: KeepseekLanguage
): Promise<string | undefined> {
  const insideWorkspace = Boolean(vscode.workspace.getWorkspaceFolder(reference.uri));
  if (!insideWorkspace && !(await isExternalReadAuthorized(grants, reference.uri))) {
    // 未授权的外部目录同样产出指针：模型必须看到“这条引用没有被接受”，
    // 但指针只说明需要用户重新引用，不承诺内容可读（R1）。
    return formatUnauthorizedDirectoryPointer(reference, grants, language);
  }

  try {
    const stat = await vscode.workspace.fs.stat(reference.uri);
    if (stat.type !== vscode.FileType.Directory) {
      return undefined;
    }

    const includeWorkspaceFolder = (vscode.workspace.workspaceFolders?.length ?? 0) > 1;
    const limit = Math.min(DIRECTORY_REFERENCE_PREVIEW_LIMIT, getConfiguredWorkspaceToolFileLimit());
    const listing = await listWorkspaceDirectoryEntries(reference.uri, {
      recursive: false,
      maxEntries: limit,
      includeWorkspaceFolder,
      skipSymbolicLinks: !vscode.workspace.getWorkspaceFolder(reference.uri)
    });
    // 外部目录一律用 ext- 别名标签：绝对路径会随会话持久化并重放给之后
    // 每一条请求，把宿主目录结构写进模型读到的文本。
    const externalAliasPath = vscode.workspace.getWorkspaceFolder(reference.uri)
      ? undefined
      : getExternalReadAliasPath(reference.uri, grants.roots);
    const pathLabel = externalAliasPath ?? getWorkspaceResourcePath(reference.uri, includeWorkspaceFolder);
    const entries = externalAliasPath
      ? listing.entries.map((entry) => ({
          ...entry,
          path: getExternalReadAliasPath(vscode.Uri.parse(entry.uri), grants.roots) ?? entry.path
        }))
      : listing.entries;
    const browseExample = externalAliasPath
      ? language === 'en'
        ? `Browse it with keepseek_list_workspace_directory({ path: "${externalAliasPath}", recursive: false })`
        : `浏览示例：keepseek_list_workspace_directory({ path: "${externalAliasPath}", recursive: false })`
      : undefined;
    const searchExample = language === 'en'
      ? `Search inside it with keepseek_search_workspace({ query: "keyword", path: "${pathLabel}" })`
      : `内部搜索示例：keepseek_search_workspace({ query: "keyword", path: "${pathLabel}" })`;

    return formatExpandedDirectoryReference({
      heading: reference.target,
      pathLabel,
      entries,
      truncated: listing.truncated,
      limit,
      language,
      browseExample,
      searchExample
    });
  } catch {
    return undefined;
  }
}

function formatExpandedDirectoryReference(input: {
  heading: string;
  pathLabel: string;
  entries: WorkspaceDirectoryEntry[];
  truncated: boolean;
  limit: number;
  language: KeepseekLanguage;
  /** 外部目录的别名浏览示例；工作区内目录为 undefined。 */
  browseExample?: string;
  /** Search example for this authorized directory label. */
  searchExample?: string;
}): string {
  const title = input.language === 'en'
    ? `Directory reference: <${input.heading}>`
    : `目录引用：<${input.heading}>`;
  const guidance = input.language === 'en'
    ? 'The user referenced this directory as a target or reference scope. Prefer it when creating related files, and use keepseek_list_workspace_directory or keepseek_read_workspace_file if you need more detail.'
    : '用户引用了这个目录作为目标位置或参考范围。创建相关文件时优先使用该目录；如需更多细节，请使用 keepseek_list_workspace_directory 或 keepseek_read_workspace_file。';
  const pathLine = input.language === 'en'
    ? `Path: ${input.pathLabel}`
    : `路径：${input.pathLabel}`;
  const entriesTitle = input.language === 'en'
    ? 'Directory entries:'
    : '目录条目：';
  const entries = input.entries.length
    ? input.entries.map(formatDirectoryEntryLine)
    : [input.language === 'en' ? '- (empty)' : '- （空）'];
  const truncated = input.truncated
    ? [
        input.language === 'en'
          ? `Directory listing truncated at ${input.limit} entries.`
          : `目录清单已在 ${input.limit} 个条目处截断。`
      ]
    : [];

  const browse = [input.browseExample, input.searchExample].filter((value): value is string => Boolean(value));
  return [title, guidance, pathLine, entriesTitle, ...entries, ...browse, ...truncated].join('\n');
}

function formatDirectoryEntryLine(entry: WorkspaceDirectoryEntry): string {
  if (entry.kind === 'directory') {
    return `- ${entry.path}/`;
  }
  return `- ${entry.path}${entry.size ? ` (${entry.size})` : ''}`;
}

function formatUnauthorizedDirectoryPointer(
  reference: PromptDirectoryReference,
  grants: ExternalReadGrants,
  language: KeepseekLanguage
): string {
  const directoryName = getWorkspaceDirectoryName(reference.uri);
  const aliasPath = getExternalReadAliasPath(reference.uri, grants.roots);
  const location = aliasPath ? ` — ${aliasPath}` : '';
  const reason = language === 'en'
    ? 'this external directory has no read authorization; reference it again in the input first'
    : '该外部目录没有读取授权，需要重新引用后才能读取';
  const tail = language === 'en'
    ? 'Ask the user to reference this directory again before browsing it.'
    : '请让用户重新引用该目录后再浏览。';
  return language === 'en'
    ? `[reference not inlined] directory ${directoryName}${location} (reason: ${reason}). ${tail}`
    : `[引用未内联] 目录 ${directoryName}${location}（原因：${reason}）。${tail}`;
}

function getDirectoryReferenceLabel(language: KeepseekLanguage): string {
  return language === 'en' ? 'directory' : '目录';
}

function withPromptBlockBoundaries(prompt: string, start: number, end: number, block: string): string {
  const needsLeadingBreak = start > 0 && !isLineBreak(prompt.charAt(start - 1));
  const needsTrailingBreak = end < prompt.length && !isLineBreak(prompt.charAt(end));
  return `${needsLeadingBreak ? '\n' : ''}${block}${needsTrailingBreak ? '\n' : ''}`;
}

function isLineBreak(value: string): boolean {
  return value === '\n' || value === '\r';
}
