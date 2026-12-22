import type { WebviewFragment } from '../../composition';
import { SKILL_NAME_MAX_LENGTH, SKILL_NAME_PATTERN_SOURCE } from '../../../../shared/skillName';

export const createSkillDeclarationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.declaration',
  source: `
      var createSkillOverlay = document.getElementById('createSkillDialogOverlay');
      var createSkillDialogStatus = document.getElementById('createSkillDialogStatus');
      var createSkillNameInput = document.getElementById('createSkillNameInput');
      var createSkillDescriptionInput = document.getElementById('createSkillDescriptionInput');
      var createSkillAutoFillInput = document.getElementById('createSkillAutoFillInput');
      var createSkillModelSelect = document.getElementById('createSkillModelSelect');
      var createSkillAutoFillActions = document.getElementById('createSkillAutoFillActions');
      var createSkillAutoFillBtn = document.getElementById('createSkillAutoFillBtn');
      var createSkillAutoFillConfirm = document.getElementById('createSkillAutoFillConfirm');
      var createSkillAutoFillConfirmOverwrite = document.getElementById('createSkillAutoFillConfirmOverwrite');
      var createSkillAutoFillConfirmKeep = document.getElementById('createSkillAutoFillConfirmKeep');
      var createSkillMarkdownPreview = document.getElementById('createSkillMarkdownPreview');
      var createSkillOpenAiYamlPreview = document.getElementById('createSkillOpenAiYamlPreview');
`.slice(1)
};

export const createSkillButtonsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.buttons',
  source: `
      var createSkillCreateBtn = document.getElementById('createSkillCreateBtn');
      var createSkillCancelBtn = document.getElementById('createSkillCancelBtn');
      var createSkillAutoFillRequestSequence = 0;
      var createSkillAutoFillPendingRequestId = '';
      var createSkillAutoFillRunning = false;
`.slice(1)
};

