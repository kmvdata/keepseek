import { getInputStyles } from './input/styles';
import { conversationsStylesFragment } from './conversations/styles';
import { getRichTextContextMenuStyles } from './richTextContextMenuStyles';

export function getStyles(): string {
  return `
    .draft-run-batch {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      min-width: 0;
      padding: 9px;
      overflow-wrap: anywhere;
    }
    .draft-run-batch-group {
      width: 100%;
      min-width: 0;
      margin-top: 10px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
      overflow: hidden;
    }
    .draft-run-batch-title {
      flex-basis: 100%;
      font-size: 12px;
      font-weight: 600;
    }
    .draft-run-batch-status {
      flex: 1 1 180px;
      min-width: 0;
      font-size: 12px;
      line-height: 1.5;
    }
    .draft-run-batch-members > .draft-run-card {
      margin-top: 0;
      border-width: 1px 0 0;
      border-radius: 0;
    }
    .draft-run-batch-members > .draft-run-running {
      box-shadow: inset 2px 0 var(--vscode-focusBorder);
    }
    .draft-run-batch-members > .draft-run-failed {
      box-shadow: inset 2px 0 var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }
    .draft-run-batch button {
      max-width: 100%;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .draft-run-batch-hint {
      flex-basis: 100%;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }
    :root {
      color-scheme: light dark;

      /* Each top-level region owns its gutter; nested content must not add it again. */
      --keepseek-edge-padding: 6px;
      --keepseek-edge-padding-double: calc(2 * var(--keepseek-edge-padding));
      --keepseek-overlay-inset-double: 12px;
      --keepseek-vertical-inset: 2px;
      --keepseek-region-gap: 4px;
      --keepseek-header-height: 30px;
      --keepseek-composer-toolbar-height: 30px;

      /* ---- input 区域边距变量（修改这些值即可调整间距） ---- */
      --keepseek-composer-padding: 0 var(--keepseek-edge-padding) var(--keepseek-vertical-inset);
      --keepseek-input-padding: 4px 4px 2px;
      --keepseek-toolbar-padding: 0 4px 4px;
    }

    * {
      box-sizing: border-box;
    }

    html {
      margin: 0;
      padding: 0;
      min-width: 0;
    }

    body {
      margin: 0;
      /* VS Code injects body padding: 0 20px; margin alone does not reset it. */
      padding: 0;
      min-width: 0;
      color: var(--vscode-foreground);
      background: var(--vscode-sideBar-background);
      font-family: var(--vscode-chat-font-family, var(--vscode-font-family));
      font-size: var(--vscode-chat-font-size, 13px);
      line-height: 1.5;
    }

    @media (max-width: 360px) {
      :root { --keepseek-edge-padding: 4px; }
    }

    button,
    input,
    select,
    textarea {
      font: inherit;
    }

    button {
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 4px;
      padding: 4px 10px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      cursor: pointer;
      min-height: 26px;
      font-size: 12px;
    }

    button:hover {
      background: var(--vscode-button-hoverBackground);
    }

    button.secondary {
      color: var(--vscode-button-secondaryForeground);
      background: var(--vscode-button-secondaryBackground);
    }

    button.secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }

    button.icon {
      min-width: 20px;
      padding: 2px 4px;
      border: none;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      font-size: 14px;
      line-height: 1;
    }

    button.icon:hover {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-hoverBackground);
    }

    button:disabled {
      cursor: default;
      opacity: 0.45;
    }

    select {
      width: 100%;
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent));
      border-radius: 4px;
      color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground));
      background: var(--vscode-dropdown-background, var(--vscode-input-background));
      outline-color: var(--vscode-focusBorder);
      min-height: 26px;
      padding: 2px 24px 2px 8px;
      font-size: 12px;
      cursor: pointer;
      appearance: none;
      -webkit-appearance: none;
      background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6'%3E%3Cpath d='M0 0l5 6 5-6z' fill='%23888'/%3E%3C/svg%3E");
      background-repeat: no-repeat;
      background-position: right 8px center;
    }

    select:focus {
      border-color: var(--vscode-focusBorder);
    }

    input,
    textarea {
      width: 100%;
      border: 1px solid var(--vscode-input-border, transparent);
      border-radius: 4px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      outline-color: var(--vscode-focusBorder);
    }

    input {
      min-height: 26px;
      padding: 2px 8px;
      font-size: 12px;
    }

    textarea {
      min-height: 56px;
      max-height: 220px;
      padding: 10px 12px 6px;
      line-height: 1.45;
      font-size: 13px;
      border: none;
      background: transparent;
      outline: none;
      resize: none;
    }

    textarea:focus {
      outline: none;
    }

    textarea.drag-over {
      outline: 2px dashed var(--vscode-focusBorder);
      outline-offset: -2px;
      background: var(--vscode-list-dropBackground, var(--vscode-editor-selectionBackground));
    }

    ${getInputStyles()}
    ${getRichTextContextMenuStyles()}

    .settings-model-default-slot {
      display: inline-grid;
      flex: none;
      align-items: center;
      justify-items: end;
      font-size: 12px;
      line-height: 20px;
      white-space: nowrap;
    }

    .settings-model-default-slot::before {
      content: attr(data-label);
      visibility: hidden;
      grid-area: 1 / 1;
    }

    .settings-model-default-action,
    .settings-model-default-badge {
      grid-area: 1 / 1;
      font: inherit;
    }

    .settings-model-default-action {
      padding: 0;
      min-width: 0;
      min-height: 20px;
      border: none;
      background: transparent;
      color: var(--vscode-textLink-foreground, #3794ff);
      cursor: pointer;
      opacity: 0;
      pointer-events: none;
      transition: opacity 160ms ease;
    }

    .settings-model-row:hover .settings-model-default-action,
    .settings-model-row:focus-within .settings-model-default-action {
      opacity: 1;
      pointer-events: auto;
    }

    .settings-model-default-action:hover {
      color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground, #3794ff));
      background: transparent;
    }

    .settings-model-default-action:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #3794ff);
      outline-offset: 3px;
    }

    .settings-model-default-action:disabled {
      cursor: default;
    }

    .settings-model-default-badge {
      color: var(--vscode-testing-iconPassed, #388a34);
    }

    @media (prefers-reduced-motion: reduce) {
      .settings-model-default-action { transition: none; }
    }

    @media (hover: none) {
      .settings-model-default-action { opacity: 1; pointer-events: auto; }
    }

    .shell {
      position: relative;
      display: flex;
      flex-direction: column;
      width: 100%;
      height: 100vh;
      min-width: 0;
      min-height: 0;
    }

    /* ---- header ---- */

    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--keepseek-vertical-inset) var(--keepseek-edge-padding);
      border-bottom: 1px solid var(--vscode-sideBarSectionHeader-border, var(--vscode-panel-border));
      min-height: var(--keepseek-header-height);
    }

    .header-title {
      flex: 1;
      min-width: 0;
      font-weight: 600;
      font-size: 13px;
      user-select: none;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      margin-right: 8px;
    }

    .header-actions {
      display: flex;
      gap: 6px;
      align-items: center;
    }

    .header-tab {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: none;
      background: transparent;
      color: var(--vscode-descriptionForeground);
      cursor: pointer;
      padding: 4px;
      border-radius: 4px;
      min-width: 24px;
      min-height: 24px;
    }

    .header-tab:hover {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-hoverBackground);
    }

    .header-tab:disabled,
    .header-tab:disabled:hover {
      cursor: default;
      opacity: 0.45;
      color: var(--vscode-descriptionForeground);
      background: transparent;
    }

    .header-tab.active {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-activeBackground);
    }

    .settings-menu {
      position: absolute;
      top: calc(var(--keepseek-header-height) + var(--keepseek-vertical-inset));
      right: var(--keepseek-edge-padding);
      z-index: 45;
      width: min(300px, calc(100% - var(--keepseek-edge-padding-double)));
      padding: 4px;
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
      border-radius: 8px;
      background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, var(--vscode-sideBar-background)));
      color: var(--vscode-quickInput-foreground, var(--vscode-foreground));
      box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.28));
    }

    .background-region button {
      padding: 3px 7px;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 4px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      font: inherit;
      font-size: 10px;
    }

    .background-region button.secondary {
      background: var(--vscode-button-secondaryBackground);
      color: var(--vscode-button-secondaryForeground);
    }

    .settings-menu-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 6px 7px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.2;
    }

    .settings-menu-title {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 600;
    }

    .settings-menu-row {
      min-height: 42px;
    }

    .settings-timeout-select {
      width: auto;
      min-width: 90px;
      max-width: 120px;
      flex: 0 0 auto;
      font-size: 12px;
    }

    .settings-about-menu-row {
      margin-top: 4px;
      border-top: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      border-radius: 0 0 6px 6px;
    }

    .settings-language-item,
    .settings-debug-item {
      position: relative;
    }

    .settings-submenu {
      position: absolute;
      top: 4px;
      right: var(--keepseek-edge-padding);
      z-index: 50;
      display: none;
      width: 132px;
      padding: 4px;
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
      border-radius: 6px;
      background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, var(--vscode-sideBar-background)));
      box-shadow: 0 8px 20px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.28));
    }

    .settings-language-item:hover .settings-submenu,
    .settings-language-item:focus-within .settings-submenu,
    .settings-language-item.is-open .settings-submenu,
    .settings-debug-item:hover .settings-submenu,
    .settings-debug-item:focus-within .settings-submenu,
    .settings-debug-item.is-open .settings-submenu {
      display: grid;
      gap: 2px;
    }

    .settings-submenu-item {
      display: grid;
      grid-template-columns: 14px minmax(0, 1fr);
      align-items: center;
      gap: 6px;
      width: 100%;
      min-height: 28px;
      padding: 4px 8px;
      border: none;
      border-radius: 5px;
      color: var(--vscode-foreground);
      background: transparent;
      text-align: left;
    }

    .settings-submenu-item:hover,
    .settings-submenu-item:focus-visible {
      color: var(--vscode-quickInputList-focusForeground, var(--vscode-foreground));
      background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-hoverBackground));
      outline: none;
    }

    .settings-submenu-check {
      color: var(--vscode-textLink-foreground);
      font-size: 12px;
      line-height: 1;
      text-align: center;
    }

    .settings-submenu-item[aria-checked="true"] .settings-submenu-check::before {
      content: "\\2713";
    }

    .settings-submenu-icon::before {
      content: "\\21B1";
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
      line-height: 1;
    }

${conversationsStylesFragment.source}

    /* ---- context bar ---- */

    .context-bar {
      padding: 4px var(--keepseek-edge-padding) 2px;
      min-height: 0;
    }

    .context-bar-inner {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }

    .context-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 200px;
      padding: 2px 6px 2px 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 12px;
      background: var(--vscode-badge-background, var(--vscode-editor-background));
      color: var(--vscode-badge-foreground, var(--vscode-descriptionForeground));
      font-size: 11px;
      line-height: 1.6;
    }

    .context-chip-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .context-chip-remove {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      border: none;
      border-radius: 50%;
      background: transparent;
      color: inherit;
      cursor: pointer;
      font-size: 12px;
      line-height: 1;
      padding: 0;
      opacity: 0.6;
      flex-shrink: 0;
    }

    .context-chip-remove:hover {
      opacity: 1;
      background: var(--vscode-list-hoverBackground);
    }

    .background-region {
      display: grid;
      gap: 6px;
      margin: 6px var(--keepseek-edge-padding) 0;
      padding: 7px 9px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
    }

    .background-main,
    .background-controls {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
    }

    .background-main {
      justify-content: space-between;
    }

    .background-controls {
      justify-content: flex-end;
    }

    .background-label {
      font-size: 11px;
      font-weight: 600;
    }

    .background-status {
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }

    .background-dismiss {
      padding-inline: 6px;
    }

    .background-run-dialog select {
      width: 100%;
    }

    .plan-region {
      margin: 0 0 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: color-mix(in srgb, var(--vscode-sideBar-background) 88%, var(--vscode-editor-background));
      overflow: hidden;
    }

    .plan-toggle {
      display: flex;
      align-items: center;
      gap: 7px;
      width: 100%;
      min-height: 30px;
      padding: 5px 8px;
      border: none;
      border-radius: 0;
      color: var(--vscode-foreground);
      background: transparent;
      text-align: left;
    }

    .plan-toggle:hover,
    .plan-toggle:focus-visible {
      background: var(--vscode-list-hoverBackground);
      outline: none;
    }

    .plan-toggle:focus-visible {
      box-shadow: inset 0 0 0 1px var(--vscode-focusBorder);
    }

    .plan-toggle-main {
      display: flex;
      align-items: center;
      min-width: 0;
      gap: 6px;
      flex: 1;
    }

    .plan-status-dot {
      flex: 0 0 7px;
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--vscode-progressBar-background, var(--vscode-textLink-foreground));
    }

    .plan-status-completed .plan-status-dot {
      background: var(--vscode-testing-iconPassed, #2ea043);
    }

    .plan-status-blocked .plan-status-dot,
    .plan-status-failed .plan-status-dot {
      background: var(--vscode-testing-iconFailed, var(--vscode-errorForeground));
    }

    .plan-status-stopped .plan-status-dot {
      background: var(--vscode-descriptionForeground);
    }

    .plan-toggle-label {
      flex: 0 0 auto;
      font-size: 11px;
      font-weight: 600;
    }

    .plan-summary {
      min-width: 0;
      overflow: hidden;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .plan-count {
      flex: 0 0 auto;
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
    }

    .plan-chevron {
      flex: 0 0 auto;
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
      transform: rotate(-90deg);
      transition: transform 100ms ease;
    }

    .plan-region.is-expanded .plan-chevron {
      transform: rotate(0deg);
    }

    .plan-body {
      display: grid;
      gap: 7px;
      padding: 3px 9px 9px;
      border-top: 1px solid var(--vscode-panel-border);
    }

    .plan-goal {
      padding-top: 6px;
      color: var(--vscode-foreground);
      font-size: 11px;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }

    .plan-steps {
      display: grid;
      gap: 4px;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .plan-step {
      display: grid;
      grid-template-columns: 15px minmax(0, 1fr);
      gap: 5px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.35;
    }

    .plan-step-in_progress,
    .plan-step-completed {
      color: var(--vscode-foreground);
    }

    .plan-step-blocked,
    .plan-step-failed {
      color: var(--vscode-errorForeground);
    }

    .plan-step-marker {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 50%;
      font-size: 9px;
      line-height: 1;
    }

    .plan-step-in_progress .plan-step-marker {
      border-color: var(--vscode-progressBar-background, var(--vscode-focusBorder));
      color: var(--vscode-progressBar-background, var(--vscode-focusBorder));
    }

    .plan-step-completed .plan-step-marker {
      border-color: var(--vscode-testing-iconPassed, #2ea043);
      color: var(--vscode-testing-iconPassed, #2ea043);
    }

    .plan-step-copy {
      display: grid;
      min-width: 0;
      gap: 1px;
    }

    .plan-step-title,
    .plan-step-detail {
      overflow-wrap: anywhere;
    }

    .plan-step-detail {
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
    }

    .plan-note {
      display: grid;
      gap: 2px;
      padding: 6px;
      border-radius: 4px;
      background: var(--vscode-textBlockQuote-background, var(--vscode-editor-background));
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      line-height: 1.4;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .plan-note-label {
      color: var(--vscode-foreground);
      font-weight: 600;
    }

    .plan-continue-repair {
      justify-self: start;
      padding: 4px 9px;
      border: 1px solid var(--vscode-button-border, transparent);
      border-radius: 4px;
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }

    .plan-continue-repair:hover:not(:disabled) {
      background: var(--vscode-button-hoverBackground);
    }

    .plan-continue-repair:disabled {
      cursor: default;
      opacity: 0.6;
    }

    .draft-bar {
      margin: 8px 0 0;
      padding: 10px;
      max-height: none;
      overflow-y: visible;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 8px;
      background: var(--vscode-sideBar-background, var(--vscode-editor-background));
      color: var(--vscode-foreground);
    }

    .draft-bar-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      margin-bottom: 8px;
    }

    .draft-bar-label {
      font-size: 11px;
      font-weight: 600;
      color: var(--vscode-descriptionForeground);
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    .draft-bulk-actions {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 6px;
      flex-shrink: 0;
      margin-left: auto;
    }

    .draft-bulk-actions button {
      font-size: 11px;
      padding: 2px 8px;
      min-height: 22px;
      border-radius: 4px;
    }

    .draft-bar-list {
      display: grid;
      gap: 8px;
    }

    .change-set-card {
      display: grid;
      gap: 7px;
      width: 100%;
      min-width: 0;
      padding: 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
    }

    .draft-run-card {
      display: grid;
      gap: 8px;
      width: 100%;
      min-width: 0;
      margin-top: 10px;
      padding: 9px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
    }

    .draft-run-card.is-newly-created {
      outline: 2px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }

    .draft-run-running {
      border-color: var(--vscode-focusBorder);
    }

    .draft-run-failed {
      border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }

    .draft-run-rejected,
    .draft-run-done,
    .draft-run-cancelled {
      background: color-mix(in srgb, var(--vscode-editor-background) 96%, var(--vscode-descriptionForeground));
    }

    .draft-run-header {
      display: grid;
      /* Card-local rows also work inside a narrower batch, regardless of viewport width. */
      grid-template-columns: minmax(0, 1fr);
      gap: 7px;
    }

    .draft-run-heading {
      display: grid;
      gap: 2px;
      min-width: 0;
    }

    .draft-run-title {
      font-size: 12px;
      font-weight: 600;
    }

    .draft-run-not-dispatched-badge {
      justify-self: start;
      padding: 2px 6px;
      border-radius: 4px;
      color: var(--vscode-badge-foreground);
      background: var(--vscode-badge-background);
      font-size: 11px;
      font-weight: 600;
      line-height: 1.4;
    }

    .draft-run-meta,
    .draft-run-output-notice {
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }

    .approval-review-summary {
      margin-top: 6px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .approval-review-deny {
      color: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground));
    }

    .approval-review-unavailable {
      color: var(--vscode-errorForeground);
    }

    .draft-run-actions {
      display: flex;
      min-width: 0;
      max-width: 100%;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 4px;
    }

    .draft-run-actions button {
      max-width: 100%;
      min-height: 21px;
      padding: 2px 7px;
      font-size: 10px;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .draft-run-fields {
      display: grid;
      gap: 5px;
    }

    .draft-run-field {
      display: grid;
      grid-template-columns: 86px minmax(0, 1fr);
      gap: 7px;
      font-size: 11px;
      line-height: 1.4;
    }

    .draft-run-field-label {
      color: var(--vscode-descriptionForeground);
    }

    .draft-run-field-value {
      min-width: 0;
      margin: 0;
      color: var(--vscode-editor-foreground);
      background: transparent;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }

    /* The command row owns a trailing icon action, so it needs a third column. */
    .draft-run-field.has-copy {
      grid-template-columns: 86px minmax(0, 1fr) auto;
      align-items: start;
    }

    .draft-run-field-copy {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 22px;
      height: 22px;
      min-width: 22px;
      min-height: 22px;
      padding: 0;
      border: none;
      border-radius: 4px;
      color: var(--vscode-descriptionForeground);
      background: transparent;
    }

    .draft-run-field-copy:hover:not(:disabled),
    .draft-run-field-copy:focus-visible {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-hoverBackground);
      outline: none;
    }

    .draft-run-field-copy.is-copied {
      color: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    }

    .draft-run-risk {
      padding: 6px 7px;
      border-radius: 4px;
      color: var(--vscode-descriptionForeground);
      background: var(--vscode-textBlockQuote-background);
      font-size: 10px;
      line-height: 1.45;
      overflow-wrap: anywhere;
    }

    .draft-run-risk-mutating_or_sensitive,
    .draft-run-risk-unknown {
      color: var(--vscode-inputValidation-warningForeground, var(--vscode-editorWarning-foreground));
      background: var(--vscode-inputValidation-warningBackground, var(--vscode-textBlockQuote-background));
    }

    .draft-run-output {
      margin: 0;
      padding: 7px;
      overflow-x: auto;
      overflow-y: visible;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      color: var(--vscode-terminal-foreground, var(--vscode-editor-foreground));
      background: var(--vscode-terminal-background, var(--vscode-editor-background));
      font-family: var(--vscode-editor-font-family);
      font-size: 10px;
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .change-set-partially_failed {
      border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
      background: color-mix(in srgb, var(--vscode-editor-background) 92%, var(--vscode-inputValidation-errorBackground, transparent));
    }

    .message.assistant .change-set-card {
      margin-top: 10px;
    }

    .change-set-applied,
    .change-set-discarded,
    .change-set-reverted,
    .change-set-card.is-historical {
      background: color-mix(in srgb, var(--vscode-editor-background) 96%, var(--vscode-descriptionForeground));
    }

    .change-set-card.is-terminal {
      gap: 5px;
      padding: 6px 7px;
    }

    .change-set-header {
      display: grid;
      gap: 7px;
    }

    .change-set-heading {
      display: grid;
      min-width: 0;
      gap: 2px;
    }

    .change-set-title {
      overflow: hidden;
      font-size: 12px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .change-set-meta,
    .draft-chip-details {
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      line-height: 1.35;
    }

    .change-set-actions {
      display: flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 4px;
    }

    .change-set-actions button {
      max-width: 100%;
      min-height: 21px;
      padding: 2px 7px;
      font-size: 10px;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .change-set-files {
      display: grid;
      gap: 5px;
    }

    .draft-chip {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      align-items: start;
      gap: 8px;
      width: 100%;
      padding: 7px 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      font-size: 12px;
      background: color-mix(in srgb, var(--vscode-editor-background) 92%, var(--vscode-list-hoverBackground));
    }

    .draft-chip-content {
      display: grid;
      min-width: 0;
      gap: 3px;
    }

    .draft-chip-main {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      min-width: 0;
    }

    .draft-chip-action-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 18px;
      width: 18px;
      height: 18px;
      color: var(--vscode-gitDecoration-addedResourceForeground, #1a7f37);
    }

    .draft-chip-action-icon svg {
      display: block;
      width: 13px;
      height: 13px;
    }

    .draft-chip-label {
      min-width: 0;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .draft-chip-details,
    .draft-chip-error {
      margin-left: 24px;
      overflow-wrap: anywhere;
    }

    .draft-chip-error {
      color: var(--vscode-errorForeground);
      font-size: 10px;
      line-height: 1.35;
    }

    .approval-exact-payload {
      min-width: 0;
      max-width: 100%;
      max-height: 240px;
      overflow: auto;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-size: 11px;
    }

    .approval-exact-scope {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .approval-exact-scope ul {
      margin: 4px 0;
      padding-inline-start: 18px;
    }

    .approval-operation-label {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .approval-state-note {
      min-width: 0;
      max-width: 100%;
      color: var(--vscode-errorForeground);
      font-size: 10px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    .approval-state-note[data-tone='progress'] {
      color: var(--vscode-descriptionForeground);
    }

    /* Approve all: a blocked draft explains itself; the hard variant only states
       the unmet precondition, so it must not read like an actionable warning. */
    .approve-all-blocked-note {
      min-width: 0;
      max-width: 100%;
      color: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground));
      font-size: 10px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    .approve-all-blocked-note.is-hard {
      color: var(--vscode-errorForeground);
    }

    .draft-chip-actions {
      display: flex;
      min-width: 0;
      max-width: 100%;
      justify-content: flex-end;
      flex-wrap: wrap;
      gap: 4px;
    }

    .draft-chip-actions button {
      max-width: 100%;
      font-size: 11px;
      padding: 2px 8px;
      min-height: 20px;
      border-radius: 3px;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .draft-chip-actions button.draft-chip-open-file {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 20px;
      height: 20px;
      margin-right: auto;
      padding: 0;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 3px;
      color: var(--vscode-charts-blue, #0969da);
      background: transparent;
    }

    .draft-chip-actions button.draft-chip-open-file:hover {
      background: var(--vscode-list-hoverBackground);
    }

    .draft-chip-open-file svg {
      display: block;
      width: 13px;
      height: 13px;
    }

    .change-set-actions button:focus-visible,
    .draft-chip-actions button:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 2px;
    }

    @media (min-width: 380px) {
      .change-set-header {
        grid-template-columns: minmax(0, 1fr) auto;
        align-items: start;
      }
    }

    /* ---- transcript ---- */

    .transcript {
      flex: 1;
      min-width: 0;
      min-height: 0;
      overflow-y: auto;
      padding: var(--keepseek-vertical-inset) var(--keepseek-edge-padding) var(--keepseek-region-gap);
      background: transparent;
    }

    .transcript-empty {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      height: 100%;
      color: var(--vscode-descriptionForeground);
      font-size: 13px;
      text-align: center;
      padding: 24px;
      gap: 8px;
    }

    .transcript-empty-icon {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      font-size: 32px;
      opacity: 0.78;
      margin-bottom: 4px;
    }

    .transcript-empty-icon img {
      display: block;
      width: 100%;
      height: 100%;
      object-fit: contain;
    }

    .message {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      margin-bottom: 8px;
    }

    .message.user {
      align-items: flex-end;
    }

    .message.user.is-auto-continuation {
      align-items: flex-start;
    }

    .message:last-child,
    .message:has(+ #unlinkedChangeSetRegion.hidden:last-child) {
      margin-bottom: 0;
    }

    .message-body {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      min-width: 0;
      max-width: min(88%, 680px);
    }

    .message.assistant .message-body {
      width: 100%;
      max-width: 100%;
    }

    .message.user .message-body {
      align-items: flex-end;
    }

    .message.user.is-auto-continuation .message-body {
      align-items: flex-start;
      max-width: min(92%, 760px);
    }

    .message.assistant .message-role,
    .message.assistant .message-content {
      padding-left: 0;
      padding-right: 0;
    }

    .message.is-editing .message-body {
      width: min(88%, 680px);
    }

    @media (max-width: 600px) {
      .message.user .message-body {
        max-width: 100%;
      }

      .message.is-editing .message-body {
        width: 100%;
        max-width: 100%;
      }

      .message.is-editing .message-edit-form {
        width: 100%;
      }
    }

    .message-role {
      width: 100%;
      font-size: 10px;
      font-weight: 600;
      margin-bottom: 4px;
      color: var(--vscode-descriptionForeground);
      text-transform: uppercase;
      letter-spacing: 0;
      padding: 0 2px;
    }

    .message.user .message-role {
      color: var(--vscode-chat-requestColor, var(--vscode-textLink-foreground));
      text-align: right;
    }

    .message.user.is-auto-continuation .message-role {
      color: var(--vscode-descriptionForeground);
      text-align: left;
    }

    .message.user.is-auto-continuation .message-content {
      color: var(--vscode-descriptionForeground);
      background: transparent;
      border: 0;
      border-left: 2px solid var(--vscode-chat-requestBorder, var(--vscode-panel-border));
      border-radius: 0;
      padding-top: 2px;
      padding-right: 2px;
      padding-bottom: 2px;
      padding-left: 10px;
    }

    /* A send echo is a user row that is not persisted yet: it borrows the exact
       role/content styling and only adds an inline state marker, so the handoff
       to the real message cannot look like a second message. */
    .message-role .message-submission-state {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      vertical-align: middle;
      margin-left: 5px;
    }

    .message-submission-state.is-pending {
      width: 9px;
      height: 9px;
      border: 1.5px solid currentColor;
      border-top-color: transparent;
      border-radius: 50%;
      animation: message-submission-spin 0.9s linear infinite;
    }

    .message-submission-state.is-failed {
      width: 13px;
      height: 13px;
      border-radius: 50%;
      background: var(--vscode-errorForeground);
      color: var(--vscode-editor-background);
      font-size: 9px;
      font-weight: 700;
      line-height: 1;
    }

    @keyframes message-submission-spin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    @media (prefers-reduced-motion: reduce) {
      /* The marker still means "sending", so it keeps a readable static ring. */
      .message-submission-state.is-pending {
        animation: none;
        border-top-color: currentColor;
        opacity: 0.7;
      }
    }

    .message-content {
      width: 100%;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      line-height: 1.55;
      padding: 0 2px;
    }

    /* A user message shows the images it was sent with using the composer's
       chip vocabulary, so the two surfaces cannot drift apart. Only alignment
       and the button reset differ: here the chip opens the image. */
    .message-attachments {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      justify-content: flex-end;
      max-width: 100%;
      margin-bottom: 6px;
    }
    .message-attachment-chip {
      font: inherit;
      font-size: 11px;
      text-align: left;
      cursor: pointer;
    }
    .message-attachment-chip:hover {
      border-color: var(--vscode-focusBorder, var(--vscode-input-border, rgba(128, 128, 128, 0.35)));
    }
    .message-attachment-placeholder {
      background: var(--vscode-editorWidget-background, transparent);
      border: 1px dashed var(--vscode-input-border, rgba(128, 128, 128, 0.35));
      box-sizing: border-box;
    }
    .message-content.is-placeholder {
      color: var(--vscode-descriptionForeground);
      font-style: italic;
    }

    .message-content.assistant-markdown {
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .assistant-markdown > :first-child {
      margin-top: 0;
    }

    .assistant-markdown > :last-child {
      margin-bottom: 0;
    }

    .assistant-markdown p {
      margin: 0 0 8px;
    }

    .assistant-markdown h1,
    .assistant-markdown h2,
    .assistant-markdown h3,
    .assistant-markdown h4,
    .assistant-markdown h5,
    .assistant-markdown h6 {
      margin: 10px 0 6px;
      line-height: 1.3;
      font-weight: 650;
    }

    .assistant-markdown h1 {
      font-size: 17px;
    }

    .assistant-markdown h2 {
      font-size: 15px;
    }

    .assistant-markdown h3,
    .assistant-markdown h4,
    .assistant-markdown h5,
    .assistant-markdown h6 {
      font-size: 13px;
    }

    .assistant-markdown .message-markdown-list {
      margin: 0 0 8px;
      padding-left: 20px;
    }

    .assistant-markdown li {
      margin: 2px 0;
      padding-left: 1px;
    }

    .assistant-markdown li > p {
      margin: 0;
    }

    .assistant-markdown li > p + p {
      margin-top: 8px;
    }

    .assistant-markdown li > .message-markdown-list {
      margin: 2px 0 0;
    }

    .assistant-markdown li > :last-child {
      margin-bottom: 0;
    }

    .assistant-markdown .message-table-wrap {
      width: 100%;
      max-width: 100%;
      margin: 8px 0;
      overflow-x: auto;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
    }

    .assistant-markdown .message-markdown-table {
      width: 100%;
      border-collapse: collapse;
      border-spacing: 0;
      font-size: 12px;
      line-height: 1.45;
    }

    .assistant-markdown .message-markdown-table th,
    .assistant-markdown .message-markdown-table td {
      min-width: 72px;
      padding: 6px 8px;
      border-right: 1px solid var(--vscode-panel-border);
      border-bottom: 1px solid var(--vscode-panel-border);
      color: var(--vscode-foreground);
      text-align: left;
      vertical-align: top;
      white-space: normal;
      overflow-wrap: anywhere;
    }

    .assistant-markdown .message-markdown-table th {
      font-weight: 600;
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
    }

    .assistant-markdown .message-markdown-table th:last-child,
    .assistant-markdown .message-markdown-table td:last-child {
      border-right: none;
    }

    .assistant-markdown .message-markdown-table tbody tr:last-child td {
      border-bottom: none;
    }

    .assistant-markdown blockquote {
      margin: 8px 0;
      padding: 2px 0 2px 10px;
      border-left: 3px solid var(--vscode-textBlockQuote-border, var(--vscode-panel-border));
      color: var(--vscode-textBlockQuote-foreground, var(--vscode-descriptionForeground));
    }

    .assistant-markdown hr {
      width: 100%;
      height: 1px;
      margin: 10px 0;
      border: none;
      background: var(--vscode-panel-border);
    }

    .assistant-markdown .message-file-link {
      margin: 0 3px 2px;
      transform: translateY(-1px);
      vertical-align: middle;
    }

    .message-skill-usage {
      display: inline-flex;
      align-items: center;
      max-width: 100%;
      margin: 0 0 6px;
      padding: 2px 6px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      background: var(--vscode-editor-background);
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.35;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .assistant-markdown .message-codex-file-link {
      border-color: var(--vscode-inputOption-activeBorder, var(--vscode-focusBorder, var(--vscode-panel-border)));
      background: var(--vscode-inputOption-activeBackground, var(--vscode-chat-slashCommandBackground, var(--vscode-badge-background, var(--vscode-editor-background))));
      color: var(--vscode-textLink-foreground);
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.92em;
      font-weight: 600;
    }

    .assistant-markdown .message-codex-file-link:hover,
    .assistant-markdown .message-codex-file-link:focus-visible {
      border-color: var(--vscode-focusBorder, var(--vscode-inputOption-activeBorder, var(--vscode-panel-border)));
      background: var(--vscode-toolbar-hoverBackground, var(--vscode-list-hoverBackground));
      color: var(--vscode-textLink-activeForeground);
      outline: 1px solid var(--vscode-focusBorder, transparent);
      outline-offset: 1px;
    }

    .message-external-link {
      color: var(--vscode-textLink-foreground);
      text-decoration: none;
    }

    .message-external-link:hover,
    .message-external-link:focus-visible {
      color: var(--vscode-textLink-activeForeground);
      text-decoration: underline;
      outline: none;
    }

    .message-inline-code {
      padding: 1px 4px;
      border-radius: 4px;
      color: var(--vscode-textPreformat-foreground, var(--vscode-editor-foreground));
      background: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.94em;
      white-space: break-spaces;
    }

    .message-code-block {
      width: 100%;
      max-width: 100%;
      margin: 8px 0;
      overflow: hidden;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: transparent;
    }

    .message-code-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 28px;
      padding: 3px 4px 3px 8px;
      border-bottom: 1px solid var(--vscode-panel-border);
      background: var(--vscode-editorWidget-background, var(--vscode-sideBar-background));
    }

    .message-code-language {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      font-weight: 600;
      line-height: 1.2;
    }

    .message-code-copy {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 22px;
      height: 22px;
      min-width: 22px;
      min-height: 22px;
      padding: 0;
      border: none;
      border-radius: 4px;
      color: var(--vscode-descriptionForeground);
      background: transparent;
    }

    .message-code-copy:hover:not(:disabled),
    .message-code-copy:focus-visible {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-hoverBackground);
      outline: none;
    }

    .message-code-copy.is-copied {
      color: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    }

    /* The frozen prompt block reuses the code-block chrome so copying keeps a
       single implementation; its copy button stays in the block's top-right toolbar. */
    .message-prompt-block {
      display: flex;
      flex-direction: column;
      gap: 6px;
      /* As a flex item of .message-body the automatic minimum size is the widest
         unbreakable line, which would widen the transcript instead of letting the
         inner pre scroll. Clamp to the available width and keep the size explicit. */
      width: 100%;
      min-width: 0;
      max-width: 100%;
      margin: 10px 0;
    }
    .message-prompt-block .message-code-block {
      margin: 0;
    }

    /* The frozen body is markdown prose, not code: wrap it so a long list item or an
       unbreakable token cannot widen the block past the transcript. Ordinary code blocks
       keep 'white-space: pre' and their own local horizontal scrolling. */
    .message-prompt-block .message-code-block pre,
    .message-prompt-block .message-code-block code {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .message-prompt-title {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
    }

    .message-prompt-copy:focus-visible {
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }

    .message-code-block pre {
      margin: 0;
      overflow-x: auto;
      overflow-y: visible;
      padding: 10px 12px;
      color: var(--vscode-editor-foreground);
      background: transparent;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: var(--vscode-editor-font-size, 12px);
      line-height: 1.5;
      white-space: pre;
    }

    .message-code-block code {
      color: inherit;
      background: transparent;
      font-family: inherit;
      font-size: inherit;
      line-height: inherit;
      white-space: pre;
    }

    .message.user .message-content .message-file-link {
      margin: 0 3px;
      padding: 1px 6px;
      transform: none;
      vertical-align: middle;
      max-width: 100%;
      min-height: 22px;
      line-height: 18px;
      white-space: nowrap;
    }

    .message.user .message-content .message-file-link-primary {
      display: block;
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .message.user .message-content {
      width: auto;
      max-width: 100%;
      padding: 7px 9px;
      border: 1px solid var(--vscode-chat-requestBorder, var(--vscode-inputOption-activeBorder, var(--vscode-panel-border)));
      border-radius: 8px 8px 2px 8px;
      color: var(--vscode-chat-requestForeground, var(--vscode-foreground));
      background: var(--vscode-chat-requestBackground, var(--vscode-inputOption-activeBackground, var(--vscode-editor-background)));
      text-align: left;
    }

    .message-actions {
      display: flex;
      justify-content: flex-end;
      gap: 4px;
      width: 100%;
      min-height: 22px;
      margin-top: 4px;
    }

    .run-details {
      margin-top: 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
      font-size: 10px;
    }

    .run-details > summary {
      padding: 5px 7px;
      cursor: pointer;
      color: var(--vscode-descriptionForeground);
      font-weight: 600;
    }

    .run-details-body {
      display: grid;
      gap: 7px;
      padding: 0 7px 7px;
      border-top: 1px solid var(--vscode-panel-border);
    }

    .run-details-grid {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 3px 7px;
      padding-top: 6px;
    }

    .run-details-label {
      color: var(--vscode-descriptionForeground);
    }

    .run-details-section {
      display: grid;
      gap: 4px;
    }

    .run-details-section-title {
      font-weight: 600;
    }

    .run-details-tool {
      display: grid;
      gap: 2px;
      padding: 5px;
      border-radius: 4px;
      background: var(--vscode-textBlockQuote-background, var(--vscode-sideBar-background));
      overflow-wrap: anywhere;
    }

    .run-details-error {
      color: var(--vscode-errorForeground);
    }

    .run-details-paused {
      color: var(--vscode-notificationsInfoIcon-foreground, var(--vscode-descriptionForeground));
    }

    .run-details-denied {
      color: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground));
    }

    .run-details-actions {
      display: flex;
      gap: 6px;
    }

    /* Derived activity steps: flat list rows, not cards, so a long run still
       fits on one screen. Every color comes from an existing VS Code variable. */
    .activity-list {
      display: grid;
      gap: 2px;
      font-size: 12px;
      line-height: 1.45;
      overflow-wrap: anywhere;
      white-space: normal;
    }

    .activity-say {
      padding: 2px 0 4px;
    }

    /* Streaming narration is raw text, so its newlines must survive. */
    .activity-say .is-stream-text {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .activity-say:first-child {
      padding-top: 0;
    }

    .activity-say p {
      margin: 0 0 6px;
    }

    .activity-say > :last-child {
      margin-bottom: 0;
    }

    .activity-tool {
      display: flex;
      align-items: baseline;
      gap: 6px;
      padding: 1px 0;
      color: var(--vscode-descriptionForeground);
      min-width: 0;
    }

    .activity-tool-text {
      flex: 1 1 auto;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .activity-tool-target {
      color: var(--vscode-descriptionForeground);
    }

    .activity-tool-duration {
      flex: 0 0 auto;
      color: var(--vscode-descriptionForeground);
      opacity: 0.75;
      font-variant-numeric: tabular-nums;
    }

    /* A square glyph, drawn with CSS only: no emoji and no extra asset. */
    .activity-icon {
      flex: 0 0 auto;
      width: 7px;
      height: 7px;
      margin-top: 0.45em;
      border: 1px solid currentColor;
      border-radius: 1px;
      opacity: 0.7;
    }

    .activity-tool.status-succeeded .activity-icon {
      background: currentColor;
    }

    .activity-tool.status-failed {
      color: var(--vscode-errorForeground);
    }

    .activity-tool.status-failed .activity-icon {
      border-color: var(--vscode-errorForeground);
    }

    .activity-tool.status-denied {
      color: var(--vscode-descriptionForeground);
    }

    .activity-tool.status-denied .activity-icon {
      border-style: dashed;
    }

    /* Running keeps the static dashed outline; the breathing lives on the row
       itself (see .is-current), so the glyph shape never moves. */
    .activity-tool.is-running .activity-icon {
      border-style: dashed;
      background: transparent;
    }

    /* The newest step of an open run breathes instead of spinning. A pure
       opacity pulse costs no layout, keeps the glyph and label readable, and
       needs no ARIA live state that would announce every tick. */
    .activity-tool.is-current,
    .activity-say.is-current {
      animation: activity-current-breathe 1.6s ease-in-out infinite;
    }

    @keyframes activity-current-breathe {
      0%, 100% { opacity: 0.45; }
      50% { opacity: 1; }
    }

    .activity-toggle {
      justify-self: start;
      margin: 2px 0;
      padding: 1px 6px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 4px;
      color: var(--vscode-textLink-foreground);
      background: transparent;
      font: inherit;
      font-size: 11px;
      cursor: pointer;
    }

    .activity-toggle:hover,
    .activity-toggle:focus-visible {
      background: var(--vscode-list-hoverBackground);
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }

    .command-model-status {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
      margin: 2px 8px 5px 18px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.35;
    }

    .command-model-status > span {
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .command-model-cancel {
      flex: 0 0 auto;
      padding: 1px 5px;
      border: 1px solid var(--vscode-button-border, var(--vscode-widget-border));
      border-radius: 4px;
      color: var(--vscode-button-secondaryForeground, var(--vscode-foreground));
      background: var(--vscode-button-secondaryBackground, transparent);
      font: inherit;
      cursor: pointer;
    }

    .command-model-cancel:hover,
    .command-model-cancel:focus-visible {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-list-hoverBackground));
      outline: 1px solid var(--vscode-focusBorder);
      outline-offset: 1px;
    }

    .command-model-option.is-pending .command-model-name {
      color: var(--vscode-textLink-foreground);
      font-weight: 600;
    }

    .message-action-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 22px;
      height: 22px;
      min-width: 22px;
      min-height: 22px;
      padding: 0;
      border: none;
      border-radius: 4px;
      color: var(--vscode-descriptionForeground);
      background: transparent;
    }

    .message-action-btn:hover:not(:disabled),
    .message-action-btn:focus-visible {
      color: var(--vscode-foreground);
      background: var(--vscode-toolbar-hoverBackground);
      outline: none;
    }

    .message-action-btn.is-copied {
      color: var(--vscode-testing-iconPassed, var(--vscode-charts-green));
    }

    .message-edit-form {
      display: flex;
      flex-direction: column;
      gap: 8px;
      width: min(100%, 520px);
      min-width: min(100%, 240px);
      padding: 8px;
      border: 1px solid var(--vscode-focusBorder, var(--vscode-panel-border));
      border-radius: 8px 8px 2px 8px;
      background: var(--vscode-input-background, var(--vscode-editor-background));
    }

    .message-edit-input {
      display: block;
      width: 100%;
      min-height: 58px;
      max-height: 240px;
      padding: 0;
      border: none;
      border-radius: 0;
      color: var(--vscode-input-foreground, var(--vscode-foreground));
      background: transparent;
      outline: none;
      resize: none;
      overflow-y: auto;
      line-height: 1.5;
      font-size: 13px;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      user-select: text;
      caret-color: var(--vscode-input-foreground, var(--vscode-foreground));
    }

    .message-edit-input span,
    .message-edit-input font,
    .message-edit-input code,
    .message-edit-input pre {
      color: inherit !important;
      background: transparent !important;
      font: inherit !important;
    }

    .message-edit-input .rich-file-link-primary {
      font-size: 12px !important;
      line-height: 18px !important;
    }

    .message-edit-footer {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
    }

    .message-edit-footer button {
      min-height: 24px;
      padding: 2px 10px;
      font-size: 12px;
    }

    .message-reference-menu {
      position: fixed;
      left: var(--keepseek-edge-padding);
      right: auto;
      top: var(--keepseek-edge-padding);
      bottom: auto;
      z-index: 80;
      width: min(360px, calc(100vw - var(--keepseek-edge-padding-double)));
      max-height: min(50vh, 360px);
    }

    .reasoning-block {
      width: 100%;
      margin: 0 0 8px;
      padding: 6px 8px;
      border: 1px solid var(--vscode-panel-border);
      border-radius: 6px;
      background: var(--vscode-editor-background);
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }

    .reasoning-block summary {
      cursor: pointer;
      font-weight: 600;
    }

    /* The dots are the only live signal while collapsed: they animate only for an
       open-ended thinking stream and hold still otherwise, so a finished or paused
       block never costs attention or space. */
    .reasoning-dots {
      margin-left: 2px;
      letter-spacing: 1px;
      animation: reasoning-dots-pulse 1.4s ease-in-out infinite;
      animation-play-state: paused;
      opacity: 0.75;
    }

    .reasoning-block.is-live .reasoning-dots {
      animation-play-state: running;
    }

    /* An expanded block already shows the text; the dots would only add noise. */
    .reasoning-block[open] .reasoning-dots {
      display: none;
    }

    @keyframes reasoning-dots-pulse {
      0%, 100% { opacity: 0.2; }
      50% { opacity: 1; }
    }

    @media (prefers-reduced-motion: reduce) {
      .reasoning-dots { animation: none; opacity: 0.75; }
      /* The mark still carries meaning, so it keeps a readable static opacity. */
      .activity-tool.is-current,
      .activity-say.is-current { animation: none; opacity: 1; }
    }

    .reasoning-block pre {
      margin: 6px 0 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 11px;
      line-height: 1.45;
    }

    .message.is-streaming .reasoning-block {
      border-color: var(--vscode-focusBorder, var(--vscode-panel-border));
    }

    .hidden {
      display: none !important;
    }

.run-state-panel { margin: 8px 0; padding: 8px; border: 1px solid var(--vscode-widget-border); border-radius: 6px; font-size: 11px; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
.run-state-panel > div + div { margin-top: 4px; }
.run-state-panel button { margin-top: 8px; }
.is-stream-text { white-space: pre-wrap; overflow-wrap: anywhere; }
`;
}
