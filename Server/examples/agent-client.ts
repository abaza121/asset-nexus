// Shared loopback agent client used by the reference annotate workflow and the Admin auto-tag tool.
import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';

export interface AgentAsset {
  id: string;
  revision: string;
  extension: string;
  available: boolean;
  type: string;
  archivedAt?: string | null;
  name?: string;
  relativePath?: string;
}

export interface AgentCaptureView {
  name: string;
  sha256: string;
}

export interface AgentCaptureManifest {
  views: AgentCaptureView[];
  rendererVersion?: string;
  warnings?: string[];
  [key: string]: unknown;
}

export interface AgentCapture {
  id: string;
  assetRevision: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'canceled';
  assetId?: string;
  errorCode?: string | null;
  manifest?: AgentCaptureManifest | null;
  statusUrl?: string;
}

export interface EvidenceImage {
  name: string;
  bytes: Uint8Array;
}

export class AgentClientError extends Error {
  status: number;
  code: string | undefined;
  retryAfterSeconds: number | undefined;
  constructor(status: number, code: string | undefined, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AgentClientError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export function validateAgentConnection(server: string, token: string): void {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(server) || !/^[a-f0-9]{64}$/.test(token)) {
    throw new Error('Use an exact loopback origin and operator-created agent token.');
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid local API object.');
  return value as Record<string, unknown>;
}

export function parseAgentAsset(value: unknown): AgentAsset {
  const record = asRecord(value);
  if (
    typeof record.id !== 'string' ||
    typeof record.revision !== 'string' ||
    typeof record.extension !== 'string' ||
    typeof record.available !== 'boolean' ||
    !['model', 'image', 'audio'].includes(String(record.type))
  ) {
    throw new Error('Invalid asset fields.');
  }
  return record as unknown as AgentAsset;
}

export function parseAgentCapture(value: unknown): AgentCapture {
  const record = asRecord(value);
  if (
    typeof record.id !== 'string' ||
    typeof record.assetRevision !== 'string' ||
    !['queued', 'running', 'succeeded', 'failed', 'canceled'].includes(String(record.status))
  ) {
    throw new Error('Invalid capture response.');
  }
  return record as unknown as AgentCapture;
}

export interface AgentClientOptions {
  timeoutMs?: number;
  pause?: (ms: number) => Promise<void>;
}

export class AgentClient {
  readonly server: string;
  private readonly token: string;
  private readonly timeoutMs: number;
  private readonly pause: (ms: number) => Promise<void>;

  constructor(server: string, token: string, options: AgentClientOptions = {}) {
    validateAgentConnection(server, token);
    this.server = server;
    this.token = token;
    this.timeoutMs = options.timeoutMs ?? 10000;
    this.pause = options.pause ?? (ms => pause(ms));
  }

  async request<T = unknown>(path: string, method = 'GET', body?: unknown, key?: string): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await fetch(this.server + path, {
          method,
          redirect: 'error',
          headers: {
            Authorization: 'Bearer ' + this.token,
            ...(body !== undefined ? { 'Content-Type': 'application/json', 'Idempotency-Key': key ?? '' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch {
        if (attempt === 2) throw new Error('Transport outcome unknown. Rerun with this same intent file.');
        await this.pause(1000);
        continue;
      }
      if (response.status === 429 && attempt < 2) {
        const seconds = Math.min(60, Math.max(1, Number(response.headers.get('retry-after') ?? 1)));
        await this.pause(seconds * 1000);
        continue;
      }
      if (!response.ok) {
        let code: string | undefined;
        let message = 'Local API refused the request (' + response.status + '). The original intent is preserved.';
        try {
          const payload = (await response.json()) as { error?: { code?: string; message?: string } };
          code = payload.error?.code;
          if (payload.error?.message) message = payload.error.message + (code ? ' [' + code + ']' : '');
        } catch {
          /* Keep the generic refusal text. */
        }
        const retryAfterHeader = Number(response.headers.get('retry-after') ?? NaN);
        const retryAfterSeconds = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0 ? retryAfterHeader : undefined;
        throw new AgentClientError(response.status, code, message, retryAfterSeconds);
      }
      return (await response.json()) as T;
    }
    throw new Error('Local request did not complete.');
  }

  async evidence(captureId: string, viewName: string, sha256: string): Promise<Uint8Array> {
    const response = await fetch(this.server + '/api/v1/captures/' + captureId + '/images/' + viewName + '.png', {
      headers: { Authorization: 'Bearer ' + this.token },
      redirect: 'error',
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok || !response.body) throw new Error('Evidence read failed.');
    const reader = response.body.getReader();
    let size = 0;
    const hash = createHash('sha256');
    const chunks: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Evidence exceeds budget.');
      }
      hash.update(value);
      chunks.push(value);
    }
    if (hash.digest('hex') !== sha256) throw new Error('Evidence hash mismatch.');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  }
}

export async function waitForCapture(
  client: AgentClient,
  captureId: string,
  options: { maxPolls?: number; pollIntervalMs?: number; pause?: (ms: number) => Promise<void> } = {},
): Promise<AgentCapture> {
  const maxPolls = options.maxPolls ?? 90;
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const wait = options.pause ?? (ms => pause(ms));
  const readJob = async (): Promise<AgentCapture> => {
    for (;;) {
      try {
        return parseAgentCapture(await client.request('/api/v1/captures/' + captureId));
      } catch (error) {
        if (error instanceof AgentClientError && error.status === 429) {
          const seconds = error.retryAfterSeconds ?? Math.max(1, Math.ceil(pollIntervalMs / 1000));
          await wait(Math.max(1000, seconds * 1000));
          continue;
        }
        throw error;
      }
    }
  };
  let job = await readJob();
  for (let attempts = 0; job.status === 'queued' || job.status === 'running'; attempts++) {
    if (attempts >= maxPolls) throw new Error('Capture remains pending; rerun this same intent.');
    await wait(pollIntervalMs);
    job = await readJob();
  }
  return job;
}

export async function downloadEvidence(client: AgentClient, captureId: string, manifest: AgentCaptureManifest | null | undefined): Promise<EvidenceImage[]> {
  if (!manifest || !Array.isArray(manifest.views) || manifest.views.length < 1 || manifest.views.length > 4) {
    throw new Error('Invalid evidence manifest.');
  }
  const images: EvidenceImage[] = [];
  for (const view of manifest.views) {
    if (!['front', 'right', 'back', 'isometric', 'image'].includes(view.name) || !/^[a-f0-9]{64}$/.test(view.sha256)) {
      throw new Error('Invalid evidence view.');
    }
    images.push({ name: view.name, bytes: await client.evidence(captureId, view.name, view.sha256) });
  }
  return images;
}
