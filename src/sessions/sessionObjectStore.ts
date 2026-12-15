import { createHash, randomUUID } from 'node:crypto';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { writeJsonAtomic } from '../shared/atomicStorage';
import type { ChatMessage, ChatSession } from '../shared/types';
import { getVisibleMessages } from './chatSessionStore';
import { freezeTree, isFrozenTree, isPackedPersistenceTree, persistenceMessageBody } from './persistenceSnapshot';
import { recordLocalPerformance } from '../agent/logging/performanceTrace';
import { SessionDeletionAuthority } from './sessionDeletionAuthority';

type Encoded = null | string | number | boolean | { ref: string } | { inline: ObjectNode };
type ObjectNode = { kind: 'array'; values: Encoded[] } | { kind: 'object'; entries: Array<[string, Encoded]> } | { kind: 'text'; text: string }
  | { kind: 'json'; value: unknown };
interface SessionManifest {
  version: 4;
  workspaceKey: string;
  sessionId: string;
  revision: number;
  header: string;
  headerInline?: ObjectNode;
  messages: Array<{ body: string; checkpoint?: string; pendingTool?: boolean; summary?: NonNullable<ChatMessage['runState']> }>;
  /** Optional content-free lifecycle index committed with the graph. */
  summary?: unknown;
  summaryHash?: string;
}
const HASH = /^[a-f0-9]{64}$/u;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export class SessionObjectReadError extends Error {
  constructor(cause: unknown) { super('Session object could not be read', { cause }); }
}

/** Per-session immutable graph. Objects are durable BEFORE the manifest switch.
 * No object GC while a session exists: old manifests and recovery references
 * remain valid, including failed writes. */
