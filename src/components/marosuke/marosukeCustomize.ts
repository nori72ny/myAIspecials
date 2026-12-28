/**
 * ピクセル（星雫のナビゲーター）カスタマイズ設定の正本（試作）。
 *
 * 2026-12-23 ノリ指示で星雫のナビゲーターとし、色などを選択できる
 * ようにした。2026-12-28 ノリ指示で表示名を「ピクセル」へ改名
 * （内部識別子・保存キーは当面維持）。
 *
 * 保存は端末内 localStorage のみ。外部送信・学習利用なし。
 * 不正値・旧形式は既定（星雫A相当）へ安全に戻す。
 */

export const MAROSUKE_NAME = 'ピクセル';
export const MAROSUKE_STORAGE_KEY = 'origin_marosuke_customize_v1';
/** 同一タブ内の常駐表示へ設定変更を伝えるイベント名。 */
export const MAROSUKE_CUSTOMIZE_CHANGED_EVENT = 'origin-marosuke-customize-changed';

function notifyCustomizeChanged(): void {
  try {
    if (typeof window !== 'undefined') window.dispatchEvent(new Event(MAROSUKE_CUSTOMIZE_CHANGED_EVENT));
  } catch { /* 表示追従は次回読み込みでも回復する */ }
}

export type MarosukeBodyColor = 'pearl' | 'ice' | 'mint' | 'lavender' | 'sakura' | 'slate';
export type MarosukeAccentColor = 'ice-blue' | 'champagne' | 'mint' | 'coral' | 'violet';
export type MarosukeExpression = 'smile' | 'eager' | 'calm' | 'wink';
export type MarosukeAccessory = 'none' | 'star-trail' | 'ring' | 'scarf-light';

export interface MarosukeCustomize {
  body: MarosukeBodyColor;
  crystal: MarosukeAccentColor;
  core: MarosukeAccentColor;
  expression: MarosukeExpression;
  accessory: MarosukeAccessory;
}

export const MAROSUKE_DEFAULT: MarosukeCustomize = {
  body: 'pearl',
  crystal: 'ice-blue',
  core: 'champagne',
  expression: 'smile',
  accessory: 'none',
};

export const MAROSUKE_BODY_OPTIONS: ReadonlyArray<{ id: MarosukeBodyColor; label: string; fill: string; shade: string }> = [
  { id: 'pearl', label: 'パールホワイト', fill: '#F7F5F0', shade: '#D9DEE6' },
  { id: 'ice', label: 'アイスブルー', fill: '#DFF2F8', shade: '#A9DCE8' },
  { id: 'mint', label: 'ミントグリーン', fill: '#E2F5EC', shade: '#A8DFC6' },
  { id: 'lavender', label: 'ラベンダー', fill: '#EEE9FA', shade: '#C9BDF0' },
  { id: 'sakura', label: 'さくら', fill: '#FCEEF2', shade: '#F3C3D2' },
  { id: 'slate', label: 'スレート', fill: '#5B6B80', shade: '#3E4C5F' },
];

export const MAROSUKE_ACCENT_OPTIONS: ReadonlyArray<{ id: MarosukeAccentColor; label: string; fill: string }> = [
  { id: 'ice-blue', label: 'アイスブルー', fill: '#7FCBE0' },
  { id: 'champagne', label: 'シャンパンゴールド', fill: '#D9C49A' },
  { id: 'mint', label: 'ミント', fill: '#6FD3A7' },
  { id: 'coral', label: 'コーラル', fill: '#F49B8A' },
  { id: 'violet', label: 'バイオレット', fill: '#A78BFA' },
];

export const MAROSUKE_EXPRESSION_OPTIONS: ReadonlyArray<{ id: MarosukeExpression; label: string }> = [
  { id: 'smile', label: 'にっこり' },
  { id: 'eager', label: 'やる気' },
  { id: 'calm', label: 'おだやか' },
  { id: 'wink', label: 'ウインク' },
];

export const MAROSUKE_ACCESSORY_OPTIONS: ReadonlyArray<{ id: MarosukeAccessory; label: string }> = [
  { id: 'none', label: 'なし' },
  { id: 'star-trail', label: '星の軌跡' },
  { id: 'ring', label: '光の輪' },
  { id: 'scarf-light', label: '光のスカーフ' },
];

function pick<T extends string>(value: unknown, allowed: ReadonlyArray<{ id: T }>, fallback: T): T {
  return typeof value === 'string' && allowed.some((o) => o.id === value) ? (value as T) : fallback;
}

export function normalizeMarosukeCustomize(raw: unknown): MarosukeCustomize {
  if (!raw || typeof raw !== 'object') return { ...MAROSUKE_DEFAULT };
  const r = raw as Record<string, unknown>;
  return {
    body: pick(r.body, MAROSUKE_BODY_OPTIONS, MAROSUKE_DEFAULT.body),
    crystal: pick(r.crystal, MAROSUKE_ACCENT_OPTIONS, MAROSUKE_DEFAULT.crystal),
    core: pick(r.core, MAROSUKE_ACCENT_OPTIONS, MAROSUKE_DEFAULT.core),
    expression: pick(r.expression, MAROSUKE_EXPRESSION_OPTIONS, MAROSUKE_DEFAULT.expression),
    accessory: pick(r.accessory, MAROSUKE_ACCESSORY_OPTIONS, MAROSUKE_DEFAULT.accessory),
  };
}

export function loadMarosukeCustomize(storage: Pick<Storage, 'getItem'> | null | undefined): MarosukeCustomize {
  try {
    const text = storage?.getItem(MAROSUKE_STORAGE_KEY);
    return text ? normalizeMarosukeCustomize(JSON.parse(text)) : { ...MAROSUKE_DEFAULT };
  } catch {
    return { ...MAROSUKE_DEFAULT };
  }
}

export function saveMarosukeCustomize(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  value: MarosukeCustomize,
): MarosukeCustomize {
  const normalized = normalizeMarosukeCustomize(value);
  try {
    storage?.setItem(MAROSUKE_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    /* 保存できない環境でも表示は続ける */
  }
  notifyCustomizeChanged();
  return normalized;
}

export function resetMarosukeCustomize(storage: Pick<Storage, 'removeItem'> | null | undefined): MarosukeCustomize {
  try {
    storage?.removeItem(MAROSUKE_STORAGE_KEY);
  } catch {
    /* noop */
  }
  notifyCustomizeChanged();
  return { ...MAROSUKE_DEFAULT };
}

export function marosukeBodyFill(id: MarosukeBodyColor): { fill: string; shade: string } {
  const found = MAROSUKE_BODY_OPTIONS.find((o) => o.id === id) ?? MAROSUKE_BODY_OPTIONS[0];
  return { fill: found.fill, shade: found.shade };
}

export function marosukeAccentFill(id: MarosukeAccentColor): string {
  return (MAROSUKE_ACCENT_OPTIONS.find((o) => o.id === id) ?? MAROSUKE_ACCENT_OPTIONS[0]).fill;
}
