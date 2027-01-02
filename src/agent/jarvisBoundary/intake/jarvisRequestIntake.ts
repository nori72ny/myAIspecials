/**
 * JARVIS 会話接続 次段（隔離試作・未配線・既定OFF）
 *
 * 目的: 相棒アプリで指承認済みの自由文依頼を ORIGIN 側で安全に受け取り、
 *       入力欄（下書き）へ入れて、本人が送信前確認できる形にする。
 *
 * 安全不変条件:
 * 1. 自動送信しない。受け取り→確認カード→画面ボタンで下書きへ→本人が送信、の2段階。
 *    任意のリンクから依頼文を注入されても、画面ボタンを押すまで下書きに入らない。
 * 2. 搬送は URL フラグメント（#...）のみ。フラグメントは HTTP リクエストに含まれず
 *    サーバーログへ残らない。クエリ文字列（?req=...）は受け付けない。
 * 3. 解析した瞬間にフラグメントを履歴から消す（呼び出し側が replaceState する契約。
 *    本モジュールは消去用URLを返す）。
 * 4. 期限60秒・単回使用（nonce）。期限切れ・再利用は拒否。
 * 5. 依頼文は保存しない。メモリ上の保留1件のみ。監査には件数・長さ区分だけ残し本文を残さない。
 * 6. 秘密らしい文（パスワード・認証コード・カード番号・電話・メール等）は受け取らず拒否する。
 *    画面内容・ラベル・音声はこの経路に一切含めない（スキーマは依頼文のみ）。
 * 7. 既定OFF。明示的に有効化された場合のみ解析する。
 */

export const INTAKE_FRAGMENT_KEY = "jarvisReq" as const;
export const INTAKE_TTL_MS = 60_000 as const;
export const INTAKE_MAX_TEXT_CHARS = 500 as const;
export const INTAKE_MAX_FRAGMENT_CHARS = 4_096 as const;

export type IntakeRejectReason =
  | "DISABLED"
  | "NO_FRAGMENT"
  | "TOO_LARGE"
  | "MALFORMED"
  | "SCHEMA"
  | "EXPIRED"
  | "REPLAY"
  | "SECRET_LIKE"
  | "EMPTY"
  | "PENDING_EXISTS";

export interface IntakePayloadV1 {
  readonly v: 1;
  /** 単回使用 nonce（相棒側で生成、16〜64文字の英数・-・_） */
  readonly id: string;
  /** 発行時刻 epoch ms */
  readonly issuedAt: number;
  /** 依頼文（本人の発話のみ。画面内容を含めない） */
  readonly text: string;
}

export interface PendingRequest {
  readonly id: string;
  readonly text: string;
  readonly receivedAt: number;
  readonly expiresAt: number;
}

export type IntakeParseResult =
  | { readonly ok: true; readonly pending: PendingRequest; readonly strippedUrl: string }
  | { readonly ok: false; readonly reason: IntakeRejectReason; readonly strippedUrl: string };

const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const BIDI_ZERO_WIDTH_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;
// 制御文字（改行・タブ以外）は拒否対象として除去せず検出する
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// 秘密らしい文の検出（pii_scrubber の考え方を依頼文向けに最小化。検出したら拒否＝fail-closed）
const SECRET_PATTERNS: readonly RegExp[] = [
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/, // JWT
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,})/i,
  /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/, // email
  /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/, // カードらしい数字列
  /(?<!\d)0(?:[789]0\d{8}|[1-9]\d{8,9})(?!\d)/, // 日本の電話番号（区切りなし）
  /(?<!\d)(?:\(?0\d{1,4}\)?)[ -.]\d{1,4}[ -.]\d{3,4}(?!\d)/, // 電話番号（区切りあり）
  /(?:OTP|2FA|MFA|認証コード|確認コード|ワンタイム|セキュリティコード|暗証番号|パスワード|password|passcode)\s*[:：\-]?\s*\S+/i,
];

export function containsSecretLike(text: string): boolean {
  const normalized = text.normalize("NFKC").replace(BIDI_ZERO_WIDTH_RE, "");
  return SECRET_PATTERNS.some((re) => re.test(normalized));
}

