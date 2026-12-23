import { describe, expect, it } from 'vitest';
import { ApiError, type Asset, type Capture } from '../src/api/client';
import { createIntentKeyStore } from '../src/features/library/assetLifecycle';
import { runBulkTasks } from '../src/features/library/bulkRunner';
import { createCaptureTask, type CaptureApi } from '../src/features/library/bulkCapture';

function asset(id: string, overrides: Partial<Asset> = {}): Asset {
  return {
    id,
    relativePath: 'uploads/' + id + '.png',
    name: id + '.png',
    type: 'image',
    extension: 'png',
    sizeBytes: 8,
    revision: 'rev-' + id,
    available: true,
    discoveredAt: '2026-12-23T00:00:00Z',
    updatedAt: '2026-12-23T00:00:00Z',
    archivedAt: null,
    origin: 'upload',
    thumbnailUrl: null,
    ...overrides,
  };
}
function job(id: string, assetId: string, status: Capture['status'], errorCode: string | null = null): Capture {
  return {
    id,
    assetId,
    assetRevision: 'rev-' + assetId,
    preset: 'image-v1',
    status,
    errorCode,
    statusUrl: '/api/v1/captures/' + id,
    manifest: null,
  };
}
const noSleep = async () => {};
const HINT = /capture worker may not be running/i;

