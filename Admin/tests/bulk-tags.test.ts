import { describe, expect, it } from 'vitest';
import { ApiError, type Annotation, type Asset } from '../src/api/client';
import { createIntentKeyStore } from '../src/features/library/assetLifecycle';
import { runBulkTasks } from '../src/features/library/bulkRunner';
import {
  computeTagChange,
  createTagTask,
  normalizeTagList,
  parseTagInput,
  type TagApi,
} from '../src/features/library/bulkTags';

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
function annotation(id: string, overrides: Partial<Annotation> = {}): Annotation {
  return {
    assetId: id,
    assetRevision: 'rev-' + id,
    version: 3,
    tags: ['wood', 'old'],
    description: 'Do not change',
    stale: false,
    ...overrides,
  };
}
const noSleep = async () => {};

describe('tag normalisation', () => {
  it('matches server NFKC, whitespace, case-insensitive de-duplication and limits', () => {
    expect(normalizeTagList(['  Wood  ', 'WOOD', 'ｗｏｏｄ', 'a   b'])).toEqual({ tags: ['Wood', 'a b'] });
    expect(normalizeTagList(['a\tb']).error).toMatch(/control/i);
    expect(normalizeTagList(['a'.repeat(64)])).toEqual({ tags: ['a'.repeat(64)] });
    expect(normalizeTagList(['a'.repeat(65)]).error).toMatch(/1 to 64/);
    expect(normalizeTagList(['   ']).error).toMatch(/1 to 64/);
    expect(normalizeTagList(['bad\u0001tag']).error).toMatch(/control/i);
    expect(normalizeTagList(Array.from({ length: 33 }, (_, index) => 'tag' + index)).error).toMatch(/32/);
    expect(parseTagInput('  wood, crate  ')).toEqual(['  wood', ' crate  ']);
    expect(parseTagInput('   ')).toEqual([]);
  });

  it('computes add and remove tag changes while preserving other tags and case', () => {
    expect(computeTagChange(['wood', 'crate'], ['new', 'shared'], 'add')).toEqual({
      status: 'changed',
      tags: ['wood', 'crate', 'new', 'shared'],
    });
    expect(computeTagChange(['wood', 'crate'], ['crate'], 'add')).toEqual({ status: 'skipped', reason: 'Nothing would change.' });
    const full = Array.from({ length: 32 }, (_, index) => 'tag' + index);
    expect(computeTagChange(full, ['extra'], 'add')).toEqual({
      status: 'skipped',
      reason: 'Adding these tags would exceed the 32-tag limit.',
    });
    expect(computeTagChange(['wood', 'crate', 'New'], ['CRATE'], 'remove')).toEqual({
      status: 'changed',
      tags: ['wood', 'New'],
    });
    expect(computeTagChange(['wood', 'crate'], ['missing'], 'remove')).toEqual({
      status: 'skipped',
      reason: 'Nothing would change; none of these tags are present.',
    });
  });
});

