export type GroupKind = 'obj' | 'fbx' | 'blend' | 'image' | 'audio';
export type AssetType = 'model' | 'image' | 'audio';

export interface FolderEntry {
  path: string;
  file: File;
}

export interface Companion {
  path: string;
  sourcePath: string;
  file: File;
  source: 'obj' | 'suggested' | 'manual';
  reason?: string;
}

export interface FolderGroup {
  id: string;
  path: string;
  name: string;
  kind: GroupKind;
  type: AssetType;
  file: File;
  size: number;
  companions: Companion[];
  problems: string[];
  notes: string[];
  blocked: boolean;
  requiredPaths: string[];
  parseProblems: string[];
}

export interface SkippedFile {
  path: string;
  reason: string;
}

export interface FolderPlan {
  modelGroups: FolderGroup[];
  skipped: SkippedFile[];
  usable: FolderEntry[];
}

const ASSET_EXTENSIONS = new Set(['obj', 'fbx', 'blend', 'png', 'jpg', 'jpeg', 'tga', 'wav', 'mp3', 'ogg']);
const MODEL_EXTENSIONS = new Set(['obj', 'fbx', 'blend']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'tga']);
const AUDIO_EXTENSIONS = new Set(['wav', 'mp3', 'ogg']);
const TEXTURE_DIRECTIVES = new Set(['map_Ka', 'map_Kd', 'map_Ks', 'map_Ke', 'map_Ns', 'map_d', 'bump', 'map_Bump', 'norm', 'disp', 'decal', 'refl']);
const MAX_ASSET_BYTES = 150 * 1024 * 1024;
const MAX_COMPANIONS = 63;
const MAX_PATH_CHARS = 512;
const MAX_MATERIAL_BYTES = 2 * 1024 * 1024;
const MAX_LINE_BYTES = 64 * 1024;

function dirname(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? '' : path.slice(0, slash);
}

function basename(path: string): string {
  const slash = path.lastIndexOf('/');
  return slash < 0 ? path : path.slice(slash + 1);
}

function extension(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 || dot === base.length - 1 ? '' : base.slice(dot + 1).toLowerCase();
}

