import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startService, type Service } from '../e2e/fixture.ts';
import { startWorker } from '../e2e/agent-fixture.ts';
import { loadState, stateKey, type AutoTagState, type AutoTagStateEntry } from '../tools/auto-tag-state.ts';
import { runAutoTag } from '../tools/auto-tag-core.ts';
import { createAnthropicModel } from '../tools/anthropic-adapter.ts';
import type { ModelFailure, ModelImage, ModelOutcome, ModelSuccess, VisionModel } from '../tools/model.ts';

const DUMMY_SECRET = 'sk-ant-dummy-auto-tag-secret-never-log';
const ASSET_NAMES = ['auto-a', 'auto-b', 'auto-c', 'auto-d', 'auto-e', 'auto-f', 'auto-g', 'auto-h'];

interface TestAsset {
  id: string;
  name: string;
  revision: string;
  type: string;
  extension: string;
  archivedAt: string | null;
  available: boolean;
}

let service: Service;
let worker: ChildProcess | undefined;
let assets = new Map<string, TestAsset>();
let captureIds = new Map<string, string>();
const agentTokens: { token: string; file: string }[] = [];
let tokenCursor = 0;

function adminHeaders() {
  return { Authorization: 'Bearer ' + service.tokens.admin, 'Content-Type': 'application/json' };
}

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const response = await fetch(url, init);
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}

async function adminAssets(): Promise<TestAsset[]> {
  const result = await jsonFetch<{ items: TestAsset[] }>(service.origin + '/api/v1/assets?pageSize=100', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  });
  expect(result.status).toBe(200);
  return result.body.items;
}

async function rescan(target: Service): Promise<void> {
  const created = await jsonFetch<{ id: string; statusUrl: string }>(target.origin + '/api/v1/rescans', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + target.tokens.admin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: '{}',
  });
  expect(created.status).toBe(202);
  let status = 'queued';
  const deadline = Date.now() + 20000;
  while ((status === 'queued' || status === 'running') && Date.now() < deadline) {
    await new Promise(resolvePause => setTimeout(resolvePause, 100));
    const check = await jsonFetch<{ status: string }>(target.origin + created.body.statusUrl, {
      headers: { Authorization: 'Bearer ' + target.tokens.admin },
    });
    status = check.body.status;
  }
  expect(status).toBe('succeeded');
}

async function prepareCapture(asset: TestAsset): Promise<string> {
  const created = await jsonFetch<{ id: string }>(service.origin + '/api/v1/assets/' + asset.id + '/captures', {
    method: 'POST',
    headers: { ...adminHeaders(), 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ assetRevision: asset.revision, preset: asset.type === 'model' ? 'model-v1' : 'image-v1' }),
  });
  expect(created.status).toBe(202);
  let status = 'queued';
  for (let attempt = 0; attempt < 200 && (status === 'queued' || status === 'running'); attempt++) {
    await new Promise(resolvePause => setTimeout(resolvePause, 100));
    const check = await jsonFetch<{ status: string; errorCode: string | null }>(service.origin + '/api/v1/captures/' + created.body.id, {
      headers: { Authorization: 'Bearer ' + service.tokens.admin },
    });
    status = check.body.status;
  }
  expect(status).toBe('succeeded');
  return created.body.id;
}

async function annotationOf(assetId: string): Promise<{ version: number; tags: string[]; description: string }> {
  const result = await jsonFetch<{ version: number; tags: string[]; description: string }>(
    service.origin + '/api/v1/assets/' + assetId + '/annotations',
    { headers: adminHeaders() },
  );
  expect(result.status).toBe(200);
  return result.body;
}

async function patchAnnotation(asset: TestAsset, payload: { expectedVersion: number; tags: string[]; description: string }) {
  const result = await jsonFetch(service.origin + '/api/v1/assets/' + asset.id + '/annotations', {
    method: 'PATCH',
    headers: { ...adminHeaders(), 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ assetRevision: asset.revision, ...payload }),
  });
  expect(result.status).toBe(200);
}

