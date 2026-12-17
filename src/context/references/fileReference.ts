import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DEFAULT_KEEPSEEK_LANGUAGE, normalizeKeepseekLanguage, type KeepseekLanguage } from '../../shared/i18n';
import { getMarkdownFence, getMarkdownLanguage } from '../../shared/markdown';
import { isReadableTextContent, shouldSkipTextUri } from '../../shared/textFileGuards';
import { BoundedTextFileError, streamTextFileLines } from './boundedTextFile';
import { hasUnsafeReferenceTargetCharacters, isInsideMarkdownFence, isStandaloneReferenceLine } from './referenceSyntax';
import {
  createExternalReadGrants,
  getExternalReadAlias,
  isExternalReadAuthorized,
  isPathInside,
  type ExternalReadGrants
} from './referenceAuthorization';

export { isReadableTextContent };

/**
 * 文件引用解析的唯一入口。
 *
 * 不变式：授权键（`getFileReferenceAuthorizationKey`）与解析键必须由同一个
 * 构造函数产生。`file:` URI 一律先解析出 fsPath、再用 `vscode.Uri.file()`
 * 重建；否则 Windows 盘符大小写/分隔符差异会让同一个文件在授权集合与解析
 * 结果之间得到不同的 `uri.toString()`，把本可内联的引用降级成「无读取授权」
 * 指针。展开与否只由模型声明窗口与文件/行范围决定，与本模块无关。
 */

const FILE_REFERENCE_PATTERN = /<([^<>\n]+)>/gu;
const FILE_REFERENCE_LINE_PATTERN = /^(?<path>.+)#L(?<startLine>\d+)(?:C(?<startColumn>\d+))?(?:-(?:L(?<endLine>\d+))?(?:C(?<endColumn>\d+))?)?$/u;
/** Safe fallbacks when an older caller did not supply declaration-derived limits. */
const DEFAULT_REFERENCE_SMALL_FILE_CHARS = 2_000;
const DEFAULT_REFERENCE_PER_REFERENCE_CHARS = 2_000;
/** Provider-backed resources cannot stream ranges via Node, so they get a bounded read. */
const NON_FILE_REFERENCE_READ_MAX_BYTES = 1_000_000;
/** Hard safety cap on bytes scanned for one reference; hit => honest pointer. */
const REFERENCE_SCAN_MAX_BYTES = 64 * 1024 * 1024;
const DEFAULT_REFERENCE_LANGUAGE_BY_EXTENSION: Record<string, string> = {
  '.bat': 'bat',
  '.c': 'c',
  '.cmd': 'bat',
  '.cpp': 'cpp',
  '.cs': 'csharp',
  '.css': 'css',
  '.go': 'go',
  '.h': 'c',
  '.hpp': 'cpp',
  '.htm': 'html',
  '.html': 'html',
  '.ini': 'ini',
  '.java': 'java',
  '.js': 'javascript',
  '.json': 'json',
  '.jsx': 'javascriptreact',
  '.kt': 'kotlin',
  '.md': 'markdown',
  '.mjs': 'javascript',
  '.py': 'python',
  '.rb': 'ruby',
  '.rs': 'rust',
  '.sh': 'shellscript',
  '.sql': 'sql',
  '.swift': 'swift',
  '.toml': 'toml',
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.txt': 'plaintext',
  '.xml': 'xml',
  '.yaml': 'yaml',
  '.yml': 'yaml',
  '.php': 'php',
  '.ps1': 'powershell'
};

export interface PromptFileReference {
  matchStart: number;
  matchEnd: number;
  replacementStart: number;
  target: string;
  uri: vscode.Uri;
  startLine: number;
  endLine: number;
  startColumn: number;
  endColumn: number;
}

export interface ExpandFileReferencesOptions {
  authorizedExternalReferenceUris?: Iterable<string>;
  /**
   * 用户拖入/选入 input 的外部目录根（uri.toString()），只派生其子树只读。
   * 不放宽写入、DraftRun cwd 或 DraftEdit 目标。
   */
  authorizedExternalReadRoots?: Iterable<string>;
  language?: KeepseekLanguage;
  /**
   * 逐条引用与整条消息的内联阈值（字符）。全部由模型声明窗口派生，见
   * `resolveReferenceInlineLimits`。决策只是预算决策：任何 Skill 身份、轮次类型、
   * 校准值或历史观测都不得参与。未提供时退回迁移前的旧行为。
   */
  referenceInlineLimits?: FileReferenceInlineLimits;
}

/**
 * 引用内联的字符阈值。三个值语义互不相同，不得互相代替：
 * - `smallFileChars`：无行范围引用的直通阈值；
 * - `perReferenceChars`：单条行范围引用的上限；
 * - `perMessageChars`：一条消息内所有内联内容的总量。
 */
