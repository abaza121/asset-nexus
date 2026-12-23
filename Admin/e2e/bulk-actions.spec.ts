import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

type AssetItem = { id: string; name: string; relativePath: string; revision: string; archivedAt: string | null; origin: string; available: boolean; type: string; sizeBytes: number; extension: string; thumbnailUrl: string | null };
type AnnotationItem = { assetId: string; assetRevision: string; version: number; tags: string[]; description: string; stale?: boolean };

function auth() {
  return { Authorization: 'Bearer ' + service.tokens.admin };
}

async function listAssets(request: APIRequestContext, archived: 'exclude' | 'only' = 'exclude') {
  const response = await request.get(service.origin + '/api/v1/assets?pageSize=100&archived=' + archived, { headers: auth() });
  expect(response.status()).toBe(200);
  return await response.json() as { items: AssetItem[]; totalItems: number };
}

async function connect(page: Page) {
  await page.goto(service.origin + '/admin/');
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Asset library', exact: true })).toBeVisible();
}

async function rescan(request: APIRequestContext) {
  const created = await request.post(service.origin + '/api/v1/rescans', {
    headers: { ...auth(), 'Idempotency-Key': crypto.randomUUID() },
    data: {},
  });
  expect(created.status()).toBe(202);
  const job = await created.json() as { statusUrl: string };
  await expect.poll(async () => {
    const status = await request.get(service.origin + job.statusUrl, { headers: auth() });
    return ((await status.json()) as { status: string }).status;
  }).toBe('succeeded');
}

async function getAnnotation(request: APIRequestContext, id: string) {
  const response = await request.get(service.origin + '/api/v1/assets/' + id + '/annotations', { headers: auth() });
  expect(response.status()).toBe(200);
  return await response.json() as AnnotationItem;
}

