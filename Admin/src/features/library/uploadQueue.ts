import type { Asset } from '../../api/client';

export type QueueStatus = 'queued' | 'uploading' | 'done' | 'failed' | 'cancelled';

export interface UploadItemState {
  status: QueueStatus;
  progress: number;
  attempts: number;
  error?: string;
  asset?: Asset;
}

export interface UploadQueueOptions<T extends { id: string }> {
  upload: (item: T, signal: AbortSignal, onProgress: (percent: number) => void) => Promise<Asset>;
  signal?: AbortSignal;
  concurrency?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  onUpdate?: (id: string, state: UploadItemState) => void;
}

export function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Aborted', 'AbortError');
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function defaultSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function retryable(error: unknown): boolean {
  const status = (error as { status?: unknown }).status;
  const code = (error as { code?: unknown }).code;
  return status === 503 || status === 0 || (status === 409 && code === 'IN_PROGRESS');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Upload failed.';
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(abortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      error => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export async function runUploadQueue<T extends { id: string }>(
  items: T[],
  options: UploadQueueOptions<T>,
): Promise<Map<string, UploadItemState>> {
  const concurrency = Math.max(1, options.concurrency ?? 2);
  const maxAttempts = Math.max(1, options.maxAttempts ?? 5);
  const baseDelayMs = options.baseDelayMs ?? 400;
  const maxDelayMs = options.maxDelayMs ?? 8000;
  const sleep = options.sleep ?? defaultSleep;
  const states = new Map<string, UploadItemState>();
  for (const item of items) states.set(item.id, { status: 'queued', progress: 0, attempts: 0 });
  const emit = (id: string) => options.onUpdate?.(id, { ...states.get(id)! });
  for (const item of items) emit(item.id);

  const external = options.signal;
  let cancelled = external?.aborted ?? false;
  const cancelQueued = () => {
    for (const item of items) {
      const state = states.get(item.id);
      if (state?.status === 'queued') {
        states.set(item.id, { ...state, status: 'cancelled' });
        emit(item.id);
      }
    }
  };
  const onExternalAbort = () => {
    cancelled = true;
    cancelQueued();
  };
  if (external && !external.aborted) external.addEventListener('abort', onExternalAbort, { once: true });
  if (cancelled) {
    setTimeout(() => {}, 0);
    cancelQueued();
    return states;
  }

  let next = 0;
  async function processItem(item: T): Promise<void> {
    let attempt = 0;
    let lastProgress = 0;
    while (true) {
      if (cancelled || external?.aborted) {
        states.set(item.id, { status: 'cancelled', progress: lastProgress, attempts: attempt });
        emit(item.id);
        return;
      }
      attempt++;
      lastProgress = 0;
      states.set(item.id, { status: 'uploading', progress: 0, attempts: attempt });
      emit(item.id);
      const controller = new AbortController();
      const onAbort = () => controller.abort();
      external?.addEventListener('abort', onAbort, { once: true });
      let asset: Asset;
      try {
        asset = await raceAbort(
          options.upload(item, controller.signal, percent => {
            if (controller.signal.aborted || cancelled) return;
            const value = Math.max(0, Math.min(100, Math.round(percent)));
            lastProgress = value;
            states.set(item.id, { status: 'uploading', progress: value, attempts: attempt });
            emit(item.id);
          }),
          controller.signal,
        );
      } catch (error) {
        external?.removeEventListener('abort', onAbort);
        if (cancelled || external?.aborted || controller.signal.aborted) {
          states.set(item.id, { status: 'cancelled', progress: lastProgress, attempts: attempt });
          emit(item.id);
          return;
        }
        if (!retryable(error) || attempt >= maxAttempts) {
          states.set(item.id, { status: 'failed', progress: lastProgress, attempts: attempt, error: errorMessage(error) });
          emit(item.id);
          return;
        }
        const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
        try {
          await sleep(delay, external);
        } catch {
          states.set(item.id, { status: 'cancelled', progress: lastProgress, attempts: attempt });
          emit(item.id);
          return;
        }
        continue;
      }
      external?.removeEventListener('abort', onAbort);
      if (cancelled || external?.aborted) {
        states.set(item.id, { status: 'cancelled', progress: 100, attempts: attempt });
        emit(item.id);
        return;
      }
      states.set(item.id, { status: 'done', progress: 100, attempts: attempt, asset });
      emit(item.id);
      return;
    }
  }

  async function worker(): Promise<void> {
    while (!cancelled) {
      const index = next++;
      if (index >= items.length) return;
      await processItem(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  external?.removeEventListener('abort', onExternalAbort);
  cancelQueued();
  return states;
}
