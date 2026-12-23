import type { FolderGroup } from './folderGrouping';

export interface LibraryMatch {
  id: string;
  name: string;
  archived: boolean;
}

export interface DuplicateInfo {
  library: LibraryMatch[];
  sameFolder: string[];
}

export interface LookupResponse {
  matches: { revision: string; assets: LibraryMatch[] }[];
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') return new DOMException('Aborted', 'AbortError');
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

function toHex(bytes: ArrayBuffer): string {
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export interface HashFile {
  path: string;
  file: { size: number; arrayBuffer(): Promise<ArrayBuffer> };
}

export interface HashOptions {
  onProgress?: (done: number, total: number, path: string) => void;
  signal?: AbortSignal;
  concurrency?: number;
  maxInFlightBytes?: number;
  progressIntervalMs?: number;
  now?: () => number;
  readFile?: (file: HashFile['file']) => Promise<ArrayBuffer>;
}

export async function hashFilesSequential(files: HashFile[], options: HashOptions = {}): Promise<Map<string, string>> {
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const maxInFlightBytes = Math.max(1, options.maxInFlightBytes ?? 16 * 1024 * 1024);
  const progressIntervalMs = options.progressIntervalMs ?? 100;
  const now = options.now ?? Date.now;
  const readFile = options.readFile ?? (file => file.arrayBuffer());
  const signal = options.signal;
  if (signal?.aborted) throw abortError();
  if (files.length === 0) return new Map();

  return new Promise<Map<string, string>>((resolve, reject) => {
    const results: (string | undefined)[] = new Array(files.length);
    let next = 0;
    let active = 0;
    let inFlightBytes = 0;
    let done = 0;
    let settled = false;
    let lastReported = -Infinity;

    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    function onAbort() {
      fail(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const report = (index: number) => {
      const timestamp = now();
      if (done === files.length || timestamp - lastReported >= progressIntervalMs) {
        lastReported = timestamp;
        options.onProgress?.(done, files.length, files[index].path);
      }
    };

    async function run(index: number, size: number): Promise<void> {
      try {
        const buffer = await readFile(files[index].file);
        if (settled || signal?.aborted) return;
        const digest = await crypto.subtle.digest('SHA-256', buffer);
        if (settled || signal?.aborted) return;
        results[index] = toHex(digest);
        done++;
        active--;
        inFlightBytes -= size;
        report(index);
        pump();
      } catch (error) {
        if (settled) return;
        active--;
        inFlightBytes -= size;
        fail(error);
      }
    }

    function pump(): void {
      if (settled) return;
      if (signal?.aborted) {
        fail(abortError());
        return;
      }
      while (active < concurrency && next < files.length) {
        const index = next;
        const size = files[index].file.size;
        if (size > maxInFlightBytes) {
          if (active > 0 || inFlightBytes > 0) break;
        } else if (inFlightBytes + size > maxInFlightBytes) {
          break;
        }
        next++;
        active++;
        inFlightBytes += size;
        void run(index, size);
      }
      if (done === files.length && active === 0) {
        settled = true;
        cleanup();
        const hashes = new Map<string, string>();
        files.forEach((item, index) => hashes.set(item.path, results[index]!));
        resolve(hashes);
      }
    }

    pump();
  });
}

export async function lookupInBatches(
  hashes: string[],
  lookup: (revisions: string[]) => Promise<LookupResponse>,
  options: { signal?: AbortSignal; batchSize?: number } = {},
): Promise<Map<string, LibraryMatch[]>> {
  const batchSize = Math.max(1, Math.min(200, options.batchSize ?? 200));
  const unique = [...new Set(hashes)];
  const result = new Map<string, LibraryMatch[]>();
  for (let index = 0; index < unique.length; index += batchSize) {
    if (options.signal?.aborted) throw abortError();
    const batch = unique.slice(index, index + batchSize);
    const response = await lookup(batch);
    if (options.signal?.aborted) throw abortError();
    for (const match of response.matches) {
      if (!result.has(match.revision)) result.set(match.revision, match.assets.map(asset => ({ ...asset })));
    }
  }
  return result;
}

export function groupDuplicates(
  groups: FolderGroup[],
  hashes: ReadonlyMap<string, string>,
  libraryMatches: ReadonlyMap<string, LibraryMatch[]>,
): Map<string, DuplicateInfo> {
  const sorted = groups.slice().sort((a, b) => {
    const lowerA = a.path.toLowerCase();
    const lowerB = b.path.toLowerCase();
    if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
  const seenByHash = new Map<string, string[]>();
  const result = new Map<string, DuplicateInfo>();
  for (const group of sorted) {
    const hash = hashes.get(group.path);
    const library = hash ? (libraryMatches.get(hash) ?? []).map(asset => ({ ...asset })) : [];
    const earlier = hash ? (seenByHash.get(hash) ?? []) : [];
    const sameFolder = hash ? earlier.slice() : [];
    if (hash) seenByHash.set(hash, [...earlier, group.path]);
    result.set(group.id, { library, sameFolder });
  }
  return result;
}
