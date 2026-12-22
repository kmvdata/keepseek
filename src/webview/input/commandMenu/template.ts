import type { WebviewFragment } from '../composition';

export const commandMenuTemplateFragment: WebviewFragment = {
  id: 'template.command-menu',
  source: `
        <div id="commandMenu" class="command-menu hidden" role="menu" aria-label="命令菜单" data-i18n-aria-label="commandMenu">
          <div class="command-menu-header">
            <span class="command-menu-title" data-i18n="commandMenu">命令菜单</span>
          </div>

          <section id="commandBackgroundRunSection" class="command-section hidden" aria-label="Background task" data-i18n-aria-label="backgroundRun">
            <div class="command-section-label">Agent</div>
            <button
              id="commandBackgroundRunButton"
              type="button"
              class="command-row"
              role="menuitem"
            >
              <span class="command-row-main">
                <span class="command-row-title">/background-run</span>
                <span class="command-row-description" data-i18n="backgroundCommandDescription">有限轮验证与修复，修改仍需审核</span>
              </span>
              <span id="commandBackgroundRunValue" class="command-row-value"></span>
            </button>
          </section>

          <section class="command-section" aria-label="Model">
            <div class="command-section-label">Model</div>
            <button
              id="commandModelSwitch"
              type="button"
              class="command-row"
              role="menuitem"
              aria-expanded="false"
              aria-controls="commandModelList"
            >
              <span class="command-row-main">
                <span class="command-row-title" data-i18n="switchModel">主模型</span>
                <span id="commandModelDescription" class="command-row-description" data-i18n="switchModelDescription">切换当前会话的主模型</span>
              </span>
              <span id="commandModelValue" class="command-row-value command-model-current">DeepSeek-V4-Flash</span>
            </button>
            <div id="commandModelList" class="command-model-list hidden" role="group" aria-label="模型列表" data-i18n-aria-label="modelList"></div>
            <div id="commandModelStatus" class="command-model-status hidden" role="status" aria-live="polite">
              <span id="commandModelStatusText"></span>
              <button id="commandModelCancelPending" type="button" class="command-model-cancel hidden" data-i18n="cancelPendingModel">取消待切换</button>
            </div>

            <div class="command-control-row command-compression-row">
              <span class="command-row-main">
                <span class="command-row-title" data-i18n="compressionThreshold">自动压缩阈值</span>
                <span
                  id="commandCompressionDescription"
                  class="command-row-description"
                  role="tabpanel"
                  aria-labelledby="commandCompressionBalanced"
                  data-i18n="compressionBalancedDescription"
                >80% 触发，平衡上下文空间与前缀缓存</span>
              </span>
              <div
                id="commandCompressionTabs"
                class="command-compression-tabs"
                role="tablist"
                aria-label="自动压缩阈值"
                data-i18n-aria-label="compressionThreshold"
                aria-describedby="commandCompressionDescription"
              >
                <button
                  id="commandCompressionAggressive"
                  type="button"
                  class="command-compression-tab"
                  role="tab"
                  data-threshold="aggressive"
                  data-i18n="compressionEarlyTab"
                  aria-selected="false"
                  aria-controls="commandCompressionDescription"
                >70%（提前清理）</button>
                <button
                  id="commandCompressionBalanced"
                  type="button"
                  class="command-compression-tab"
                  role="tab"
                  data-threshold="balanced"
                  data-i18n="compressionBalancedTab"
                  aria-selected="true"
                  aria-controls="commandCompressionDescription"
                >80%（平衡）</button>
                <button
                  id="commandCompressionCache"
                  type="button"
                  class="command-compression-tab"
                  role="tab"
                  data-threshold="cache"
                  data-i18n="compressionCacheFirstTab"
                  aria-selected="false"
                  aria-controls="commandCompressionDescription"
                >85%（缓存优先）</button>
              </div>
            </div>
          </section>

          <section class="command-section" aria-label="Reasoning">
            <label class="command-control-row" for="commandEffortSlider">
              <span class="command-row-main">
                <span class="command-row-title">Effort (<span id="commandEffortValue">High</span>)</span>
                <span class="command-row-description" data-i18n="effortDescription">控制深度思考的开关与强度</span>
              </span>
              <span class="command-effort-control">
                <input
                  id="commandEffortSlider"
                  class="command-effort-slider"
                  type="range"
                  min="0"
                  max="2"
                  step="1"
                  value="1"
                  aria-label="Effort"
                  aria-valuetext="High"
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
`.slice(1)
};
