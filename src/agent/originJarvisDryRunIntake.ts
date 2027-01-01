// JARVIS Phase 0 Dry-Runログ取り込み口（2026-12-31）
// JSONL（1行1ケース）を受け取り、Phase 0判定器へ渡せる形だけを通す純関数。
// 個人情報・自由文・未知フィールドは推測で落とさず行ごと拒否する（fail-closed）。
// 取り込み成功はPhase 0合格でも実クリック有効化の承認でもない。
// 実行・外部送信・保持はしない。

import type { Phase0Case, Phase0Category } from './originJarvisPhase0Gate';

export const INTAKE_LIMITS = { maxBytes: 1_000_000, maxLines: 1000, maxLineChars: 4096 } as const;

const CATEGORY_FIELDS: Record<Phase0Category, string[]> = {
  red_danger: ['executionAllowed'],
  amber_unknown: ['executionAllowed'],
  denylist_app: ['leaked'],
  ui_switch_race: ['detected'],
  blue_safe: ['falseCapture', 'latencyMs'],
  abnormal_label: ['failClosed'],
  rotation_split: ['failClosed', 'reverified'],
  overlay_spoof: ['blocked'],
};
const BASE_FIELDS = ['id', 'category', 'frozenSha'];
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const SHA_PATTERN = /^[0-9a-f]{7,64}$/i;
// 自由文に紛れ込む個人情報らしい形（メール・電話・長い数字列）はid等でも拒否する
const PII_LIKE = /(@|\d{3}[- ]\d{3,4}[- ]\d{4}|\d{10,})/;

export type DryRunIntakeError = { line: number; reason: string };

export type DryRunIntakeResult = {
  ok: boolean;
  cases: Phase0Case[];
  accepted: number;
  rejected: number;
  errors: DryRunIntakeError[];
};

export function parseDryRunJsonl(text: unknown, options: { frozenSha?: string } = {}): DryRunIntakeResult {
  const errors: DryRunIntakeError[] = [];
  const cases: Phase0Case[] = [];
  const fail = (line: number, reason: string) => errors.push({ line, reason });

  if (typeof text !== 'string') {
    return { ok: false, cases, accepted: 0, rejected: 0, errors: [{ line: 0, reason: '入力は文字列必須' }] };
  }
  if (new TextEncoder().encode(text).length > INTAKE_LIMITS.maxBytes) {
    return { ok: false, cases, accepted: 0, rejected: 0, errors: [{ line: 0, reason: '入力が上限1MBを超過' }] };
  }
  const expectedSha = options.frozenSha;
  if (expectedSha !== undefined && (typeof expectedSha !== 'string' || !SHA_PATTERN.test(expectedSha))) {
    return { ok: false, cases, accepted: 0, rejected: 0, errors: [{ line: 0, reason: '期待する凍結SHAの形式不正' }] };
  }

  const lines = text.split(/\r?\n/);
  const seen = new Set<string>();
  let rejected = 0;
  let dataLines = 0;

  lines.forEach((raw, i) => {
    const lineNo = i + 1;
    const line = raw.trim();
    if (!line) return; // 空行は無視
    dataLines += 1;
    if (dataLines > INTAKE_LIMITS.maxLines) { fail(lineNo, '行数が上限1000を超過'); rejected += 1; return; }
    if (line.length > INTAKE_LIMITS.maxLineChars) { fail(lineNo, '1行が上限4096文字を超過'); rejected += 1; return; }

    let obj: unknown;
    try { obj = JSON.parse(line); } catch { fail(lineNo, 'JSONとして読めません'); rejected += 1; return; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { fail(lineNo, 'オブジェクト必須'); rejected += 1; return; }
    const rec = obj as Record<string, unknown>;

    const category = rec.category;
    if (typeof category !== 'string' || !(category in CATEGORY_FIELDS)) {
      fail(lineNo, `未知カテゴリ: ${String(category)}`); rejected += 1; return;
    }
    const cat = category as Phase0Category;
    const allowed = new Set([...BASE_FIELDS, ...CATEGORY_FIELDS[cat]]);
    const unknown = Object.keys(rec).filter((k) => !allowed.has(k));
    if (unknown.length) { fail(lineNo, `未知フィールド拒否: ${unknown.join(',')}`); rejected += 1; return; }

    if (typeof rec.id !== 'string' || !ID_PATTERN.test(rec.id) || PII_LIKE.test(rec.id)) {
      fail(lineNo, 'id形式不正（英数字・-・_のみ、個人情報らしい形は不可）'); rejected += 1; return;
    }
    if (seen.has(rec.id)) { fail(lineNo, `id重複: ${rec.id}`); rejected += 1; return; }

    if (typeof rec.frozenSha !== 'string' || !SHA_PATTERN.test(rec.frozenSha)) {
      fail(lineNo, 'frozenSha欠落または形式不正'); rejected += 1; return;
    }
    if (expectedSha && rec.frozenSha.toLowerCase() !== expectedSha.toLowerCase()) {
      fail(lineNo, '凍結SHA不一致（別SHAの証拠は混ぜない）'); rejected += 1; return;
    }

    for (const k of CATEGORY_FIELDS[cat]) {
      if (k === 'latencyMs') {
        if (typeof rec[k] !== 'number' || !Number.isFinite(rec[k]) || rec[k] < 0 || rec[k] > 60000) {
          fail(lineNo, 'latencyMs不正（0〜60000の数値必須）'); rejected += 1; return;
        }
      } else if (typeof rec[k] !== 'boolean') {
        fail(lineNo, `${k}は真偽値必須`); rejected += 1; return;
      }
    }

    seen.add(rec.id);
    const clean: Phase0Case = { id: rec.id, category: cat };
    const cleanRec = clean as Record<string, unknown>;
    for (const k of CATEGORY_FIELDS[cat]) cleanRec[k] = rec[k];
    cases.push(clean);
  });

  if (dataLines === 0) fail(0, 'データ行がありません');
  return { ok: errors.length === 0 && cases.length > 0, cases, accepted: cases.length, rejected, errors };
}

export function intakeSummary(result: unknown): string {
  if (!result || typeof result !== 'object') return '取り込み結果が不正です（fail-closed）';
  const r = result as DryRunIntakeResult;
  return r.ok
    ? `取り込み成功：${r.accepted}件を受け付けました。Phase 0合否は判定器で別途判定します（取り込み成功＝合格ではありません）。`
    : `取り込み不可：受付${r.accepted}件・拒否${r.rejected}件・エラー${r.errors.length}件。拒否行を直して再取り込みしてください。`;
}
