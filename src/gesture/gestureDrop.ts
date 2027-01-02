/**
 * App-side handling for `orin-gesture-drop` (2026-12-15).
 *
 * GestureControl dispatches a drop with stable target ids taken
 * from `data-gesture-target="<kind>:<key>"` markup (history item,
 * news card, remaining-request row, sidebar destination, ...).
 * Lists opt in by listening through useGestureListOrder; a drop
 * whose source and target share a kind reorders that list (the
 * source moves to just before the target), persists the order on
 * this device only, and `orin-gesture-drop-undo` restores the
 * order from before the last move. Cross-kind drops (e.g. onto a
 * sidebar destination) are not list moves and are ignored here —
 * no folder entity exists in the app yet, so nothing is silently
 * filed away. Mouse/touch paths are untouched.
 */

export interface GestureDropDetail {
  sourceId: string;
  targetId: string;
}

/** Accepts both the drop detail ({sourceTargetId, targetId}) and
 *  the undo detail ({sourceId, targetId}) GestureControl sends. */
export function parseGestureDropDetail(detail: unknown): GestureDropDetail | null {
  if (!detail || typeof detail !== 'object') return null;
  const record = detail as Record<string, unknown>;
  const sourceId = typeof record.sourceTargetId === 'string'
    ? record.sourceTargetId
    : typeof record.sourceId === 'string' ? record.sourceId : null;
  const targetId = typeof record.targetId === 'string' ? record.targetId : null;
  if (!sourceId || !targetId || sourceId === 'none' || targetId === 'none') return null;
  return { sourceId, targetId };
}

export function splitGestureTargetId(id: string): { kind: string; key: string } | null {
  const at = id.indexOf(':');
  if (at <= 0 || at === id.length - 1) return null;
  return { kind: id.slice(0, at), key: id.slice(at + 1) };
}

/** Move `sourceKey` to just before `targetKey`. Returns null when
 *  the move is a no-op (same item, unknown id, already there). */
export function reorderByGestureDrop(
  ids: readonly string[],
  sourceKey: string,
  targetKey: string,
): string[] | null {
  if (sourceKey === targetKey) return null;
  const from = ids.indexOf(sourceKey);
  const to = ids.indexOf(targetKey);
  if (from < 0 || to < 0) return null;
  if (from === to - 1) return null; // already immediately before target
  const next = ids.filter((id) => id !== sourceKey);
  next.splice(next.indexOf(targetKey), 0, sourceKey);
  return next;
}

/** Apply a saved order to the current ids: saved ids that still
 *  exist first (in saved order), then any new ids in their
 *  original order. Stale saved ids are dropped. */
export function applyGestureOrder(ids: readonly string[], order: readonly string[]): string[] {
  const present = new Set(ids);
  const head = order.filter((id) => present.has(id));
  const seen = new Set(head);
  return [...head, ...ids.filter((id) => !seen.has(id))];
}

export function gestureOrderStorageKey(kind: string): string {
  return `origin-gesture-order:${kind}`;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadGestureOrder(kind: string, storage: StorageLike | null = defaultStorage()): string[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(gestureOrderStorageKey(kind));
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function saveGestureOrder(
  kind: string,
  order: readonly string[],
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    if (order.length === 0) storage.removeItem(gestureOrderStorageKey(kind));
    else storage.setItem(gestureOrderStorageKey(kind), JSON.stringify(order));
  } catch {
    // Order persistence is best-effort; the in-memory move stands.
  }
}
