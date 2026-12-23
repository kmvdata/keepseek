import type { KeepseekLanguage } from '../shared/i18n';
import { normalizeSkillNameInput } from '../shared/skillName';
import { normalizeSkillDraftContent } from './skillDraftContent';
import { parseSkillFrontmatter, parseSkillMetadata } from './skillMetadata';

/** The Create Skill dialog's Description field doubles as the one-line Skill
 * summary after model auto-fill, so it is rewritten to at most this many
 * characters. */
export const SKILL_DRAFT_DESCRIPTION_MAX_CHARS = 64;

/** A Create Skill request is one bounded dialog action, so it must fail with a
 * readable error instead of holding the dialog in "waiting for the server" for
 * the whole main-request timeout. Idle means no bytes at all: the response
 * header wait and a stalled stream are covered by the same bound. */
export const SKILL_DRAFT_STREAM_IDLE_TIMEOUT_MS = 90_000;
/** Hard ceiling on the whole generation, even while keep-alive bytes arrive. */
export const SKILL_DRAFT_REQUEST_TIMEOUT_CAP_MS = 300_000;
/** One deadline for the dialog action as a whole: the stages before the physical
 * request (source resolution, reference expansion, budget admission) share it
 * with the request itself, so nothing in this flow inherits the hour-long main
 * request timeout. */
export const SKILL_DRAFT_TOTAL_TIMEOUT_MS = SKILL_DRAFT_REQUEST_TIMEOUT_CAP_MS;
/** Bound for the local stages before the physical request (model source
 * resolution and reference expansion). They already share the dialog's overall
 * deadline; this cap keeps a stalled local read from consuming all of it. */
export const SKILL_DRAFT_PRE_REQUEST_TIMEOUT_MS = 20_000;
/** Interval for republishing the current phase with fresh activity stamps: the
 * panel needs live timestamps to tell a silent connection from a heartbeat. */
export const SKILL_DRAFT_ACTIVITY_HEARTBEAT_MS = 5_000;

/** How a model response is split into the two editable drafts. The bundled
 * create-skill Skill owns the generation rules; this module only transports and
 * validates what it returns. */
export type SkillDraftWarning = 'incomplete_format' | 'invalid_format';

export interface ParsedSkillDraftModelOutput {
  name: string;
  description: string;
  skillMarkdown: string;
  openaiYaml: string;
  warning?: SkillDraftWarning;
}
export function buildSkillDraftUserPrompt(input: {
  name?: string;
  description: string;
  language: KeepseekLanguage;
  scope?: 'workspace' | 'global';
}): string {
  const name = input.name?.trim();
  const scope = input.scope === 'global' ? 'global' : 'workspace';
  if (input.language === 'en') {
    return [
      'Skill name (use exactly this kebab-case name):',
      name || '(no name was entered; derive a lowercase kebab-case name from the description)',
      '',
      'Skill scope:',
      scope === 'global'
        ? 'global — the host writes ~/.agents/skills/<name>/SKILL.md and ~/.agents/skills/<name>/agents/openai.yaml'
        : 'workspace — the host writes .agents/skills/<name>/SKILL.md and .agents/skills/<name>/agents/openai.yaml',
      '',
      'Skill description:',
      input.description.trim(),
      '',
      'Do not output machine-specific absolute paths. Follow the system instructions and return exactly the delimited sections they require.'
    ].join('\n');
  }
  return [
    'Skill 名称（必须使用这个 kebab-case 名称）：',
    name || '（未填写名称；请根据描述推导一个小写 kebab-case 名称）',
    '',
    'Skill 作用域：',
    scope === 'global'
      ? 'global（全局）— 宿主写入 ~/.agents/skills/<name>/SKILL.md 与 ~/.agents/skills/<name>/agents/openai.yaml'
      : 'workspace（工作区）— 宿主写入 .agents/skills/<name>/SKILL.md 与 .agents/skills/<name>/agents/openai.yaml',
    '',
    'Skill 描述：',
    input.description.trim(),
    '',
    '不要输出机器相关的绝对路径。请严格遵循系统指令，并按其中约定的分隔符返回各部分内容。'
  ].join('\n');
}

