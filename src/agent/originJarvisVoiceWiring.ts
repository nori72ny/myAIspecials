// JARVIS音声接続の最小配線（2026-12-22、作業コピー実装）。
// 前提: 緊急停止の自然文対応（PR #1854）は公開済みとして扱い、停止判定は
// 統一コア側の classifyPhrase / voiceInput に一本化する（ここで再実装しない）。
//
// 配線の範囲と安全境界:
// - 入力はブラウザ標準の音声認識（Web Speech API、既存
//   voice/voiceSpeechRecognition を再利用）。ORIGINサーバーへ音声・
//   文字起こしは送らず、保存もしない。費用$0。
//   ※端末内処理（processLocally＋日本語パック）を確認できない環境
//     では開始しない（2026-12-24決定、fail-closed）。理由は画面に表示する。
// - 緊急停止だけは誰の声でも即座に統一コアへ渡す（途中経過の認識でも
//   止める方向に倒す）。停止要求後は聞き取りを止め、停止記録の保存と
//   既存プレビュー側への伝播を呼び出し側コールバックで行う。
// - 通常の声指示は本人声のみが原則だが、本人照合に必要な声の特徴
//   （embedding）を作る端末内モデルは未接続のため、サンプル無しで
//   voiceInput へ渡し、声ゲート側で fail-closed に拒否させる。
//   本人と確認できたふりはしない。声承認も従来どおり不可。
// - 聞き取りは画面ボタン（利用者の操作）でのみ開始し、5分で自動終了
//   する。常時マイクONにはしない。エラー・終了はすべて可視メッセージ
//   に変換する（無言失敗なし）。
import {
  browserSpeechRecognitionPresent,
  createBrowserSpeechRecognition,
  ensureLocalJapaneseRecognition,
  extractTranscripts,
  type SpeechRecognitionFactory,
  type SpeechRecognitionLike,
} from '../voice/voiceSpeechRecognition';
import { classifyPhrase } from './originJarvisUnifiedVoice';

export const JARVIS_VOICE_LISTEN_MAX_MS = 5 * 60_000;

export type JarvisVoiceWiringState = 'idle' | 'listening' | 'stopped' | 'error' | 'unsupported';

export interface JarvisVoiceWiringDeps {
  /** 統一コアの入口。voiceInput だけを使う（直接実行・承認の入口は無い）。 */
  endpoint: { voiceInput: (input: { text?: string }) => any };
  createRecognition?: SpeechRecognitionFactory;
  /** 端末内認識ゲート（2026-12-24決定）。trueが確認できるまで聞き取りを開始しない。テストでfactoryを差し替えた場合は省略時にゲートも省略する。 */
  checkLocalRecognition?: () => Promise<boolean>;
  /** 緊急停止要求の直後に呼ぶ（停止記録の保存など）。 */
  persistStop?: () => void;
  /** 緊急停止要求の直後に呼ぶ（既存プレビュー側への伝播など）。 */
  onEmergencyStop?: () => void;
  /** 状態・メッセージの可視通知。 */
  onUpdate?: (state: JarvisVoiceWiringState, message: string) => void;
  /** 聞き取り上限（テスト用に差し替え可）。 */
  maxListenMs?: number;
}

const REFUSAL_MESSAGES: Record<string, string> = {
  not_ready: '本人声の照合モデルが未接続のため、通常の声指示は受け付けません。緊急停止だけは誰の声でも使えます。',
  voice_approval_forbidden: '承認は声ではできません。画面のボタンを押してください。',
  emergency_stopped: '緊急停止中です。再開は画面から理由を選んで行ってください。',
  emergency_stop_requested_not_completed: '緊急停止を要求中です。まだ停止完了ではありません。',
  paused_by_user_takeover: '一時停止中のため声指示は受け付けません。',
  challenge_required: '本人確認が必要です。画面から操作してください。',
  no_speech: '聞き取れませんでした。もう一度話しかけてください。',
};

export class JarvisVoiceWiring {
  state: JarvisVoiceWiringState = 'idle';
  message = '声の聞き取りは止まっています。';
  #deps: JarvisVoiceWiringDeps;
  #recognition: SpeechRecognitionLike | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #active = false;
  #localGate: 'unknown' | 'available' | 'unavailable' = 'unknown';
  #localGateCheckInFlight = false;

  constructor(deps: JarvisVoiceWiringDeps) {
    this.#deps = deps;
  }

