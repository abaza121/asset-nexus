import { describe, expect, it } from 'vitest';
import {
  groupDuplicates,
  hashFilesSequential,
  lookupInBatches,
  type LibraryMatch,
} from '../src/features/library/folderDuplicates';
import { buildFolderPlan, type FolderEntry } from '../src/features/library/folderGrouping';

function entry(path: string, content: string): FolderEntry {
  return { path, file: new File([content], path.split('/').pop()!) };
}

function bytesOf(text: string) {
  return new TextEncoder().encode(text).buffer;
}

function fakeFile(path: string, size: number, read: () => Promise<ArrayBuffer>) {
  return { path, file: { size, arrayBuffer: read } };
}

describe('hashFilesSequential', () => {
  it('hashes deterministically regardless of completion order and throttles progress to about ten per second plus the final value', async () => {
    const files = [entry('a.png', 'hello'), entry('b.png', 'world')];
    const progress: { done: number; path: string }[] = [];
    const hashes = await hashFilesSequential(files, { onProgress: (done, _total, path) => progress.push({ done, path }) });
    expect([...hashes.entries()]).toEqual([
      ['a.png', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'],
      ['b.png', '486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7'],
    ]);
    expect(progress[progress.length - 1].done).toBe(2);

    const orderFiles = Array.from({ length: 8 }, (_, index) =>
      fakeFile('file-' + index + '.bin', 4, async () => {
        await new Promise(resolve => setTimeout(resolve, (8 - index) * 2));
        return bytesOf('content-' + index);
      }),
    );
    const ordered = await hashFilesSequential(orderFiles);
    expect([...ordered.keys()]).toEqual(orderFiles.map(item => item.path));
    expect(ordered.get('file-0.bin')).toMatch(/^[a-f0-9]{64}$/);
    expect(ordered.get('file-7.bin')).toMatch(/^[a-f0-9]{64}$/);
    expect(ordered.get('file-0.bin')).not.toBe(ordered.get('file-1.bin'));

    let now = 0;
    let reports = 0;
    let lastDone = 0;
    let finalDone = 0;
    const throttled = Array.from({ length: 60 }, (_, index) =>
      fakeFile('throttle-' + index + '.bin', 1, async () => {
        now += 5;
        return bytesOf('x');
      }),
    );
    await hashFilesSequential(throttled, {
      now: () => now,
      progressIntervalMs: 100,
      onProgress: done => {
        reports++;
        expect(done).toBeGreaterThanOrEqual(lastDone);
        lastDone = done;
        finalDone = done;
      },
    });
    expect(finalDone).toBe(60);
    expect(reports).toBeLessThanOrEqual(Math.ceil(now / 100) + 2);
    expect(reports).toBeLessThan(60);
  });

  it('bounds bytes in flight and runs a large file alone', async () => {
    const pending: (() => void)[] = [];
    let active = 0;
    let maxActive = 0;
    let inFlightBytes = 0;
    let maxBytes = 0;
    let largeAlone = true;
    const started: string[] = [];
    const files = [4, 4, 4, 20, 2].map((size, index) =>
      fakeFile('size-' + index, size, () => new Promise<ArrayBuffer>(resolve => {
        started.push('size-' + index);
        active++;
        maxActive = Math.max(maxActive, active);
        inFlightBytes += size;
        if (size > 8) {
          if (active !== 1 || inFlightBytes !== size) largeAlone = false;
        } else {
          maxBytes = Math.max(maxBytes, inFlightBytes);
        }
        pending.push(() => {
          active--;
          inFlightBytes -= size;
          resolve(new ArrayBuffer(size));
        });
      })),
    );
    const running = hashFilesSequential(files, { concurrency: 3, maxInFlightBytes: 8 });
    const waitFor = async (predicate: () => boolean, label: string) => {
      for (let attempt = 0; attempt < 200; attempt++) {
        if (predicate()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('Timed out waiting for ' + label);
    };
    await waitFor(() => started.length === 2, 'first two small files');
    expect(started).toEqual(['size-0', 'size-1']);
    expect(maxBytes).toBeLessThanOrEqual(8);
    pending.shift()!();
    await waitFor(() => started.length === 3, 'third small file');
    expect(started).toEqual(['size-0', 'size-1', 'size-2']);
    expect(maxBytes).toBeLessThanOrEqual(8);
    pending.shift()!();
    await waitFor(() => pending.length === 1, 'two small completions');
    pending.shift()!();
    await waitFor(() => started.length === 4 && active === 1, 'large file alone');
    expect(started[3]).toBe('size-3');
    expect(largeAlone).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(3);
    pending.shift()!();
    await waitFor(() => started.length === 5, 'final file after large');
    expect(started[4]).toBe('size-4');
    pending.shift()!();
    const hashes = await running;
    expect([...hashes.keys()]).toEqual(files.map(item => item.path));
    expect(maxBytes).toBeLessThanOrEqual(8);
    expect(largeAlone).toBe(true);
  });

  it('cancels promptly and stops starting new reads and hashes', async () => {
    const controller = new AbortController();
    const resolvers: (() => void)[] = [];
    const started: string[] = [];
    const files = Array.from({ length: 8 }, (_, index) =>
      fakeFile('cancel-' + index, 1, () => new Promise<ArrayBuffer>(resolve => {
        started.push('cancel-' + index);
        resolvers.push(() => resolve(bytesOf('x')));
      })),
    );
    const running = hashFilesSequential(files, { signal: controller.signal, concurrency: 2 });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toEqual(['cancel-0', 'cancel-1']);
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
    expect(started).toEqual(['cancel-0', 'cancel-1']);
    for (const resolve of resolvers) resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toEqual(['cancel-0', 'cancel-1']);
  });

  it('propagates a read error and stops scheduling after it', async () => {
    const started: string[] = [];
    const files = Array.from({ length: 5 }, (_, index) =>
      fakeFile('error-' + index, 1, async () => {
        started.push('error-' + index);
        if (index === 1) throw new Error('Read failed for error-1.');
        return bytesOf('x');
      }),
    );
    await expect(hashFilesSequential(files, { concurrency: 1 })).rejects.toThrow('Read failed for error-1.');
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(started).toEqual(['error-0', 'error-1']);
  });
});

describe('lookupInBatches', () => {
  it('deduplicates hashes and sends at most 200 per lookup call', async () => {
    const hashes = Array.from({ length: 401 }, (_, index) => index.toString(16).padStart(64, '0'));
    hashes.push(hashes[0]);
    const calls: string[][] = [];
    const matches = await lookupInBatches(
      hashes,
      async revisions => {
        calls.push(revisions);
        return {
          matches: revisions
            .filter((_, index) => index % 100 === 0)
            .map(revision => ({ revision, assets: [{ id: '00000000-0000-4000-8000-000000000001', name: revision.slice(0, 4), archived: false }] })),
        };
      },
    );
    expect(calls.map(call => call.length)).toEqual([200, 200, 1]);
    expect(new Set(calls.flat()).size).toBe(401);
    expect(matches.size).toBe(5);
    expect(matches.get(hashes[0])?.[0].name).toBe('0000');
  });

  it('stops between batches when cancelled', async () => {
    const controller = new AbortController();
    const hashes = Array.from({ length: 401 }, (_, index) => index.toString(16).padStart(64, '0'));
    let calls = 0;
    await expect(
      lookupInBatches(
        hashes,
        async () => {
          calls++;
          controller.abort();
          return { matches: [] };
        },
        { signal: controller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toBe(1);
  });
});

describe('groupDuplicates', () => {
  it('flags library matches including archived assets and same-folder repeats', async () => {
    const plan = await buildFolderPlan([
      entry('a.png', 'same'),
      entry('b.png', 'same'),
      entry('c.png', 'unique'),
      entry('d.png', 'archived-copy'),
    ]);
    const { leftoverAssetGroups } = await import('../src/features/library/folderGrouping');
    const groups = leftoverAssetGroups(plan, plan.modelGroups);
    expect(groups.map(group => group.path)).toEqual(['a.png', 'b.png', 'c.png', 'd.png']);
    const hashes = new Map([
      ['a.png', 'aa'],
      ['b.png', 'aa'],
      ['c.png', 'cc'],
      ['d.png', 'dd'],
    ]);
    const library: Map<string, LibraryMatch[]> = new Map([
      ['dd', [{ id: '00000000-0000-4000-8000-000000000001', name: 'old.png', archived: true }]],
    ]);
    const duplicates = groupDuplicates(groups, hashes, library);
    expect(duplicates.get(groups[0].id)?.library).toEqual([]);
    expect(duplicates.get(groups[0].id)?.sameFolder).toEqual([]);
    expect(duplicates.get(groups[1].id)?.sameFolder).toEqual(['a.png']);
    expect(duplicates.get(groups[2].id)).toEqual({ library: [], sameFolder: [] });
    expect(duplicates.get(groups[3].id)?.library).toEqual([
      { id: '00000000-0000-4000-8000-000000000001', name: 'old.png', archived: true },
    ]);
  });
});
