import { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { ApiClient, Asset } from '../../api/client';
import { Button } from '../../components/ui/button';
import { formatArchivedAt, lifecycleErrorMessage, lifecycleKeys } from './assetLifecycle';

export function QuickRestoreButton({ api, asset, onRestored }: { api: ApiClient; asset: Asset; onRestored: (asset: Asset) => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function restore() {
    setPending(true);
    setError('');
    try {
      const key = lifecycleKeys.keyFor('restore', asset.id);
      const updated = await api.restoreAsset(asset.id, key);
      lifecycleKeys.settle('restore', asset.id);
      onRestored(updated);
    } catch (caught) {
      lifecycleKeys.settle('restore', asset.id, caught);
      setError(lifecycleErrorMessage(caught, 'restore'));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="asset-restore-actions">
      <Button variant="outline" className="button-small" disabled={pending} aria-label={'Restore ' + asset.name} onClick={() => void restore()}>
        {pending ? 'Restoring…' : 'Restore'}
      </Button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function AssetLifecycleControls({
  api,
  asset,
  beforeDelete,
  onUpdated,
  onDeleted,
}: {
  api: ApiClient;
  asset: Asset;
  beforeDelete: () => boolean;
  onUpdated: (asset: Asset, action: 'archive' | 'restore') => void;
  onDeleted: (asset: Asset) => void;
}) {
  const [pending, setPending] = useState<'archive' | 'restore' | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const statusRef = useRef<HTMLParagraphElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (message) statusRef.current?.focus();
  }, [message]);

  async function archive() {
    setPending('archive');
    setError('');
    setMessage('');
    try {
      const key = lifecycleKeys.keyFor('archive', asset.id);
      const updated = await api.archiveAsset(asset.id, key);
      lifecycleKeys.settle('archive', asset.id);
      setMessage(asset.name + ' archived. It is hidden from the library and from Unity; tags and history are kept.');
      onUpdated(updated, 'archive');
    } catch (caught) {
      lifecycleKeys.settle('archive', asset.id, caught);
      setError(lifecycleErrorMessage(caught, 'archive'));
    } finally {
      setPending(null);
    }
  }

  async function restore() {
    setPending('restore');
    setError('');
    setMessage('');
    try {
      const key = lifecycleKeys.keyFor('restore', asset.id);
      const updated = await api.restoreAsset(asset.id, key);
      lifecycleKeys.settle('restore', asset.id);
      setMessage(asset.name + ' restored to the library.');
      onUpdated(updated, 'restore');
    } catch (caught) {
      lifecycleKeys.settle('restore', asset.id, caught);
      setError(lifecycleErrorMessage(caught, 'restore'));
    } finally {
      setPending(null);
    }
  }

  async function confirmDelete() {
    if (!beforeDelete()) return;
    setDeletePending(true);
    setDeleteError('');
    try {
      const key = lifecycleKeys.keyFor('delete', asset.id);
      await api.deleteAsset(asset.id, key);
      lifecycleKeys.settle('delete', asset.id);
      setDeleteOpen(false);
      onDeleted(asset);
    } catch (caught) {
      lifecycleKeys.settle('delete', asset.id, caught);
      setDeleteError(lifecycleErrorMessage(caught, 'delete'));
    } finally {
      setDeletePending(false);
    }
  }

  function closeDialog(value: boolean) {
    if (deletePending) return;
    setDeleteOpen(value);
    if (!value) setDeleteError('');
  }

  return (
    <section className="section-heading" aria-label="Asset lifecycle">
      <h3>Archive and delete</h3>
      {!asset.archivedAt ? (
        <>
          <p>Archive hides this asset: it is hidden from the library and from Unity. Tags and history are kept; you can restore it at any time.</p>
          <div className="actions">
            <Button variant="outline" disabled={pending !== null} onClick={() => void archive()}>
              Archive asset
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            <time dateTime={asset.archivedAt}>Archived {formatArchivedAt(asset.archivedAt)}</time>
          </p>
          <p>Archived assets are hidden from the library and from Unity. Tags and history are kept; restore to make it available again.</p>
          <div className="actions">
            <Button variant="outline" disabled={pending !== null} onClick={() => void restore()}>
              Restore asset
            </Button>
            {asset.origin === 'upload' && (
              <Button
                variant="outline"
                className="button-danger"
                disabled={pending !== null}
                onClick={() => {
                  setDeleteError('');
                  setDeleteOpen(true);
                }}
              >
                Delete permanently
              </Button>
            )}
          </div>
          {asset.origin !== 'upload' && (
            <p>This asset came from a scanned folder and cannot be deleted here. Remove it from the library folder and rescan instead.</p>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {message && (
        <p role="status" ref={statusRef} tabIndex={-1}>
          {message}
        </p>
      )}
      <Dialog.Root open={deleteOpen} onOpenChange={closeDialog}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content
            className="dialog-content delete-dialog"
            onOpenAutoFocus={event => {
              event.preventDefault();
              cancelRef.current?.focus();
            }}
          >
            <Dialog.Title>Delete permanently</Dialog.Title>
            <Dialog.Description>
              Permanently delete "{asset.name}"? Its stored files are removed and cannot be recovered. Annotation history is kept.
            </Dialog.Description>
            {deleteError && <p role="alert">{deleteError}</p>}
            <div className="actions">
              <Button
                variant="outline"
                ref={cancelRef}
                autoFocus
                disabled={deletePending}
                onClick={() => {
                  setDeleteError('');
                  setDeleteOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button className="button-danger-solid" disabled={deletePending} onClick={() => void confirmDelete()}>
                {deletePending ? 'Deleting…' : 'Delete permanently'}
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </section>
  );
}
