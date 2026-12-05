import { analyzeCommand, isReadOnlyCommandSemantics } from '../approvals/authorization/commandSemantics';
import {
  getConfiguredExecutionBackend,
  getConfiguredProjectExecution,
  type ExecutionBackendSelection,
  type ProjectExecutionSelection
} from '../shared/config';
import type {
  DraftRunBoundaryDecision,
  DraftRunBoundaryKind,
  DraftRunBoundarySource,
  DraftRunEnforcement,
  DraftRunSpec
} from '../shared/types';

/** Explicit user choice when no isolation backend exists on Windows. */
export const HOST_EXECUTION_CONSENT_MESSAGE = 'No isolation backend is available on this machine, and this command writes to the filesystem. Run it with host permissions? / '
  + '本机没有可用的隔离后端，该命令会写入文件系统。以宿主权限运行？';
export const ACL_BACKEND_NOT_READY_MESSAGE = 'The ACL execution backend is not ready yet. / ACL 后端尚未就绪。';

export type NativeExecutionBoundaryKind = Exclude<DraftRunBoundaryKind, 'git_transport' | 'restricted_python'>;

export interface ExecutionBackendPlan {
  kind: NativeExecutionBoundaryKind;
  enforcement: DraftRunEnforcement;
  boundarySource: DraftRunBoundarySource;
  /** `projectExecution=host` is the highest-priority explicit selection. */
  explicitHost: boolean;
  /** False only for the Windows auto fallback that has no ACL backend yet. */
  available: boolean;
}

export interface ExecutionBackendPlanInput {
  platform?: NodeJS.Platform;
  projectExecution?: ProjectExecutionSelection;
  executionBackend?: ExecutionBackendSelection;
  /** Test seam for the phase-2 Windows ACL backend; production stays false. */
  aclReady?: boolean;
}

/** Phase 1 ships the restricted-token/ACL backend as design only. Until it is
 * verified it must never be reported as available, and `executionBackend=acl`
 * must fail closed instead of silently falling back. */
export function isAclExecutionBackendReady(): boolean {
  return false;
}

/** One deterministic choice shared by proposal display, approval and dispatch. */
export function resolveExecutionBackendPlan(input: ExecutionBackendPlanInput = {}): ExecutionBackendPlan {
  const platform = input.platform ?? process.platform;
  const mode = input.projectExecution ?? getConfiguredProjectExecution();
  if (mode === 'host') {
    return { kind: 'host', enforcement: 'none', boundarySource: 'project_execution_host', explicitHost: true, available: true };
  }
  const backend = input.executionBackend ?? getConfiguredExecutionBackend();
  if (backend === 'acl') {
    return { kind: 'acl', enforcement: 'partial', boundarySource: 'execution_backend_acl', explicitHost: false,
      available: input.aclReady ?? isAclExecutionBackendReady() };
  }
  if (platform === 'darwin') {
    return { kind: 'seatbelt', enforcement: 'full', boundarySource: 'execution_backend_auto', explicitHost: false, available: true };
  }
  if (platform === 'linux') {
    return { kind: 'bubblewrap', enforcement: 'full', boundarySource: 'execution_backend_auto', explicitHost: false, available: true };
  }
  if (input.aclReady ?? isAclExecutionBackendReady()) {
    return { kind: 'acl', enforcement: 'partial', boundarySource: 'execution_backend_auto', explicitHost: false, available: true };
  }
  return { kind: 'host', enforcement: 'none', boundarySource: 'readonly_no_backend', explicitHost: false, available: false };
}

export class HostExecutionConsentRequiredError extends Error {
  public constructor(message = HOST_EXECUTION_CONSENT_MESSAGE) {
    super(message);
    this.name = 'HostExecutionConsentRequiredError';
  }
}

/** True only for a Windows-auto write command that has no backend. Read-only
 * commands use the host channel without consent and never reach this. */
export function needsHostExecutionConsent(spec: DraftRunSpec): boolean {
  const plan = resolveExecutionBackendPlan();
  if (plan.kind !== 'host' || plan.explicitHost) return false;
  const semantics = analyzeCommand(spec);
  if (semantics.gitRemote || spec.restricted) return false;
  return !isReadOnlyCommandSemantics(semantics);
}

/** Facts recorded on dispatch and on the pending card. */
export interface ExecutionBoundaryFacts {
  enforcement: DraftRunEnforcement;
  boundarySource: DraftRunBoundarySource;
  readonly?: true;
}

export function describeExecutionBoundaryFacts(kind: DraftRunBoundaryKind,
  options: { readonlyFallback?: boolean; readonly?: boolean } = {}): ExecutionBoundaryFacts {
  switch (kind) {
    case 'host':
      return options.readonlyFallback
        ? { enforcement: 'none', boundarySource: 'readonly_no_backend', ...(options.readonly ? { readonly: true as const } : {}) }
        : { enforcement: 'none', boundarySource: 'project_execution_host' };
    case 'acl':
      return { enforcement: 'partial', boundarySource: 'execution_backend_acl' };
    case 'seatbelt':
    case 'bubblewrap':
      return { enforcement: 'full', boundarySource: 'execution_backend_auto' };
    case 'git_transport':
      return { enforcement: 'full', boundarySource: 'git_transport' };
    case 'restricted_python':
      return { enforcement: 'full', boundarySource: 'restricted_python' };
  }
}

/** Pending-card plan. Only the degraded Windows auto path is disclosed before
 * approval; every other backend is reported from the verified dispatch facts. */
export function pendingBoundaryDecision(spec: DraftRunSpec): DraftRunBoundaryDecision | undefined {
  const plan = resolveExecutionBackendPlan();
  if (plan.explicitHost || plan.kind !== 'host') return undefined;
  const semantics = analyzeCommand(spec);
  // Git transport and restricted validation have their own boundary and never
  // use the project execution profile.
  if (semantics.gitRemote || spec.restricted) return undefined;
  const readonly = isReadOnlyCommandSemantics(semantics);
  return {
    version: 1,
    boundary: 'host',
    enforcement: 'none',
    boundarySource: 'readonly_no_backend',
    ...(readonly ? { readonlyOnly: true as const } : { requiresConsent: true as const })
  };
}