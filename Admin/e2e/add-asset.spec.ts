import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PNG } from 'pngjs';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

type AssetItem = { id: string; name: string; relativePath: string; sizeBytes: number };
async function listAssets(request: APIRequestContext) {
  const response = await request.get(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  });
  expect(response.status()).toBe(200);
  return await response.json() as { items: AssetItem[]; totalItems: number };
}
async function connect(page: Page) {
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

test('admin deliberately adds duplicate filenames without overwriting', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  await page.goto(service.origin + '/admin/');
  await connect(page);
  const known = new Set((await listAssets(request)).items.map(asset => asset.id));
  for (let index = 0; index < 2; index++) {
    await page.getByRole('button', { name: 'Add asset', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(/150 MiB/)).toBeVisible();
    await expect(dialog.getByRole('textbox')).toHaveCount(0);
    await dialog.getByLabel('Asset file').setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: bytes });
    await dialog.getByRole('button', { name: 'Upload asset', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'same.png', exact: true })).toHaveCount(index + 1);
    const added = (await listAssets(request)).items.find(asset => !known.has(asset.id));
    expect(added, 'new upload is listed').toBeDefined();
    known.add(added!.id);
    await expect(page.getByRole('region', { name: 'Asset detail' })).toContainText(added!.id);
  }
  await expect(page.getByText('5 assets', { exact: true })).toBeVisible();
  const duplicates = (await listAssets(request)).items.filter(asset => asset.name === 'same.png');
  expect(duplicates).toHaveLength(2);
  expect(new Set(duplicates.map(asset => asset.id)).size).toBe(2);
  expect(new Set(duplicates.map(asset => asset.relativePath)).size).toBe(2);
  for (const asset of duplicates) {
    expect((await readFile(join(service.root, asset.relativePath))).equals(bytes)).toBe(true);
  }

  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset file').setInputFiles({ name: 'script.cs', mimeType: 'text/plain', buffer: Buffer.from('untrusted file') });
  await expect(dialog.getByRole('alert')).toContainText('Unsupported file type');
  await expect(dialog.getByRole('button', { name: 'Upload asset', exact: true })).toBeDisabled();
  await dialog.getByLabel('Asset file').evaluate(input => {
    const file = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: 150 * 1024 * 1024 + 1 });
    const data = new DataTransfer();
    data.items.add(file);
    const target = input as HTMLInputElement;
    target.files = data.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(dialog.getByRole('alert')).toContainText('150 MiB asset limit');
  await expect(dialog.getByRole('button', { name: 'Upload asset', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Add asset', exact: true })).toBeFocused();
});

test('canceling an uncertain upload retries the same intent and reconciles one asset', async ({ page, request }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  const keys: string[] = [];
  let first = true;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let firstFinished!: () => void;
  const finished = new Promise<void>(resolve => { firstFinished = resolve; });
  await page.route('**/api/v1/assets**', async route => {
    const request = route.request();
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/v1/assets') return route.continue();
    keys.push(request.headers()['idempotency-key'] ?? '');
    if (first) {
      first = false;
      await route.fetch();
      await held;
      await route.abort('failed').catch(() => {});
      firstFinished();
      return;
    }
    await route.continue();
  });
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset file').setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: bytes });
  await dialog.getByRole('button', { name: 'Upload asset', exact: true }).click();
  await expect(dialog.getByLabel('Upload progress')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel upload', exact: true })).toBeVisible();
  await expect.poll(async () => (await listAssets(request)).totalItems).toBe(4);
  await dialog.getByRole('button', { name: 'Cancel upload', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('uncertain');
  await expect(dialog.getByRole('button', { name: 'Retry same upload', exact: true })).toBeVisible();
  release();
  await finished;
  await dialog.getByRole('button', { name: 'Retry same upload', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'same.png', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'same.png', exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe('');
  expect(keys[1]).toBe(keys[0]);
  expect((await listAssets(request)).totalItems).toBe(4);

  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const second = page.getByRole('dialog');
  await second.getByLabel('Asset file').setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: bytes });
  await second.getByRole('button', { name: 'Upload asset', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'same.png', exact: true })).toHaveCount(2);
  await expect(page.getByText('5 assets', { exact: true })).toBeVisible();
  expect(keys).toHaveLength(3);
  expect(keys[2]).not.toBe(keys[0]);
  const duplicates = (await listAssets(request)).items.filter(asset => asset.name === 'same.png');
  expect(duplicates).toHaveLength(2);
  expect(new Set(duplicates.map(asset => asset.id)).size).toBe(2);
  expect(new Set(duplicates.map(asset => asset.relativePath)).size).toBe(2);
  for (const asset of duplicates) {
    expect((await readFile(join(service.root, asset.relativePath))).equals(bytes)).toBe(true);
  }
});

test('admin uploads a textured FBX bundle with a companion and previews it', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 1280 });
  const fbx = await readFile(resolve('../Package/Tests/Editor/Fixtures/basic-textured.fbx'));
  const pngBytes = await readFile(join(service.root, 'picture.png'));
  await page.goto(service.origin + '/admin/');
  await connect(page);
  const known = new Set((await listAssets(request)).items.map(asset => asset.id));
  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Asset file').setInputFiles({ name: 'bundle.fbx', mimeType: 'application/octet-stream', buffer: fbx });
  await dialog.getByLabel('Companion files').setInputFiles({ name: 'diffuse.png', mimeType: 'image/png', buffer: pngBytes });
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('diffuse.png');
  await expect(dialog).toContainText(pngBytes.byteLength + ' bytes');
  await dialog.getByRole('button', { name: 'Upload asset', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'bundle.fbx', exact: true })).toBeVisible();
  const added = (await listAssets(request)).items.find(asset => !known.has(asset.id));
  expect(added).toBeDefined();
  expect(added!.name).toBe('bundle.fbx');
  await page.getByRole('button', { name: 'bundle.fbx', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'bundle.fbx', exact: true })).toBeVisible();
  const viewer = page.getByTestId('asset-viewer');
  await expect(viewer).toHaveAttribute('data-state', 'ready');
  await expect(viewer).toHaveAttribute('data-preset', 'model-v1');
  await expect(viewer).toHaveAttribute('data-warnings', '[]');
  const box = await viewer.boundingBox();
  expect(box).not.toBeNull();
  const x = Math.ceil(box!.x);
  const y = Math.ceil(box!.y);
  const screenshot = await page.screenshot({ clip: { x, y, width: Math.floor(box!.x + box!.width) - x, height: Math.floor(box!.y + box!.height) - y }, path: info.outputPath('uploaded-fbx-bundle-preview.png') });
  const image = PNG.sync.read(screenshot);
  const background = image.data.subarray(0, 3).toString('hex');
  let nonBackground = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data.subarray(i, i + 3).toString('hex') !== background) nonBackground++;
  }
  expect(nonBackground).toBeGreaterThan(1000);
  const catalogResponse = await request.get(service.origin + '/catalog.json');
  expect(catalogResponse.status()).toBe(200);
  const catalog = await catalogResponse.json() as { assets: Array<{ id: string; downloads: Array<{ dependencies?: Array<{ path: string; url: string; sizeBytes: number }> }> }> };
  const catalogAsset = catalog.assets.find(asset => asset.id === added!.id);
  expect(catalogAsset).toBeDefined();
  const dependencies = catalogAsset!.downloads[0]?.dependencies;
  expect(dependencies).toEqual([{ path: 'diffuse.png', url: 'files/' + added!.id + '/companions/diffuse.png', sizeBytes: pngBytes.byteLength }]);
  expect(new URL(dependencies![0].url, service.origin).pathname).toBe('/files/' + added!.id + '/companions/diffuse.png');
  const companionResponse = await request.get(service.origin + '/files/' + added!.id + '/companions/diffuse.png');
  expect(companionResponse.status()).toBe(200);
  expect(companionResponse.headers()['content-type']).toContain('image/png');
  expect((await companionResponse.body()).equals(pngBytes)).toBe(true);
});

