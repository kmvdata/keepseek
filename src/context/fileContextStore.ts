import { KEEPSEEK_CONFIGURATION_NAMESPACE } from '../shared/identity';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ContextFile } from '../shared/types';
import { getConfiguredKeepseekLanguage, localize } from '../shared/i18n';
import { resolveReferenceInlineLimits, type ReferenceInlineLimits } from './references/referenceInlineBudget';

const SKIPPED_DIRECTORY_NAMES = new Set([
  '.git',
  '.vscode-test',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out'
]);

const WORKSPACE_GLOB_EXCLUDE = '**/{.git,.vscode-test,build,coverage,dist,node_modules,out}/**';

export interface ContextLimits {
  /** 单个上下文文件的字符上限（由模型声明窗口派生）。 */
  fileChars: number;
  /** 全部上下文文件合计的字符上限。 */
  totalChars: number;
  maxContextFiles: number;
}

export type ContextLimitsProvider = () => ContextLimits;

export class FileContextStore {
  private readonly files = new Map<string, ContextFile>();
  private readonly decoder = new TextDecoder('utf-8', { fatal: false });

  public constructor(private readonly readLimits: ContextLimitsProvider = getConfiguredContextLimits) {}

  /** 窗口派生阈值；未注入时退回非可信来源的下限（不静默放宽）。 */
  private inlineLimits?: ReferenceInlineLimits;

  public setInlineLimits(limits: ReferenceInlineLimits | undefined): void {
    this.inlineLimits = limits;
  }

  public getAll(): ContextFile[] {
    return Array.from(this.files.values());
  }

  public clear(): void {
    this.files.clear();
  }

  public remove(uri: string): void {
    this.files.delete(uri);
  }

  /** Reload only context files whose backing URI changed on disk. */
  public async refreshUris(uris: readonly string[]): Promise<boolean> {
    let changed = false;
    for (const value of new Set(uris)) {
      if (!this.files.has(value)) continue;
      const uri = vscode.Uri.parse(value);
      try {
        const stat = await vscode.workspace.fs.stat(uri);
        const limits = this.getLimits();
        if (stat.type !== vscode.FileType.File || stat.size > limits.fileChars) {
          this.files.delete(value);
          changed = true;
          continue;
        }
        const bytes = await vscode.workspace.fs.readFile(uri);
        if (bytes.byteLength > limits.fileChars) {
          this.files.delete(value);
          changed = true;
          continue;
        }
        const content = this.decodeText(bytes, uri);
        const languageId = await this.detectLanguageId(uri);
        this.files.set(value, this.createContextFile(uri, content, languageId));
        changed = true;
      } catch {
        // A delete/move or a newly unreadable file must not leave stale bytes in
        // the next model request.
        this.files.delete(value);
        changed = true;
      }
    }
    return changed;
  }