function allocToken(): { token: string; file: string } {
  const token = agentTokens[tokenCursor % agentTokens.length];
  tokenCursor++;
  return token;
}

async function preloadState(
  name: string,
  asset: TestAsset,
  captureId: string,
  extra: Partial<AutoTagStateEntry> = {},
): Promise<string> {
  const annotation = await annotationOf(asset.id);
  const entry: AutoTagStateEntry = {
    assetId: asset.id,
    assetRevision: asset.revision,
    expectedVersion: annotation.version,
    captureKey: randomUUID(),
    suggestionKey: randomUUID(),
    captureId,
    ...extra,
  };
  const state: AutoTagState = { version: 1, entries: { [stateKey(asset.id, asset.revision)]: entry } };
  const path = join(service.directory, name + '.json');
  await writeFile(path, JSON.stringify(state, null, 2));
  return path;
}

function success(overrides: Partial<ModelSuccess> = {}): ModelSuccess {
  return {
    ok: true,
    tags: ['crate', 'wood'],
    description: 'A wooden crate.',
    confidence: 0.8,
    model: 'claude-opus-5-6',
    inputTokens: 100,
    outputTokens: 20,
    ...overrides,
  };
}

function failure(kind: ModelFailure['kind'], overrides: Partial<ModelFailure> = {}): ModelFailure {
  return { ok: false, kind, reason: 'Model ' + kind + '.', fatal: false, ...overrides };
}

function fakeModel(script: ModelOutcome | ((call: number, images: ModelImage[]) => ModelOutcome | Promise<ModelOutcome>)) {
  let calls = 0;
  let factories = 0;
  const imagesReceived: ModelImage[][] = [];
  const model: VisionModel = {
    async analyze(images) {
      const index = calls;
      calls++;
      imagesReceived.push(images);
      return typeof script === 'function' ? script(index, images) : script;
    },
  };
  return {
    createModel: () => {
      factories++;
      return model;
    },
    model,
    get calls() {
      return calls;
    },
    get factories() {
      return factories;
    },
    imagesReceived,
  };
}

async function runCore(
  assetIds: string[],
  stateFile: string,
  createModel: () => VisionModel | Promise<VisionModel>,
  options: { dryRun?: boolean; consentSendImages?: boolean; capturePollMs?: number } = {},
) {
  const token = allocToken().token;
  const lines: string[] = [];
  const result = await runAutoTag({
    server: service.origin,
    token,
    assetIds,
    stateFile,
    dryRun: options.dryRun ?? false,
    consentSendImages: options.consentSendImages ?? true,
    capturePollMs: options.capturePollMs ?? 100,
    createModel,
    output: line => lines.push(line),
  });
  return { result, output: lines.join('\n'), token };
}

async function pendingSuggestions(assetId: string) {
  const result = await jsonFetch<{ items: Array<{ id: string; assetId: string; model: string; tags: string[]; description: string; confidence: number; captureIds: string[]; status: string }> }>(
    service.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100',
    { headers: { Authorization: 'Bearer ' + service.tokens.admin } },
  );
  expect(result.status).toBe(200);
  return result.body.items.filter(item => item.assetId === assetId);
}

async function startMockAnthropic(handler: () => { status?: number; headers?: Record<string, string>; body: unknown }) {
  const requests: string[] = [];
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      requests.push(Buffer.concat(chunks).toString('utf8'));
      const result = handler();
      response.writeHead(result.status ?? 200, { 'content-type': 'application/json', ...(result.headers ?? {}) });
      response.end(JSON.stringify(result.body));
    });
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as { port: number };
  return { url: 'http://127.0.0.1:' + address.port, requests, close: () => new Promise<void>(resolveClose => server.close(() => resolveClose())) };
}

