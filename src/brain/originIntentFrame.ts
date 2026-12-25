// 層A 意図フレーム（脳みそ強化 S1、シャドウ専用・既定OFF前提、未配線）
// 正本: BRAIN_STRENGTHEN_DESIGN_2026-12-25.md 3章層A・4章S1
// 決定的・I/Oなし・個人情報を保存しない。根拠のない推定はしない
// （背景・目的は明示マーカーがある場合のみ、なければ null）。
// 判定理由（reasonCodes）を必ず返す。表示・実行には影響しない。

export type IntentDeliverableType =
  | 'document' | 'table' | 'image' | 'code' | 'file' | 'answer' | 'unknown';

export interface IntentFrameMaterial {
  kind: 'attachment' | 'named-file' | 'inline-numeric' | 'inline-text' | 'memory-ref';
  /** 根拠スパン（依頼文中の該当文字列）。記憶参照はIDのみ。 */
  evidence: string;
}

export interface IntentFrame {
  /** 明示された目的のみ。根拠がなければ null（捏造しない）。 */
  purpose: { text: string; evidence: string } | null;
  deliverable: {
    type: IntentDeliverableType;
    /** 主辞（成果物を表す名詞）。特定できなければ null。 */
    headNoun: string | null;
    format: string | null;
    saveDestination: string | null;
  };
  materials: IntentFrameMaterial[];
  /**
   * ファイル役割の構造判定（外部助言 2026-12-25 採用）:
   * キーワードでなく、読み取り/書き込み操作との位置関係で
   * 源泉（source）/終端（sink）/両方/不明を決める。
   * 不明は推測せず unknown とし、上位でエスカレーションする。
   */
  fileRoles: Array<{
    name: string;
    role: 'source' | 'sink' | 'source-and-sink' | 'unknown';
    evidence: string;
  }>;
  /** 記憶参照の出所・鮮度・競合処理（IDのみ、原文は渡さない）。 */
  memoryRefs: Array<{
    id: string;
    provenance: 'consent-item-id';
    freshness: 'fresh' | 'stale' | 'unknown';
    conflictPolicy: 'escalate-if-conflict';
  }>;
  constraints: {
    /** 否定・除外された操作/対象（例: 検索、画像）。 */
    exclusions: string[];
    irreversible: boolean;
    targetSpecified: boolean;
  };
  /** 分岐度: 成果物型が一意か・材料が閉じているか・不可逆か。 */
  branching: 'low' | 'high';
  missing: string[];
  /** 前提を1行で明示するための文。分岐が大きい場合は null。 */
  assumptionLine: string | null;
  /** 大きく分かれる場合のみ、選択肢付きの1問。それ以外は null。 */
  clarifyQuestion: { question: string; options: string[] } | null;
  reasonCodes: string[];
  shadowOnly: true;
  defaultOff: true;
  costJpy: 0;
}

const PURPOSE_MARKER = /(?:目的は|目的として|のために|の為に|向けに|用に)([^、。,.!?？！]{2,60})/;
const FILE_NAME = /[A-Za-z0-9_@/-]+\.[A-Za-z0-9_-]{1,12}|[\u3040-\u30ff\u4e00-\u9fffー]{1,20}\.(?:txt|md|pdf|csv|json|yaml|yml|docx|xlsx|pptx|png|jpe?g|gif|svg|html|ts|js|py)/g;
const SAVE_DEST = /(?:ファイル|[^、。,.!?？！\s]{1,40}\.[a-z0-9_-]{1,12}|pdf|csv|excel|テキスト|マークダウン)(?:に|へ|として|で)(?:保存|出力|書き出し|エクスポート|書いて|書き込|記録)/i;
const IRREVERSIBLE = /(削除|消して|送信して|送って|購入|買って|予約して|キャンセル|解約|公開して|支払)/;
const VAGUE = /(いい感じ|何か|適当|うまいこと|よしなに|なんとか)/;
const DELEGATE = /(任せる|おまかせ|決めて|選んで)/;

// 主辞判定（外部助言 2026-12-25）: 成果物の型は生成動詞ではなく
// 主辞（対象名詞）で決める。「ポスターの文案」は文書、
// 「アイコン生成スクリプト」はコード。ファイル名内の名詞は除く。
const HEAD_NOUNS: Array<{ type: IntentDeliverableType; pattern: RegExp }> = [
  { type: 'code', pattern: /(スクリプト|プログラム|コード|関数|アプリ|api|sql|クエリ)/i },
  { type: 'image', pattern: /(画像|絵|イラスト|写真|壁紙|似顔絵|挿絵|表紙|アイコン|ロゴ|ポスター|バナー|サムネイル|風景画|肖像画)/ },
  { type: 'table', pattern: /(表|一覧|リスト|csv|スプレッドシート)/i },
  { type: 'document', pattern: /(文案|文章|レポート|報告書|提案書|企画書|議事録|メモ|資料|文書|ドキュメント|メール文|下書き|台本|手順書|仕様書|契約書|要約|まとめ)/ },
  { type: 'file', pattern: /(ファイル|フォルダ)/ },
];
const BLOCKING_PREDICATE = /(探して|調べて|説明して|圧縮して|作り方|整理方法|教えて)/;
const CREATION_VERB = /(作って|作成|書いて|描いて|生成|用意して|まとめて|考えて|提案して|ほしい|お願い)/;
const EXCLUSION = /([^、。,.!?？！を]{1,16}?)(?:は不要|不要です|は要らない|しないで|使わないで|作らなくていい|ではなく|じゃなくて|なしで|抜きで|せずに|作らずに|調べずに)/g;

