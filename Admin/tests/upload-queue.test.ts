import { describe, expect, it } from 'vitest';
import { ApiError, type Asset } from '../src/api/client';
import { runUploadQueue, type UploadItemState } from '../src/features/library/uploadQueue';

type Item = { id: string; key: string };
function item(id: string): Item {
  return { id, key: 'key-' + id };
}
function asset(id: string): Asset {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    relativePath: 'uploads/x.png',
    name: id + '.png',
    type: 'image',
    extension: 'png',
    sizeBytes: 4,
    revision: 'a'.repeat(64),
    available: true,
    discoveredAt: '2026-12-23T00:00:00Z',
    updatedAt: '2026-12-23T00:00:00Z',
    archivedAt: null,
    origin: 'upload',
    thumbnailUrl: null,
  };
}
const noSleep = async () => {};

describe('runUploadQueue', () => {
  it('uploads at most two groups at a time and reports progress', async () => {
    let active = 0;
    let maxActive = 0;
    const releases: (() => void)[] = [];
    const updates: Record<string, UploadItemState> = {};
    const items = ['a', 'b', 'c', 'd', 'e'].map(item);
    const pending = runUploadQueue(items, {
      concurrency: 2,
      sleep: noSleep,
      onUpdate: (id, state) => { updates[id] = state; },
      upload: async (current, signal, onProgress) => {
        void signal;
        active++;
        maxActive = Math.max(maxActive, active);
        onProgress(50);
        await new Promise<void>(resolve => releases.push(resolve));
        active--;
        onProgress(100);
        return asset(current.id);
      },
    });
    while (releases.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
    expect(maxActive).toBe(2);
    releases.shift()!();
    while (releases.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
    releases.shift()!();
    while (releases.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
    releases.shift()!();
    while (releases.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
    releases.shift()!();
    while (releases.length < 1) await new Promise(resolve => setTimeout(resolve, 1));
    releases.shift()!();
    const states = await pending;
    expect(maxActive).toBe(2);
    expect([...states.values()].every(state => state.status === 'done' && state.progress === 100)).toBe(true);
    expect(updates.a.status).toBe('done');
  });

  it('retries 503 with a growing delay and reuses the same idempotency key', async () => {
    const delays: number[] = [];
    const keys: string[] = [];
    let calls = 0;
    const states = await runUploadQueue([item('a')], {
      baseDelayMs: 100,
      maxDelayMs: 1000,
      sleep: async delay => { delays.push(delay); },
      upload: async current => {
        void current;
        calls++;
        keys.push(current.key);
        if (calls < 3) throw new ApiError(503, 'BUSY', 'Upload capacity is busy.');
        return asset(current.id);
      },
    });
    expect(delays).toEqual([100, 200]);
    expect(keys).toEqual(['key-a', 'key-a', 'key-a']);
    expect(states.get('a')).toMatchObject({ status: 'done', attempts: 3, progress: 100 });
  });

  it('retries an uncertain outcome with the same key and does not retry validation errors', async () => {
    const keys: string[] = [];
    const uncertain = await runUploadQueue([item('a')], {
      sleep: noSleep,
      upload: async current => {
        keys.push(current.key);
        if (keys.length === 1) throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Upload outcome is uncertain.');
        return asset(current.id);
      },
    });
    expect(keys).toEqual(['key-a', 'key-a']);
    expect(uncertain.get('a')?.status).toBe('done');

    let validationCalls = 0;
    const invalid = await runUploadQueue([item('b')], {
      sleep: noSleep,
      upload: async () => {
        validationCalls++;
        throw new ApiError(422, 'VALIDATION_ERROR', 'Unsupported companion file type.');
      },
    });
    expect(validationCalls).toBe(1);
    expect(invalid.get('b')).toMatchObject({ status: 'failed', error: 'Unsupported companion file type.' });
  });

  it('retries 409 IN_PROGRESS with the same key and the growing delay, but not other 409 codes', async () => {
    const delays: number[] = [];
    const keys: string[] = [];
    let calls = 0;
    const states = await runUploadQueue([item('a')], {
      baseDelayMs: 100,
      maxDelayMs: 1000,
      sleep: async delay => { delays.push(delay); },
      upload: async current => {
        keys.push(current.key);
        calls++;
        if (calls < 3) throw new ApiError(409, 'IN_PROGRESS', 'The original outcome is pending reconciliation.');
        return asset(current.id);
      },
    });
    expect(delays).toEqual([100, 200]);
    expect(keys).toEqual(['key-a', 'key-a', 'key-a']);
    expect(states.get('a')).toMatchObject({ status: 'done', attempts: 3 });

    const conflictDelays: number[] = [];
    let conflictCalls = 0;
    const conflictKeys: string[] = [];
    const conflict = await runUploadQueue([item('b')], {
      baseDelayMs: 100,
      sleep: async delay => { conflictDelays.push(delay); },
      upload: async current => {
        conflictCalls++;
        conflictKeys.push(current.key);
        throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key belongs to a different request.');
      },
    });
    expect(conflictCalls).toBe(1);
    expect(conflictDelays).toEqual([]);
    expect(conflictKeys).toEqual(['key-b']);
    expect(conflict.get('b')).toMatchObject({ status: 'failed', attempts: 1, error: 'Idempotency key belongs to a different request.' });

    for (const code of ['NOT_ARCHIVED', 'NOT_DELETABLE', 'REVISION_CONFLICT']) {
      let codeCalls = 0;
      const failed = await runUploadQueue([item('c')], {
        sleep: noSleep,
        upload: async () => {
          codeCalls++;
          throw new ApiError(409, code, code + ' failure.');
        },
      });
      expect(codeCalls, code).toBe(1);
      expect(failed.get('c')?.status, code).toBe('failed');
    }
  });

  it('gives up after the attempt limit and marks only the failure', async () => {
    const delays: number[] = [];
    const states = await runUploadQueue([item('a'), item('b')], {
      baseDelayMs: 100,
      maxAttempts: 3,
      sleep: async delay => { delays.push(delay); },
      upload: async current => {
        if (current.id === 'a') throw new ApiError(503, 'BUSY', 'Upload capacity is busy.');
        return asset(current.id);
      },
    });
    expect(states.get('a')).toMatchObject({ status: 'failed', attempts: 3 });
    expect(states.get('b')?.status).toBe('done');
    expect(delays).toEqual([100, 200]);
  });

  it('cancels queued and in-flight groups when the queue is stopped', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const states = await runUploadQueue(['a', 'b', 'c', 'd'].map(item), {
      concurrency: 2,
      signal: controller.signal,
      sleep: noSleep,
      upload: (current, signal) => new Promise((_resolve, reject) => {
        started.push(current.id);
        if (started.length === 2) controller.abort();
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }),
    });
    expect(started).toEqual(['a', 'b']);
    expect([...states.values()].map(state => state.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'cancelled']);
  });
});
