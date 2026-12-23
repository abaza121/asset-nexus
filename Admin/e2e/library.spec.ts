import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

type AssetItem = { id: string; name: string; revision: string; available: boolean };
async function listAssets(request: APIRequestContext) {
  const response = await request.get(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  });
  expect(response.status()).toBe(200);
  return await response.json() as { items: AssetItem[]; totalItems: number; generation: number };
}
async function connect(page: Page, token = service.tokens.admin) {
  await page.getByLabel('Admin token', { exact: true }).fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}

test('admin library authenticates in memory and supports pagination and deep links', async ({ page }) => {
  await page.goto(service.origin + '/admin/');
  await expect(page.getByLabel('Admin token', { exact: true })).toBeVisible();
  await connect(page);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
  await expect(page.getByText('Generation 1. Results are paginated.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();

  await page.getByLabel('Search assets', { exact: true }).fill('picture');
  await expect(page.getByRole('button', { name: 'picture.png', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'crate.obj', exact: true })).toHaveCount(0);
  await expect(page.getByText('1 assets', { exact: true })).toBeVisible();
  await page.getByLabel('Search assets', { exact: true }).fill('');
  await page.getByLabel('Asset type', { exact: true }).selectOption('model');
  await expect(page.getByRole('button', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'triangle.fbx', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'picture.png', exact: true })).toHaveCount(0);
  await expect(page.getByText('2 assets', { exact: true })).toBeVisible();
  await page.getByLabel('Asset type', { exact: true }).selectOption('');
  await page.getByLabel('Search assets', { exact: true }).fill('missing');
  await expect(page.getByText('No matching assets.', { exact: true })).toBeVisible();
  await expect(page.getByText('0 assets', { exact: true })).toBeVisible();
  await page.getByLabel('Search assets', { exact: true }).fill('');
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByText('License: unknown', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Type: model · Size: \d+\.\d KiB$/)).toBeVisible();
  await expect(page.getByText(/Revision [a-f0-9]{64}/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'crate.obj', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  expect(page.url()).toContain('/admin/?asset=');
  expect(page.url()).not.toContain(service.tokens.admin);
  expect(await page.content()).not.toContain(service.tokens.admin);

  await page.reload();
  await expect(page.getByLabel('Admin token', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toHaveCount(0);
  await connect(page);
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByLabel('Admin token', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Admin token', { exact: true })).toHaveValue('');
});

test('token revocation clears authorization without persistent token storage', async ({ page }) => {
  const executable = resolve('../Server/target/debug/asset-nexus-server.exe');
  const output = join(service.directory, 'revocable-admin.txt');
  const created = spawnSync(executable, ['token', 'create', '--state', service.state, '--role', 'admin', '--output-file', output], { windowsHide: true });
  expect(created.status).toBe(0);
  const tokenId = /Token created: ([0-9a-f-]+)\./.exec(String(created.stdout))?.[1];
  expect(tokenId).toBeDefined();
  const token = (await readFile(output, 'utf8')).trim();

  await page.goto(service.origin + '/admin/');
  await connect(page, token);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
  const revoked = spawnSync(executable, ['token', 'revoke', '--state', service.state, '--id', tokenId!], { windowsHide: true });
  expect(revoked.status).toBe(0);
  await page.getByLabel('Search assets', { exact: true }).fill('crate');
  await expect(page.getByLabel('Admin token', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
  expect(await page.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
  expect(page.url()).not.toContain(token);
  await connect(page);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
});

test('unavailable paths retain identity and expose an honest detail state', async ({ page, request }) => {
  const before = await listAssets(request);
  const picture = before.items.find(asset => asset.name === 'picture.png');
  expect(picture).toBeDefined();
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
  await rm(join(service.root, 'picture.png'));
  await page.getByRole('button', { name: 'Rescan folder', exact: true }).click();
  await expect(page.getByText('Rescan succeeded: 2 assets', { exact: true })).toBeVisible();
  const row = page.getByRole('button', { name: 'picture.png', exact: true });
  await expect(row).toContainText('unavailable');
  await row.click();
  await expect(page.getByRole('heading', { name: 'picture.png', exact: true })).toBeVisible();
  await expect(page.getByText('Asset unavailable. History remains in the catalog.', { exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-viewer')).toHaveCount(0);
  await expect(page.getByText('License: unknown', { exact: true })).toBeVisible();
  const after = await listAssets(request);
  const retained = after.items.find(asset => asset.id === picture!.id);
  expect(retained?.id).toBe(picture!.id);
  expect(retained?.revision).toBe(picture!.revision);
  expect(retained?.available).toBe(false);
  expect(after.totalItems).toBe(3);
  expect(after.generation).toBe(2);
});

test('library paginates large result sets with bounded page scopes', async ({ page }) => {
  const bytes = await readFile(join(service.root, 'picture.png'));
  for (let index = 0; index < 51; index++) {
    await writeFile(join(service.root, 'copy-' + index + '.png'), bytes);
  }
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Rescan folder', exact: true }).click();
  await expect(page.getByText('Rescan succeeded: 54 assets', { exact: true })).toBeVisible();
  await expect(page.getByText('54 assets', { exact: true })).toBeVisible();
  const rows = page.getByRole('region', { name: 'Library results' }).getByRole('listitem');
  await expect(rows).toHaveCount(50);
  await expect(page.getByText('Page 1 · 54 assets', { exact: true })).toBeVisible();
  await expect(page.getByText('Generation 2. Results are paginated.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 · 54 assets', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(4);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page.getByText('Page 1 · 54 assets', { exact: true })).toBeVisible();
});

test('library errors stay visible and static fallbacks do not mask API or resource errors', async ({ page, request }) => {
  const headers = { Authorization: 'Bearer ' + service.tokens.admin };
  for (const path of ['/api/v1/does-not-exist', '/assets/does-not-exist.js', '/files/00000000-0000-0000-0000-000000000000.png']) {
    const response = await request.get(service.origin + path, { headers });
    expect(response.status(), path).toBe(404);
    expect(response.headers()['content-type'], path).toContain('application/json');
    expect((await response.json()).error.code, path).toBe('NOT_FOUND');
  }
  const shell = await request.get(service.origin + '/admin/deep/link');
  expect(shell.status()).toBe(200);
  expect(shell.headers()['content-type']).toContain('text/html');

  await page.route('**/api/v1/assets**', route => {
    const request = route.request();
    if (request.method() !== 'GET' || new URL(request.url()).pathname !== '/api/v1/assets') return route.continue();
    return route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Library service unavailable.', requestId: 'test-request' } }),
    });
  });
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await expect(page.getByRole('alert')).toContainText('Library service unavailable.');
  await expect(page.getByText('No matching assets.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Asset library', exact: true })).toBeVisible();
});
