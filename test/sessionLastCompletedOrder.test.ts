import './registerVscodeStub';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { getScript } from '../src/webview/script';
import { getStyles } from '../src/webview/styles';
import { WEBVIEW_TRANSLATIONS } from '../src/shared/i18n';
import { deriveSessionLastCompletedAt } from '../src/sessions/sessionActivity';
import { GlobalSessionStorage } from '../src/sessions/globalSessionStorage';
import type { ChatSession } from '../src/shared/types';
import * as vscode from './stubs/vscode';

const A = '2024-03-01T00:00:00.000Z';
const B = '2024-03-01T00:05:00.000Z';
const C = '2024-03-01T00:20:00.000Z';
const ENDED = '2024-03-01T00:09:00.000Z';

function sessionWith(messages: unknown[]): ChatSession {
  return {
    id: 's', title: 't', createdAt: A, updatedAt: B, messageCount: messages.length,
    workspaceKey: 'k', workspaceName: 'n', isFavorite: false, messages
  } as unknown as ChatSession;
}

/** The order key must come from a finished round, never from streaming churn. */
test('last completed only accepts evidence of a finished round', () => {
  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: 'done', createdAt: B, runDetails: { endedAt: ENDED } }
  ])), ENDED, 'runDetails.endedAt is the moment the task really ended');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: 'done', createdAt: B, runCheckpoint: { status: 'completed', updatedAt: ENDED } }
  ])), ENDED, 'without run details only a completed checkpoint attests the end');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: '', createdAt: B, isStreaming: true, runCheckpoint: { status: 'running', updatedAt: C } }
  ])), A, 'a streaming turn is skipped, so the row keeps the send that started it');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([])), '', 'no evidence invents no time');
  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'a0', role: 'assistant', content: 'stopped', createdAt: B }
  ])), B, 'a finished round without an end record falls back to its own timestamp');
});

/** The switch belongs to the trailing cluster and must not repeat the history clock. */
test('the order switch sits in the trailing group with a sort glyph', () => {
  const script = getScript();
  assert.doesNotThrow(() => new Function(script), 'the generated webview script must compile');
  assert.equal(script.split('function compareSessionsByLastCompleted(').length - 1, 1, 'the second comparator is declared once');
  assert.match(script, /sessions\.sort\(sessionLastCompletedOrder \? compareSessionsByLastCompleted : compareSessionsByCreation\);/u);
  assert.ok(script.includes('controls.append(rangeSelect);'), 'the range dropdown keeps the leading edge alone');
  assert.ok(!script.includes('controls.append(orderButton, rangeSelect);'), 'the order switch left the leading edge');

  const tail = script.slice(script.indexOf("trailingControls.className = 'session-menu-controls-tail';"), script.indexOf('sessionMenu.append(controls);'));
  assert.ok(tail.indexOf('trailingControls.append(orderButton);') >= 0, 'the order switch is part of the trailing group');
  assert.ok(tail.indexOf('trailingControls.append(orderButton);') < tail.indexOf('trailingControls.append(withRunOnlyButton);'), 'the order switch leads the group and precedes the has-run switch');

  const glyphStart = script.indexOf('orderButton.innerHTML');
  const glyph = script.slice(glyphStart, script.indexOf('\n', glyphStart));
  assert.ok(!glyph.includes('<circle'), 'the sort glyph must not reuse the history clock');
  assert.ok(glyph.includes('<path'), 'the sort glyph draws its arrows inline');
  assert.match(script, /orderButton\.setAttribute\('aria-pressed', sessionLastCompletedOrder \? 'true' : 'false'\);/u);
  assert.doesNotMatch(script, /orderButton\.textContent/u, 'the switch is icon-only');

  assert.equal(script.split('sessionLastCompletedOrder = false;').length - 1, 1, 'opening the panel resets the order to creation');
  assert.match(script, /sessionWithRunOnly, sessionFavoritesOnly,\s*sessionLastCompletedOrder, Array\.from\(selectedSessionIds\),/u, 'the order switch is part of the render key');

  assert.ok(script.indexOf('function compareSessionsByLastCompleted(') < script.indexOf('function renderSessionMenu()'), 'the comparator is declared before the render path uses it');

  const counts = new Map<string, number>();
  for (const match of script.matchAll(/^    (?:function|let|const)\s+([A-Za-z0-9_$]+)/gmu)) {
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  }
  assert.deepEqual([...counts].filter(([, count]) => count > 1), [], 'every module-scope identifier is declared once');
});

