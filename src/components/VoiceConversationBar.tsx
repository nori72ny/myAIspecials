import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AudioLines, Mic, Square, Volume2, X } from 'lucide-react';
import type { OriginLanguage } from '../i18n';
import {
  getVoiceOutputAvailability,
  subscribeVoiceOutputAvailability,
} from '../voice/voiceOutputAvailability';
import { getStoredWakeWaitingPreference } from '../voice/voiceWakeWaitingPreference';
import {
  voiceConversation,
  type VoiceConversationController,
} from '../voice/voiceConversation';

interface Props {
  language: OriginLanguage;
  /** Guide line shows on the home screen only; in a conversation
   *  its height pushed the sticky presence bar over the first
   *  message (E2E 2026-12-25). Controls/notices unaffected. */
  guideVisible?: boolean;
  /** Injectable for tests; the app uses the shared controller. */
  controller?: VoiceConversationController;
}

/**
 * The "conversation" surface (VC-2, VOICE_CONVERSATION_DESIGN
 * 2026-11-18; entry shape decided by the owner 2026-11-25). Sits
 * with the other composer bands and renders only when the server
 * switch proved on at startup AND this device can both hear and
 * speak — otherwise the composer looks exactly as it did before
 * (fail closed, same discipline as the read-aloud button).
 *
 * The entry is a single button — microphone icon + 「オリンと会話」 —
 * and pressing it starts conversation mode at once: Orin speaks an
 * opening line and the first listening turn follows. Inside the
 * mode the loop runs itself (owner, 2026-11-27): a finished
 * utterance is sent at once — never placed in the composer — the
 * answer's summary is spoken, and the next listening turn opens on
 * its own. No button press stands between turns; the main button
 * follows the floor (finish / barge in / listen again), the status
 * line names whose turn it is in plain words, the conversation
 * ends with the stop button or the owner's spoken 「バイバイ、
 * オリン」, and the wake toggle arms the 「ハイ、オリン」 waiting
 * for when the conversation rests.
 *
 * Top-screen simplification (2026-11-29, spec §1): the idle entry
 * no longer sits in its own grey band above the composer. The
 * entry button is exported separately as VoiceConversationEntry
 * and lives at the left end of the composer's action row (navy
 * pill 「会話」, icon-only under 640px); this component keeps the
 * in-conversation control band and any notice that has to surface
 * while the mode rests.
 */
