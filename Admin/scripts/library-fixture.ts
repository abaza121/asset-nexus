import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { PNG } from 'pngjs';

/** Mirrors Server/src/provider.rs CATALOG_PAGE_TARGET; tests use the real server value, never lowering it. */
export const CATALOG_PAGE_TARGET = 4 * 1024 * 1024;
export const CATALOG_PAGE_CAP = 5 * 1024 * 1024;
export const FILLER_COUNT = 9000;
export const FILLER_BYTES = Buffer.from('1');
export const ARCHIVED_ASSET_NAME = 'swatch.png';
export const JOURNEY_ASSET_NAMES = ['supply_crate.obj', 'rail_crate.fbx', 'swatch.png', 'icon.png'] as const;
export const TAGGED_JOURNEY_NAMES = ['supply_crate.obj', 'rail_crate.fbx', 'swatch.png', 'icon.png'] as const;
export const JOURNEY_TAGS = ['journey', 'handover'] as const;
export const JOURNEY_DESCRIPTION = 'F1 disposable journey asset.';
export const CAPTURED_JOURNEY_NAMES = ['supply_crate.obj', 'swatch.png', 'icon.png'] as const;

export function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export function fillerName(index: number): string {
  if (!Number.isInteger(index) || index < 0 || index > 99999) throw new Error('Filler index must be 0..99999.');
  const name = 'filler-' + 'x'.repeat(224) + String(index).padStart(5, '0') + '.wav';
  if (name.length !== 240) throw new Error('Filler name length changed.');
  return name;
}

function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgb[0];
    png.data[i + 1] = rgb[1];
    png.data[i + 2] = rgb[2];
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

export interface JourneyFolderFiles {
  files: Record<string, Buffer>;
  /** Companion relative paths (relative to the uploaded model file) and their exact bytes. */
  companions: Record<string, Record<string, Buffer>>;
}

export async function journeyFolderFiles(duplicateBytes: Buffer): Promise<JourneyFolderFiles> {
  const dependencyRoot = resolve(WORKSPACE_ROOT, 'Package/Samples~/HostedCatalog/Dependencies');
  const obj = await readFile(join(dependencyRoot, 'crate.obj'));
  const mtl = await readFile(join(dependencyRoot, 'materials/crate.mtl'));
  const objTexture = await readFile(join(dependencyRoot, 'textures/base_color.png'));
  const fbxSource = await readFile(resolve(WORKSPACE_ROOT, 'Package/Tests/Editor/Fixtures/basic-textured.fbx'));
  // Keep the committed binary FBX structure intact but vary one same-length material name so the
  // nested journey bundle is not a duplicate of the default scanned triangle.fbx fixture.
  const fbx = Buffer.from(fbxSource.toString('latin1').replaceAll('ProbeMaterial', 'JourneyCrateX'), 'latin1');
  if (fbx.equals(fbxSource) || fbx.length !== fbxSource.length) throw new Error('FBX journey variant was not created.');
  const fbxBase = solidPng(64, 64, [154, 106, 58]);
  const fbxNormal = solidPng(64, 64, [128, 128, 255]);
  const swatch = solidPng(64, 64, [200, 165, 106]);
  const icon = solidPng(32, 32, [59, 130, 246]);
  const files: Record<string, Buffer> = {
    'models/crate/supply_crate.obj': obj,
    'models/crate/materials/crate.mtl': mtl,
    'models/crate/textures/base_color.png': objTexture,
    'models/rail/rail_crate.fbx': fbx,
    'models/rail/rail_crate_base_color.png': fbxBase,
    'models/rail/rail_crate_normal.png': fbxNormal,
    'images/swatch.png': swatch,
    'images/icon.png': icon,
    'images/picture-copy.png': duplicateBytes,
    'notes/readme.txt': Buffer.from('Unsupported F1 journey fixture file.\n'),
  };
  const companions: Record<string, Record<string, Buffer>> = {
    'supply_crate.obj': {
      'materials/crate.mtl': mtl,
      'textures/base_color.png': objTexture,
    },
    'rail_crate.fbx': {
      'rail_crate_base_color.png': fbxBase,
      'rail_crate_normal.png': fbxNormal,
    },
  };
  return { files, companions };
}