export interface FileReferenceInlineLimits {
  smallFileChars?: number;
  perReferenceChars?: number;
  perMessageChars?: number;
}

interface ExpandedFileReference {
  heading: string;
  content: string;
  languageId: string;
}

export async function expandFileReferencesInPrompt(prompt: string, options: ExpandFileReferencesOptions = {}): Promise<string> {
  const language = normalizeKeepseekLanguage(options.language);
  const references = findPromptFileReferences(prompt, language);
  if (!references.length) {
    return prompt;
  }

  const grants = createExternalReadGrants(options.authorizedExternalReferenceUris, options.authorizedExternalReadRoots);
  // 阈值与剩余预算都在这一趟固定：T4 要求每条引用的决策在提交时一次完成，
  // 后面的引用不会因为访问顺序看到变化中的值。
  const inlineLimits = normalizeFileReferenceInlineLimits(options.referenceInlineLimits);
  let remainingInlineChars = inlineLimits.perMessageChars;
  let expandedPrompt = '';
  let cursor = 0;

  for (const reference of references) {
    if (reference.replacementStart < cursor) {
      continue;
    }

    const expansion = await expandPromptFileReference(prompt, reference, grants, {
      language,
      smallFileChars: inlineLimits.smallFileChars,
      perReferenceChars: inlineLimits.perReferenceChars,
      perMessageChars: inlineLimits.perMessageChars,
      remainingInlineChars
    });
    if (expansion.kind === 'skip') {
      continue;
    }

    // Pointers cost nothing: they exist so a degraded reference keeps the
    // user's intent without spending the budget that caused the degradation.
    if (expansion.kind === 'inline' && remainingInlineChars !== undefined) {
      remainingInlineChars = Math.max(0, remainingInlineChars - expansion.inlineChars);
    }

    expandedPrompt += prompt.slice(cursor, reference.replacementStart);
    expandedPrompt += withPromptBlockBoundaries(prompt, reference.replacementStart, reference.matchEnd, expansion.text);
    cursor = reference.matchEnd;
  }

  return expandedPrompt + prompt.slice(cursor);
}

function findPromptFileReferences(prompt: string, language: KeepseekLanguage): PromptFileReference[] {
  const references: PromptFileReference[] = [];

  for (const match of prompt.matchAll(FILE_REFERENCE_PATTERN)) {
    const target = match[1]?.trim();
    const matchStart = match.index;
    if (!target || matchStart === undefined) {
      continue;
    }
    if (isInsideMarkdownFence(prompt, matchStart)) {
      continue;
    }

    const parsed = parseFileReferenceTarget(target);
    if (!parsed) {
      continue;
    }

    const matchEnd = matchStart + match[0].length;
    const replacementStart = getFileReferenceReplacementStart(
      prompt,
      matchStart,
      parsed.uri,
      parsed.startLine,
      parsed.endLine,
      parsed.startColumn,
      parsed.endColumn,
      language
    );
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
      uri: parsed.uri,
      startLine: parsed.startLine,
      endLine: parsed.endLine,
      startColumn: parsed.startColumn,
      endColumn: parsed.endColumn
    });
  }

  return references;
}

function parseFileReferenceTarget(target: string): { uri: vscode.Uri; startLine: number; endLine: number; startColumn: number; endColumn: number } | undefined {
  const lineMatch = FILE_REFERENCE_LINE_PATTERN.exec(target);
  const referencePath = lineMatch?.groups?.path ?? target;
  if (hasUnsafeReferenceTargetCharacters(referencePath)) {
    return undefined;
  }
  const uri = resolveFileReferenceUri(referencePath);
  if (!uri) {
    return undefined;
  }

  const startLine = Number(lineMatch?.groups?.startLine ?? 0);
  const startColumn = Number(lineMatch?.groups?.startColumn ?? 0);
  const parsedEndLine = Number(lineMatch?.groups?.endLine ?? startLine);
  const endLine = startLine > 0 ? Math.max(startLine, parsedEndLine) : 0;
  const parsedEndColumn = Number(lineMatch?.groups?.endColumn ?? 0);
  const endColumn = startColumn > 0 ? Math.max(startColumn, parsedEndColumn || startColumn) : 0;

  return { uri, startLine, endLine, startColumn, endColumn };
}

