import '../registerVscodeStub';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { inspectValidationSnapshot } from '../src/agent/tools/validationSnapshot';

async function main(): Promise<void> {
  const folder = {
    uri: vscode.Uri.file(path.resolve(__dirname, '..', '..')),
    name: 'keepseek',
    index: 0
  };
  console.log('PROBE folder', folder.uri.toString());
  for (const script of ['compile', 'lint', 'test'] as const) {
    try {
      const snapshot = await inspectValidationSnapshot(folder, script, 'ask');
      console.log('PROBE ok', script, snapshot.argv.join(' '));
    } catch (error) {
      const detail = error as { code?: string; message?: string };
      console.log('PROBE fail', script, detail?.code ?? '', String(detail?.message ?? error));
    }
  }
}

void main();