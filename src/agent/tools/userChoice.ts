import * as vscode from 'vscode';
import type { KeepseekLanguage } from '../../shared/i18n';

export interface AskChoicesInput {
  question: string;
  options: readonly string[];
  language: KeepseekLanguage;
  signal?: AbortSignal;
}

/** One read-only decision surface. Showing it never touches the workspace. */
export interface UserChoiceToolAdapter {
  askChoices(input: AskChoicesInput): Promise<string>;
}

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 6;

export class UserChoiceService implements UserChoiceToolAdapter {
  public async askChoices(input: AskChoicesInput): Promise<string> {
    const question = input.question.trim();
    // Duplicate labels would give the user two rows the answer cannot tell
    // apart, so the list is deduplicated before it is shown.
    const options = [...new Set(input.options.map(option => option.trim()).filter(Boolean))];
    if (!question || options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
      return JSON.stringify({
        ok: false,
        errorType: 'invalid_request',
        error: input.language === 'en'
          ? `Ask one question with ${MIN_OPTIONS}-${MAX_OPTIONS} distinct non-empty options.`
          : `需要 1 个问题与 ${MIN_OPTIONS}-${MAX_OPTIONS} 个互不相同的非空选项。`
      });
    }
    if (input.signal?.aborted) {
      return cancelled(input.language);
    }
    const picked = await this.pick(question, options, input.signal);
    return picked === undefined
      ? cancelled(input.language)
      : JSON.stringify({ ok: true, question, selected: [picked] });
  }

  /**
   * A list nobody can answer must not hold the run open, so an aborted run
   * settles the wait as a cancellation instead of awaiting it forever.
   */
  private async pick(question: string, options: readonly string[], signal?: AbortSignal): Promise<string | undefined> {
    const aborted = signal ? new Promise<undefined>((resolve) => {
      if (signal.aborted) {
        resolve(undefined);
        return;
      }
      signal.addEventListener('abort', () => resolve(undefined), { once: true });
    }) : undefined;
    const picked = await Promise.race([
      vscode.window.showQuickPick(options.map(label => ({ label })), {
        title: question,
        placeHolder: question,
        ignoreFocusOut: true
      }),
      ...(aborted ? [aborted] : [])
    ]);
    return picked?.label;
  }
}

function cancelled(language: KeepseekLanguage): string {
  return JSON.stringify({
    ok: false,
    errorType: 'cancelled',
    error: language === 'en'
      ? 'The user dismissed the list without choosing. Do not show the same list again; decide from the sources and record the assumption in the prompt.'
      : '用户关闭了列表并未选择。不要重复同一列表；按调查证据自行决定，并把该假设写进提示词。'
  });
}