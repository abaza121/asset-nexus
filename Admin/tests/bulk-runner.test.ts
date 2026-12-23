import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import { createIntentKeyStore } from '../src/features/library/assetLifecycle';
import {
  BulkDefinitiveError,
  countBulkItems,
  mergeBulkResults,
  runBulkTasks,
  type BulkItemRef,
  type BulkItemResult,
} from '../src/features/library/bulkRunner';

const items = (count: number): BulkItemRef[] => Array.from({ length: count }, (_, index) => ({ id: 'a' + index, name: 'asset-' + index + '.png' }));
const noSleep = async () => {};

describe('runBulkTasks', () => {
  it('runs at most two tasks at a time and reports per-asset states and counts', async () => {
    let active = 0;
    let maxActive = 0;
    const releases: (() => void)[] = [];
    const updates: BulkItemResult[][] = [];
    const pending = runBulkTasks({
      action: 'bulk-test',
      items: items(5),
      keys: createIntentKeyStore(() => 'key'),
      sleep: noSleep,
      onUpdate: state => updates.push(state.items),
      task: async item => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise<void>(resolve => releases.push(resolve));
        active--;
        return item.id === 'a1' ? { status: 'skipped', reason: 'Nothing would change.' } : { status: 'succeeded' };
      },
    });
    while (releases.length < 2) await new Promise(resolve => setTimeout(resolve, 1));
    expect(maxActive).toBe(2);
    while (releases.length > 0) {
      releases.shift()!();
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    const state = await pending;
    expect(state.counts).toEqual({ total: 5, queued: 0, running: 0, succeeded: 4, skipped: 1, failed: 0, cancelled: 0 });
    expect(state.items.find(item => item.id === 'a1')).toMatchObject({ status: 'skipped', reason: 'Nothing would change.', attempts: 1 });
    expect(updates.length).toBeGreaterThan(0);
  });

  it('retries uncertain outcomes with the same key and growing delay, and never retries definitive failures', async () => {
    const delays: number[] = [];
    const keys: string[] = [];
    const store = createIntentKeyStore((() => {
      let next = 0;
      return () => 'key-' + ++next;
    })());
    const state = await runBulkTasks({
      action: 'bulk-test',
      items: items(2),
      keys: store,
      baseDelayMs: 100,
      maxDelayMs: 1000,
      sleep: async delay => { delays.push(delay); },
      task: async (item, context) => {
        keys.push(context.key + ':' + item.id);
        if (item.id === 'a0' && context.attempt === 1) throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
        if (item.id === 'a1') throw new BulkDefinitiveError('Definitive problem.');
        return { status: 'succeeded' };
      },
    });
    expect(delays).toEqual([100]);
    expect(keys.filter(key => key.startsWith('key-1:a0'))).toEqual(['key-1:a0', 'key-1:a0']);
    expect(keys).toContain('key-2:a1');
    expect(state.items.find(item => item.id === 'a0')).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(state.items.find(item => item.id === 'a1')).toMatchObject({ status: 'failed', reason: 'Definitive problem.', attempts: 1 });
  });

  it('rotates the key after a definitive failure and retains it for transient retries across runs', async () => {
    const store = createIntentKeyStore((() => {
      let next = 0;
      return () => 'k' + ++next;
    })());
    const seen: string[] = [];
    const firstState = await runBulkTasks({
      action: 'bulk-test',
      items: [items(1)[0]],
      keys: store,
      maxAttempts: 1,
      sleep: noSleep,
      task: async (_item, context) => {
        seen.push(context.key);
        throw new ApiError(503, 'BUSY', 'Busy.');
      },
    });
    expect(firstState.items[0].status).toBe('failed');
    const retryState = await runBulkTasks({
      action: 'bulk-test',
      items: [items(1)[0]],
      keys: store,
      sleep: noSleep,
      task: async (_item, context) => {
        seen.push(context.key);
        return { status: 'succeeded' };
      },
    });
    expect(retryState.items[0].status).toBe('succeeded');
    expect(seen).toEqual(['k1', 'k1']);

    const conflict: string[] = [];
    await runBulkTasks({
      action: 'bulk-conflict',
      items: [items(1)[0]],
      keys: store,
      sleep: noSleep,
      task: async (_item, context) => {
        conflict.push(context.key);
        throw new BulkDefinitiveError('Conflict');
      },
    });
    await runBulkTasks({
      action: 'bulk-conflict',
      items: [items(1)[0]],
      keys: store,
      sleep: noSleep,
      task: async (_item, context) => {
        conflict.push(context.key);
        return { status: 'succeeded' };
      },
    });
    expect(conflict).toEqual(['k2', 'k3']);
  });

  it('cancels queued and in-flight assets and rotates keys on demand', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const keys: string[] = [];
    let next = 0;
    const state = await runBulkTasks({
      action: 'bulk-test',
      items: items(4),
      keys: createIntentKeyStore(() => 'key-' + ++next),
      concurrency: 2,
      signal: controller.signal,
      sleep: noSleep,
      task: async (item, context) => {
        started.push(item.id);
        keys.push(context.key);
        context.rotateKey();
        keys.push(context.key);
        if (started.length === 2) controller.abort();
        await new Promise<void>((_resolve, reject) => {
          context.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
        });
        return { status: 'succeeded' };
      },
    });
    expect(started).toEqual(['a0', 'a1']);
    expect(state.counts).toEqual({ total: 4, queued: 0, running: 0, succeeded: 0, skipped: 0, failed: 0, cancelled: 4 });
    expect(state.items.every(item => item.status === 'cancelled')).toBe(true);
    expect(keys).toEqual(['key-1', 'key-2', 'key-3', 'key-4']);
  });

  it('merges retry results and counts only updated states', () => {
    const previous: BulkItemResult[] = [
      { id: 'a', name: 'a.png', status: 'succeeded', attempts: 1 },
      { id: 'b', name: 'b.png', status: 'failed', reason: 'Busy.', attempts: 2 },
    ];
    const merged = mergeBulkResults(previous, [{ id: 'b', name: 'b.png', status: 'succeeded', attempts: 1 }]);
    expect(merged).toEqual([
      { id: 'a', name: 'a.png', status: 'succeeded', attempts: 1 },
      { id: 'b', name: 'b.png', status: 'succeeded', attempts: 1 },
    ]);
    expect(countBulkItems(merged)).toMatchObject({ total: 2, succeeded: 2, failed: 0 });
  });
});