/** Splits ``---SKILL_MD---`` / ``---OPENAI_YAML---`` / ``---DESCRIPTION---``
 * output. Incomplete or malformed responses keep the content that did arrive
 * and report a warning so the user can edit it instead of losing the model
 * output. */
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
      const description = resolveSkillDraftDescription(sections.description, normalized.skillMarkdown, normalized.openaiYaml);
      return { name: checked.name, description, skillMarkdown: normalized.skillMarkdown, openaiYaml: normalized.openaiYaml };
    } catch {
      warning = 'invalid_format';
    }
  }

  return {
    name,
    description: resolveSkillDraftDescription(sections.description, skillMarkdown, openaiYaml),
    skillMarkdown: ensureTrailingNewline(skillMarkdown),
    openaiYaml: ensureTrailingNewline(openaiYaml),
    ...(warning ? { warning } : {})
  };
}

/** The Create Skill dialog reuses its Description field as the one-line hint,
 * so it must stay within 64 characters. A model-sent summary wins; otherwise
 * fall back to the frontmatter description or the openai.yaml short one. */
function resolveSkillDraftDescription(explicit: string, skillMarkdown: string, openaiYaml: string): string {
  const direct = normalizeSkillDraftDescription(explicit);
  if (direct) return direct;
  try {
    const fallback = normalizeSkillDraftDescription(parseSkillFrontmatter(skillMarkdown).description);
    if (fallback) return fallback;
  } catch { /* an incomplete draft still exposes the short description below */ }
  try {
    const description = parseSkillMetadata(openaiYaml);
    const fallback = normalizeSkillDraftDescription(description.shortDescription?.default ?? description.interface?.short_description ?? '');
    if (fallback) return fallback;
  } catch { /* the user can still edit the raw draft */ }
  return '';
}

function normalizeSkillDraftDescription(value: string): string {
  const collapsed = String(value ?? '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(collapsed);
  if (chars.length <= SKILL_DRAFT_DESCRIPTION_MAX_CHARS) return collapsed;
  return `${chars.slice(0, SKILL_DRAFT_DESCRIPTION_MAX_CHARS - 1).join('').trimEnd()}…`;
}

interface SkillDraftSections {
  hasSkillMarker: boolean;
  hasYamlMarker: boolean;
  skillMarkdown: string;
  openaiYaml: string;
  description: string;
}

function splitSkillDraftSections(text: string): SkillDraftSections {
  const lines = text.split('\n');
  const preamble: string[] = [];
  const skillLines: string[] = [];
  const yamlLines: string[] = [];
  const descriptionLines: string[] = [];
  let mode: 'preamble' | 'skill' | 'yaml' | 'description' | 'end' = 'preamble';
  let hasSkillMarker = false;
  let hasYamlMarker = false;
  for (const line of lines) {
    const marker = line.trim().toUpperCase();
    if (marker === '---SKILL_MD---') { hasSkillMarker = true; mode = 'skill'; continue; }
    if (marker === '---OPENAI_YAML---') { hasYamlMarker = true; mode = 'yaml'; continue; }
    if (marker === '---DESCRIPTION---') { mode = 'description'; continue; }
    if (marker === '---END---') { mode = 'end'; continue; }
    if (mode === 'preamble') preamble.push(line);
    else if (mode === 'skill') skillLines.push(line);
    else if (mode === 'yaml') yamlLines.push(line);
    else if (mode === 'description') descriptionLines.push(line);
  }
  return {
    hasSkillMarker,
    hasYamlMarker,
    skillMarkdown: hasSkillMarker ? skillLines.join('\n') : preamble.join('\n'),
    openaiYaml: hasYamlMarker ? yamlLines.join('\n') : '',
    description: descriptionLines.join(' ')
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
