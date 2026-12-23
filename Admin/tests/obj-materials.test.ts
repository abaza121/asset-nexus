import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mesh, MeshStandardMaterial, SRGBColorSpace, NoColorSpace, ClampToEdgeWrapping } from 'three';
import { parseTextureReference, resolveReference, textureReference, tokenize } from '../src/lib/objReferences';
import {
  buildCompanionPathMap,
  decodeMaterialLibrary,
  decodeObjForViewer,
  parseMtl,
  resolveExactCompanion,
  resolveObjMaterialLibraries,
  scanObjMaterialLibraries,
} from '../src/viewer/objMaterials';
import { dispose, loadAsset } from '../src/viewer/loaders';

const assetId = '00000000-0000-4000-8000-000000000000';
const signal = () => new AbortController().signal;
const COMPANION_PREFIX = '/files/' + assetId + '/companions/';
const text = (value: string) => new TextEncoder().encode(value);

function fakePng(width = 8, height = 8) {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

class FakeBitmap {
  closed = 0;
  width: number;
  height: number;
  constructor(width = 8, height = 8) {
    this.width = width;
    this.height = height;
  }
  close() {
    this.closed++;
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const baseCompanion = (path: string) => ({
  path,
  url: COMPANION_PREFIX + path.split('/').map(encodeURIComponent).join('/'),
  sizeBytes: 12,
});

function resolverFor(items: { path: string }[], boundaryParts: string[] = []) {
  const map = buildCompanionPathMap(items.map(item => baseCompanion(item.path)));
  return (reference: string, baseParts: string[]) => {
    const resolved = resolveExactCompanion(reference, baseParts, map, boundaryParts);
    return resolved.item ? { path: resolved.item.path } : { error: resolved.error };
  };
}

describe('shared OBJ/MTL token and reference rules', () => {
  it('parses quoted names, comments, backslashes and UV options exactly', () => {
    const tokens = tokenize('map_Kd -s 2 3 1 -o .5 .25 -clamp on "../textures/my map.png" # trailing comment');
    expect(tokens).toEqual(['map_Kd', '-s', '2', '3', '1', '-o', '.5', '.25', '-clamp', 'on', '../textures/my map.png']);
    const parsed = parseTextureReference(tokens, true);
    expect(parsed.reference).toBe('../textures/my map.png');
    expect(parsed.scale).toEqual([2, 3]);
    expect(parsed.offset).toEqual([0.5, 0.25]);
    expect(parsed.clamp).toBe(true);
    expect(parsed.warnings).toEqual([]);
  });

  it('keeps strict planner rejection but ignores unsupported options with warnings in the viewer', () => {
    const line = tokenize('map_Bump -bm 2.5 -blendu on -unknown arg normal.png');
    expect(() => textureReference(tokenize('map_Kd -unknown value.png'))).toThrow(/Unsupported or incomplete texture option: -unknown/);
    const parsed = parseTextureReference(line, true);
    expect(parsed.reference).toBe('normal.png');
    expect(parsed.warnings.join(' ')).toMatch(/Unsupported texture option "-bm"/);
    expect(parsed.warnings.join(' ')).toMatch(/Unsupported texture option "-blendu"/);
    expect(parsed.warnings.join(' ')).toMatch(/Unsupported texture option "-unknown"/);
  });

  it('resolves references relative to their base and matches only exact normalised paths', () => {
    const items = [baseCompanion('models/crate/materials/crate.mtl'), baseCompanion('models/crate/textures/Wood.png')];
    const map = buildCompanionPathMap(items);
    expect(resolveExactCompanion('../textures/Wood.png', ['models', 'crate', 'materials'], map).item?.path).toBe('models/crate/textures/Wood.png');
    expect(resolveExactCompanion('..\\textures\\Wood.png', ['models', 'crate', 'materials'], map).item?.path).toBe('models/crate/textures/Wood.png');
    expect(resolveExactCompanion('./../textures/Wood.png', ['models', 'crate', 'materials'], map).item?.path).toBe('models/crate/textures/Wood.png');
    // No basename or case-insensitive guessing for OBJ.
    expect(resolveExactCompanion('Wood.png', ['models', 'crate', 'materials'], map).error).toBeTruthy();
    expect(resolveExactCompanion('../textures/wood.png', ['models', 'crate', 'materials'], map).error).toBeTruthy();
    expect(resolveExactCompanion('crate.mtl', [], map).error).toBeTruthy();
  });

  it('rejects escaping, absolute, URL, NUL, reserved and overly long references', () => {
    const map = buildCompanionPathMap([baseCompanion('wood.png')]);
    for (const reference of [
      '../outside.png',
      'textures/../../outside.png',
      '/absolute.png',
      'C:\\absolute.png',
      'C:/absolute.png',
      'https://evil.example/wood.png',
      'http://evil.example/wood.png',
      '\\\\server\\share\\wood.png',
      'wood\0.png',
      'CON.png',
      'aux',
      'bad:name.png',
      'bad<name>.png',
      'a'.repeat(513) + '.png',
    ]) {
      expect(resolveExactCompanion(reference, [], map).item, reference).toBeUndefined();
      expect(resolveExactCompanion(reference, [], map).error, reference).toBeTruthy();
    }
    const empty = resolveReference('', []);
    expect('error' in empty).toBe(true);
  });

  it('finds OBJ mtllib references with quotes, spaces, backslashes and scanned model bases', () => {
    const obj = 'mtllib "materials/Wood Mat.mtl"\nmtllib materials\\Other.mtl assets/notmtl.png\n';
    const scan = scanObjMaterialLibraries(obj);
    expect(scan.references).toEqual(['materials/Wood Mat.mtl', 'materials\\Other.mtl', 'assets/notmtl.png']);
    const resolved = resolveObjMaterialLibraries(
      scan,
      ['models', 'char'],
      [baseCompanion('models/char/materials/Wood Mat.mtl'), baseCompanion('models/char/materials/Other.mtl'), baseCompanion('models/char/assets/notmtl.png')],
    );
    expect(resolved.paths).toEqual(['models/char/materials/Wood Mat.mtl', 'models/char/materials/Other.mtl']);
    expect(resolved.incomplete).toBe(true);
    expect(resolved.warnings.join(' ')).toMatch(/Unsupported material library.*assets\/notmtl\.png/i);
  });
});

describe('bounded MTL parser', () => {
  it('supports Kd, map_Kd, map_d, norm/bump, Ke/map_Ke, Ns, d/Tr and UV options', () => {
    const mtl = [
      'newmtl Painted',
      'Kd 0.5 0.25 0.125',
      'map_Kd -s 2 3 -o .1 .2 -clamp on textures/color.png',
      'map_d alpha.png',
      'norm normal.png',
      'map_Bump bump.png',
      'Ke 0.1 0.2 0.3',
      'map_Ke glow.png',
      'Ns 98',
      'd 0.4',
      'newmtl Transparent',
      'Tr 0.25',
      'bump bump2.png',
      '',
    ].join('\n');
    const baseParts = ['models', 'crate', 'materials'];
    const seenBase: string[][] = [];
    const resolver = resolverFor([
      'models/crate/materials/textures/color.png',
      'models/crate/materials/alpha.png',
      'models/crate/materials/normal.png',
      'models/crate/materials/bump.png',
      'models/crate/materials/glow.png',
      'models/crate/materials/bump2.png',
    ].map(path => ({ path })), baseParts);
    const result = parseMtl(mtl, baseParts, (reference, parts) => {
      seenBase.push(parts);
      return resolver(reference, parts);
    });
    expect(result.incomplete).toBe(false);
    expect(result.warnings).toEqual([]);
    expect(seenBase.every(parts => parts.join('/') === baseParts.join('/'))).toBe(true);
    const painted = result.materials.get('Painted')!;
    expect(painted.kd).toEqual([0.5, 0.25, 0.125]);
    expect(painted.mapKd).toMatchObject({ path: 'models/crate/materials/textures/color.png', scale: [2, 3], offset: [0.1, 0.2], clamp: true });
    expect(painted.alphaMap?.path).toContain('alpha.png');
    expect(painted.normalMap?.path).toContain('normal.png');
    expect(painted.bumpMap?.path).toContain('bump.png');
    expect(painted.ke).toEqual([0.1, 0.2, 0.3]);
    expect(painted.mapKe?.path).toContain('glow.png');
    expect(painted.roughness).toBeCloseTo(Math.sqrt(2 / 100), 5);
    expect(painted.opacity).toBe(0.4);
    const transparent = result.materials.get('Transparent')!;
    expect(transparent.opacity).toBe(0.75);
    expect(transparent.bumpMap?.path).toContain('bump2.png');
    expect(transparent.normalMap).toBeUndefined();
  });

  it('treats norm as the only normal map and map_Bump/bump as bump maps', () => {
    const result = parseMtl('newmtl M\nbump b.png\nnorm n.png\n', ['mat'], resolverFor([{ path: 'mat/b.png' }, { path: 'mat/n.png' }], ['mat']));
    const material = result.materials.get('M')!;
    expect(material.bumpMap?.path).toBe('mat/b.png');
    expect(material.normalMap?.path).toBe('mat/n.png');
  });

  it('adds warnings for unsupported options/directives but only marks really missing material incomplete', () => {
    const optionsOnly = parseMtl(
      'newmtl M\nKd 1 0 0\nmap_Kd -bm 2 -blendu on color.png\nmap_Ka ambient.png\nillum 2\n',
      ['mat'],
      resolverFor([{ path: 'mat/color.png' }, { path: 'mat/ambient.png' }], ['mat']),
    );
    expect(optionsOnly.incomplete).toBe(false);
    expect(optionsOnly.warnings.join(' ')).toMatch(/Unsupported texture option "-bm"/);
    expect(optionsOnly.warnings.join(' ')).toMatch(/Unsupported MTL texture directive "map_Ka"/);

    const missing = parseMtl('newmtl M\nmap_Kd ../../outside.png\nmap_Ke missing.png\nnorm norm.tga\n', ['mat'], resolverFor([{ path: 'mat/norm.tga' }, { path: 'outside.png' }], ['mat']));
    expect(missing.incomplete).toBe(true);
    expect(missing.warnings.join(' ')).toMatch(/escapes/i);
    expect(missing.warnings.join(' ')).toMatch(/not a declared companion/i);
    expect(missing.materials.get('M')?.normalMap?.path).toBe('mat/norm.tga');
  });

  it('handles hostile numbers, NaN, invalid lines and BOM without throwing', () => {
    const mtl = '\uFEFFnewmtl M\nKd 1e999 NaN 0\nKe 1e308 -1 Infinity\nNs -5\nd NaN\nTr nope\nmap_Kd -s NaN .5 "../x.png"\n"unterminated\n';
    const result = parseMtl(mtl, ['mat'], resolverFor([{ path: 'mat/x.png' }], ['mat']));
    expect(result.materials.has('M')).toBe(true);
    expect(result.warnings.length).toBeGreaterThan(3);
    expect(result.warnings.join(' ')).toMatch(/Invalid Kd/);
    expect(result.warnings.join(' ')).toMatch(/Invalid Ns/);
    expect(result.warnings.join(' ')).toMatch(/Unterminated quoted reference/);
    expect(result.incomplete).toBe(true);
  });

  it('decodes OBJ bytes for display without splitting lines and reports strict reference problems', () => {
    const valid = 'newmtl M\r\nKd 1 0 0\n';
    expect(decodeObjForViewer(text(valid))).toEqual({ text: 'newmtl M\r\nKd 1 0 0\n' });
    const invalid = decodeObjForViewer(new Uint8Array([0xff, 0xfe]));
    expect(invalid.problem).toMatch(/not valid UTF-8/i);
    expect(invalid.text).toContain('\uFFFD');
    const exactly = decodeObjForViewer(text('a'.repeat(64 * 1024)));
    expect(exactly.problem).toBeUndefined();
    const overlong = decodeObjForViewer(text('a'.repeat(64 * 1024 + 1)));
    expect(overlong.problem).toMatch(/exceeds 64 KiB/i);
    expect(overlong.text).toHaveLength(64 * 1024 + 1);
    const crlfExact = decodeObjForViewer(text('a'.repeat(64 * 1024) + '\r\n'));
    expect(crlfExact.problem).toBeUndefined();
  });

  it('enforces the 2 MiB material cap, 64 KiB line cap and UTF-8', () => {
    expect(decodeMaterialLibrary(new Uint8Array(2 * 1024 * 1024 + 1)).problem).toMatch(/2 MiB/);
    const longLine = text('newmtl M\n' + 'a'.repeat(64 * 1024 + 1));
    expect(decodeMaterialLibrary(longLine).problem).toMatch(/64 KiB/);
    const exactly = text('a'.repeat(64 * 1024));
    expect(decodeMaterialLibrary(exactly).problem).toBeUndefined();
    expect(decodeMaterialLibrary(new Uint8Array([0xff, 0xfe, 0x80])).problem).toMatch(/UTF-8/);
    const bom = decodeMaterialLibrary(text('\uFEFFnewmtl M\r\nKd 1 0 0\r\n'));
    expect(bom.problem).toBeUndefined();
    expect(bom.text).toBe('newmtl M\nKd 1 0 0\n');
  });
});

interface MockAssetOptions {
  obj: string | Uint8Array;
  manifest?: { items: { path: string; sizeBytes: number }[] };
  files?: Record<string, Uint8Array | string | number>;
  relativePath?: string;
  origin?: 'upload' | 'scan';
}

function mockFiles(options: MockAssetOptions) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === '/files/' + assetId + '.obj') return new Response(typeof options.obj === 'string' ? text(options.obj) : options.obj.slice(), { status: 200 });
    if (url === '/files/' + assetId + '/companions') {
      return new Response(JSON.stringify({ items: (options.manifest?.items ?? []).map(item => ({ ...item, url: 'files/' + assetId + '/companions/' + item.path })) }), { status: 200 });
    }
    const relative = url.startsWith(COMPANION_PREFIX) ? decodeURIComponent(url.slice(COMPANION_PREFIX.length)) : undefined;
    const value = relative === undefined ? undefined : options.files?.[relative];
    if (typeof value === 'number') return new Response('refused', { status: value });
    if (value === undefined) return new Response('missing', { status: 404 });
    return new Response(typeof value === 'string' ? text(value) : value.slice(), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('ImageBitmap', FakeBitmap);
  vi.stubGlobal('createImageBitmap', vi.fn(async () => new FakeBitmap()));
  return { calls, fetchMock };
}

function oneMaterial(model: Awaited<ReturnType<typeof loadAsset>>): MeshStandardMaterial {
  let found: MeshStandardMaterial | undefined;
  model.traverse(child => {
    if (child instanceof Mesh) {
      const material = Array.isArray(child.material) ? child.material[0] : child.material;
      if (material instanceof MeshStandardMaterial) found = material;
    }
  });
  if (!found) throw new Error('No material found.');
  return found;
}

function materialsOf(model: Awaited<ReturnType<typeof loadAsset>>): MeshStandardMaterial[] {
  if (model instanceof Mesh) return (Array.isArray(model.material) ? model.material : [model.material]) as MeshStandardMaterial[];
  let found: MeshStandardMaterial[] = [];
  model.traverse(child => {
    if (child instanceof Mesh) found = (Array.isArray(child.material) ? child.material : [child.material]) as MeshStandardMaterial[];
  });
  return found;
}

const triangle = (usemtl = 'M') => `mtllib mat.mtl\no Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl ${usemtl}\nf 1/1 2/2 3/3\n`;

describe('OBJ material loading', () => {
  it('loads Kd and map_Kd with sRGB colour, linear normal/bump data, UV options and no warnings when complete', async () => {
    const mtl = [
      'newmtl M',
      'Kd 0.5 0.25 0.125',
      'map_Kd -s 2 3 -o .1 .2 -clamp on textures/color.png',
      'map_d alpha.png',
      'norm normal.png',
      'map_Bump bump.png',
      'Ke 0.1 1 0.2',
      'map_Ke glow.png',
      'Ns 98',
      'd 0.4',
    ].join('\n');
    const files: Record<string, Uint8Array | string> = {
      'materials/mat.mtl': mtl,
      'materials/textures/color.png': fakePng(),
      'materials/alpha.png': fakePng(),
      'materials/normal.png': fakePng(),
      'materials/bump.png': fakePng(),
      'materials/glow.png': fakePng(),
    };
    const { calls } = mockFiles({
      obj: 'mtllib materials/mat.mtl\n' + triangle('M').split('\n').slice(1).join('\n'),
      manifest: { items: Object.keys(files).map(path => ({ path, sizeBytes: 100 })) },
      files,
    });
    const model = await loadAsset(assetId, 'obj', signal(), { relativePath: 'uploads/id.obj', origin: 'upload' });
    expect(model.userData.warnings).toEqual([]);
    expect(model.userData.materialWarnings).toEqual([]);
    const material = oneMaterial(model);
    const color = material.color.clone();
    expect(color.r).toBeCloseTo(0.214, 2);
    expect(color.g).toBeCloseTo(0.0509, 2);
    expect(color.b).toBeCloseTo(0.0144, 2);
    expect(material.map?.colorSpace).toBe(SRGBColorSpace);
    expect(material.map?.repeat.x).toBe(2);
    expect(material.map?.repeat.y).toBe(3);
    expect(material.map?.offset.x).toBe(0.1);
    expect(material.map?.offset.y).toBe(0.2);
    expect(material.map?.wrapS).toBe(ClampToEdgeWrapping);
    expect(material.map?.wrapT).toBe(ClampToEdgeWrapping);
    expect(material.alphaMap?.colorSpace).toBe(NoColorSpace);
    expect(material.normalMap?.colorSpace).toBe(NoColorSpace);
    expect(material.bumpMap?.colorSpace).toBe(NoColorSpace);
    expect(material.emissiveMap?.colorSpace).toBe(SRGBColorSpace);
    expect(material.transparent).toBe(true);
    expect(material.opacity).toBe(0.4);
    expect(material.roughness).toBeCloseTo(Math.sqrt(2 / 100), 5);
    // Companion fetches are same-origin manifest paths and reject redirects.
    const companionCalls = calls.filter(call => call.url.startsWith('/files/'));
    expect(companionCalls[0].url).toBe('/files/' + assetId + '.obj');
    expect(companionCalls.map(call => call.url)).toContain('/files/' + assetId + '/companions/materials/textures/color.png');
    for (const call of companionCalls.slice(1)) expect(call.init?.redirect).toBe('error');
    dispose(model);
    expect(model.userData.warnings).toEqual([]);
  });

  it('treats Kd 0 0 0 beside map_Kd as white and multiplies nonzero Kd with the map', async () => {
    const files = (kd: string) => ({
      'mat.mtl': `newmtl M\nKd ${kd}\nmap_Kd color.png\n`,
      'color.png': fakePng(),
    });
    const zero = files('0 0 0');
    mockFiles({
      obj: triangle('M'),
      manifest: { items: Object.keys(zero).map(path => ({ path, sizeBytes: 100 })) },
      files: zero,
    });
    const modelZero = await loadAsset(assetId, 'obj', signal());
    expect(modelZero.userData.warnings).toEqual([]);
    const zeroMaterial = oneMaterial(modelZero);
    expect(zeroMaterial.color.getHexString()).toBe('ffffff');
    expect(zeroMaterial.map).not.toBeNull();
    dispose(modelZero);
    vi.unstubAllGlobals();

    const nonzero = files('0.5 0.5 0.5');
    mockFiles({
      obj: triangle('M'),
      manifest: { items: Object.keys(nonzero).map(path => ({ path, sizeBytes: 100 })) },
      files: nonzero,
    });
    const modelNonzero = await loadAsset(assetId, 'obj', signal());
    const material = oneMaterial(modelNonzero);
    expect(material.color.r).toBeCloseTo(0.214, 2);
    expect(material.map).not.toBeNull();
    dispose(modelNonzero);
  });

  it('renders Kd-only OBJ without warnings and keeps multiple materials on one mesh', async () => {
    const obj = `mtllib mat.mtl\no Two\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nusemtl Red\nf 1 2 3\nusemtl Blue\nf 2 4 3\n`;
    const mtl = 'newmtl Red\nKd 1 0 0\nnewmtl Blue\nKd 0 0 1\n';
    mockFiles({
      obj,
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }] },
      files: { 'mat.mtl': mtl },
    });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual([]);
    const materials = materialsOf(model);
    expect(materials).toHaveLength(2);
    expect(materials[0].name).toBe('Red');
    expect(materials[0].color.getHexString()).toBe('ff0000');
    expect(materials[1].name).toBe('Blue');
    expect(materials[1].color.getHexString()).toBe('0000ff');
    expect(materials.every(material => material.map === null && !material.vertexColors)).toBe(true);
    dispose(model);
  });

  it('shows vertex colours when present and neutral only for faces without a material', async () => {
    const vertexObj = 'o V\nv 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 0 0 1\nf 1 2 3\n';
    mockFiles({ obj: vertexObj });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual([]);
    expect(model.userData.materialWarnings).toEqual([]);
    const material = oneMaterial(model);
    expect(material.vertexColors).toBe(true);
    expect(material.color.getHexString()).toBe('ffffff');
    dispose(model);
    vi.unstubAllGlobals();

    const mixedObj = `mtllib mat.mtl\no Mixed\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 1 1 0\nusemtl Red\nf 1 2 3\nusemtl Undefined\nf 2 4 3\n`;
    mockFiles({
      obj: mixedObj,
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }] },
      files: { 'mat.mtl': 'newmtl Red\nKd 1 0 0\n' },
    });
    const modelMixed = await loadAsset(assetId, 'obj', signal());
    expect(modelMixed.userData.warnings).toEqual(['materialsIncomplete']);
    expect(modelMixed.userData.materialWarnings.join(' ')).toMatch(/Material "Undefined" is not defined/);
    const materials = materialsOf(modelMixed);
    expect(materials[0].color.getHexString()).toBe('ff0000');
    expect(materials[1].color.getHexString()).toBe('999080');
    dispose(modelMixed);
  });

  it('keeps neutral fallback with a warning for an OBJ without MTL and names missing/refused/TGA textures', async () => {
    mockFiles({ obj: triangle('M').split('\n').slice(1).join('\n') });
    const noMtl = await loadAsset(assetId, 'obj', signal());
    expect(noMtl.userData.warnings).toEqual(['materialsIncomplete']);
    const material = oneMaterial(noMtl);
    expect(material.color.getHexString()).toBe('999080');
    expect(material.map).toBeNull();
    dispose(noMtl);
    vi.unstubAllGlobals();

    const mtl = 'newmtl M\nKd 0.2 0.4 0.6\nmap_Kd textures/missing.png\nnorm textures/refused.png\nmap_Ke textures/tga.tga\n';
    const files: Record<string, Uint8Array | number> = {
      'mat.mtl': text(mtl),
      'textures/refused.png': 403,
      'textures/tga.tga': fakePng(),
    };
    const { calls } = mockFiles({
      obj: triangle('M'),
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }, { path: 'textures/refused.png', sizeBytes: 100 }, { path: 'textures/tga.tga', sizeBytes: 100 }] },
      files,
    });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    const warnings = model.userData.materialWarnings.join(' ');
    expect(warnings).toMatch(/missing\.png/);
    expect(warnings).toMatch(/refused\.png.*HTTP 403/);
    expect(warnings).toMatch(/tga\.tga.*TGA/i);
    const material2 = oneMaterial(model);
    expect(material2.color.getHexString()).toBe('336699');
    expect(material2.map).toBeNull();
    expect(material2.normalMap).toBeNull();
    expect(material2.emissiveMap).toBeNull();
    expect(calls.some(call => call.url.endsWith('tga.tga'))).toBe(false);
    expect(calls.every(call => call.url.startsWith('/files/' + assetId) || call.url === '/files/' + assetId)).toBe(true);
    dispose(model);
  });

  it('never fetches hostile references or paths outside declared companions', async () => {
    const obj = 'mtllib ../evil.mtl\n' + triangle('M').split('\n').slice(1).join('\n');
    const { calls } = mockFiles({ obj });
    const model = await loadAsset(assetId, 'obj', signal(), { relativePath: 'models/id.obj', origin: 'scan' });
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    expect(model.userData.materialWarnings.join(' ')).toMatch(/escapes/i);
    expect(calls.map(call => call.url)).toEqual(['/files/' + assetId + '.obj']);
    dispose(model);
    vi.unstubAllGlobals();

    const mtlFiles = {
      'mat.mtl': `newmtl M\nmap_Kd ../outside.png\nmap_Kd /absolute.png\nmap_Kd https://evil.example/x.png\nmap_Kd bad\0.png\nmap_Kd good.png\n`,
      'good.png': fakePng(),
    };
    const second = mockFiles({
      obj: triangle('M'),
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }, { path: 'good.png', sizeBytes: 100 }] },
      files: mtlFiles,
    });
    const model2 = await loadAsset(assetId, 'obj', signal());
    expect(model2.userData.warnings).toEqual(['materialsIncomplete']);
    expect(second.calls.every(call => call.url.startsWith('/files/' + assetId))).toBe(true);
    expect(second.calls.some(call => /evil|outside|absolute|bad/i.test(call.url))).toBe(false);
    expect(second.calls.some(call => call.url.endsWith('/companions/good.png'))).toBe(true);
    dispose(model2);
  });

  it('enforces material size, line and decoded image header limits before decoding', async () => {
    const bigMtl = text('newmtl M\n' + ' '.repeat(2 * 1024 * 1024));
    mockFiles({
      obj: triangle('M'),
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: bigMtl.length }] },
      files: { 'mat.mtl': bigMtl },
    });
    const big = await loadAsset(assetId, 'obj', signal());
    expect(big.userData.warnings).toEqual(['materialsIncomplete']);
    expect(big.userData.materialWarnings.join(' ')).toMatch(/2 MiB/);
    dispose(big);
    vi.unstubAllGlobals();

    const longMtl = 'newmtl M\n' + ' '.repeat(64 * 1024 + 1);
    mockFiles({
      obj: triangle('M'),
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }] },
      files: { 'mat.mtl': longMtl },
    });
    const long = await loadAsset(assetId, 'obj', signal());
    expect(long.userData.warnings).toEqual(['materialsIncomplete']);
    expect(long.userData.materialWarnings.join(' ')).toMatch(/64 KiB/);
    dispose(long);
    vi.unstubAllGlobals();

    const hugePng = fakePng(4097, 8);
    const { fetchMock } = mockFiles({
      obj: triangle('M'),
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }, { path: 'huge.png', sizeBytes: 100 }] },
      files: { 'mat.mtl': 'newmtl M\nmap_Kd huge.png\n', 'huge.png': hugePng },
    });
    const createBitmap = vi.fn(async () => new FakeBitmap());
    vi.stubGlobal('createImageBitmap', createBitmap);
    const huge = await loadAsset(assetId, 'obj', signal());
    expect(huge.userData.warnings).toEqual(['materialsIncomplete']);
    expect(huge.userData.materialWarnings.join(' ')).toMatch(/invalid or exceeds the decoded image limits/i);
    expect(createBitmap).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalled();
    dispose(huge);
  });

  it('caps companion files and disposes shared bitmaps and textures', async () => {
    const manifestItems = [{ path: 'm.mtl', sizeBytes: 100 }];
    const mtlLines = ['newmtl M'];
    for (let index = 0; index < 70; index++) {
      manifestItems.push({ path: `tex${index}.png`, sizeBytes: 100 });
      mtlLines.push('map_Kd tex' + index + '.png');
    }
    const files: Record<string, string | Uint8Array> = { 'm.mtl': mtlLines.join('\n') };
    for (let index = 0; index < 70; index++) files[`tex${index}.png`] = fakePng();
    const { calls } = mockFiles({
      obj: 'mtllib m.mtl\n' + triangle('M').split('\n').slice(1).join('\n'),
      manifest: { items: manifestItems },
      files,
    });
    const model = await loadAsset(assetId, 'obj', signal());
    const companionFileCalls = calls.filter(call => call.url.startsWith(COMPANION_PREFIX));
    expect(companionFileCalls.length).toBeLessThanOrEqual(63);
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    expect(model.userData.materialWarnings.join(' ')).toMatch(/tex(6[0-9])\.png/);
    let textureCount = 0;
    let materialCount = 0;
    model.traverse(child => {
      if (child instanceof Mesh) {
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        for (const material of materials) {
          materialCount++;
          if (material instanceof MeshStandardMaterial && material.map) {
            textureCount++;
            expect(material.map.image).toBeInstanceOf(FakeBitmap);
          }
        }
      }
    });
    expect(materialCount).toBeGreaterThan(0);
    dispose(model);
    expect(textureCount).toBeGreaterThan(0);
  });

  it('ignores a Kd 0 0 0 map trap with the neutral colour when named map_Kd is missing or refused', async () => {
    const mtl = 'newmtl Missing\nKd 0 0 0\nmap_Kd missing.png\nnewmtl Refused\nKd 0 0 0\nmap_Kd refused.png\n';
    const obj = 'mtllib mat.mtl\no Two\nv -1 0 0\nv 0 0 0\nv 0 1 0\nv 1 0 0\nusemtl Missing\nf 1 2 3\nusemtl Refused\nf 2 4 3\n';
    mockFiles({
      obj,
      manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }, { path: 'refused.png', sizeBytes: 100 }] },
      files: { 'mat.mtl': mtl, 'refused.png': 403 },
    });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    const warnings = model.userData.materialWarnings.join(' ');
    expect(warnings).toMatch(/missing\.png/);
    expect(warnings).toMatch(/refused\.png.*HTTP 403/);
    const materials = materialsOf(model);
    expect(materials).toHaveLength(2);
    expect(materials.every(material => material.color.getHexString() === '999080')).toBe(true);
    expect(materials.every(material => material.map === null)).toBe(true);
    dispose(model);
  });

  it('shows geometry with neutral materials for non-UTF-8 or overlong OBJ files instead of failing', async () => {
    const validObj = 'o Tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    const nonUtf8 = new Uint8Array([...text('# comment '), 0xff, 0xfe, ...text('\n' + validObj)]);
    const first = mockFiles({ obj: nonUtf8 });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    expect(model.userData.materialWarnings.join(' ')).toMatch(/not valid UTF-8/i);
    expect(oneMaterial(model).color.getHexString()).toBe('999080');
    expect(first.calls.map(call => call.url)).toEqual(['/files/' + assetId + '.obj']);
    dispose(model);
    vi.unstubAllGlobals();

    const longLine = text('# ' + 'x'.repeat(64 * 1024) + '\n' + validObj);
    const second = mockFiles({ obj: longLine });
    const overlong = await loadAsset(assetId, 'obj', signal());
    expect(overlong.userData.warnings).toEqual(['materialsIncomplete']);
    expect(overlong.userData.materialWarnings.join(' ')).toMatch(/exceeds 64 KiB/i);
    expect(oneMaterial(overlong).color.getHexString()).toBe('999080');
    expect(second.calls.map(call => call.url)).toEqual(['/files/' + assetId + '.obj']);
    dispose(overlong);
    vi.unstubAllGlobals();

    // The strict reference scan does not run after an overlong line: no manifest or companions fetch.
    const withMtl = '# ' + 'y'.repeat(64 * 1024) + '\nmtllib mat.mtl\n' + validObj.replace('o Tri\n', 'o Tri\n');
    const third = mockFiles({ obj: withMtl, manifest: { items: [{ path: 'mat.mtl', sizeBytes: 100 }] }, files: { 'mat.mtl': 'newmtl M\nKd 1 0 0\n' } });
    const neutral = await loadAsset(assetId, 'obj', signal());
    expect(neutral.userData.warnings).toEqual(['materialsIncomplete']);
    expect(oneMaterial(neutral).color.getHexString()).toBe('999080');
    expect(third.calls.map(call => call.url)).toEqual(['/files/' + assetId + '.obj']);
    dispose(neutral);
  });

  it('does not mark materials incomplete when every face has vertex colours', async () => {
    const partial = 'o MixedColors\nv 0 0 0 1 0 0\nv 1 0 0 0 1 0\nv 0 1 0 0 0 1\nv 1 1 0\nf 1 2 3\nf 2 4 3\n';
    mockFiles({ obj: partial });
    const model = await loadAsset(assetId, 'obj', signal());
    expect(model.userData.warnings).toEqual(['materialsIncomplete']);
    dispose(model);
  });

  it('loads scanned OBJ companions from root-relative manifest paths and rejects missing manifests gracefully', async () => {
    const files: Record<string, Uint8Array | string> = {
      'models/crate/materials/crate.mtl': 'newmtl M\nKd 1 0.5 0\nmap_Kd ../textures/base.png\n',
      'models/crate/textures/base.png': fakePng(),
    };
    const { calls } = mockFiles({
      obj: 'mtllib materials/crate.mtl\n' + triangle('M').split('\n').slice(1).join('\n'),
      manifest: { items: Object.keys(files).map(path => ({ path, sizeBytes: 100 })) },
      files,
    });
    const model = await loadAsset(assetId, 'obj', signal(), { relativePath: 'models/crate/crate.obj', origin: 'scan' });
    expect(model.userData.warnings).toEqual([]);
    expect(calls.some(call => call.url === COMPANION_PREFIX + 'models/crate/materials/crate.mtl')).toBe(true);
    expect(oneMaterial(model).map).not.toBeNull();
    dispose(model);
    vi.unstubAllGlobals();

    const manifestFailure = mockFiles({ obj: triangle('M') });
    manifestFailure.fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('.obj')) return new Response(text(triangle('M')), { status: 200 });
      return new Response('no', { status: 500 });
    });
    const failed = await loadAsset(assetId, 'obj', signal());
    expect(failed.userData.warnings).toEqual(['materialsIncomplete']);
    expect(failed.userData.materialWarnings.join(' ')).toMatch(/Companion manifest unavailable/i);
    expect(oneMaterial(failed).color.getHexString()).toBe('999080');
    dispose(failed);
  });
});
