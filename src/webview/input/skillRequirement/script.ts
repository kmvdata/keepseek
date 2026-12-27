import type { WebviewFragment } from '../composition';

export const skillRequirementDeclarationFragment: WebviewFragment = {
  id: 'skill-requirement.declaration',
  source: `
      var createSkillRequirementBox = document.getElementById('createSkillRequirementBox');
      var createSkillRequirementInput = document.getElementById('createSkillRequirementInput');
      var createSkillRequirementStatus = document.getElementById('createSkillRequirementStatus');
      var createSkillRequirementLocked = false;
`.slice(1)
};

export const skillRequirementBindingsFragment: WebviewFragment = {
  id: 'skill-requirement.bindings',
  source: `
      if (createSkillRequirementInput) {
        createSkillRequirementInput.addEventListener('input', function() {
          updateSkillRequirementEmptyState();
        });
        createSkillRequirementInput.addEventListener('keydown', function(event) {
          if (event.isComposing || event.keyCode === 229) { return; }
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault();
            submitCreateSkillRequest();
          }
        });
        createSkillRequirementInput.addEventListener('paste', function(event) {
          event.preventDefault();
          var text = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
          if (text) { insertSkillRequirementText(text); }
        });
      }

`.slice(1)
};

export const skillRequirementImplementationFragment: WebviewFragment = {
  id: 'skill-requirement.implementation',
  source: `
      function updateSkillRequirementEmptyState() {
        if (!createSkillRequirementInput) { return; }
        var text = (createSkillRequirementInput.textContent || '').split(String.fromCharCode(160)).join(' ');
        createSkillRequirementInput.classList.toggle('is-empty', !text.trim());
      }

      function appendSkillRequirementNode(node, parts) {
        if (!node) { return; }
        if (node.nodeType === Node.TEXT_NODE) {
          parts.push(node.nodeValue || '');
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) { return; }
        if (node.tagName === 'BR') {
          parts.push(String.fromCharCode(10));
          return;
        }
        var child = node.firstChild;
        while (child) {
          appendSkillRequirementNode(child, parts);
          child = child.nextSibling;
        }
        if (node !== createSkillRequirementInput && (node.tagName === 'DIV' || node.tagName === 'P')) {
          parts.push(String.fromCharCode(10));
        }
      }

      function getCreateSkillRequirementText() {
        if (!createSkillRequirementInput) { return ''; }
        var parts = [];
        appendSkillRequirementNode(createSkillRequirementInput, parts);
        var text = parts.join('');
        var normalized = '';
        for (var index = 0; index < text.length; index += 1) {
          normalized += text.charCodeAt(index) === 160 ? ' ' : text.charAt(index);
        }
        return normalized.trim();
      }

      function getSkillRequirementInsertionRange() {
        var selection = window.getSelection();
        if (selection && selection.rangeCount && createSkillRequirementInput) {
          var range = selection.getRangeAt(0);
          if (createSkillRequirementInput.contains(range.commonAncestorContainer)) {
            return range;
          }
        }
        var fallback = document.createRange();
        if (createSkillRequirementInput) {
          fallback.selectNodeContents(createSkillRequirementInput);
          fallback.collapse(false);
        }
        return fallback;
      }

      function insertSkillRequirementText(text) {
        if (!createSkillRequirementInput || createSkillRequirementLocked || !text) { return; }
        createSkillRequirementInput.focus();
        var range = getSkillRequirementInsertionRange();
        range.deleteContents();
        var node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        var selection = window.getSelection();
        if (selection) {
          selection.removeAllRanges();
          selection.addRange(range);
        }
        updateSkillRequirementEmptyState();
      }

      function clearCreateSkillRequirement() {
        if (createSkillRequirementInput) {
          createSkillRequirementInput.innerHTML = '';
        }
        updateSkillRequirementEmptyState();
      }

      function setCreateSkillRequirementLocked(locked) {
        createSkillRequirementLocked = Boolean(locked);
        if (createSkillRequirementBox) {
          createSkillRequirementBox.classList.toggle('is-busy', createSkillRequirementLocked);
        }
        if (createSkillRequirementInput) {
          createSkillRequirementInput.setAttribute('contenteditable', createSkillRequirementLocked ? 'false' : 'true');
        }
      }

      function renderSkillRequirement() {
        if (!createSkillRequirementInput) { return; }
        updateSkillRequirementEmptyState();
        if (createSkillRequirementStatus) {
          var statusSource = document.getElementById('statusText');
          createSkillRequirementStatus.textContent = statusSource ? (statusSource.textContent || '') : '';
        }
      }
`.slice(1)
};
