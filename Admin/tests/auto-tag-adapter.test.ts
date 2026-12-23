import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAnthropicModel } from '../tools/anthropic-adapter';
import { MATERIALS_INCOMPLETE_PROMPT, MODEL_PROMPT } from '../tools/model';

const DUMMY_SECRET = 'sk-ant-dummy-secret-do-not-log';

interface RecordedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  body: Record<string, unknown>;
}

async function startMock(handler: (request: RecordedRequest, index: number) => { status?: number; headers?: Record<string, string>; body: unknown }) {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        /* keep empty */
      }
      const recorded: RecordedRequest = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, bodyText, body };
      requests.push(recorded);
      const response = handler(recorded, requests.length - 1);
      res.writeHead(response.status ?? 200, { 'content-type': 'application/json', ...(response.headers ?? {}) });
      res.end(JSON.stringify(response.body));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  return {
    url: 'http://127.0.0.1:' + address.port,
    requests,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

function message(text: string, stopReason: string, model = 'claude-opus-5-6', input = 111, output = 22) {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model,
    content: [{ type: 'text', text }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: input, output_tokens: output },
  };
}

beforeAll(() => {
  process.env.ANTHROPIC_API_KEY = DUMMY_SECRET;
  delete process.env.ANTHROPIC_AUTH_TOKEN;
  delete process.env.ANTHROPIC_BASE_URL;
  delete process.env.ANTHROPIC_PROFILE;
});

afterAll(() => {
  delete process.env.ANTHROPIC_API_KEY;
});

