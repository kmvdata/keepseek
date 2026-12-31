import { composeWebviewFragments, INPUT_SCRIPT_FRAGMENTS } from './composition';
import { usageTelemetryStateFragment } from './dialogs/usageTelemetry/script';

/** Compatibility entry point; feature code is assembled in composition.ts. */
export function getInputScript(): string {
  // The telemetry state fragment lands right after its own declaration fragment,
  // so every later usage-telemetry fragment (open/close/bindings/public API)
  // still runs after that state exists. Later fragments register listeners only;
  // they never read the state while binding.
  const fragments = [...INPUT_SCRIPT_FRAGMENTS];
  const declarationIndex = fragments.findIndex((fragment) => fragment.id === 'dialogs.usage-telemetry.declaration');
  if (declarationIndex >= 0 && !fragments.some((fragment) => fragment.id === usageTelemetryStateFragment.id)) {
    fragments.splice(declarationIndex + 1, 0, usageTelemetryStateFragment);
  }
  return `\n${composeWebviewFragments(fragments)}`;
}