async function setAnnotation(request: APIRequestContext, asset: AssetItem, tags: string[], description: string, expectedVersion?: number) {
  const current = expectedVersion === undefined ? await getAnnotation(request, asset.id) : undefined;
  const version = expectedVersion ?? current!.version;
  const response = await request.patch(service.origin + '/api/v1/assets/' + asset.id + '/annotations', {
    headers: { ...auth(), 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    data: { assetRevision: asset.revision, expectedVersion: version, tags, description },
  });
  expect(response.status()).toBe(200);
  return await response.json() as AnnotationItem;
}

async function tabUntil(page: Page, predicateSource: string, max = 40) {
  for (let index = 0; index < max; index++) {
    if (await page.evaluate(predicateSource)) return true;
    await page.keyboard.press('Tab');
  }
  return await page.evaluate(predicateSource);
}

function captureBody(job: { id: string; assetId: string; assetRevision: string; preset: string; status: string; errorCode?: string | null }) {
  return {
    id: job.id,
    assetId: job.assetId,
    assetRevision: job.assetRevision,
    preset: job.preset,
    status: job.status,
    errorCode: job.errorCode ?? null,
    statusUrl: '/api/v1/captures/' + job.id,
    manifest:
      job.status === 'succeeded'
        ? {
            assetId: job.assetId,
            assetRevision: job.assetRevision,
            preset: job.preset,
            views: [],
            warnings: [],
            rendererVersion: 'three-187-materials-v1',
            browserVersion: 'test',
            capturedAt: '2026-12-23T00:00:00Z',
          }
        : null,
  };
}

test('selection spans pages, search, type and view and clears when switching Active and Archived', async ({ page, request }) => {
  const picture = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 48; index++) {
    await writeFile(join(service.root, 'copy-' + String(index).padStart(2, '0') + '.png'), picture);
  }
  await rescan(request);
  expect((await listAssets(request)).totalItems).toBe(51);
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  const count = page.getByTestId('bulk-selection-count');
  await expect(count).toContainText('0 selected');
  await results.getByLabel('Select copy-00.png', { exact: true }).check();
  await expect(count).toContainText('1 selected');
  await expect(page.getByRole('heading', { name: 'Select an asset', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 51 assets', { exact: true })).toBeVisible();
  await results.getByLabel('Select triangle.fbx', { exact: true }).check();
  await expect(count).toContainText('2 selected');
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await page.getByLabel('Search assets', { exact: true }).fill('crate');
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(count).toContainText('2 selected');
  await page.getByLabel('Search assets', { exact: true }).fill('');
  await page.getByLabel('Asset type', { exact: true }).selectOption('image');
  await expect(count).toContainText('2 selected');
  await expect(results.getByLabel('Select copy-00.png', { exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(results.locator('.asset-list')).toBeVisible();
  await expect(results.getByLabel('Select copy-00.png', { exact: true })).toBeChecked();
  await expect(count).toContainText('2 selected');
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(count).toContainText('0 selected');
  await expect(page.getByTestId('bulk-selection-message')).toContainText('Selection cleared: switching between Active and Archived clears the selection.');
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await page.getByLabel('Asset type', { exact: true }).selectOption('');
  await page.getByLabel('Search assets', { exact: true }).fill('crate');
  await page.getByRole('button', { name: 'Select this page', exact: true }).click();
  await expect(count).toContainText('1 selected');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(count).toContainText('0 selected');
  await expect(page.getByTestId('bulk-selection-message')).toContainText('Selection cleared.');
});

test('bulk add and remove tags keeps descriptions and other tags and refreshes the open asset', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  const picture = active.items.find(asset => asset.name === 'picture.png')!;
  await setAnnotation(request, crate, ['wood'], 'Crate description');
  await setAnnotation(request, picture, ['photo'], 'Picture description');
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByText('Annotation version 1', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('wood');
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await results.getByLabel('Select picture.png', { exact: true }).check();
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(panel.getByRole('heading', { name: 'Bulk add tags', exact: true })).toBeVisible();
  const tagsInput = panel.getByLabel('Tags to add', { exact: true });
  await tagsInput.fill('new,  New  , shared');
  await expect(panel.getByTestId('bulk-preview')).toContainText('Add tags: new, shared to 2 assets.');
  await panel.getByRole('button', { name: 'Add tags to 2 assets', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  expect((await getAnnotation(request, crate.id)).tags).toEqual(['wood', 'new', 'shared']);
  expect((await getAnnotation(request, crate.id)).description).toBe('Crate description');
  expect((await getAnnotation(request, picture.id)).tags).toEqual(['photo', 'new', 'shared']);
  expect((await getAnnotation(request, picture.id)).description).toBe('Picture description');
  await expect(page.getByText('Annotation version 2', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('wood, new, shared');
  await panel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
  await expect(panel).toHaveCount(0);

  await page.getByRole('button', { name: 'Remove tags', exact: true }).click();
  const removePanel = page.getByRole('region', { name: 'Bulk action panel' });
  await removePanel.getByLabel('Tags to remove', { exact: true }).fill('wood, shared');
  await expect(removePanel.getByTestId('bulk-preview')).toContainText('Remove tags: wood, shared from 2 assets.');
  await removePanel.getByRole('button', { name: 'Remove tags from 2 assets', exact: true }).click();
  await expect(removePanel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  expect((await getAnnotation(request, crate.id)).tags).toEqual(['new']);
  expect((await getAnnotation(request, crate.id)).description).toBe('Crate description');
  expect((await getAnnotation(request, picture.id)).tags).toEqual(['photo', 'new']);
  expect((await getAnnotation(request, picture.id)).description).toBe('Picture description');
});

test('version conflict from another client fails without overwrite and Retry failed recomputes', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  await setAnnotation(request, crate, ['base'], 'Keep me');
  let externalDone = false;
  let patchCalls = 0;
  await page.route('**/api/v1/assets/' + crate.id + '/annotations', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patchCalls++;
    if (!externalDone) {
      externalDone = true;
      const external = await request.patch(service.origin + '/api/v1/assets/' + crate.id + '/annotations', {
        headers: { ...auth(), 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
        data: { assetRevision: crate.revision, expectedVersion: 1, tags: ['base', 'external'], description: 'Keep me' },
      });
      expect(external.status()).toBe(200);
    }
    return route.continue();
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByLabel('Tags to add', { exact: true }).fill('bulk');
  await panel.getByRole('button', { name: 'Add tags to 1 asset', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 0 · Skipped 0 · Failed 1 · Cancelled 0', { timeout: 15000 });
  await expect(panel.getByTestId('bulk-item-' + crate.id)).toContainText(/Version conflict/i);
  expect(patchCalls).toBe(1);
  let annotation = await getAnnotation(request, crate.id);
  expect(annotation.tags).toEqual(['base', 'external']);
  expect(annotation.description).toBe('Keep me');
  await panel.getByRole('button', { name: 'Retry failed (1)', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 1 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  expect(patchCalls).toBe(2);
  annotation = await getAnnotation(request, crate.id);
  expect(annotation.tags).toEqual(['base', 'external', 'bulk']);
  expect(annotation.description).toBe('Keep me');
});

test('bulk archive then restore in archived view refreshes lists', async ({ page, request }) => {
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await results.getByLabel('Select picture.png', { exact: true }).check();
  await page.getByRole('button', { name: 'Archive assets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(panel.getByRole('heading', { name: 'Bulk archive', exact: true })).toBeVisible();
  await expect(panel).toContainText('Archive 2 assets.');
  await panel.getByRole('button', { name: 'Archive 2 assets', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await panel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
  await expect(page.getByText('1 assets', { exact: true })).toBeVisible();
  expect((await listAssets(request, 'only')).totalItems).toBe(2);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(page.getByTestId('bulk-selection-count')).toContainText('0 selected');
  await expect(page.getByTestId('bulk-selection-message')).toContainText('Selection cleared');
  await expect(page.getByText('2 assets', { exact: true })).toBeVisible();
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await results.getByLabel('Select picture.png', { exact: true }).check();
  await page.getByRole('button', { name: 'Restore assets', exact: true }).click();
  const restorePanel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(restorePanel).toContainText('Restore 2 assets from the archive');
  await restorePanel.getByRole('button', { name: 'Restore 2 assets', exact: true }).click();
  await expect(restorePanel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await restorePanel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
  await expect(page.getByText('0 assets', { exact: true })).toBeVisible();
  expect((await listAssets(request, 'only')).totalItems).toBe(0);
  expect((await listAssets(request)).totalItems).toBe(3);
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
});

test('capture waits on a full queue, skips an unsupported type and never succeeds early (controlled capture fixture)', async ({ page, request }) => {
  await writeFile(join(service.root, 'sound.mp3'), 'not an audio capture');
  await rescan(request);
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  const picture = active.items.find(asset => asset.name === 'picture.png')!;
  const sound = active.items.find(asset => asset.name === 'sound.mp3')!;
  const jobs = new Map<string, { id: string; assetId: string; assetRevision: string; preset: string; status: string; polls: number }>();
  const createKeys: string[] = [];
  let creates = 0;
  let gateRelease!: () => void;
  const gate = new Promise<void>(resolveGate => { gateRelease = resolveGate; });
  let waitingPolls = 0;
  await page.route('**/api/v1/assets/*/captures', async route => {
    const routeRequest = route.request();
    if (routeRequest.method() !== 'POST') return route.continue();
    createKeys.push(routeRequest.headers()['idempotency-key'] ?? '');
    creates++;
    if (creates === 1) {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'BUSY', message: 'Capture queue is full.', requestId: '00000000-0000-4000-8000-000000000010' } }),
      });
    }
    const assetId = new URL(routeRequest.url()).pathname.split('/')[4];
    const payload = routeRequest.postDataJSON() as { assetRevision: string; preset: string };
    const id = '11111111-1111-4111-8111-' + String(creates).padStart(12, '0');
    const job = { id, assetId, assetRevision: payload.assetRevision, preset: payload.preset, status: 'queued', polls: 0 };
    jobs.set(id, job);
    return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
  });
  await page.route('**/api/v1/captures/**', async route => {
    const routeRequest = route.request();
    const path = new URL(routeRequest.url()).pathname;
    if (routeRequest.method() !== 'GET') return route.continue();
    const id = path.split('/')[4];
    const job = jobs.get(id)!;
    job.polls++;
    if (job.polls === 1) {
      job.status = 'running';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
    }
    waitingPolls++;
    await gate;
    job.status = 'succeeded';
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select ' + crate.name, { exact: true }).check();
  await results.getByLabel('Select ' + picture.name, { exact: true }).check();
  await results.getByLabel('Select ' + sound.name, { exact: true }).check();
  await page.getByRole('button', { name: 'Capture assets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(panel.getByRole('heading', { name: 'Bulk capture', exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Capture 3 assets', exact: true }).click();
  await expect(panel.getByTestId('bulk-run-status')).toContainText('Running bulk capture');
  await expect.poll(() => waitingPolls, { timeout: 10000 }).toBe(2);
  await expect(panel.getByTestId('bulk-run-status')).toContainText('0 of 3 finished');
  await expect(panel.getByTestId('bulk-results-summary')).toHaveCount(0);
  gateRelease();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 1 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await expect(panel.getByTestId('bulk-item-' + sound.id)).toContainText(/no supported visual capture/i);
  expect(creates).toBe(3);
  expect(createKeys).toHaveLength(3);
  expect(createKeys[1]).not.toBe(createKeys[0]);
  expect(createKeys[2]).not.toBe(createKeys[1]);
});

test('cancel stops creating capture jobs and offers to cancel only this run jobs (controlled capture fixture)', async ({ page, request }) => {
  const active = await listAssets(request);
  let creates = 0;
  const jobs = new Map<string, { id: string; assetId: string; assetRevision: string; preset: string; status: string }>();
  const cancelRequests: string[] = [];
  await page.route('**/api/v1/assets/*/captures', async route => {
    const routeRequest = route.request();
    if (routeRequest.method() !== 'POST') return route.continue();
    creates++;
    const assetId = new URL(routeRequest.url()).pathname.split('/')[4];
    const payload = routeRequest.postDataJSON() as { assetRevision: string; preset: string };
    const id = '22222222-2222-4222-8222-' + String(creates).padStart(12, '0');
    const job = { id, assetId, assetRevision: payload.assetRevision, preset: payload.preset, status: 'queued' };
    jobs.set(id, job);
    return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
  });
  await page.route('**/api/v1/captures/**', async route => {
    const routeRequest = route.request();
    const path = new URL(routeRequest.url()).pathname;
    const parts = path.split('/');
    const id = parts[4];
    if (routeRequest.method() === 'POST' && path.endsWith('/cancel')) {
      cancelRequests.push(id);
      const job = jobs.get(id)!;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(captureBody({ ...job, status: 'canceled' })) });
    }
    if (routeRequest.method() !== 'GET') return route.continue();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(captureBody(jobs.get(id)!)) });
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  for (const asset of active.items) await results.getByLabel('Select ' + asset.name, { exact: true }).check();
  await page.getByRole('button', { name: 'Capture assets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByRole('button', { name: 'Capture 3 assets', exact: true }).click();
  await expect.poll(() => creates, { timeout: 10000 }).toBe(2);
  await panel.getByRole('button', { name: 'Cancel bulk action', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 0 · Skipped 0 · Failed 0 · Cancelled 3', { timeout: 15000 });
  const createsAtCancel = creates;
  await page.waitForTimeout(700);
  expect(creates).toBe(createsAtCancel);
  const cancelJobs = panel.getByRole('button', { name: 'Cancel 2 capture jobs from this run', exact: true });
  await expect(cancelJobs).toBeVisible();
  await cancelJobs.click();
  await expect(panel.getByRole('status').filter({ hasText: /Canceled 2 capture jobs from this run\./ })).toBeVisible();
  expect(cancelRequests.sort()).toEqual(['22222222-2222-4222-8222-000000000001', '22222222-2222-4222-8222-000000000002']);
});

test('warns before closing the panel, leaving the page or signing out during a run', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  const picture = active.items.find(asset => asset.name === 'picture.png')!;
  let release!: () => void;
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  let patches = 0;
  await page.route('**/api/v1/assets/*/annotations', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patches++;
    await gate;
    return route.continue().catch(() => {});
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select ' + crate.name, { exact: true }).check();
  await results.getByLabel('Select ' + picture.name, { exact: true }).check();
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByLabel('Tags to add', { exact: true }).fill('holding');
  await panel.getByRole('button', { name: 'Add tags to 2 assets', exact: true }).click();
  await expect.poll(() => patches, { timeout: 10000 }).toBe(2);
  await expect(panel.getByTestId('bulk-run-status')).toContainText('Running bulk add tags');

  let message = '';
  page.once('dialog', async bounce => { message = bounce.message(); await bounce.dismiss(); });
  await panel.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect.poll(() => message).toMatch(/bulk action is still running/i);
  await expect(panel).toBeVisible();

  message = '';
  page.once('dialog', async bounce => { message = bounce.message(); await bounce.dismiss(); });
  await page.getByRole('button', { name: 'Review suggestions', exact: true }).click();
  await expect.poll(() => message).toMatch(/bulk action is still running/i);
  await expect(page.getByRole('heading', { name: 'Asset library', exact: true })).toBeVisible();

  message = '';
  page.once('dialog', async bounce => { message = bounce.message(); await bounce.dismiss(); });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect.poll(() => message).toMatch(/bulk action is still running/i);
  await expect(page.getByRole('button', { name: 'Sign out', exact: true })).toBeVisible();
  release();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await panel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
  await expect(panel).toHaveCount(0);
});

test('runs bulk add tags with the keyboard only', async ({ page, request }) => {
  await page.goto(service.origin + '/admin/');
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Asset library', exact: true })).toBeVisible();
  await page.getByRole('heading', { name: 'Asset library', exact: true }).focus();
  const reachedCheckbox = await tabUntil(page, "document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'checkbox' && document.activeElement.getAttribute('aria-label')?.startsWith('Select ') === true");
  expect(reachedCheckbox).toBe(true);
  const selectedName = (await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).replace(/^Select /, '');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('bulk-selection-count')).toContainText('1 selected');
  const reachedAction = await tabUntil(page, "document.activeElement instanceof HTMLButtonElement && document.activeElement.textContent === 'Add tags'");
  expect(reachedAction).toBe(true);
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(panel).toBeVisible();
  const reachedInput = await tabUntil(page, "document.activeElement instanceof HTMLInputElement && document.activeElement.closest('[aria-label=\"Bulk action panel\"]') !== null");
  expect(reachedInput).toBe(true);
  await page.keyboard.type('keyboard-tag');
  const startFocused = await tabUntil(page, "document.activeElement instanceof HTMLButtonElement && document.activeElement.textContent === 'Add tags to 1 asset'");
  expect(startFocused).toBe(true);
  await page.keyboard.press('Enter');
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 1 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  const dismissed = await tabUntil(page, "document.activeElement instanceof HTMLButtonElement && document.activeElement.textContent === 'Dismiss results'");
  expect(dismissed).toBe(true);
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  const active = await listAssets(request);
  const asset = active.items.find(item => item.name === selectedName);
  expect(asset).toBeDefined();
  expect((await getAnnotation(request, asset!.id)).tags).toContain('keyboard-tag');
});

test('selection checkboxes sit in the card corner, hide bulk actions until selected and keep focus', async ({ page }) => {
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await expect(page.getByRole('button', { name: 'Add tags', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Archive assets', exact: true })).toHaveCount(0);
  const checkbox = results.getByLabel('Select crate.obj', { exact: true });
  const geometry = await checkbox.evaluate(element => {
    const label = element.closest('label')!;
    const card = element.closest('.asset-grid-item')!.querySelector('.asset-card')!;
    const thumbnail = card.querySelector('.asset-thumbnail')!;
    const labelBox = label.getBoundingClientRect();
    const thumbBox = thumbnail.getBoundingClientRect();
    return {
      label: [labelBox.x, labelBox.y, labelBox.width, labelBox.height],
      thumb: [thumbBox.x, thumbBox.y, thumbBox.width, thumbBox.height],
      text: label.textContent?.trim() ?? '',
    };
  });
  expect(geometry.text).toBe('');
  expect(geometry.label[2]).toBeGreaterThanOrEqual(32);
  expect(geometry.label[3]).toBeGreaterThanOrEqual(32);
  expect(geometry.label[0] + geometry.label[2] / 2).toBeLessThan(geometry.thumb[0] + geometry.thumb[2] / 2);
  expect(geometry.label[1] + geometry.label[3] / 2).toBeLessThan(geometry.thumb[1] + geometry.thumb[3] / 2);
  await page.getByRole('heading', { name: 'Asset library', exact: true }).focus();
  const reached = await tabUntil(page, "document.activeElement instanceof HTMLInputElement && document.activeElement.getAttribute('aria-label') === 'Select crate.obj'");
  expect(reached).toBe(true);
  const focusStyle = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as HTMLElement);
    return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) };
  });
  expect(focusStyle.outlineStyle).toBe('solid');
  expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Space');
  await expect(page.getByTestId('bulk-selection-count')).toContainText('1 selected');
  await expect(page.getByRole('button', { name: 'Add tags', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Select crate.obj');
  await page.keyboard.press('Space');
  await expect(page.getByTestId('bulk-selection-count')).toContainText('0 selected');
  await expect(page.getByRole('button', { name: 'Add tags', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Select crate.obj');
  await page.keyboard.press('Space');
  const reachedClear = await tabUntil(page, "document.activeElement instanceof HTMLButtonElement && document.activeElement.textContent === 'Clear'");
  expect(reachedClear).toBe(true);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('bulk-selection-count')).toContainText('0 selected');
  await expect(page.getByRole('button', { name: 'Add tags', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.activeElement?.textContent)).toBe('Clear');
});

test('cancel keeps in-flight tag changes, shows Cancelling and cancels queued assets only', async ({ page, request }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  let patches = 0;
  await page.route('**/api/v1/assets/*/annotations', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    patches++;
    await gate;
    return route.continue().catch(() => {});
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  for (const name of ['crate.obj', 'picture.png', 'triangle.fbx']) await results.getByLabel('Select ' + name, { exact: true }).check();
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByLabel('Tags to add', { exact: true }).fill('waits');
  await panel.getByRole('button', { name: 'Add tags to 3 assets', exact: true }).click();
  await expect.poll(() => patches, { timeout: 10000 }).toBe(2);
  await panel.getByRole('button', { name: 'Cancel bulk action', exact: true }).click();
  await expect(panel.getByTestId('bulk-run-status')).toContainText(/Cancelling/);
  release();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 1', { timeout: 15000 });
  let tagged = 0;
  for (const item of (await listAssets(request)).items) {
    if ((await getAnnotation(request, item.id)).tags.includes('waits')) tagged++;
  }
  expect(tagged).toBe(2);
});

test('cancel waits for an in-flight capture create and offers the created job for cancelling (controlled capture fixture)', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  const jobId = '33333333-3333-4333-8333-000000000001';
  let createStarted = false;
  let releaseCreate!: () => void;
  const gate = new Promise<void>(resolveGate => { releaseCreate = resolveGate; });
  const canceled: string[] = [];
  await page.route('**/api/v1/assets/*/captures', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    createStarted = true;
    await gate;
    const job = { id: jobId, assetId: crate.id, assetRevision: crate.revision, preset: 'model-v1', status: 'queued' };
    return route.fulfill({ status: 202, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
  });
  await page.route('**/api/v1/captures/**', async route => {
    const routeRequest = route.request();
    const path = new URL(routeRequest.url()).pathname;
    if (routeRequest.method() === 'POST' && path.endsWith('/cancel')) {
      canceled.push(path.split('/')[4]);
      const job = { id: jobId, assetId: crate.id, assetRevision: crate.revision, preset: 'model-v1', status: 'canceled' };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(captureBody(job)) });
    }
    return route.continue();
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await page.getByRole('button', { name: 'Capture assets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByRole('button', { name: 'Capture 1 asset', exact: true }).click();
  await expect.poll(() => createStarted, { timeout: 10000 }).toBe(true);
  await panel.getByRole('button', { name: 'Cancel bulk action', exact: true }).click();
  await expect(panel.getByTestId('bulk-run-status')).toContainText(/Cancelling/);
  releaseCreate();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 0 · Skipped 0 · Failed 0 · Cancelled 1', { timeout: 15000 });
  await expect(panel.getByTestId('bulk-item-' + crate.id)).toContainText(/capture job was created and can be cancelled below/i);
  const cancelJob = panel.getByRole('button', { name: 'Cancel 1 capture job from this run', exact: true });
  await expect(cancelJob).toBeVisible();
  await cancelJob.click();
  await expect(panel.getByRole('status').filter({ hasText: /Canceled 1 capture job from this run\./ })).toBeVisible();
  expect(canceled).toEqual([jobId]);
});

test('counts an applied change whose answer was lost as succeeded on retry', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  let patches = 0;
  await page.route('**/api/v1/assets/' + crate.id + '/annotations', async route => {
    const routeRequest = route.request();
    if (routeRequest.method() !== 'PATCH') return route.continue();
    patches++;
    if (patches === 1) {
      await route.fetch();
      return route.abort('failed');
    }
    return route.continue();
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByLabel('Tags to add', { exact: true }).fill('lost');
  await panel.getByRole('button', { name: 'Add tags to 1 asset', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 1 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await expect(panel.getByTestId('bulk-item-' + crate.id)).toContainText(/already in place on retry/i);
  expect(patches).toBe(1);
  expect((await getAnnotation(request, crate.id)).tags).toEqual(['lost']);
});

test('captures selection, tag panel, running and results screenshots at desktop and narrow widths', async ({ page }) => {
  const output = resolve('../TestResults/bulk-release/a4');
  await mkdir(output, { recursive: true });
  let release!: () => void;
  const gate = new Promise<void>(resolveGate => { release = resolveGate; });
  await page.route('**/api/v1/assets/*/annotations', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await gate;
    return route.continue().catch(() => {});
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'selection-empty-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.screenshot({ path: join(output, 'selection-empty-narrow.png') });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await results.getByLabel('Select crate.obj', { exact: true }).check();
  await results.getByLabel('Select picture.png', { exact: true }).check();
  await page.screenshot({ path: join(output, 'selection-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'selection-narrow.png') });
  await page.getByRole('button', { name: 'Add tags', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await panel.getByLabel('Tags to add', { exact: true }).fill('wood, crate');
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'tag-panel-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'tag-panel-narrow.png') });
  await panel.getByRole('button', { name: 'Add tags to 2 assets', exact: true }).click();
  await expect(panel.getByTestId('bulk-run-status')).toContainText('Running bulk add tags');
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'running-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'running-narrow.png') });
  release();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 15000 });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'results-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'results-narrow.png') });
});
