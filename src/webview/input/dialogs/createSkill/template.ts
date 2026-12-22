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
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillDescriptionLabel">需求描述</span>
            <textarea id="createSkillDescriptionInput" class="settings-input settings-textarea" rows="4"></textarea>
            <span class="settings-dialog-desc" data-i18n="createSkillDescriptionHint">写下尽可能详细的需求：要完成什么、输入输出、步骤和约束。使用模型补全后，这里会被改写为 64 个字符以内的极简描述。</span>
          </label>
          <label class="settings-field settings-toggle-field">
            <span class="settings-toggle-copy">
              <span class="settings-field-label" data-i18n="createSkillAutoFillLabel">使用模型自动补全 Skill 内容</span>
            </span>
            <input id="createSkillAutoFillInput" class="settings-toggle-input" type="checkbox" />
            <span class="settings-toggle-track" aria-hidden="true"></span>
          </label>
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillAutoFillModelLabel">补全模型</span>
            <select id="createSkillModelSelect" class="settings-input" aria-label="补全模型" data-i18n-aria-label="createSkillAutoFillModelLabel"></select>
          </label>
          <div id="createSkillAutoFillActions" class="settings-dialog-desc">
            <button id="createSkillAutoFillBtn" type="button" class="secondary" data-i18n="createSkillAutoFillGenerate">生成草案</button>
          </div>
          <div id="createSkillAutoFillConfirm" class="settings-dialog-desc hidden">
            <span data-i18n="createSkillAutoFillConfirmPrompt">已有内容，生成会覆盖。是否继续？</span>
            <button id="createSkillAutoFillConfirmOverwrite" type="button" data-i18n="createSkillAutoFillConfirmOverwrite">覆盖</button>
            <button id="createSkillAutoFillConfirmKeep" type="button" class="secondary" data-i18n="createSkillAutoFillConfirmKeep">保留</button>
          </div>
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillMarkdownPreviewLabel">SKILL.md 草案</span>
            <textarea id="createSkillMarkdownPreview" class="settings-input settings-textarea" rows="8" spellcheck="false"></textarea>
          </label>
          <label class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillOpenAiYamlPreviewLabel">openai.yaml 草案</span>
            <textarea id="createSkillOpenAiYamlPreview" class="settings-input settings-textarea" rows="3" spellcheck="false"></textarea>
          </label>
        </div>
        <div class="settings-dialog-footer">
          <button id="createSkillCancelBtn" type="button" class="secondary" data-i18n="cancel">取消</button>
          <button id="createSkillCreateBtn" type="button" data-i18n="createSkillCreateDraft">Create Draft</button>
        </div>
      </div>
    </div>
`.slice(1)
};
