import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PNG } from 'pngjs';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeAll(async () => { service = await startService(); });
test.afterAll(async () => { await service?.stop(); });

type Uploaded = { id: string; revision: string };
type CompanionField = { path: string; bytes: Buffer | Uint8Array; mimeType?: string };

function solidPng(r: number, g: number, b: number, width = 8, height = 8) {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function upload(primaryName: string, primary: Buffer | Uint8Array, companions: CompanionField[] = []): Promise<Uploaded> {
  const form = new FormData();
  form.append('file', new Blob([primary instanceof Uint8Array ? primary.slice() : new Uint8Array(primary)]), primaryName);
  for (const companion of companions) {
    form.append('companion', new Blob([companion.bytes instanceof Uint8Array ? companion.bytes.slice() : new Uint8Array(companion.bytes)], { type: companion.mimeType ?? 'application/octet-stream' }), companion.path);
  }
  const response = await fetch(service.origin + '/api/v1/assets', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + service.tokens.admin, 'Idempotency-Key': crypto.randomUUID() },
    body: form,
  });
  const bodyText = await response.text();
  expect(response.status, bodyText).toBe(201);
  return JSON.parse(bodyText) as Uploaded;
}

async function openViewer(page: Page, assetId: string) {
  await page.goto(service.origin + '/admin/?asset=' + assetId);
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  const viewer = page.getByTestId('asset-viewer');
  await expect(viewer).toHaveAttribute('data-state', 'ready');
  return viewer;
}

function rgbToHsl([r, g, b]: [number, number, number]) {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, l };
}

function hueDistance(a: number, b: number) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

function circularMeanHue(pixels: [number, number, number][]) {
  let x = 0, y = 0;
  for (const pixel of pixels) {
    const hue = rgbToHsl(pixel).h;
    x += Math.cos((hue * Math.PI) / 180);
    y += Math.sin((hue * Math.PI) / 180);
  }
  let hue = (Math.atan2(y, x) * 180) / Math.PI;
  if (hue < 0) hue += 360;
  return hue;
}

function saturatedPixels(png: PNG, minSaturation = 0.35) {
  const pixels: [number, number, number][] = [];
  for (let i = 0; i < png.data.length; i += 4) {
    const rgb: [number, number, number] = [png.data[i], png.data[i + 1], png.data[i + 2]];
    if (rgbToHsl(rgb).s >= minSaturation) pixels.push(rgb);
  }
  return pixels;
}

function foregroundPixels(png: PNG) {
  const counts = new Map<string, number>();
  for (let i = 0; i < png.data.length; i += 4) {
    const key = [png.data[i], png.data[i + 1], png.data[i + 2]].join(',');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const background = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0].split(',').map(Number) as [number, number, number];
  const pixels: [number, number, number][] = [];
  for (let i = 0; i < png.data.length; i += 4) {
    const rgb: [number, number, number] = [png.data[i], png.data[i + 1], png.data[i + 2]];
    if (Math.abs(rgb[0] - background[0]) + Math.abs(rgb[1] - background[1]) + Math.abs(rgb[2] - background[2]) > 35) pixels.push(rgb);
  }
  pixels.sort((a, b) => (a[0] + a[1] + a[2]) - (b[0] + b[1] + b[2]));
  return pixels;
}

function centerPixel(png: PNG): [number, number, number] {
  const x = Math.floor(png.width / 2), y = Math.floor(png.height / 2), i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
}

function plane(color: [number, number, number]) {
  const obj = 'mtllib color.mtl\no Plane\nv -0.5 -0.5 0\nv 0.5 -0.5 0\nv 0.5 0.5 0\nv -0.5 0.5 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl Mat\nf 1/1 2/2 3/3 4/4\n';
  const mtl = 'newmtl Mat\nKd ' + color.map(value => (value / 255).toFixed(6)).join(' ') + '\n';
  return { obj: Buffer.from(obj), mtl: Buffer.from(mtl) };
}

