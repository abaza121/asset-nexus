import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { startService, type Service } from './fixture';

let service: Service;
test.beforeEach(async () => { service = await startService(); });
test.afterEach(async () => { await service?.stop(); });

async function connect(page: Page, token = service.tokens.admin) {
  await page.getByLabel('Admin token', { exact: true }).fill(token);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
}
async function assetId(request: APIRequestContext, name: string) {
  const response = await request.get(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  });
  expect(response.status()).toBe(200);
  const page = await response.json() as { items: { id: string; name: string; revision: string }[] };
  const asset = page.items.find(item => item.name === name);
  expect(asset, name).toBeDefined();
  return asset!;
}

test('human edits save with version checks and conflicts retain unsaved values', async ({ page, request }) => {
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByText('License: unknown', { exact: true })).toBeVisible();
  await expect(page.getByText(/Revision [a-f0-9]{64}/)).toBeVisible();
  await page.getByLabel('Reviewed tags').fill('wood, crate');
  await page.getByLabel('Reviewed description').fill('Human catalog description');
  await page.getByRole('button', { name: 'Save annotation', exact: true }).click();
  await expect(page.getByText('Annotation version 1', { exact: true })).toBeVisible();
  const assets = await (await request.get(service.origin + '/api/v1/assets', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  })).json();
  const asset = assets.items.find((item: { extension: string }) => item.extension === 'obj');
  const response = await request.patch(service.origin + '/api/v1/assets/' + asset.id + '/annotations', {
    headers: {
      Authorization: 'Bearer ' + service.tokens.admin,
      'Idempotency-Key': crypto.randomUUID(),
    },
    data: { assetRevision: asset.revision, expectedVersion: 1, tags: ['newer-human'], description: 'newer edit' },
  });
  expect(response.status()).toBe(200);
  await page.getByLabel('Reviewed tags').fill('unsaved local');
  await page.getByRole('button', { name: 'Save annotation', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('changed');
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('unsaved local');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'picture.png', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  const loadLatest = page.getByRole('button', { name: 'Load latest annotation', exact: true });
  await loadLatest.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('newer-human');
  await page.getByRole('button', { name: 'Show history', exact: true }).click();
  await expect(page.getByText('human-edit', { exact: true })).toHaveCount(2);
});

test('saved annotations and versioned history survive service restart', async ({ page }) => {
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await page.getByRole('button', { name: 'triangle.fbx', exact: true }).click();
  await expect(page.getByText('License: unknown', { exact: true })).toBeVisible();
  await expect(page.getByText(/Revision [a-f0-9]{64}/)).toBeVisible();
  await page.getByLabel('Reviewed tags').fill(' wood, crate, wood ');
  await page.getByLabel('Reviewed description').fill('Restart-persisted catalog description');
  await page.getByRole('button', { name: 'Save annotation', exact: true }).click();
  await expect(page.getByText('Annotation version 1', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('wood, crate');
  await service.restart();
  await page.reload();
  await expect(page.getByLabel('Admin token', { exact: true })).toBeVisible();
  await connect(page);
  await expect(page.getByRole('heading', { name: 'triangle.fbx', exact: true })).toBeVisible();
  await expect(page.getByText('Annotation version 1', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('wood, crate');
  await expect(page.getByLabel('Reviewed description')).toHaveValue('Restart-persisted catalog description');
  await page.getByRole('button', { name: 'Show history', exact: true }).click();
  const history = page.getByRole('region', { name: 'Annotation history' });
  await expect(history.getByText('human-edit', { exact: true })).toHaveCount(1);
  await history.getByText('Recorded values', { exact: true }).click();
  await expect(history).toContainText('"version": 1');
  await expect(history).toContainText('Restart-persisted catalog description');
});

test('invalid annotation values show a validation error and retain the draft', async ({ page, request }) => {
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByText('Annotation version 0', { exact: true })).toBeVisible();
  const invalidTags = Array.from({ length: 33 }, (_, index) => 'tag' + index).join(', ');
  await page.getByLabel('Reviewed tags').fill(invalidTags);
  await page.getByLabel('Reviewed description').fill('Too many tags');
  await page.getByRole('button', { name: 'Save annotation', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Invalid request fields.');
  await expect(page.getByLabel('Reviewed tags')).toHaveValue(invalidTags);
  await expect(page.getByText('Annotation version 0', { exact: true })).toBeVisible();
  const asset = await assetId(request, 'crate.obj');
  const current = await (await request.get(service.origin + '/api/v1/assets/' + asset.id + '/annotations', {
    headers: { Authorization: 'Bearer ' + service.tokens.admin },
  })).json();
  expect(current.version).toBe(0);
  await page.getByLabel('Reviewed tags').fill('valid, tags');
  await page.getByLabel('Reviewed description').fill('Valid after correcting');
  await page.getByRole('button', { name: 'Save annotation', exact: true }).click();
  await expect(page.getByText('Annotation version 1', { exact: true })).toBeVisible();
});

test('superseded annotation reads cannot update the wrong selection', async ({ page, request }) => {
  const crate = await assetId(request, 'crate.obj');
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/assets/' + crate.id + '/annotations', async route => {
    await held;
    await route.continue().catch(() => {});
  });
  await page.goto(service.origin + '/admin/');
  await connect(page);
  await expect(page.getByText('3 assets', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toBeVisible();
  await expect(page.getByText('Loading annotation…', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'picture.png', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'picture.png', exact: true })).toBeVisible();
  await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state', 'ready');
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('');
  release();
  await page.waitForTimeout(300);
  await expect(page.getByRole('heading', { name: 'picture.png', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'crate.obj', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Reviewed tags')).toHaveValue('');
});
