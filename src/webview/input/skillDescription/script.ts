import type { WebviewFragment } from '../composition';

export const skillDescriptionDeclarationFragment: WebviewFragment = {
  id: 'skill-description.declaration',
  source: `
      var skillDescriptionInput = document.getElementById('skillDescriptionInput');
      var skillDescriptionCommandMenuButton = document.getElementById('skillDescriptionCommandMenuButton');
      var skillDescriptionCommandMenu = document.getElementById('skillDescriptionCommandMenu');
      var skillDescriptionModelSwitch = document.getElementById('skillDescriptionModelSwitch');
      var skillDescriptionModelList = document.getElementById('skillDescriptionModelList');
      var skillDescriptionModelValue = document.getElementById('skillDescriptionModelValue');
      var skillDescriptionStatus = document.getElementById('skillDescriptionStatus');
      var skillDescriptionStatusText = document.getElementById('skillDescriptionStatusText');
      var skillDescriptionReferenceMenu = document.getElementById('skillDescriptionReferenceMenu');
      var skillDescriptionEffortSlider = document.getElementById('skillDescriptionEffortSlider');
      var skillDescriptionEffortValue = document.getElementById('skillDescriptionEffortValue');
`.slice(1)
};

export const skillDescriptionStateFragment: WebviewFragment = {
  id: 'skill-description.state',
  source: `
      // This component owns its own DOM, selection and menu state. It never reads
      // or writes the main composer's promptInput, mention range or reference index.
      var skillDescriptionSavedRange = null;
      var skillDescriptionMentionRange = null;
      var skillDescriptionMentionQuery = '';
      var skillDescriptionReferenceIndex = 0;
      var skillDescriptionReferenceOpen = false;
      var skillDescriptionReferenceResources = [];
      var skillDescriptionReferenceLoading = false;
      var skillDescriptionReferenceLoaded = false;
      var skillDescriptionReferenceError = '';
      var skillDescriptionReferenceRequestSequence = 0;
      var skillDescriptionReferenceRequestId = '';
      var skillDescriptionDropDepth = 0;
      var skillDescriptionCommandMenuOpen = false;
      var skillDescriptionModelListOpen = false;
      var skillDescriptionSelectedSourceId = '';
      var skillDescriptionSelectedModelId = '';
      var skillDescriptionEffortLevel = 0;
      var skillDescriptionEffortLabels = { high: 'High', max: 'Max' };
      var skillDescriptionStatusTextValue = '';
      var skillDescriptionStatusRotationTimer = 0;
      var skillDescriptionStatusRotationIndex = 0;
      var skillDescriptionActivity = { base: 'idle', phase: 'idle' };
      // Host stamps the panel derives the same stall wording from as the main
      // composer: phase start, last network byte, last content delta.
      var skillDescriptionActivityStamps = { phaseStartedAt: '', lastNetworkAt: '', lastContentAt: '' };
      var skillDescriptionStatusPools = {
        preparing: ['agentStatusPreparingContext', 'agentStatusPreparingRequest'],
        expanding_references: ['agentStatusExpandingReferences', 'agentStatusPreparingRequest'],
        requesting_model: ['runWaitingHeaders'],
        reasoning: ['agentStatusThinking', 'agentStatusReasoning', 'agentStatusPondering', 'agentStatusSynthesizingClues'],
        generating: ['agentStatusGenerating', 'agentStatusOrganizingResult', 'agentStatusWritingReply'],
        finalizing: ['agentStatusFinalizingResponse', 'agentStatusOrganizingResult'],
        saving_result: ['agentStatusSavingResult', 'runSavingState'],
        failed: ['agentStatusError']
      };
`.slice(1)
};

