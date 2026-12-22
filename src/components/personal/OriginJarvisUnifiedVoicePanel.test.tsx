import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BrainClient, UnifiedJarvisEndpoint } from '../../agent/originJarvisUnifiedCore';
import { OriginJarvisUnifiedPanel } from './OriginJarvisUnifiedPanel';
import type { SpeechRecognitionLike } from '../../voice/voiceSpeechRecognition';

// 音声最小配線の画面側: ボタンで聞き取り開始→「止めて」で統一コアが
// 停止要求になり、保存・伝播コールバックが呼ばれる。通常指示は拒否表示。
class FakeRecognition implements SpeechRecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike['onresult'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  start() { /* 模擬 */ }
  stop() { this.onend?.(); }
  abort() { /* 模擬 */ }
  hear(text: string) {
    const result = Object.assign([{ transcript: text }], { isFinal: true, length: 1 });
    this.onresult?.({ resultIndex: 0, results: [result] as any });
  }
}

describe('JARVIS統一コア 音声最小配線（画面）', () => {
  it('「止めて」で緊急停止を要求し、完了とは表示しない', () => {
    const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
    const recognition = new FakeRecognition();
    const persistStop = vi.fn();
    const onEmergencyStop = vi.fn();
    render(
      <OriginJarvisUnifiedPanel
        endpoint={endpoint}
        brain={new BrainClient()}
        deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC' }}
        persistStop={persistStop}
        onEmergencyStop={onEmergencyStop}
        createVoiceRecognition={() => recognition}
      />,
    );
    expect(screen.getByTestId('origin-jarvis-unified-voice-state').textContent)
      .toContain('止まっています');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-voice-start'));
    expect(screen.getByTestId('origin-jarvis-unified-voice-state').textContent)
      .toContain('聞き取り中');
    act(() => recognition.hear('止めて'));
    expect(endpoint.state().stop.state).toBe('stop_requested');
    expect(persistStop).toHaveBeenCalled();
    expect(onEmergencyStop).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('origin-jarvis-unified-voice-state').textContent)
      .toContain('停止完了とは表示しません');
  });

  it('通常の声指示は本人照合未接続として拒否表示され、計画窓は開かない', () => {
    const endpoint = new UnifiedJarvisEndpoint({ device: 'pc' });
    const recognition = new FakeRecognition();
    render(
      <OriginJarvisUnifiedPanel
        endpoint={endpoint}
        brain={new BrainClient()}
        deviceResolution={{ device: 'pc', reason: 'test', capabilityLabel: 'PC' }}
        persistStop={() => undefined}
        onEmergencyStop={() => undefined}
        createVoiceRecognition={() => recognition}
      />,
    );
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-voice-start'));
    act(() => recognition.hear('予定を教えて'));
    expect(endpoint.state().planWindowOpen).toBe(false);
    expect(screen.getByTestId('origin-jarvis-unified-voice-state').textContent)
      .toContain('本人声の照合モデルが未接続');
    fireEvent.click(screen.getByTestId('origin-jarvis-unified-voice-stop'));
    expect(screen.getByTestId('origin-jarvis-unified-voice-state').textContent)
      .toContain('止めました');
    expect(endpoint.state().stop.state).toBe('running');
  });
});
