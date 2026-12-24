import assert from 'node:assert/strict';
import { test } from 'node:test';
import './registerVscodeStub';
import type { AgentRequest, AgentResponse } from '../src/shared/types';
import {
  isRetryableSkillDraftError,
  runSkillCreationGeneration,
  SKILL_DRAFT_MAX_AUTO_RETRIES,
  skillDraftRetryDelay,
  withSkillDraftRetry,
  type SkillCreationGenerationInput,
  type SkillDraftRetryRecord
} from '../src/skills/skillCreationRunner';

const completeOutput = [
  '---SKILL_MD---',
  '---',
  'name: wechat-format',
  'description: 将文档排版为微信公众号文章格式并修正错别字。',
  '---',
  '',
  '# 微信公众号排版',
  '',
  '## 目标',
  '把指定文档转换成微信公众号可读的排版。',
  '',
  '## 执行步骤',
  '1. 读取用户指定的文档。',
  '2. 修正错别字。',
  '3. 按公众号样式重排标题与段落。',
  '---OPENAI_YAML---',
  'interface:',
  '  display_name: "公众号排版"',
  '  short_description: "把指定文档排版成微信公众号文章格式并修正错别字"',
  '  default_prompt: "请使用 $wechat-format 帮我排版这篇文档"',
  '---END---'
].join('\n');

function makeInput(
  runAgent: SkillCreationGenerationInput['runAgent'],
  overrides: Partial<SkillCreationGenerationInput> = {}
): { input: SkillCreationGenerationInput; events: Array<Record<string, unknown>> } {
  const controller = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  const input = {
    taskId: 'skill-task-stable',
    requestId: 'req-1',
    name: 'wechat-format',
    description: '排版公众号',
    scope: 'workspace',
    language: 'zh-CN',
    model: { id: 'm', sourceId: 's' },
    settings: {},
    sessionId: 'dialog-session',
    signal: controller.signal,
    emit: (event: Record<string, unknown>) => { events.push(event); },
    runAgent,
    retryDelayMs: () => 0,
    stepIdleTimeoutMs: 5_000,
    totalTimeoutMs: 60_000,
    ...overrides
  } as unknown as SkillCreationGenerationInput;
  return { input, events };
}

const okResponse = { message: completeOutput } as unknown as AgentResponse;

test('withSkillDraftRetry 首次失败后最多自动重试 5 次并记录每次决定', async () => {
  const records: SkillDraftRetryRecord[] = [];
  let calls = 0;
  const controller = new AbortController();
  const outcome = await withSkillDraftRetry<string>({
    maxAutoRetries: SKILL_DRAFT_MAX_AUTO_RETRIES,
    signal: controller.signal,
    retryDelayMs: () => 0,
    onRetry: (record) => { records.push(record); },
    run: async () => {
      calls += 1;
      throw new Error('fetch failed: socket hang up');
    }
  });
  assert.equal(outcome.ok, false);
  assert.equal(calls, 6, '首次失败 + 5 次自动重试');
  assert.equal(records.length, 6);
  assert.deepEqual(records.slice(0, 5).map((record) => record.willRetry), [true, true, true, true, true]);
  assert.equal(records[5]!.willRetry, false);
  assert.deepEqual(records.slice(0, 5).map((record) => record.attempt), [1, 2, 3, 4, 5]);
  assert.equal(records[5]!.attempt, 6);
  assert.equal(records[0]!.retryable, true);
  assert.equal(records[5]!.retryable, true);
  assert.equal(records[5]!.nextDelayMs, 0);
});

test('withSkillDraftRetry 首次失败后第二次成功，不需要人工点击', async () => {
  let calls = 0;
  const controller = new AbortController();
  const outcome = await withSkillDraftRetry<string>({
    maxAutoRetries: SKILL_DRAFT_MAX_AUTO_RETRIES,
    signal: controller.signal,
    retryDelayMs: () => 0,
    run: async () => {
      calls += 1;
      if (calls === 1) throw new Error('检查点保存失败: 无法确认草稿所属执行片段');
      return 'ok';
    }
  });
  assert.equal(outcome.ok, true);
  assert.equal(calls, 2);
  if (outcome.ok) assert.equal(outcome.retries, 1);
});

test('取消、权限拒绝与业务永久错误立即终止，不重试', async () => {
  for (const failure of [
    new Error('The operation was aborted by user'),
    new Error('permission denied for this workspace'),
    new Error('invalid api key'),
    new Error('invalid_skill_name:empty')
  ]) {
    let calls = 0;
    const controller = new AbortController();
    const outcome = await withSkillDraftRetry<string>({
      maxAutoRetries: SKILL_DRAFT_MAX_AUTO_RETRIES,
      signal: controller.signal,
      retryDelayMs: () => 0,
      run: async () => {
        calls += 1;
        throw failure;
      }
    });
    assert.equal(outcome.ok, false);
    assert.equal(calls, 1, `${failure.message} 不应重试`);
  }

  let calls = 0;
  const aborted = new AbortController();
  aborted.abort();
  const cancelled = await withSkillDraftRetry<string>({
    maxAutoRetries: SKILL_DRAFT_MAX_AUTO_RETRIES,
    signal: aborted.signal,
    retryDelayMs: () => 0,
    run: async () => {
      calls += 1;
      return 'never';
    }
  });
  assert.equal(cancelled.ok, false);
  assert.equal(calls, 0);
});

