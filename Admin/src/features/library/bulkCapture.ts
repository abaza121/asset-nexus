import { ApiError, type Asset, type Capture } from '../../api/client';
import { shouldReuseIntentKey } from './assetLifecycle';
import { BulkDefinitiveError, type BulkTask } from './bulkRunner';
import { knownCaptureJobId, rememberCaptureJob } from './captureJobs';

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
  stallMs?: number;
}

const SUPPORTED = new Set(['obj', 'fbx', 'png', 'jpg', 'jpeg']);

function seconds(ms: number): string {
  return String(Math.max(1, Math.round(ms / 1000)));
}

function jobFromUnknown(value: unknown): value is Capture {
  return !!value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string';
}

export function createCaptureTask(api: CaptureApi, options: CaptureTaskOptions = {}): BulkTask {
  const knownJob = options.knownJobId ?? knownCaptureJobId;
  const pollDelayMs = options.pollDelayMs ?? 500;
  const queueDelayMs = options.queueDelayMs ?? 500;
  const stallMs = options.stallMs ?? 15000;
  const ownedJobs = new Map<string, string>();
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
          if (signal.aborted) throw error;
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

    let job: Capture | undefined;
    const started = Date.now();
    while (!job) {
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (ownJobId) {
        job = await api.capture(ownJobId, signal);
        break;
      }
      try {
        const created = await api.requestCapture(asset, context.key, signal);
        if (jobFromUnknown(created)) {
          rememberJob(asset, created);
          job = created;
          break;
        }
        throw new BulkDefinitiveError('Capture request returned an unexpected job.');
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof BulkDefinitiveError) throw error;
        if (error instanceof ApiError && error.status === 503 && error.code === 'BUSY') {
          if (Date.now() - started >= stallMs) {
            throw new BulkDefinitiveError('Capture queue made no progress for ' + seconds(stallMs) + 's; the capture worker may not be running.');
          }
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
    let lastChange = Date.now();
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      ownedJobs.delete(asset.id);
      options.onJobSettled?.(current.id);
    };
    while (true) {
      if (current.status === 'succeeded') {
        settle();
        return { status: 'succeeded', reason: 'Capture succeeded.' };
      }
      if (current.status === 'failed') {
        settle();
        const code = current.errorCode;
        throw new BulkDefinitiveError(
          'Capture failed' +
            (code ? ': ' + code : '') +
            '.' +
            (code === 'WORKER_LOST' || code === 'WORKER_UNAVAILABLE' ? ' The capture worker may not be running.' : ''),
        );
      }
      if (current.status === 'canceled') {
        settle();
        throw new BulkDefinitiveError('Capture was canceled.');
      }
      if (Date.now() - lastChange >= stallMs) {
        throw new BulkDefinitiveError('No capture progress for ' + seconds(stallMs) + 's; the capture worker may not be running.');
      }
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const next = await api.capture(current.id, signal);
        if (next.status !== current.status) lastChange = Date.now();
        const wasActive = next.status === 'queued' || next.status === 'running';
        current = next;
        if (wasActive) {
          await context.sleep(pollDelayMs);
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        }
      } catch (error) {
        if (signal.aborted) throw error;
        if (shouldReuseIntentKey(error)) throw error;
        settle();
        throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the capture status.');
      }
    }
  };
}
