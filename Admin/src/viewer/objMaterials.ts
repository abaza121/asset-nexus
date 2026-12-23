import {
  MAX_LINE_BYTES,
  MAX_MATERIAL_BYTES,
  MAX_PATH_CHARS,
  parseNumber,
  parseTextureReference,
  resolveReference,
  tokenize,
} from '../lib/objReferences';

export const MAX_OBJ_FILES = 64;
export const MAX_OBJ_COMPANIONS = MAX_OBJ_FILES - 1;
export const DEFAULT_MATERIAL_ROUGHNESS = 0.8;

export interface ObjTextureReference {
  path: string;
  scale: [number, number];
  offset: [number, number];
  clamp?: boolean;
}

export interface ParsedObjMaterial {
  name: string;
  kd?: [number, number, number];
  mapKdNamed?: boolean;
  mapKd?: ObjTextureReference;
  opacity?: number;
  alphaMap?: ObjTextureReference;
  normalMap?: ObjTextureReference;
  bumpMap?: ObjTextureReference;
  ke?: [number, number, number];
  mapKe?: ObjTextureReference;
  roughness?: number;
}

export interface MtlParseResult {
  materials: Map<string, ParsedObjMaterial>;
  warnings: string[];
  incomplete: boolean;
}

export interface ObjMtllibScan {
  hasMtllib: boolean;
  references: string[];
  warnings: string[];
  incomplete: boolean;
}

export type CompanionResolver<T extends { path: string }> = (reference: string, baseParts: string[]) => { item?: T; error?: string };

/** Resolve a reference exactly against declared companion paths (case-sensitive, no basename guessing). */
export function resolveExactCompanion<T extends { path: string }>(
  reference: string,
  baseParts: string[],
  byPath: ReadonlyMap<string, T>,
  boundaryParts: string[] = [],
): { item?: T; error?: string } {
  const resolved = resolveReference(reference, baseParts);
  if ('error' in resolved) return { error: resolved.error };
  if (boundaryParts.length > 0) {
    const prefix = boundaryParts.join('/');
    if (resolved.relPath !== prefix && !resolved.relPath.startsWith(prefix + '/')) {
      return { error: 'Reference escapes the model directory: ' + reference };
    }
  }
  if (resolved.relPath.length > MAX_PATH_CHARS) return { error: `Reference exceeds ${MAX_PATH_CHARS} characters: ${reference}` };
  const item = byPath.get(resolved.relPath);
  if (!item) return { error: `Reference is not a declared companion: ${reference}` };
  return { item };
}

export function buildCompanionPathMap<T extends { path: string }>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) {
    if (!map.has(item.path)) map.set(item.path, item);
  }
  return map;
}

export function decodeBoundedLines(bytes: Uint8Array, maxBytes?: number): { lines?: string[]; problem?: string } {
  if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
    return { problem: maxBytes === MAX_MATERIAL_BYTES ? 'Material library exceeds 2 MiB.' : `File exceeds ${maxBytes} bytes.` };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { problem: 'OBJ/MTL is not valid UTF-8.' };
  }
  if (text.startsWith('\uFEFF')) text = text.slice(1);
  const encoder = new TextEncoder();
  const lines: string[] = [];
  const cheapLimit = Math.floor(MAX_LINE_BYTES / 3);
  for (const raw of text.split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    // A UTF-16 code unit encodes to at most 3 UTF-8 bytes; only lines above this
    // length need an actual encode to decide whether they exceed 64 KiB.
    if (line.length > cheapLimit && encoder.encode(line).length > MAX_LINE_BYTES) {
      return { problem: 'OBJ/MTL line exceeds 64 KiB.' };
    }
    lines.push(line);
  }
  return { lines };
}

/**
 * Decodes OBJ bytes for geometry display without creating a lines array, joining the text or
 * encoding every line again. The returned strict problem describes why material references were
 * not read (non-UTF-8 or a >64 KiB line); geometry is still decoded leniently for OBJLoader.
 */