export const createSkillOpenFragment: WebviewFragment = {
  id: 'dialogs.create-skill.open',
  source: `
      function showCreateSkillDialog() {
        var disabledReason = getCreateSkillDisabledReason();
        if (disabledReason) {
          setComposerStatus(disabledReason);
          return;
        }
        if (!createSkillOverlay) { return; }
        if (createSkillNameInput) {
          createSkillNameInput.value = '';
        }
        if (createSkillDescriptionInput) {
          createSkillDescriptionInput.value = '';
        }
        if (createSkillMarkdownPreview) {
          createSkillMarkdownPreview.value = '';
        }
        if (createSkillOpenAiYamlPreview) {
          createSkillOpenAiYamlPreview.value = '';
        }
        if (createSkillAutoFillInput) {
          createSkillAutoFillInput.checked = false;
        }
        createSkillAutoFillPendingRequestId = '';
        setCreateSkillAutoFillRunning(false);
        renderCreateSkillModelOptions();
        renderCreateSkillAutoFillState();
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
        createSkillAutoFillPendingRequestId = '';
        setCreateSkillAutoFillRunning(false);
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

      function renderCreateSkillModelOptions() {
        if (!createSkillModelSelect) { return; }
        var models = getCreateSkillModels();
        var previous = createSkillModelSelect.value;
        createSkillModelSelect.innerHTML = '';
        var placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = models.length ? t('createSkillAutoFillModelPlaceholder') : t('createSkillAutoFillNoModel');
        createSkillModelSelect.append(placeholder);
        models.forEach(function(model) {
          var option = document.createElement('option');
          option.value = JSON.stringify([model.sourceId, model.id]);
          option.textContent = String(model.fetchedName || model.label || model.id);
          createSkillModelSelect.append(option);
        });
        var keep = models.some(function(model) {
          return JSON.stringify([model.sourceId, model.id]) === previous;
        });
        createSkillModelSelect.value = keep ? previous : '';
        createSkillModelSelect.disabled = !models.length;
      }

      function renderCreateSkillAutoFillState() {
        var enabled = Boolean(createSkillAutoFillInput && createSkillAutoFillInput.checked);
        if (createSkillModelSelect) {
          createSkillModelSelect.disabled = !enabled || !getCreateSkillModels().length;
        }
        if (createSkillAutoFillActions) {
          createSkillAutoFillActions.classList.toggle('hidden', !enabled);
        }
        if (createSkillAutoFillBtn) {
          createSkillAutoFillBtn.disabled = createSkillAutoFillRunning
            || !enabled || !getCreateSkillModels().length;
        }
        if (!enabled && createSkillAutoFillConfirm) {
          createSkillAutoFillConfirm.classList.add('hidden');
        }
      }

      function setCreateSkillAutoFillRunning(running) {
        createSkillAutoFillRunning = Boolean(running);
        renderCreateSkillAutoFillState();
      }

      function getCreateSkillSelection() {
        if (!createSkillModelSelect || !createSkillModelSelect.value) { return null; }
        try {
          var parsed = JSON.parse(createSkillModelSelect.value);
          return Array.isArray(parsed) && parsed.length === 2 ? parsed : null;
        } catch (error) {
          return null;
        }
      }

      function hasCreateSkillDraftContent() {
        return Boolean((createSkillMarkdownPreview && createSkillMarkdownPreview.value.trim())
          || (createSkillOpenAiYamlPreview && createSkillOpenAiYamlPreview.value.trim()));
      }

      function requestCreateSkillAutoFill() {
        if (!createSkillDescriptionInput) { return; }
        var description = createSkillDescriptionInput.value.trim();
        if (!description) {
          setCreateSkillDialogStatus(t('createSkillDescriptionRequired'));
          createSkillDescriptionInput.focus();
          return;
        }
        var selection = getCreateSkillSelection();
        if (!selection) {
          setCreateSkillDialogStatus(t('createSkillAutoFillNoModel'));
          return;
        }
        createSkillAutoFillRequestSequence += 1;
        createSkillAutoFillPendingRequestId = 'skill-draft-' + String(createSkillAutoFillRequestSequence);
        setCreateSkillAutoFillRunning(true);
        if (createSkillAutoFillConfirm) {
          createSkillAutoFillConfirm.classList.add('hidden');
        }
        setCreateSkillDialogStatus(t('createSkillAutoFillRunning'));
        vscode.postMessage({
          type: 'generateSkillDraft',
          requestId: createSkillAutoFillPendingRequestId,
          name: createSkillNameInput ? normalizeCreateSkillNameValue(createSkillNameInput.value.trim()) : '',
          description: description,
          sourceId: selection[0],
          modelId: selection[1],
        });
      }

      function onSkillDraftGenerated(message) {
        if (!message || message.requestId !== createSkillAutoFillPendingRequestId) { return; }
        createSkillAutoFillPendingRequestId = '';
        setCreateSkillAutoFillRunning(false);
        if (message.error) {
          setCreateSkillDialogStatus(t('createSkillAutoFillFailed', { message: String(message.error) }));
          return;
        }
        if (createSkillNameInput && !createSkillNameInput.value.trim() && message.name) {
          createSkillNameInput.value = String(message.name);
        }
        if (createSkillDescriptionInput && typeof message.description === 'string' && message.description.trim()) {
          createSkillDescriptionInput.value = String(message.description).trim();
        }
        if (createSkillMarkdownPreview) {
          createSkillMarkdownPreview.value = String(message.skillMarkdown || '');
        }
        if (createSkillOpenAiYamlPreview) {
          createSkillOpenAiYamlPreview.value = String(message.openaiYaml || '');
        }
        setCreateSkillDialogStatus(message.warning ? String(message.warning) : t('createSkillAutoFillDone'));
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
        if (createSkillAutoFillRunning) {
          setCreateSkillDialogStatus(t('createSkillAutoFillRunning'));
          return;
        }
        var name = normalizeCreateSkillNameValue(createSkillNameInput ? createSkillNameInput.value.trim() : '');
        var description = createSkillDescriptionInput ? createSkillDescriptionInput.value.trim() : '';
        var nameError = validateCreateSkillName(name);
        if (nameError) {
          setCreateSkillDialogStatus(t(nameError));
          if (createSkillNameInput) { createSkillNameInput.focus(); }
          return;
        }
        if (!description) {
          setCreateSkillDialogStatus(t('createSkillDescriptionRequired'));
          if (createSkillDescriptionInput) { createSkillDescriptionInput.focus(); }
          return;
        }
        vscode.postMessage({
          type: 'createSkillDraft',
          name: name,
          description: description,
          skillMarkdown: createSkillMarkdownPreview ? createSkillMarkdownPreview.value : '',
          openaiYaml: createSkillOpenAiYamlPreview ? createSkillOpenAiYamlPreview.value : '',
        });
        setCreateSkillDialogStatus(t('createSkillDraftRequested'));
        setComposerStatus(t('createSkillDraftRequested'));
      }

      function onSkillDraftCreated(message) {
        var label = message && typeof message.label === 'string' ? message.label : '';
        hideCreateSkillDialog();
        setComposerStatus(t('createSkillDraftCreatedStatus', { label: label }));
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

      if (createSkillAutoFillBtn) {
        createSkillAutoFillBtn.addEventListener('click', function() {
          if (createSkillAutoFillRunning) { return; }
          if (hasCreateSkillDraftContent() && createSkillAutoFillConfirm) {
            createSkillAutoFillConfirm.classList.remove('hidden');
            setCreateSkillDialogStatus(t('createSkillAutoFillConfirmPrompt'));
            return;
          }
          requestCreateSkillAutoFill();
        });
      }

      if (createSkillAutoFillConfirmOverwrite) {
        createSkillAutoFillConfirmOverwrite.addEventListener('click', function() {
          requestCreateSkillAutoFill();
        });
      }

      if (createSkillAutoFillConfirmKeep) {
        createSkillAutoFillConfirmKeep.addEventListener('click', function() {
          if (createSkillAutoFillConfirm) {
            createSkillAutoFillConfirm.classList.add('hidden');
          }
          setCreateSkillDialogStatus(t('createSkillAutoFillKept'));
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

      if (createSkillAutoFillInput) {
        createSkillAutoFillInput.addEventListener('change', function() {
          renderCreateSkillAutoFillState();
        });
      }

      [createSkillNameInput, createSkillDescriptionInput, createSkillMarkdownPreview, createSkillOpenAiYamlPreview].forEach(function(input) {
        if (!input) { return; }
        input.addEventListener('input', function() {
          setCreateSkillDialogStatus(t('createSkillDialogDesc'));
        });
      });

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
