import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import * as vscode from 'vscode';
import {
  getConfiguredBrowserAttachEndpoint,
  getConfiguredBrowserExecutablePath,
  getConfiguredBrowserIdleCloseSeconds,
  getConfiguredBrowserMaxReadChars,
  getConfiguredBrowserNavigationTimeoutMs
} from '../../shared/config';
import type { KeepseekLanguage } from '../../shared/i18n';
import { terminateProcessTree } from '../../runs/draftRunExecutor';

/** Storage subdirectory of the shared browser profile, under extension globalStorage. */
export const BROWSER_PROFILE_STORAGE_DIR = 'managed-browser-profile';
/** Result source tag: a page read here never came from the workspace or a shell. */
export const MANAGED_BROWSER_SOURCE = 'managed_browser';

const MAX_URL_CHARS = 4_096;
const CDP_HTTP_TIMEOUT_MS = 5_000;
const CDP_CONNECT_TIMEOUT_MS = 10_000;
const DEVTOOLS_ACTIVE_PORT_TIMEOUT_MS = 20_000;
const DEVTOOLS_ACTIVE_PORT_POLL_MS = 120;
const POST_LOAD_POLL_BUDGET_MS = 10_000;
const POST_LOAD_POLL_INTERVAL_MS = 200;
const MAX_HTTP_RESPONSE_BYTES = 1_048_576;
const MIN_MAX_READ_CHARS = 200;
const MAX_REASON_CHARS = 240;
/** Largest DevTools frame this client accepts; a page read stays far below it. */
const MAX_DEVTOOLS_FRAME_BYTES = 16 * 1024 * 1024;
/** RFC 6455 handshake GUID, used only to verify the accept header. */
const WS_ACCEPT_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export type BrowserErrorCode =
  | 'browser_not_started'
  | 'browser_launch_denied'
  | 'browser_unavailable'
  | 'browser_error'
  | 'browser_url_rejected'
  | 'handoff_cancelled';

export class BrowserToolError extends Error {
  public constructor(public readonly code: BrowserErrorCode, message: string) {
    super(message);
    this.name = 'BrowserToolError';
  }
}

export interface BrowserTabInfo {
  id: string;
  title: string;
  url: string;
}

interface BrowserPageTarget extends BrowserTabInfo {
  webSocketDebuggerUrl: string;
}

export interface BrowserOpenResult {
  tabId: string;
  requestedUrl: string;
  url: string;
  title: string;
  loaded: boolean;
}

export interface BrowserReadResult {
  tabId: string;
  title: string;
  url: string;
  offset: number;
  maxChars: number;
  documentChars: number;
  returnedChars: number;
  hasMore: boolean;
  nextOffset?: number;
  content: string;
}

/**
 * Launch authority for the managed browser. The rule lives in the host's
 * approval callback and never in the Webview or the tool schema.
 */
export interface BrowserLaunchAuthorizationRequest {
  language: KeepseekLanguage;
  /** Present only when the host attaches to a configured loopback endpoint. */
  endpoint?: string;
  signal?: AbortSignal;
}

export type BrowserLaunchDecision =
  | { allowed: true }
  | { allowed: false; code: 'browser_not_started' | 'browser_launch_denied' };

export type BrowserLaunchAuthorizer = (
  input: BrowserLaunchAuthorizationRequest
) => Promise<BrowserLaunchDecision>;

export interface ManagedBrowserHostOptions {
  /** Absolute profile directory under the extension's globalStorage. */
  profileDirectory: string;
}

/**
 * URL guard for pages the model may navigate to. Only http: and https: are
 * acceptable; script, local-file, data, blob and browser-internal schemes are
 * rejected before any process or CDP call.
 */
export function inspectBrowserPageUrl(raw: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'A browser page URL is required.' };
  }
  if (trimmed.length > MAX_URL_CHARS) {
    return { ok: false, error: `The URL exceeds ${MAX_URL_CHARS} characters.` };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'The URL is not an absolute http(s) URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `Only http: and https: URLs are accepted in the managed browser; ${parsed.protocol} is rejected.`
    };
  }
  if (!parsed.hostname) {
    return { ok: false, error: 'The URL has no host.' };
  }
  return { ok: true, url: parsed.toString() };
}