export const skillDescriptionHelpersFragment: WebviewFragment = {
  id: 'skill-description.helpers',
  source: `
      function isSkillDescriptionNodeInside(node) {
        if (!skillDescriptionInput || !node) { return false; }
        if (node === skillDescriptionInput) { return true; }
        return skillDescriptionInput.contains(node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode);
      }

      function isSkillDescriptionRangeInside(range) {
        return Boolean(range) && isSkillDescriptionNodeInside(range.commonAncestorContainer);
      }

      function getSkillDescriptionStartRange() {
        var range = document.createRange();
        range.selectNodeContents(skillDescriptionInput);
        range.collapse(true);
        return range;
      }

      function getSkillDescriptionEndRange() {
        var range = document.createRange();
        range.selectNodeContents(skillDescriptionInput);
        range.collapse(false);
        return range;
      }

      function setSkillDescriptionSelectionRange(range) {
        skillDescriptionInput.focus();
        var selection = window.getSelection();
        if (!selection) { return; }
        selection.removeAllRanges();
        selection.addRange(range);
      }

      function saveSkillDescriptionSelection() {
        var selection = window.getSelection();
        if (!selection || !selection.rangeCount) { return; }
        var range = selection.getRangeAt(0);
        if (!isSkillDescriptionRangeInside(range)) { return; }
        skillDescriptionSavedRange = range.cloneRange();
      }

      function restoreSkillDescriptionSelection() {
        if (skillDescriptionSavedRange && isSkillDescriptionRangeInside(skillDescriptionSavedRange)) {
          setSkillDescriptionSelectionRange(skillDescriptionSavedRange);
          return;
        }
        setSkillDescriptionSelectionRange(getSkillDescriptionEndRange());
      }

      function getSkillDescriptionInsertionRange() {
        restoreSkillDescriptionSelection();
        var selection = window.getSelection();
        if (selection && selection.rangeCount) {
          var range = selection.getRangeAt(0);
          if (isSkillDescriptionRangeInside(range)) { return range; }
        }
        return getSkillDescriptionEndRange();
      }

      function getSkillDescriptionTextRange(startOffset, endOffset) {
        var range = document.createRange();
        var cursor = 0;
        var startSet = false;
        var endSet = false;
        function visit(node) {
          if (endSet) { return; }
          if (node.nodeType === Node.TEXT_NODE) {
            var text = node.nodeValue || '';
            var nextCursor = cursor + text.length;
            if (!startSet && startOffset <= nextCursor) {
              range.setStart(node, Math.max(0, startOffset - cursor));
              startSet = true;
            }
            if (!endSet && endOffset <= nextCursor) {
              range.setEnd(node, Math.max(0, endOffset - cursor));
              endSet = true;
            }
            cursor = nextCursor;
            return;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) { return; }
          if (node.tagName === 'BR') {
            if (!startSet && startOffset <= cursor) {
              range.setStartBefore(node);
              startSet = true;
            }
            if (!endSet && endOffset <= cursor) {
              range.setEndBefore(node);
              endSet = true;
            }
            cursor += 1;
            return;
          }
          var child = node.firstChild;
          while (child) {
            visit(child);
            if (endSet) { return; }
            child = child.nextSibling;
          }
        }
        visit(skillDescriptionInput);
        if (!startSet) {
          range.selectNodeContents(skillDescriptionInput);
          range.collapse(false);
        }
        if (!endSet) {
          range.setEnd(range.startContainer, range.startOffset);
        }
        return range;
      }

      function getSkillDescriptionTextBefore(range) {
        var clone = range.cloneRange();
        clone.selectNodeContents(skillDescriptionInput);
        clone.setEnd(range.startContainer, range.startOffset);
        return clone.toString();
      }

      function isSkillDescriptionTerminator(character) {
        return character === '<' || character === '>'
          || character === String.fromCharCode(10) || character === String.fromCharCode(13)
          || !character || character.trim() === '';
      }

      // Only @ triggers here: $ never opens a Skill menu in this component.
      function findSkillDescriptionMentionIndex(textBefore) {
        for (var i = textBefore.length - 1; i >= 0; i--) {
          var character = textBefore.charAt(i);
          if (character === '@') { return i; }
          if (isSkillDescriptionTerminator(character)) { return -1; }
        }
        return -1;
      }

      function getSkillDescriptionMentionTrigger() {
        var selection = window.getSelection();
        if (!selection || !selection.rangeCount || !selection.isCollapsed) { return null; }
        var range = selection.getRangeAt(0);
        if (!isSkillDescriptionRangeInside(range)) { return null; }
        var textBefore = getSkillDescriptionTextBefore(range);
        var triggerIndex = findSkillDescriptionMentionIndex(textBefore);
        if (triggerIndex < 0) { return null; }
        var mentionRange = getSkillDescriptionTextRange(triggerIndex, textBefore.length);
        if (!mentionRange) { return null; }
        return { range: mentionRange, query: textBefore.slice(triggerIndex + 1) };
      }

      function isSkillDescriptionEmpty() {
        return !skillDescriptionInput.querySelector('a.rich-file-link') && !skillDescriptionInput.textContent.trim();
      }

      function updateSkillDescriptionVisualState() {
        if (!skillDescriptionInput) { return; }
        var empty = isSkillDescriptionEmpty();
        var previousScrollTop = skillDescriptionInput.scrollTop;
        skillDescriptionInput.style.height = 'auto';
        skillDescriptionInput.style.height = Math.min(skillDescriptionInput.scrollHeight, 200) + 'px';
        skillDescriptionInput.scrollTop = Math.min(previousScrollTop,
          Math.max(0, skillDescriptionInput.scrollHeight - skillDescriptionInput.clientHeight));
        skillDescriptionInput.classList.toggle('is-empty', empty);
      }

      function setSkillDescriptionReferenceMenuOpen(open) {
        skillDescriptionReferenceOpen = Boolean(open);
        if (!skillDescriptionReferenceMenu) { return; }
        skillDescriptionReferenceMenu.classList.toggle('hidden', !skillDescriptionReferenceOpen);
        if (!skillDescriptionReferenceOpen) {
          skillDescriptionReferenceMenu.innerHTML = '';
        }
      }

      function clearSkillDescriptionReferenceMenu(restoreFocus) {
        skillDescriptionMentionRange = null;
        skillDescriptionMentionQuery = '';
        skillDescriptionReferenceIndex = 0;
        setSkillDescriptionReferenceMenuOpen(false);
        if (restoreFocus) { restoreSkillDescriptionSelection(); }
      }

      function requestSkillDescriptionReferenceResources() {
        if (skillDescriptionReferenceLoading) { return; }
        skillDescriptionReferenceLoading = true;
        skillDescriptionReferenceError = '';
        skillDescriptionReferenceRequestSequence += 1;
        skillDescriptionReferenceRequestId = 'skillDescriptionResources:' + skillDescriptionReferenceRequestSequence + ':' + Date.now();
        vscode.postMessage({ type: 'requestReferenceResources', requestId: skillDescriptionReferenceRequestId });
      }

      function getSkillDescriptionFilteredResources() {
        var query = String(skillDescriptionMentionQuery || '').trim().toLocaleLowerCase();
        if (!query) { return skillDescriptionReferenceResources.slice(); }
        return skillDescriptionReferenceResources.filter(function(resource) {
          var name = String(resource.label || resource.path || '').toLocaleLowerCase();
          var description = String(resource.description || '').toLocaleLowerCase();
          return name.indexOf(query) >= 0 || description.indexOf(query) >= 0;
        });
      }

      function renderSkillDescriptionReferenceMenu() {
        if (!skillDescriptionReferenceMenu || !skillDescriptionReferenceOpen) { return; }
        skillDescriptionReferenceMenu.innerHTML = '';
        var header = document.createElement('div');
        header.className = 'reference-menu-header';
        var title = document.createElement('span');
        title.className = 'reference-menu-title';
        title.textContent = t('referenceFilesTitle');
        var count = document.createElement('span');
        count.className = 'reference-menu-count';
        header.append(title, count);
        skillDescriptionReferenceMenu.append(header);
        if (skillDescriptionReferenceLoading && !skillDescriptionReferenceLoaded) {
          count.textContent = t('loading');
          appendSkillDescriptionReferenceNotice(t('loadingWorkspaceFiles'));
          return;
        }
        if (skillDescriptionReferenceError) {
          count.textContent = '0';
          appendSkillDescriptionReferenceNotice(skillDescriptionReferenceError);
          return;
        }
        var entries = getSkillDescriptionFilteredResources();
        count.textContent = String(entries.length);
        if (!entries.length) {
          appendSkillDescriptionReferenceNotice(skillDescriptionMentionQuery ? t('noMatchingFiles') : t('noReferenceFiles'));
          return;
        }
        if (skillDescriptionReferenceIndex >= entries.length) { skillDescriptionReferenceIndex = entries.length - 1; }
        if (skillDescriptionReferenceIndex < 0) { skillDescriptionReferenceIndex = 0; }
        var list = document.createElement('div');
        list.className = 'reference-menu-list';
        for (var i = 0; i < entries.length; i++) {
          list.append(createSkillDescriptionReferenceOption(entries[i], i));
        }
        skillDescriptionReferenceMenu.append(list);
      }

      function appendSkillDescriptionReferenceNotice(message) {
        if (!skillDescriptionReferenceMenu) { return; }
        var notice = document.createElement('div');
        notice.className = 'reference-menu-empty';
        notice.textContent = message;
        skillDescriptionReferenceMenu.append(notice);
      }

      function createSkillDescriptionReferenceOption(resource, index) {
        var option = document.createElement('button');
        option.type = 'button';
        option.className = 'reference-menu-item'
          + (resource.kind === 'directory' ? ' is-directory' : '')
          + (index === skillDescriptionReferenceIndex ? ' is-active' : '');
        option.dataset.skillDescriptionReferenceIndex = String(index + 1);
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', index === skillDescriptionReferenceIndex ? 'true' : 'false');
        var name = document.createElement('span');
        name.className = 'reference-menu-item-name';
        name.textContent = String(resource.label || resource.path || 'file')
          + (resource.kind === 'directory' && String(resource.label || '').slice(-1) !== '/' ? '/' : '');
        name.title = name.textContent;
        var pathLabel = document.createElement('span');
        pathLabel.className = 'reference-menu-item-path';
        pathLabel.textContent = resource.description || resource.path || '';
        pathLabel.title = pathLabel.textContent;
        option.append(name, pathLabel);
        return option;
      }

      function insertSkillDescriptionFragment(range, fragment) {
        if (!fragment.firstChild) { return; }
        var lastNode = fragment.lastChild;
        range.deleteContents();
        range.insertNode(fragment);
        if (lastNode) {
          range.setStartAfter(lastNode);
          range.setEndAfter(lastNode);
        }
        setSkillDescriptionSelectionRange(range);
        saveSkillDescriptionSelection();
        updateSkillDescriptionVisualState();
        skillDescriptionInput.dispatchEvent(new Event('input', { bubbles: true }));
      }

      function insertSkillDescriptionFileReferences(references) {
        if (!references || !references.length) { return; }
        var range = skillDescriptionMentionRange && isSkillDescriptionRangeInside(skillDescriptionMentionRange)
          ? skillDescriptionMentionRange.cloneRange()
          : getSkillDescriptionInsertionRange();
        var fragment = document.createDocumentFragment();
        fragment.append(document.createTextNode(' '));
        for (var i = 0; i < references.length; i++) {
          if (i > 0) { fragment.append(document.createElement('br')); }
          fragment.append(createReferenceLink(references[i]));
        }
        fragment.append(document.createTextNode(' '));
        insertSkillDescriptionFragment(range, fragment);
      }

      function insertSkillDescriptionFileReferenceAt(index) {
        var entries = getSkillDescriptionFilteredResources();
        var resource = entries[index];
        if (!resource) { return; }
        var reference = {
          path: resource.path || resource.uri || '',
          kind: resource.kind === 'directory' ? 'directory' : 'file',
          startLine: 0,
          endLine: 0,
          startColumn: 0,
          endColumn: 0
        };
        if (!reference.path) { return; }
        insertSkillDescriptionFileReferences([reference]);
        clearSkillDescriptionReferenceMenu(true);
      }

      function serializeSkillDescription() {
        var parts = [];
        appendSkillDescriptionNode(skillDescriptionInput, parts);
        return parts.join('').trim();
      }

      function appendSkillDescriptionNode(node, parts) {
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(node.nodeValue || '');
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) { return; }
        var element = node;
        if (element.matches && element.matches('a.rich-file-link')) {
          parts.push(skillDescriptionReferenceLinkToText(element));
          return;
        }
        if (element.tagName === 'BR') {
          parts.push(String.fromCharCode(10));
          return;
        }
        var child = element.firstChild;
        while (child) {
          appendSkillDescriptionNode(child, parts);
          child = child.nextSibling;
        }
      }

      function skillDescriptionReferenceLinkToText(link) {
        var reference = readFileReferenceLink(link);
        var lineBreak = String.fromCharCode(10);
        if (reference.kind === 'directory') {
          return lineBreak + getDirectoryName(reference.path) + ' <' + makeDirectoryHref(reference) + '>' + lineBreak;
        }
        return lineBreak + formatFileReferenceTextLabel(reference) + lineBreak
          + '<' + makeFileHref(reference) + '>' + lineBreak;
      }

      function collectSkillDescriptionReferences() {
        var references = [];
        if (!skillDescriptionInput) { return references; }
        skillDescriptionInput.querySelectorAll('a.rich-file-link').forEach(function(link) {
          var reference = readFileReferenceLink(link);
          if (reference.path) { references.push(reference); }
        });
        return references;
      }
`.slice(1)
};