function stripExtension(path: string): string {
  const base = basename(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? base : base.slice(0, dot);
}

function comparePaths(a: string, b: string): number {
  const lowerA = a.toLowerCase();
  const lowerB = b.toLowerCase();
  if (lowerA !== lowerB) return lowerA < lowerB ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function kindForExtension(ext: string): GroupKind | undefined {
  if (MODEL_EXTENSIONS.has(ext)) return ext as GroupKind;
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return undefined;
}

function typeForKind(kind: GroupKind): AssetType {
  return kind === 'image' ? 'image' : kind === 'audio' ? 'audio' : 'model';
}

function isHidden(path: string): boolean {
  return path.split('/').some(segment => segment.startsWith('.'));
}

function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function validComponent(part: string): boolean {
  if (!part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')) return false;
  for (const ch of part) {
    if (hasControlCharacter(ch) || '<>:"|?*'.includes(ch)) return false;
  }
  const stem = (part.split('.')[0] ?? part).replace(/ +$/u, '').toUpperCase();
  if (['CON', 'PRN', 'AUX', 'NUL'].includes(stem)) return false;
  if ((stem.startsWith('COM') || stem.startsWith('LPT')) && stem.length === 4 && '123456789¹²³'.includes(stem[3])) return false;
  return true;
}

function isValidRelativePath(path: string): boolean {
  if (!path || path.includes('\\') || path.startsWith('/') || hasControlCharacter(path)) return false;
  return path.split('/').every(validComponent);
}

function characterCount(value: string): number {
  return [...value].length;
}

function makeGroup(entry: FolderEntry): FolderGroup {
  const ext = extension(entry.path);
  const kind = kindForExtension(ext);
  if (!kind) throw new Error('Unsupported asset file: ' + entry.path);
  return {
    id: entry.path,
    path: entry.path,
    name: basename(entry.path),
    kind,
    type: typeForKind(kind),
    file: entry.file,
    size: entry.file.size,
    companions: [],
    problems: [],
    notes: [],
    blocked: false,
    requiredPaths: [],
    parseProblems: [],
  };
}

function allowedCompanionExtension(kind: GroupKind, path: string): boolean {
  const ext = extension(path);
  if (kind === 'obj') return IMAGE_EXTENSIONS.has(ext) || ext === 'mtl';
  if (kind === 'fbx' || kind === 'blend') return IMAGE_EXTENSIONS.has(ext);
  return false;
}

function isDescendant(path: string, ancestor: string): boolean {
  return path.startsWith(ancestor + '/');
}

function uniqueProblems(problems: string[]): string[] {
  return problems.filter((problem, index) => problems.indexOf(problem) === index);
}

export function withGroupCompanions(group: FolderGroup, companions: Companion[]): FolderGroup {
  const sorted = companions.slice().sort((a, b) => comparePaths(a.path, b.path));
  const problems = [...group.parseProblems];
  if (group.kind === 'obj') {
    for (const required of group.requiredPaths) {
      const requiredLower = required.toLowerCase();
      if (!sorted.some(companion => companion.path.toLowerCase() === requiredLower)) {
        problems.push('Required reference is missing from companions: ' + required);
      }
    }
  }
  if (sorted.length > MAX_COMPANIONS) {
    problems.push('Too many files: one asset file plus at most 63 companions.');
  }
  const size = sorted.reduce((total, companion) => total + companion.file.size, group.file.size);
  if (size > MAX_ASSET_BYTES) {
    problems.push('Combined files are larger than the 150 MiB limit.');
  }
  for (const companion of sorted) {
    if (!allowedCompanionExtension(group.kind, companion.path)) {
      problems.push('Unsupported companion file type: ' + companion.path);
    }
    if (characterCount(companion.path) > MAX_PATH_CHARS) {
      problems.push('Invalid companion path (longer than 512 characters): ' + companion.path);
    } else if (!isValidRelativePath(companion.path)) {
      problems.push('Invalid companion path: ' + companion.path);
    }
  }
  const byLower = new Map<string, string[]>();
  for (const companion of sorted) {
    const key = companion.path.toLowerCase();
    byLower.set(key, [...(byLower.get(key) ?? []), companion.path]);
  }
  for (const paths of byLower.values()) {
    if (paths.length > 1) {
      problems.push('Companion paths differ only in case or repeat: ' + paths.join(', '));
    }
  }
  const keys = [...byLower.keys()];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      if (isDescendant(keys[j], keys[i]) || isDescendant(keys[i], keys[j])) {
        problems.push('File/directory collision in companion paths: ' + byLower.get(keys[i])![0] + ' and ' + byLower.get(keys[j])![0]);
      }
    }
  }
  const nextProblems = uniqueProblems(problems);
  return { ...group, companions: sorted, size, problems: nextProblems, blocked: nextProblems.length > 0 };
}

function tokenize(text: string): string[] {
  const output: string[] = [];
  let token = '';
  let quoted = false;
  let started = false;
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      started = true;
      continue;
    }
    if (!quoted && ch === '#') break;
    if (!quoted && /\s/u.test(ch)) {
      if (started) {
        output.push(token);
        token = '';
        started = false;
      }
    } else {
      token += ch;
      started = true;
    }
  }
  if (quoted) throw new Error('Unterminated quoted reference.');
  if (started) output.push(token);
  return output;
}

function parseNumber(value: string): number | undefined {
  if (!/^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function textureReference(tokens: string[]): string {
  let index = 1;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index];
    index++;
    if (option === '-o' || option === '-s' || option === '-t') {
      let numeric = 0;
      while (index < tokens.length && numeric < 3) {
        const value = parseNumber(tokens[index]);
        if (value === undefined) break;
        index++;
        numeric++;
      }
      if (numeric === 0) throw new Error('Missing numeric option values: ' + option);
    } else {
      const count = option === '-mm' ? 2 : ['-blendu', '-blendv', '-cc', '-clamp', '-imfchan', '-type', '-bm', '-boost', '-texres'].includes(option) ? 1 : 0;
      if (count === 0 || index + count >= tokens.length) {
        throw new Error('Unsupported or incomplete texture option: ' + option);
      }
      if (['-mm', '-bm', '-boost', '-texres'].includes(option)) {
        for (const value of tokens.slice(index, index + count)) {
          if (parseNumber(value) === undefined) throw new Error('Invalid numeric texture option: ' + option);
        }
      }
      index += count;
    }
  }
  if (tokens.length === 0 || index + 1 !== tokens.length || tokens[index] === '') {
    throw new Error('Ambiguous texture reference.');
  }
  return tokens[index];
}

