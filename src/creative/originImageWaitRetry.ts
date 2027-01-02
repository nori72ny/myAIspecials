// 画像生成の待ち表示・自動再試行（PR #1853 是正版・A1.5）
// 配置先: src/creative/originImageWaitRetry.ts（既存ファイルの置き換え）
//
// 是正点（2026-12-21 夜間競争 ORIGINレーン、実サーバーコード列挙に基づく）:
// 1. 再試行は許可リスト方式。サーバー生成catchは503で、
//    NON_RETRYABLE_GENERATION_CODES（14件）以外は未知コードでも
//    retryable=true を返すため、クライアント側で「知らないコードは
//    再試行しない」を構造で守る。安全・枠・課金・認証・権利系は
//    retryable=true でも絶対に再試行しない（費用$0・安全の絶対条件）。
// 2. 無言再試行をやめる。再試行中であることと、40秒超の停止案内を
//    全phaseで表示する。NaN・負数・無限大の経過秒は防御する。
// 3. 簡略化再生成の安全弁。空・極短・参照画像付き・切り捨てが起きる
//    長さでは再生成せず、英語依頼には英語の接尾辞を付ける。
// 4. 分母つき記録（セッション内集計のみ、enum・件数のみ。
//    プロンプト本文・個人情報は保存しない。新規永続化は入れない）。
// 5. 分母整合ガード（2026-12-21 23:13追補）: 率の分母は完了件数とし、
//    二重記録・試行水増し・結末と試行数の不整合があれば率は全て
//    null（未測定）に倒す。進行中（未完了の試行がある間）も未測定。
// 6. 敵対是正（2026-12-21 23:31追補、probe-beforeで実証した穴への対処）:
//    a. 汎用5xx正規表現を廃止し、HTTPコードは500/502/503/504の完全一致
//       のみ（511認証・509帯域・507・599未知を許可していた）。
//    b. 絶対禁止カテゴリ（安全・機密・枠・課金・無料証明・価格証拠・
//       認証・権利・停止・質問フロー等）のトークンを含むコードは、
//       許可リスト・criticより先に遮断する（二重防御。将来の許可リスト
//       追加ミスでも禁止カテゴリは再試行されない）。
//    c. 汎用コード RASTER_GENERATION_FAILED は原因不明のため無条件許可を
//       廃止。サーバーが「一過性原因・無料証明済み・価格証拠鮮度内」を
//       明示証明したときだけ許可（証明欄が無い現行サーバーでは再試行
//       されない＝安全側へ倒れる。サーバー側証明欄は別スライス）。
//    d. 再試行には文脈が必須（利用者停止でない・409質問フローでない、
//       を明示falseで渡す）。文脈不明・停止済み・状態コードが認証/課金/
//       競合/枠系（401/402/403/409/429）なら再試行しない。
//    e. critic簡略化は参照画像なしを明示falseで要求し（未指定・文字列
//       "false"等は遮断）、ゼロ幅・制御文字だけの依頼文も遮断する。
//    f. 状態レス判定だけでは attempt リセット・二重実行・遅延中の停止を
//       止められないため、リクエスト単位の再試行ゲート
//       （createImageRetryGate、1回だけ消費可・停止で無効化）を追加。
//       遅延後にゲート消費を確認してから2回目を実行すること。
//    g. 台帳は例外を投げない（計測が生成・停止フローを壊さない）。
//       invalidRecords>0 の間は measured=false（配線ミスの証拠がある
//       台帳で率を語らない）。
// 7. B案追加（2026-12-22）: generic_unattested のコード別件数
//    （検証済みコード形式のみ保持、欠落・形式外は固定ラベル）、
//    簡略化の意図保護（複数被写体・背景/場面・文字指定と矛盾する
//    節を外す）、再試行表示の明示（2回目・簡略化の事実）。
export type OriginImageWaitPhase = 'designing' | 'drawing' | 'checking';

export type OriginImageWaitOptions = {
  /** 2回目（自動再試行）の待ちであることを利用者に伝える。 */
  retrying?: boolean;
  /** 簡略化して再生成している事実を利用者に伝える（retrying時のみ）。 */
  simplified?: boolean;
};

function safeElapsedSec(elapsedSec: number): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0) return 0;
  return Math.floor(elapsedSec);
}

