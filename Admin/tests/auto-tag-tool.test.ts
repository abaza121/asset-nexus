import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { startService, type Service } from '../e2e/fixture.ts';
import { startWorker } from '../e2e/agent-fixture.ts';
import { loadState, stateKey, type AutoTagState, type AutoTagStateEntry } from '../tools/auto-tag-state.ts';
import { runAutoTag } from '../tools/auto-tag-core.ts';
import { createAnthropicModel } from '../tools/anthropic-adapter.ts';
import { createLmStudioModel } from '../tools/lmstudio-adapter.ts';
import { AgentClient, waitForCapture } from '../../Server/examples/agent-client.ts';
import type { ModelContext, ModelFailure, ModelImage, ModelOutcome, ModelSuccess, VisionModel } from '../tools/model.ts';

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
  const state: AutoTagState = { version: 1, server: service.origin, entries: { [stateKey(asset.id, asset.revision)]: entry } };
  const path = join(service.directory, name + '.json');
  await writeFile(path, JSON.stringify(state, null, 2));
  return path;
}

async function preloadStateMany(name: string, items: Array<{ asset: TestAsset; captureId: string }>): Promise<string> {
  const entries: Record<string, AutoTagStateEntry> = {};
  for (const item of items) {
    const annotation = await annotationOf(item.asset.id);
    entries[stateKey(item.asset.id, item.asset.revision)] = {
      assetId: item.asset.id,
      assetRevision: item.asset.revision,
      expectedVersion: annotation.version,
      captureKey: randomUUID(),
      suggestionKey: randomUUID(),
      captureId: item.captureId,
    };
  }
  const state: AutoTagState = { version: 1, server: service.origin, entries };
  const path = join(service.directory, name + '.json');
  await writeFile(path, JSON.stringify(state, null, 2));
  return path;
}

async function freshAsset(name: string): Promise<TestAsset> {
  const png = await readFile(join(service.root, 'picture.png'));
  await writeFile(join(service.root, name + '.png'), png);
  await rescan(service);
  const found = (await adminAssets()).find(asset => asset.name === name + '.png');
  if (!found) throw new Error('Fresh test asset was not indexed: ' + name);
  return found;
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
  const contexts: (ModelContext | undefined)[] = [];
  const model: VisionModel = {
    async analyze(images, context) {
      const index = calls;
      calls++;
      imagesReceived.push(images);
      contexts.push(context);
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
    contexts,
  };
}

async function runCore(
  assetIds: string[],
  stateFile: string,
  createModel: (model: string) => VisionModel | Promise<VisionModel>,
  options: { dryRun?: boolean; consentSendImages?: boolean; capturePollMs?: number; captureMaxPolls?: number; model?: string; destination?: string; pause?: (ms: number) => Promise<void>; provider?: 'lmstudio' | 'anthropic' } = {},
) {
  const token = allocToken().token;
  const lines: string[] = [];
  const result = await runAutoTag({
    server: service.origin,
    token,
    provider: options.provider ?? 'anthropic',
    assetIds,
    stateFile,
    model: options.model,
    destination: options.destination,
    dryRun: options.dryRun ?? false,
    consentSendImages: options.consentSendImages ?? true,
    capturePollMs: options.capturePollMs ?? 100,
    captureMaxPolls: options.captureMaxPolls,
    pause: options.pause,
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

interface LmRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  body: Record<string, unknown>;
}

async function startMockLmStudio(handler: (request: LmRequest, index: number, response: http.ServerResponse) => { status?: number; headers?: Record<string, string>; body?: unknown; destroy?: boolean } | void) {
  const requests: LmRequest[] = [];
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
        /* keep empty */
      }
      const recorded: LmRequest = { method: request.method ?? '', path: request.url ?? '', headers: request.headers, bodyText, body };
      requests.push(recorded);
      const result = handler(recorded, requests.length - 1, response);
      if (!result) return;
      if (result.destroy) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.write('{"choices":[');
        response.socket?.destroy();
        return;
      }
      response.writeHead(result.status ?? 200, { 'content-type': 'application/json', ...(result.headers ?? {}) });
      response.end(JSON.stringify(result.body ?? {}));
    });
  });
  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address() as { port: number };
  return {
    url: 'http://127.0.0.1:' + address.port,
    requests,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    },
  };
}

function lmModels(models: Array<{ key: string; vision?: boolean; type?: string }>) {
  return { models: models.map(model => ({ type: model.type ?? 'llm', key: model.key, capabilities: { vision: model.vision ?? true }, loaded_instances: [{ id: model.key }] })) };
}

function lmCompletion(content: string, model = 'qwen/qwen3-vl-4b', finishReason = 'stop', extra: Record<string, unknown> = {}) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, finish_reason: finishReason, message: { role: 'assistant', content, ...extra } }],
    usage: { prompt_tokens: 11, completion_tokens: 7 },
  };
}

