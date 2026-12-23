/**
 * In-memory session form draft store (QoL #22).
 *
 * Keeps unsent form drafts across tab switches within the current session
 * without persisting sensitive draft inputs to disk.
 */

const drafts = new Map<string, Record<string, unknown>>();

export function saveFormDraft(key: string, values: Record<string, unknown>): void {
  drafts.set(key, { ...values });
}

export function loadFormDraft(key: string): Record<string, unknown> | null {
  const found = drafts.get(key);
  return found ? { ...found } : null;
}

export function clearFormDraft(key: string): void {
  drafts.delete(key);
}

export function clearAllFormDrafts(): void {
  drafts.clear();
}