function twoMaterialFixture() {
  const obj = Buffer.from(`mtllib two.mtl
o TwoMaterials
v -1 0 -0.5
v 0 0 -0.5
v 0 0 0.5
v -1 0 0.5
v -1 1 -0.5
v 0 1 -0.5
v 0 1 0.5
v -1 1 0.5
v 0 0 -0.5
v 1 0 -0.5
v 1 0 0.5
v 0 0 0.5
v 0 1 -0.5
v 1 1 -0.5
v 1 1 0.5
v 0 1 0.5
vt 0 0
vt 1 0
vt 1 1
vt 0 1
usemtl Red
f 1/1 2/2 3/3 4/4
f 5/1 8/2 7/3 6/4
f 1/1 5/2 6/3 2/4
f 2/1 6/2 7/3 3/4
f 3/1 7/2 8/3 4/4
f 4/1 8/2 5/3 1/4
usemtl Blue
f 9/1 10/2 11/3 12/4
f 13/1 16/2 15/3 14/4
f 9/1 13/2 14/3 10/4
f 10/1 14/2 15/3 11/4
f 11/1 15/2 16/3 12/4
f 12/1 16/2 13/3 9/4
`);
  const mtl = Buffer.from('newmtl Red\nKd 1 0 0\nnewmtl Blue\nKd 0 0 1\n');
  return { obj, mtl };
}

test('textured crate OBJ renders orange, loads only declared companion paths and names no warnings', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const dependencyRoot = resolve('../Package/Samples~/HostedCatalog/Dependencies');
  const crate = await upload(
    'crate.obj',
    await readFile(resolve(dependencyRoot, 'crate.obj')),
    [
      { path: 'materials/crate.mtl', bytes: await readFile(resolve(dependencyRoot, 'materials/crate.mtl')) },
      { path: 'textures/base_color.png', bytes: await readFile(resolve(dependencyRoot, 'textures/base_color.png')), mimeType: 'image/png' },
    ],
  );
  const errors: string[] = [];
  const filesRequests: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/files/') && request.headers()['x-asset-nexus-thumbnail'] !== '1') filesRequests.push(url.pathname);
  });
  const viewer = await openViewer(page, crate.id);
  await expect(viewer).toHaveAttribute('data-warnings', '[]');
  await expect(viewer).toHaveAttribute('data-material-warnings', '[]');
  await expect(viewer).toHaveAttribute('data-renderer', 'three-187-materials-v1');
  await expect(page.getByRole('region', { name: 'Asset preview' })).toContainText('Materials loaded without warnings.');
  const png = PNG.sync.read(await viewer.screenshot({ path: info.outputPath('textured-crate.png') }));
  const pixels = saturatedPixels(png);
  expect(pixels.length).toBeGreaterThan(1000);
  const hue = circularMeanHue(pixels);
  expect(hueDistance(hue, 28)).toBeLessThan(15);
  const allowed = new RegExp('^/files/' + crate.id + '(\\.obj|/companions(/[^/]+)*)?$');
  expect(filesRequests.length).toBeGreaterThanOrEqual(3);
  expect(filesRequests.every(path => allowed.test(path))).toBe(true);
  expect(filesRequests).toContain('/files/' + crate.id + '/companions/materials/crate.mtl');
  expect(filesRequests).toContain('/files/' + crate.id + '/companions/textures/base_color.png');
  expect(errors).toEqual([]);
});

