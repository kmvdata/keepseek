import type { WebviewFragment } from '../../composition';

export const createSkillTemplateFragment: WebviewFragment = {
  id: 'template.dialogs.create-skill',
  source: `
    <div id="createSkillDialogOverlay" class="settings-overlay hidden">
      <div class="settings-dialog" role="dialog" aria-label="Create Skill" data-i18n-aria-label="createSkillDialogLabel">
        <div class="settings-dialog-header">
          <span class="settings-dialog-title" data-i18n="createSkillDialogTitle">Create Skill</span>
        </div>
        <div class="settings-dialog-body">
          <p id="createSkillDialogStatus" class="settings-dialog-desc" data-i18n="createSkillDialogDesc">创建 .agents/skills/&lt;name&gt;/SKILL.md 待确认修改。</p>
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillNameLabel">Skill 名称</span>
            <input id="createSkillNameInput" class="settings-input" type="text" autocomplete="off" />
          </label>
          <fieldset class="settings-field create-skill-scope">
            <legend class="settings-field-label" data-i18n="createSkillScopeLabel">作用域</legend>
            <label class="create-skill-scope-option">
              <input id="createSkillScopeWorkspace" type="radio" name="createSkillScope" value="workspace" checked />
              <span data-i18n="createSkillScopeWorkspace">工作区 .agents/skills</span>
            </label>
            <label class="create-skill-scope-option">
              <input id="createSkillScopeGlobal" type="radio" name="createSkillScope" value="global" />
              <span data-i18n="createSkillScopeGlobal">全局 ~/.agents/skills</span>
            </label>
          </fieldset>
`.slice(1)
};

/** The description field and the footer are separate fragments so the Skill
 * description input component keeps its own template module; the dialog body
 * stays open here and closes in the footer fragment. */
export const createSkillFooterTemplateFragment: WebviewFragment = {
  id: 'template.dialogs.create-skill.footer',
  source: `
        </div>
        <div class="settings-dialog-footer">
          <button id="createSkillCancelBtn" type="button" class="secondary" data-i18n="cancel">取消</button>
          <button id="createSkillCreateBtn" type="button" data-i18n="createSkillConfirm">确认</button>
        </div>
      </div>
    </div>
`.slice(1)
};