export const skillDescriptionStatusFragment: WebviewFragment = {
  id: 'skill-description.status',
  source: `
      function paintSkillDescriptionStatus() {
        if (!skillDescriptionStatusText) { return; }
        skillDescriptionStatusText.textContent = skillDescriptionStatusTextValue;
        if (skillDescriptionStatus) {
          skillDescriptionStatus.classList.toggle('is-active', Boolean(skillDescriptionStatusTextValue));
          skillDescriptionStatus.title = skillDescriptionStatusTextValue;
        }
      }

      function setSkillDescriptionStatus(message) {
        skillDescriptionStatusTextValue = String(message || '');
        paintSkillDescriptionStatus();
      }

      function stopSkillDescriptionStatusRotation() {
        if (!skillDescriptionStatusRotationTimer) { return; }
        clearInterval(skillDescriptionStatusRotationTimer);
        skillDescriptionStatusRotationTimer = 0;
        skillDescriptionStatusRotationIndex = 0;
      }

      function getSkillDescriptionStatusPhaseText() {
        var base = skillDescriptionActivity.base || 'idle';
        var phase = skillDescriptionActivity.phase || 'idle';
        if (base === 'idle' || phase === 'idle') { return ''; }
        if (phase === 'reconnecting') {
          return t('agentStatusReconnecting', {
            attempt: skillDescriptionActivity.reconnectAttempt || 0,
            max: skillDescriptionActivity.maxReconnectAttempts || 5
          });
        }
        if (base === 'error') { return t('agentStatusError'); }
        if (base === 'complete') { return t('agentStatusComplete'); }
        if (base === 'stopped') { return t('agentStatusStopped'); }
        var keys = skillDescriptionStatusPools[phase] || skillDescriptionStatusPools.preparing;
        return t(keys[skillDescriptionStatusRotationIndex % keys.length]);
      }

      function startSkillDescriptionStatusRotation() {
        if (skillDescriptionStatusRotationTimer) { return; }
        skillDescriptionStatusRotationTimer = setInterval(function() {
          skillDescriptionStatusRotationIndex += 1;
          setSkillDescriptionStatus(getSkillDescriptionStatusLine());
        }, AGENT_STATUS_ROTATION_MS);
      }

      // The main composer's own wording and thresholds: a long silence must not
      // repeat the same waiting line forever.
      function getSkillDescriptionStallText() {
        var stamps = skillDescriptionActivityStamps || {};
        var now = Date.now();
        var networkAt = Date.parse(stamps.lastNetworkAt || '');
        var contentAt = Date.parse(stamps.lastContentAt || '');
        var startedAt = Date.parse(stamps.phaseStartedAt || '');
        if (!isFinite(networkAt)) {
          if (!isFinite(startedAt)) { return ''; }
          return now - startedAt > 60000 ? t('runConnectionSilent') : t('runWaitingHeaders');
        }
        if (now - networkAt > 60000) { return t('runConnectionSilent'); }
        if (!isFinite(contentAt) || now - contentAt > 30000) { return t('runHeartbeatOnly'); }
        return '';
      }

      function getSkillDescriptionStatusLine() {
        var phase = skillDescriptionActivity.phase || 'idle';
        if (phase === 'requesting_model' || phase === 'reasoning' || phase === 'generating') {
          var stall = getSkillDescriptionStallText();
          if (stall) { return stall; }
        }
        return getSkillDescriptionStatusPhaseText();
      }

      // The host reports real runtime activity over the interaction channel; the
      // status line shows only that, never context or token statistics.
      function applySkillDescriptionActivity(activity) {
        var normalized = normalizeAgentActivity(activity);
        skillDescriptionActivity = normalized;
        skillDescriptionActivityStamps = {
          phaseStartedAt: activity && typeof activity.phaseStartedAt === 'string' ? activity.phaseStartedAt : '',
          lastNetworkAt: activity && typeof activity.lastNetworkAt === 'string' ? activity.lastNetworkAt : '',
          lastContentAt: activity && typeof activity.lastContentAt === 'string' ? activity.lastContentAt : ''
        };
        if (normalized.base === 'idle' || normalized.phase === 'idle') {
          stopSkillDescriptionStatusRotation();
          setSkillDescriptionStatus('');
          return;
        }
        if (normalized.base === 'error' || normalized.base === 'stopped' || normalized.base === 'complete') {
          stopSkillDescriptionStatusRotation();
          setSkillDescriptionStatus(getSkillDescriptionStatusPhaseText());
          return;
        }
        setSkillDescriptionStatus(getSkillDescriptionStatusLine());
        startSkillDescriptionStatusRotation();
      }

      function onSkillDescriptionActivity(message) {
        if (!message) { return; }
        // A frame from a cancelled or finished dialog must never paint here.
        if (typeof message.requestId === 'string' && message.requestId
          && typeof createSkillPendingRequestId === 'string' && message.requestId !== createSkillPendingRequestId) { return; }
        applySkillDescriptionActivity(message.activity || { base: 'idle', phase: 'idle' });
      }
`.slice(1)
};

