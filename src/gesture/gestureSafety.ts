/**
 * Gesture safety allowlist (integration candidate, 2026-12-15).
 *
 * Default-deny for the gesture path only: an element is operable
 * by gesture only when it is an explicitly allowed kind AND not
 * a safety action. Normal mouse/touch/keyboard paths are not
 * touched (no pointer-events changes, no disabling).
 *
 * Allowed kinds (external audit 2026-12-15, explicit-attribute
 * only): [data-gesture-allow] / [data-gesture-target] marked in
 * markup. A plain button/link/role is NOT gesture-operable
 * until a developer explicitly marks it safe; unmarked controls
 * are default-denied on the gesture path.
 * Always denied (even if marked allowed):
 *  - [data-gesture-exclude] ancestor, disabled / aria-disabled
 *  - submit buttons, form submission controls
 *  - labels reading as approval / payment / deletion etc.
 *    (expanded from the current denylist; this is a second
 *    layer behind the kind allowlist, not the only gate)
 */
export const GESTURE_SAFETY_LABEL_RE =
  /承認|許可|確定|公開|送信|削除|購入|決済|支払|申請|登録|振込|送金|解約|退会|課金|注文|契約|保存して公開|approve|confirm|publish|submit|delete|purchase|pay|checkout/i;

export const GESTURE_ALLOWED_SELECTOR =
  '[data-gesture-allow],[data-gesture-target]';
/** Interactive kinds used only to recognise a safety target:
 *  an unmarked interactive element under the cursor reports
 *  safety=true so the machine never downs on it. */
export const GESTURE_INTERACTIVE_SELECTOR =
  'button,a[href],[role="button"],[role="link"],[role="tab"],[role="menuitem"],input,select,textarea';

interface ElementLike {
  closest(selector: string): unknown;
  getAttribute(name: string): string | null;
  textContent: string | null;
  tagName?: string;
}

export function resolveGestureTarget(element: ElementLike | null): ElementLike | null {
  if (!element) return null;
  const target = element.closest(GESTURE_ALLOWED_SELECTOR) as ElementLike | null;
  return target && gestureTargetAllowed(target) ? target : null;
}

export function gestureTargetAllowed(element: ElementLike | null): boolean {
  if (!element) return false;
  if (element.closest('[data-gesture-exclude]')) return false;
  if (!element.closest(GESTURE_ALLOWED_SELECTOR)) return false;
  if (element.getAttribute('disabled') !== null) return false;
  if (element.getAttribute('aria-disabled') === 'true') return false;
  const type = (element.getAttribute('type') ?? '').toLowerCase();
  if (type === 'submit' || type === 'reset') return false;
  // Plain <button> inside a form defaults to submit: deny.
  if (type === '' && element.tagName?.toLowerCase() === 'button' && element.closest('form')) return false;
  const label = `${element.textContent ?? ''} ${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('title') ?? ''}`;
  return !GESTURE_SAFETY_LABEL_RE.test(label);
}

/** Zoomable kinds for two-hand expand/shrink (P1). A SEPARATE mark
 *  (data-gesture-zoom="image|panel|card") on purpose: it must NOT
 *  join GESTURE_ALLOWED_SELECTOR, or marking an image zoomable
 *  would silently make it click/grab-operable. Zoom permission
 *  never grants click permission, and the safety label / exclude
 *  checks still apply. */
export type GestureZoomKind = 'image' | 'panel' | 'card';
const GESTURE_ZOOM_KINDS: readonly string[] = ['image', 'panel', 'card'];

export function resolveGestureZoomTarget(element: ElementLike | null): ElementLike | null {
  if (!element) return null;
  const marked = element.closest('[data-gesture-zoom]') as ElementLike | null;
  return marked && gestureZoomKind(marked) ? marked : null;
}

export function gestureZoomKind(element: ElementLike | null): GestureZoomKind | null {
  if (!element) return null;
  const marked = element.closest('[data-gesture-zoom]') as ElementLike | null;
  if (!marked) return null;
  if (marked.closest('[data-gesture-exclude]')) return null;
  const kind = marked.getAttribute('data-gesture-zoom');
  if (!kind || !GESTURE_ZOOM_KINDS.includes(kind)) return null;
  const label = `${marked.textContent ?? ''} ${marked.getAttribute('aria-label') ?? ''} ${marked.getAttribute('title') ?? ''}`;
  if (GESTURE_SAFETY_LABEL_RE.test(label)) return null;
  return kind as GestureZoomKind;
}

/** True when the element under the cursor is a safety target:
 *  the state machine must receive safety=true so no down/click/
 *  grab/drop can fire on it, and it never becomes a snap
 *  candidate. */
export function isGestureSafetyTarget(element: ElementLike | null): boolean {
  if (!element) return false;
  if (element.closest('[data-gesture-exclude]')) return true;
  const marked = element.closest(GESTURE_ALLOWED_SELECTOR) as ElementLike | null;
  if (marked) return !gestureTargetAllowed(marked);
  // Unmarked interactive element: default-deny = safety target.
  return element.closest(GESTURE_INTERACTIVE_SELECTOR) !== null;
}