export default function VoiceConversationBar({ language, controller = voiceConversation, guideVisible = true }: Props) {
  const availability = useSyncExternalStore(
    subscribeVoiceOutputAvailability,
    getVoiceOutputAvailability,
    getVoiceOutputAvailability,
  );
  const state = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getState(),
    () => controller.getState(),
  );
  const supported = useMemo(() => controller.supported(), [controller]);

  // Standby is a stored preference: when the surface appears with
  // voice output available and the owner left wake waiting on,
  // re-arm it (silently — no greeting for merely opening the app),
  // so 「ハイ、オリン」 works across reloads and conversation
  // endings. restoreWakeWaiting is a no-op when already armed.
  useEffect(() => {
    if (availability === 'available' && supported && getStoredWakeWaitingPreference()) {
      controller.restoreWakeWaiting();
    }
  }, [availability, supported, controller]);

  const ja = language === 'ja';
  const { mode, phase, wakeWaiting, interimText, notice } = state;

  // The wake/end guide line is always visible above the composer
  // (2026-12-24 Preview finding: gating it on availability/support
  // hid it entirely in environments where conversation cannot
  // start, so the phrases were nowhere on the top screen). Only
  // the controls stay fail-closed; the guide itself starts
  // nothing. Japanese and English phrases are shown together.
  // Round 9 (2027-01-02): one-line summary + fold. The former
  // single sentence nested 「」 inside （） twice and ran 3-4 lines
  // on phones; the summary keeps the main start/end phrases on
  // one line and the fold keeps the full old-name and English
  // phrases reachable (owner old-name併用 decision unchanged).
  const guideContent = (
    <details data-testid="voice-conversation-guide" className="origin-phrase-break text-[var(--text-info)]">
      <summary data-testid="voice-conversation-guide-summary" className="flex min-h-11 cursor-pointer flex-wrap items-center">
        <span>{ja ? '音声で始める：「ハイ、ピクセル」' : 'Voice: say "Hi, Pixel" to start'}</span>
        <span>{ja ? '／終わる：「バイバイ、ピクセル」' : ' / "Bye-bye, Pixel" to end'}</span>
      </summary>
      <p data-testid="voice-conversation-guide-detail" className="m-0 pb-1">
        {ja
          ? '待受ONで開始、会話中に終了。旧名でも開始できます：「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」。英語：Hi, Pixel／Bye-bye, Pixel'
          : 'Wake waiting on to start, during the conversation to end. Also works: "Hi, Norin", "Hi, Marosuke", "Hi, Orin". Japanese: ハイ、ピクセル／バイバイ、ピクセル'}
      </p>
    </details>
  );
  const guide = guideVisible ? (
    <div data-testid="voice-conversation-bar" className="mb-1.5 rounded-lg bg-[var(--bg-info-box)] px-3 py-1 text-[13px] leading-[1.6] text-[var(--text-info)]">
      {guideContent}
    </div>
  ) : null;

  if (availability !== 'available' || !supported) return guide;

  const noticeText = notice === 'daily-limit'
    ? (ja ? '今日の会話の上限に達しました' : 'You have reached today’s conversation limit')
    : notice === 'unsupported'
      ? (ja ? 'このブラウザでは会話を使えません' : 'Conversation is not available in this browser')
      : notice === 'local-unavailable'
        ? (ja ? '端末内での音声認識を確認できないため、会話と呼びかけ待受を開始しません。対応ブラウザで日本語の音声認識パックを導入してから、もう一度お試しください' : 'On-device speech recognition could not be confirmed, so conversation and wake-phrase standby will not start. Install the Japanese on-device recognition pack in a supported browser, then try again')
      : notice === 'permission-denied'
        ? (ja ? 'マイクの使用が許可されませんでした。ブラウザの設定でマイクを許可してください' : 'Microphone access was not allowed. Please allow the microphone in your browser settings')
      : notice === 'network-unavailable'
        ? (ja ? '音声認識で通信エラーが続きました。接続を確認してから、もう一度お試しください。文字入力はそのまま使えます' : 'Speech recognition kept hitting a network error. Check your connection, then try again. Text input still works')
      : notice === 'microphone-unavailable'
        ? (ja ? 'マイクを使えませんでした。接続を確認し、他のアプリがマイクを使っていないか確かめてから、もう一度お試しください。文字入力はそのまま使えます' : 'The microphone could not be used. Check its connection and that no other app is using it, then try again. Text input still works')
        : notice === 'failed'
          ? (ja ? 'うまくいきませんでした。もう一度お試しください' : 'Something did not work. Please try again')
          : null;

  const noticeRow = noticeText && (
    <div data-testid="voice-conversation-notice" role="alert" className="mt-1 flex items-center justify-between gap-2">
      <span className="min-w-0 font-semibold">{noticeText}</span>
      <button
        type="button"
        aria-label={ja ? '閉じる' : 'Dismiss'}
        onClick={() => controller.clearNotice()}
        className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-semibold"
      >
        <X aria-hidden="true" size={16} />
      </button>
    </div>
  );

  if (mode === 'off') {
    // The idle entry moved into the composer's action row
    // (VoiceConversationEntry). Above the composer, one muted line
    // keeps the wake/end phrases visible as the main display
    // (owner rename 2026-12-23: 「ハイ、ピクセル」 starts when wake
    // waiting is armed, 「バイバイ、ピクセル」 ends the conversation;
    // the former 「ハイ、オリン」 stays accepted as a secondary
    // note), plus any pending notice (daily limit, permission,
    // failure). Recognition accepts both phrase pairs
    // (voiceSpeechRecognition WAKE_PHRASES / END_PHRASES).
    return (
      <div data-testid="voice-conversation-bar" className="mb-1.5 rounded-lg bg-[var(--bg-info-box)] px-3 py-1 text-[13px] leading-[1.6] text-[var(--text-info)]">
        {guideVisible ? guideContent : null}
        {noticeRow}
      </div>
    );
  }

  const statusText = phase === 'listening'
    ? (ja ? '聞き取り中です。話してください' : 'Listening — go ahead')
    : phase === 'thinking'
        ? (ja ? '考え中です' : 'Thinking…')
        : phase === 'speaking'
          ? (ja ? 'ピクセルが話しています' : 'Pixel is speaking')
          : wakeWaiting
            ? (ja ? '「ハイ、ピクセル」と呼びかけてください（「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます）' : 'Say "Hi, Pixel" to start ("Hi, Norin", "Hi, Marosuke" and "Hi, Orin" also work)')
            : (ja ? '待機中です' : 'Standing by');

  const mainLabel = phase === 'listening'
    ? (ja ? '話し終える' : 'Done speaking')
    : phase === 'speaking'
      ? (ja ? '割り込んで話す' : 'Interrupt and speak')
      : phase === 'idle'
        ? (ja ? '話す' : 'Speak')
        : (ja ? '会話中' : 'In conversation');

  return (
    <div data-testid="voice-conversation-bar" className="origin-surface-muted mb-2 rounded-xl px-3 py-2 text-sm">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 font-semibold" role="status" aria-live="polite">
          {phase === 'listening'
            ? <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 animate-pulse rounded-full bg-[var(--danger)]" />
            : phase === 'speaking'
              ? <Volume2 aria-hidden="true" size={16} className="shrink-0" />
              : <Mic aria-hidden="true" size={16} className="shrink-0" />}
          <span className="min-w-0 truncate">{statusText}</span>
        </span>
        <span className="flex shrink-0 gap-2">
          <button
            type="button"
            data-testid="voice-conversation-wake-toggle"
            aria-pressed={wakeWaiting}
            onClick={() => controller.setWakeWaiting(!wakeWaiting)}
            className="origin-secondary-button min-h-11 shrink-0 px-3 text-sm font-semibold"
          >
            {ja ? '呼びかけ待受' : 'Wake phrase'}
          </button>
          <button
            type="button"
            data-testid="voice-conversation-main"
            disabled={phase === 'thinking'}
            onClick={() => controller.pressMainButton()}
            className="origin-primary-button origin-brand-button min-h-11 shrink-0 px-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50"
          >
            {mainLabel}
          </button>
          <button
            type="button"
            data-testid="voice-conversation-stop" data-gesture-allow="voice-conversation-stop" data-gesture-action="close"
            aria-label={ja ? '会話を終える' : 'End conversation'}
            onClick={() => controller.stopConversation()}
            className="origin-secondary-button inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center px-2 text-sm font-semibold"
          >
            <Square aria-hidden="true" size={16} />
          </button>
        </span>
      </div>
      {phase === 'listening' && interimText && (
        <p data-testid="voice-conversation-interim" className="origin-muted m-0 mt-1 truncate text-sm">{interimText}</p>
      )}
      {phase === 'listening' && !interimText && (
        <p className="origin-muted m-0 mt-1 text-sm">{ja ? '終わるときは「バイバイ、ピクセル」と言ってください（「バイバイ、のりん」「バイバイ、まろすけ」「バイバイ、オリン」でも使えます）' : 'Say "Bye-bye, Pixel" to end ("Bye-bye, Norin", "Bye-bye, Marosuke" and "Bye-bye, Orin" also work)'}</p>
      )}
      {noticeRow}
    </div>
  );
}