export function isLoopbackHost(hostname: string): boolean {
  const normalized = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/gu, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/** Only a loopback http(s) endpoint with no credentials can carry CDP. */
function normalizeAttachEndpoint(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new BrowserToolError('browser_error', 'The configured browser attach endpoint is not a valid URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BrowserToolError('browser_error', 'The configured browser attach endpoint must be an http(s) loopback URL.');
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new BrowserToolError('browser_error', 'The configured browser attach endpoint must be a loopback address; a non-loopback endpoint is refused.');
  }
  if (parsed.username || parsed.password) {
    throw new BrowserToolError('browser_error', 'The configured browser attach endpoint must not carry credentials.');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

function validateLoopbackDebuggerUrl(raw: string): void {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new BrowserToolError('browser_error', 'The managed browser returned an unreadable debugger URL.');
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new BrowserToolError('browser_error', 'The managed browser returned a debugger URL with an unsupported scheme.');
  }
  if (!isLoopbackHost(parsed.hostname)) {
    throw new BrowserToolError('browser_error', 'The managed browser returned a non-loopback debugger URL; the connection is refused.');
  }
}

/**
 * The only two expressions the host ever evaluates through Runtime.evaluate.
 * Each reads the document state, title, URL or body text; neither touches
 * cookies, storage or any script supplied by the model.
 */
const PAGE_STATE_EXPRESSION = `(() => {
  const d = document;
  return {
    readyState: typeof d.readyState === 'string' ? d.readyState : '',
    title: typeof d.title === 'string' ? d.title : '',
    url: d.location ? String(d.location.href) : ''
  };
})()`;

const PAGE_TEXT_EXPRESSION = `(() => {
  const d = document;
  const body = d.body;
  const text = body && typeof body.innerText === 'string' ? body.innerText : '';
  return {
    readyState: typeof d.readyState === 'string' ? d.readyState : '',
    title: typeof d.title === 'string' ? d.title : '',
    url: d.location ? String(d.location.href) : '',
    text
  };
})()`;

const FIXED_HOST_EXPRESSIONS: ReadonlySet<string> = new Set([PAGE_STATE_EXPRESSION, PAGE_TEXT_EXPRESSION]);

type DevToolsFrame = { fin: boolean; opcode: number; payload: Buffer };

/** Frame opcodes this client distinguishes; everything else is ignored. */
const WS_CONTINUATION_FRAME = 0x0;
const WS_TEXT_FRAME = 0x1;
const WS_BINARY_FRAME = 0x2;
const WS_CLOSE_FRAME = 0x8;
const WS_PING_FRAME = 0x9;
const WS_PONG_FRAME = 0xa;

interface DevToolsSocketListener {
  onMessage(text: string): void;
  onClose(): void;
}

/**
 * Minimal RFC 6455 client for one loopback DevTools socket.
 *
 * The Extension Host replaces `globalThis.fetch` and `globalThis.WebSocket`
 * with wrappers that can leave a connection pending without ever firing an
 * open, error or close event, so this file never uses a global WebSocket. The
 * handshake runs over `node:http` instead, so the whole round trip stays in
 * this process and every deadline remains real.
 */
class LoopbackDevToolsSocket {
  private readonly socket: Duplex;
  private readonly head: Buffer;
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  private listener?: DevToolsSocketListener;
  private closeSeen = false;
  private released = false;

  private constructor(socket: Duplex, head: Buffer) {
    this.socket = socket;
    this.head = head;
    socket.on('close', () => this.notifyClose());
    socket.on('error', () => this.notifyClose());
  }

  /**
   * Handshake against IPv4 loopback with the port the browser reported.
   * `/json/list` often answers `localhost` while the process listens only on
   * the `--remote-debugging-address` it was started with, so the host name in
   * the debugger URL is never dialed. No Origin header is sent: DevTools only
   * refuses an origin it was told to allow, and the browser is never started
   * with `--remote-allow-origins`.
   */
  public static connect(wsUrl: string, timeoutMs: number): Promise<LoopbackDevToolsSocket> {
    let parsed: URL;
    try {
      parsed = new URL(wsUrl);
    } catch {
      return Promise.reject(new BrowserToolError('browser_error', 'The managed browser returned an unreadable debugger URL.'));
    }
    if (parsed.protocol !== 'ws:') {
      return Promise.reject(new BrowserToolError('browser_error', 'The managed browser returned a debugger URL with an unsupported scheme.'));
    }
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      return Promise.reject(new BrowserToolError('browser_error', 'The managed browser returned a debugger URL without a loopback port.'));
    }
    const requestPath = `${parsed.pathname || '/'}${parsed.search}`;
    const key = randomBytes(16).toString('base64');
    // SHA-1 and this GUID are what RFC 6455 prescribes for the accept value;
    // they verify the handshake, not a security decision.
    const expectedAccept = createHash('sha1').update(`${key}${WS_ACCEPT_GUID}`).digest('base64');
    const timeout = Math.max(500, timeoutMs);
    return new Promise<LoopbackDevToolsSocket>((resolve, reject) => {
      let settled = false;
      const request = httpRequest({
        host: '127.0.0.1',
        port,
        path: requestPath,
        method: 'GET',
        timeout,
        headers: {
          Connection: 'Upgrade',
          Upgrade: 'websocket',
          'Sec-WebSocket-Version': '13',
          'Sec-WebSocket-Key': key
        }
      });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        request.destroy();
        reject(new BrowserToolError('browser_error', 'Timed out connecting to the local DevTools endpoint.'));
      }, timeout);
      const fail = (message: string): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.destroy();
        reject(new BrowserToolError('browser_error', message));
      };
      request.on('upgrade', (response, socket, head) => {
        if (settled) {
          socket.destroy();
          return;
        }
        const accept = response.headers['sec-websocket-accept'];
        if ((response.statusCode ?? 0) !== 101 || typeof accept !== 'string' || accept.trim() !== expectedAccept) {
          socket.destroy();
          fail('The local DevTools endpoint refused the WebSocket upgrade.');
          return;
        }
        settled = true;
        clearTimeout(timer);
        // The live DevTools socket must not inherit the handshake deadline.
        socket.setTimeout(0);
        resolve(new LoopbackDevToolsSocket(socket, head));
      });
      request.on('response', (response) => {
        response.resume();
        fail(`The local DevTools endpoint answered HTTP ${response.statusCode ?? 0} instead of upgrading the WebSocket.`);
      });
      request.on('timeout', () => fail('Timed out connecting to the local DevTools endpoint.'));
      request.on('error', (error) => fail(`The local DevTools connection failed: ${describeError(error)}`));
      request.end();
    });
  }

  public bind(listener: DevToolsSocketListener): void {
    this.listener = listener;
    this.socket.on('data', (chunk: Buffer) => this.appendChunk(chunk));
    if (this.head.length) this.appendChunk(this.head);
    if (this.closeSeen) listener.onClose();
  }

  public send(text: string): void {
    if (this.closeSeen || this.socket.destroyed) throw new Error('The local DevTools connection is closed.');
    this.writeFrame(WS_TEXT_FRAME, Buffer.from(text, 'utf8'));
  }

  public close(): void {
    if (this.released) return;
    this.released = true;
    try {
      this.writeFrame(WS_CLOSE_FRAME, Buffer.alloc(0));
    } catch {
      /* The socket is already gone. */
    }
    try {
      this.socket.destroy();
    } catch {
      /* The socket is already gone. */
    }
    this.notifyClose();
  }

  private notifyClose(): void {
    if (this.closeSeen) return;
    this.closeSeen = true;
    this.listener?.onClose();
  }

  private appendChunk(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : Buffer.from(chunk);
    this.drainFrames();
  }

  private drainFrames(): void {
    for (;;) {
      if (this.closeSeen) return;
      const frame = this.readFrame();
      if (!frame) return;
      this.handleFrame(frame);
    }
  }

  private readFrame(): DevToolsFrame | undefined {
    const buffer = this.buffer;
    if (buffer.length < 2) return undefined;
    const first = buffer[0];
    const second = buffer[1];
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buffer.length < 4) return undefined;
      length = buffer.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buffer.length < 10) return undefined;
      length = Number(buffer.readBigUInt64BE(2));
      offset = 10;
    }
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_DEVTOOLS_FRAME_BYTES) {
      // A frame outside the local size bound ends the socket instead of
      // leaving the client waiting for bytes it will never accept.
      this.close();
      return undefined;
    }
    let mask: Buffer | undefined;
    if (masked) {
      if (buffer.length < offset + 4) return undefined;
      mask = buffer.subarray(offset, offset + 4);
      offset += 4;
    }
    if (buffer.length < offset + length) return undefined;
    const payload = Buffer.from(buffer.subarray(offset, offset + length));
    if (mask) {
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] ^= mask[index % 4];
      }
    }
    this.buffer = buffer.subarray(offset + length);
    return { fin: (first & 0x80) !== 0, opcode: first & 0x0f, payload };
  }

  private handleFrame(frame: DevToolsFrame): void {
    switch (frame.opcode) {
      case WS_CONTINUATION_FRAME:
        if (!this.fragmentOpcode) return;
        this.fragments.push(frame.payload);
        if (frame.fin) this.flushFragments();
        return;
      case WS_TEXT_FRAME:
      case WS_BINARY_FRAME:
        this.fragments = [frame.payload];
        this.fragmentOpcode = frame.opcode;
        if (frame.fin) this.flushFragments();
        return;
      case WS_PING_FRAME:
        this.writeFrame(WS_PONG_FRAME, frame.payload);
        return;
      case WS_CLOSE_FRAME:
        this.close();
        return;
      default:
        // Pongs and reserved opcodes carry nothing this client reads.
        return;
    }
  }

  private flushFragments(): void {
    const opcode = this.fragmentOpcode;
    const payload = Buffer.concat(this.fragments);
    this.fragments = [];
    this.fragmentOpcode = 0;
    // Only text frames carry CDP payloads; binary messages are ignored.
    if (opcode !== WS_TEXT_FRAME) return;
    this.listener?.onMessage(payload.toString('utf8'));
  }

  private writeFrame(opcode: number, payload: Buffer): void {
    if (this.socket.destroyed || !this.socket.writable) return;
    const length = payload.length;
    let header: Buffer;
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, 0x80 | length]);
    } else if (length <= 0xffff) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 0x80 | 127;
      header.writeBigUInt64BE(BigInt(length), 2);
    }
    const mask = randomBytes(4);
    const masked = Buffer.allocUnsafe(length);
    for (let index = 0; index < length; index += 1) {
      masked[index] = payload[index] ^ mask[index % 4];
    }
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
}

