import type { DraftRun, DraftRunProposal } from '../shared/types';

type CommandIdentity = Pick<DraftRun, 'id' | 'sessionId' | 'agentRunId' | 'messageId' | 'specHash'>;

/**
 * One live investigation segment. Nothing here is reconstructed from disk or
 * from a card. A mode change, Stop, or a new segment revokes the whole object.
 */
export class ReadonlyCommands {
  private readonly hashes = new Map<string, string>();
  private readonly excluded: Set<string>;
  private segment?: string;
  private sealed = false;

  public constructor(private readonly sessionId: string, private readonly messageId: string,
    previous: readonly DraftRunProposal[] = []) {
    this.excluded = new Set(previous.map(item => item.id));
  }

  /** Called only for a new entry in the host's proposal store, including at checkpoint time. */
  public register(run: DraftRun): void {
    if (this.sealed || this.excluded.has(run.id) || run.sessionId !== this.sessionId || run.messageId !== this.messageId
      || !run.agentRunId || run.spec.launch?.kind !== 'shell' || run.spec.restricted || run.reproposedFromDraftRunId
      || run.historyInvalidationId || run.historyOriginUnverified || run.status !== 'pending') return;
    this.segment ??= run.agentRunId;
    if (run.agentRunId === this.segment) this.hashes.set(run.id, run.specHash);
  }

  public contains(run: CommandIdentity): boolean {
    return this.sessionId === run.sessionId && this.messageId === run.messageId && this.segment === run.agentRunId
      && this.hashes.has(run.id) && this.hashes.get(run.id) === run.specHash;
  }

  public seal(): void { this.sealed = true; }
  public revoke(): void { this.hashes.clear(); this.sealed = true; }
  public allows(run: CommandIdentity): boolean { return this.sealed && this.contains(run); }
}
