import type { AgentRequest, AgentResponse } from '../shared/types';
import type { RunCheckpoint } from './runCheckpoint';
import { isDraftEditPreparationTool, RUN_DRAFT_TOOL_NAME, RUN_VALIDATION_TOOL_NAME } from './protocol';

/** Check capabilities, never the contents of a command. Keep the frozen tool schema intact. */
export function readonlyToolError(request: AgentRequest | undefined, toolName: string): string | undefined {
  if (request?.approvalMode !== 'readonly') return undefined;
  if (!isDraftEditPreparationTool(toolName) && toolName !== RUN_VALIDATION_TOOL_NAME
    && !(request.subagentContext && toolName === RUN_DRAFT_TOOL_NAME)) return undefined;
  return JSON.stringify({ ok: false, executed: false, toolName, errorType: 'readonly_edit_forbidden',
    error: 'Read-only mode: continue investigating and describe the change in text. / 只读模式下请继续调查，用文字说明修改方案。' });
}

export function hasFileArtifacts(response?: AgentResponse): boolean {
  return Boolean(response?.changeSet || response?.draftEdits?.length);
}

export function validReadonlyCheckpoint(cp: RunCheckpoint): boolean {
  if (cp.request.approvalMode !== 'readonly') return true;
  const state = cp.state;
  const executing = state?.pending?.executing;
  return !state?.draftEdits?.length && !hasFileArtifacts(cp.finalResponse) && !state?.validationRunCount
    && !state?.validationState?.pendingDraftEditIds?.length
    && (!executing || !readonlyToolError(cp.request, executing.name))
    && !(cp.request.subagentContext && (state?.draftRuns?.length || cp.finalResponse?.draftRuns?.length));
}