export function decodeObjForViewer(bytes: Uint8Array): { text: string; problem?: string } {
  let lineStart = 0;
  let tooLong = false;
  for (;;) {
    const newline = bytes.indexOf(10, lineStart);
    const end = newline < 0 ? bytes.length : newline;
    let length = end - lineStart;
    if (length > 0 && bytes[end - 1] === 13) length--;
    if (length > MAX_LINE_BYTES) {
      tooLong = true;
      break;
    }
    if (newline < 0) break;
    lineStart = newline + 1;
  }
  if (tooLong) {
    return {
      text: new TextDecoder('utf-8').decode(bytes),
      problem: 'OBJ line exceeds 64 KiB; materials were not loaded and the geometry is shown neutrally.',
    };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  } catch {
    return {
      text: new TextDecoder('utf-8').decode(bytes),
      problem: 'OBJ is not valid UTF-8; materials were not loaded and the geometry is shown neutrally.',
    };
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function parseColor(tokens: string[]): [number, number, number] | 'invalid' {
  if (tokens.length < 4) return 'invalid';
  const values = tokens.slice(1, 4).map(parseNumber);
  if (values.some(value => value === undefined)) return 'invalid';
  return [clamp01(values[0]!), clamp01(values[1]!), clamp01(values[2]!)];
}

export function scanObjMaterialLibraries(objText: string): ObjMtllibScan {
  const references: string[] = [];
  const warnings: string[] = [];
  let hasMtllib = false;
  let incomplete = false;
  // Scan only mtllib lines instead of splitting a potentially huge OBJ into a lines array.
  if (!objText.includes('mtllib')) return { hasMtllib, references, warnings, incomplete };
  const pattern = /^[ \t]*mtllib(?=[ \t\r]|$)/gm;
  for (let match = pattern.exec(objText); match; match = pattern.exec(objText)) {
    hasMtllib = true;
    const lineEndIndex = objText.indexOf('\n', match.index);
    const lineEnd = lineEndIndex < 0 ? objText.length : lineEndIndex;
    let line = objText.slice(match.index, lineEnd);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    const trimmed = line.trimStart();
    let tokens: string[];
    try {
      tokens = tokenize(trimmed);
    } catch (error) {
      warnings.push('Invalid OBJ mtllib line: ' + (error instanceof Error ? error.message : 'invalid tokens.'));
      incomplete = true;
      continue;
    }
    if (tokens.length === 1) {
      warnings.push('Empty mtllib reference.');
      incomplete = true;
      continue;
    }
    for (const reference of tokens.slice(1)) references.push(reference);
  }
  return { hasMtllib, references, warnings, incomplete };
}

export function resolveObjMaterialLibraries(
  scan: ObjMtllibScan,
  modelBaseParts: string[],
  companions: readonly { path: string }[],
): { paths: string[]; warnings: string[]; incomplete: boolean } {
  const byPath = buildCompanionPathMap(companions);
  const resolved = resolveObjMaterialLibrariesWithResolver(scan, modelBaseParts, (reference, baseParts) => resolveExactCompanion(reference, baseParts, byPath));
  return { paths: resolved.paths, warnings: resolved.warnings, incomplete: resolved.incomplete };
}

export function resolveObjMaterialLibrariesWithResolver<T extends { path: string }>(
  scan: ObjMtllibScan,
  modelBaseParts: string[],
  resolver: CompanionResolver<T>,
): { paths: string[]; warnings: string[]; incomplete: boolean; items: T[] } {
  const paths: string[] = [];
  const items: T[] = [];
  const warnings = [...scan.warnings];
  let incomplete = scan.incomplete;
  for (const reference of scan.references) {
    const resolved = resolver(reference, modelBaseParts);
    if (!resolved.item) {
      warnings.push(resolved.error ?? `Material library is missing: ${reference}`);
      incomplete = true;
      continue;
    }
    const extension = resolved.item.path.split('/').pop()?.split('.').pop()?.toLowerCase() ?? '';
    if (extension !== 'mtl') {
      warnings.push(`Unsupported material library (expected .mtl): ${reference}`);
      incomplete = true;
      continue;
    }
    if (!paths.includes(resolved.item.path)) {
      paths.push(resolved.item.path);
      items.push(resolved.item);
    }
  }
  return { paths, warnings, incomplete, items };
}

export function parseMtl(
  text: string,
  mtlBaseParts: string[],
  resolveTexture: (reference: string, baseParts: string[]) => { path?: string; error?: string },
): MtlParseResult {
  const materials = new Map<string, ParsedObjMaterial>();
  const warnings: string[] = [];
  let incomplete = false;
  let current: ParsedObjMaterial | undefined;
  const addWarning = (warning: string) => {
    if (!warnings.includes(warning)) warnings.push(warning);
  };
  const baseParts = mtlBaseParts.slice();

  for (const rawLine of text.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    let tokens: string[];
    try {
      tokens = tokenize(trimmed);
    } catch (error) {
      addWarning('Invalid MTL line: ' + (error instanceof Error ? error.message : 'invalid tokens.'));
      incomplete = true;
      continue;
    }
    if (tokens.length === 0) continue;
    const directive = tokens[0];
    const lower = directive.toLowerCase();
    if (lower === 'newmtl') {
      const name = tokens.slice(1).join(' ').trim();
      if (!name) {
        addWarning('MTL newmtl has no material name.');
        incomplete = true;
        current = undefined;
        continue;
      }
      current = { name };
      materials.set(name, current);
      continue;
    }
    if (!current) continue;
    if (lower === 'kd' || lower === 'ke') {
      const color = parseColor(tokens);
      if (color === 'invalid') {
        addWarning(`Invalid ${directive} value for material "${current.name}"; ignored.`);
        continue;
      }
      if (lower === 'kd') current.kd = color;
      else current.ke = color;
      continue;
    }
    if (lower === 'd' || lower === 'tr') {
      let offset = 1;
      if (lower === 'd' && tokens[1]?.toLowerCase() === '-halo') {
        addWarning(`Unsupported "d" option "-halo" for material "${current.name}"; ignored.`);
        offset = 2;
      }
      const value = parseNumber(tokens[offset] ?? '');
      if (value === undefined) {
        addWarning(`Invalid ${directive} value for material "${current.name}"; ignored.`);
        continue;
      }
      current.opacity = clamp01(lower === 'd' ? value : 1 - value);
      continue;
    }
    if (lower === 'ns') {
      const value = parseNumber(tokens[1] ?? '');
      if (value === undefined || value < 0) {
        addWarning(`Invalid Ns value for material "${current.name}"; ignored.`);
        continue;
      }
      // Common Phong exponent to roughness approximation; matches simple common viewers.
      current.roughness = Math.min(1, Math.max(0.05, Math.sqrt(2 / (value + 2))));
      continue;
    }
    const textureField =
      lower === 'map_kd' ? 'mapKd'
      : lower === 'map_d' ? 'alphaMap'
      : lower === 'norm' ? 'normalMap'
      : lower === 'map_bump' || lower === 'bump' ? 'bumpMap'
      : lower === 'map_ke' ? 'mapKe'
      : undefined;
    if (textureField) {
      if (textureField === 'mapKd') current.mapKdNamed = true;
      const parsed = parseTextureReference(tokens, true);
      for (const warning of parsed.warnings) addWarning(`${warning.replace(/\.$/, '')} (material "${current.name}").`);
      if (!parsed.reference) {
        addWarning(`Missing texture reference for ${directive} in material "${current.name}".`);
        incomplete = true;
        continue;
      }
      const resolved = resolveTexture(parsed.reference, baseParts);
      if (!resolved.path) {
        addWarning(resolved.error ?? `Texture is missing: ${parsed.reference}`);
        incomplete = true;
        continue;
      }
      current[textureField] = {
        path: resolved.path,
        scale: parsed.scale,
        offset: parsed.offset,
        clamp: parsed.clamp,
      };
      continue;
    }
    if (lower.startsWith('map_') || lower === 'disp' || lower === 'decal' || lower === 'refl') {
      addWarning(`Unsupported MTL texture directive "${directive}" for material "${current.name}"; ignored.`);
    }
  }
  return { materials, warnings, incomplete };
}

/** Reads at most MAX_MATERIAL_BYTES bytes with a 64 KiB per-line UTF-8 limit. */
export function decodeMaterialLibrary(bytes: Uint8Array): { text?: string; problem?: string } {
  const decoded = decodeBoundedLines(bytes, MAX_MATERIAL_BYTES);
  if (decoded.problem) return { problem: decoded.problem };
  return { text: (decoded.lines ?? []).join('\n') };
}
