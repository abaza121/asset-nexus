import { ApiError, type Annotation, type Asset } from '../../api/client';
import { hasDraft } from '../annotations/annotationDrafts';
import { shouldReuseIntentKey } from './assetLifecycle';
import { BulkDefinitiveError, type BulkTask } from './bulkRunner';
import { abortError } from './queueUtils';

export type TagMode = 'add' | 'remove';

export interface TagApi {
  asset(id: string, signal: AbortSignal): Promise<Asset>;
  annotations(id: string, signal: AbortSignal): Promise<Annotation>;
  saveAnnotation(
    id: string,
    payload: { assetRevision: string; expectedVersion: number; tags: string[]; description: string },
    key: string,
  ): Promise<Annotation>;
}

export interface TagTaskOptions {
  mode: TagMode;
  tags: string[];
  hasDraft?: (assetId: string) => boolean;
}

export interface TagNormalization {
  tags?: string[];
  error?: string;
}

export type TagChange = { status: 'changed'; tags: string[] } | { status: 'skipped'; reason: string };

function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}

function collapseWhitespace(value: string): string {
  return value
    .trim()
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .join(' ');
}

export function parseTagInput(input: string): string[] {
  return input.trim() === '' ? [] : input.split(',');
}

export function normalizeTagList(rawTags: string[]): TagNormalization {
  if (rawTags.length > 32) return { error: 'At most 32 tags are allowed.' };
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawTags) {
    if (hasControlCharacter(raw)) return { error: 'Tags cannot contain control characters.' };
    const normalized = collapseWhitespace(raw.normalize('NFKC'));
    if (normalized === '' || [...normalized].length > 64) return { error: 'Each tag must be 1 to 64 characters after normalisation.' };
    const key = normalized.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      tags.push(normalized);
    }
  }
  return { tags };
}

export function computeTagChange(existing: string[], requested: string[], mode: TagMode): TagChange {
  if (mode === 'add') {
    const seen = new Set(existing.map(tag => tag.toLowerCase()));
    const next = [...existing];
    let added = 0;
    for (const tag of requested) {
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      next.push(tag);
      added++;
    }
    if (added === 0) return { status: 'skipped', reason: 'Nothing would change.' };
    if (next.length > 32) return { status: 'skipped', reason: 'Adding these tags would exceed the 32-tag limit.' };
    return { status: 'changed', tags: next };
  }
  const removeKeys = new Set(requested.map(tag => tag.toLowerCase()));
  const next = existing.filter(tag => !removeKeys.has(tag.toLowerCase()));
  if (next.length === existing.length) return { status: 'skipped', reason: 'Nothing would change; none of these tags are present.' };
  return { status: 'changed', tags: next };
}

export function createTagTask(api: TagApi, options: TagTaskOptions): BulkTask {
  const draftCheck = options.hasDraft ?? hasDraft;
  return async (item, context) => {
    const signal = context.signal;
    let asset: Asset;
    try {
      asset = await api.asset(item.id, signal);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { status: 'skipped', reason: 'Asset was deleted or no longer exists.' };
      if (error instanceof BulkDefinitiveError) throw error;
      if (shouldReuseIntentKey(error)) throw error;
      throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the asset.');
    }
    if (!asset.available) return { status: 'skipped', reason: 'Asset is unavailable.' };
    if (draftCheck(asset.id)) return { status: 'skipped', reason: 'This browser has an unsaved annotation draft for this asset.' };
    let annotation: Annotation;
    try {
      annotation = await api.annotations(asset.id, signal);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return { status: 'skipped', reason: 'Asset was deleted or no longer exists.' };
      if (error instanceof BulkDefinitiveError) throw error;
      if (shouldReuseIntentKey(error)) throw error;
      throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not read the annotation.');
    }
    if (annotation.stale || annotation.assetRevision !== asset.revision) {
      return { status: 'skipped', reason: 'Annotation is stale for the current asset revision.' };
    }
    const change = computeTagChange(annotation.tags, options.tags, options.mode);
    if (change.status === 'skipped') {
      if (context.attempt > 1 && change.reason.startsWith('Nothing would change')) {
        const lower = (value: string) => value.toLowerCase();
        if (options.mode === 'add') {
          const allPresent = options.tags.every(tag => annotation.tags.some(existing => lower(existing) === lower(tag)));
          if (allPresent) {
            return { status: 'succeeded', reason: 'Tags were already in place on retry; the earlier uncertain attempt was applied.' };
          }
        } else {
          const allAbsent = options.tags.every(tag => !annotation.tags.some(existing => lower(existing) === lower(tag)));
          if (allAbsent) {
            return { status: 'succeeded', reason: 'Tags were already removed on retry; the earlier uncertain attempt was applied.' };
          }
        }
      }
      return { status: 'skipped', reason: change.reason };
    }
    if (context.signal.aborted) throw abortError();
    try {
      await context.commit(() =>
        api.saveAnnotation(
          asset.id,
          {
            assetRevision: asset.revision,
            expectedVersion: annotation.version,
            tags: change.tags,
            description: annotation.description,
          },
          context.key,
        ),
      );
    } catch (error) {
      if (error instanceof BulkDefinitiveError) throw error;
      if (shouldReuseIntentKey(error)) throw error;
      if (error instanceof ApiError && error.status === 409) {
        throw new BulkDefinitiveError('Version conflict: the annotation or asset changed elsewhere; nothing was overwritten.');
      }
      throw new BulkDefinitiveError(error instanceof Error ? error.message : 'Could not save the annotation.');
    }
    return { status: 'succeeded', reason: options.mode === 'add' ? 'Tags added.' : 'Tags removed.' };
  };
}