export const skillDescriptionModelsFragment: WebviewFragment = {
  id: 'skill-description.models',
  source: `
      function getSkillDescriptionModels() {
        return getCreateSkillModels();
      }

      function findSkillDescriptionModel(sourceId, modelId) {
        var models = getSkillDescriptionModels();
        for (var i = 0; i < models.length; i++) {
          if (models[i].sourceId === sourceId && models[i].id === modelId) { return models[i]; }
        }
        return null;
      }

      // The current session model is the default; fall back to the first entry.
      function ensureSkillDescriptionModelSelection() {
        var models = getSkillDescriptionModels();
        if (!models.length) {
          skillDescriptionSelectedSourceId = '';
          skillDescriptionSelectedModelId = '';
          return;
        }
        if (findSkillDescriptionModel(skillDescriptionSelectedSourceId, skillDescriptionSelectedModelId)) { return; }
        var currentSourceId = String(state.selectedSourceId || '');
        var currentModelId = String(state.selectedModelId || '');
        for (var i = 0; i < models.length; i++) {
          if (models[i].sourceId === currentSourceId && models[i].id === currentModelId) {
            skillDescriptionSelectedSourceId = models[i].sourceId;
            skillDescriptionSelectedModelId = models[i].id;
            return;
          }
        }
        skillDescriptionSelectedSourceId = models[0].sourceId || '';
        skillDescriptionSelectedModelId = models[0].id || '';
      }

      function renderSkillDescriptionModel() {
        ensureSkillDescriptionModelSelection();
        renderSkillDescriptionEffort();
        var models = getSkillDescriptionModels();
        var selected = findSkillDescriptionModel(skillDescriptionSelectedSourceId, skillDescriptionSelectedModelId);
        if (skillDescriptionModelValue) {
          skillDescriptionModelValue.innerHTML = '';
          if (selected) {
            var currentLogo = createCommandModelProtocolLogo(selected.provider);
            if (currentLogo) { skillDescriptionModelValue.append(currentLogo); }
          }
          var currentModelText = document.createElement('span');
          currentModelText.className = 'command-model-current-text';
          currentModelText.textContent = selected
            ? getModelSourceLabel(selected) + ' / ' + getModelDisplayLabel(selected)
            : (models.length ? t('switchModelDescription') : t('modelsEmpty'));
          skillDescriptionModelValue.append(currentModelText);
          skillDescriptionModelValue.title = selected && selected.id
            ? String(selected.id) : currentModelText.textContent;
        }
        if (skillDescriptionModelSwitch) {
          skillDescriptionModelSwitch.disabled = !models.length;
          skillDescriptionModelSwitch.setAttribute('aria-expanded', skillDescriptionModelListOpen ? 'true' : 'false');
        }
        if (!skillDescriptionModelList) { return; }
        skillDescriptionModelList.classList.toggle('hidden', !skillDescriptionModelListOpen);
        skillDescriptionModelList.innerHTML = '';
        if (!models.length) {
          var empty = document.createElement('div');
          empty.className = 'command-model-option command-model-empty';
          empty.textContent = t('createSkillAutoFillNoModel');
          skillDescriptionModelList.append(empty);
          return;
        }
        var previousSourceId = '';
        for (var i = 0; i < models.length; i++) {
          var model = models[i];
          if (model.sourceId !== previousSourceId) {
            var groupLabel = document.createElement('div');
            groupLabel.className = 'command-model-source';
            var groupLogo = createCommandModelProtocolLogo(model.provider);
            if (groupLogo) { groupLabel.append(groupLogo); }
            var groupName = document.createElement('span');
            groupName.className = 'command-model-source-name';
            groupName.textContent = getModelSourceLabel(model);
            groupLabel.append(groupName);
            skillDescriptionModelList.append(groupLabel);
            previousSourceId = model.sourceId || '';
          }
          var option = document.createElement('button');
          var isSelected = model.sourceId === skillDescriptionSelectedSourceId
            && model.id === skillDescriptionSelectedModelId;
          option.type = 'button';
          option.className = 'command-model-option';
          option.dataset.skillDescriptionSourceId = model.sourceId || '';
          option.dataset.skillDescriptionModelId = model.id;
          option.setAttribute('role', 'menuitemradio');
          option.setAttribute('aria-checked', isSelected ? 'true' : 'false');
          option.setAttribute('aria-label', getModelDisplayLabel(model));
          var check = document.createElement('span');
          check.className = 'command-model-check';
          check.textContent = isSelected ? String.fromCharCode(10003) : '';
          var label = document.createElement('span');
          label.className = 'command-model-name';
          label.textContent = getModelDisplayLabel(model);
          label.title = String(model.id || '');
          option.append(check, label);
          skillDescriptionModelList.append(option);
        }
      }

      function getSkillDescriptionSelection() {
        if (!skillDescriptionSelectedSourceId || !skillDescriptionSelectedModelId) { return null; }
        return [skillDescriptionSelectedSourceId, skillDescriptionSelectedModelId];
      }

      function renderSkillDescriptionEffort() {
        var level = skillDescriptionEffortLevel;
        var effortText = level <= 0 ? t('off') : skillDescriptionEffortLabels[level >= 2 ? 'max' : 'high'];
        if (skillDescriptionEffortSlider) {
          skillDescriptionEffortSlider.value = String(level <= 0 ? 0 : level);
          skillDescriptionEffortSlider.setAttribute('aria-valuetext', effortText);
        }
        if (skillDescriptionEffortValue) {
          skillDescriptionEffortValue.textContent = effortText;
        }
      }

      // Effort of one generation, held by this component only: it never writes
      // the conversation's agent settings.
      function getSkillDescriptionEffort() {
        return skillDescriptionEffortLevel <= 0
          ? { thinkingEnabled: false, reasoningEffort: 'high' }
          : {
              thinkingEnabled: true,
              reasoningEffort: skillDescriptionEffortLevel >= 2 ? 'max' : 'high'
            };
      }

      function setSkillDescriptionCommandMenuOpen(open) {
        skillDescriptionCommandMenuOpen = Boolean(open);
        if (skillDescriptionCommandMenu) {
          skillDescriptionCommandMenu.classList.toggle('hidden', !skillDescriptionCommandMenuOpen);
        }
        if (skillDescriptionCommandMenuButton) {
          skillDescriptionCommandMenuButton.setAttribute('aria-expanded', skillDescriptionCommandMenuOpen ? 'true' : 'false');
        }
        if (!skillDescriptionCommandMenuOpen) {
          skillDescriptionModelListOpen = false;
          if (skillDescriptionModelList) { skillDescriptionModelList.classList.add('hidden'); }
          if (skillDescriptionModelSwitch) { skillDescriptionModelSwitch.setAttribute('aria-expanded', 'false'); }
        }
      }
`.slice(1)
};

