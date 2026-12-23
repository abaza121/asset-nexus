import { useEffect, useRef, useState } from 'react';
import { AnnotationEditor, discardDraft } from '../annotations/AnnotationEditor';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AddAssetDialog } from './AddAssetDialog';
import { AddFolderDialog } from './AddFolderDialog';
import { CaptureControls, RescanControls } from './CaptureControls';
import { ApiClient, type Asset } from '../../api/client';
import { LibraryControls, PageControls } from '../../components/ui/library-controls';
import { AssetViewer } from '../../viewer/AssetViewer';
import { Button } from '../../components/ui/button';
import { AssetThumbnail } from './AssetThumbnail';
import { AssetLifecycleControls, QuickRestoreButton } from './AssetLifecycleControls';
import { formatArchivedAt } from './assetLifecycle';
import { BulkActionsPanel, type BulkAction } from './BulkActionsPanel';
import {
  clearBulkSelection,
  selectAssetsOnPage,
  toggleSelectedAsset,
  type SelectedAsset,
} from './bulkSelection';

const VIEW_STORAGE_KEY = 'asset-nexus:asset-view';

export function LibraryPage({
  api,
  onDirty,
  onBulkRunning,
}: {
  api: ApiClient;
  onDirty: (dirty: boolean) => void;
  onBulkRunning: (running: boolean) => void;
}) {
  const cache = useQueryClient();
  const title = useRef<HTMLHeadingElement>(null);
  const lastFocus = useRef('');
  const resultsRef = useRef<HTMLElement>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState(new URLSearchParams(location.search).get('asset') ?? '');
  const [scope, setScope] = useState<'active' | 'archived'>('active');
  const [notice, setNotice] = useState('');
  const [pendingFocus, setPendingFocus] = useState(false);
  const [view, setView] = useState<'grid' | 'list'>(() => {
    try {
      return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [selectedAssets, setSelectedAssets] = useState<SelectedAsset[]>([]);
  const [selectionMessage, setSelectionMessage] = useState('');
  const [panelAction, setPanelAction] = useState<BulkAction | undefined>(undefined);
  const [bulkRunning, setBulkRunning] = useState(false);

  useEffect(() => {
    return () => onBulkRunning(false);
  }, [onBulkRunning]);

  const library = useQuery({
    queryKey: ['assets', scope, search, type, page],
    queryFn: ({ signal }) => api.assets(search, type, page, signal, scope === 'archived' ? 'only' : 'exclude'),
    retry: false,
  });
  const detail = useQuery({
    queryKey: ['asset', selected],
    queryFn: ({ signal }) => api.asset(selected, signal),
    enabled: !!selected,
    retry: false,
  });

  useEffect(() => {
    if (selected && detail.data?.id === selected && lastFocus.current !== selected && matchMedia('(max-width:899px)').matches) {
      lastFocus.current = selected;
      title.current?.focus();
    }
  }, [selected, detail.data?.id]);

  useEffect(() => {
    if (library.isPending || !library.data) return;
    const lastPage = Math.max(1, Math.ceil(library.data.totalItems / library.data.pageSize));
    if (page > lastPage) setPage(lastPage);
  }, [library.isPending, library.data, page]);

  useEffect(() => {
    if (!pendingFocus || library.isPending || library.isFetching) return;
    const frame = requestAnimationFrame(() => {
      const first = resultsRef.current?.querySelector<HTMLButtonElement>('[data-asset-id]');
      (first ?? resultsRef.current)?.focus();
      setPendingFocus(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus, library.isPending, library.isFetching, library.data, view, scope]);

  const selectedName = detail.data?.id === selected ? detail.data.name : (library.data?.items.find(item => item.id === selected)?.name ?? '');

  function back() {
    const previous = selected;
    if (dirty && !confirm('Keep the draft and return to the library?')) return;
    setSelected('');
    history.replaceState(null, '', '/admin/');
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(`[data-asset-id="${previous}"]`)?.focus());
  }

  function select(id: string) {
    if (dirty && !confirm('Discard the unsaved draft and select another asset?')) return;
    if (dirty) discardDraft(selected);
    setDirty(false);
    setSelected(id);
    setNotice('');
    history.replaceState(null, '', '/admin/?asset=' + encodeURIComponent(id));
  }

  function changeScope(next: 'active' | 'archived') {
    if (next === scope) return;
    setScope(next);
    setPage(1);
    setNotice('');
    if (selectedAssets.length > 0) {
      setSelectedAssets(clearBulkSelection());
      setSelectionMessage('Selection cleared: switching between Active and Archived clears the selection.');
    } else {
      setSelectionMessage('');
    }
  }

  function toggleSelected(asset: Asset) {
    if (panelAction) return;
    const change = toggleSelectedAsset(selectedAssets, { id: asset.id, name: asset.name });
    setSelectedAssets(change.selection);
    setSelectionMessage(change.message ?? '');
  }

  function selectCurrentPage() {
    if (panelAction || !library.data) return;
    const change = selectAssetsOnPage(
      selectedAssets,
      library.data.items.map(asset => ({ id: asset.id, name: asset.name })),
    );
    setSelectedAssets(change.selection);
    setSelectionMessage(change.message ?? '');
  }

  function clearSelection() {
    if (panelAction) return;
    setSelectedAssets(clearBulkSelection());
    setSelectionMessage('Selection cleared.');
  }

  function openBulkPanel(action: BulkAction) {
    if (selectedAssets.length === 0) return;
    setPanelAction(action);
  }

  function closeBulkPanel() {
    setPanelAction(undefined);
    setSelectionMessage('');
  }

  function handleBulkRunning(value: boolean) {
    setBulkRunning(value);
    onBulkRunning(value);
  }

  function handleBulkFinished() {
    void cache.invalidateQueries({ queryKey: ['assets'] });
    void cache.invalidateQueries({ queryKey: ['asset'] });
    void cache.invalidateQueries({ queryKey: ['annotations'] });
    void cache.invalidateQueries({ queryKey: ['history'] });
  }

  function changeView(next: 'grid' | 'list') {
    setView(next);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      /* Storage can be unavailable; keep the in-memory choice. */
    }
  }

  function handleUpdated(updated: Asset) {
    cache.setQueryData(['asset', updated.id], updated);
    void cache.invalidateQueries({ queryKey: ['assets'] });
  }

  function handleQuickRestored(updated: Asset) {
    handleUpdated(updated);
    setNotice(updated.name + ' restored to the library.');
    setPendingFocus(true);
  }

  function beforeDelete() {
    if (!dirty) return true;
    return confirm('Discard the unsaved draft and permanently delete this asset?');
  }

  function handleDeleted(asset: Asset) {
    discardDraft(asset.id);
    cache.removeQueries({ queryKey: ['asset', asset.id] });
    cache.removeQueries({ queryKey: ['annotations', asset.id] });
    cache.removeQueries({ queryKey: ['history', asset.id] });
    void cache.invalidateQueries({ queryKey: ['assets'] });
    if (selected === asset.id) {
      setSelected('');
      history.replaceState(null, '', '/admin/');
      setDirty(false);
    }
    setNotice('Deleted ' + asset.name + ' permanently.');
    setPendingFocus(true);
  }

  return (
    <main className="workspace">
      <p data-testid="selection-status" className="sr-only" role="status" aria-live="polite">
        {selectedName ? 'Selected ' + selectedName : ''}
      </p>
      <div className="page-heading">
        <div>
          <p className="eyebrow">LOCAL CATALOG</p>
          <h1>Asset library</h1>
        </div>
        <div className="actions">
          <RescanControls api={api} />
          <AddAssetDialog
            api={api}
            onAdded={asset => {
              void cache.invalidateQueries({ queryKey: ['assets'] });
              select(asset.id);
            }}
          />
          <AddFolderDialog
            api={api}
            onChanged={() => {
              void cache.invalidateQueries({ queryKey: ['assets'] });
            }}
          />
        </div>
      </div>
      {panelAction && (
        <BulkActionsPanel
          key={panelAction}
          api={api}
          action={panelAction}
          selected={selectedAssets}
          onRunningChange={handleBulkRunning}
          onFinished={handleBulkFinished}
          onClose={closeBulkPanel}
        />
      )}
      <div className={'library-layout' + (selected ? ' has-selection' : '')}>
        <section aria-label="Library results" className="panel results" ref={resultsRef} tabIndex={-1}>
          <LibraryControls
            search={search}
            type={type}
            onSearch={value => {
              setSearch(value);
              setPage(1);
              setNotice('');
            }}
            onType={value => {
              setType(value);
              setPage(1);
              setNotice('');
            }}
          />
          <div className="library-toolbar">
            <div className="segmented" role="group" aria-label="Asset scope">
              <Button variant={scope === 'active' ? 'default' : 'outline'} aria-pressed={scope === 'active'} onClick={() => changeScope('active')}>
                Active
              </Button>
              <Button variant={scope === 'archived' ? 'default' : 'outline'} aria-pressed={scope === 'archived'} onClick={() => changeScope('archived')}>
                Archived
              </Button>
            </div>
            <div className="segmented" role="group" aria-label="Asset layout">
              <Button variant={view === 'grid' ? 'default' : 'outline'} aria-pressed={view === 'grid'} onClick={() => changeView('grid')}>
                Grid
              </Button>
              <Button variant={view === 'list' ? 'default' : 'outline'} aria-pressed={view === 'list'} onClick={() => changeView('list')}>
                List
              </Button>
            </div>
          </div>
          <div className="bulk-selection-bar" role="group" aria-label="Bulk selection">
            <p data-testid="bulk-selection-count">
              <strong>{selectedAssets.length}</strong> selected{selectedAssets.length >= 500 ? ' · 500 asset limit reached' : ''}
            </p>
            <div className="actions">
              <Button
                variant="outline"
                className="button-small"
                disabled={!!panelAction || bulkRunning || library.isPending || !library.data || library.data.items.length === 0}
                onClick={selectCurrentPage}
              >
                Select this page
              </Button>
              <Button
                variant="outline"
                className="button-small"
                disabled={!!panelAction || bulkRunning}
                onClick={clearSelection}
              >
                Clear
              </Button>
            </div>
          </div>
          {selectedAssets.length > 0 && (
            <div className="bulk-actions-bar" role="group" aria-label="Bulk actions">
              <Button variant="outline" disabled={!!panelAction || bulkRunning} onClick={() => openBulkPanel('add-tags')}>
                Add tags
              </Button>
              <Button variant="outline" disabled={!!panelAction || bulkRunning} onClick={() => openBulkPanel('remove-tags')}>
                Remove tags
              </Button>
              <Button variant="outline" disabled={!!panelAction || bulkRunning} onClick={() => openBulkPanel('capture')}>
                Capture assets
              </Button>
              {scope === 'active' ? (
                <Button variant="outline" disabled={!!panelAction || bulkRunning} onClick={() => openBulkPanel('archive')}>
                  Archive assets
                </Button>
              ) : (
                <Button variant="outline" disabled={!!panelAction || bulkRunning} onClick={() => openBulkPanel('restore')}>
                  Restore assets
                </Button>
              )}
            </div>
          )}
          {selectionMessage && (
            <p data-testid="bulk-selection-message" role="status" className="library-notice">
              {selectionMessage}
            </p>
          )}
          {notice && (
            <p role="status" className="library-notice">
              {notice}
            </p>
          )}
          {library.isPending ? (
            <p role="status">Loading library…</p>
          ) : library.error ? (
            <p role="alert">{library.error.message}</p>
          ) : (
            <>
              <p>{library.data.totalItems} assets</p>
              {view === 'grid' ? (
                <ul className="asset-grid">
                  {library.data.items.map(asset => (
                    <li key={asset.id} className="asset-grid-item">
                      <div className="asset-card-wrap">
                        <label className="asset-select asset-select-corner" title={'Select ' + asset.name}>
                          <input
                            type="checkbox"
                            aria-label={'Select ' + asset.name}
                            checked={selectedAssets.some(item => item.id === asset.id)}
                            disabled={!!panelAction || bulkRunning}
                            onChange={() => toggleSelected(asset)}
                          />
                        </label>
                        <button
                          data-asset-id={asset.id}
                        aria-label={asset.name}
                        className="asset-card"
                        aria-pressed={selected === asset.id}
                        onClick={() => select(asset.id)}
                      >
                        <AssetThumbnail asset={asset} version={library.dataUpdatedAt} />
                        <span className="asset-card-body">
                          <strong>{asset.name}</strong>
                          <small>
                            {asset.type} · {(asset.sizeBytes / 1024).toFixed(1)} KiB{asset.available ? '' : ' · unavailable'}
                          </small>
                          {asset.archivedAt && (
                            <small>
                              <time dateTime={asset.archivedAt}>Archived {formatArchivedAt(asset.archivedAt)}</time>
                            </small>
                          )}
                          </span>
                        </button>
                      </div>
                      {asset.archivedAt && <QuickRestoreButton api={api} asset={asset} onRestored={handleQuickRestored} />}
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className="asset-list">
                  {library.data.items.map(asset => (
                    <li key={asset.id} className="asset-list-item">
                      <div className="asset-list-row">
                        <label className="asset-select asset-select-list" title={'Select ' + asset.name}>
                          <input
                            type="checkbox"
                            aria-label={'Select ' + asset.name}
                            checked={selectedAssets.some(item => item.id === asset.id)}
                            disabled={!!panelAction || bulkRunning}
                            onChange={() => toggleSelected(asset)}
                          />
                        </label>
                        <button
                          data-asset-id={asset.id}
                          aria-label={asset.name}
                          className="asset-row"
                          aria-pressed={selected === asset.id}
                          onClick={() => select(asset.id)}
                        >
                          <span>
                            <strong>{asset.name}</strong>
                            <small>
                              {asset.type} · {(asset.sizeBytes / 1024).toFixed(1)} KiB{asset.available ? '' : ' · unavailable'}
                              {asset.archivedAt && (
                                <>
                                  <br />
                                  <time dateTime={asset.archivedAt}>Archived {formatArchivedAt(asset.archivedAt)}</time>
                                </>
                              )}
                            </small>
                          </span>
                          <span aria-hidden="true">→</span>
                        </button>
                      </div>
                      {asset.archivedAt && <QuickRestoreButton api={api} asset={asset} onRestored={handleQuickRestored} />}
                    </li>
                  ))}
                </ul>
              )}
              {library.data.items.length === 0 && <p role="status">No matching assets.</p>}
              <PageControls page={page} total={library.data.totalItems} onPage={setPage} />
              <small>Generation {library.data.generation}. Results are paginated.</small>
            </>
          )}
        </section>
        <section className="panel detail" aria-label="Asset detail">
          {selected ? (
            detail.isPending ? (
              <p role="status">Loading selected asset…</p>
            ) : detail.error ? (
              <p role="alert">{detail.error.message}</p>
            ) : (
              <>
                <button className="button button-outline mobile-back" onClick={back}>
                  Back to library
                </button>
                <h2 ref={title} tabIndex={-1}>
                  {detail.data.name}
                </h2>
                <p>License: unknown</p>
                <p>
                  Type: {detail.data.type} · Size: {(detail.data.sizeBytes / 1024).toFixed(1)} KiB
                </p>
                <p className="identity">
                  ID {detail.data.id}
                  <br />
                  Revision {detail.data.revision}
                </p>
                {detail.data.available ? (
                  <AssetViewer key={detail.data.id + detail.data.revision} assetId={detail.data.id} extension={detail.data.extension} relativePath={detail.data.relativePath} origin={detail.data.origin} />
                ) : (
                  <p role="status">Asset unavailable. History remains in the catalog.</p>
                )}
                <AssetLifecycleControls
                  key={detail.data.id}
                  api={api}
                  asset={detail.data}
                  beforeDelete={beforeDelete}
                  onUpdated={handleUpdated}
                  onDeleted={handleDeleted}
                />
                <CaptureControls key={detail.data.id + '-' + detail.data.revision + '-capture'} api={api} asset={detail.data} />
                <AnnotationEditor key={detail.data.id} api={api} asset={detail.data} onDirty={setDirty} />
              </>
            )
          ) : (
            <div className="empty-detail">
              <h2>Select an asset</h2>
              <p>Inspect its preview and reviewed catalog metadata.</p>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
