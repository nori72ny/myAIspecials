// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VoiceConversationBar, { VoiceConversationEntry } from './VoiceConversationBar';
import { refreshVoiceOutputAvailability } from '../voice/voiceOutputAvailability';
import {
  VoiceConversationController,
  type VoiceConversationSpeech,
} from '../voice/voiceConversation';
import type { SpeechRecognitionLike } from '../voice/voiceSpeechRecognition';

class FakeRecognition implements SpeechRecognitionLike {
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: SpeechRecognitionLike['onresult'] = null;
  onend: SpeechRecognitionLike['onend'] = null;
  onerror: SpeechRecognitionLike['onerror'] = null;
  start(): void {}
  stop(): void {}
  abort(): void {}
}

class FakeSpeech implements VoiceConversationSpeech {
  spoken: Array<{ id: string; text: string }> = [];
  private activeId: string | null = null;
  private listeners = new Set<() => void>();

  speak(id: string, text: string): boolean {
    this.spoken.push({ id, text });
    this.setActive(null);
    this.setActive(id);
    return true;
  }
  stop(): void { this.setActive(null); }
  getActiveId(): string | null { return this.activeId; }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  supported(): boolean { return true; }
  finishPlayback(): void { this.setActive(null); }
  private setActive(id: string | null): void {
    this.activeId = id;
    this.listeners.forEach((listener) => listener());
  }
}

function healthFetch(enabled: boolean) {
  return vi.fn(async (input: unknown) => {
    const url = typeof input === 'string' ? input : '';
    if (url.includes('/api/health')) {
      return { ok: true, status: 200, json: async () => ({ status: 'ok', voiceOutputEnabled: enabled }) } as Response;
    }
    throw new Error(`unhandled fetch in test: ${url}`);
  }) as unknown as typeof fetch;
}

function makeController(recognitionSupported = true, checkLocalRecognition?: () => Promise<boolean>) {
  const speech = new FakeSpeech();
  const controller = new VoiceConversationController({
    createRecognition: recognitionSupported ? () => new FakeRecognition() : () => null,
    checkLocalRecognition,
    speech,
    storage: () => null,
    now: () => new Date(2026, 10, 25, 12, 0, 0).getTime(),
  });
  return { controller, speech };
}

