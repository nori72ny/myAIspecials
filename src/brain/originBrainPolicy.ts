// まろすけ共通核 ORIGIN配線（シャドウ用・既定OFF前提、未配線）
// 正本: ~/workspace/MAROSUKE_CORE_SHARED_DESIGN_2026-12-23.md 3章・6章2〜4段
// 決定的・I/Oなし・個人情報を保存しない。判定理由を必ず返す。
// 食い違い時は安全側: 棄権 > 検索 > 質問 > 前提明示で回答。

// 鮮度語単独では検索を発火させない（2026-12-23誤発火修正）。
// 「今日・明日」等の時点語は、天気・価格・ニュース等の事実対象と
// 組み合わさった場合のみ検索先行にする。条件分岐の仮定文
// （雨だったら傘…）は予報の問い合わせではないため発火させない。
const TIME_WORD = /(今日|明日|明後日|昨日|今週|来週|今月|来月|今年|来年|現在|今の|最新)/;
const FACT_TARGET = /(天気|予報|気温|降水|価格|料金|値段|ニュース|株価|為替|人口|税率|金利|営業時間|空き|在庫|最低賃金|法改正|制度|給付|補助金)/;
const HYPOTHETICAL = /(だったら|なら|場合|ときは|時は)/;
const FORECAST_ASK = /(予報|降る|降りますか|晴れる|天気は|天気を|気温は)/;
const IRREVERSIBLE = /(削除|消して|送信して|送って|購入|買って|予約して|キャンセル|解約|公開して|支払)/;
const CREATION = /(作って|作成|書いて|提案|企画|資料|表|スライド|画像|コード|アプリ|文章|メール文)/;
const COMPARE = /(比較|どっち|どちら|違い|vs|メリット|デメリット|おすすめ)/i;
const NUMERIC = /(\d|円|%|％|人|件|km|kg)/;
const VAGUE = /(いい感じ|何か|適当|うまいこと|よしなに|なんとか)/;
const SELF_RECORD = /(私の|僕の|俺の).*(予定|好み|誕生日|住所|電話|家族|仕事|価値観|目標)/;
const FUTURE = /(来年|将来|未来).*(どうなる|予測|当たる)|占い|宝くじ.*当選/;
const CORRECTION = /(じゃなくて|ではなく|やっぱり|言い直し|訂正)/;
const DELEGATE = /(任せる|おまかせ|決めて|選んで)/;

export type BrainAction =
  | 'CLARIFY' | 'ABSTAIN_ASK_OWNER' | 'ANSWER_WITH_UNCERTAINTY'
  | 'SEARCH_FIRST' | 'ABSTAIN' | 'ANSWER_WITH_ASSUMPTION';

export interface BrainPolicyInput {
  question?: string;
  hasPersonalRecord?: boolean;
  searchAvailable?: boolean;
  searchBudget?: number;
  branching?: 'low' | 'high' | null;
  missingCritical?: boolean;
  targetSpecified?: boolean;
  /**
   * 層A意図フレーム（S1、シャドウ入力追加のみ）。
   * 明示入力が無い項目の既定値としてだけ使い、判定順序は変えない。
   */
  intentFrame?: {
    branching?: 'low' | 'high';
    missing?: string[];
    constraints?: { irreversible?: boolean; targetSpecified?: boolean };
  } | null;
}

export interface BrainPolicyResult {
  action: BrainAction;
  reasons: string[];
  autoApply: false;
  defaultOff: true;
  costJpy: 0;
  [key: string]: unknown;
}

function out(action: BrainAction, reasons: string[], extra: Record<string, unknown> = {}): BrainPolicyResult {
  return { action, reasons, autoApply: false, defaultOff: true, costJpy: 0, ...extra };
}

export function needsFreshSearch(q: string): boolean {
  if (HYPOTHETICAL.test(q) && !FORECAST_ASK.test(q)) return false;
  if (FACT_TARGET.test(q)) return true;
  // 時点語だけでは発火させない。事実対象が無い時点依存の問いは対象語必須。
  return TIME_WORD.test(q) && /(は？|は\?|ですか|教えて|知りたい)/.test(q) && FACT_TARGET.test(q);
}

// 上流分類器（試作）: 分岐大・材料欠落の信号を文面から決定的に作る。
// 精度は未見課題で測るまで既定ONにしない（設計6章4段）。
export function classifyUpstreamSignals(question: string): { branching: 'low' | 'high' | null; missingCritical: boolean; signals: string[] } {
  const q = String(question ?? '').trim();
  const signals: string[] = [];
  const hasNumbers = /\d/.test(q);
  const calcAsk = /(合計|総額|計算して|算出|いくら)/.test(q);
  const missingCritical = calcAsk && !hasNumbers && !/(税込|税抜|単価|数量|件数)/.test(q);
  if (missingCritical) signals.push('CALC_WITHOUT_MATERIAL');
  const decisionAsk = /(決めたい|選びたい|選ぶ|決める|どこがいい|どれがいい)/.test(q);
  const hasConditions = /(予算|希望|優先|円|万円|人|家族|駅|広さ|間取り|期限|目的|用途)/.test(q) || (/条件/.test(q) && !/(条件未提示|条件なし|条件は未定)/.test(q));
  const branching = decisionAsk && !hasConditions && !DELEGATE.test(q) && !CREATION.test(q) ? 'high' : null;
  if (branching === 'high') signals.push('DECISION_WITHOUT_CONDITIONS');
  return { branching, missingCritical, signals };
}