export async function writeJourneyFolder(parentDirectory: string, fixture: JourneyFolderFiles): Promise<string> {
  const directory = join(parentDirectory, 'journey');
  for (const [relative, bytes] of Object.entries(fixture.files)) {
    const target = join(directory, relative);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  return directory;
}

export async function writeFillerFiles(root: string): Promise<{ names: string[]; hash: string }> {
  const names: string[] = [];
  const batch = 128;
  for (let start = 0; start < FILLER_COUNT; start += batch) {
    const pending: Promise<void>[] = [];
    for (let index = start; index < Math.min(FILLER_COUNT, start + batch); index++) {
      const name = fillerName(index);
      names.push(name);
      pending.push(writeFile(join(root, name), FILLER_BYTES));
    }
    await Promise.all(pending);
  }
  return { names, hash: sha256(FILLER_BYTES) };
}

export async function expectedCatalogDigests(
  sourceRoot: string,
  fixture: JourneyFolderFiles,
  filler: { names: string[]; hash: string },
): Promise<{ originals: Map<string, string>; companions: Map<string, Map<string, string>> }> {
  const originals = new Map<string, string>();
  for (const name of ['crate.obj', 'triangle.fbx', 'picture.png']) {
    originals.set(name, sha256(await readFile(join(sourceRoot, name))));
  }
  const primaryPaths: Record<string, string> = {
    'supply_crate.obj': 'models/crate/supply_crate.obj',
    'rail_crate.fbx': 'models/rail/rail_crate.fbx',
    'swatch.png': 'images/swatch.png',
    'icon.png': 'images/icon.png',
  };
  for (const [name, relative] of Object.entries(primaryPaths)) originals.set(name, sha256(fixture.files[relative]));
  for (const name of filler.names) originals.set(name, filler.hash);
  const companions = new Map<string, Map<string, string>>();
  for (const [model, entries] of Object.entries(fixture.companions)) {
    companions.set(model, new Map(Object.entries(entries).map(([path, bytes]) => [path, sha256(bytes)])));
  }
  return { originals, companions };
}

export interface CatalogCompanion {
  path: string;
  url: string;
  sizeBytes: number;
}

export interface CatalogAsset {
  id: string;
  name: string;
  type: string;
  license: string;
  tags: string[];
  description: string;
  thumbnail?: string;
  downloads: Array<{
    id: string;
    format: string;
    url: string;
    sizeBytes: number;
    dependencies?: CatalogCompanion[] | string[];
  }>;
}

export interface CatalogPage {
  url: string;
  bytes: number;
  assetCount: number;
}

export interface WalkedCatalog {
  pages: CatalogPage[];
  assets: CatalogAsset[];
}

export async function walkCatalog(origin: string): Promise<WalkedCatalog> {
  const pages: CatalogPage[] = [];
  const assets: CatalogAsset[] = [];
  const seenUrls = new Set<string>();
  let url = new URL('catalog.json', origin + '/').toString();
  for (;;) {
    if (seenUrls.has(url)) throw new Error('Catalog next link loops: ' + url);
    seenUrls.add(url);
    if (seenUrls.size > 16) throw new Error('Catalog exceeded 16 pages.');
    const response = await fetch(url);
    if (!response.ok) throw new Error('Catalog page failed with ' + response.status + ': ' + url);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > CATALOG_PAGE_CAP) throw new Error('Catalog page exceeds 5 MiB: ' + buffer.byteLength);
    const page = JSON.parse(buffer.toString('utf8')) as { assets?: CatalogAsset[]; next?: string };
    if (!Array.isArray(page.assets)) throw new Error('Catalog page has no assets array.');
    pages.push({ url, bytes: buffer.byteLength, assetCount: page.assets.length });
    assets.push(...page.assets);
    if (!page.next) break;
    url = new URL(page.next, url).toString();
  }
  return { pages, assets };
}

async function mapPool<T>(items: T[], concurrency: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const run = async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
}

export async function downloadAndCheck(
  origin: string,
  path: string,
  expectedSha256: string,
  expectedSize?: number,
): Promise<void> {
  const url = new URL(path, origin + '/').toString();
  const response = await fetch(url);
  if (!response.ok) throw new Error('File URL failed (' + response.status + '): ' + path);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (expectedSize !== undefined && bytes.byteLength !== expectedSize) {
    throw new Error('File size mismatch for ' + path + ': expected ' + expectedSize + ', got ' + bytes.byteLength);
  }
  const digest = sha256(bytes);
  if (digest !== expectedSha256) throw new Error('File hash mismatch for ' + path + ': expected ' + expectedSha256 + ', got ' + digest);
}

export interface DownloadCheckSummary {
  assetCount: number;
  originalCount: number;
  companionCount: number;
}

export async function verifyCatalogDownloads(
  origin: string,
  assets: CatalogAsset[],
  expected: { originals: Map<string, string>; companions: Map<string, Map<string, string>> },
): Promise<DownloadCheckSummary> {
  const originalChecks: Array<{ name: string; url: string; hash: string; size?: number }> = [];
  const companionChecks: Array<{ name: string; path: string; url: string; hash: string; size?: number }> = [];
  for (const asset of assets) {
    const expectedOriginal = expected.originals.get(asset.name);
    if (!expectedOriginal) throw new Error('Unexpected catalog asset: ' + asset.name);
    const download = asset.downloads?.[0];
    if (!download) throw new Error('Catalog asset has no download: ' + asset.name);
    originalChecks.push({ name: asset.name, url: download.url, hash: expectedOriginal, size: download.sizeBytes });
    const dependencies = download.dependencies;
    if (Array.isArray(dependencies) && dependencies.some(item => typeof item === 'object')) {
      const expectedCompanions = expected.companions.get(asset.name);
      if (!expectedCompanions) throw new Error('Unexpected companion dependency on ' + asset.name);
      const companions = dependencies as CatalogCompanion[];
      if (companions.length !== expectedCompanions.size) throw new Error('Companion count mismatch for ' + asset.name);
      for (const companion of companions) {
        const hash = expectedCompanions.get(companion.path);
        if (!hash) throw new Error('Unexpected companion path ' + companion.path + ' on ' + asset.name);
        companionChecks.push({ name: asset.name, path: companion.path, url: companion.url, hash, size: companion.sizeBytes });
      }
      for (const [path] of expectedCompanions) {
        if (!companions.some(companion => companion.path === path)) throw new Error('Missing companion ' + path + ' on ' + asset.name);
      }
    } else if (expected.companions.has(asset.name)) {
      throw new Error('Missing companion dependencies on ' + asset.name);
    }
  }
  await mapPool(originalChecks, 8, check => downloadAndCheck(origin, check.url, check.hash, check.size));
  await mapPool(companionChecks, 4, check => downloadAndCheck(origin, check.url, check.hash, check.size));
  return { assetCount: assets.length, originalCount: originalChecks.length, companionCount: companionChecks.length };
}