/** Lets the opening greeting finish and the next-turn beat pass. */
async function finishOpening(speech: FakeSpeech): Promise<void> {
  await act(async () => {
    speech.finishPlayback();
    await new Promise((resolve) => { setTimeout(resolve, 450); });
  });
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VoiceConversationBar', () => {
  it('keeps the wake/end guide visible while the voice-output switch is off (2026-12-24 Preview finding)', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(false)); });
    const { controller } = makeController();
    render(<VoiceConversationBar language="ja" controller={controller} />);
    // Controls stay fail-closed, but the guide line itself is
    // always on the top screen, Japanese and English together.
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('「ハイ、ピクセル」');
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('Hi, Pixel');
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('「バイバイ、ピクセル」');
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('Bye-bye, Pixel');
    expect(screen.queryByTestId('voice-conversation-main')).toBeNull();
    expect(screen.queryByTestId('voice-conversation-wake-toggle')).toBeNull();
  });

  it('keeps the wake/end guide visible when the browser cannot recognize speech', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller } = makeController(false);
    render(<VoiceConversationBar language="ja" controller={controller} />);
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('「ハイ、ピクセル」');
    expect(screen.getByTestId('voice-conversation-guide').textContent)
      .toContain('Hi, Pixel');
    expect(screen.queryByTestId('voice-conversation-main')).toBeNull();
  });

  it('shows a single 「ピクセルと会話」 entry button that starts the conversation at once', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller, speech } = makeController();
    render(<><VoiceConversationBar language="ja" controller={controller} /><VoiceConversationEntry language="ja" controller={controller} /></>);
    const start = screen.getByTestId('voice-conversation-start');
    // Top-screen simplification (2026-11-29, spec §1): the entry is
    // the composer's navy pill — visible label 「会話」, with the
    // full 「ピクセルと会話」 carried as its accessible name.
    expect(start.getAttribute('aria-label')).toBe('ピクセルと会話');
    expect(start.textContent).toContain('会話');
    expect(screen.queryByTestId('voice-conversation-wake-toggle')).toBeNull();

    fireEvent.click(start);
    expect(controller.getState().mode).toBe('on');
    // Orin opens: the greeting is spoken before any listening.
    expect(speech.spoken).toHaveLength(1);
    expect(screen.getByTestId('voice-conversation-bar').textContent).toContain('ピクセルが話しています');

    await finishOpening(speech);
    expect(controller.getState().phase).toBe('listening');
    expect(screen.getByTestId('voice-conversation-main').textContent).toContain('話し終える');
    expect(screen.getByTestId('voice-conversation-bar').textContent).toContain('聞き取り中です');
    controller.stopConversation();
  });

  it('shows the wake/end phrases as the main display while idle (2026-12-24 display fix)', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller } = makeController();
    render(<VoiceConversationBar language="ja" controller={controller} />);
    // Round 9: one-line summary, full old-name/English text in the fold.
    expect(screen.getByTestId('voice-conversation-guide-summary').textContent)
      .toBe('音声で始める：「ハイ、ピクセル」／終わる：「バイバイ、ピクセル」');
    expect(screen.getByTestId('voice-conversation-guide-detail').textContent)
      .toBe('待受ONで開始、会話中に終了。旧名でも開始できます：「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」。英語：Hi, Pixel／Bye-bye, Pixel');
  });

  it('tells the owner while listening that 「バイバイ、ピクセル」 ends the conversation', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller, speech } = makeController();
    render(<><VoiceConversationBar language="ja" controller={controller} /><VoiceConversationEntry language="ja" controller={controller} /></>);
    fireEvent.click(screen.getByTestId('voice-conversation-start'));
    await finishOpening(speech);
    expect(controller.getState().phase).toBe('listening');
    expect(screen.getByTestId('voice-conversation-bar').textContent).toContain('バイバイ、オリン');
    controller.stopConversation();
  });

  it('re-arms wake waiting on mount when the stored preference is on, without a greeting', async () => {
    window.localStorage.setItem('origin_voice_wake_waiting', 'on');
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller, speech } = makeController();
    render(<VoiceConversationBar language="ja" controller={controller} />);
    expect(controller.getState().mode).toBe('on');
    expect(controller.getState().wakeWaiting).toBe(true);
    expect(controller.getState().phase).toBe('idle');
    expect(speech.spoken).toEqual([]);
    expect(screen.getByTestId('voice-conversation-bar').textContent).toContain('「ハイ、ピクセル」と呼びかけてください（「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」でも使えます）');
    controller.setWakeWaiting(false);
    controller.stopConversation();
  });

  it('explains instead of starting when on-device recognition is unconfirmed', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller } = makeController(true, async () => false);
    render(<><VoiceConversationBar language="ja" controller={controller} /><VoiceConversationEntry language="ja" controller={controller} /></>);
    await act(async () => {
      fireEvent.click(screen.getByTestId('voice-conversation-start'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(controller.getState().notice).toBe('local-unavailable');
    expect(screen.getByTestId('voice-conversation-notice').textContent)
      .toContain('端末内での音声認識を確認できないため、会話と呼びかけ待受を開始しません');
    controller.stopConversation();
  });

  it('arms wake waiting from the toggle inside conversation mode', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { controller, speech } = makeController();
    render(<><VoiceConversationBar language="ja" controller={controller} /><VoiceConversationEntry language="ja" controller={controller} /></>);
    fireEvent.click(screen.getByTestId('voice-conversation-start'));
    await finishOpening(speech);
    const toggle = screen.getByTestId('voice-conversation-wake-toggle');
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(controller.getState().wakeWaiting).toBe(true);
    controller.stopConversation();
  });
});
