import { analyzeCommand } from '../approvals/authorization/commandSemantics';
import type {
  DraftRunBoundaryDecision,
  DraftRunBoundarySource,
  DraftRunEnforcement,
  DraftRunSpec
} from '../shared/types';

/** Every platform runs project commands and fixed validation directly with the
 * VS Code extension host account's permissions. */
export interface ExecutionBackendPlan {
  kind: 'host';
  enforcement: 'none';
  boundarySource: 'project_execution_host';
  explicitHost: true;
  available: true;
}

/** One deterministic choice shared by proposal display, approval and dispatch. */
export function resolveExecutionBackendPlan(): ExecutionBackendPlan {
  return { kind: 'host', enforcement: 'none', boundarySource: 'project_execution_host', explicitHost: true, available: true };
}

/** Facts recorded on dispatch and on the pending card. */
export interface ExecutionBoundaryFacts {
  enforcement: DraftRunEnforcement;
  boundarySource: DraftRunBoundarySource;
}

export function describeExecutionBoundaryFacts(
  kind: 'host' | 'git_transport' | 'restricted_python'
): ExecutionBoundaryFacts {
  switch (kind) {
    case 'host':
      return { enforcement: 'none', boundarySource: 'project_execution_host' };
    case 'git_transport':
      return { enforcement: 'full', boundarySource: 'git_transport' };
    case 'restricted_python':
      return { enforcement: 'full', boundarySource: 'restricted_python' };
  }
}

/** New proposals record the fixed host boundary. Legacy persisted decisions are
 * normalized separately so old records remain readable. */
export function pendingBoundaryDecision(spec: DraftRunSpec): DraftRunBoundaryDecision | undefined {
  // Git transport and restricted Python validation keep their own boundaries
  // and are reported from the verified dispatch facts only.
  if (spec.restricted || analyzeCommand(spec).gitRemote) return undefined;
  return { version: 1, boundary: 'host', enforcement: 'none', boundarySource: 'project_execution_host' };
}
