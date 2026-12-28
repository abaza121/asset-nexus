import { describe, it, expect, vi } from 'vitest';
import { dimensions, dispose, loadAsset, matchCompanionPath, pickCompanionByRole, validateDimensions, validateScene, type CompanionItem } from '../src/viewer/loaders';
import { cameras, presets, viewport } from '../src/viewer/presets';
import { BoxGeometry, Group, Mesh, BufferGeometry, BufferAttribute, MeshStandardMaterial } from 'three';
const assetId = '00000000-0000-0000-0000-000000000000';
const signal = () => new AbortController().signal;
describe('preview budgets', () => {
  it('rejects excessive decoded dimensions before image decoding', () => {
    expect(() => validateDimensions(4097, 1)).toThrow();
    expect(() => validateDimensions(4096, 4096)).toThrow();
    expect(() => validateDimensions(0, 2)).toThrow();
    expect(() => validateDimensions(4000, 4000)).not.toThrow();
  });
  it('reads PNG dimensions and rejects invalid bytes', () => {
    const bytes = new Uint8Array(24);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    new DataView(bytes.buffer).setUint32(16, 4097);
    new DataView(bytes.buffer).setUint32(20, 2);
    expect(() => dimensions(bytes, 'png')).toThrow();
    expect(() => dimensions(new Uint8Array([1, 2, 3]), 'jpg')).toThrow();
  });
  it('rejects empty geometry and over one million triangles', () => {
    expect(() => validateScene(new Group())).toThrow();
    const group = new Group();
    group.add(new Mesh(new BoxGeometry()));
    expect(validateScene(group)).toBe(12);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(3_000_003 * 3), 3));
    group.add(new Mesh(geometry));
    expect(() => validateScene(group)).toThrow();
  });
});
describe('viewer presets', () => {
  it('defines fixed image-v1/model-v1 views, cameras and viewport', () => {
    expect(viewport).toEqual({ width: 1024, height: 1024, dpr: 1 });
    expect(presets['model-v1'].viewport).toEqual(viewport);
    expect(presets['image-v1'].viewport).toEqual(viewport);
    expect(presets['model-v1'].views).toEqual(['front', 'right', 'back', 'isometric']);
    expect(presets['image-v1'].views).toEqual(['image']);
    expect(cameras.front).toEqual([0, 0, 4]);
    expect(cameras.right).toEqual([4, 0, 0]);
    expect(cameras.back).toEqual([0, 0, -4]);
    expect(cameras.isometric).toEqual([3, 2, 3]);
    expect(cameras.image).toEqual([0, 0, 4]);
  });
});
const companion = (path: string): CompanionItem => ({ path, url: '/files/' + assetId + '/companions/' + path.split('/').map(encodeURIComponent).join('/'), sizeBytes: 12 });
describe('companion path matching and role fallback', () => {
  it('matches exact paths case-insensitively, then extensionless paths, then unique basenames', () => {
    const exact = companion('textures/Diffuse.PNG');
    expect(matchCompanionPath([exact], 'textures\\diffuse.png')).toBe(exact);
    const extensionless = companion('textures/diffuse.png');
    expect(matchCompanionPath([extensionless], './textures\\diffuse')).toBe(extensionless);
    expect(matchCompanionPath([companion('textures/diffuse')], 'textures/diffuse.png')?.path).toBe('textures/diffuse');
    const nested = companion('textures/packed/diffuse.png');
    expect(matchCompanionPath([nested], 'diffuse.png')).toBe(nested);
  });
  it('rejects ambiguous basenames and leaves unknown references unbound', () => {
    const items = [companion('a/diffuse.png'), companion('b/diffuse.png')];
    expect(matchCompanionPath(items, 'diffuse.png')).toBeUndefined();
    expect(matchCompanionPath([companion('diffuse.png')], 'evil.example/texture.png')).toBeUndefined();
    expect(matchCompanionPath([companion('texture_0_base_color.png')], 'textures\\packed\\Image_0')).toBeUndefined();
  });
  it('picks unique base, normal, roughness and metallic roles deterministically', () => {
    const items = [companion('texture_0_base_color.png'), companion('texture_0_normal.png'), companion('texture_0_metallic.png'), companion('texture_0_roughness.png'), companion('notes.mtl'), companion('readme.txt')];
    expect(pickCompanionByRole(items, 'base')?.path).toBe('texture_0_base_color.png');
    expect(pickCompanionByRole(items, 'normal')?.path).toBe('texture_0_normal.png');
    expect(pickCompanionByRole(items, 'roughness')?.path).toBe('texture_0_roughness.png');
    expect(pickCompanionByRole(items, 'metalness')?.path).toBe('texture_0_metallic.png');
    expect(pickCompanionByRole([companion('Albedo.JPG')], 'base')?.path).toBe('Albedo.JPG');
    expect(pickCompanionByRole([companion('x/BaseColor.jpeg')], 'base')?.path).toBe('x/BaseColor.jpeg');
    expect(pickCompanionByRole([companion('diffuse.png')], 'base')?.path).toBe('diffuse.png');
    expect(pickCompanionByRole([companion('nrm.png')], 'normal')?.path).toBe('nrm.png');
    expect(pickCompanionByRole([companion('bump.png')], 'normal')?.path).toBe('bump.png');
    expect(pickCompanionByRole([companion('rough.png')], 'roughness')?.path).toBe('rough.png');
    expect(pickCompanionByRole([companion('metalness.png')], 'metalness')?.path).toBe('metalness.png');
  });
  it('leaves ambiguous roles and cross-role names unbound', () => {
    expect(pickCompanionByRole([companion('a/diffuse.png'), companion('b/diffuse.png')], 'base')).toBeUndefined();
    const baseExclusions = ['albedo_normal.png', 'base_color_roughness.png', 'color_metal.png', 'color_ao.png', 'diffuse_emissive.png', 'albedo_opacity.png', 'basecolor_height.png'];
    for (const name of baseExclusions) expect(pickCompanionByRole([companion(name)], 'base'), name).toBeUndefined();
    expect(pickCompanionByRole([companion('albedo_normal.png')], 'normal')?.path).toBe('albedo_normal.png');
    expect(pickCompanionByRole([companion('base_color_roughness.png')], 'roughness')?.path).toBe('base_color_roughness.png');
    expect(pickCompanionByRole([companion('color_metal.png')], 'metalness')?.path).toBe('color_metal.png');
    for (const name of ['diffuse.tga', 'normal.mtl', 'roughness.txt', 'metallic.obj']) {
      expect(pickCompanionByRole([companion(name)], 'base'), name).toBeUndefined();
      expect(pickCompanionByRole([companion(name)], 'normal'), name).toBeUndefined();
      expect(pickCompanionByRole([companion(name)], 'roughness'), name).toBeUndefined();
      expect(pickCompanionByRole([companion(name)], 'metalness'), name).toBeUndefined();
    }
  });
});
describe('bounded resource loading', () => {
  it('rejects .blend, unsupported audio/TGA formats and invalid asset ids explicitly', async () => {
    await expect(loadAsset(assetId, 'tga', signal())).rejects.toThrow('Unsupported visual capture format.');
    await expect(loadAsset(assetId, 'mp3', signal())).rejects.toThrow('Unsupported visual capture format.');
    await expect(loadAsset(assetId, 'blend', signal())).rejects.toThrow('Unsupported visual capture format.');
    await expect(loadAsset(assetId, 'BLEND', signal())).rejects.toThrow('Unsupported visual capture format.');
    await expect(loadAsset('not-an-asset', 'obj', signal())).rejects.toThrow('Unsupported visual capture format.');
  });
  it('never fetches or parses .blend bytes in the browser viewer', async () => {
    const fetchMock = vi.fn(async () => new Response('body-should-not-be-requested', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(loadAsset(assetId, 'blend', signal())).rejects.toThrow('Unsupported visual capture format.');
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('reports missing or invalid resources instead of rendering a placeholder', async () => {
    const fetchMock = vi.fn(async (...args: unknown[]) => { void args; return new Response('missing', { status: 404 }); });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await expect(loadAsset(assetId, 'png', signal())).rejects.toThrow('Asset bytes unavailable or revision changed.');
      expect(fetchMock).toHaveBeenCalledWith('/files/' + assetId + '.png', { signal: expect.any(AbortSignal) });
      vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })));
      await expect(loadAsset(assetId, 'png', signal())).rejects.toThrow('Invalid image header.');
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('loads only the indexed OBJ resource and records the neutral material fallback', async () => {
    const obj = 'mtllib https://evil.example/materials.mtl\nusemtl external\no model\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n';
    const fetchMock = vi.fn(async (...args: unknown[]) => { void args; return new Response(obj, { status: 200 }); });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const model = await loadAsset(assetId, 'obj', signal());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0][0]).toBe('/files/' + assetId + '.obj');
      expect(model.userData.warnings).toEqual(['materialsIncomplete']);
      let material: unknown;
      model.traverse(child => { if (child instanceof Mesh) material = child.material; });
      expect(material).toBeInstanceOf(MeshStandardMaterial);
      expect((material as MeshStandardMaterial).color.getHexString()).toBe('999080');
      dispose(model);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
