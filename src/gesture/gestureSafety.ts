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
 *  - structural safety declaration: [data-gesture-safety="deny"]
 *    or a denied [data-gesture-action] kind (approve / pay /
 *    delete / publish / submit / ...). Display text is NEVER
 *    consulted (2026-12-22 fix): a safe control whose caption
 *    mentions 送信 stays operable, and renaming a dangerous
 *    control cannot make it operable -- only the developer's
 *    structural declaration decides.
 */
/** @deprecated Display-text matching was removed from the
 * safety decision (2026-12-22). Kept only so stale imports fail
 * loudly in review, not for gating. */
export const GESTURE_SAFETY_LABEL_RE = /(?!)/;

/** Structural action kinds a developer may declare via
 * data-gesture-action. Denied kinds are never gesture-operable
 * even when marked allowed; unknown kinds fail closed. When the
 * attribute is absent, the explicit allow/target marking itself
 * is the developer declaration (existing markup). */
export const GESTURE_SAFE_ACTIONS = new Set([
  'navigate', 'open', 'close', 'select', 'toggle', 'scroll',
  'reorder', 'focus', 'undo', 'retry', 'play', 'pause-media', 'copy',
]);
export const GESTURE_DENIED_ACTIONS = new Set([
  'approve', 'confirm', 'publish', 'submit', 'send', 'delete',
  'purchase', 'pay', 'checkout', 'register', 'apply', 'transfer',
  'cancel-contract', 'withdraw', 'order', 'contract',
]);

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
  if ((element.getAttribute('data-gesture-safety') ?? '').toLowerCase() === 'deny') return false;
  const action = (element.getAttribute('data-gesture-action') ?? '').toLowerCase();
  if (action !== '' && !GESTURE_SAFE_ACTIONS.has(action)) return false;
  return true;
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
