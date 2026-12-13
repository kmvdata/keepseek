import type { WebviewFragment } from '../composition';

export const composerBaseStylesFragment: WebviewFragment = {
  id: 'styles.composer.base',
  source: `
    .composer {
      background: var(--vscode-sideBar-background);
      padding: var(--keepseek-composer-padding, 0);
      min-width: 0;
    }

    .composer-input-wrap {
      position: relative;
      min-width: 0;
      padding: 0;
    }

    .composer-input-inner {
      display: flex;
      flex-direction: column;
      min-width: 0;
      /* Let the editor, toolbar and optional status/Skills rows set the height. */
      min-height: 0;
      border: 1px solid var(--vscode-chat-requestBorder, var(--vscode-input-border, transparent));
      border-radius: 6px;
      overflow: visible;
      background: var(--vscode-chat-requestBackground, var(--vscode-input-background));
    }

    .composer-input-inner:focus-within {
      border-color: var(--vscode-focusBorder);
    }

`.slice(1)
};

export const composerControlsStylesFragment: WebviewFragment = {
  id: 'styles.composer.controls',
  source: `
    .composer-input-inner .rich-input {
      flex: 0 0 auto;
      min-height: 44px;
      padding: var(--keepseek-input-padding, 4px 4px 2px);
      background: transparent;
    }

    .composer-input-inner .rich-input.is-empty::before {
      top: 4px;
      left: 4px;
      right: 4px;
    }

    .composer-toolbar {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: var(--keepseek-composer-toolbar-height, 30px);
      padding: var(--keepseek-toolbar-padding, 0 4px 4px);
    }

    .composer-model-selection-status {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
      margin: 0 4px 3px;
      padding: 4px 6px;
      border-radius: 5px;
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-textBlockQuote-background, var(--vscode-sideBar-background));
      font-size: 11px;
      line-height: 1.35;
    }

    .composer-model-selection-status > span {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* One-line, non-blocking environment hint: VS Code 1.140+ on Windows only
       hands a webview the drop when the user holds Shift. */
    .composer-drop-hint {
      display: flex;
      align-items: center;
      gap: 6px;
      margin: 0 4px 3px;
      padding: 2px 6px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.35;
    }

    .composer-drop-hint.hidden {
      display: none;
    }

    .composer-drop-hint-text {
      flex: 0 1 auto;
      min-width: 0;
    }

    .composer-drop-hint-action {
      flex: 0 0 auto;
      border: none;
      background: transparent;
      padding: 0;
      color: var(--vscode-textLink-foreground);
      font-size: 11px;
      font-family: inherit;
      cursor: pointer;
      text-decoration: underline;
    }

    .composer-drop-hint-action:hover {
      color: var(--vscode-textLink-activeForeground);
    }

    .composer-drop-hint-dismiss {
      flex: 0 0 auto;
      margin-left: auto;
      border: none;
      background: transparent;
      padding: 0 2px;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      line-height: 1;
      font-family: inherit;
      cursor: pointer;
    }

    .composer-toolbar-left {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      flex: 1;
    }

    .composer-toolbar-right {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      flex: 0 0 auto;
      margin-left: auto;
    }

    .composer-icon-btn,
    .composer-send-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      border-radius: 6px;
      cursor: pointer;
    }

    .composer-icon-btn,
    .composer-send-btn {
      width: 26px;
      min-width: 26px;
      height: 26px;
      min-height: 26px;
      padding: 0;
    }

    .composer-icon-btn {
      background: transparent;
      color: var(--vscode-foreground);
    }

    .composer-send-btn {
      background: var(--vscode-button-background, var(--vscode-foreground));
      border-color: var(--vscode-button-background, var(--vscode-foreground));
      color: var(--vscode-button-foreground, var(--vscode-editor-background));
    }

    .composer-reference-btn,
    .composer-command-btn {
      font-weight: 700;
    }

    .composer-reference-btn[aria-expanded="true"],
    .composer-reference-btn.is-active,
    .composer-command-btn[aria-expanded="true"],
    .composer-command-btn.is-active {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground));
    }

    .composer-trigger-glyph,
    .command-trigger-glyph {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
      font-size: 15px;
      line-height: 16px;
      font-family: var(--vscode-editor-font-family, monospace);
    }

    .composer-icon-btn:hover:not(:disabled) {
      color: var(--vscode-foreground);
      border-color: var(--vscode-focusBorder, var(--vscode-panel-border, var(--vscode-input-border, transparent)));
      background: var(--vscode-toolbar-hoverBackground);
    }

    .composer-icon-btn:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .composer-send-btn:hover:not(:disabled) {
      border-color: var(--vscode-button-hoverBackground, var(--vscode-button-background));
      background: var(--vscode-button-hoverBackground, var(--vscode-button-background));
      color: var(--vscode-button-foreground, var(--vscode-editor-background));
    }

    .composer-send-btn.is-abort {
      border-color: var(--vscode-errorForeground, var(--vscode-button-background));
      background: var(--vscode-errorForeground, var(--vscode-button-background));
      color: var(--vscode-button-foreground, var(--vscode-editor-background));
    }

    .composer-send-btn.is-abort:hover:not(:disabled) {
      opacity: 0.88;
    }

    .composer-icon-btn:focus-visible,
    .composer-send-btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }

    /* 审批模式图标：SVG 用 currentColor 描边，因此以 mask 着色而不是 <img src>。 */
    .composer-approval-mode-btn {
      flex: 0 0 auto;
    }

    .composer-approval-mode-btn[aria-expanded="true"],
    .composer-approval-mode-btn.is-active {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground));
    }

    .composer-approval-mode-icon {
      display: block;
      width: 16px;
      height: 16px;
      object-fit: contain;
      background-color: currentColor;
      -webkit-mask-image: var(--composer-approval-mode-icon, none);
      mask-image: var(--composer-approval-mode-icon, none);
      -webkit-mask-repeat: no-repeat;
      mask-repeat: no-repeat;
      -webkit-mask-position: center;
      mask-position: center;
      -webkit-mask-size: contain;
      mask-size: contain;
      pointer-events: none;
      user-select: none;
    }

    .composer-approval-mode-menu {
      position: absolute;
      left: 0;
      right: 0;
      bottom: calc(var(--keepseek-composer-toolbar-height, 30px) + var(--keepseek-region-gap, 4px));
      z-index: 30;
      max-height: min(320px, calc(100vh - 96px));
      overflow-y: auto;
      padding: 4px;
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
      border-radius: 8px;
      background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, var(--vscode-sideBar-background)));
      color: var(--vscode-quickInput-foreground, var(--vscode-foreground));
      box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.28));
    }

    .composer-approval-mode-option {
      display: grid;
      grid-template-columns: 16px minmax(0, 1fr);
      align-items: center;
      gap: 8px;
      width: 100%;
      min-height: 34px;
      padding: 5px 8px;
      border: none;
      border-radius: 5px;
      color: var(--vscode-foreground);
      background: transparent;
      text-align: left;
      cursor: pointer;
    }

    .composer-approval-mode-option[aria-checked="true"] {
      background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-hoverBackground));
    }

    .composer-approval-mode-option:hover:not(:disabled),
    .composer-approval-mode-option:focus-visible:not(:disabled) {
      color: var(--vscode-quickInputList-focusForeground, var(--vscode-foreground));
      background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-hoverBackground));
      outline: none;
    }

    .composer-approval-mode-option:disabled {
      opacity: 0.62;
      cursor: default;
    }

    .composer-approval-mode-option-copy {
      display: flex;
      flex-direction: column;
      min-width: 0;
      gap: 1px;
    }

    .composer-approval-mode-option-label {
      font-size: 12px;
      line-height: 1.3;
    }

    .composer-approval-mode-option[aria-checked="true"] .composer-approval-mode-option-label {
      font-weight: 600;
    }

    .composer-approval-mode-option-description {
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      line-height: 1.25;
      white-space: normal;
    }

    .composer-toolbar-separator {
      width: 1px;
      height: 14px;
      margin: 0 4px;
      background: var(--vscode-panel-border);
      opacity: 0.75;
    }

    .composer-send-btn {
      flex: 0 0 auto;
      margin-left: auto;
    }

`.slice(1)
};

