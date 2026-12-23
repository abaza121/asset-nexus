import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/api/client';
import {
  createIntentKeyStore,
  lifecycleErrorMessage,
  shouldReuseIntentKey,
} from '../src/features/library/assetLifecycle';

describe('lifecycleErrorMessage', () => {
  it('gives clear text for every server lifecycle refusal and busy state', () => {
    expect(lifecycleErrorMessage(new ApiError(409, 'ARCHIVED', 'The asset is archived.'), 'capture')).toMatch(/archived/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'ARCHIVED', 'The asset is archived.'), 'capture')).toMatch(/restore/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'NOT_ARCHIVED', 'Archive the asset before deleting it.'), 'delete')).toMatch(/archive.*before deleting/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'NOT_DELETABLE', 'Only files stored by an upload can be deleted.'), 'delete')).toMatch(/uploaded/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'NOT_DELETABLE', 'Only files stored by an upload can be deleted.'), 'delete')).toMatch(/scanned/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'DELETE_PENDING', 'A permanent delete of this asset has started.'), 'restore')).toMatch(/permanent delete/i);
    expect(lifecycleErrorMessage(new ApiError(409, 'DELETE_PENDING', 'A permanent delete of this asset has started.'), 'delete')).toMatch(/pending/i);
    expect(lifecycleErrorMessage(new ApiError(503, 'BUSY', 'Stored files could not be removed.'), 'delete')).toMatch(/busy|in use/i);
    expect(lifecycleErrorMessage(new ApiError(503, 'SERVICE_UNAVAILABLE', 'Server unavailable.'), 'archive')).toMatch(/busy/i);
    expect(lifecycleErrorMessage(new Error('Network down.'), 'restore')).toBe('Network down.');
  });
});

describe('shouldReuseIntentKey', () => {
  it('reuses the key for busy, network and in-progress outcomes but rotates on definitive refusals', () => {
    expect(shouldReuseIntentKey(new ApiError(503, 'BUSY', 'busy'))).toBe(true);
    expect(shouldReuseIntentKey(new ApiError(503, 'SERVICE_UNAVAILABLE', 'busy'))).toBe(true);
    expect(shouldReuseIntentKey(new ApiError(0, 'UNKNOWN_OUTCOME', 'uncertain'))).toBe(true);
    expect(shouldReuseIntentKey(new ApiError(409, 'IN_PROGRESS', 'pending'))).toBe(true);
    expect(shouldReuseIntentKey(new TypeError('Failed to fetch'))).toBe(true);
    for (const code of ['ARCHIVED', 'NOT_ARCHIVED', 'NOT_DELETABLE', 'DELETE_PENDING']) {
      expect(shouldReuseIntentKey(new ApiError(409, code, code)), code).toBe(false);
    }
    expect(shouldReuseIntentKey(new ApiError(422, 'VALIDATION_ERROR', 'bad'))).toBe(false);
  });
});

describe('createIntentKeyStore', () => {
  it('keeps one key per action and asset and rotates after success or a definitive refusal', () => {
    let next = 0;
    const store = createIntentKeyStore(() => 'key-' + ++next);
    const first = store.keyFor('delete', 'asset-a');
    expect(store.keyFor('delete', 'asset-a')).toBe(first);
    expect(store.keyFor('archive', 'asset-a')).not.toBe(first);
    expect(store.keyFor('delete', 'asset-b')).not.toBe(first);
    store.settle('delete', 'asset-a', new ApiError(503, 'BUSY', 'busy'));
    expect(store.keyFor('delete', 'asset-a')).toBe(first);
    store.settle('delete', 'asset-a', new ApiError(409, 'DELETE_PENDING', 'pending'));
    expect(store.keyFor('delete', 'asset-a')).not.toBe(first);
    const rotated = store.keyFor('delete', 'asset-a');
    store.settle('delete', 'asset-a');
    expect(store.keyFor('delete', 'asset-a')).not.toBe(rotated);
  });
});
