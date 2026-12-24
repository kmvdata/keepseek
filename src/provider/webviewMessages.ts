import type { KeepseekLanguage } from '../shared/i18n';
import type { AgentSettings, ApprovalMode, SafeNpmScript, DraftRunBatchSnapshot } from '../shared/types';
import type { ModelSourceProvider } from '../accounts/types';

export interface PromptReferenceInput {
  path: string;
  kind?: 'file' | 'directory';
  startLine?: number;
  endLine?: number;
  startColumn?: number;
  endColumn?: number;
}

/**
 * One composer image crossing the webview -> host bridge.
 *
 * Either it still carries its bytes once (`dataUrl`), or the host already staged
 * it for this session and only the id is sent. The host re-validates magic bytes
 * and geometry before storing a blob, and the message keeps only the resulting
 * sha256.
 */
export interface PromptImageInput {
  /** One-shot bridge payload; absent once the host holds a staged copy. */
  dataUrl?: string;
  /** Set when the host already staged this image: the submit path then carries
   * this id instead of the bytes. */
  stagedId?: string;
  declaredMimeType?: string;
  sourceName?: string;
  originalBytes?: number;
  originalWidth?: number;
  originalHeight?: number;
  reportedWidth?: number;
  reportedHeight?: number;
}

export type WebviewMessage =
  | { type: 'setApprovalMode'; sessionId: string; mode: ApprovalMode }
  | { type: 'ready' }
  | { type: 'retryInteraction' }
  | { type: 'startupRendered'; revision?: number }
  | { type: 'loadOlderMessages' }
  | { type: 'refreshBalance' }
  | { type: 'sendPrompt'; attachments?: PromptImageInput[]; requestId?: string; sessionId?: string; stateRevision?: number; prompt: string; sourceId: string; modelId: string; settings?: Partial<AgentSettings>; references?: PromptReferenceInput[]; skillIds?: string[] }
  | { type: 'editUserPrompt'; attachments?: PromptImageInput[]; requestId?: string; sessionId?: string; stateRevision?: number; messageId: string; prompt: string; sourceId: string; modelId: string; settings?: Partial<AgentSettings>; references?: PromptReferenceInput[]; skillIds?: string[] }
  | { type: 'abortPrompt'; operationId?: string; sessionId?: string }
  | { type: 'continueAgentTask'; messageId: string }
  | { type: 'continueRepair' }
  | { type: 'newSession' }
  | { type: 'selectSession'; sessionId: string }
  | { type: 'toggleSessionFavorite'; sessionId: string }
  | { type: 'dismissSessionRun'; sessionId: string }
  | { type: 'renameSession'; sessionId: string; title: string }
  | { type: 'regenerateSessionTitle'; sessionId: string; requestId: string }
  | { type: 'deleteSessions'; sessionIds: string[] }
  | { type: 'listOtherWorkspaces' }
  | { type: 'loadOtherWorkspaceSessions'; workspaceKey: string }
  | { type: 'copyOtherWorkspaceSession'; workspaceKey: string; sessionId: string }
  | { type: 'deleteOtherWorkspaceSessions'; workspaceKey: string; sessionIds: string[] }
  | { type: 'deleteOtherWorkspace'; workspaceKey: string }
  | { type: 'setSelectedModel'; requestId: string; sourceId: string; modelId: string }

  | { type: 'setSubagentModel'; mode: 'follow-main' | 'fixed'; profile?: 'research' | 'review' | 'proposal'; sourceId?: string; modelId?: string }
  | { type: 'cancelPendingModelSelection'; requestId: string }
  | { type: 'setAgentSettings'; settings: Partial<AgentSettings> }
  | { type: 'setDebugMode'; enabled: boolean }
  | { type: 'openCurrentSessionLog' }
  | { type: 'openRunTrace'; messageId: string }
  | { type: 'openSubagentDiagnostic'; subagentId: string; diagnosticId: string }
  | { type: 'startBackgroundRun'; script: SafeNpmScript; maxRounds: number }
  | { type: 'resumeBackgroundRun' }
  | { type: 'stopBackgroundRun' }
  | { type: 'openApiSettings' }
  | { type: 'openHistorySettings' }
  | { type: 'previewHistoryCleanup'; requestId: string; scope: 'current' | 'all'; mode: 'olderThan' | 'all'; days?: number }
  | { type: 'requestHistoryCleanup'; requestId: string; previewToken: string }
  | { type: 'dismissHistoryCleanupPreview'; requestId: string }
  | { type: 'getHistoryCleanupState'; requestId: string }
  | { type: 'setModelRequestTimeout'; seconds: number }
  | {
      type: 'addModel';
      sourceId?: string;
      provider: ModelSourceProvider;
      name?: string;
      apiKey: string;
      baseUrl: string;
      modelId?: string;
      contextWindowTokens?: number;
      maxOutputTokens?: number;
    }
  | { type: 'deleteModel'; sourceId: string; modelId: string }
  | { type: 'setModelEnabled'; sourceId: string; modelId: string; enabled: boolean }
  | { type: 'setAllModelsEnabled'; sourceId: string; enabled: boolean }
  | { type: 'setDefaultModel'; sourceId: string; modelId: string }
  | { type: 'setModelContextWindow'; sourceId: string; modelId: string; contextWindowTokens: number }
  | { type: 'setModelMaxOutput'; sourceId: string; modelId: string; maxOutputTokens: number }
  | { type: 'setModelVision'; sourceId: string; modelId: string; vision: boolean }
  | { type: 'saveModelSource'; sourceId: string; name?: string; apiKey: string; baseUrl: string }
  | { type: 'deleteModelSource'; sourceId: string }
  | { type: 'refreshSourceModels'; sourceId: string }
  | { type: 'testSourceConnection'; provider: ModelSourceProvider; apiKey: string; baseUrl: string }
  | { type: 'setSessionRangeDays'; days: number }
  | { type: 'setLanguage'; language: KeepseekLanguage }
  | { type: 'addCurrentFile' }
  | { type: 'pickWorkspaceFiles' }
  | { type: 'pickExternalFiles' }
  | { type: 'pickExternalFileReferences' }
  | { type: 'pickExternalDirectoryReference' }
  | { type: 'requestMessageImagePreviews'; sessionId: string; sha256s: string[] }
  | { type: 'openMessageImage'; sessionId: string; sha256: string }
  | {
      type: 'beginDroppedFileUpload';
      requestId: string;
      sessionId: string;
      name: string;
      size: number;
      mimeType?: string;
      lastModified?: number;
    }
  | { type: 'appendDroppedFileUpload'; uploadId: string; offset: number; dataBase64: string }
  | { type: 'finishDroppedFileUpload'; uploadId: string }
  | { type: 'abortDroppedFileUpload'; uploadId: string }
  | { type: 'requestDroppedFileFallback'; sessionId?: string; reason?: string; count?: number }
  | { type: 'ingestComposerImagePaths'; paths: string[]; sessionId?: string }
  | { type: 'dismissImageDropHint' }
  | { type: 'saveReferenceTargets'; paths: string[] }
  | { type: 'stageComposerImage'; clientId: string; sessionId: string; image: PromptImageInput }
  | { type: 'requestReferenceResources'; requestId: string }
  | { type: 'requestSkills' }
  | { type: 'requestSessionRunRows' }
  | { type: 'selectProjectScope' }
  | { type: 'openSkill'; skillId: string }
  | { type: 'setSkillWorkspaceDefault'; skillId: string; enabled: boolean }
  | {
      type: 'createSkillFromPrompt';
      requestId: string;
      name: string;
      description: string;
      references?: PromptReferenceInput[];
      sourceId: string;
      modelId: string;
      scope: 'workspace' | 'global';
      /** Effort of this single generation; it never writes session settings. */
      thinkingEnabled?: boolean;
      reasoningEffort?: 'high' | 'max';
    }
  | { type: 'cancelCreateSkill'; requestId: string }
  /** Ask the host for the current snapshot of one Skill creation task. Used on
   * reconnect and by the UI watchdog instead of inferring liveness from silence. */
  | { type: 'querySkillCreationTask'; requestId: string; taskId?: string }
  /** Apply the two drafted Skill files as one transaction. */
  | { type: 'applySkillCreation'; taskId: string; requestId: string }
  | { type: 'requestClipboardText'; requestId: string }
  | { type: 'writeClipboardText'; text: string; requestId?: string }
  | { type: 'readPath'; path: string }
  | { type: 'openFileReference'; path: string; startLine: number; endLine: number; startColumn: number; endColumn: number }
  | { type: 'openDirectoryReference'; path: string }
  | { type: 'removeContextFile'; uri: string }
  | { type: 'clearContext' }
  | { type: 'applyDraftEdit'; id: string; requestId: string }
  | { type: 'discardDraftEdit'; id: string; requestId: string }
  | { type: 'openDraftDiff'; id: string }
  | { type: 'openDraftEditFile'; id: string }
  | { type: 'applyChangeSet'; id: string; requestId: string }
  | { type: 'discardChangeSet'; id: string; requestId: string }
  | { type: 'revertDraftEdit'; id: string; requestId: string }
  | { type: 'revertChangeSet'; id: string; requestId: string }
  | { type: 'applyAllDraftEdits'; requestId?: string }
  | { type: 'discardAllDraftEdits'; requestId?: string }
  | { type: 'approveDraftRun'; id: string; specHash: string; autoContinue?: boolean }
  | { type: 'approveDraftRunBatch'; snapshot: DraftRunBatchSnapshot }
  | { type: 'cancelDraftRunBatch'; operationId: string }
  | { type: 'rejectDraftRun'; id: string }
  | { type: 'cancelDraftRun'; id: string }
  | { type: 'cloneDraftRun'; id: string }
  | { type: 'releaseDraftRunDependency'; id: string; specHash: string }
  | { type: 'authorizeDraftRunCwd'; id: string }
  | { type: 'openDraftRunTerminal'; id: string };
