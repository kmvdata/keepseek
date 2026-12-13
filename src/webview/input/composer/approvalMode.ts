import type { WebviewFragment } from '../composition';

// 审批模式图标按钮与弹出菜单。图标资源由 html.ts 以 webview URI 暴露在
// window.keepseekApprovalModeIconUris；两个 SVG 内部描边使用 currentColor，
// 直接作为 <img src> 会固定成 SVG 默认色（深色主题下不可见），所以用
// CSS mask + background: currentColor 着色。

export const approvalModeDeclarationFragment: WebviewFragment = {
  id: 'composer.approval-mode.declaration',
  source: `
      var composerApprovalModeButton = document.getElementById('composerApprovalModeButton');
      var composerApprovalModeMenu = document.getElementById('composerApprovalModeMenu');
`.slice(1)
};

export const approvalModeStateFragment: WebviewFragment = {
  id: 'composer.approval-mode.state',
  source: `
      var composerApprovalModeMenuOpen = false;
`.slice(1)
};

export const approvalModeBindingsFragment: WebviewFragment = {
  id: 'composer.approval-mode.bindings',
  source: `
      if (composerApprovalModeButton) {
        composerApprovalModeButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (isApprovalModeSelectionLocked()) {
            setComposerStatus(getApprovalModeLockText());
            return;
          }
          if (composerApprovalModeMenuOpen) {
            closeComposerApprovalModeMenu();
            return;
          }
          openComposerApprovalModeMenu();
        });
      }

      if (composerApprovalModeMenu) {
        composerApprovalModeMenu.addEventListener('click', function(event) {
          var target = event.target instanceof Element ? event.target : null;
          var option = target?.closest('button[data-approval-mode]');
          if (!option || option.disabled) { return; }
          event.preventDefault();
          event.stopPropagation();
          var mode = option.dataset.approvalMode === 'approve-all' ? 'approve-all' : 'ask';
          vscode.postMessage({ type: 'setApprovalMode', mode: mode });
          closeComposerApprovalModeMenu();
        });
      }

      document.addEventListener('mousedown', function(event) {
        if (!composerApprovalModeMenuOpen) { return; }
        var target = event.target instanceof Element ? event.target : null;
        if (!target) { return; }
        if ((composerApprovalModeMenu && composerApprovalModeMenu.contains(target))
          || (composerApprovalModeButton && composerApprovalModeButton.contains(target))) {
          return;
        }
        closeComposerApprovalModeMenu();
      });

      document.addEventListener('keydown', function(event) {
        if (!composerApprovalModeMenuOpen || event.key !== 'Escape') { return; }
        event.preventDefault();
        closeComposerApprovalModeMenu();
        promptInput.focus();
      });

`.slice(1)
};