function anthropicMessage(text: string) {
  return {
    id: 'msg_fake',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-6',
    content: [{ type: 'text', text }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  };
}

async function claimHasNoJob(target: Service): Promise<void> {
  const claimed = await jsonFetch<{ job: unknown }>(target.origin + '/api/v1/worker/claims', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + target.tokens['capture-worker'], 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ scopeDigest: '0'.repeat(64) }),
  });
  expect(claimed.status).toBe(200);
  expect(claimed.body.job).toBeNull();
}

function runCli(args: string[], envOverrides: Record<string, string | undefined>) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return new Promise<{ code: number | null; stdout: string; stderr: string }>(resolveRun => {
    const child = spawn(process.execPath, [resolve('node_modules/tsx/dist/cli.mjs'), resolve('tools/auto-tag.ts'), ...args], {
      cwd: resolve('.'),
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', chunk => { stdout += String(chunk); });
    child.stderr?.on('data', chunk => { stderr += String(chunk); });
    child.once('exit', code => resolveRun({ code, stdout, stderr }));
  });
}

beforeAll(async () => {
  service = await startService();
  const png = await readFile(join(service.root, 'picture.png'));
  for (const name of ASSET_NAMES) await writeFile(join(service.root, name + '.png'), png);
  await rescan(service);
  const all = await adminAssets();
  assets = new Map(all.map(asset => [asset.name, asset]));
  const executable = resolve('../Server/target/debug/asset-nexus-server.exe');
  const tokenDir = join(service.directory, 'extra-agents');
  await mkdir(tokenDir, { recursive: true });
  for (let index = 0; index < 24; index++) {
    const file = join(tokenDir, 'agent-' + index + '.txt');
    const created = spawnSync(executable, ['token', 'create', '--state', service.state, '--role', 'agent', '--output-file', file], { windowsHide: true });
    expect(created.status).toBe(0);
    agentTokens.push({ token: (await readFile(file, 'utf8')).trim(), file });
  }
  worker = await startWorker(service);
  const prepared = await Promise.all(
    ['auto-b.png', 'auto-c.png', 'auto-d.png', 'auto-e.png', 'auto-f.png'].map(async name => {
      const asset = assets.get(name)!;
      return [name, await prepareCapture(asset)] as const;
    }),
  );
  captureIds = new Map(prepared);
}, 60000);

afterAll(async () => {
  delete process.env.ANTHROPIC_API_KEY;
  if (worker && worker.exitCode === null) {
    await new Promise<void>(resolveExit => {
      worker!.once('exit', () => resolveExit());
      worker!.kill();
    });
  }
  await service?.stop();
});

describe('auto-tag tool with a fake model and the real server', () => {
  it('runs one asset end to end up to the review page and keeps state free of tokens and images', async () => {
    const asset = assets.get('auto-a.png')!;
    const statePath = join(service.directory, 'success-state.json');
    const fake = fakeModel(
      success({
        tags: ['Crate', '  Wood  ', 'brown'],
        description: 'A brown wooden crate.',
        confidence: 0.75,
        model: 'claude-fallback-2',
        inputTokens: 321,
        outputTokens: 45,
      }),
    );
    const { result, output, token } = await runCore([asset.id], statePath, fake.createModel);
    expect(result).toMatchObject({ exitCode: 0, submitted: 1, skipped: 0, failed: 0, inputTokens: 321, outputTokens: 45 });
    expect(fake.factories).toBe(1);
    expect(fake.calls).toBe(1);
    expect(fake.imagesReceived[0]).toHaveLength(1);
    expect(fake.imagesReceived[0][0].bytes[0]).toBe(0x89);
    for (const phrase of [
      'Anthropic API',
      'api.anthropic.com',
      'claude-opus-5-6',
      'Maximum images: 1',
      '30-day data retention',
      'leave this computer',
      'asset names',
      'Submitted: 1',
      'Skipped: 0',
      'Failed: 0',
      'Input tokens: 321',
      'Output tokens: 45',
      'pricing',
    ]) {
      expect(output).toContain(phrase);
    }
    const stateText = await readFile(statePath, 'utf8');
    expect(stateText).not.toContain(token);
    expect(stateText).not.toContain('iVBORw0KGgo');
    expect(stateText).not.toMatch(/[A-Za-z0-9+/]{200,}/);
    const state = JSON.parse(stateText) as AutoTagState;
    const entry = state.entries[stateKey(asset.id, asset.revision)];
    expect(entry.validated).toEqual({ tags: ['Crate', 'Wood', 'brown'], description: 'A brown wooden crate.', confidence: 0.75 });
    expect(entry.model).toBe('claude-fallback-2');
    expect(entry.captureId).toBeTruthy();
    expect(entry.suggestionId).toBeTruthy();
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      model: 'claude-fallback-2',
      tags: ['Crate', 'Wood', 'brown'],
      description: 'A brown wooden crate.',
      confidence: 0.75,
      status: 'pending',
    });
    expect(pending[0].captureIds).toEqual([entry.captureId]);

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
      await page.goto(service.origin + '/admin/review');
      await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await page.getByRole('heading', { name: 'AI suggestions', exact: true }).waitFor({ state: 'visible' });
      const descriptionBox = page.getByRole('textbox', { name: 'Final reviewed description' });
      await descriptionBox.waitFor({ state: 'visible' });
      expect(await descriptionBox.inputValue()).toContain('A brown wooden crate.');
      await page.getByText('claude-fallback-2', { exact: true }).first().waitFor({ state: 'visible' });
      const outputDir = resolve('../TestResults/bulk-release/a5');
      await mkdir(outputDir, { recursive: true });
      await page.screenshot({ path: join(outputDir, 'auto-tag-review.png'), fullPage: true });
    } finally {
      await browser.close();
    }
  }, 60000);

  it('dry run and missing consent construct no model, create no capture and write no state', async () => {
    const isolated = await startService();
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'dry-state.json');
      let factories = 0;
      const createModel = () => {
        factories++;
        throw new Error('Model must not be constructed.');
      };
      const dryLines: string[] = [];
      const dry = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        assetIds: [picture.id],
        stateFile: statePath,
        dryRun: true,
        consentSendImages: false,
        createModel,
        output: line => dryLines.push(line),
      });
      expect(dry).toMatchObject({ exitCode: 0, submitted: 0, failed: 0 });
      expect(factories).toBe(0);
      expect(dryLines.join('\n')).toContain('Dry run');
      expect(dryLines.join('\n')).toContain('Maximum images: 1');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const consentLines: string[] = [];
      const refused = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        assetIds: [picture.id],
        stateFile: statePath,
        dryRun: false,
        consentSendImages: false,
        createModel,
        output: line => consentLines.push(line),
      });
      expect(refused.exitCode).not.toBe(0);
      expect(refused).toMatchObject({ submitted: 0, failed: 0 });
      expect(factories).toBe(0);
      expect(consentLines.join('\n')).toContain('--consent-send-images');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.agent },
      });
      expect(suggestions.body.totalItems).toBe(0);
      await claimHasNoJob(isolated);
    } finally {
      await isolated.stop();
    }
  }, 60000);

  it('reports annotation version or revision changes in saved state and selects fresh without writing on a dry run', async () => {
    const asset = assets.get('auto-b.png')!;
    const captureId = captureIds.get('auto-b.png')!;
    const annotation = await annotationOf(asset.id);
    const versionState = join(service.directory, 'stale-version.json');
    await writeFile(
      versionState,
      JSON.stringify({
        version: 1,
        entries: {
          [stateKey(asset.id, asset.revision)]: {
            assetId: asset.id,
            assetRevision: asset.revision,
            expectedVersion: annotation.version + 5,
            captureKey: randomUUID(),
            suggestionKey: randomUUID(),
            captureId,
          },
        },
      }),
    );
    const versionBefore = await readFile(versionState, 'utf8');
    const versionRun = await runCore([asset.id], versionState, fakeModel(success()).createModel, { dryRun: true, consentSendImages: false });
    expect(versionRun.result).toMatchObject({ exitCode: 0, submitted: 0, skipped: 0, failed: 0 });
    expect(versionRun.output).toMatch(/annotation version changed since the saved state/i);
    expect(versionRun.output).toContain('auto-b.png');
    expect(await readFile(versionState, 'utf8')).toBe(versionBefore);

    const revisionState = join(service.directory, 'stale-revision.json');
    await writeFile(
      revisionState,
      JSON.stringify({
        version: 1,
        entries: {
          [asset.id + ':old-revision']: {
            assetId: asset.id,
            assetRevision: 'old-revision',
            expectedVersion: annotation.version,
            captureKey: randomUUID(),
            suggestionKey: randomUUID(),
            captureId,
          },
        },
      }),
    );
    const revisionBefore = await readFile(revisionState, 'utf8');
    const revisionRun = await runCore([asset.id], revisionState, fakeModel(success()).createModel, { dryRun: true, consentSendImages: false });
    expect(revisionRun.result).toMatchObject({ exitCode: 0, submitted: 0, skipped: 0, failed: 0 });
    expect(revisionRun.output).toMatch(/revision changed since the saved state/i);
    expect(await readFile(revisionState, 'utf8')).toBe(revisionBefore);
  }, 60000);

  it('reports refusal, malformed, cut-off and over-limit output as failures and submits nothing', async () => {
    const asset = assets.get('auto-b.png')!;
    const captureId = captureIds.get('auto-b.png')!;
    const cases: Array<{ name: string; script: ModelOutcome; pattern: RegExp; inputTokens?: number }> = [
      { name: 'refusal', script: failure('refusal', { reason: 'The model refused this image.', inputTokens: 40, outputTokens: 3 }), pattern: /refused/i, inputTokens: 40 },
      { name: 'malformed', script: failure('malformed', { reason: 'The model returned malformed structured output.' }), pattern: /malformed/i },
      { name: 'cutoff', script: failure('max_tokens', { reason: 'The model output reached max_tokens and was cut off.' }), pattern: /cut off/i },
      { name: 'overlimit', script: success({ tags: Array.from({ length: 33 }, (_, index) => 'tag' + index), inputTokens: 12, outputTokens: 4 }), pattern: /32/, inputTokens: 12 },
      { name: 'long-tag', script: success({ tags: ['a'.repeat(65)] }), pattern: /validation|64|1 to 64/i },
      { name: 'long-description', script: success({ description: 'x'.repeat(4001) }), pattern: /4000/ },
      { name: 'control-description', script: success({ description: 'bad\u0001text' }), pattern: /control/i },
    ];
    for (const scenario of cases) {
      const statePath = await preloadState('fail-' + scenario.name, asset, captureId);
      const fake = fakeModel(scenario.script);
      const { result, output } = await runCore([asset.id], statePath, fake.createModel);
      expect(result.failed, scenario.name).toBe(1);
      expect(result.submitted, scenario.name).toBe(0);
      expect(output, scenario.name).toMatch(scenario.pattern);
      if (scenario.inputTokens !== undefined) expect(result.inputTokens, scenario.name).toBe(scenario.inputTokens);
      expect(await pendingSuggestions(asset.id), scenario.name).toHaveLength(0);
    }
  }, 60000);

  it('retries schema_enforcement_failed once and submits the second answer', async () => {
    const asset = assets.get('auto-c.png')!;
    const captureId = captureIds.get('auto-c.png')!;
    const statePath = await preloadState('schema-retry', asset, captureId);
    const fake = fakeModel(call =>
      call === 0
        ? failure('schema_enforcement_failed', { reason: 'Schema failed.', inputTokens: 50, outputTokens: 5, retryableSchema: true })
        : success({ tags: ['retry', 'crate'], model: 'claude-retry-model', inputTokens: 70, outputTokens: 9 }),
    );
    const { result } = await runCore([asset.id], statePath, fake.createModel);
    expect(fake.calls).toBe(2);
    expect(result).toMatchObject({ exitCode: 0, submitted: 1, skipped: 0, failed: 0, inputTokens: 120, outputTokens: 14 });
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].model).toBe('claude-retry-model');

    const twicePath = await preloadState('schema-twice', assets.get('auto-b.png')!, captureIds.get('auto-b.png')!);
    const twice = fakeModel(failure('schema_enforcement_failed', { reason: 'Schema failed twice.', retryableSchema: true }));
    const failed = await runCore([assets.get('auto-b.png')!.id], twicePath, twice.createModel);
    expect(twice.calls).toBe(2);
    expect(failed.result).toMatchObject({ submitted: 0, failed: 1 });
  }, 60000);

  it('stops the whole run on a fatal authentication failure before touching later assets', async () => {
    const first = assets.get('auto-b.png')!;
    const second = assets.get('auto-h.png')!;
    const statePath = await preloadState('auth-stop', first, captureIds.get('auto-b.png')!);
    const fake = fakeModel(failure('auth', { reason: 'Anthropic authentication failed. Check the configured credential and rerun.', fatal: true }));
    const { result, output } = await runCore([first.id, second.id], statePath, fake.createModel);
    expect(fake.calls).toBe(1);
    expect(result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1, skipped: 1 });
    expect(output).toContain('Stopped: Anthropic authentication failed.');
    expect(output).toContain('Not processed: auto-h.png');
    const state = await loadState(statePath);
    expect(Object.keys(state.entries)).toEqual([stateKey(first.id, first.revision)]);
    expect(await pendingSuggestions(first.id)).toHaveLength(0);
    expect(await pendingSuggestions(second.id)).toHaveLength(0);
  }, 60000);

  it('rate limit stops the run with SDK retries and a rerun continues with the stored capture', async () => {
    process.env.ANTHROPIC_API_KEY = DUMMY_SECRET;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_PROFILE;
    const asset = assets.get('auto-d.png')!;
    const captureId = captureIds.get('auto-d.png')!;
    const statePath = await preloadState('rate-limit', asset, captureId);
    let mode: 'limited' | 'success' = 'limited';
    const mock = await startMockAnthropic(() =>
      mode === 'limited'
        ? {
            status: 429,
            headers: { 'retry-after-ms': '1' },
            body: { type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } },
          }
        : { body: anthropicMessage(JSON.stringify({ tags: ['recovered', 'crate'], description: 'Recovered after a rerun.', confidence: 0.6 })) },
    );
    try {
      const first = await runCore([asset.id], statePath, () => createAnthropicModel({ baseURL: mock.url }));
      expect(first.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
      expect(first.result.fatalStop).toMatch(/rate limit/i);
      expect(mock.requests).toHaveLength(3);
      expect(first.output).toMatch(/Rerun/i);
      expect(first.output).not.toContain(DUMMY_SECRET);
      expect(first.output).not.toContain(first.token);
      expect(await pendingSuggestions(asset.id)).toHaveLength(0);
      const saved = await loadState(statePath);
      const entry = saved.entries[stateKey(asset.id, asset.revision)];
      expect(entry.captureId).toBe(captureId);
      expect(entry.validated).toBeUndefined();
      expect(await readFile(statePath, 'utf8')).not.toContain(DUMMY_SECRET);

      mode = 'success';
      const second = await runCore([asset.id], statePath, () => createAnthropicModel({ baseURL: mock.url }));
      expect(second.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0, inputTokens: 10, outputTokens: 5 });
      expect(mock.requests).toHaveLength(4);
      expect(second.output).not.toContain(DUMMY_SECRET);
      expect(second.output).not.toContain(second.token);
      expect(await readFile(statePath, 'utf8')).not.toContain(DUMMY_SECRET);
      const finalState = await loadState(statePath);
      expect(finalState.entries[stateKey(asset.id, asset.revision)].captureId).toBe(captureId);
      expect(await pendingSuggestions(asset.id)).toHaveLength(1);
    } finally {
      await mock.close();
    }
  }, 60000);

  it('resumes a validated capture without paying for the model again and duplicate reruns create no second suggestion', async () => {
    const asset = assets.get('auto-e.png')!;
    const statePath = await preloadState('crash-resume', asset, captureIds.get('auto-e.png')!, {
      validated: { tags: ['saved', 'crate'], description: 'Saved crate description.', confidence: 0.7 },
      model: 'saved-model',
    });
    const fake = fakeModel(success());
    const resumed = await runCore([asset.id], statePath, fake.createModel);
    expect(fake.factories).toBe(0);
    expect(fake.calls).toBe(0);
    expect(resumed.result).toMatchObject({ exitCode: 0, submitted: 1, skipped: 0, failed: 0, inputTokens: 0, outputTokens: 0 });
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ tags: ['saved', 'crate'], description: 'Saved crate description.', model: 'saved-model' });
    const state = await loadState(statePath);
    const entry = state.entries[stateKey(asset.id, asset.revision)];
    expect(entry.suggestionId).toBe(pending[0].id);

    const duplicate = await runCore([asset.id], statePath, fake.createModel);
    expect(fake.factories).toBe(0);
    expect(fake.calls).toBe(0);
    expect(duplicate.result).toMatchObject({ exitCode: 0, submitted: 0, skipped: 1, failed: 0 });
    expect(duplicate.output).toMatch(/pending suggestion|state file already records/i);
    expect(await pendingSuggestions(asset.id)).toHaveLength(1);
    expect((await loadState(statePath)).entries[stateKey(asset.id, asset.revision)].suggestionId).toBe(entry.suggestionId);
  }, 60000);

  it('reports a change between capture and submission and starts fresh on the next run', async () => {
    const asset = assets.get('auto-f.png')!;
    const statePath = join(service.directory, 'changed-mid-run.json');
    const before = await annotationOf(asset.id);
    const mutating = fakeModel(async () => {
      await patchAnnotation(asset, { expectedVersion: before.version, tags: [], description: 'Changed by another client.' });
      return success({ tags: ['changed'], description: 'Fresh answer.' });
    });
    const conflicted = await runCore([asset.id], statePath, mutating.createModel);
    expect(conflicted.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
    expect(conflicted.output).toMatch(/changed before submission/i);
    expect(await pendingSuggestions(asset.id)).toHaveLength(0);
    expect((await loadState(statePath)).entries).toEqual({});

    const freshFake = fakeModel(success({ tags: ['fresh', 'start'], description: 'Fresh start answer.' }));
    const fresh = await runCore([asset.id], statePath, freshFake.createModel);
    expect(fresh.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0 });
    expect(freshFake.calls).toBe(1);
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].tags).toEqual(['fresh', 'start']);
    const entry = (await loadState(statePath)).entries[stateKey(asset.id, asset.revision)];
    expect(entry.captureKey).toBeTruthy();
    expect(entry.suggestionId).toBe(pending[0].id);
  }, 120000);

  it('skips already tagged and archived assets with reasons and needs no model', async () => {
    const crate = assets.get('crate.obj')!;
    const triangle = assets.get('triangle.fbx')!;
    const annotation = await annotationOf(crate.id);
    await patchAnnotation(crate, { expectedVersion: annotation.version, tags: ['reviewed'], description: annotation.description });
    const archived = await jsonFetch<{ archivedAt: string | null }>(service.origin + '/api/v1/assets/' + triangle.id + '/archive', {
      method: 'POST',
      headers: { ...adminHeaders(), 'Idempotency-Key': randomUUID() },
      body: '{}',
    });
    expect(archived.status).toBe(200);
    const statePath = join(service.directory, 'skip-state.json');
    const fake = fakeModel(success());
    const { result, output } = await runCore([crate.id, triangle.id], statePath, fake.createModel, { dryRun: true, consentSendImages: false });
    expect(result).toMatchObject({ exitCode: 0, submitted: 0, failed: 0, skipped: 2 });
    expect(fake.factories).toBe(0);
    expect(output).toContain('Asset already has reviewed tags.');
    expect(output).toContain('Asset is archived.');
    await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  }, 60000);
});

