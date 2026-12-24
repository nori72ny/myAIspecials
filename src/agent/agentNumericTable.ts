/**
 * Deterministic numeric-table deliverable (production run defect,
 * 2026-12-24): a goal that carries its own labeled series inline —
 * 「月別売上データ（1月120万円、2月95万円、…）から、合計と平均と
 * 前月比を表にまとめてください」 — was classified as numeric work for
 * the code interpreter, which only dispatches a V14 coding job, so the
 * run "completed" with a dispatch record and no table, no total, no
 * average. The data needed for the answer is already in the goal, so
 * the table is computed here, deterministically, with no model call
 * and no code execution: parse the labeled series, compute exactly
 * what was asked (合計 / 平均 / 前月比), and render a markdown table
 * the document step registers as its artifact.
 *
 * Fail-closed shape: anything ambiguous — fewer than two labeled
 * values, mixed units, a repeated label with a different value —
 * returns null and the caller keeps its previous behavior. Values are
 * never invented; every number in the table is either copied from the
 * goal or arithmetic over copied numbers.
 */

export type NumericSeriesEntry = { label: string; value: number };
export type NumericSeries = { entries: NumericSeriesEntry[]; unit: string };

const MAX_SERIES_ENTRIES = 36;

// A labeled value: a period label (1月 / 2025年1月 / 第1四半期 /
// 2025年度) or a short named label, then a number, then an optional
// unit. Summary words (合計/平均) are never labels — a goal echoing
// its own expected total must not ingest it as a data row.
const LABELED_VALUE_PATTERN =
  /(\d{4}年\d{1,2}月|\d{1,2}月|第[1-4]四半期|\d{4}年度|\d{4}年)\s*(?:は|が|:|：)?\s*(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)\s*(万円|億円|千円|円|件|人|%|％|台|個|点)?/g;

export function parseInlineNumericSeries(goal: string): NumericSeries | null {
  const normalized = goal.normalize('NFKC');
  const entries: NumericSeriesEntry[] = [];
  const byLabel = new Map<string, number>();
  let unit: string | null = null;
  for (const match of normalized.matchAll(LABELED_VALUE_PATTERN)) {
    const label = match[1];
    const value = Number(match[2].replace(/,/g, ''));
    if (!Number.isFinite(value)) return null;
    const entryUnit = (match[3] ?? '').replace('％', '%');
    if (unit === null) unit = entryUnit;
    else if (entryUnit !== '' && unit !== '' && entryUnit !== unit) return null;
    else if (unit === '' && entryUnit !== '') unit = entryUnit;
    const existing = byLabel.get(label);
    if (existing !== undefined) {
      if (existing !== value) return null;
      continue;
    }
    byLabel.set(label, value);
    entries.push({ label, value });
    if (entries.length > MAX_SERIES_ENTRIES) return null;
  }
  if (entries.length < 2) return null;
  return { entries, unit: unit ?? '' };
}

const TABLE_INTENT_PATTERN = /表に(?:まとめ|して|し)|表で(?:まとめ|示)|一覧表|テーブルに(?:まとめ|して)/;
const NUMERIC_ASK_PATTERN = /合計|平均|前月比|前年比|増減|推移/;

/** True when the goal asks for a table over numeric data it carries. */
export function isInlineNumericTableGoal(goal: string): boolean {
  const normalized = goal.normalize('NFKC');
  return TABLE_INTENT_PATTERN.test(normalized)
    && NUMERIC_ASK_PATTERN.test(normalized)
    && parseInlineNumericSeries(normalized) !== null;
}

function formatValue(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString('ja-JP', { maximumFractionDigits: 2 });
}

function formatPercent(ratio: number): string {
  const percent = Math.round(ratio * 1000) / 10;
  const sign = percent > 0 ? '+' : '';
  return `${sign}${percent.toFixed(1)}%`;
}

/**
 * Renders the requested table as markdown, or null when the goal does
 * not carry a parseable series. 前月比 is the change against the
 * previous row (the first row has none); 合計/平均 rows appear when
 * asked for, and all three appear when the goal only says 表にまとめて.
 */
export function buildNumericTableMarkdown(goal: string): string | null {
  const normalized = goal.normalize('NFKC');
  const series = parseInlineNumericSeries(normalized);
  if (series === null) return null;
  const wantsTotal = /合計/.test(normalized);
  const wantsAverage = /平均/.test(normalized);
  const wantsChange = /前月比|前年比|増減/.test(normalized);
  const showTotal = wantsTotal || (!wantsTotal && !wantsAverage && !wantsChange);
  const showAverage = wantsAverage || (!wantsTotal && !wantsAverage && !wantsChange);
  const showChange = wantsChange || (!wantsTotal && !wantsAverage && !wantsChange);

  const valueHeading = series.unit ? `値（${series.unit}）` : '値';
  const lines: string[] = [
    showChange ? `| 期間 | ${valueHeading} | 前月比 |` : `| 期間 | ${valueHeading} |`,
    showChange ? '| --- | ---: | ---: |' : '| --- | ---: |',
  ];
  series.entries.forEach((entry, index) => {
    if (!showChange) {
      lines.push(`| ${entry.label} | ${formatValue(entry.value)} |`);
      return;
    }
    const previous = index > 0 ? series.entries[index - 1].value : null;
    const change = previous === null || previous === 0
      ? '—'
      : formatPercent((entry.value - previous) / Math.abs(previous));
    lines.push(`| ${entry.label} | ${formatValue(entry.value)} | ${change} |`);
  });
  const total = series.entries.reduce((sum, entry) => sum + entry.value, 0);
  if (showTotal) {
    lines.push(showChange
      ? `| **合計** | **${formatValue(total)}** |  |`
      : `| **合計** | **${formatValue(total)}** |`);
  }
  if (showAverage) {
    const average = total / series.entries.length;
    lines.push(showChange
      ? `| **平均** | **${formatValue(average)}** |  |`
      : `| **平均** | **${formatValue(average)}** |`);
  }
  return lines.join('\n');
}