  public async addCurrentEditor(): Promise<ContextFile> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      throw new Error(t('noActiveEditor'));
    }

    const document = editor.document;
    const content = document.getText();
    this.ensureFileWithinLimit(content, document.uri);
    this.ensureTotalWithinLimit(content, document.uri);

    const contextFile = this.createContextFile(document.uri, content, document.languageId);
    this.files.set(contextFile.uri, contextFile);
    return contextFile;
  }

  public async pickWorkspaceFiles(): Promise<ContextFile[]> {
    if (!vscode.workspace.workspaceFolders?.length) {
      throw new Error(t('openWorkspaceFirst'));
    }

    const uris = await vscode.workspace.findFiles('**/*', WORKSPACE_GLOB_EXCLUDE, 1000);
    const items = uris.map((uri) => ({
      label: vscode.workspace.asRelativePath(uri, false),
      description: uri.fsPath,
      uri
    }));

    const picked = await vscode.window.showQuickPick(items, {
      canPickMany: true,
      matchOnDescription: true,
      placeHolder: t('selectFilesPlaceholder')
    });

    if (!picked?.length) {
      return [];
    }

    const added: ContextFile[] = [];
    for (const item of picked) {
      added.push(await this.addUri(item.uri));
    }
    return added;
  }

  public async pickExternalFiles(): Promise<ContextFile[]> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: true,
      canSelectMany: true,
      openLabel: t('addToContextLabel')
    });

    if (!picked?.length) {
      return [];
    }

    const added: ContextFile[] = [];
    for (const uri of picked) {
      const stat = await vscode.workspace.fs.stat(uri);
      if (stat.type === vscode.FileType.Directory) {
        added.push(...(await this.addDirectory(uri)));
      } else {
        added.push(await this.addUri(uri));
      }
    }
    return added;
  }

  public async addPath(rawPath: string): Promise<ContextFile[]> {
    const uri = this.resolveInputPath(rawPath);
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type === vscode.FileType.Directory) {
      return this.addDirectory(uri);
    }
    return [await this.addUri(uri)];
  }

  public async addUri(uri: vscode.Uri): Promise<ContextFile> {
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type !== vscode.FileType.File) {
      throw new Error(t('notRegularFile', { path: uri.fsPath }));
    }

    const bytes = await vscode.workspace.fs.readFile(uri);
    const content = this.decodeText(bytes, uri);
    const languageId = await this.detectLanguageId(uri);
    // 依次短路：单文件闸 → 合计闸 → 文件数闸。判定对象是解码后的字符数 (T3)。
    this.ensureFileWithinLimit(content, uri);
    this.ensureTotalWithinLimit(content, uri);
    this.ensureContextHasRoom();
    const contextFile = this.createContextFile(uri, content, languageId);
    this.files.set(contextFile.uri, contextFile);
    return contextFile;
  }

  private async addDirectory(uri: vscode.Uri, depth = 0): Promise<ContextFile[]> {
    if (depth > 8) {
      return [];
    }

    const added: ContextFile[] = [];
    const entries = await vscode.workspace.fs.readDirectory(uri);
    entries.sort(([left], [right]) => left.localeCompare(right));

    for (const [name, fileType] of entries) {
      if (this.files.size >= this.getLimits().maxContextFiles) {
        break;
      }
      if (SKIPPED_DIRECTORY_NAMES.has(name)) {
        continue;
      }

      const childUri = vscode.Uri.joinPath(uri, name);
      try {
        if (fileType === vscode.FileType.Directory) {
          added.push(...(await this.addDirectory(childUri, depth + 1)));
        } else if (fileType === vscode.FileType.File) {
          added.push(await this.addUri(childUri));
        }
      } catch {
        // Skip unreadable, binary, or oversized files during directory import.
      }
    }

    return added;
  }

  private createContextFile(uri: vscode.Uri, content: string, languageId: string): ContextFile {
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(uri);
    return {
      id: uri.toString(),
      uri: uri.toString(),
      label: this.getLabel(uri),
      fsPath: uri.fsPath,
      languageId,
      content,
      sizeBytes: new TextEncoder().encode(content).byteLength,
      source: workspaceFolder ? 'workspace' : 'external'
    };
  }

  private async detectLanguageId(uri: vscode.Uri): Promise<string> {
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      return document.languageId;
    } catch {
      return 'plaintext';
    }
  }

  private decodeText(bytes: Uint8Array, uri: vscode.Uri): string {
    const prefix = bytes.subarray(0, Math.min(bytes.length, 4096));
    if (prefix.includes(0)) {
      throw new Error(t('appearsBinary', { label: this.getLabel(uri) }));
    }
    return this.decoder.decode(bytes);
  }

  /** 单文件闸：判定对象是解码后的字符数 (T3)，不是字节。 */
  private ensureFileWithinLimit(content: string, uri: vscode.Uri): void {
    const limits = this.getLimits();
    if (content.length > limits.fileChars) {
      throw new Error(t('largerThanLimit', {
        label: this.getLabel(uri),
        limit: `${limits.fileChars.toLocaleString('en-US')} 字符 / chars`
      }));
    }
  }

  /** 合计闸：超限必须拒绝并给出可读提示，不得静默丢弃。 */
  private ensureTotalWithinLimit(content: string, uri: vscode.Uri): void {
    const limits = this.getLimits();
    let total = content.length;
    for (const file of this.files.values()) {
      if (file.uri !== uri.toString()) {
        total += file.content.length;
      }
    }
    if (total > limits.totalChars) {
      const formatted = limits.totalChars.toLocaleString('en-US');
      throw new Error(getConfiguredKeepseekLanguage() === 'en'
        ? `Context files exceed the total limit of ${formatted} characters. Remove some files before adding more.`
        : `上下文文件合计超过上限 ${formatted} 字符，请先移除部分文件后再添加。`);
    }
  }

  private ensureContextHasRoom(): void {
    const limits = this.getLimits();
    if (this.files.size >= limits.maxContextFiles) {
      throw new Error(t('contextAlreadyFull', { count: limits.maxContextFiles }));
    }
  }

  private resolveInputPath(rawPath: string): vscode.Uri {
    const trimmed = rawPath.trim();
    if (!trimmed) {
      throw new Error(t('enterPath'));
    }

    const expanded = trimmed.replace(/^~(?=$|[/\\])/, os.homedir());
    if (path.isAbsolute(expanded)) {
      return vscode.Uri.file(expanded);
    }

    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri;
    if (!workspaceRoot) {
      return vscode.Uri.file(path.resolve(expanded));
    }

    return vscode.Uri.joinPath(workspaceRoot, ...expanded.split(/[\\/]+/).filter(Boolean));
  }

  private getLabel(uri: vscode.Uri): string {
    if (vscode.workspace.getWorkspaceFolder(uri)) {
      return vscode.workspace.asRelativePath(uri, false);
    }
    return uri.fsPath;
  }

  private getLimits(): ContextLimits {
    const base = this.readLimits();
    if (!this.inlineLimits) {
      return base;
    }
    // 已注入窗口派生阈值时以它为准；文件数仍是配置项。
    return {
      fileChars: this.inlineLimits.contextFileChars,
      totalChars: this.inlineLimits.contextTotalChars,
      maxContextFiles: base.maxContextFiles
    };
  }
}

function getConfiguredContextLimits(): ContextLimits {
  const config = vscode.workspace.getConfiguration(KEEPSEEK_CONFIGURATION_NAMESPACE);
  // maxFileBytes 只保留 IPC 体积语义（webview 拖入副本与图片），不再是上下文文件的阈值。
  const defaults = resolveReferenceInlineLimits();
  return {
    fileChars: defaults.contextFileChars,
    totalChars: defaults.contextTotalChars,
    maxContextFiles: config.get('maxContextFiles', 32)
  };
}

export { formatBytes } from '../shared/format';

function t(key: string, values?: Record<string, string | number>): string {
  return localize(getConfiguredKeepseekLanguage(), key, values);
}
