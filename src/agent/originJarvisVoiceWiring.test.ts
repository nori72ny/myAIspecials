import { describe, expect, it, vi } from 'vitest';
import { UnifiedJarvisEndpoint } from './originJarvisUnifiedCore';
import { JarvisVoiceWiring } from './originJarvisVoiceWiring';
import type { SpeechRecognitionLike } from '../voice/voiceSpeechRecognition';

// JARVIS音声接続の最小配線: ブラウザ音声認識の文字起こしを統一コアの
// voiceInput へ渡すだけ。本人照合サンプルは未接続のため通常指示は
// fail-closed に拒否され、緊急停止だけは誰の声でも即要求になる。
class FakeRecognition implements SpeechRecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike['onresult'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  started = 0;
  aborted = 0;
  start() { this.started += 1; }
  stop() { this.onend?.(); }
  abort() { this.aborted += 1; }
  hear(text: string, isFinal = true) {
    const result = Object.assign([{ transcript: text }], { isFinal, length: 1 });
    this.onresult?.({ resultIndex: 0, results: [result] as any });
  }
  fail(error: string) { this.onerror?.({ error }); }
}

function setup() {
  const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
  const recognition = new FakeRecognition();
  const updates: Array<{ state: string; message: string }> = [];
  const persistStop = vi.fn();
  const onEmergencyStop = vi.fn();
  const wiring = new JarvisVoiceWiring({
    endpoint,
    createRecognition: () => recognition,
    persistStop,
    onEmergencyStop,
    onUpdate: (state, message) => updates.push({ state, message }),
  });
  return { endpoint, recognition, updates, persistStop, onEmergencyStop, wiring };
}

describe('JARVIS音声接続の最小配線', () => {
  it('画面操作で聞き取りを開始し、ja-JP・連続・途中経過ありで認識する', () => {
    const { recognition, wiring } = setup();
    expect(wiring.start()).toBe(true);
    expect(recognition.lang).toBe('ja-JP');
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(wiring.state).toBe('listening');
    wiring.dispose();
  });

  it('緊急停止は途中経過の認識でも即要求し、保存・伝播して聞き取りを止める', () => {
    const { endpoint, recognition, persistStop, onEmergencyStop, wiring } = setup();
    wiring.start();
    recognition.hear('止めて', false);
    expect(endpoint.state().stop.state).toBe('stop_requested');
    expect(persistStop).toHaveBeenCalledTimes(1);
    expect(onEmergencyStop).toHaveBeenCalledTimes(1);
    expect(wiring.state).toBe('stopped');
    expect(wiring.message).toContain('停止完了とは表示しません');
    expect(recognition.aborted).toBe(1);
  });

  it('通常の声指示は本人照合未接続のため拒否され、計画窓は開かない', () => {
    const { endpoint, recognition, wiring } = setup();
    wiring.start();
    recognition.hear('明日の予定を教えて');
    expect(endpoint.state().planWindowOpen).toBe(false);
    expect(endpoint.state().stop.state).toBe('running');
    expect(wiring.state).toBe('listening');
    expect(wiring.message).toContain('本人声の照合モデルが未接続');
    wiring.dispose();
  });

  it('声の「承認」は承認にならず、理由が可視化される', () => {
    const { endpoint, recognition, wiring } = setup();
    wiring.start();
    recognition.hear('承認');
    expect(endpoint.state().planWindowOpen).toBe(false);
    expect(wiring.message).toContain('承認は声ではできません');
    wiring.dispose();
  });

  it('音声認識が無いブラウザでは可視で知らせ、例外を投げない', () => {
    const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
    const wiring = new JarvisVoiceWiring({ endpoint, createRecognition: () => null });
    expect(wiring.start()).toBe(false);
    expect(wiring.state).toBe('unsupported');
    expect(wiring.message).toContain('緊急停止ボタン');
  });

  it('マイク拒否は可視エラーになり、聞き取りを続けない', () => {
    const { recognition, wiring } = setup();
    wiring.start();
    recognition.fail('not-allowed');
    expect(wiring.state).toBe('error');
    expect(wiring.message).toContain('マイクの許可');
    expect(recognition.aborted).toBe(1);
  });

  it('ブラウザ側の自動終了では聞き取りを再開する', () => {
    const { recognition, wiring } = setup();
    wiring.start();
    recognition.onend?.();
    expect(recognition.started).toBe(2);
    expect(wiring.state).toBe('listening');
    wiring.dispose();
  });

  it('利用者が画面で止めると聞き取りだけ止まり、緊急停止にはならない', () => {
    const { endpoint, wiring } = setup();
    wiring.start();
    wiring.stopListening();
    expect(wiring.state).toBe('idle');
    expect(endpoint.state().stop.state).toBe('running');
  });
});
