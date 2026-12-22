/** Single authority for Skill names: the Create Skill dialog, the host submit
 * path, the directory name, the SKILL.md frontmatter name and the workspace
 * scaffold path guard all read this module. */
export const SKILL_NAME_MAX_LENGTH = 64;

/** Lowercase letters, digits, hyphen and underscore. Both `-` and `_` are legal. */
export const SKILL_NAME_PATTERN_SOURCE = '[a-z0-9_-]+';

export const SKILL_NAME_PATTERN = new RegExp(`^${SKILL_NAME_PATTERN_SOURCE}$`, 'u');

export type SkillNameErrorCode = 'required' | 'invalid_characters' | 'invalid_path' | 'too_long';

export type SkillNameCheck =
  | { ok: true; name: string }
  | { ok: false; code: SkillNameErrorCode };

export function hasSkillNameControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** The Create Skill field is often filled by copying a name that still carries
 * Markdown code ticks (`wechat-format` or ```wechat-format```). Strip surrounding
 * backticks and whitespace before any validation so every caller agrees. */
export function stripSkillNameCodeTicks(rawName: string): string {
  let value = String(rawName ?? '').trim();
  while (value.startsWith('`')) value = value.slice(1).trim();
  while (value.endsWith('`')) value = value.slice(0, -1).trim();
  return value;
}

/** Whitespace runs become hyphens, repeated hyphens collapse and ASCII case is
 * lowered. Underscores are preserved untouched. */
export function normalizeSkillNameInput(rawName: string): SkillNameCheck {
  const trimmed = stripSkillNameCodeTicks(rawName);
  if (!trimmed) return { ok: false, code: 'required' };
  if (hasSkillNameControlCharacters(trimmed)) return { ok: false, code: 'invalid_characters' };
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, code: 'invalid_path' };
  }
  const normalized = trimmed.replace(/\s+/gu, '-').replace(/-+/gu, '-').toLowerCase();
  if (normalized.length > SKILL_NAME_MAX_LENGTH) return { ok: false, code: 'too_long' };
  if (!normalized || !SKILL_NAME_PATTERN.test(normalized) || !/[a-z0-9]/u.test(normalized)) {
    return { ok: false, code: 'invalid_characters' };
  }
  return { ok: true, name: normalized };
}