export function resolveFileReferenceUri(referencePath: string): vscode.Uri | undefined {
  const trimmedPath = referencePath.trim();
  if (!trimmedPath) {
    return undefined;
  }

  try {
    if (/^file:/iu.test(trimmedPath)) {
      // 先取 fsPath 再用 Uri.file() 重建：授权时记录的键由同一个构造函数产生，
      // Windows 盘符大小写/分隔符因此不会让同一文件在两个集合里得到不同的
      // uri.toString()。
      return vscode.Uri.file(vscode.Uri.parse(trimmedPath).fsPath);
    }
    if (/^[a-z][a-z\d+.-]*:\/\//iu.test(trimmedPath)) {
      // 非本地 file: 的 scheme（http 等）不是可授权的外部读取目标，保持原样。
      return vscode.Uri.parse(trimmedPath);
    }
  } catch {
    return undefined;
  }

  const expandedPath = trimmedPath.replace(/^~(?=$|[/\\])/, os.homedir());
  if (path.isAbsolute(expandedPath)) {
    return vscode.Uri.file(expandedPath);
  }

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (workspaceRoot) {
    return vscode.Uri.joinPath(workspaceRoot, ...expandedPath.split(/[\\/]+/).filter(Boolean));
  }

  return vscode.Uri.file(path.resolve(expandedPath));
}

export function getFileReferenceAuthorizationKey(uri: vscode.Uri): string {
  return uri.toString();
}

function getFileReferenceReplacementStart(
  prompt: string,
  matchStart: number,
  uri: vscode.Uri,
  startLine: number,
  endLine: number,
  startColumn: number,
  endColumn: number,
  language: KeepseekLanguage
): number {
  const bracketLabelStart = getBracketFileReferenceReplacementStart(prompt, matchStart);
  if (bracketLabelStart !== undefined) {
    return bracketLabelStart;
  }

  const fileName = getUriFileName(uri);
  const prefix = prompt.slice(0, matchStart);
  const labels = startLine > 0
    ? getReferenceLineLabelVariants(startLine, endLine, startColumn, endColumn, language).map((label) => `${fileName} (${label}) `)
    : [];
  labels.push(`${fileName} (${getFullReferenceLabel(language)}) `, `${fileName} (全文) `, `${fileName} (full file) `, `${fileName} `);

  for (const label of labels) {
    if (prefix.endsWith(label)) {
      return matchStart - label.length;
    }
  }

  return matchStart;
}

function getBracketFileReferenceReplacementStart(prompt: string, matchStart: number): number | undefined {
  const prefix = prompt.slice(0, matchStart);
  const trailingWhitespace = /[ \t]*(?:\r?\n[ \t]*)?$/u.exec(prefix)?.[0] ?? '';
  const labelEnd = prefix.length - trailingWhitespace.length;
  if (labelEnd <= 0 || prefix.charAt(labelEnd - 1) !== ']') {
    return undefined;
  }

  const lineStart = Math.max(prefix.lastIndexOf('\n', labelEnd - 1) + 1, prefix.lastIndexOf('\r', labelEnd - 1) + 1);
  const labelStart = prefix.lastIndexOf('[', labelEnd - 1);
  if (labelStart < lineStart || labelStart >= labelEnd - 1) {
    return undefined;
  }

  const beforeLabel = prefix.slice(lineStart, labelStart);
  return beforeLabel.trim() ? undefined : labelStart;
}

type PromptFileReferenceExpansion =
  | { kind: 'inline'; text: string; inlineChars: number }
  | { kind: 'pointer'; text: string }
  | { kind: 'skip' };

const SKIP_REFERENCE_EXPANSION: PromptFileReferenceExpansion = { kind: 'skip' };

interface ReferenceExpansionLimits {
  language: KeepseekLanguage;
  /** 无行范围引用的直通字符阈值（SMALL_FILE_CHARS）。 */
  smallFileChars?: number;
  /** 单条行范围引用的字符上限（PER_REFERENCE_CHARS）。 */
  perReferenceChars?: number;
  /** 本消息可内联的总字符数（PER_MESSAGE_CHARS）；未提供表示不设预算。 */
  perMessageChars?: number;
  remainingInlineChars?: number;
}

