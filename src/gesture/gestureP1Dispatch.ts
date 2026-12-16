// P1 dispatch decision unit — TS port (2026-12-16, Lane A). Logic unchanged from impl/gestureP1Dispatch.mjs.
// recognizer events
// (たたく air-tap / 払う swipe / 投げる throw / 端寄せ edge-snap /
// 広げる・小さくする scale) -> safe action descriptors for the
// ORIGIN DOM layer. Pure: no DOM access. The caller resolves
// elements and re-validates allowlist/safety immediately before
// dispatching, exactly as GestureControl does for click/drop.
//
// Safety floor (same as production, default-deny):
//  * Nothing acts on a safety target or an unmarked target,
//    except navigation swipe / stop-all which touch no element.
//  * Throw NEVER deletes/dismisses: it only proposes inertia
//    motion of the grabbed, allowed element. Trash-direction
//    throw is a proposal the UI may show; confirming deletion
//    stays with normal input (design safety class B).
//  * Edge-snap only while dragging an allowed element, and
//    only proposes a layout (left/right split, top=full,
//    bottom=minimize-candidate); applying it is caller's UI.
//  * Scale only on explicitly zoomable kinds (image/panel),
//    factor clamped; scale-end commits, cancel restores base.
//  * Practice mode intercepts everything: events advance the
//    practice session and produce NO real action.


import type { ActionEvent } from './gestureActions';
export interface P1TargetInfo { allowed: boolean; safety: boolean; kind?: string | null; id?: string | null }
export interface P1DispatchContext {
  practice?: boolean; target?: P1TargetInfo | null; grabbed?: P1TargetInfo | null;
  dragging?: boolean; baseScale?: number;
}
export interface P1Action { kind: string; [key: string]: unknown }

export const P1_SCALE_MIN = 0.5;
export const P1_SCALE_MAX = 3;
export const P1_THROW_MAX_VEL = 2400;
export const ZOOMABLE_KINDS = Object.freeze(['image', 'panel', 'card']);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const reject = (reason: string, event: ActionEvent): P1Action => ({ kind: 'reject', reason, eventType: event.type });

/**
 * context: {
 *   practice: boolean,
 *   target: { allowed, safety, kind } | null,   // under pointer
 *   grabbed: { allowed, safety, kind, id } | null,
 *   dragging: boolean,
 *   baseScale: number,                          // element scale at scale-start
 * }
 */
export function decideP1Action(event: ActionEvent, context: P1DispatchContext = {}): P1Action {
  if (context.practice) return { kind: 'practice', eventType: event.type };
  const target = context.target ?? null;
  const grabbed = context.grabbed ?? null;

  switch (event.type) {
    case 'air-tap': {
      // たたく = click-family: same gate as pinch click.
      if (!target || target.safety) return reject('safety-target', event);
      if (!target.allowed) return reject('not-allowed', event);
      return { kind: 'tap', x: (event.x as number), y: (event.y as number) };
    }
    case 'swipe': {
      // 払う: on an allowed card it pages that card; elsewhere
      // it is plain navigation (touches no element). A safety
      // element under the palm does not block navigation, but
      // must never be paged/activated.
      if (target && target.allowed && !target.safety && target.kind === 'card') {
        return { kind: 'card-page', dir: (event.dir as string) };
      }
      if ((event.dir as string) === 'left' || (event.dir as string) === 'right') {
        return { kind: 'navigate', dir: (event.dir as string) };
      }
      return { kind: 'page-scroll', dir: (event.dir as string) };
    }
    case 'throw': {
      if (!grabbed || grabbed.safety) return reject('safety-target', event);
      if (!grabbed.allowed) return reject('not-allowed', event);
      return {
        kind: 'throw-inertia',
        targetId: grabbed.id ?? null,
        vx: clamp((event.vx as number) ?? 0, -P1_THROW_MAX_VEL, P1_THROW_MAX_VEL),
        vy: clamp((event.vy as number) ?? 0, -P1_THROW_MAX_VEL, P1_THROW_MAX_VEL),
        // Explicit: inertia only. No delete/dismiss/confirm
        // may be derived from a throw (design class B/C).
        destructive: false,
      };
    }
    case 'edge-snap': {
      if (!context.dragging || !grabbed) return reject('not-dragging', event);
      if (grabbed.safety || !grabbed.allowed) return reject('not-allowed', event);
      const layout = ({
        left: 'split-left', right: 'split-right',
        top: 'full', bottom: 'minimize-candidate',
      } as Record<string, string>)[event.edge as string];
      if (!layout) return reject('unknown-edge', event);
      return { kind: 'edge-layout-proposal', edge: (event.edge as string), layout, targetId: grabbed.id ?? null };
    }
    case 'scale-start': {
      const el = grabbed ?? target;
      if (!el || el.safety) return reject('safety-target', event);
      if (!el.allowed || !ZOOMABLE_KINDS.includes(el.kind as string)) return reject('not-zoomable', event);
      return { kind: 'scale-begin', center: (event.center as { x: number; y: number }), baseScale: context.baseScale ?? 1 };
    }
    case 'scale': {
      const el = grabbed ?? target;
      if (!el || el.safety || !el.allowed || !ZOOMABLE_KINDS.includes(el.kind as string)) {
        return reject('not-zoomable', event);
      }
      const base = context.baseScale ?? 1;
      return {
        kind: 'scale-apply',
        factor: clamp(base * (event.factor as number), P1_SCALE_MIN, P1_SCALE_MAX),
        center: (event.center as { x: number; y: number }),
      };
    }
    case 'scale-end': {
      // Hand-loss/disarm cancel restores; a normal release commits.
      return (event.reason as string) === 'released'
        ? { kind: 'scale-commit' }
        : { kind: 'scale-restore', reason: (event.reason as string) ?? 'cancelled' };
    }
    case 'stop-all':
      return { kind: 'stop-all' };
    case 'cancel-request':
      // Request only; caller decides (never auto-undo).
      return { kind: 'cancel-request' };
    default:
      // rotate/knob/lasso/frame/pull/push/dwell/fine are P2/P3:
      // recognizer may emit them, P1 dispatch must not act.
      return reject('not-p1', event);
  }
}
