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
        <span id="createSkillRequirementStatus" class="skill-requirement-status" role="status" aria-live="polite"></span>
      </div>
    </div>
`.slice(1)
};
