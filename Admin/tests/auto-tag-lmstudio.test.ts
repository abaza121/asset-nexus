import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createLmStudioModel, normalizeModelServer } from '../tools/lmstudio-adapter.ts';
import { formatSuggestionModel, LMSTUDIO_PROMPT, MATERIALS_INCOMPLETE_PROMPT } from '../tools/model.ts';
import { validateModelOutput } from '../tools/auto-tag-core.ts';

const ORIGINAL_LM_TOKEN = process.env.LM_API_TOKEN;
afterEach(() => {
  if (ORIGINAL_LM_TOKEN === undefined) delete process.env.LM_API_TOKEN;
  else process.env.LM_API_TOKEN = ORIGINAL_LM_TOKEN;
});

interface Recorded {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  body: Record<string, unknown>;
}

async function startFakeLmStudio(handler: (recorded: Recorded, index: number, response: http.ServerResponse) => void | Promise<void>) {
  const requests: Recorded[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        /* leave empty */
      }
      const recorded: Recorded = { method: request.method ?? '', path: request.url ?? '', headers: request.headers, bodyText, body };
      requests.push(recorded);
      void Promise.resolve(handler(recorded, requests.length - 1, response)).catch(error => {
        if (!response.destroyed) {
          response.writeHead(500, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ error: { type: 'test_error', message: String(error) } }));
        }
      });
    });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: 'http://127.0.0.1:' + port,
    requests,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    },
  };
}

function sendJson(response: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(JSON.stringify(body));
}

function modelList(models: unknown[]) {
  return { models };
}

function completion(content: string | null, finishReason = 'stop', extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    model: 'custom/vision-model',
    choices: [
      {
        index: 0,
        finish_reason: finishReason,
        message: { role: 'assistant', content, ...extra },
      },
    ],
    usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 },
  };
}

async function closedPortUrl(): Promise<string> {
  const probe = http.createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return 'http://127.0.0.1:' + port;
}

