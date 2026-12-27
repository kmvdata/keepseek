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
`.slice(1)
};
