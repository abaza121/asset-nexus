import type { IntentKeyStore } from './assetLifecycle';
import { createIntentKeyStore, shouldReuseIntentKey } from './assetLifecycle';
import { abortError, defaultSleep } from './queueUtils';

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
  readonly commitSent: boolean;
  rotateKey(): void;
  sleep(ms: number): Promise<void>;
  setNote(note: string | undefined): void;
  commit<T>(operation: () => Promise<T>): Promise<T>;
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

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError';
}

function cancelledReason(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return message && message !== 'Aborted' && message !== 'Cancelled.' ? message : 'Cancelled.';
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
  const activeItems = new Map<string, { controller: AbortController; inCommit: number }>();
  const snapshot = (): BulkRunState => {
    const items = order.map(item => ({ ...results.get(item.id)! }));
    return { items, counts: countBulkItems(items) };
  };
  const emit = () => options.onUpdate?.(snapshot());
  const update = (id: string, patch: Partial<BulkItemResult>) => {
    const current = results.get(id)!;
    results.set(id, { ...current, ...patch });
    emit();
  };

  const external = options.signal;
  let cancelled = external?.aborted ?? false;
  const cancelQueued = () => {
    for (const item of order) {
      const result = results.get(item.id);
      if (result?.status === 'queued') results.set(item.id, { ...result, status: 'cancelled', reason: 'Cancelled.' });
    }
  };
  const onExternalAbort = () => {
    cancelled = true;
    cancelQueued();
    for (const [id, active] of activeItems) {
      active.controller.abort();
      if (active.inCommit > 0) {
        const current = results.get(id);
        if (current?.status === 'running') results.set(id, { ...current, reason: 'Cancelling…' });
      }
    }
    emit();
  };
  if (external && !external.aborted) external.addEventListener('abort', onExternalAbort, { once: true });
  if (cancelled) {
    cancelQueued();
    emit();
    return snapshot();
  }
  emit();

  let next = 0;
  async function processItem(item: T): Promise<void> {
    const controller = new AbortController();
    const active = { controller, inCommit: 0 };
    activeItems.set(item.id, active);
    let attempt = 0;
    let key = keys.keyFor(options.action, item.id);
    let changeSent = false;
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
      get commitSent() {
        return changeSent;
      },
      rotateKey() {
        keys.rotate(options.action, item.id);
        key = keys.keyFor(options.action, item.id);
      },
      sleep: ms => sleep(ms, controller.signal),
      setNote(note) {
        const current = results.get(item.id);
        if (current?.status === 'running' && current.reason !== note) update(item.id, { reason: note });
      },
      async commit<X>(operation: () => Promise<X>): Promise<X> {
        if (controller.signal.aborted) throw abortError();
        changeSent = true;
        active.inCommit++;
        try {
          return await operation();
        } finally {
          active.inCommit--;
        }
      },
    };
    try {
      while (true) {
        if (cancelled || external?.aborted || controller.signal.aborted) {
          keys.rotate(options.action, item.id);
          update(item.id, { status: 'cancelled', reason: 'Cancelled.' });
          return;
        }
        attempt++;
        update(item.id, { status: 'running', attempts: attempt, reason: undefined });
        try {
          const outcome = await options.task(item, context);
          if (outcome.status === 'skipped') {
            keys.settle(options.action, item.id);
            update(item.id, { status: 'skipped', reason: outcome.reason });
            return;
          }
          keys.settle(options.action, item.id);
          update(item.id, { status: 'succeeded', reason: outcome.reason });
          return;
        } catch (error) {
          if (isAbortError(error)) {
            keys.rotate(options.action, item.id);
            update(item.id, { status: 'cancelled', reason: cancelledReason(error) });
            return;
          }
          if (cancelled || external?.aborted || controller.signal.aborted) {
            keys.settle(options.action, item.id, error);
            update(item.id, { status: 'failed', reason: describeError(error) });
            return;
          }
          if (shouldReuseIntentKey(error) && attempt < maxAttempts) {
            const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
            try {
              await sleep(delay, controller.signal);
            } catch {
              keys.rotate(options.action, item.id);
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
      activeItems.delete(item.id);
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