interface PendingCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One JSON-RPC session with a single page target's local DevTools socket. */
class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
  private closed = false;

  private constructor(private readonly socket: LoopbackDevToolsSocket) {
    socket.bind({
      onMessage: (text) => this.handleMessage(text),
      onClose: () => this.handleClose()
    });
  }

  public static async connect(wsUrl: string, timeoutMs: number): Promise<CdpConnection> {
    // A debugger URL outside loopback is refused before any socket is dialed.
    validateLoopbackDebuggerUrl(wsUrl);
    const socket = await LoopbackDevToolsSocket.connect(wsUrl, timeoutMs);
    return new CdpConnection(socket);
  }

  public on(method: string, listener: (params: Record<string, unknown>) => void): void {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(listener);
  }

  public send(method: string, params: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    if (this.closed) {
      return Promise.reject(new BrowserToolError('browser_error', 'The local DevTools connection is closed.'));
    }
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        reject(new BrowserToolError('browser_error', `The browser page did not respond to ${method} in time.`));
      }, Math.max(500, timeoutMs));
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new BrowserToolError('browser_error', `Could not send ${method}: ${describeError(error)}`));
      }
    });
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending('The local DevTools connection was closed.');
    try {
      this.socket.close();
    } catch {
      /* The socket is already closed. */
    }
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.rejectPending('The local DevTools connection closed unexpectedly.');
  }

  private rejectPending(message: string): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new BrowserToolError('browser_error', message));
    }
    this.pending.clear();
  }

  private handleMessage(text: string): void {
    if (!text) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    if (typeof record.id === 'number') {
      const entry = this.pending.get(record.id);
      if (!entry) return;
      this.pending.delete(record.id);
      clearTimeout(entry.timer);
      const error = record.error && typeof record.error === 'object' && !Array.isArray(record.error)
        ? record.error as Record<string, unknown>
        : undefined;
      if (error) {
        entry.reject(new BrowserToolError('browser_error', `DevTools error: ${String(error.message ?? 'unknown')}`));
        return;
      }
      entry.resolve(record.result && typeof record.result === 'object' && !Array.isArray(record.result)
        ? record.result as Record<string, unknown>
        : {});
      return;
    }
    if (typeof record.method === 'string') {
      const params = record.params && typeof record.params === 'object' && !Array.isArray(record.params)
        ? record.params as Record<string, unknown>
        : {};
      for (const listener of this.listeners.get(record.method) ?? []) listener(params);
    }
  }
}