export function buildImageWaitText(
  phase: OriginImageWaitPhase,
  language: 'ja' | 'en',
  elapsedSec: number,
  options?: OriginImageWaitOptions,
): string {
  const s = safeElapsedSec(elapsedSec);
  const retrying = options?.retrying === true;
  const simplified = retrying && options?.simplified === true;
  if (language === 'en') {
    if (retrying) {
      const base = simplified
        ? `Fixing what the check flagged and drawing again (attempt 2, slightly simplified, ${s}s)`
        : `The first try did not work, so it is drawing again (attempt 2, ${s}s, usually 10–40s)`;
      return s >= 40 ? `${base}. You can stop it anytime` : base;
    }
    if (s < 3) {
      if (phase === 'checking') return 'Checking the brightness and that the content is really there';
      return phase === 'designing' ? 'Designing the image' : 'Drawing the image';
    }
    if (s >= 40) return `This is taking a while (${s}s). You can stop it anytime`;
    if (phase === 'checking') {
      return `Checking the brightness and that the content is really there (${s}s)`;
    }
    if (phase === 'designing') return `Designing the image (${s}s, usually 10–40s)`;
    if (s < 15) return `Drawing the image (${s}s, usually 10–40s)`;
    return `Still drawing (${s}s)`;
  }
  if (retrying) {
    const base = simplified
      ? `確認で直して、もう一度描いています（2回目・内容を少し簡略化しました・${s}秒）`
      : `1回目がうまくいかなかったため、もう一度描いています（2回目・${s}秒・目安10〜40秒）`;
    return s >= 40 ? `${base}。止めることもできます` : base;
  }
  if (s < 3) {
    if (phase === 'checking') return '明るさが潰れていないか、中身が描かれているかを確認しています';
    return phase === 'designing' ? '絵の設計をしています' : '絵を描いています';
  }
  if (s >= 40) return `時間がかかっています（${s}秒）。止めることもできます`;
  if (phase === 'checking') {
    return `明るさが潰れていないか、中身が描かれているかを確認しています（${s}秒）`;
  }
  if (phase === 'designing') return `絵の設計をしています（${s}秒・目安10〜40秒）`;
  if (s < 15) return `絵を描いています（${s}秒・目安10〜40秒）`;
  return `もう少しお待ちください。絵を描いています（${s}秒）`;
}

export type OriginImageRetryPlan =
  | { retry: true; delayMs: number; simplify: boolean }
  | { retry: false; reason: string };

export type OriginImageRetryContext = {
  /** 利用者が停止操作をしていないこと。明示falseが必須（不明は再試行しない）。 */
  userStopped?: boolean;
  /** 409質問フロー中でないこと。明示falseが必須。 */
  questionFlow?: boolean;
  /** サーバー応答の状態コード（分かる場合）。認証/課金/競合/枠系は遮断する。 */
  httpStatus?: number;
  /** 汎用コード用: サーバーが一過性原因と証明したか（明示trueのみ有効）。 */
  genericCauseAttestedTransient?: boolean;
  /** 汎用コード用: 無料証明（$0）が確認済みか（明示trueのみ有効）。 */
  freeProofVerified?: boolean;
  /** 汎用コード用: 価格証拠が鮮度内か（明示trueのみ有効）。 */
  priceEvidenceFresh?: boolean;
};

export type OriginImageRetryOptions = {
  /** 簡略化再生成の安全弁判定に使う依頼文（保存しない）。 */
  prompt?: string;
  /** 参照画像付き編集では簡略化再生成をしない。明示falseが必須。 */
  hasReferenceImage?: boolean;
  /** 再試行文脈。未指定・不明な項目がある場合は再試行しない。 */
  context?: OriginImageRetryContext;
};

const CRITIC_REJECTED_CODES = new Set([
  'RASTER_SEMANTIC_CRITIC_REJECTED',
  'RASTER_STRUCTURAL_CRITIC_REJECTED',
]);

/**
 * 一過性として再試行してよい既知コードだけを列挙する（許可リスト）。
 * 実サーバーコード列挙（rasterImageV15Router /
 * cloudflareWorkersAiErrorV15 / 生成パイプライン、2026-12-21読み取り）に
 * 基づく。ここに無いコードは、サーバーが retryable=true を返しても
 * 再試行しない。新しいコードを足すときは、費用$0・安全・枠の観点で
 * 一過性であることを確認してから1件ずつ追加すること。
 */
