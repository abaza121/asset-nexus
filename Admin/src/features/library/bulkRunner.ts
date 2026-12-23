import type { IntentKeyStore } from './assetLifecycle';
import { createIntentKeyStore, shouldReuseIntentKey } from './assetLifecycle';
import { abortError, defaultSleep, raceAbort } from './queueUtils';

export class BulkDefinitiveError extends Error {
  readonly definitive = true;
  constructor(message: string) {
    super(message);
    this.name = 'BulkDefinitiveError';
  }
}

export interface BulkItemRef {
  id: string;
  name: string;
}

export type BulkItemStatus = 'queued' | 'running' | 'succeeded' | 'skipped' | 'failed' | 'cancelled';

export interface BulkItemResult {
  id: string;
  name: string;
  status: BulkItemStatus;
  reason?: string;
  attempts: number;
}

export interface BulkRunCounts {
  total: number;
  queued: number;
  running: number;
  succeeded: number;
  skipped: number;
  failed: number;
  cancelled: number;
}

export interface BulkRunState {
  items: BulkItemResult[];
  counts: BulkRunCounts;
}

export interface BulkTaskContext {
  action: string;
  assetId: string;
  signal: AbortSignal;
  readonly attempt: number;
  readonly key: string;
  rotateKey(): void;
  sleep(ms: number): Promise<void>;
}

export type BulkOutcome = { status: 'succeeded'; reason?: string } | { status: 'skipped'; reason: string };

export type BulkTask<T extends BulkItemRef = BulkItemRef> = (item: T, context: BulkTaskContext) => Promise<BulkOutcome>;

export interface BulkRunOptions<T extends BulkItemRef = BulkItemRef> {
  action: string;
  items: T[];
  task: BulkTask<T>;
  keys?: IntentKeyStore;
  concurrency?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  signal?: AbortSignal;
  describeError?: (error: unknown) => string;
  onUpdate?: (state: BulkRunState) => void;
}

export const bulkIntentKeys: IntentKeyStore = createIntentKeyStore();

export function countBulkItems(items: BulkItemResult[]): BulkRunCounts {
  const counts: BulkRunCounts = { total: items.length, queued: 0, running: 0, succeeded: 0, skipped: 0, failed: 0, cancelled: 0 };
  for (const item of items) counts[item.status]++;
  return counts;
}

export function mergeBulkResults(previous: BulkItemResult[], update: BulkItemResult[]): BulkItemResult[] {
  const byId = new Map(update.map(item => [item.id, item]));
  const merged = previous.map(item => {
    const next = byId.get(item.id);
    if (!next) return item;
    byId.delete(item.id);
    return next;
  });
  for (const item of update) if (byId.has(item.id)) merged.push(item);
  return merged;
}

function defaultDescribeError(error: unknown): string {
  return error instanceof Error ? error.message : 'Action failed.';
}

export async function runBulkTasks<T extends BulkItemRef = BulkItemRef>(options: BulkRunOptions<T>): Promise<BulkRunState> {
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 3);
  const baseDelayMs = options.baseDelayMs ?? 400;
  const maxDelayMs = options.maxDelayMs ?? 8000;
  const sleep = options.sleep ?? defaultSleep;
  const describeError = options.describeError ?? defaultDescribeError;
  const keys = options.keys ?? bulkIntentKeys;
  const order = options.items.map(item => ({ id: item.id, name: item.name }));
  const results = new Map<string, BulkItemResult>(
    order.map(item => [item.id, { id: item.id, name: item.name, status: 'queued' as const, attempts: 0 }]),
  );
  const snapshot = (): BulkRunState => {
    const items = order.map(item => ({ ...results.get(item.id)! }));
    return { items, counts: countBulkItems(items) };
  };
  const emit = () => options.onUpdate?.(snapshot());

  const external = options.signal;
  let cancelled = external?.aborted ?? false;
  const cancelQueued = () => {
    for (const item of order) {
      const result = results.get(item.id);
      if (result?.status === 'queued') {
        results.set(item.id, { ...result, status: 'cancelled', reason: 'Cancelled.' });
      }
    }
  };
  const onExternalAbort = () => {
    cancelled = true;
    cancelQueued();
    emit();
  };
  if (external && !external.aborted) external.addEventListener('abort', onExternalAbort, { once: true });
  if (cancelled) {
    cancelQueued();
    emit();
    return snapshot();
  }
  emit();

  const update = (id: string, patch: Partial<BulkItemResult>) => {
    const current = results.get(id)!;
    results.set(id, { ...current, ...patch });
    emit();
  };

  let next = 0;
  async function processItem(item: T): Promise<void> {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (cancelled || external?.aborted) controller.abort();
    external?.addEventListener('abort', onAbort, { once: true });
    let attempt = 0;
    let key = keys.keyFor(options.action, item.id);
    const context: BulkTaskContext = {
      action: options.action,
      assetId: item.id,
      signal: controller.signal,
      get attempt() {
        return attempt;
      },
      get key() {
        return key;
      },
      rotateKey() {
        keys.rotate(options.action, item.id);
        key = keys.keyFor(options.action, item.id);
      },
      sleep: ms => sleep(ms, controller.signal),
    };
    try {
      while (true) {
        if (cancelled || external?.aborted || controller.signal.aborted) {
          keys.settle(options.action, item.id, abortError());
          update(item.id, { status: 'cancelled', reason: 'Cancelled.' });
          return;
        }
        attempt++;
        update(item.id, { status: 'running', attempts: attempt, reason: undefined });
        try {
          const outcome = await raceAbort(options.task(item, context), controller.signal);
          if (cancelled || external?.aborted || controller.signal.aborted) {
            keys.settle(options.action, item.id, abortError());
            update(item.id, { status: 'cancelled', reason: 'Cancelled.' });
            return;
          }
          if (outcome.status === 'skipped') {
            keys.settle(options.action, item.id);
            update(item.id, { status: 'skipped', reason: outcome.reason });
            return;
          }
          keys.settle(options.action, item.id);
          update(item.id, { status: 'succeeded', reason: outcome.reason });
          return;
        } catch (error) {
          if (cancelled || external?.aborted || controller.signal.aborted) {
            keys.settle(options.action, item.id, error);
            update(item.id, { status: 'cancelled', reason: 'Cancelled.' });
            return;
          }
          if (shouldReuseIntentKey(error) && attempt < maxAttempts) {
            const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
            try {
              await sleep(delay, controller.signal);
            } catch {
              keys.settle(options.action, item.id, error);
              update(item.id, { status: 'cancelled', reason: 'Cancelled.' });
              return;
            }
            continue;
          }
          keys.settle(options.action, item.id, error);
          update(item.id, { status: 'failed', reason: describeError(error) });
          return;
        }
      }
    } finally {
      external?.removeEventListener('abort', onAbort);
    }
  }

  async function worker(): Promise<void> {
    while (!cancelled) {
      const index = next++;
      if (index >= options.items.length) return;
      await processItem(options.items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, options.items.length) }, () => worker()));
  external?.removeEventListener('abort', onExternalAbort);
  cancelQueued();
  emit();
  return snapshot();
}
