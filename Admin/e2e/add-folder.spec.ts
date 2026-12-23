import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { startService, type Service } from './fixture';
import { startWorker } from './agent-fixture';
import {
  annotateFillerAssets,
  ARCHIVED_ASSET_NAME,
  CATALOG_PAGE_CAP,
  CATALOG_PAGE_TARGET,
  collectSpreadFillerSample,
  expectedCatalogDigests,
  FILLER_COUNT,
  JOURNEY_TAGS,
  journeyFolderFiles,
  verifyCatalogDownloads,
  walkCatalog,
  writeFillerFiles,
  writeJourneyFolder,
} from '../scripts/library-fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

type AssetItem = { id: string; name: string; relativePath: string; origin: string; sizeBytes: number };
type CompanionItem = { path: string; url: string; sizeBytes: number };

async function listAssets(request: APIRequestContext) {
  const response = await request.get(service.origin + '/api/v1/assets?pageSize=100', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  });
  expect(response.status()).toBe(200);
  return await response.json() as { items: AssetItem[]; totalItems: number };
}

async function connect(page: Page) {
  await page.goto(service.origin + '/admin/');
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

async function makeFolder(name: string, files: Record<string, string | Buffer>) {
  const directory = join(service.directory, 'folders', name);
  for (const [relative, content] of Object.entries(files)) {
    const target = join(directory, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return directory;
}

async function newAssets(request: APIRequestContext, known: Set<string>) {
  return (await listAssets(request)).items.filter(asset => !known.has(asset.id));
}

function knownIds(items: AssetItem[]) {
  return new Set(items.map(asset => asset.id));
}

test('adds a mixed nested folder from selection to result and stores relative companion paths', async ({ page, request }, info) => {
  const woodBytes = Buffer.from('wood texture bytes');
  const mtlBytes = Buffer.from('newmtl crate\nmap_Kd -s 1 1 1 textures/wood.png\n');
  const objBytes = Buffer.from('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\nmtllib crate.mtl\n');
  const folder = await makeFolder('mixed', {
    '.hidden/secret.png': Buffer.from('hidden'),
    'audio/beep.wav': Buffer.from('audio bytes'),
    'models/crate/crate.obj': objBytes,
    'models/crate/crate.mtl': mtlBytes,
    'models/crate/textures/wood.png': woodBytes,
    'models/crate/textures/extra.png': Buffer.from('extra image bytes'),
    'models/crate/empty.png': Buffer.from(''),
    'notes/readme.txt': Buffer.from('unsupported'),
  });
  const before = await listAssets(request);
  const known = knownIds(before.items);
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();

  const crateRow = dialog.getByRole('row').filter({ hasText: 'models/crate/crate.obj' });
  await expect(crateRow).toContainText('3 files');
  await expect(crateRow).toContainText('crate.mtl');
  await expect(crateRow).toContainText('textures/wood.png');
  await expect(crateRow).toContainText('From OBJ reference');
  await expect(dialog.getByRole('row').filter({ hasText: 'models/crate/textures/extra.png' })).toContainText('IMAGE');
  await expect(dialog.getByRole('row').filter({ hasText: 'audio/beep.wav' })).toContainText('AUDIO');
  const skipped = dialog.getByRole('region', { name: 'Skipped files' });
  await expect(skipped).toContainText('.hidden/secret.png');
  await expect(skipped).toContainText('Hidden file or folder');
  await expect(skipped).toContainText('models/crate/empty.png');
  await expect(skipped).toContainText('Empty file');
  await expect(skipped).toContainText('notes/readme.txt');
  await expect(skipped).toContainText('Unsupported file type');
  await expect(dialog.getByText(/Included: 3 · Files: 5/)).toBeVisible();

  await crateRow.getByLabel('Add texture to crate.obj', { exact: true }).selectOption('textures/extra.png');
  await expect(crateRow).toContainText('textures/extra.png');
  await expect(crateRow).toContainText('Added manually');
  await expect(dialog.getByRole('row').filter({ hasText: 'models/crate/textures/extra.png' })).toHaveCount(0);
  await expect(dialog.getByText(/Included: 2 · Files: 5/)).toBeVisible();
  await crateRow.getByRole('button', { name: 'Remove textures/extra.png from crate.obj', exact: true }).click();
  await expect(dialog.getByRole('row').filter({ hasText: 'models/crate/textures/extra.png' })).toHaveCount(1);
  const beepCheckbox = dialog.getByLabel('Include audio/beep.wav', { exact: true });
  await beepCheckbox.focus();
  await page.keyboard.press('Space');
  await expect(beepCheckbox).not.toBeChecked();
  await expect(dialog.getByText(/Included: 2 · Files: 4/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Upload 2 groups', exact: true })).toBeVisible();
  await page.keyboard.press('Space');
  await expect(beepCheckbox).toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Upload 3 groups', exact: true })).toBeVisible();

  const outputDirectory = resolve('../TestResults/bulk-release/a2');
  await mkdir(outputDirectory, { recursive: true });
  await page.setViewportSize({ width: 1280, height: 1400 });
  await page.screenshot({ path: join(outputDirectory, 'review-table-desktop.png') });
  await page.setViewportSize({ width: 420, height: 1400 });
  await page.screenshot({ path: join(outputDirectory, 'review-table-narrow.png'), fullPage: false });
  await page.setViewportSize({ width: 1280, height: 900 });

  await dialog.getByRole('button', { name: 'Upload 3 groups', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 3/ })).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByRole('status').filter({ hasText: /Added 3 · Failed 0 · Cancelled 0/ })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: /3 files skipped during scan/ })).toBeVisible();
  const added = await newAssets(request, known);
  expect(added.map(asset => asset.name).sort()).toEqual(['beep.wav', 'crate.obj', 'extra.png']);
  const crate = added.find(asset => asset.name === 'crate.obj')!;
  expect(crate.origin).toBe('upload');
  const companionsResponse = await request.get(service.origin + '/files/' + crate.id + '/companions');
  expect(companionsResponse.status()).toBe(200);
  const companions = await companionsResponse.json() as { items: CompanionItem[] };
  expect(companions.items.map(item => item.path)).toEqual(['crate.mtl', 'textures/wood.png']);
  expect(companions.items.map(item => item.sizeBytes)).toEqual([mtlBytes.byteLength, woodBytes.byteLength]);
  const storedWood = await request.get(service.origin + '/files/' + crate.id + '/companions/textures/wood.png');
  expect(storedWood.status()).toBe(200);
  expect((await storedWood.body()).equals(woodBytes)).toBe(true);
  const storedMtl = await request.get(service.origin + '/files/' + crate.id + '/companions/crate.mtl');
  expect((await storedMtl.body()).equals(mtlBytes)).toBe(true);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('6 assets', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'extra.png', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'beep.wav', exact: true })).toBeVisible();
  await info.attach('review-table-desktop', { path: join(outputDirectory, 'review-table-desktop.png'), contentType: 'image/png' });
});