async function closedPort(): Promise<string> {
  const probe = http.createServer();
  await new Promise<void>(resolveListen => probe.listen(0, '127.0.0.1', resolveListen));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolveClose => probe.close(() => resolveClose()));
  return 'http://127.0.0.1:' + port;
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
    ['auto-b.png', 'auto-c.png', 'auto-d.png', 'auto-e.png', 'auto-f.png', 'auto-g.png', 'auto-h.png'].map(async name => {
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
      'Not inspected: 0 assets.',
      'Destination: https://api.anthropic.com',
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
    expect(state.server).toBe(service.origin);
    expect(state.provider).toBe('anthropic');
    expect(state.model).toBe('claude-opus-5-6');
    const entry = state.entries[stateKey(asset.id, asset.revision)];
    expect(entry.provider).toBe('anthropic');
    expect(entry.requestedModel).toBe('claude-opus-5-6');
    expect(entry.validated).toEqual({ tags: ['Crate', 'Wood', 'brown'], description: 'A brown wooden crate.', confidence: 0.75 });
    expect(entry.model).toBe('claude-fallback-2');
    expect(entry.captureId).toBeTruthy();
    expect(entry.suggestionId).toBeTruthy();
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      model: 'anthropic:claude-fallback-2',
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
      await page.getByText('anthropic:claude-fallback-2', { exact: true }).first().waitFor({ state: 'visible' });
      const outputDir = resolve('../TestResults/bulk-release/a5');
      await mkdir(outputDir, { recursive: true });
      await page.screenshot({ path: join(outputDir, 'auto-tag-review.png'), fullPage: true });
    } finally {
      await browser.close();
    }
  }, 60000);

  it('marks materialsIncomplete in prompt and output and refreshes old state captures without deleting them', async () => {
    await writeFile(join(service.root, 'auto-missing.obj'), 'o Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
    await writeFile(join(service.root, 'auto-old.obj'), 'o Tri\nv 0 0 0\nv 1 0 1\nv 0 1 0\nf 1 2 3\n');
    await rescan(service);
    const all = await adminAssets();
    const missing = all.find(asset => asset.name === 'auto-missing.obj')!;
    expect(missing.extension).toBe('obj');
    const statePath = join(service.directory, 'materials-incomplete-state.json');
    const fake = fakeModel(success({ tags: ['shape'], description: 'A flat triangle.', model: 'claude-opus-5-6' }));
    const first = await runCore([missing.id], statePath, fake.createModel);
    expect(first.result.exitCode).toBe(0);
    expect(fake.calls).toBe(1);
    expect(fake.contexts).toEqual([{ materialsIncomplete: true }]);
    expect(first.output).toMatch(/materialsIncomplete/i);
    expect(first.output).toMatch(/colours and materials are not shown and must not be tagged/i);
    const saved = await loadState(statePath, service.origin);
    const savedEntry = saved.entries[stateKey(missing.id, missing.revision)]!;
    expect(savedEntry.materialsIncomplete).toBe(true);
    expect(await pendingSuggestions(missing.id)).toHaveLength(1);

    const oldAsset = all.find(asset => asset.name === 'auto-old.obj')!;
    const oldCaptureId = await prepareCapture(oldAsset);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(service.state, 'catalog.sqlite3'), { timeout: 5000 });
    const row = db.prepare('SELECT manifest FROM captures WHERE id = ?').get(oldCaptureId) as { manifest: string };
    const manifest = JSON.parse(row.manifest) as { rendererVersion: string };
    manifest.rendererVersion = 'three-187';
    db.prepare('UPDATE captures SET manifest = ? WHERE id = ?').run(JSON.stringify(manifest), oldCaptureId);
    db.close();
    const oldState = await preloadState('old-model-state', oldAsset, oldCaptureId, {
      validated: { tags: ['old', 'beige'], description: 'Old beige answer.', confidence: 0.8 },
      model: 'old-model',
    });
    const fresh = fakeModel(success({ tags: ['triangle', 'shape'], description: 'Fresh shape answer.', model: 'claude-opus-5-6' }));
    const refreshed = await runCore([oldAsset.id], oldState, fresh.createModel);
    expect(refreshed.result.exitCode).toBe(0);
    expect(fresh.calls).toBe(1);
    expect(fresh.contexts).toEqual([{ materialsIncomplete: true }]);
    expect(refreshed.output).toMatch(/outdated renderer three-187/i);
    expect(refreshed.output).toMatch(/Starting fresh/i);
    const updated = await loadState(oldState, service.origin);
    const newEntry = updated.entries[stateKey(oldAsset.id, oldAsset.revision)]!;
    expect(newEntry.captureId).toBeTruthy();
    expect(newEntry.captureId).not.toBe(oldCaptureId);
    const oldSuggestions = await pendingSuggestions(oldAsset.id);
    expect(oldSuggestions).toHaveLength(1);
    expect(oldSuggestions[0].captureIds).toEqual([newEntry.captureId]);
    expect(oldSuggestions[0].tags).toEqual(['triangle', 'shape']);
    const oldCheck = await jsonFetch<{ status: string }>(service.origin + '/api/v1/captures/' + oldCaptureId, {
      headers: { Authorization: 'Bearer ' + service.tokens.admin },
    });
    expect(oldCheck.status).toBe(200);
    expect(oldCheck.body.status).toBe('succeeded');
  }, 120000);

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
        provider: 'anthropic',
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
        provider: 'anthropic',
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
        server: service.origin,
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
        server: service.origin,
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
    expect(pending[0].model).toBe('anthropic:claude-retry-model');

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
    const state = await loadState(statePath, service.origin);
    expect(Object.keys(state.entries)).toEqual([stateKey(first.id, first.revision)]);
    expect(await pendingSuggestions(first.id)).toHaveLength(0);
    expect(await pendingSuggestions(second.id)).toHaveLength(0);
  }, 60000);

  it('uses a non-default model name in the summary, does not claim checked retention, and passes the model to the adapter factory', async () => {
    const asset = assets.get('auto-b.png')!;
    const statePath = await preloadState('non-default-model', asset, captureIds.get('auto-b.png')!);
    const fake = fakeModel(failure('refusal', { reason: 'The model refused this image.' }));
    const seenModels: string[] = [];
    const { result, output } = await runCore([asset.id], statePath, model => {
      seenModels.push(model);
      return fake.model;
    }, { model: 'claude-custom-test' });
    expect(seenModels).toEqual(['claude-custom-test']);
    expect(result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
    expect(output).toContain('Model: claude-custom-test');
    expect(output).toContain('Data retention rules for claude-custom-test were not checked.');
    expect(output).not.toContain('Claude Opus 5.6 requires 30-day data retention.');
    expect(await pendingSuggestions(asset.id)).toHaveLength(0);
  }, 60000);

  it('stops after two consecutive Anthropic server errors and shows the API type and message', async () => {
    const first = assets.get('auto-b.png')!;
    const second = assets.get('auto-h.png')!;
    const third = assets.get('auto-g.png')!;
    const statePath = await preloadStateMany('server-error-streak', [
      { asset: first, captureId: captureIds.get('auto-b.png')! },
      { asset: second, captureId: captureIds.get('auto-h.png')! },
      { asset: third, captureId: captureIds.get('auto-g.png')! },
    ]);
    const fake = fakeModel(failure('server_error', { reason: 'Anthropic API error (500, api_error): server exploded.' }));
    const { result, output } = await runCore([first.id, second.id, third.id], statePath, fake.createModel);
    expect(fake.calls).toBe(2);
    expect(result).toMatchObject({ exitCode: 1, submitted: 0, failed: 2, skipped: 1 });
    expect(result.fatalStop).toMatch(/two consecutive/i);
    expect(output).toContain('api_error');
    expect(output).toContain('server exploded');
    expect(output).toContain('Stopped: Two consecutive Anthropic server errors.');
    expect(output).toContain('Not processed: auto-g.png');
    expect(await pendingSuggestions(first.id)).toHaveLength(0);
    expect(await pendingSuggestions(second.id)).toHaveLength(0);
    expect(await pendingSuggestions(third.id)).toHaveLength(0);
  }, 60000);

  it('stops a run when the resolved model client destination differs from the printed summary before creating captures', async () => {
    const isolated = await startService();
    const mock = await startMockAnthropic(() => ({
      body: anthropicMessage(JSON.stringify({ tags: ['should-not-run'], description: 'Never sent.', confidence: 0.5 })),
    }));
    const configDir = join(isolated.directory, 'profile-config');
    await mkdir(join(configDir, 'configs'), { recursive: true });
    await writeFile(join(configDir, 'configs', 'default.json'), JSON.stringify({ authentication: { type: 'user_oauth' }, base_url: mock.url }), 'utf8');
    const previous = {
      key: process.env.ANTHROPIC_API_KEY,
      authToken: process.env.ANTHROPIC_AUTH_TOKEN,
      baseURL: process.env.ANTHROPIC_BASE_URL,
      profile: process.env.ANTHROPIC_PROFILE,
      configDir: process.env.ANTHROPIC_CONFIG_DIR,
    };
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_PROFILE;
    process.env.ANTHROPIC_CONFIG_DIR = configDir;
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'destination-mismatch-state.json');
      const lines: string[] = [];
      const result = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        provider: 'anthropic',
        assetIds: [picture.id],
        stateFile: statePath,
        consentSendImages: true,
        capturePollMs: 100,
        createModel: () => createAnthropicModel(),
        output: line => lines.push(line),
      });
      const output = lines.join('\n');
      expect(result.exitCode).toBe(1);
      expect(result.submitted).toBe(0);
      expect(result.fatalStop).toMatch(/destination mismatch/i);
      expect(output).toContain('Destination: https://api.anthropic.com');
      expect(output).toContain(mock.url);
      expect(output).toMatch(/No captures were created and nothing was sent/i);
      expect(mock.requests).toHaveLength(0);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.admin },
      });
      expect(suggestions.body.totalItems).toBe(0);
      await claimHasNoJob(isolated);
    } finally {
      if (previous.key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = previous.key;
      if (previous.authToken === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
      else process.env.ANTHROPIC_AUTH_TOKEN = previous.authToken;
      if (previous.baseURL === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = previous.baseURL;
      if (previous.profile === undefined) delete process.env.ANTHROPIC_PROFILE;
      else process.env.ANTHROPIC_PROFILE = previous.profile;
      if (previous.configDir === undefined) delete process.env.ANTHROPIC_CONFIG_DIR;
      else process.env.ANTHROPIC_CONFIG_DIR = previous.configDir;
      await mock.close();
      await isolated.stop();
    }
  }, 60000);

  it('refuses a state file from another server and a state file without a server origin', async () => {
    const isolated = await startService();
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      let factories = 0;
      const createModel = () => {
        factories++;
        throw new Error('Model must not be constructed.');
      };
      const wrongServer = join(isolated.directory, 'wrong-server-state.json');
      await writeFile(wrongServer, JSON.stringify({ version: 1, server: 'http://127.0.0.1:1', entries: {} }));
      await expect(
        runAutoTag({
          server: isolated.origin,
          token: isolated.tokens.agent,
          assetIds: [picture.id],
          stateFile: wrongServer,
          dryRun: true,
          consentSendImages: false,
          createModel,
        }),
      ).rejects.toThrow(/belongs to http:\/\/127\.0\.0\.1:1/);
      expect(factories).toBe(0);
      const missingServer = join(isolated.directory, 'missing-server-state.json');
      await writeFile(missingServer, JSON.stringify({ version: 1, entries: {} }));
      await expect(
        runAutoTag({
          server: isolated.origin,
          token: isolated.tokens.agent,
          assetIds: [picture.id],
          stateFile: missingServer,
          dryRun: true,
          consentSendImages: false,
          createModel,
        }),
      ).rejects.toThrow(/no server origin/i);
      expect(factories).toBe(0);
      await claimHasNoJob(isolated);
    } finally {
      await isolated.stop();
    }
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
      const first = await runCore([asset.id], statePath, () => createAnthropicModel({ baseURL: mock.url }), { destination: mock.url });
      expect(first.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
      expect(first.result.fatalStop).toMatch(/rate limit/i);
      expect(mock.requests).toHaveLength(3);
      expect(first.output).toMatch(/Rerun/i);
      expect(first.output).not.toContain(DUMMY_SECRET);
      expect(first.output).not.toContain(first.token);
      expect(await pendingSuggestions(asset.id)).toHaveLength(0);
      const saved = await loadState(statePath, service.origin);
      const entry = saved.entries[stateKey(asset.id, asset.revision)];
      expect(entry.captureId).toBe(captureId);
      expect(entry.validated).toBeUndefined();
      expect(await readFile(statePath, 'utf8')).not.toContain(DUMMY_SECRET);

      mode = 'success';
      const second = await runCore([asset.id], statePath, () => createAnthropicModel({ baseURL: mock.url }), { destination: mock.url });
      expect(second.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0, inputTokens: 10, outputTokens: 5 });
      expect(mock.requests).toHaveLength(4);
      expect(second.output).not.toContain(DUMMY_SECRET);
      expect(second.output).not.toContain(second.token);
      expect(await readFile(statePath, 'utf8')).not.toContain(DUMMY_SECRET);
      const finalState = await loadState(statePath, service.origin);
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
    const resumed = await runCore([asset.id], statePath, fake.createModel, { model: 'saved-model' });
    expect(fake.factories).toBe(0);
    expect(fake.calls).toBe(0);
    expect(resumed.result).toMatchObject({ exitCode: 0, submitted: 1, skipped: 0, failed: 0, inputTokens: 0, outputTokens: 0 });
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ tags: ['saved', 'crate'], description: 'Saved crate description.', model: 'anthropic:saved-model' });
    const state = await loadState(statePath, service.origin);
    const entry = state.entries[stateKey(asset.id, asset.revision)];
    expect(entry.suggestionId).toBe(pending[0].id);

    const duplicate = await runCore([asset.id], statePath, fake.createModel);
    expect(fake.factories).toBe(0);
    expect(fake.calls).toBe(0);
    expect(duplicate.result).toMatchObject({ exitCode: 0, submitted: 0, skipped: 1, failed: 0 });
    expect(duplicate.output).toMatch(/pending suggestion|state file already records/i);
    expect(await pendingSuggestions(asset.id)).toHaveLength(1);
    expect((await loadState(statePath, service.origin)).entries[stateKey(asset.id, asset.revision)].suggestionId).toBe(entry.suggestionId);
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
    expect((await loadState(statePath, service.origin)).entries).toEqual({});

    const freshFake = fakeModel(success({ tags: ['fresh', 'start'], description: 'Fresh start answer.' }));
    const fresh = await runCore([asset.id], statePath, freshFake.createModel);
    expect(fresh.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0 });
    expect(freshFake.calls).toBe(1);
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].tags).toEqual(['fresh', 'start']);
    const entry = (await loadState(statePath, service.origin)).entries[stateKey(asset.id, asset.revision)];
    expect(entry.captureKey).toBeTruthy();
    expect(entry.suggestionId).toBe(pending[0].id);
  }, 120000);

  it('stops inspecting once the asset limit is reached and reports how many assets were not inspected', async () => {
    const isolated = await startService();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const png = await readFile(join(isolated.root, 'picture.png'));
      for (let index = 0; index < 15; index++) await writeFile(join(isolated.root, 'auto-copy-' + String(index).padStart(2, '0') + '.png'), png);
      await rescan(isolated);
      const all = (await jsonFetch<{ items: TestAsset[]; totalItems: number }>(isolated.origin + '/api/v1/assets?page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.admin },
      })).body;
      expect(all.totalItems).toBeGreaterThan(2);
      const statePath = join(isolated.directory, 'early-stop-state.json');
      const lines: string[] = [];
      let factories = 0;
      const result = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        limit: 2,
        stateFile: statePath,
        dryRun: true,
        consentSendImages: false,
        createModel: () => {
          factories++;
          throw new Error('Model must not be constructed.');
        },
        output: line => lines.push(line),
      });
      const output = lines.join('\n');
      expect(result).toMatchObject({ exitCode: 0, submitted: 0, failed: 0, notInspected: all.totalItems - 2 });
      expect(factories).toBe(0);
      expect(output).toContain('Not inspected: ' + (all.totalItems - 2) + ' assets.');
      const annotationCalls = fetchSpy.mock.calls.filter(call => String(call[0]).includes('/annotations')).length;
      expect(annotationCalls).toBe(2);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      fetchSpy.mockRestore();
      await isolated.stop();
    }
  }, 60000);

  it('waits and retries when capture polling is rate limited instead of failing the asset', async () => {
    let calls = 0;
    const server = http.createServer((_request, response) => {
      calls++;
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        response.writeHead(status, { 'content-type': 'application/json', ...headers });
        response.end(JSON.stringify(body));
      };
      if (calls === 1) send(200, { id: 'job-1', assetRevision: 'rev-1', status: 'running' });
      else if (calls <= 4) send(429, { error: { code: 'RATE_LIMITED', message: 'slow down' } }, { 'retry-after': '1' });
      else send(200, { id: 'job-1', assetRevision: 'rev-1', status: 'succeeded' });
    });
    await new Promise<void>(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
    const port = (server.address() as { port: number }).port;
    const waits: number[] = [];
    const client = new AgentClient('http://127.0.0.1:' + port, 'a'.repeat(64), { pause: async ms => { waits.push(ms); } });
    try {
      const job = await waitForCapture(client, 'job-1', {
        pollIntervalMs: 25,
        pause: async ms => { waits.push(ms); },
      });
      expect(job.status).toBe('succeeded');
      expect(calls).toBe(5);
      expect(waits).toContain(25);
      expect(waits.some(ms => ms >= 1000)).toBe(true);
    } finally {
      await new Promise<void>(resolveClose => server.close(() => resolveClose()));
    }
  });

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
      for (const option of ['--server', '--token-file', '--provider', '--model-server', '--limit', '--asset', '--model', '--state-file', '--dry-run', '--consent-send-images', '--help']) {
        expect(help.stdout).toContain(option);
      }
      expect(help.stdout).toContain('.auto-tag/state.json');
      expect(help.stdout).toContain('LM Studio');
      expect(help.stdout).toContain('qwen/qwen3-vl-4b');
      expect(help.stdout).toContain('LM_API_TOKEN');
      expect(await readFile(resolve('.gitignore'), 'utf8')).toContain('/.auto-tag/');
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
      expect(dry.stdout).toContain('Provider: LM Studio');
      expect(dry.stdout).toContain('Model: qwen/qwen3-vl-4b');
      expect(dry.stdout).toContain('Destination: http://127.0.0.1:1234');
      expect(dry.stdout).toContain('no cloud service from this tool');
      expect(dry.stdout).not.toContain('Anthropic API');
      expect(dry.stdout).not.toContain('30-day data retention');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const dryAnthropic = await runCli(['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--dry-run', '--provider', 'anthropic'], cleanEnv);
      expect(dryAnthropic.code).toBe(0);
      expect(dryAnthropic.stdout).toContain('Anthropic API');
      expect(dryAnthropic.stdout).toContain('Destination: https://api.anthropic.com');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const noConsent = await runCli(['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--provider', 'anthropic'], cleanEnv);
      expect(noConsent.code).not.toBe(0);
      expect(noConsent.stdout).toContain('--consent-send-images');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });

      const noCredentials = await runCli(
        ['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--provider', 'anthropic', '--consent-send-images'],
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
        ['--server', service.origin, '--token-file', token.file, '--asset', asset.id, '--state-file', statePath, '--provider', 'anthropic', '--consent-send-images', '--limit', '1', '--model', 'claude-custom-cli'],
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
      expect(result.stdout).toContain('Destination: ' + mock.url);
      expect(result.stdout).not.toContain('Destination: https://api.anthropic.com');
      expect(result.stdout).toContain('Model: claude-custom-cli');
      expect(result.stdout).toContain('Data retention rules for claude-custom-cli were not checked.');
      expect(result.stdout).not.toContain('Claude Opus 5.6 requires 30-day data retention.');
      expect(result.stdout).not.toContain(DUMMY_SECRET);
      expect(result.stderr).not.toContain(DUMMY_SECRET);
      expect(result.stdout).not.toContain(token.token);
      expect(mock.requests).toHaveLength(1);
      expect(mock.requests[0]).not.toContain(DUMMY_SECRET);
      expect((JSON.parse(mock.requests[0]) as { model?: string }).model).toBe('claude-custom-cli');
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


describe('LM Studio provider and local-model workflow', () => {
  it('uses LM Studio by default without consent, records provider/model in state and suggestion, emits per-asset tags/time, and reruns safely', async () => {
    const previousToken = process.env.LM_API_TOKEN;
    process.env.LM_API_TOKEN = 'lm-dummy-secret-never-log';
    const asset = await freshAsset('lm-default');
    const captureId = await prepareCapture(asset);
    const statePath = await preloadState('lm-default-state', asset, captureId);
    const mock = await startMockLmStudio(recorded => {
      if (recorded.method === 'GET' && recorded.path === '/api/v1/models') {
        return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }, { key: 'other/vision', vision: true }]) };
      }
      if (recorded.method === 'POST' && recorded.path === '/v1/chat/completions') {
        return {
          body: lmCompletion(
            JSON.stringify({ tags: ['local', 'crate'], description: 'A local crate.', confidence: 0.66 }),
            'qwen/qwen3-vl-4b',
            'stop',
            { reasoning_content: 'HIDDEN_REASONING_DO_NOT_USE' },
          ),
        };
      }
      return { status: 404, body: { error: { message: 'not found' } } };
    });
    try {
      const first = await runCore([asset.id], statePath, model => createLmStudioModel({ baseURL: mock.url, model }), { provider: 'lmstudio', consentSendImages: false, destination: mock.url });
      expect(first.result).toMatchObject({ exitCode: 0, submitted: 1, skipped: 0, failed: 0, inputTokens: 11, outputTokens: 7 });
      for (const phrase of ['Provider: LM Studio', 'Model: qwen/qwen3-vl-4b', 'Destination: ' + mock.url, 'on this computer and to no cloud service from this tool', 'Submitted: 1', 'Failed: 0']) {
        expect(first.output, phrase).toContain(phrase);
      }
      expect(first.output).toMatch(/Suggested tags for lm-default\.png in \d+\.\ds: local, crate/);
      expect(first.output).not.toContain('HIDDEN_REASONING');
      expect(first.output).not.toContain('lm-dummy-secret-never-log');
      expect(first.output).not.toContain(first.token);
      expect(first.output).not.toContain('Anthropic');
      const pending = await pendingSuggestions(asset.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ model: 'lmstudio:qwen/qwen3-vl-4b', tags: ['local', 'crate'], description: 'A local crate.', confidence: 0.66 });
      const state = await loadState(statePath, service.origin);
      expect(state).toMatchObject({ provider: 'lmstudio', model: 'qwen/qwen3-vl-4b' });
      const entry = state.entries[stateKey(asset.id, asset.revision)];
      expect(entry).toMatchObject({ provider: 'lmstudio', requestedModel: 'qwen/qwen3-vl-4b', model: 'qwen/qwen3-vl-4b', suggestionId: pending[0].id });
      const stateText = await readFile(statePath, 'utf8');
      expect(stateText).not.toContain('lm-dummy-secret-never-log');
      expect(stateText).not.toContain(first.token);
      expect(stateText).not.toContain('iVBORw0KGgo');
      const chatRequests = mock.requests.filter(request => request.path === '/v1/chat/completions');
      expect(chatRequests).toHaveLength(1);
      expect(chatRequests[0].headers.authorization).toBe('Bearer lm-dummy-secret-never-log');
      expect(chatRequests[0].body).toMatchObject({ model: 'qwen/qwen3-vl-4b', temperature: 0, max_tokens: 600, stream: false });
      const rerun = await runCore([asset.id], statePath, () => {
        throw new Error('A rerun with the recorded suggestion must not construct a model.');
      }, { provider: 'lmstudio', consentSendImages: false });
      expect(rerun.result).toMatchObject({ exitCode: 0, submitted: 0, skipped: 1, failed: 0 });
      expect(rerun.output).toMatch(/already records suggestion|pending suggestion/i);
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(1);
      expect(await pendingSuggestions(asset.id)).toHaveLength(1);
    } finally {
      await mock.close();
      if (previousToken === undefined) delete process.env.LM_API_TOKEN;
      else process.env.LM_API_TOKEN = previousToken;
    }
  }, 60000);

  it('stops before captures when the LM Studio model is missing and lists image-capable models with --model values', async () => {
    const isolated = await startService();
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'other/vision-model', vision: true }, { key: 'text-only', vision: false }]) };
      return { status: 404, body: { error: { message: 'not found' } } };
    });
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'missing-model-state.json');
      const lines: string[] = [];
      const result = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        provider: 'lmstudio',
        assetIds: [picture.id],
        stateFile: statePath,
        destination: mock.url,
        consentSendImages: false,
        createModel: model => createLmStudioModel({ baseURL: mock.url, model }),
        output: line => lines.push(line),
      });
      const output = lines.join('\n');
      expect(result.exitCode).toBe(1);
      expect(result.fatalStop).toMatch(/qwen\/qwen3-vl-4b/);
      expect(output).toContain('--model other/vision-model');
      expect(output).not.toContain('--model text-only');
      expect(output).toContain('lms get qwen/qwen3-vl-4b');
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(0);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.admin },
      });
      expect(suggestions.body.totalItems).toBe(0);
    } finally {
      await mock.close();
      await isolated.stop();
    }
  }, 60000);

  it('stops before captures for both a missing and a refused LM Studio API token, naming the variable and token settings without printing it', async () => {
    const previousToken = process.env.LM_API_TOKEN;
    const isolated = await startService();
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models' || recorded.path === '/v1/chat/completions') {
        return { status: 401, body: { error: { message: 'An LM Studio API token is required', type: 'invalid_request_error', param: null, code: 'invalid_api_key' } } };
      }
      return { status: 404, body: {} };
    });
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'lm-token-state.json');
      delete process.env.LM_API_TOKEN;
      const missingLines: string[] = [];
      const missing = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        provider: 'lmstudio',
        assetIds: [picture.id],
        stateFile: statePath,
        destination: mock.url,
        consentSendImages: false,
        createModel: model => createLmStudioModel({ baseURL: mock.url, model }),
        output: line => missingLines.push(line),
      });
      const missingOutput = missingLines.join('\n');
      expect(missing.exitCode).toBe(1);
      expect(missingOutput).toContain('LM_API_TOKEN');
      expect(missingOutput).toContain('LM Studio Developer page > Server Settings > Manage Tokens');
      expect(missingOutput).toMatch(/requires an API token/i);
      expect(missingOutput).not.toMatch(/refused the API token/i);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(0);

      process.env.LM_API_TOKEN = 'lm-dummy-core-refused-token';
      const refusedLines: string[] = [];
      const refused = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        provider: 'lmstudio',
        assetIds: [picture.id],
        stateFile: statePath,
        destination: mock.url,
        consentSendImages: false,
        createModel: model => createLmStudioModel({ baseURL: mock.url, model }),
        output: line => refusedLines.push(line),
      });
      const refusedOutput = refusedLines.join('\n');
      expect(refused.exitCode).toBe(1);
      expect(refusedOutput).toMatch(/refused the API token/i);
      expect(refusedOutput).toContain('LM_API_TOKEN');
      expect(refusedOutput).toContain('LM Studio Developer page > Server Settings > Manage Tokens');
      expect(refusedOutput).not.toContain('lm-dummy-core-refused-token');
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(0);
      const lastRequest = mock.requests[mock.requests.length - 1];
      expect(lastRequest.headers.authorization).toBe('Bearer lm-dummy-core-refused-token');
    } finally {
      if (previousToken === undefined) delete process.env.LM_API_TOKEN;
      else process.env.LM_API_TOKEN = previousToken;
      await mock.close();
      await isolated.stop();
    }
  }, 60000);

  it('stops before captures when the LM Studio server is not running', async () => {
    const isolated = await startService();
    const closed = await closedPort();
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'lm-server-down-state.json');
      const lines: string[] = [];
      const result = await runAutoTag({
        server: isolated.origin,
        token: isolated.tokens.agent,
        provider: 'lmstudio',
        assetIds: [picture.id],
        stateFile: statePath,
        destination: closed,
        consentSendImages: false,
        createModel: model => createLmStudioModel({ baseURL: closed, model }),
        output: line => lines.push(line),
      });
      const output = lines.join('\n');
      expect(result.exitCode).toBe(1);
      expect(output).toMatch(/not reachable|Start LM Studio/i);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.admin },
      });
      expect(suggestions.body.totalItems).toBe(0);
    } finally {
      await isolated.stop();
    }
  }, 60000);

  it('retries malformed or cut-off LM Studio output once at most, then submits or fails without creating a suggestion', async () => {
    const malformedAsset = await freshAsset('lm-retry');
    const malformedCapture = await prepareCapture(malformedAsset);
    const malformedState = await preloadState('lm-retry-state', malformedAsset, malformedCapture);
    let retryChatCalls = 0;
    const retryMock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }]) };
      if (recorded.path === '/v1/chat/completions') {
        retryChatCalls++;
        if (retryChatCalls === 1) return { body: lmCompletion('not json', 'qwen/qwen3-vl-4b') };
        return { body: lmCompletion(JSON.stringify({ tags: ['retried', 'local'], description: 'Retried local answer.', confidence: 0.6 }), 'qwen/qwen3-vl-4b') };
      }
      return { status: 404, body: {} };
    });
    try {
      const retried = await runCore([malformedAsset.id], malformedState, model => createLmStudioModel({ baseURL: retryMock.url, model }), { provider: 'lmstudio', consentSendImages: false, destination: retryMock.url });
      expect(retried.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0 });
      expect(retryMock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(2);
      const pending = await pendingSuggestions(malformedAsset.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ model: 'lmstudio:qwen/qwen3-vl-4b', tags: ['retried', 'local'] });
    } finally {
      await retryMock.close();
    }

    const cutAsset = await freshAsset('lm-cutoff');
    const cutCapture = await prepareCapture(cutAsset);
    const cutState = await preloadState('lm-cutoff-state', cutAsset, cutCapture);
    const cutMock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }]) };
      if (recorded.path === '/v1/chat/completions') {
        return { body: lmCompletion(JSON.stringify({ tags: ['partial', 'cut'], description: 'Partial description.', confidence: 0.7 }), 'qwen/qwen3-vl-4b', 'length') };
      }
      return { status: 404, body: {} };
    });
    try {
      const cut = await runCore([cutAsset.id], cutState, model => createLmStudioModel({ baseURL: cutMock.url, model }), { provider: 'lmstudio', consentSendImages: false, destination: cutMock.url });
      expect(cut.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
      expect(cutMock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(2);
      expect(cut.output).toMatch(/cut off|max_tokens/i);
      expect(await pendingSuggestions(cutAsset.id)).toHaveLength(0);
      const cutStateAfter = await loadState(cutState, service.origin);
      const cutEntry = cutStateAfter.entries[stateKey(cutAsset.id, cutAsset.revision)];
      expect(cutEntry.validated).toBeUndefined();
      expect(cutEntry.suggestionId).toBeUndefined();
    } finally {
      await cutMock.close();
    }
  }, 120000);

  it('reports one common failure reason for most or all selected assets and suggests another model', async () => {
    const first = await freshAsset('lm-major-a');
    const second = await freshAsset('lm-major-b');
    const third = await freshAsset('lm-major-c');
    const firstCapture = await prepareCapture(first);
    const secondCapture = await prepareCapture(second);
    const thirdCapture = await prepareCapture(third);
    const majorityState = await preloadStateMany('lm-majority-state', [
      { asset: first, captureId: firstCapture },
      { asset: second, captureId: secondCapture },
      { asset: third, captureId: thirdCapture },
    ]);
    const reason = 'Model output was cut off.';
    const majorityFake = fakeModel(call => call === 2 ? success({ tags: ['ok'], description: 'Okay.', confidence: 0.5, model: 'test-model' }) : failure('max_tokens', { reason }));
    const majority = await runCore([first.id, second.id, third.id], majorityState, majorityFake.createModel, { provider: 'lmstudio', model: 'test-model', consentSendImages: false });
    expect(majority.result).toMatchObject({ exitCode: 1, submitted: 1, failed: 2, skipped: 0 });
    expect(majority.output).toContain('Most selected assets failed for the same reason: ' + reason + ' Try another model or check the reason above.');

    const allState = await preloadStateMany('lm-all-failed-state', [
      { asset: first, captureId: firstCapture },
      { asset: second, captureId: secondCapture },
    ]);
    const allFake = fakeModel(failure('max_tokens', { reason }));
    const all = await runCore([first.id, second.id], allState, allFake.createModel, { provider: 'lmstudio', model: 'test-model', consentSendImages: false });
    expect(all.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 2 });
    expect(all.output).toContain('All selected assets failed for the same reason: ' + reason + ' Try another model or check the reason above.');
  }, 60000);

  it('keeps the existing validation as the last word on LM Studio output', async () => {
    const asset = await freshAsset('lm-invalid');
    const captureId = await prepareCapture(asset);
    const statePath = await preloadState('lm-invalid-state', asset, captureId);
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }]) };
      if (recorded.path === '/v1/chat/completions') return { body: lmCompletion(JSON.stringify({ tags: ['ok'], description: 'desc', confidence: 2 }), 'qwen/qwen3-vl-4b') };
      return { status: 404, body: {} };
    });
    try {
      const result = await runCore([asset.id], statePath, model => createLmStudioModel({ baseURL: mock.url, model }), { provider: 'lmstudio', consentSendImages: false, destination: mock.url });
      expect(result.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1 });
      expect(result.output).toMatch(/confidence is outside/i);
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(1);
      expect(await pendingSuggestions(asset.id)).toHaveLength(0);
    } finally {
      await mock.close();
    }
  }, 60000);

  it('stops the run on connection loss during a model request before processing later assets', async () => {
    const first = await freshAsset('lm-loss-a');
    const second = await freshAsset('lm-loss-b');
    const firstCapture = await prepareCapture(first);
    const secondCapture = await prepareCapture(second);
    const statePath = await preloadStateMany('lm-loss-state', [
      { asset: first, captureId: firstCapture },
      { asset: second, captureId: secondCapture },
    ]);
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }]) };
      if (recorded.path === '/v1/chat/completions') return { destroy: true };
      return { status: 404, body: {} };
    });
    try {
      const result = await runCore([first.id, second.id], statePath, model => createLmStudioModel({ baseURL: mock.url, model }), { provider: 'lmstudio', consentSendImages: false, destination: mock.url });
      expect(result.result).toMatchObject({ exitCode: 1, submitted: 0, failed: 1, skipped: 1 });
      expect(result.result.fatalStop).toMatch(/connection/i);
      expect(result.output).toMatch(/Not processed: lm-loss-b\.png/);
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(1);
      expect(await pendingSuggestions(first.id)).toHaveLength(0);
      expect(await pendingSuggestions(second.id)).toHaveLength(0);
    } finally {
      await mock.close();
    }
  }, 60000);

  it('does not reuse an old unsubmitted answer when provider or model changed, and still loads legacy state safely', async () => {
    const asset = await freshAsset('lm-model-change');
    const captureId = await prepareCapture(asset);
    const statePath = await preloadState('lm-model-change-state', asset, captureId, {
      validated: { tags: ['old'], description: 'Old model answer.', confidence: 0.5 },
      provider: 'lmstudio',
      requestedModel: 'qwen/qwen3-vl-4b',
      model: 'qwen/qwen3-vl-4b',
    });
    const fake = fakeModel(success({ tags: ['new', 'answer'], description: 'New model answer.', confidence: 0.8, model: 'other/vision-model' }));
    const changed = await runCore([asset.id], statePath, fake.createModel, { provider: 'lmstudio', model: 'other/vision-model', consentSendImages: false });
    expect(changed.result).toMatchObject({ exitCode: 0, submitted: 1, failed: 0 });
    expect(fake.calls).toBe(1);
    expect(changed.output).toMatch(/Notice: saved state .*provider lmstudio.*model qwen\/qwen3-vl-4b.*provider lmstudio.*model other\/vision-model.*not reusing/i);
    const pending = await pendingSuggestions(asset.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ model: 'lmstudio:other/vision-model', tags: ['new', 'answer'], description: 'New model answer.' });
    const state = await loadState(statePath, service.origin);
    expect(state).toMatchObject({ provider: 'lmstudio', model: 'other/vision-model' });
    expect(state.entries[stateKey(asset.id, asset.revision)]).toMatchObject({ provider: 'lmstudio', requestedModel: 'other/vision-model', model: 'other/vision-model' });

    const legacyAsset = await freshAsset('lm-legacy');
    const legacyStatePath = await preloadState('lm-legacy-state', legacyAsset, await prepareCapture(legacyAsset), {
      validated: { tags: ['legacy'], description: 'Legacy answer.', confidence: 0.4 },
      model: 'legacy-model',
    });
    const legacyText = await readFile(legacyStatePath, 'utf8');
    expect(legacyText).not.toContain('provider');
    expect(legacyText).not.toContain('requestedModel');
    const loaded = await loadState(legacyStatePath, service.origin);
    expect(loaded.entries[stateKey(legacyAsset.id, legacyAsset.revision)]).toMatchObject({ validated: { tags: ['legacy'] }, model: 'legacy-model' });
  }, 60000);

  it('runs the CLI with LM Studio as default without --consent-send-images, prints tags/time and never leaks LM_API_TOKEN', async () => {
    const isolated = await startService();
    const worker = await startWorker(isolated);
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'qwen/qwen3-vl-4b' }]) };
      if (recorded.path === '/v1/chat/completions') return { body: lmCompletion(JSON.stringify({ tags: ['cli-local', 'image'], description: 'CLI local image.', confidence: 0.72 }), 'qwen/qwen3-vl-4b') };
      return { status: 404, body: {} };
    });
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const statePath = join(isolated.directory, 'lm-cli-state.json');
      const tokenFile = join(isolated.directory, 'agent.txt');
      const result = await runCli(
        ['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--model-server', mock.url, '--limit', '1'],
        { LM_API_TOKEN: 'lm-cli-secret-never-print', ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined, ANTHROPIC_BASE_URL: undefined, ANTHROPIC_PROFILE: undefined },
      );
      expect(result.code, result.stderr).toBe(0);
      expect(result.stdout).toContain('Provider: LM Studio');
      expect(result.stdout).toContain('Destination: ' + mock.url);
      expect(result.stdout).toContain('Model: qwen/qwen3-vl-4b');
      expect(result.stdout).toContain('on this computer and to no cloud service from this tool');
      expect(result.stdout).toMatch(/Suggested tags for picture\.png in \d+\.\ds: cli-local, image/);
      expect(result.stdout).toContain('Submitted: 1');
      expect(result.stdout).not.toContain('Anthropic');
      expect(result.stdout).not.toContain('lm-cli-secret-never-print');
      expect(result.stderr).not.toContain('lm-cli-secret-never-print');
      expect(result.stdout).not.toContain(isolated.tokens.agent);
      expect(mock.requests.find(request => request.path === '/v1/chat/completions')?.headers.authorization).toBe('Bearer lm-cli-secret-never-print');
      const pending = await pendingSuggestionsFor(isolated, picture.id);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ model: 'lmstudio:qwen/qwen3-vl-4b', tags: ['cli-local', 'image'], description: 'CLI local image.' });
      const state = await loadState(statePath, isolated.origin);
      expect(state).toMatchObject({ provider: 'lmstudio', model: 'qwen/qwen3-vl-4b' });
      expect(state.entries[stateKey(picture.id, picture.revision)]).toMatchObject({ provider: 'lmstudio', requestedModel: 'qwen/qwen3-vl-4b', model: 'qwen/qwen3-vl-4b' });
      const stateText = await readFile(statePath, 'utf8');
      expect(stateText).not.toContain('lm-cli-secret-never-print');
      const second = await runCli(
        ['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath, '--model-server', mock.url, '--limit', '1'],
        { LM_API_TOKEN: 'lm-cli-secret-never-print', ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined, ANTHROPIC_BASE_URL: undefined, ANTHROPIC_PROFILE: undefined },
      );
      expect(second.code, second.stderr).toBe(0);
      expect(second.stdout).toContain('Skipped: 1');
      expect(second.stdout).toContain('Submitted: 0');
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(1);
      expect(await pendingSuggestionsFor(isolated, picture.id)).toHaveLength(1);
    } finally {
      await mock.close();
      if (worker.exitCode === null) {
        await new Promise<void>(resolveExit => {
          worker.once('exit', () => resolveExit());
          worker.kill();
        });
      }
      await isolated.stop();
    }
  }, 120000);

  it('refuses non-loopback LM Studio addresses and reports missing server/model errors from the CLI before captures', async () => {
    const isolated = await startService();
    const mock = await startMockLmStudio(recorded => {
      if (recorded.path === '/api/v1/models') return { body: lmModels([{ key: 'other/vision-model', vision: true }]) };
      return { status: 404, body: {} };
    });
    const closed = await closedPort();
    try {
      const all = (await jsonFetch<{ items: TestAsset[] }>(isolated.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + isolated.tokens.admin } })).body.items;
      const picture = all.find(asset => asset.name === 'picture.png')!;
      const tokenFile = join(isolated.directory, 'agent.txt');
      const statePath = join(isolated.directory, 'lm-cli-error-state.json');
      const baseArgs = ['--server', isolated.origin, '--token-file', tokenFile, '--asset', picture.id, '--state-file', statePath];
      const nonLoopback = await runCli([...baseArgs, '--model-server', 'http://example.com:1234'], {});
      expect(nonLoopback.code).not.toBe(0);
      expect(nonLoopback.stdout + nonLoopback.stderr).toMatch(/loopback/i);
      expect(mock.requests).toHaveLength(0);
      const missing = await runCli([...baseArgs, '--model-server', mock.url], {});
      expect(missing.code).not.toBe(0);
      expect(missing.stdout).toContain('--model other/vision-model');
      expect(missing.stdout).toContain('lms get qwen/qwen3-vl-4b');
      expect(missing.stdout).toMatch(/does not have the model/i);
      expect(mock.requests.filter(request => request.path === '/v1/chat/completions')).toHaveLength(0);
      const unreachable = await runCli([...baseArgs, '--model-server', closed], {});
      expect(unreachable.code).not.toBe(0);
      expect(unreachable.stdout + unreachable.stderr).toMatch(/not reachable|Start LM Studio/i);
      await expect(readFile(statePath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      const suggestions = await jsonFetch<{ totalItems: number }>(isolated.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100', {
        headers: { Authorization: 'Bearer ' + isolated.tokens.admin },
      });
      expect(suggestions.body.totalItems).toBe(0);
    } finally {
      await mock.close();
      await isolated.stop();
    }
  }, 60000);
});

async function pendingSuggestionsFor(target: Service, assetId: string) {
  const result = await jsonFetch<{ items: Array<{ model: string; tags: string[]; description: string; confidence: number; status: string }> }>(
    target.origin + '/api/v1/suggestions?status=pending&page=1&pageSize=100',
    { headers: { Authorization: 'Bearer ' + target.tokens.admin } },
  );
  expect(result.status).toBe(200);
  return result.body.items.filter(item => (item as { assetId?: string }).assetId === assetId);
}
