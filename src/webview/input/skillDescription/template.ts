import type { WebviewFragment } from '../composition';

export const skillDescriptionTemplateFragment: WebviewFragment = {
  id: 'template.skill-description',
  source: `
          <div id="createSkillDescriptionField" class="settings-field">
            <span class="settings-field-label" data-i18n="createSkillDescriptionLabel">需求描述</span>
            <div id="skillDescriptionInputWrap" class="composer-input-wrap skill-description-wrap">
              <div class="composer-input-inner skill-description-inner">
                <div
                  id="skillDescriptionInput"
                  class="rich-input skill-description-input is-empty"
                  contenteditable="true"
                  role="textbox"
                  aria-multiline="true"
                  data-placeholder="描述需求，@ 引用文件"
                  data-i18n-placeholder="skillDescriptionPlaceholder"
                ></div>
                <div class="composer-toolbar skill-description-toolbar">
                  <div class="composer-toolbar-left">
                    <button
                      id="skillDescriptionCommandMenuButton"
                      type="button"
                      class="composer-icon-btn composer-command-btn"
                      title="显示命令菜单"
                      aria-label="显示命令菜单"
                      data-i18n-title="showCommandMenuTitle"
                      data-i18n-aria-label="showCommandMenu"
                      aria-haspopup="menu"
                      aria-expanded="false"
                    >
                      <span class="composer-trigger-glyph command-trigger-glyph" aria-hidden="true">/</span>
                    </button>
                    <span id="skillDescriptionStatus" class="composer-status" role="status" aria-live="polite">
                      <span id="skillDescriptionStatusText" class="composer-status-text"></span>
                    </span>
                  </div>
                </div>
              </div>
              <div id="skillDescriptionCommandMenu" class="command-menu hidden" role="menu" aria-label="命令菜单" data-i18n-aria-label="commandMenu">
                <div class="command-menu-header">
                  <span class="command-menu-title" data-i18n="commandMenu">命令菜单</span>
                </div>
                <section class="command-section" aria-label="Model">
                  <div class="command-section-label">Model</div>
                  <button
                    id="skillDescriptionModelSwitch"
                    type="button"
                    class="command-row"
                    role="menuitem"
                    aria-expanded="false"
                    aria-controls="skillDescriptionModelList"
                  >
                    <span class="command-row-main">
                      <span class="command-row-title" data-i18n="createSkillModelLabel">生成模型</span>
                      <span class="command-row-description" data-i18n="skillDescriptionModelDescription">本次生成使用的模型</span>
                    </span>
                    <span id="skillDescriptionModelValue" class="command-row-value command-model-current"></span>
                  </button>
                  <div id="skillDescriptionModelList" class="command-model-list hidden" role="group" aria-label="模型列表" data-i18n-aria-label="modelList"></div>
                </section>
                <section class="command-section" aria-label="Reasoning">
                  <label class="command-control-row" for="skillDescriptionEffortSlider">
                    <span class="command-row-main">
                      <span class="command-row-title">Effort (<span id="skillDescriptionEffortValue">Off</span>)</span>
                      <span class="command-row-description" data-i18n="effortDescription">控制深度思考的开关与强度</span>
                    </span>
                    <span class="command-effort-control">
                      <input
                        id="skillDescriptionEffortSlider"
                        class="command-effort-slider"
                        type="range"
                        min="0"
                        max="2"
                        step="1"
                        value="0"
                        aria-label="Effort"
                        aria-valuetext="Off"
                      />
                      <span class="command-effort-scale" aria-hidden="true">
                        <span>Off</span>
                        <span>High</span>
                        <span>Max</span>
                      </span>
                    </span>
                  </label>
                </section>
              </div>
              <div id="skillDescriptionReferenceMenu" class="reference-menu hidden" role="listbox" aria-label="引用工程文件" data-i18n-aria-label="referenceWorkspaceFiles"></div>
            </div>
          </div>
`.slice(1)
};
