import * as vscode from 'vscode';
import { localize, type KeepseekLanguage } from '../shared/i18n';
import { stringify } from 'yaml';
import { projectSkillsUri, userSkillsUri } from '../context/sharedConfigPaths';
import { SKILL_FILE_NAME } from './skillTypes';

export interface CreateSkillDraftInput {
  workspaceFolder?: vscode.WorkspaceFolder;
  /** Missing means the workspace scaffold inside a workspace folder. */
  scope?: 'workspace' | 'global';
  rawName: string;
  description: string;
  allowImplicit: boolean;
  /** Requirement text from the Create Skill dialog, embedded into SKILL.md. */
  requirement?: string;
  language: KeepseekLanguage;
}

export interface CreatedSkillDraft {
  normalizedName: string;
  targetUri: vscode.Uri;
  content: string;
  label: string;
  reason: string;
  files: Array<{ targetUri: vscode.Uri; content: string; label: string }>;
}

const VALID_SKILL_NAME_PATTERN = /^[a-z0-9_-]+$/u;

export class SkillCreator {
  public createDraft(input: CreateSkillDraftInput): CreatedSkillDraft {
    if (typeof input.allowImplicit !== 'boolean') throw new Error('Implicit invocation policy must be boolean / 隐式调用策略必须是布尔值');
    const normalizedName = normalizeSkillName(input.rawName, input.language);
    const description = normalizeDescription(input.description, input.language);
    const globalScope = input.scope === 'global';
    if (!globalScope && !input.workspaceFolder) {
      throw new Error(localize(input.language, 'createSkillWorkspaceRequired'));
    }
    const skillsRootUri = globalScope ? userSkillsUri() : projectSkillsUri(input.workspaceFolder!.uri);
    const labelRoot = globalScope ? '~/.agents/skills' : '.agents/skills';
    const targetUri = vscode.Uri.joinPath(skillsRootUri, normalizedName, SKILL_FILE_NAME);

    if (!isUriInside(skillsRootUri, targetUri)) {
      throw new Error(localize(input.language, 'createSkillInvalidPath'));
    }

    const label = `${labelRoot}/${normalizedName}/${SKILL_FILE_NAME}`;
    const content = renderSkillMarkdown({ name: normalizedName, description, requirement: normalizeRequirement(input.requirement) });
    const files = [{ targetUri, content, label }, {
      targetUri: vscode.Uri.joinPath(skillsRootUri, normalizedName, 'agents', 'openai.yaml'),
      content: stringify({ policy: { allow_implicit_invocation: input.allowImplicit } }),
      label: `${labelRoot}/${normalizedName}/agents/openai.yaml`
    }];
    return { normalizedName, targetUri, label, reason: localize(input.language, 'createSkillDraftReason'), content, files };

  }
}

export function normalizeSkillName(rawName: string, language: KeepseekLanguage): string {
  const trimmed = String(rawName ?? '').trim();
  if (!trimmed) {
    throw new Error(localize(language, 'createSkillNameRequired'));
  }
  if (hasControlCharacters(trimmed)) {
    throw new Error(localize(language, 'createSkillNameInvalidCharacters'));
  }
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    throw new Error(localize(language, 'createSkillNameInvalidPath'));
  }

  const normalized = trimmed
    .replace(/\s+/gu, '-')
    .replace(/-+/gu, '-')
    .toLowerCase();
  if (!normalized || normalized.length > 64 || !VALID_SKILL_NAME_PATTERN.test(normalized) || !/[a-z0-9]/u.test(normalized)) {
    throw new Error(localize(language, 'createSkillNameInvalidCharacters'));
  }
  return normalized;
}

function normalizeDescription(description: string, language: KeepseekLanguage): string {
  const normalized = String(description ?? '').replace(/\r\n?/gu, '\n').trim();
  if (!normalized || normalized.length > 1024) {
    throw new Error(localize(language, 'createSkillDescriptionRequired'));
  }
  if (hasControlCharacters(normalized.replace(/\n/gu, ''))) {
    throw new Error(localize(language, 'createSkillDescriptionInvalid'));
  }
  return normalized;
}

function normalizeRequirement(value: string | undefined): string {
  const normalized = String(value ?? '').replace(/\r\n?/gu, '\n').split('').filter(character => {
    const code = character.charCodeAt(0);
    return code === 10 || code === 9 || (code >= 32 && code !== 127);
  }).join('').trim();
  return normalized.slice(0, 4_000);
}

function renderSkillMarkdown(input: { name: string; description: string; requirement?: string }): string {
  const lines = [
    '---', stringify({ name: input.name, description: input.description }).trimEnd(), '---', '',
    `# ${input.name}`, '', '## When To Use', input.description, '', '## Instructions'
  ];
  if (input.requirement) lines.push(input.requirement, '');
  lines.push(
    '- Describe the repeatable workflow, required inputs and expected output.',
    '- Check relevant evidence and report results, limitations and unresolved questions.', ''
  );
  return lines.join('\n');
}

function isUriInside(rootUri: vscode.Uri, targetUri: vscode.Uri): boolean {
  const root = rootUri.toString().replace(/\/?$/u, '/');
  return targetUri.toString().startsWith(root);
}

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}
