import * as vscode from 'vscode';
import { inspectValidationSnapshot } from '../src/agent/tools/validationSnapshot';

/** Run: OUT-TEST_PROBE=1 node out-test/probe-validation-snapshot.js */
async function main() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    console.log('PROBE no workspace folder');
    return;
  }
  console.log('PROBE folder', folder.uri.toString());
  for (const script of ['compile', 'lint', 'test'] as const) {
    try {
      const snapshot = await inspectValidationSnapshot(folder, script, 'ask');
      console.log('PROBE ok', script, snapshot.argv.join(' '));
    } catch (error) {
      const detail = error as { code?: string; message?: string; stack?: string };
      console.log('PROBE fail', script, detail?.code ?? '', String(detail?.message ?? error));
    }
  }
}

void main();