export interface SelectedAsset {
  id: string;
  name: string;
}

export const BULK_SELECTION_LIMIT = 500;

export interface SelectionChange {
  selection: SelectedAsset[];
  message?: string;
}

export function toggleSelectedAsset(selection: SelectedAsset[], item: SelectedAsset): SelectionChange {
  if (selection.some(existing => existing.id === item.id)) {
    return { selection: selection.filter(existing => existing.id !== item.id) };
  }
  if (selection.length >= BULK_SELECTION_LIMIT) {
    return {
      selection,
      message: 'Selection is limited to ' + BULK_SELECTION_LIMIT + ' assets; this asset was not selected.',
    };
  }
  return { selection: [...selection, { id: item.id, name: item.name }] };
}

export function selectAssetsOnPage(selection: SelectedAsset[], page: SelectedAsset[]): SelectionChange {
  const next = [...selection];
  const known = new Set(next.map(item => item.id));
  let skipped = 0;
  for (const item of page) {
    if (known.has(item.id)) continue;
    if (next.length >= BULK_SELECTION_LIMIT) {
      skipped++;
      continue;
    }
    next.push({ id: item.id, name: item.name });
    known.add(item.id);
  }
  return {
    selection: next,
    message: skipped > 0 ? 'Selection is limited to ' + BULK_SELECTION_LIMIT + ' assets; ' + skipped + ' asset' + (skipped === 1 ? '' : 's') + ' were not selected.' : undefined,
  };
}

export function clearBulkSelection(): SelectedAsset[] {
  return [];
}
