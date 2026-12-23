import { test, expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { PNG } from 'pngjs';
import { copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { startService, type Service } from './fixture';
let service: Service;
test.beforeAll(async () => { service = await startService(); });
test.afterAll(async () => { await service?.stop(); });
type AssetItem = { id: string; name: string; extension: string; revision: string };
async function assetItems(request: APIRequestContext) {
  const response = await request.get(service.origin + '/api/v1/assets', { headers: { Authorization: 'Bearer ' + service.tokens.admin } });
  expect(response.status()).toBe(200);
  return (await response.json() as { items: AssetItem[] }).items;
}
async function openAsset(page: Page, assetId: string, expected: 'ready' | 'error' | 'placeholder') {
  await page.goto(service.origin + '/admin/?asset=' + assetId);
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state', expected);
  return page.getByTestId('asset-viewer');
}
async function viewerScreenshot(page: Page, viewer: Locator, path?: string) {
  const box = await viewer.boundingBox();
  if (!box) throw new Error('Viewer is not visible.');
  const x = Math.ceil(box.x);
  const y = Math.ceil(box.y);
  return page.screenshot({ clip: { x, y, width: Math.floor(box.x + box.width) - x, height: Math.floor(box.y + box.height) - y }, path });
}
test('OBJ is visibly rendered by the shared scene with fixed camera', async ({ page, request, browser }, info) => {
  const asset = (await assetItems(request)).find(a => a.extension === 'obj');
  expect(asset).toBeDefined();
  const errors: string[] = [];
  const requested: string[] = [];
  const methods: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if (request.headers()['x-asset-nexus-thumbnail'] === '1' || request.url().startsWith('blob:')) return;
    requested.push(request.url());
    methods.push(request.method());
  });
  const viewer = await openAsset(page, asset!.id, 'ready');
  await expect(viewer).toHaveAttribute('data-preset', 'model-v1');
  await expect(viewer).toHaveAttribute('data-viewport', JSON.stringify({ width: 1024, height: 1024, dpr: 1 }));
  await expect(viewer).toHaveAttribute('data-renderer', 'three-187-materials-v1');
  await expect(viewer).toHaveAttribute('data-warnings', JSON.stringify(['materialsIncomplete']));
  const capability = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_debug_renderer_info');
    return {
      userAgent: navigator.userAgent,
      threeRenderer: document.querySelector('[data-testid="asset-viewer"]')?.getAttribute('data-renderer') ?? null,
      presetViewport: JSON.parse(document.querySelector('[data-testid="asset-viewer"]')?.getAttribute('data-viewport') ?? 'null') as unknown,
      webglVersion: gl?.getParameter(gl.VERSION) ?? null,
      glVendor: extension && gl ? String(gl.getParameter(extension.UNMASKED_VENDOR_WEBGL)) : null,
      glRenderer: extension && gl ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : null,
    };
  });
  await writeFile(info.outputPath('capability.json'), JSON.stringify({ ...capability, browserVersion: browser.version() }, null, 2));
  const png = await viewerScreenshot(page, viewer, info.outputPath('obj-isometric.png'));
  const pixels = PNG.sync.read(png);
  const colors = new Set<string>();
  for (let i = 0; i < pixels.data.length; i += 4) colors.add(pixels.data.subarray(i, i + 3).toString('hex'));
  expect(colors.size).toBeGreaterThan(20);
  await page.getByRole('button', { name: 'Front', exact: true }).click();
  await expect(viewer).toHaveAttribute('data-view', 'front');
  await expect(viewer).toHaveAttribute('data-state', 'ready');
  await expect(viewer).toHaveAttribute('data-camera', JSON.stringify([0, 0, 4]));
  const beforeOrbit = await viewerScreenshot(page, viewer);
  const box = await viewer.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 80, box!.y + box!.height / 2 + 30, { steps: 5 });
  await page.mouse.up();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const afterOrbit = await viewerScreenshot(page, viewer, info.outputPath('obj-front-orbited.png'));
  expect(Buffer.compare(beforeOrbit, afterOrbit)).not.toBe(0);
  await expect(viewer).toHaveAttribute('data-camera', JSON.stringify([0, 0, 4]));
  const fileRequests = requested.filter(url => new URL(url).pathname.startsWith('/files/'));
  expect(fileRequests).toEqual([service.origin + '/files/' + asset!.id + '.obj']);
  expect(methods.every(method => method === 'GET')).toBe(true);
  for (const url of requested) {
    const parsed = new URL(url);
    expect(parsed.origin).toBe(service.origin);
    expect(parsed.pathname).toMatch(/^\/(?:admin\/?|assets\/[A-Za-z0-9._-]+|api\/v1\/.*|files\/[0-9a-f-]{36}\.(?:obj|fbx|png|jpg|jpeg)|favicon\.ico)$/);
  }
  expect(errors).toEqual([]);
});