async function expandPromptFileReference(
  prompt: string,
  reference: PromptFileReference,
  grants: ExternalReadGrants,
  limits: ReferenceExpansionLimits
): Promise<PromptFileReferenceExpansion> {
  const pointer = (reason: ReferencePointerReason): PromptFileReferenceExpansion => ({
    kind: 'pointer',
    text: formatReferencePointer({
      reference,
      reason,
      grants,
      limits,
      language: limits.language
    })
  });

  // 第一步，授权判定。工作区内直接通过；外部未授权时产出指针而不是跳过：
  // “这条引用没有被接受”必须让模型看到，但指针不承诺内容可读。
  if (!await canExpandReferenceUri(reference.uri, grants)) {
    return pointer(getUnauthorizedReferenceReason(limits.language));
  }

  // A skipped extension is still a real file the agent can reach with other
  // tools, so it degrades to a pointer. Keeping the original line would leave a
  // "(全文)" claim and a file: URI in the message while no content arrived.
  if (shouldSkipReferenceUri(reference.uri)) {
    return pointer(getUnsupportedTypeReason(limits.language));
  }

  try {
    const stat = await vscode.workspace.fs.stat(reference.uri);
    if (stat.type !== vscode.FileType.File) {
      // Directories and special provider entries have no readable text range,
      // so the previous behavior (leaving the user's text alone) still holds.
      return SKIP_REFERENCE_EXPANSION;
    }

    // 字节只用于无行范围引用的廉价预筛：命中即出指针，不打开文档。
    const smallFileChars = limits.smallFileChars ?? DEFAULT_REFERENCE_SMALL_FILE_CHARS;
    const perReferenceChars = limits.perReferenceChars ?? DEFAULT_REFERENCE_PER_REFERENCE_CHARS;
    if (reference.startLine <= 0 && stat.size > smallFileChars * 4) {
      return pointer(getPassthroughThresholdReason(limits.language, smallFileChars));
    }

    // Stream only the requested lines (or the prefix needed to prove the
    // threshold). A line-range reference on a huge file never opens the whole
    // document and never materializes the rest of the file.
    const read = await readReferenceContent(reference, limits, smallFileChars, perReferenceChars);
    if (read.kind === 'oversize') {
      return pointer(read.reason);
    }
    const content = read.content;
    if (!isReadableTextContent(content)) {
      return pointer(getUnreadableContentReason(limits.language));
    }

    // One reference is either inlined in full or described by a pointer. A
    // truncated inline block would ship partial content with no marker saying
    // so, which is worse for the agent than an honest pointer.
    const inlineChars = content.length;
    if (reference.startLine > 0) {
      if (limits.perReferenceChars !== undefined && inlineChars > limits.perReferenceChars) {
        return pointer(getPerReferenceThresholdReason(limits.language, limits.perReferenceChars));
      }
    } else if (limits.smallFileChars !== undefined && inlineChars > limits.smallFileChars) {
      return pointer(getPassthroughThresholdReason(limits.language, limits.smallFileChars));
    }
    if (limits.remainingInlineChars !== undefined && inlineChars > limits.remainingInlineChars) {
      return pointer(getInlineBudgetReason(limits.language, limits.remainingInlineChars, limits.perMessageChars));
    }

    return {
      kind: 'inline',
      text: formatExpandedFileReference({
        heading: prompt.slice(reference.replacementStart, reference.matchEnd).trim(),
        content,
        languageId: getMarkdownLanguage(getReferenceLanguageId(reference.uri))
      }),
      inlineChars
    };
  } catch (error) {
    if (error instanceof BoundedTextFileError) {
      if (error.code === 'too_large') {
        return pointer(getResourceReadLimitReason(limits.language, reference.uri.scheme));
      }
      if (error.code === 'binary' || error.code === 'unreadable') {
        return pointer(getUnreadableContentReason(limits.language));
      }
    }
    // Unknown target or provider failure: keep the user's own text rather than
    // pointing at a file that could not even be stat'ed.
    return SKIP_REFERENCE_EXPANSION;
  }
}

type ReferenceContentRead =
  | { kind: 'content'; content: string }
  | { kind: 'oversize'; reason: ReferencePointerReason };

