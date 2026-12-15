import { isRecord } from './errors';
import type { AgentSettings, ApprovalMode, ChatSession, ModelSelection } from './types';

/**
 * Session-owned command-menu values.
 *
 * The four rows of `/命令行菜单` (main model, approval mode, auto-compact
 * threshold, Effort) are decisions of one conversation, not of the project.
 * `ChatSession` carries them; the workspace configuration no longer does.
 *
 * `commandSettingsVersion === 1` marks a body written by this design. A body
 * without it was written by the old project-wide design, where
 * `ChatSession.approvalMode` was only a mirror of a project choice: loading it
 * adopts the legacy project value once instead of treating a mirror as a user
 * decision (see `chatSessionStore.normalizeStoredSessions`).
 */
export const SESSION_COMMAND_SETTINGS_VERSION = 1;

/** Ask, 80 % (balanced) and Effort Off: the defaults of a session with no parent. */
export const DEFAULT_SESSION_APPROVAL_MODE: ApprovalMode = 'ask';
export const DEFAULT_SESSION_AGENT_SETTINGS: AgentSettings = Object.freeze({
  thinkingEnabled: false,
  reasoningEffort: 'high',
  compressionThreshold: 'balanced'
});

export interface SessionCommandSettings {
  approvalMode: ApprovalMode;
  agentSettings: AgentSettings;
  /** Absent means "follow the system default model", never a hidden choice. */
  modelSelection?: ModelSelection;
}

export function isApprovalMode(value: unknown): value is ApprovalMode {
  return value === 'readonly' || value === 'ask' || value === 'approve-all';
}

export function crossesReadonlyBoundary(before: unknown, after: unknown): boolean {
  return (before === 'readonly') !== (after === 'readonly');
}

export function normalizeSessionApprovalMode(value: unknown): ApprovalMode {
  return isApprovalMode(value) ? value : DEFAULT_SESSION_APPROVAL_MODE;
}

/**
 * Accept only the shapes the runtime profiles can consume; an unknown effort or
 * threshold degrades to the documented default instead of the old workspace
 * setting. Effort keeps a latent level while Thinking is off, so turning it back
 * on resumes High rather than resetting the position.
 */
export function normalizeSessionAgentSettings(
  value: unknown,
  fallback: AgentSettings = DEFAULT_SESSION_AGENT_SETTINGS
): AgentSettings {
  const record = isRecord(value) ? value : undefined;
  return {
    thinkingEnabled: typeof record?.thinkingEnabled === 'boolean' ? record.thinkingEnabled : fallback.thinkingEnabled,
    reasoningEffort: record?.reasoningEffort === 'max'
      ? 'max'
      : record?.reasoningEffort === 'high' ? 'high' : fallback.reasoningEffort,
    compressionThreshold: record?.compressionThreshold === 'aggressive'
      ? 'aggressive'
      : record?.compressionThreshold === 'cache'
        ? 'cache'
        : record?.compressionThreshold === 'balanced' ? 'balanced' : fallback.compressionThreshold
  };
}

export function normalizeSessionModelSelection(value: unknown): ModelSelection | undefined {
  if (!isRecord(value)) return undefined;
  const sourceId = typeof value.sourceId === 'string' ? value.sourceId.trim() : '';
  const modelId = typeof value.modelId === 'string' ? value.modelId.trim() : '';
  return sourceId && modelId ? { sourceId, modelId } : undefined;
}

/** The values every consumer must use: never read a raw session field directly. */
export function resolveSessionCommandSettings(
  session: Pick<ChatSession, 'approvalMode' | 'agentSettings' | 'modelSelection'>
): SessionCommandSettings {
  return {
    approvalMode: normalizeSessionApprovalMode(session.approvalMode),
    agentSettings: normalizeSessionAgentSettings(session.agentSettings),
    modelSelection: normalizeSessionModelSelection(session.modelSelection)
  };
}

/** Inheritance is a snapshot: the new session keeps the values it was created with. */
export function cloneSessionCommandSettings(settings: SessionCommandSettings): SessionCommandSettings {
  return {
    approvalMode: settings.approvalMode,
    agentSettings: { ...settings.agentSettings },
    ...(settings.modelSelection ? { modelSelection: { ...settings.modelSelection } } : {})
  };
}