test('fixed views fit all geometry inside the viewport', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 1280 });
  const asset = (await assetItems(request)).find(a => a.extension === 'obj')!;
  const viewer = await openAsset(page, asset.id, 'ready');
  const expectedCameras: Record<string, number[]> = { Front: [0, 0, 4], Right: [4, 0, 0], Back: [0, 0, -4], Isometric: [3, 2, 3] };
  for (const view of ['Front', 'Right', 'Back', 'Isometric']) {
    await page.getByRole('button', { name: view, exact: true }).click();
    await expect(viewer).toHaveAttribute('data-view', view.toLowerCase());
    await expect(viewer).toHaveAttribute('data-state', 'ready');
    await expect(viewer).toHaveAttribute('data-camera', JSON.stringify(expectedCameras[view]));
    const image = PNG.sync.read(await viewerScreenshot(page, viewer, info.outputPath(view + '.png')));
    const background = image.data.subarray(0, 3).toString('hex');
    for (let i = 0; i < image.width; i++) {
      for (const p of [i, (image.height - 1) * image.width + i, i * image.width, i * image.width + image.width - 1]) {
        expect(image.data.subarray(p * 4, p * 4 + 3).toString('hex')).toBe(background);
      }
    }
  }
});

test('bounded image preview and FBX neutral fallback are honest', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 1280 });
  const items = await assetItems(request);
  const pngAsset = items.find(a => a.extension === 'png')!;
  const pngViewer = await openAsset(page, pngAsset.id, 'ready');
  await expect(pngViewer).toHaveAttribute('data-preset', 'image-v1');
  await expect(pngViewer).toHaveAttribute('data-warnings', JSON.stringify([]));
  await page.screenshot({ path: info.outputPath('png-preview.png'), fullPage: true });
  const requested: string[] = [];
  page.on('request', request => { if (request.headers()['x-asset-nexus-thumbnail'] !== '1' && !request.url().startsWith('blob:')) requested.push(request.url()); });
  const fbxAsset = items.find(a => a.extension === 'fbx')!;
  const fbxViewer = await openAsset(page, fbxAsset.id, 'ready');
  await expect(fbxViewer).toHaveAttribute('data-preset', 'model-v1');
  await expect(fbxViewer).toHaveAttribute('data-warnings', JSON.stringify(['materialsIncomplete']));
  const fbxPng = await viewerScreenshot(page, fbxViewer, info.outputPath('fbx-neutral-preview.png'));
  const fbxPixels = PNG.sync.read(fbxPng);
  const background = fbxPixels.data.subarray(0, 3).toString('hex');
  let visiblePixels = 0;
  for (let i = 0; i < fbxPixels.data.length; i += 4)
    if (fbxPixels.data.subarray(i, i + 3).toString('hex') !== background) visiblePixels++;
  expect(visiblePixels).toBeGreaterThan(1000);
  expect(requested.filter(url => new URL(url).pathname.startsWith('/files/'))).toEqual([service.origin + '/files/' + fbxAsset.id + '.fbx', service.origin + '/files/' + fbxAsset.id + '/companions']);
  expect(requested.some(url => /diffuse\.png|evil\.example/i.test(url))).toBe(false);
  await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
});