describe('auto-tag CLI', () => {
  it('prints help and refuses missing consent and missing credentials before creating captures', async () => {
    const isolated = await startService();
    try {
      const help = await runCli(['--help'], {});
      expect(help.code).toBe(0);
      for (const option of ['--server', '--token-file', '--limit', '--asset', '--model', '--state-file', '--dry-run', '--consent-send-images', '--help']) {
        expect(help.stdout).toContain(option);
      }
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const tokenFile = join(isolated.directory, 'agent.txt');
      const emptyConfig = join(isolated.directory, 'empty-anthropic-config');
      await mkdir(emptyConfig, { recursive: true });
      const cleanEnv = {
        ANTHROPIC_API_KEY: undefined,
        ANTHROPIC_AUTH_TOKEN: undefined,
        ANTHROPIC_PROFILE: undefined,
        ANTHROPIC_BASE_URL: undefined,
        ANTHROPIC_CONFIG_DIR: emptyConfig,
      };
      const statePath = join(isolated.directory, 'cli-state.json');
      const dry = await runCli(['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--dry-run'], cleanEnv);
      expect(dry.code).toBe(0);
      expect(dry.stdout).toContain('Dry run');
      expect(dry.stdout).toContain('Anthropic API');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const noConsent = await runCli(['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath], cleanEnv);
      expect(noConsent.code).not.toBe(0);
      expect(noConsent.stdout).toContain('--consent-send-images');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const noCredentials = await runCli(
        ['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--consent-send-images'],
        cleanEnv,
      );
      expect(noCredentials.code).not.toBe(0);
      expect(noCredentials.stdout + noCredentials.stderr).toMatch(/ant auth login/);
      expect(noCredentials.stdout + noCredentials.stderr).toContain('ANTHROPIC_API_KEY');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.agent },
      });
      expect(suggestions.body.totalItems).toBe(0);
    } finally {
      await isolated.stop();
    }
  }, 60000);

  it('runs the CLI through the real adapter with a fake endpoint and never leaks the dummy key', async () => {
    const asset = assets.get('auto-g.png')!;
    const token = allocToken();
    const statePath = join(service.directory, 'cli-success-state.json');
    const mock = await startMockAnthropic(() => ({
      body: anthropicMessage(JSON.stringify({ tags: ['cli', 'crate'], description: 'A CLI generated crate.', confidence: 0.55 })),
    }));
    try {
      const configDir = join(service.directory, 'cli-empty-config');
      await mkdir(configDir, { recursive: true });
      const result = await runCli(
        ['--server', service.origin, '--token-file', token.file, '--asset', asset.id, '--state-file', statePath, '--consent-send-images', '--limit', '1'],
        {
          ANTHROPIC_API_KEY: DUMMY_SECRET,
          ANTHROPIC_AUTH_TOKEN: undefined,
          ANTHROPIC_PROFILE: undefined,
          ANTHROPIC_BASE_URL: mock.url,
          ANTHROPIC_CONFIG_DIR: configDir,
        },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain('Submitted: 1');
      expect(result.stdout).toContain('Skipped: 0');
      expect(result.stdout).toContain('Failed: 0');
      expect(result.stdout).not.toContain(DUMMY_SECRET);
      expect(result.stderr).not.toContain(DUMMY_SECRET);
      expect(result.stdout).not.toContain(token.token);
      expect(mock.requests).toHaveLength(1);
      expect(mock.requests[0]).not.toContain(DUMMY_SECRET);
      const stateText = await readFile(statePath, 'utf8');
      expect(stateText).not.toContain(DUMMY_SECRET);
      expect(stateText).not.toContain(token.token);
      const pending = await pendingSuggestions(asset.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ tags: ['cli', 'crate'], description: 'A CLI generated crate.', confidence: 0.55 });
    } finally {
      await mock.close();
    }
  }, 120000);
});