export class SessionObjectStore {
  private readonly frozenRefs = new WeakMap<object, Encoded>();
  private readonly written = new Set<string>();
  private readonly pendingNodes = new Map<string, Promise<string>>();
  private ioActive = 0;
  private readonly ioWaiters: Array<() => void> = [];
  private revision?: number;
  private writeBytes = 0;
  private writeObjects = 0;
  private nodeVisits = 0;
  private hashMs = 0;
  private objectIoMs = 0;
  private measuredIoActive = 0;
  private measuredIoStarted = 0;
  public constructor(private readonly shard: vscode.Uri) {}
  private directory(): vscode.Uri { return vscode.Uri.joinPath(this.shard, '..', `${this.shard.path.split('/').at(-1)}.objects`); }
  private objectUri(hash: string): vscode.Uri {
    if (!HASH.test(hash)) throw new Error('Invalid session object hash');
    return vscode.Uri.joinPath(this.directory(), `${hash}.json`);
  }
  private async putNode(node: ObjectNode): Promise<string> {
    const hashing = performance.now();
    const serialized = JSON.stringify(node);
    const hash = digest(serialized);
    this.hashMs += performance.now() - hashing;
    if (this.written.has(hash)) return hash;
    const pending = this.pendingNodes.get(hash);
    if (pending) return pending;
    const write = this.withObjectIo(async () => {
      const uri = this.objectUri(hash);
      try {
        const existing = await vscode.workspace.fs.readFile(uri);
        if (digest(new TextDecoder().decode(existing)) !== hash) throw new Error('Session object integrity mismatch');
      } catch (error) {
        if (!isMissing(error)) throw error;
        await writeJsonAtomic(uri, node, { durable: true });
        this.writeBytes += Buffer.byteLength(serialized); this.writeObjects++;
      }
      this.written.add(hash);
      return hash;
    });
    this.pendingNodes.set(hash, write);
    try { return await write; } finally { this.pendingNodes.delete(hash); }
  }
  private async withObjectIo<T>(work: () => Promise<T>): Promise<T> {
    if (this.ioActive >= 4) await new Promise<void>(resolve => this.ioWaiters.push(resolve));
    else this.ioActive++;
    if (this.measuredIoActive++ === 0) this.measuredIoStarted = performance.now();
    try { return await work(); } finally {
      if (--this.measuredIoActive === 0) this.objectIoMs += performance.now() - this.measuredIoStarted;
      const next = this.ioWaiters.shift();
      if (next) next(); else this.ioActive--;
    }
  }
  private async encode(value: unknown): Promise<Encoded> {
    this.nodeVisits++;
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value.length > 4096 ? { ref: await this.putNode({ kind: 'text', text: value }) } : value;
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object') throw new Error('Non-JSON session value');
    const cached = isFrozenTree(value) ? this.frozenRefs.get(value) : undefined;
    if (cached) return cached;
    if (isPackedPersistenceTree(value)) {
      const encoded = { ref: await this.putNode({ kind: 'json', value }) };
      this.frozenRefs.set(value, encoded);
      return encoded;
    }
    let node: ObjectNode;
    if (Array.isArray(value)) {
      const values: Encoded[] = new Array(value.length);
      let cursor = 0;
      // Preserve array order while batching independent immutable leaves. The
      // four-I/O gate bounds file descriptors and permits group fsync on disk.
      const encoded = await Promise.allSettled(Array.from({ length: Math.min(4, value.length) }, async () => {
        while (cursor < value.length) { const index = cursor++; values[index] = await this.encode(value[index]); }
      }));
      const failure = encoded.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      node = { kind: 'array', values };
    } else {
      const entries: Array<[string, Encoded]> = [];
      for (const [key, child] of Object.entries(value)) if (child !== undefined) entries.push([key, await this.encode(child)]);
      node = { kind: 'object', entries };
    }
    // Pack small nodes in their parent instead of fsyncing each dictionary and
    // array separately. Large/frozen history remains independently addressed.
    const encoded: Encoded = Buffer.byteLength(JSON.stringify(node)) <= 8192
      ? { inline: node } : { ref: await this.putNode(node) };
    if (isFrozenTree(value)) this.frozenRefs.set(value, encoded);
    return encoded;
  }
  private async object(value: unknown): Promise<string> {
    const encoded = await this.encode(value);
    if (!encoded || typeof encoded !== 'object') throw new Error('Expected session object');
    return 'ref' in encoded ? encoded.ref : this.putNode(encoded.inline);
  }
  private async readObject(hash: string): Promise<Uint8Array> {
    const uri = this.objectUri(hash);
    try { return await vscode.workspace.fs.readFile(uri); }
    catch (error) { throw new SessionObjectReadError(error); }
  }
  /** Bound concurrent object reads the same way the writer bounds writes.
   *
   * Decoding used to walk the graph one node at a time, so a 15-message session
   * paid ~90 sequential file reads (measured ~130-200 ms). Siblings are
   * independent, so they can share the disk queue; the cap keeps the descriptor
   * count and the read burst identical in shape to the write path. */
  private decodeSlots = 0;
  private readonly decodeWaiters: Array<() => void> = [];
  private async withDecodeSlot<T>(work: () => Promise<T>): Promise<T> {
    if (this.decodeSlots >= 4) await new Promise<void>(resolve => this.decodeWaiters.push(resolve));
    else this.decodeSlots++;
    try { return await work(); }
    finally { const next = this.decodeWaiters.shift(); if (next) next(); else this.decodeSlots--; }
  }
  private async decode(hash: string, cache: Map<string, unknown>, stack = new Set<string>()): Promise<unknown> {
    if (stack.has(hash)) throw new Error('Cyclic session object');
    if (cache.has(hash)) return cache.get(hash);
    // Siblings decoding in parallel can request the same shared node (a tool
    // result referenced by both a body and its checkpoint). Joining the in-flight
    // read keeps content-addressed reuse intact and avoids a duplicate read.
    const pending = this.decodePending.get(hash);
    if (pending) {
      await pending;
      if (cache.has(hash)) return cache.get(hash);
    }
    const work = (async () => {
      // The slot must cover only the read/verify/parse step. Holding it across
      // the recursive descent would let parents occupy every slot while waiting
      // on their own children, which serialises the walk again and can starve
      // the leaves entirely.
      const node = await this.withDecodeSlot(async () => {
        const raw = new TextDecoder().decode(await this.readObject(hash));
        if (digest(raw) !== hash) throw new Error('Session object integrity mismatch');
        return JSON.parse(raw) as ObjectNode;
      });
      return this.decodeNode(node, cache, new Set(stack).add(hash), hash);
    })();
    this.decodePending.set(hash, work);
    try { return await work; } finally { this.decodePending.delete(hash); }
  }
  private readonly decodePending = new Map<string, Promise<unknown>>();
  private async decodeNode(node: ObjectNode, cache: Map<string, unknown>, stack: Set<string>, hash?: string): Promise<unknown> {
    const child = (value: Encoded): Promise<unknown> => value && typeof value === 'object'
      ? 'ref' in value ? this.decode(value.ref, cache, stack) : this.decodeNode(value.inline, cache, stack) : Promise.resolve(value);
    let value: unknown;
    if (node.kind === 'json') value = node.value;
    else if (node.kind === 'text') value = node.text;
    else if (node.kind === 'array') {
      // Order is positional and preserved by Promise.all; only the reads overlap.
      value = await Promise.all(node.values.map(child));
    } else if (node.kind === 'object') {
      const entries = await Promise.all(node.entries.map(async ([key, item]) => [key, await child(item)] as const));
      value = Object.fromEntries(entries);
    } else throw new Error('Invalid session object kind');
    freezeTree(value);
    if (hash) {
      cache.set(hash, value);
      if (value && typeof value === 'object') this.frozenRefs.set(value, { ref: hash });
      this.written.add(hash);
    }
    return value;
  }
  /** Verified field projection for bounded metadata reads. Never decode sibling
   * transcript/history/checkpoint nodes merely to retrieve a canonical result. */
  public async loadField(manifest: unknown, path: readonly string[]): Promise<unknown> {
    const m = manifest as SessionManifest;
    if (m?.version !== 4 || !Number.isSafeInteger(m.revision) || !Array.isArray(m.messages)
      || !HASH.test(m.header)) throw new Error('Invalid session manifest');
    if (m.headerInline && digest(JSON.stringify(m.headerInline)) !== m.header) throw new Error('Session header integrity mismatch');
    return this.loadObjectField(m.headerInline ? { inline: m.headerInline } : { ref: m.header }, path);
  }

