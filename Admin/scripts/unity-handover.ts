import type { ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { startService, type Service } from '../e2e/fixture';
import { startWorker } from '../e2e/agent-fixture';
import {
  annotateFillerAssets,
  ARCHIVED_ASSET_NAME,
  CAPTURED_JOURNEY_NAMES,
  FILLER_COUNT,
  JOURNEY_DESCRIPTION,
  JOURNEY_TAGS,
  TAGGED_JOURNEY_NAMES,
  journeyFolderFiles,
  writeFillerFiles,
  type JourneyFolderFiles,
} from './library-fixture';

interface AssetRecord {
  id: string;
  name: string;
  type: string;
  extension: string;
  revision: string;
  archivedAt: string | null;
}

function auth(service: Service) {
  return { Authorization: 'Bearer ' + service.tokens.admin };
}

async function expectJson<T>(response: Response, expectedStatus: number, label: string): Promise<T> {
  const text = await response.text();
  if (response.status !== expectedStatus) throw new Error(label + ' failed (' + response.status + '): ' + text.slice(0, 300));
  return JSON.parse(text) as T;
}

async function rescanAndWait(service: Service): Promise<void> {
  const created = await fetch(service.origin + '/api/v1/rescans', {
    method: 'POST',
    headers: { ...auth(service), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: '{}',
  });
  const job = await expectJson<{ id: string; status: string; statusUrl: string }>(created, 202, 'Rescan request');
  for (let attempt = 0; attempt < 200; attempt++) {
    const status = await expectJson<{ status: string; count?: number; errorCode?: string }>(
      await fetch(service.origin + job.statusUrl, { headers: auth(service) }),
      200,
      'Rescan status',
    );
    if (status.status === 'succeeded') return;
    if (status.status === 'failed') throw new Error('Rescan failed: ' + (status.errorCode ?? 'unknown'));
    await pause(100);
  }
  throw new Error('Rescan did not finish in time.');
}

function multipartBody(parts: Array<{ field: string; filename: string; bytes: Buffer }>): { body: Buffer; contentType: string } {
  const boundary = '----asset-nexus-f1-' + randomUUID();
  const chunks: Buffer[] = [];
  for (const part of parts) {
    chunks.push(
      Buffer.from(
        '--' + boundary + '\r\n' +
          'Content-Disposition: form-data; name="' + part.field + '"; filename="' + part.filename + '"\r\n' +
          'Content-Type: application/octet-stream\r\n\r\n',
      ),
    );
    chunks.push(part.bytes);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from('--' + boundary + '--\r\n'));
  return { body: Buffer.concat(chunks), contentType: 'multipart/form-data; boundary=' + boundary };
}

async function uploadAsset(
  service: Service,
  filename: string,
  bytes: Buffer,
  companions: Array<{ path: string; bytes: Buffer }> = [],
): Promise<AssetRecord> {
  const parts = [{ field: 'file', filename, bytes }];
  for (const companion of companions) parts.push({ field: 'companion', filename: companion.path, bytes: companion.bytes });
  const multipart = multipartBody(parts);
  const response = await fetch(service.origin + '/api/v1/assets', {
    method: 'POST',
    headers: { ...auth(service), 'Content-Type': multipart.contentType, 'Idempotency-Key': randomUUID() },
    body: multipart.body as unknown as BodyInit,
  });
  return await expectJson<AssetRecord>(response, 201, 'Upload ' + filename);
}

async function annotateAsset(service: Service, asset: AssetRecord): Promise<void> {
  const response = await fetch(service.origin + '/api/v1/assets/' + asset.id + '/annotations', {
    method: 'PATCH',
    headers: { ...auth(service), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({
      assetRevision: asset.revision,
      expectedVersion: 0,
      tags: [...JOURNEY_TAGS],
      description: JOURNEY_DESCRIPTION,
    }),
  });
  await expectJson(response, 200, 'Annotate ' + asset.name);
}

async function captureAssets(service: Service, selected: AssetRecord[]): Promise<void> {
  const jobs: Array<{ id: string; name: string }> = [];
  for (const asset of selected) {
    const preset = asset.type === 'model' ? 'model-v1' : 'image-v1';
    const response = await fetch(service.origin + '/api/v1/assets/' + asset.id + '/captures', {
      method: 'POST',
      headers: { ...auth(service), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ assetRevision: asset.revision, preset }),
    });
    const job = await expectJson<{ id: string }>(response, 202, 'Capture request for ' + asset.name);
    jobs.push({ id: job.id, name: asset.name });
  }
  const deadline = Date.now() + 120000;
  for (const job of jobs) {
    for (;;) {
      if (Date.now() > deadline) throw new Error('Capture timed out for ' + job.name);
      const status = await expectJson<{ status: string; errorCode?: string | null }>(
        await fetch(service.origin + '/api/v1/captures/' + job.id, { headers: auth(service) }),
        200,
        'Capture status for ' + job.name,
      );
      if (status.status === 'succeeded') break;
      if (status.status === 'failed' || status.status === 'canceled') {
        throw new Error('Capture ' + status.status + ' for ' + job.name + (status.errorCode ? ': ' + status.errorCode : ''));
      }
      await pause(250);
    }
  }
}

async function archiveAsset(service: Service, asset: AssetRecord): Promise<void> {
  const response = await fetch(service.origin + '/api/v1/assets/' + asset.id + '/archive', {
    method: 'POST',
    headers: { ...auth(service), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: '{}',
  });
  const archived = await expectJson<AssetRecord>(response, 200, 'Archive ' + asset.name);
  if (!archived.archivedAt) throw new Error('Archive response did not include archivedAt.');
}

async function main(): Promise<void> {
  let service: Service | undefined;
  let worker: ChildProcess | undefined;
  let workerStopped = false;
  const stopWorker = async () => {
    if (workerStopped) return;
    workerStopped = true;
    if (!worker || worker.exitCode !== null || worker.signalCode !== null) return;
    await new Promise<void>(resolve => {
      worker!.once('exit', () => resolve());
      worker!.kill();
    });
  };
  const cleanup = async () => {
    await stopWorker();
    if (service) await service.stop();
  };
  const removeOwnedDirectory = () => {
    if (!service) return;
    try {
      const directory = resolve(service.directory);
      const marker = join(directory, 'owned-fixture');
      if (
        directory.startsWith(resolve(tmpdir()) + sep + 'asset-nexus-e2e-') &&
        existsSync(marker) &&
        readFileSync(marker, 'utf8') === 'Asset Nexus disposable test'
      ) {
        rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      }
    } catch {
      /* Cleanup is best-effort on abrupt process exit; only the owned fixture is ever removed. */
    }
  };
  const killChildrenOnExit = () => {
    if (worker && worker.exitCode === null && worker.signalCode === null) worker.kill();
    if (service && service.process.exitCode === null && service.process.signalCode === null) service.process.kill();
  };
  process.on('exit', () => {
    killChildrenOnExit();
    removeOwnedDirectory();
  });
  try {
    service = await startService();
    const current = service;
    const duplicateBytes = await readFile(join(current.root, 'picture.png'));
    const fixture: JourneyFolderFiles = await journeyFolderFiles(duplicateBytes);
    const filler = await writeFillerFiles(current.root);
    await rescanAndWait(current);
    await annotateFillerAssets(current.origin, current.tokens.admin, filler.names);

    const assets: Record<string, AssetRecord> = {};
    const primaryDefinitions: Array<{ name: string; path: string }> = [
      { name: 'supply_crate.obj', path: 'models/crate/supply_crate.obj' },
      { name: 'rail_crate.fbx', path: 'models/rail/rail_crate.fbx' },
      { name: 'swatch.png', path: 'images/swatch.png' },
      { name: 'icon.png', path: 'images/icon.png' },
    ];
    for (const primary of primaryDefinitions) {
      const companions = Object.entries(fixture.companions[primary.name] ?? {}).map(([path, bytes]) => ({ path, bytes }));
      const asset = await uploadAsset(current, primary.name, fixture.files[primary.path], companions);
      assets[primary.name] = asset;
    }
    for (const name of TAGGED_JOURNEY_NAMES) await annotateAsset(current, assets[name]);

    worker = await startWorker(current);
    await captureAssets(current, CAPTURED_JOURNEY_NAMES.map(name => assets[name]));
    await stopWorker();
    await archiveAsset(current, assets[ARCHIVED_ASSET_NAME]);

    const expectedActiveCount = 3 + primaryDefinitions.length + FILLER_COUNT - 1;
    console.log('Catalog URL: ' + current.origin + '/catalog.json');
    console.log('State folder: ' + current.state);
    console.log('Expected active asset count: ' + expectedActiveCount);
    console.log('Archived asset: ' + ARCHIVED_ASSET_NAME);
    console.log('Admin token file: ' + join(current.directory, 'admin.txt'));
    console.log('Library root: ' + current.root);
    console.log('Journey assets: supply_crate.obj, rail_crate.fbx, icon.png (active); ' + ARCHIVED_ASSET_NAME + ' (archived)');
    console.log('Disposable library ready. Press Ctrl+C to stop the server and remove it.');

    await new Promise<void>(() => {
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        console.log('Stopping the disposable library server.');
        // Clean up synchronously so Ctrl+C through npm.cmd's batch wrapper cannot kill this
        // process before its server/worker children and owned temp directory are gone.
        killChildrenOnExit();
        try {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
        } catch {
          /* Atomics.wait is available in Node; keep cleanup best-effort if unavailable. */
        }
        removeOwnedDirectory();
        process.exit(0);
      };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      process.once('SIGBREAK', stop);
    });
  } finally {
    await cleanup();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'Unity handover failed.');
  process.exitCode = 1;
});