test('uploaded FBX bundle renders declared companion texture with safe role fallback', async ({ page, request }, info) => {
  await page.setViewportSize({ width: 1280, height: 1280 });
  const redImage = new PNG({ width: 8, height: 8 });
  for (let i = 0; i < redImage.data.length; i += 4) {
    redImage.data[i] = 255;
    redImage.data[i + 1] = 0;
    redImage.data[i + 2] = 0;
    redImage.data[i + 3] = 255;
  }
  const redPng = PNG.sync.write(redImage);
  const upload = await request.post(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': crypto.randomUUID() },
    multipart: {
      file: { name: 'bundle.fbx', mimeType: 'application/octet-stream', buffer: await readFile(resolve('../Package/Tests/Editor/Fixtures/basic-textured.fbx')) },
      companion: { name: 'diffuse.png', mimeType: 'image/png', buffer: redPng },
    },
  });
  expect(upload.status()).toBe(201);
  const uploaded = await upload.json() as { id: string };
  const errors: string[] = [];
  const requested: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.headers()['x-asset-nexus-thumbnail'] !== '1' && !request.url().startsWith('blob:')) requested.push(request.url()); });
  const viewer = await openAsset(page, uploaded.id, 'ready');
  await expect(viewer).toHaveAttribute('data-preset', 'model-v1');
  await expect(viewer).toHaveAttribute('data-warnings', JSON.stringify([]));
  const png = PNG.sync.read(await viewerScreenshot(page, viewer, info.outputPath('fbx-companion-preview.png')));
  const background = png.data.subarray(0, 3).toString('hex');
  let nonBackground = 0;
  let redPixels = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const r = png.data[i];
    const g = png.data[i + 1];
    const b = png.data[i + 2];
    if (png.data.subarray(i, i + 3).toString('hex') !== background) nonBackground++;
    if (r > 80 && r > g * 1.4 && r > b * 1.4) redPixels++;
  }
  expect(nonBackground).toBeGreaterThan(1000);
  expect(redPixels).toBeGreaterThan(100);
  const fileRequests = requested.filter(url => new URL(url).pathname.startsWith('/files/'));
  expect(fileRequests.slice().sort()).toEqual([
    service.origin + '/files/' + uploaded.id + '.fbx',
    service.origin + '/files/' + uploaded.id + '/companions',
    service.origin + '/files/' + uploaded.id + '/companions/diffuse.png',
  ].sort());
  expect(requested.some(url => /evil\.example/i.test(url))).toBe(false);
  for (const url of requested) expect(new URL(url).origin).toBe(service.origin);
  expect(errors).toEqual([]);
});

test('blend assets show a neutral placeholder, download the original and disable capture', async ({ page, request }, info) => {
  const blendBytes = await readFile(resolve('e2e/fixtures/minimal.blend'));
  const pngBytes = await readFile(join(service.root, 'picture.png'));
  const upload = await request.post(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': crypto.randomUUID() },
    multipart: {
      file: { name: 'scene.blend', mimeType: 'application/octet-stream', buffer: blendBytes },
      companion: { name: 'diffuse.png', mimeType: 'image/png', buffer: pngBytes },
    },
  });
  expect(upload.status()).toBe(201);
  const uploaded = await upload.json() as { id: string; revision: string };
  const errors: string[] = [];
  const requested: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.headers()['x-asset-nexus-thumbnail'] !== '1' && !request.url().startsWith('blob:')) requested.push(request.url()); });
  const viewer = await openAsset(page, uploaded.id, 'placeholder');
  await expect(viewer).toHaveAttribute('data-state', 'placeholder');
  await expect(viewer).toHaveAttribute('data-preset', 'model-v1');
  const placeholder = viewer.getByRole('status');
  await expect(placeholder).toContainText('Browser 3D preview is unavailable for .blend files.');
  await expect(placeholder).toContainText('Unity import converts the original .blend model to FBX and extracts its textures.');
  const downloadLink = viewer.getByRole('link', { name: 'Download original .blend file', exact: true });
  await expect(downloadLink).toBeVisible();
  await expect(downloadLink).toHaveAttribute('href', '/files/' + uploaded.id + '.blend');
  expect(requested.filter(url => new URL(url).pathname.startsWith('/files/'))).toEqual([]);
  await viewerScreenshot(page, viewer, info.outputPath('blend-placeholder.png'));
  const [download] = await Promise.all([page.waitForEvent('download'), downloadLink.click()]);
  expect(download.suggestedFilename()).toBe(uploaded.id + '.blend');
  const downloaded = await readFile(await download.path());
  expect(downloaded.equals(blendBytes)).toBe(true);
  const fileRequests = requested.filter(url => new URL(url).pathname.startsWith('/files/'));
  expect(fileRequests.every(url => url === service.origin + '/files/' + uploaded.id + '.blend')).toBe(true);
  for (const url of requested) {
    const parsed = new URL(url);
    expect(parsed.origin).toBe(service.origin);
    expect(parsed.pathname).toMatch(/^\/(?:admin\/?|assets\/[A-Za-z0-9._-]+|api\/v1\/.*|files\/[0-9a-f-]{36}\.blend|favicon\.ico)$/);
  }
  await expect(page.getByRole('button', { name: 'Capture asset', exact: true })).toBeDisabled();
  await expect(page.getByText('Browser capture is unavailable for .blend assets; Unity import converts them. Manual annotations remain available.', { exact: true })).toBeVisible();
  const capture = await request.post(service.origin + '/api/v1/assets/' + uploaded.id + '/captures', {
    headers: { Authorization: 'Bearer ' + service.tokens.agent, 'Idempotency-Key': crypto.randomUUID() },
    data: { assetRevision: uploaded.revision, preset: 'model-v1' },
  });
  expect(capture.status()).toBe(422);
  expect((await capture.json() as { error: { code: string } }).error.code).toBe('UNSUPPORTED_CAPTURE');
  expect(errors).toEqual([]);
});

