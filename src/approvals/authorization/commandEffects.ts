import type { DraftRunEffectAssessment, DraftRunSpec } from '../../shared/types';
import { analyzeCommandCapability } from './commandCapability';
import type { CommandScope } from './commandScope';

/** Display advice only. Authority comes from preflight + exact-operation grants.
 * A shell command has no argv model: its effects are reported as unknown by
 * design, and the card says so instead of inventing a read/write verdict. */
export function analyzeDraftRunEffects(spec: DraftRunSpec, scope?: Pick<CommandScope, 'semantics' | 'diagnostics'>): DraftRunEffectAssessment {
  if (spec.launch?.kind === 'shell') {
    return {
      version: 1,
      verdict: 'unknown',
      effects: ['shell_interpreter', 'unknown'],
      evidence: ['The command string is handed to the platform shell exactly as reviewed; static effects are unknown. / '
        + '命令按原样交给平台 shell 执行，静态效果未知。']
    };
  }
  const parsed = scope?.semantics ?? analyzeCommandCapability(spec).semantics;
  const reasons = scope?.diagnostics ?? parsed.reasons;
  const effects = [...parsed.effects];
  if (reasons.length) effects.push('unknown');
  const sensitive = effects.some(effect => !['workspace_read', 'unknown', 'long_running'].includes(effect));
  return {
    version: 1,
    verdict: sensitive ? 'mutating_or_sensitive' : reasons.length ? 'unknown' : 'likely_readonly',
    effects,
    evidence: [
      'Effects describe recognized argv roles; unknown scope does not mean detected writes. This is advisory, not a safety proof. / 效果来自已识别的参数用途；范围未知不表示检测到写入。',
      ...reasons.map(reason => reason.message)
    ]
  };
}