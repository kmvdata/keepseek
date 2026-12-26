import type { WebviewFragment } from '../composition';

export const skillRequirementStylesFragment: WebviewFragment = {
  id: 'styles.skill-requirement',
  source: `
    .skill-requirement-box {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 6px;
      background: var(--vscode-chat-requestBackground, var(--vscode-input-background));
    }

    .skill-requirement-box:focus-within {
      border-color: var(--vscode-focusBorder);
    }

    .skill-requirement-box.is-busy {
      opacity: 0.72;
    }

    .skill-requirement-input {
      position: relative;
      min-height: 96px;
      max-height: 180px;
      padding: 8px 10px 2px;
      overflow-y: auto;
      outline: none;
      color: var(--vscode-input-foreground);
      caret-color: var(--vscode-input-foreground);
      font-size: 13px;
      line-height: 1.45;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      user-select: text;
    }

    .skill-requirement-input.is-empty::before {
      content: attr(data-placeholder);
      position: absolute;
      top: 8px;
      left: 10px;
      right: 10px;
      color: var(--vscode-input-placeholderForeground);
      pointer-events: none;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .skill-requirement-box.is-busy .skill-requirement-input {
      cursor: default;
      user-select: none;
    }

    .skill-requirement-toolbar {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      min-height: 28px;
      padding: 0 6px 4px;
    }

    .skill-requirement-icon-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex: 0 0 auto;
      width: 24px;
      min-width: 24px;
      height: 24px;
      min-height: 24px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--vscode-foreground);
      font-weight: 700;
      cursor: pointer;
    }

    .skill-requirement-icon-button:hover:not(:disabled) {
      border-color: var(--vscode-focusBorder, var(--vscode-panel-border));
      background: var(--vscode-toolbar-hoverBackground);
    }

    .skill-requirement-icon-button:disabled {
      opacity: 0.4;
      cursor: default;
    }

    .skill-requirement-command-button[aria-expanded="true"],
    .skill-requirement-command-button.is-active {
      background: var(--vscode-toolbar-activeBackground, var(--vscode-toolbar-hoverBackground));
    }

    .skill-requirement-command-glyph {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 16px;
      height: 16px;
      font-size: 15px;
      line-height: 16px;
      font-family: var(--vscode-editor-font-family, monospace);
    }

    .skill-requirement-status {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.25;
    }

    /* The menu overlays the editor area so the dialog body never clips it. */
    .skill-requirement-menu {
      position: absolute;
      top: 4px;
      bottom: 34px;
      left: 4px;
      right: 4px;
      z-index: 35;
      overflow-y: auto;
      padding: 4px;
      border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border));
      border-radius: 8px;
      background: var(--vscode-quickInput-background, var(--vscode-editorWidget-background, var(--vscode-sideBar-background)));
      color: var(--vscode-quickInput-foreground, var(--vscode-foreground));
      box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.28));
    }

    .skill-requirement-menu-header {
      padding: 4px 6px 6px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.2;
    }

    .skill-requirement-menu-title {
      font-weight: 600;
    }

    .skill-requirement-menu-section {
      display: grid;
      gap: 2px;
    }

    .skill-requirement-menu-label {
      padding: 0 6px 2px;
      color: var(--vscode-descriptionForeground);
      font-size: 10px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
    }

    .skill-requirement-menu-list {
      display: grid;
      gap: 2px;
    }

    .skill-requirement-menu-row {
      display: grid;
      justify-items: start;
      gap: 1px;
      width: 100%;
      min-height: 34px;
      padding: 5px 8px;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: var(--vscode-foreground);
      text-align: left;
      cursor: pointer;
      font-size: 12px;
    }

    .skill-requirement-menu-row:hover,
    .skill-requirement-menu-row:focus-visible {
      color: var(--vscode-quickInputList-focusForeground, var(--vscode-foreground));
      background: var(--vscode-quickInputList-focusBackground, var(--vscode-list-hoverBackground));
      outline: none;
    }

    .skill-requirement-menu-row-title {
      font-weight: 600;
    }

    .skill-requirement-menu-row-description {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.3;
    }

    .skill-requirement-menu-empty {
      padding: 6px 8px;
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      line-height: 1.3;
    }
`.slice(1)
};
