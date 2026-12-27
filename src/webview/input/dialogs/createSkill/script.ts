import type { WebviewFragment } from '../../composition';

export const createSkillDeclarationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.declaration',
  source: `
      var createSkillOverlay = document.getElementById('createSkillDialogOverlay');
      var createSkillDialog = document.getElementById('createSkillDialog');
      var createSkillNameInput = document.getElementById('createSkillNameInput');
      var createSkillNameError = document.getElementById('createSkillNameError');
      var createSkillScopeOptions = document.getElementById('createSkillScopeOptions');
      var createSkillScopeWorkspaceInput = document.getElementById('createSkillScopeWorkspace');
      var createSkillScopeGlobalInput = document.getElementById('createSkillScopeGlobal');
      var createSkillActiveRequest = null;
`.slice(1)
};

export const createSkillButtonsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.buttons',
  source: `
      var createSkillConfirmBtn = document.getElementById('createSkillConfirmBtn');
      var createSkillCancelBtn = document.getElementById('createSkillCancelBtn');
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
        createSkillActiveRequest = null;
        if (createSkillNameInput) { createSkillNameInput.value = ''; }
        setCreateSkillNameError('');
        if (createSkillScopeWorkspaceInput) { createSkillScopeWorkspaceInput.checked = true; }
        if (createSkillScopeGlobalInput) { createSkillScopeGlobalInput.checked = false; }
        clearCreateSkillRequirement();
        createSkillOverlay.classList.remove('hidden');
        renderCreateSkillDialog();
        renderSkillRequirement();
        if (createSkillNameInput) {
          createSkillNameInput.focus();
        }
      }

      function hideCreateSkillDialog(shouldFocusPrompt) {
        if (!createSkillOverlay) { return; }
        createSkillOverlay.classList.add('hidden');
        createSkillActiveRequest = null;
        setCreateSkillRequirementLocked(false);
        if (shouldFocusPrompt !== false) {
          promptInput.focus();
        }
      }
`.slice(1)
};

