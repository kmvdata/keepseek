import type { WebviewFragment } from '../composition';

export const commandSkillsDeclarationFragment: WebviewFragment = {
  id: 'command-menu.skills.declaration',
  source: `
      var commandBackgroundRunSection = document.getElementById('commandBackgroundRunSection');
      var commandBackgroundRunButton = document.getElementById('commandBackgroundRunButton');
      var commandBackgroundRunValue = document.getElementById('commandBackgroundRunValue');
      var commandEffortSlider = document.getElementById('commandEffortSlider');
      var commandEffortValue = document.getElementById('commandEffortValue');
`.slice(1)
};

export const commandSkillsBindingsFragment: WebviewFragment = {
  id: 'command-menu.skills.bindings',
  source: `
      if (commandBackgroundRunButton) {
        commandBackgroundRunButton.addEventListener('click', function(event) {
          event.preventDefault();
          event.stopPropagation();
          if (commandBackgroundRunButton.disabled) { return; }
          closeCommandMenu();
          if (typeof window.keepseekOpenBackgroundRunDialog === 'function') {
            window.keepseekOpenBackgroundRunDialog();
          }
        });
      }

`.slice(1)
};

export const commandSkillsImplementationFragment: WebviewFragment = {
  id: 'command-menu.skills.implementation',
  source: `
`.slice(1)
};