test('excludes duplicates including archived ones by default and lets the user include them', async ({ page, request }) => {
  const pictureBytes = await readFile(join(service.root, 'picture.png'));
  const before = await listAssets(request);
  const known = knownIds(before.items);
  const picture = before.items.find(asset => asset.name === 'picture.png')!;
  const archive = await request.post(service.origin + '/api/v1/assets/' + picture.id + '/archive', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': crypto.randomUUID() },
    data: {},
  });
  expect(archive.status()).toBe(200);
  const folder = await makeFolder('dupes', {
    'dup-a.png': pictureBytes,
    'dup-b.png': pictureBytes,
    'fresh.png': Buffer.from('fresh unique image bytes'),
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  const dupA = dialog.getByRole('row', { name: /^Include dup-a\.png\b/ });
  const dupB = dialog.getByRole('row', { name: /^Include dup-b\.png\b/ });
  const fresh = dialog.getByRole('row', { name: /^Include fresh\.png\b/ });
  await expect(dupA).toContainText('In library: picture.png (archived)');
  await expect(dupA).toContainText('excluded by default');
  await expect(dupB).toContainText('Repeat in folder: dup-a.png');
  await expect(dialog.getByLabel('Include dup-a.png', { exact: true })).not.toBeChecked();
  await expect(dialog.getByLabel('Include dup-b.png', { exact: true })).not.toBeChecked();
  await expect(fresh).toContainText('Unique');
  await expect(dialog.getByLabel('Include fresh.png', { exact: true })).toBeChecked();
  await dialog.getByRole('button', { name: 'Upload 1 group', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1/ })).toBeVisible({ timeout: 15000 });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'fresh.png', exact: true })).toBeVisible();
  let added = await newAssets(request, known);
  expect(added.map(asset => asset.name)).toEqual(['fresh.png']);

  const secondKnown = knownIds((await listAssets(request)).items);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const secondDialog = page.getByRole('dialog');
  await secondDialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(secondDialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  await expect(secondDialog.getByLabel('Include fresh.png', { exact: true })).not.toBeChecked();
  await secondDialog.getByLabel('Include dup-a.png', { exact: true }).check();
  await secondDialog.getByRole('button', { name: 'Upload 1 group', exact: true }).click();
  await expect(secondDialog.getByRole('status').filter({ hasText: /Added 1/ })).toBeVisible({ timeout: 15000 });
  added = await newAssets(request, secondKnown);
  expect(added.map(asset => asset.name)).toEqual(['dup-a.png']);
});