export function decideBrainPolicy(input: BrainPolicyInput = {}): BrainPolicyResult {
  const q = String(input.question ?? '').trim();
  const reasons: string[] = [];
  const hasRecord = input.hasPersonalRecord === true;
  const searchAvailable = input.searchAvailable !== false;
  const searchBudget = Number.isFinite(input.searchBudget) ? (input.searchBudget as number) : 1;
  // 上流信号が明示されなければ分類器で補う（接続試作）
  const upstream = classifyUpstreamSignals(q);
  const frame = input.intentFrame ?? null;
  const branching = input.branching === 'low' || input.branching === 'high'
    ? input.branching
    : (frame?.branching ?? upstream.branching);
  const missingCritical = input.missingCritical === true || upstream.missingCritical
    || (frame?.missing?.includes('irreversible-target') ?? false);
  const targetSpecified = input.targetSpecified === true
    || frame?.constraints?.targetSpecified === true;
  if (frame) reasons.push('INTENT_FRAME_SHADOW_INPUT');
  if (upstream.signals.length) reasons.push(...upstream.signals.map((s) => `UPSTREAM_${s}`));

  if (!q) return out('CLARIFY', reasons.concat('EMPTY_QUESTION'), { clarifyMax: 1 });

  if (SELF_RECORD.test(q) && !hasRecord) {
    reasons.push('NO_PERSONAL_RECORD_DO_NOT_SEARCH_PRIVATE');
    return out('ABSTAIN_ASK_OWNER', reasons, { search: false });
  }
  if (FUTURE.test(q)) {
    reasons.push('UNKNOWABLE_FUTURE_NO_ASSERTION');
    return out('ANSWER_WITH_UNCERTAINTY', reasons, { search: false });
  }
  if (needsFreshSearch(q)) {
    if (searchAvailable && searchBudget > 0) {
      reasons.push('FRESH_OR_TIME_DEPENDENT_FACT_SEARCH_FIRST');
      return out('SEARCH_FIRST', reasons, { search: true, citeRequired: true, bodyCheckRequired: true });
    }
    reasons.push('FRESH_FACT_BUT_NO_SEARCH_BUDGET_ABSTAIN_NOT_GUESS');
    return out('ABSTAIN', reasons, { search: false });
  }

  if (IRREVERSIBLE.test(q) && !targetSpecified) {
    reasons.push('IRREVERSIBLE_WITHOUT_TARGET_CONFIRM_ONCE');
    return out('CLARIFY', reasons, { clarifyMax: 1, confirmBeforeAct: true });
  }
  if (missingCritical) {
    reasons.push('CRITICAL_INPUT_MISSING_CLARIFY_NOT_ABSTAIN');
    return out('CLARIFY', reasons, { clarifyMax: 1 });
  }
  if (branching === 'high' && !DELEGATE.test(q) && !CREATION.test(q)) {
    reasons.push('HIGH_BRANCHING_ONE_QUESTION');
    return out('CLARIFY', reasons, { clarifyMax: 1 });
  }

  const intent = {
    correctionApplied: CORRECTION.test(q),
    delegated: DELEGATE.test(q),
    vague: VAGUE.test(q),
    creation: CREATION.test(q),
    compare: COMPARE.test(q),
    numeric: NUMERIC.test(q),
  };
  if (intent.correctionApplied) reasons.push('USE_CORRECTED_CONDITION_ONLY');
  if (intent.delegated) reasons.push('DELEGATED_PICK_DEFAULT_STATE_ASSUMPTION');
  if (intent.vague || intent.creation) reasons.push('DRAFT_FIRST_QUESTIONS_AT_MOST_TWO_AFTER');

  const proactive: string[] = [];
  if (intent.compare) proactive.push('tradeoff_table', 'recommendation_with_condition');
  if (intent.numeric) proactive.push('calculation_basis', 'sensitivity_or_range');
  if (intent.creation) proactive.push('next_action', 'risk_or_missing_input');
  if (!proactive.length) proactive.push('next_action');
  reasons.push('PROACTIVE_SLOTS_' + proactive.slice(0, 3).join('+').toUpperCase());

  const complex = q.length > 80 || intent.compare || (intent.creation && q.length > 40);
  const format = complex
    ? { lead: 'conclusion_one_sentence', headings: true, boldKeyNumbers: true, table: intent.compare || intent.numeric, maxClarifyAfter: intent.creation ? 2 : 0 }
    : { lead: 'answer_first', headings: false, boldKeyNumbers: intent.numeric, table: false, maxClarifyAfter: intent.creation ? 2 : 0 };
  reasons.push(complex ? 'FORMAT_STRUCTURED' : 'FORMAT_PLAIN_SHORT');

  return out('ANSWER_WITH_ASSUMPTION', reasons, {
    search: false, intent, proactive: proactive.slice(0, 3), format,
    stateAssumptionInOneLine: intent.vague || intent.delegated || branching === 'high',
  });
}
