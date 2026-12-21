import type { SkillActivationInfo, SkillActivationSource } from '../shared/types';
import { normalizeUri } from '../agent/projectInstructions';
import { isBuiltinGenPrompt, type SkillManifest } from './skillTypes';
import { isCodexPluginSkill, isCodexPluginSkillsEnabled } from './codexPluginSupport';

export interface SkillActivationDecision {
  manifest: SkillManifest;
  activation: SkillActivationInfo;
}

export interface SkillActivationSkip {
  id: string;
  name: string;
  skillUri: string;
  reason: 'disabled' | 'workspace_untrusted' | 'duplicate_uri' | 'load_failed';
  keptId?: string;
}

export interface SkillActivationResolution {
  activated: SkillActivationDecision[];
  skipped: SkillActivationSkip[];
}

export interface SkillActivationResolverInput {
  manifests: readonly SkillManifest[];
  explicitSkillIds?: readonly string[];
  sessionSkillIds?: readonly string[];
  workspaceDefaultSkillIds?: readonly string[];
  workspaceTrusted: boolean;
}

interface RankedCandidate extends SkillActivationDecision {
  activationRank: number;
  sourceRank: number;
  discoveryIndex: number;
}

const WORKSPACE_SKILL_SOURCES = new Set(['workspace', 'agentsWorkspace']);

/** A Skill becomes active only when the user selects it for this request, enables
 * it for the session or configured it as a workspace default. There is no
 * automatic activation path and no prompt matching. */
export class SkillActivationResolver {
  public resolve(input: SkillActivationResolverInput): SkillActivationResolution {
    const byId = new Map(input.manifests.map((manifest, index) => [manifest.id, { manifest, index }]));
    const candidates: RankedCandidate[] = [];
    const skipped: SkillActivationSkip[] = [];
    const claimedIds = new Set<string>();

    this.addRequestedCandidates(candidates, claimedIds, skipped, byId, input.explicitSkillIds, 'explicit', input);
    this.addRequestedCandidates(candidates, claimedIds, skipped, byId, input.sessionSkillIds, 'session', input);
    this.addRequestedCandidates(candidates, claimedIds, skipped, byId, input.workspaceDefaultSkillIds, 'workspace-default', input);

    candidates.sort(compareCandidates);
    const activated: SkillActivationDecision[] = [];
    const seenUris = new Map<string, string>();
    for (const candidate of candidates) {
      const uriKey = candidate.manifest.physicalUri ?? normalizeUri(candidate.manifest.skillUri);
      const duplicateUri = seenUris.get(uriKey);
      if (duplicateUri) {
        skipped.push(createSkip(candidate.manifest, 'duplicate_uri', duplicateUri));
        continue;
      }
      seenUris.set(uriKey, candidate.manifest.id);
      activated.push({ manifest: candidate.manifest, activation: candidate.activation });
    }

    return { activated, skipped };
  }

  private addRequestedCandidates(
    candidates: RankedCandidate[],
    claimedIds: Set<string>,
    skipped: SkillActivationSkip[],
    byId: Map<string, { manifest: SkillManifest; index: number }>,
    ids: readonly string[] | undefined,
    source: SkillActivationSource,
    input: SkillActivationResolverInput
  ): void {
    for (const id of uniqueIds(ids)) {
      if (claimedIds.has(id)) {
        continue;
      }
      claimedIds.add(id);
      const found = byId.get(id);
      if (!found) {
        continue;
      }
      if (source !== 'explicit' && (found.manifest.pluginInstallation || isBuiltinGenPrompt(found.manifest))) continue;
      if (!canActivate(found.manifest, input.workspaceTrusted)) {
        skipped.push(createSkip(found.manifest, getUnavailableReason(found.manifest, input.workspaceTrusted)));
        continue;
      }
      candidates.push(createCandidate(
        found.manifest,
        found.index,
        source,
        getActivationReason(source)
      ));
    }
  }
}

function createCandidate(
  manifest: SkillManifest,
  discoveryIndex: number,
  source: SkillActivationSource,
  reason: string
): RankedCandidate {
  return {
    manifest,
    activation: { source, reason },
    activationRank: getActivationRank(source),
    sourceRank: WORKSPACE_SKILL_SOURCES.has(manifest.source) ? 0 : 1,
    discoveryIndex
  };
}

function compareCandidates(left: RankedCandidate, right: RankedCandidate): number {
  return left.activationRank - right.activationRank
    || left.sourceRank - right.sourceRank
    || left.discoveryIndex - right.discoveryIndex
    || left.manifest.name.localeCompare(right.manifest.name, undefined, { sensitivity: 'base' });
}

function getActivationRank(source: SkillActivationSource): number {
  switch (source) {
    case 'explicit': return 0;
    case 'session': return 1;
    case 'workspace-default': return 2;
  }
}

function getActivationReason(source: SkillActivationSource): string {
  switch (source) {
    case 'explicit': return 'Selected for the current user request.';
    case 'session': return 'Already enabled in the current chat session.';
    case 'workspace-default': return 'Configured as a default Skill for this workspace.';
  }
}

function canActivate(manifest: SkillManifest, workspaceTrusted: boolean): boolean {
  return manifest.enabled
    && (isCodexPluginSkillsEnabled() || !isCodexPluginSkill(manifest))
    && !manifest.unavailableReason
    && (workspaceTrusted || (!manifest.pluginInstallation && !WORKSPACE_SKILL_SOURCES.has(manifest.source)));
}

function getUnavailableReason(
  manifest: SkillManifest,
  workspaceTrusted: boolean
): SkillActivationSkip['reason'] {
  return !workspaceTrusted && (manifest.pluginInstallation || WORKSPACE_SKILL_SOURCES.has(manifest.source))
    ? 'workspace_untrusted'
    : 'disabled';
}

function createSkip(
  manifest: SkillManifest,
  reason: SkillActivationSkip['reason'],
  keptId?: string
): SkillActivationSkip {
  return {
    id: manifest.id,
    name: manifest.name,
    skillUri: manifest.skillUri.toString(),
    reason,
    keptId
  };
}

function uniqueIds(ids: readonly string[] | undefined): string[] {
  return Array.from(new Set((ids ?? []).map((id) => id.trim()).filter(Boolean)));
}