test('retries a busy upload with the same idempotency key', async ({ page, request }) => {
  const folder = await makeFolder('busy', { 'one.png': Buffer.from('busy upload bytes') });
  const before = await listAssets(request);
  const known = knownIds(before.items);
  const keys: string[] = [];
  const times: number[] = [];
  let first = true;
  await page.route('**/api/v1/assets', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/v1/assets') return route.continue();
    keys.push(req.headers()['idempotency-key'] ?? '');
    times.push(Date.now());
    if (first) {
      first = false;
      return route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'BUSY', message: 'Upload capacity is busy.', requestId: '00000000-0000-4000-8000-000000000001' } }),
      });
    }
    return route.continue();
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Upload 1 group', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1/ })).toBeVisible({ timeout: 15000 });
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe('');
  expect(keys[1]).toBe(keys[0]);
  expect(times[1] - times[0]).toBeGreaterThanOrEqual(300);
  expect((await newAssets(request, known)).map(asset => asset.name)).toEqual(['one.png']);
});

test('shows a failed group and retries only the failure with the same key', async ({ page, request }) => {
  const folder = await makeFolder('retry', {
    'one.png': Buffer.from('first upload bytes'),
    'two.png': Buffer.from('second upload bytes'),
  });
  const before = await listAssets(request);
  const known = knownIds(before.items);
  const keysByFile: Record<string, string[]> = { 'one.png': [], 'two.png': [] };
  let failedOnce = false;
  await page.route('**/api/v1/assets', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/v1/assets') return route.continue();
    const body = req.postDataBuffer()?.toString('latin1') ?? '';
    const key = req.headers()['idempotency-key'] ?? '';
    if (body.includes('filename="one.png"')) keysByFile['one.png'].push(key);
    if (body.includes('filename="two.png"')) keysByFile['two.png'].push(key);
    if (body.includes('filename="two.png"') && !failedOnce) {
      failedOnce = true;
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ error: { code: 'VALIDATION_ERROR', message: 'Rejected intentionally.', requestId: '00000000-0000-4000-8000-000000000002' } }),
      });
    }
    return route.continue();
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Upload 2 groups', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1 · Failed 1/ })).toBeVisible({ timeout: 15000 });
  await expect(dialog.getByRole('row').filter({ hasText: 'two.png' })).toContainText('Failed: Rejected intentionally.');
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1 · Failed 1 · Cancelled 0/ })).toBeVisible();
  const retry = dialog.getByRole('button', { name: 'Retry failed groups (1)', exact: true });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 2 · Failed 0/ })).toBeVisible({ timeout: 15000 });
  expect(keysByFile['one.png']).toHaveLength(1);
  expect(keysByFile['two.png']).toHaveLength(2);
  expect(keysByFile['two.png'][0]).toBe(keysByFile['two.png'][1]);
  expect(keysByFile['two.png'][0]).not.toBe(keysByFile['one.png'][0]);
  expect((await newAssets(request, known)).map(asset => asset.name).sort()).toEqual(['one.png', 'two.png']);
});

