import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client';
import { AddFolderControls } from '../../components/ui/add-folder-controls';
import { Button } from '../../components/ui/button';
import {
  assetFileEntries,
  buildFolderPlan,
  candidateCompanions,
  formatSize,
  leftoverAssetGroups,
  withGroupCompanions,
  type Companion,
  type FolderEntry,
  type FolderGroup,
  type FolderPlan,
} from './folderGrouping';
import { groupDuplicates, hashFilesSequential, lookupInBatches, type DuplicateInfo, type LibraryMatch } from './folderDuplicates';
import { runUploadQueue, type UploadItemState } from './uploadQueue';

const PAGE_SIZE = 25;

type Stage = 'pick' | 'preparing' | 'review' | 'uploading' | 'done';

interface UploadGroupItem {
  id: string;
  key: string;
  group: FolderGroup;
}

function comparePaths(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function uploadStatusText(state: UploadItemState): string {
  switch (state.status) {
    case 'queued':
      return 'Queued';
    case 'uploading':
      return 'Uploading ' + state.progress + '%' + (state.attempts > 1 ? ' · attempt ' + state.attempts : '');
    case 'done':
      return 'Added';
    case 'failed':
      return 'Failed' + (state.error ? ': ' + state.error : '');
    case 'cancelled':
      return 'Cancelled';
  }
}

function companionLabel(companion: Companion): string {
  if (companion.source === 'suggested') return 'Suggested: ' + (companion.reason ?? '');
  if (companion.source === 'obj') return 'From OBJ reference';
  return 'Added manually';
}

function duplicateReason(info: DuplicateInfo | undefined): string {
  if (!info || (info.library.length === 0 && info.sameFolder.length === 0)) return 'Unique';
  const parts: string[] = [];
  if (info.library.length > 0) parts.push('In library: ' + info.library.map(asset => asset.name + (asset.archived ? ' (archived)' : '')).join(', '));
  if (info.sameFolder.length > 0) parts.push('Repeat in folder: ' + info.sameFolder.join(', '));
  return parts.join(' · ');
}

export function AddFolderDialog({ api, onChanged }: { api: ApiClient; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [stage, setStage] = useState<Stage>('pick');
  const [inputKey, setInputKey] = useState(0);
  const [plan, setPlan] = useState<FolderPlan | undefined>(undefined);
  const [groups, setGroups] = useState<FolderGroup[]>([]);
  const [hashes, setHashes] = useState<Map<string, string>>(() => new Map());
  const [libraryMatches, setLibraryMatches] = useState<Map<string, LibraryMatch[]>>(() => new Map());
  const [includedOverrides, setIncludedOverrides] = useState<Record<string, boolean>>({});
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [prepProgress, setPrepProgress] = useState({ phase: '', done: 0, total: 0 });
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [groupPage, setGroupPage] = useState(1);
  const [skippedPage, setSkippedPage] = useState(1);
  const [queueStates, setQueueStates] = useState<Record<string, UploadItemState>>({});
  const [queuedIds, setQueuedIds] = useState<string[]>([]);
  const abortPrep = useRef<AbortController | undefined>(undefined);
  const abortQueue = useRef<AbortController | undefined>(undefined);
  const keys = useRef(new Map<string, string>());
  const runId = useRef(0);
  const uploadRun = useRef(0);
  const addedSinceRefresh = useRef(false);
  const mounted = useRef(true);
  const reviewHeading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      abortPrep.current?.abort();
      abortQueue.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (stage === 'review' || stage === 'done') reviewHeading.current?.focus();
  }, [stage]);

  const derived = useMemo(() => {
    if (!plan) return { visibleGroups: [] as FolderGroup[], duplicates: new Map<string, DuplicateInfo>() };
    const leftover = leftoverAssetGroups(plan, groups);
    const visible = [...groups, ...leftover].sort((a, b) => comparePaths(a.path, b.path));
    return { visibleGroups: visible, duplicates: groupDuplicates(visible, hashes, libraryMatches) };
  }, [plan, groups, hashes, libraryMatches]);
  const { visibleGroups, duplicates } = derived;

  function defaultIncluded(group: FolderGroup): boolean {
    const info = duplicates.get(group.id);
    return !group.blocked && !(info && info.library.length > 0) && !(info && info.sameFolder.length > 0);
  }
  function isIncluded(group: FolderGroup): boolean {
    if (group.blocked) return false;
    return includedOverrides[group.id] ?? defaultIncluded(group);
  }
  function hasSuggestions(group: FolderGroup): boolean {
    return (group.kind === 'fbx' || group.kind === 'blend') && group.companions.some(companion => companion.source === 'suggested');
  }
  function needsConfirmation(group: FolderGroup): boolean {
    return hasSuggestions(group) && !confirmed[group.id];
  }

  const includedGroups = visibleGroups.filter(isIncluded);
  const pendingConfirmation = includedGroups.filter(needsConfirmation);
  const includedFiles = includedGroups.reduce((total, group) => total + 1 + group.companions.length, 0);
  const includedBytes = includedGroups.reduce((total, group) => total + group.size, 0);
  const duplicateCount = visibleGroups.filter(group => {
    const info = duplicates.get(group.id);
    return !!info && (info.library.length > 0 || info.sameFolder.length > 0);
  }).length;
  const blockedCount = visibleGroups.filter(group => group.blocked).length;
  const canConfirmAll = visibleGroups.some(group => hasSuggestions(group) && !confirmed[group.id]);

  const queuedStates = queuedIds.map(id => queueStates[id]).filter((state): state is UploadItemState => !!state);
  const addedCount = queuedStates.filter(state => state.status === 'done').length;
  const failedCount = queuedStates.filter(state => state.status === 'failed').length;
  const cancelledCount = queuedStates.filter(state => state.status === 'cancelled').length;
  const overallPercent = queuedStates.length === 0 ? 0 : Math.round(queuedStates.reduce((total, state) => total + state.progress, 0) / queuedStates.length);
  const skippedGroups = visibleGroups.length - includedGroups.length;

  function clearSelection() {
    runId.current++;
    uploadRun.current++;
    abortPrep.current?.abort();
    abortQueue.current?.abort();
    abortPrep.current = undefined;
    abortQueue.current = undefined;
    keys.current = new Map();
    addedSinceRefresh.current = false;
    setStage('pick');
    setInputKey(value => value + 1);
    setPlan(undefined);
    setGroups([]);
    setHashes(new Map());
    setLibraryMatches(new Map());
    setIncludedOverrides({});
    setConfirmed({});
    setPrepProgress({ phase: '', done: 0, total: 0 });
    setError('');
    setStatusMessage('');
    setGroupPage(1);
    setSkippedPage(1);
    setQueueStates({});
    setQueuedIds([]);
  }

  function handleOpenChange(value: boolean) {
    if (value) {
      setOpen(true);
      return;
    }
    if (stage === 'uploading' && abortQueue.current) {
      if (!window.confirm('Uploads are still running. Close and stop the remaining uploads?')) return;
      abortQueue.current.abort();
      onChanged();
    }
    if (stage === 'preparing') abortPrep.current?.abort();
    clearSelection();
    setOpen(false);
  }

  async function chooseFolder(fileList: FileList | null) {
    const files = Array.from(fileList ?? []);
    if (files.length === 0) return;
    const mapped: FolderEntry[] = files.map(file => {
      const relative = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
      const segments = relative.split('/');
      const path = segments.length > 1 ? segments.slice(1).join('/') : relative;
      return { path, file };
    });
    setInputKey(value => value + 1);
    await prepare(mapped);
  }

  async function prepare(nextEntries: FolderEntry[]) {
    const controller = new AbortController();
    abortPrep.current = controller;
    const rid = ++runId.current;
    uploadRun.current++;
    keys.current = new Map();
    addedSinceRefresh.current = false;
    setStage('preparing');
    setError('');
    setStatusMessage('');
    setPlan(undefined);
    setGroups([]);
    setHashes(new Map());
    setLibraryMatches(new Map());
    setIncludedOverrides({});
    setConfirmed({});
    setGroupPage(1);
    setSkippedPage(1);
    setQueueStates({});
    setQueuedIds([]);
    setPrepProgress({ phase: 'Reading folder…', done: 0, total: nextEntries.length });
    try {
      const built = await buildFolderPlan(nextEntries);
      if (rid !== runId.current) return;
      const files = assetFileEntries(built);
      setPrepProgress({ phase: 'Hashing 0 of ' + files.length, done: 0, total: files.length });
      const digestMap = await hashFilesSequential(files, {
        signal: controller.signal,
        onProgress: (done, total, path) => {
          if (rid === runId.current) setPrepProgress({ phase: 'Hashing ' + done + ' of ' + total + ': ' + path, done, total });
        },
      });
      if (rid !== runId.current) return;
      setPrepProgress({ phase: 'Checking duplicates…', done: files.length, total: files.length });
      const matches = await lookupInBatches([...digestMap.values()], revisions => api.lookup(revisions, controller.signal), { signal: controller.signal });
      if (rid !== runId.current) return;
      setPlan(built);
      setGroups(built.modelGroups);
      setHashes(digestMap);
      setLibraryMatches(matches);
      setStage('review');
    } catch (caught) {
      if (rid !== runId.current) return;
      setPlan(undefined);
      setGroups([]);
      setHashes(new Map());
      setLibraryMatches(new Map());
      setStage('pick');
      if (controller.signal.aborted || (caught instanceof Error && caught.name === 'AbortError')) {
        setStatusMessage('Folder check cancelled.');
      } else {
        setError(caught instanceof Error ? caught.message : 'Folder check failed.');
      }
    } finally {
      if (rid === runId.current) abortPrep.current = undefined;
    }
  }

  function updateGroup(groupId: string, updater: (group: FolderGroup) => FolderGroup) {
    setGroups(previous => previous.map(group => (group.id === groupId ? updater(group) : group)));
    setConfirmed(previous => {
      if (!previous[groupId]) return previous;
      const next = { ...previous };
      delete next[groupId];
      return next;
    });
  }

  function addCompanion(group: FolderGroup, candidatePath: string) {
    if (!plan || stage !== 'review') return;
    const candidate = candidateCompanions(plan, group).find(item => item.path === candidatePath);
    if (!candidate) return;
    if (group.companions.some(companion => companion.sourcePath.toLowerCase() === candidate.entry.path.toLowerCase() || companion.path.toLowerCase() === candidate.path.toLowerCase())) return;
    const companion: Companion = { path: candidate.path, sourcePath: candidate.entry.path, file: candidate.entry.file, source: 'manual' };
    updateGroup(group.id, current => withGroupCompanions(current, [...current.companions, companion]));
  }

  function removeCompanion(group: FolderGroup, companion: Companion) {
    if (stage !== 'review') return;
    updateGroup(group.id, current =>
      withGroupCompanions(
        current,
        current.companions.filter(item => item.sourcePath !== companion.sourcePath || item.path !== companion.path),
      ),
    );
  }

  function confirmAllSuggested() {
    setConfirmed(previous => {
      const next = { ...previous };
      for (const group of visibleGroups) if (hasSuggestions(group)) next[group.id] = true;
      return next;
    });
  }

  async function runItems(items: UploadGroupItem[]) {
    if (items.length === 0) return;
    const controller = new AbortController();
    abortQueue.current = controller;
    const rid = runId.current;
    const token = ++uploadRun.current;
    setError('');
    setStage('uploading');
    setQueueStates(previous => {
      const next = { ...previous };
      for (const item of items) next[item.id] = { status: 'queued', progress: 0, attempts: 0 };
      return next;
    });
    try {
      const result = await runUploadQueue(items, {
        signal: controller.signal,
        concurrency: 2,
        onUpdate: (id, state) => {
          if (rid !== runId.current || uploadRun.current !== token || !mounted.current) return;
          if (state.status === 'done') addedSinceRefresh.current = true;
          setQueueStates(previous => ({ ...previous, [id]: state }));
        },
        upload: (item, signal, onProgress) =>
          api.upload(
            item.group.file,
            item.key,
            signal,
            onProgress,
            item.group.companions.map(companion => ({ file: companion.file, path: companion.path })),
          ),
      });
      if (rid !== runId.current || uploadRun.current !== token || !mounted.current) return;
      setQueueStates(previous => {
        const next = { ...previous };
        for (const [id, state] of result) next[id] = state;
        return next;
      });
      if ([...result.values()].some(state => state.status === 'done')) addedSinceRefresh.current = true;
      if (addedSinceRefresh.current) {
        addedSinceRefresh.current = false;
        onChanged();
      }
      setStage('done');
    } catch (caught) {
      if (rid !== runId.current || uploadRun.current !== token || !mounted.current) return;
      setError(caught instanceof Error ? caught.message : 'Upload failed.');
      setStage('done');
    } finally {
      if (rid === runId.current && uploadRun.current === token) abortQueue.current = undefined;
    }
  }

  function startUpload() {
    if (pendingConfirmation.length > 0) return;
    const items: UploadGroupItem[] = includedGroups.filter(group => !needsConfirmation(group)).map(group => {
      let key = keys.current.get(group.id);
      if (!key) {
        key = crypto.randomUUID();
        keys.current.set(group.id, key);
      }
      return { id: group.id, key, group };
    });
    setQueuedIds(items.map(item => item.id));
    void runItems(items);
  }

  function retryFailures() {
    const items: UploadGroupItem[] = queuedIds
      .filter(id => queueStates[id]?.status === 'failed')
      .map(id => {
        const group = visibleGroups.find(item => item.id === id);
        if (!group) return undefined;
        let key = keys.current.get(id);
        if (!key) {
          key = crypto.randomUUID();
          keys.current.set(id, key);
        }
        return { id, key, group };
      })
      .filter((item): item is UploadGroupItem => !!item);
    void runItems(items);
  }

  const pageCount = Math.max(1, Math.ceil(visibleGroups.length / PAGE_SIZE));
  const safeGroupPage = Math.min(groupPage, pageCount);
  const startIndex = (safeGroupPage - 1) * PAGE_SIZE;
  const pageGroups = visibleGroups.slice(startIndex, startIndex + PAGE_SIZE);
  const skippedPageCount = Math.max(1, Math.ceil((plan?.skipped.length ?? 0) / PAGE_SIZE));
  const safeSkippedPage = Math.min(skippedPage, skippedPageCount);
  const skippedStart = (safeSkippedPage - 1) * PAGE_SIZE;
  const pageSkipped = plan ? plan.skipped.slice(skippedStart, skippedStart + PAGE_SIZE) : [];
  const locked = stage !== 'review';

  return (
    <AddFolderControls open={open} onOpenChange={handleOpenChange}>
      {stage === 'pick' && (
        <div className="form-stack">
          <label>
            Folder
            <input
              key={inputKey}
              type="file"
              multiple
              {...({ webkitdirectory: '' } as Record<string, string>)}
              onChange={event => void chooseFolder(event.target.files)}
            />
          </label>
          <p>Nothing is uploaded until you review the groups and press Upload. Hidden files and folders, empty files and files over 150 MiB are skipped.</p>
          {error && <p role="alert">{error}</p>}
          {statusMessage && <p role="status">{statusMessage}</p>}
        </div>
      )}
      {stage === 'preparing' && (
        <div className="form-stack">
          <progress aria-label="Folder check progress" value={prepProgress.done} max={Math.max(1, prepProgress.total)} />
          <p role="status">{prepProgress.phase}</p>
          {error && <p role="alert">{error}</p>}
          <div className="actions">
            <Button variant="outline" onClick={() => abortPrep.current?.abort()}>
              Cancel check
            </Button>
          </div>
        </div>
      )}
      {(stage === 'review' || stage === 'uploading' || stage === 'done') && plan && (
        <>
          <div className="folder-review-header">
            <h3 ref={reviewHeading} tabIndex={-1}>
              Review folder
            </h3>
            <p className="folder-totals">
              Groups: {visibleGroups.length} · Included: {includedGroups.length} · Files: {includedFiles} · Size: {formatSize(includedBytes)} · Duplicates:{' '}
              {duplicateCount} · Blocked: {blockedCount} · Skipped files: {plan.skipped.length}
            </p>
          </div>
          {stage === 'uploading' && (
            <div className="folder-progress">
              <progress aria-label="Overall upload progress" value={overallPercent} max={100} />
              <p role="status">
                Uploading: {addedCount} added, {failedCount} failed, {cancelledCount} cancelled of {queuedIds.length} groups · {overallPercent}% overall
              </p>
              <div className="actions">
                <Button variant="outline" onClick={() => abortQueue.current?.abort()}>
                  Cancel uploads
                </Button>
              </div>
            </div>
          )}
          {stage === 'done' && (
            <div className="folder-summary">
              <p role="status">
                Added {addedCount} · Failed {failedCount} · Cancelled {cancelledCount} · Skipped {skippedGroups} groups · {plan.skipped.length} files skipped
                during scan
              </p>
              {failedCount > 0 && (
                <div className="actions">
                  <Button onClick={retryFailures}>Retry failed groups ({failedCount})</Button>
                </div>
              )}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {stage === 'review' && (pendingConfirmation.length > 0 || canConfirmAll) && (
            <div className="folder-review-actions">
              {pendingConfirmation.length > 0 && (
                <p role="status">
                  Confirm suggested textures for {pendingConfirmation.length} included {pendingConfirmation.length === 1 ? 'group' : 'groups'} before uploading:{' '}
                  {pendingConfirmation.map(group => group.name).join(', ')}.
                </p>
              )}
              {canConfirmAll && (
                <div className="actions">
                  <Button variant="outline" onClick={confirmAllSuggested}>
                    Confirm all suggested textures
                  </Button>
                </div>
              )}
            </div>
          )}
          <div className="folder-table-wrap">
            <table className="folder-table">
              <caption>Groups to add</caption>
              <thead>
                <tr>
                  <th scope="col">Group</th>
                  <th scope="col">Files</th>
                  <th scope="col">Textures</th>
                  <th scope="col">Duplicate</th>
                  <th scope="col">Problems</th>
                </tr>
              </thead>
              <tbody>
                {pageGroups.map(group => {
                  const info = duplicates.get(group.id);
                  const included = isIncluded(group);
                  const duplicate = !!info && (info.library.length > 0 || info.sameFolder.length > 0);
                  const state = queueStates[group.id];
                  const candidates = plan && group.type === 'model' ? candidateCompanions(plan, group) : [];
                  const suggested = hasSuggestions(group);
                  const confirmNeeded = needsConfirmation(group);
                  return (
                    <tr key={group.id}>
                      <td data-label="Group">
                        <label className="folder-group-label">
                          <input
                            type="checkbox"
                            aria-label={'Include ' + group.path}
                            checked={included}
                            disabled={locked || group.blocked}
                            onChange={event => {
                              const checked = event.target.checked;
                              setIncludedOverrides(previous => ({ ...previous, [group.id]: checked }));
                            }}
                          />
                          <span>
                            <strong>{group.name}</strong>
                            <small>
                              {group.path} · {group.kind.toUpperCase()} · {group.type}
                            </small>
                          </span>
                        </label>
                        {state && (
                          <div className="folder-upload-state">
                            {(state.status === 'uploading' || state.status === 'queued') && (
                              <progress aria-label={'Upload progress for ' + group.name} value={state.progress} max={100} />
                            )}
                            <span>{uploadStatusText(state)}</span>
                          </div>
                        )}
                      </td>
                      <td data-label="Files">
                        {1 + group.companions.length} {1 + group.companions.length === 1 ? 'file' : 'files'} · {formatSize(group.size)}
                      </td>
                      <td data-label="Textures">
                        {group.type === 'model' ? (
                          <>
                            {group.companions.length > 0 ? (
                              <ul className="companion-list">
                                {group.companions.map(companion => (
                                  <li key={companion.sourcePath + '|' + companion.path}>
                                    <code>{companion.path}</code>
                                    <small>{companionLabel(companion)}</small>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      className="button-small"
                                      disabled={locked}
                                      aria-label={'Remove ' + companion.path + ' from ' + group.name}
                                      onClick={() => removeCompanion(group, companion)}
                                    >
                                      Remove
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            ) : (
                              <p className="folder-muted">No companion textures.</p>
                            )}
                            {suggested && (
                              <label className="folder-confirm">
                                <input
                                  type="checkbox"
                                  aria-label={'Confirm suggested textures for ' + group.name}
                                  checked={!!confirmed[group.id]}
                                  disabled={locked}
                                  onChange={event => {
                                    const checked = event.target.checked;
                                    setConfirmed(previous => ({ ...previous, [group.id]: checked }));
                                  }}
                                />
                                <span>{confirmed[group.id] ? 'Suggested textures confirmed' : 'Confirm suggested textures'}</span>
                              </label>
                            )}
                            {confirmNeeded && <p className="folder-warning">Needs confirmation before upload.</p>}
                            {candidates.length > 0 && (
                              <select
                                aria-label={'Add texture to ' + group.name}
                                value=""
                                disabled={locked}
                                onChange={event => {
                                  const value = event.target.value;
                                  if (value) addCompanion(group, value);
                                }}
                              >
                                <option value="">Add file…</option>
                                {candidates.map(candidate => (
                                  <option key={candidate.entry.path} value={candidate.path}>
                                    {candidate.path}
                                  </option>
                                ))}
                              </select>
                            )}
                          </>
                        ) : (
                          <span className="folder-muted">Not applicable</span>
                        )}
                      </td>
                      <td data-label="Duplicate">
                        <span>{duplicateReason(info)}</span>
                        {duplicate && includedOverrides[group.id] === undefined && <small className="folder-muted"> · excluded by default</small>}
                      </td>
                      <td data-label="Problems">
                        {group.blocked && <strong className="folder-blocked">Cannot upload</strong>}
                        {group.problems.length > 0 && (
                          <ul className="folder-problems">
                            {group.problems.map((problem, index) => (
                              <li key={index}>{problem}</li>
                            ))}
                          </ul>
                        )}
                        {group.notes.length > 0 && (
                          <ul className="folder-notes">
                            {group.notes.map((note, index) => (
                              <li key={index}>{note}</li>
                            ))}
                          </ul>
                        )}
                        {group.problems.length === 0 && group.notes.length === 0 && <span className="folder-muted">None</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <nav aria-label="Group pages" className="folder-pagination">
            <Button
              variant="outline"
              aria-label="Previous group page"
              disabled={safeGroupPage <= 1}
              onClick={() => setGroupPage(safeGroupPage - 1)}
            >
              Previous
            </Button>
            <span>
              Page {safeGroupPage} of {pageCount} · groups {visibleGroups.length === 0 ? 0 : startIndex + 1}–{Math.min(startIndex + PAGE_SIZE, visibleGroups.length)}{' '}
              of {visibleGroups.length}
            </span>
            <Button variant="outline" aria-label="Next group page" disabled={safeGroupPage >= pageCount} onClick={() => setGroupPage(safeGroupPage + 1)}>
              Next
            </Button>
          </nav>
          {plan.skipped.length > 0 && (
            <section aria-label="Skipped files" className="folder-skipped">
              <h4>Skipped files ({plan.skipped.length})</h4>
              <ul>
                {pageSkipped.map(file => (
                  <li key={file.path}>
                    <code>{file.path}</code> — {file.reason}
                  </li>
                ))}
              </ul>
              {skippedPageCount > 1 && (
                <nav aria-label="Skipped pages" className="folder-pagination">
                  <Button
                    variant="outline"
                    aria-label="Previous skipped page"
                    disabled={safeSkippedPage <= 1}
                    onClick={() => setSkippedPage(safeSkippedPage - 1)}
                  >
                    Previous
                  </Button>
                  <span>
                    Page {safeSkippedPage} of {skippedPageCount}
                  </span>
                  <Button
                    variant="outline"
                    aria-label="Next skipped page"
                    disabled={safeSkippedPage >= skippedPageCount}
                    onClick={() => setSkippedPage(safeSkippedPage + 1)}
                  >
                    Next
                  </Button>
                </nav>
              )}
            </section>
          )}
          {stage === 'review' && (
            <div className="actions">
              <Button disabled={includedGroups.length === 0 || pendingConfirmation.length > 0} onClick={startUpload}>
                Upload {includedGroups.length} {includedGroups.length === 1 ? 'group' : 'groups'}
              </Button>
              <Button variant="outline" onClick={clearSelection}>
                Choose another folder
              </Button>
            </div>
          )}
        </>
      )}
    </AddFolderControls>
  );
}