test('Kd only renders its colour with no warning and two materials render on one mesh', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const red = plane([255, 0, 0]);
  const redAsset = await upload('red-plane.obj', red.obj, [{ path: 'color.mtl', bytes: red.mtl }]);
  const redPng = PNG.sync.read(await openViewer(page, redAsset.id).then(viewer => viewer.screenshot()));
  await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-warnings', '[]');
  const center = centerPixel(redPng);
  expect(rgbToHsl(center).s).toBeGreaterThan(0.5);
  expect(hueDistance(rgbToHsl(center).h, 0)).toBeLessThan(8);

  const two = twoMaterialFixture();
  const twoAsset = await upload('two-material.obj', two.obj, [{ path: 'two.mtl', bytes: two.mtl }]);
  const viewer = await openViewer(page, twoAsset.id);
  await expect(viewer).toHaveAttribute('data-warnings', '[]');
  await expect(viewer).toHaveAttribute('data-material-warnings', '[]');
  const png = PNG.sync.read(await viewer.screenshot({ path: info.outputPath('two-material.png') }));
  const pixels = saturatedPixels(png);
  const redPixels = pixels.filter(pixel => hueDistance(rgbToHsl(pixel).h, 0) < 15);
  const bluePixels = pixels.filter(pixel => hueDistance(rgbToHsl(pixel).h, 240) < 20);
  expect(redPixels.length).toBeGreaterThan(800);
  expect(bluePixels.length).toBeGreaterThan(800);
  const redHue = circularMeanHue(redPixels);
  const blueHue = circularMeanHue(bluePixels);
  expect(hueDistance(redHue, 0)).toBeLessThan(8);
  expect(hueDistance(blueHue, 240)).toBeLessThan(10);
});

test('missing texture keeps Kd fallback, marks materials incomplete and names what is missing', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const obj = Buffer.from('mtllib mat.mtl\no Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl Mat\nf 1/1 2/2 3/3\n');
  const mtl = Buffer.from('newmtl Mat\nKd 0.2 0.4 0.6\nmap_Kd textures/missing.png\nmap_Ka ignored-optional.png\n');
  const asset = await upload('missing-texture.obj', obj, [{ path: 'mat.mtl', bytes: mtl }]);
  const filesRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/files/') && request.headers()['x-asset-nexus-thumbnail'] !== '1') filesRequests.push(url.pathname);
  });
  const viewer = await openViewer(page, asset.id);
  await expect(viewer).toHaveAttribute('data-warnings', JSON.stringify(['materialsIncomplete']));
  await expect(page.getByRole('region', { name: 'Asset preview' })).toContainText('Material warnings:');
  await expect(page.getByRole('region', { name: 'Asset preview' })).toContainText('missing.png');
  await expect(page.getByRole('region', { name: 'Asset preview' })).toContainText('Unsupported MTL texture directive "map_Ka"');
  const png = PNG.sync.read(await viewer.screenshot({ path: info.outputPath('missing-texture.png') }));
  const center = centerPixel(png);
  expect(center[2]).toBeGreaterThan(center[0]);
  expect(center[2]).toBeGreaterThan(center[1]);
  expect(filesRequests.every(path => path === '/files/' + asset.id + '.obj' || path.startsWith('/files/' + asset.id + '/companions'))).toBe(true);
  expect(filesRequests.some(path => /missing\.png|ignored-optional\.png/.test(path))).toBe(false);
});

test('OBJ without MTL renders neutral beige, warns, and fetches no companion manifest', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const obj = Buffer.from('o Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');
  const asset = await upload('no-mtl.obj', obj);
  const filesRequests: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/files/') && request.headers()['x-asset-nexus-thumbnail'] !== '1') filesRequests.push(url.pathname);
  });
  const viewer = await openViewer(page, asset.id);
  await expect(viewer).toHaveAttribute('data-warnings', JSON.stringify(['materialsIncomplete']));
  await expect(page.getByRole('region', { name: 'Asset preview' })).toContainText('OBJ does not reference an MTL material library.');
  const png = PNG.sync.read(await viewer.screenshot());
  const pixels = foregroundPixels(png);
  expect(pixels.length).toBeGreaterThan(500);
  const median = pixels[Math.floor(pixels.length / 2)]!;
  expect(rgbToHsl(median).s).toBeLessThan(0.35);
  expect(median[0]).toBeGreaterThan(90);
  expect(filesRequests).toEqual(['/files/' + asset.id + '.obj']);
});

