import { describe, expect, it } from 'vitest';
import {
  buildFolderPlan,
  candidateCompanions,
  formatSize,
  leftoverAssetGroups,
  withGroupCompanions,
  type Companion,
  type FolderEntry,
  type FolderGroup,
  type FolderPlan,
} from '../src/features/library/folderGrouping';

const MiB = 1024 * 1024;

function entry(path: string, content: string | Uint8Array = 'data', options: { size?: number } = {}): FolderEntry {
  const name = path.split('/').pop()!;
  const file = new File([content as BlobPart], name);
  if (options.size !== undefined) Object.defineProperty(file, 'size', { value: options.size });
  return { path, file };
}

function modelGroup(plan: FolderPlan, path: string): FolderGroup {
  const group = plan.modelGroups.find(item => item.path === path);
  expect(group, path).toBeDefined();
  return group!;
}

function manual(path: string, content = 'x', size?: number): Companion {
  return {
    path,
    sourcePath: 'folder/' + path,
    file: entry('folder/' + path, content, size === undefined ? {} : { size }).file,
    source: 'manual',
  };
}

describe('buildFolderPlan OBJ grouping', () => {
  it('reads nested mtllib and MTL texture references with options, spaces and backslashes', async () => {
    const plan = await buildFolderPlan([
      entry('models/char/crate.obj', 'mtllib "materials/Wood Mat.mtl"\n'),
      entry(
        'models/char/materials/Wood Mat.mtl',
        'newmtl wood\nmap_Kd -s 1 1 1 -clamp on "../textures/my map.png"\nmap_Bump -bm 1.5 textures\\bump.png\n',
      ),
      entry('models/char/textures/my map.png', 'texture-a'),
      entry('models/char/materials/textures/bump.png', 'texture-b'),
      entry('models/char/loose.png', 'loose'),
      entry('models/char/notes.txt', 'unsupported'),
      entry('audio/sound.mp3', 'audio'),
    ]);
    const group = modelGroup(plan, 'models/char/crate.obj');
    expect(group.kind).toBe('obj');
    expect(group.type).toBe('model');
    expect(group.blocked).toBe(false);
    expect(group.problems).toEqual([]);
    expect(group.companions.map(companion => companion.path)).toEqual([
      'materials/textures/bump.png',
      'materials/Wood Mat.mtl',
      'textures/my map.png',
    ]);
    expect(group.companions.every(companion => companion.source === 'obj')).toBe(true);
    expect(group.companions.find(companion => companion.path === 'textures/my map.png')?.sourcePath).toBe('models/char/textures/my map.png');
    expect(group.requiredPaths).toEqual(['materials/textures/bump.png', 'materials/Wood Mat.mtl', 'textures/my map.png']);

    const leftover = leftoverAssetGroups(plan, plan.modelGroups);
    expect(leftover.map(item => item.path)).toEqual(['audio/sound.mp3', 'models/char/loose.png']);
    expect(leftover.find(item => item.path === 'models/char/loose.png')?.kind).toBe('image');
    expect(leftover.find(item => item.path === 'audio/sound.mp3')?.kind).toBe('audio');
    expect(plan.skipped).toEqual([{ path: 'models/char/notes.txt', reason: 'Unsupported file type' }]);
  });

  it('allows one shared texture to be a companion of more than one OBJ and hides it from leftover assets', async () => {
    const plan = await buildFolderPlan([
      entry('a.obj', 'mtllib shared.mtl\n'),
      entry('b.obj', 'mtllib shared.mtl\n'),
      entry('shared.mtl', 'newmtl shared\nmap_Kd wood.png\n'),
      entry('wood.png', 'wood'),
    ]);
    const a = modelGroup(plan, 'a.obj');
    const b = modelGroup(plan, 'b.obj');
    for (const group of [a, b]) {
      expect(group.blocked).toBe(false);
      expect(group.companions.map(companion => companion.path)).toEqual(['shared.mtl', 'wood.png']);
    }
    expect(leftoverAssetGroups(plan, plan.modelGroups)).toEqual([]);
  });

  it('reports missing, escaping, absolute and skipped references as problems instead of dropping them', async () => {
    const plan = await buildFolderPlan([
      entry('pkg/model.obj', 'mtllib mats.mtl\n'),
      entry('pkg/mats.mtl', 'map_Kd missing.png\nmap_Kd ../outside.png\nmap_Kd /absolute.png\nmap_Kd empty.png\n'),
      entry('outside.png', 'outside'),
      entry('pkg/empty.png', ''),
    ]);
    const group = modelGroup(plan, 'pkg/model.obj');
    expect(group.blocked).toBe(true);
    expect(group.problems.some(problem => /missing\.png/i.test(problem) && /missing/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /outside\.png/i.test(problem) && /escapes/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /absolute\.png/i.test(problem) && /unsafe|absolute|escape/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /empty\.png/i.test(problem) && /skipped|empty/i.test(problem))).toBe(true);
    expect(group.companions.map(companion => companion.path)).toEqual(['mats.mtl']);
    const leftover = leftoverAssetGroups(plan, plan.modelGroups);
    expect(leftover.map(item => item.path)).toEqual(['outside.png']);
    expect(plan.skipped).toEqual([{ path: 'pkg/empty.png', reason: 'Empty file' }]);
  });

  it('resolves references on names that differ only in case and flags ambiguous case variants', async () => {
    const plan = await buildFolderPlan([
      entry('Models/a.obj', 'mtllib a.mtl\n'),
      entry('Models/a.mtl', 'map_Kd Wood.png\n'),
      entry('Models/b.obj', 'mtllib b.mtl\n'),
      entry('Models/b.mtl', 'map_Kd WOOD2.PNG\n'),
      entry('Models/m.obj', 'mtllib m.mtl\n'),
      entry('Models/m.mtl', 'map_Kd WOOD.PNG\n'),
      entry('Models/Wood.png', 'upper'),
      entry('Models/wood.png', 'lower'),
      entry('Models/wood2.png', 'lower-two'),
    ]);
    expect(modelGroup(plan, 'Models/a.obj').companions.map(companion => companion.path)).toEqual(['a.mtl', 'Wood.png']);
    expect(modelGroup(plan, 'Models/b.obj').companions.map(companion => companion.path)).toEqual(['b.mtl', 'wood2.png']);
    const ambiguous = modelGroup(plan, 'Models/m.obj');
    expect(ambiguous.blocked).toBe(true);
    expect(ambiguous.problems.some(problem => /ambig|case/i.test(problem) && /WOOD\.PNG/i.test(problem))).toBe(true);
  });

  it('reports OBJ and MTL parse errors and server parsing limits', async () => {
    const plan = await buildFolderPlan([
      entry('pkg/model.obj', 'mtllib mats.mtl\n'),
      entry(
        'pkg/mats.mtl',
        'map_Custom bad.png\nmap_Kd one.png two.png\nmap_Kd -unknown x.png\nmap_Kd -s a b.png\n',
      ),
      entry('pkg/bad.obj', new Uint8Array([0xff, 0xfe, 0x80])),
      entry('pkg/huge.mtl', 'newmtl huge\n', { size: 2 * MiB + 1 }),
      entry('pkg/hugeobj.obj', 'mtllib huge.mtl\n'),
      entry('pkg/one.png', '1'),
      entry('pkg/two.png', '2'),
      entry('pkg/x.png', 'x'),
    ]);
    const group = modelGroup(plan, 'pkg/model.obj');
    expect(group.blocked).toBe(true);
    expect(group.problems.some(problem => /Unsupported texture directive: map_Custom/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /Ambiguous texture reference/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /Unsupported or incomplete texture option: -unknown/i.test(problem))).toBe(true);
    expect(group.problems.some(problem => /Missing numeric option values: -s/i.test(problem))).toBe(true);
    expect(modelGroup(plan, 'pkg/bad.obj').problems.some(problem => /UTF-8/i.test(problem))).toBe(true);
    expect(modelGroup(plan, 'pkg/hugeobj.obj').problems.some(problem => /2 MiB/i.test(problem))).toBe(true);
  });
});

