import type { WebviewFragment } from '../../composition';

export const usageTelemetryStylesFragment: WebviewFragment = {
  id: 'styles.dialogs.usage-telemetry',
  source: `
    .usage-telemetry-dialog {
      width: min(720px, calc(100vw - var(--keepseek-overlay-inset-double, 12px)));
    }

    .usage-telemetry-header {
      gap: 8px;
      flex-wrap: wrap;
      justify-content: space-between;
      padding-bottom: 10px;
    }

    .usage-telemetry-header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }

    .usage-telemetry-range-group,
    .usage-telemetry-metric-toggle {
      display: inline-flex;
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border));
      border-radius: 4px;
      overflow: hidden;
    }

    .usage-telemetry-range-btn,
    .usage-telemetry-metric-btn {
      padding: 2px 8px;
      border: none;
      background: transparent;
      color: var(--vscode-foreground);
      font-size: 11px;
      cursor: pointer;
    }

    .usage-telemetry-range-btn.is-active,
    .usage-telemetry-metric-btn.is-active {
      background: var(--vscode-button-background);
      color: var(--vscode-button-foreground);
    }

    .usage-telemetry-body {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }

    .usage-telemetry-notice {
      padding: 8px 10px;
      border: 1px solid var(--vscode-editorWarning-foreground, var(--vscode-panel-border));
      border-radius: 6px;
      font-size: 12px;
      line-height: 1.45;
      color: var(--vscode-foreground);
      overflow-wrap: anywhere;
    }

    .usage-telemetry-state {
      padding: 18px 0;
      font-size: 12px;
      color: var(--vscode-descriptionForeground);
    }

    .usage-telemetry-content {
      display: flex;
      flex-direction: column;
      gap: 18px;
    }

    .usage-telemetry-cards {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
      gap: 10px;
    }

    .usage-telemetry-card {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 10px;
      border: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      border-radius: 8px;
      min-width: 0;
    }

    .usage-telemetry-card-title {
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }

    .usage-telemetry-card-value {
      font-size: 16px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .usage-telemetry-card-costs {
      display: flex;
      flex-direction: column;
      gap: 2px;
      font-size: 14px;
      font-weight: 600;
    }

    .usage-telemetry-cost-line {
      overflow-wrap: anywhere;
    }

    .usage-telemetry-card-detail,
    .usage-telemetry-caption,
    .usage-telemetry-row-detail {
      font-size: 11px;
      line-height: 1.4;
      color: var(--vscode-descriptionForeground);
      overflow-wrap: anywhere;
    }

    .usage-telemetry-section {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
    }

    .usage-telemetry-section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .usage-telemetry-section-title {
      font-size: 12px;
      font-weight: 600;
    }

    .usage-telemetry-chart {
      min-width: 0;
      overflow-x: auto;
    }

    .usage-telemetry-bars {
      display: flex;
      align-items: flex-end;
      gap: 2px;
      height: 92px;
    }

    .usage-telemetry-bar-column {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      flex: 1 1 4px;
      min-width: 4px;
      height: 100%;
    }

    .usage-telemetry-bar-track {
      position: relative;
      display: flex;
      align-items: flex-end;
      width: 100%;
      height: 68px;
      background: var(--vscode-input-background, transparent);
      border-radius: 2px;
    }

    .usage-telemetry-bar-fill {
      width: 100%;
      background: var(--vscode-textLink-foreground, #4c8dff);
      border-radius: 2px;
    }

    .usage-telemetry-bar-label {
      font-size: 9px;
      color: var(--vscode-descriptionForeground);
      white-space: nowrap;
    }

    .usage-telemetry-heatmap {
      min-width: 0;
      overflow-x: auto;
    }

    .usage-telemetry-heatmap-grid {
      display: grid;
      grid-template-rows: repeat(7, 8px);
      grid-auto-flow: column;
      grid-auto-columns: 8px;
      gap: 1px;
    }

    .usage-telemetry-heat-cell {
      width: 8px;
      height: 8px;
      border-radius: 2px;
      background: var(--vscode-input-background, transparent);
    }

    .usage-telemetry-heat-level-1 { background: rgba(76, 141, 255, 0.25); }
    .usage-telemetry-heat-level-2 { background: rgba(76, 141, 255, 0.45); }
    .usage-telemetry-heat-level-3 { background: rgba(76, 141, 255, 0.7); }
    .usage-telemetry-heat-level-4 { background: rgba(76, 141, 255, 0.95); }

    .usage-telemetry-model-layout {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr);
      gap: 12px;
      align-items: start;
    }

    .usage-telemetry-donut {
      display: flex;
      align-items: center;
      justify-content: center;
      min-width: 0;
    }

    .usage-telemetry-donut-backdrop {
      stroke: var(--vscode-input-background, rgba(128, 128, 128, 0.25));
    }

    .usage-telemetry-donut-caption {
      fill: var(--vscode-foreground);
      font-size: 12px;
      font-weight: 600;
    }

    .usage-telemetry-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }

    .usage-telemetry-row {
      display: grid;
      grid-template-columns: auto minmax(0, 1fr) auto;
      align-items: center;
      gap: 8px;
      padding: 6px 0;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-input-border, transparent));
      font-size: 12px;
    }

    .usage-telemetry-row-main,
    .usage-telemetry-row-tail {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .usage-telemetry-row-tail {
      align-items: flex-end;
      text-align: right;
    }

    .usage-telemetry-row-title {
      font-size: 12px;
      overflow-wrap: anywhere;
    }

    .usage-telemetry-row-value {
      font-size: 12px;
      font-weight: 600;
      overflow-wrap: anywhere;
    }

    .usage-telemetry-swatch {
      width: 8px;
      height: 8px;
      border-radius: 2px;
    }

    .usage-telemetry-trend-slot {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .usage-telemetry-trend-slot > .usage-telemetry-section {
      height: 150px;
      min-width: 0;
    }

    .usage-telemetry-trend-slot .usage-telemetry-section-head {
      flex: 0 0 auto;
      flex-wrap: nowrap;
      min-height: 22px;
    }

    .usage-telemetry-trend-slot .usage-telemetry-chart {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      overflow-x: auto;
      overflow-y: hidden;
    }

    .usage-telemetry-trend-slot .usage-telemetry-bars {
      flex: 1 1 auto;
      height: auto;
      min-height: 0;
      align-items: stretch;
    }

    .usage-telemetry-trend-slot .usage-telemetry-bar-column {
      height: auto;
      min-height: 0;
      align-self: stretch;
    }

    .usage-telemetry-trend-slot .usage-telemetry-bar-track {
      flex: 1 1 auto;
      height: auto;
      min-height: 0;
    }

    .usage-telemetry-trend-slot .usage-telemetry-caption {
      flex: 0 0 auto;
      display: block;
      line-height: 15px;
      min-height: 15px;
    }

    .usage-telemetry-disclaimer {
      margin: 0;
      font-size: 11px;
      line-height: 1.45;
      color: var(--vscode-descriptionForeground);
    }

    @media (max-width: 520px) {
      .usage-telemetry-model-layout {
        grid-template-columns: minmax(0, 1fr);
      }

      .usage-telemetry-row {
        grid-template-columns: auto minmax(0, 1fr);
      }

      .usage-telemetry-row-tail {
        grid-column: 1 / -1;
        align-items: flex-start;
        text-align: left;
      }
    }

`.slice(1)
};
