import { useEffect, useMemo, useRef, useState } from 'react';
import {
  applyGestureOrder,
  loadGestureOrder,
  parseGestureDropDetail,
  reorderByGestureDrop,
  saveGestureOrder,
  splitGestureTargetId,
} from './gestureDrop';

/**
 * List-side receiver for gesture drag-and-drop.
 *
 * `kind` must match the `data-gesture-target="<kind>:<key>"`
 * prefix used in markup. Returns the ids in display order: the
 * saved order (this device only) applied over the caller's ids,
 * updated live when an `orin-gesture-drop` moves an item of this
 * kind onto another item of the same kind.
 * `orin-gesture-drop-undo` restores the order from before the
 * last move of this kind (one level, matching the Undo button
 * GestureControl shows after a drop).
 */
export function useGestureListOrder(kind: string, ids: readonly string[]): string[] {
  const [order, setOrder] = useState<string[]>(() => loadGestureOrder(kind));
  const previousRef = useRef<string[] | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const orderRef = useRef(order);
  orderRef.current = order;

  useEffect(() => {
    const onDrop = (event: Event) => {
      const detail = parseGestureDropDetail((event as CustomEvent).detail);
      if (!detail) return;
      const source = splitGestureTargetId(detail.sourceId);
      const target = splitGestureTargetId(detail.targetId);
      if (!source || !target || source.kind !== kind || target.kind !== kind) return;
      const current = applyGestureOrder(idsRef.current, orderRef.current);
      const next = reorderByGestureDrop(current, source.key, target.key);
      if (!next) return;
      previousRef.current = orderRef.current;
      // Mark synchronously so GestureControl only offers Undo
      // for drops that actually reordered a list.
      (event as CustomEvent).detail.handled = true;
      setOrder(next);
      saveGestureOrder(kind, next);
    };
    const onUndo = (event: Event) => {
      const detail = parseGestureDropDetail((event as CustomEvent).detail);
      const source = detail ? splitGestureTargetId(detail.sourceId) : null;
      if (!source || source.kind !== kind) return;
      if (previousRef.current === null) return;
      const restored = previousRef.current;
      previousRef.current = null;
      setOrder(restored);
      saveGestureOrder(kind, restored);
    };
    window.addEventListener('orin-gesture-drop', onDrop);
    window.addEventListener('orin-gesture-drop-undo', onUndo);
    return () => {
      window.removeEventListener('orin-gesture-drop', onDrop);
      window.removeEventListener('orin-gesture-drop-undo', onUndo);
    };
  }, [kind]);

  const idsKey = ids.join('\u0000');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => applyGestureOrder(ids, order), [idsKey, order]);
}
