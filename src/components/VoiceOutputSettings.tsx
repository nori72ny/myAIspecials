import { useEffect, useState, useSyncExternalStore } from 'react';
import { Check, Play, Square, Volume2 } from 'lucide-react';
import type { OriginLanguage } from '../i18n';
import { cn } from '../utils';
import {
  getVoiceOutputAvailability,
  subscribeVoiceOutputAvailability,
} from '../voice/voiceOutputAvailability';
import {
  voiceSpeech,
  VOICE_PREVIEW_PLAYBACK_ID,
  VOICE_SPEECH_RATE_STEPS,
  type OrinVoiceOption,
  type VoiceSpeechRateStep,
} from '../voice/voiceSpeech';
import {
  getStoredVoiceConversationTone,
  resolveStoredVoiceConversationStyle,
  setStoredVoiceConversationTone,
  VOICE_CONVERSATION_TONES,
  type VoiceConversationTone,
} from '../voice/voiceConversationTone';
import {
  getStoredVoiceConversationStartStyle,
  setStoredVoiceConversationStartStyle,
  VOICE_CONVERSATION_START_STYLES,
  type VoiceConversationStartStyle,
} from '../voice/voiceConversationStartStyle';

interface Props {
  language: OriginLanguage;
}

/**
 * 声の節が実際に描画されるか（外部監査⑦／X-06、2026-12-07）。
 * 節は音声スイッチの確認が取れ、端末が読み上げに対応している
 * 時だけ出る。設定の目次も同じ条件で出し分けないと、実在しない
 * 節への目次が残るため、判定はこの1箇所に寄せて両方から使う。
 */
export function useVoiceSettingsSectionVisible(): boolean {
  const availability = useSyncExternalStore(
    subscribeVoiceOutputAvailability,
    getVoiceOutputAvailability,
    getVoiceOutputAvailability,
  );
  return availability === 'available' && voiceSpeech.supported();
}

/**
 * "Orin's voice" settings section (VC-1, VOICE_CONVERSATION_DESIGN
 * 2026-11-18 — persona addition 2026-11-18 night).
 *
 * The conversation partner is Orin, so the voice choice is presented
 * as Orin's voice, picked from the Japanese voices installed on this
 * device (on-device voices first; a gender label is attached only
 * when the voice's well-known name carries one). The choice is stored
 * on the device only. The whole section renders nothing while the
 * server switch is off or unproven — same fail-closed shape as the
 * rest of the read-aloud surface.
 *
 * The section also carries the speaking-speed steps （声の速さ，
 * VOICE_RATE_DESIGN 2026-11-27): five steps written through the
 * stored rate, applying to read-aloud, preview and conversation
 * alike, next to the conversation-tone patterns.
 */
