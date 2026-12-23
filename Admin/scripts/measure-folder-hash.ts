import { chromium } from '@playwright/test';
import http from 'node:http';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'hash-measure-'));
const server = http.createServer((_request, response) => {
  response.setHeader('content-type', 'text/html');
  response.end('<input id="f" type="file" webkitdirectory multiple>');
});
await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
const address = server.address() as { port: number };
const browser = await chromium.launch();
try {
  await mkdir(join(dir, 'images'), { recursive: true });
  for (let index = 0; index < 2000; index++) {
    await writeFile(join(dir, 'images', 'img-' + String(index).padStart(4, '0') + '.png'), 'content-' + index);
  }
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + address.port + '/');
  await page.locator('#f').setInputFiles(dir);
  const raw = await page.evaluate(async () => {
    const input = document.querySelector('#f') as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    const readOnlyStart = performance.now();
    const buffers: ArrayBuffer[] = [];
    for (const file of files) buffers.push(await file.arrayBuffer());
    const readOnly = performance.now() - readOnlyStart;
    const digestStart = performance.now();
    for (const buffer of buffers) await crypto.subtle.digest('SHA-256', buffer);
    const digestOnly = performance.now() - digestStart;
    const bothStart = performance.now();
    for (const file of files) {
      const bytes = await file.arrayBuffer();
      await crypto.subtle.digest('SHA-256', bytes);
    }
    const readAndHashSequential = performance.now() - bothStart;
    const progressStart = performance.now();
    for (let index = 0; index < files.length; index++) {
      const bytes = await files[index].arrayBuffer();
      await crypto.subtle.digest('SHA-256', bytes);
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    const withOneTaskPerFile = performance.now() - progressStart;
    return { count: files.length, readOnly, digestOnly, readAndHashSequential, withOneTaskPerFile };
  });
  console.log(JSON.stringify(raw, null, 2));
} finally {
  await browser.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