function maskFileNames(value: string): string {
  return value.replace(FILE_NAME, ' namedfile ');
}

export function parseIntentFrame(
  request: string,
  options: {
    hasAttachment?: boolean;
    memoryRefIds?: string[];
    memoryRefs?: Array<{ id: string; updatedAt?: string }>;
    nowIso?: string;
  } = {},
): IntentFrame {
  const raw = String(request ?? '').trim();
  const value = raw.normalize('NFKC');
  const masked = maskFileNames(value);
  const reasonCodes: string[] = [];

  const purposeMatch = value.match(PURPOSE_MARKER);
  const purpose = purposeMatch
    ? { text: purposeMatch[1].trim(), evidence: purposeMatch[0] }
    : null;
  reasonCodes.push(purpose ? 'PURPOSE_EXPLICIT' : 'PURPOSE_NOT_STATED_NULL');

  // 成果物型: 主辞＋生成動詞。阻害述語（探す・説明・作り方等）では
  // 生成成果物にしない。
  let deliverableType: IntentDeliverableType = 'unknown';
  let headNoun: string | null = null;
  const blocking = BLOCKING_PREDICATE.test(masked) && !CREATION_VERB.test(masked.replace(BLOCKING_PREDICATE, ''));
  const hasSaveDestination = SAVE_DEST.test(value);
  for (const row of HEAD_NOUNS) {
    // 「議事録を作ってファイルに保存」ではファイルは保存先であり
    // 成果物の主辞ではない。
    if (row.type === 'file' && hasSaveDestination) continue;
    const m = masked.match(row.pattern);
    if (m) {
      // 「ポスターの文案」型: 後ろの主辞が型を決めるため、最後に
      // 現れる主辞を採用する。
      const idx = masked.lastIndexOf(m[0]);
      if (headNoun === null || idx >= masked.lastIndexOf(headNoun)) {
        deliverableType = row.type;
        headNoun = m[0];
      }
    }
  }
  // 強述語「〜を描いて」は視覚主辞が無くても画像成果物が一意
  // （描いてある＝描写済み、グラフ・表は除く）。
  if (deliverableType === 'unknown') {
    const strongDraw = masked.match(/([^、。,.!?？！\s]{1,24})を描いて(?!ある|いる)/);
    if (strongDraw && !/(グラフ|チャート|表|文章|文書)$/.test(strongDraw[1])) {
      deliverableType = 'image';
      headNoun = strongDraw[1];
      reasonCodes.push('DELIVERABLE_STRONG_DRAW');
    }
  }
  if (blocking && deliverableType !== 'unknown') {
    deliverableType = 'answer';
    reasonCodes.push('BLOCKING_PREDICATE_ANSWER');
  } else if (deliverableType !== 'unknown') {
    reasonCodes.push('DELIVERABLE_HEAD_NOUN');
  }
  if (deliverableType === 'unknown' && /(ですか|ますか|でしょうか|[？?])\s*$|教えて|知りたい/.test(value)) {
    deliverableType = 'answer';
    reasonCodes.push('DELIVERABLE_QUESTION_ANSWER');
  }

  const formatMatch = value.match(/(表形式|箇条書き|pdf|csv|excel|マークダウン|スライド|a4)/i);
  const saveMatch = value.match(SAVE_DEST);
  const saveDestination = saveMatch ? saveMatch[0] : null;
  if (saveDestination) reasonCodes.push('SAVE_DESTINATION_EXPLICIT');

  const materials: IntentFrameMaterial[] = [];
  if (options.hasAttachment) materials.push({ kind: 'attachment', evidence: 'attachment' });
  for (const m of value.matchAll(FILE_NAME)) {
    materials.push({ kind: 'named-file', evidence: m[0] });
  }
  if (/\d/.test(value) && /(合計|平均|集計|計算|円|%|％|件|人)/.test(value)) {
    materials.push({ kind: 'inline-numeric', evidence: 'inline-numeric' });
  }
  const memoryRefs: IntentFrame['memoryRefs'] = [];
  const nowMs = options.nowIso ? Date.parse(options.nowIso) : Number.NaN;
  const refInputs: Array<{ id: string; updatedAt?: string }> = [
    ...(options.memoryRefIds ?? []).map((id) => ({ id: String(id) })),
    ...(options.memoryRefs ?? []).map((r) => ({ id: String(r.id), updatedAt: r.updatedAt })),
  ];
  for (const ref of refInputs) {
    // 記憶参照はIDのみ（原文・自由文は渡さない）。
    materials.push({ kind: 'memory-ref', evidence: ref.id });
    const updatedMs = 'updatedAt' in ref && ref.updatedAt ? Date.parse(ref.updatedAt) : Number.NaN;
    const freshness = Number.isFinite(updatedMs) && Number.isFinite(nowMs)
      ? (nowMs - updatedMs <= 180 * 24 * 60 * 60 * 1000 ? 'fresh' : 'stale')
      : 'unknown';
    memoryRefs.push({
      id: ref.id, provenance: 'consent-item-id', freshness,
      conflictPolicy: 'escalate-if-conflict',
    });
  }
  if (materials.length) reasonCodes.push('MATERIAL_PRESENT');

  // ファイル役割: 同じ節の中で読み取り操作に掛かれば源泉、
  // 保存/書き込みの宛先なら終端。両方なら source-and-sink、
  // どちらでもなければ unknown（推測しない）。
  const fileRoles: IntentFrame['fileRoles'] = [];
  for (const m of value.matchAll(FILE_NAME)) {
    const name = m[0];
    if (fileRoles.some((r) => r.name === name)) continue;
    const idx = m.index ?? 0;
    const clauseStart = Math.max(
      value.lastIndexOf('、', idx), value.lastIndexOf('。', idx), 0,
    );
    const clauseEndRaw = value.slice(idx).search(/[、。]/);
    const clause = value.slice(clauseStart, clauseEndRaw < 0 ? undefined : idx + clauseEndRaw);
    const isSource = /(読|開|確認|内容|中身|見て|チェック|要約|翻訳|校正)/.test(clause);
    const isSink = /(保存|出力|書き出し|エクスポート|書いて|書き込|記録|上書き)/.test(clause)
      && clause.indexOf(name) < clause.search(/(保存|出力|書き出し|エクスポート|書いて|書き込|記録|上書き)/);
    const role = isSource && isSink ? 'source-and-sink'
      : isSource ? 'source' : isSink ? 'sink' : 'unknown';
    fileRoles.push({ name, role, evidence: clause.trim() });
  }
  if (fileRoles.length) reasonCodes.push('FILE_ROLE_STRUCTURAL');

  const exclusions: string[] = [];
  for (const m of value.matchAll(EXCLUSION)) {
    const noun = m[1].replace(/^(?:は|を|が|に|の|で)+/, '').trim();
    if (noun && !exclusions.includes(noun)) exclusions.push(noun);
  }
  if (exclusions.length) reasonCodes.push('EXCLUSION_SCOPED');

  const irreversible = IRREVERSIBLE.test(value);
  const targetSpecified = materials.some((m) => m.kind === 'named-file')
    || /「[^」]{1,80}」/.test(value)
    || /(?:この|その|あの)(?:ファイル|文書|資料|メール|予約|注文)/.test(value);
  if (irreversible) reasonCodes.push(targetSpecified ? 'IRREVERSIBLE_TARGET_SPECIFIED' : 'IRREVERSIBLE_TARGET_UNSPECIFIED');

  const missing: string[] = [];
  if (deliverableType === 'unknown') missing.push('deliverable-type');
  if (irreversible && !targetSpecified) missing.push('irreversible-target');
  const vague = VAGUE.test(value);
  if (vague && deliverableType === 'unknown') missing.push('concrete-deliverable');

  const delegated = DELEGATE.test(value);
  const branching: 'low' | 'high' = !delegated
    && (missing.includes('irreversible-target')
      || (deliverableType === 'unknown' && vague))
    ? 'high'
    : 'low';
  reasonCodes.push(branching === 'high' ? 'BRANCHING_HIGH' : 'BRANCHING_LOW');

  const clarifyQuestion = branching === 'high'
    ? {
        question: missing.includes('irreversible-target')
          ? '対象を特定してください。どれに対して実行しますか。'
          : '成果物の種類を教えてください。',
        options: missing.includes('irreversible-target')
          ? ['対象を指定する', '実行しない']
          : ['文書', '表', '画像', 'コード'],
      }
    : null;

  const assumptionLine = branching === 'low' && deliverableType !== 'unknown'
    ? `前提: 成果物は${headNoun ?? deliverableType}として進めます。`
    : null;

  return {
    purpose,
    deliverable: {
      type: deliverableType,
      headNoun,
      format: formatMatch ? formatMatch[1] : null,
      saveDestination,
    },
    materials,
    fileRoles,
    memoryRefs,
    constraints: { exclusions, irreversible, targetSpecified },
    branching,
    missing,
    assumptionLine,
    clarifyQuestion,
    reasonCodes,
    shadowOnly: true,
    defaultOff: true,
    costJpy: 0,
  };
}
