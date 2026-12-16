/**
 * Always-on gesture guide: while gesture mode is ON, the user must
 * always be able to see "how to do what" without opening help.
 * Pure logic only — rendering lives in GestureGuide.tsx.
 * The guide never invents actions: every item maps to a wired
 * recognizer path, and dangerous actions (approve/send/delete/
 * purchase/publish) deliberately have no item.
 *
 * External advice reflected (ChatGPT, 2026-12-16): do not show all
 * six actions at equal strength all the time. Three densities the
 * user chooses (standard = context-relevant few, expanded = all
 * six with conditions, compact = small pill), four item states
 * (ready / waiting-for-condition / performing / paused) told apart
 * by label and border, not colour alone, and wording ordered
 * "what it does -> how (hand shape)".
 */
export type GestureGuideContext =
  | 'paused' // fist pause: only resume matters
  | 'no-hand' // hand not tracked yet
  | 'zoom-target' // pointer over a data-gesture-zoom element
  | 'action-target' // pointer over an allowed click/grab target
  | 'free'; // tracked, nothing actionable under pointer

export type GestureGuideItemId =
  | 'point' | 'press' | 'grab' | 'zoom' | 'swipe' | 'stop';

/** ready: can do now. waiting: condition not met yet.
 *  performing: being recognised/executed now. paused: unavailable. */
export type GestureGuideItemState = 'ready' | 'waiting' | 'performing' | 'paused';

export interface GestureGuideItem {
  id: GestureGuideItemId;
  /** What it does — shown first, short verb phrase. */
  what: string;
  /** Hand shape, in plain words — shown second. */
  how: string;
  state: GestureGuideItemState;
  /** Status word, so state never relies on colour alone. */
  statusLabel: string;
  /** For waiting/paused: the condition that makes it possible. */
  condition: string;
  /** Convenience: ready or performing right now. */
  active: boolean;
}

const BASE: Array<Omit<GestureGuideItem, 'state' | 'statusLabel' | 'condition' | 'active'>> = [
  { id: 'point', what: 'カーソルを動かす', how: '人差し指を向ける' },
  { id: 'press', what: '押す', how: 'つまむ・たたく' },
  { id: 'grab', what: 'つかんで移動', how: '長押し→動かす→開く' },
  { id: 'zoom', what: '広げる・小さくする', how: '両手でつまんで開く' },
  { id: 'swipe', what: '戻る・進む', how: '横に払う' },
  { id: 'stop', what: '一時停止', how: 'グーにする' },
];

/** Condition that turns a waiting item ready, per item. */
const CONDITION: Record<GestureGuideItemId, string> = {
  point: '手をカメラに映すと',
  press: '押せる物の上で',
  grab: 'つかめる物の上で',
  zoom: '画像の上で',
  swipe: '手を映すと',
  stop: '手を映すと',
};

const READY_BY_CONTEXT: Record<GestureGuideContext, GestureGuideItemId[]> = {
  paused: [],
  'no-hand': [],
  'zoom-target': ['point', 'press', 'zoom', 'swipe', 'stop'],
  'action-target': ['point', 'press', 'grab', 'swipe', 'stop'],
  free: ['point', 'swipe', 'stop'],
};

const STATUS_LABEL: Record<GestureGuideItemState, string> = {
  ready: 'できます',
  waiting: '条件待ち',
  performing: '実行中',
  paused: '停止中',
};

export function gestureGuideItems(
  context: GestureGuideContext,
  performing?: GestureGuideItemId,
): GestureGuideItem[] {
  const ready = new Set(READY_BY_CONTEXT[context]);
  return BASE.map((item) => {
    let state: GestureGuideItemState;
    if (context === 'paused') state = 'paused';
    else if (performing === item.id) state = 'performing';
    else if (ready.has(item.id)) state = 'ready';
    else state = 'waiting';
    return {
      ...item,
      state,
      statusLabel: STATUS_LABEL[state],
      condition:
        state === 'paused'
          ? item.id === 'stop'
            ? '開いた手で再開します'
            : '再開すると使えます'
          : state === 'waiting'
            ? CONDITION[item.id]
            : '',
      active: state === 'ready' || state === 'performing',
    };
  });
}

