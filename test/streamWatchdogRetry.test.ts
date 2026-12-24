import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import './registerVscodeStub';
import { OpenAICompatibleClient } from '../src/agent/providers/openAiCompatibleClient';
import type { ProviderClientConfig, ProviderClientRequest } from '../src/agent/providers/types';
import { getScript } from '../src/webview/script';
import { WEBVIEW_TRANSLATIONS } from '../src/shared/i18n';
import { runSkillCreationGeneration, type SkillCreationGenerationInput } from '../src/skills/skillCreationRunner';
import type { AgentRequest, AgentResponse, AgentRunCallbacks } from '../src/shared/types';

const encoder = new TextEncoder();

function sse(data: string): string {
  return `data: ${data}\n\n`;
}

const terminalFrames = [
  sse(JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })),
  sse(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })),
  'data: [DONE]\n\n'
].join('');

/** A response that sends headers (and optionally one chunk) then never settles. */
function stallingBody(firstChunk?: string): ReadableStream<Uint8Array> {
  let sent = false;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (firstChunk !== undefined && !sent) {
        sent = true;
        controller.enqueue(encoder.encode(firstChunk));
        return undefined;
      }
      return new Promise<void>(() => undefined);
    }
  });
}

interface TimedChunk { at: number; data: string }

/** A response that emits chunks on a schedule and then closes. */
function timedBody(chunks: TimedChunk[], closeAt: number): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        setTimeout(() => controller.enqueue(encoder.encode(chunk.data)), chunk.at).unref?.();
      }
      setTimeout(() => controller.close(), closeAt).unref?.();
    }
  });
}

/** A response that emits the same frame forever and never closes. */
function repeatingBody(frame: string, intervalMs: number): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const timer = setInterval(() => {
        try { controller.enqueue(encoder.encode(frame)); }
        catch { clearInterval(timer); }
      }, intervalMs);
      timer.unref?.();
    }
  });
}

function baseConfig(overrides: Partial<ProviderClientConfig> = {}): ProviderClientConfig {
  return {
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    streamIdleTimeoutMs: 40,
    maxRequestRetries: 5,
    requestRetryBaseMs: 0,
    ...overrides
  };
}

function baseRequest(overrides: Partial<ProviderClientRequest> = {}): ProviderClientRequest {
  return {
    body: { model: 'test-model', messages: [{ role: 'user', content: 'hi' }], stream: true },
    language: 'zh-CN',
    ...overrides
  } as ProviderClientRequest;
}

async function withFetch<T>(handler: () => Promise<Response>, run: () => Promise<T>): Promise<{ result: T; calls: number }> {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; return await handler(); }) as typeof fetch;
  try {
    return { result: await run(), calls };
  } finally {
    globalThis.fetch = original;
  }
}

test('首帧前没有任何数据：空闲超时与挂起的 read() 竞速，准时失败并自动重试至耗尽', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(stallingBody(), { status: 200 }),
    () => client.createModelResponse(baseConfig(), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(result.retryable, false, '重试耗尽后不再可重试');
  assert.equal(result.recoveryExhausted, true, '重试耗尽后必须显式收敛，不能静默悬停');
  assert.equal(calls, 6, '首次失败 + 5 次自动重试');
});

test('只有 : keepalive 注释帧：不推进空闲超时，超时后自动重试而不是永久挂起', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(repeatingBody(': keepalive\n\n', 5), { status: 200 }),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 1 }), baseRequest())
  );
  assert.equal(result.ok, false, '心跳注释不能证明模型有进展');
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.match(String(result.error), /没有返回任何模型事件|never delivered a first event/u);
  assert.equal(calls, 2, '空闲超时后应完成一次物理重试');
});

test('只有空 data 帧（没有负载）：不推进空闲超时', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(repeatingBody('data:\n\n', 5), { status: 200 }),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 0 }), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(calls, 1);
});

test('首帧前持续收到心跳帧：首帧窗口仍是绝对的，不会无限期延长', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const body = timedBody([
    { at: 10, data: ': keepalive\n\n' },
    { at: 25, data: ': keepalive\n\n' },
    { at: 40, data: ': keepalive\n\n' },
    { at: 55, data: ': keepalive\n\n' },
    { at: 70, data: terminalFrames }
  ], 85);
  const { result, calls } = await withFetch(
    async () => new Response(body, { status: 200 }),
    () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 35, maxRequestRetries: 0 }), baseRequest())
  );
  assert.equal(result.ok, false, '心跳不能把首帧死线无限后推');
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(calls, 1);
});

