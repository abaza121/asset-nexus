// Measures WebGL draw calls and animation frames made by the asset viewer while idle.
// Usage: npx tsx scripts/measure-idle-frames.ts [seconds]
import { chromium } from '@playwright/test';
import { startService } from '../e2e/fixture';

const seconds = Number(process.argv[2] ?? 3);

async function main() {
  const service = await startService();
  const browser = await chromium.launch({ headless: true, args: ['--use-angle=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await page.addInitScript(() => {
      const state = { draws: 0, rafs: 0 };
      (window as unknown as { __idleMeasure: typeof state }).__idleMeasure = state;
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
      const originalRaf = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = (callback: FrameRequestCallback) => originalRaf((time) => { state.rafs++; callback(time); });
    });
    await page.goto(service.origin + '/admin/');
    await page.getByLabel('Admin token', { exact: true }).fill(service.tokens.admin);
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await page.getByRole('button', { name: 'crate.obj', exact: true }).click();
    await page.getByTestId('asset-viewer').waitFor();
    await page.waitForFunction(() => document.querySelector('[data-testid="asset-viewer"]')?.getAttribute('data-state') === 'ready');
    // Let the initial render settle.
    await page.waitForTimeout(500);
    const before = await page.evaluate(() => ({ ...(window as unknown as { __idleMeasure: { draws: number; rafs: number } }).__idleMeasure }));
    const started = Date.now();
    await page.waitForTimeout(seconds * 1000);
    const elapsed = (Date.now() - started) / 1000;
    const after = await page.evaluate(() => ({ ...(window as unknown as { __idleMeasure: { draws: number; rafs: number } }).__idleMeasure }));
    const draws = after.draws - before.draws;
    const rafs = after.rafs - before.rafs;
    console.log(JSON.stringify({ seconds: Number(elapsed.toFixed(2)), drawCalls: draws, drawsPerSecond: Number((draws / elapsed).toFixed(2)), animationFrames: rafs, framesPerSecond: Number((rafs / elapsed).toFixed(2)) }, null, 2));
  } finally {
    await browser.close();
    await service.stop();
  }
}

void main();