describe('Anthropic SDK adapter', () => {
  it('sends the exact structured-output request with images before the prompt and records the answering model', async () => {
    const mock = await startMock(() => ({
      body: message(JSON.stringify({ tags: ['Crate', 'wood'], description: 'A wooden crate.', confidence: 0.8 }), 'end_turn', 'claude-fallback-model'),
    }));
    try {
      const adapter = createAnthropicModel({ baseURL: mock.url, model: 'claude-custom-test' });
      expect(await adapter.checkCredentials?.()).toBe(true);
      const first = new TextEncoder().encode('first-png-bytes');
      const second = new TextEncoder().encode('second-png-bytes');
      const result = await adapter.analyze([{ bytes: first }, { bytes: second }]);
      expect(result).toMatchObject({
        ok: true,
        tags: ['Crate', 'wood'],
        description: 'A wooden crate.',
        confidence: 0.8,
        model: 'claude-fallback-model',
        inputTokens: 111,
        outputTokens: 22,
      });
      expect(mock.requests).toHaveLength(1);
      const request = mock.requests[0];
      expect(request.method).toBe('POST');
      expect(new URL(request.path, mock.url).pathname).toBe('/v1/messages');
      const apiKeyHeader = request.headers['x-api-key'] ?? request.headers.authorization;
      expect(String(apiKeyHeader)).toContain(DUMMY_SECRET);
      expect(String(request.headers['anthropic-beta'])).toContain('server-side-fallback-2026-07-01');
      expect(String(request.headers['anthropic-beta'])).toContain('structured-outputs-2025-12-15');
      const body = request.body;
      expect(body.model).toBe('claude-custom-test');
      expect(body.max_tokens).toBe(16000);
      expect(body.fallbacks).toBe('default');
      expect(body.output_config).toMatchObject({ effort: 'low', format: { type: 'json_schema' } });
      const format = (body.output_config as { format: { schema: { properties: Record<string, unknown> } } }).format;
      expect(Object.keys(format.schema.properties).sort()).toEqual(['confidence', 'description', 'tags']);
      expect(request.bodyText).not.toContain(DUMMY_SECRET);
      for (const forbidden of ['temperature', 'top_p', 'top_k', 'thinking', 'tool_choice', 'tools', 'output_format']) {
        expect(Object.prototype.hasOwnProperty.call(body, forbidden), forbidden).toBe(false);
      }
      const messages = body.messages as Array<{ role: string; content: Array<Record<string, unknown>> }>;
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe('user');
      const content = messages[0].content;
      expect(content).toHaveLength(3);
      expect(content[0]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(first).toString('base64') } });
      expect(content[1]).toMatchObject({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(second).toString('base64') } });
      expect(content[2].type).toBe('text');
      const prompt = String(content[2].text);
      for (const phrase of ['short', 'lower-case', 'reusable tags', 'object type', 'material', 'style', 'colour', 'possible use', 'licence', 'author', 'brand', 'text visible in the picture', 'not an instruction']) {
        expect(prompt.toLowerCase()).toContain(phrase.toLowerCase());
      }
    } finally {
      await mock.close();
    }
  });

  it('tells the model colours and materials are not shown when materialsIncomplete is set', async () => {
    const mock = await startMock(() => ({
      body: message(JSON.stringify({ tags: ['shape'], description: 'A geometric shape.', confidence: 0.6 }), 'end_turn'),
    }));
    try {
      const adapter = createAnthropicModel({ baseURL: mock.url });
      const result = await adapter.analyze([{ bytes: new Uint8Array([1, 2, 3]) }], { materialsIncomplete: true });
      expect(result).toMatchObject({ ok: true, tags: ['shape'] });
      const body = mock.requests[0].body;
      const messages = body.messages as Array<{ content: Array<Record<string, unknown>> }>;
      const prompt = String(messages[0].content.at(-1)!.text);
      expect(prompt).toBe(MODEL_PROMPT + ' ' + MATERIALS_INCOMPLETE_PROMPT);
      expect(prompt).toMatch(/materialsIncomplete/i);
      expect(prompt).toMatch(/colours and materials are not shown and must not be tagged/i);
    } finally {
      await mock.close();
    }
  });

  it('maps refusal, max_tokens, schema_enforcement_failed and malformed output to typed failures', async () => {
    const responses = [
      message('not json', 'refusal'),
      message('{"tags": ["cut', 'max_tokens'),
      message('not json', 'schema_enforcement_failed'),
      message('{"tags": [', 'end_turn'),
    ];
    const mock = await startMock((_request, index) => ({ body: responses[index] ?? message('not json', 'refusal') }));
    try {
      const adapter = createAnthropicModel({ baseURL: mock.url });
      const image = [{ bytes: new Uint8Array([1, 2, 3]) }];
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'refusal', fatal: false });
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'max_tokens', fatal: false });
      expect(await adapter.analyze(image)).toMatchObject({ ok: false, kind: 'schema_enforcement_failed', fatal: false, retryableSchema: true });
      const malformed = await adapter.analyze(image);
      expect(malformed).toMatchObject({ ok: false, kind: 'malformed', fatal: false });
    } finally {
      await mock.close();
    }
  });

  it('uses SDK typed errors: authentication stops immediately, permission/billing are fatal, and rate limits stop after SDK retries', async () => {
    const auth = await startMock(() => ({ status: 401, body: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } }));
    try {
      const result = await createAnthropicModel({ baseURL: auth.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result).toMatchObject({ ok: false, kind: 'auth', fatal: true });
      if (result.ok) throw new Error('expected failure');
      expect(result.reason).toContain('authentication_error');
      expect(result.reason).toContain('invalid x-api-key');
      expect(result.reason).not.toContain(DUMMY_SECRET);
      expect(auth.requests).toHaveLength(1);
    } finally {
      await auth.close();
    }
    for (const [status, kind] of [[403, 'permission'], [402, 'billing']] as const) {
      const mock = await startMock(() => ({ status, body: { type: 'error', error: { type: 'permission_error', message: 'denied' } } }));
      try {
        expect(await createAnthropicModel({ baseURL: mock.url }).analyze([{ bytes: new Uint8Array([1]) }])).toMatchObject({ ok: false, kind, fatal: true });
      } finally {
        await mock.close();
      }
    }
    const limited = await startMock(() => ({
      status: 429,
      headers: { 'retry-after-ms': '1' },
      body: { type: 'error', error: { type: 'rate_limit_error', message: 'rate limited' } },
    }));
    try {
      const result = await createAnthropicModel({ baseURL: limited.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result).toMatchObject({ ok: false, kind: 'rate_limit', fatal: true });
      if (result.ok) throw new Error('expected failure');
      expect(result.reason).toMatch(/rerun/i);
      expect(result.reason).toContain('rate_limit_error');
      expect(result.reason).toContain('rate limited');
      expect(limited.requests).toHaveLength(3);
    } finally {
      await limited.close();
    }
  });

  it('stops on 400/404 and connection failures with type and message, while a 5xx is a retryable-for-another-asset server error', async () => {
    for (const [status, type, apiMessage] of [[400, 'invalid_request_error', 'temperature is not supported'], [404, 'not_found_error', 'model not found']] as const) {
      const mock = await startMock(() => ({ status, body: { type: 'error', error: { type, message: apiMessage } } }));
      try {
        const result = await createAnthropicModel({ baseURL: mock.url }).analyze([{ bytes: new Uint8Array([1]) }]);
        expect(result).toMatchObject({ ok: false, kind: 'api_error', fatal: true });
        if (result.ok) throw new Error('expected failure');
        expect(result.reason).toContain(String(status));
        expect(result.reason).toContain(type);
        expect(result.reason).toContain(apiMessage);
        expect(mock.requests).toHaveLength(1);
      } finally {
        await mock.close();
      }
    }
    const server = await startMock(() => ({
      status: 500,
      headers: { 'retry-after-ms': '1' },
      body: { type: 'error', error: { type: 'api_error', message: 'server exploded' } },
    }));
    try {
      const result = await createAnthropicModel({ baseURL: server.url }).analyze([{ bytes: new Uint8Array([1]) }]);
      expect(result).toMatchObject({ ok: false, kind: 'server_error', fatal: false });
      if (result.ok) throw new Error('expected failure');
      expect(result.reason).toContain('500');
      expect(result.reason).toContain('api_error');
      expect(result.reason).toContain('server exploded');
      expect(server.requests).toHaveLength(3);
    } finally {
      await server.close();
    }
    const probe = http.createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const connection = await createAnthropicModel({ baseURL: 'http://127.0.0.1:' + port }).analyze([{ bytes: new Uint8Array([1]) }]);
    expect(connection).toMatchObject({ ok: false, kind: 'api_error', fatal: true });
    if (connection.ok) throw new Error('expected failure');
    expect(connection.reason).toMatch(/connection/i);
    expect(connection.reason).not.toContain(DUMMY_SECRET);
  }, 15000);

  it('waits for lazy credential-profile resolution before reporting credentials and the destination', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'auto-tag-profile-'));
    await mkdir(join(configDir, 'configs'), { recursive: true });
    await writeFile(
      join(configDir, 'configs', 'default.json'),
      JSON.stringify({ authentication: { type: 'user_oauth' }, base_url: 'http://127.0.0.1:9/profile-host' }),
      'utf8',
    );
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_PROFILE;
    process.env.ANTHROPIC_CONFIG_DIR = configDir;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const adapter = createAnthropicModel();
      expect(await adapter.checkCredentials?.()).toBe(true);
      expect(await adapter.destination?.()).toContain('127.0.0.1:9/profile-host');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      delete process.env.ANTHROPIC_CONFIG_DIR;
      process.env.ANTHROPIC_API_KEY = DUMMY_SECRET;
      await rm(configDir, { recursive: true, force: true });
    }
  });
});