export const approvalModeRenderFragment: WebviewFragment = {
  id: 'composer.approval-mode.render',
  source: `
      function openComposerApprovalModeMenu() {
        if (!composerApprovalModeButton || !composerApprovalModeMenu) { return; }
        if (commandMenuOpen) {
          closeCommandMenu();
        }
        composerApprovalModeMenuOpen = true;
        renderComposerApprovalMode();
        focusFirstCommandMenuControl(composerApprovalModeMenu);
      }

      function closeComposerApprovalModeMenu() {
        if (!composerApprovalModeMenuOpen) { return; }
        composerApprovalModeMenuOpen = false;
        renderComposerApprovalMode();
      }

      function applyComposerApprovalModeIcon(icon, mode) {
        if (!icon) { return; }
        var iconUri = approvalModeIconUris[mode] || approvalModeIconUris.ask || '';
        if (!iconUri) {
          icon.classList.add('hidden');
          return;
        }
        icon.classList.remove('hidden');
        icon.style.setProperty('--composer-approval-mode-icon', 'url("' + iconUri + '")');
      }

      function createComposerApprovalModeOptionIcon(mode) {
        var icon = document.createElement('img');
        icon.className = 'composer-approval-mode-icon';
        icon.alt = '';
        icon.draggable = false;
        icon.setAttribute('aria-hidden', 'true');
        applyComposerApprovalModeIcon(icon, mode);
        return icon;
      }

      function getComposerApprovalModeLabelKey(mode) {
        return mode === 'approve-all' ? 'approvalApproveAll' : 'approvalAsk';
      }

      function getComposerApprovalModeDescriptionKey(mode) {
        return mode === 'approve-all'
          ? 'approvalApproveAllDescription'
          : 'approvalAskDescription';
      }

      function renderComposerApprovalMode() {
        if (!composerApprovalModeButton) { return; }
        var currentMode = state.approvalMode === 'approve-all' ? 'approve-all' : 'ask';
        var readiness = getCommandSettingReadiness('approvalMode');
        var readinessText = readiness === 'error' ? t('approvalModeLoadFailed')
          : readiness === 'loading' ? t('approvalModeRestoring') : '';
        var locked = isApprovalModeSelectionLocked();
        var lockText = readinessText || (locked ? t('modelSettingsReadonlyWhileBusy') : '');
        if (locked) {
          composerApprovalModeMenuOpen = false;
        }
        var currentLabel = t(getComposerApprovalModeLabelKey(currentMode));
        var buttonHelp = lockText || t(getComposerApprovalModeDescriptionKey(currentMode));

        applyComposerApprovalModeIcon(
          composerApprovalModeButton.querySelector('.composer-approval-mode-icon'),
          currentMode
        );
        composerApprovalModeButton.disabled = locked;
        composerApprovalModeButton.classList.toggle('is-active', composerApprovalModeMenuOpen);
        composerApprovalModeButton.title = buttonHelp;
        composerApprovalModeButton.setAttribute('aria-label', t('approvalMode') + ': ' + currentLabel);
        composerApprovalModeButton.setAttribute('aria-description', buttonHelp);
        composerApprovalModeButton.setAttribute('aria-disabled', locked ? 'true' : 'false');
        composerApprovalModeButton.setAttribute('aria-busy', readiness === 'loading' ? 'true' : 'false');
        composerApprovalModeButton.setAttribute('aria-expanded', composerApprovalModeMenuOpen ? 'true' : 'false');

        if (!composerApprovalModeMenu) { return; }
        composerApprovalModeMenu.classList.toggle('hidden', !composerApprovalModeMenuOpen);
        // Rebuilding the items on every render would drop keyboard focus while a
        // run keeps streaming state; only rebuild when the menu content changes.
        var renderKey = [
          currentMode,
          locked ? 'locked' : 'ready',
          buttonHelp,
          t('approvalAsk'),
          t('approvalApproveAll')
        ].join('|');
        if (composerApprovalModeMenu.dataset.renderKey === renderKey) { return; }
        composerApprovalModeMenu.dataset.renderKey = renderKey;
        composerApprovalModeMenu.innerHTML = '';
        [
          { mode: 'ask', labelKey: 'approvalAsk', descriptionKey: 'approvalAskDescription' },
          { mode: 'approve-all', labelKey: 'approvalApproveAll', descriptionKey: 'approvalApproveAllDescription' }
        ].forEach(function(item) {
          var isSelected = item.mode === currentMode;
          var option = document.createElement('button');
          option.type = 'button';
          option.className = 'composer-approval-mode-option';
          option.dataset.approvalMode = item.mode;
          option.disabled = locked;
          option.setAttribute('role', 'menuitemradio');
          option.setAttribute('aria-checked', isSelected ? 'true' : 'false');
          var label = document.createElement('span');
          label.className = 'composer-approval-mode-option-label';
          label.textContent = t(item.labelKey);
          var description = document.createElement('span');
          description.className = 'composer-approval-mode-option-description';
          description.textContent = t(item.descriptionKey);
          var copy = document.createElement('span');
          copy.className = 'composer-approval-mode-option-copy';
          copy.append(label, description);
          option.title = lockText || description.textContent;
          option.setAttribute('aria-label', t(item.labelKey));
          option.setAttribute('aria-description', option.title);
          option.append(createComposerApprovalModeOptionIcon(item.mode), copy);
          composerApprovalModeMenu.append(option);
        });
      }

`.slice(1)
};