function resolveReference(reference: string, baseParts: string[]): { relPath: string } | { error: string } {
  const normalized = reference.replace(/\\/g, '/');
  if (normalized.trim() === '' || normalized.startsWith('/') || normalized.includes(':')) {
    return { error: 'Unsafe reference: ' + reference };
  }
  const parts = baseParts.slice();
  for (const part of normalized.split('/')) {
    if (part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return { error: 'Reference escapes the model directory: ' + reference };
      parts.pop();
      continue;
    }
    if (!validComponent(part)) return { error: 'Unsafe path component in reference: ' + reference };
    parts.push(part);
  }
  if (parts.length === 0) return { error: 'Invalid reference: ' + reference };
  return { relPath: parts.join('/') };
}

interface EntryLookup {
  entry?: FolderEntry;
  problem?: string;
}

type SkippedLookup = Map<string, string>;

function findEntry(modelDir: string, relPath: string, reference: string, usableByLower: Map<string, FolderEntry[]>, skippedByLower: SkippedLookup): EntryLookup {
  const candidate = modelDir ? modelDir + '/' + relPath : relPath;
  const candidates = usableByLower.get(candidate.toLowerCase()) ?? [];
  if (candidates.length > 0) {
    const exact = candidates.find(entry => entry.path === candidate);
    if (exact) return { entry: exact };
    if (candidates.length === 1) return { entry: candidates[0] };
    return { problem: 'Ambiguous reference (names differ only in case): ' + reference };
  }
  const skippedReason = skippedByLower.get(candidate.toLowerCase());
  if (skippedReason) return { problem: 'Required reference is skipped (' + skippedReason + '): ' + reference };
  return { problem: 'Required reference is missing: ' + reference };
}

function relFromModel(entry: FolderEntry, modelPath: string): string {
  const dir = dirname(modelPath);
  if (!dir) return entry.path;
  return entry.path.slice(dir.length + 1);
}

async function readLines(entry: FolderEntry): Promise<{ lines?: string[]; problem?: string }> {
  let text: string;
  try {
    const bytes = new Uint8Array(await entry.file.arrayBuffer());
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { problem: 'OBJ/MTL is not valid UTF-8.' };
  }
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  const encoder = new TextEncoder();
  const lines: string[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (encoder.encode(line).length > MAX_LINE_BYTES) return { problem: 'OBJ/MTL line exceeds 64 KiB.' };
    lines.push(line);
  }
  return { lines };
}

interface ParsedObj {
  companions: Companion[];
  requiredPaths: string[];
  problems: string[];
}