describe('buildFolderPlan FBX and blend suggestions', () => {
  it('suggests textures with reasons and leaves ambiguous matches unassigned', async () => {
    const plan = await buildFolderPlan([
      entry('props/chair.fbx', 'fbx'),
      entry('props/chair_low.fbx', 'fbx-low'),
      entry('props/chair_base.png', 'base'),
      entry('props/chair_low_diffuse.png', 'shared-look'),
      entry('props/loose.png', 'loose'),
      entry('props/textures/wood.png', 'wood'),
      entry('props2/crate.fbx', 'crate'),
      entry('props2/textures/wood.png', 'crate-wood'),
    ]);
    const chair = modelGroup(plan, 'props/chair.fbx');
    const chairLow = modelGroup(plan, 'props/chair_low.fbx');
    const crate = modelGroup(plan, 'props2/crate.fbx');
    expect(chair.blocked).toBe(false);
    expect(chair.companions.map(companion => companion.path)).toEqual(['chair_base.png']);
    const suggestion = chair.companions[0];
    expect(suggestion.source).toBe('suggested');
    expect(suggestion.reason).toMatch(/chair/i);
    expect(chairLow.companions).toEqual([]);
    for (const group of [chair, chairLow]) {
      expect(group.notes.some(note => /chair_low_diffuse\.png/.test(note) && /chair\.fbx/.test(note) && /chair_low\.fbx/.test(note) && /unassigned/i.test(note))).toBe(true);
      expect(group.blocked).toBe(false);
    }
    expect(crate.companions.map(companion => companion.path)).toEqual(['textures/wood.png']);
    expect(crate.companions[0].source).toBe('suggested');
    expect(crate.companions[0].reason).toMatch(/textures/i);

    const leftover = leftoverAssetGroups(plan, plan.modelGroups);
    expect(leftover.map(item => item.path)).toEqual(['props/chair_low_diffuse.png', 'props/loose.png', 'props/textures/wood.png']);
  });

  it('suggests textures for a .blend model and removes nothing silently when textures are removed', async () => {
    const plan = await buildFolderPlan([
      entry('scene/scene.blend', 'blend'),
      entry('scene/scene_albedo.png', 'albedo'),
      entry('scene/extra.tga', 'extra'),
    ]);
    const group = modelGroup(plan, 'scene/scene.blend');
    expect(group.companions.map(companion => companion.path)).toEqual(['scene_albedo.png']);
    expect(group.companions[0].source).toBe('suggested');
    const removed = withGroupCompanions(group, []);
    expect(removed.companions).toEqual([]);
    expect(removed.blocked).toBe(false);
    const updatedPlan = { ...plan, modelGroups: plan.modelGroups.map(item => (item.id === group.id ? removed : item)) };
    expect(leftoverAssetGroups(updatedPlan, updatedPlan.modelGroups).map(item => item.path)).toEqual([
      'scene/extra.tga',
      'scene/scene_albedo.png',
    ]);
    expect(candidateCompanions(updatedPlan, removed).map(candidate => candidate.path)).toEqual(['extra.tga', 'scene_albedo.png']);
  });

  it('matches plural textures folders only beside a folder\'s single model', async () => {
    const plan = await buildFolderPlan([
      entry('one/model.fbx', 'fbx'),
      entry('one/Textures/wood.png', 'wood'),
      entry('one/loose.tif', 'unsupported'),
      entry('two/a.fbx', 'a'),
      entry('two/b.fbx', 'b'),
      entry('two/textures/other.png', 'other'),
    ]);
    expect(modelGroup(plan, 'one/model.fbx').companions.map(companion => companion.path)).toEqual(['Textures/wood.png']);
    expect(modelGroup(plan, 'two/a.fbx').companions).toEqual([]);
    expect(modelGroup(plan, 'two/b.fbx').companions).toEqual([]);
    expect(leftoverAssetGroups(plan, plan.modelGroups).map(item => item.path)).toEqual(['two/textures/other.png']);
  });
});

