import { monitorEventLoopDelay } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { writeJsonAtomic } from '../../shared/atomicStorage';
import { SessionDeletionAuthority } from '../../sessions/sessionDeletionAuthority';
import { assertManagedStoragePath, readAssociatedJson, withAssociatedSessionStoreGate } from '../../sessions/sessionAssociatedPersistence';
import type { AgentInteractionTrace, InteractionTraceEvent } from './interactionTrace';

export interface TraceOwnership { root: vscode.Uri; sessionId: string; }
/** Identity of a run whose ownership records this process already committed.
 * The template literal is load-bearing: a double-quoted string would collapse
 * every run onto one key, so only the first trace of a process ever wrote its
 * `.owner.json` and later runs became unverified recycling sources. */
const ownershipKey = (owner: TraceOwnership, runId: string) => `${owner.root.toString()}:${owner.sessionId}:${runId}`;
export function traceOwnerIndexUri(root: vscode.Uri, sessionId: string): vscode.Uri {
  return vscode.Uri.joinPath(root, 'interaction-logs', 'owners', `${createHash('sha256').update(sessionId).digest('hex')}.json`);
}


/** Ownership is committed before any trace bytes. Creating the ownership records
 * crosses the session gate because it is a storage side effect; the steady-state
 * byte appends must not, or diagnostics would serialize behind session
 * persistence and make Stop appear stuck. */
export async function withOwnedTraceWrite<T>(base: vscode.Uri, runId: string, owner: TraceOwnership | undefined, work: () => Promise<T>): Promise<T> {
  if (!owner) return work();
  const authority = new SessionDeletionAuthority(owner.root);
  const commitOwnership = async () => {
    if (owner.root.scheme === 'file') await assertManagedStoragePath(owner.root, base);
    const uri = vscode.Uri.parse(`${base.toString()}.owner.json`);
    const stored = await readAssociatedJson(uri);
    if (stored && (stored.version !== 1 || stored.sessionId !== owner.sessionId || stored.runId !== runId)) throw new Error('Trace ownership is damaged.');
    if (!stored) {
      // Commit the session-owned index before either the sidecar or trace bytes.
      // A later target in a batch reads this index afresh, so an owner created
      // after the batch's sidecar scan cannot evade physical recycling.
      const relativeFile = base.path.slice(owner.root.path.replace(/\/$/u, '').length + 1);
      if (!/^interaction-logs\/\d{4}-\d{2}-\d{2}\/run-[^/]+\.jsonl$/u.test(relativeFile)) throw new Error('Trace path is outside its managed log root.');
      const indexUri = traceOwnerIndexUri(owner.root, owner.sessionId);
      if (owner.root.scheme === 'file') await assertManagedStoragePath(owner.root, indexUri);
      const index = await readAssociatedJson(indexUri);
      if (index && (index.version !== 1 || index.sessionId !== owner.sessionId || !Array.isArray(index.runs))) throw new Error('Trace owner index is damaged.');
      const runs = (index?.runs as Array<{ runId: string; relativeFile: string }> ?? []).filter(run => run.runId !== runId);
      runs.push({ runId, relativeFile });
      await writeJsonAtomic(indexUri, { version: 1, sessionId: owner.sessionId, runs }, { durable: true });
      await writeJsonAtomic(uri, { version: 1, sessionId: owner.sessionId, runId }, { durable: true });
    }
  };
  // Deletion is checked without the gate; only first-time ownership is gated.
  await authority.assertSessionIdWritable(owner.sessionId);
  const key = ownershipKey(owner, runId);
  const gateCommit = owner.root.scheme === 'file' && !ownedRuns.has(key);
  if (gateCommit) {
    await withAssociatedSessionStoreGate(owner.root, 'trace-ownership', owner.sessionId, async () => {
      await authority.assertSessionIdWritable(owner.sessionId);
      await commitOwnership();
      ownedRuns.add(key);
    });
  }
  await authority.assertSessionIdWritable(owner.sessionId);
  return work();
}

