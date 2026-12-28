import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export interface ValidatedTagResult {
  tags: string[];
  description: string;
  confidence: number;
}

export interface AutoTagStateEntry {
  assetId: string;
  assetRevision: string;
  expectedVersion: number;
  captureKey: string;
  suggestionKey: string;
  captureId?: string;
  suggestionId?: string;
  validated?: ValidatedTagResult;
  provider?: string;
  requestedModel?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  materialsIncomplete?: boolean;
}

export interface AutoTagState {
  version: 1;
  server: string;
  provider?: string;
  model?: string;
  entries: Record<string, AutoTagStateEntry>;
}

export function stateKey(assetId: string, revision: string): string {
  return assetId + ':' + revision;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export async function loadState(path: string, server: string): Promise<AutoTagState> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('State file must be an ordinary owned file.');
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.entries)) throw new Error('State file has an unsupported shape.');
    if (typeof parsed.server !== 'string' || parsed.server === '') {
      throw new Error('State file has no server origin; use a new state file or restore the matching one.');
    }
    if (parsed.server !== server) {
      throw new Error('State file belongs to ' + parsed.server + ', not ' + server + '. Use a matching state file or a different --state-file.');
    }
    if ((parsed.provider !== undefined && typeof parsed.provider !== 'string') || (parsed.model !== undefined && typeof parsed.model !== 'string')) {
      throw new Error('State file has invalid provider or model fields.');
    }
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (!isRecord(value) || typeof value.assetId !== 'string' || typeof value.assetRevision !== 'string' || key !== value.assetId + ':' + value.assetRevision || !Number.isInteger(value.expectedVersion) || typeof value.captureKey !== 'string' || typeof value.suggestionKey !== 'string' || (value.provider !== undefined && typeof value.provider !== 'string') || (value.requestedModel !== undefined && typeof value.requestedModel !== 'string') || (value.model !== undefined && typeof value.model !== 'string') || (value.materialsIncomplete !== undefined && typeof value.materialsIncomplete !== 'boolean')) {
        throw new Error('State file has an invalid entry for ' + key + '.');
      }
    }
    return parsed as unknown as AutoTagState;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return { version: 1, server, entries: {} };
    throw error;
  }
}

export async function saveState(path: string, state: AutoTagState): Promise<void> {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true });
  const temporary = target + '.' + randomUUID() + '.tmp';
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(state, null, 2) + '\n');
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, target);
}