test('unsupported audio/TGA and missing or invalid resources show explicit error states', async ({ page, request }, info) => {
  const root = service.root;
  await writeFile(join(root, 'unsupported.tga'), 'not a tga image');
  await writeFile(join(root, 'sound.mp3'), 'not an audio asset');
  await writeFile(join(root, 'invalid.png'), 'not a png image');
  await copyFile(resolve('../Package/Samples~/HostedCatalog/previews/demo_crate.png'), join(root, 'vanishing.png'));
  const admin = { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': crypto.randomUUID() };
  const scan = await (await request.post(service.origin + '/api/v1/rescans', { headers: admin, data: {} })).json() as { id: string; statusUrl: string };
  await expect.poll(async () => {
    const status = await (await request.get(service.origin + scan.statusUrl, { headers: { Authorization: 'Bearer ' + service.tokens.admin } })).json() as { status: string };
    return status.status;
  }).toBe('succeeded');
  await rm(join(root, 'vanishing.png'));
  const items = await assetItems(request);
  const cases: { name: string; message: string | RegExp }[] = [
    { name: 'unsupported.tga', message: 'Unsupported visual capture format.' },
    { name: 'sound.mp3', message: 'Unsupported visual capture format.' },
    { name: 'invalid.png', message: 'Invalid image header.' },
    { name: 'vanishing.png', message: 'Asset bytes unavailable or revision changed.' },
  ];
  for (const entry of cases) {
    const asset = items.find(item => item.name === entry.name);
    expect(asset, entry.name).toBeDefined();
    const viewer = await openAsset(page, asset!.id, 'error');
    await expect(viewer.getByRole('status')).toContainText(entry.message);
    if (entry.name === 'unsupported.tga') await page.screenshot({ path: info.outputPath('unsupported-tga-error.png'), fullPage: true });
  }
});

test('idle viewer stops drawing until a view change, resize or orbit', async ({ page, request }) => {
  await page.addInitScript(() => {
    const state = { draws: 0 };
    (window as unknown as { __idleDraws: typeof state }).__idleDraws = state;
    for (const name of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
      const proto = (window as unknown as Record<string, { prototype: Record<string, unknown> } | undefined>)[name]?.prototype;
      if (!proto) continue;
      for (const method of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
        const original = proto[method];
        if (typeof original !== 'function') continue;
        proto[method] = function (...args: unknown[]) {
          state.draws++;
          return (original as (...a: unknown[]) => unknown).apply(this, args);
        };
      }
    }
  });
  const asset = (await assetItems(request)).find(a => a.extension === 'obj')!;
  const viewer = await openAsset(page, asset.id, 'ready');
  const draws = () => page.evaluate(() => (window as unknown as { __idleDraws: { draws: number } }).__idleDraws.draws);
  await page.waitForTimeout(300);
  const idle = await draws();
  expect(idle).toBeGreaterThan(0);
  await page.waitForTimeout(1500);
  expect(await draws()).toBe(idle);
  await page.getByRole('button', { name: 'Front', exact: true }).click();
  await expect(viewer).toHaveAttribute('data-view', 'front');
  await expect(viewer).toHaveAttribute('data-state', 'ready');
  await page.waitForTimeout(250);
  const afterView = await draws();
  expect(afterView).toBeGreaterThan(idle);
  await page.waitForTimeout(1000);
  expect(await draws()).toBe(afterView);
  const box = await viewer.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.down();
  await page.mouse.move(box!.x + box!.width / 2 + 60, box!.y + box!.height / 2 + 20, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(350);
  const afterOrbit = await draws();
  expect(afterOrbit).toBeGreaterThan(afterView);
  await page.waitForTimeout(1000);
  expect(await draws()).toBe(afterOrbit);
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForTimeout(350);
  const afterResize = await draws();
  expect(afterResize).toBeGreaterThan(afterOrbit);
  await page.waitForTimeout(1000);
  expect(await draws()).toBe(afterResize);
});