const TRANSIENT_RETRY_CODES = new Set([
  // Cloudflare内部コード3040（容量不足）。分類器が明示的に
  // retryable=true とする唯一の容量系コード。
  'CLOUDFLARE_WORKERS_AI_CAPACITY_UNAVAILABLE',
  // 分類器のHTTPコードは完全一致のみ。汎用5xx正規表現は511（認証）・
  // 509（帯域）・507・599（未知）まで許可してしまうため使わない。
  'CLOUDFLARE_WORKERS_AI_HTTP_500',
  'CLOUDFLARE_WORKERS_AI_HTTP_502',
  'CLOUDFLARE_WORKERS_AI_HTTP_503',
  'CLOUDFLARE_WORKERS_AI_HTTP_504',
]);

/**
 * 汎用フォールバック。原因不明（安全・課金・無料証明失敗等を内包
 * しうる）ため、サーバーの明示証明があるときだけ再試行する。
 */
const GENERIC_UNATTESTED_CODE = 'RASTER_GENERATION_FAILED';

/**
 * 絶対に再試行しないカテゴリのトークン。許可リスト・critic判定より
 * 先に照合する二重防御で、将来許可リストへ誤って追加されても遮断する。
 */
const NEVER_RETRY_TOKEN =
  /SAFETY|SENSITIVE|PRIVACY|CONFIDENTIAL|SECRET|QUOTA|BILLING|PAID|FREE|PRICING|PRICE|AUTH|PERMISSION|ACCESS_DENIED|IMITATION|STOP|ABORT|CANCEL|QUESTION|CONFLICT|RATE_LIMIT|EXHAUSTED|INSUFFICIENT|UNVERIFIED|NOT_VERIFIED|DISABLED|BLOCKED|IP_/;

/** 状態コードがこれらなら、コードが何であれ再試行しない。 */
const NEVER_RETRY_HTTP_STATUSES = new Set([401, 402, 403, 409, 429]);

/** 簡略化で切り捨てが起きない上限（接尾辞込みで元の上限1,200字内）。 */
export const SIMPLIFY_PROMPT_MAX_CHARS = 1_100;
/** これ未満の極短依頼は、簡略化しても意図を保てないため再生成しない。 */
export const SIMPLIFY_PROMPT_MIN_CHARS = 4;

/** ゼロ幅・制御・双方向制御文字。意味のある文字数に数えない。 */
const INVISIBLE_CHARS = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

function simplifyGuardReason(options?: OriginImageRetryOptions): string | null {
  // 参照画像なしは明示falseだけを認める。未指定・文字列"false"等の
  // 型崩れは「不明」として遮断する（fail-closed）。
  if (options?.hasReferenceImage !== false) return 'reference-image-unknown-or-present';
  const prompt = options?.prompt;
  // 依頼文が渡されていない呼び出しでは安全弁を判定できないため、
  // fail-closedで簡略化再生成をしない（App.tsx側で必ず渡すこと）。
  if (typeof prompt !== 'string') return 'prompt-unknown';
  const normalized = prompt.normalize('NFKC').trim();
  if (normalized.length < SIMPLIFY_PROMPT_MIN_CHARS) return 'prompt-too-short';
  if (normalized.length > SIMPLIFY_PROMPT_MAX_CHARS) return 'prompt-too-long';
  // ゼロ幅・記号だけの依頼文は意図を保てないため再生成しない。
  const meaningful = normalized.replace(INVISIBLE_CHARS, '').match(/[\p{L}\p{N}]/gu);
  if (meaningful === null || meaningful.length < SIMPLIFY_PROMPT_MIN_CHARS) {
    return 'prompt-no-meaningful-text';
  }
  return null;
}

function contextGuardReason(options?: OriginImageRetryOptions): string | null {
  const context = options?.context;
  if (context === null || typeof context !== 'object') return 'context-unknown';
  // 停止操作・質問フローは「でない」ことの明示falseが必須。
  if (context.userStopped !== false) return 'user-stopped-or-unknown';
  if (context.questionFlow !== false) return 'question-flow-or-unknown';
  const status = context.httpStatus;
  if (status !== undefined) {
    if (!Number.isInteger(status)) return 'http-status-invalid';
    if (NEVER_RETRY_HTTP_STATUSES.has(status as number)) return 'http-status-never-retry';
  }
  return null;
}

