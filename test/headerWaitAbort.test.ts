import assert from 'node:assert/strict';
import { test } from 'node:test';
import './registerVscodeStub';
import { OpenAICompatibleClient } from '../src/agent/providers/openAiCompatibleClient';
import type { ProviderClientConfig, ProviderClientRequest, ProviderClientResult } from '../src/agent/providers/types';
import type { DeepSeekChatRequestBody } from '../src/agent/deepseek/types';

const encoder = new TextEncoder();

const chatBody = { model: 'test-model', messages: [{ role: 'user', content: 'hi' }], stream: true as const } satisfies DeepSeekChatRequestBody;

function baseConfig(overrides: Partial<ProviderClientConfig> = {}): ProviderClientConfig {
  return {
    apiKey: 'test-key',
    baseUrl: 'https://example.test',
    streamIdleTimeoutMs: 50,
    maxRequestRetries: 0,
    requestRetryBaseMs: 0,
    ...overrides
  };
}

function baseRequest(overrides: Partial<ProviderClientRequest> = {}): ProviderClientRequest {
  return {
    body: { ...chatBody },
    language: 'zh-CN',
    ...overrides
  };
}

async function withFetch(
  handler: (url: string, init?: RequestInit) => Promise<Response>,
  run: () => Promise<ProviderClientResult>
): Promise<{ result: ProviderClientResult; calls: number }> {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    calls += 1;
    return await handler(String(url), init);
  }) as typeof fetch;
  try {
    return { result: await run(), calls };
  }
  finally {
    globalThis.fetch = original;
  }
}

// A host fetch wrapper that ignores AbortSignal: the promise never settles and
// never rejects, exactly like the VS Code vscode_fetch path in the field log.
function neverSettlingFetch(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}

test('响应头等待不响应 AbortSignal 时，空闲超时仍按时结束并触发重试', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const started = Date.now();
  const { result, calls } = await withFetch(
    async () => neverSettlingFetch(),
    () => client.createModelResponse(baseConfig({ maxRequestRetries: 1 }), baseRequest())
  );
  assert.equal(result.ok, false);
  assert.equal(result.failureKind, 'stream_idle_timeout');
  assert.equal(calls, 2, '首次失败 + 1 次自动重试');
  assert.ok(Date.now() - started < 5_000, '等待响应头不能永久挂起');
});

test('等待响应头超时后，晚到的响应被释放而不是泄漏', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  let cancelled = false;
  const lateBody = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('data: {}\n\n'));
    },
    cancel() {
      cancelled = true;
    }
  });
  const { result } = await withFetch(
    async () => await new Promise<Response>((resolve) => {
      setTimeout(() => resolve(new Response(lateBody, { status: 200 })), 200);
    }),
    () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 40, maxRequestRetries: 0 }), baseRequest())
  );
  assert.equal(result.failureKind, 'stream_idle_timeout');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(cancelled, true, '超时后到达的响应体必须被取消');
});

test('存在运行时原始 fetch 时优先使用它，不再等待扩展宿主补丁版 fetch', async () => {
  const runtime = globalThis as typeof globalThis & { __vscodeOriginalFetch?: typeof fetch };
  const patched = globalThis.fetch;
  let originalCalls = 0;
  let patchedCalls = 0;
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n'
  ].join('');
  runtime.__vscodeOriginalFetch = (async () => {
    originalCalls += 1;
    return new Response(sse, { status: 200 });
  }) as typeof fetch;
  globalThis.fetch = (async () => {
    patchedCalls += 1;
    return neverSettlingFetch();
  }) as typeof fetch;
  try {
    const client = new OpenAICompatibleClient({ displayName: 'Test' });
    const { result } = await withFetch(
      async () => neverSettlingFetch(),
      () => client.createModelResponse(baseConfig({ streamIdleTimeoutMs: 100 }), baseRequest())
    );
    assert.equal(result.ok, true, '补丁版 fetch 挂起时仍应通过原始 fetch 拿到响应');
    assert.equal(result.message?.content, 'hi');
    assert.equal(originalCalls, 1, '应调用运行时原始 fetch');
    assert.equal(patchedCalls, 0, '不应再调用扩展宿主补丁版 fetch');
  }
  finally {
    globalThis.fetch = patched;
    delete runtime.__vscodeOriginalFetch;
  }
});

test('正常到达的响应头不受竞速逻辑影响', async () => {
  const client = new OpenAICompatibleClient({ displayName: 'Test' });
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: 'hi' } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`,
    'data: [DONE]\n\n'
  ].join('');
  const { result, calls } = await withFetch(
    async () => new Response(sse, { status: 200 }),
    () => client.createModelResponse(baseConfig(), baseRequest())
  );
  assert.equal(result.ok, true);
  assert.equal(result.message?.content, 'hi');
  assert.equal(calls, 1);
});