describe('companion validation and limits', () => {
  async function fbxGroup() {
    const plan = await buildFolderPlan([
      entry('box/model.fbx', 'model'),
      entry('box/inside.png', 'inside'),
      entry('box/mat.mtl', 'mtl'),
      entry('other/outside.png', 'outside'),
    ]);
    return { plan, group: modelGroup(plan, 'box/model.fbx') };
  }

  it('offers only files inside the model folder with an allowed companion extension', async () => {
    const { plan, group } = await fbxGroup();
    expect(candidateCompanions(plan, group).map(candidate => candidate.path)).toEqual(['inside.png']);
    const objPlan = await buildFolderPlan([
      entry('box/model.obj', 'v 0 0 0\n'),
      entry('box/mat.mtl', 'newmtl m\n'),
      entry('box/inside.png', 'inside'),
      entry('other/outside.png', 'outside'),
    ]);
    const obj = modelGroup(objPlan, 'box/model.obj');
    expect(candidateCompanions(objPlan, obj).map(candidate => candidate.path)).toEqual(['inside.png', 'mat.mtl']);
  });

  it('blocks groups over the 63 companion, 150 MiB, path and collision limits', async () => {
    const { group } = await fbxGroup();
    const tooMany = withGroupCompanions(
      group,
      Array.from({ length: 64 }, (_, index) => manual(`tex${index}.png`, 'x')),
    );
    expect(tooMany.blocked).toBe(true);
    expect(tooMany.problems.some(problem => /63 companions/i.test(problem))).toBe(true);
    const ok = withGroupCompanions(
      group,
      Array.from({ length: 63 }, (_, index) => manual(`tex${index}.png`, 'x')),
    );
    expect(ok.blocked).toBe(false);

    const huge = withGroupCompanions(group, [manual('huge.png', 'x', 150 * MiB)]);
    expect(huge.blocked).toBe(true);
    expect(huge.problems.some(problem => /150 MiB/i.test(problem))).toBe(true);

    const longPath = withGroupCompanions(group, [manual('a'.repeat(513) + '.png')]);
    expect(longPath.problems.some(problem => /512|path/i.test(problem) && /Invalid companion path/i.test(problem))).toBe(true);

    const escaping = withGroupCompanions(group, [manual('../escape.png')]);
    expect(escaping.problems.some(problem => /Invalid companion path/i.test(problem))).toBe(true);

    const collide = withGroupCompanions(group, [manual('textures.png'), manual('textures.png/inner.png')]);
    expect(collide.problems.some(problem => /collision/i.test(problem))).toBe(true);

    const caseDuplicate = withGroupCompanions(group, [manual('Wood.png'), manual('wood.png')]);
    expect(caseDuplicate.problems.some(problem => /case/i.test(problem) && /Wood\.png|wood\.png/.test(problem))).toBe(true);
  });

  it('rejects companion extensions the server does not allow for a blend', async () => {
    const plan = await buildFolderPlan([entry('scene.blend', 'blend')]);
    const group = modelGroup(plan, 'scene.blend');
    const withMtl = withGroupCompanions(group, [manual('scene.mtl')]);
    expect(withMtl.blocked).toBe(true);
    expect(withMtl.problems.some(problem => /Unsupported companion file type/i.test(problem))).toBe(true);
  });

  it('blocks an OBJ whose required reference is removed from its companions', async () => {
    const plan = await buildFolderPlan([
      entry('m.obj', 'mtllib m.mtl\n'),
      entry('m.mtl', 'map_Kd wood.png\n'),
      entry('wood.png', 'wood'),
    ]);
    const group = modelGroup(plan, 'm.obj');
    expect(group.blocked).toBe(false);
    const removed = withGroupCompanions(group, group.companions.filter(companion => companion.path !== 'wood.png'));
    expect(removed.blocked).toBe(true);
    expect(removed.problems.some(problem => /wood\.png/.test(problem) && /missing/i.test(problem))).toBe(true);
  });
});

