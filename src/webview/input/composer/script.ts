import type { WebviewFragment } from '../composition';

export const composerOpenFragment: WebviewFragment = {
  id: 'composer.open',
  source: `
    let savedPromptRange = null;

    (function setupRichPromptInput() {
`.slice(1)
};

export const composerIconStateFragment: WebviewFragment = {
  id: 'composer.icon-state',
  source: `
      var sendIconSvg = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 12.75V3.75M4.75 7 8 3.75 11.25 7" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      var stopIconSvg = '<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="4.25" y="4.25" width="7.5" height="7.5" rx="1.2" fill="currentColor"/></svg>';
`.slice(1)
};

export const composerSubmitBindingsFragment: WebviewFragment = {
  id: 'composer.submit-bindings',
  source: `
      composer.addEventListener('submit', function(event) {
        event.preventDefault();
        if (!canSubmitPrompt()) {
          closeCommandMenu();
          closeReferenceMenu(false);
          setComposerStatus(t(state.isBusy ? 'taskAlreadyRunning' : 'submissionNotReady'));
          promptInput.focus();
          return;
        }
        sanitizePromptContent();
        if (hasStalePluginSkillInPrompt()) {
          setComposerStatus(t('pluginSkillStale'));
          return;
        }
        var prompt = serializePrompt();
        if (!prompt.trim()) return;
        var requestId = beginPromptSubmission('composer', prompt);
        if (!requestId) return;
        // Everything the host needs is read from the DOM first: references,
        // images, Skills and settings all live in the composer being cleared.
        var submission = {
          type: 'sendPrompt',
          requestId: requestId,
          sessionId: state.activeSessionId,
          stateRevision: currentInteraction()?.revision || lastStateRevision,
          prompt: prompt,
          sourceId: state.selectedSourceId,
          modelId: state.selectedModelId,
          settings: readAgentSettingsFromControls(),
          references: collectPromptFileReferences(),
          ...(attachmentHasImages() ? { attachments: attachmentCollect() } : {}),
          skillIds: collectActiveSkillIds()
        };
        closeCommandMenu();
        closeReferenceMenu(false);
        vscode.postMessage(submission);
        // Echo, cleared composer and scrolled transcript happen in this one task:
        // no frame shows the message in both places, and the send never waits for
        // the host receipt. render() also re-applies send-button availability.
        registerSubmissionEcho(requestId, submission.sessionId, prompt);
        clearPrompt();
        render();
        scrollTranscriptToLatest();
        promptInput.focus();
      });

      if (sendButton) {
        sendButton.addEventListener('click', function(event) {
          if (!canCancelPrompt()) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          closeCommandMenu();
          closeReferenceMenu(false);
          vscode.postMessage({ type: 'abortPrompt', operationId: currentInteraction()?.cancelOperationId });
        });
      }

`.slice(1)
};