function quadrantPng() {
  const image = new PNG({ width: 64, height: 64 });
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const i = (y * 64 + x) * 4;
      const color = y < 32 ? (x < 32 ? [255, 0, 0] : [0, 255, 0]) : (x < 32 ? [0, 0, 255] : [255, 255, 0]);
      image.data[i] = color[0];
      image.data[i + 1] = color[1];
      image.data[i + 2] = color[2];
      image.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(image);
}

function classifyQuarter([r, g, b]: [number, number, number]) {
  if (r > 120 && r > g * 1.6 && r > b * 1.6) return 'red';
  if (g > 120 && g > r * 1.6 && g > b * 1.6) return 'green';
  if (b > 120 && b > r * 1.6 && b > g * 1.6) return 'blue';
  if (r > 120 && g > 120 && b < 100 && Math.abs(r - g) < 60) return 'yellow';
  return 'other';
}

function sampleAt(png: PNG, fraction: number, fractionY: number): [number, number, number] {
  const x = Math.floor(png.width * fraction);
  const y = Math.floor(png.height * fractionY);
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
}

function colorCentroid(png: PNG, target: string) {
  let count = 0, sx = 0, sy = 0;
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const i = (y * png.width + x) * 4;
      if (classifyQuarter([png.data[i], png.data[i + 1], png.data[i + 2]]) !== target) continue;
      count++;
      sx += x;
      sy += y;
    }
  }
  return count > 0 ? { count, x: sx / count, y: sy / count } : { count: 0, x: 0, y: 0 };
}

test('texture orientation matches image corners for OBJ (plain, -s, -o) and FBX', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const texture = quadrantPng();
  const obj = 'mtllib color.mtl\no Plane\nv -0.5 -0.5 0\nv 0.5 -0.5 0\nv 0.5 0.5 0\nv -0.5 0.5 0\nvt 0 0\nvt 1 0\nvt 1 1\nvt 0 1\nusemtl Mat\nf 1/1 2/2 3/3 4/4\n';
  async function probePlane(name: string, option: string) {
    const mtl = 'newmtl Mat\nKd 1 1 1\nmap_Kd ' + (option ? option + ' ' : '') + 'quad.png\n';
    const asset = await upload(name, Buffer.from(obj), [
      { path: 'color.mtl', bytes: Buffer.from(mtl) },
      { path: 'quad.png', bytes: texture, mimeType: 'image/png' },
    ]);
    const viewer = await openViewer(page, asset.id);
    await page.getByRole('button', { name: 'Front', exact: true }).click();
    await expect(viewer).toHaveAttribute('data-state', 'ready');
    const png = PNG.sync.read(await viewer.screenshot());
    return {
      topLeft: classifyQuarter(sampleAt(png, 0.3, 0.3)),
      topRight: classifyQuarter(sampleAt(png, 0.7, 0.3)),
      bottomLeft: classifyQuarter(sampleAt(png, 0.3, 0.7)),
      bottomRight: classifyQuarter(sampleAt(png, 0.7, 0.7)),
    };
  }
  expect(await probePlane('orientation-plain.obj', '')).toEqual({ topLeft: 'red', topRight: 'green', bottomLeft: 'blue', bottomRight: 'yellow' });
  expect(await probePlane('orientation-scale.obj', '-s 2 2')).toEqual({ topLeft: 'red', topRight: 'green', bottomLeft: 'blue', bottomRight: 'yellow' });
  expect(await probePlane('orientation-offset.obj', '-o 0.5 0.5')).toEqual({ topLeft: 'yellow', topRight: 'blue', bottomLeft: 'green', bottomRight: 'red' });

  const fbx = await readFile(resolve('../Package/Tests/Editor/Fixtures/basic-textured.fbx'));
  const fbxAsset = await upload('orientation.fbx', fbx, [{ path: 'diffuse.png', bytes: texture, mimeType: 'image/png' }]);
  const fbxViewer = await openViewer(page, fbxAsset.id);
  const fbxPng = PNG.sync.read(await fbxViewer.screenshot());
  const red = colorCentroid(fbxPng, 'red');
  const blue = colorCentroid(fbxPng, 'blue');
  const yellow = colorCentroid(fbxPng, 'yellow');
  const green = colorCentroid(fbxPng, 'green');
  expect(red.count).toBeGreaterThan(500);
  expect(blue.count).toBeGreaterThan(500);
  expect(yellow.count).toBeGreaterThan(500);
  expect(green.count).toBe(0);
  // Same picture and orientation as OBJ: UV (0,0) bottom-left blue, (0,1) top-left red,
  // (1,0) bottom-right yellow; the top-right green quarter lies outside this triangle's UVs.
  expect(red.x).toBeGreaterThan(blue.x);
  expect(red.y).toBeLessThan(blue.y);
  expect(yellow.x).toBeGreaterThan(blue.x);
  expect(yellow.y).toBeGreaterThan(blue.y);
  expect(red.y).toBeLessThan(yellow.y);
});

