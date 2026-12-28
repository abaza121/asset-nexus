import { describe, expect, it } from 'vitest';
import {
  BULK_SELECTION_LIMIT,
  clearBulkSelection,
  selectAssetsOnPage,
  toggleSelectedAsset,
  type SelectedAsset,
} from '../src/features/library/bulkSelection';

function asset(index: number): SelectedAsset {
  return { id: 'asset-' + index, name: 'asset-' + index + '.png' };
}

describe('bulk selection helpers', () => {
  it('toggles individual assets and keeps their names', () => {
    let result = toggleSelectedAsset([], asset(1));
    expect(result.selection).toEqual([asset(1)]);
    expect(result.message).toBeUndefined();
    result = toggleSelectedAsset(result.selection, asset(2));
    expect(result.selection).toEqual([asset(1), asset(2)]);
    result = toggleSelectedAsset(result.selection, asset(1));
    expect(result.selection).toEqual([asset(2)]);
  });

  it('selects page assets without duplicates and respects the 500 asset limit', () => {
    const page = [asset(1), asset(2), asset(3)];
    expect(selectAssetsOnPage([asset(2)], page).selection).toEqual([asset(2), asset(1), asset(3)]);
    const full = Array.from({ length: BULK_SELECTION_LIMIT }, (_, index) => asset(index));
    const hidden = asset(9000);
    const toggled = toggleSelectedAsset(full, hidden);
    expect(toggled.selection).toHaveLength(BULK_SELECTION_LIMIT);
    expect(toggled.message).toMatch(/500/);
    expect(toggled.message).toMatch(/not selected/);
    const more = selectAssetsOnPage(full, [asset(500), asset(501), asset(502)]);
    expect(more.selection).toHaveLength(BULK_SELECTION_LIMIT);
    expect(more.message).toMatch(/500/);
    expect(more.message).toMatch(/3/);
    expect(clearBulkSelection()).toEqual([]);
  });

  it('allows deselecting at the limit', () => {
    const full = Array.from({ length: BULK_SELECTION_LIMIT }, (_, index) => asset(index));
    const removed = toggleSelectedAsset(full, asset(0));
    expect(removed.selection).toHaveLength(BULK_SELECTION_LIMIT - 1);
    expect(removed.message).toBeUndefined();
  });
});