/**
 * 自動再試行は最大1回（最終強制は createImageRetryGate が担う）。
 * 絶対禁止カテゴリ→文脈（停止・質問フロー・状態コード）→許可リスト
 * の順に照合し、どれか1つでも不明・該当すれば再試行しない。
 * 品質ゲート却下は安全弁を通ったときだけ簡略化プロンプトで再生成する。
 * 汎用コードはサーバーの明示証明があるときだけ再試行する。
 */
export function planImageRetry(
  code: string | undefined,
  retryable: unknown,
  attempt: number,
  options?: OriginImageRetryOptions,
): OriginImageRetryPlan {
  if (!Number.isInteger(attempt) || attempt !== 0) {
    return { retry: false, reason: 'retry-limit' };
  }
  if (typeof code !== 'string' || code.length === 0 || code.trim() !== code) {
    return { retry: false, reason: 'unknown-code' };
  }
  // 二重防御: 禁止カテゴリは許可リスト・criticより先に遮断する。
  if (NEVER_RETRY_TOKEN.test(code)) {
    return { retry: false, reason: 'never-retry-category' };
  }
  const contextGuard = contextGuardReason(options);
  if (contextGuard !== null) return { retry: false, reason: contextGuard };
  if (CRITIC_REJECTED_CODES.has(code)) {
    // retryable は真偽が判明している場合だけ扱う（型崩れは遮断）。
    // critic却下では retryable=false でも簡略化再生成を認める
    // （同一依頼の再送ではなく、簡略化した新規生成のため）。
    if (retryable !== true && retryable !== false) {
      return { retry: false, reason: 'retryable-unknown' };
    }
    const guard = simplifyGuardReason(options);
    if (guard !== null) return { retry: false, reason: `simplify-blocked:${guard}` };
    return { retry: true, delayMs: 500, simplify: true };
  }
  if (code === GENERIC_UNATTESTED_CODE) {
    if (retryable !== true) return { retry: false, reason: 'not-retryable' };
    const context = options?.context;
    const attested =
      context?.genericCauseAttestedTransient === true &&
      context?.freeProofVerified === true &&
      context?.priceEvidenceFresh === true;
    if (!attested) return { retry: false, reason: 'generic-unattested' };
    return { retry: true, delayMs: 1500, simplify: false };
  }
  if (!TRANSIENT_RETRY_CODES.has(code)) {
    return { retry: false, reason: 'not-allowlisted' };
  }
  if (retryable !== true) return { retry: false, reason: 'not-retryable' };
  // HTTPコードと状態コードが食い違う応答は信用しない。
  const status = options?.context?.httpStatus;
  const httpCodeMatch = /^CLOUDFLARE_WORKERS_AI_HTTP_(\d{3})$/.exec(code);
  if (httpCodeMatch !== null && status !== undefined && status !== Number(httpCodeMatch[1])) {
    return { retry: false, reason: 'http-status-mismatch' };
  }
  return { retry: true, delayMs: 1500, simplify: false };
}

/**
 * generic_unattested 測定の印を付けてよいか（B案）。
 * 旧deny-list方式なら再試行していた分だけを測るため、理由が
 * generic-unattested / not-allowlisted / unknown-code で、かつ
 * サーバーが retryable=true と明示したときだけ true。
 * 安全・枠・課金等の never-retry-category や文脈遮断は含めない
 * （旧方式でも再試行しなかった／すべきでなかった分を混ぜない）。
 */
export function shouldMarkGenericUnattested(
  plan: OriginImageRetryPlan,
  retryable: unknown,
): boolean {
  if (retryable !== true) return false;
  if (plan.retry !== false) return false;
  return plan.reason === 'generic-unattested'
    || plan.reason === 'not-allowlisted'
    || plan.reason === 'unknown-code';
}

/**
 * リクエスト単位の再試行ゲート。生成開始時に1つ作り、停止操作で
 * stop() を呼ぶ。2回目の実行直前（遅延後）に tryConsume() が true の
 * ときだけ実行する。attempt のリセット・二重実行・遅延中の停止でも
 * 再試行は最大1回・停止後は0回に構造で固定される。
 */
