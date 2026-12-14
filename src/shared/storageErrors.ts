/** Gate vocabulary and the single classification entry point for storage
 * failures. Storage "busy" is a transient, retryable state — never a storage
 * fault — so callers ask this module instead of inspecting messages. */

/** A gate protects exactly one shared mutable document. The kind says which
 * family owns the document; the name identifies it. Names carry hashes or
 * identifiers, never absolute paths or secrets. */
export type GateKeyKind = 'session' | 'associated-store' | 'index' | 'manifest' | 'plan-handoff' | 'other';
export interface GateKey { readonly kind: GateKeyKind; readonly name: string }
export interface GateParticipant { readonly pid: number; readonly ticket: number; readonly ownProcess: boolean }

export const gateKeyId = (key: GateKey): string => `${key.kind}:${key.name}`;

/** A gate is busy: a transient, retryable state — never a storage failure. */
export class StorageGateBusyError extends Error {
  public readonly name = 'StorageGateBusyError';
  public constructor(readonly gate: GateKey, readonly waitedMs: number, readonly participants: readonly GateParticipant[]) {
    super(`Storage gate is busy after ${Math.round(waitedMs)} ms: ${gateKeyId(gate)}`
      + ` (${participants.length} competing participant${participants.length === 1 ? '' : 's'})`);
  }
}
/** The gate snapshot kept losing a race for longer than its bounded retries. */
export class StorageGateUnverifiableError extends Error {
  public readonly name = 'StorageGateUnverifiableError';
  public constructor(readonly gate: GateKey, readonly detail: string) {
    super(`Storage gate ownership cannot be verified for ${gateKeyId(gate)}: ${detail}`);
  }
}
/** Same call chain re-entered a gate it already holds. An internal defect. */
export class StorageGateReentrancyError extends Error {
  public readonly name = 'StorageGateReentrancyError';
  public constructor(readonly gate: GateKey) {
    super(`Storage gate re-entered by the same call chain: ${gateKeyId(gate)}`);
  }
}

/** A wrapped failure keeps its type in `cause`: `DraftRunPersistenceError` and
 * `ToolEvidencePersistenceError` both add a layer, so a bare `instanceof` on the
 * outermost error would miss every transient gate failure. */
function causeChain(error: unknown, depth = 0): unknown[] {
  const links: unknown[] = [];
  let current: unknown = error;
  while (current !== undefined && current !== null && depth < 8) {
    links.push(current);
    current = (current as { cause?: unknown }).cause;
    depth += 1;
  }
  return links;
}

function namedWith(error: unknown, name: string, type: new (...args: never[]) => Error): boolean {
  return causeChain(error).some(link => link instanceof type
    || (typeof link === 'object' && (link as { name?: unknown }).name === name));
}

export function isStorageGateBusy(error: unknown): boolean {
  return namedWith(error, 'StorageGateBusyError', StorageGateBusyError as unknown as new (...args: never[]) => Error);
}
export function isStorageGateUnverifiable(error: unknown): boolean {
  return namedWith(error, 'StorageGateUnverifiableError', StorageGateUnverifiableError as unknown as new (...args: never[]) => Error);
}
export function isStorageGateReentrancy(error: unknown): boolean {
  return namedWith(error, 'StorageGateReentrancyError', StorageGateReentrancyError as unknown as new (...args: never[]) => Error);
}

/** Transient = retry later, never "storage is broken". Only these may be
 * deferred; a real I/O failure (EACCES/ENOSPC/damaged record) stays fatal. */
export function isTransientStorageError(error: unknown): boolean {
  return isStorageGateBusy(error) || isStorageGateUnverifiable(error);
}

/** Audit/UI-safe description: identity, wait and retryability, no payload. */
export function describeStorageError(error: unknown): string {
  for (const link of causeChain(error)) {
    if (link instanceof StorageGateBusyError) {
      return `storage gate busy: ${gateKeyId(link.gate)} after ${Math.round(link.waitedMs)} ms`;
    }
    if (link instanceof StorageGateUnverifiableError) {
      return `storage gate unverifiable: ${gateKeyId(link.gate)}`;
    }
  }
  return String((error as { message?: unknown })?.message ?? error);
}