import assert from 'node:assert/strict';
import { test } from 'node:test';
import './registerVscodeStub';
import { OpenAICompatibleClient } from '../src/agent/providers/openAiCompatibleClient';
import type { ProviderClientConfig, ProviderClientRequest } from '../src/agent/providers/types';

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
        setTimeout(() => controller.enqueue(encoder.encode(chunk.data)), chunk.at);
      }
      setTimeout(() => controller.close(), closeAt);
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

test('首次响应后无任何数据：首包空闲超时自动重试，最多 5 次后进入人工处理', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(stallingBody(), { status: 200 }),
    () => client.createModelResponse(baseConfig(), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(result.recoveryExhausted, true, '重试耗尽后必须显式收敛，不能静默悬停');
  assert.equal(calls, 6, '首次失败 + 5 次自动重试');
});

test('流式过程中数据停止（无保活）：流空闲超时后自动重试', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const { result, calls } = await withFetch(
    async () => new Response(stallingBody(sse(JSON.stringify({ choices: [{ delta: { content: '部分' } }] }))), { status: 200 }),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 1 }), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(calls, 2);
});

test('保活注释帧到达时重置空闲计时器，不误判断流并正常完成', async () => {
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
    () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 35 }), baseRequest())
  );
  assert.equal(result.ok, true, '保活帧必须算作连接活动，不能触发空闲超时');
  assert.equal(result.message?.content, 'hi');
  assert.equal(calls, 1, '保活帧下不应产生重试');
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
