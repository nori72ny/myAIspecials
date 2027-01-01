import { describe, expect, it } from 'vitest';
import { ENTRY_LABELS, resolveInputHandoff, withAttachmentNames } from './inputHandoff';
import { AGENT_GUIDE_COPY } from './agentGuideCopy';
import { DOCUMENTS_DRAFT_EN, DOCUMENTS_DRAFT_JA } from './OrinPanel';
import { getTranslations } from '../i18n';

describe('resolveInputHandoff（入力引き継ぎ無条件化・上書き確認）', () => {
  it('行き先が空ならホーム文をそのまま引き継ぐ', () => {
    expect(resolveInputHandoff('', '調べものを任せたい')).toEqual({ action: 'fill', value: '調べものを任せたい' });
  });

  it('引き継ぎ文が空なら行き先の下書きを消さない', () => {
    expect(resolveInputHandoff('既存の下書き', '  ')).toEqual({ action: 'keep-current', value: '既存の下書き' });
  });

  it('同じ内容なら確認なしでそのまま', () => {
    expect(resolveInputHandoff('同じ文', '同じ文')).toEqual({ action: 'keep-current', value: '同じ文' });
  });

  it('両方に違う文があるときは上書き確認が必須（無警告上書きしない）', () => {
    expect(resolveInputHandoff('行き先の下書き', 'ホームで書いた文')).toEqual({
      action: 'confirm-overwrite',
      current: '行き先の下書き',
      incoming: 'ホームで書いた文',
    });
  });
});

describe('withAttachmentNames（添付が消えない・名前の引き継ぎ）', () => {
  it('添付名を引き継ぎ文へ明示する', () => {
    expect(withAttachmentNames('この資料を要約して', ['report.pdf'])).toContain('（チャットで添付済み：report.pdf）');
  });

  it('添付がなければ文を変えない／二重に付けない', () => {
    expect(withAttachmentNames('文だけ', [])).toBe('文だけ');
    const once = withAttachmentNames('文', ['a.txt']);
    expect(withAttachmentNames(once, ['a.txt'])).toBe(once);
  });
});

describe('入口名＝到達先名（命名統一）', () => {
  it('おまかせ：サイドバー名と画面見出しが一致する', () => {
    expect(AGENT_GUIDE_COPY.sidebarLabel.ja).toBe(AGENT_GUIDE_COPY.heading.ja);
    expect(AGENT_GUIDE_COPY.sidebarLabel.ja).toBe(ENTRY_LABELS.agent.ja);
  });

  it('画像：入口名は到達先「画像を生成」と一致し、カード・ポスターと混ざらない', () => {
    expect(ENTRY_LABELS.image.ja).toBe('画像を生成');
    expect(ENTRY_LABELS.creative.ja).toBe('カード・ポスターを作る');
    expect(ENTRY_LABELS.creative.ja).not.toContain('画像を作る');
  });
});

describe('候補チップは依頼例（入口名との三重重複の解消・オーナー承認2026-12-30）', () => {
  it('チップは具体的な依頼例で、サイドバー入口名と重ならない', () => {
    const labels = getTranslations('ja').starterChips.map((chip) => chip.label);
    expect(labels).toEqual(['ニュースを3行で', '企画資料たたき台', '公園の絵を描いて', 'お礼メール下書き']);
    // 390pxで2行（高さ96px以内）に収まる契約（E2E mobile-composer-layout）:
    // 9文字以上のラベルは1行1チップになり4行188pxへ膨らむ。
    for (const label of labels) expect([...label].length).toBeLessThanOrEqual(8);
    expect(labels).not.toContain(ENTRY_LABELS.image.ja);
    expect(labels).not.toContain(ENTRY_LABELS.documents.ja);
    const enLabels = getTranslations('en').starterChips.map((chip) => chip.label);
    expect(enLabels).toEqual(["Today's news in 3 lines", 'Draft a proposal deck', 'Draw a park illustration', 'Draft a thank-you email']);
  });
});

describe('チップ挙動統一（企画書は即送信せず、資料入口と同じ下書き）', () => {
  it('資料チップは送信前編集で、資料テンプレートと同一文', () => {
    const ja = getTranslations('ja');
    const chip = ja.starterChips.find((candidate) => candidate.label === '企画資料たたき台');
    expect(chip?.editBeforeSend).toBe(true);
    expect(chip?.prompt).toBe(DOCUMENTS_DRAFT_JA);
    const en = getTranslations('en');
    const enChip = en.starterChips.find((candidate) => candidate.label === 'Draft a proposal deck');
    expect(enChip?.editBeforeSend).toBe(true);
    expect(enChip?.prompt).toBe(DOCUMENTS_DRAFT_EN);
  });

  it('穴埋め定型文は不足だけ聞き返す形（4項目の穴埋めではない）', () => {
    expect(DOCUMENTS_DRAFT_JA).toContain('不足だけ聞き返してください');
    expect(DOCUMENTS_DRAFT_JA).not.toContain('対象（誰向け）：');
    expect(DOCUMENTS_DRAFT_JA).not.toContain('入れたい内容：');
    const mail = getTranslations('ja').starterChips.find((candidate) => candidate.label === 'お礼メール下書き');
    expect(mail?.prompt).toContain('不足だけ聞き返してください');
    expect(mail?.prompt).not.toContain('希望する雰囲気：');
  });
});