export function createImageRetryGate() {
  let stopped = false;
  let consumed = false;
  return {
    stop(): void {
      stopped = true;
    },
    isStopped(): boolean {
      return stopped;
    },
    /** 再試行の実行権を1回だけ消費する。停止済み・消費済みは false。 */
    tryConsume(): boolean {
      if (stopped || consumed) return false;
      consumed = true;
      return true;
    },
  };
}

export type OriginImageRetryGate = ReturnType<typeof createImageRetryGate>;

function looksJapanese(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/.test(text);
}

/** 複数被写体の指定（「一つだけ」と矛盾する）。 */
const MULTIPLE_SUBJECT_HINT =
  /二人|2人|三人|3人|四人|4人|五人|5人|二人組|家族|ペア|カップル|友達|友人|兄弟|姉妹|親子|夫婦|みんな|複数|群れ|両方|two people|three people|a pair|a couple|family|friends|group of|multiple|both of/i;
/** 背景・場面の指定（「背景は無地」と矛盾する）。 */
const SCENE_HINT =
  /背景|海|山|部屋|森|空|街|公園|風景|景色|場所|室内|屋外|ビーチ|砂浜|夕焼け|夜景|畑|庭|川|湖|島|城|background|beach|sea|ocean|room|forest|mountain|city|park|scene|landscape|sunset|sky|garden|river|lake|island/i;
/** 文字・ロゴ等の指定（簡略化で落としてはいけない）。 */
const TEXT_SPEC_HINT =
  /文字|ロゴ|タイトル|キャプション|引用符|「[^」]+」|『[^』]+』|"[^"]+"|'[^']+'|text|logo|title|caption|quote|lettering|typography/i;

/**
 * 簡略化プロンプト。切り捨てはしない（上限超は元の依頼文をそのまま
 * 返し、再生成可否は planImageRetry の安全弁が決める）。
 * 空依頼には接尾辞だけの文を作らない。
 * 意図保護: 複数被写体・背景/場面の指定がある依頼では矛盾する節を
 * 外し、文字指定がある依頼では「指定した文字はそのまま」節を入れる
 * （再生成自体は止めず、意図だけを守る）。
 */
export function simplifyImagePrompt(prompt: string, language?: 'ja' | 'en'): string {
  if (typeof prompt !== 'string') return '';
  const base = prompt.normalize('NFKC').replace(INVISIBLE_CHARS, '').trim();
  if (base.length === 0) return '';
  if (base.length > SIMPLIFY_PROMPT_MAX_CHARS) return base;
  const lang = language ?? (looksJapanese(base) ? 'ja' : 'en');
  const multiple = MULTIPLE_SUBJECT_HINT.test(base);
  const scene = SCENE_HINT.test(base);
  const textSpec = TEXT_SPEC_HINT.test(base);
  if (lang === 'ja') {
    const clauses: string[] = [];
    if (!multiple) clauses.push('被写体は一つだけ');
    if (!scene) clauses.push('背景は無地に近く');
    if (textSpec) clauses.push('指定した文字はそのまま正確に');
    clauses.push('シンプルな構図');
    return `${base}。${clauses.join('、')}`;
  }
  const clauses: string[] = [];
  if (!multiple) clauses.push('one subject only');
  if (!scene) clauses.push('a plain background');
  if (textSpec) clauses.push('keep the specified text exactly as written');
  clauses.push('a simple composition');
  const joined = clauses.join(', ');
  return `${base}. ${joined.charAt(0).toUpperCase()}${joined.slice(1)}`;
}

export const RASTER_GENERATION_FAILED_MESSAGE = {
  ja: '生成の途中で止まってしまいました。もう一度お試しください。',
  en: 'Generation stopped partway through. Please try again.',
} as const;

// ---- 分母つき記録（セッション内集計のみ） ----

export type OriginImageOutcome =
  | 'first_success'
  | 'retry_success'
  | 'final_failure'
  | 'aborted'
  | 'question_flow';

export type OriginImageFailureClass =
  | 'transient_allowlisted'
  | 'critic_rejected'
  | 'generic_unattested'
  | 'not_allowlisted'
  | 'unknown';

