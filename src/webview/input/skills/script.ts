import type { WebviewFragment } from '../composition';

export const skillsDeclarationFragment: WebviewFragment = {
  id: 'skills.declaration',
  source: `
`.slice(1)
};

export const skillsImplementationFragment: WebviewFragment = {
  id: 'skills.implementation',
  source: `
      function createSkillLink(skill) {
        var anchor = document.createElement('a');
        anchor.className = 'rich-skill-link';
        anchor.setAttribute('href', getSkillPath(skill));
        anchor.setAttribute('contenteditable', 'false');
        anchor.draggable = false;
        anchor.title = skill.description || skill.name || skill.id;
        renderSkillReferenceContent(anchor, getSkillMentionName(skill));
        anchor.dataset.skillId = skill.id;
        anchor.dataset.skillPath = getSkillPath(skill);
        if (skill.plugin) {
          anchor.dataset.skillReferenceText = getSkillMarkdownText(skill);
          anchor.dataset.skillSelectionStamp = skill.plugin.selectionStamp || '';
        }
        return anchor;
      }

      function insertSkillChip(skill, range) {
        var fragment = document.createDocumentFragment();
        appendReferenceBoundarySpace(fragment);
        fragment.append(createSkillLink(skill));
        appendReferenceBoundarySpace(fragment);
        insertFragmentAtRange(range || getPromptInsertionRange(), fragment);
      }

      function removePromptSkillChip(skillId, skillPath) {
        var links = promptInput.querySelectorAll('a.rich-skill-link');
        links.forEach(function(link) {
          if ((link.dataset.skillId || '') !== skillId) { return; }
          if (skillPath && link.dataset.skillPath !== skillPath) { return; }
          var previous = link.previousSibling;
          var next = link.nextSibling;
          link.remove();
          if (previous && previous.nodeType === Node.TEXT_NODE && !previous.nodeValue.trim()) {
            previous.remove();
          }
          if (next && next.nodeType === Node.TEXT_NODE && !next.nodeValue.trim()) {
            next.remove();
          }
        });
        updatePromptVisualState();
      }

      function refreshPromptSkillLinkLabels() {
        var links = promptInput.querySelectorAll('a.rich-skill-link');
        links.forEach(function(link) {
          var skill = getSkillById(link.dataset.skillId || '');
          if (link.dataset.skillReferenceText) {
            var current = isPluginSkillLinkCurrent(link, skill);
            link.setAttribute('aria-invalid', current ? 'false' : 'true');
            link.title = current ? (skill.description || getSkillMentionName(skill)) : t('pluginSkillStale');
            return;
          }
          if (!skill) {
            if (link.dataset.skillId === 'builtin:gen-prompt') {
              link.setAttribute('aria-invalid', 'true');
              link.title = t('genPromptUnavailable');
              return;
            }
            link.remove();
            return;
          }
          if (isGenPromptSkill(skill)) link.setAttribute('aria-invalid', skill.enabled && !skill.unavailableReason ? 'false' : 'true');
          link.setAttribute('href', getSkillPath(skill));
          link.dataset.skillPath = getSkillPath(skill);
          renderSkillReferenceContent(link, getSkillMentionName(skill));
          link.title = skill.description || skill.name || skill.id;
        });
      }

      function getSkillsState() {
        var skills = state.skills && typeof state.skills === 'object' ? state.skills : {};
        return {
          items: Array.isArray(skills.items) ? skills.items : [],
          workspaceDefaultSkillIds: Array.isArray(skills.workspaceDefaultSkillIds) ? skills.workspaceDefaultSkillIds : [],
          scopeUri: skills.scopeUri,
          diagnostics: Array.isArray(skills.diagnostics) ? skills.diagnostics : [],
          configSummary: skills.configSummary,
          workspaceTrusted: skills.workspaceTrusted !== false
        };
      }

      function getCreateSkillDisabledReason() {
        if (state.approvalMode === 'readonly') return t('readonlyModeBlocked');
        if (!getSkillsState().workspaceTrusted) {
          return t('createSkillWorkspaceUntrusted');
        }
        if (!Array.isArray(state.workspaceFolders) || !state.workspaceFolders.length) {
          return t('createSkillWorkspaceRequired');
        }
        if (!getSkillsState().scopeUri) { return t('sharedScopeRequired'); }
        return '';
      }

      function getSkillItems() {
        return getSkillsState().items;
      }

      function getFilteredSkillMenuItems() {
        return filterSkillItemsByName(getSkillItems().filter(isSkillUserSelectable), activeMentionQuery);
      }

      function isSkillUserSelectable(skill) {
        return Boolean(skill && skill.enabled && !skill.unavailableReason);
      }

      function filterSkillItemsByName(skills, query) {
        var normalizedQuery = normalizeReferenceQuery(query);
        if (!normalizedQuery) {
          return skills.slice();
        }
        return skills.filter(function(skill) {
          return skillNameMatchesQuery(skill, normalizedQuery);
        });
      }

      function skillNameMatchesQuery(skill, query) {
        var fields = [
          getSkillMentionName(skill),
          skill.name || ''
        ];
        if (skill.plugin) {
          fields.push(skill.plugin.name, skill.plugin.version, skill.plugin.marketplace);
        }
        for (var i = 0; i < fields.length; i++) {
          if (normalizeReferenceQuery(fields[i]).indexOf(query) >= 0) {
            return true;
          }
        }
        return false;
      }

      function getSkillById(skillId) {
        var skills = getSkillItems();
        for (var i = 0; i < skills.length; i++) {
          if (skills[i].id === skillId) {
            return skills[i];
          }
        }
        return null;
      }

      function isTaskSkillInPrompt(skill) {
        return Array.from(promptInput.querySelectorAll('a.rich-skill-link')).some(function(link) {
          if (link.dataset.skillId !== skill.id) { return false; }
          return skill.plugin ? isPluginSkillLinkCurrent(link, skill) : true;
        });
      }

      function hasStalePluginSkillInPrompt() {
        return Array.from(promptInput.querySelectorAll('a.rich-skill-link')).some(function(link) {
          return Boolean(link.dataset.skillReferenceText)
            && !isPluginSkillLinkCurrent(link, getSkillById(link.dataset.skillId || ''));
        });
      }

      function pickShortDescription(meta, locale) {
        var normalized = String(locale || '').trim().toLowerCase();
        if (!meta || typeof meta !== 'object') { return ''; }
        var zh = typeof meta.zh === 'string' ? meta.zh : '';
        var en = typeof meta.en === 'string' ? meta.en : '';
        var fallback = typeof meta['default'] === 'string' ? meta['default'] : '';
        if (normalized === 'zh' || normalized.indexOf('zh-') === 0 || normalized.indexOf('zh_') === 0) {
          return zh || fallback;
        }
        return en || fallback;
      }

      // The Skill list promotes interface.display_name as the title (single value,
      // never localized) and this localized short_description as the grey hint.
      function getSkillListTitle(skill) {
        var name = String(skill && skill.interface && skill.interface.display_name || '').trim();
        return name || getSkillMentionName(skill);
      }

      function getSkillListHint(skill) {
        var localized = pickShortDescription(skill && skill.shortDescription, getLanguage());
        if (localized) { return localized; }
        var single = String(skill && skill.interface && skill.interface.short_description || '').trim();
        if (single) { return single; }
        return String(skill && skill.description || '').trim();
      }

      function getSkillMentionName(skill) {
        var qualifiedName = getPluginSkillMentionName(skill);
        if (qualifiedName) { return qualifiedName; }
        var name = String(skill && skill.name || '').trim();
        if (isSafeSkillMentionName(name)) {
          return name;
        }
        var fallback = getSkillDirectoryName(skill);
        if (isSafeSkillMentionName(fallback)) {
          return fallback;
        }
        return 'skill';
      }

      function getSkillPromptText(skill) {
        return '$' + getSkillMentionName(skill);
      }

      function getSkillMarkdownText(skill) {
        if (isGenPromptSkill(skill)) return '[$gen-prompt](builtin:gen-prompt)';
        var target = skill.plugin ? getPluginSkillReferenceTarget(skill, true) : getSkillPath(skill);
        return '[' + getSkillPromptText(skill) + '](' + target + ')';
      }

      function getSkillPath(skill) {
        var skillPath = String(skill && skill.skillPath || '').trim();
        if (skillPath) {
          return skillPath;
        }
        var skillUri = String(skill && skill.skillUri || '').trim();
        if (!skillUri) {
          return '';
        }
        try {
          if (skillUri.indexOf('file:') === 0) {
            var url = new URL(skillUri);
            var pathname = decodeURIComponent(url.pathname || '');
            if (url.hostname) {
              return '//' + url.hostname + pathname;
            }
            if (/^\\/[A-Za-z]:\\//.test(pathname)) {
              return pathname.slice(1);
            }
            return pathname || skillUri;
          }
        } catch (error) {
          return skillUri;
        }
        return skillUri;
      }

      function getSkillOriginGroup(skill) {
        if (!skill) { return 'workspace'; }
        if (skill.source === 'builtin') { return 'builtin'; }
        if (skill.source === 'workspace' || skill.source === 'agentsWorkspace') { return 'workspace'; }
        if (skill.source === 'user' || skill.source === 'agentsUser' || skill.source === 'admin') { return 'system'; }
        return 'workspace';
      }

      function getSkillSourceGroupLabel(skill) {
        var group = getSkillOriginGroup(skill);
        if (group === 'builtin') { return t('skillOriginBuiltin'); }
        if (group === 'system') { return t('skillOriginSystem'); }
        if (skill && skill.plugin) {
          return formatPluginSkillOrigin(skill.plugin);
        }
        return t('skillOriginWorkspace');
      }

      function formatPluginSkillOrigin(plugin) {
        var sourceLabel = plugin.source === 'local'
          ? 'pluginSkillSourceLocal'
          : (plugin.source === 'remote' ? 'pluginSkillSourceRemote' : 'pluginSkillSourceManual');
        return t('pluginSkillOrigin', {
          plugin: plugin.name, version: plugin.version, source: t(sourceLabel), marketplace: plugin.marketplace
        });
      }

      function formatPluginSkillCapability(plugin) {
        var labels = {
          readable: 'pluginSkillReadable',
          executable: 'pluginSkillExecutable',
          partial: 'pluginSkillPartial',
          missing: 'pluginSkillMissing',
          unverified: 'pluginSkillUnverified'
        };
        var requirementLabels = {
          available: 'pluginSkillRequirementAvailable',
          missing: 'pluginSkillRequirementMissing',
          unverified: 'pluginSkillRequirementUnverified'
        };
        var details = Array.isArray(plugin.capabilityDetails) ? plugin.capabilityDetails : [];
        return [t(labels[plugin.capabilityStatus] || labels.unverified)].concat(details.map(function(requirement) {
          var name = getLanguage() === 'en' ? requirement.en : requirement.zh;
          return name + ' (' + t(requirementLabels[requirement.status] || requirementLabels.unverified) + ')';
        }));
      }

      function getSkillDirectoryName(skill) {
        var rootUri = String(skill && skill.rootUri || '');
        var rootPath = rootUri;
        try {
          if (rootUri.indexOf('file:') === 0) {
            rootPath = decodeURIComponent(new URL(rootUri).pathname || rootUri);
          }
        } catch (error) {
          rootPath = rootUri;
        }
        return getReferencePathBasename(rootPath);
      }

      function isSafeSkillMentionName(value) {
        return /^[A-Za-z0-9_-]+$/u.test(String(value || ''));
      }

`.slice(1)
};

