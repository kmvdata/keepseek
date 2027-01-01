import type { WebviewFragment } from '../../composition';

export const usageTelemetryTemplateFragment: WebviewFragment = {
  id: 'template.dialogs.usage-telemetry',
  source: `
    <div id="usageTelemetryDialogOverlay" class="settings-overlay hidden">
      <div class="settings-dialog usage-telemetry-dialog" role="dialog" aria-modal="true" aria-label="用量遥测台" data-i18n-aria-label="usageTelemetryDialogLabel">
        <div class="settings-dialog-header usage-telemetry-header">
          <span class="settings-dialog-title" data-i18n="usageTelemetryTitle">用量遥测台</span>
          <div class="usage-telemetry-header-actions">
            <div id="usageTelemetryRangeGroup" class="usage-telemetry-range-group" role="group" aria-label="统计区间" data-i18n-aria-label="usageTelemetryRangeLabel">
              <button id="usageTelemetryRangeToday" type="button" class="usage-telemetry-range-btn" data-usage-telemetry-range="today" data-i18n="usageTelemetryRangeToday">今日</button>
              <button id="usageTelemetryRange7d" type="button" class="usage-telemetry-range-btn" data-usage-telemetry-range="7d" data-i18n="usageTelemetryRange7d">7 天</button>
              <button id="usageTelemetryRange30d" type="button" class="usage-telemetry-range-btn" data-usage-telemetry-range="30d" data-i18n="usageTelemetryRange30d">30 天</button>
              <button id="usageTelemetryRange1y" type="button" class="usage-telemetry-range-btn" data-usage-telemetry-range="1y" data-i18n="usageTelemetryRange1y">1 年</button>
            </div>
            <button id="usageTelemetryRefreshBtn" type="button" class="secondary" data-i18n="usageTelemetryRefresh">刷新</button>
            <button id="usageTelemetryCloseBtn" type="button" class="secondary" data-i18n="close">关闭</button>
          </div>
        </div>
        <div class="settings-dialog-body usage-telemetry-body">
          <div id="usageTelemetryLoading" class="usage-telemetry-state" data-i18n="usageTelemetryLoading">正在统计用量…</div>
          <div id="usageTelemetryEmpty" class="usage-telemetry-state hidden" data-i18n="usageTelemetryEmpty">所选区间内没有请求记录。</div>
          <div id="usageTelemetryContent" class="usage-telemetry-content hidden">
            <div class="usage-telemetry-cards">
              <div class="usage-telemetry-card">
                <span class="usage-telemetry-card-title" data-i18n="usageTelemetryCardTokens">Tokens</span>
                <span id="usageTelemetryCardTokensValue" class="usage-telemetry-card-value">--</span>
                <span id="usageTelemetryCardTokensDetail" class="usage-telemetry-card-detail"></span>
              </div>
              <div class="usage-telemetry-card">
                <span class="usage-telemetry-card-title" data-i18n="usageTelemetryCardCost">已知金额小计</span>
                <div id="usageTelemetryCardCostValue" class="usage-telemetry-card-costs"></div>
                <span id="usageTelemetryCardCostDetail" class="usage-telemetry-card-detail"></span>
              </div>
              <div class="usage-telemetry-card">
                <span class="usage-telemetry-card-title" data-i18n="usageTelemetryCardActivity">活跃度</span>
                <span id="usageTelemetryCardActivityValue" class="usage-telemetry-card-value">--</span>
                <span id="usageTelemetryCardActivityDetail" class="usage-telemetry-card-detail"></span>
              </div>
              <div class="usage-telemetry-card">
                <span class="usage-telemetry-card-title" data-i18n="usageTelemetryCardCache">缓存命中率</span>
                <span id="usageTelemetryCardCacheValue" class="usage-telemetry-card-value">--</span>
                <span id="usageTelemetryCardCacheDetail" class="usage-telemetry-card-detail"></span>
              </div>
            </div>

            <div class="usage-telemetry-trend-slot">
              <section id="usageTelemetryDailySection" class="usage-telemetry-section">
                <div class="usage-telemetry-section-head">
                  <span class="usage-telemetry-section-title" data-i18n="usageTelemetryDailyTitle">每日趋势</span>
                  <div id="usageTelemetryDailyMetrics" class="usage-telemetry-metric-toggle" role="group" aria-label="每日指标" data-i18n-aria-label="usageTelemetryDailyMetricLabel">
                    <button type="button" class="usage-telemetry-metric-btn" data-usage-telemetry-metric="tokens" data-i18n="usageTelemetryMetricTokens">Token</button>
                    <button type="button" class="usage-telemetry-metric-btn" data-usage-telemetry-metric="sessions" data-i18n="usageTelemetryMetricSessions">活跃会话</button>
                  </div>
                </div>
                <div id="usageTelemetryDailyChart" class="usage-telemetry-chart"></div>
                <span id="usageTelemetryDailyCaption" class="usage-telemetry-caption"></span>
              </section>

              <section id="usageTelemetryHourlySection" class="usage-telemetry-section hidden">
                <div class="usage-telemetry-section-head">
                  <span class="usage-telemetry-section-title" data-i18n="usageTelemetryHourlyTitle">按小时分布（本地时间）</span>
                </div>
                <div id="usageTelemetryHourlyChart" class="usage-telemetry-chart"></div>
                <span id="usageTelemetryHourlyCaption" class="usage-telemetry-caption"></span>
              </section>
            </div>

            <section class="usage-telemetry-section">
              <div class="usage-telemetry-section-head">
                <span class="usage-telemetry-section-title" data-i18n="usageTelemetryHeatmapTitle">最近一年活跃热力图</span>
              </div>
              <div id="usageTelemetryHeatmap" class="usage-telemetry-heatmap"></div>
              <span id="usageTelemetryHeatmapCaption" class="usage-telemetry-caption"></span>
            </section>

            <section class="usage-telemetry-section">
              <div class="usage-telemetry-section-head">
                <span class="usage-telemetry-section-title" data-i18n="usageTelemetryModelsTitle">按模型分布</span>
              </div>
              <div class="usage-telemetry-model-layout">
                <div id="usageTelemetryModelDonut" class="usage-telemetry-donut"></div>
                <div id="usageTelemetryModelList" class="usage-telemetry-list"></div>
              </div>
            </section>

            <section class="usage-telemetry-section">
              <div class="usage-telemetry-section-head">
                <span class="usage-telemetry-section-title" data-i18n="usageTelemetryProjectsTitle">按项目排行</span>
              </div>
              <div id="usageTelemetryProjectList" class="usage-telemetry-list"></div>
            </section>

            <section class="usage-telemetry-section">
              <div class="usage-telemetry-section-head">
                <span class="usage-telemetry-section-title" data-i18n="usageTelemetrySourcesTitle">按来源分布</span>
              </div>
              <div id="usageTelemetrySourceList" class="usage-telemetry-list"></div>
            </section>
          </div>
          <p class="usage-telemetry-disclaimer" data-i18n="usageTelemetryScopeNote">统计基于全局用量归档，已删除会话的用量以匿名方式继续计入（含已删除会话的匿名用量）；按项目排行只统计现存项目。金额为按请求记录的已知金额小计，并非订阅账单。</p>
          <div id="usageTelemetryAttemptsNotice" class="usage-telemetry-notice hidden" role="status"></div>
        </div>
      </div>
    </div>

`.slice(1)
};
