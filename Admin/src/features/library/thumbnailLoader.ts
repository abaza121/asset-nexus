export interface ThumbnailLoaderOptions {
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  concurrency?: number;
  retryDelaysMs?: number[];
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface ThumbnailLoader {
  load(url: string, signal?: AbortSignal): Promise<Blob>;
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Aborted', 'AbortError');
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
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

interface Waiter {
  resolve: (release: () => void) => void;
  reject: (error: unknown) => void;
  signal: AbortSignal;
  onAbort: () => void;
}

export function createThumbnailLoader(options: ThumbnailLoaderOptions = {}): ThumbnailLoader {
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const limit = Math.max(1, options.concurrency ?? 6);
  const retryDelays = options.retryDelaysMs ?? [400, 800];
  const sleep = options.sleep ?? defaultSleep;
  const queue: Waiter[] = [];
  let active = 0;

  function pump(): void {
    while (active < limit && queue.length > 0) {
      const waiter = queue.shift()!;
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      if (waiter.signal.aborted) {
        waiter.reject(abortError());
        continue;
      }
      active++;
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        active--;
        pump();
      };
      waiter.resolve(release);
    }
  }

  function acquire(signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const waiter: Waiter = {
        resolve,
        reject,
        signal,
        onAbort: () => {
          const index = queue.indexOf(waiter);
          if (index >= 0) queue.splice(index, 1);
          reject(abortError());
        },
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
      queue.push(waiter);
      pump();
    });
  }

  async function attempt(url: string, signal: AbortSignal): Promise<Blob> {
    const release = await acquire(signal);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) controller.abort();
    try {
      const work = (async () => {
        const response = await fetchImpl(url, { signal: controller.signal });
        if (!response.ok) throw new Error('Thumbnail request failed with status ' + response.status + '.');
        return await response.blob();
      })();
      return await raceAbort(work, controller.signal);
    } finally {
      signal.removeEventListener('abort', onAbort);
      release();
    }
  }

  async function load(url: string, signal?: AbortSignal): Promise<Blob> {
    const activeSignal = signal ?? new AbortController().signal;
    for (let index = 0; ; index++) {
      if (activeSignal.aborted) throw abortError();
      try {
        return await attempt(url, activeSignal);
      } catch (error) {
        if (activeSignal.aborted) throw abortError();
        if (index >= retryDelays.length) throw error;
        await sleep(retryDelays[index], activeSignal);
      }
    }
  }

  return { load };
}

export const thumbnailLoader = createThumbnailLoader({
  fetchImpl: (input, init) =>
    fetch(input, {
      ...init,
      cache: 'no-store',
      headers: { ...(init?.headers as Record<string, string> | undefined), 'X-Asset-Nexus-Thumbnail': '1' },
    }),
});
