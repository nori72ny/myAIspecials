import { describe, expect, it } from 'vitest';
import { buildNumericTableMarkdown, isInlineNumericTableGoal, parseInlineNumericSeries } from './agentNumericTable.js';

// Production run defect (2026-12-24): this exact goal planned a
// single code_interpreter step, dispatched a coding job, and
// reported 完了 with no table. The table must be computed from the
// series the goal itself carries.
const MEASURED_GOAL = '2025年の月別売上データ（1月120万円、2月95万円、3月140万円、4月110万円）から、合計と平均と前月比を表にまとめてください';

describe('agentNumericTable', () => {
  it('recognizes the measured inline numeric table goal', () => {
    expect(isInlineNumericTableGoal(MEASURED_GOAL)).toBe(true);
    expect(parseInlineNumericSeries(MEASURED_GOAL)).toEqual({
      unit: '万円',
      entries: [
        { label: '1月', value: 120 },
        { label: '2月', value: 95 },
        { label: '3月', value: 140 },
        { label: '4月', value: 110 },
      ],
    });
  });

  it('computes total, average and month-over-month change', () => {
    const table = buildNumericTableMarkdown(MEASURED_GOAL);
    expect(table).toContain('| 1月 | 120 | — |');
    expect(table).toContain('| 2月 | 95 | -20.8% |');
    expect(table).toContain('| 3月 | 140 | +47.4% |');
    expect(table).toContain('| 4月 | 110 | -21.4% |');
    expect(table).toContain('| **合計** | **465** |');
    expect(table).toContain('| **平均** | **116.25** |');
  });

  it('parses a named-label series and renders it as 項目 rows', () => {
    const goal = '店舗A 120万円、店舗B 95万円、店舗C 140万円の合計と平均を表形式でまとめてください';
    expect(isInlineNumericTableGoal(goal)).toBe(true);
    expect(parseInlineNumericSeries(goal)).toEqual({
      unit: '万円',
      entries: [
        { label: '店舗A', value: 120 },
        { label: '店舗B', value: 95 },
        { label: '店舗C', value: 140 },
      ],
    });
    const table = buildNumericTableMarkdown(goal);
    expect(table).toContain('| 項目 | 値（万円） |');
    expect(table).toContain('| **合計** | **355** |');
  });

  it('fails closed on ambiguous series instead of inventing rows', () => {
    expect(parseInlineNumericSeries('1月120万円だけ')).toBeNull();
    expect(parseInlineNumericSeries('1月120万円、1月130万円')).toBeNull();
    expect(parseInlineNumericSeries('1月120万円、2月95件')).toBeNull();
    expect(isInlineNumericTableGoal('点数の平均と中央値を出してください')).toBe(false);
    expect(buildNumericTableMarkdown('合計を表にまとめてください')).toBeNull();
  });
});