async function parseObj(model: FolderEntry, usableByLower: Map<string, FolderEntry[]>, skippedByLower: SkippedLookup): Promise<ParsedObj> {
  const modelDir = dirname(model.path);
  const companions: Companion[] = [];
  const requiredPaths: string[] = [];
  const problems: string[] = [];
  const { lines, problem } = await readLines(model);
  if (problem) return { companions, requiredPaths, problems: [problem] };

  const addCompanion = (entry: FolderEntry): string => {
    const relPath = relFromModel(entry, model.path);
    const key = relPath.toLowerCase();
    if (!companions.some(companion => companion.path.toLowerCase() === key)) {
      companions.push({ path: relPath, sourcePath: entry.path, file: entry.file, source: 'obj' });
    }
    if (!requiredPaths.some(required => required.toLowerCase() === key)) requiredPaths.push(relPath);
    return relPath;
  };

  const parseMaterial = async (mtlEntry: FolderEntry, reference: string): Promise<void> => {
    if (mtlEntry.file.size > MAX_MATERIAL_BYTES) {
      problems.push('Material library exceeds 2 MiB: ' + reference);
      return;
    }
    addCompanion(mtlEntry);
    const mtlRel = relFromModel(mtlEntry, model.path);
    const baseParts = mtlRel.split('/').slice(0, -1);
    const contents = await readLines(mtlEntry);
    if (contents.problem) {
      problems.push(contents.problem);
      return;
    }
    for (const line of contents.lines ?? []) {
      let tokens: string[];
      try {
        tokens = tokenize(line);
      } catch (error) {
        problems.push(error instanceof Error ? error.message : 'Invalid material line.');
        continue;
      }
      if (tokens.length === 0) continue;
      const directive = tokens[0];
      if (TEXTURE_DIRECTIVES.has(directive)) {
        let referenceTexture: string;
        try {
          referenceTexture = textureReference(tokens);
        } catch (error) {
          problems.push(error instanceof Error ? error.message : 'Invalid texture reference.');
          continue;
        }
        const resolved = resolveReference(referenceTexture, baseParts);
        if ('error' in resolved) {
          problems.push(resolved.error);
          continue;
        }
        const found = findEntry(modelDir, resolved.relPath, referenceTexture, usableByLower, skippedByLower);
        if (!found.entry) {
          problems.push(found.problem ?? 'Required reference is missing: ' + referenceTexture);
          continue;
        }
        if (!IMAGE_EXTENSIONS.has(extension(found.entry.path))) {
          problems.push('Unsupported texture: ' + referenceTexture);
          continue;
        }
        addCompanion(found.entry);
      } else if (directive.toLowerCase().startsWith('map_')) {
        problems.push('Unsupported texture directive: ' + directive);
      }
    }
  };

  for (const line of lines ?? []) {
    let tokens: string[];
    try {
      tokens = tokenize(line);
    } catch (error) {
      problems.push(error instanceof Error ? error.message : 'Invalid model line.');
      continue;
    }
    if (tokens.length === 0 || tokens[0] !== 'mtllib') continue;
    if (tokens.length === 1) {
      problems.push('Empty mtllib reference.');
      continue;
    }
    for (const reference of tokens.slice(1)) {
      const resolved = resolveReference(reference, []);
      if ('error' in resolved) {
        problems.push(resolved.error);
        continue;
      }
      const found = findEntry(modelDir, resolved.relPath, reference, usableByLower, skippedByLower);
      if (!found.entry) {
        problems.push(found.problem ?? 'Required reference is missing: ' + reference);
        continue;
      }
      if (extension(found.entry.path) !== 'mtl') {
        problems.push('Unsupported material library: ' + reference);
        continue;
      }
      await parseMaterial(found.entry, reference);
    }
  }
  return { companions, requiredPaths: requiredPaths.slice().sort(comparePaths), problems: uniqueProblems(problems) };
}

const TEXTURE_FOLDER_NAMES = new Set(['textures', 'texture', 'tex', 'maps', 'materials']);
const ROLE_WORDS = ['albedo', 'diffuse', 'normal', 'roughness', 'metallic', 'metalness', 'smoothness', 'gloss', 'specular', 'occlusion', 'ao', 'height', 'displacement', 'opacity', 'alpha', 'emission', 'emissive'];

function splitNameWords(stem: string): string[] {
  const spaced = stem.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return spaced.toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean);
}

function roleWordForImage(imagePath: string): string | undefined {
  const tokens = splitNameWords(stripExtension(imagePath));
  for (let index = 0; index + 1 < tokens.length; index++) {
    if (tokens[index] === 'base' && tokens[index + 1] === 'color') return 'base color';
  }
  if (tokens.includes('basecolor')) return 'base color';
  for (const role of ROLE_WORDS) if (tokens.includes(role)) return role;
  return undefined;
}

function insideModelDir(modelDir: string, imagePath: string): boolean {
  if (modelDir === '') return true;
  const lowerDir = modelDir.toLowerCase() + '/';
  return imagePath.toLowerCase().startsWith(lowerDir);
}