describe('createTagTask', () => {
  function fakeApi(overrides: { asset?: TagApi['asset']; assets?: Record<string, Asset>; annotations?: Record<string, Annotation>; saveAnnotation?: TagApi['saveAnnotation'] } = {}) {
    const saved: { id: string; payload: { assetRevision: string; expectedVersion: number; tags: string[]; description: string }; key: string }[] = [];
    const api: TagApi = {
      asset: overrides.asset ?? (async id => overrides.assets?.[id] ?? asset(id)),
      annotations: overrides.annotations
        ? async id => overrides.annotations![id] ?? annotation(id)
        : async id => annotation(id),
      saveAnnotation: overrides.saveAnnotation ?? (async (id, payload, key) => {
        saved.push({ id, payload, key });
        return annotation(id, { tags: payload.tags, version: payload.expectedVersion + 1 });
      }),
    };
    return { api, saved };
  }

  async function run(task: ReturnType<typeof createTagTask>, id = 'a', keys = createIntentKeyStore(() => 'k1'), maxAttempts = 2) {
    const state = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id, name: id + '.png' }],
      task,
      keys,
      maxAttempts,
      sleep: noSleep,
    });
    return state.items[0];
  }

  it('adds normalized tags while keeping descriptions and other tags exactly', async () => {
    const { api, saved } = fakeApi();
    const task = createTagTask(api, { mode: 'add', tags: normalizeTagList(['new', 'shared']).tags!, hasDraft: () => false });
    const result = await run(task);
    expect(result.status).toBe('succeeded');
    expect(saved).toHaveLength(1);
    expect(saved[0].payload).toEqual({
      assetRevision: 'rev-a',
      expectedVersion: 3,
      tags: ['wood', 'old', 'new', 'shared'],
      description: 'Do not change',
    });
    expect(saved[0].key).toBe('k1');
  });

  it('skips drafts, stale annotations, missing or unavailable assets and no-op or over-limit changes with reasons', async () => {
    const { api } = fakeApi();
    expect((await run(createTagTask(api, { mode: 'add', tags: ['new'], hasDraft: () => true }))).reason).toMatch(/unsaved annotation draft/i);
    const staleApi = fakeApi({ annotations: { a: annotation('a', { stale: true }) } }).api;
    expect((await run(createTagTask(staleApi, { mode: 'add', tags: ['new'], hasDraft: () => false }))).reason).toMatch(/stale/i);
    const missingApi = fakeApi({ asset: async () => { throw new ApiError(404, 'NOT_FOUND', 'Resource not found.'); } }).api;
    expect((await run(createTagTask(missingApi, { mode: 'add', tags: ['new'], hasDraft: () => false }))).reason).toMatch(/deleted|no longer exists/i);
    const unavailableApi = fakeApi({ assets: { a: asset('a', { available: false }) } }).api;
    expect((await run(createTagTask(unavailableApi, { mode: 'add', tags: ['new'], hasDraft: () => false }))).reason).toMatch(/unavailable/i);
    const existingApi = fakeApi({ annotations: { a: annotation('a', { tags: ['wood'] }) } }).api;
    expect((await run(createTagTask(existingApi, { mode: 'add', tags: ['wood'], hasDraft: () => false }))).reason).toMatch(/Nothing would change/);
    const full = Array.from({ length: 32 }, (_, index) => 'tag' + index);
    const fullApi = fakeApi({ annotations: { a: annotation('a', { tags: full }) } }).api;
    expect((await run(createTagTask(fullApi, { mode: 'add', tags: ['extra'], hasDraft: () => false }))).reason).toMatch(/32-tag/);
  });

  it('reports a version conflict as a failed asset without retrying, then lets a retry recompute with a new key', async () => {
    let version = 3;
    const tags = ['wood'];
    const saveKeys: string[] = [];
    let conflict = true;
    const api: TagApi = {
      asset: async id => asset(id),
      annotations: async id => annotation(id, { version, tags: [...tags] }),
      saveAnnotation: async (id, payload, key) => {
        saveKeys.push(key);
        if (conflict) {
          conflict = false;
          throw new ApiError(409, 'REVISION_CONFLICT', 'Asset revision or annotation version changed.');
        }
        version++;
        tags.splice(0, tags.length, ...payload.tags);
        return annotation(id, { version, tags: [...tags], description: payload.description });
      },
    };
    let next = 0;
    const store = createIntentKeyStore(() => 'key-' + ++next);
    const task = createTagTask(api, { mode: 'add', tags: ['bulk'], hasDraft: () => false });
    const first = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      keys: store,
      sleep: noSleep,
    });
    expect(first.items[0]).toMatchObject({ status: 'failed', attempts: 1 });
    expect(first.items[0].reason).toMatch(/Version conflict/i);
    expect(saveKeys).toHaveLength(1);
    const retry = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      keys: store,
      sleep: noSleep,
    });
    expect(retry.items[0].status).toBe('succeeded');
    expect(saveKeys).toHaveLength(2);
    expect(saveKeys[1]).not.toBe(saveKeys[0]);
    expect(tags).toEqual(['wood', 'bulk']);
  });

  it('reuses the same key and re-reads fresh state on an uncertain retry', async () => {
    let reads = 0;
    let saves = 0;
    const keys: string[] = [];
    const api: TagApi = {
      asset: async id => asset(id),
      annotations: async id => {
        reads++;
        return annotation(id, { tags: ['wood'] });
      },
      saveAnnotation: async (id, payload, key) => {
        saves++;
        keys.push(key);
        if (saves === 1) throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
        return annotation(id, { tags: payload.tags });
      },
    };
    const task = createTagTask(api, { mode: 'add', tags: ['new'], hasDraft: () => false });
    const state = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id: 'a', name: 'a.png' }],
      task,
      keys: createIntentKeyStore(() => 'same-key'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(reads).toBe(2);
    expect(saves).toBe(2);
    expect(keys).toEqual(['same-key', 'same-key']);
  });
});

describe('applied changes after a lost answer', () => {
  it('counts an applied add whose answer was lost as succeeded on retry', async () => {
    let storedTags = ['wood'];
    let saves = 0;
    const api: TagApi = {
      asset: async id => asset(id),
      annotations: async id => annotation(id, { tags: [...storedTags] }),
      saveAnnotation: async (id, payload) => {
        void id;
        saves++;
        storedTags = [...payload.tags];
        throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id: 'a', name: 'a.png' }],
      task: createTagTask(api, { mode: 'add', tags: ['new'], hasDraft: () => false }),
      keys: createIntentKeyStore(() => 'same-key'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(state.items[0].reason).toMatch(/already in place on retry/i);
    expect(saves).toBe(1);
    expect(storedTags).toEqual(['wood', 'new']);
  });

  it('counts an applied removal whose answer was lost as succeeded on retry', async () => {
    let storedTags = ['wood', 'crate'];
    let saves = 0;
    const api: TagApi = {
      asset: async id => asset(id),
      annotations: async id => annotation(id, { tags: [...storedTags] }),
      saveAnnotation: async (_id, payload) => {
        saves++;
        storedTags = [...payload.tags];
        throw new ApiError(0, 'UNKNOWN_OUTCOME', 'Outcome uncertain.');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-tag-remove',
      items: [{ id: 'a', name: 'a.png' }],
      task: createTagTask(api, { mode: 'remove', tags: ['crate'], hasDraft: () => false }),
      keys: createIntentKeyStore(() => 'same-key'),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'succeeded', attempts: 2 });
    expect(state.items[0].reason).toMatch(/already removed on retry/i);
    expect(saves).toBe(1);
    expect(storedTags).toEqual(['wood']);
  });
});


describe('read-only failures before any change is sent', () => {
  it('does not claim success when a retry sees externally applied tags without this run sending a change', async () => {
    let reads = 0;
    const api: TagApi = {
      asset: async id => asset(id),
      annotations: async id => {
        reads++;
        if (reads === 1) throw new ApiError(503, 'BUSY', 'Busy reading annotation.');
        return annotation(id, { tags: ['wood', 'new'] });
      },
      saveAnnotation: async () => {
        throw new Error('save should not be called');
      },
    };
    const state = await runBulkTasks({
      action: 'bulk-tag-add',
      items: [{ id: 'a', name: 'a.png' }],
      task: createTagTask(api, { mode: 'add', tags: ['new'], hasDraft: () => false }),
      sleep: noSleep,
    });
    expect(state.items[0]).toMatchObject({ status: 'skipped', attempts: 2 });
    expect(state.items[0].reason).toMatch(/Nothing would change/);
  });
});
