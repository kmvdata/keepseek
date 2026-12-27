import type { WebviewFragment } from '../../composition';
import { skillRequirementTemplateFragment } from '../../skillRequirement/template';

export const createSkillTemplateFragment: WebviewFragment = {
  id: 'template.dialogs.create-skill',
  source: `
    <div id="createSkillDialogOverlay" class="settings-overlay hidden">
      <div id="createSkillDialog" class="settings-dialog create-skill-dialog" role="dialog" aria-modal="true" aria-label="Create Skill" data-i18n-aria-label="createSkillDialogLabel">
        <div class="settings-dialog-header">
          <span class="settings-dialog-title" data-i18n="createSkillDialogTitle">Create Skill</span>
        </div>
        <div class="settings-dialog-body">
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillNameInputLabel">Skill 名称</span>
            <input
              id="createSkillNameInput"
              class="settings-input"
              type="text"
              autocomplete="off"
              spellcheck="false"
              aria-describedby="createSkillNameRuleHint createSkillNameError"
            />
            <span id="createSkillNameRuleHint" class="settings-field-hint" data-i18n="createSkillNameRuleHint">只能包含小写字母、数字、短横线、下划线，最多 64 个字符；空格会转为短横线，不能包含 .. 或斜杠。</span>
            <span id="createSkillNameError" class="create-skill-name-error hidden" role="alert"></span>
          </label>
          <div class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillScopeLabel">作用域</span>
            <div
              id="createSkillScopeOptions"
              class="create-skill-scope-options"
              role="radiogroup"
              aria-label="作用域"
              data-i18n-aria-label="createSkillScopeLabel"
            >
              <label class="create-skill-scope-option">
                <input id="createSkillScopeWorkspace" type="radio" name="createSkillScope" value="workspace" checked />
                <span class="create-skill-scope-text" data-i18n="createSkillScopeWorkspace">工作区 .agents/skills</span>
              </label>
              <label class="create-skill-scope-option">
                <input id="createSkillScopeGlobal" type="radio" name="createSkillScope" value="global" />
                <span class="create-skill-scope-text" data-i18n="createSkillScopeGlobal">全局 ~/.agents/skills</span>
              </label>
            </div>
          </div>
          <div class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillRequirementLabel">需求描述</span>
            ${skillRequirementTemplateFragment.source}
          </div>
        </div>
        <div class="settings-dialog-footer">
          <button id="createSkillCancelBtn" type="button" class="secondary" data-i18n="cancel">取消</button>
          <button id="createSkillConfirmBtn" type="button" data-i18n="createSkillConfirm">确认</button>
        </div>
      </div>
    </div>
`.slice(1)
};