export function classifyImageFailureCode(code: string | undefined): OriginImageFailureClass {
  if (typeof code !== 'string' || code.length === 0 || code.trim() !== code) return 'unknown';
  if (NEVER_RETRY_TOKEN.test(code)) return 'not_allowlisted';
  if (CRITIC_REJECTED_CODES.has(code)) return 'critic_rejected';
  if (code === GENERIC_UNATTESTED_CODE) return 'generic_unattested';
  if (TRANSIENT_RETRY_CODES.has(code)) return 'transient_allowlisted';
  return 'not_allowlisted';
}

export type OriginImageLedgerSnapshot = {
  requests: number;
  attemptsTotal: number;
  attemptsDistribution: { one: number; two: number; other: number };
  outcomes: Record<OriginImageOutcome, number>;
  failureClasses: Record<OriginImageFailureClass, number>;
  /**
   * generic_unattested として止めた試行のコード別件数（B案）。
   * キーは検証済みコード形式（^[A-Z0-9_]{1,64}$）のみ。欠落・
   * 形式外は固定ラベルに寄せ、原文は保持しない。
   */
  genericUnattestedByCode: Record<string, number>;
  attemptDurationSecTotal: number;
  attemptDurationCount: number;
  invalidRecords: number;
  /** 結末まで記録された完了件数。率の分母はこれ（requestsではない）。 */
  completedRequests: number;
  /** 分母整合（完了<=依頼、分布=完了、試行総数=分布から期待される数）。 */
  consistent: boolean;
  /** 整合した完了がn>=30か。未達・不整合なら率は全てnull＝未測定。 */
  measured: boolean;
  retryRate: number | null;
  retrySuccessRate: number | null;
  quotaMultiplier: number | null;
};

const OUTCOMES: OriginImageOutcome[] = [
  'first_success', 'retry_success', 'final_failure', 'aborted', 'question_flow',
];
const FAILURE_CLASSES: OriginImageFailureClass[] = [
  'transient_allowlisted', 'critic_rejected', 'generic_unattested', 'not_allowlisted', 'unknown',
];
/** 率を報告してよい最小標本数（未達の間は「未測定」と報告する）。 */
export const IMAGE_LEDGER_MEASURED_MIN_REQUESTS = 30;
/** コード欠落・形式外の generic_unattested を寄せる固定ラベル。 */
export const GENERIC_UNATTESTED_UNKNOWN_CODE_LABEL = 'INVALID_OR_MISSING_CODE';
/** コード別件数の異なるキーの上限（超過分は固定ラベルへ寄せる）。 */
export const GENERIC_UNATTESTED_MAX_DISTINCT_CODES = 64;
const VERIFIED_CODE_FORMAT = /^[A-Z0-9_]{1,64}$/;

/**
 * 画像リクエストの分母を数えるセッション内台帳。
 * 保存するのは enum と件数と所要秒の合計だけ。プロンプト本文・
 * 画像・個人情報は受け取らないし保存しない。永続化もしない
 * （ページ再読み込みで消える。永続化は別裁定）。
 */
