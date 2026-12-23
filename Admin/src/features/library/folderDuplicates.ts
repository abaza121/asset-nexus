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

export async function hashFilesSequential(
  files: { path: string; file: File }[],
  options: { onProgress?: (done: number, total: number, path: string) => void; signal?: AbortSignal } = {},
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  const total = files.length;
  for (let index = 0; index < total; index++) {
    if (options.signal?.aborted) throw abortError();
    const current = files[index];
    const buffer = await current.file.arrayBuffer();
    if (options.signal?.aborted) throw abortError();
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    if (options.signal?.aborted) throw abortError();
    hashes.set(current.path, toHex(digest));
    options.onProgress?.(index + 1, total, current.path);
  }
  return hashes;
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
