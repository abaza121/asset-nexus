import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startService } from '../e2e/fixture';

const service = await startService();
const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'] });
try {
  const folder = join(service.directory, 'many');
  await mkdir(join(folder, 'images'), { recursive: true });
  const createStart = performance.now();
  for (let index = 0; index < 2000; index++) {
    await writeFile(join(folder, 'images', 'img-' + String(index).padStart(4, '0') + '.png'), 'content-' + index);
  }
  const createMs = performance.now() - createStart;
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(service.origin + '/admin/');
  await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByRole('heading', { name: 'Asset library', exact: true }).waitFor();
  await page.getByRole('button', { name: 'Add folder', exact: true }).click();
  const dialog = page.getByRole('dialog');
  // Sample the visible progress text while the folder prepares.
  const progressSamples: string[] = [];
  const sampler = setInterval(async () => {
    try {
      const text = await dialog.getByRole('status').allTextContents();
      const line = text.find(item => item.startsWith('Hashing')) ?? text[0];
      if (line && progressSamples[progressSamples.length - 1] !== line) progressSamples.push(line);
    } catch { /* dialog closed */ }
  }, 50);
  const selectStart = performance.now();
  await dialog.getByLabel('Folder', { exact: true }).setInputFiles(folder);
  const setInputMs = performance.now() - selectStart;
  await dialog.getByRole('heading', { name: 'Review folder', exact: true }).waitFor({ timeout: 60000 });
  const totalPrepareMs = performance.now() - selectStart;
  clearInterval(sampler);
  console.log(JSON.stringify({ createMs: Math.round(createMs), setInputMs: Math.round(setInputMs), totalPrepareMs: Math.round(totalPrepareMs), prepareAfterSetInputMs: Math.round(totalPrepareMs - setInputMs), progressSamples: progressSamples.slice(0, 8), sampleCount: progressSamples.length }, null, 2));
} finally {
  await browser.close();
  await service.stop();
}