async function evaluateFixedExpression(
  cdp: CdpConnection,
  expression: string,
  timeoutMs: number
): Promise<Record<string, unknown>> {
  // Runtime.evaluate is never reachable from model input: only the two fixed
  // host expressions declared above may pass this guard.
  if (!FIXED_HOST_EXPRESSIONS.has(expression)) {
    throw new BrowserToolError('browser_error', 'Only fixed host expressions can be evaluated in the managed browser.');
  }
  const response = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: false
  }, timeoutMs);
  if (response.exceptionDetails && typeof response.exceptionDetails === 'object') {
    throw new BrowserToolError('browser_error', 'The page document is not readable yet.');
  }
  const remote = response.result;
  const value = remote && typeof remote === 'object'
    ? (remote as Record<string, unknown>).value
    : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BrowserToolError('browser_error', 'The page returned no readable document.');
  }
  return value as Record<string, unknown>;
}

interface BrowserDocumentState {
  readyState: string;
  title: string;
  url: string;
}

interface BrowserDocumentText extends BrowserDocumentState {
  text: string;
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === 'string' ? value : '';
}

async function readDocumentState(cdp: CdpConnection, timeoutMs: number): Promise<BrowserDocumentState> {
  const value = await evaluateFixedExpression(cdp, PAGE_STATE_EXPRESSION, timeoutMs);
  return {
    readyState: readString(value, 'readyState'),
    title: readString(value, 'title'),
    url: readString(value, 'url')
  };
}

async function readDocumentText(cdp: CdpConnection, timeoutMs: number): Promise<BrowserDocumentText> {
  const value = await evaluateFixedExpression(cdp, PAGE_TEXT_EXPRESSION, timeoutMs);
  return {
    readyState: readString(value, 'readyState'),
    title: readString(value, 'title'),
    url: readString(value, 'url'),
    text: readString(value, 'text')
  };
}

function httpRequestJson(target: URL, method: 'GET' | 'PUT', timeoutMs: number): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    const request = httpRequest(target, {
      method,
      timeout: timeoutMs,
      headers: { Accept: 'application/json' }
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer) => {
        total += chunk.byteLength;
        if (total > MAX_HTTP_RESPONSE_BYTES) {
          request.destroy(new Error('Response exceeded the local DevTools size bound.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          reject(new Error(`HTTP ${status}`));
          return;
        }
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          reject(new Error('Invalid JSON from the local DevTools endpoint.'));
        }
      });
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error('The local DevTools request timed out.')));
    request.on('error', reject);
    request.end();
  });
}

async function listPageTargets(endpointBase: string): Promise<BrowserPageTarget[]> {
  let raw: unknown;
  try {
    raw = await httpRequestJson(new URL('/json/list', endpointBase), 'GET', CDP_HTTP_TIMEOUT_MS);
  } catch (error) {
    throw new BrowserToolError('browser_error', `Could not list the managed browser tabs: ${describeError(error)}`);
  }
  if (!Array.isArray(raw)) {
    throw new BrowserToolError('browser_error', 'The managed browser returned no tab list.');
  }
  const targets: BrowserPageTarget[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    const debuggerUrl = typeof record.webSocketDebuggerUrl === 'string' ? record.webSocketDebuggerUrl : '';
    // Any debugger URL outside loopback rejects the whole list: a remote
    // debugging target is never trusted, even on a page entry.
    if (debuggerUrl) validateLoopbackDebuggerUrl(debuggerUrl);
    if (record.type !== 'page') continue;
    const id = typeof record.id === 'string' ? record.id.trim() : '';
    if (!id || !debuggerUrl) continue;
    targets.push({
      id,
      title: typeof record.title === 'string' ? record.title : '',
      url: typeof record.url === 'string' ? record.url : '',
      webSocketDebuggerUrl: debuggerUrl
    });
  }
  return targets;
}

async function assertEndpointReachable(endpointBase: string): Promise<void> {
  try {
    await httpRequestJson(new URL('/json/version', endpointBase), 'GET', CDP_HTTP_TIMEOUT_MS);
  } catch (error) {
    throw new BrowserToolError('browser_error', `No loopback DevTools endpoint responded: ${describeError(error)}`);
  }
}

function browserExecutableCandidates(): string[] {
  const pathEnv = process.env.PATH ?? process.env.Path ?? '';
  const pathDirs = pathEnv.split(path.delimiter).map((dir) => dir.trim()).filter(Boolean);
  if (process.platform === 'darwin') {
    const apps = [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary'
    ];
    const names = ['google-chrome', 'chromium', 'microsoft-edge'];
    return [...apps, ...pathDirs.flatMap((dir) => names.map((name) => path.join(dir, name)))];
  }
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'], process.env['LOCALAPPDATA']]
      .filter((value): value is string => Boolean(value));
    const relative = [
      ['Google', 'Chrome', 'Application', 'chrome.exe'],
      ['Chromium', 'Application', 'chrome.exe'],
      ['Microsoft', 'Edge', 'Application', 'msedge.exe']
    ];
    const fromRoots = roots.flatMap((root) => relative.map((parts) => path.join(root, ...parts)));
    const names = ['chrome.exe', 'msedge.exe', 'chromium.exe'];
    return [...fromRoots, ...pathDirs.flatMap((dir) => names.map((name) => path.join(dir, name)))];
  }
  const names = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'microsoft-edge-stable'];
  return pathDirs.flatMap((dir) => names.map((name) => path.join(dir, name)));
}

function locateBrowserExecutable(): string | undefined {
  const configured = getConfiguredBrowserExecutablePath();
  if (configured) {
    return existsSync(configured) ? configured : undefined;
  }
  for (const candidate of browserExecutableCandidates()) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function buildLaunchArguments(profileDirectory: string): string[] {
  // The debugging address is fixed to loopback and the port is chosen by the
  // browser itself, then read from DevToolsActivePort in the profile directory.
  return [
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDirectory}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync'
  ];
}

