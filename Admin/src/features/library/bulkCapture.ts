import { ApiError, type Asset, type Capture } from '../../api/client';
import { shouldReuseIntentKey } from './assetLifecycle';
import { BulkDefinitiveError, type BulkOutcome, type BulkTask } from './bulkRunner';
import { knownCaptureJobId, rememberCaptureJob } from './captureJobs';
import { abortError } from './queueUtils';

export interface CaptureApi {
  asset(id: string, signal: AbortSignal): Promise<Asset>;
  requestCapture(asset: Asset, key: string, signal?: AbortSignal): Promise<Capture>;
  capture(id: string, signal: AbortSignal): Promise<Capture>;
}

export interface CaptureTaskOptions {
  knownJobId?: (asset: Asset) => string | undefined;
  onJobCreated?: (assetId: string, jobId: string) => void;
  onJobSettled?: (jobId: string) => void;
  pollDelayMs?: number;
  queueDelayMs?: number;
  hintAfterMs?: number;
  now?: () => number;
}

const SUPPORTED = new Set(['obj', 'fbx', 'png', 'jpg', 'jpeg']);
const CAPTURE_HINT = 'No capture progress yet; the capture worker may not be running.';

function isAbortError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError';
}

function jobFromUnknown(value: unknown): value is Capture {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string';
}

function failedReason(job: Capture): string {
  const code = job.errorCode;
  return (
    'Capture failed' +
    (code ? ': ' + code : '') +
    '.' +
    (code === 'WORKER_LOST' || code === 'WORKER_UNAVAILABLE' ? ' The capture worker may not be running.' : '')
  );
}

