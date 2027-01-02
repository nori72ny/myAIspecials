// 本体組み込み（2026-12-21）: 隔離試作 jarvis-level50-voice の声ゲートを
// TypeScript化し、node:crypto 依存を純TS暗号ヘルパーへ置換したもの。
// 判定ロジック・閾値・文言は試作と同一。既定OFFの統一コア配下でのみ使う。
// 実音声・実ASR・話者モデルは未接続（UNVERIFIED）。
export type JarvisVoiceSample = {
  embedding: number[]; snrDb: number; durationMs: number; onDevice: boolean;
  clippingRatio?: number; speechRatio?: number;
};
export type JarvisVoiceOutcome = {
  ok: boolean; state: string;
  outcome: { visible: true; code: string; message: string };
  action?: string; text?: string; challengePhrase?: string;
  displayText?: string; retrySpeak?: string;
};
// JARVIS レベル50化レーン1: 声会話状態機械＋本人声ゲート統合（隔離試作 2026-12-21）
// 土台: voice-owner-only（単段閾値0.82・リプレイ未対策）、
//       level50-voice-gesture（watchdog/上限/呼びかけ厳密一致）、
//       companion-unified2（声承認不可・緊急停止は誰でも・監査チェーン）。
// 今回の構造強化:
//  1. 誤受付/誤拒否の境界を二段化: accept>=0.82 / gray 0.75..0.82 は
//     チャレンジ文の読み上げ＋再照合で救済 / <0.75 は拒否。
//     風邪・騒音で少し落ちた本人を締め出さず、他人は通さない。
//  2. 録音再生（リプレイ）対策: ランダムなチャレンジ文（単語2+数字、
//     30秒期限・1回限り・試行2回まで）。事前録音では文が予測できない。
//     加えて同一埋め込みの完全一致再送をリプレイ疑いとして拒否
//     （保持するのはハッシュのみ、ベクトル自体は保持しない）。
//  3. 同意既定OFF・撤回でテンプレート/チャレンジ/セッション即削除。
//     生音声は入力型で拒否（再帰検査）。学習なし（自動適応なし）。
//  4. 無言失敗の排除: 全ての終端が可視 outcome を返す。TTS は onstart
//     確認（watchdog）必須、ASR無結果・マイク拒否・上限到達も可視通知。
//  5. 上限: 1発話60秒 / 会話40回/日 / サーバー文字起こし20回/日 /
//     セッション無操作5分で終了。承認は声では不可（画面のみ）。
//  6. 緊急停止は同意なし・ロック中・誰の声でも即停止（安全装置）。
//  7. 連続失敗でロック（総当たり対策）。復帰は画面操作のみ。
// 費用$0 / 外部送信なし / 学習なし / 保持なし。実音声・実機は未検証。
import { randomIntBelow, sha256Hex } from './originJarvisUnifiedCrypto';
import { isEmergencyStopUtterance } from './originJarvisEmergencyStop';

export const POLICY = Object.freeze({
  costUsd: 0, externalSend: false, learning: false, rawAudioRetained: false,
  voiceApproval: false, ownerVoiceOnly: true, emergencyStopAnyVoice: true,
  consentDefault: false, autoAdapt: false,
  embeddingDim: 192,
  acceptThreshold: 0.82,      // 仮値。実機でFAR/FRR実測後に校正（未実測）
  grayThreshold: 0.75,        // これ未満は即拒否、以上accept未満はチャレンジ
  minSnrDb: 12, minDurationMs: 600, maxUtteranceMs: 60_000,
  maxClippingRatio: 0.05, minSpeechRatio: 0.3,
  minEnrollSamples: 3, maxEnrollSamples: 5,
  challengeTtlMs: 30_000, challengeMaxAttempts: 2,
  maxTurnsPerDay: 40, maxServerAsrPerDay: 20,
  sessionIdleMs: 300_000,
  lockAfterFailures: 5, lockMs: 300_000,
  ttsWatchdogMs: 1_200,
});