/** Runs whose ownership records this process has already committed. */
const ownedRuns = new Set<string>();
const listeners = new Set<(event: InteractionTraceEvent) => void>();
export function recordLocalPerformance(event: InteractionTraceEvent): void {
  for (const listener of listeners) { try { listener(event); } catch { /* telemetry cannot fail a durable operation */ } }
}
export function subscribeLocalPerformance(listener: (event: InteractionTraceEvent) => void): () => void {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
const KEYS = new Set(['activationId', 'runtimeMarker', 'packageVersion', 'requestProtocolVersion', 'supportedRequestProtocolVersion', 'supportedToolSchemaVersion', 'supportedToolSchemaSha256',
  'sessionId', 'taskId', 'epochIndex', 'requestId', 'attempt', 'attemptIndex', 'phase', 'status', 'ok', 'reason',
  'stopReason', 'finishReason', 'toolName', 'toolNames', 'factCategories', 'action', 'durationMs', 'elapsedMs', 'headersMs', 'firstContentMs', 'firstChunkMs',
  'estimatedPromptTokens', 'afterEstimatedPromptTokens', 'netReleasedTokens', 'summaryInputTokens', 'summaryOutputTokens',
  'protectedMessageCount', 'compressibleMessageCount', 'bytesWritten', 'objectsWritten', 'snapshotMs', 'encodeMs', 'commitMs',
  'loadMs', 'queueMs', 'processingMs', 'queueDepth', 'childId', 'nodesVisited', 'hashMs', 'objectIoMs', 'eventLoopMaxMs', 'eventLoopP95Ms', 'droppedEvents', 'bodyDelivered', 'envelopeBytes', 'modelMaxOutputTokens', 'costKnown',
  'actualMaxOutputTokens', 'estimatedInputTokens', 'inputBudgetTokens', 'safetyTokens', 'effectiveWindowTokens', 'limitSource', 'eventScope',
  'runCloseMs', 'statusLagMs', 'flushStateMs', 'releaseMs', 'persistMs', 'gateWaitMs', 'writerWaitMs', 'queueWaitMs',
  'continuationRounds', 'phase', 'gateKind', 'gateName', 'gateOutcome', 'participants', 'ownProcessCompetitors',
  'holdMs', 'store', 'attempt']);

/** Independent bounded tail: four 256 KiB segments, at most 256 KiB queued.
 * Only whitelisted scalars enter this log, never history, arguments or output. */
export class PerformanceTrace {
  private queue: string[] = [];
  private queuedBytes = 0;
  private dropped = 0;
  private totalDropped = 0;
  private sequence = 0;
  private slot = 0;
  private generation = 0;
  private segment = '';
  private drain?: Promise<void>;
  private timer?: ReturnType<typeof setTimeout>;
  private retryAfter = 0;
  private writeFailures = 0;
  private inFlightRemaining = 0;
  public constructor(private readonly base: vscode.Uri, private readonly runId: string,
    private readonly segmentBytes = 256 * 1024, private readonly maxQueuedBytes = 256 * 1024, private readonly owner?: TraceOwnership) {}
  public record(event: InteractionTraceEvent): void {
    if (!/^(run_|upstream_(attempt|http|retry|model)|provider_first|context_|request_output|tool_(call|result|delivery)|checkpoint_|progress_|projection_|event_loop|storage_)/u.test(event.type)) return;
    const scalars: Record<string, unknown> = {};
    for (const [key, value] of Object.entries({ ...event, ...(event.compression as object ?? {}) })) {
      if (KEYS.has(key) && (typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)
        || typeof value === 'string' && value.length <= 160)) scalars[key] = value;
    }
    const line = JSON.stringify({ ts: new Date().toISOString(), monotonicMs: performance.now(), runId: this.runId,
      seq: ++this.sequence, type: event.type, ...scalars }) + '\n';
    if (this.queuedBytes + Buffer.byteLength(line) > this.maxQueuedBytes) { this.dropped++; this.totalDropped++; return; }
    this.queue.push(line); this.queuedBytes += Buffer.byteLength(line);
    if (!this.timer && performance.now() >= this.retryAfter) { this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, 100); this.timer.unref?.(); }
  }
  public async flush(): Promise<void> {
    if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
    if (this.drain) return this.drain;
    if (performance.now() < this.retryAfter) return;
    // One bounded in-flight batch plus one bounded queue. Slow storage must not
    // create an unbounded chain of promises retaining already drained batches.
    this.drain = withOwnedTraceWrite(this.base, this.runId, this.owner, () => this.drainQueue()).catch(() => {
      this.writeFailures++;
      this.dropped += this.inFlightRemaining; this.totalDropped += this.inFlightRemaining; this.inFlightRemaining = 0;
      // Bounded best-effort recovery: no timer retries during an outage. A later
      // event/flush retries after backoff; the index reports the diagnostic gap.
      this.retryAfter = performance.now() + 1000;
    })
      .finally(() => { this.drain = undefined; });
    return this.drain;
  }
  private async drainQueue(): Promise<void> {
    while (this.queue.length || this.dropped) {
      const lines = this.queue; this.queue = []; this.queuedBytes = 0;
      if (this.dropped) { lines.push(JSON.stringify({ type: 'performance_events_dropped', runId: this.runId, count: this.dropped, seq: ++this.sequence }) + '\n'); this.dropped = 0; }
      this.inFlightRemaining = lines.length;
      for (const line of lines) {
        if (Buffer.byteLength(this.segment) + Buffer.byteLength(line) > this.segmentBytes) {
          await this.writeSegment(); this.slot = (this.slot + 1) % 4; this.generation++; this.segment = '';
        }
        this.segment += line;
        this.inFlightRemaining--;
      }
      await this.writeSegment();
      await writeJsonAtomic(vscode.Uri.parse(`${this.base.toString()}.perf-index.json`), {
        version: 1, runId: this.runId, activeSlot: this.slot, generation: this.generation, lastSequence: this.sequence,
        segmentCount: 4, segmentBytes: this.segmentBytes, sampled: false, rotated: this.generation > 0,
        droppedEvents: this.totalDropped, writeFailures: this.writeFailures, queueLimitBytes: this.maxQueuedBytes
      });
    }
  }
  private async writeSegment(): Promise<void> {
    const uri = vscode.Uri.parse(`${this.base.toString()}.perf-${this.slot}.jsonl`);
    await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(uri, '..'));
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(this.segment));
  }
}