function base64UrlDecodeToString(input: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const b64 = input.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** 相棒（橋渡し）側が使う符号化。テストと仕様固定のためここに置く。 */
export function encodeIntakeFragment(payload: IntakePayloadV1): string {
  const json = JSON.stringify(payload);
  const bytes = new TextEncoder().encode(json);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  const b64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `#${INTAKE_FRAGMENT_KEY}=${b64url}`;
}

function stripFragment(url: string): string {
  const hashIndex = url.indexOf("#");
  return hashIndex === -1 ? url : url.slice(0, hashIndex);
}

function isPayloadV1(value: unknown): value is IntakePayloadV1 {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  // 余分な項目（画面ラベル等）を許さない厳格スキーマ
  if (keys.length !== 4 || keys.join(",") !== "id,issuedAt,text,v") return false;
  return (
    obj.v === 1 &&
    typeof obj.id === "string" &&
    NONCE_RE.test(obj.id) &&
    typeof obj.issuedAt === "number" &&
    Number.isFinite(obj.issuedAt) &&
    typeof obj.text === "string"
  );
}

/**
 * 保留中の依頼を1件だけ保持する受け取り口。
 * 本文はメモリのみ。使用済み nonce のハッシュ相当（id自体、本文なし）だけ保持する。
 */
export class JarvisRequestIntake {
  private pending: PendingRequest | null = null;
  private readonly consumedIds = new Set<string>();
  private readonly audit: { at: number; code: string; lengthBucket: string }[] = [];

  constructor(private readonly enabled: boolean) {}

  private log(at: number, code: string, textLength = 0): void {
    const lengthBucket = textLength === 0 ? "0" : textLength <= 50 ? "1-50" : textLength <= 200 ? "51-200" : "201-500";
    this.audit.push({ at, code, lengthBucket });
    if (this.audit.length > 50) this.audit.shift();
  }

  /** 本文を含まない監査記録（件数・区分のみ） */
  auditLog(): readonly { at: number; code: string; lengthBucket: string }[] {
    return [...this.audit];
  }

  currentPending(now: number): PendingRequest | null {
    if (this.pending && now > this.pending.expiresAt) {
      this.log(now, "PENDING_EXPIRED", this.pending.text.length);
      this.pending = null;
    }
    return this.pending;
  }

  /**
   * URL から依頼を受け取る。成功しても下書きへは入れない（確認カード表示まで）。
   * 呼び出し側は結果にかかわらず strippedUrl で history.replaceState し、
   * フラグメントをアドレスバー・履歴から即座に消すこと。
   */
  receiveFromUrl(url: string, now: number): IntakeParseResult {
    const strippedUrl = stripFragment(url);
    const reject = (reason: IntakeRejectReason): IntakeParseResult => {
      this.log(now, `REJECT_${reason}`);
      return { ok: false, reason, strippedUrl };
    };

    if (!this.enabled) return reject("DISABLED");
    if (this.currentPending(now)) return reject("PENDING_EXISTS");

    const hashIndex = url.indexOf("#");
    if (hashIndex === -1) return reject("NO_FRAGMENT");
    const fragment = url.slice(hashIndex + 1);
    if (fragment.length > INTAKE_MAX_FRAGMENT_CHARS) return reject("TOO_LARGE");

    const params = new URLSearchParams(fragment);
    const encoded = params.get(INTAKE_FRAGMENT_KEY);
    if (!encoded) return reject("NO_FRAGMENT");
    // フラグメントに他の項目を混ぜさせない
    let keyCount = 0;
    params.forEach(() => { keyCount += 1; });
    if (keyCount !== 1) return reject("SCHEMA");

    const json = base64UrlDecodeToString(encoded);
    if (json === null) return reject("MALFORMED");

    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return reject("MALFORMED");
    }
    if (!isPayloadV1(parsed)) return reject("SCHEMA");

    if (now - parsed.issuedAt > INTAKE_TTL_MS || parsed.issuedAt - now > 5_000) {
      return reject("EXPIRED");
    }
    if (this.consumedIds.has(parsed.id)) return reject("REPLAY");

    const text = parsed.text.replace(BIDI_ZERO_WIDTH_RE, "").trim();
    if (text.length === 0) return reject("EMPTY");
    if (text.length > INTAKE_MAX_TEXT_CHARS) return reject("TOO_LARGE");
    if (CONTROL_RE.test(text)) return reject("SCHEMA");
    if (containsSecretLike(text)) return reject("SECRET_LIKE");

    this.consumedIds.add(parsed.id);
    this.pending = {
      id: parsed.id,
      text,
      receivedAt: now,
      expiresAt: parsed.issuedAt + INTAKE_TTL_MS,
    };
    this.log(now, "RECEIVED", text.length);
    return { ok: true, pending: this.pending, strippedUrl };
  }

  /**
   * 確認カードで本人が画面ボタンを押したときだけ呼ぶ。
   * 戻り値は下書きへ入れる文字列。送信はしない（送信は本人が入力欄から行う）。
   * 押下の実イベント束縛は呼び出し側（ScreenPressIssuer 等）の責務で、
   * ここでは「確認済みであること」を引数で明示させる。
   */
  confirmToDraft(now: number, screenButtonConfirmed: boolean): string | null {
    const pending = this.currentPending(now);
    if (!pending || !screenButtonConfirmed) {
      this.log(now, "CONFIRM_REFUSED");
      return null;
    }
    this.pending = null;
    this.log(now, "CONFIRMED_TO_DRAFT", pending.text.length);
    return pending.text;
  }

  /** 破棄（やめる／期限切れ）。本文は残らない。 */
  dismiss(now: number): void {
    if (this.pending) this.log(now, "DISMISSED", this.pending.text.length);
    this.pending = null;
  }
}
