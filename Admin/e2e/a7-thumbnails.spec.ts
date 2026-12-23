import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { startService, type Service } from './fixture';
import { startWorker } from './agent-fixture';
import { RENDERER_VERSION } from '../src/viewer/rendererVersion';

let service: Service;
let worker: ChildProcess | undefined;

test.beforeAll(async () => {
  service = await startService();
  worker = await startWorker(service);
});
test.afterAll(async () => {
  if (worker?.exitCode === null) {
    await new Promise<void>(resolve => {
      worker!.once('exit', () => resolve());
      worker!.kill();
    });
  }
  await service?.stop();
});

type AssetItem = { id: string; name: string; revision: string; relativePath: string; thumbnailUrl: string | null };

function solidPng(r: number, g: number, b: number, size = 1024) {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

function plane(color: [number, number, number]) {
  const obj = 'mtllib color.mtl\no Plane\nv -0.5 -0.5 0\nv 0.5 -0.5 0\nv 0.5 0.5 0\nv -0.5 0.5 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl Mat\nf 1/1 2/2 3/3 4/4\n';
  const mtl = 'newmtl Mat\nKd ' + color.map(value => (value / 255).toFixed(6)).join(' ') + '\n';
  return { obj: Buffer.from(obj), mtl: Buffer.from(mtl) };
}

async function uploadPlane(name: string, color: [number, number, number]): Promise<AssetItem> {
  const fixture = plane(color);
  const form = new FormData();
  form.append('file', new Blob([fixture.obj]), name);
  form.append('companion', new Blob([fixture.mtl]), 'color.mtl');
  const response = await fetch(service.origin + '/api/v1/assets', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': randomUUID() },
    body: form,
  });
  const bodyText = await response.text();
  expect(response.status, bodyText).toBe(201);
  return JSON.parse(bodyText) as AssetItem;
}

async function listAssets(request: APIRequestContext): Promise<AssetItem[]> {
  const response = await request.get(service.origin + '/api/v1/assets?pageSize=100', { headers: { Authorization: 'Bearer ' + service.tokens.admin } });
  expect(response.status()).toBe(200);
  return (await response.json() as { items: AssetItem[] }).items;
}

async function addOldBeigeCapture(asset: AssetItem) {
  const bytes = solidPng(153, 144, 128);
  const id = randomUUID();
  const directory = join(service.state, 'captures', id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'isometric.png'), bytes);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(service.state, 'catalog.sqlite3'), { timeout: 5000 });
  const admin = db.prepare("SELECT id FROM tokens WHERE role = 'admin' LIMIT 1").get() as { id: string };
  const manifest = {
    assetId: asset.id,
    assetRevision: asset.revision,
    preset: 'model-v1',
    views: [],
    warnings: ['materialsIncomplete'],
    rendererVersion: 'three-187',
    browserVersion: 'old-fixture',
    capturedAt: '2026-01-01T00:00:00Z',
  };
  db.prepare("INSERT INTO captures(id,asset_id,revision,preset,requester,status,manifest,created_at) VALUES (?1,?2,?3,'model-v1',?4,'succeeded',?5,'2026-01-01T00:00:00Z')")
    .run(id, asset.id, asset.revision, admin.id, JSON.stringify(manifest));
  db.prepare("INSERT INTO artifacts(job_id,view,sha256,size_bytes) VALUES (?1,'isometric',?2,?3)")
    .run(id, createHash('sha256').update(bytes).digest('hex'), bytes.length);
  db.close();
  return { id, version: createHash('sha256').update(bytes).digest('hex').slice(0, 16) };
}

function saturatedPixels(png: PNG) {
  const colors: [number, number, number][] = [];
  for (let i = 0; i < png.data.length; i += 4) {
    const rgb: [number, number, number] = [png.data[i], png.data[i + 1], png.data[i + 2]];
    const max = Math.max(...rgb), min = Math.min(...rgb);
    if (max - min > 80) colors.push(rgb);
  }
  return colors;
}

