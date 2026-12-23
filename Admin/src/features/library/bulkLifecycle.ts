import { ApiError, type Asset } from '../../api/client';
import { lifecycleErrorMessage, shouldReuseIntentKey } from './assetLifecycle';
import { BulkDefinitiveError, type BulkTask } from './bulkRunner';
import { abortError } from './queueUtils';

export interface LifecycleTaskApi {
  asset(id: string, signal: AbortSignal): Promise<Asset>;
  archiveAsset(id: string, key: string): Promise<Asset>;
  restoreAsset(id: string, key: string): Promise<Asset>;
}

export type LifecycleBulkAction = 'archive' | 'restore';

export function createLifecycleTask(api: LifecycleTaskApi, action: LifecycleBulkAction): BulkTask {
  return async (item, context) => {
    const signal = context.signal;
    let asset: Asset;
    try {
      asset = await api.asset(item.id, signal);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { status: 'skipped', reason: 'Asset was deleted or no longer exists.' };
      if (shouldReuseIntentKey(error)) throw error;
      throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the asset.');
    }
    if (action === 'archive' && asset.archivedAt) {
      if (context.attempt > 1) {
        return { status: 'succeeded', reason: 'Already archived on retry; the earlier uncertain attempt was applied.' };
      }
      return { status: 'skipped', reason: 'Already archived.' };
    }
    if (action === 'restore' && !asset.archivedAt) {
      if (context.attempt > 1) {
        return { status: 'succeeded', reason: 'Already restored on retry; the earlier uncertain attempt was applied.' };
      }
      return { status: 'skipped', reason: 'Not archived.' };
    }
    if (context.signal.aborted) throw abortError();
    try {
      if (action === 'archive') await context.commit(() => api.archiveAsset(asset.id, context.key));
      else await context.commit(() => api.restoreAsset(asset.id, context.key));
    } catch (error) {
      if (shouldReuseIntentKey(error) && !(error instanceof BulkDefinitiveError)) throw error;
      throw new BulkDefinitiveError(lifecycleErrorMessage(error, action));
    }
    return {
      status: 'succeeded',
      reason: action === 'archive' ? asset.name + ' archived.' : asset.name + ' restored to the library.',
    };
  };
}