test('可重试与不可重试错误分类覆盖网络、超时、流空闲、检查点与归属确认', () => {
  const retryable = [
    new Error('network error: ECONNRESET'),
    new Error('request timed out'),
    new Error('skill_creation_stream_idle_timeout'),
    new Error('skill_creation_task_timeout'),
    new Error('检查点保存失败，已停止后续调度: 无法确认草稿所属执行片段'),
    new Error('approvalIdentityMissing: draft execution fragment unknown'),
    new Error('Storage gate is busy after 250 ms: session:abc')
  ];
  for (const error of retryable) {
    assert.equal(isRetryableSkillDraftError(error), true, error.message);
  }
  const permanent = [
    new Error('The operation was aborted by user'),
    new Error('permission denied'),
    new Error('readonlyModeBlocked'),
    new Error('missing api key'),
    new Error('invalid_skill_name:empty')
  ];
  for (const error of permanent) {
    assert.equal(isRetryableSkillDraftError(error), false, error.message);
  }
});

test('指数退避 + 抖动：延迟随重试次数上升且保持在带内', () => {
  for (let retry = 1; retry <= 6; retry += 1) {
    const base = Math.min(8_000, 500 * 2 ** (retry - 1));
    const delay = skillDraftRetryDelay(retry);
    assert.ok(delay >= base, `retry=${retry} delay=${delay} >= ${base}`);
    assert.ok(delay < base * 1.25 + 1, `retry=${retry} delay=${delay} < ${base * 1.25}`);
  }
});

test('自动重试不依赖审批模式：只读、请求批准与全部批准同样重试', async () => {
  const modes = ['readonly', 'ask', 'approve-all']; // 仓库实际的三种执行/审批模式
  for (const mode of modes) {
    let calls = 0;
    const controller = new AbortController();
    const outcome = await withSkillDraftRetry<string>({
      maxAutoRetries: SKILL_DRAFT_MAX_AUTO_RETRIES,
      signal: controller.signal,
      retryDelayMs: () => 0,
      run: async () => {
        calls += 1;
        if (calls <= 2) throw Object.assign(new Error('stream idle timeout (network)'), { mode });
        return mode;
      }
    });
    assert.equal(outcome.ok, true, mode);
    assert.equal(calls, 3, mode);
  }
});

test('草稿生成：检查点保存第一次失败、第二次成功时自动重试成功，且历史只有一个用户消息', async () => {
  const requests: AgentRequest[] = [];
  let calls = 0;
  const { input } = makeInput(async (request) => {
    requests.push(request);
    calls += 1;
    if (calls === 1) throw new Error('检查点保存失败，已停止后续调度: 无法确认草稿所属执行片段');
    return okResponse;
  });
  const result = await runSkillCreationGeneration(input);
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  assert.equal(result.attempts, 2);
  assert.equal(requests.length, 2);
  const firstUser = requests[0]!.history.filter((message) => message.role === 'user');
  const secondUser = requests[1]!.history.filter((message) => message.role === 'user');
  assert.equal(secondUser.length, 1, '重试不重复推入用户消息');
  assert.equal(firstUser[0]!.id, secondUser[0]!.id, '重试保持同一任务的消息标识');
  assert.equal(requests[0]!.sessionId, requests[1]!.sessionId);
  assert.equal(firstUser[0]!.id, 'skill-create-skill-task-stable-1');
});

test('草稿生成：连续失败 5 次自动重试后停止并保留原因与事件', async () => {
  let calls = 0;
  const { input, events } = makeInput(async () => {
    calls += 1;
    throw new Error('network error: socket hang up');
  });
  const result = await runSkillCreationGeneration(input);
  assert.equal(result.ok, false);
  assert.equal(calls, 6, '首次失败 + 5 次自动重试');
  if (!result.ok) {
    assert.match(result.error, /socket hang up/u);
    assert.equal(result.attempts, 6);
  }
  const retryEvents = events.filter((event) => event.type === 'phaseChanged'
    && typeof event.retryAttempt === 'number');
  assert.equal(retryEvents.length, 5);
  assert.deepEqual(retryEvents.map((event) => event.retryAttempt), [1, 2, 3, 4, 5]);
  assert.ok(retryEvents.every((event) => event.retryMax === 5));
});

test('草稿生成：流空闲超时进入自动重试并最终成功', async () => {
  let calls = 0;
  const { input, events } = makeInput(async (request) => {
    calls += 1;
    if (calls === 1) {
      await new Promise<void>((_resolve, reject) => {
        if (request.signal?.aborted) { reject(new Error('aborted')); return; }
        request.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    }
    return okResponse;
  }, { stepIdleTimeoutMs: 5 });
  const result = await runSkillCreationGeneration(input);
  assert.equal(result.ok, true);
  assert.equal(calls, 2);
  const retryEvents = events.filter((event) => event.type === 'phaseChanged'
    && typeof event.retryAttempt === 'number');
  assert.equal(retryEvents.length, 1);
});