test('runs two uploads at a time and cancel stops the queue', async ({ page, request }) => {
  const folder = await makeFolder('cancel', {
    'a.png': Buffer.from('cancel-a'),
    'b.png': Buffer.from('cancel-b'),
    'c.png': Buffer.from('cancel-c'),
    'd.png': Buffer.from('cancel-d'),
  });
  const before = await listAssets(request);
  let active = 0;
  let maxActive = 0;
  let started = 0;
  const releases: (() => void)[] = [];
  await page.route('**/api/v1/assets', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/v1/assets') return route.continue();
    started++;
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise<void>(resolveRelease => releases.push(resolveRelease));
    active--;
    await route.abort('failed').catch(() => {});
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Upload 4 groups', exact: true }).click();
  await expect.poll(() => started).toBe(2);
  await expect(dialog.getByRole('status').filter({ hasText: /Uploading:/ })).toBeVisible();
  await expect(dialog.getByRole('progressbar', { name: 'Overall upload progress', exact: true })).toBeVisible();
  await expect(dialog.getByRole('progressbar', { name: 'Upload progress for a.png', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel uploads', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel uploads', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 0 · Failed 0 · Cancelled 4/ })).toBeVisible();
  expect(maxActive).toBe(2);
  expect(started).toBe(2);
  for (const release of releases) release();
  await page.waitForTimeout(300);
  expect((await listAssets(request)).totalItems).toBe(before.totalItems);
});

test('FBX suggestions need confirmation and relative texture paths reach the server intact', async ({ page, request }) => {
  const textureBytes = Buffer.from('chair base colour texture');
  const folder = await makeFolder('fbxprops', {
    'props/chair.fbx': Buffer.from('fbx bytes'),
    'props/textures/chair_base.png': textureBytes,
  });
  const before = await listAssets(request);
  const known = knownIds(before.items);
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  const row = dialog.getByRole('row').filter({ hasText: 'props/chair.fbx' });
  await expect(row).toContainText('textures/chair_base.png');
  await expect(row).toContainText('Suggested:');
  await expect(row).toContainText('Name matches model "chair.fbx"');
  await expect(row).toContainText('Needs confirmation before upload.');
  const upload = dialog.getByRole('button', { name: 'Upload 1 group', exact: true });
  await expect(upload).toBeDisabled();
  await expect(dialog.getByRole('status').filter({ hasText: /Confirm suggested textures for 1 included group/ })).toBeVisible();
  await dialog.getByRole('button', { name: 'Confirm all suggested textures', exact: true }).click();
  await expect(dialog.getByLabel('Confirm suggested textures for chair.fbx', { exact: true })).toBeChecked();
  await expect(upload).toBeEnabled();
  await upload.click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1 · Failed 0/ })).toBeVisible({ timeout: 15000 });
  const added = await newAssets(request, known);
  expect(added.map(asset => asset.name)).toEqual(['chair.fbx']);
  const stored = added[0];
  const companions = await (await request.get(service.origin + '/files/' + stored.id + '/companions')).json() as { items: CompanionItem[] };
  expect(companions.items.map(item => item.path)).toEqual(['textures/chair_base.png']);
  expect(companions.items[0].url).toBe('files/' + stored.id + '/companions/textures/chair_base.png');
  const fetched = await request.get(service.origin + '/files/' + stored.id + '/companions/textures/chair_base.png');
  expect(fetched.status()).toBe(200);
  expect((await fetched.body()).equals(textureBytes)).toBe(true);
});

