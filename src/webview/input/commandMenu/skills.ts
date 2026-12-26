import type { WebviewFragment } from '../composition';

export const commandSkillsDeclarationFragment: WebviewFragment = {
  id: 'command-menu.skills.declaration',
  source: `
      var commandSkillsMainButton = document.getElementById('commandSkillsMainButton');
      var commandSkillsButton = document.getElementById('commandSkillsButton');
      var commandSkillList = document.getElementById('commandSkillList');
      var commandSkillFilterControl = document.getElementById('commandSkillFilterControl');
      var commandSkillFilterButton = document.getElementById('commandSkillFilterButton');
      var commandSkillFilterInput = document.getElementById('commandSkillFilterInput');
      var commandCreateSkillButton = document.getElementById('commandCreateSkillButton');
      var commandBackgroundRunSection = document.getElementById('commandBackgroundRunSection');
      var commandBackgroundRunButton = document.getElementById('commandBackgroundRunButton');
      var commandBackgroundRunValue = document.getElementById('commandBackgroundRunValue');
      var commandEffortSlider = document.getElementById('commandEffortSlider');
      var commandEffortValue = document.getElementById('commandEffortValue');
`.slice(1)
};

export const commandSkillsStateFragment: WebviewFragment = {
  id: 'command-menu.skills.state',
  source: `
      var commandSkillListOpen = false;
      var commandSkillFilterOpen = false;
      var commandSkillFilterQuery = '';
`.slice(1)
};

export const commandSkillsBindingsFragment: WebviewFragment = {
  id: 'command-menu.skills.bindings',
  source: `
      if (commandReferenceFileButton) {
        commandReferenceFileButton.addEventListener('mousedown', function(event) {
          event.preventDefault();
          savePromptSelection();
        });

        commandReferenceFileButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (!canChangeContext()) { return; }
          closeCommandMenu();
          insertPlainText('@');
        });
      }

      [commandSkillsMainButton, commandSkillsButton].forEach(function(toggleButton) {
        if (!toggleButton) { return; }
        toggleButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (!canChangeContext()) { return; }
          commandSkillListOpen = !commandSkillListOpen;
          if (commandSkillListOpen) {
            commandModelListOpen = false;
            vscode.postMessage({ type: 'requestSkills' });
          }
          renderCommandMenu();
        });
      });

      if (commandSkillFilterButton) {
        commandSkillFilterButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (!canChangeContext() || !commandSkillListOpen) { return; }
          setCommandSkillFilterOpen(!commandSkillFilterOpen, true);
        });
      }

      if (commandSkillFilterInput) {
        commandSkillFilterInput.addEventListener('input', function() {
          commandSkillFilterQuery = commandSkillFilterInput.value;
          renderCommandSkills();
        });
        commandSkillFilterInput.addEventListener('keydown', function(event) {
          if (event.key !== 'Escape') { return; }
          event.preventDefault();
          event.stopPropagation();
          setCommandSkillFilterOpen(false, true);
        });
      }

      if (commandSkillList) {
        commandSkillList.addEventListener('change', function(event) {
          var target = event.target instanceof HTMLInputElement ? event.target : null;
          if (!target || target.type !== 'checkbox' || target.dataset.skillAction !== 'toggle-use') { return; }
          event.stopPropagation();
          handleSkillAction('toggle-use', target.dataset.skillId || '', target.checked);
        });
      }

      if (commandCreateSkillButton) {
        commandCreateSkillButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          closeCommandMenu();
          showCreateSkillDialog();
        });
      }





      if (commandBackgroundRunButton) {
        commandBackgroundRunButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (commandBackgroundRunButton.disabled) { return; }
          closeCommandMenu();
          if (typeof window.keepseekOpenBackgroundRunDialog === 'function') {
            window.keepseekOpenBackgroundRunDialog();
          }
        });
      }

`.slice(1)
};

