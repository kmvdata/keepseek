import type { WebviewTemplateFragment } from './composition';

/** 外壳开头与 header 区域的静态模板。 */
export const shellOpenFragment: WebviewTemplateFragment = {
  id: 'template.shell.open',
  source: `
  <main class="shell">
    <header class="header">
      <span class="header-title" id="currentSessionTitle" title="">新会话</span>
      <div class="header-actions">
        <button type="button" class="header-tab" id="settingsTab" title="设置" aria-label="设置" aria-haspopup="dialog" aria-expanded="false" data-i18n-title="settings" data-i18n-aria-label="settings">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"/>
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.05a1.7 1.7 0 0 0-1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.05A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.05a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.05A1.7 1.7 0 0 0 19.4 15Z"/>
          </svg>
        </button>
        <button type="button" class="header-tab" id="historyTab" title="Monitor" aria-label="Monitor" aria-haspopup="menu" aria-expanded="false" data-i18n-title="sessionHistory" data-i18n-aria-label="sessionHistory">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="3.5" cy="6" r="1.6" fill="currentColor" stroke="none"/>
            <line x1="8" y1="6" x2="13.5" y2="6"/>
            <rect x="16.5" y="5" width="5" height="2" rx="1"/>
            <rect x="16.5" y="5" width="3.6" height="2" rx="1" fill="currentColor" stroke="none"/>
            <circle cx="3.5" cy="12" r="1.6" fill="currentColor" fill-opacity="0.45" stroke="none"/>
            <line x1="8" y1="12" x2="13.5" y2="12"/>
            <rect x="16.5" y="11" width="5" height="2" rx="1"/>
            <rect x="16.5" y="11" width="2" height="2" rx="1" fill="currentColor" fill-opacity="0.45" stroke="none"/>
            <circle cx="3.5" cy="18" r="1.6" fill="currentColor" stroke="none"/>
            <line x1="8" y1="18" x2="13.5" y2="18"/>
            <rect x="16.5" y="17" width="5" height="2" rx="1"/>
            <rect x="16.5" y="17" width="5" height="2" rx="1" fill="currentColor" stroke="none"/>
          </svg>
        </button>
          </svg>
        <button type="button" class="header-tab" id="newChatTab" title="New session" aria-label="New session" data-i18n-title="newSession" data-i18n-aria-label="newSession">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            <line x1="12" y1="8" x2="12" y2="14"/>
            <line x1="9" y1="11" x2="15" y2="11"/>
          </svg>
        </button>
      </div>
    </header>
`
};