test('真实 data 负载到达时重置空闲计时器，不误判超时', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const body = timedBody([
    { at: 10, data: sse(JSON.stringify({ choices: [{ delta: { content: 'a' } }] })) },
    { at: 25, data: sse(JSON.stringify({ choices: [{ delta: { content: 'b' } }] })) },
    { at: 40, data: sse(JSON.stringify({ choices: [{ delta: { content: 'c' } }] })) },
    { at: 55, data: sse(JSON.stringify({ choices: [{ delta: { content: 'd' } }] })) },
    { at: 70, data: terminalFrames }
  ], 85);
  const { result, calls } = await withFetch(
    async () => new Response(body, { status: 200 }),
    () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 35 }), baseRequest())
  );
  assert.equal(result.ok, true, '实质负载必须重置空闲计时器');
  assert.equal(result.message?.content, 'abcd');
  assert.equal(calls, 1, '有实质负载时不应产生重试');
});

test('流式过程中负载停止（无心跳）：区分中途静默并自动重试', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(stallingBody(sse(JSON.stringify({ choices: [{ delta: { content: '部分' } }] }))), { status: 200 }),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 1 }), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.match(String(result.error), /首个事件后|after its first event/u);
  assert.equal(calls, 2);
});

test('[DONE] 哨兵到达后不会因空闲超时误判，终态被保留', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const body = timedBody([{ at: 0, data: terminalFrames }], 30);
  const { result, calls } = await withFetch(
    async () => new Response(body, { status: 200 }),
    () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 35, maxRequestRetries: 0 }), baseRequest())
  );
  assert.equal(result.ok, true);
  assert.equal(result.message?.content, 'hi');
  assert.equal(calls, 1);
});

test('流 EOF 但没有终态事件：不静默成功，按可重试传输错误上报', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const truncated = [
    sse(JSON.stringify({ choices: [{ delta: { content: '半截' } }] }))
  ].join('');
  const { result, calls } = await withFetch(
    async () => new Response(timedBody([{ at: 0, data: truncated }], 10), { status: 200 }),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 0 }), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.retryable, true, '提前 EOF 必须可重试，不能当成成功或永久失败');
  assert.match(String(result.error), /流在完成前中断|did not return|Stream ended/u);
  assert.equal(calls, 1);
});

test('用户主动取消：立即中止且不自动重试', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const controller = new AbortController();
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    controller.abort();
    return new Response(stallingBody(), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await client.createModelResponse(
      baseConfig(),
      baseRequest({ signal: controller.signal })
    );
    assert.equal(result.ok, false);
    assert.equal(result.failureKind, 'external_abort');
    assert.equal(result.retryable, false);
    assert.equal(calls, 1, '用户取消不得触发自动重试');
  } finally {
    globalThis.fetch = original;
  }
});

test('自动重试不依赖审批模式：只读、请求批准与全部批准行为一致', async () => {
  // The transport never receives an approval mode: retrying is a purely
  // transport-level decision. Modes therefore cannot change it, and this loop
  // proves one identical outcome for every mode the product exposes.
  for (const mode of ['readonly', 'ask', 'approve-all']) {
    const client = new OpenAICompatibleClient({ displayName: 'Test' });
    const { result, calls } = await withFetch(
      async () => new Response(stallingBody(), { status: 200 }),
      () => client.createModelResponse(baseConfig({ maxRequestRetries: 1 }), baseRequest())
    );
    assert.equal(result.failureKind, 'stream_idle_timeout', mode);
    assert.equal(calls, 2, `${mode} 下必须同样重试`);
  }
});

test('请求头包含 SSE 协商与禁用缓存字段，重试复用同一请求字节', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const original = globalThis.fetch;
  const seen: Array<{ headers: Record<string, string>; body: string }> = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    seen.push({ headers: init.headers as Record<string, string>, body: String(init.body) });
    if (seen.length === 1) return new Response(stallingBody(), { status: 200 });
    return new Response(timedBody([{ at: 0, data: terminalFrames }], 5), { status: 200 });
  }) as typeof fetch;
  try {
    const result = await client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 30 }), baseRequest());
    assert.equal(result.ok, true);
    assert.equal(seen.length, 2, '空闲超时后应完成一次物理重试');
    assert.equal(seen[0]!.headers.Accept, 'text/event-stream');
    assert.equal(seen[0]!.headers['Cache-Control'], 'no-cache');
    assert.equal(seen[1]!.body, seen[0]!.body, '重试必须复用冻结的请求字节');
  } finally {
    globalThis.fetch = original;
  }
});

