import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

type AssetItem = { id: string; name: string; type: string; sizeBytes: number; archivedAt: string | null; origin: 'upload' | 'scan'; thumbnailUrl: string | null; available: boolean };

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
  const job = await created.json() as { id: string; statusUrl: string };
  await expect.poll(async () => {
    const status = await request.get(service.origin + job.statusUrl, { headers: auth() });
    return ((await status.json()) as { status: string }).status;
  }).toBe('succeeded');
}

async function archiveAsset(request: APIRequestContext, id: string) {
  const response = await request.post(service.origin + '/api/v1/assets/' + id + '/archive', {
    headers: { ...auth(), 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    data: {},
  });
  expect(response.status()).toBe(200);
  return await response.json() as AssetItem;
}

async function uploadAsset(request: APIRequestContext, name: string, bytes: Buffer) {
  const response = await request.post(service.origin + '/api/v1/assets', {
    headers: { ...auth(), 'Idempotency-Key': crypto.randomUUID() },
    multipart: { file: { name, mimeType: 'image/png', buffer: bytes } },
  });
  expect(response.status()).toBe(201);
  return await response.json() as AssetItem;
}

function luminance(rgb: number[]) {
  const channels = rgb.slice(0, 3).map(value => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

async function expectDangerButton(locator: import('@playwright/test').Locator) {
  const colors = await locator.evaluate(element => {
    const alpha = (value: string) => {
      const parts = (value.match(/[\d.]+/g) ?? []).map(Number);
      return parts.length > 3 ? parts[3] : 1;
    };
    const findBackground = (start: Element | null) => {
      let node = start;
      while (node) {
        const candidate = getComputedStyle(node).backgroundColor;
        if (alpha(candidate) > 0) return candidate;
        node = node.parentElement;
      }
      return getComputedStyle(document.body).backgroundColor;
    };
    const style = getComputedStyle(element);
    return { color: style.color, background: findBackground(element) };
  });
  const foreground = (colors.color.match(/[\d.]+/g) ?? []).map(Number);
  const background = (colors.background.match(/[\d.]+/g) ?? []).map(Number);
  const a = luminance(foreground);
  const b = luminance(background);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toBeGreaterThanOrEqual(4.5);
  expect(background[0]).toBeGreaterThan(background[1] * 1.5);
  expect(background[0]).toBeGreaterThan(background[2] * 1.5);
}

async function getAsset(request: APIRequestContext, id: string) {
  const response = await request.get(service.origin + '/api/v1/assets/' + id, { headers: auth() });
  expect(response.status()).toBe(200);
  return await response.json() as AssetItem;
}

test('archives and restores an asset, shows archived time, and disables capture', async ({ page, request }) => {
  const before = await listAssets(request);
  const crate = before.items.find(asset => asset.name === 'crate.obj')!;
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Archive asset', exact: true })).toBeVisible();
  await expect(page.getByText(/Hidden from the library and from Unity/i)).toBeVisible();
  await expect(page.getByText(/Tags and history are kept/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete permanently', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Archive asset', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /crate\.obj archived\./ })).toBeVisible();
  const archived = await getAsset(request, crate.id);
  expect(archived.archivedAt).toBeTruthy();
  const detail = page.getByRole('region', { name: 'Asset detail' });
  await expect(detail.locator('time')).toHaveAttribute('datetime', archived.archivedAt!);
  await expect(page.getByRole('button', { name: 'Restore asset', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete permanently', exact: true })).toHaveCount(0);
  await expect(page.getByText(/came from a scanned folder and cannot be deleted here/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Capture asset', exact: true })).toBeDisabled();
  await expect(page.getByText(/Capture is unavailable for archived assets\. Restore the asset before requesting new captures\./)).toBeVisible();
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toHaveCount(0);
  await expect(page.getByText('2 assets', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await expect(page.getByText('1 assets', { exact: true })).toBeVisible();
  const archivedCard = results.getByRole('button', { name: 'crate.obj', exact: true });
  await expect(archivedCard).toBeVisible();
  await expect(archivedCard.locator('time')).toHaveAttribute('datetime', archived.archivedAt!);
  await expect(archivedCard).toHaveAttribute('aria-pressed', 'true');
  await expect(results.getByRole('button', { name: 'Restore crate.obj', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Restore asset', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /crate\.obj restored to the library\./ })).toBeVisible();
  const restored = await getAsset(request, crate.id);
  expect(restored.archivedAt).toBeNull();
  await expect(page.getByRole('button', { name: 'Archive asset', exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
});

test('archived view supports search, type filters and paging', async ({ page, request }) => {
  const picture = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 48; index++) {
    await writeFile(join(service.root, 'copy-' + String(index).padStart(2, '0') + '.png'), picture);
  }
  await rescan(request);
  const active = await listAssets(request);
  expect(active.totalItems).toBe(51);
  for (const asset of active.items) await archiveAsset(request, asset.id);
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await expect(page.getByText('51 assets', { exact: true })).toBeVisible();
  const items = results.getByRole('listitem');
  await expect(items).toHaveCount(50);
  await expect(page.getByText('Page 1 · 51 assets', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 51 assets', { exact: true })).toBeVisible();
  await expect(items).toHaveCount(1);
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page.getByText('Page 1 · 51 assets', { exact: true })).toBeVisible();
  await page.getByLabel('Search assets', { exact: true }).fill('crate');
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByText('1 assets', { exact: true })).toBeVisible();
  await expect(items).toHaveCount(1);
  await page.getByLabel('Search assets', { exact: true }).fill('');
  await page.getByLabel('Asset type', { exact: true }).selectOption('model');
  await expect(page.getByText('2 assets', { exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(results.getByRole('button', { name: 'triangle.fbx', exact: true })).toBeVisible();
  await page.getByLabel('Asset type', { exact: true }).selectOption('audio');
  await expect(page.getByText('No matching assets.', { exact: true })).toBeVisible();
  await expect(page.getByText('0 assets', { exact: true })).toBeVisible();
  await page.getByLabel('Asset type', { exact: true }).selectOption('');
  await expect(page.getByText('51 assets', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 51 assets', { exact: true })).toBeVisible();
  await expect(items).toHaveCount(1);
  await results.locator('.asset-restore-actions button').click();
  await expect(page.getByText('Page 1 · 50 assets', { exact: true })).toBeVisible();
  await expect(items).toHaveCount(50);
});

test('cancels or confirms permanent delete of an archived upload', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const uploaded = await uploadAsset(request, 'removable.png', bytes);
  await archiveAsset(request, uploaded.id);
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'removable.png', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'removable.png', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Delete permanently', exact: true })).toBeVisible();
  await expect(dialog).toContainText('removable.png');
  await expect(dialog).toContainText(/stored files are removed and cannot be recovered/i);
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await expectDangerButton(dialog.getByRole('button', { name: 'Delete permanently', exact: true }));
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(results.getByRole('button', { name: 'removable.png', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /Deleted removable\.png permanently\./ })).toBeVisible();
  await expect(results.getByRole('button', { name: 'removable.png', exact: true })).toHaveCount(0);
  const gone = await request.get(service.origin + '/api/v1/assets/' + uploaded.id, { headers: auth() });
  expect(gone.status()).toBe(404);
  await expect(page.getByText('Select an asset', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Library results' })).toBeFocused();
});

test('archived scanned asset explains why it cannot be deleted', async ({ page, request }) => {
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  await archiveAsset(request, crate.id);
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete permanently', exact: true })).toHaveCount(0);
  await expect(page.getByText('This asset came from a scanned folder and cannot be deleted here. Remove it from the library folder and rescan instead.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restore asset', exact: true })).toBeVisible();
  const keys: string[] = [];
  await page.route('**/api/v1/assets/' + crate.id + '/restore', async route => {
    keys.push(route.request().headers()['idempotency-key'] ?? '');
    if (keys.length === 1) {
      return route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'DELETE_PENDING', message: 'A permanent delete of this asset has started.', requestId: '00000000-0000-4000-8000-000000000004' } }),
      });
    }
    return route.continue();
  });
  await page.getByRole('button', { name: 'Restore asset', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: /permanent delete.*started/i })).toBeVisible();
  await results.getByRole('button', { name: 'Restore crate.obj', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /crate\.obj restored to the library\./ })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[1]).not.toBe(keys[0]);
  expect((await getAsset(request, crate.id)).archivedAt).toBeNull();
});

test('protects an unsaved annotation draft before permanent delete', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const uploaded = await uploadAsset(request, 'draft.png', bytes);
  await archiveAsset(request, uploaded.id);
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'draft.png', exact: true }).click();
  await expect(page.getByLabel('Reviewed tags')).toBeVisible();
  await page.getByLabel('Reviewed tags').fill('unsaved-delete-draft');
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const dialog = page.getByRole('dialog');
  let prompt = '';
  page.once('dialog', async bounce => {
    prompt = bounce.message();
    await bounce.dismiss();
  });
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect.poll(() => prompt).toMatch(/Discard the unsaved draft/i);
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('unsaved-delete-draft');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const still = await request.get(service.origin + '/api/v1/assets/' + uploaded.id, { headers: auth() });
  expect(still.status()).toBe(200);
});

test('grid is the default, list persists across reload, and unavailable storage is tolerated', async ({ page }) => {
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await expect(page.getByRole('button', { name: 'Grid', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(results.locator('.asset-grid')).toBeVisible();
  await expect(results.locator('.asset-list')).toHaveCount(0);
  const loadedThumbnail = results.getByRole('button', { name: 'picture.png', exact: true }).getByTestId('asset-thumbnail');
  await expect(loadedThumbnail).toHaveAttribute('data-state', 'loaded');
  const thumbnailFit = await loadedThumbnail.evaluate(element => {
    const image = element.querySelector('img')!;
    const box = element.getBoundingClientRect();
    const imageBox = image.getBoundingClientRect();
    return {
      objectFit: getComputedStyle(image).objectFit,
      container: [box.width, box.height],
      image: [imageBox.width, imageBox.height],
    };
  });
  expect(thumbnailFit.objectFit).toBe('contain');
  expect(thumbnailFit.image[0]).toBeLessThanOrEqual(thumbnailFit.container[0] + 1);
  expect(thumbnailFit.image[1]).toBeLessThanOrEqual(thumbnailFit.container[1] + 1);
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(results.locator('.asset-list')).toBeVisible();
  await expect(results.locator('.asset-grid')).toHaveCount(0);
  await page.reload();
  await connect(page);
  await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(results.locator('.asset-list')).toBeVisible();
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await expect(results.locator('.asset-grid')).toBeVisible();
  await page.reload();
  await connect(page);
  await expect(page.getByRole('button', { name: 'Grid', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('grid and list work when localStorage is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Storage blocked.', 'SecurityError'); },
    });
  });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await expect(results.locator('.asset-grid')).toBeVisible();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(results.locator('.asset-list')).toBeVisible();
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await expect(results.locator('.asset-grid')).toBeVisible();
  expect(errors).toEqual([]);
});

test('shows type placeholders for missing or failed thumbnails with limited retries', async ({ page, request }) => {
  const active = await listAssets(request);
  const picture = active.items.find(asset => asset.name === 'picture.png')!;
  const failures: string[] = [];
  await page.route('**/files/*.png', async route => {
    if (new URL(route.request().url()).pathname === '/files/' + picture.id + '.png') {
      failures.push(route.request().url());
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'BUSY', message: 'File response capacity is busy.', requestId: 'test-request' } }),
      });
    }
    return route.continue();
  });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  const modelThumb = results.getByRole('button', { name: 'crate.obj', exact: true }).getByTestId('asset-thumbnail');
  await expect(modelThumb).toHaveAttribute('data-state', 'placeholder');
  await expect(modelThumb).toHaveAttribute('data-placeholder', 'model');
  await expect(modelThumb).toContainText(/Model/);
  const pictureThumb = results.getByRole('button', { name: 'picture.png', exact: true }).getByTestId('asset-thumbnail');
  await expect(pictureThumb).toHaveAttribute('data-state', 'failed', { timeout: 8000 });
  await expect(pictureThumb).toHaveAttribute('data-placeholder', 'image');
  await expect(pictureThumb).toContainText(/Image/);
  expect(failures).toHaveLength(3);
});

test('loads thumbnails near the viewport at most six at a time', async ({ page, request }) => {
  const picture = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 50; index++) {
    await writeFile(join(service.root, 'copy-' + String(index).padStart(2, '0') + '.png'), picture);
  }
  await rescan(request);
  expect((await listAssets(request)).totalItems).toBe(53);
  let active = 0;
  let maxActive = 0;
  const requested: string[] = [];
  await page.route('**/files/*.png', async route => {
    requested.push(new URL(route.request().url()).pathname);
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 60));
    active--;
    await route.fulfill({ status: 200, contentType: 'image/png', body: picture }).catch(() => {});
  });
  await page.setViewportSize({ width: 1280, height: 700 });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await expect(results.locator('.asset-card')).toHaveCount(50);
  const target = results.getByRole('button', { name: 'copy-00.png', exact: true });
  await target.scrollIntoViewIfNeeded();
  await expect(target.getByTestId('asset-thumbnail')).toHaveAttribute('data-state', 'loaded', { timeout: 10000 });
  await page.waitForTimeout(500);
  const initialRequests = requested.length;
  expect(initialRequests).toBeLessThan(50);
  expect(maxActive).toBeLessThanOrEqual(6);
  expect(maxActive).toBeGreaterThanOrEqual(1);
  const lastCard = results.locator('.asset-card').last();
  await lastCard.scrollIntoViewIfNeeded();
  await expect(lastCard.getByTestId('asset-thumbnail')).toHaveAttribute('data-state', 'loaded', { timeout: 10000 });
  expect(requested.length).toBeGreaterThan(initialRequests);
  expect(maxActive).toBeLessThanOrEqual(6);
});

test('supports keyboard selection with visible focus and announces the selection', async ({ page }) => {
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await page.getByRole('button', { name: 'Grid', exact: true }).focus();
  await page.keyboard.press('Tab');
  let focusedLabel = '';
  for (let index = 0; index < 6; index++) {
    focusedLabel = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
    if (await page.evaluate(() => !!document.activeElement?.getAttribute('data-asset-id'))) break;
    await page.keyboard.press('Tab');
  }
  expect(focusedLabel).not.toBe('');
  const focusStyle = await page.evaluate(() => {
    const element = document.activeElement as HTMLElement;
    const style = getComputedStyle(element);
    return { outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) };
  });
  expect(focusStyle.outlineStyle).toBe('solid');
  expect(focusStyle.outlineWidth).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: focusedLabel, exact: true })).toBeVisible();
  await expect(results.locator('.asset-card[aria-label="' + focusedLabel + '"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('selection-status')).toContainText('Selected ' + focusedLabel);

  await page.getByRole('button', { name: 'List', exact: true }).click();
  await page.getByRole('button', { name: 'List', exact: true }).focus();
  let listFocus = { label: '', isRow: false, outlineStyle: 'none', outlineWidth: 0 };
  for (let index = 0; index < 6 && !listFocus.isRow; index++) {
    await page.keyboard.press('Tab');
    listFocus = await page.evaluate(() => ({
      label: document.activeElement?.getAttribute('aria-label') ?? '',
      isRow: document.activeElement?.classList.contains('asset-row') ?? false,
      outlineStyle: getComputedStyle(document.activeElement as HTMLElement).outlineStyle,
      outlineWidth: parseFloat(getComputedStyle(document.activeElement as HTMLElement).outlineWidth),
    }));
  }
  expect(listFocus.isRow).toBe(true);
  expect(listFocus.outlineStyle).toBe('solid');
  expect(listFocus.outlineWidth).toBeGreaterThanOrEqual(2);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: listFocus.label, exact: true })).toBeVisible();
  await expect(page.getByTestId('selection-status')).toContainText('Selected ' + listFocus.label);
});

