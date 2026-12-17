import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises';
import * as vscode from 'vscode';
import { sanitizeDroppedFileName } from '../context/textReferences';

export const DROPPED_FILE_REFERENCE_STORAGE_DIR = 'dropped-file-references';
/** Raw bytes per chunk accepted from the Webview. */
export const DROPPED_FILE_UPLOAD_CHUNK_MAX_BYTES = 256 * 1024;
export const DROPPED_FILE_UPLOAD_MAX_CHUNKS = 4_096;
export const DROPPED_FILE_UPLOAD_MAX_ACTIVE_PER_SESSION = 4;
export const DROPPED_FILE_UPLOAD_MAX_NAME_CHARS = 1_024;
export const DROPPED_FILE_UPLOAD_STALE_MS = 24 * 60 * 60 * 1_000;

const SESSION_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;
const MAX_BASE64_CHARS = Math.ceil(DROPPED_FILE_UPLOAD_CHUNK_MAX_BYTES / 3) * 4;
const TRANSIENT_FS_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);

export type DroppedFileUploadRejectReason =
  | 'too_large'
  | 'invalid_session'
  | 'storage_unavailable'
  | 'invalid_metadata'
  | 'too_many_uploads';

export type DroppedFileUploadFailureReason =
  | DroppedFileUploadRejectReason
  | 'invalid_upload'
  | 'invalid_offset'
  | 'invalid_chunk'
  | 'size_mismatch'
  | 'write_failed';

export interface DroppedFileUploadBeginInput {
  name: unknown;
  size: unknown;
  mimeType?: unknown;
  lastModified?: unknown;
  sessionId: unknown;
}

export type BeginDroppedFileUploadResult =
  | { ok: true; uploadId: string }
  | { ok: false; reason: DroppedFileUploadRejectReason };

export type AppendDroppedFileUploadResult =
  | { ok: true; nextOffset: number }
  | { ok: false; reason: DroppedFileUploadFailureReason };

export type FinishDroppedFileUploadResult =
  | { ok: true; uri: vscode.Uri; sessionId: string; fileName: string }
  | { ok: false; reason: DroppedFileUploadFailureReason };

export interface DroppedFileUploadManagerOptions {
  /** The upload stays bound to the conversation that started it. */
  isSessionActive?: (sessionId: string) => boolean;
  now?: () => number;
  staleAgeMs?: number;
}

interface UploadState {
  uploadId: string;
  sessionId: string;
  fileName: string;
  declaredSize: number;
  uploadDirUri: vscode.Uri;
  partUri: vscode.Uri;
  finalUri: vscode.Uri;
  handle?: Awaited<ReturnType<typeof open>>;
  bytesWritten: number;
  chunks: number;
  createdAt: number;
}

/**
 * Session-scoped chunked staging for path-less drops.
 *
 * The Webview only ever sees an upload id and the next offset; no body bytes,
 * staging path or file name are logged or echoed back. The staging root is
 * always inside the extension's own storage and can never become a read root:
 * only the completed regular file receives an exact-file grant.
 */
export class DroppedFileUploadManager {
  private readonly uploads = new Map<string, UploadState>();
  private readonly now: () => number;
  private readonly staleAgeMs: number;

  public constructor(
    private readonly globalStorageUri: vscode.Uri,
    private readonly options: DroppedFileUploadManagerOptions = {}
  ) {
    this.now = options.now ?? (() => Date.now());
    this.staleAgeMs = options.staleAgeMs ?? DROPPED_FILE_UPLOAD_STALE_MS;
  }