async function readReferenceContent(
  reference: PromptFileReference,
  limits: ReferenceExpansionLimits,
  smallFileChars: number,
  perReferenceChars: number
): Promise<ReferenceContentRead> {
  const lineRange = reference.startLine > 0;
  const primaryLimit = lineRange ? perReferenceChars : smallFileChars;
  const remaining = limits.remainingInlineChars;
  const hardLimit = remaining === undefined ? primaryLimit : Math.min(primaryLimit, remaining);
  const oversizeReason = (length: number): ReferencePointerReason => {
    if (length > primaryLimit) {
      return lineRange
        ? getPerReferenceThresholdReason(limits.language, perReferenceChars)
        : getPassthroughThresholdReason(limits.language, smallFileChars);
    }
    return getInlineBudgetReason(limits.language, remaining ?? 0, limits.perMessageChars);
  };
  const readOptions = {
    label: getUriFileName(reference.uri),
    language: limits.language,
    maxReadBytes: reference.uri.scheme === 'file' ? undefined : NON_FILE_REFERENCE_READ_MAX_BYTES,
    maxStreamBytes: REFERENCE_SCAN_MAX_BYTES
  };

  if (!lineRange) {
    let content = '';
    let hasLines = false;
    let exceeded = false;
    const stream = await streamTextFileLines(reference.uri, readOptions, (line) => {
      content = hasLines ? `${content}\n${line}` : line;
      hasLines = true;
      if (content.length > hardLimit) {
        exceeded = true;
        return false;
      }
      return undefined;
    });
    if (exceeded) {
      return { kind: 'oversize', reason: oversizeReason(content.length) };
    }
    if (stream.stoppedEarly) {
      return { kind: 'oversize', reason: getResourceReadLimitReason(limits.language, reference.uri.scheme) };
    }
    return { kind: 'content', content };
  }

  const collected: Array<{ lineNumber: number; text: string }> = [];
  let lastLine = '';
  let hasLastLine = false;
  let content = '';
  let hasPiece = false;
  let exceeded = false;
  const stream = await streamTextFileLines(reference.uri, readOptions, (line, lineNumber) => {
    lastLine = line;
    hasLastLine = true;
    if (lineNumber < reference.startLine) {
      return undefined;
    }
    if (lineNumber > reference.endLine) {
      return false;
    }
    collected.push({ lineNumber, text: line });
    const piece = referenceRangeLinePiece(reference, line, lineNumber);
    content = hasPiece ? `${content}\n${piece}` : piece;
    hasPiece = true;
    if (content.length > hardLimit) {
      exceeded = true;
      return false;
    }
    return undefined;
  });
  if (exceeded) {
    return { kind: 'oversize', reason: oversizeReason(content.length) };
  }
  if (stream.stoppedEarly && (collected[collected.length - 1]?.lineNumber ?? 0) < reference.endLine) {
    return { kind: 'oversize', reason: getResourceReadLimitReason(limits.language, reference.uri.scheme) };
  }
  if (!collected.length) {
    if (!hasLastLine) {
      return { kind: 'content', content: '' };
    }
    // VS Code clamps a start line beyond EOF to the last line. Reproduce that
    // without opening the document, using the last line the stream observed.
    const startColumn = reference.startColumn > 0 ? clampColumn(reference.startColumn - 1, lastLine.length) : 0;
    const endColumn = reference.endColumn > 0 ? clampColumn(reference.endColumn - 1, lastLine.length) : lastLine.length;
    const suffix = lastLine.slice(startColumn, endColumn);
    return suffix.length > hardLimit
      ? { kind: 'oversize', reason: oversizeReason(suffix.length) }
      : { kind: 'content', content: suffix };
  }
  const finalContent = buildReferenceRangeContent(reference, collected, stream.stoppedEarly);
  return finalContent.length > hardLimit
    ? { kind: 'oversize', reason: oversizeReason(finalContent.length) }
    : { kind: 'content', content: finalContent };
}

function referenceRangeLinePiece(reference: PromptFileReference, line: string, lineNumber: number): string {
  const startColumn = reference.startColumn > 0 ? clampColumn(reference.startColumn - 1, line.length) : 0;
  const endColumn = reference.endColumn > 0 ? clampColumn(reference.endColumn - 1, line.length) : line.length;
  if (lineNumber === reference.startLine && lineNumber === reference.endLine) {
    return line.slice(startColumn, Math.max(startColumn, endColumn));
  }
  if (lineNumber === reference.startLine) {
    return line.slice(startColumn);
  }
  if (lineNumber === reference.endLine) {
    return line.slice(0, endColumn);
  }
  return line;
}

function buildReferenceRangeContent(
  reference: PromptFileReference,
  collected: Array<{ lineNumber: number; text: string }>,
  stoppedEarly: boolean
): string {
  const pieces: string[] = [];
  for (const entry of collected) {
    let piece = entry.text;
    const startColumn = reference.startColumn > 0 ? clampColumn(reference.startColumn - 1, piece.length) : 0;
    const endColumn = reference.endColumn > 0 ? clampColumn(reference.endColumn - 1, piece.length) : piece.length;
    if (entry.lineNumber === reference.startLine) {
      piece = piece.slice(startColumn);
    }
    if (entry.lineNumber === reference.endLine) {
      const length = Math.max(0, endColumn - (entry.lineNumber === reference.startLine ? startColumn : 0));
      piece = piece.slice(0, length);
    } else if (!stoppedEarly && entry === collected[collected.length - 1] && reference.endColumn > 0) {
      // The stream reached EOF before the requested end line: VS Code clamps the
      // end position onto this last existing line and still applies the column.
      piece = piece.slice(0, Math.max(0, endColumn - (entry.lineNumber === reference.startLine ? startColumn : 0)));
    }
    pieces.push(piece);
  }
  return pieces.join('\n');
}

/**
 * 只回答“这条引用能不能读”。workspace 归属短路留在调用方：把 workspace
 * 判断混进授权函数，会让它在写路径上被误用时变成放行。
 */
async function canExpandReferenceUri(uri: vscode.Uri, grants: ExternalReadGrants): Promise<boolean> {
  if (vscode.workspace.getWorkspaceFolder(uri)) {
    return true;
  }
  return isExternalReadAuthorized(grants, uri);
}

