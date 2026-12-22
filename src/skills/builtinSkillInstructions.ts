import * as vscode from 'vscode';
import { assertRealPathInside, canonicalUri, readSharedText } from '../context/sharedConfigPaths';
import { getConfiguredMaxFileBytes } from '../shared/config';
import { parseSkillFrontmatter } from './skillMetadata';
import { BUILTIN_CREATE_SKILL_NAME } from './skillTypes';

const FRONTMATTER_PATTERN = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;

/** Reads the bundled create-skill instruction body from the current installation.
 * Editing resources/builtin-skills/create-skill/SKILL.md therefore changes the draft
 * contract without touching interface code. */
export async function loadCreateSkillInstructions(extensionUri: vscode.Uri): Promise<string> {
  const installation = await canonicalUri(extensionUri);
  const root = vscode.Uri.joinPath(installation, 'resources', 'builtin-skills', BUILTIN_CREATE_SKILL_NAME);
  const boundary = await assertRealPathInside(root, [installation]);
  if (boundary.toString() !== root.toString()) throw new Error('Unexpected built-in Skill location');
  const skillUri = vscode.Uri.joinPath(root, 'SKILL.md');
  const content = await readSharedText(skillUri, [boundary], getConfiguredMaxFileBytes());
  if (content === undefined) throw new Error('Built-in create-skill instructions unavailable');
  const parsed = parseSkillFrontmatter(content);
  if (parsed.name !== BUILTIN_CREATE_SKILL_NAME || parsed.runAs) throw new Error('Invalid built-in Skill identity or policy');
  const body = content.replace(FRONTMATTER_PATTERN, '').trim();
  if (!body) throw new Error('Built-in create-skill instructions are empty');
  return body;
}