export async function buildFolderPlan(entries: FolderEntry[]): Promise<FolderPlan> {
  const skipped: SkippedFile[] = [];
  const skippedByLower: SkippedLookup = new Map();
  const usable: FolderEntry[] = [];
  for (const entry of entries) {
    let reason = '';
    if (isHidden(entry.path)) reason = 'Hidden file or folder';
    else if (entry.file.size === 0) reason = 'Empty file';
    else if (entry.file.size > MAX_ASSET_BYTES) reason = 'Larger than the 150 MiB asset limit.';
    if (reason) {
      skipped.push({ path: entry.path, reason });
      skippedByLower.set(entry.path.toLowerCase(), reason);
    } else {
      usable.push(entry);
    }
  }
  usable.sort((a, b) => comparePaths(a.path, b.path));

  const usableByLower = new Map<string, FolderEntry[]>();
  for (const entry of usable) {
    const key = entry.path.toLowerCase();
    usableByLower.set(key, [...(usableByLower.get(key) ?? []), entry]);
  }

  const modelEntries = usable.filter(entry => MODEL_EXTENSIONS.has(extension(entry.path)));
  const groupsById = new Map<string, FolderGroup>();
  const objClaimed = new Map<string, string[]>();

  for (const entry of modelEntries) {
    if (extension(entry.path) !== 'obj') continue;
    const group = makeGroup(entry);
    const parsed = await parseObj(entry, usableByLower, skippedByLower);
    group.parseProblems = parsed.problems;
    group.requiredPaths = parsed.requiredPaths;
    groupsById.set(entry.path, withGroupCompanions(group, parsed.companions));
    for (const companion of parsed.companions) {
      if (IMAGE_EXTENSIONS.has(extension(companion.sourcePath))) {
        const key = companion.sourcePath.toLowerCase();
        objClaimed.set(key, [...(objClaimed.get(key) ?? []), basename(entry.path)]);
      }
    }
  }

  const imageEntries = usable.filter(entry => IMAGE_EXTENSIONS.has(extension(entry.path)));
  const suggestEntries = modelEntries.filter(entry => ['fbx', 'blend'].includes(extension(entry.path)));
  const directModelsByDir = new Map<string, number>();
  for (const entry of modelEntries) {
    const key = dirname(entry.path).toLowerCase();
    directModelsByDir.set(key, (directModelsByDir.get(key) ?? 0) + 1);
  }
  const owners = new Map<string, Map<string, string[]>>();
  for (const model of suggestEntries) {
    const modelDir = dirname(model.path);
    const modelStem = stripExtension(model.path).toLowerCase();
    const soleModel = directModelsByDir.get(modelDir.toLowerCase()) === 1;
    const fbmFolder = modelStem + '.fbm';
    for (const image of imageEntries) {
      const imageDir = dirname(image.path);
      const sameDir = imageDir === modelDir;
      const nested = sameDir || insideModelDir(modelDir, image.path);
      if (!nested) continue;
      const reasons: string[] = [];
      const imageStem = stripExtension(image.path).toLowerCase();
      if (imageStem === modelStem || (imageStem.startsWith(modelStem) && !/[a-z0-9]/.test(imageStem[modelStem.length] ?? ''))) {
        reasons.push('Name matches model "' + basename(model.path) + '"');
      }
      const rel = modelDir === '' ? image.path : image.path.slice(modelDir.length + 1);
      const segments = rel.split('/');
      if (soleModel && sameDir) {
        const role = roleWordForImage(image.path);
        if (role) reasons.push('Role word "' + role + '" in an image beside the model');
      }
      if (soleModel && segments.length > 1) {
        const directorySegments = segments.slice(0, -1);
        const folderSegment = directorySegments.find(segment => {
          const lower = segment.toLowerCase();
          return TEXTURE_FOLDER_NAMES.has(lower) || lower === fbmFolder;
        });
        if (folderSegment) reasons.push('Inside the "' + folderSegment + '" folder beside the model');
      }
      if (reasons.length === 0) continue;
      const key = image.path.toLowerCase();
      const byModel = owners.get(key) ?? new Map<string, string[]>();
      byModel.set(model.path, reasons);
      owners.set(key, byModel);
    }
  }

  const notesByModel = new Map<string, string[]>();
  const suggestionsByModel = new Map<string, Companion[]>();
  const addNote = (modelPath: string, note: string) => {
    notesByModel.set(modelPath, [...(notesByModel.get(modelPath) ?? []), note]);
  };
  for (const image of imageEntries) {
    const byModel = owners.get(image.path.toLowerCase());
    if (!byModel || byModel.size === 0) continue;
    const claimed = objClaimed.get(image.path.toLowerCase());
    if (claimed) {
      for (const modelPath of byModel.keys()) {
        addNote(modelPath, '"' + image.path + '" not suggested: referenced by ' + claimed.join(', ') + '.');
      }
      continue;
    }
    if (byModel.size > 1) {
      const names = [...byModel.keys()].map(path => basename(path)).sort();
      const note = '"' + image.path + '" left unassigned: could belong to ' + names.join(' and ') + '.';
      for (const modelPath of byModel.keys()) addNote(modelPath, note);
      continue;
    }
    const [modelPath, reasons] = [...byModel.entries()][0];
    const modelEntry = suggestEntries.find(entry => entry.path === modelPath)!;
    const modelDir = dirname(modelEntry.path);
    const rel = modelDir === '' ? image.path : image.path.slice(modelDir.length + 1);
    const list = suggestionsByModel.get(modelPath) ?? [];
    list.push({ path: rel, sourcePath: image.path, file: image.file, source: 'suggested', reason: reasons.join('; ') });
    suggestionsByModel.set(modelPath, list);
  }

  const assignedImages = new Set<string>();
  for (const existing of groupsById.values()) {
    for (const companion of existing.companions) assignedImages.add(companion.sourcePath.toLowerCase());
  }
  for (const list of suggestionsByModel.values()) {
    for (const companion of list) assignedImages.add(companion.sourcePath.toLowerCase());
  }
  for (const model of suggestEntries) {
    const group = makeGroup(model);
    const suggestions = suggestionsByModel.get(model.path) ?? [];
    const notes = [...(notesByModel.get(model.path) ?? [])];
    if (suggestions.length === 0) {
      const modelDir = dirname(model.path);
      const unassigned = imageEntries.filter(image => insideModelDir(modelDir, image.path) && !assignedImages.has(image.path.toLowerCase()));
      if (unassigned.length > 0) {
        const shown = unassigned.slice(0, 5).map(image => image.path);
        const extra = unassigned.length > 5 ? ' and ' + (unassigned.length - 5) + ' more' : '';
        notes.push(
          'No textures were suggested for ' +
            basename(model.path) +
            ', but its folder has ' +
            unassigned.length +
            ' unassigned image' +
            (unassigned.length === 1 ? '' : 's') +
            ': ' +
            shown.join(', ') +
            extra +
            '.',
        );
      }
    }
    group.notes = notes;
    groupsById.set(model.path, withGroupCompanions(group, suggestions));
  }

  const modelGroups = modelEntries.map(entry => groupsById.get(entry.path)!).sort((a, b) => comparePaths(a.path, b.path));
  const usedCompanions = new Set<string>();
  for (const group of modelGroups) {
    for (const companion of group.companions) usedCompanions.add(companion.sourcePath.toLowerCase());
  }
  for (const entry of usable) {
    const ext = extension(entry.path);
    if (ASSET_EXTENSIONS.has(ext)) continue;
    if (usedCompanions.has(entry.path.toLowerCase())) continue;
    skipped.push({ path: entry.path, reason: ext === 'mtl' ? 'Not referenced by an OBJ model.' : 'Unsupported file type' });
  }
  skipped.sort((a, b) => comparePaths(a.path, b.path));
  return { modelGroups, skipped, usable };
}