describe('createCaptureTask', () => {
  it('skips missing, archived, unavailable, unsupported and already-running captures with reasons', async () => {
    const assets: Record<string, Asset> = {
      ok: asset('ok'),
      archived: asset('archived', { archivedAt: '2026-12-23T00:00:00Z' }),
      unavailable: asset('unavailable', { available: false }),
      blend: asset('blend', { extension: 'blend', name: 'scene.blend' }),
      tga: asset('tga', { extension: 'tga', name: 'image.tga' }),
      running: asset('running'),
    };
    let created = 0;
    const api: CaptureApi = {
      asset: async id => {
        if (id === 'missing') throw new ApiError(404, 'NOT_FOUND', 'Resource not found.');
        return assets[id];
      },
      requestCapture: async () => {
        created++;
        return job('new', 'ok', 'queued');
      },
      capture: async id => job(id, 'running', 'running'),
    };
    const createdJobs: string[] = [];
    const settledJobs: string[] = [];
    const task = createCaptureTask(api, {
      knownJobId: current => (current.id === 'running' ? 'existing-job' : undefined),
      onJobCreated: (_assetId, jobId) => createdJobs.push(jobId),
      onJobSettled: jobId => settledJobs.push(jobId),
    });
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: ['missing', 'archived', 'unavailable', 'blend', 'tga', 'running'].map(id => ({ id, name: id })),
      task,
      concurrency: 2,
      sleep: noSleep,
    });
    const reasons = Object.fromEntries(state.items.map(item => [item.id, item.reason]));
    expect(state.counts.failed).toBe(0);
    expect(reasons.missing).toMatch(/deleted|no longer exists/i);
    expect(reasons.archived).toMatch(/archived/i);
    expect(reasons.unavailable).toMatch(/unavailable/i);
    expect(reasons.blend).toMatch(/blend/i);
    expect(reasons.tga).toMatch(/no supported visual capture/i);
    expect(reasons.running).toMatch(/already running/i);
    expect(created).toBe(0);
    expect(createdJobs).toEqual([]);
    expect(settledJobs).toEqual([]);
  });

  it('waits for a full queue with new keys, follows polling to success and never reports success early', async () => {
    const delays: number[] = [];
    const createKeys: string[] = [];
    let createCalls = 0;
    let polls = 0;
    const created: string[] = [];
    const settled: string[] = [];
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async (current, key) => {
        createKeys.push(key);
        createCalls++;
        if (createCalls <= 2) throw new ApiError(503, 'BUSY', 'Capture queue is full.');
        return job('job-1', current.id, 'queued');
      },
      capture: async id => {
        polls++;
        return polls === 1 ? job(id, 'a', 'running') : job(id, 'a', 'succeeded');
      },
    };
    const task = createCaptureTask(api, {
      knownJobId: () => undefined,
      onJobCreated: (_assetId, jobId) => created.push(jobId),
      onJobSettled: jobId => settled.push(jobId),
      pollDelayMs: 20,
      queueDelayMs: 10,
      hintAfterMs: 1000,
    });
    let next = 0;
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      keys: createIntentKeyStore(() => 'capture-key-' + ++next),
      sleep: async delay => { delays.push(delay); },
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(createCalls).toBe(3);
    expect(new Set(createKeys).size).toBe(3);
    expect(polls).toBe(2);
    expect(delays).toEqual([10, 10, 20]);
    expect(created).toEqual(['job-1']);
    expect(settled).toEqual(['job-1']);
  });

  it('keeps waiting after the hint delay, shows a worker hint, clears it when the job moves and succeeds', async () => {
    let time = 0;
    const notes: (string | undefined)[] = [];
    let polls = 0;
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async current => job('job-long', current.id, 'queued'),
      capture: async id => {
        polls++;
        return job(id, 'a', polls < 7 ? 'queued' : polls === 7 ? 'running' : 'succeeded');
      },
    };
    const task = createCaptureTask(api, {
      knownJobId: () => undefined,
      pollDelayMs: 1000,
      hintAfterMs: 5000,
      now: () => time,
    });
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      sleep: async delay => { time += delay; },
      onUpdate: update => {
        const reason = update.items[0].reason;
        if (notes[notes.length - 1] !== reason) notes.push(reason);
      },
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(state.counts.failed).toBe(0);
    expect(polls).toBe(8);
    expect(time).toBeGreaterThanOrEqual(5000);
    expect(notes).toContainEqual(expect.stringMatching(HINT));
    expect(notes[notes.length - 1]).toBe('Capture succeeded.');
  });

  it('shows and clears the hint during a full-queue wait that lasts longer than the hint delay without failing', async () => {
    let time = 0;
    let createCalls = 0;
    let polls = 0;
    const notes: (string | undefined)[] = [];
    const createKeys: string[] = [];
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async (current, key) => {
        createCalls++;
        createKeys.push(key);
        if (createCalls <= 6) throw new ApiError(503, 'BUSY', 'Capture queue is full.');
        return job('job-queued', current.id, 'queued');
      },
      capture: async id => {
        polls++;
        return polls === 1 ? job(id, 'a', 'running') : job(id, 'a', 'succeeded');
      },
    };
    let next = 0;
    const task = createCaptureTask(api, {
      knownJobId: () => undefined,
      pollDelayMs: 1000,
      queueDelayMs: 1000,
      hintAfterMs: 5000,
      now: () => time,
    });
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      keys: createIntentKeyStore(() => 'k' + ++next),
      sleep: async delay => { time += delay; },
      onUpdate: update => {
        const reason = update.items[0].reason;
        if (notes[notes.length - 1] !== reason) notes.push(reason);
      },
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(createCalls).toBe(7);
    expect(new Set(createKeys).size).toBe(7);
    expect(notes).toContainEqual(expect.stringMatching(HINT));
    expect(notes).toContain(undefined);
    expect(state.counts.failed).toBe(0);
  });

  it('treats another job finishing as progress for a queued job and clears its hint', async () => {
    let time = 0;
    const notesByAsset: Record<string, (string | undefined)[]> = { a: [], b: [] };
    let waiters: (() => void)[] = [];
    const flush = () => {
      const waiting = waiters;
      waiters = [];
      for (const resolve of waiting) resolve();
    };
    const sleep = (ms: number) =>
      new Promise<void>(resolve => {
        waiters.push(() => {
          time += ms;
          resolve();
        });
        if (waiters.length >= 2) flush();
        else setTimeout(() => { if (waiters.length > 0) flush(); }, 0);
      });
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async current => job('job-' + current.id, current.id, 'queued'),
      capture: async id => {
        if (id === 'job-a') return job(id, 'a', time < 7000 ? 'queued' : 'succeeded');
        if (time < 3000) return job(id, 'b', 'queued');
        if (time < 5000) return job(id, 'b', 'running');
        return job(id, 'b', 'succeeded');
      },
    };
    const task = createCaptureTask(api, {
      knownJobId: () => undefined,
      pollDelayMs: 1000,
      hintAfterMs: 3000,
      now: () => time,
    });
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.png' }],
      task,
      concurrency: 2,
      sleep,
      onUpdate: update => {
        for (const item of update.items) {
          const list = notesByAsset[item.id];
          if (list[list.length - 1] !== item.reason) list.push(item.reason);
        }
      },
    });
    expect(state.counts).toMatchObject({ succeeded: 2, failed: 0, cancelled: 0 });
    expect(notesByAsset.a).toContainEqual(expect.stringMatching(HINT));
    const hintIndex = notesByAsset.a.findIndex(note => HINT.test(note ?? ''));
    expect(notesByAsset.a.slice(hintIndex + 1)).toContain(undefined);
  });

  it('reports failed jobs with their code and worker hint and treats worker unavailable as a definite failure', async () => {
    let createCalls = 0;
    const failedApi: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async current => {
        createCalls++;
        return job('job-fail-' + createCalls, current.id, 'queued');
      },
      capture: async id => job(id, 'a', 'failed', 'WORKER_LOST'),
    };
    const failed = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }],
      task: createCaptureTask(failedApi, { knownJobId: () => undefined, pollDelayMs: 1, hintAfterMs: 1000 }),
      sleep: noSleep,
    });
    expect(failed.items[0].status).toBe('failed');
    expect(failed.items[0].reason).toMatch(/WORKER_LOST/);
    expect(failed.items[0].reason).toMatch(/worker may not be running/i);

    const unavailableApi: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async () => { throw new ApiError(503, 'WORKER_UNAVAILABLE', 'The local capture worker is unavailable.'); },
      capture: async id => job(id, 'c', 'queued'),
    };
    const unavailable = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'c', name: 'c.png' }],
      task: createCaptureTask(unavailableApi, { knownJobId: () => undefined }),
      sleep: noSleep,
    });
    expect(unavailable.items[0].status).toBe('failed');
    expect(unavailable.items[0].reason).toMatch(/worker|unavailable/i);
    expect(unavailable.items[0].attempts).toBe(1);
  });

  it('stops creating jobs on cancel and leaves created jobs tracked for the cancel offer', async () => {
    const controller = new AbortController();
    const createdJobs: string[] = [];
    let createCalls = 0;
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async current => {
        createCalls++;
        return job('job-' + current.id, current.id, 'queued');
      },
      capture: async id => {
        controller.abort();
        return job(id, 'a', 'running');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.png' }],
      concurrency: 1,
      signal: controller.signal,
      task: createCaptureTask(api, {
        knownJobId: () => undefined,
        onJobCreated: (_assetId, jobId) => createdJobs.push(jobId),
        pollDelayMs: 50,
        hintAfterMs: 1000,
      }),
    });
    expect(createCalls).toBe(1);
    expect(createdJobs).toEqual(['job-a']);
    expect(state.counts.cancelled).toBe(2);
    expect(state.items.every(item => item.status === 'cancelled')).toBe(true);
  });

  it('waits for an in-flight capture create on cancel and keeps the created job in the cancel offer', async () => {
    const controller = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const createdJobs: string[] = [];
    const settledJobs: string[] = [];
    let created = false;
    const snapshots: { status: string; reason?: string }[] = [];
    const api: CaptureApi = {
      asset: async id => asset(id),
      requestCapture: async current => {
        created = true;
        await gate;
        return job('job-created-during-cancel', current.id, 'queued');
      },
      capture: async id => job(id, 'a', 'queued'),
    };
    const pending = runBulkTasks({
      action: 'bulk-capture',
      items: [{ id: 'a', name: 'a.png' }, { id: 'b', name: 'b.png' }],
      concurrency: 1,
      signal: controller.signal,
      task: createCaptureTask(api, {
        knownJobId: () => undefined,
        onJobCreated: (_assetId, jobId) => createdJobs.push(jobId),
        onJobSettled: jobId => settledJobs.push(jobId),
        pollDelayMs: 50,
        hintAfterMs: 1000,
      }),
      onUpdate: update => {
        const first = update.items[0];
        snapshots.push({ status: first.status, reason: first.reason });
      },
    });
    await expect.poll(() => created).toBe(true);
    controller.abort();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(snapshots.some(item => item.status === 'running' && item.reason === 'Cancelling…')).toBe(true);
    release();
    const state = await pending;
    expect(state.items[0].status).toBe('cancelled');
    expect(state.items[0].reason).toMatch(/capture job was created and can be cancelled below/i);
    expect(state.items[1].status).toBe('cancelled');
    expect(createdJobs).toEqual(['job-created-during-cancel']);
    expect(settledJobs).toEqual([]);
  });
});
