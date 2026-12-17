import { createReadStream } from 'node:fs';
import * as vscode from 'vscode';
import type { KeepseekLanguage } from '../../shared/i18n';
import { isReadableTextContent } from '../../shared/textFileGuards';

const STREAM_CHUNK_BYTES = 64 * 1024;
const BINARY_PREFIX_BYTES = 4096;
const READABILITY_SAMPLE_CHARS = 8192;

export type BoundedTextFileErrorCode = 'not_file' | 'binary' | 'unreadable' | 'too_large';

/** A bounded reader failure that callers translate into a pointer or tool error. */
export class BoundedTextFileError extends Error {
  public constructor(public readonly code: BoundedTextFileErrorCode, message: string) {
    super(message);
    this.name = 'BoundedTextFileError';
  }
}

export interface StreamTextFileOptions {
  /** Label shown in readable errors; must not include staging internals. */
  label: string;
  language: KeepseekLanguage;
  /**
   * Upper bound for a non-`file:` provider fallback. Local files always
   * stream, so only provider resources use this safety limit.
   */
  maxReadBytes?: number;
  /** Hard byte cap for a local stream; reading stops early when it is reached. */
  maxStreamBytes?: number;
  signal?: AbortSignal;
}

export interface StreamTextFileResult {
  /** Lines emitted to the visitor (an early stop reports only what it saw). */
  totalLines: number;
  stoppedEarly: boolean;
}

/**
 * Streams a text file's logical lines without loading the whole file.
 *
 * Handles UTF-8 chunk boundaries, a leading BOM, CRLF, LF and lone CR
 * identically on every platform. The visitor may return `false` to stop early;
 * that is how reference expansion rejects an oversized file after its first
 * threshold-crossing line instead of reading the rest.
 */
export async function streamTextFileLines(
  uri: vscode.Uri,
  options: StreamTextFileOptions,
  visitor: (line: string, lineNumber: number) => boolean | void
): Promise<StreamTextFileResult> {
  let lineNumber = 0;
  let stoppedEarly = false;
  let carry = '';
  let pendingCarriageReturn = false;
  let readabilitySample = '';

  const emit = (line: string): boolean => {
    lineNumber += 1;
    if (visitor(line, lineNumber) === false) {
      stoppedEarly = true;
      return false;
    }
    return true;
  };

  const processText = (value: string): boolean => {
    if (!value) {
      return true;
    }
    let text = value;
    if (pendingCarriageReturn) {
      if (text.startsWith('\n')) {
        text = text.slice(1);
      }
      text = `\n${text}`;
      pendingCarriageReturn = false;
    }
    if (text.endsWith('\r')) {
      pendingCarriageReturn = true;
      text = text.slice(0, -1);
    }
    const normalized = text.replace(/\r\n/gu, '\n').replace(/\r/gu, '\n');
    const parts = `${carry}${normalized}`.split('\n');
    carry = parts.pop() ?? '';
    for (const line of parts) {
      if (!emit(line)) {
        return false;
      }
    }
    return true;
  };

  const finishText = (): void => {
    if (stoppedEarly) {
      return;
    }
    if (pendingCarriageReturn) {
      if (!emit(carry)) {
        return;
      }
      carry = '';
    }
    emit(carry);
  };

  const assertReadable = (): void => {
    if (!isReadableTextContent(readabilitySample)) {
      throw new BoundedTextFileError('unreadable', errorText('unreadable', options));
    }
  };

  if (uri.scheme === 'file') {
    const decoder = new TextDecoder('utf-8', { fatal: false });
    let prefix: Uint8Array<ArrayBufferLike> = new Uint8Array(0);
    let bytesRead = 0;
    for await (const chunk of createReadStream(uri.fsPath, { highWaterMark: STREAM_CHUNK_BYTES })) {
      if (options.signal?.aborted) {
        throw abortError(options.language);
      }
      const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : new Uint8Array(chunk);
      bytesRead += bytes.byteLength;
      if (options.maxStreamBytes !== undefined && bytesRead > options.maxStreamBytes) {
        stoppedEarly = true;
        break;
      }
      prefix = appendPrefixBytes(prefix, bytes, BINARY_PREFIX_BYTES);
      if (prefix.includes(0)) {
        throw new BoundedTextFileError('binary', errorText('binary', options));
      }
      const decoded = decoder.decode(bytes, { stream: true });
      if (readabilitySample.length < READABILITY_SAMPLE_CHARS) {
        readabilitySample = `${readabilitySample}${decoded}`.slice(0, READABILITY_SAMPLE_CHARS);
      }
      if (!processText(decoded)) {
        break;
      }
    }
    if (!stoppedEarly) {
      const finalText = decoder.decode();
      if (readabilitySample.length < READABILITY_SAMPLE_CHARS) {
        readabilitySample = `${readabilitySample}${finalText}`.slice(0, READABILITY_SAMPLE_CHARS);
      }
      processText(finalText);
      finishText();
      assertReadable();
    }
    return { totalLines: lineNumber, stoppedEarly };
  }

  const stat = await vscode.workspace.fs.stat(uri);
  if (stat.type !== vscode.FileType.File) {
    throw new BoundedTextFileError('not_file', errorText('not_file', options));
  }
  if (options.maxReadBytes !== undefined && stat.size > options.maxReadBytes) {
    throw new BoundedTextFileError('too_large', errorText('too_large', options));
  }
  const bytes = await vscode.workspace.fs.readFile(uri);
  if (options.signal?.aborted) {
    throw abortError(options.language);
  }
  if (options.maxReadBytes !== undefined && bytes.byteLength > options.maxReadBytes) {
    throw new BoundedTextFileError('too_large', errorText('too_large', options));
  }
  if (bytes.subarray(0, Math.min(bytes.byteLength, BINARY_PREFIX_BYTES)).includes(0)) {
    throw new BoundedTextFileError('binary', errorText('binary', options));
  }
  const decoded = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  readabilitySample = decoded.slice(0, READABILITY_SAMPLE_CHARS);
  processText(decoded);
  finishText();
  assertReadable();
  return { totalLines: lineNumber, stoppedEarly };
}