describe('skipped files', () => {
  it('lists hidden, empty, oversized and unsupported files with reasons', async () => {
    const plan = await buildFolderPlan([
      entry('.hidden.png', 'hidden'),
      entry('folder/.secret/model.fbx', 'hidden-folder'),
      entry('root/.DS_Store', 'junk'),
      entry('root/empty.png', ''),
      entry('root/empty.fbx', ''),
      entry('root/huge.fbx', 'large', { size: 150 * MiB + 1 }),
      entry('root/readme.txt', 'text'),
      entry('root/notes.mtl', 'newmtl loose\n'),
      entry('root/model.fbx', 'model'),
      entry('root/pic.png', 'pic'),
    ]);
    const byPath = new Map(plan.skipped.map(item => [item.path, item.reason]));
    expect(byPath.get('.hidden.png')).toBe('Hidden file or folder');
    expect(byPath.get('folder/.secret/model.fbx')).toBe('Hidden file or folder');
    expect(byPath.get('root/.DS_Store')).toBe('Hidden file or folder');
    expect(byPath.get('root/empty.png')).toBe('Empty file');
    expect(byPath.get('root/empty.fbx')).toBe('Empty file');
    expect(byPath.get('root/huge.fbx')).toBe('Larger than the 150 MiB asset limit.');
    expect(byPath.get('root/readme.txt')).toBe('Unsupported file type');
    expect(byPath.get('root/notes.mtl')).toBe('Not referenced by an OBJ model.');
    expect(plan.usable.map(item => item.path)).toEqual(['root/model.fbx', 'root/notes.mtl', 'root/pic.png', 'root/readme.txt']);
    expect(plan.modelGroups.map(group => group.path)).toEqual(['root/model.fbx']);
    expect(formatSize(1536)).toBe('1.5 KiB');
    expect(formatSize(2 * MiB)).toBe('2.0 MiB');
  });
});


