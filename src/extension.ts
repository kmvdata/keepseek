import { KEEPSEEK_CONFIGURATION_NAMESPACE, KEEPSEEK_PUBLISHER } from './shared/identity';
import * as vscode from 'vscode';
import { KeepseekChatViewProvider } from './provider/KeepseekChatViewProvider';
import { GlobalSessionStorage } from './sessions/globalSessionStorage';
import { abortFromToken, backupOrphans, formatReport, gcMessage, listTargets, sweepAll } from './sessions/sessionObjectGc';
import { setGateHoldObserver, setGateWaitObserver } from './sessions/sessionDeletionAuthority';
import { recordLocalPerformance } from './agent/logging/performanceTrace';
import { ChatSessionStore, getCurrentWorkspaceSessionScope } from './sessions/chatSessionStore';
import { ProjectQueueService } from './sessions/queue/queueService';
import { getConfiguredKeepseekLanguage } from './shared/i18n';
import type { KeepseekExtensionInfo } from './shared/types';
import { StartupPerformanceTrace } from './shared/startupPerformance';
import { getRuntimeIdentity, initializeRuntimeIdentity } from './shared/runtimeIdentity';
import { getNativeStorageUri } from './shared/storageRoot';
import { getConfigurationRegistrationDiagnostics } from './shared/configurationRegistration';
import { getErrorMessage } from './shared/errors';
import { readLocalBuildStamp } from './shared/buildInfo';

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const startupTrace = new StartupPerformanceTrace();
  startupTrace.mark('activate-start');
  // Storage lock waits are the user-visible 'cannot send' window on slow shares.
  // The observation names the gate itself, so an associated-store stall is no
  // longer reported under a borrowed session identity, and a timeout is reported
  // at all (it used to be silent).
  setGateWaitObserver((observation) => recordLocalPerformance({
    type: 'storage_gate_wait',
    sessionId: observation.sessionId,
    gateKind: observation.key.kind,
    gateName: observation.key.name,
    gateWaitMs: observation.waitedMs,
    gateOutcome: observation.outcome,
    participants: observation.participants,
    ownProcessCompetitors: observation.ownProcessCompetitors
  }));
  setGateHoldObserver((observation) => recordLocalPerformance({
    type: 'storage_gate_hold',
    sessionId: observation.sessionId,
    gateKind: observation.key.kind,
    gateName: observation.key.name,
    holdMs: observation.holdMs,
    gateOutcome: observation.failed ? 'failed' : 'completed'
  }));
  initializeRuntimeIdentity({ extensionUri: context.extensionUri, extensionMode: context.extensionMode,
    version: readPackageString(context.extension.packageJSON.version, '0.0.0'), remoteName: vscode.env.remoteName });

  const storageUri = getNativeStorageUri();
  const globalSessionStorage = new GlobalSessionStorage(storageUri, startupTrace);
  const workspaceScope = getCurrentWorkspaceSessionScope();
  const projectQueue = new ProjectQueueService((workspaceKey) => globalSessionStorage.getProjectQueueUri(workspaceKey));
  const sessionStore = new ChatSessionStore(globalSessionStorage, getConfiguredKeepseekLanguage(), workspaceScope, projectQueue);
  // A project always opens a brand-new conversation: nothing is restored into
  // the composer. The history list is warmed in parallel with the view so that
  // sidebar can list previous conversations without delaying the first input.
  void sessionStore.warmUpHistorySummaries();
  let startSessionInitialization: (() => void) | undefined;
  const sessionInitialization = new Promise<void>((resolve, reject) => {
    startSessionInitialization = () => {
      void startupTrace.measure('current-workspace-sessions-loaded', async () => {
        await sessionStore.initialize({ fresh: true });
      }, () => ({ entries: sessionStore.getSessionSummaries().length })).then(resolve, reject);
    };
  });

  const provider = new KeepseekChatViewProvider(
    context.extensionUri,
    sessionStore,
    storageUri,
    context.globalState,
    createExtensionInfo(context),
    sessionInitialization,
    startupTrace
  );
  const webviewProvider = vscode.window.registerWebviewViewProvider(KeepseekChatViewProvider.viewType, provider, {
    webviewOptions: {
      retainContextWhenHidden: true
    }
  });
  startupTrace.mark('provider-registered');
  startSessionInitialization?.();
  // Bytes a committed tombstone already made unreachable (an interrupted
  // deletion, a reclaim that died) converge here, off the startup path.
  void globalSessionStorage.sweepOrphanedStorage().catch(() => undefined);

  context.subscriptions.push(
    provider,
    webviewProvider,
    vscode.commands.registerCommand('keepseek.showRuntimeDiagnostics', async () => {
      const document = await vscode.workspace.openTextDocument({ language: 'json', content: JSON.stringify({
        ...getRuntimeIdentity(), configuration: getConfigurationRegistrationDiagnostics(context.extension.packageJSON),
        sessionTitle: provider.getSessionTitleDiagnostics(), historyCleanup: provider.getHistoryCleanupDiagnostics(),
        composerReadiness: provider.getComposerReadinessDiagnostics()
      }, null, 2) });
      await vscode.window.showTextDocument(document, { preview: true });
    }),
    vscode.commands.registerCommand('keepseek.collectSessionObjects', async () => {
      const directory = globalSessionStorage.getWorkspaceSessionsDirectoryUri(workspaceScope.key);
      let targets: Awaited<ReturnType<typeof listTargets>>;
      try {
        targets = await listTargets(directory);
      } catch (error) {
        vscode.window.showWarningMessage(getErrorMessage(error));
        return;
      }
      if (!targets.length) {
        vscode.window.showInformationMessage(gcMessage('empty'));
        return;
      }
      // Phase 1 — report. The user decides on this project's real numbers, never
      // on an estimate.
      const preview = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: gcMessage('scanning'), cancellable: true
      }, (_progress, token) => sweepAll(targets, { dryRun: true, signal: abortFromToken(token) }));
      const answer = await vscode.window.showWarningMessage(formatReport(preview), { modal: true }, gcMessage('confirm'));
      if (answer !== gcMessage('confirm')) return;

      // Phase 2 — copy, then Phase 3 — delete. A sweep that deleted first would be
      // unrecoverable if the reachability decision were ever wrong.
      const collected = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: gcMessage('collecting'), cancellable: true
      }, (_progress, token) => sweepAll(targets, { dryRun: true, collectOnly: true, signal: abortFromToken(token) }));
      let backupUri: vscode.Uri | undefined;
      try {
        const backup = await backupOrphans(collected.candidates ?? [],
          vscode.Uri.joinPath(context.globalStorageUri, 'orphan-backups'));
        backupUri = backup?.folder;
      } catch (error) {
        // No backup, no deletion: the run stops here and says why.
        vscode.window.showErrorMessage(gcMessage('backupFailed') + ': ' + getErrorMessage(error));
        return;
      }
      const result = await vscode.window.withProgress({
        location: vscode.ProgressLocation.Notification, title: gcMessage('collecting'), cancellable: true
      }, (_progress, token) => sweepAll(targets, { dryRun: false, signal: abortFromToken(token) }));
      const note = backupUri ? gcMessage('backupAt') + ': ' + backupUri.fsPath : '';
      vscode.window.showInformationMessage([formatReport(result), note].filter(Boolean).join('\n'));
    }),
    vscode.commands.registerCommand('keepseek.openChat', () => provider.reveal()),
    vscode.commands.registerCommand('keepseek.addCurrentFileToContext', () => provider.addCurrentFileToContext()),
    vscode.commands.registerCommand('keepseek.pickWorkspaceFilesToContext', () => provider.pickWorkspaceFilesToContext()),
    vscode.commands.registerCommand('keepseek.pickExternalFilesToContext', () => provider.pickExternalFilesToContext()),
    vscode.commands.registerCommand('keepseek.addSelectionToContext', () => provider.insertSelectionToInput()),
    vscode.commands.registerCommand('keepseek.addTerminalSelectionToContext', () => provider.insertTerminalSelectionToInput()),
    vscode.commands.registerCommand('keepseek.addDebugConsoleSelectionToContext', () => provider.insertDebugConsoleSelectionToInput()),
    vscode.commands.registerCommand(
      'keepseek.addExplorerFileToContext',
      (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => provider.insertExplorerFileToInput(uri, selectedUris)
    ),
    vscode.commands.registerCommand(
      'keepseek.addExplorerDirectoryToContext',
      (uri?: vscode.Uri, selectedUris?: vscode.Uri[]) => provider.insertExplorerDirectoryToInput(uri, selectedUris)
    ),
    vscode.commands.registerCommand(
      'keepseek.useHostProjectExecution',
      () => provider.useHostProjectExecution()
    ),
    vscode.commands.registerCommand(
      'keepseek.configureExecutionBackend',
      () => provider.configureExecutionBackend()
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(KEEPSEEK_CONFIGURATION_NAMESPACE)) {
        provider.refreshConfiguration();
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void provider.refreshWorkspaceScope();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void provider.refreshSkills();
      void provider.refreshBackgroundRunAvailability();
    }),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (/(?:^|\/)package\.json$/u.test(document.uri.path)) {
        void provider.refreshBackgroundRunAvailability();
      }
      provider.notifySharedSourcesChanged([document.uri]);
    }),
    vscode.workspace.onDidCreateFiles(event => provider.notifySharedSourcesChanged(event.files)),
    vscode.workspace.onDidDeleteFiles(event => provider.notifySharedSourcesChanged(event.files)),
    vscode.workspace.onDidRenameFiles(event => provider.notifySharedSourcesChanged(event.files.flatMap(file => [file.oldUri, file.newUri]))),
    vscode.commands.registerCommand('keepseek.selectProjectScope', () => provider.selectProjectScope())
  );
}

export function deactivate(): void {}

function createExtensionInfo(context: vscode.ExtensionContext): KeepseekExtensionInfo {
  const packageJson = context.extension.packageJSON as Record<string, unknown>;
  const localBuildTime = context.extensionMode === vscode.ExtensionMode.Production
    ? readLocalBuildStamp(context.extensionUri)
    : undefined;
  return {
    displayName: readPackageString(packageJson.displayName, 'KeepSeek'),
    version: readPackageString(packageJson.version, '0.0.0'),
    publisher: readPackageString(packageJson.publisher, KEEPSEEK_PUBLISHER),
    author: 'kmvdata',
    repositoryUrl: 'https://github.com/kmvdata/keepseek',
    license: 'MIT',
    ...(localBuildTime ? { localBuildTime } : {})
  };
}

function readPackageString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}
