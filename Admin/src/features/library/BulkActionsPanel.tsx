import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client';
import { Button } from '../../components/ui/button';
import { lifecycleErrorMessage, lifecycleKeys } from './assetLifecycle';
import { createCaptureTask } from './bulkCapture';
import { createLifecycleTask } from './bulkLifecycle';
import {
  countBulkItems,
  mergeBulkResults,
  runBulkTasks,
  type BulkItemRef,
  type BulkItemResult,
  type BulkTask,
} from './bulkRunner';
import type { SelectedAsset } from './bulkSelection';
import { createTagTask, normalizeTagList, parseTagInput } from './bulkTags';

export type BulkAction = 'add-tags' | 'remove-tags' | 'capture' | 'archive' | 'restore';

const TITLES: Record<BulkAction, string> = {
  'add-tags': 'Bulk add tags',
  'remove-tags': 'Bulk remove tags',
  capture: 'Bulk capture',
  archive: 'Bulk archive',
  restore: 'Bulk restore',
};

function plural(count: number): string {
  return count + ' ' + (count === 1 ? 'asset' : 'assets');
}

function statusLabel(item: BulkItemResult): string {
  if (item.status === 'running' && item.reason === 'Cancelling…') return 'Cancelling…';
  switch (item.status) {
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'succeeded':
      return 'Succeeded';
    case 'skipped':
      return 'Skipped';
    case 'failed':
      return 'Failed';
    case 'cancelled':
      return 'Cancelled';
  }
}

function initialResults(items: SelectedAsset[]): BulkItemResult[] {
  return items.map(item => ({ id: item.id, name: item.name, status: 'queued', attempts: 0 }));
}