export function createCaptureTask(api: CaptureApi, options: CaptureTaskOptions = {}): BulkTask {
  const knownJob = options.knownJobId ?? knownCaptureJobId;
  const pollDelayMs = options.pollDelayMs ?? 500;
  const queueDelayMs = options.queueDelayMs ?? 500;
  const hintAfterMs = options.hintAfterMs ?? 15000;
  const now = options.now ?? (() => Date.now());
  const ownedJobs = new Map<string, string>();
  let sharedProgress = now();
  const markProgress = () => {
    sharedProgress = Math.max(sharedProgress, now());
  };
  const rememberJob = (asset: Asset, job: Capture) => {
    ownedJobs.set(asset.id, job.id);
    options.onJobCreated?.(asset.id, job.id);
    rememberCaptureJob(asset, job.id);
  };
  return async (item, context) => {
    const signal = context.signal;
    let asset: Asset;
    try {
      asset = await api.asset(item.id, signal);
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error instanceof ApiError && error.status === 404) return { status: 'skipped', reason: 'Asset was deleted or no longer exists.' };
      if (shouldReuseIntentKey(error)) throw error;
      throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the asset.');
    }
    if (asset.archivedAt) return { status: 'skipped', reason: 'Archived assets cannot be captured.' };
    if (!asset.available) return { status: 'skipped', reason: 'Asset is unavailable.' };
    const extension = asset.extension.toLowerCase();
    if (!SUPPORTED.has(extension)) {
      return {
        status: 'skipped',
        reason:
          extension === 'blend'
            ? 'Browser capture is unavailable for .blend assets.'
            : 'This format has no supported visual capture.',
      };
    }
    const ownJobId = ownedJobs.get(asset.id);
    if (!ownJobId) {
      const existingId = knownJob(asset);
      if (existingId) {
        try {
          const existing = await api.capture(existingId, signal);
          if (existing.status === 'queued' || existing.status === 'running') {
            return { status: 'skipped', reason: 'A capture is already running for this asset.' };
          }
        } catch (error) {
          if (signal.aborted || isAbortError(error)) {
            if (isAbortError(error)) throw error;
            throw abortError();
          }
          if (error instanceof ApiError && error.status === 404) {
            /* no active known job */
          } else if (shouldReuseIntentKey(error)) {
            throw error;
          } else {
            throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not check the existing capture.');
          }
        }
      }
    }

    let currentNote: string | undefined;
    const setHint = (value: string | undefined) => {
      if (currentNote === value) return;
      currentNote = value;
      context.setNote(value);
    };
    const checkHint = (lastOwnProgress: number) => {
      const lastProgress = Math.max(lastOwnProgress, sharedProgress);
      if (now() - lastProgress >= hintAfterMs) setHint(CAPTURE_HINT);
      else setHint(undefined);
    };

    let job: Capture | undefined;
    let lastOwnProgress = now();
    while (!job) {
      if (signal.aborted) throw abortError();
      checkHint(lastOwnProgress);
      if (ownJobId) {
        try {
          job = await api.capture(ownJobId, signal);
        } catch (error) {
          if (isAbortError(error) || signal.aborted) throw isAbortError(error) ? error : abortError();
          if (shouldReuseIntentKey(error)) throw error;
          throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the capture job.');
        }
        markProgress();
        setHint(undefined);
        break;
      }
      if (signal.aborted) throw abortError();
      try {
        const created = await context.commit(() => api.requestCapture(asset, context.key));
        if (!jobFromUnknown(created)) throw new BulkDefinitiveError('Capture request returned an unexpected job.');
        markProgress();
        rememberJob(asset, created);
        lastOwnProgress = now();
        setHint(undefined);
        if (created.status === 'succeeded') {
          ownedJobs.delete(asset.id);
          options.onJobSettled?.(created.id);
          return { status: 'succeeded', reason: 'Capture succeeded.' };
        }
        if (created.status === 'failed' || created.status === 'canceled') {
          ownedJobs.delete(asset.id);
          options.onJobSettled?.(created.id);
          throw new BulkDefinitiveError(created.status === 'failed' ? failedReason(created) : 'Capture was canceled.');
        }
        if (signal.aborted) {
          throw abortError('Cancelled after creating the capture job; the job was queued for cancellation.');
        }
        job = created;
        break;
      } catch (error) {
        if (error instanceof BulkDefinitiveError) throw error;
        if (isAbortError(error)) throw error;
        if (signal.aborted) {
          if (error instanceof ApiError && error.code === 'WORKER_UNAVAILABLE') {
            throw new BulkDefinitiveError('Capture failed: the local capture worker or capture bundle is unavailable.');
          }
          throw abortError();
        }
        if (error instanceof ApiError && error.status === 503 && error.code === 'BUSY') {
          context.rotateKey();
          await context.sleep(queueDelayMs);
          continue;
        }
        if (error instanceof ApiError && error.code === 'WORKER_UNAVAILABLE') {
          throw new BulkDefinitiveError('Capture failed: the local capture worker or capture bundle is unavailable.');
        }
        if (shouldReuseIntentKey(error)) throw error;
        throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not create the capture job.');
      }
    }

    let current = job;
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      ownedJobs.delete(asset.id);
      options.onJobSettled?.(current.id);
    };
    const terminal = (value: Capture): BulkOutcome | undefined => {
      if (value.status === 'succeeded') {
        markProgress();
        setHint(undefined);
        settle();
        return { status: 'succeeded', reason: 'Capture succeeded.' };
      }
      if (value.status === 'failed') {
        markProgress();
        setHint(undefined);
        settle();
        throw new BulkDefinitiveError(failedReason(value));
      }
      if (value.status === 'canceled') {
        markProgress();
        setHint(undefined);
        settle();
        throw new BulkDefinitiveError('Capture was canceled.');
      }
      return undefined;
    };
    while (true) {
      const finished = terminal(current);
      if (finished) return finished;
      checkHint(lastOwnProgress);
      if (signal.aborted) throw abortError();
      try {
        const next = await api.capture(current.id, signal);
        if (next.status !== current.status) {
          lastOwnProgress = now();
          markProgress();
          setHint(undefined);
        }
        current = next;
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw isAbortError(error) ? error : abortError();
        if (shouldReuseIntentKey(error)) throw error;
        settle();
        throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the capture status.');
      }
      const after = terminal(current);
      if (after) return after;
      await context.sleep(pollDelayMs);
    }
  };
}
