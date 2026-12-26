import type { WebviewFragment } from '../composition';

export const skillRequirementTemplateFragment: WebviewFragment = {
  id: 'template.skill-requirement',
  source: `
    <div id="createSkillRequirementBox" class="skill-requirement-box">
      <div
        id="createSkillRequirementInput"
        class="skill-requirement-input is-empty"
        contenteditable="true"
        role="textbox"
        aria-multiline="true"
        aria-label="需求描述"
        data-i18n-aria-label="createSkillRequirementLabel"
        data-placeholder="描述这个 Skill 要解决的问题与工作流"
        data-i18n-placeholder="createSkillRequirementPlaceholder"
      ></div>
      <div class="skill-requirement-toolbar">
        <button
          id="createSkillRequirementCommandButton"
          type="button"
          class="skill-requirement-icon-button skill-requirement-command-button"
          title="显示命令菜单"
          aria-label="显示命令菜单"
          data-i18n-title="showCommandMenuTitle"
          data-i18n-aria-label="showCommandMenu"
          aria-haspopup="menu"
          aria-expanded="false"
          aria-controls="createSkillRequirementMenu"
        >
          <span class="skill-requirement-command-glyph" aria-hidden="true">/</span>
        </button>
        <span id="createSkillRequirementStatus" class="skill-requirement-status" role="status" aria-live="polite"></span>
      </div>
      <div
        id="createSkillRequirementMenu"
        class="skill-requirement-menu hidden"
        role="menu"
        aria-label="命令菜单"
        data-i18n-aria-label="commandMenu"
      >
        <div class="skill-requirement-menu-header">
          <span class="skill-requirement-menu-title" data-i18n="commandMenu">命令菜单</span>
        </div>
        <section class="skill-requirement-menu-section" aria-label="Skills">
          <div class="skill-requirement-menu-label">Skills</div>
          <div
            id="createSkillRequirementCommandList"
            class="skill-requirement-menu-list"
            role="group"
            aria-label="Skills 列表"
            data-i18n-aria-label="skillsList"
          ></div>
        </section>
      </div>
    </div>
`.slice(1)
};