export function withPerformanceTrace(trace: AgentInteractionTrace, base: vscode.Uri, scope?: { sessionId?: string; taskId?: string }, owner?: TraceOwnership): AgentInteractionTrace {
  const perf = new PerformanceTrace(base, trace.runId, undefined, undefined, owner);
  const loop = monitorEventLoopDelay({ resolution: 20 }); loop.enable();
  const record = (event: InteractionTraceEvent) => perf.record({ ...scope, ...event });
  const listener = (event: InteractionTraceEvent) => {
    if (!scope?.sessionId || event.sessionId !== scope.sessionId) return;
    if (event.runId && event.runId !== trace.runId) return;
    if (event.taskId && scope.taskId && event.taskId !== scope.taskId) return;
    // Session storage work has no unique requesting run when parent/child saves
    // overlap. Label shared observations rather than inventing run attribution.
    record({ ...event, eventScope: event.runId ? 'run' : event.taskId ? 'task' : 'session_shared' });
  };
  listeners.add(listener);
  const sample = () => { record({ type: 'event_loop', eventLoopMaxMs: loop.max / 1e6, eventLoopP95Ms: loop.percentile(95) / 1e6 }); loop.reset(); };
  const timer = setInterval(sample, 5000); timer.unref?.();
  let closed = false;
  return {
    runId: trace.runId, logUri: trace.logUri, enabled: trace.enabled, level: trace.level, logRawStream: trace.logRawStream,
    includesPayload: level => trace.includesPayload(level),
    record: event => { record(event); trace.record(event); },
    flush: async () => { await Promise.all([trace.flush(), perf.flush()]); },
    close: async () => {
      if (!closed) { closed = true; sample(); clearInterval(timer); loop.disable(); listeners.delete(listener); }
      await Promise.all([trace.flush(), perf.flush()]);
    }
  };
}
