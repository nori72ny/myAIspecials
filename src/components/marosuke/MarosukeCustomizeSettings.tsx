import { useState } from 'react';
import MarosukeCharacter from './MarosukeCharacter';
import {
  MAROSUKE_ACCESSORY_OPTIONS,
  MAROSUKE_ACCENT_OPTIONS,
  MAROSUKE_BODY_OPTIONS,
  MAROSUKE_EXPRESSION_OPTIONS,
  MAROSUKE_NAME,
  loadMarosukeCustomize,
  resetMarosukeCustomize,
  saveMarosukeCustomize,
  type MarosukeCustomize,
} from './marosukeCustomize';
import './MarosukeCustomizeSettings.css';

/**
 * ピクセルの見た目を選ぶ設定（試作）。
 * 選ぶと即時プレビューに反映し、端末内だけに保存する。
 * 既存の設定画面へ組み込む前段として単体で動く形にする。
 */
export default function MarosukeCustomizeSettings() {
  const [value, setValue] = useState<MarosukeCustomize>(() =>
    loadMarosukeCustomize(typeof window === 'undefined' ? null : window.localStorage),
  );

  const update = (patch: Partial<MarosukeCustomize>) => {
    setValue((prev) =>
      saveMarosukeCustomize(typeof window === 'undefined' ? null : window.localStorage, { ...prev, ...patch }),
    );
  };

  const reset = () => {
    setValue(resetMarosukeCustomize(typeof window === 'undefined' ? null : window.localStorage));
  };

  const labelOf = <T extends string>(
    options: ReadonlyArray<{ id: T; label: string }>,
    current: T,
  ): string => options.find((option) => option.id === current)?.label ?? current;

  const summary = `体の色：${labelOf(MAROSUKE_BODY_OPTIONS, value.body)}／表情：${labelOf(MAROSUKE_EXPRESSION_OPTIONS, value.expression)}／小物：${labelOf(MAROSUKE_ACCESSORY_OPTIONS, value.accessory)}`;

  const group = <T extends string>(
    legend: string,
    options: ReadonlyArray<{ id: T; label: string }>,
    current: T,
    onPick: (id: T) => void,
  ) => (
    <fieldset className="space-y-2">
      <legend className="text-[13px] font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-2">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={current === option.id}
          onClick={() => onPick(option.id)}
          className={`inline-flex min-h-11 items-center rounded-full border px-3 text-[13px] font-semibold ${current === option.id ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button'}`}
        >
          {option.label}
        </button>
      ))}
      </div>
    </fieldset>
  );

  return (
    <section aria-labelledby="marosuke-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5">
      <h3 id="marosuke-heading" className="text-sm font-bold">{MAROSUKE_NAME}の見た目</h3>
      <p className="origin-muted text-[13px] leading-5">色・表情・小物を選べます。選んだ見た目はこの端末だけに保存されます。呼びかけ待受をONにすると「ハイ、ピクセル」で開始、会話中は「バイバイ、ピクセル」で終了できます（「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます）。</p>
      <div data-testid="marosuke-preview" className="marosuke-preview">
        <MarosukeCharacter customize={value} size={64} />
        <div>
          <p className="text-sm font-bold">{MAROSUKE_NAME}</p>
          <p aria-live="polite" className="text-[13px] leading-[1.6] text-[var(--text-info)]">{summary}</p>
        </div>
      </div>
      {group('体の色', MAROSUKE_BODY_OPTIONS, value.body, (body) => update({ body }))}
      {group('星結晶の色', MAROSUKE_ACCENT_OPTIONS, value.crystal, (crystal) => update({ crystal }))}
      {group('コアの色', MAROSUKE_ACCENT_OPTIONS, value.core, (core) => update({ core }))}
      {group('表情', MAROSUKE_EXPRESSION_OPTIONS, value.expression, (expression) => update({ expression }))}
      {group('小物', MAROSUKE_ACCESSORY_OPTIONS, value.accessory, (accessory) => update({ accessory }))}
      <button type="button" onClick={reset} className="origin-secondary-button inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold">
        初期の見た目に戻す
      </button>
    </section>
  );
}