  #emit(state: JarvisVoiceWiringState, message: string) {
    this.state = state;
    this.message = message;
    this.#deps.onUpdate?.(state, message);
  }

  /** 画面ボタンから呼ぶ。対応ブラウザでなければ可視で知らせて終わる。
   * 端末内処理を確認できない環境では開始しない（2026-12-24決定）。
   * 確認中は可視メッセージを出し、確認できたらそのまま聞き取りへ進む。 */
  start(): boolean {
    if (this.#active) return true;
    const gateApplies = !this.#deps.createRecognition || !!this.#deps.checkLocalRecognition;
    if (gateApplies && this.#localGate !== 'available') {
      if (this.#localGate === 'unavailable') this.#localGate = 'unknown';
      if (!this.#localGateCheckInFlight) {
        this.#localGateCheckInFlight = true;
        const check = this.#deps.checkLocalRecognition ?? ensureLocalJapaneseRecognition;
        void check()
          .catch(() => false)
          .then((ready) => {
            this.#localGateCheckInFlight = false;
            this.#localGate = ready ? 'available' : 'unavailable';
            if (ready) {
              if (!this.#active) this.start();
            } else {
              this.#emit('unsupported', '端末内での音声認識を確認できないため、聞き取りを開始しません。対応ブラウザで日本語の音声認識パックを導入してから、もう一度お試しください。画面の緊急停止ボタンは使えます。');
            }
          });
      }
      this.#emit('idle', '端末内で音声認識できるか確認しています。確認できるまで聞き取りは開始しません。');
      return false;
    }
    let recognition: SpeechRecognitionLike | null = null;
    try {
      recognition = (this.#deps.createRecognition ?? createBrowserSpeechRecognition)();
    } catch {
      recognition = null;
    }
    if (!recognition) {
      this.#emit('unsupported', !this.#deps.createRecognition && browserSpeechRecognitionPresent()
        ? '端末内での音声認識を確認できないため、聞き取りを開始しません。対応ブラウザで日本語の音声認識パックを導入してから、もう一度お試しください。画面の緊急停止ボタンは使えます。'
        : 'このブラウザでは音声認識が使えません。画面の緊急停止ボタンを使ってください。');
      return false;
    }
    this.#recognition = recognition;
    this.#active = true;
    recognition.lang = 'ja-JP';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (!this.#active) return;
      const { finalText, interimText } = extractTranscripts(event);
      // 止める方向だけは途中経過でも即座に倒す（確定待ちで遅らせない）。
      const heard = finalText || interimText;
      if (heard && classifyPhrase(heard) === 'emergency_stop') {
        this.#handleEmergencyStop(heard);
        return;
      }
      if (finalText.trim()) this.#handleUtterance(finalText);
    };
    recognition.onerror = (event) => {
      if (!this.#active) return;
      const code = event?.error ?? 'unknown';
      this.#teardown();
      this.#emit('error', code === 'not-allowed' || code === 'service-not-allowed'
        ? 'マイクの許可が必要です。ブラウザの設定で許可してください。画面の緊急停止ボタンは使えます。'
        : code === 'no-speech'
          ? '聞き取れませんでした。もう一度「声で聞き取る」を押してください。'
          : '音声認識で問題が起きました。画面の緊急停止ボタンは使えます。');
    };
    recognition.onend = () => {
      // ブラウザ側の自動終了。聞き取り中なら再開し、再開できなければ可視で知らせる。
      if (!this.#active || this.#recognition !== recognition) return;
      try {
        recognition.start();
      } catch {
        this.#teardown();
        this.#emit('error', '音声認識を再開できませんでした。もう一度「声で聞き取る」を押してください。');
      }
    };
    try {
      recognition.start();
    } catch {
      this.#teardown();
      this.#emit('error', '音声認識を開始できませんでした。画面の緊急停止ボタンは使えます。');
      return false;
    }
    const maxMs = this.#deps.maxListenMs ?? JARVIS_VOICE_LISTEN_MAX_MS;
    this.#timer = setTimeout(() => {
      if (!this.#active) return;
      this.#teardown();
      this.#emit('idle', '聞き取りの上限（5分）に達したため止めました。必要なときはもう一度押してください。');
    }, maxMs);
    this.#emit('listening', '聞き取り中です。「止めて」と言うと誰の声でも緊急停止を要求します。通常の声指示は本人声の照合モデル未接続のため受け付けません。');
    return true;
  }

  /** 利用者が画面で止める（緊急停止ではない）。 */
  stopListening() {
    if (!this.#active) return;
    this.#teardown();
    this.#emit('idle', '声の聞き取りを止めました。');
  }

  dispose() {
    this.#teardown();
  }

  #teardown() {
    this.#active = false;
    if (this.#timer !== null) { clearTimeout(this.#timer); this.#timer = null; }
    const recognition = this.#recognition;
    this.#recognition = null;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try { recognition.abort(); } catch { /* 停止済みなら何もしない */ }
    }
  }

  #handleEmergencyStop(text: string) {
    // サンプル（本人照合）は付けない。緊急停止は誰の声でも通る設計。
    const r = this.#deps.endpoint.voiceInput({ text });
    this.#teardown();
    this.#deps.persistStop?.();
    this.#deps.onEmergencyStop?.();
    this.#emit('stopped', r?.already
      ? '緊急停止はすでに要求済みです。再開は画面から理由を選んで行ってください。'
      : '声で緊急停止を要求しました。停止確認が揃うまで停止完了とは表示しません。再開は画面から行ってください。');
  }

  #handleUtterance(text: string) {
    // 本人照合サンプルは未接続のため付けない。声ゲートが fail-closed に
    // 拒否し、その理由をそのまま可視化する（計画窓は開かない）。
    const r = this.#deps.endpoint.voiceInput({ text });
    if (r?.ok && r?.action === 'emergency_stop') {
      this.#teardown();
      this.#deps.persistStop?.();
      this.#deps.onEmergencyStop?.();
      this.#emit('stopped', '声で緊急停止を要求しました。停止確認が揃うまで停止完了とは表示しません。');
      return;
    }
    const reason = typeof r?.reason === 'string' ? r.reason : 'unknown';
    const message = REFUSAL_MESSAGES[reason]
      ?? (typeof r?.message === 'string' && r.message
        ? r.message
        : '声指示を受け付けませんでした。画面から操作してください。');
    // 聞き取り自体は続ける（緊急停止の受け付けを維持する）。
    this.#emit('listening', message);
  }
}
