import type { WebviewFragment } from '../../composition';

export const createSkillStylesFragment: WebviewFragment = {
  id: 'styles.dialogs.create-skill',
  source: `
    .create-skill-name-error {
      color: var(--vscode-errorForeground, var(--vscode-foreground));
      font-size: 11px;
      line-height: 1.35;
      overflow-wrap: anywhere;
    }

    .create-skill-dialog .settings-input.is-invalid,
    .create-skill-dialog .settings-input[aria-invalid="true"] {
      border-color: var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));
    }

    .create-skill-scope-options {
      display: grid;
      gap: 6px;
      min-width: 0;
    }

    .create-skill-scope-option {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      min-height: 22px;
      font-size: 12px;
      cursor: pointer;
    }

    .create-skill-scope-option input[type="radio"] {
      flex: 0 0 auto;
      width: 14px;
      min-width: 14px;
      height: 14px;
      min-height: 0;
      margin: 0;
      padding: 0;
      accent-color: var(--vscode-focusBorder);
      cursor: pointer;
    }

    .create-skill-scope-option input[type="radio"]:disabled {
      cursor: default;
    }

    .create-skill-scope-text {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .create-skill-scope-options.is-busy .create-skill-scope-option {
      opacity: 0.6;
      cursor: default;
    }

    .create-skill-dialog.is-busy .settings-dialog-footer button:not(#createSkillCancelBtn):disabled {
      opacity: 0.45;
    }
`.slice(1)
};
