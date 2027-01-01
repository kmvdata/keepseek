import type { WebviewFragment } from '../../input/composition';

export const conversationsTitleContextMenuFragment: WebviewFragment = {
  id: 'conversations.title-context-menu',
  source: `
    function copySessionTextToClipboard(text) {
      var value = String(text || '');
      if (!value) {
        setTransientStatus(t('copyFailed'));
        return;
      }
      try {
        window.keepseekRichTextShortcuts.writeClipboardText(value).then(function() {
          setTransientStatus(t('copied'));
        }, function() {
          setTransientStatus(t('copyFailed'));
        });
      } catch (error) {
        setTransientStatus(t('copyFailed'));
      }
    }

    function getSessionTitleForCopy(sessionId, fallbackText) {
      if (sessionId && Array.isArray(state.sessionSummaries)) {
        for (var i = 0; i < state.sessionSummaries.length; i++) {
          var summary = state.sessionSummaries[i];
          if (summary && summary.id === sessionId && String(summary.title || '').trim()) {
            return String(summary.title);
          }
        }
      }
      var fallback = String(fallbackText || '').trim();
      return fallback || t('newSession');
    }

    function openSessionTitleContextMenu(event, title) {
      if (!window.keepseekRichTextShortcuts || typeof window.keepseekRichTextShortcuts.openContextMenu !== 'function') {
        return;
      }
      var value = String(title || '');
      window.keepseekRichTextShortcuts.openContextMenu(event, {
        label: t('copySessionTitle'),
        compact: true,
        items: [{
          label: t('copySessionTitle'),
          disabled: !value,
          onSelect: function() { copySessionTextToClipboard(value); }
        }]
      });
    }

    function openDisabledClipboardContextMenu(event) {
      if (!window.keepseekRichTextShortcuts || typeof window.keepseekRichTextShortcuts.openContextMenu !== 'function') {
        return;
      }
      var selection = window.getSelection();
      var selectedText = selection ? String(selection.toString() || '') : '';
      window.keepseekRichTextShortcuts.openContextMenu(event, {
        label: t('editorCopy'),
        compact: true,
        items: [
          { label: t('editorCut'), disabled: true },
          { label: t('editorCopy'), disabled: !selectedText, onSelect: function() { copySessionTextToClipboard(selectedText); } },
          { label: t('editorYank'), disabled: true }
        ]
      });
    }

    function isEditableContextMenuTarget(target) {
      if (!(target instanceof Element)) { return false; }
      var field = target.closest('input, textarea, select');
      if (field) {
        if (!(field instanceof HTMLInputElement)) { return true; }
        var type = String(field.type || 'text').toLowerCase();
        return !type || ['text', 'search', 'url', 'tel', 'email', 'password', 'number'].indexOf(type) >= 0;
      }
      var editable = target.closest('[contenteditable]');
      if (!editable) { return false; }
      var value = String(editable.getAttribute('contenteditable') || '').toLowerCase();
      return value === '' || value === 'true' || value === 'plaintext-only';
    }

    document.addEventListener('contextmenu', function(event) {
      if (event.defaultPrevented) { return; }
      var target = event.target instanceof Element ? event.target : null;
      if (!target) { return; }
      if (isEditableContextMenuTarget(target)) { return; }
      var sessionItem = target.closest('.session-menu-item');
      if (sessionItem && sessionMenu && sessionMenu.contains(sessionItem)) {
        var titleNode = sessionItem.querySelector('.session-menu-item-title');
        var fallbackTitle = titleNode instanceof HTMLInputElement
          ? titleNode.value
          : (titleNode ? titleNode.textContent : '');
        openSessionTitleContextMenu(event, getSessionTitleForCopy(sessionItem.dataset.sessionId || '', fallbackTitle));
        return;
      }
      if (currentSessionTitle && (target === currentSessionTitle || currentSessionTitle.contains(target))) {
        openSessionTitleContextMenu(event, getSessionTitleForCopy(state.activeSessionId, currentSessionTitle.textContent));
        return;
      }
      openDisabledClipboardContextMenu(event);
    });
`.slice(1)
};
