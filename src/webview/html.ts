import * as vscode from 'vscode';
import { MODEL_SOURCE_PROVIDERS } from '../accounts/types';
import type { KeepseekLanguage } from '../shared/i18n';
import type { KeepseekExtensionInfo } from '../shared/types';
import { getScript } from './script';
import { getStyles } from './styles';
import { getTemplate } from './template';

export function getHtmlForWebview(input: {
  webview: vscode.Webview;
  extensionUri: vscode.Uri;
  language: KeepseekLanguage;
  extensionInfo: KeepseekExtensionInfo;
}): string {
  const nonce = getNonce();
  const keepseekLogoUri = input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', 'keepseek.svg'));
  // 该图标仅用于 Skill 引用 chip；资源文件保留历史名称 plugin.svg。
  const skillIconUri = input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', 'plugin.svg'));
  const modelProtocolLogoUris = Object.fromEntries(MODEL_SOURCE_PROVIDERS.map((provider) => [
    provider,
    String(input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', `${provider}.svg`)))
  ]));
  // 两个审批模式图标内部使用 currentColor，Webview 侧以 CSS mask 着色。
  const approvalModeIconUris = {
    readonly: String(input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', 'approval-mode', 'readonly.svg'))),
    ask: String(input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', 'approval-mode', 'always-ask.svg'))),
    'approve-all': String(input.webview.asWebviewUri(vscode.Uri.joinPath(input.extensionUri, 'resources', 'approval-mode', 'approve-all.svg')))
  };
  return `<!DOCTYPE html>
<html lang="${input.language === 'en' ? 'en' : 'zh-CN'}">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${input.webview.cspSource} data:; style-src ${input.webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>KeepSeek</title>
  <style>
${getStyles()}
  </style>
</head>
<body ondragover="event.preventDefault();event.dataTransfer.dropEffect='copy';return false;" ondrop="event.preventDefault();return false;">
  <script nonce="${nonce}">
window.keepseekVscode = acquireVsCodeApi();
window.keepseekBootstrapQueue = [];
window.keepseekBootstrapListener = function(event) { window.keepseekBootstrapQueue.push(event.data); };
window.addEventListener('message', window.keepseekBootstrapListener);
window.keepseekVscode.postMessage({ type: 'ready' });
  </script>
${getTemplate(input.extensionInfo)}
  <script nonce="${nonce}">
window.keepseekLogoUri = ${JSON.stringify(String(keepseekLogoUri))};
window.keepseekSkillIconUri = ${JSON.stringify(String(skillIconUri))};
window.keepseekModelProtocolLogoUris = ${JSON.stringify(modelProtocolLogoUris)};
window.keepseekApprovalModeIconUris = ${JSON.stringify(approvalModeIconUris)};
${getScript()}
  </script>
</body>
</html>`;
}

function getNonce(): string {
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i += 1) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}
