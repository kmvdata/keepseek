import type { WebviewFragment } from '../composition';

export const skillRequirementDeclarationFragment: WebviewFragment = {
  id: 'skill-requirement.declaration',
  source: `
      var createSkillRequirementBox = document.getElementById('createSkillRequirementBox');
      var createSkillRequirementInput = document.getElementById('createSkillRequirementInput');
      var createSkillRequirementCommandButton = document.getElementById('createSkillRequirementCommandButton');
      var createSkillRequirementMenu = document.getElementById('createSkillRequirementMenu');
      var createSkillRequirementCommandList = document.getElementById('createSkillRequirementCommandList');
      var createSkillRequirementStatus = document.getElementById('createSkillRequirementStatus');
      var createSkillRequirementMenuOpen = false;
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
          if (createSkillRequirementMenuOpen && event.key === 'Escape') {
            event.preventDefault();
            closeSkillRequirementMenu();
            return;
          }
          if (createSkillRequirementMenuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            moveSkillRequirementMenuFocus(event.key === 'ArrowDown' ? 1 : -1);
            return;
          }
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

      if (createSkillRequirementCommandButton) {
        createSkillRequirementCommandButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          toggleSkillRequirementMenu();
        });
      }

      if (createSkillRequirementCommandList) {
        createSkillRequirementCommandList.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var row = target ? target.closest('button[data-skill-insert]') : null;
          if (!row) { return; }
          event.preventDefault();
          insertSkillRequirementText(row.dataset.skillInsert || '');
          closeSkillRequirementMenu();
        });
      }

      document.addEventListener('mousedown', function(event) {
        if (!createSkillRequirementMenuOpen) { return; }
        var target = event.target instanceof Element ? event.target : null;
        if (!target) { return; }
        if (createSkillRequirementMenu && createSkillRequirementMenu.contains(target)) { return; }
        if (createSkillRequirementCommandButton && createSkillRequirementCommandButton.contains(target)) { return; }
        closeSkillRequirementMenu();
      });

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
        closeSkillRequirementMenu();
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
        if (createSkillRequirementCommandButton) {
          createSkillRequirementCommandButton.disabled = createSkillRequirementLocked;
        }
        if (createSkillRequirementLocked) {
          closeSkillRequirementMenu();
        }
      }

      function openSkillRequirementMenu() {
        if (!createSkillRequirementMenu || !createSkillRequirementCommandButton) { return; }
        if (createSkillRequirementLocked) { return; }
        createSkillRequirementMenuOpen = true;
        createSkillRequirementMenu.classList.remove('hidden');
        createSkillRequirementCommandButton.classList.add('is-active');
        createSkillRequirementCommandButton.setAttribute('aria-expanded', 'true');
        renderSkillRequirementMenu();
      }

      function closeSkillRequirementMenu() {
        if (!createSkillRequirementMenu || !createSkillRequirementCommandButton) { return; }
        createSkillRequirementMenuOpen = false;
        createSkillRequirementMenu.classList.add('hidden');
        createSkillRequirementCommandButton.classList.remove('is-active');
        createSkillRequirementCommandButton.setAttribute('aria-expanded', 'false');
      }

      function toggleSkillRequirementMenu() {
        if (createSkillRequirementMenuOpen) {
          closeSkillRequirementMenu();
          return;
        }
        openSkillRequirementMenu();
      }

      function moveSkillRequirementMenuFocus(delta) {
        if (!createSkillRequirementMenu) { return; }
        var rows = Array.prototype.slice.call(createSkillRequirementMenu.querySelectorAll('button[data-skill-insert]'));
        if (!rows.length) { return; }
        var active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        var index = rows.indexOf(active);
        var next = index < 0
          ? (delta > 0 ? 0 : rows.length - 1)
          : (index + delta + rows.length) % rows.length;
        if (rows[next]) { rows[next].focus(); }
      }

      function getSkillRequirementMenuSkills() {
        return getSkillItems().filter(function(skill) {
          return Boolean(skill && skill.enabled && !skill.unavailableReason);
        });
      }

      function getSkillRequirementInsertLabel(skill) {
        var mention = getSkillMentionName(skill);
        if (mention) { return mention; }
        return String((skill && skill.name) || (skill && skill.id) || 'skill');
      }

      function renderSkillRequirementMenu() {
        if (!createSkillRequirementCommandList) { return; }
        var skills = getSkillRequirementMenuSkills();
        createSkillRequirementCommandList.innerHTML = '';
        if (!skills.length) {
          var empty = document.createElement('div');
          empty.className = 'skill-requirement-menu-empty';
          empty.textContent = t('createSkillCommandMenuEmpty');
          createSkillRequirementCommandList.append(empty);
          return;
        }
        skills.forEach(function(skill) {
          var label = getSkillRequirementInsertLabel(skill);
          var row = document.createElement('button');
          row.type = 'button';
          row.className = 'skill-requirement-menu-row';
          row.setAttribute('role', 'menuitem');
          row.dataset.skillInsert = '$' + label + ' ';
          var title = document.createElement('span');
          title.className = 'skill-requirement-menu-row-title';
          title.textContent = '$' + label;
          var description = document.createElement('span');
          description.className = 'skill-requirement-menu-row-description';
          description.textContent = String(skill.description || '');
          row.append(title, description);
          createSkillRequirementCommandList.append(row);
        });
      }

      function renderSkillRequirement() {
        if (!createSkillRequirementInput) { return; }
        updateSkillRequirementEmptyState();
        if (createSkillRequirementMenuOpen) {
          renderSkillRequirementMenu();
        }
        if (createSkillRequirementStatus) {
          var statusSource = document.getElementById('statusText');
          createSkillRequirementStatus.textContent = statusSource ? (statusSource.textContent || '') : '';
        }
      }
`.slice(1)
};