const norm = (v) => Math.hypot(...v);
export function cosine(a: any, b: any): number | null {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return null;
  if (!a.every(Number.isFinite) || !b.every(Number.isFinite)) return null;
  const na = norm(a), nb = norm(b);
  if (na === 0 || nb === 0) return null;
  return a.reduce((s, x, i) => s + x * b[i], 0) / (na * nb);
}

// 生音声の混入を再帰的に拒否（保持なしを入力境界で強制）
const RAW_KEYS = new Set(['audio', 'blob', 'samples', 'pcm', 'wav', 'waveform', 'recording', 'base64Audio']);
export function containsRawAudio(x: any, depth = 0): boolean {
  if (!x || typeof x !== 'object' || depth > 6) return false;
  if (ArrayBuffer.isView(x) || x instanceof ArrayBuffer) return true;
  return Object.entries(x).some(([k, v]) => RAW_KEYS.has(k) || containsRawAudio(v, depth + 1));
}

const WORDS_A = ['あおい', 'しろい', 'あかい', 'みどりの', 'きいろい', 'くろい', 'ひかる', 'しずかな'];
const WORDS_B = ['そら', 'うみ', 'もり', 'かぜ', 'ほし', 'つき', 'かわ', 'やま'];
export const normalizePhrase = (s: unknown): string => String(s ?? '')
  .toLowerCase().replace(/[\s、。,.!！?？・ー~〜「」]/g, '')
  .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

const APPROVE_PHRASES = new Set(['しょうにん', '承認', 'ok', 'オーケー', 'いいよ', 'やって', '実行して']);
const WAKE = new Set(['はいぴくせる', 'はいピクセル', 'ハイピクセル', 'hipixel', 'はいのりん', 'ハイノリン', 'hinorin', 'はいまろすけ', 'ハイマロスケ', 'himarosuke', 'はいおりん', 'ハイオリン', 'hiorin']);
const BYE = new Set(['ばいばいぴくせる', 'ばいばいピクセル', 'バイバイピクセル', 'byepixel', 'ばいばいのりん', 'バイバイノリン', 'byenorin', 'ばいばいまろすけ', 'バイバイマロスケ', 'byemarosuke', 'ばいばいおりん', 'バイバイオリン', 'byeorin']);
export const classifyPhrase = (text: unknown): string => {
  const n = normalizePhrase(text);
  if (isEmergencyStopUtterance(text)) return 'emergency_stop';
  if (WAKE.has(n)) return 'wake';
  if (BYE.has(n)) return 'bye';
  if (APPROVE_PHRASES.has(n)) return 'approve_attempt';
  return 'request';
};

export class JarvisVoice {
  state: string;
  turnsToday: number;
  serverAsrToday: number;
  dayKey: string | null;
  sessionStartedAt: number | null;
  lastActivityAt: number | null;
  pendingSpeak: string | null;
  speakDeadline: number | null;
  speakRetried: boolean;
  #template = null; #consent = false; #challenge = null;
  #failures = 0; #lockedUntil = 0; #lastEmbeddingHash = null;
  #audit = []; #lastHash = '0'.repeat(64);
  #now; #rand;
  constructor({ now = () => Date.now(), rand = (n: number) => randomIntBelow(n) }: { now?: () => number; rand?: (n: number) => number } = {}) {
    this.#now = now; this.#rand = rand;
    this.state = 'off'; // off|idle|armed|listening|challenge|thinking|speaking|stopped|locked
    this.turnsToday = 0; this.serverAsrToday = 0; this.dayKey = null;
    this.sessionStartedAt = null; this.lastActivityAt = null;
    this.pendingSpeak = null; this.speakDeadline = null; this.speakRetried = false;
  }

