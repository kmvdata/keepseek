import type { KeepseekLanguage } from '../shared/i18n';
import { normalizeSkillNameInput } from '../shared/skillName';
import { normalizeSkillDraftContent } from './skillDraftContent';
import { parseSkillFrontmatter } from './skillMetadata';

/** How a model response is split into the two editable drafts. The bundled
 * gen-skill Skill owns the generation rules; this module only transports and
 * validates what it returns. */
export type SkillDraftWarning = 'incomplete_format' | 'invalid_format';

export interface ParsedSkillDraftModelOutput {
  name: string;
  skillMarkdown: string;
  openaiYaml: string;
  warning?: SkillDraftWarning;
}

export function buildSkillDraftUserPrompt(input: { name?: string; description: string; language: KeepseekLanguage }): string {
  const name = input.name?.trim();
  if (input.language === 'en') {
    return [
      'Skill name (use exactly this kebab-case name):',
      name || '(no name was entered; derive a lowercase kebab-case name from the description)',
      '',
      'Skill description:',
      input.description.trim(),
      '',
      'Follow the system instructions and return exactly the delimited sections they require.'
    ].join('\n');
  }
  return [
    'Skill 名称（必须使用这个 kebab-case 名称）：',
    name || '（未填写名称；请根据描述推导一个小写 kebab-case 名称）',
    '',
    'Skill 描述：',
    input.description.trim(),
    '',
    '请严格遵循系统指令，并按其中约定的分隔符返回两部分内容。'
  ].join('\n');
}

/** Splits ``---SKILL_MD---`` / ``---OPENAI_YAML---`` output. Incomplete or
 * malformed responses keep the content that did arrive and report a warning so
 * the user can edit it instead of losing the model output. */
export function parseSkillDraftModelOutput(
  text: string,
  input: { name: string; language: KeepseekLanguage }
): ParsedSkillDraftModelOutput {
  const raw = stripOuterFence(normalizeLineEndings(String(text ?? '')).trim());
  const sections = splitSkillDraftSections(raw);
  let skillMarkdown = sections.skillMarkdown.trim();
  let openaiYaml = sections.openaiYaml.trim();
  let warning: SkillDraftWarning | undefined;

  if (!sections.hasSkillMarker && !sections.hasYamlMarker) {
    skillMarkdown = raw;
    openaiYaml = '';
    warning = 'incomplete_format';
  } else if (!skillMarkdown || !openaiYaml) {
    warning = 'incomplete_format';
  }

  const requestedName = input.name.trim();
  let nameSource = requestedName;
  if (!nameSource && skillMarkdown) {
    try { nameSource = parseSkillFrontmatter(skillMarkdown).name; }
    catch { /* the user can still edit the raw draft */ }
  }
  const checked = nameSource ? normalizeSkillNameInput(nameSource) : undefined;
  const name = checked?.ok ? checked.name : nameSource;

  if (!warning && checked?.ok) {
    try {
      const normalized = normalizeSkillDraftContent({
        name: checked.name, skillMarkdown, openaiYaml, language: input.language
      });
      return { name: checked.name, skillMarkdown: normalized.skillMarkdown, openaiYaml: normalized.openaiYaml };
    } catch {
      warning = 'invalid_format';
    }
  }

  return {
    name,
    skillMarkdown: ensureTrailingNewline(skillMarkdown),
    openaiYaml: ensureTrailingNewline(openaiYaml),
    ...(warning ? { warning } : {})
  };
}

interface SkillDraftSections {
  hasSkillMarker: boolean;
  hasYamlMarker: boolean;
  skillMarkdown: string;
  openaiYaml: string;
}

function splitSkillDraftSections(text: string): SkillDraftSections {
  const lines = text.split('\n');
  const preamble: string[] = [];
  const skillLines: string[] = [];
  const yamlLines: string[] = [];
  let mode: 'preamble' | 'skill' | 'yaml' | 'end' = 'preamble';
  let hasSkillMarker = false;
  let hasYamlMarker = false;
  for (const line of lines) {
    const marker = line.trim().toUpperCase();
    if (marker === '---SKILL_MD---') { hasSkillMarker = true; mode = 'skill'; continue; }
    if (marker === '---OPENAI_YAML---') { hasYamlMarker = true; mode = 'yaml'; continue; }
    if (marker === '---END---') { mode = 'end'; continue; }
    if (mode === 'preamble') preamble.push(line);
    else if (mode === 'skill') skillLines.push(line);
    else if (mode === 'yaml') yamlLines.push(line);
  }
  return {
    hasSkillMarker,
    hasYamlMarker,
    skillMarkdown: hasSkillMarker ? skillLines.join('\n') : preamble.join('\n'),
    openaiYaml: hasYamlMarker ? yamlLines.join('\n') : ''
  };
}

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/gu, '\n');
}

function stripOuterFence(value: string): string {
  const fenced = /^```[^\n]*\n([\s\S]*?)\n```$/u.exec(value);
  return fenced ? fenced[1].trim() : value;
}

function ensureTrailingNewline(value: string): string {
  return value ? (value.endsWith('\n') ? value : `${value}\n`) : '';
}