async function readDevToolsActivePort(portFile: string): Promise<number | undefined> {
  let content: string;
  try {
    content = await readFile(portFile, 'utf8');
  } catch {
    return undefined;
  }
  const firstLine = content.split(/\r?\n/u)[0]?.trim() ?? '';
  if (!/^\d{1,5}$/u.test(firstLine)) return undefined;
  const port = Number(firstLine);
  return port >= 1 && port <= 65_535 ? port : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function stoppedError(): BrowserToolError {
  return new BrowserToolError('browser_error', 'The run was stopped before the managed browser operation completed.');
}

function launchDeniedError(code: 'browser_not_started' | 'browser_launch_denied'): BrowserToolError {
  return code === 'browser_not_started'
    ? new BrowserToolError('browser_not_started', 'The host did not approve a browser launch, so the managed browser was not started.')
    : new BrowserToolError('browser_launch_denied', 'The managed browser was not started: the user did not approve the launch in the launch confirmation dialog.');
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xD800 && code <= 0xDBFF;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xDC00 && code <= 0xDFFF;
}

function alignOffsetToCodePoint(text: string, offset: number): number {
  if (offset <= 0 || offset >= text.length) return offset;
  return isLowSurrogate(text.charCodeAt(offset)) && isHighSurrogate(text.charCodeAt(offset - 1))
    ? offset - 1
    : offset;
}

function alignEndToCodePoint(text: string, offset: number, end: number): number {
  if (end >= text.length || end <= offset) return end;
  return isHighSurrogate(text.charCodeAt(end - 1)) && isLowSurrogate(text.charCodeAt(end))
    ? end - 1
    : end;
}

function compactText(value: string, maxChars: number): string {
  const compacted = String(value || '').replace(/\s+/gu, ' ').trim();
  return compacted.length <= maxChars ? compacted : `${compacted.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * The one shared managed browser of this extension window.
 *
 * It holds only the browser process and page handles: no session authority
 * lives here. Launch authorization is asked of the caller's callback on every
 * start, and the profile directory stays under the extension's globalStorage,
 * which is never an external read root.
 */
export class ManagedBrowserHost {
  private child?: ChildProcess;
  private endpointBase?: string;
  private starting?: Promise<void>;
  /** Process-level page identity of the last opened or focused tab, not authority. */
  private lastTabId?: string;
  private lastActivityAt = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private idleSuspensions = 0;
  private disposed = false;

  public constructor(private readonly options: ManagedBrowserHostOptions) {}

  /** Refresh idle accounting. Called at tool start and at tool end. */
  public noteActivity(): void {
    this.lastActivityAt = Date.now();
    this.scheduleIdleClose();
  }

  /**
   * Pause automatic idle closing while the user owns the browser window.
   * The returned release renews the timer from the new activity point.
   */
  public suspendIdleClose(): () => void {
    this.idleSuspensions += 1;
    this.clearIdleTimer();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.idleSuspensions = Math.max(0, this.idleSuspensions - 1);
      this.noteActivity();
    };
  }

  public async ensureStarted(input: {
    language: KeepseekLanguage;
    authorize?: BrowserLaunchAuthorizer;
    signal?: AbortSignal;
  }): Promise<void> {
    if (this.disposed) {
      throw new BrowserToolError('browser_unavailable', 'The managed browser is no longer available in this window.');
    }
    if (this.endpointBase) return;
    if (this.starting) {
      await this.starting;
      if (!this.endpointBase) {
        throw new BrowserToolError('browser_error', 'The managed browser did not start.');
      }
      return;
    }
    const attempt = this.start(input);
    this.starting = attempt;
    try {
      await attempt;
    } finally {
      if (this.starting === attempt) this.starting = undefined;
    }
  }

  public async listTabs(): Promise<BrowserTabInfo[]> {
    const targets = await listPageTargets(this.requireEndpoint());
    return targets.map((target) => ({ id: target.id, title: target.title, url: target.url }));
  }

  public async resolvePageTarget(tabId?: string): Promise<BrowserPageTarget> {
    const targets = await listPageTargets(this.requireEndpoint());
    if (tabId) {
      const requested = targets.find((target) => target.id === tabId);
      if (!requested) {
        throw new BrowserToolError('browser_error', `The browser tab ${tabId} is no longer available.`);
      }
      return requested;
    }
    const remembered = this.lastTabId ? targets.find((target) => target.id === this.lastTabId) : undefined;
    const picked = remembered ?? targets[0];
    if (!picked) {
      throw new BrowserToolError('browser_error', 'The managed browser has no page tab; open a page first.');
    }
    return picked;
  }

  public async openUrl(requestedUrl: string, signal?: AbortSignal): Promise<BrowserOpenResult> {
    const checked = inspectBrowserPageUrl(requestedUrl);
    if (!checked.ok) {
      throw new BrowserToolError('browser_url_rejected', checked.error);
    }
    if (signal?.aborted) throw stoppedError();
    const target = await this.pickOpenTarget(this.requireEndpoint());
    const loaded = await this.navigateTarget(target, checked.url, signal);
    this.lastTabId = target.id;
    return {
      tabId: target.id,
      requestedUrl: checked.url,
      url: loaded.url || checked.url,
      title: loaded.title,
      loaded: loaded.loaded
    };
  }

  public async readPage(input: {
    tabId?: string;
    offset?: number;
    maxChars?: number;
    signal?: AbortSignal;
  }): Promise<BrowserReadResult> {
    const target = await this.resolvePageTarget(input.tabId);
    const timeoutMs = getConfiguredBrowserNavigationTimeoutMs();
    const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, Math.min(timeoutMs, CDP_CONNECT_TIMEOUT_MS));
    try {
      const document = await this.pollDocumentText(cdp, timeoutMs, input.signal);
      const text = document.text;
      const documentChars = text.length;
      const configuredMax = getConfiguredBrowserMaxReadChars();
      let maxChars = configuredMax;
      if (typeof input.maxChars === 'number' && Number.isFinite(input.maxChars)) {
        maxChars = Math.min(configuredMax, Math.max(MIN_MAX_READ_CHARS, Math.floor(input.maxChars)));
      }
      let offset = 0;
      if (typeof input.offset === 'number' && Number.isFinite(input.offset)) {
        offset = Math.min(documentChars, Math.max(0, Math.floor(input.offset)));
      }
      // Pagination never splits a surrogate pair: both the window start and
      // its end stay on whole code points.
      offset = alignOffsetToCodePoint(text, offset);
      let end = Math.min(documentChars, offset + maxChars);
      end = alignEndToCodePoint(text, offset, end);
      const content = text.slice(offset, end);
      const hasMore = end < documentChars;
      this.lastTabId = target.id;
      return {
        tabId: target.id,
        title: document.title,
        url: document.url,
        offset,
        maxChars,
        documentChars,
        returnedChars: content.length,
        hasMore,
        ...(hasMore ? { nextOffset: end } : {}),
        content
      };
    } finally {
      cdp.close();
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearIdleTimer();
    this.closeOwnedProcess();
  }

  private requireEndpoint(): string {
    if (!this.endpointBase) {
      throw new BrowserToolError('browser_not_started', 'The managed browser is not running.');
    }
    return this.endpointBase;
  }

  private async start(input: {
    language: KeepseekLanguage;
    authorize?: BrowserLaunchAuthorizer;
    signal?: AbortSignal;
  }): Promise<void> {
    if (input.signal?.aborted) throw stoppedError();
    const attachRaw = getConfiguredBrowserAttachEndpoint();
    if (attachRaw) {
      // A configured attach endpoint is used as-is; no process is spawned.
      const attachEndpoint = normalizeAttachEndpoint(attachRaw);
      const decision = await this.requestLaunchAuthorization(input, attachEndpoint);
      if (!decision.allowed) throw launchDeniedError(decision.code);
      await assertEndpointReachable(attachEndpoint);
      this.endpointBase = attachEndpoint;
      this.noteActivity();
      return;
    }
    const decision = await this.requestLaunchAuthorization(input, undefined);
    if (!decision.allowed) throw launchDeniedError(decision.code);
    if (input.signal?.aborted) throw stoppedError();
    const executable = locateBrowserExecutable();
    if (!executable) {
      throw new BrowserToolError(
        'browser_unavailable',
        'No Chrome, Chromium or Edge executable was found; set kmvdata.keepseek.browser.executablePath to a local browser executable.'
      );
    }
    const profileDirectory = this.options.profileDirectory;
    await mkdir(profileDirectory, { recursive: true });
    const portFile = path.join(profileDirectory, 'DevToolsActivePort');
    // A previous run may have left a stale port file; only a file written by
    // the process started here may answer this launch.
    await rm(portFile, { force: true });
    const child = spawn(executable, buildLaunchArguments(profileDirectory), {
      stdio: 'ignore',
      detached: process.platform !== 'win32',
      windowsHide: false
    });
    this.child = child;
    let spawnFailure: Error | undefined;
    child.once('error', (error) => {
      spawnFailure = error instanceof Error ? error : new Error(String(error));
    });
    child.once('exit', () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.endpointBase = undefined;
      this.lastTabId = undefined;
      this.clearIdleTimer();
    });
    try {
      const port = await this.waitForDevToolsPort(portFile, child, () => spawnFailure, input.signal);
      const endpointBase = `http://127.0.0.1:${port}`;
      await assertEndpointReachable(endpointBase);
      this.endpointBase = endpointBase;
      this.noteActivity();
    } catch (error) {
      if (this.child === child) this.child = undefined;
      // Only the process this host spawned is ever terminated.
      terminateProcessTree(child);
      throw error;
    }
  }

  private async requestLaunchAuthorization(
    input: { language: KeepseekLanguage; authorize?: BrowserLaunchAuthorizer; signal?: AbortSignal },
    endpoint?: string
  ): Promise<BrowserLaunchDecision> {
    if (!input.authorize) {
      throw launchDeniedError('browser_not_started');
    }
    let decision: BrowserLaunchDecision;
    try {
      decision = await input.authorize({ language: input.language, endpoint, signal: input.signal });
    } catch (error) {
      throw new BrowserToolError('browser_error', `Browser launch authorization failed: ${describeError(error)}`);
    }
    const record = decision as unknown;
    if (!record || typeof record !== 'object' || typeof (record as { allowed?: unknown }).allowed !== 'boolean') {
      throw new BrowserToolError('browser_error', 'The browser launch authorization callback returned no decision.');
    }
    return decision;
  }

  private async waitForDevToolsPort(
    portFile: string,
    child: ChildProcess,
    failure: () => Error | undefined,
    signal?: AbortSignal
  ): Promise<number> {
    const deadline = Date.now() + DEVTOOLS_ACTIVE_PORT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw stoppedError();
      const spawnError = failure();
      if (spawnError) {
        throw new BrowserToolError('browser_unavailable', `The browser process could not be started: ${describeError(spawnError)}`);
      }
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new BrowserToolError('browser_unavailable', 'The browser process exited before it exposed a local DevTools endpoint.');
      }
      const port = await readDevToolsActivePort(portFile);
      if (port) return port;
      await delay(DEVTOOLS_ACTIVE_PORT_POLL_MS);
    }
    throw new BrowserToolError('browser_error', 'The managed browser did not expose a local DevTools port in time.');
  }

  private async pickOpenTarget(endpointBase: string): Promise<BrowserPageTarget> {
    const targets = await listPageTargets(endpointBase);
    const remembered = this.lastTabId ? targets.find((target) => target.id === this.lastTabId) : undefined;
    const picked = remembered ?? targets[0];
    if (picked) return picked;
    // A freshly spawned browser normally has one tab; create one when it does not.
    try {
      await httpRequestJson(new URL('/json/new?about:blank', endpointBase), 'PUT', CDP_HTTP_TIMEOUT_MS);
    } catch (error) {
      throw new BrowserToolError('browser_error', `Could not create a browser tab: ${describeError(error)}`);
    }
    const retried = await listPageTargets(endpointBase);
    const created = retried[0];
    if (!created) {
      throw new BrowserToolError('browser_error', 'The managed browser did not expose a page tab.');
    }
    return created;
  }

  private async navigateTarget(
    target: BrowserPageTarget,
    url: string,
    signal?: AbortSignal
  ): Promise<{ url: string; title: string; loaded: boolean }> {
    const timeoutMs = getConfiguredBrowserNavigationTimeoutMs();
    const cdp = await CdpConnection.connect(target.webSocketDebuggerUrl, Math.min(timeoutMs, CDP_CONNECT_TIMEOUT_MS));
    try {
      await cdp.send('Page.enable', {}, timeoutMs);
      let loadFired = false;
      cdp.on('Page.loadEventFired', () => {
        loadFired = true;
      });
      const navigation = await cdp.send('Page.navigate', { url }, timeoutMs);
      const errorText = typeof navigation.errorText === 'string' ? navigation.errorText : '';
      if (errorText) {
        throw new BrowserToolError('browser_error', `Navigation to ${url} failed: ${errorText}`);
      }
      const loadDeadline = Date.now() + timeoutMs;
      while (!loadFired && Date.now() < loadDeadline) {
        if (signal?.aborted) throw stoppedError();
        await delay(100);
      }
      if (loadFired) {
        const state = await readDocumentState(cdp, timeoutMs);
        return { url: state.url || url, title: state.title, loaded: true };
      }
      // Some single-page navigations never fire Page.loadEventFired. Poll the
      // document state within a bound instead: a committed navigation with a
      // readable document is a usable page, even when load is still pending.
      const pollDeadline = Date.now() + POST_LOAD_POLL_BUDGET_MS;
      let lastState: BrowserDocumentState | undefined;
      while (Date.now() < pollDeadline) {
        if (signal?.aborted) throw stoppedError();
        try {
          const state = await readDocumentState(cdp, Math.min(timeoutMs, 5_000));
          lastState = state;
          if (state.readyState === 'complete') {
            return { url: state.url || url, title: state.title, loaded: true };
          }
          if (state.readyState === 'interactive') {
            return { url: state.url || url, title: state.title, loaded: false };
          }
        } catch {
          /* The document is not readable yet; poll again within the bound. */
        }
        await delay(POST_LOAD_POLL_INTERVAL_MS);
      }
      if (lastState && lastState.readyState && lastState.readyState !== 'loading' && (lastState.url || lastState.title)) {
        return { url: lastState.url || url, title: lastState.title, loaded: false };
      }
      throw new BrowserToolError(
        'browser_error',
        `The page did not finish loading within ${timeoutMs} ms and never became readable.`
      );
    } finally {
      cdp.close();
    }
  }

  private async pollDocumentText(
    cdp: CdpConnection,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<BrowserDocumentText> {
    const deadline = Date.now() + Math.min(timeoutMs, POST_LOAD_POLL_BUDGET_MS);
    for (;;) {
      if (signal?.aborted) throw stoppedError();
      try {
        const document = await readDocumentText(cdp, Math.min(timeoutMs, 5_000));
        if (document.readyState !== 'loading' || Date.now() >= deadline) {
          return document;
        }
      } catch (error) {
        if (Date.now() >= deadline) {
          throw error instanceof BrowserToolError
            ? error
            : new BrowserToolError('browser_error', `The page text is not readable: ${describeError(error)}`);
        }
      }
      await delay(POST_LOAD_POLL_INTERVAL_MS);
    }
  }

  private scheduleIdleClose(): void {
    this.clearIdleTimer();
    if (this.disposed || this.idleSuspensions > 0) return;
    // Only a process this host started is ever closed; an attached endpoint
    // belongs to the user and is left alone.
    if (!this.child) return;
    const seconds = getConfiguredBrowserIdleCloseSeconds();
    if (seconds <= 0) return;
    const delayMs = Math.max(1_000, seconds * 1_000);
    const timer = setTimeout(() => {
      if (this.idleTimer === timer) this.idleTimer = undefined;
      this.closeWhenIdle();
    }, delayMs);
    timer.unref?.();
    this.idleTimer = timer;
  }

  private closeWhenIdle(): void {
    if (this.disposed || this.idleSuspensions > 0 || !this.child) return;
    const seconds = getConfiguredBrowserIdleCloseSeconds();
    if (seconds <= 0) return;
    if (Date.now() - this.lastActivityAt < seconds * 1_000) {
      this.scheduleIdleClose();
      return;
    }
    this.closeOwnedProcess();
  }

  private closeOwnedProcess(): void {
    const child = this.child;
    this.child = undefined;
    this.endpointBase = undefined;
    this.lastTabId = undefined;
    this.clearIdleTimer();
    if (child) terminateProcessTree(child);
  }

  private clearIdleTimer(): void {
    if (!this.idleTimer) return;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
  }
}

