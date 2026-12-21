import { describe, expect, it } from 'vitest';
import {
  auditReportWording,
  buildPartialReport,
  resolveAgentPartialLedger,
  shadowAuditAgentReport,
} from './agentPartialLedger';

// 隔離試作 gates.test.mjs の agent 3件を移植し、既定OFF配線の条件を追加した。
describe('agentPartialLedger (既定OFF・シャドウ判定)', () => {
  it('全件証拠ありのみ完了と言える', () => {
    const r = buildPartialReport([
      { id: 'a', status: 'done', evidence: 'log#1' },
      { id: 'b', status: 'done', evidence: 'file:x' },
    ]);
    expect(r.verdict).toBe('complete');
    expect(r.canSayComplete).toBe(true);
    expect(r.ledger).toHaveLength(0);
  });

  it('部分成功は台帳に残り完了文言を禁止', () => {
    const r = buildPartialReport([
      { id: 'a', status: 'done', evidence: 'log#1', weight: 3 },
      { id: 'b', status: 'failed', detail: 'timeout' },
      { id: 'c', status: 'done' },
      { id: 'd', status: 'blocked', detail: '承認待ち' },
    ]);
    expect(r.verdict).toBe('partial');
    expect(r.canSayComplete).toBe(false);
    expect(r.completionRatio).toBe(0.5);
    expect(r.ledger.map((l) => l.reason)).toEqual(['failed', 'unverified-done', 'blocked']);
    expect(r.ledger[2].needsUser).toBe(true);
    expect(r.ledger[2].retryable).toBe(false);
    expect(r.headline).toMatch(/一部完了/);
    expect(auditReportWording(r, 'すべて完了しました').ok).toBe(false);
    expect(auditReportWording(r, r.headline).ok).toBe(true);
  });

  it('記録なし・全失敗は完了と言えない', () => {
    expect(buildPartialReport([]).canSayComplete).toBe(false);
    const r = buildPartialReport([{ id: 'a', status: 'failed' }]);
    expect(r.verdict).toBe('failed');
    expect(r.headline).toMatch(/完了できません/);
  });

  it('フラグは ?agentLedger=preview のときだけ有効（既定OFF）', () => {
    expect(resolveAgentPartialLedger('')).toBe(false);
    expect(resolveAgentPartialLedger('?agentLedger=1')).toBe(false);
    expect(resolveAgentPartialLedger('?agentLedger=preview')).toBe(true);
  });

  it('OFF時は生成も記録もしない（null）', () => {
    expect(shadowAuditAgentReport({
      enabled: false,
      steps: [{ id: 'a', status: 'failed' }],
      reportText: 'すべて完了しました',
    })).toBeNull();
  });

  it('ON時は虚偽完了・残作業隠蔽を検出して表示行を返す（書き換えはしない）', () => {
    const result = shadowAuditAgentReport({
      enabled: true,
      steps: [
        { id: 'a', status: 'done', evidence: 'log#1' },
        { id: 'b', status: 'failed', detail: 'timeout' },
      ],
      reportText: '作業の実行と確認が完了しました。',
    });
    expect(result?.audit.ok).toBe(false);
    expect(result?.audit.violations).toEqual(['false-complete-wording', 'remaining-work-hidden']);
    expect(result?.note).toMatch(/台帳シャドウ/);
    expect(result?.note).toMatch(/残り1件/);
  });

  it('ON時でも矛盾がなければ表示行は出さない', () => {
    const result = shadowAuditAgentReport({
      enabled: true,
      steps: [{ id: 'a', status: 'done', evidence: 'log#1' }],
      reportText: '実行が完了しました。',
    });
    expect(result?.audit.ok).toBe(true);
    expect(result?.note).toBeNull();
  });
});