async function connect(page: Page) {
  await page.goto(service.origin + '/admin/');
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

function requestPath(url: string) {
  const parsed = new URL(url, service.origin);
  return parsed.pathname + parsed.search;
}

test('thumbnail refetch without a new capture keeps the picture; a recapture reloads it exactly once', async ({ page, request }) => {
  const asset = await uploadPlane('single-refresh.obj', [255, 0, 0]);
  const old = await addOldBeigeCapture(asset);
  const basePreview = `/previews/${asset.id}/${asset.revision}.png`;
  const before = (await listAssets(request)).find(item => item.id === asset.id)!;
  expect(before.thumbnailUrl).toBe(`${basePreview}?capture=${old.id}`);
  const oldPreview = PNG.sync.read(await (await request.get(service.origin + before.thumbnailUrl!)).body());
  expect(saturatedPixels(oldPreview)).toHaveLength(0);

  const previewRequests: string[] = [];
  page.on('request', req => {
    const path = requestPath(req.url());
    if (path.startsWith('/previews/')) previewRequests.push(path);
  });
  await connect(page);
  await page.getByLabel('Search assets', { exact: true }).fill('single-refresh');
  const card = page.getByRole('button', { name: 'single-refresh.obj', exact: true });
  await expect(card).toBeVisible();
  const thumbnail = card.getByTestId('asset-thumbnail');
  await expect(thumbnail).toHaveAttribute('data-state', 'loaded');
  const initialRequests = previewRequests.filter(path => path.startsWith(`/previews/${asset.id}/`));
  expect(initialRequests.length).toBeGreaterThanOrEqual(1);
  // Ignore the initial page/search mount; count only reload attempts from here on.
  previewRequests.length = 0;

  await page.evaluate(() => {
    const element = document.querySelector('[data-testid="asset-thumbnail"]');
    const states: string[] = [element?.getAttribute('data-state') ?? ''];
    (window as unknown as { __thumbStates: string[] }).__thumbStates = states;
    new MutationObserver(() => states.push(element?.getAttribute('data-state') ?? '')).observe(element!, { attributes: true, attributeFilter: ['data-state'] });
  });

  const assetsRefetch = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.request().method() === 'GET' && url.pathname === '/api/v1/assets';
  });
  await page.getByRole('button', { name: 'Rescan folder', exact: true }).click();
  await expect(page.getByText(/Rescan succeeded/)).toBeVisible();
  await assetsRefetch;
  await page.waitForTimeout(200);
  // A list refetch with no new capture changed no thumbnail URL: no fetch and no placeholder.
  expect(previewRequests.filter(path => path.startsWith(`/previews/${asset.id}/`))).toEqual([]);
  await expect(thumbnail).toHaveAttribute('data-state', 'loaded');
  await expect(thumbnail.locator('img')).toBeVisible();

  await card.click();
  await expect(page.getByText(/Capture asset again to refresh the saved preview and library thumbnail for this revision/)).toBeVisible();
  const oldSrc = await thumbnail.locator('img').getAttribute('src');
  let releasePreview!: () => void;
  const previewGate = new Promise<void>(resolve => { releasePreview = resolve; });
  let heldNewPreview = false;
  await page.route('**/previews/**', async route => {
    const target = new URL(route.request().url());
    const capture = target.searchParams.get('capture');
    if (capture && capture !== old.id) {
      heldNewPreview = true;
      await previewGate;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Capture asset', exact: true }).click();
  await expect(page.getByText('Capture succeeded', { exact: true })).toBeVisible({ timeout: 45000 });
  await expect.poll(() => heldNewPreview, { timeout: 10000 }).toBe(true);
  // The old picture stays visible while the replacement preview request is still pending.
  await expect(thumbnail).toHaveAttribute('data-state', 'loaded');
  await expect(thumbnail.locator('img')).toBeVisible();
  expect(await thumbnail.locator('img').getAttribute('src')).toBe(oldSrc);
  releasePreview();

  let refreshed: AssetItem | undefined;
  await expect.poll(async () => {
    refreshed = (await listAssets(request)).find(item => item.id === asset.id);
    return refreshed?.thumbnailUrl ?? '';
  }, { timeout: 10000 }).not.toBe(before.thumbnailUrl);
  expect(refreshed!.thumbnailUrl).toBeTruthy();
  const refreshedUrl = refreshed!.thumbnailUrl!;
  expect(refreshedUrl.startsWith(basePreview + '?capture=')).toBe(true);
  const newCapture = new URL(refreshedUrl, service.origin).searchParams.get('capture');
  expect(newCapture).toBeTruthy();
  expect(newCapture).not.toBe(old.id);
  await expect.poll(() => previewRequests.filter(path => path === requestPath(refreshedUrl)).length, { timeout: 10000 }).toBe(1);
  await expect.poll(async () => await thumbnail.locator('img').getAttribute('src'), { timeout: 10000 }).not.toBe(oldSrc);
  await expect(thumbnail).toHaveAttribute('data-state', 'loaded');
  const states = await page.evaluate(() => (window as unknown as { __thumbStates: string[] }).__thumbStates);
  expect(states.every(state => state === 'loaded')).toBe(true);
  expect(previewRequests.filter(path => path.startsWith('/previews/') && path.includes(asset.id))).toHaveLength(1);
  const previewResponse = await request.get(service.origin + refreshedUrl);
  expect(previewResponse.headers()['cache-control']).toBe('no-store');
  const freshPreview = PNG.sync.read(await previewResponse.body());
  const redPixels = saturatedPixels(freshPreview).filter(([r, g, b]) => r > 100 && r > g * 1.5 && r > b * 1.5);
  expect(redPixels.length).toBeGreaterThan(100);
  const oldStillExists = await request.get(service.origin + '/api/v1/captures/' + old.id, { headers: { Authorization: 'Bearer ' + service.tokens.admin } });
  expect(oldStillExists.status()).toBe(200);
  expect((await oldStillExists.json() as { manifest: { rendererVersion: string } }).manifest.rendererVersion).toBe('three-187');
});

test('bulk capture refreshes several old model thumbnails and leaves their captures intact', async ({ page, request }) => {
  const green = await uploadPlane('bulk-refresh-green.obj', [0, 255, 0]);
  const blue = await uploadPlane('bulk-refresh-blue.obj', [0, 0, 255]);
  const oldGreen = await addOldBeigeCapture(green);
  const oldBlue = await addOldBeigeCapture(blue);
  const initial = await listAssets(request);
  const oldUrls = new Map<string, string>([
    [green.id, `/previews/${green.id}/${green.revision}.png?capture=${oldGreen.id}`],
    [blue.id, `/previews/${blue.id}/${blue.revision}.png?capture=${oldBlue.id}`],
  ]);
  for (const asset of [green, blue]) expect(initial.find(item => item.id === asset.id)?.thumbnailUrl).toBe(oldUrls.get(asset.id));

  const previewRequests: string[] = [];
  page.on('request', req => {
    const path = requestPath(req.url());
    if (path.startsWith('/previews/')) previewRequests.push(path);
  });
  await connect(page);
  await page.getByLabel('Search assets', { exact: true }).fill('bulk-refresh');
  await expect(page.getByText('2 assets', { exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-thumbnail')).toHaveCount(2);
  for (const thumb of await page.getByTestId('asset-thumbnail').all()) await expect(thumb).toHaveAttribute('data-state', 'loaded');
  for (const name of ['bulk-refresh-green.obj', 'bulk-refresh-blue.obj']) await page.getByLabel('Select ' + name, { exact: true }).check();
  await page.getByRole('button', { name: 'Capture assets', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Bulk action panel' });
  await expect(panel).toContainText("Successful model captures refresh each model's library thumbnail for this revision.");
  await panel.getByRole('button', { name: 'Capture 2 assets', exact: true }).click();
  await expect(panel.getByTestId('bulk-results-summary')).toContainText('Succeeded 2 · Skipped 0 · Failed 0 · Cancelled 0', { timeout: 45000 });

  const expectedHues = new Map<string, number>([[green.id, 120], [blue.id, 240]]);
  for (const asset of [green, blue]) {
    let refreshed: AssetItem | undefined;
    await expect.poll(async () => {
      refreshed = (await listAssets(request)).find(item => item.id === asset.id);
      return refreshed?.thumbnailUrl ?? '';
    }, { timeout: 10000 }).not.toBe(oldUrls.get(asset.id));
    const previewUrl = refreshed!.thumbnailUrl!;
    expect(previewUrl.startsWith(`/previews/${asset.id}/${asset.revision}.png?capture=`)).toBe(true);
    await expect.poll(() => previewRequests.filter(path => path === requestPath(previewUrl)).length, { timeout: 10000 }).toBe(1);
    const png = PNG.sync.read(await (await request.get(service.origin + previewUrl)).body());
    const pixels = saturatedPixels(png);
    const targetHue = expectedHues.get(asset.id)!;
    const matching = pixels.filter(([r, g, b]) => {
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      if (d === 0) return false;
      const rr = r / 255, gg = g / 255, bb = b / 255;
      const l = (max + min) / 510;
      const s = d / 255 / (1 - Math.abs(2 * l - 1));
      if (s < 0.3) return false;
      let h = max === r ? ((gg - bb) / (d / 255)) % 6 : max === g ? (bb - rr) / (d / 255) + 2 : (rr - gg) / (d / 255) + 4;
      h *= 60; if (h < 0) h += 360;
      const diff = Math.abs(h - targetHue) % 360;
      return (diff > 180 ? 360 - diff : diff) < 15;
    });
    expect(matching.length).toBeGreaterThan(100);
  }
  for (const oldId of [oldGreen.id, oldBlue.id]) {
    const response = await request.get(service.origin + '/api/v1/captures/' + oldId, { headers: { Authorization: 'Bearer ' + service.tokens.admin } });
    expect(response.status()).toBe(200);
    expect((await response.json() as { manifest: { rendererVersion: string } }).manifest.rendererVersion).toBe('three-187');
  }
  expect(RENDERER_VERSION).toBe('three-187-materials-v1');
});