/** One run-scoped browser tool surface, shaped like the user-choice adapter. */
export interface BrowserToolAdapter {
  listTabs(input: { language: KeepseekLanguage; signal?: AbortSignal }): Promise<string>;
  open(input: { url: string; language: KeepseekLanguage; signal?: AbortSignal }): Promise<string>;
  read(input: {
    tabId?: string;
    offset?: number;
    maxChars?: number;
    language: KeepseekLanguage;
    signal?: AbortSignal;
  }): Promise<string>;
  handoff(input: { reason: string; language: KeepseekLanguage; signal?: AbortSignal }): Promise<string>;
}

export interface BrowserToolServiceOptions {
  /** Shared window-level host. Absent means the browser is unavailable in this run. */
  host?: ManagedBrowserHost;
  /** Host-side launch authority, bound to the owning conversation. */
  authorizeLaunch?: BrowserLaunchAuthorizer;
}

export class BrowserToolService implements BrowserToolAdapter {
  private readonly host?: ManagedBrowserHost;
  private readonly authorizeLaunch?: BrowserLaunchAuthorizer;

  public constructor(options: BrowserToolServiceOptions = {}) {
    this.host = options.host;
    this.authorizeLaunch = options.authorizeLaunch;
  }

  public async listTabs(input: { language: KeepseekLanguage; signal?: AbortSignal }): Promise<string> {
    return this.execute(async () => {
      const host = this.requireHost();
      host.noteActivity();
      await host.ensureStarted({
        language: input.language,
        authorize: this.authorizeLaunch,
        signal: input.signal
      });
      host.noteActivity();
      const tabs = await host.listTabs();
      host.noteActivity();
      return {
        ok: true,
        source: MANAGED_BROWSER_SOURCE,
        count: tabs.length,
        tabs: tabs.map((tab) => ({ id: tab.id, title: tab.title, url: tab.url }))
      };
    });
  }