/**
 * The conversation entry (top-screen simplification, 2026-11-29,
 * spec §1): a navy pill at the left end of the composer's action
 * row — icon + 「会話」 at 640px and up, a 36px icon-only circle
 * under 640px (aria-label keeps the full 「オリンと会話」 name).
 * Pressing it starts conversation mode at once, exactly as the
 * retired band's button did (same controller call). Renders only
 * while the mode rests; inside the mode the control band above
 * the composer (VoiceConversationBar) carries the controls.
 */
export function VoiceConversationEntry({ language, controller = voiceConversation }: Props) {
  const availability = useSyncExternalStore(
    subscribeVoiceOutputAvailability,
    getVoiceOutputAvailability,
    getVoiceOutputAvailability,
  );
  const state = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.getState(),
    () => controller.getState(),
  );
  const supported = useMemo(() => controller.supported(), [controller]);

  if (availability !== 'available' || !supported) return null;
  if (state.mode !== 'off') return null;

  const ja = language === 'ja';
  return (
    <button
      type="button"
      data-testid="voice-conversation-start"
      aria-label={ja ? 'ピクセルと会話' : 'Talk with Pixel'}
      title={ja ? 'ピクセルと声で会話する' : 'Talk with Pixel by voice'}
      onClick={() => controller.pressMainButton()}
      className="origin-conversation-entry"
    >
      <span className="origin-conversation-entry__pill">
        <AudioLines aria-hidden="true" size={16} />
        <span className="origin-conversation-entry__label">{ja ? '会話' : 'Talk'}</span>
      </span>
    </button>
  );
}
