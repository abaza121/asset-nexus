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

describe('hashFilesSequential', () => {
  it('hashes one file at a time in order with progress and supports cancellation', async () => {
    const files = [entry('a.png', 'hello'), entry('b.png', 'world')];
    const progress: string[] = [];
    const hashes = await hashFilesSequential(files, { onProgress: (_done, _total, path) => progress.push(path) });
    expect([...hashes.entries()]).toEqual([
      ['a.png', '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824'],
      ['b.png', '486ea46224d1bb4fb680f34f7c9ad96a8f24ec88be73ea8e5a6c65260e9cb8a7'],
    ]);
    expect(progress).toEqual(['a.png', 'b.png']);

    const controller = new AbortController();
    const second: string[] = [];
    await expect(
      hashFilesSequential(files, {
        signal: controller.signal,
        onProgress: (_done, _total, path) => {
          second.push(path);
          controller.abort();
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(second).toEqual(['a.png']);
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