describe('LM Studio adapter', () => {
  it('sends the exact OpenAI-compatible chat request with base64 images, json_schema, low temperature, bounded output, and ignores reasoning fields', async () => {
    process.env.LM_API_TOKEN = 'lm-dummy-token-never-print';
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.method === 'GET' && recorded.path === '/api/v1/models') {
        return sendJson(response, 200, modelList([{ type: 'llm', key: 'custom/vision-model', capabilities: { vision: true, trained_for_tool_use: false }, loaded_instances: [{ id: 'custom/vision-model' }] }]));
      }
      if (recorded.method === 'POST' && recorded.path === '/v1/chat/completions') {
        return sendJson(response, 200, completion(
          JSON.stringify({ tags: ['crate', 'wood'], description: 'A wooden crate.', confidence: 0.81 }),
          'stop',
          {
            reasoning_content: 'HIDDEN_REASONING_SHOULD_NOT_LEAK',
            reasoning: 'ALSO_HIDDEN_REASONING',
          },
        ));
      }
      throw new Error('unexpected request ' + recorded.method + ' ' + recorded.path);
    });
    try {
      const adapter = createLmStudioModel({ baseURL: fake.url, model: 'custom/vision-model' });
      expect(await adapter.destination?.()).toBe(fake.url);
      expect(await adapter.checkModel?.()).toMatchObject({ ok: true });
      const first = new TextEncoder().encode('first-png');
      const second = new TextEncoder().encode('second-png');
      const result = await adapter.analyze([{ bytes: first }, { bytes: second }]);
      expect(result).toMatchObject({ ok: true, tags: ['crate', 'wood'], description: 'A wooden crate.', confidence: 0.81, model: 'custom/vision-model', inputTokens: 123, outputTokens: 45 });
      if (!result.ok) throw new Error('expected success');
      expect(JSON.stringify(result)).not.toContain('HIDDEN_REASONING');
      expect(await adapter.checkModel?.()).toMatchObject({ ok: true });
      const modelsRequest = fake.requests[0];
      expect(modelsRequest.headers.authorization).toBe('Bearer lm-dummy-token-never-print');
      const chatRequest = fake.requests.find(request => request.path === '/v1/chat/completions')!;
      expect(chatRequest.headers.authorization).toBe('Bearer lm-dummy-token-never-print');
      expect(chatRequest.headers['content-type']).toContain('application/json');
      expect(chatRequest.bodyText).not.toContain('lm-dummy-token-never-print');
      const body = chatRequest.body;
      expect(body).toMatchObject({ model: 'custom/vision-model', temperature: 0, max_tokens: 600, stream: false });
      const format = body.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
      expect(format.type).toBe('json_schema');
      expect(format.json_schema.name).toBe('asset_tags');
      expect(format.json_schema.strict).toBe(true);
      expect(format.json_schema.schema).toMatchObject({
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string', maxLength: 40 }, minItems: 1, maxItems: 12 },
          description: { type: 'string', maxLength: 400 },
          confidence: { type: 'number' },
        },
        required: ['tags', 'description', 'confidence'],
        additionalProperties: false,
      });
      const schemaProperties = (format.json_schema.schema.properties as Record<string, unknown>);
      expect(Object.keys(schemaProperties)).toEqual(['tags', 'description', 'confidence']);
      const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('user');
      expect(messages[0].content).toHaveLength(3);
      expect(messages[0].content[0]).toMatchObject({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(first).toString('base64') } });
      expect(messages[0].content[1]).toMatchObject({ type: 'image_url', image_url: { url: 'data:image/png;base64,' + Buffer.from(second).toString('base64') } });
      expect(messages[0].content[2]).toEqual({ type: 'text', text: LMSTUDIO_PROMPT });
      expect(LMSTUDIO_PROMPT.endsWith(' Return 4 to 10 different tags. Never repeat a tag. Tag only what is there, never what is missing. Do not tag the picture itself, such as screenshot, rendered, 3d or background. Then describe the asset in one or two sentences.')).toBe(true);
    } finally {
      await fake.close();
    }
  });

  it('tells the model colours and materials are not shown when materialsIncomplete is set', async () => {
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/v1/chat/completions') {
        return sendJson(response, 200, completion(JSON.stringify({ tags: ['shape'], description: 'A geometric shape.', confidence: 0.7 })));
      }
      return sendJson(response, 404, {});
    });
    try {
      const result = await createLmStudioModel({ baseURL: fake.url, model: 'qwen/qwen3-vl-4b' }).analyze([{ bytes: new Uint8Array([1]) }], { materialsIncomplete: true });
      expect(result).toMatchObject({ ok: true, tags: ['shape'] });
      const chat = fake.requests.find(request => request.path === '/v1/chat/completions')!;
      const messages = chat.body.messages as Array<{ content: Array<Record<string, unknown>> }>;
      const prompt = messages[0].content.at(-1)!.text as string;
      expect(prompt).toBe(LMSTUDIO_PROMPT + ' ' + MATERIALS_INCOMPLETE_PROMPT);
      expect(prompt).toMatch(/materialsIncomplete/i);
      expect(prompt).toMatch(/colours and materials are not shown and must not be tagged/i);
    } finally {
      await fake.close();
    }
  });

  it('strips leading think blocks and never mixes reasoning_content into output', async () => {
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/v1/chat/completions') {
        return sendJson(response, 200, completion(
          '<think>Reasoning that must not leak.\n</think>' + JSON.stringify({ tags: ['vase'], description: 'A ceramic vase.', confidence: 0.7 }),
          'stop',
          { reasoning_content: 'more hidden reasoning' },
        ));
      }
      return sendJson(response, 404, { error: { message: 'not found' } });
    });
    try {
      const result = await createLmStudioModel({ baseURL: fake.url, model: 'qwen/qwen3-vl-4b' }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result).toMatchObject({ ok: true, tags: ['vase'], description: 'A ceramic vase.' });
      expect(JSON.stringify(result)).not.toContain('Reasoning');
    } finally {
      await fake.close();
    }
  });

  it('lists available image-capable models when the requested model is missing or cannot read images', async () => {
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/api/v1/models') {
        return sendJson(response, 200, modelList([
          { type: 'llm', key: 'other/vision-model', capabilities: { vision: true } },
          { type: 'llm', key: 'text/only-model', capabilities: { vision: false } },
          { type: 'embedding', key: 'embed/model' },
        ]));
      }
      return sendJson(response, 404, {});
    });
    try {
      const missing = await createLmStudioModel({ baseURL: fake.url }).checkModel?.();
      expect(missing).toMatchObject({ ok: false, availableModels: ['other/vision-model'] });
      expect(missing?.reason).toContain('qwen/qwen3-vl-4b');
      const nonVision = await createLmStudioModel({ baseURL: fake.url, model: 'text/only-model' }).checkModel?.();
      expect(nonVision).toMatchObject({ ok: false, availableModels: ['other/vision-model'] });
      expect(nonVision?.reason).toMatch(/cannot read images/i);
      const present = await createLmStudioModel({ baseURL: fake.url, model: 'other/vision-model' }).checkModel?.();
      expect(present).toMatchObject({ ok: true });
    } finally {
      await fake.close();
    }
  });

  it('falls back to the OpenAI /v1/models list when /api/v1/models is unavailable', async () => {
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/api/v1/models') return sendJson(response, 404, { error: { message: 'not found' } });
      if (recorded.path === '/v1/models') return sendJson(response, 200, { object: 'list', data: [{ id: 'fallback/vision', object: 'model' }] });
      return sendJson(response, 404, {});
    });
    try {
      expect(await createLmStudioModel({ baseURL: fake.url, model: 'fallback/vision' }).checkModel?.()).toMatchObject({ ok: true, capabilityKnown: false });
      const missing = await createLmStudioModel({ baseURL: fake.url, model: 'missing/vision' }).checkModel?.();
      expect(missing).toMatchObject({ ok: false, capabilityKnown: false, availableModels: ['fallback/vision'] });
    } finally {
      await fake.close();
    }
  });

  it('refuses non-loopback model-server addresses before any request', () => {
    expect(normalizeModelServer('http://127.0.0.1:1234')).toBe('http://127.0.0.1:1234');
    expect(normalizeModelServer('http://127.0.0.1:1234/')).toBe('http://127.0.0.1:1234');
    expect(normalizeModelServer('http://localhost:1234')).toBe('http://localhost:1234');
    expect(normalizeModelServer('http://127.0.0.2:1234')).toBe('http://127.0.0.2:1234');
    expect(normalizeModelServer('http://[::1]:1234')).toBe('http://[::1]:1234');
    for (const bad of ['http://example.com:1234', 'http://192.168.1.10:1234', 'http://0.0.0.0:1234', 'http://127.0.0.1.evil.test:1234', 'http://user:pass@127.0.0.1:1234', 'http://127.0.0.1:1234/v1', 'ftp://127.0.0.1:1234']) {
      expect(() => normalizeModelServer(bad), bad).toThrow(/loopback|Invalid LM Studio address|credentials|path|http/i);
    }
  });

  it('reports server not running, timeout, connection loss, malformed, cut-off, and HTTP/auth errors as typed failures', async () => {
    const closed = await closedPortUrl();
    const closedAdapter = createLmStudioModel({ baseURL: closed, listTimeoutMs: 500, timeoutMs: 500 });
    const unavailable = await closedAdapter.checkModel?.();
    expect(unavailable).toMatchObject({ ok: false });
    expect(unavailable?.reason).toMatch(/not reachable|Start LM Studio/i);
    expect(await closedAdapter.analyze([{ bytes: new Uint8Array([1]) }])).toMatchObject({ ok: false, kind: 'connection', fatal: true });

    const hanging = await startFakeLmStudio(() => {
      /* leave the response open until closed */
    });
    try {
      const timeout = await createLmStudioModel({ baseURL: hanging.url, timeoutMs: 60 }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(timeout).toMatchObject({ ok: false, kind: 'timeout', fatal: true });
      if (timeout.ok) throw new Error('expected timeout');
      expect(timeout.reason).toMatch(/timed out/i);
    } finally {
      await hanging.close();
    }

    const dropped = await startFakeLmStudio((_recorded, _index, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"choices":[');
      response.socket?.destroy();
    });
    try {
      const lost = await createLmStudioModel({ baseURL: dropped.url, timeoutMs: 1000 }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(lost).toMatchObject({ ok: false, kind: 'connection', fatal: true });
    } finally {
      await dropped.close();
    }

    const sequence = [
      { status: 200, body: completion('not json', 'stop') },
      { status: 200, body: completion('{"tags":["cut', 'length') },
      { status: 200, body: completion(null, 'stop', { reasoning_content: 'only reasoning' }) },
      { status: 200, body: completion(JSON.stringify({ tags: 'not-an-array', description: 'desc', confidence: 0.5 }), 'stop') },
      { status: 401, body: { error: { type: 'authentication_error', message: 'bad token lm-secret-in-error' } } },
      { status: 400, body: { error: { type: 'invalid_request_error', message: 'model does not support images' } } },
    ];
    const weird = await startFakeLmStudio((_recorded, index, response) => {
      const entry = sequence[index] ?? sequence[0];
      return sendJson(response, entry.status, entry.body);
    });
    process.env.LM_API_TOKEN = 'lm-secret-in-error';
    try {
      const adapter = createLmStudioModel({ baseURL: weird.url, model: 'custom/vision-model' });
      const image = [{ bytes: new Uint8Array([1]) }];
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'malformed', fatal: false, retryable: true });
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'max_tokens', fatal: false, retryable: true });
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'malformed', fatal: false, retryable: true });
      const badShape = await adapter.analyze(image);
      expect(badShape).toMatchObject({ ok: true, tags: 'not-an-array' });
      const auth = await adapter.analyze(image);
      expect(auth).toMatchObject({ ok: false, kind: 'auth', fatal: true });
      if (auth.ok) throw new Error('expected auth failure');
      expect(auth.reason).toContain('LM_API_TOKEN');
      expect(auth.reason).toContain('refused the API token');
      expect(auth.reason).toContain('Developer page > Server Settings > Manage Tokens');
      expect(auth.reason).not.toContain('lm-secret-in-error');
      const badRequest = await adapter.analyze(image);
      expect(badRequest).toMatchObject({ ok: false, kind: 'api_error', fatal: true });
      if (badRequest.ok) throw new Error('expected API failure');
      expect(badRequest.reason).toContain('invalid_request_error');
      expect(badRequest.reason).toContain('model does not support images');
    } finally {
      await weird.close();
    }
  });

  it('does not follow redirects or leak a token to another address', async () => {
    const previousToken = process.env.LM_API_TOKEN;
    process.env.LM_API_TOKEN = 'lm-redirect-secret';
    const redirectTarget = await startFakeLmStudio((_recorded, _index, response) => sendJson(response, 200, completion(JSON.stringify({ tags: ['bad'], description: 'Should not be reached.', confidence: 0.5 }))));
    const redirector = await startFakeLmStudio((_recorded, _index, response) => {
      response.writeHead(302, { location: redirectTarget.url + '/v1/chat/completions' });
      response.end();
    });
    try {
      const result = await createLmStudioModel({ baseURL: redirector.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result).toMatchObject({ ok: false, fatal: true });
      if (result.ok) throw new Error('expected redirect failure');
      expect(result.reason).not.toContain('lm-redirect-secret');
      expect(redirector.requests).toHaveLength(1);
      expect(redirector.requests[0].headers.authorization).toBe('Bearer lm-redirect-secret');
      expect(redirectTarget.requests).toHaveLength(0);
    } finally {
      if (previousToken === undefined) delete process.env.LM_API_TOKEN;
      else process.env.LM_API_TOKEN = previousToken;
      await redirector.close();
      await redirectTarget.close();
    }
  });

  it('distinguishes a missing LM Studio token from a refused token and names LM_API_TOKEN and Developer settings without printing the token', async () => {
    const previousToken = process.env.LM_API_TOKEN;
    const body = { error: { message: 'An LM Studio API token is required. Create one in Developer page > Server Settings > Manage Tokens.', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } };
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/v1/chat/completions' || recorded.path === '/api/v1/models') return sendJson(response, 401, body);
      return sendJson(response, 404, {});
    });
    try {
      delete process.env.LM_API_TOKEN;
      const missingModelCheck = await createLmStudioModel({ baseURL: fake.url }).checkModel?.();
      expect(missingModelCheck).toMatchObject({ ok: false });
      expect(missingModelCheck?.reason).toContain('LM_API_TOKEN');
      expect(missingModelCheck?.reason).toContain('LM Studio Developer page > Server Settings > Manage Tokens');
      expect(missingModelCheck?.reason).toMatch(/requires an API token/i);
      const missingAnalyze = await createLmStudioModel({ baseURL: fake.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(missingAnalyze).toMatchObject({ ok: false, kind: 'auth', fatal: true });
      if (missingAnalyze.ok) throw new Error('expected missing-token failure');
      expect(missingAnalyze.reason).toContain('LM_API_TOKEN');
      expect(missingAnalyze.reason).toContain('Developer page > Server Settings > Manage Tokens');
      expect(missingAnalyze.reason).not.toMatch(/refused the API token/i);
      expect(fake.requests[0].headers.authorization).toBeUndefined();

      process.env.LM_API_TOKEN = 'lm-dummy-refused-secret';
      const refusedModelCheck = await createLmStudioModel({ baseURL: fake.url }).checkModel?.();
      expect(refusedModelCheck).toMatchObject({ ok: false });
      expect(refusedModelCheck?.reason).toMatch(/refused the API token/i);
      expect(refusedModelCheck?.reason).toContain('LM_API_TOKEN');
      expect(refusedModelCheck?.reason).toContain('Developer page > Server Settings > Manage Tokens');
      expect(refusedModelCheck?.reason).not.toContain('lm-dummy-refused-secret');
      const refusedAnalyze = await createLmStudioModel({ baseURL: fake.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(refusedAnalyze).toMatchObject({ ok: false, kind: 'auth', fatal: true });
      if (refusedAnalyze.ok) throw new Error('expected refused-token failure');
      expect(refusedAnalyze.reason).toMatch(/refused the API token/i);
      expect(refusedAnalyze.reason).not.toContain('lm-dummy-refused-secret');
      const lastRequest = fake.requests[fake.requests.length - 1];
      expect(lastRequest.headers.authorization).toBe('Bearer lm-dummy-refused-secret');
    } finally {
      if (previousToken === undefined) delete process.env.LM_API_TOKEN;
      else process.env.LM_API_TOKEN = previousToken;
      await fake.close();
    }
  });
});

describe('LM Studio output validation', () => {
  it('reduces repeated tags to distinct tags through existing validation and cleanly rejects over-limit raw tag arrays', async () => {
    const fake = await startFakeLmStudio((recorded, _index, response) => {
      if (recorded.path === '/v1/chat/completions') {
        return sendJson(response, 200, completion(JSON.stringify({
          tags: ['no-annotation', 'no-annotation', 'crate', 'Crate', ' crate '],
          description: 'A crate with repeated tags.',
          confidence: 0.9,
        })));
      }
      return sendJson(response, 404, {});
    });
    try {
      const result = await createLmStudioModel({ baseURL: fake.url, model: 'qwen/qwen3-vl-4b' }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected success');
      const validated = validateModelOutput(result);
      expect(validated.ok).toBe(true);
      if (!validated.ok) throw new Error('expected valid output');
      expect(validated.validated.tags).toEqual(['no-annotation', 'crate']);
      const tooMany = validateModelOutput({
        tags: Array.from({ length: 33 }, () => 'no-annotation'),
        description: 'Too many raw tags.',
        confidence: 0.9,
      });
      expect(tooMany).toMatchObject({ ok: false });
      if (tooMany.ok) throw new Error('expected rejection');
      expect(tooMany.reason).toMatch(/at most 32 tags/i);
    } finally {
      await fake.close();
    }
  });
});

describe('suggestion model labels', () => {
  it('includes the provider and real model within the server model-field limit without control characters', () => {
    expect(formatSuggestionModel('lmstudio', 'qwen/qwen3-vl-4b')).toBe('lmstudio:qwen/qwen3-vl-4b');
    expect(formatSuggestionModel('anthropic', 'claude-opus-5-6')).toBe('anthropic:claude-opus-5-6');
    const long = formatSuggestionModel('lmstudio', 'm'.repeat(300));
    expect([...long].length).toBeLessThanOrEqual(128);
    expect(long.startsWith('lmstudio:')).toBe(true);
    expect(formatSuggestionModel('lmstudio', 'bad\u0001model')).toBe('lmstudio:bad model');
  });
});