test('handles lifecycle refusals with clear text and reuses the key on busy retries', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const uploaded = await uploadAsset(request, 'guarded.png', bytes);
  await archiveAsset(request, uploaded.id);
  const keys: string[] = [];
  let mode = 0;
  const codeResponses = [
    { status: 503, code: 'BUSY', message: 'Stored files could not be removed.' },
    { status: 409, code: 'DELETE_PENDING', message: 'A permanent delete of this asset has started.' },
    { status: 409, code: 'NOT_ARCHIVED', message: 'Archive the asset before deleting it.' },
    { status: 409, code: 'NOT_DELETABLE', message: 'Only files stored by an upload can be deleted.' },
    { status: 409, code: 'ARCHIVED', message: 'The asset is archived.' },
  ];
  await page.route('**/api/v1/assets/' + uploaded.id, async route => {
    const request = route.request();
    if (request.method() !== 'DELETE') return route.continue();
    keys.push(request.headers()['idempotency-key'] ?? '');
    if (mode < codeResponses.length) {
      const item = codeResponses[mode++];
      return route.fulfill({
        status: item.status,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: item.code, message: item.message, requestId: '00000000-0000-4000-8000-000000000003' } }),
      });
    }
    return route.continue();
  });
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'guarded.png', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Delete permanently', exact: true });
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(/server is busy|in use/i);
  expect(keys).toHaveLength(1);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(/permanent delete.*pending/i);
  expect(keys).toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(/Archive the asset before deleting/i);
  expect(keys[2]).not.toBe(keys[1]);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(/Only uploaded assets/i);
  expect(keys[3]).not.toBe(keys[2]);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText(/archived/i);
  expect(keys[4]).not.toBe(keys[3]);
  await confirm.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /Deleted guarded\.png permanently\./ })).toBeVisible();
  expect(keys[5]).not.toBe(keys[4]);
  const gone = await request.get(service.origin + '/api/v1/assets/' + uploaded.id, { headers: auth() });
  expect(gone.status()).toBe(404);
});