test('companion validation blocks invalid bundles and clearing restores the dialog', async ({ page }) => {
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const assetInput = dialog.getByLabel('Asset file');
  const companionInput = dialog.getByLabel('Companion files');
  const upload = dialog.getByRole('button', { name: 'Upload asset', exact: true });
  await assetInput.setInputFiles({ name: 'model.fbx', mimeType: 'application/octet-stream', buffer: Buffer.from('fbx') });
  await expect(upload).toBeEnabled();
  await companionInput.setInputFiles({ name: 'evil.cs', mimeType: 'text/plain', buffer: Buffer.from('untrusted') });
  await expect(dialog.getByRole('alert')).toContainText('Unsupported companion file type');
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('evil.cs');
  await expect(upload).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear companion files', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toHaveCount(0);
  await expect(upload).toBeEnabled();
  expect(await companionInput.evaluate(input => (input as HTMLInputElement).files?.length ?? 0)).toBe(0);
  await companionInput.setInputFiles([
    { name: 'one.png', mimeType: 'image/png', buffer: Buffer.from('a') },
    { name: 'two.mtl', mimeType: 'text/plain', buffer: Buffer.from('b') },
  ]);
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('one.png');
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('two.mtl');
  await expect(dialog).toContainText('2 companion files');
  await companionInput.setInputFiles({ name: 'diffuse.png', mimeType: 'image/png', buffer: Buffer.from('c') });
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('diffuse.png');
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).not.toContainText('one.png');
  await assetInput.setInputFiles({ name: 'picture.png', mimeType: 'image/png', buffer: Buffer.from('png') });
  await expect(dialog.getByRole('alert')).toContainText('OBJ, FBX or BLEND');
  await expect(upload).toBeDisabled();
  await assetInput.setInputFiles({ name: 'model.fbx', mimeType: 'application/octet-stream', buffer: Buffer.from('fbx') });
  await expect(upload).toBeEnabled();
  await companionInput.evaluate(input => {
    const data = new DataTransfer();
    for (let index = 0; index < 64; index++) data.items.add(new File(['x'], 'tex-' + index + '.png', { type: 'image/png' }));
    const target = input as HTMLInputElement;
    target.files = data.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(dialog.getByRole('alert')).toContainText('Too many files');
  await expect(upload).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear companion files', exact: true }).click();
  await expect(upload).toBeEnabled();
  await companionInput.evaluate(input => {
    const file = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(file, 'size', { value: 150 * 1024 * 1024 });
    const data = new DataTransfer();
    data.items.add(file);
    const target = input as HTMLInputElement;
    target.files = data.files;
    target.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(dialog.getByRole('alert')).toContainText('150 MiB');
  await expect(upload).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear companion files', exact: true }).click();
  await expect(upload).toBeEnabled();
  await assetInput.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add asset', exact: true })).toBeFocused();
});

test('admin uploads a .blend bundle with image companions and rejects invalid companions', async ({ page, request }) => {
  const blendBytes = await readFile(resolve('e2e/fixtures/minimal.blend'));
  const pngBytes = await readFile(join(service.root, 'picture.png'));
  await page.goto(service.origin + '/admin/');
  await connect(page);
  const known = new Set((await listAssets(request)).items.map(asset => asset.id));
  await page.getByRole('button', { name: 'Add asset', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const upload = dialog.getByRole('button', { name: 'Upload asset', exact: true });
  await expect(dialog).toContainText('Choose one OBJ, FBX, BLEND');
  await expect(dialog).toContainText('MTL is allowed only for OBJ.');
  await dialog.getByLabel('Asset file').setInputFiles({ name: 'scene.blend', mimeType: 'application/octet-stream', buffer: blendBytes });
  await expect(upload).toBeEnabled();
  await dialog.getByLabel('Companion files').setInputFiles({ name: 'basic.mtl', mimeType: 'text/plain', buffer: Buffer.from('newmtl basic\n') });
  await expect(dialog.getByRole('alert')).toContainText('BLEND companion files must be PNG, JPG, JPEG or TGA images.');
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('basic.mtl');
  await expect(upload).toBeDisabled();
  await dialog.getByRole('button', { name: 'Clear companion files', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(upload).toBeEnabled();
  await dialog.getByLabel('Companion files').setInputFiles({ name: 'diffuse.png', mimeType: 'image/png', buffer: pngBytes });
  await expect(dialog.getByRole('list', { name: 'Selected companions' })).toContainText('diffuse.png');
  await expect(dialog).toContainText(pngBytes.byteLength + ' bytes');
  await upload.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'scene.blend', exact: true })).toBeVisible();
  const added = (await listAssets(request)).items.find(asset => !known.has(asset.id));
  expect(added).toBeDefined();
  expect(added!.name).toBe('scene.blend');
  expect(added!.relativePath).toBe('uploads/' + added!.id + '.blend');
  expect((await readFile(join(service.root, added!.relativePath))).equals(blendBytes)).toBe(true);
  const original = await request.get(service.origin + '/files/' + added!.id + '.blend');
  expect(original.status()).toBe(200);
  expect((await original.body()).equals(blendBytes)).toBe(true);
  const catalog = await (await request.get(service.origin + '/catalog.json')).json() as { assets: Array<{ id: string; type: string; downloads: Array<{ url: string; dependencies?: unknown }> }> };
  const catalogAsset = catalog.assets.find(asset => asset.id === added!.id);
  expect(catalogAsset?.type).toBe('model');
  expect(catalogAsset?.downloads[0]?.url).toBe('files/' + added!.id + '.blend');
  expect(catalogAsset?.downloads[0]?.dependencies).toEqual([{ path: 'diffuse.png', url: 'files/' + added!.id + '/companions/diffuse.png', sizeBytes: pngBytes.byteLength }]);
  const companionResponse = await request.get(service.origin + '/files/' + added!.id + '/companions/diffuse.png');
  expect(companionResponse.status()).toBe(200);
  expect(companionResponse.headers()['content-type']).toContain('image/png');
  expect((await companionResponse.body()).equals(pngBytes)).toBe(true);
});