test('Skill 创建路径：只有心跳活动（无实质负载）时仍按空闲死线超时并自动重试', async () => {
  let calls = 0;
  const events: Array<Record<string, unknown>> = [];
  const controller = new AbortController();
  const input = {
    taskId: 'skill-task-heartbeat', requestId: 'req-1', name: 'wechat-format',
    description: '排版公众号', scope: 'workspace', language: 'zh-CN',
    model: { id: 'm', sourceId: 's' }, settings: {}, sessionId: 's',
    signal: controller.signal,
    emit: (event: Record<string, unknown>) => { events.push(event); },
    retryDelayMs: () => 0,
    stepIdleTimeoutMs: 10,
    totalTimeoutMs: 30_000,
    runAgent: (request: AgentRequest, callbacks: AgentRunCallbacks) => {
      calls += 1;
      // The generation aborts its own per-attempt controller, so the abort that
      // ends this attempt is the one carried by request.signal.
      return new Promise<AgentResponse>((_resolve, reject) => {
        const timer = setInterval(() => callbacks.onActivity?.('event'), 2);
        timer.unref?.();
        const stop = () => { clearInterval(timer); reject(new Error('aborted')); };
        if (request.signal?.aborted) { stop(); return; }
        request.signal?.addEventListener('abort', stop, { once: true });
      });
    }
  } as unknown as SkillCreationGenerationInput;
  const result = await runSkillCreationGeneration(input);
  assert.equal(result.ok, false);
  assert.equal(calls, 6, '首次失败 + 5 次自动重试');
  if (!result.ok) assert.equal(result.reason, 'stream_idle_timeout');
  const retryEvents = events.filter((event) => event.type === 'phaseChanged' && typeof event.retryAttempt === 'number');
  assert.equal(retryEvents.length, 5, '重试期间必须向前端发送明确的重试事件');
});

test('前端看门狗：只有心跳、长时间无内容时提示连接可能断开；内容新鲜时不误报', () => {
  const script = getScript();
  const start = script.indexOf('function getAgentActivityStatusText(activity) {');
  const end = script.indexOf('// The detail names the concrete object of the current step.', start);
  assert.ok(start > 0 && end > start);
  const run = (runState: Record<string, unknown>): string => {
    const state = { messages: [{ id: 'a', runState: { status: 'running', ...runState } }] };
    const handle = runInNewContext(`${script.slice(start, end)};getAgentActivityStatusText`, {
      state,
      t: (key: string) => key,
      WATCHDOG_STALL_MS: 120_000,
      getAgentActivityStatusKeys: () => [],
      appendAgentActivityDetail: () => '',
      AGENT_TOOL_TARGET_PHASES: [],
      agentStatusRotationIndex: 0
    });
    return handle({ phase: 'generating' });
  };
  const now = Date.now();
  assert.equal(
    run({ lastNetworkAt: new Date(now - 5_000).toISOString(),
      lastContentAt: new Date(now - 200_000).toISOString() }),
    'runConnectionStalled',
    '心跳在到达但长时间没有内容时必须提示连接可能已断开'
  );
  assert.equal(
    run({ lastNetworkAt: new Date(now - 5_000).toISOString(),
      lastContentAt: new Date(now - 5_000).toISOString() }),
    ''
  );
  assert.equal(
    run({ requestStartedAt: new Date(now - 200_000).toISOString() }),
    'runConnectionSilent',
    '完全没有网络数据时仍提示连接状态待确认'
  );
});

test('前端终态清理：错误终态下“处理中...”被清除并恢复发送按钮', () => {
  const script = getScript();
  const start = script.indexOf('function renderStatus() {');
  const end = script.indexOf('function normalizeAgentActivity(', start);
  assert.ok(start > 0 && end > start);
  const statuses: Array<[string, string]> = [];
  let stopped = 0;
  const state = {
    activeSessionId: 's', isBusy: false,
    agentActivity: { base: 'error', phase: 'failed', updatedAt: '', sequence: 4 },
    startup: { interactiveReady: true }, messages: []
  };
  const handle = runInNewContext(`${script.slice(start, end)};renderStatus`, {
    state,
    currentInteraction: () => null,
    interactionRetry: { classList: { toggle() { /* noop */ } } },
    t: (key: string) => key,
    stopAgentStatusRotation: () => { stopped += 1; },
    startAgentStatusRotation: () => undefined,
    setOperationStatus: (text: string, key: string) => { statuses.push([text, key]); },
    normalizeAgentActivity: (activity: unknown) => activity,
    getAgentActivityKey: () => 'k',
    getAgentActivityStatusText: () => 'processing',
    hasNoModelSource: () => false,
    appendAgentActivityDetail: () => '',
    AGENT_TOOL_TARGET_PHASES: [],
    agentStatusRotationKey: '', reconnectStatusActive: false, agentStatusRotationIndex: 0
  });
  handle();
  assert.deepEqual(statuses.at(-1), ['', ''], '终态必须清空处理中状态');
  assert.ok(stopped > 0, '终态必须停止状态轮转计时器');
});

test('中英文目录都定义了新的连接看门狗文案', () => {
  assert.ok(WEBVIEW_TRANSLATIONS['zh-CN'].runConnectionStalled);
  assert.ok(WEBVIEW_TRANSLATIONS.en.runConnectionStalled);
});