test('archiving the only asset on the last page returns to the previous page', async ({ page, request }) => {
  const picture = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 48; index++) {
    await writeFile(join(service.root, 'copy-' + String(index).padStart(2, '0') + '.png'), picture);
  }
  await rescan(request);
  expect((await listAssets(request)).totalItems).toBe(51);
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 51 assets', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem')).toHaveCount(1);
  const lastCard = results.locator('.asset-card').first();
  const name = await lastCard.getAttribute('aria-label');
  await lastCard.click();
  await expect(page.getByRole('heading', { name: name!, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Archive asset', exact: true }).click();
  await expect(page.getByText('Page 1 · 50 assets', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem')).toHaveCount(50);
});

test('deleting the only archived asset on the last page returns to the previous page', async ({ page, request }) => {
  const picture = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 47; index++) {
    await writeFile(join(service.root, 'copy-' + String(index).padStart(2, '0') + '.png'), picture);
  }
  await rescan(request);
  await uploadAsset(request, 'last-upload.png', picture);
  const active = await listAssets(request);
  expect(active.totalItems).toBe(51);
  for (const asset of active.items) await archiveAsset(request, asset.id);
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 51 assets', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem')).toHaveCount(1);
  await results.getByRole('button', { name: 'last-upload.png', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('Page 1 · 50 assets', { exact: true })).toBeVisible();
  await expect(results.getByRole('listitem')).toHaveCount(50);
});

test('keeps the unsaved draft protected when permanent delete fails', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const uploaded = await uploadAsset(request, 'keep-draft.png', bytes);
  await archiveAsset(request, uploaded.id);
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  await archiveAsset(request, crate.id);
  let deleteCalls = 0;
  await page.route('**/api/v1/assets/' + uploaded.id, async route => {
    const request = route.request();
    if (request.method() !== 'DELETE') return route.continue();
    deleteCalls++;
    if (deleteCalls === 1) {
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'BUSY', message: 'Stored files could not be removed.', requestId: '00000000-0000-4000-8000-000000000005' } }),
      });
    }
    return route.continue();
  });
  await connect(page);
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  const results = page.getByRole('region', { name: 'Library results' });
  await results.getByRole('button', { name: 'keep-draft.png', exact: true }).click();
  await expect(page.getByLabel('Reviewed tags')).toBeVisible();
  await page.getByLabel('Reviewed tags').fill('failed-delete-draft');
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  const dialog = page.getByRole('dialog');
  page.once('dialog', async bounce => { await bounce.accept(); });
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText(/server is busy|in use/i);
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('failed-delete-draft');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  let selectionPrompt = '';
  page.once('dialog', async bounce => {
    selectionPrompt = bounce.message();
    await bounce.dismiss();
  });
  await results.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect.poll(() => selectionPrompt).toContain('Discard the unsaved draft and select another asset?');
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('failed-delete-draft');
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  page.once('dialog', async bounce => { await bounce.accept(); });
  await dialog.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /Deleted keep-draft\.png permanently\./ })).toBeVisible();
  expect(deleteCalls).toBe(2);
});

test('captures A3 screenshots for grid, list, archived view and delete dialog', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const uploaded = await uploadAsset(request, 'screenshot-upload.png', bytes);
  await archiveAsset(request, uploaded.id);
  const active = await listAssets(request);
  const crate = active.items.find(asset => asset.name === 'crate.obj')!;
  await archiveAsset(request, crate.id);
  const output = resolve('../TestResults/bulk-release/a3');
  await mkdir(output, { recursive: true });
  await connect(page);
  const results = page.getByRole('region', { name: 'Library results' });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await expect(results.getByRole('button', { name: 'picture.png', exact: true }).getByTestId('asset-thumbnail')).toHaveAttribute('data-state', 'loaded');
  await page.screenshot({ path: join(output, 'grid-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'grid-narrow.png') });
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'list-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'list-narrow.png') });
  await page.getByRole('button', { name: 'Grid', exact: true }).click();
  await page.getByRole('button', { name: 'Archived', exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(output, 'archived-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'archived-narrow.png') });
  await results.getByRole('button', { name: 'screenshot-upload.png', exact: true }).click();
  await page.getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: join(output, 'delete-dialog-desktop.png') });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: join(output, 'delete-dialog-narrow.png') });
});
