import type { ReadonlyCommands } from './readonlyCommands';
import { randomUUID } from 'node:crypto';
import type { DraftRun, ExecutionPermit } from '../shared/types';

const PERMIT_TTL_MS = 30_000;

export class DraftRunAuthorizationService {
  public createUserClickPermit(draftRun: DraftRun): ExecutionPermit {
    if (draftRun.historyInvalidationId || draftRun.historyOriginUnverified) throw new Error('DraftRun was detached by editing its source history.');
    // Full access: argv shape is reported, not enforced. Git rejects a malformed
    // commit itself, and that real result is more useful than a preflight stop.
    return this.createPermit(draftRun, 'user_click');
  }

  public createReadonlyPermit(draftRun: DraftRun, investigation: ReadonlyCommands): ExecutionPermit {
    if (!investigation.allows(draftRun) || draftRun.historyInvalidationId || draftRun.historyOriginUnverified
      || draftRun.authorizationSource !== 'readonly_policy' || draftRun.spec.launch?.kind !== 'shell') {
      throw new Error('Invalid read-only command authorization.');
    }
    return this.createPermit(draftRun, 'readonly_policy');
  }

  private createPermit(draftRun: DraftRun, source: ExecutionPermit['source']): ExecutionPermit {
    return {
      draftRunId: draftRun.id,
      specHash: draftRun.specHash,
      source,
      allowedEffects: [...draftRun.effectAssessment.effects],
      policyVersion: 1,
      expiresAt: Date.now() + PERMIT_TTL_MS,
      nonce: randomUUID()
    };
  }
}