/**
 * Standard density: the few items that matter in this context
 * (performing/ready first), filled in learning order, rendered in
 * learning order so positions stay predictable. Expanded density
 * shows all six; compact shows none (pill only).
 */
/** Context relevance order for the standard density, so the item
 *  the headline talks about is never the one hidden. */
const RELEVANCE: Record<GestureGuideContext, GestureGuideItemId[]> = {
  paused: ['stop', 'point', 'press', 'grab', 'zoom', 'swipe'],
  'no-hand': ['point', 'press', 'grab', 'zoom', 'swipe', 'stop'],
  'zoom-target': ['zoom', 'press', 'point', 'swipe', 'stop', 'grab'],
  'action-target': ['press', 'grab', 'point', 'swipe', 'stop', 'zoom'],
  free: ['point', 'swipe', 'stop', 'press', 'grab', 'zoom'],
};

export function visibleGuideItems(
  items: GestureGuideItem[],
  density: GestureGuideDensity,
  standardCount = 3,
  context: GestureGuideContext = 'free',
): GestureGuideItem[] {
  if (density === 'compact') return [];
  if (density === 'expanded') return items;
  const rank = new Map(RELEVANCE[context].map((id, index) => [id, index]));
  const chosen = new Set(
    [...items]
      .sort((a, b) => {
        const performing =
          (a.state === 'performing' ? 0 : 1) - (b.state === 'performing' ? 0 : 1);
        return performing !== 0 ? performing : (rank.get(a.id) ?? 9) - (rank.get(b.id) ?? 9);
      })
      .slice(0, Math.max(1, standardCount))
      .map((item) => item.id),
  );
  return items.filter((item) => chosen.has(item.id));
}

/** "n/6 できます" summary for the standard density. */
export function gestureGuideSummary(items: GestureGuideItem[]): string {
  const ready = items.filter((item) => item.active).length;
  return `${ready}/${items.length} できます`;
}

/** One-line headline that answers "what should I do now?". */
export function gestureGuideHeadline(context: GestureGuideContext): string {
  switch (context) {
    case 'paused':
      return '一時停止中 — 開いた手で再開します';
    case 'no-hand':
      return '手をカメラに見せてください';
    case 'zoom-target':
      return '両手でつまんで開くと広がります';
    case 'action-target':
      return 'つまむと押せます・長押しでつかめます';
    case 'free':
      return '人差し指でカーソルを動かせます';
  }
}

export function deriveGuideContext(input: {
  paused: boolean;
  handTracked: boolean;
  hoverZoom: boolean;
  hoverAction: boolean;
}): GestureGuideContext {
  if (input.paused) return 'paused';
  if (!input.handTracked) return 'no-hand';
  if (input.hoverZoom) return 'zoom-target';
  if (input.hoverAction) return 'action-target';
  return 'free';
}

/** Display density is the user's choice; never auto-hide because
 *  the user "got used to it". Compact still shows the headline,
 *  so pause / hand-loss notices are never swallowed. */
export type GestureGuideDensity = 'standard' | 'expanded' | 'compact';

const DENSITY_KEY = 'origin-gesture-guide-density';
const LEGACY_COLLAPSED_KEY = 'origin-gesture-guide-collapsed';

export function loadGuideDensity(storage: Pick<Storage, 'getItem'>): GestureGuideDensity {
  try {
    const saved = storage.getItem(DENSITY_KEY);
    if (saved === 'standard' || saved === 'expanded' || saved === 'compact') return saved;
    if (storage.getItem(LEGACY_COLLAPSED_KEY) === '1') return 'compact';
    return 'standard';
  } catch {
    return 'standard';
  }
}

export function saveGuideDensity(
  storage: Pick<Storage, 'setItem'>,
  density: GestureGuideDensity,
): void {
  try {
    storage.setItem(DENSITY_KEY, density);
  } catch {
    // Guide preference is best-effort; never break gesture mode.
  }
}
