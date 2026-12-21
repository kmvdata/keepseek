import { localize, type KeepseekLanguage } from '../shared/i18n';
import { hasSkillNameControlCharacters } from '../shared/skillName';
import { parseSafeYaml, parseSkillFrontmatter, parseSkillMetadata } from './skillMetadata';

/** Metadata file written with a newly created Skill. No invocation policy is
 * stored: Skills are activated only by an explicit user action. */
export const EMPTY_SKILL_METADATA_YAML = '{}\n';

/** Keys of the removed implicit-invocation feature. They are never written; a
 * legacy file that still carries them stays loadable because reading ignores
 * unknown metadata. */
export const SKILL_METADATA_FORBIDDEN_KEYS = [
  'policy',
  'allow_implicit_invocation',
  'allowImplicitInvocation',
  'implicit_invocation',
  'implicitInvocation',
  'disable-model-invocation',
  'disable_model_invocation'
] as const;

const FORBIDDEN_FIELD_TEXT = /allow[_-]?implicit[_-]?invocation|implicit[_-]?invocation|disable[_-]?model[_-]?invocation/iu;
const ALLOWED_METADATA_KEYS = new Set(['interface', 'dependencies']);

export interface SkillDraftContentInput {
  /** Normalized Skill name; the directory, frontmatter name and metadata agree. */
  name: string;
  skillMarkdown: string;
  openaiYaml: string;
  language: KeepseekLanguage;
}

/** Validates a generated or hand-edited draft against the current Skill format
 * before it may become a pending DraftEdit. */
export function normalizeSkillDraftContent(input: SkillDraftContentInput): { skillMarkdown: string; openaiYaml: string } {
  const language = input.language;
  const markdown = String(input.skillMarkdown ?? '').replace(/\r\n?/gu, '\n').trim();
  if (!markdown) throw new Error(localize(language, 'skillDraftEmpty'));
  const yamlText = String(input.openaiYaml ?? '').replace(/\r\n?/gu, '\n').trim() || EMPTY_SKILL_METADATA_YAML.trim();
  if (FORBIDDEN_FIELD_TEXT.test(markdown) || FORBIDDEN_FIELD_TEXT.test(yamlText)) {
    throw new Error(localize(language, 'skillDraftForbiddenField'));
  }
  let parsed: ReturnType<typeof parseSkillFrontmatter>;
  try { parsed = parseSkillFrontmatter(markdown); }
  catch { throw new Error(localize(language, 'skillDraftInvalidFormat')); }
  if (parsed.name !== input.name) throw new Error(localize(language, 'skillDraftNameMismatch'));
  if (hasSkillNameControlCharacters(parsed.description.replace(/\n/gu, ''))) {
    throw new Error(localize(language, 'skillDraftInvalidFormat'));
  }
  const body = markdown.replace(/^\uFEFF?---\n[\s\S]*?\n---(?:\n|$)/u, '').trim();
  if (!body) throw new Error(localize(language, 'skillDraftInvalidFormat'));
  let metadata: Record<string, unknown>;
  try { metadata = parseSafeYaml(yamlText); }
  catch { throw new Error(localize(language, 'skillDraftInvalidFormat')); }
  for (const key of Object.keys(metadata)) {
    if (!ALLOWED_METADATA_KEYS.has(key)) throw new Error(localize(language, 'skillDraftInvalidFormat'));
  }
  try { parseSkillMetadata(yamlText); }
  catch { throw new Error(localize(language, 'skillDraftInvalidFormat')); }
  return {
    skillMarkdown: markdown.endsWith('\n') ? markdown : `${markdown}\n`,
    openaiYaml: `${yamlText}\n`
  };
}
