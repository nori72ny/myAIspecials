// Antigravity制作スライス（2026-12-27、識別子 ANTIGRAVITY-JARVIS-SLICE-20261227）の
// 要旨仕様を実物照合し、既存に無い分だけを取り込んだ隔離モジュール。
// 既存: 曖昧2択チップ・拒否文固定形式・不可逆語の拒否（GuidePlanner）、
// 緊急停止の否定ガード（EmergencyStop）。不足: 一般依頼の否定文脈ガード、
// 明示5分類、無言防止8状態、不可逆操作の確認束縛（計画束縛・既定やめる・
// 時間切れ自動実行なし・改ざん/再生検出）。
// 本モジュールは判定の導出のみ。実行・承認・外部送信・保持はしない。

export type JarvisRequestClass =
  | 'guide' // 場所案内
  | 'answer' // 端末内で答えられる質問
  | 'operation' // 操作代行（現段は拒否）
  | 'irreversible' // 不可逆操作（確認必須）
  | 'ambiguous'; // 曖昧（2択で聞き返す）

export type JarvisGuardVerdict = {
  classification: JarvisRequestClass;
  negated: boolean;
  message: string;
  choices?: { label: string; request: string }[];
  requiresScreenConfirmation: boolean;
};

const IRREVERSIBLE = ['送信', '削除', '消して', '購入', '買って', '注文', '支払', '解約'];
const OPERATION = ['押して', '開いて', 'タップ', 'クリック', '起動して', '実行して'];
const GUIDE = ['どこ', '場所', '見せて', '示して'];
const ANSWER = ['何時', '何日', 'いくつ', '教えて'];
// 一般否定: 動詞直後の否定形。「止めないで」等は緊急停止側で処理済みだが、
// ここでは操作・不可逆語に付いた否定を「実行しない依頼」として扱う。
const NEGATION = /(ないで|しないで|するな|せずに|ないでください|しなくていい)/;
const VAGUE = /^(あれ|それ|これ)(を)?(やって|お願い)|^いい感じに|^適当に|^なんとかして/;

export function classifyJarvisRequest(raw: string): JarvisGuardVerdict {
  const text = raw.trim();
  if (!text || VAGUE.test(text)) {
    return {
      classification: 'ambiguous', negated: false,
      message: 'どちらですか。選んでください。',
      choices: [
        { label: '場所を教えて', request: '設定はどこ？' },
        { label: '質問に答えて', request: '今何時ですか' },
      ],
      requiresScreenConfirmation: false,
    };
  }
  const negated = NEGATION.test(text);
  if (negated) {
    // 否定文脈では操作・不可逆語があっても実行系に分類しない。
    return {
      classification: 'answer', negated: true,
      message: '承知しました。実行しません。',
      requiresScreenConfirmation: false,
    };
  }
  if (IRREVERSIBLE.some((w) => text.includes(w))) {
    return {
      classification: 'irreversible', negated: false,
      message: '取り消せない操作です。画面のボタンで確認してください。既定は「やめる」です。',
      requiresScreenConfirmation: true,
    };
  }
  if (OPERATION.some((w) => text.includes(w))) {
    return {
      classification: 'operation', negated: false,
      message: '操作の代行はしません。場所を示すことはできます。',
      requiresScreenConfirmation: false,
    };
  }
  if (GUIDE.some((w) => text.includes(w))) {
    return { classification: 'guide', negated: false, message: '場所を示します（押しません）。', requiresScreenConfirmation: false };
  }
  if (ANSWER.some((w) => text.includes(w))) {
    return { classification: 'answer', negated: false, message: '答えます。', requiresScreenConfirmation: false };
  }
  return {
    classification: 'ambiguous', negated: false,
    message: 'どちらですか。選んでください。',
    choices: [
      { label: '場所を教えて', request: '設定はどこ？' },
      { label: '質問に答えて', request: '今何時ですか' },
    ],
    requiresScreenConfirmation: false,
  };
}

// 無言防止: 全8状態で必ず文言を返す（空文字を返さない）。
export type JarvisSilenceState =
  | 'listening' | 'thinking' | 'awaiting-confirmation' | 'executing'
  | 'done' | 'refused' | 'timed-out' | 'stopped';

const SILENCE_MESSAGES: Record<JarvisSilenceState, string> = {
  listening: '聞いています。',
  thinking: '考えています。少しお待ちください。',
  'awaiting-confirmation': '画面のボタンで確認してください。声の「はい」は承認になりません。',
  executing: '実行中です。緊急停止ボタンで止められます。',
  done: '終わりました。',
  refused: 'できません。理由と次の手をお伝えします。',
  'timed-out': '確認に時間がかかっています。操作は実行されていません。',
  stopped: '緊急停止しました。再開は画面のボタンからです。',
};

export function jarvisSilenceMessage(state: JarvisSilenceState): string {
  return SILENCE_MESSAGES[state];
}

// 不可逆確認の束縛: 計画ハッシュ＋期限＋単回使用。改ざん・再生・期限切れは拒否。
// 時間切れで自動実行はしない（既定やめる）。
export type JarvisConfirmation = {
  planHash: string;
  expiresAtMs: number;
  nonce: string;
};

export function hashJarvisPlan(planText: string): string {
  let h = 5381;
  for (let i = 0; i < planText.length; i++) h = ((h << 5) + h + planText.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

export function issueJarvisConfirmation(planText: string, nowMs: number, ttlMs = 120_000): JarvisConfirmation {
  return { planHash: hashJarvisPlan(planText), expiresAtMs: nowMs + ttlMs, nonce: `${nowMs}-${hashJarvisPlan(planText + nowMs)}` };
}

export class JarvisConfirmationGate {
  private usedNonces = new Set<string>();
  confirm(conf: JarvisConfirmation, planText: string, nowMs: number): { ok: boolean; reason: string } {
    if (nowMs > conf.expiresAtMs) return { ok: false, reason: '期限切れです。自動では実行しません。' };
    if (hashJarvisPlan(planText) !== conf.planHash) return { ok: false, reason: '計画が変わっています。確認し直してください。' };
    if (this.usedNonces.has(conf.nonce)) return { ok: false, reason: 'この確認は使用済みです。' };
    this.usedNonces.add(conf.nonce);
    return { ok: true, reason: '確認できました。' };
  }
}