test('red, green, blue, orange and white keep their hue on OBJ and FBX captures', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 1200 });
  const targets: { name: string; rgb: [number, number, number]; hue: number }[] = [
    { name: 'red', rgb: [255, 0, 0], hue: 0 },
    { name: 'green', rgb: [0, 255, 0], hue: 120 },
    { name: 'blue', rgb: [0, 0, 255], hue: 240 },
    { name: 'orange', rgb: [255, 128, 0], hue: 30.1 },
    { name: 'white', rgb: [255, 255, 255], hue: 0 },
  ];
  const measurements: Record<string, unknown> = {};
  for (const target of targets) {
    const objFixture = plane(target.rgb);
    const objAsset = await upload(target.name + '.obj', objFixture.obj, [{ path: 'color.mtl', bytes: objFixture.mtl }]);
    const objViewer = await openViewer(page, objAsset.id);
    await page.getByRole('button', { name: 'Front', exact: true }).click();
    await expect(objViewer).toHaveAttribute('data-state', 'ready');
    const objCenter = centerPixel(PNG.sync.read(await objViewer.screenshot()));
    const objHue = rgbToHsl(objCenter).h;
    if (target.name === 'white') {
      expect(Math.max(...objCenter) - Math.min(...objCenter)).toBeLessThanOrEqual(4);
      expect(objCenter[0]).toBeGreaterThan(150);
    } else {
      expect(hueDistance(objHue, target.hue)).toBeLessThan(8);
    }

    const fbx = await readFile(resolve('../Package/Tests/Editor/Fixtures/basic-textured.fbx'));
    const texture = solidPng(target.rgb[0], target.rgb[1], target.rgb[2]);
    const fbxAsset = await upload(target.name + '.fbx', fbx, [{ path: 'diffuse.png', bytes: texture, mimeType: 'image/png' }]);
    const fbxViewer = await openViewer(page, fbxAsset.id);
    const fbxForeground = foregroundPixels(PNG.sync.read(await fbxViewer.screenshot()));
    expect(fbxForeground.length).toBeGreaterThan(1000);
    const fbxMedian = fbxForeground[Math.floor(fbxForeground.length / 2)]!;
    const fbxHue = rgbToHsl(fbxMedian).h;
    if (target.name === 'white') {
      expect(Math.max(...fbxMedian) - Math.min(...fbxMedian)).toBeLessThanOrEqual(4);
      expect(fbxMedian[0]).toBeGreaterThan(150);
    } else {
      expect(hueDistance(fbxHue, target.hue)).toBeLessThan(8);
    }
    measurements[target.name] = { obj: objCenter, objHue, fbx: fbxMedian, fbxHue };
  }
  await info.attach('measured-colours', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
});