  public async open(input: {
    url: string;
    language: KeepseekLanguage;
    signal?: AbortSignal;
  }): Promise<string> {
    return this.execute(async () => {
      const checked = inspectBrowserPageUrl(input.url);
      if (!checked.ok) {
        throw new BrowserToolError('browser_url_rejected', checked.error);
      }
      const host = this.requireHost();
      host.noteActivity();
      await host.ensureStarted({
        language: input.language,
        authorize: this.authorizeLaunch,
        signal: input.signal
      });
      host.noteActivity();
      const opened = await host.openUrl(checked.url, input.signal);
      host.noteActivity();
      return { ok: true, ...opened };
    });
  }

  public async read(input: {
    tabId?: string;
    offset?: number;
    maxChars?: number;
    language: KeepseekLanguage;
    signal?: AbortSignal;
  }): Promise<string> {
    return this.execute(async () => {
      const host = this.requireHost();
      host.noteActivity();
      await host.ensureStarted({
        language: input.language,
        authorize: this.authorizeLaunch,
        signal: input.signal
      });
      host.noteActivity();
      const page = await host.readPage({
        tabId: input.tabId?.trim() || undefined,
        offset: input.offset,
        maxChars: input.maxChars,
        signal: input.signal
      });
      host.noteActivity();
      return { ok: true, ...page };
    });
  }