describe('step 1 folder suggestions for a sole model', () => {
  it('suggests the exact Aegis texture role list beside one FBX and leaves preview.png alone', async () => {
    const plan = await buildFolderPlan([
      entry('Aegis-Rail-Artillery.fbx', 'fbx'),
      entry('texture_0_base_color.png', 'base'),
      entry('texture_0_metallic.png', 'metal'),
      entry('texture_0_normal.png', 'normal'),
      entry('texture_0_roughness.png', 'rough'),
      entry('preview.png', 'preview'),
    ]);
    const group = modelGroup(plan, 'Aegis-Rail-Artillery.fbx');
    expect(group.blocked).toBe(false);
    expect(group.companions.map(companion => companion.path)).toEqual([
      'texture_0_base_color.png',
      'texture_0_metallic.png',
      'texture_0_normal.png',
      'texture_0_roughness.png',
    ]);
    for (const companion of group.companions) {
      expect(companion.source).toBe('suggested');
      expect(companion.reason).toMatch(/Role word/);
    }
    expect(group.companions.find(c => c.path === 'texture_0_base_color.png')?.reason).toMatch(/base color/i);
    expect(group.companions.find(c => c.path === 'texture_0_metallic.png')?.reason).toMatch(/metallic/i);
    expect(group.companions.find(c => c.path === 'texture_0_normal.png')?.reason).toMatch(/normal/i);
    expect(group.companions.find(c => c.path === 'texture_0_roughness.png')?.reason).toMatch(/roughness/i);
    expect(leftoverAssetGroups(plan, plan.modelGroups).map(item => item.path)).toEqual(['preview.png']);
  });

  it('recognises role spellings and separators and rejects names without a whole role word', async () => {
    const plan = await buildFolderPlan([
      entry('model.blend', 'blend'),
      entry('BaseColor.png', 'base-color-camel'),
      entry('base-color.png', 'base-color-dash'),
      entry('basecolor.png', 'basecolor'),
      entry('my_albedo_v2.png', 'albedo'),
      entry('diffuse.png', 'diffuse'),
      entry('AO.png', 'ao'),
      entry('occlusion.png', 'occlusion'),
      entry('smooth.png', 'no-smoothness'),
      entry('smoothness.png', 'smoothness'),
      entry('gloss.png', 'gloss'),
      entry('specular.png', 'specular'),
      entry('heightmap.png', 'no-height-due-map'),
      entry('height.png', 'height'),
      entry('displacement.png', 'displacement'),
      entry('opacity.png', 'opacity'),
      entry('alpha.png', 'alpha'),
      entry('emission.png', 'emission'),
      entry('emissive.png', 'emissive'),
      entry('metalness.png', 'metalness'),
      entry('preview.png', 'preview'),
      entry('abnormal.png', 'abnormal'),
      entry('texture_0.png', 'numbered'),
      entry('metal.png', 'metal'),
      entry('color.png', 'color'),
    ]);
    const group = modelGroup(plan, 'model.blend');
    const paths = group.companions.map(companion => companion.path);
    expect(paths).toEqual([
      'alpha.png',
      'AO.png',
      'base-color.png',
      'BaseColor.png',
      'basecolor.png',
      'diffuse.png',
      'displacement.png',
      'emission.png',
      'emissive.png',
      'gloss.png',
      'height.png',
      'metalness.png',
      'my_albedo_v2.png',
      'occlusion.png',
      'opacity.png',
      'smoothness.png',
      'specular.png',
    ]);
    for (const ignored of ['preview.png', 'abnormal.png', 'texture_0.png', 'metal.png', 'color.png', 'smooth.png', 'heightmap.png']) {
      expect(paths).not.toContain(ignored);
    }
    expect(group.companions.find(c => c.path === 'BaseColor.png')?.reason).toMatch(/base color/i);
    expect(group.companions.find(c => c.path === 'base-color.png')?.reason).toMatch(/base color/i);
    expect(group.companions.find(c => c.path === 'basecolor.png')?.reason).toMatch(/base color/i);
    expect(group.companions.find(c => c.path === 'AO.png')?.reason).toMatch(/\bao\b/i);
    expect(leftoverAssetGroups(plan, plan.modelGroups).map(item => item.path)).toEqual([
      'abnormal.png', 'color.png', 'heightmap.png', 'metal.png', 'preview.png', 'smooth.png', 'texture_0.png',
    ]);
  });

  it('suggests images in textures, texture, tex, maps, materials and model.fbm folders with reasons', async () => {
    const plan = await buildFolderPlan([
      entry('props/chair.fbx', 'fbx'),
      entry('props/textures/a.png', 'a'),
      entry('props/texture/b.png', 'b'),
      entry('props/tex/c.png', 'c'),
      entry('props/maps/d.png', 'd'),
      entry('props/materials/e.png', 'e'),
      entry('props/chair.fbm/f.png', 'f'),
      entry('props/CHAIR.FBM/g.png', 'g'),
      entry('props/other/preview.png', 'h'),
    ]);
    const group = modelGroup(plan, 'props/chair.fbx');
    const paths = group.companions.map(companion => companion.path);
    expect(paths).toEqual([
      'chair.fbm/f.png',
      'CHAIR.FBM/g.png',
      'maps/d.png',
      'materials/e.png',
      'tex/c.png',
      'texture/b.png',
      'textures/a.png',
    ]);
    expect(group.companions.find(c => c.path === 'textures/a.png')?.reason).toMatch(/"textures"/);
    expect(group.companions.find(c => c.path === 'maps/d.png')?.reason).toMatch(/"maps"/);
    expect(group.companions.find(c => c.path === 'chair.fbm/f.png')?.reason).toMatch(/chair\.fbm/i);
    expect(leftoverAssetGroups(plan, plan.modelGroups).map(item => item.path)).toEqual(['props/other/preview.png']);
  });

  it('does not apply sole-model role or named-folder rules to OBJ or to folders with two models', async () => {
    const objPlan = await buildFolderPlan([
      entry('only.obj', 'v 0 0 0\n'),
      entry('normal.png', 'normal'),
      entry('textures/x.png', 'x'),
    ]);
    expect(modelGroup(objPlan, 'only.obj').companions).toEqual([]);
    expect(leftoverAssetGroups(objPlan, objPlan.modelGroups).map(item => item.path)).toEqual(['normal.png', 'textures/x.png']);

    const sharedPlan = await buildFolderPlan([
      entry('two/a.fbx', 'a'),
      entry('two/b.fbx', 'b'),
      entry('two/maps/x.png', 'x'),
      entry('two/normal.png', 'normal'),
    ]);
    expect(modelGroup(sharedPlan, 'two/a.fbx').companions).toEqual([]);
    expect(modelGroup(sharedPlan, 'two/b.fbx').companions).toEqual([]);
  });

  it('keeps images referenced by an OBJ out of FBX suggestions', async () => {
    const plan = await buildFolderPlan([
      entry('chair.obj', 'mtllib chair.mtl\n'),
      entry('chair.mtl', 'map_Kd chair_normal.png\n'),
      entry('chair.fbx', 'fbx'),
      entry('chair_normal.png', 'normal'),
    ]);
    const obj = modelGroup(plan, 'chair.obj');
    expect(obj.companions.map(c => c.path)).toEqual(['chair.mtl', 'chair_normal.png']);
    const fbx = modelGroup(plan, 'chair.fbx');
    expect(fbx.companions).toEqual([]);
    expect(fbx.notes.some(note => /chair_normal\.png/.test(note) && /referenced by chair\.obj/i.test(note))).toBe(true);
  });

  it('notes when an FBX or blend group has no textures but unassigned images exist in its folder tree', async () => {
    const plan = await buildFolderPlan([
      entry('empty/chair.fbx', 'fbx'),
      entry('empty/preview.png', 'preview'),
      entry('empty/misc/other.png', 'other'),
      entry('assigned/table.fbx', 'fbx'),
      entry('assigned/normal.png', 'normal'),
      entry('alone/bare.blend', 'blend'),
      entry('shared/a.fbx', 'a'),
      entry('shared/b.fbx', 'b'),
      entry('shared/loose.png', 'loose'),
    ]);
    const emptyChair = modelGroup(plan, 'empty/chair.fbx');
    expect(emptyChair.companions).toEqual([]);
    expect(emptyChair.notes.some(note => /no textures/i.test(note) && /2 unassigned images?/i.test(note) && /preview\.png/.test(note) && /misc\/other\.png/.test(note))).toBe(true);
    expect(modelGroup(plan, 'assigned/table.fbx').notes.some(note => /unassigned images/i.test(note))).toBe(false);
    expect(modelGroup(plan, 'alone/bare.blend').notes).toEqual([]);
    for (const path of ['shared/a.fbx', 'shared/b.fbx']) {
      expect(modelGroup(plan, path).notes.some(note => /no textures/i.test(note) && /unassigned image/i.test(note) && /loose\.png/.test(note))).toBe(true);
    }
  });
});