export function getReferenceDocumentText(document: vscode.TextDocument, rawStartLine: number, rawEndLine: number, rawStartColumn: number, rawEndColumn: number): string {
  if (rawStartLine <= 0) {
    return document.getText();
  }

  const startLine = clampLine(rawStartLine, 1, document.lineCount);
  const endLine = clampLine(rawEndLine, startLine, document.lineCount);
  const startLineMaxCol = document.lineAt(startLine - 1).range.end.character;
  const endLineMaxCol = document.lineAt(endLine - 1).range.end.character;
  const startCol = rawStartColumn > 0 ? clampColumn(rawStartColumn - 1, startLineMaxCol) : 0;
  const endCol = rawEndColumn > 0 ? clampColumn(rawEndColumn - 1, endLineMaxCol) : endLineMaxCol;
  const start = new vscode.Position(startLine - 1, startCol);
  const end = new vscode.Position(endLine - 1, endCol);
  return document.getText(new vscode.Range(start, end));
}

export function shouldSkipReferenceUri(uri: vscode.Uri): boolean {
  return shouldSkipTextUri(uri);
}

function formatExpandedFileReference(reference: ExpandedFileReference): string {
  const content = reference.content.replace(/\r\n?/gu, '\n');
  const fence = getMarkdownFence(content);
  const fencedContent = content.endsWith('\n') ? content : `${content}\n`;
  return `${reference.heading}\n${fence}${reference.languageId}\n${fencedContent}${fence}`;
}

interface ReferencePointerReason {
  text: string;
  /** True when the reason itself already states the budget in force. */
  statesBudget: boolean;
  /** False when no read/search example can be executed for this target. */
  executable?: boolean;
}

/**
 * Renders the degraded form of a reference: one self-contained line the agent
 * can act on. It names the file, its workspace-relative path, the line range
 * when the user asked for one, why nothing was inlined, the budget that
 * applied, and the tools that can still fetch it.
 */
function formatReferencePointer(input: {
  reference: PromptFileReference;
  reason: ReferencePointerReason;
  grants: ExternalReadGrants;
  limits: ReferenceExpansionLimits;
  language: KeepseekLanguage;
}): string {
  const fileName = getUriFileName(input.reference.uri);
  const lineLabel = input.reference.startLine > 0
    ? formatReferenceLabel(input.reference, input.language)
    : '';
  const heading = lineLabel ? `${fileName} (${lineLabel})` : fileName;
  // 只允许打印工作区相对路径或 ext- 别名路径。指针会被持久化进会话并重放给
  // 之后每一条请求，绝对路径、file: URI、主机用户名或会话标识都会把宿主状态
  // 泄露进模型读到的文本，并留在用户会话里。
  const location = getReferenceLocationLabel(input.reference.uri, input.grants);
  const locationClause = location ? ` — ${location}` : '';
  // 每条指针都写清本次生效的阈值；预算原因已经自己写了数字，不重复。
  const thresholdClause = input.reason.statesBudget ? '' : formatThresholdClause(input.limits, input.language);
  const reason = `${input.reason.text}${thresholdClause}`;
  // 直接可复制的调用示例：指针存在的意义就是让模型能立刻执行读取。
  const readExample = location
    ? `keepseek_read_workspace_file_range({ path: "${location}", startLine: 1, endLine: 200 })`
    : 'keepseek_read_workspace_file';
  // A file pointer's location is a file, not a directory: browsing it as a
  // directory would be a call the tool must reject. Search with the same path,
  // however, is executable and is the fastest way to locate a section.
  const searchExample = location
    ? `keepseek_search_workspace({ query: "keyword", path: "${location}" })`
    : 'keepseek_search_workspace';
  if (input.reason.executable === false) {
    return input.language === 'en'
      ? `[reference not inlined] ${heading}${locationClause} (reason: ${reason}).`
      : `[引用未内联] ${heading}${locationClause}（原因：${reason}）。`;
  }
  return input.language === 'en'
    ? `[reference not inlined] ${heading}${locationClause} (reason: ${reason}). Read it with ${readExample}; locate sections with ${searchExample}.`
    : `[引用未内联] ${heading}${locationClause}（原因：${reason}）。读取示例 ${readExample}；定位章节可搜索 ${searchExample}。`;
}

function formatReferenceLabel(reference: PromptFileReference, language: KeepseekLanguage): string {
  return formatReferenceLineLabel(
    reference.startLine,
    reference.endLine,
    reference.startColumn,
    reference.endColumn,
    language
  );
}

function getWorkspaceRelativeReferencePath(uri: vscode.Uri): string | undefined {
  if (!vscode.workspace.getWorkspaceFolder(uri)) {
    return undefined;
  }
  const relativePath = vscode.workspace.asRelativePath(uri, false);
  if (!relativePath || path.isAbsolute(relativePath) || relativePath.startsWith('..')) {
    return undefined;
  }
  return relativePath.split(path.sep).join('/');
}

/**
 * 指针里的可执行位置标签：工作区内用相对路径，外部用 `ext-<alias>/相对路径`。
 */