  private async loadObjectField(root: Encoded, path: readonly string[]): Promise<unknown> {
    const visited = new Set<string>();
    const nodeFor = async (encoded: Encoded): Promise<ObjectNode | undefined> => {
      if (!encoded || typeof encoded !== 'object') return undefined;
      if ('inline' in encoded) return encoded.inline;
      if (!HASH.test(encoded.ref) || visited.has(encoded.ref)) throw new Error('Invalid projected object reference');
      visited.add(encoded.ref);
      const bytes = await this.readObject(encoded.ref);
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (digest(text) !== encoded.ref) throw new Error('Session object integrity mismatch');
      return JSON.parse(text) as ObjectNode;
    };
    let current: Encoded = root;
    for (let position = 0; position < path.length; position++) {
      const key = path[position]!;
      const node = await nodeFor(current);
      if (!node) return undefined;
      if (node.kind === 'json') {
        let value = node.value;
        for (const segment of path.slice(position)) {
          if (!value || typeof value !== 'object') return undefined;
          value = (value as Record<string, unknown>)[segment];
        }
        return value;
      }
      if (node.kind !== 'object' || !Array.isArray(node.entries)) return undefined;
      current = node.entries.find(([name]) => name === key)?.[1] ?? null;
    }
    return current && typeof current === 'object'
      ? this.decodeNode((await nodeFor(current))!, new Map(), visited) : current;
  }
  public async load(manifest: unknown): Promise<ChatSession> {
    const m = manifest as SessionManifest;
    if (m?.version !== 4 || !Number.isSafeInteger(m.revision) || !Array.isArray(m.messages)) throw new Error('Invalid session manifest');
    const cache = new Map<string, unknown>();
    if (m.headerInline && digest(JSON.stringify(m.headerInline)) !== m.header) throw new Error('Session header integrity mismatch');
    const header = (m.headerInline ? await this.decodeNode(m.headerInline, cache, new Set())
      : await this.decode(m.header, cache)) as Omit<ChatSession, 'messages'>;
    if (header.id !== m.sessionId || header.workspaceKey !== m.workspaceKey) throw new Error('Session scope mismatch');
    const messages: ChatMessage[] = [];
    for (let i = 0; i < m.messages.length; i++) {
      const entry = m.messages[i];
      const message = { ...await this.decode(entry.body, cache) as ChatMessage };
      if (entry.checkpoint) {
        if (!HASH.test(entry.checkpoint)) throw new Error('Invalid checkpoint reference');
        // Only the final, resumable checkpoint is loaded on ordinary startup.
        if (i === m.messages.length - 1 && entry.summary?.status !== 'completed') {
          message.runCheckpoint = structuredClone(await this.decode(entry.checkpoint, cache)) as ChatMessage['runCheckpoint'];
        } else if (entry.summary) {
          message.runCheckpointArchive = { version: 1, objectHash: entry.checkpoint,
            pendingTool: typeof entry.pendingTool === 'boolean' ? entry.pendingTool : undefined,
            summary: { ...entry.summary, canResume: false } };
        } else throw new Error('Missing checkpoint metadata');
      }
      messages.push(message);
    }
    const session = { ...structuredClone(header), messages };
    this.revision = m.revision;
    return session;
  }
  public async save(session: ChatSession, summary?: unknown, scope?: { sessionId: string; taskId?: string; childId?: string }): Promise<number> {
    // Child stores have their own parent gate. Only canonical main shards infer
    // the global deletion domain from their fixed Store-owned location.
    const canonical = /\/chat-sessions\/v2\/workspaces\/[a-f0-9]{32}\/sessions\/[a-f0-9]{32}\.json$/u.test(this.shard.path);
    const authority = canonical && this.shard.scheme === 'file'
      ? new SessionDeletionAuthority(vscode.Uri.joinPath(this.shard, '..', '..', '..', '..', '..', '..'))
      : undefined;
    return this.saveUnderWriter(session, summary, scope, authority);
  }
  private async saveUnderWriter(session: ChatSession, summary?: unknown, scope?: { sessionId: string; taskId?: string; childId?: string },
    authority?: SessionDeletionAuthority): Promise<number> {
    const started = performance.now(), bytesBefore = this.writeBytes, objectsBefore = this.writeObjects;
    const visitsBefore = this.nodeVisits, hashBefore = this.hashMs, ioBefore = this.objectIoMs;
    return this.withWriterLock(async () => {
      let previous: SessionManifest | undefined;
      try { previous = JSON.parse(new TextDecoder().decode(await vscode.workspace.fs.readFile(this.shard))) as SessionManifest; }
      catch (error) { if (!isMissing(error)) throw error; }
      if (previous && (previous.version !== 4 || !Number.isSafeInteger(previous.revision) || previous.revision < 1)) {
        throw new Error('Unsupported session storage version');
      }
      if (previous && (previous.sessionId !== session.id || previous.workspaceKey !== session.workspaceKey)) throw new Error('Session writer scope mismatch');
      const revision = previous?.revision ?? 0;
      if (revision && this.revision === undefined) throw new Error('Existing session must be loaded before saving');
      if (this.revision !== undefined && revision !== this.revision) throw new Error('Stale session writer; reload before saving');
      const { messages, ...header } = session;
      const entries: SessionManifest['messages'] = new Array(messages.length);
      let messageCursor = 0;
      const workers = await Promise.allSettled(Array.from({ length: Math.min(4, messages.length) }, async () => {
      while (messageCursor < messages.length) {
        const index = messageCursor++, message = messages[index];
        const { runCheckpoint, runCheckpointArchive, ...body } = message;
        delete body.runState;
        // Derived render-only field: never a stored shape, even by accident.
        delete (body as { activityNodes?: unknown }).activityNodes;
        if (!runCheckpoint && runCheckpointArchive && !this.written.has(runCheckpointArchive.objectHash)) {
          const hash = runCheckpointArchive.objectHash;
          const bytes = await vscode.workspace.fs.readFile(this.objectUri(hash));
          if (digest(new TextDecoder().decode(bytes)) !== hash) throw new Error('Archived checkpoint integrity mismatch');
          this.written.add(hash);
        }
        entries[index] = { body: await this.object(persistenceMessageBody(message, body)),
          checkpoint: runCheckpoint ? await this.object(runCheckpoint) : runCheckpointArchive?.objectHash,
          pendingTool: runCheckpoint ? Boolean(runCheckpoint.state?.pending) : runCheckpointArchive?.pendingTool,
          // Only the runState summary is consumed here; deriving step rows would be
          // wasted work on every persistence barrier.
          summary: runCheckpoint
            ? getVisibleMessages([message], [], { includeActivityNodes: false })[0].runState
            : runCheckpointArchive?.summary };
      }
      }));
      const failure = workers.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      const encodedHeader = await this.encode(header);
      if (!encodedHeader || typeof encodedHeader !== 'object') throw new Error('Invalid session header');
      const manifest: SessionManifest = { version: 4, workspaceKey: session.workspaceKey, sessionId: session.id,
        revision: revision + 1, header: 'ref' in encodedHeader ? encodedHeader.ref : digest(JSON.stringify(encodedHeader.inline)),
        ...('inline' in encodedHeader ? { headerInline: encodedHeader.inline } : {}), messages: entries,

        ...(summary ? { summary, summaryHash: digest(JSON.stringify(summary)) } : {}) };
      const encoded = performance.now();
      // Object encoding and content-addressed writes stay outside the session
      // gate; only the tombstone check and the manifest switch need deletion
      // exclusion. The writer lock still serializes every writer of this shard.
      if (authority) {
        await authority.withSessionGate(session.workspaceKey, session.id, async () => {
          await authority.assertWritable(session.workspaceKey, session.id);
          await writeJsonAtomic(this.shard, manifest, { durable: true });
        });
      } else {
        await writeJsonAtomic(this.shard, manifest, { durable: true });
      }
      this.revision = manifest.revision;
      messages.forEach((message, index) => {
        const entry = entries[index];
        if (entry.summary && entry.summary.status !== 'completed' && index === messages.length - 1) { delete message.runCheckpointArchive; return; }
        if (entry.checkpoint && entry.summary) message.runCheckpointArchive = {
          version: 1, objectHash: entry.checkpoint, pendingTool: entry.pendingTool, summary: { ...entry.summary, canResume: false }
        };
      });
      const bytes = Buffer.byteLength(JSON.stringify(manifest));
      recordLocalPerformance({ type: 'checkpoint_store', sessionId: session.id, ...scope,
        durationMs: performance.now() - started, encodeMs: encoded - started, commitMs: performance.now() - encoded,
        bytesWritten: this.writeBytes - bytesBefore + bytes, objectsWritten: this.writeObjects - objectsBefore });
      recordLocalPerformance({ type: 'checkpoint_encoding', sessionId: session.id, ...scope,
        nodesVisited: this.nodeVisits - visitsBefore, hashMs: this.hashMs - hashBefore, objectIoMs: this.objectIoMs - ioBefore });
      return bytes;
    });
  }
  /** Scope comes from this session directory, never a caller-provided path. */
  public async loadCheckpoint(hash: string): Promise<unknown> { return this.decode(hash, new Map()); }
  public async deleteObjects(): Promise<void> { await Promise.resolve(vscode.workspace.fs.delete(this.directory(), { recursive: true, useTrash: false })).catch(error => { if (!isMissing(error)) throw error; }); }
  private async withWriterLock<T>(work: () => Promise<T>): Promise<T> {
    if (this.shard.scheme !== 'file') return work(); // outer URI coordinator serializes provider writes
    await vscode.workspace.fs.createDirectory(this.directory());
    const lock = vscode.Uri.joinPath(this.directory(), 'writer.lock').fsPath;
    const handle = await this.acquireWriterLock(lock);
    try { await handle.writeFile(JSON.stringify({ pid: process.pid })); await handle.sync(); return await work(); }
    finally { await handle.close(); await unlink(lock); }
  }
  /** Create the writer lock, or take over one whose recorded owner is provably
   * gone.
   *
   * A window that dies mid-write leaves `writer.lock` behind. Refusing to
   * reclaim it was not safe-by-default: every persist rewrites every non-empty
   * session of the workspace, so one abandoned lock made the whole project
   * unsavable, including a brand new conversation.
   *
   * Takeover must not race another reclaimer, so the stale file is *renamed*
   * away instead of unlinked: `rename` is the only atomic check-and-take
   * primitive here, and exactly one of several reclaimers can win it. The
   * winner then re-reads what it took and drops it only when the bytes are
   * still the ones it judged dead. Anything else was a live writer's lock that
   * appeared in between, and it is moved back untouched. */
  private async acquireWriterLock(lock: string): Promise<Awaited<ReturnType<typeof open>>> {
    for (let attempt = 0; attempt < 4; attempt++) {
      try { return await open(lock, 'wx'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      let raw: string;
      try { raw = await readFile(lock, 'utf8'); }
      catch (error) {
        // The holder released between EEXIST and this read: retry the create.
        if (isMissing(error)) continue;
        throw error;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(raw); }
      catch { throw new Error(`Session writer lock cannot be verified. Close all writers, back up the data and inspect: ${lock}`); }
      const owner = (parsed as { pid?: unknown } | null)?.pid;
      if (!Number.isSafeInteger(owner) || (owner as number) <= 0) throw new Error(`Session writer lock needs inspection: ${lock}`);
      if (!writerGone(owner as number)) throw new Error('Session already has an active writer');
      const claimed = path.join(path.dirname(lock), `.writer.lock.${randomUUID()}.stale`);
      try { await rename(lock, claimed); }
      catch (error) {
        // Another reclaimer won the claim and owns the retry.
        if (isMissing(error)) continue;
        throw error;
      }
      let taken: string | undefined;
      try { taken = await readFile(claimed, 'utf8'); }
      catch (error) { if (!isMissing(error)) throw error; }
      if (taken !== raw) {
        // A live writer recreated the lock while it was inspected: restore it
        // rather than deleting another process's mutex.
        await rename(claimed, lock).catch(error => { if (!isMissing(error)) throw error; });
        throw new Error('Session already has an active writer');
      }
      await unlink(claimed).catch(error => { if (!isMissing(error)) throw error; });
    }
    throw new Error(`Session writer lock could not be acquired: ${lock}`);
  }
}
/** True only when the OS proves the recorded writer process has exited. Every
 * other probe outcome keeps the lock: an uncertain probe must never unlock a
 * writer, and a reused pid still looks alive. */
function writerGone(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
}
/** The node FileSystemProvider rethrows raw node errors without `code`, so a
 * vanished shard is identified by its message exactly as by its coded form. */
function isMissing(error: unknown): boolean {
  return ['ENOENT', 'FileNotFound'].includes(String((error as { code?: string })?.code))
    || /^ENOENT: no such file or directory,/u.test(String((error as { message?: unknown })?.message ?? ''));
}
