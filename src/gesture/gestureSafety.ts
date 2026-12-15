/**
 * Gesture safety allowlist (integration candidate, 2026-12-15).
 *
 * Default-deny for the gesture path only: an element is operable
 * by gesture only when it is an explicitly allowed kind AND not
 * a safety action. Normal mouse/touch/keyboard paths are not
 * touched (no pointer-events changes, no disabling).
 *
 * Allowed kinds:
 *  - [data-gesture-allow] / [data-gesture-target] (folder, card,
 *    history item, etc. — mark these in markup)
 *  - button[type="button"], a[href], [role="button"],
 *    [role="link"], [role="tab"], [role="menuitem"]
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
  '[data-gesture-allow],[data-gesture-target],button,a[href],[role="button"],[role="link"],[role="tab"],[role="menuitem"]';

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

/** True when the element under the cursor is a safety target:
 *  the state machine must receive safety=true so no down/click/
 *  grab/drop can fire on it, and it never becomes a snap
 *  candidate. */
export function isGestureSafetyTarget(element: ElementLike | null): boolean {
  if (!element) return false;
  if (element.closest('[data-gesture-exclude]')) return true;
  const target = element.closest(GESTURE_ALLOWED_SELECTOR) as ElementLike | null;
  if (!target) return false;
  return !gestureTargetAllowed(target);
}