export function leftoverAssetGroups(plan: FolderPlan, modelGroups: FolderGroup[]): FolderGroup[] {
  const used = new Set<string>();
  for (const group of modelGroups) {
    for (const companion of group.companions) used.add(companion.sourcePath.toLowerCase());
  }
  return plan.usable
    .filter(entry => {
      const ext = extension(entry.path);
      if (!IMAGE_EXTENSIONS.has(ext) && !AUDIO_EXTENSIONS.has(ext)) return false;
      return !used.has(entry.path.toLowerCase());
    })
    .map(makeGroup)
    .sort((a, b) => comparePaths(a.path, b.path));
}

export function candidateCompanions(plan: FolderPlan, group: FolderGroup): { path: string; entry: FolderEntry }[] {
  if (!MODEL_EXTENSIONS.has(group.kind)) return [];
  const dir = dirname(group.path);
  const prefixLower = dir ? (dir + '/').toLowerCase() : '';
  const candidates: { path: string; entry: FolderEntry }[] = [];
  for (const entry of plan.usable) {
    const ext = extension(entry.path);
    const allowed = group.kind === 'obj' ? IMAGE_EXTENSIONS.has(ext) || ext === 'mtl' : IMAGE_EXTENSIONS.has(ext);
    if (!allowed) continue;
    if (dir && !entry.path.toLowerCase().startsWith(prefixLower)) continue;
    if (dir && entry.path.length <= dir.length + 1) continue;
    const rel = dir ? entry.path.slice(dir.length + 1) : entry.path;
    if (group.companions.some(companion => companion.sourcePath.toLowerCase() === entry.path.toLowerCase() || companion.path.toLowerCase() === rel.toLowerCase())) continue;
    candidates.push({ path: rel, entry });
  }
  return candidates.sort((a, b) => comparePaths(a.path, b.path));
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MiB';
}

export function assetFileEntries(plan: FolderPlan): FolderEntry[] {
  return plan.usable.filter(entry => ASSET_EXTENSIONS.has(extension(entry.path)));
}