export const composerStatusStylesFragment: WebviewFragment = {
  id: 'styles.composer.status',
  source: `
    .composer-status,
    #status {
      display: flex;
      align-items: center;
      flex: 1 1 auto;
      min-width: 0;
      height: 26px;
      margin-left: 6px;
      font-size: 11px;
      line-height: 26px;
    }

    .composer-status-text {
      display: block;
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground);
      opacity: 0.82;
      transition: opacity 120ms ease;
    }

    .composer-status-retry {
      flex: 0 0 auto;
      margin-left: 5px;
      padding: 1px 5px;
      font-size: 11px;
      line-height: 20px;
    }

    .composer-status.is-active .composer-status-text,
    #status.is-active .composer-status-text {
      color: var(--vscode-descriptionForeground);
      opacity: 1;
      animation: keepseek-status-breathe 2.6s ease-in-out infinite;
    }

    .composer-status.is-fading .composer-status-text,
    #status.is-fading .composer-status-text {
      opacity: 0;
      animation: none;
    }

    .composer-status-tooltip {
      position: absolute;
      left: 4px;
      right: 4px;
      bottom: calc(100% + 4px);
      z-index: 40;
      padding: 7px 8px;
      border: 1px solid var(--vscode-editorHoverWidget-border, var(--vscode-panel-border));
      border-radius: 6px;
      background: var(--vscode-editorHoverWidget-background, var(--vscode-editor-background));
      box-shadow: 0 3px 10px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.24));
      color: var(--vscode-editorHoverWidget-foreground, var(--vscode-foreground));
      font-size: 11px;
      font-weight: 400;
      line-height: 1.45;
      text-align: left;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      opacity: 0;
      visibility: hidden;
      transform: translateY(2px);
      pointer-events: none;
      transition: opacity 100ms ease, transform 100ms ease, visibility 0s linear 100ms;
    }

    .composer-status:hover .composer-status-tooltip {
      opacity: 1;
      visibility: visible;
      transform: translateY(0);
      transition-delay: 80ms;
    }

    @keyframes keepseek-status-breathe {
      0%,
      100% {
        color: var(--vscode-descriptionForeground);
        opacity: 0.72;
        text-shadow: 0 0 0 transparent;
      }

      46% {
        color: var(--vscode-foreground);
        opacity: 1;
        text-shadow: 0 0 8px var(--vscode-focusBorder, transparent);
      }
    }

`.slice(1)
};
