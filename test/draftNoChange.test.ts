import assert from 'node:assert/strict';
import { test } from 'node:test';
import './registerVscodeStub';
import * as vscode from 'vscode';
import { prepareTextPatch, TextPatchError } from '../src/draft/textPatch';
import { SafeFileEditor } from '../src/draft/safeFileEditor';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const limits = { maxPatchBytes: 1_048_576, maxHunks: 256, maxChangedBytes: 2_097_152, maxInlineBytes: 65_536 };

test('a no-op replacement is refused at draft creation instead of failing at apply', () => {
  const base = new TextEncoder().encode('fn main() {\n    println!("hi");\n}\n');
  assert.throws(() => prepareTextPatch({
    targetUri: 'file:///tmp/app.rs',
    baseBytes: base,
    edits: [{ search: '    println!("hi");\n', replace: '    println!("hi");\n' }],
    limits,
    normalizeReplacementEol: false
  }), (error: unknown) => error instanceof TextPatchError && error.code === 'no_change');
});

test('a real replacement is still accepted', () => {
  const base = new TextEncoder().encode('fn main() {}\n');
  const patch = prepareTextPatch({
    targetUri: 'file:///tmp/app.rs',
    baseBytes: base,
    edits: [{ search: 'fn main() {}\n', replace: 'fn main() { run(); }\n' }],
    limits,
    normalizeReplacementEol: false
  });
  assert.notEqual(patch.base.sha256, patch.result.sha256);
});

test('classifyCheckpoint reports base, not result, when a no-op draft leaves the file untouched', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'keepseek-noop-'));
  const filePath = path.join(directory, 'app.rs');
  const bytes = new TextEncoder().encode('fn main() {}\n');
  await fs.writeFile(filePath, bytes);
  const uri = vscode.Uri.file(filePath).toString();
  const sha256 = (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex');
  const editor = new SafeFileEditor();
  const state = await editor.classifyCheckpoint({
    version: 2,
    id: 'checkpoint-1', changeSetId: 'set-1', editId: 'edit-1', uri,
    label: 'app.rs', action: 'modify', draftKind: 'text_patch_v1',
    state: 'applying', operation: 'apply',
    originalExists: true, originalTextHash: sha256, originalSizeBytes: bytes.byteLength,
    hashMode: 'utf8_bytes',
    appliedExists: true, appliedTextHash: sha256, appliedSizeBytes: bytes.byteLength,
    createdAt: new Date().toISOString(), preparedAt: new Date().toISOString()
  });
  assert.equal(state, 'base');
  await fs.rm(directory, { recursive: true, force: true });
});