  public async begin(input: DroppedFileUploadBeginInput, maxBytes: number): Promise<BeginDroppedFileUploadResult> {
    if (typeof input.sessionId !== 'string' || !SESSION_KEY_PATTERN.test(input.sessionId)) {
      return { ok: false, reason: 'invalid_session' };
    }
    if (!this.sessionActive(input.sessionId)) {
      return { ok: false, reason: 'invalid_session' };
    }
    if (typeof input.name !== 'string' || !input.name.trim()
      || input.name.length > DROPPED_FILE_UPLOAD_MAX_NAME_CHARS) {
      return { ok: false, reason: 'invalid_metadata' };
    }
    if (typeof input.size !== 'number' || !Number.isSafeInteger(input.size) || input.size < 0) {
      return { ok: false, reason: 'invalid_metadata' };
    }
    if (input.mimeType !== undefined
      && (typeof input.mimeType !== 'string' || input.mimeType.length > DROPPED_FILE_UPLOAD_MAX_NAME_CHARS)) {
      return { ok: false, reason: 'invalid_metadata' };
    }
    if (input.lastModified !== undefined
      && (typeof input.lastModified !== 'number' || !Number.isFinite(input.lastModified) || input.lastModified < 0)) {
      return { ok: false, reason: 'invalid_metadata' };
    }
    if (input.size > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
    if (this.globalStorageUri.scheme !== 'file') {
      return { ok: false, reason: 'storage_unavailable' };
    }
    if (this.activeCountForSession(input.sessionId) >= DROPPED_FILE_UPLOAD_MAX_ACTIVE_PER_SESSION) {
      return { ok: false, reason: 'too_many_uploads' };
    }

    const uploadId = randomUUID();
    const fileName = sanitizeDroppedFileName(input.name);
    const uploadDirUri = vscode.Uri.joinPath(
      this.globalStorageUri,
      DROPPED_FILE_REFERENCE_STORAGE_DIR,
      input.sessionId,
      uploadId
    );
    const partUri = vscode.Uri.joinPath(uploadDirUri, `${fileName}.part`);
    const finalUri = vscode.Uri.joinPath(uploadDirUri, fileName);
    try {
      await mkdir(uploadDirUri.fsPath, { recursive: true });
      const handle = await open(partUri.fsPath, 'wx', 0o600);
      this.uploads.set(uploadId, {
        uploadId,
        sessionId: input.sessionId,
        fileName,
        declaredSize: input.size,
        uploadDirUri,
        partUri,
        finalUri,
        handle,
        bytesWritten: 0,
        chunks: 0,
        createdAt: this.now()
      });
      return { ok: true, uploadId };
    } catch {
      await rm(uploadDirUri.fsPath, { recursive: true, force: true }).catch(() => undefined);
      return { ok: false, reason: 'storage_unavailable' };
    }
  }

  public async append(uploadId: string, offset: unknown, dataBase64: unknown): Promise<AppendDroppedFileUploadResult> {
    const state = this.uploads.get(uploadId);
    if (!state) {
      return { ok: false, reason: 'invalid_upload' };
    }
    if (!this.sessionActive(state.sessionId)) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_session' };
    }
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset !== state.bytesWritten) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_offset' };
    }
    if (typeof dataBase64 !== 'string' || !dataBase64.length
      || dataBase64.length > MAX_BASE64_CHARS || dataBase64.length % 4 !== 0
      || !BASE64_PATTERN.test(dataBase64)) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_chunk' };
    }
    const padding = dataBase64.endsWith('==') ? 2 : dataBase64.endsWith('=') ? 1 : 0;
    const decodedLength = dataBase64.length / 4 * 3 - padding;
    if (decodedLength <= 0 || decodedLength > DROPPED_FILE_UPLOAD_CHUNK_MAX_BYTES
      || state.chunks + 1 > DROPPED_FILE_UPLOAD_MAX_CHUNKS) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_chunk' };
    }
    const bytes = Buffer.from(dataBase64, 'base64');
    if (bytes.byteLength !== decodedLength) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_chunk' };
    }
    if (state.bytesWritten + bytes.byteLength > state.declaredSize) {
      await this.abort(uploadId);
      return { ok: false, reason: 'size_mismatch' };
    }
    try {
      if (!state.handle) {
        throw new Error('upload handle is closed');
      }
      const result = await state.handle.write(bytes, 0, bytes.byteLength, state.bytesWritten);
      if (result.bytesWritten !== bytes.byteLength) {
        throw new Error('short write');
      }
    } catch {
      await this.abort(uploadId);
      return { ok: false, reason: 'write_failed' };
    }
    state.bytesWritten += bytes.byteLength;
    state.chunks += 1;
    return { ok: true, nextOffset: state.bytesWritten };
  }

  public async finish(uploadId: string): Promise<FinishDroppedFileUploadResult> {
    const state = this.uploads.get(uploadId);
    if (!state) {
      return { ok: false, reason: 'invalid_upload' };
    }
    if (!this.sessionActive(state.sessionId)) {
      await this.abort(uploadId);
      return { ok: false, reason: 'invalid_session' };
    }
    if (state.bytesWritten !== state.declaredSize) {
      await this.abort(uploadId);
      return { ok: false, reason: 'size_mismatch' };
    }
    await this.closeHandle(state);
    try {
      const partInfo = await stat(state.partUri.fsPath);
      if (!partInfo.isFile() || partInfo.size !== state.declaredSize) {
        await this.abort(uploadId);
        return { ok: false, reason: 'size_mismatch' };
      }
      let finalExists = false;
      try {
        await lstat(state.finalUri.fsPath);
        finalExists = true;
      } catch {
        finalExists = false;
      }
      if (finalExists) {
        await this.abort(uploadId);
        return { ok: false, reason: 'write_failed' };
      }
      await this.renameWithRetry(state.partUri.fsPath, state.finalUri.fsPath);
    } catch (error) {
      if (isTransientFsError(error)) {
        // Keep the bytes for the startup sweep rather than treating a Windows
        // sharing violation as corruption. The upload itself still fails.
        await this.releaseState(uploadId, state, false);
        return { ok: false, reason: 'write_failed' };
      }
      await this.abort(uploadId);
      return { ok: false, reason: 'write_failed' };
    }
    this.uploads.delete(uploadId);
    return { ok: true, uri: state.finalUri, sessionId: state.sessionId, fileName: state.fileName };
  }

  public async abort(uploadId: string): Promise<void> {
    const state = this.uploads.get(uploadId);
    if (!state) return;
    await this.releaseState(uploadId, state, true);
  }

  public async abortSession(sessionId: string): Promise<void> {
    for (const [uploadId, state] of [...this.uploads]) {
      if (state.sessionId === sessionId) {
        await this.releaseState(uploadId, state, true);
      }
    }
  }

  /** A conversation switch must not let an upload complete into another one. */
  public async abortOtherSessions(activeSessionId: string): Promise<void> {
    for (const [uploadId, state] of [...this.uploads]) {
      if (state.sessionId !== activeSessionId) {
        await this.releaseState(uploadId, state, true);
      }
    }
  }

  /**
   * Removes unfinished `.part` upload directories older than the stale age.
   * Temporary filesystem errors are left for the next startup, never retried
   * inside a foreground flow and never reported as data corruption.
   */
  public async cleanupStale(maxAgeMs = this.staleAgeMs): Promise<void> {
    if (this.globalStorageUri.scheme !== 'file') return;
    const root = vscode.Uri.joinPath(this.globalStorageUri, DROPPED_FILE_REFERENCE_STORAGE_DIR);
    let sessions: import('node:fs').Dirent[];
    try {
      sessions = await readdir(root.fsPath, { withFileTypes: true });
    } catch {
      return;
    }
    const cutoff = this.now() - maxAgeMs;
    for (const session of sessions) {
      if (!session.isDirectory()) continue;
      const sessionUri = vscode.Uri.joinPath(root, session.name);
      let uploads: import('node:fs').Dirent[];
      try {
        uploads = await readdir(sessionUri.fsPath, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const upload of uploads) {
        if (!upload.isDirectory() || this.uploads.has(upload.name)) continue;
        const uploadUri = vscode.Uri.joinPath(sessionUri, upload.name);
        let entries: import('node:fs').Dirent[];
        try {
          entries = await readdir(uploadUri.fsPath, { withFileTypes: true });
        } catch {
          continue;
        }
        const parts = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.part'));
        if (!parts.length) continue;
        let newestPart = 0;
        try {
          for (const part of parts) {
            const info = await lstat(vscode.Uri.joinPath(uploadUri, part.name).fsPath);
            newestPart = Math.max(newestPart, info.mtimeMs);
          }
        } catch {
          continue;
        }
        if (newestPart > cutoff) continue;
        await rm(uploadUri.fsPath, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  private sessionActive(sessionId: string): boolean {
    return this.options.isSessionActive ? this.options.isSessionActive(sessionId) : true;
  }

  private activeCountForSession(sessionId: string): number {
    let count = 0;
    for (const state of this.uploads.values()) {
      if (state.sessionId === sessionId) count += 1;
    }
    return count;
  }

  private async closeHandle(state: UploadState): Promise<void> {
    const handle = state.handle;
    state.handle = undefined;
    if (!handle) return;
    try {
      await handle.close();
    } catch {
      // Closing is best effort; the stale sweep removes leftovers on Windows.
    }
  }

  private async releaseState(uploadId: string, state: UploadState, removeDirectory: boolean): Promise<void> {
    this.uploads.delete(uploadId);
    await this.closeHandle(state);
    if (removeDirectory) {
      await rm(state.uploadDirUri.fsPath, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async renameWithRetry(source: string, target: string): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        await rename(source, target);
        return;
      } catch (error) {
        lastError = error;
        if (!isTransientFsError(error) || attempt === 3) {
          throw error;
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
    throw lastError;
  }
}

function isTransientFsError(error: unknown): boolean {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && TRANSIENT_FS_CODES.has(code);
}