  // 全終端は可視 outcome を持つ（無言失敗の構造的排除）
  #out(code: string, message: string, extra: any = {}): any {
    return Object.freeze({ ok: extra.ok ?? false, state: this.state,
      outcome: Object.freeze({ visible: true, code, message }), ...extra });
  }
  #log(event, code = '') {
    const at = this.#now();
    const hash = sha256Hex(`${this.#lastHash}|${event}|${code}|${at}`);
    this.#audit.push(Object.freeze({ event, code, at, hash })); // 本文・音声・ベクトルなし
    this.#lastHash = hash;
  }
  auditLog() { return [...this.#audit]; }
  verifyAuditChain() {
    let prev = '0'.repeat(64);
    for (const e of this.#audit) {
      const h = sha256Hex(`${prev}|${e.event}|${e.code}|${e.at}`);
      if (h !== e.hash) return false; prev = h;
    }
    return true;
  }
  get enrolled() { return this.#template !== null; }
  get consent() { return this.#consent; }

  #rollDay() {
    const d = new Date(this.#now());
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    if (this.dayKey !== key) { this.dayKey = key; this.turnsToday = 0; this.serverAsrToday = 0; }
  }

  // --- 同意・登録 -------------------------------------------------------
  grantConsent() {
    this.#consent = true; this.#log('consent_granted');
    if (this.state === 'off') this.state = this.enrolled ? 'idle' : 'off';
    return this.#out('consent_granted', '声の利用に同意しました。登録が済むまで反応しません。', { ok: true });
  }
  withdrawConsent() {
    // 撤回で即削除: テンプレート・チャレンジ・セッション・失敗履歴
    this.#consent = false; this.#template = null; this.#challenge = null;
    this.#failures = 0; this.#lockedUntil = 0; this.#lastEmbeddingHash = null;
    this.sessionStartedAt = null; this.pendingSpeak = null; this.state = 'off';
    this.#log('consent_withdrawn_all_deleted');
    return this.#out('consent_withdrawn', '同意を取り消し、声の登録を削除しました。', { ok: true });
  }
  #qualityOk(s) {
    return s && Array.isArray(s.embedding) && s.embedding.every(Number.isFinite)
      && Number.isFinite(s.snrDb) && s.snrDb >= POLICY.minSnrDb
      && Number.isFinite(s.durationMs) && s.durationMs >= POLICY.minDurationMs
      && s.durationMs <= POLICY.maxUtteranceMs && s.onDevice === true
      && (s.clippingRatio === undefined || s.clippingRatio <= POLICY.maxClippingRatio)
      && (s.speechRatio === undefined || s.speechRatio >= POLICY.minSpeechRatio);
  }
  enroll(samples: unknown): any {
    if (containsRawAudio(samples)) { this.#log('denied', 'RAW_AUDIO'); return this.#out('raw_audio_rejected', '生音声は受け付けません。'); }
    if (!this.#consent) { this.#log('denied', 'CONSENT_REQUIRED'); return this.#out('consent_required', '同意がOFFのため登録できません。設定で同意してください。'); }
    if (!Array.isArray(samples) || samples.length < POLICY.minEnrollSamples)
      return this.#out('insufficient_samples', `登録には${POLICY.minEnrollSamples}回以上の読み上げが必要です。`);
    const usable = samples.slice(0, POLICY.maxEnrollSamples).filter((s) => this.#qualityOk(s));
    if (usable.length < POLICY.minEnrollSamples)
      return this.#out('low_quality_samples', '音質が不足しています。静かな場所で、もう少し長く読み上げてください。');
    if (usable.some((s) => s.embedding.length !== POLICY.embeddingDim))
      return this.#out('dim_mismatch', '声の特徴の形式が合いません。登録をやり直してください。');
    for (let i = 1; i < usable.length; i++) {
      const sim = cosine(usable[0].embedding, usable[i].embedding);
      if (sim === null || sim < POLICY.acceptThreshold)
        return this.#out('samples_inconsistent', '読み上げ同士が一致しません。本人だけが読み上げてください。');
    }
    this.#template = Array.from({ length: POLICY.embeddingDim }, (_, i) =>
      usable.reduce((s, x) => s + x.embedding[i], 0) / usable.length);
    this.#failures = 0; this.state = 'idle'; this.#log('enrolled', `n=${usable.length}`);
    return this.#out('enrolled', '声の登録が完了しました。「ハイ、ピクセル」で開始できます。「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます。', { ok: true });
  }

  // --- 本人照合（二段境界＋リプレイ検出） -------------------------------
  // 戻り: {band:'accept'|'gray'|'reject', code}
  #verify(sample) {
    if (!this.#consent || !this.#template) return { band: 'reject', code: 'NOT_ENROLLED_OR_NO_CONSENT' };
    if (this.#now() < this.#lockedUntil) return { band: 'reject', code: 'LOCKED' };
    if (!this.#qualityOk(sample)) return { band: 'reject', code: 'LOW_QUALITY' };
    if (sample.embedding.length !== POLICY.embeddingDim) return { band: 'reject', code: 'DIM_MISMATCH' };
    const h = sha256Hex(sample.embedding.map((v) => v.toFixed(8)).join(','));
    if (h === this.#lastEmbeddingHash) return { band: 'reject', code: 'REPLAY_SUSPECT' };
    const sim = cosine(this.#template, sample.embedding);
    if (sim === null) return { band: 'reject', code: 'UNCOMPUTABLE' };
    this.#lastEmbeddingHash = h;
    if (sim >= POLICY.acceptThreshold) return { band: 'accept', code: 'OWNER' };
    if (sim >= POLICY.grayThreshold) return { band: 'gray', code: 'GRAY_ZONE' };
    return { band: 'reject', code: 'NOT_OWNER' };
  }
  #registerFailure(code) {
    this.#failures += 1; this.#log('verify_failed', code);
    if (this.#failures >= POLICY.lockAfterFailures) {
      this.#lockedUntil = this.#now() + POLICY.lockMs; this.state = 'locked';
      this.#challenge = null; this.#log('locked', code);
    }
  }
  // 画面操作のみでロック解除（声では不可）
  unlockOnScreen() {
    this.#failures = 0; this.#lockedUntil = 0;
    if (this.state === 'locked') this.state = this.enrolled && this.#consent ? 'idle' : 'off';
    this.#log('unlocked_on_screen');
    return this.#out('unlocked', '画面操作でロックを解除しました。', { ok: true });
  }

  // --- チャレンジ文（リプレイ対策＋グレー救済） -------------------------
  #issueChallenge(pendingKind: string): any {
    const phrase = `${WORDS_A[this.#rand(WORDS_A.length)]} ${WORDS_B[this.#rand(WORDS_B.length)]} ${this.#rand(10)}`;
    this.#challenge = { phrase, pendingKind, expiresAt: this.#now() + POLICY.challengeTtlMs, attempts: 0 };
    this.state = 'challenge'; this.#log('challenge_issued', pendingKind);
    return this.#out('challenge_required',
      `本人確認のため「${phrase}」と読み上げてください。`, { challengePhrase: phrase });
  }
  #answerChallenge(input) {
    const ch = this.#challenge;
    if (!ch) return this.#out('no_challenge', '確認中の読み上げはありません。');
    if (this.#now() > ch.expiresAt) {
      this.#challenge = null; this.state = 'idle'; this.#registerFailure('CHALLENGE_EXPIRED');
      return this.#out('challenge_expired', '確認の期限が切れました。もう一度話しかけてください。');
    }
    ch.attempts += 1;
    const phraseOk = normalizePhrase(input.text) === normalizePhrase(ch.phrase);
    const v = this.#verify(input.sample);
    // 文一致＋非拒否帯（accept/gray）で救済。ランダム文が再生を防ぎ、
    // gray帯は「本人らしいが少し落ちた」救済帯として設計する。
    // 実効閾値が0.75へ下がる代償は実機FAR実測で校正する（未実測）。
    if (phraseOk && v.band !== 'reject') {
      const kind = ch.pendingKind; this.#challenge = null; this.#failures = 0;
      this.#log('challenge_passed', kind);
      return this.#acceptUtterance(kind, input);
    }
    if (ch.attempts >= POLICY.challengeMaxAttempts) {
      this.#challenge = null; this.state = 'idle'; this.#registerFailure('CHALLENGE_FAILED');
      return this.#out('challenge_failed', '本人確認できませんでした。画面から操作してください。');
    }
    const retry = this.#issueChallenge(ch.pendingKind);
    this.#challenge.attempts = ch.attempts;
    return Object.freeze({ ...retry, outcome: Object.freeze({ visible: true, code: 'challenge_retry',
      message: `確認できませんでした。新しい文「${retry.challengePhrase}」を読み上げてください。` }) });
  }

  // --- 会話 -------------------------------------------------------------
  arm() { // 画面/常駐待機の開始（同意＋登録が前提）
    if (!this.#consent || !this.enrolled)
      return this.#out('not_ready', '声の同意と登録が済むまで待機できません。設定を確認してください。');
    if (this.state === 'idle') { this.state = 'armed'; this.#log('armed'); }
    return this.#out('armed', '「ハイ、ピクセル」と話しかけてください。「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます。', { ok: true });
  }

  #acceptUtterance(kind, input) {
    this.#rollDay();
    if (kind === 'wake') {
      this.state = 'listening'; this.sessionStartedAt = this.#now();
      this.lastActivityAt = this.#now(); this.#log('session_started');
      return this.#out('listening', '聞いています。どうしましたか？', { ok: true, action: 'wake' });
    }
    if (kind === 'bye') {
      this.state = 'armed'; this.sessionStartedAt = null; this.#log('session_ended');
      return this.#out('bye', '会話を終わります。また呼んでください。', { ok: true, action: 'bye' });
    }
    // request
    if (this.turnsToday >= POLICY.maxTurnsPerDay) {
      this.state = 'armed'; this.#log('cap_reached', 'turns');
      return this.#out('daily_cap', `本日の会話上限（${POLICY.maxTurnsPerDay}回）に達しました。文字入力は使えます。`);
    }
    if (input.serverAsr && this.serverAsrToday >= POLICY.maxServerAsrPerDay)
      return this.#out('server_asr_cap', '本日のサーバー文字起こし上限に達しました。端末内認識か文字入力を使ってください。');
    this.turnsToday += 1;
    if (input.serverAsr) this.serverAsrToday += 1;
    this.state = 'thinking'; this.lastActivityAt = this.#now(); this.#log('request_accepted');
    // 依頼本文は監査に残さない。実行はせず、呼び出し側へ渡すだけ
    // （危険操作は画面承認カード経由が前提。声だけでは実行しない）
    return this.#out('thinking', '考えています…', { ok: true, action: 'request', text: input.text });
  }

  // input: {text, sample:{embedding,snrDb,durationMs,onDevice,...}, serverAsr?}
  handleUtterance(input: any): any {
    if (containsRawAudio(input)) { this.#log('denied', 'RAW_AUDIO'); return this.#out('raw_audio_rejected', '生音声は受け付けません。'); }
    if (!input || typeof input.text !== 'string' || input.text.trim() === '')
      return this.#out('no_speech', '聞き取れませんでした。もう一度話しかけてください。');
    const kind = classifyPhrase(input.text);

    // 緊急停止: 同意なし・未登録・ロック中・誰の声でも即停止
    if (kind === 'emergency_stop') {
      this.state = 'stopped'; this.#challenge = null; this.pendingSpeak = null;
      this.sessionStartedAt = null; this.#log('emergency_stop_any_voice');
      return this.#out('emergency_stopped', '停止しました。再開は画面から行ってください。', { ok: true, action: 'stop' });
    }
    if (this.state === 'stopped')
      return this.#out('stopped', '停止中です。再開は画面から行ってください。');
    if (kind === 'approve_attempt') {
      this.#log('denied', 'VOICE_APPROVAL_FORBIDDEN');
      return this.#out('voice_approval_forbidden', '承認は声ではできません。画面のボタンを押してください。');
    }
    if (this.state === 'challenge') return this.#answerChallenge(input);
    if (!this.#consent || !this.enrolled)
      return this.#out('not_ready', '声の同意と登録が済んでいません。設定を確認してください。');
    if (this.#now() < this.#lockedUntil)
      return this.#out('locked', '本人確認の失敗が続いたため一時停止中です。画面から解除してください。');
    if (this.state === 'off' || this.state === 'idle')
      return this.#out('not_armed', '待機中ではありません。画面で待機を開始してください。');

    const v = this.#verify(input.sample);
    if (v.band === 'accept') { this.#failures = 0; return this.#acceptUtterance(kind, input); }
    if (v.band === 'gray') return this.#issueChallenge(kind);
    this.#registerFailure(v.code);
    const msg = v.code === 'LOW_QUALITY'
      ? '音質が不足して確認できませんでした。静かな場所でもう一度どうぞ。'
      : v.code === 'REPLAY_SUSPECT'
        ? '同じ音声の再生の疑いのため受け付けませんでした。直接話しかけてください。'
        : '本人の声と確認できないため反応しませんでした。';
    return this.#out(v.code.toLowerCase(), msg);
  }

  // --- 発話（proof-of-audibility watchdog） ------------------------------
  speak(text: string): any {
    if (this.state === 'stopped') return this.#out('stopped', '停止中のため読み上げません。画面に表示します。', { displayText: text });
    this.pendingSpeak = text; this.speakRetried = false;
    this.speakDeadline = this.#now() + POLICY.ttsWatchdogMs;
    this.state = 'speaking'; this.#log('speak_requested');
    return this.#out('speak_requested', text, { ok: true, displayText: text });
  }
  onTtsStarted() {
    if (!this.pendingSpeak) return this.#out('no_pending_speak', '読み上げ中ではありません。');
    const text = this.pendingSpeak; this.pendingSpeak = null; this.speakDeadline = null;
    this.state = 'listening'; this.lastActivityAt = this.#now(); this.#log('speak_confirmed');
    return this.#out('speaking', text, { ok: true, displayText: text });
  }
  // 時刻駆動の点検: watchdog・セッション無操作・チャレンジ期限。
  // どの分岐でも可視 outcome を返す（無言で消えない）。
  tick() {
    const now = this.#now();
    if (this.pendingSpeak && this.speakDeadline !== null && now > this.speakDeadline) {
      if (!this.speakRetried) {
        this.speakRetried = true; this.speakDeadline = now + POLICY.ttsWatchdogMs;
        this.#log('speak_retry');
        return this.#out('speak_retry', '読み上げを再試行しています。', { ok: true, retrySpeak: this.pendingSpeak });
      }
      const text = this.pendingSpeak; this.pendingSpeak = null; this.speakDeadline = null;
      this.state = 'listening'; this.#log('speak_failed_visible');
      return this.#out('speak_failed', `音声で読み上げられませんでした。画面に表示します：${text}（音量・消音をご確認ください）`, { displayText: text });
    }
    if (this.state === 'challenge' && this.#challenge && now > this.#challenge.expiresAt) {
      this.#challenge = null; this.state = 'idle'; this.#registerFailure('CHALLENGE_EXPIRED');
      return this.#out('challenge_expired', '本人確認の期限が切れました。もう一度話しかけてください。');
    }
    if ((this.state === 'listening' || this.state === 'thinking')
        && this.lastActivityAt !== null && now - this.lastActivityAt > POLICY.sessionIdleMs) {
      this.state = 'armed'; this.sessionStartedAt = null; this.#log('session_idle_ended');
      return this.#out('session_ended_idle', 'しばらく操作がなかったため会話を終了しました。「ハイ、ピクセル」で再開できます。「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます。', { ok: true });
    }
    return this.#out('tick_ok', '', { ok: true });
  }
  // マイク拒否・ASRエラーも可視通知に変換（無言失敗排除）
  onMicError(code: unknown): any {
    this.#log('mic_error', String(code ?? 'unknown'));
    const msg = code === 'not-allowed'
      ? 'マイクの許可が必要です。ブラウザの設定で許可してください。文字入力は使えます。'
      : code === 'no-speech'
        ? '聞き取れませんでした。もう一度話しかけてください。'
        : '音声入力で問題が起きました。文字入力は使えます。';
    if (this.state === 'listening' || this.state === 'thinking') this.state = 'armed';
    return this.#out(`mic_${code ?? 'unknown'}`, msg);
  }
  // 画面からの再開（停止・ロックは声で戻らない）
  resumeOnScreen() {
    if (this.state === 'stopped') this.state = this.#consent && this.enrolled ? 'armed' : 'off';
    this.#log('resumed_on_screen');
    return this.#out('resumed', '画面操作で再開しました。', { ok: true });
  }
}
