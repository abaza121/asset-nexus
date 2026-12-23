export type AnnotationDraft = { tags: string; description: string; version: number; revision: string };

export const drafts = new Map<string, AnnotationDraft>();
export function clearDrafts() { drafts.clear(); }
export function hasDrafts() { return drafts.size > 0; }
export function discardDraft(id: string) { drafts.delete(id); }
export function hasDraft(id: string) { return drafts.has(id); }