  public async handoff(input: {
    reason: string;
    language: KeepseekLanguage;
    signal?: AbortSignal;
  }): Promise<string> {
    return this.execute(async () => {
      const host = this.requireHost();
      host.noteActivity();
      await host.ensureStarted({
        language: input.language,
        authorize: this.authorizeLaunch,
        signal: input.signal
      });
      host.noteActivity();
      // While the user owns the window the idle timer must not close it.
      const releaseIdle = host.suspendIdleClose();
      try {
        if (input.signal?.aborted) return cancelledHandoff(input.language);
        const currentTab = await host.resolvePageTarget().catch(() => undefined);
        const reason = compactText(input.reason, MAX_REASON_CHARS);
        const english = input.language === 'en';
        const action = english ? 'Done, continue' : '已完成，继续';
        const lines = english
          ? [
              'Please use the managed browser window to sign in or finish the verification yourself, then click the button below to continue.',
              ...(currentTab?.url ? [`Current page: ${currentTab.url}`] : []),
              ...(reason ? [`Agent note: ${reason}`] : [])
            ]
          : [
              '请切到受管浏览器窗口，自行登录或完成验证，完成后点击下方按钮继续。',
              ...(currentTab?.url ? [`当前页面：${currentTab.url}`] : []),
              ...(reason ? [`Agent 说明：${reason}`] : [])
            ];
        const picked = await this.askContinue(lines.join('\n'), action, input.signal);
        if (picked !== action) return cancelledHandoff(input.language);
        return { ok: true, continued: true };
      } finally {
        releaseIdle();
      }
    });
  }

  /**
   * A handoff nobody answers must not hold the run open, so an aborted run
   * settles the wait as a cancellation instead of awaiting it forever.
   */
  private async askContinue(message: string, action: string, signal?: AbortSignal): Promise<string | undefined> {
    const shown = vscode.window.showInformationMessage(message, action);
    if (!signal) return await shown;
    const aborted = new Promise<undefined>((resolve) => {
      if (signal.aborted) {
        resolve(undefined);
        return;
      }
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    return await Promise.race([shown, aborted]);
  }

  private requireHost(): ManagedBrowserHost {
    if (!this.host) {
      throw new BrowserToolError(
        'browser_unavailable',
        'The managed browser host is unavailable in this Agent run; only the main Agent can read managed browser pages.'
      );
    }
    return this.host;
  }

  private async execute(run: () => Promise<Record<string, unknown>>): Promise<string> {
    try {
      return JSON.stringify(await run());
    } catch (error) {
      if (error instanceof BrowserToolError) {
        return JSON.stringify({ ok: false, errorType: error.code, error: error.message });
      }
      return JSON.stringify({ ok: false, errorType: 'browser_error', error: describeError(error) });
    }
  }
}

function cancelledHandoff(language: KeepseekLanguage): Record<string, unknown> {
  return {
    ok: false,
    continued: false,
    errorType: 'handoff_cancelled',
    error: language === 'en'
      ? 'The user did not click continue in the managed browser handoff. Do not repeat open or read, and do not fetch the page through a shell; report that the user must finish the handoff in the managed browser window.'
      : '用户没有在受管浏览器接管提示中点击继续。不要重复 open 或 read，也不要改用 shell 抓取页面；请如实说明需要用户在受管浏览器窗口中完成交接。'
  };
}
