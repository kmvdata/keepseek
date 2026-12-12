import { KEEPSEEK_CONFIGURATION_NAMESPACE } from './identity';
import type { KeepseekLanguage } from './i18n';

/** A stale installed manifest cannot be repaired by writing an unregistered key. */
export function withConfigurationRegistrationHelp(error: unknown, language: KeepseekLanguage): unknown {
  const message = error instanceof Error ? error.message : String(error);
  if (!message.includes(`${KEEPSEEK_CONFIGURATION_NAMESPACE}.`)
    || !message.includes('not a registered configuration')) return error;
  const help = language === 'en'
    ? 'VS Code has not registered the current KeepSeek settings. Run Developer: Reload Window. If this persists, reinstall the current KeepSeek VSIX and fully restart VS Code.'
    : 'VS Code 尚未注册当前 KeepSeek 配置。请运行“开发人员: 重新加载窗口”；如仍报错，请重新安装当前 KeepSeek VSIX，并完全退出后重新打开 VS Code。';
  return new Error(`${help}\n${message}`, { cause: error });
}

/**
 * Report only registration identities, never configuration/account values.
 *
 * The main model and the thinking / effort / compact threshold are session state
 * now, so there is no selection key to look for: this attests that the packaged
 * manifest still declares the runtime namespace and how many keys it carries.
 */
export function getConfigurationRegistrationDiagnostics(packageJson: unknown) {
  const manifest = packageJson as { contributes?: { configuration?: unknown } } | undefined;
  const contribution = manifest?.contributes?.configuration;
  const nodes = Array.isArray(contribution) ? contribution : [contribution];
  const declaredKeys = nodes.flatMap(node => {
    const properties = (node as { properties?: Record<string, unknown> } | undefined)?.properties;
    return properties
      ? Object.keys(properties).filter(key => key.startsWith(`${KEEPSEEK_CONFIGURATION_NAMESPACE}.`))
      : [];
  });
  return { namespace: KEEPSEEK_CONFIGURATION_NAMESPACE, declaredKeyCount: declaredKeys.length };
}