export const skillDescriptionImplementationFragment: WebviewFragment = {
  id: 'skill-description.implementation',
  source: `
      function syncSkillDescriptionReferenceMenu() {
        var trigger = getSkillDescriptionMentionTrigger();
        if (!trigger) {
          if (skillDescriptionReferenceOpen) { clearSkillDescriptionReferenceMenu(false); }
          return;
        }
        var queryChanged = trigger.query !== skillDescriptionMentionQuery;
        skillDescriptionMentionRange = trigger.range;
        skillDescriptionMentionQuery = trigger.query;
        if (queryChanged) { skillDescriptionReferenceIndex = 0; }
        setSkillDescriptionReferenceMenuOpen(true);
        requestSkillDescriptionReferenceResources();
        renderSkillDescriptionReferenceMenu();
      }

      function resetSkillDescriptionInput() {
        if (skillDescriptionInput) {
          skillDescriptionInput.innerHTML = '';
          skillDescriptionInput.setAttribute('contenteditable', 'true');
        }
        skillDescriptionSavedRange = null;
        skillDescriptionMentionRange = null;
        skillDescriptionMentionQuery = '';
        skillDescriptionReferenceIndex = 0;
        skillDescriptionReferenceLoading = false;
        skillDescriptionReferenceLoaded = false;
        skillDescriptionReferenceError = '';
        skillDescriptionReferenceResources = [];
        skillDescriptionReferenceRequestId = '';
        setSkillDescriptionReferenceMenuOpen(false);
        setSkillDescriptionCommandMenuOpen(false);
        skillDescriptionModelListOpen = false;
        skillDescriptionSelectedSourceId = '';
        skillDescriptionSelectedModelId = '';
        skillDescriptionEffortLevel = 0;
        skillDescriptionDropDepth = 0;
        if (skillDescriptionInput) { skillDescriptionInput.classList.remove('drag-over'); }
        stopSkillDescriptionStatusRotation();
        skillDescriptionActivity = { base: 'idle', phase: 'idle' };
        setSkillDescriptionStatus('');
        updateSkillDescriptionVisualState();
        renderSkillDescriptionModel();
      }

      function setSkillDescriptionBusy(busy) {
        if (skillDescriptionInput) {
          skillDescriptionInput.setAttribute('contenteditable', busy ? 'false' : 'true');
        }
        if (skillDescriptionCommandMenuButton) { skillDescriptionCommandMenuButton.disabled = Boolean(busy); }
        if (skillDescriptionModelSwitch) {
          skillDescriptionModelSwitch.disabled = Boolean(busy) || !getSkillDescriptionModels().length;
        }
        if (busy) {
          clearSkillDescriptionReferenceMenu(false);
          setSkillDescriptionCommandMenuOpen(false);
          renderSkillDescriptionModel();
        }
      }

      function getSkillDescriptionPrompt() {
        return serializeSkillDescription();
      }

      function getSkillDescriptionInputReferences() {
        return collectSkillDescriptionReferences();
      }

      function isSkillDescriptionInsideDropArea(target) {
        if (!(target instanceof Node) || !skillDescriptionInput) { return false; }
        var inner = skillDescriptionInput.parentNode;
        return target === skillDescriptionInput || skillDescriptionInput.contains(target)
          || Boolean(inner && inner.contains && inner.contains(target));
      }

      function setSkillDescriptionDragOver(active) {
        if (!skillDescriptionInput) { return; }
        skillDescriptionInput.classList.toggle('drag-over', Boolean(active));
      }

      function placeSkillDescriptionCaretFromDropPoint(event) {
        var range = null;
        if (document.caretRangeFromPoint) {
          range = document.caretRangeFromPoint(event.clientX, event.clientY);
        } else if (document.caretPositionFromPoint) {
          var position = document.caretPositionFromPoint(event.clientX, event.clientY);
          if (position) {
            range = document.createRange();
            range.setStart(position.offsetNode, position.offset);
            range.collapse(true);
          }
        }
        if (!range || !isSkillDescriptionRangeInside(range)) {
          range = getSkillDescriptionEndRange();
        }
        setSkillDescriptionSelectionRange(range);
        saveSkillDescriptionSelection();
      }
`.slice(1)
};