test('retries an uncertain upload with the same key without adding it twice', async ({ page, request }) => {
  const folder = await makeFolder('uncertain', { 'glitch.png': Buffer.from('uncertain upload bytes') });
  const before = await listAssets(request);
  const known = knownIds(before.items);
  const keys: string[] = [];
  let first = true;
  await page.route('**/api/v1/assets', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/v1/assets') return route.continue();
    keys.push(req.headers()['idempotency-key'] ?? '');
    if (first) {
      first = false;
      return route.abort('failed');
    }
    return route.continue();
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Upload 1 group', exact: true }).click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 1 · Failed 0/ })).toBeVisible({ timeout: 15000 });
  expect(keys).toHaveLength(2);
  expect(keys[0]).not.toBe('');
  expect(keys[1]).toBe(keys[0]);
  expect((await newAssets(request, known)).map(asset => asset.name)).toEqual(['glitch.png']);
});

test('keeps the review table bounded for a 2000-file folder', async ({ page }) => {
  const files: Record<string, Buffer> = {};
  for (let index = 0; index < 2000; index++) {
    files['images/img-' + String(index).padStart(4, '0') + '.png'] = Buffer.from('content-' + index);
  }
  const folder = await makeFolder('many', files);
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible({ timeout: 30000 });
  await expect(dialog.getByText(/Groups: 2000 · Included: 2000/)).toBeVisible();
  await expect(dialog.getByRole('navigation', { name: 'Group pages', exact: true })).toContainText('Page 1 of 80');
  expect(await dialog.locator('tbody tr').count()).toBe(25);
  await dialog.getByRole('button', { name: 'Next group page', exact: true }).click();
  await expect(dialog.getByRole('navigation', { name: 'Group pages', exact: true })).toContainText('Page 2 of 80');
  expect(await dialog.locator('tbody tr').count()).toBe(25);
});

test('suggests role-named textures beside an Aegis FBX, needs confirmation and keeps preview.png separate', async ({ page, request }) => {
  const textureFiles: Record<string, Buffer> = {
    'Aegis-Rail-Artillery.fbx': Buffer.from('aegis fbx bytes'),
    'texture_0_base_color.png': Buffer.from('base color bytes'),
    'texture_0_metallic.png': Buffer.from('metallic bytes'),
    'texture_0_normal.png': Buffer.from('normal bytes'),
    'texture_0_roughness.png': Buffer.from('roughness bytes'),
    'preview.png': Buffer.from('preview image bytes'),
  };
  const folder = await makeFolder('aegis', textureFiles);
  const before = await listAssets(request);
  const known = knownIds(before.items);
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible();
  const modelRow = dialog.getByRole('row', { name: /^Include Aegis-Rail-Artillery\.fbx\b/ });
  await expect(modelRow).toContainText('5 files');
  await expect(modelRow).toContainText('texture_0_base_color.png');
  await expect(modelRow).toContainText('texture_0_metallic.png');
  await expect(modelRow).toContainText('texture_0_normal.png');
  await expect(modelRow).toContainText('texture_0_roughness.png');
  await expect(modelRow).toContainText('Suggested: Role word "base color"');
  await expect(modelRow).toContainText('Suggested: Role word "metallic"');
  await expect(modelRow.locator('.companion-list')).not.toContainText('preview.png');
  const previewRow = dialog.getByRole('row', { name: /^Include preview\.png\b/ });
  await expect(previewRow).toContainText('IMAGE');
  const upload = dialog.getByRole('button', { name: 'Upload 2 groups', exact: true });
  await expect(upload).toBeDisabled();
  await dialog.getByRole('button', { name: 'Confirm all suggested textures', exact: true }).click();
  await expect(upload).toBeEnabled();
  await upload.click();
  await expect(dialog.getByRole('status').filter({ hasText: /Added 2 · Failed 0/ })).toBeVisible({ timeout: 15000 });
  const added = await newAssets(request, known);
  expect(added.map(asset => asset.name).sort()).toEqual(['Aegis-Rail-Artillery.fbx', 'preview.png']);
  const model = added.find(asset => asset.name === 'Aegis-Rail-Artillery.fbx')!;
  const companions = await (await request.get(service.origin + '/files/' + model.id + '/companions')).json() as { items: CompanionItem[] };
  expect(companions.items.map(item => item.path)).toEqual([
    'texture_0_base_color.png',
    'texture_0_metallic.png',
    'texture_0_normal.png',
    'texture_0_roughness.png',
  ]);
  const preview = added.find(asset => asset.name === 'preview.png')!;
  expect(preview.origin).toBe('upload');
});

test('warns before closing while uploads are running and supports the keyboard', async ({ page }) => {
  const folder = await makeFolder('keyboard', { 'slow.png': Buffer.from('slow upload bytes') });
  let started = false;
  let release!: () => void;
  const held = new Promise<void>(resolveHold => { release = resolveHold; });
  await page.route('**/api/v1/assets', async route => {
    const req = route.request();
    if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/v1/assets') return route.continue();
    started = true;
    await held;
    await route.abort('failed').catch(() => {});
  });
  await connect(page);
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Folder', { exact: true })).toBeFocused();
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeFocused();
  await dialog.getByRole('button', { name: 'Upload 1 group', exact: true }).click();
  await expect.poll(() => started).toBe(true);
  let promptText = '';
  page.once('dialog', async bounce => {
    promptText = bounce.message();
    await bounce.dismiss();
  });
  await page.keyboard.press('Escape');
  await expect.poll(() => promptText).toContain('Uploads are still running');
  await expect(dialog).toBeVisible();
  page.once('dialog', async bounce => {
    promptText = bounce.message();
    await bounce.accept();
  });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add folder', exact: true })).toBeFocused();
  release();
});

test('F1 journey: bulk adds a nested folder, tags, captures and archives, then verifies the paged catalog across restart', async ({ page, request }, info) => {
  const testStartedAt = Date.now();
  const timings: Record<string, number> = {};
  let phaseStarted = Date.now();
  const mark = (name: string) => {
    const now = Date.now();
    timings[name] = now - phaseStarted;
    phaseStarted = now;
  };
  // Start a fresh disposable service whose startup scan already contains the generated filler files;
  // this avoids an extra dashboard rescan poll. The filler annotations are added through the API below.
  await service.stop();
  let filler: Awaited<ReturnType<typeof writeFillerFiles>> | undefined;
  service = await startService({
    beforeStart: async (_directory, root) => {
      filler = await writeFillerFiles(root);
    },
  });
  const generatedFiller = filler!;
  const worker = await startWorker(service);
  mark('startWorker');
  const duplicateBytes = await readFile(join(service.root, 'picture.png'));
  const fixture = await journeyFolderFiles(duplicateBytes);
  const folderDirectory = await writeJourneyFolder(join(service.directory, 'folders'), fixture);
  mark('prepareFolder');
  let workerStopped = false;
  async function stopWorker() {
    if (workerStopped) return;
    workerStopped = true;
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
    await new Promise<void>(resolveExit => {
      worker.once('exit', () => resolveExit());
      worker.kill();
    });
  }
  try {
    await connect(page);
    await expect(page.getByText((3 + FILLER_COUNT) + ' assets', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add folder', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folderDirectory);
    await expect(dialog.getByRole('heading', { name: 'Review folder', exact: true })).toBeVisible({ timeout: 15000 });
    await expect(dialog.getByRole('row').filter({ hasText: 'models/crate/supply_crate.obj' })).toContainText('3 files');
    await expect(dialog.getByRole('row').filter({ hasText: 'models/rail/rail_crate.fbx' })).toContainText('3 files');
    const duplicateRow = dialog.getByRole('row', { name: /^Include images\/picture-copy\.png\b/ });
    await expect(duplicateRow).toContainText('In library: picture.png');
    await expect(dialog.getByLabel('Include images/picture-copy.png', { exact: true })).not.toBeChecked();
    await expect(dialog.getByRole('region', { name: 'Skipped files' })).toContainText('notes/readme.txt');
    await dialog.getByRole('button', { name: 'Confirm all suggested textures', exact: true }).click();
    await dialog.getByRole('button', { name: 'Upload 4 groups', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: /Added 4 · Failed 0/ })).toBeVisible({ timeout: 30000 });
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByText((7 + FILLER_COUNT) + ' assets', { exact: true })).toBeVisible();
    mark('bulkAdd');
    await annotateFillerAssets(service.origin, service.tokens.admin, generatedFiller.names);
    mark('annotateFillers');
    const expectedActiveCount = 3 + 4 + FILLER_COUNT - 1;
    expect(expectedActiveCount).toBe(206);
    const expected = await expectedCatalogDigests(service.root, fixture, generatedFiller);

    const results = page.getByRole('region', { name: 'Library results' });
    const search = page.getByLabel('Search assets', { exact: true });
    const selectionCount = page.getByTestId('bulk-selection-count');
    async function selectByName(name: string) {
      await search.fill(name);
      const checkbox = results.getByLabel('Select ' + name, { exact: true });
      await expect(checkbox).toBeVisible();
      await checkbox.check();
    }
    for (const name of ['supply_crate.obj', 'rail_crate.fbx', 'swatch.png', 'icon.png']) await selectByName(name);
    await expect(selectionCount).toContainText('4 selected');
    await search.fill('');
    await page.getByRole('button', { name: 'Add tags', exact: true }).click();
    const tagPanel = page.getByRole('region', { name: 'Bulk action panel' });
    await expect(tagPanel.getByRole('heading', { name: 'Bulk add tags', exact: true })).toBeVisible();
    await tagPanel.getByLabel('Tags to add', { exact: true }).fill(JOURNEY_TAGS.join(', '));
    await expect(tagPanel.getByTestId('bulk-preview')).toContainText('Add tags: journey, handover to 4 assets.');
    await tagPanel.getByRole('button', { name: 'Add tags to 4 assets', exact: true }).click();
    await expect(tagPanel.getByTestId('bulk-results-summary')).toContainText('Succeeded 4 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 20000 });
    await tagPanel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(selectionCount).toContainText('0 selected');
    mark('tagAssets');

    for (const name of ['supply_crate.obj', 'swatch.png', 'icon.png']) await selectByName(name);
    await expect(selectionCount).toContainText('3 selected');
    await search.fill('');
    await page.getByRole('button', { name: 'Capture assets', exact: true }).click();
    const capturePanel = page.getByRole('region', { name: 'Bulk action panel' });
    await expect(capturePanel.getByRole('heading', { name: 'Bulk capture', exact: true })).toBeVisible();
    await capturePanel.getByRole('button', { name: 'Capture 3 assets', exact: true }).click();
    await expect(capturePanel.getByTestId('bulk-results-summary')).toContainText('Succeeded 3 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 60000 });
    await capturePanel.getByRole('button', { name: 'Dismiss results', exact: true }).click();
    await page.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(selectionCount).toContainText('0 selected');
    await stopWorker();
    mark('captureAssets');

    await search.fill('swatch.png');
    await results.getByRole('button', { name: 'swatch.png', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'swatch.png', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Archive asset', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: /swatch\.png archived\./ })).toBeVisible();
    await search.fill('');
    await expect(page.getByText(expectedActiveCount + ' assets', { exact: true })).toBeVisible({ timeout: 20000 });
    mark('archiveAsset');

    const fillerNames = new Set(generatedFiller.names);
    async function catalogState(includeFillerSample: boolean) {
      const archivedResponse = await request.get(service.origin + '/api/v1/assets?pageSize=100&archived=only', {
        headers: { Authorization: 'Bearer ' + service.tokens.admin },
      });
      expect(archivedResponse.status()).toBe(200);
      const archived = await archivedResponse.json() as { items: Array<{ id: string; name: string }>; totalItems: number };
      expect(archived.totalItems).toBe(1);
      expect(archived.items.map(item => item.name)).toEqual([ARCHIVED_ASSET_NAME]);
      const activeResponse = await request.get(service.origin + '/api/v1/assets?pageSize=100&archived=exclude', {
        headers: { Authorization: 'Bearer ' + service.tokens.admin },
      });
      expect(activeResponse.status()).toBe(200);
      const active = await activeResponse.json() as { totalItems: number };
      expect(active.totalItems).toBe(expectedActiveCount);

      const catalog = await walkCatalog(service.origin);
      expect(catalog.pages.length).toBeGreaterThan(1);
      expect(catalog.pages[0].bytes).toBeGreaterThan(CATALOG_PAGE_TARGET - 30000);
      expect(catalog.pages[0].bytes).toBeLessThanOrEqual(CATALOG_PAGE_CAP);
      for (const catalogPage of catalog.pages) {
        expect(catalogPage.bytes).toBeLessThanOrEqual(CATALOG_PAGE_CAP);
      }
      const ids = catalog.assets.map(asset => asset.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBe(expectedActiveCount);
      expect(ids).toEqual([...ids].sort());
      expect(ids).not.toContain(archived.items[0].id);
      expect(catalog.assets.some(asset => asset.name === ARCHIVED_ASSET_NAME)).toBe(false);
      expect(catalog.assets.filter(asset => !expected.originals.has(asset.name))).toEqual([]);
      for (const name of ['supply_crate.obj', 'rail_crate.fbx', 'icon.png']) {
        const tagged = catalog.assets.find(asset => asset.name === name);
        expect(tagged, name).toBeDefined();
        expect(tagged!.tags).toEqual([...JOURNEY_TAGS]);
      }
      const realAssets = catalog.assets.filter(asset => !fillerNames.has(asset.name));
      expect(realAssets.length).toBe(6);
      const sample = includeFillerSample ? collectSpreadFillerSample(catalog, fillerNames, 100) : { assets: [], perPage: catalog.pages.map(() => 0) };
      if (includeFillerSample) {
        expect(sample.assets.length).toBe(100);
        expect(new Set(sample.assets.map(asset => asset.id)).size).toBe(sample.assets.length);
        expect(sample.perPage.reduce((sum, count) => sum + count, 0)).toBe(100);
        for (const count of sample.perPage) expect(count).toBeGreaterThan(0);
        for (let pageIndex = 0; pageIndex < catalog.pages.length; pageIndex++) {
          const pageFillers = catalog.pages[pageIndex].assets.filter(asset => fillerNames.has(asset.name));
          const sampledIds = new Set(sample.assets.map(asset => asset.id));
          expect(sampledIds.has(pageFillers[0].id)).toBe(true);
          expect(sampledIds.has(pageFillers[pageFillers.length - 1].id)).toBe(true);
        }
      }
      const downloads = await verifyCatalogDownloads(service.origin, [...realAssets, ...sample.assets], expected);
      const expectedOriginalCount = realAssets.length + sample.assets.length;
      expect(downloads).toMatchObject({ assetCount: expectedOriginalCount, originalCount: expectedOriginalCount, companionCount: 4 });
      return {
        pages: catalog.pages.map(catalogPage => ({ bytes: catalogPage.bytes, assetCount: catalogPage.assetCount })),
        assets: catalog.assets.length,
        realAssets: realAssets.length,
        fillerSample: sample.assets.length,
        samplePerPage: sample.perPage,
        downloads,
      };
    }

    const first = await catalogState(true);
    mark('catalogBefore');
    await service.restart();
    mark('restart');
    const second = await catalogState(false);
    mark('catalogAfter');
    expect(second.pages).toEqual(first.pages);
    expect(second.assets).toBe(first.assets);
    expect(second.realAssets).toBe(first.realAssets);
    expect(second.fillerSample).toBe(0);
    expect(second.downloads).toMatchObject({ assetCount: 6, originalCount: 6, companionCount: 4 });
    timings.total = Date.now() - testStartedAt;
    const summary = { expectedActiveCount, archived: ARCHIVED_ASSET_NAME, timings, first, second };
    const summaryPath = resolve('../TestResults/bulk-release/f1a');
    await mkdir(summaryPath, { recursive: true });
    await writeFile(join(summaryPath, 'journey-summary.json'), JSON.stringify(summary, null, 2) + '\n');
    await info.attach('f1-journey-summary', { body: JSON.stringify(summary, null, 2), contentType: 'application/json' });
    console.log('F1 journey timings ms:', JSON.stringify(timings));
  } finally {
    await stopWorker();
  }
});