export default function VoiceOutputSettings({ language }: Props) {
  const ja = language === 'ja';
  const sectionVisible = useVoiceSettingsSectionVisible();
  const activeId = useSyncExternalStore(
    (listener) => voiceSpeech.subscribe(listener),
    () => voiceSpeech.getActiveId(),
    () => voiceSpeech.getActiveId(),
  );
  const [voices, setVoices] = useState<OrinVoiceOption[]>(() => voiceSpeech.listJapaneseVoices());
  const [selectedURI, setSelectedURI] = useState<string | null>(() => voiceSpeech.getSelectedVoiceURI());
  const [tone, setTone] = useState<VoiceConversationTone>(() => getStoredVoiceConversationTone());
  const [rateStep, setRateStep] = useState<VoiceSpeechRateStep>(() => voiceSpeech.getRateStep());
  const [startStyle, setStartStyle] = useState<VoiceConversationStartStyle>(() => getStoredVoiceConversationStartStyle());

  const selectTone = (next: VoiceConversationTone) => {
    setStoredVoiceConversationTone(next);
    setTone(next);
  };

  const selectStartStyle = (next: VoiceConversationStartStyle) => {
    setStoredVoiceConversationStartStyle(next);
    setStartStyle(next);
  };

  const selectRateStep = (next: VoiceSpeechRateStep) => {
    voiceSpeech.setRateStep(next);
    setRateStep(next);
  };

  // Device voice catalogues often arrive after first paint
  // (voiceschanged); keep the list current while the section is open.
  useEffect(() => {
    setVoices(voiceSpeech.listJapaneseVoices());
    return voiceSpeech.subscribeVoices(() => setVoices(voiceSpeech.listJapaneseVoices()));
  }, []);

  // The heading stays findable even when this device/browser
  // cannot offer voice settings (2026-12-24 Preview finding: the
  // whole section vanished, so 「まろすけの声」 was nowhere in
  // settings). Controls remain fail-closed; only the heading and
  // the reason are shown, never a fake choice.
  if (!sectionVisible) {
    return (
      <section
        aria-labelledby="orin-voice-heading"
        data-testid="orin-voice-section"
        className="space-y-3 border-t border-[var(--border-default)] pt-5"
      >
        <h3 id="orin-voice-heading" className="flex items-center gap-2 text-sm font-bold">
          <Volume2 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
          {ja ? 'まろすけの声' : "Marosuke's voice"}
        </h3>
        <p className="origin-muted text-[13px] leading-5" role="status">
          {ja
            ? 'この端末・ブラウザでは、声の設定を使えません。読み上げに対応した端末・ブラウザで開くと、ここで声を選べます。'
            : 'Voice settings are not available on this device or browser. Open ORIGIN on a device or browser with speech output to choose a voice here.'}
        </p>
      </section>
    );
  }

  const effectiveURI = selectedURI && voices.some((voice) => voice.voiceURI === selectedURI)
    ? selectedURI
    : (voices[0]?.voiceURI ?? null);
  const previewing = activeId === VOICE_PREVIEW_PLAYBACK_ID;

  const selectVoice = (voiceURI: string) => {
    voiceSpeech.selectVoice(voiceURI);
    setSelectedURI(voiceURI);
  };

  const togglePreview = () => {
    if (previewing) {
      voiceSpeech.stop();
      return;
    }
    if (effectiveURI) voiceSpeech.preview(effectiveURI, resolveStoredVoiceConversationStyle());
  };

  return (
    <section
      aria-labelledby="orin-voice-heading"
      data-testid="orin-voice-section"
      className="space-y-3 border-t border-[var(--border-default)] pt-5"
    >
      <h3 id="orin-voice-heading" className="flex items-center gap-2 text-sm font-bold">
        <Volume2 className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
        {ja ? 'まろすけの声' : "Marosuke's voice"}
      </h3>
      <p className="origin-muted text-[13px] leading-5">
        {ja
          ? '回答を読み上げるときの、まろすけの声を選べます。声はこの端末に用意されているものを使います。'
          : "Choose Marosuke's voice for reading answers aloud. The voices come from this device."}
      </p>
      {voices.length === 0 ? (
        <p className="origin-muted text-[13px] leading-5" role="status">
          {ja
            ? 'この端末では、日本語の声がまだ見つかりませんでした。'
            : 'No Japanese voice was found on this device yet.'}
        </p>
      ) : (
        <>
          <div role="radiogroup" aria-labelledby="orin-voice-heading" className="grid gap-2">
            {voices.map((voice) => {
              const selected = voice.voiceURI === effectiveURI;
              return (
                <button
                  type="button"
                  key={voice.voiceURI}
                  role="radio"
                  aria-checked={selected}
                  data-testid={`orin-voice-option-${voice.voiceURI}`}
                  onClick={() => selectVoice(voice.voiceURI)}
                  style={{ minHeight: 48 }}
                  className={cn(
                    'flex min-h-12 items-center gap-2 rounded-xl border px-3 text-left text-sm font-semibold transition',
                    selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button',
                  )}
                >
                  {selected && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  <span className="min-w-0">
                    <span className="block truncate">{voice.name}</span>
                    <span className={cn('block text-[13px] font-medium', selected ? '' : 'origin-muted')}>
                      {[
                        voice.gender === 'female' ? (ja ? '女性の声' : 'Female voice') : voice.gender === 'male' ? (ja ? '男性の声' : 'Male voice') : '',
                        voice.localService ? (ja ? 'この端末の声' : 'On-device voice') : '',
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-testid="orin-voice-preview-button"
            onClick={togglePreview}
            className="origin-secondary-button inline-flex min-h-12 items-center gap-1.5 rounded-xl px-3 text-sm font-semibold"
          >
            {previewing
              ? <Square className="h-4 w-4" aria-hidden="true" />
              : <Play className="h-4 w-4" aria-hidden="true" />}
            {previewing ? (ja ? '停止' : 'Stop') : (ja ? '試しに聞く' : 'Preview')}
          </button>
        </>
      )}
      <div>
        <h4 id="orin-voice-speed-heading" className="text-sm font-bold">
          {ja ? '声の速さ' : 'Speaking speed'}
        </h4>
        <p className="origin-muted mt-1 text-[13px] leading-5">
          {ja
            ? '読み上げと会話で、まろすけが話す速さを選べます。'
            : 'Choose how fast Marosuke speaks, for reading aloud and for conversation.'}
        </p>
        <div role="radiogroup" aria-labelledby="orin-voice-speed-heading" className="mt-2 flex flex-wrap gap-2">
          {VOICE_SPEECH_RATE_STEPS.map((option) => {
            const selected = option.id === rateStep;
            return (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={selected}
                data-testid={`orin-voice-speed-${option.id}`}
                onClick={() => selectRateStep(option.id)}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-semibold transition',
                  selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button',
                )}
              >
                {ja ? option.labelJa : option.labelEn}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <h4 id="orin-voice-tone-heading" className="text-sm font-bold">
          {ja ? '会話の口調' : 'Conversation tone'}
        </h4>
        <p className="origin-muted mt-1 text-[13px] leading-5">
          {ja
            ? '「まろすけと会話」で話すときの、まろすけの口調を選べます。'
            : 'Choose how Marosuke sounds in voice conversation.'}
        </p>
        <div role="radiogroup" aria-labelledby="orin-voice-tone-heading" className="mt-2 flex flex-wrap gap-2">
          {VOICE_CONVERSATION_TONES.map((option) => {
            const selected = option.id === tone;
            return (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={selected}
                data-testid={`orin-voice-tone-${option.id}`}
                onClick={() => selectTone(option.id)}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-semibold transition',
                  selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button',
                )}
              >
                {ja ? option.labelJa : option.labelEn}
              </button>
            );
          })}
        </div>
      </div>
      <div>
        <h4 id="orin-voice-start-heading" className="text-sm font-bold">
          {ja ? '会話の始まり方' : 'How conversation starts'}
        </h4>
        <p className="origin-muted mt-1 text-[13px] leading-5">
          {ja
            ? '会話ボタンを押したときに、まろすけが挨拶してから始めるか、挨拶なしですぐ聞き取りを始めるかを選べます。'
            : 'Choose whether Marosuke greets you first when you press the conversation button, or starts listening right away.'}
        </p>
        <div role="radiogroup" aria-labelledby="orin-voice-start-heading" className="mt-2 flex flex-wrap gap-2">
          {VOICE_CONVERSATION_START_STYLES.map((option) => {
            const selected = option.id === startStyle;
            return (
              <button
                type="button"
                key={option.id}
                role="radio"
                aria-checked={selected}
                data-testid={`orin-voice-start-${option.id}`}
                onClick={() => selectStartStyle(option.id)}
                className={cn(
                  'inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-semibold transition',
                  selected ? 'origin-primary-button origin-brand-button border-transparent' : 'origin-secondary-button',
                )}
              >
                {ja ? option.labelJa : option.labelEn}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