export const composerRenderFragment: WebviewFragment = {
  id: 'composer.render',
  source: `
      function renderInputControls() {
        var interaction = currentInteraction();
        promptInput.setAttribute('contenteditable', interaction?.canEdit === false ? 'false' : 'true');
        refreshPromptFileLinkLabels();
        refreshPromptSkillLinkLabels();
        renderActiveSkillsBar();
        renderContextProgress();
        renderCommandMenu();
        renderCreateSkillDialog();
        renderSkillRequirement();
        renderComposerApprovalMode();
        renderReferenceMenuButton();
        if (referenceMenuOpen && referenceMenuSource === 'skill') {
          renderReferenceMenu();
        }
        renderSendButton();
        renderComposerDropHint();
        setApiKeyVisible(apiKeyVisible, false);
        if (settingsOverlay && !settingsOverlay.classList.contains('hidden')) {
          renderAccountSettings();
        }
      }

      /** One-time hint only: on Windows with VS Code 1.140+ a plain file drop is
       * consumed by the workbench and never reaches this webview. There is no
       * drag event to react to, so the limitation is stated up front and the
       * hint offers the picker that does work. Dismissal is persisted host-side. */
      function renderComposerDropHint() {
        var hint = document.getElementById('composerDropHint');
        var text = document.getElementById('composerDropHintText');
        var add = document.getElementById('composerDropHintAdd');
        var dismiss = document.getElementById('composerDropHintDismiss');
        if (!hint || !text || !add || !dismiss) { return; }
        var needsShift = state.imageDropNeedsShift === true;
        hint.classList.toggle('hidden', !needsShift);
        if (!needsShift) { return; }
        text.textContent = t('imageDropNeedsShiftHint');
        add.textContent = t('imageDropAddFileOrImage');
        dismiss.title = t('imageDropHintDismiss');
        dismiss.setAttribute('aria-label', t('imageDropHintDismiss'));
        add.onclick = function() {
          vscode.postMessage({ type: 'pickExternalFileReferences' });
        };
        dismiss.onclick = function() {
          hint.classList.add('hidden');
          vscode.postMessage({ type: 'dismissImageDropHint' });
        };
      }

      function renderReferenceMenuButton() {
        if (!referenceMenuButton) { return; }
        var busy = !canChangeContext();
        referenceMenuButton.disabled = busy;
        referenceMenuButton.title = busy ? t('referenceFileDisabledWhileBusy') : t('referenceFileTitle');
        referenceMenuButton.setAttribute('aria-disabled', busy ? 'true' : 'false');
        referenceMenuButton.setAttribute('aria-label', busy ? t('referenceFileDisabledWhileBusy') : t('referenceFile'));
      }

      function renderSendButton(isEmpty) {
        if (!sendButton) { return; }
        var isAbortMode = canCancelPrompt();
        var mode = isAbortMode ? 'abort' : 'send';
        var label = t(isAbortMode ? 'stop' : 'send');
        sendButton.disabled = !isAbortMode && (!canSubmitPrompt() || isPromptSubmittableEmpty());
        sendButton.classList.toggle('is-abort', isAbortMode);
        sendButton.title = label;
        sendButton.setAttribute('aria-label', label);
        if (sendButton.dataset.mode !== mode) {
          sendButton.dataset.mode = mode;
          sendButton.innerHTML = isAbortMode ? stopIconSvg : sendIconSvg;
        }
      }

`.slice(1)
};

export const composerStatusFragment: WebviewFragment = {
  id: 'composer.status',
  source: `
      function setComposerStatus(message, scope) {
        setTransientStatus(message, false, scope);
      }

      function clearPrompt() {
        promptShortcutController.invalidateYank();
        promptShortcutController.closeContextMenu();
        closeCommandMenu();
        closeReferenceMenu(false);
        promptInput.innerHTML = '';
        promptShortcutController.deactivateMark();
        savedPromptRange = null;
        attachmentClear();
        updatePromptVisualState();
      }

`.slice(1)
};

export const composerPublicApiFragment: WebviewFragment = {
  id: 'composer.public-api',
  source: `

      window.keepseekInputControls = {
        render: renderInputControls,
        renderUsage: renderContextProgress,
        showSettingsDialog: showSettingsDialog,
        showHistorySettingsDialog: showHistorySettingsDialog,
        onHistoryCleanupMessage: onHistoryCleanupMessage,
        showAboutDialog: showAboutDialog,
        onSkillDraftCreated: onSkillDraftCreated,
        onSkillSubmissionResult: onCreateSkillSubmissionResult,
        showStatus: setComposerStatus,
        isPromptSubmittableEmpty: isPromptSubmittableEmpty,
        clearPrompt: clearPrompt
        ,restoreDraft: function(markup) {
          promptInput.innerHTML = markup;
          sanitizePromptContent();
          updatePromptVisualState();
        }
      };
      renderInputControls();
      updatePromptVisualState();
    })();
`.slice(1)
};