function getReferenceLocationLabel(uri: vscode.Uri, grants: ExternalReadGrants): string | undefined {
  return getWorkspaceRelativeReferencePath(uri) ?? getExternalReferenceAliasPath(uri, grants);
}

/**
 * 外部目标的可执行路径标签。这只是展示与解析用的标签，不是授权判定：允许与
 * 拒绝始终由 isExternalReadAuthorized 回答。
 */
function getExternalReferenceAliasPath(uri: vscode.Uri, grants: ExternalReadGrants): string | undefined {
  if (uri.scheme !== 'file') {
    return undefined;
  }
  const root = findExternalReferenceRoot(uri, grants.roots);
  if (root) {
    const relative = path.relative(root.fsPath, uri.fsPath).split(path.sep).join('/');
    const alias = getExternalReadAlias(root);
    return relative ? `${alias}/${relative}` : alias;
  }
  // 精确授权的文件以自身为根：单独一个别名就能定位到它。
  return getExternalReadAlias(uri);
}

function findExternalReferenceRoot(uri: vscode.Uri, roots: ReadonlySet<string>): vscode.Uri | undefined {
  let best: vscode.Uri | undefined;
  let bestLength = -1;
  for (const value of roots) {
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

function formatThresholdClause(limits: ReferenceExpansionLimits, language: KeepseekLanguage): string {
  const parts: string[] = [];
  if (limits.perReferenceChars !== undefined) {
    parts.push(language === 'en'
      ? `per reference ${formatInlineCount(limits.perReferenceChars)}`
      : `单引用 ${formatInlineCount(limits.perReferenceChars)}`);
  }
  if (limits.perMessageChars !== undefined) {
    parts.push(language === 'en'
      ? `per message ${formatInlineCount(limits.perMessageChars)}`
      : `单消息 ${formatInlineCount(limits.perMessageChars)}`);
  }
  if (limits.smallFileChars !== undefined) {
    parts.push(language === 'en'
      ? `full-file passthrough ${formatInlineCount(limits.smallFileChars)}`
      : `无行范围直通 ${formatInlineCount(limits.smallFileChars)}`);
  }
  if (!parts.length) {
    return '';
  }
  return language === 'en'
    ? `; thresholds in force: ${parts.join(', ')} characters`
    : `；本次阈值：${parts.join('、')} 字符`;
}

function getUnauthorizedReferenceReason(language: KeepseekLanguage): ReferencePointerReason {
  return {
    text: language === 'en'
      ? 'this external path has no read authorization; reference it again in the input first'
      : '该外部路径没有读取授权，需要重新引用后才能读取',
    statesBudget: false,
    executable: false
  };
}

function getPassthroughThresholdReason(language: KeepseekLanguage, limitChars: number): ReferencePointerReason {
  return {
    text: language === 'en'
      ? `no line range and the file exceeds the full-file passthrough threshold of ${formatInlineCount(limitChars)} characters`
      : `未指定行范围且文件超过直通阈值 ${formatInlineCount(limitChars)} 字符`,
    statesBudget: false
  };
}

function getPerReferenceThresholdReason(language: KeepseekLanguage, limitChars: number): ReferencePointerReason {
  return {
    text: language === 'en'
      ? `the referenced range exceeds the per-reference threshold of ${formatInlineCount(limitChars)} characters`
      : `引用范围超过单引用阈值 ${formatInlineCount(limitChars)} 字符`,
    statesBudget: false
  };
}

function normalizeFileReferenceInlineLimits(limits: FileReferenceInlineLimits | undefined): FileReferenceInlineLimits {
  return {
    smallFileChars: normalizeLimitValue(limits?.smallFileChars),
    perReferenceChars: normalizeLimitValue(limits?.perReferenceChars),
    perMessageChars: normalizeLimitValue(limits?.perMessageChars)
  };
}

function normalizeLimitValue(value: number | undefined): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.floor(value));
}

function getUnsupportedTypeReason(language: KeepseekLanguage): ReferencePointerReason {
  return {
    text: language === 'en' ? 'this file type is outside the inlineable text set' : '该文件类型不在可内联的文本范围内',
    statesBudget: false,
    executable: false
  };
}

function getUnreadableContentReason(language: KeepseekLanguage): ReferencePointerReason {
  return {
    text: language === 'en' ? 'the content is not readable text' : '内容不是可读文本',
    statesBudget: false,
    executable: false
  };
}

function getResourceReadLimitReason(language: KeepseekLanguage, scheme: string): ReferencePointerReason {
  return {
    text: language === 'en'
      ? `the ${scheme} resource exceeds the safe bounded read limit`
      : `${scheme} 资源超过安全的有界读取上限`,
    statesBudget: false
  };
}

