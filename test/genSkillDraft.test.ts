import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import './registerVscodeStub';
import * as vscode from 'vscode';
import { loadSharedCodexConfig } from '../src/context/sharedCodexConfig';
import { loadCreateSkillInstructions } from '../src/skills/builtinSkillInstructions';
import { SkillDiscovery } from '../src/skills/skillDiscovery';
import { buildSkillDraftUserPrompt, parseSkillDraftModelOutput } from '../src/skills/skillDraftGenerator';
import { BUILTIN_CREATE_SKILL_ID } from '../src/skills/skillTypes';

const repositoryRoot = path.resolve(__dirname, '..', '..');

const completeOutput = [
  '---SKILL_MD---',
  '---',
  'name: wechat-format',
  'description: 将文档排版为微信公众号文章格式并修正错别字。',
  '---',
  '',
  '# 微信公众号排版',
  '',
  '## 目标',
  '把指定文档转换成微信公众号可读的排版。',
  '',
  '## 执行步骤',
  '1. 读取用户指定的文档。',
  '2. 修正错别字。',
  '3. 按公众号样式重排标题与段落。',
  '',
  '## 约束',
  '- 不编造原文没有的事实。',
  '- 不确定时先向用户确认。',
  '',
  '## 输出格式',
  '返回排版后的 Markdown 文本。',
  '---OPENAI_YAML---',
  'interface:',
  '  display_name: "公众号排版"',
  '  short_description: "把指定文档排版成微信公众号文章格式并修正错别字"',
  '  default_prompt: "请使用 $wechat-format 帮我排版这篇文档"',
  '---END---'
].join('\n');

test('create-skill delimited output becomes two validated drafts', () => {
  const parsed = parseSkillDraftModelOutput(completeOutput, { name: 'wechat-format', language: 'zh-CN' });
  assert.equal(parsed.warning, undefined);
  assert.equal(parsed.name, 'wechat-format');
  assert.match(parsed.skillMarkdown, /^---\nname: wechat-format/u);
  assert.match(parsed.skillMarkdown, /## 执行步骤/u);
  assert.doesNotMatch(parsed.skillMarkdown, /---SKILL_MD---|---OPENAI_YAML---/u);
  assert.match(parsed.openaiYaml, /default_prompt: "请使用 \$wechat-format/u);
  assert.doesNotMatch(parsed.openaiYaml, /allow_implicit_invocation|policy:/u);
});

test('incomplete or malformed output keeps the raw content and reports a warning', () => {
  const withoutMarkers = parseSkillDraftModelOutput('# 没有分隔符的输出\n\n只是普通文本。', { name: 'demo', language: 'zh-CN' });
  assert.equal(withoutMarkers.warning, 'incomplete_format');
  assert.match(withoutMarkers.skillMarkdown, /只是普通文本/u);
  assert.equal(withoutMarkers.openaiYaml, '');

  const missingYaml = parseSkillDraftModelOutput([
    '---SKILL_MD---',
    '---',
    'name: demo',
    'description: 演示技能。',
    '---',
    '',
    '# Demo',
    '',
    '## 目标',
    '做演示。',
    '---OPENAI_YAML---',
    '---END---'
  ].join('\n'), { name: 'demo', language: 'zh-CN' });
  assert.equal(missingYaml.warning, 'incomplete_format');
  assert.match(missingYaml.skillMarkdown, /name: demo/u);
  assert.equal(missingYaml.openaiYaml, '');

  const forbidden = parseSkillDraftModelOutput([
    '---SKILL_MD---',
    '---',
    'name: demo',
    'description: 演示技能。',
    '---',
    '',
    '# Demo',
    '---OPENAI_YAML---',
    'policy:',
    '  allow_implicit_invocation: true',
    '---END---'
  ].join('\n'), { name: 'demo', language: 'zh-CN' });
  assert.equal(forbidden.warning, 'incomplete_format');
  assert.match(forbidden.openaiYaml, /allow_implicit_invocation/u);
});

test('the bundled create-skill instructions load from the packaged Skill file', async () => {
  const body = await loadCreateSkillInstructions(vscode.Uri.file(repositoryRoot));
  assert.match(body, /## 目标/u);
  assert.match(body, /## 执行步骤/u);
  assert.match(body, /## 约束/u);
  assert.match(body, /---SKILL_MD---/u);
  assert.match(body, /---OPENAI_YAML---/u);
  assert.doesNotMatch(body, /^---\nname:/u, 'frontmatter is not part of the instruction body');

  const userPrompt = buildSkillDraftUserPrompt({ name: 'wechat-format', description: '排版公众号', language: 'zh-CN' });
  assert.match(userPrompt, /wechat-format/u);
  assert.match(userPrompt, /排版公众号/u);
});

test('create-skill is discovered as a built-in Skill next to gen-prompt', async () => {
  const codexHome = await import('node:fs/promises').then((fs) => fs.mkdtemp(path.join(os.tmpdir(), 'keepseek-createskill-')));
  try {
    const config = await loadSharedCodexConfig({ folders: [], codexHome: vscode.Uri.file(codexHome) });
    const discovery = new SkillDiscovery({
      extensionUri: vscode.Uri.file(repositoryRoot),
      includeAdminSkills: false,
      includeUserSkills: false
    });
    const manifests = await discovery.discover(config);
    const createSkill = manifests.find((manifest) => manifest.id === BUILTIN_CREATE_SKILL_ID);
    assert.ok(createSkill, 'create-skill built-in manifest exists');
    assert.equal(createSkill.source, 'builtin');
    assert.equal(createSkill.name, 'create-skill');
    assert.equal(createSkill.enabled, true);
    assert.equal(createSkill.unavailableReason, undefined);
    assert.equal(createSkill.skillUri.fsPath, path.join(repositoryRoot, 'resources', 'builtin-skills', 'create-skill', 'SKILL.md'));
  } finally {
    await import('node:fs/promises').then((fs) => fs.rm(codexHome, { recursive: true, force: true }));
  }
});
