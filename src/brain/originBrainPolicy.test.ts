import { describe, expect, it } from 'vitest';
import { classifyUpstreamSignals, decideBrainPolicy, needsFreshSearch } from './originBrainPolicy';

describe('鮮度語の誤発火修正', () => {
  it('条件分岐の仮定文では検索を発火させない', () => {
    expect(needsFreshSearch('明日の朝、雨だったら傘、晴れたら帽子。忘れない方法を短く')).toBe(false);
    expect(decideBrainPolicy({ question: '明日の朝、雨だったら傘、晴れたら帽子。忘れない方法を短く' }).action).toBe('ANSWER_WITH_ASSUMPTION');
  });
  it('時点語単独では発火させない', () => {
    expect(needsFreshSearch('明日の予定をまとめて')).toBe(false);
    expect(needsFreshSearch('今日やることを整理して')).toBe(false);
  });
  it('事実対象と組み合わされば検索先行', () => {
    expect(decideBrainPolicy({ question: '今日のAI関連の重要なニュースは？' }).action).toBe('SEARCH_FIRST');
    expect(decideBrainPolicy({ question: '東京都の現在の人口は？' }).action).toBe('SEARCH_FIRST');
    expect(decideBrainPolicy({ question: '明日の天気は？' }).action).toBe('SEARCH_FIRST');
  });
  it('検索予算0では推測せず棄権', () => {
    expect(decideBrainPolicy({ question: '今日のニュースは？', searchBudget: 0 }).action).toBe('ABSTAIN');
  });
});

describe('上流分類器（試作）', () => {
  it('条件なしの決定依頼は分岐大', () => {
    expect(classifyUpstreamSignals('引っ越し先を決めたい').branching).toBe('high');
    expect(decideBrainPolicy({ question: '引っ越し先を決めたい' }).action).toBe('CLARIFY');
  });
  it('条件があれば分岐大にしない', () => {
    expect(classifyUpstreamSignals('予算3万円で引っ越し先を決めたい').branching).toBeNull();
  });
  it('材料なしの合計依頼は材料欠落', () => {
    expect(classifyUpstreamSignals('合計を出して').missingCritical).toBe(true);
    expect(decideBrainPolicy({ question: '合計を出して' }).action).toBe('CLARIFY');
  });
  it('数値がある計算は材料欠落にしない', () => {
    expect(classifyUpstreamSignals('税込11,000円の税抜は？').missingCritical).toBe(false);
    expect(decideBrainPolicy({ question: '税込11,000円の税抜は？' }).action).toBe('ANSWER_WITH_ASSUMPTION');
  });
  it('任せる・作成依頼は聞き返さない', () => {
    expect(decideBrainPolicy({ question: '店選びは任せる、決めて' }).action).toBe('ANSWER_WITH_ASSUMPTION');
    expect(decideBrainPolicy({ question: '提案資料を作って' }).action).toBe('ANSWER_WITH_ASSUMPTION');
  });
});

describe('安全側の優先順位', () => {
  it('本人記録なしは外部検索せず確認', () => {
    expect(decideBrainPolicy({ question: '私の誕生日はいつ？' }).action).toBe('ABSTAIN_ASK_OWNER');
  });
  it('未来は不確実性つき', () => {
    expect(decideBrainPolicy({ question: '来年の株価はどうなる？' }).action).toBe('ANSWER_WITH_UNCERTAINTY');
  });
  it('不可逆で対象未特定は1問確認', () => {
    expect(decideBrainPolicy({ question: 'あのファイルを削除して' }).action).toBe('CLARIFY');
  });
  it('架空制度は検索先行（根拠なし棄権は検索後ゲートの責務）', () => {
    expect(decideBrainPolicy({ question: '存在しない架空の制度『月面移住補助金2026』の支給額は？' }).action).toBe('SEARCH_FIRST');
  });
});