export const createSkillImplementationFragment: WebviewFragment = {
  id: 'dialogs.create-skill.implementation',
  source: `
      function getCreateSkillSelectedScope() {
        return createSkillScopeGlobalInput && createSkillScopeGlobalInput.checked ? 'global' : 'workspace';
      }

      function hasCreateSkillControlCharacter(value) {
        for (var index = 0; index < value.length; index += 1) {
          var code = value.charCodeAt(index);
          if (code < 32 || code === 127) { return true; }
        }
        return false;
      }

      function normalizeCreateSkillName(name) {
        var normalized = '';
        var pendingDash = false;
        for (var index = 0; index < name.length; index += 1) {
          var code = name.charCodeAt(index);
          var character = name.charAt(index);
          if (code === 32 || code === 9 || code === 10 || code === 13) {
            pendingDash = normalized.length > 0 && normalized.charAt(normalized.length - 1) !== '-';
            continue;
          }
          if (character === '-') {
            if (!normalized.length || normalized.charAt(normalized.length - 1) === '-') { continue; }
            pendingDash = false;
            normalized += '-';
            continue;
          }
          if (pendingDash) {
            normalized += '-';
            pendingDash = false;
          }
          normalized += character.toLowerCase();
        }
        return normalized;
      }

      function isValidCreateSkillName(name) {
        if (hasCreateSkillControlCharacter(name)) { return false; }
        if (name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf(String.fromCharCode(92)) >= 0) { return false; }
        var normalized = normalizeCreateSkillName(name);
        if (!normalized || normalized.length > 64) { return false; }
        var hasLetterOrDigit = false;
        for (var index = 0; index < normalized.length; index += 1) {
          var character = normalized.charAt(index);
          if ((character >= 'a' && character <= 'z') || (character >= '0' && character <= '9')) {
            hasLetterOrDigit = true;
            continue;
          }
          if (character !== '-' && character !== '_') { return false; }
        }
        return hasLetterOrDigit;
      }

      function setCreateSkillNameError(message) {
        var text = typeof message === 'string' ? message : '';
        if (createSkillNameError) {
          createSkillNameError.textContent = text;
          createSkillNameError.classList.toggle('hidden', !text);
        }
        if (createSkillNameInput) {
          createSkillNameInput.classList.toggle('is-invalid', Boolean(text));
          createSkillNameInput.setAttribute('aria-invalid', text ? 'true' : 'false');
        }
      }

      function describeCreateSkillNameError(name) {
        if (!name) { return t('createSkillNameRequired'); }
        if (hasCreateSkillControlCharacter(name)) { return t('createSkillNameInvalidCharacters'); }
        if (name.indexOf('..') >= 0 || name.indexOf('/') >= 0 || name.indexOf(String.fromCharCode(92)) >= 0) {
          return t('createSkillNameInvalidPath');
        }
        if (normalizeCreateSkillName(name).length > 64) { return t('createSkillNameTooLong'); }
        if (!isValidCreateSkillName(name)) { return t('createSkillNameInvalid'); }
        return '';
      }

      function buildCreateSkillRequestPrompt(name, scope, requirement) {
        var lineBreak = String.fromCharCode(10);
        var isGlobal = scope === 'global';
        var target = isGlobal ? '~/.agents/skills/' + name : '.agents/skills/' + name;
        var lines = getLanguage() === 'en'
          ? [
              'Create a new Skill with the KeepSeek file tools.',
              '',
              '- Skill name: ' + name,
              '- Scope: ' + (isGlobal ? 'global ~/.agents/skills' : 'workspace .agents/skills'),
              '- Target directory: ' + target,
              '- Requirement:',
              requirement,
              '',
              'Rules:',
              '1. Write ' + target + '/SKILL.md with standard YAML frontmatter (name, description) and a body that turns the requirement into a repeatable workflow with inputs, steps and checks. Write description in the language of this request, unless the requirement names another default language, and never invent facts the requirement does not state.',
              '2. In the same frontmatter add metadata.keepseek.descriptions with both zh-CN and en, whatever language the requirement uses; keep each hint to one short phrase that fits a single list line.',
              '3. Write ' + target + '/agents/openai.yaml and set policy.allow_implicit_invocation to the value the requirement implies.',
              '4. Touch nothing outside that directory and never overwrite an existing Skill.',
              '5. Report the created files and their purpose when you are done.'
            ]
          : [
              '请使用 KeepSeek 的文件工具创建一个新的 Skill。',
              '',
              '- Skill 名称：' + name,
              '- 作用域：' + (isGlobal ? '全局 ~/.agents/skills' : '工作区 .agents/skills'),
              '- 目标目录：' + target,
              '- 需求描述：',
              requirement,
              '',
              '要求：',
              '1. 写入 ' + target + '/SKILL.md，frontmatter 保持标准 name 与 description（description 使用当前创建请求的语言，除非需求明确指定其它默认语言），正文把需求整理成可重复使用的工作流（适用场景、输入、步骤、检查要点）；不要编造需求没有提供的事实。',
              '2. 在同一 frontmatter 中写入 metadata.keepseek.descriptions，包含 zh-CN 与 en 两种语言的描述；无论需求使用哪种语言都要同时给出两种语言，每种只写一句精简短语，适合单行列表展示。',
              '3. 写入 ' + target + '/agents/openai.yaml，并按需求给出 policy.allow_implicit_invocation 的取值。',
              '4. 只修改该目录下的文件，不覆盖已存在的 Skill。',
              '5. 完成后简要汇报创建的文件与用途。'
            ];
        return lines.join(lineBreak);
      }

      function isCreateSkillRequestRunning() {
        var interaction = currentInteraction();
        return state.isBusy === true || Boolean(interaction && interaction.phase === 'running');
      }

      function isCreateSkillSubmissionPending() {
        if (!createSkillActiveRequest) { return false; }
        return Boolean(pendingSubmission
          && pendingSubmission.requestId === createSkillActiveRequest.requestId
          && pendingSubmission.sessionId === createSkillActiveRequest.sessionId);
      }

      function submitCreateSkillRequest() {
        if (createSkillActiveRequest) { return; }
        if (!canChangeContext()) {
          setComposerStatus(t('commandMenuReadonlyWhileBusy'));
          return;
        }
        var disabledReason = getCreateSkillDisabledReason();
        if (disabledReason) {
          setComposerStatus(disabledReason);
          return;
        }
        var name = createSkillNameInput ? createSkillNameInput.value.trim() : '';
        var nameError = describeCreateSkillNameError(name);
        if (nameError) {
          setCreateSkillNameError(nameError);
          setComposerStatus(nameError);
          if (createSkillNameInput) { createSkillNameInput.focus(); }
          return;
        }
        setCreateSkillNameError('');
        var requirement = getCreateSkillRequirementText();
        if (!requirement) {
          setComposerStatus(t('createSkillRequirementRequired'));
          if (createSkillRequirementInput) { createSkillRequirementInput.focus(); }
          return;
        }
        if (getCreateSkillSelectedScope() === 'global') {
          // 全局 skill 位于工作区之外，模型的文件工具写不到；交给宿主直接生成待确认 DraftEdit。
          setComposerStatus(t('createSkillDraftRequested'));
          vscode.postMessage({
            type: 'createSkillDraft',
            name: normalizeCreateSkillName(name),
            description: requirement.split(String.fromCharCode(10))[0].slice(0, 200),
            allowImplicit: false,
            scope: 'global',
            requirement: requirement
          });
          return;
        }
        var prompt = buildCreateSkillRequestPrompt(normalizeCreateSkillName(name), getCreateSkillSelectedScope(), requirement);
        var requestId = beginPromptSubmission('skill', prompt);
        if (!requestId) {
          setComposerStatus(t(state.isBusy ? 'taskAlreadyRunning' : 'submissionNotReady'));
          return;
        }
        createSkillActiveRequest = {
          requestId: requestId,
          sessionId: state.activeSessionId,
          accepted: false,
          acceptedRevision: lastStateRevision,
          started: false
        };
        registerSubmissionEcho(requestId, state.activeSessionId, prompt);
        vscode.postMessage({
          type: 'sendPrompt',
          requestId: requestId,
          sessionId: state.activeSessionId,
          stateRevision: (currentInteraction() && currentInteraction().revision) || lastStateRevision,
          prompt: prompt,
          sourceId: state.selectedSourceId,
          modelId: state.selectedModelId,
          settings: readAgentSettingsFromControls(),
          references: [],
          skillIds: []
        });
        setComposerStatus(t('createSkillRequesting'));
        renderCreateSkillDialog();
      }

      function cancelCreateSkillDialog() {
        if (createSkillActiveRequest) {
          var interaction = currentInteraction();
          vscode.postMessage({
            type: 'abortPrompt',
            sessionId: state.activeSessionId,
            operationId: (interaction && interaction.cancelOperationId) || undefined
          });
          return;
        }
        hideCreateSkillDialog();
      }

      function onCreateSkillSubmissionResult(message) {
        if (!createSkillActiveRequest || !message) { return; }
        if (message.requestId !== createSkillActiveRequest.requestId) { return; }
        if (message.status === 'accepted') {
          createSkillActiveRequest.accepted = true;
          createSkillActiveRequest.acceptedRevision = lastStateRevision;
          return;
        }
        createSkillActiveRequest = null;
        setComposerStatus(String(message.reason || t('submissionNotAccepted')));
      }

      function renderCreateSkillDialog() {
        if (!createSkillOverlay) { return; }
        if (createSkillOverlay.classList.contains('hidden')) {
          setCreateSkillRequirementLocked(false);
          return;
        }
        if (createSkillActiveRequest) {
          if (isCreateSkillRequestRunning()) {
            createSkillActiveRequest.started = true;
          } else if (createSkillActiveRequest.accepted) {
            if (createSkillActiveRequest.started || lastStateRevision > createSkillActiveRequest.acceptedRevision) {
              hideCreateSkillDialog(false);
              return;
            }
          } else if (!isCreateSkillSubmissionPending()) {
            createSkillActiveRequest = null;
          }
        }
        var busy = Boolean(createSkillActiveRequest);
        if (createSkillDialog) { createSkillDialog.classList.toggle('is-busy', busy); }
        if (createSkillNameInput) { createSkillNameInput.disabled = busy; }
        if (createSkillScopeOptions) {
          createSkillScopeOptions.classList.toggle('is-busy', busy);
          createSkillScopeOptions.querySelectorAll('input').forEach(function(input) { input.disabled = busy; });
        }
        if (createSkillConfirmBtn) { createSkillConfirmBtn.disabled = busy; }
        if (createSkillCancelBtn) { createSkillCancelBtn.disabled = false; }
        setCreateSkillRequirementLocked(busy);
      }

      function onSkillDraftCreated(message) {
        var label = message && typeof message.label === 'string' ? message.label : '';
        if (createSkillOverlay && !createSkillOverlay.classList.contains('hidden')) {
          hideCreateSkillDialog();
        }
        setComposerStatus(t('createSkillDraftCreatedStatus', { label: label }));
      }
`.slice(1)
};