export function BulkActionsPanel({
  api,
  action,
  selected,
  onRunningChange,
  onFinished,
  onClose,
}: {
  api: ApiClient;
  action: BulkAction;
  selected: SelectedAsset[];
  onRunningChange: (running: boolean) => void;
  onFinished: (action: BulkAction, results: BulkItemResult[]) => void;
  onClose: () => void;
}) {
  const [stage, setStage] = useState<'config' | 'running' | 'results'>('config');
  const [tagInput, setTagInput] = useState('');
  const [results, setResults] = useState<BulkItemResult[]>(() => initialResults(selected));
  const [running, setRunning] = useState(false);
  const [openJobs, setOpenJobs] = useState<Record<string, string>>({});
  const [jobsMessage, setJobsMessage] = useState('');
  const [cancellingJobs, setCancellingJobs] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const parsedTags = parseTagInput(tagInput);
  const normalized = normalizeTagList(parsedTags);
  const tags = normalized.tags ?? [];
  const isTagAction = action === 'add-tags' || action === 'remove-tags';
  const tagError = isTagAction && tagInput.trim() !== '' ? (normalized.error ?? '') : '';
  const counts = countBulkItems(results);
  const finished = counts.succeeded + counts.skipped + counts.failed + counts.cancelled;
  const openJobIds = Object.keys(openJobs);
  const cancellingRun = results.some(item => item.status === 'running' && item.reason === 'Cancelling…');
  const runningHints = [...new Set(results.filter(item => item.status === 'running' && item.reason && item.reason !== 'Cancelling…').map(item => item.reason!))];
  const canStart = selected.length > 0 && (!isTagAction || (tags.length > 0 && !normalized.error && !tagError));

  function setRunningState(value: boolean) {
    if (mounted.current) setRunning(value);
    onRunningChange(value);
  }

  function registerJob(assetId: string, jobId: string) {
    if (!mounted.current) return;
    setOpenJobs(previous => ({ ...previous, [jobId]: assetId }));
  }

  function settleJob(jobId: string) {
    if (!mounted.current) return;
    setOpenJobs(previous => {
      if (!(jobId in previous)) return previous;
      const next = { ...previous };
      delete next[jobId];
      return next;
    });
  }

  async function startRun(items: BulkItemRef[], baseResults: BulkItemResult[] | undefined) {
    const controller = new AbortController();
    abortRef.current = controller;
    setStage('running');
    setRunningState(true);
    setCancelRequested(false);
    setJobsMessage('');
    if (!baseResults) {
      setResults(initialResults(items.map(item => ({ id: item.id, name: item.name }))));
    }
    let task: BulkTask;
    let actionName: string;
    let describeError: ((error: unknown) => string) | undefined;
    if (action === 'add-tags' || action === 'remove-tags') {
      if (normalized.error || tags.length === 0) {
        setRunningState(false);
        setStage('results');
        return;
      }
      actionName = action === 'add-tags' ? 'bulk-tag-add' : 'bulk-tag-remove';
      task = createTagTask(api, { mode: action === 'add-tags' ? 'add' : 'remove', tags });
    } else if (action === 'capture') {
      actionName = 'bulk-capture';
      task = createCaptureTask(api, {
        onJobCreated: registerJob,
        onJobSettled: settleJob,
      });
    } else {
      actionName = action === 'archive' ? 'bulk-archive' : 'bulk-restore';
      task = createLifecycleTask(api, action);
      describeError = error => lifecycleErrorMessage(error, action);
    }
    try {
      const state = await runBulkTasks({
        action: actionName,
        items,
        task,
        concurrency: 2,
        signal: controller.signal,
        describeError,
        onUpdate: update => {
          if (!mounted.current) return;
          setResults(baseResults ? mergeBulkResults(baseResults, update.items) : update.items);
        },
      });
      const finalResults = baseResults ? mergeBulkResults(baseResults, state.items) : state.items;
      if (mounted.current) {
        setResults(finalResults);
        setStage('results');
      }
      onFinished(action, finalResults);
    } finally {
      if (abortRef.current === controller) abortRef.current = undefined;
      setRunningState(false);
    }
  }

  function start() {
    if (!canStart) return;
    if (!isTagAction) setOpenJobs({});
    void startRun(selected, undefined);
  }

  function retryFailed() {
    const failed = results.filter(item => item.status === 'failed');
    if (failed.length === 0) return;
    void startRun(failed.map(item => ({ id: item.id, name: item.name })), results);
  }

  function cancelRun() {
    setCancelRequested(true);
    abortRef.current?.abort();
  }

  async function cancelOpenJobs() {
    setCancellingJobs(true);
    const ids = Object.keys(openJobs);
    let canceled = 0;
    const errors: string[] = [];
    for (const jobId of ids) {
      try {
        const key = lifecycleKeys.keyFor('bulk-cancel-capture', jobId);
        await api.cancelCapture(jobId, key);
        lifecycleKeys.settle('bulk-cancel-capture', jobId);
        canceled++;
        settleJob(jobId);
      } catch (error) {
        lifecycleKeys.settle('bulk-cancel-capture', jobId, error);
        errors.push(lifecycleErrorMessage(error, 'capture'));
      }
    }
    if (mounted.current) {
      setJobsMessage(
        errors.length > 0
          ? 'Canceled ' + canceled + ' of ' + ids.length + ' capture jobs from this run; some could not be canceled: ' + errors.join(' ')
          : 'Canceled ' + canceled + ' capture job' + (canceled === 1 ? '' : 's') + ' from this run.',
      );
      setCancellingJobs(false);
    }
  }

  function requestClose() {
    if (running) {
      if (!confirm('A bulk action is still running. Stop it and close the panel?')) return;
      abortRef.current?.abort();
    }
    onClose();
  }

  return (
    <section className="bulk-panel" aria-label="Bulk action panel">
      <div className="bulk-panel-heading">
        <h2>{TITLES[action]}</h2>
        {stage !== 'config' && (
          <Button variant="ghost" className="button-small" onClick={requestClose}>
            {stage === 'results' ? 'Dismiss results' : 'Close panel'}
          </Button>
        )}
      </div>

      {stage === 'config' && (
        <div className="form-stack">
          {isTagAction ? (
            <>
              <label>
                {action === 'add-tags' ? 'Tags to add' : 'Tags to remove'}
                <input value={tagInput} onChange={event => setTagInput(event.target.value)} placeholder="wood, crate" disabled={running} />
              </label>
              <small>At most 32 tags, 64 characters each. Tags use the server's Unicode normalisation, whitespace collapsing and case-insensitive de-duplication.</small>
              {tagError && <p role="alert">{tagError}</p>}
              {tags.length > 0 && (
                <p data-testid="bulk-preview">
                  {action === 'add-tags' ? 'Add tags' : 'Remove tags'}: <strong>{tags.join(', ')}</strong>{' '}
                  {action === 'add-tags' ? 'to' : 'from'} {plural(selected.length)}.{' '}
                  {action === 'add-tags'
                    ? 'Existing descriptions and other tags stay unchanged.'
                    : 'Descriptions and other tags stay unchanged; tags not present are skipped.'}{' '}
                  Assets with unsaved drafts, stale annotations, no change, or more than 32 tags are skipped with a reason.
                </p>
              )}
              {!tagError && tags.length === 0 && <p>Enter comma-separated tags to preview what will be done to {plural(selected.length)}.</p>}
            </>
          ) : action === 'capture' ? (
            <p>
              Request capture jobs for {plural(selected.length)}. Unsupported formats, archived and unavailable assets are skipped with a reason. The server
              queues at most 32 jobs and a full queue waits for jobs to finish; two jobs run at a time. Successful model captures refresh each model&apos;s
              library thumbnail for this revision.
            </p>
          ) : action === 'archive' ? (
            <p>
              Archive {plural(selected.length)}. Archived assets are hidden from the library and from Unity; tags and history are kept and they can be
              restored from the archived view.
            </p>
          ) : (
            <p>Restore {plural(selected.length)} from the archive back to the library.</p>
          )}
          <div className="actions">
            <Button
              disabled={!canStart || running}
              onClick={start}
            >
              {action === 'add-tags'
                ? 'Add tags to ' + plural(selected.length)
                : action === 'remove-tags'
                  ? 'Remove tags from ' + plural(selected.length)
                  : action === 'capture'
                    ? 'Capture ' + plural(selected.length)
                    : action === 'archive'
                      ? 'Archive ' + plural(selected.length)
                      : 'Restore ' + plural(selected.length)}
            </Button>
            <Button variant="outline" disabled={running} onClick={onClose}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {stage === 'running' && (
        <div className="form-stack">
          <progress aria-label="Bulk action progress" value={finished} max={Math.max(1, counts.total)} />
          <p role="status" data-testid="bulk-run-status">
            Running {TITLES[action].toLowerCase()}: {finished} of {counts.total} finished · {counts.succeeded} succeeded · {counts.skipped} skipped ·{' '}
            {counts.failed} failed · {counts.cancelled} cancelled{cancelRequested || cancellingRun ? ' · Cancelling…' : ''}
          </p>
          {runningHints.length > 0 && (
            <p role="status" className="library-notice bulk-hint">
              {runningHints.join(' ')}
            </p>
          )}
          <div className="actions">
            <Button variant="outline" disabled={cancelRequested} onClick={cancelRun}>
              {cancelRequested ? 'Cancelling…' : 'Cancel bulk action'}
            </Button>
          </div>
        </div>
      )}

      {stage === 'results' && (
        <div className="form-stack">
          <p role="status" data-testid="bulk-results-summary">
            Succeeded {counts.succeeded} · Skipped {counts.skipped} · Failed {counts.failed} · Cancelled {counts.cancelled}
          </p>
          <div className="actions">
            {counts.failed > 0 && (
              <Button onClick={retryFailed}>Retry failed ({counts.failed})</Button>
            )}
            {action === 'capture' && openJobIds.length > 0 && (
              <Button variant="outline" disabled={cancellingJobs} onClick={() => void cancelOpenJobs()}>
                {cancellingJobs
                  ? 'Canceling capture jobs…'
                  : 'Cancel ' + openJobIds.length + ' capture job' + (openJobIds.length === 1 ? '' : 's') + ' from this run'}
              </Button>
            )}
          </div>
          {jobsMessage && (
            <p role="status" className="library-notice">
              {jobsMessage}
            </p>
          )}
        </div>
      )}

      {stage !== 'config' && (
        <ul className="bulk-results" aria-label="Bulk action results">
          {results.map(item => (
            <li key={item.id} data-testid={'bulk-item-' + item.id} data-status={item.status}>
              <strong>{item.name}</strong> <span className="bulk-status">{statusLabel(item)}</span>
              {item.reason && item.reason !== 'Cancelling…' && <small>{item.reason}</small>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
