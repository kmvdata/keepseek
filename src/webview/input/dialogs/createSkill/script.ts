import type { WebviewFragment } from '../../composition';
import { SKILL_NAME_MAX_LENGTH, SKILL_NAME_PATTERN_SOURCE } from '../../../../shared/skillName';

export const createSkillDeclarationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.declaration',
  source: `
      var createSkillOverlay = document.getElementById('createSkillDialogOverlay');
      var createSkillDialogStatus = document.getElementById('createSkillDialogStatus');
      var createSkillNameInput = document.getElementById('createSkillNameInput');
      var createSkillScopeWorkspace = document.getElementById('createSkillScopeWorkspace');
      var createSkillScopeGlobal = document.getElementById('createSkillScopeGlobal');
`.slice(1)
};

export const createSkillButtonsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.buttons',
  source: `
      var createSkillCreateBtn = document.getElementById('createSkillCreateBtn');
      var createSkillCancelBtn = document.getElementById('createSkillCancelBtn');
      var createSkillRequestSequence = 0;
      var createSkillPendingRequestId = '';
      var createSkillRunning = false;
      // A Create Skill submission creates a background task and returns a stable
      // taskId. The dialog follows that task's events instead of waiting for one
      // blocking request to return, so a reconnected panel can ask for the
      // snapshot again and a late frame from an older task is ignored.
      var createSkillTaskId = '';
      var createSkillTaskSequence = 0;
      var createSkillTaskStatus = '';
      var createSkillTaskQueryPending = false;
      var createSkillTaskPhase = 'idle';
      var createSkillTaskWatchdogTimer = 0;
      var createSkillStreamText = '';
      var createSkillStreamStaleTimer = 0;
`.slice(1)
};

export const createSkillOpenFragment: WebviewFragment = {
  id: 'dialogs.create-skill.open',
  source: `
      function showCreateSkillDialog(options) {
        var disabledReason = getCreateSkillDisabledReason();
        if (disabledReason && !(options && options.scope === 'skill')) {
          setComposerStatus(disabledReason);
          return;
        }
        if (!createSkillOverlay) { return; }
        if (createSkillNameInput) {
          createSkillNameInput.value = '';
        }
        createSkillPendingRequestId = '';
        setCreateSkillRunning(false);
        resetSkillDescriptionInput();
        renderCreateSkillScope();
        setCreateSkillDialogStatus(t('createSkillDialogDesc'));
        createSkillOverlay.classList.remove('hidden');
        if (createSkillNameInput) {
          createSkillNameInput.focus();
        }
      }

      function setCreateSkillDialogStatus(message) {
        if (createSkillDialogStatus) {
          createSkillDialogStatus.classList.remove('is-streaming', 'is-waiting');
          createSkillDialogStatus.textContent = message || t('createSkillDialogDesc');
          createSkillDialogStatus.scrollLeft = 0;
        }
      }

`.slice(1)
};

