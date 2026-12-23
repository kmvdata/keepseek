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
          createSkillDialogStatus.textContent = message || t('createSkillDialogDesc');
        }
      }

`.slice(1)
};

export const createSkillImplementationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.implementation',
  source: `
      function hideCreateSkillDialog(shouldFocusPrompt) {
        if (!createSkillOverlay) { return; }
        if (createSkillRunning && createSkillPendingRequestId) {
          // Closing the dialog releases the temporary session that owns the run.
          vscode.postMessage({ type: 'cancelCreateSkill', requestId: createSkillPendingRequestId });
        }
        createSkillPendingRequestId = '';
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
        setCreateSkillRunning(true);
        setCreateSkillDialogStatus(t('createSkillDialogDesc'));
        setSkillDescriptionStatus('');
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