/** Local-file line range extraction with byte-bounded content. */
export interface BoundedLineRange {
  content: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  truncated: boolean;
  hasMore: boolean;
  nextStartLine?: number;
}

export interface BoundedLineRangeOptions extends StreamTextFileOptions {
  startLine: number;
  endLine: number;
  maxBytes: number;
}

/**
 * Reads a 1-based inclusive line range with a UTF-8 byte cap. Only the requested
 * range is retained; the scan counts the total line count without keeping the
 * rest of the file in memory.
 */
export async function readBoundedLineRange(
  uri: vscode.Uri,
  options: BoundedLineRangeOptions
): Promise<BoundedLineRange> {
  const encoder = new TextEncoder();
  let content = '';
  let bytesUsed = 0;
  let lastIncludedLine = 0;
  let includedLines = 0;
  let truncated = false;
  const stream = await streamTextFileLines(uri, options, (line, lineNumber) => {
    if (lineNumber < options.startLine || lineNumber > options.endLine || truncated) {
      return;
    }
    const nextText = `${includedLines ? '\n' : ''}${line}`;
    const nextBytes = encoder.encode(nextText).byteLength;
    if (bytesUsed + nextBytes <= options.maxBytes) {
      content += nextText;
      bytesUsed += nextBytes;
      lastIncludedLine = lineNumber;
      includedLines += 1;
      return;
    }
    const remainingBytes = options.maxBytes - bytesUsed;
    if (remainingBytes > 0) {
      const partial = truncateToUtf8Bytes(nextText, remainingBytes, encoder);
      content += partial;
      bytesUsed += encoder.encode(partial).byteLength;
      lastIncludedLine = lineNumber;
      includedLines += 1;
    }
    truncated = true;
  });
  const totalLines = Math.max(1, stream.totalLines);
  const endLine = lastIncludedLine || Math.min(options.endLine, Math.max(options.startLine, totalLines));
  return {
    content,
    startLine: options.startLine,
    endLine,
    totalLines,
    truncated,
    hasMore: endLine < totalLines,
    nextStartLine: endLine < totalLines ? (truncated ? endLine : endLine + 1) : undefined
  };
}

function appendPrefixBytes(
  left: Uint8Array<ArrayBufferLike>,
  right: Uint8Array<ArrayBufferLike>,
  limit: number
): Uint8Array<ArrayBufferLike> {
  if (left.length >= limit) {
    return left;
  }
  const next = right.subarray(0, Math.min(limit - left.length, right.length));
  const combined = new Uint8Array(left.length + next.length);
  combined.set(left, 0);
  combined.set(next, left.length);
  return combined;
}

function truncateToUtf8Bytes(value: string, maxBytes: number, encoder: { encode(input?: string): Uint8Array }): string {
  if (maxBytes <= 0) {
    return '';
  }
  let low = 0;
  let high = value.length;
  let best = '';
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    let candidate = value.slice(0, middle);
    if (middle > 0 && middle < value.length) {
      const last = value.charCodeAt(middle - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        candidate = value.slice(0, middle - 1);
      }
    }
    if (encoder.encode(candidate).byteLength <= maxBytes) {
      best = candidate;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return best;
}

function errorText(
  code: BoundedTextFileErrorCode,
  options: StreamTextFileOptions
): string {
  const english = options.language === 'en';
  switch (code) {
    case 'not_file':
      return english
        ? 'The requested path is not a regular file.'
        : '请求的路径不是普通文件。';
    case 'binary':
      return english
        ? `${options.label} appears to be binary and was not read.`
        : `${options.label} 看起来是二进制文件，已跳过读取。`;
    case 'unreadable':
      return english
        ? `${options.label} does not look like readable text.`
        : `${options.label} 看起来不是可读文本。`;
    case 'too_large':
      return english
        ? `${options.label} exceeds the safe read limit for this resource.`
        : `${options.label} 超过该资源的安全读取上限。`;
  }
}

function abortError(language: KeepseekLanguage): Error {
  return new Error(language === 'en' ? 'Text read was stopped.' : '文本读取已停止。');
}
