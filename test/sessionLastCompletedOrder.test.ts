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
const ENDED = '2024-03-01T00:09:00.000Z';

function sessionWith(messages: unknown[]): ChatSession {
  return {
    id: 's', title: 't', createdAt: A, updatedAt: B, messageCount: messages.length,
    workspaceKey: 'k', workspaceName: 'n', isFavorite: false, messages
  } as unknown as ChatSession;
}

/** "A full exchange": the send that reached the model, or the moment the model
 * stopped producing data. Streaming progress must never move a row. */
test('last completed only accepts evidence of a finished round', () => {
  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: 'done', createdAt: B, runDetails: { endedAt: ENDED } }
  ])), ENDED, 'runDetails.endedAt is the moment the model stopped producing');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: 'done', createdAt: B, runCheckpoint: { status: 'completed', updatedAt: ENDED } }
  ])), ENDED, 'without run details only a completed checkpoint attests the end');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'u1', role: 'user', content: 'task', createdAt: A },
    { id: 'a1', role: 'assistant', content: '', createdAt: B, isStreaming: true, runCheckpoint: { status: 'running', updatedAt: ENDED } }
  ])), A, 'a streaming turn is skipped, so the row keeps the send that started it');

  assert.equal(deriveSessionLastCompletedAt(sessionWith([])), '', 'no evidence invents no time');
  assert.equal(deriveSessionLastCompletedAt(sessionWith([
    { id: 'a0', role: 'assistant', content: 'stopped', createdAt: B }
  ])), B, 'a finished round without an end record falls back to its own timestamp');
});

/** One click is one sort: the button has no pressed state and never toggles back. */
test('the order button is a one-shot sort action in the trailing group', () => {
  const script = getScript();
  assert.doesNotThrow(() => new Function(script), 'the generated webview script must compile');
  assert.equal(script.split('function compareSessionsByLastCompleted(').length - 1, 1, 'the second comparator is declared once');
  assert.match(script, /sessions\.sort\(sessionLastCompletedOrder \? compareSessionsByLastCompleted : compareSessionsByCreation\);/u);
  assert.ok(script.includes('controls.append(rangeSelect);'), 'the range dropdown keeps the leading edge alone');
  assert.ok(!script.includes('controls.append(orderButton, rangeSelect);'), 'the order button left the leading edge');

  const tail = script.slice(script.indexOf("trailingControls.className = 'session-menu-controls-tail';"), script.indexOf('sessionMenu.append(controls);'));
  assert.ok(tail.indexOf('trailingControls.append(orderButton);') >= 0, 'the order button is part of the trailing group');
  assert.ok(tail.indexOf('trailingControls.append(orderButton);') < tail.indexOf('trailingControls.append(withRunOnlyButton);'), 'the order button leads the group and precedes the has-run switch');

  const glyphStart = script.indexOf('orderButton.innerHTML');
  const glyph = script.slice(glyphStart, script.indexOf('\n', glyphStart));
  assert.ok(!glyph.includes('<circle'), 'the sort glyph must not reuse the history clock');
  assert.ok(glyph.includes('<path'), 'the sort glyph draws its arrows inline');

  assert.match(script, /orderButton\.className = 'session-menu-filter session-menu-order-toggle';/u, 'the button carries no state class');
  assert.doesNotMatch(script, /orderButton\.setAttribute\('aria-pressed'/u, 'a one-shot action announces no pressed state');
  assert.doesNotMatch(script, /orderButton\.textContent/u, 'the button is icon-only');
  assert.match(script, /orderButton\.dataset\.sessionAction = 'sortByLastCompleted';/u);

  assert.match(script, /if \(action === 'sortByLastCompleted'\) \{[\s\S]*?sessionLastCompletedOrder = true;/u, 'one click sets the order instead of flipping a mode');
  assert.doesNotMatch(script, /sessionLastCompletedOrder = !sessionLastCompletedOrder/u, 'there is no second state to flip back to');
  // Anchored at statement indentation: the declaration is `let ... = false;` and
  // must not count as the reset inside openSessionMenu().
  assert.equal(script.split('\n      sessionLastCompletedOrder = false;').length - 1, 1, 'opening the panel starts from the creation order');
  assert.match(script, /sessionWithRunOnly, sessionFavoritesOnly,\s*sessionLastCompletedOrder, Array\.from\(selectedSessionIds\),/u, 'the order is part of the render key');

  assert.ok(script.indexOf('function compareSessionsByLastCompleted(') < script.indexOf('function renderSessionMenu()'), 'the comparator is declared before the render path uses it');

  const counts = new Map<string, number>();
  for (const match of script.matchAll(/^    (?:function|let|const)\s+([A-Za-z0-9_$]+)/gmu)) {
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1);
  }
  assert.deepEqual([...counts].filter(([, count]) => count > 1), [], 'every module-scope identifier is declared once');
});

test('the order button styles sit between the icon toggles and the bulk row', () => {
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

test('both catalogues name the action and keep the empty-state copy', () => {
  const zh = WEBVIEW_TRANSLATIONS['zh-CN'];
  const en = WEBVIEW_TRANSLATIONS.en;
  for (const catalog of [zh, en]) {
    assert.ok(catalog.sessionOrderByLastCompleted, 'the action label exists');
    assert.ok(catalog.sessionOrderByLastCompletedHint, 'the action tooltip exists');
    assert.ok(catalog.sessionFavoritesOnlyEmpty, 'the favourites empty state survives');
    assert.ok(catalog.sessionFavoritesOrRunOnlyEmpty, 'the union empty state survives');
  }
  assert.equal(zh.sessionFavoritesOrRunOnlyEmpty, '没有关注或有运行记录的会话');
  assert.equal(en.sessionFavoritesOrRunOnlyEmpty, 'No favorite or run sessions');
  assert.notEqual(zh.sessionOrderByLastCompletedHint, en.sessionOrderByLastCompletedHint);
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
  const restored = (loaded.sessionSummaries ?? []).find(summary => summary.id === 'finished');
  assert.equal(restored?.lastCompletedAt, ENDED, 'the exact completed instant survives the restart');
});