export const createSkillImplementationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.implementation',
  source: `
      function clearCreateSkillTaskState() {
        if (createSkillTaskWatchdogTimer) {
          clearTimeout(createSkillTaskWatchdogTimer);
          createSkillTaskWatchdogTimer = 0;
        }
        createSkillTaskQueryPending = false;
      }

      function clearCreateSkillStream() {
        if (createSkillStreamStaleTimer) {
          clearTimeout(createSkillStreamStaleTimer);
          createSkillStreamStaleTimer = 0;
        }
        createSkillStreamText = '';
        if (createSkillDialogStatus) {
          createSkillDialogStatus.classList.remove('is-streaming', 'is-waiting');
        }
      }

      // One rolling line of the newest upstream data: the text is clipped to its
      // tail and scrolled to the end, and the line breathes while nothing new has
      // arrived, so a long reasoning wait never looks like a frozen task.
      function paintCreateSkillStream(text) {
        if (!createSkillDialogStatus) { return; }
        createSkillStreamText = String(text || '');
        createSkillDialogStatus.classList.add('is-streaming');
        createSkillDialogStatus.textContent = createSkillStreamText || t('skillCreationStreamWaiting');
        createSkillDialogStatus.scrollLeft = createSkillDialogStatus.scrollWidth;
        if (createSkillStreamStaleTimer) { clearTimeout(createSkillStreamStaleTimer); }
        createSkillDialogStatus.classList.remove('is-waiting');
        createSkillStreamStaleTimer = setTimeout(function() {
          createSkillStreamStaleTimer = 0;
          if (!createSkillRunning || !createSkillDialogStatus) { return; }
          createSkillDialogStatus.classList.add('is-waiting');
          if (!createSkillStreamText) {
            createSkillDialogStatus.textContent = t('skillCreationStreamWaiting');
          }
        }, 900);
      }

      function hideCreateSkillDialog(shouldFocusPrompt) {
        if (!createSkillOverlay) { return; }
        if (createSkillRunning && createSkillPendingRequestId) {
          // Closing the dialog cancels the task that owns it.
          vscode.postMessage({ type: 'cancelCreateSkill', requestId: createSkillPendingRequestId });
        }
        createSkillPendingRequestId = '';
        createSkillTaskId = '';
        createSkillTaskSequence = 0;
        createSkillTaskStatus = '';
        createSkillTaskPhase = 'idle';
        clearCreateSkillTaskState();
        clearCreateSkillStream();
        setSkillDescriptionStatus('');
        setCreateSkillRunning(false);
        // Closing or cancelling always clears the dialog's own status line, so a
        // cancelled generation never leaves a stale activity line behind.
        applySkillDescriptionActivity({ base: 'idle', phase: 'idle' });
        clearSkillDescriptionReferenceMenu(false);
        setSkillDescriptionCommandMenuOpen(false);
        createSkillOverlay.classList.add('hidden');
        if (shouldFocusPrompt !== false) {
          promptInput.focus();
        }
      }

      function getCreateSkillModels() {
        var models = Array.isArray(state.models) ? state.models : [];
        return models.filter(function(model) {
          return model && typeof model === 'object' && model.sourceId && model.id && model.agentCompatible !== false;
        });
      }

      function getCreateSkillScope() {
        if (createSkillScopeGlobal && createSkillScopeGlobal.checked) { return 'global'; }
        return 'workspace';
      }

      function renderCreateSkillScope() {
        if (createSkillScopeWorkspace) { createSkillScopeWorkspace.checked = true; }
        if (createSkillScopeGlobal) { createSkillScopeGlobal.checked = false; }
      }

      function setCreateSkillRunning(running) {
        createSkillRunning = Boolean(running);
        if (createSkillCreateBtn) {
          createSkillCreateBtn.disabled = createSkillRunning;
        }
        setSkillDescriptionBusy(createSkillRunning);
      }

      function normalizeCreateSkillName(name) {
        var value = String(name || '').trim();
        var tick = String.fromCharCode(96);
        while (value.charAt(0) === tick) {
          value = value.slice(1).trim();
        }
        while (value.charAt(value.length - 1) === tick) {
          value = value.slice(0, -1).trim();
        }
        return value;
      }

      function isCreateSkillWhitespace(code) {
        return code === 32 || (code >= 9 && code <= 13) || code === 160 || code === 12288;
      }

      function normalizeCreateSkillNameValue(name) {
        var value = normalizeCreateSkillName(name);
        var out = '';
        for (var i = 0; i < value.length; i += 1) {
          var code = value.charCodeAt(i);
          if (isCreateSkillWhitespace(code) || value.charAt(i) === '-') {
            if (out && out.charAt(out.length - 1) !== '-') { out += '-'; }
            continue;
          }
          out += value.charAt(i);
        }
        return out.toLowerCase();
      }

      function validateCreateSkillName(name) {
        name = normalizeCreateSkillName(name);
        if (!name) { return 'createSkillNameRequired'; }
        for (var i = 0; i < name.length; i += 1) {
          var code = name.charCodeAt(i);
          if (code < 32 || code === 127) { return 'createSkillNameInvalidCharacters'; }
        }
        var backslash = String.fromCharCode(92);
        if (name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf(backslash) >= 0) { return 'createSkillNameInvalidPath'; }
        var normalized = normalizeCreateSkillNameValue(name);
        if (normalized.length > ${SKILL_NAME_MAX_LENGTH}) { return 'createSkillNameTooLong'; }
        if (!/^${SKILL_NAME_PATTERN_SOURCE}$/u.test(normalized) || !/[a-z0-9]/u.test(normalized)) {
          return 'createSkillNameInvalidCharacters';
        }
        return '';
      }

      function submitCreateSkillDraft() {
        if (createSkillRunning) { return; }
        if (!canChangeContext()) {
          setCreateSkillDialogStatus(t('commandMenuReadonlyWhileBusy'));
          return;
        }
        var disabledReason = getCreateSkillDisabledReason();
        if (disabledReason) {
          setCreateSkillDialogStatus(disabledReason);
          setComposerStatus(disabledReason);
          return;
        }
        var name = normalizeCreateSkillNameValue(createSkillNameInput ? createSkillNameInput.value.trim() : '');
        var description = getSkillDescriptionPrompt();
        var nameError = validateCreateSkillName(name);
        if (nameError) {
          setCreateSkillDialogStatus(t(nameError));
          if (createSkillNameInput) { createSkillNameInput.focus(); }
          return;
        }
        var selection = getSkillDescriptionSelection();
        if (!selection) {
          setCreateSkillDialogStatus(t('createSkillAutoFillNoModel'));
          return;
        }
        if (!description) {
          setCreateSkillDialogStatus(t('createSkillDescriptionRequired'));
          if (skillDescriptionInput) { skillDescriptionInput.focus(); }
          return;
        }
        createSkillRequestSequence += 1;
        createSkillPendingRequestId = 'skill-create-' + String(createSkillRequestSequence);
        createSkillTaskId = '';
        createSkillTaskSequence = 0;
        createSkillTaskStatus = 'queued';
        createSkillTaskPhase = 'queued';
        setCreateSkillRunning(true);
        // Model state lives in the input's own status bar; the line above the
        // fields carries the rolling upstream data.
        setSkillDescriptionStatus(getCreateSkillPhaseText('queued'));
        clearCreateSkillStream();
        paintCreateSkillStream('');
        // The host returns a taskId immediately. The watchdog only asks for a
        // snapshot when no frame arrived: it never declares the task dead while
        // the host still has a live snapshot.
        clearCreateSkillTaskState();
        createSkillTaskWatchdogTimer = setTimeout(function() {
          createSkillTaskWatchdogTimer = 0;
          if (!createSkillRunning || !createSkillPendingRequestId) { return; }
          if (createSkillTaskQueryPending) { return; }
          createSkillTaskQueryPending = true;
          setCreateSkillDialogStatus(t('skillCreationQuerying'));
          vscode.postMessage({
            type: 'querySkillCreationTask',
            requestId: createSkillPendingRequestId,
            taskId: createSkillTaskId
          });
        }, 45000);
        var effort = getSkillDescriptionEffort();
        vscode.postMessage({
          type: 'createSkillFromPrompt',
          requestId: createSkillPendingRequestId,
          name: name,
          description: description,
          references: getSkillDescriptionInputReferences(),
          sourceId: selection[0],
          modelId: selection[1],
          scope: getCreateSkillScope(),
          thinkingEnabled: effort.thinkingEnabled,
          reasoningEffort: effort.reasoningEffort,
        });
      }

      function getCreateSkillPhaseText(phase) {
        var key = 'skillCreationPhase_' + String(phase || 'queued');
        var text = t(key);
        return text === key ? t('createSkillDialogDesc') : text;
      }

      function paintCreateSkillPhase(phase) {
        if (!createSkillRunning) { return; }
        createSkillTaskPhase = String(phase || createSkillTaskPhase || 'queued');
        setSkillDescriptionStatus(getCreateSkillPhaseText(createSkillTaskPhase));
        if (!createSkillStreamText) { paintCreateSkillStream(''); }
      }

      function onSkillCreationTaskMessage(message) {
        if (!message) { return; }
        if (!createSkillRunning && message.type === 'skillCreationEvent') { return; }
        var snapshot = message.snapshot || null;
        if (message.requestId && createSkillPendingRequestId && message.requestId !== createSkillPendingRequestId) { return; }
        if (snapshot) { applySkillCreationSnapshot(snapshot); }
        if (message.type === 'skillCreationSnapshot' && !snapshot && !message.missing) { return; }
        if (message.type === 'skillCreationSnapshot' && message.missing) {
          createSkillTaskQueryPending = false;
          createSkillTaskId = '';
          createSkillTaskStatus = 'failed';
          createSkillTaskPhase = 'failed';
          createSkillPendingRequestId = '';
          clearCreateSkillTaskState();
          setCreateSkillRunning(false);
          setCreateSkillDialogStatus(t('skillCreationQueryMissing'));
          return;
        }
        if (message.type === 'skillCreationSnapshot') {
          createSkillTaskQueryPending = false;
          if (!snapshot) { return; }
          paintCreateSkillPhase(snapshot.phase);
          // The task may have settled while no frame reached this panel: a
          // snapshot query is the authority, so a reconnected dialog ends here
          // instead of waiting for an event it will never see.
          if (snapshot.status === 'draft_ready' || snapshot.status === 'applied'
            || snapshot.status === 'failed' || snapshot.status === 'cancelled') {
            createSkillPendingRequestId = '';
            clearCreateSkillTaskState();
            clearCreateSkillStream();
            setCreateSkillRunning(false);
            applySkillDescriptionActivity({ base: 'idle', phase: 'idle' });
            if (snapshot.status === 'draft_ready' || snapshot.status === 'applied') {
              var snapLabel = typeof snapshot.label === 'string' ? snapshot.label : '';
              hideCreateSkillDialog();
              setComposerStatus(t(snapshot.status === 'applied'
                ? 'skillCreationApplied' : 'createSkillDraftCreatedStatus', { label: snapLabel }));
              return;
            }
            var snapReason = String(snapshot.reason || 'unexpected');
            var snapKey = 'skillCreationReason_' + snapReason;
            var snapText = t(snapKey, { detail: String(snapshot.error || '') });
            setCreateSkillDialogStatus(snapText === snapKey
              ? String(snapshot.error || t('createSkillAutoFillIncomplete'))
              : snapText);
          }
          return;
        }
        var event = message.event;
        if (!event || typeof event !== 'object') { return; }
        if (createSkillTaskId && event.taskId && event.taskId !== createSkillTaskId) { return; }
        if (event.requestId && createSkillPendingRequestId && event.requestId !== createSkillPendingRequestId) { return; }
        if (typeof event.sequence !== 'number') { return; }
        if (event.sequence <= createSkillTaskSequence) { return; }
        createSkillTaskId = String(event.taskId || createSkillTaskId || '');
        createSkillTaskSequence = event.sequence;
        createSkillTaskStatus = String(event.status || createSkillTaskStatus || '');
        if (event.type === 'taskStarted') {
          paintCreateSkillPhase('queued');
          return;
        }
        if (event.type === 'streamDelta') {
          createSkillTaskQueryPending = false;
          if (typeof event.preview === 'string' || event.preview === '') {
            paintCreateSkillStream(String(event.preview || ''));
          }
          return;
        }
        if (event.type === 'phaseChanged') {
          createSkillTaskQueryPending = false;
          if (typeof event.retryAttempt === 'number' && typeof event.retryMax === 'number') {
            createSkillTaskPhase = String(event.phase || createSkillTaskPhase || 'queued');
            setSkillDescriptionStatus(t('skillCreationAutoRetry', {
              attempt: String(event.retryAttempt), max: String(event.retryMax),
              reason: String(event.retryReason || '')
            }));
            return;
          }
          paintCreateSkillPhase(event.phase);
          return;
        }
        if (event.type === 'draftReady') {
          createSkillPendingRequestId = '';
          clearCreateSkillTaskState();
          clearCreateSkillStream();
          setCreateSkillRunning(false);
          applySkillDescriptionActivity({ base: 'idle', phase: 'idle' });
          var label = typeof event.label === 'string' ? event.label : (snapshot && snapshot.label ? snapshot.label : '');
          hideCreateSkillDialog();
          setComposerStatus(t('createSkillDraftCreatedStatus', { label: label }));
          return;
        }
        if (event.type === 'taskApplied') {
          createSkillPendingRequestId = '';
          createSkillTaskStatus = 'applied';
          clearCreateSkillTaskState();
          setCreateSkillRunning(false);
          var appliedLabel = typeof event.label === 'string' ? event.label : (snapshot && snapshot.label ? snapshot.label : '');
          hideCreateSkillDialog();
          setComposerStatus(t('skillCreationApplied', { label: appliedLabel }));
          return;
        }
        if (event.type === 'taskFailed' || event.type === 'taskCancelled') {
          createSkillPendingRequestId = '';
          clearCreateSkillTaskState();
          clearCreateSkillStream();
          setCreateSkillRunning(false);
          applySkillDescriptionActivity({ base: 'idle', phase: 'idle' });
          var reason = String(event.reason || 'unexpected');
          var reasonKey = 'skillCreationReason_' + reason;
          var text = t(reasonKey, { detail: String(event.error || '') });
          setCreateSkillDialogStatus(text === reasonKey
            ? String(event.error || t('createSkillAutoFillIncomplete'))
            : text);
          return;
        }
      }

      function applySkillCreationSnapshot(snapshot) {
        if (!snapshot || typeof snapshot !== 'object') { return; }
        if (createSkillTaskId && snapshot.taskId && snapshot.taskId !== createSkillTaskId) { return; }
        if (snapshot.requestId && createSkillPendingRequestId && snapshot.requestId !== createSkillPendingRequestId) { return; }
        if (typeof snapshot.sequence === 'number' && snapshot.sequence < createSkillTaskSequence) { return; }
        if (snapshot.taskId) { createSkillTaskId = String(snapshot.taskId); }
        if (typeof snapshot.sequence === 'number') { createSkillTaskSequence = snapshot.sequence; }
        createSkillTaskStatus = String(snapshot.status || createSkillTaskStatus || '');
        createSkillTaskPhase = String(snapshot.phase || createSkillTaskPhase || 'queued');
      }

      function applyCreateSkillTask() {
        if (!createSkillTaskId || createSkillTaskStatus !== 'draft_ready') { return; }
        createSkillRequestSequence += 1;
        vscode.postMessage({
          type: 'applySkillCreation',
          taskId: createSkillTaskId,
          requestId: 'skill-apply-' + String(createSkillRequestSequence)
        });
      }

      function onSkillDraftCreated(message) {
        if (!message || (message.requestId && message.requestId !== createSkillPendingRequestId)) { return; }
        createSkillPendingRequestId = '';
        setCreateSkillRunning(false);
        var label = typeof message.label === 'string' ? message.label : '';
        hideCreateSkillDialog();
        setComposerStatus(t('createSkillDraftCreatedStatus', { label: label }));
      }

      function onSkillDraftFailed(message) {
        if (!message || (message.requestId && message.requestId !== createSkillPendingRequestId)) { return; }
        createSkillPendingRequestId = '';
        setCreateSkillRunning(false);
        // The failure stays readable inside the dialog; the status line returns idle.
        applySkillDescriptionActivity({ base: 'idle', phase: 'idle' });
        setCreateSkillDialogStatus(String(message.error || t('cannotCreateSkillDraft', { message: '' })));
      }
`.slice(1)
};

export const createSkillSubmitBindingFragment: WebviewFragment = {
  id: 'dialogs.create-skill.submit-binding',
  source: `
      if (createSkillCreateBtn) {
        createSkillCreateBtn.addEventListener('click', function() {
          submitCreateSkillDraft();
        });
      }

`.slice(1)
};

export const createSkillBindingsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.bindings',
  source: `
      if (createSkillCancelBtn) {
        createSkillCancelBtn.addEventListener('click', function() {
          hideCreateSkillDialog();
        });
      }

      if (createSkillNameInput) {
        createSkillNameInput.addEventListener('input', function() {
          if (!createSkillRunning) {
            setCreateSkillDialogStatus(t('createSkillDialogDesc'));
          }
        });
      }

`.slice(1)
};

export const createSkillOverlayBindingsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.overlay-bindings',
  source: `
      if (createSkillOverlay) {
        createSkillOverlay.addEventListener('click', function(event) {
          if (event.target === createSkillOverlay) {
            hideCreateSkillDialog();
          }
        });

        createSkillOverlay.addEventListener('keydown', function(event) {
          if (event.key === 'Escape') {
            event.preventDefault();
            hideCreateSkillDialog();
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            submitCreateSkillDraft();
          }
        });
      }

`.slice(1)
};