test('the order switch styles sit between the icon toggles and the bulk row', () => {
  const styles = getStyles();
  const favoritesSvg = styles.indexOf('.session-menu-favorites-toggle svg {');
  const orderRule = styles.indexOf('.session-menu-order-toggle {');
  const bulkRule = styles.indexOf('.session-menu-bulk button {');
  assert.ok(favoritesSvg >= 0 && orderRule >= 0 && bulkRule >= 0, 'all three rules exist');
  assert.ok(favoritesSvg < orderRule && orderRule < bulkRule, 'the order rule follows the other icon toggles');
  assert.match(styles, /\.session-menu-order-toggle svg \{[^}]*display: block;/u, 'the glyph is block-level like the other icons');
  const bulk = styles.slice(bulkRule, styles.indexOf('.session-menu-bulk button:disabled {'));
  assert.ok(bulk.includes('min-width: 0;'), 'the bulk row keeps its min-width guard');
  assert.ok(!bulk.includes('display: block;'), 'the bulk row is not blocked out');
});

test('both catalogues name the two orders and keep the empty-state copy', () => {
  const zh = WEBVIEW_TRANSLATIONS['zh-CN'];
  const en = WEBVIEW_TRANSLATIONS.en;
  for (const catalog of [zh, en]) {
    assert.ok(catalog.sessionOrderByLastCompleted, 'the sort-by-completion label exists');
    assert.ok(catalog.sessionOrderByCreated, 'the sort-by-creation label exists');
    assert.ok(catalog.sessionOrderByLastCompletedHint, 'the completion tooltip exists');
    assert.ok(catalog.sessionOrderByCreatedHint, 'the creation tooltip exists');
    assert.ok(catalog.sessionFavoritesOnlyEmpty, 'the favourites empty state survives');
    assert.ok(catalog.sessionFavoritesOrRunOnlyEmpty, 'the union empty state survives');
  }
  assert.equal(zh.sessionFavoritesOrRunOnlyEmpty, '没有关注或有运行记录的会话');
  assert.equal(en.sessionFavoritesOrRunOnlyEmpty, 'No favorite or run sessions');
  assert.notEqual(zh.sessionOrderByCreatedHint, en.sessionOrderByCreatedHint);
});

/** The index is the only durable home for the order key. */
test('the index persists the order key and restores it after a restart', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'keepseek-last-completed-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }).catch(() => undefined); });
  const scope = { key: 'folders:file:///tmp/keepseek-last-completed', name: 'lc', folderUris: ['folders:file:///tmp/keepseek-last-completed'] };
  const finished = {
    ...sessionWith([
      { id: 'u1', role: 'user', content: 'task', createdAt: A },
      { id: 'a1', role: 'assistant', content: 'done', createdAt: B, runDetails: { endedAt: ENDED } }
    ]),
    id: 'finished', workspaceKey: scope.key, workspaceName: scope.name
  };
  await new GlobalSessionStorage(vscode.Uri.file(root)).saveWorkspace(scope, {
    activeSessionId: 'finished', approvalMode: 'ask', sessions: [finished]
  });

  const loaded = await new GlobalSessionStorage(vscode.Uri.file(root)).loadWorkspace(scope);
  const restored = loaded.sessionSummaries.find(summary => summary.id === 'finished');
  assert.equal(restored?.lastCompletedAt, ENDED, 'the exact completed instant survives the restart');
});