function getInlineBudgetReason(
  language: KeepseekLanguage,
  limitChars: number,
  totalInlineChars: number | undefined
): ReferencePointerReason {
  // Failing the whole-message budget and failing only the remaining budget are
  // different facts, and the printed number must be the limit that applied.
  const remaining = totalInlineChars !== undefined && limitChars < totalInlineChars;
  const formatted = formatInlineCount(limitChars);
  return {
    text: language === 'en'
      ? remaining
        ? `the remaining inline budget for this message is ${formatted} characters`
        : `the file exceeds the single-reference inline budget of ${formatted} characters`
      : remaining
        ? `超过本轮剩余内联预算 ${formatted} 字符`
        : `超过单次内联预算 ${formatted} 字符`,
    statesBudget: true
  };
}

function formatInlineCount(value: number): string {
  const digits = String(Math.max(0, Math.trunc(value)));
  let formatted = '';
  for (let index = 0; index < digits.length; index += 1) {
    if (index > 0 && (digits.length - index) % 3 === 0) {
      formatted += ',';
    }
    formatted += digits.charAt(index);
  }
  return formatted;
}

function withPromptBlockBoundaries(prompt: string, start: number, end: number, block: string): string {
  const needsLeadingBreak = start > 0 && !isLineBreak(prompt.charAt(start - 1));
  const needsTrailingBreak = end < prompt.length && !isLineBreak(prompt.charAt(end));
  return `${needsLeadingBreak ? '\n' : ''}${block}${needsTrailingBreak ? '\n' : ''}`;
}

function isLineBreak(value: string): boolean {
  return value === '\n' || value === '\r';
}

export function getUriFileName(uri: vscode.Uri): string {
  return path.basename(uri.fsPath || uri.path) || uri.fsPath || uri.path || 'file';
}

/**
 * Language id for a reference fence without opening a full document.
 *
 * An already-open editor buffer is authoritative; otherwise a small extension
 * map and `plaintext` are enough to label the fence. `openTextDocument` would
 * load an arbitrarily large file just to pick a Markdown tag.
 */
export function getReferenceLanguageId(uri: vscode.Uri): string {
  const uriKey = uri.toString();
  const openDocument = vscode.workspace.textDocuments.find((document) => {
    if (document.uri.toString() === uriKey) {
      return true;
    }
    return uri.scheme === 'file' && document.uri.scheme === 'file' && document.uri.fsPath === uri.fsPath;
  });
  if (openDocument) {
    return openDocument.languageId;
  }
  const extension = path.extname(uri.fsPath || uri.path).toLowerCase();
  return DEFAULT_REFERENCE_LANGUAGE_BY_EXTENSION[extension] ?? 'plaintext';
}

export function formatReferenceLineLabel(
  startLine: number,
  endLine: number,
  startColumn: number,
  endColumn: number,
  _language: KeepseekLanguage = DEFAULT_KEEPSEEK_LANGUAGE
): string {
  const normalizedEndLine = Math.max(startLine, endLine || startLine);
  const normalizedStartColumn = startColumn > 0 ? startColumn : 1;
  const normalizedEndColumn = endColumn > 0 ? endColumn : normalizedStartColumn;
  const hasColumnDetail = normalizedStartColumn !== 1 || normalizedEndColumn !== 1;

  if (startLine === normalizedEndLine) {
    if (!hasColumnDetail) {
      return `L${startLine}`;
    }
    if (normalizedStartColumn === normalizedEndColumn) {
      return `L${startLine}#C${normalizedStartColumn}`;
    }
    return `L${startLine}#C${normalizedStartColumn}-L${normalizedEndLine}#C${normalizedEndColumn}`;
  }

  if (!hasColumnDetail) {
    return `L${startLine}-${normalizedEndLine}`;
  }

  return `L${startLine}#C${normalizedStartColumn}-L${normalizedEndLine}#C${normalizedEndColumn}`;
}

function getReferenceLineLabelVariants(
  startLine: number,
  endLine: number,
  startColumn: number,
  endColumn: number,
  language: KeepseekLanguage
): string[] {
  return [formatReferenceLineLabel(startLine, endLine, startColumn, endColumn, language)];
}

function getFullReferenceLabel(language: KeepseekLanguage): string {
  return language === 'en' ? 'full file' : '全文';
}

export function clampLine(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(Math.max(Math.floor(value), min), max);
}

export function clampColumn(value: number, max: number): number {
  if (!Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.min(Math.floor(value), max);
}

export function getExplorerFileUris(uri?: vscode.Uri, selectedUris?: vscode.Uri[]): vscode.Uri[] {
  const sourceUris = selectedUris?.length ? selectedUris : uri ? [uri] : [];
  const seen = new Set<string>();
  const fileUris: vscode.Uri[] = [];

  for (const sourceUri of sourceUris) {
    if (!(sourceUri instanceof vscode.Uri)) {
      continue;
    }

    const key = sourceUri.toString();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    fileUris.push(sourceUri);
  }

  return fileUris;
}
