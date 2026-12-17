/**
 * Compile-time shape of the Host -> Webview state payloads.
 *
 * The Webview is generated as a string (`getScript()`), so a shared TypeScript
 * interface cannot cross the bridge. What this module can do is make the Host
 * side complete: every field a projection publishes belongs to one key union,
 * and each projection must state the keys it always sends. Omitting a field from
 * a projection, or publishing a key no projection owns, then fails `tsc` instead
 * of silently leaving the Webview on an old value.
 *
 * Values stay `unknown` on purpose. This is a completeness contract, not a
 * validator: the Webview merges whatever arrives with `Object.assign`, so a
 * mistyped value is a different (runtime) concern than a missing field. Typing
 * every field here would duplicate the projection's own expression types for no
 * checking the merge can use.
 */

/** Every top-level key any Host -> Webview state payload may carry. */
export type WebviewStateKey =
  | 'activeDraftRunId'
  | 'activeSessionId'
  | 'agentActivity'
  | 'agentSettings'
  | 'approvalMode'
  | 'approveAll'
  | 'attachmentImageMaxEdge'
  | 'authorizedExternalExecutionUris'
  | 'authorizedExternalReferenceUris'
  | 'backgroundAvailableScripts'
  | 'backgroundDefaults'
  | 'backgroundRun'
  | 'canPickFilesAndFoldersTogether'
  | 'changeSets'
  | 'commandSettingsReadiness'
  | 'contextFiles'
  | 'contextUsage'
  | 'contextUsageSessionId'
  | 'debugMode'
  | 'draftRunBatch'
  | 'draftRunBatchHistory'
  | 'draftRunBatchSnapshots'
  | 'draftRuns'
  | 'extensionInfo'
  | 'hasCurrentSessionLog'
  | 'hasOlderMessages'
  | 'imageDropNeedsShift'
  | 'imageLane'
  | 'interaction'
  | 'isBusy'
  | 'isMac'
  | 'language'
  | 'maxFileBytes'
  | 'maxDroppedFileBytes'
  | 'messages'
  | 'modelRequestTimeoutSeconds'
  | 'modelSelection'
  | 'models'
  | 'queuedDraftRunDecision'
  | 'repairLoop'
  | 'selectedModelId'
  | 'selectedSourceId'
  | 'sessionRangeDays'
  | 'sessionRunStatuses'
  | 'sessionSummaries'
  | 'skills'
  | 'startup'
  | 'subagentModelSetting'
  | 'subagentModelSettings'
  | 'subagents'
  | 'taskPlan'
  | 'titleRegenerationCapability'
  | 'usageMetrics'
  | 'workspaceFolders';

type WebviewStateSlots = { [K in WebviewStateKey]: unknown };

/** Keys `postState()` always sends; `messages` and `hasOlderMessages` are paged out. */
export type FullStateKey = Exclude<WebviewStateKey, 'messages' | 'hasOlderMessages'>;

/** Keys `postLightweightState()` always sends; `approvalMode` is session-dependent. */
export type LightweightStateKey =
  | 'activeSessionId'
  | 'changeSets'
  | 'commandSettingsReadiness'
  | 'draftRuns'
  | 'extensionInfo'
  | 'hasOlderMessages'
  | 'imageDropNeedsShift'
  | 'imageLane'
  | 'interaction'
  | 'isBusy'
  | 'isMac'
  | 'language'
  | 'messages'
  | 'queuedDraftRunDecision'
  | 'canPickFilesAndFoldersTogether'
  | 'sessionRangeDays'
  | 'sessionRunStatuses'
  | 'sessionSummaries'
  | 'startup'
  | 'titleRegenerationCapability';

/** Keys `postStartupSettingsPatch()` always sends. */
export type StartupSettingsStateKey =
  | 'activeSessionId'
  | 'agentSettings'
  | 'approvalMode'
  | 'backgroundAvailableScripts'
  | 'commandSettingsReadiness'
  | 'imageDropNeedsShift'
  | 'imageLane'
  | 'interaction'
  | 'isBusy'
  | 'modelSelection'
  | 'models'
  | 'selectedModelId'
  | 'selectedSourceId'
  | 'sessionRangeDays'
  | 'startup'
  | 'subagentModelSetting'
  | 'subagentModelSettings'
  | 'titleRegenerationCapability';

/** A payload that must carry `Required` and may carry any other published key. */
type StatePayload<Required extends WebviewStateKey> =
  Pick<WebviewStateSlots, Required> & Partial<Pick<WebviewStateSlots, Exclude<WebviewStateKey, Required>>>;

export type FullStatePayload = StatePayload<FullStateKey>;
export type LightweightStatePayload = StatePayload<LightweightStateKey>;
export type StartupSettingsStatePayload = StatePayload<StartupSettingsStateKey>;
