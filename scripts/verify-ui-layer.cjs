// 一次性迁移守卫脚本：记录 Webview 生成字节的 sha256，检查生成脚本仍可编译，并列出 src/webview 之外的 UI 呈现代码归属。
// 先执行 `bun run build:test`，再执行 `node scripts/verify-ui-layer.cjs`。哈希不符或编译失败时退出码为 1。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
require('../out-test/test/registerVscodeStub');
const { getScript } = require('../out-test/src/webview/script');
const { getStyles } = require('../out-test/src/webview/styles');
const { getTemplate } = require('../out-test/src/webview/template');
const { getInputScript } = require('../out-test/src/webview/input/script');
const { getInputStyles } = require('../out-test/src/webview/input/styles');
const { getInputTemplate } = require('../out-test/src/webview/input/template');
const { getHtmlForWebview } = require('../out-test/src/webview/html');
const { Uri } = require('../out-test/test/stubs/vscode');

const ROOT = path.resolve(__dirname, '..');
// Snapshots of the input bundle. The per-conversation command-menu settings
// (model, approval, threshold, effort) intentionally changed the menu fragments,
// and the approval-mode picker later moved from the command menu to its own
// composer button, so the input hashes were refreshed with those changes; any
// further drift still fails this check until it is reviewed and the snapshot is
// updated.
const FROZEN_INPUT_HASHES = {
  getInputScript: 'cd04e715ff571d7bcaf0f7e297186ca5d8c9a0426031c3873dd55264d833af69',
  getInputStyles: '92f3dcd1001f4745c03e4c115e8adc6a841f80753622bdc0325696b9050291a8',
  getInputTemplate: 'a0183cb35c3eec78b167cb87e108b71f74158a0f84710b6770654d7a6c17a97b'
};

function hash(value) {
  return createHash('sha256').update(value).digest('hex');
}

// nonce 与资源 URI 每次生成都不同；替换为固定占位符后再计算输出字节哈希。
function normalizedHtml() {
  const html = getHtmlForWebview({
    webview: { cspSource: 'csp:baseline', asWebviewUri: (uri) => `uri:${uri.path}` },
    extensionUri: Uri.file('/extension'),
    language: 'zh-CN',
    extensionInfo: { version: '0.0.0-baseline' }
  });
  const nonce = /nonce="([^"]+)"/u.exec(html)[1];
  return html.split(nonce).join('<nonce>');
}

const entries = {
  getScript,
  getStyles,
  getTemplate: () => getTemplate({ version: '0.0.0-baseline' }),
  getInputScript,
  getInputStyles,
  getInputTemplate,
  getHtmlForWebviewNormalized: normalizedHtml
};

const hashes = {};
for (const [name, build] of Object.entries(entries)) {
  const value = build();
  hashes[name] = { sha256: hash(value), chars: value.length };
}

const INDICATORS = [
  ['window-api', /\b(?:createStatusBarItem|showQuickPick|withProgress|showInformationMessage|showWarningMessage|showErrorMessage)\b/gu],
  ['codicon', /\$\([A-Za-z~-]+\)/gu],
  ['html-tag', /<[a-z][a-z0-9-]*[\s>]/gu],
  ['webview-message', /webview\.postMessage|postToWebview\(/gu]
];

function collectTypeScriptFiles(directory) {
  const found = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'webview') continue;
      found.push(...collectTypeScriptFiles(absolute));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) found.push(absolute);
  }
  return found;
}

const inventory = [];
for (const file of collectTypeScriptFiles(path.join(ROOT, 'src')).sort()) {
  const source = fs.readFileSync(file, 'utf8');
  const counts = {};
  for (const [label, pattern] of INDICATORS) {
    const matched = source.match(pattern);
    if (matched) counts[label] = matched.length;
  }
  if (Object.keys(counts).length) {
    inventory.push({ path: path.relative(ROOT, file), counts });
  }
}

const mismatched = Object.entries(FROZEN_INPUT_HASHES)
  .filter(([name, expected]) => hashes[name].sha256 !== expected)
  .map(([name, expected]) => ({ name, expected, actual: hashes[name].sha256 }));

// Fragment sources are template strings, so tsc and eslint never parse them. This
// is the only automated check that the composed Webview script still parses;
// `AGENTS.md` already requires the same `new Function(getScript())` step by hand.
function compileFailure(name, source) {
  try {
    new Function(source);
    return null;
  } catch (error) {
    return { name, message: error instanceof Error ? error.message : String(error) };
  }
}

const compileFailures = [
  compileFailure('getScript', entries.getScript()),
  compileFailure('getInputScript', entries.getInputScript())
].filter(Boolean);

process.stdout.write(`${JSON.stringify({ hashes, frozenInputMismatches: mismatched, compileFailures, inventory }, null, 2)}\n`);
if (mismatched.length || compileFailures.length) process.exitCode = 1;
