import { describe, expect, it } from 'vitest';
import { ApiError, type Asset } from '../src/api/client';
import { createIntentKeyStore } from '../src/features/library/assetLifecycle';
import { runBulkTasks } from '../src/features/library/bulkRunner';
import { createLifecycleTask, type LifecycleTaskApi } from '../src/features/library/bulkLifecycle';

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
const noSleep = async () => {};

describe('createLifecycleTask', () => {
  it('archives and restores with existing endpoint keys, skipping no-op and missing assets', async () => {
    const assets: Record<string, Asset> = {
      active: asset('active'),
      archived: asset('archived', { archivedAt: '2026-12-23T00:00:00Z' }),
      missing: asset('missing'),
    };
    const archivedIds: string[] = [];
    const restoredIds: string[] = [];
    const api: LifecycleTaskApi = {
      asset: async id => {
        if (id === 'missing') throw new ApiError(404, 'NOT_FOUND', 'Resource not found.');
        return assets[id];
      },
      archiveAsset: async (id, key) => {
        archivedIds.push(id + ':' + key);
        return asset(id, { archivedAt: '2026-12-23T00:00:00Z' });
      },
      restoreAsset: async (id, key) => {
        restoredIds.push(id + ':' + key);
        return asset(id);
      },
    };
    const archived = await runBulkTasks({
      action: 'bulk-archive',
      items: ['active', 'archived', 'missing'].map(id => ({ id, name: id })),
      keys: createIntentKeyStore(() => 'key-a'),
      sleep: noSleep,
      task: createLifecycleTask(api, 'archive'),
    });
    expect(archived.items.find(item => item.id === 'active')).toMatchObject({ status: 'succeeded', attempts: 1 });
    expect(archived.items.find(item => item.id === 'archived')).toMatchObject({ status: 'skipped', reason: 'Already archived.' });
    expect(archived.items.find(item => item.id === 'missing')?.reason).toMatch(/deleted|no longer exists/i);
    expect(archivedIds).toEqual(['active:key-a']);

    const restored = await runBulkTasks({
      action: 'bulk-restore',
      items: ['active', 'archived'].map(id => ({ id, name: id })),
      keys: createIntentKeyStore(() => 'key-r'),
      sleep: noSleep,
      task: createLifecycleTask(api, 'restore'),
    });
    expect(restored.items.find(item => item.id === 'active')).toMatchObject({ status: 'skipped', reason: 'Not archived.' });
    expect(restored.items.find(item => item.id === 'archived')).toMatchObject({ status: 'succeeded' });
    expect(restoredIds).toEqual(['archived:key-r']);
  });

  it('maps restore DELETE_PENDING clearly and retries a busy archive with the same key', async () => {
    let archives = 0;
    const keys: string[] = [];
    const api: LifecycleTaskApi = {
      asset: async id => asset(id, id === 'pending' ? { archivedAt: '2026-12-23T00:00:00Z' } : {}),
      archiveAsset: async (id, key) => {
        archives++;
        keys.push(key);
        if (archives === 1) throw new ApiError(503, 'BUSY', 'The server is busy.');
        return asset(id, { archivedAt: '2026-12-23T00:00:00Z' });
      },
      restoreAsset: async () => {
        throw new ApiError(409, 'DELETE_PENDING', 'A permanent delete of this asset has started.');
      },
    };
    const archived = await runBulkTasks({
      action: 'bulk-archive',
      items: [{ id: 'a', name: 'a' }],
      keys: createIntentKeyStore((() => { let n = 0; return () => 'same-' + ++n; })()),
      sleep: noSleep,
      task: createLifecycleTask(api, 'archive'),
    });
    expect(archived.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(keys).toEqual(['same-1', 'same-1']);

    const pending = await runBulkTasks({
      action: 'bulk-restore',
      items: [{ id: 'pending', name: 'pending' }],
      sleep: noSleep,
      task: createLifecycleTask(api, 'restore'),
    });
    expect(pending.items[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(pending.items[0].reason).toMatch(/permanent delete/i);
    expect(pending.items[0].reason).toMatch(/unavailable|started/i);
  });
});

describe('applied lifecycle changes after a lost answer', () => {
  it('counts an applied archive whose answer was lost as succeeded on retry', async () => {
    let archived = false;
    let calls = 0;
    const api: LifecycleTaskApi = {
      asset: async id => asset(id, archived ? { archivedAt: '2026-12-23T00:00:00Z' } : {}),
      archiveAsset: async (id) => {
        calls++;
        archived = true;
        void id;
        throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
      },
      restoreAsset: async id => asset(id),
    };
    const state = await runBulkTasks({
      action: 'bulk-archive',
      items: [{ id: 'a', name: 'a' }],
      task: createLifecycleTask(api, 'archive'),
      keys: createIntentKeyStore(() => 'same-key'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(state.items[0].reason).toMatch(/already archived on retry/i);
    expect(calls).toBe(1);
  });

  it('counts an applied restore whose answer was lost as succeeded on retry', async () => {
    let archived = true;
    let calls = 0;
    const api: LifecycleTaskApi = {
      asset: async id => asset(id, archived ? { archivedAt: '2026-12-23T00:00:00Z' } : {}),
      archiveAsset: async id => asset(id),
      restoreAsset: async (id) => {
        calls++;
        archived = false;
        void id;
        throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-restore',
      items: [{ id: 'a', name: 'a' }],
      task: createLifecycleTask(api, 'restore'),
      keys: createIntentKeyStore(() => 'same-key'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(state.items[0].reason).toMatch(/already restored on retry/i);
    expect(calls).toBe(1);
  });
});


describe('read-only failures before any lifecycle change is sent', () => {
  it('does not claim archive success when only reads failed before an external archive happened', async () => {
    let reads = 0;
    const api: LifecycleTaskApi = {
      asset: async id => {
        reads++;
        if (reads === 1) throw new ApiError(503, 'BUSY', 'Busy reading asset.');
        return asset(id, { archivedAt: '2026-12-23T00:00:00Z' });
      },
      archiveAsset: async () => {
        throw new Error('archive should not be called');
      },
      restoreAsset: async () => asset('a'),
    };
    const state = await runBulkTasks({
      action: 'bulk-archive',
      items: [{ id: 'a', name: 'a' }],
      task: createLifecycleTask(api, 'archive'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'skipped', attempts: 2 });
    expect(state.items[0].reason).toBe('Already archived.');
  });

  it('does not claim restore success when only reads failed before an external restore happened', async () => {
    let reads = 0;
    const api: LifecycleTaskApi = {
      asset: async id => {
        reads++;
        if (reads === 1) throw new ApiError(503, 'BUSY', 'Busy reading asset.');
        return asset(id);
      },
      archiveAsset: async () => asset('a'),
      restoreAsset: async () => {
        throw new Error('restore should not be called');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-restore',
      items: [{ id: 'a', name: 'a' }],
      task: createLifecycleTask(api, 'restore'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'skipped', attempts: 2 });
    expect(state.items[0].reason).toBe('Not archived.');
  });
});
