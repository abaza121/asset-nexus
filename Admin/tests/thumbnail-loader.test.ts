import { describe, expect, it } from 'vitest';
import { createThumbnailLoader } from '../src/features/library/thumbnailLoader';

function okBlob(): Response {
  return { ok: true, status: 200, blob: async () => new Blob(['png'], { type: 'image/png' }) } as unknown as Response;
}
function fail(status: number): Response {
  return { ok: false, status, blob: async () => new Blob([]) } as unknown as Response;
}
function flush() {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('createThumbnailLoader', () => {
  it('runs at most the configured number of requests and drains the queue', async () => {
    let active = 0;
    let maxActive = 0;
    const releases: (() => void)[] = [];
    const calls: string[] = [];
    const loader = createThumbnailLoader({
      concurrency: 2,
      retryDelaysMs: [],
      fetchImpl: async url => {
        calls.push(String(url));
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>(resolve => releases.push(resolve));
        active--;
        return okBlob();
      },
    });
    const tasks = Array.from({ length: 5 }, (_, index) => loader.load('/thumb-' + index + '.png', new AbortController().signal));
    await flush();
    expect(calls).toHaveLength(2);
    while (releases.length > 0) {
      releases.shift()!();
      await flush();
    }
    await Promise.all(tasks);
    expect(calls).toHaveLength(5);
    expect(maxActive).toBe(2);
  });

  it('retries a failed load a limited number of times with growing delays', async () => {
    const delays: number[] = [];
    let calls = 0;
    const loader = createThumbnailLoader({
      concurrency: 2,
      retryDelaysMs: [10, 20],
      sleep: async delay => { delays.push(delay); },
      fetchImpl: async () => {
        calls++;
        return fail(503);
      },
    });
    await expect(loader.load('/thumb.png', new AbortController().signal)).rejects.toThrow(/503/);
    expect(calls).toBe(3);
    expect(delays).toEqual([10, 20]);

    let attempts = 0;
    const recovering = createThumbnailLoader({
      retryDelaysMs: [5, 15],
      sleep: async () => {},
      fetchImpl: async () => {
        attempts++;
        return attempts === 1 ? fail(503) : okBlob();
      },
    });
    const blob = await recovering.load('/recover.png', new AbortController().signal);
    expect(await blob.text()).toBe('png');
    expect(attempts).toBe(2);
  });

  it('aborts queued and in-flight loads without starting more requests', async () => {
    const calls: string[] = [];
    const loader = createThumbnailLoader({
      concurrency: 2,
      retryDelaysMs: [10],
      sleep: async () => {},
      fetchImpl: async url => {
        calls.push(String(url));
        return await new Promise<Response>(() => {});
      },
    });
    const controllers = Array.from({ length: 5 }, () => new AbortController());
    const tasks = controllers.map((controller, index) => loader.load('/slow-' + index + '.png', controller.signal).then(() => 'ok', error => (error as Error).name));
    await flush();
    expect(calls).toHaveLength(2);
    for (const controller of controllers) controller.abort();
    for (const task of tasks) expect(await task).toBe('AbortError');
    await flush();
    expect(calls).toHaveLength(2);
  });

  it('stops retrying when aborted during the retry delay', async () => {
    const controller = new AbortController();
    let calls = 0;
    const loader = createThumbnailLoader({
      retryDelaysMs: [50, 50],
      sleep: (_ms, signal) => new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
      fetchImpl: async () => {
        calls++;
        return fail(503);
      },
    });
    const pending = loader.load('/never.png', controller.signal).then(() => 'ok', error => (error as Error).name);
    await flush();
    controller.abort();
    expect(await pending).toBe('AbortError');
    expect(calls).toBe(1);
  });
});