export const commandSkillsImplementationFragment: WebviewFragment = {
  id: 'command-menu.skills.implementation',
  source: `
      function setCommandSkillFilterOpen(open, shouldFocus) {
        commandSkillFilterOpen = Boolean(open && commandSkillListOpen);
        if (!commandSkillFilterOpen) {
          commandSkillFilterQuery = '';
        }
        renderCommandSkillFilter();
        renderCommandSkills();
        if (!shouldFocus) { return; }
        if (commandSkillFilterOpen && commandSkillFilterInput) {
          commandSkillFilterInput.focus();
          commandSkillFilterInput.select();
        } else if (commandSkillFilterButton) {
          commandSkillFilterButton.focus();
        }
      }

      function renderCommandSkillFilter() {
        if (!commandSkillListOpen) {
          commandSkillFilterOpen = false;
          commandSkillFilterQuery = '';
        }
        if (commandSkillFilterControl) {
          commandSkillFilterControl.classList.toggle('hidden', !commandSkillListOpen);
          commandSkillFilterControl.classList.toggle('is-open', commandSkillFilterOpen);
        }
        if (commandSkillFilterButton) {
          var filterButtonLabel = t(commandSkillFilterOpen ? 'skillsFilterClose' : 'skillsFilter');
          commandSkillFilterButton.disabled = !canChangeContext() || !commandSkillListOpen;
          commandSkillFilterButton.setAttribute('aria-expanded', commandSkillFilterOpen ? 'true' : 'false');
          commandSkillFilterButton.setAttribute('aria-label', filterButtonLabel);
          commandSkillFilterButton.title = !canChangeContext() ? t('commandMenuReadonlyWhileBusy') : filterButtonLabel;
        }
        if (commandSkillFilterInput) {
          if (commandSkillFilterInput.value !== commandSkillFilterQuery) {
            commandSkillFilterInput.value = commandSkillFilterQuery;
          }
          commandSkillFilterInput.disabled = !canChangeContext() || !commandSkillListOpen || !commandSkillFilterOpen;
          commandSkillFilterInput.tabIndex = commandSkillFilterOpen ? 0 : -1;
          commandSkillFilterInput.setAttribute('aria-hidden', commandSkillFilterOpen ? 'false' : 'true');
        }
      }

      function renderCommandSkills() {
        var skills = getCommandSkillItems();
        var toggleLabel = t(commandSkillListOpen ? 'skillsCollapse' : 'skillsExpand');
        [commandSkillsMainButton, commandSkillsButton].forEach(function(toggleButton) {
          if (!toggleButton) { return; }
          toggleButton.disabled = !canChangeContext();
          toggleButton.setAttribute('aria-expanded', commandSkillListOpen ? 'true' : 'false');
          toggleButton.setAttribute('aria-label', toggleButton === commandSkillsMainButton
            ? t('skillsCommandToggle', { action: toggleLabel })
            : toggleLabel);
          toggleButton.title = !canChangeContext() ? t('commandMenuReadonlyWhileBusy') : toggleLabel;
        });
        if (!commandSkillList) { return; }

        commandSkillList.classList.toggle('hidden', !commandSkillListOpen);
        commandSkillList.innerHTML = '';
        if (!commandSkillListOpen) { return; }
        (getSkillsState().diagnostics || []).forEach(function(message) {
          var diagnostic = document.createElement('div');
          diagnostic.className = 'reference-menu-empty';
          diagnostic.textContent = message;
          commandSkillList.append(diagnostic);
        });
        if (!skills.length) {
          var empty = document.createElement('div');
          empty.className = 'reference-menu-empty';
          empty.textContent = commandSkillFilterQuery.trim() ? t('noMatchingSkills') : t('skillsNone');
          commandSkillList.append(empty);
          return;
        }

        for (var i = 0; i < skills.length; i++) {
          commandSkillList.append(createCommandSkillItem(skills[i]));
        }
      }

      function renderCreateSkillCommand() {
        if (!commandCreateSkillButton) { return; }
        var disabledReason = getCreateSkillDisabledReason();
        commandCreateSkillButton.classList.toggle('hidden', !commandSkillListOpen || state.approvalMode === 'readonly');
        commandCreateSkillButton.disabled = !canChangeContext() || Boolean(disabledReason);
        commandCreateSkillButton.title = !canChangeContext()
          ? t('commandMenuReadonlyWhileBusy')
          : (disabledReason || t('createSkill'));
      }

      function renderCommandReferenceFile() {
        if (!commandReferenceFileButton) { return; }
        var busy = !canChangeContext();
        commandReferenceFileButton.disabled = busy;
        commandReferenceFileButton.title = busy ? t('commandMenuReadonlyWhileBusy') : t('referenceFileTitle');
      }

      function createCommandSkillItem(skill) {
        var active = (skill.plugin || isGenPromptSkill(skill)) ? isTaskSkillInPrompt(skill) : isSkillActive(skill.id);
        var canUse = Boolean(skill.enabled && !skill.unavailableReason);
        var item = document.createElement('div');
        item.className = 'command-skill-item' + (active ? ' is-active' : '') + (!canUse ? ' is-disabled' : '');

        var main = document.createElement('label');
        main.className = 'command-skill-main';

        var copy = document.createElement('span');
        copy.className = 'command-row-main';

        var name = document.createElement('span');
        name.className = 'command-skill-name';
        var referenceName = skill.plugin ? getSkillMentionName(skill) : (skill.name || skill.id);
        name.textContent = skill.interface && skill.interface.display_name ? skill.interface.display_name + ' (' + referenceName + ')' : referenceName;
        name.title = name.textContent;

        var description = document.createElement('span');
        description.className = 'command-skill-description';
        description.textContent = skill.description || skill.sourceLabel || skill.source || '';
        description.title = description.textContent;

        var meta = document.createElement('span');
        meta.className = 'command-skill-meta';
        meta.textContent = formatSkillMeta(skill);
        meta.title = meta.textContent;

        copy.append(name, description, meta);
        if (skill.plugin) {
          var capability = document.createElement('span');
          capability.className = 'command-plugin-capability';
          capability.textContent = formatPluginSkillCapability(skill.plugin).join(' · ');
          capability.title = capability.textContent;
          copy.append(capability);
        }

        var checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.className = 'command-skill-checkbox';
        checkbox.dataset.skillAction = 'toggle-use';
        checkbox.dataset.skillId = skill.id;
        checkbox.checked = active;
        checkbox.disabled = !canChangeContext() || (!canUse && !(active && isGenPromptSkill(skill)));
        checkbox.setAttribute('aria-label', t(active ? 'skillsDeselect' : 'skillsSelect', {
          name: referenceName
        }));
        checkbox.title = canUse
          ? t(active ? 'skillsDeselect' : 'skillsSelect', { name: referenceName })
          : getSkillUnavailableText(skill);

        main.append(copy, checkbox);

        item.append(main);
        return item;
      }

      function formatSkillMeta(skill) {
        var parts = [
          getSkillSourceGroupLabel(skill),
          skill.plugin
            ? t(skill.enabled ? 'pluginSkillEnabled' : 'pluginSkillDisabled')
            : t(skill.enabled ? 'skillsEnabled' : 'skillsDisabled'),
          (skill.plugin || isGenPromptSkill(skill)) ? t('pluginSkillTaskOnly') : t(skill.allowImplicit ? 'skillsAllowAuto' : 'skillsManualOnly'),
          skill.policySource || '',
          skill.workspaceDefault ? t('skillsWorkspaceDefault') : ''
        ];
        if (skill.hasScripts) {
          parts.push(t('skillsScriptsPresent'));
        }
        if (skill.loadError) {
          parts.push(t('skillLoadError', { message: skill.loadError }));
        } else if (skill.unavailableReason) {
          parts.push(skill.unavailableReason);
        }
        return parts.filter(Boolean).join(' · ');
      }

      function getSkillUnavailableText(skill) {
        if (skill.unavailableReason || skill.loadError) {
          return skill.unavailableReason || skill.loadError;
        }
        if (!skill.enabled) {
          return t('skillsDisabled');
        }
        return t('skillsUnavailable');
      }

      function handleSkillAction(action, skillId, selected) {
        if (!canChangeContext()) { return; }
        var skill = getSkillById(skillId);
        if (!skill) { return; }
        if (action === 'toggle-use') {
          if ((!skill.enabled || skill.unavailableReason) && (selected || !isGenPromptSkill(skill))) {
            return;
          }
          if (skill.plugin || isGenPromptSkill(skill)) {
            if (selected && !isTaskSkillInPrompt(skill)) {
              insertSkillChip(skill);
              setComposerStatus(t(isGenPromptSkill(skill) ? 'genPromptSelected' : 'pluginSkillInserted', { name: getSkillMentionName(skill) }));
            } else if (!selected) {
              removePromptSkillChip(skillId, isGenPromptSkill(skill) ? undefined : getSkillPath(skill));
              setComposerStatus(t('skillRemoved', { name: getSkillMentionName(skill) }));
            }
            return;
          }
          if (selected) {
            vscode.postMessage({ type: 'useSkill', skillId: skillId });
            setComposerStatus(t('skillInserted', { name: skill.name || skillId }));
          } else {
            vscode.postMessage({ type: 'removeActiveSkill', skillId: skillId });
            setComposerStatus(t('skillRemoved', { name: skill.name || skillId }));
          }
          return;
        }
      }

`.slice(1)
};