export function createImageAttemptLedger() {
  let requests = 0;
  let attemptsTotal = 0;
  const attemptsDistribution = { one: 0, two: 0, other: 0 };
  const outcomes = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<OriginImageOutcome, number>;
  const failureClasses = Object.fromEntries(
    FAILURE_CLASSES.map((c) => [c, 0]),
  ) as Record<OriginImageFailureClass, number>;
  const genericUnattestedByCode: Record<string, number> = {};
  let attemptDurationSecTotal = 0;
  let attemptDurationCount = 0;
  let invalidRecords = 0;

  return {
    recordRequest(): void {
      requests += 1;
    },
    /**
     * 1試行の終了を記録する。codeは分類だけに使い、原文は保持しない。
     * 計測は生成・停止フローを壊してはならないため、型崩れ入力でも
     * 例外を投げず無効記録として数える。
     */
    recordAttempt(input: {
      code?: string;
      durationSec?: number;
      /** B案: 旧方式なら再試行していたが汎用・未許可・不明で止めた印。 */
      genericUnattested?: boolean;
    }): void {
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        invalidRecords += 1;
        return;
      }
      attemptsTotal += 1;
      if (input.code !== undefined) {
        if (typeof input.code !== 'string') invalidRecords += 1;
        failureClasses[classifyImageFailureCode(input.code)] += 1;
      }
      if (input.genericUnattested !== undefined) {
        if (typeof input.genericUnattested !== 'boolean') {
          invalidRecords += 1;
        } else if (input.genericUnattested) {
          const verified = typeof input.code === 'string'
            && VERIFIED_CODE_FORMAT.test(input.code)
            ? input.code
            : null;
          const distinct = Object.keys(genericUnattestedByCode).length;
          const key = verified !== null
            && (genericUnattestedByCode[verified] !== undefined
              || distinct < GENERIC_UNATTESTED_MAX_DISTINCT_CODES)
            ? verified
            : GENERIC_UNATTESTED_UNKNOWN_CODE_LABEL;
          genericUnattestedByCode[key] = (genericUnattestedByCode[key] ?? 0) + 1;
        }
      }
      if (input.durationSec !== undefined) {
        if (Number.isFinite(input.durationSec) && input.durationSec >= 0) {
          attemptDurationSecTotal += input.durationSec;
          attemptDurationCount += 1;
        } else {
          invalidRecords += 1;
        }
      }
    },
    recordOutcome(outcome: OriginImageOutcome, attemptCount: number): void {
      // 試行数は1回（初回のみ）か2回（再試行1回込み）だけ。結末との
      // 不整合（first_successで2試行、retry_successで1試行等）は記録しない。
      const inconsistentOutcome =
        (outcome === 'first_success' && attemptCount !== 1) ||
        (outcome === 'retry_success' && attemptCount !== 2);
      if (
        !OUTCOMES.includes(outcome) ||
        (attemptCount !== 1 && attemptCount !== 2) ||
        inconsistentOutcome
      ) {
        invalidRecords += 1;
        return;
      }
      outcomes[outcome] += 1;
      if (attemptCount === 1) attemptsDistribution.one += 1;
      else attemptsDistribution.two += 1;
    },
    snapshot(): OriginImageLedgerSnapshot {
      const completedRequests = OUTCOMES.reduce((sum, o) => sum + outcomes[o], 0);
      const distributionTotal =
        attemptsDistribution.one + attemptsDistribution.two + attemptsDistribution.other;
      const expectedAttempts = attemptsDistribution.one + attemptsDistribution.two * 2;
      // 二重記録（完了>依頼）・分布と完了の不一致・試行総数の水増し／
      // 欠落（進行中を含む）は不整合として率を出さない（fail-closed）。
      const consistent =
        completedRequests <= requests &&
        distributionTotal === completedRequests &&
        attemptsTotal === expectedAttempts &&
        outcomes.first_success <= attemptsDistribution.one &&
        outcomes.retry_success <= attemptsDistribution.two;
      // 無効記録は配線ミスの証拠。1件でもあれば率を語らない。
      const measured =
        consistent &&
        invalidRecords === 0 &&
        completedRequests >= IMAGE_LEDGER_MEASURED_MIN_REQUESTS;
      const retried = attemptsDistribution.two;
      return {
        requests,
        attemptsTotal,
        attemptsDistribution: { ...attemptsDistribution },
        outcomes: { ...outcomes },
        failureClasses: { ...failureClasses },
        genericUnattestedByCode: { ...genericUnattestedByCode },
        attemptDurationSecTotal,
        attemptDurationCount,
        invalidRecords,
        completedRequests,
        consistent,
        measured,
        retryRate: measured && completedRequests > 0 ? retried / completedRequests : null,
        retrySuccessRate: measured && retried > 0 ? outcomes.retry_success / retried : null,
        quotaMultiplier:
          measured && completedRequests > 0 ? attemptsTotal / completedRequests : null,
      };
    },
  };
}

export type OriginImageAttemptLedger = ReturnType<typeof createImageAttemptLedger>;

/**
 * セッション内シングルトン台帳（App配線用）。windowへは露出しない。
 * snapshot取得口は getImageAttemptLedgerSnapshot のみ。
 */
export const imageAttemptLedger = createImageAttemptLedger();

export function getImageAttemptLedgerSnapshot(): OriginImageLedgerSnapshot {
  return imageAttemptLedger.snapshot();
}
