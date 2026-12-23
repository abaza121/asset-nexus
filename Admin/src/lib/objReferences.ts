// Shared OBJ/MTL token and reference rules used by folder planning and the browser viewer.
// Tokenization, comments, quoted names and texture options must stay identical in both places.
export const MAX_MATERIAL_BYTES = 2 * 1024 * 1024;
export const MAX_LINE_BYTES = 64 * 1024;
export const MAX_PATH_CHARS = 512;

export function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

export function validPathComponent(part: string): boolean {
  if (!part || part === '.' || part === '..' || part.endsWith('.') || part.endsWith(' ')) return false;
  for (const ch of part) {
    if (hasControlCharacter(ch) || '<>:"|?*'.includes(ch)) return false;
  }
  const stem = (part.split('.')[0] ?? part).replace(/ +$/u, '').toUpperCase();
  if (['CON', 'PRN', 'AUX', 'NUL'].includes(stem)) return false;
  if ((stem.startsWith('COM') || stem.startsWith('LPT')) && stem.length === 4 && '123456789¹²³'.includes(stem[3])) return false;
  return true;
}

export function isValidRelativePath(path: string): boolean {
  if (!path || path.includes('\\') || path.startsWith('/') || hasControlCharacter(path)) return false;
  return path.split('/').every(validPathComponent);
}

export function tokenize(text: string): string[] {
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

export function parseNumber(value: string): number | undefined {
  if (!/^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?$/.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export interface TextureReferenceOptions {
  scale: [number, number];
  offset: [number, number];
  clamp?: boolean;
  warnings: string[];
}

const ONE_ARG_OPTIONS = new Set(['-blendu', '-blendv', '-cc', '-clamp', '-imfchan', '-type', '-bm', '-boost', '-texres']);
const NUMERIC_ONE_ARG_OPTIONS = new Set(['-bm', '-boost', '-texres']);
const NUMERIC_TWO_ARG_OPTIONS = new Set(['-mm']);
const SUPPORTED_TEXTURE_OPTIONS = new Set(['-s', '-o', '-clamp']);

/**
 * Parses a texture directive line's tokens (including the directive at index 0).
 * Strict mode keeps the importer/planner's rejection rules; tolerant mode is used
 * by the viewer, which ignores unsupported options and reports warnings instead.
 */
export function parseTextureReference(tokens: string[], tolerant = false): TextureReferenceOptions & { reference?: string } {
  const result: TextureReferenceOptions & { reference?: string } = {
    scale: [1, 1],
    offset: [0, 0],
    warnings: [],
  };
  if (tokens.length === 0) {
    if (tolerant) {
      result.warnings.push('Missing texture reference.');
      return result;
    }
    throw new Error('Ambiguous texture reference.');
  }
  let index = 1;
  while (index < tokens.length && tokens[index].startsWith('-')) {
    const option = tokens[index];
    index++;
    if (option === '-o' || option === '-s' || option === '-t') {
      const values: number[] = [];
      while (index < tokens.length && values.length < 3) {
        const value = parseNumber(tokens[index]);
        if (value === undefined) break;
        values.push(value);
        index++;
      }
      if (values.length === 0) {
        if (tolerant) {
          result.warnings.push(`Missing numeric option values for ${option}; ignored.`);
          continue;
        }
        throw new Error('Missing numeric option values: ' + option);
      }
      if (tolerant) {
        if (option === '-t') {
          result.warnings.push('Unsupported texture option "-t"; ignored.');
        } else if (option === '-s') {
          result.scale = [values[0] ?? 1, values[1] ?? 1];
        } else {
          result.offset = [values[0] ?? 0, values[1] ?? 0];
        }
      } else if (option === '-s') {
        result.scale = [values[0] ?? 1, values[1] ?? 1];
      } else if (option === '-o') {
        result.offset = [values[0] ?? 0, values[1] ?? 0];
      }
      continue;
    }
    const count = NUMERIC_TWO_ARG_OPTIONS.has(option) ? 2 : ONE_ARG_OPTIONS.has(option) ? 1 : 0;
    if (!tolerant) {
      if (count === 0 || index + count >= tokens.length) {
        throw new Error('Unsupported or incomplete texture option: ' + option);
      }
      if (NUMERIC_ONE_ARG_OPTIONS.has(option) || NUMERIC_TWO_ARG_OPTIONS.has(option)) {
        for (const value of tokens.slice(index, index + count)) {
          if (parseNumber(value) === undefined) throw new Error('Invalid numeric texture option: ' + option);
        }
      }
      if (option === '-clamp') {
        const value = tokens[index]?.toLowerCase();
        if (value === 'on' || value === '1' || value === 'true') result.clamp = true;
        else if (value === 'off' || value === '0' || value === 'false') result.clamp = false;
      }
      index += count;
      continue;
    }
    if (option === '-clamp') {
      const value = tokens[index]?.toLowerCase();
      if (index < tokens.length && (value === 'on' || value === 'off' || value === '1' || value === '0' || value === 'true' || value === 'false')) {
        result.clamp = value === 'on' || value === '1' || value === 'true';
        index++;
      } else {
        result.warnings.push('Missing value for texture option "-clamp"; ignored.');
      }
      continue;
    }
    if (!SUPPORTED_TEXTURE_OPTIONS.has(option) && count > 0) {
      if (index + count >= tokens.length) {
        result.warnings.push(`Incomplete texture option "${option}"; ignored.`);
        return result;
      }
      result.warnings.push(`Unsupported texture option "${option}"; ignored.`);
      index += count;
      continue;
    }
    // Unknown option: consume one argument only when that still leaves a filename,
    // so an ignored option can never turn its argument into a guessed texture path.
    result.warnings.push(`Unsupported texture option "${option}"; ignored.`);
    if (index + 1 < tokens.length) index += 1;
    else return result;
  }
  if (tokens.length === 0 || index + 1 !== tokens.length || tokens[index] === '') {
    if (tolerant) {
      result.warnings.push('Ambiguous texture reference.');
      return result;
    }
    throw new Error('Ambiguous texture reference.');
  }
  result.reference = tokens[index];
  return result;
}

export function textureReference(tokens: string[]): string {
  const parsed = parseTextureReference(tokens, false);
  return parsed.reference!;
}

export function resolveReference(reference: string, baseParts: string[]): { relPath: string } | { error: string } {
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
    if (!validPathComponent(part)) return { error: 'Unsafe path component in reference: ' + reference };
    parts.push(part);
  }
  if (parts.length === 0) return { error: 'Invalid reference: ' + reference };
  return { relPath: parts.join('/') };
}
