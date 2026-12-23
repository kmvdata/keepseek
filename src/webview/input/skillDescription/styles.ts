import type { WebviewFragment } from '../composition';

export const skillDescriptionStylesFragment: WebviewFragment = {
  id: 'styles.skill-description',
  source: `
    .skill-description-wrap {
      min-width: 0;
    }

    .skill-description-wrap .skill-description-inner {
      background: var(--vscode-input-background);
    }

    .skill-description-wrap .skill-description-input {
      min-height: 84px;
      max-height: 200px;
    }

    .skill-description-wrap .skill-description-input.is-empty::before {
      top: 4px;
      left: 4px;
      right: 4px;
    }

    .skill-description-wrap .command-menu,
    .skill-description-wrap .reference-menu {
      bottom: calc(var(--keepseek-composer-toolbar-height, 30px) + var(--keepseek-region-gap, 4px));
    }
`.slice(1)
};
