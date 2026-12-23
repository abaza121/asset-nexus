import { ApiError } from '../../api/client';

export type LifecycleAction = 'archive' | 'restore' | 'delete' | 'capture';

export function lifecycleErrorMessage(error: unknown, action: LifecycleAction): string {
  if (!(error instanceof ApiError)) return error instanceof Error ? error.message : 'The request failed.';
  if (error.status === 503 || error.code === 'BUSY') {
    return action === 'delete'
      ? 'The server is busy or the stored files are in use. Close programs using them and retry; the same delete request will be reused.'
      : 'The server is busy. Retry in a moment; the same request will be reused.';
  }
  switch (error.code) {
    case 'ARCHIVED':
      return 'This asset is archived. Restore it before requesting changes.';
    case 'NOT_ARCHIVED':
      return 'Archive the asset before deleting it permanently.';
    case 'NOT_DELETABLE':
      return 'Only uploaded assets can be deleted permanently. Scanned files stay in the library folder.';
    case 'DELETE_PENDING':
      return action === 'delete'
        ? 'A permanent delete of this asset is already pending. Retry to finish it.'
        : 'A permanent delete of this asset has already started. Restore is unavailable until it finishes.';
    case 'IN_PROGRESS':
      return 'The earlier request is still running on the server. Retry in a moment.';
    default:
      return error.message;
  }
}

export function shouldReuseIntentKey(error: unknown): boolean {
  if (error && typeof error === 'object' && (error as { definitive?: unknown }).definitive === true) return false;
  if (!(error instanceof ApiError)) return true;
  if (error.status === 503 || error.status === 0 || error.code === 'BUSY') return true;
  return error.status === 409 && error.code === 'IN_PROGRESS';
}

export interface IntentKeyStore {
  keyFor(action: string, assetId: string): string;
  settle(action: string, assetId: string, error?: unknown): void;
  rotate(action: string, assetId: string): void;
  clear(): void;
}

export function createIntentKeyStore(randomUUID: () => string = () => crypto.randomUUID()): IntentKeyStore {
  const keys = new Map<string, string>();
  const idFor = (action: string, assetId: string) => action + ':' + assetId;
  return {
    keyFor(action, assetId) {
      const id = idFor(action, assetId);
      let key = keys.get(id);
      if (!key) {
        key = randomUUID();
        keys.set(id, key);
      }
      return key;
    },
    settle(action, assetId, error) {
      if (error === undefined || !shouldReuseIntentKey(error)) keys.delete(idFor(action, assetId));
    },
    rotate(action, assetId) {
      keys.delete(idFor(action, assetId));
    },
    clear() {
      keys.clear();
    },
  };
}

export const lifecycleKeys = createIntentKeyStore();

export function formatArchivedAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
