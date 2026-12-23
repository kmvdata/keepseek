import * as vscode from 'vscode';
import { localize, type KeepseekLanguage } from '../shared/i18n';
import { stringify } from 'yaml';
import { projectSkillsUri, userSkillsUri } from '../context/sharedConfigPaths';
import { SKILL_FILE_NAME } from './skillTypes';
import { normalizeSkillNameInput, type SkillNameErrorCode } from '../shared/skillName';
import { EMPTY_SKILL_METADATA_YAML, normalizeSkillDraftContent } from './skillDraftContent';

export interface CreateSkillDraftInput {
  workspaceFolder?: vscode.WorkspaceFolder;
  /** Defaults to the workspace scaffold; `global` targets `~/.agents/skills`. */
  scope?: 'workspace' | 'global';
  rawName: string;
  description: string;
  language: KeepseekLanguage;
  /** Generated or hand-edited bodies. Missing fields keep the built-in template. */
  draftContent?: { skillMarkdown?: string; openaiYaml?: string };
}

export interface CreatedSkillDraft {
  normalizedName: string;
  targetUri: vscode.Uri;
  content: string;
  label: string;
  reason: string;
  files: Array<{ targetUri: vscode.Uri; content: string; label: string }>;
}

export class SkillCreator {
  public createDraft(input: CreateSkillDraftInput): CreatedSkillDraft {
    const normalizedName = normalizeSkillName(input.rawName, input.language);
    const description = normalizeDescription(input.description, input.language);
    const scope = input.scope === 'global' ? 'global' : 'workspace';
    let skillsRootUri: vscode.Uri;
    if (scope === 'global') {
      skillsRootUri = userSkillsUri();
    } else {
      if (!input.workspaceFolder) {
        throw new Error(localize(input.language, 'createSkillWorkspaceRequired'));
      }
      skillsRootUri = projectSkillsUri(input.workspaceFolder.uri);
    }
    const targetUri = vscode.Uri.joinPath(skillsRootUri, normalizedName, SKILL_FILE_NAME);

    if (!isUriInside(skillsRootUri, targetUri)) {
      throw new Error(localize(input.language, 'createSkillInvalidPath'));
    }

    const skillRootLabel = scope === 'global'
      ? `~/.agents/skills/${normalizedName}`
      : `.agents/skills/${normalizedName}`;
    const label = `${skillRootLabel}/${SKILL_FILE_NAME}`;
    const custom = input.draftContent;
    const wantsCustom = Boolean(custom?.skillMarkdown?.trim() || custom?.openaiYaml?.trim());
    const markdown = custom?.skillMarkdown?.trim() || renderSkillMarkdown({ name: normalizedName, description });
    const metadata = custom?.openaiYaml?.trim() || EMPTY_SKILL_METADATA_YAML;
    // A generated or edited body passes the same format gate as a hand-written Skill,
    // and never reintroduces the removed implicit-invocation policy.
    const validated = wantsCustom
      ? normalizeSkillDraftContent({ name: normalizedName, skillMarkdown: markdown, openaiYaml: metadata, language: input.language })
      : undefined;
    const content = validated?.skillMarkdown ?? markdown;
    const files = [{ targetUri, content, label }, {
      targetUri: vscode.Uri.joinPath(skillsRootUri, normalizedName, 'agents', 'openai.yaml'),
      content: validated?.openaiYaml ?? metadata,
      label: `${skillRootLabel}/agents/openai.yaml`
    }];
    return { normalizedName, targetUri, label, reason: localize(input.language, 'createSkillDraftReason'), content, files };
  }
}

export function normalizeSkillName(rawName: string, language: KeepseekLanguage): string {
  const checked = normalizeSkillNameInput(rawName);
  if (checked.ok) {
    return checked.name;
  }
  throw new Error(localize(language, nameErrorKey(checked.code)));
}

function nameErrorKey(code: SkillNameErrorCode): string {
  switch (code) {
    case 'required': return 'createSkillNameRequired';
    case 'invalid_path': return 'createSkillNameInvalidPath';
    case 'too_long': return 'createSkillNameTooLong';
    case 'invalid_characters': return 'createSkillNameInvalidCharacters';
  }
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

function renderSkillMarkdown(input: { name: string; description: string }): string {
  return [
    '---', stringify({ name: input.name, description: input.description }).trimEnd(), '---', '',
    `# ${input.name}`, '', '## When To Use', input.description, '', '## Instructions',
    '- Describe the repeatable workflow, required inputs and expected output.',
    '- Check relevant evidence and report results, limitations and unresolved questions.', ''
  ].join('\n');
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
