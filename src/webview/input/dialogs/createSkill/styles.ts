import type { WebviewFragment } from '../../composition';

export const createSkillStylesFragment: WebviewFragment = {
  id: 'styles.dialogs.create-skill',
  source: `
    #createSkillDialogStatus.is-streaming {
      overflow: hidden;
      white-space: nowrap;
      text-overflow: clip;
      min-height: 18px;
    }

    #createSkillDialogStatus.is-streaming.is-waiting {
      animation: keepseek-status-breathe 2.6s ease-in-out infinite;
    }

    .create-skill-scope {
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 4px;
      min-width: 0;
      margin: 0 0 12px;
      padding: 0;
      border: none;
    }

    .create-skill-scope > legend {
      padding: 0 0 2px;
    }

    .create-skill-scope-option {
      display: flex;
      flex-direction: row;
      align-items: center;
      gap: 8px;
      width: 100%;
      min-width: 0;
      padding: 4px 6px;
      border-radius: 4px;
      cursor: pointer;
      white-space: nowrap;
      overflow: hidden;
      text-align: left;
    }

    .create-skill-scope-option:hover,
    .create-skill-scope-option:focus-within {
      background: var(--vscode-list-hoverBackground);
    }

    .create-skill-scope-option input[type="radio"] {
      flex: 0 0 auto;
      width: auto;
      min-width: 0;
      min-height: 0;
      height: 14px;
      margin: 0;
      padding: 0;
      accent-color: var(--vscode-focusBorder);
      cursor: pointer;
    }

    .create-skill-scope-option span {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-size: 12px;
      line-height: 1.4;
      cursor: pointer;
    }
`.slice(1)
};