export const skillDescriptionBindingsFragment: WebviewFragment = {
  id: 'skill-description.bindings',
  source: `
      if (skillDescriptionInput) {
        skillDescriptionInput.addEventListener('input', function() {
          saveSkillDescriptionSelection();
          updateSkillDescriptionVisualState();
          syncSkillDescriptionReferenceMenu();
        });

        skillDescriptionInput.addEventListener('keyup', saveSkillDescriptionSelection);

        skillDescriptionInput.addEventListener('keydown', function(event) {
          if (event.isComposing || event.keyCode === 229) { return; }
          if (skillDescriptionReferenceOpen && event.key === 'Escape') {
            event.preventDefault();
            clearSkillDescriptionReferenceMenu(true);
            return;
          }
          if (skillDescriptionReferenceOpen && event.key === 'ArrowDown') {
            event.preventDefault();
            skillDescriptionReferenceIndex += 1;
            renderSkillDescriptionReferenceMenu();
            return;
          }
          if (skillDescriptionReferenceOpen && event.key === 'ArrowUp') {
            event.preventDefault();
            skillDescriptionReferenceIndex -= 1;
            renderSkillDescriptionReferenceMenu();
            return;
          }
          if (skillDescriptionReferenceOpen && (event.key === 'Enter' || event.key === 'Tab')) {
            event.preventDefault();
            insertSkillDescriptionFileReferenceAt(skillDescriptionReferenceIndex);
            return;
          }
          if (skillDescriptionCommandMenuOpen && event.key === 'Escape') {
            event.preventDefault();
            setSkillDescriptionCommandMenuOpen(false);
            skillDescriptionInput.focus();
          }
        });

        skillDescriptionInput.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var link = target ? target.closest('a.rich-file-link') : null;
          if (!link || !skillDescriptionInput.contains(link)) { return; }
          event.preventDefault();
          event.stopPropagation();
          if (link.dataset.kind === 'directory') {
            vscode.postMessage({ type: 'openDirectoryReference', path: link.dataset.path || '' });
            return;
          }
          vscode.postMessage({
            type: 'openFileReference',
            path: link.dataset.path || '',
            startLine: readPositiveInteger(link.dataset.startLine, 0),
            endLine: readPositiveInteger(link.dataset.endLine, 0),
            startColumn: readPositiveInteger(link.dataset.startColumn, 0),
            endColumn: readPositiveInteger(link.dataset.endColumn, 0)
          });
        });

        skillDescriptionInput.addEventListener('paste', function(event) {
          event.preventDefault();
          var text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
          if (!text) { return; }
          var lines = splitDragLines(text);
          var fragment = document.createDocumentFragment();
          for (var i = 0; i < lines.length; i++) {
            if (i > 0) { fragment.append(document.createElement('br')); }
            fragment.append(document.createTextNode(lines[i]));
          }
          insertSkillDescriptionFragment(getSkillDescriptionInsertionRange(), fragment);
        });
      }

      document.addEventListener('selectionchange', function() {
        if (isSkillDescriptionNodeInside(document.activeElement)) {
          saveSkillDescriptionSelection();
          if (skillDescriptionReferenceOpen) { syncSkillDescriptionReferenceMenu(); }
        }
      });

      // Drag and drop reuses the shared reference extraction and only acts when
      // the drop target belongs to this component.
      document.addEventListener('dragenter', function(event) {
        if (!isSkillDescriptionInsideDropArea(event.target)) { return; }
        event.preventDefault();
        event.stopPropagation();
        skillDescriptionDropDepth += 1;
        setSkillDescriptionDragOver(true);
      }, true);

      document.addEventListener('dragleave', function(event) {
        if (!isSkillDescriptionInsideDropArea(event.target)) { return; }
        skillDescriptionDropDepth = Math.max(0, skillDescriptionDropDepth - 1);
        if (skillDescriptionDropDepth === 0 || !isSkillDescriptionInsideDropArea(event.relatedTarget)) {
          skillDescriptionDropDepth = 0;
          setSkillDescriptionDragOver(false);
        }
      }, true);

      document.addEventListener('drop', function(event) {
        if (!isSkillDescriptionInsideDropArea(event.target)) { return; }
        event.preventDefault();
        event.stopPropagation();
        skillDescriptionDropDepth = 0;
        setSkillDescriptionDragOver(false);
        if (!event.dataTransfer) { return; }
        var references = extractFileReferences(event.dataTransfer, true);
        if (!references.length) { return; }
        placeSkillDescriptionCaretFromDropPoint(event);
        insertSkillDescriptionFileReferences(references);
      }, true);

      if (skillDescriptionReferenceMenu) {
        skillDescriptionReferenceMenu.addEventListener('mousedown', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          if (target && target.closest('button[data-skill-description-reference-index]')) {
            event.preventDefault();
          }
        });
        skillDescriptionReferenceMenu.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var button = target ? target.closest('button[data-skill-description-reference-index]') : null;
          if (!button) { return; }
          event.preventDefault();
          event.stopPropagation();
          insertSkillDescriptionFileReferenceAt(readPositiveInteger(button.dataset.skillDescriptionReferenceIndex, 1) - 1);
        });
      }

      if (skillDescriptionCommandMenuButton) {
        skillDescriptionCommandMenuButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          clearSkillDescriptionReferenceMenu(false);
          var nextOpen = !skillDescriptionCommandMenuOpen;
          setSkillDescriptionCommandMenuOpen(nextOpen);
          renderSkillDescriptionModel();
        });
      }

      if (skillDescriptionModelSwitch) {
        skillDescriptionModelSwitch.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (skillDescriptionModelSwitch.disabled) { return; }
          skillDescriptionModelListOpen = !skillDescriptionModelListOpen;
          renderSkillDescriptionModel();
        });
      }

      if (skillDescriptionEffortSlider) {
        skillDescriptionEffortSlider.addEventListener('input', function() {
          skillDescriptionEffortLevel = Number(skillDescriptionEffortSlider.value) || 0;
          renderSkillDescriptionEffort();
        });
      }

      if (skillDescriptionModelList) {
        skillDescriptionModelList.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var button = target ? target.closest('button[data-skill-description-model-id]') : null;
          if (!button) { return; }
          event.preventDefault();
          event.stopPropagation();
          skillDescriptionSelectedSourceId = button.dataset.skillDescriptionSourceId || '';
          skillDescriptionSelectedModelId = button.dataset.skillDescriptionModelId || '';
          skillDescriptionModelListOpen = false;
          setSkillDescriptionCommandMenuOpen(false);
          renderSkillDescriptionModel();
        });
      }

      document.addEventListener('mousedown', function(event) {
        var target = event.target instanceof Element ? event.target : null;
        if (!target) { return; }
        if (skillDescriptionReferenceOpen) {
          var insideMenu = skillDescriptionReferenceMenu && skillDescriptionReferenceMenu.contains(target);
          if (!insideMenu && !(skillDescriptionInput && skillDescriptionInput.contains(target))) {
            clearSkillDescriptionReferenceMenu(false);
          }
        }
        if (skillDescriptionCommandMenuOpen) {
          var insideCommand = skillDescriptionCommandMenu && skillDescriptionCommandMenu.contains(target);
          var insideTrigger = skillDescriptionCommandMenuButton && skillDescriptionCommandMenuButton.contains(target);
          if (!insideCommand && !insideTrigger) {
            setSkillDescriptionCommandMenuOpen(false);
            renderSkillDescriptionModel();
          }
        }
      });

      window.addEventListener('message', function(event) {
        var msg = event.data;
        if (!msg || !msg.type) { return; }
        if (msg.type === 'skillDescriptionActivity') {
          onSkillDescriptionActivity(msg);
          return;
        }
        if (msg.type === 'referenceResources') {
          if (!skillDescriptionReferenceRequestId || msg.requestId !== skillDescriptionReferenceRequestId) { return; }
          skillDescriptionReferenceLoading = false;
          skillDescriptionReferenceLoaded = true;
          skillDescriptionReferenceError = typeof msg.error === 'string' ? msg.error : '';
          skillDescriptionReferenceResources = Array.isArray(msg.resources) ? msg.resources : [];
          renderSkillDescriptionReferenceMenu();
        }
      });
`.slice(1)
};

export const skillDescriptionRenderFragment: WebviewFragment = {
  id: 'skill-description.render',
  source: `
      updateSkillDescriptionVisualState();
`.slice(1)
};