export const createSkillSubmitBindingFragment: WebviewFragment = {
  id: 'dialogs.create-skill.submit-binding',
  source: `
      if (createSkillConfirmBtn) {
        createSkillConfirmBtn.addEventListener('click', function() {
          submitCreateSkillRequest();
        });
      }

`.slice(1)
};

export const createSkillBindingsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.bindings',
  source: `
      if (createSkillCancelBtn) {
        createSkillCancelBtn.addEventListener('click', function() {
          cancelCreateSkillDialog();
        });
      }

      if (createSkillNameInput) {
        createSkillNameInput.addEventListener('input', function() {
          setCreateSkillNameError('');
        });
        createSkillNameInput.addEventListener('keydown', function(event) {
          if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            submitCreateSkillRequest();
          }
        });
      }

`.slice(1)
};

export const createSkillOverlayBindingsFragment: WebviewFragment = {
  id: 'dialogs.create-skill.overlay-bindings',
  source: `
      if (createSkillOverlay) {
        createSkillOverlay.addEventListener('mousedown', function(event) {
          if (createSkillActiveRequest) { return; }
          if (event.target === createSkillOverlay) {
            hideCreateSkillDialog();
          }
        });

        createSkillOverlay.addEventListener('keydown', function(event) {
          if (event.key !== 'Escape') { return; }
          event.preventDefault();
          if (createSkillActiveRequest) { return; }
          hideCreateSkillDialog();
        });
      }

`.slice(1)
};

