import * as vscode from 'vscode';
import type { ActivatedSkill, SkillSource } from '../shared/types';
import type { CodexPluginInstallation } from './codexPluginDiscovery';
import type { CodexPluginCapability } from './codexPluginResources';
import type { LocalizedShortDescription } from './skillMetadata';

export { type ActivatedSkill, type SkillSource, type LocalizedShortDescription };

export interface SkillManifest {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  sourceLabel: string;
  rootUri: vscode.Uri;
  skillUri: vscode.Uri;
  enabled: boolean;
  hasReferences: boolean;
  hasAssets: boolean;
  hasScripts: boolean;
  runAs?: 'subagent';
  subagentProfile?: {
    id: string;
    tools?: string[];
    maxSteps?: number;
    timeoutMs?: number;
    canDelegate?: boolean;
    resultMaxChars?: number;
  };
  interface?: Record<string, string>;
  /** Localized hint for the Skill list; display_name/default_prompt stay single-valued. */
  shortDescription?: LocalizedShortDescription;
  dependencies?: Array<{ type: string; value: string; description?: string }>;
  policySource?: string;
  unavailableReason?: string;
  /** Internal cache identity; omitted from the Webview projection. */
  contentFingerprint?: string;
  physicalUri?: string;
  documentHash?: string;
  metadataHash?: string;
  readBoundaryUri?: string;
  pluginInstallation?: CodexPluginInstallation;
  pluginQualifiedName?: string;
  pluginSelectionStamp?: string;
  pluginCapability?: CodexPluginCapability;
}

export interface SkillManifestView {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  sourceLabel: string;
  rootUri: string;
  rootPath: string;
  skillUri: string;
  skillPath: string;
  enabled: boolean;
  hasReferences: boolean;
  hasAssets: boolean;
  hasScripts: boolean;
  runAs?: 'subagent';
  subagentProfile?: SkillManifest['subagentProfile'];
  interface?: Record<string, string>;
  shortDescription?: LocalizedShortDescription;
  dependencies?: Array<{ type: string; value: string; description?: string }>;
  policySource?: string;
  unavailableReason?: string;
  active?: boolean;
  loadError?: string;
  workspaceDefault?: boolean;
  plugin?: {
    name: string;
    version: string;
    marketplace: string;
    source: CodexPluginInstallation['source'];
    qualifiedName: string;
    selectionStamp?: string;
    capabilityStatus: CodexPluginCapability['status'];
    capabilityDetails?: Array<{ en: string; zh: string; status: 'available' | 'missing' | 'unverified' }>;
  };
}

export interface SkillStateView {
  workspaceTrusted: boolean;
  scopeUri?: string;
  diagnostics?: string[];
  configSummary?: { projectDocMaxBytes: number; fallbackFilenames: string[]; origins: Record<string, string>; fingerprint: string };
  items: SkillManifestView[];
  activeSkillIds: string[];
  workspaceDefaultSkillIds: string[];
}

export const SKILL_FILE_NAME = 'SKILL.md';
export const BUILTIN_GEN_PROMPT_NAME = 'gen-prompt';
export const BUILTIN_GEN_PROMPT_ID = 'builtin:gen-prompt';
export const BUILTIN_CREATE_SKILL_NAME = 'create-skill';
export const BUILTIN_CREATE_SKILL_ID = 'builtin:create-skill';
export const BUILTIN_SKILL_NAMES = [BUILTIN_GEN_PROMPT_NAME, BUILTIN_CREATE_SKILL_NAME] as const;

export function builtinSkillIdForName(name: string): string {
  return `builtin:${name}`;
}

export function isBuiltinSkill(skill: Pick<SkillManifest, 'source'>): boolean {
  return skill.source === 'builtin';
}

export function isBuiltinGenPrompt(skill: Pick<SkillManifest, 'id' | 'source'>): boolean {
  return skill.source === 'builtin' && skill.id === BUILTIN_GEN_PROMPT_ID;
}

export function isBuiltinCreateSkill(skill: Pick<SkillManifest, 'id' | 'source'>): boolean {
  return skill.source === 'builtin' && skill.id === BUILTIN_CREATE_SKILL_ID;
}

export function createSkillId(source: SkillSource, rootUri: vscode.Uri): string {
  return `${source}:${encodeURIComponent(rootUri.toString())}`;
}

export function toActivatedSkill(manifest: SkillManifest, content: string): ActivatedSkill {
  return {
    id: manifest.id,
    name: manifest.name,
    source: manifest.source,
    rootUri: manifest.rootUri.toString(),
    skillUri: manifest.skillUri.toString(),
    content,
    description: manifest.description,
    hasScripts: manifest.hasScripts,
    runAs: manifest.runAs,
    subagentProfile: manifest.subagentProfile
      ? { ...manifest.subagentProfile, tools: manifest.subagentProfile.tools ? [...manifest.subagentProfile.tools] : undefined }
      : undefined,
    loadedResourceUris: [manifest.skillUri.toString()]
  };
}

export function toSkillManifestView(
  manifest: SkillManifest,
  options: { active?: boolean; loadError?: string; workspaceDefault?: boolean } = {}
): SkillManifestView {
  return {
    id: manifest.id,
    name: manifest.name,
    description: manifest.description,
    source: manifest.source,
    sourceLabel: manifest.sourceLabel,
    rootUri: manifest.rootUri.toString(),
    rootPath: getUriDisplayPath(manifest.rootUri),
    skillUri: manifest.skillUri.toString(),
    skillPath: getUriDisplayPath(manifest.skillUri),
    enabled: manifest.enabled,
    hasReferences: manifest.hasReferences,
    hasAssets: manifest.hasAssets,
    hasScripts: manifest.hasScripts,
    runAs: manifest.runAs,
    subagentProfile: manifest.subagentProfile
      ? { ...manifest.subagentProfile, tools: manifest.subagentProfile.tools ? [...manifest.subagentProfile.tools] : undefined }
      : undefined,
    interface: manifest.interface,
    shortDescription: manifest.shortDescription,
    dependencies: manifest.dependencies,
    policySource: manifest.policySource,
    unavailableReason: manifest.unavailableReason,
    active: options.active,
    loadError: options.loadError,
    workspaceDefault: options.workspaceDefault,
    plugin: manifest.pluginInstallation && manifest.pluginQualifiedName ? {
      name: manifest.pluginInstallation.name,
      version: manifest.pluginInstallation.version,
      marketplace: manifest.pluginInstallation.marketplace,
      source: manifest.pluginInstallation.source,
      qualifiedName: manifest.pluginQualifiedName,
      selectionStamp: manifest.pluginSelectionStamp,
      capabilityStatus: manifest.pluginCapability?.status ?? 'unverified',
      capabilityDetails: manifest.pluginCapability?.requirements.map(requirement => ({ ...requirement.label, status: requirement.status }))
    } : undefined
  };
}

function getUriDisplayPath(uri: vscode.Uri): string {
  return uri.scheme === 'file' ? uri.fsPath : uri.toString();
}
