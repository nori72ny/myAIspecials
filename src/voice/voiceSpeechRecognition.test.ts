import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserSpeechRecognitionPresent,
  createBrowserSpeechRecognition,
  END_PHRASE,
  ensureLocalJapaneseRecognition,
  extractTranscripts,
  localJapaneseRecognitionAvailability,
  matchEndPhrase,
  matchWakePhrase,
  normalizeHeardText,
  speechRecognitionSupported,
  type SpeechRecognitionEventLike,
} from './voiceSpeechRecognition';

function resultEvent(entries: Array<{ isFinal: boolean; transcript: string }>, resultIndex = 0): SpeechRecognitionEventLike {
  const results = entries.map((entry) => {
    const result: { isFinal: boolean; length: number; [index: number]: { transcript: string } } = {
      isFinal: entry.isFinal,
      length: 1,
    };
    result[0] = { transcript: entry.transcript };
    return result;
  });
  return { resultIndex, results };
}

describe('extractTranscripts', () => {
  it('splits final and interim results', () => {
    const extracted = extractTranscripts(resultEvent([
      { isFinal: true, transcript: '明日の天気は' },
      { isFinal: false, transcript: '晴れですか' },
    ]));
    expect(extracted.finalText).toBe('明日の天気は');
    expect(extracted.interimText).toBe('晴れですか');
  });

  it('only reads results from resultIndex onward', () => {
    const extracted = extractTranscripts(resultEvent([
      { isFinal: true, transcript: '前に届いた分' },
      { isFinal: true, transcript: '新しい分' },
    ], 1));
    expect(extracted.finalText).toBe('新しい分');
  });

  it('tolerates missing alternatives', () => {
    const event: SpeechRecognitionEventLike = {
      resultIndex: 0,
      results: [{ isFinal: true, length: 0 }],
    };
    expect(extractTranscripts(event)).toEqual({ finalText: '', interimText: '' });
  });
});

describe('normalizeHeardText', () => {
  it('folds katakana and strips separators', () => {
    expect(normalizeHeardText('ハイ、オリン')).toBe('はいおりん');
    expect(normalizeHeardText('はい オリン！')).toBe('はいおりん');
  });
});

describe('matchWakePhrase', () => {
  it('matches the plain phrase', () => {
    expect(matchWakePhrase('ハイ、オリン').matched).toBe(true);
    expect(matchWakePhrase('ハイ、ピクセル').matched).toBe(true);
    expect(matchWakePhrase('ハイ、まろすけ').matched).toBe(true);
    expect(matchWakePhrase('はいピクセル、明日の天気を教えて').remainder).toBe('明日の天気を教えて');
    expect(matchWakePhrase('はいおりん').matched).toBe(true);
  });

  it('matches when the phrase leads a request and returns the remainder', () => {
    const match = matchWakePhrase('ハイ、オリン、明日の天気を教えて');
    expect(match.matched).toBe(true);
    expect(match.remainder).toBe('明日の天気を教えて');
  });

  it('does not match unrelated speech', () => {
    expect(matchWakePhrase('今日はいい天気ですね').matched).toBe(false);
    expect(matchWakePhrase('はい、お願いします').matched).toBe(false);
  });
});

describe('matchEndPhrase', () => {
  it('primary phrase is 「バイバイ、ピクセル」 and former phrase stays accepted', () => {
    expect(END_PHRASE).toBe('バイバイ、ピクセル');
  });

  it('matches the plain phrase and its spelling variants', () => {
    expect(matchEndPhrase('バイバイ、オリン')).toBe(true);
    expect(matchEndPhrase('バイバイ、ピクセル')).toBe(true);
    expect(matchEndPhrase('バイバイ、まろすけ')).toBe(true);
    expect(matchEndPhrase('バイバイ、ピクセル、ありがとう')).toBe(true);
    expect(matchEndPhrase('バイバイ、ピクセルってどういう意味？')).toBe(false);
    expect(matchEndPhrase('バイバイ オリン')).toBe(true);
    expect(matchEndPhrase('ばいばいおりん')).toBe(true);
    expect(matchEndPhrase('バイバイ、オリン。')).toBe(true);
  });

  it('matches when one short farewell follows the phrase', () => {
    expect(matchEndPhrase('バイバイ、オリン、ありがとう')).toBe(true);
    expect(matchEndPhrase('バイバイ、オリン、またね')).toBe(true);
    expect(matchEndPhrase('バイバイ、オリン、おやすみ')).toBe(true);
  });

  it('does not match the shorter 「バイ、オリン」 on its own', () => {
    expect(matchEndPhrase('バイ、オリン')).toBe(false);
    expect(matchEndPhrase('ばいおりん')).toBe(false);
  });

  it('does not match the phrase mentioned inside a sentence', () => {
    expect(matchEndPhrase('バイバイ、オリンってどういう意味？')).toBe(false);
    expect(matchEndPhrase('バイバイ、オリン、今日の天気は？')).toBe(false);
    expect(matchEndPhrase('バイオリンの練習をした')).toBe(false);
  });

  it('does not match unrelated speech', () => {
    expect(matchEndPhrase('ありがとう')).toBe(false);
    expect(matchEndPhrase('またね')).toBe(false);
    expect(matchEndPhrase('')).toBe(false);
  });
});

describe('browser factory', () => {
  it('reports unsupported in an environment without the constructor', () => {
    expect(createBrowserSpeechRecognition()).toBeNull();
    expect(speechRecognitionSupported()).toBe(false);
  });

  it('reports supported when the factory yields an instance', () => {
    expect(speechRecognitionSupported(() => ({
      lang: '', continuous: false, interimResults: false,
      onresult: null, onend: null, onerror: null,
      start() {}, stop() {}, abort() {},
    }))).toBe(true);
  });
});

describe('local-only gate (2026-12-24)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  class LocalRecognition {
    lang = '';
    continuous = false;
    interimResults = false;
    processLocally = false;
    onresult = null;
    onend = null;
    onerror = null;
    start() {}
    stop() {}
    abort() {}
  }

  class ServerOnlyRecognition {
    lang = '';
    continuous = false;
    interimResults = false;
    onresult = null;
    onend = null;
    onerror = null;
    start() {}
    stop() {}
    abort() {}
  }

  it('forces processLocally and returns the recognizer when it reads back true', () => {
    vi.stubGlobal('window', { SpeechRecognition: LocalRecognition });
    const recognition = createBrowserSpeechRecognition();
    expect(recognition).not.toBeNull();
    expect(recognition?.processLocally).toBe(true);
    expect(browserSpeechRecognitionPresent()).toBe(true);
  });

  it('returns null when the browser has no processLocally (fail closed)', () => {
    vi.stubGlobal('window', { webkitSpeechRecognition: ServerOnlyRecognition });
    expect(createBrowserSpeechRecognition()).toBeNull();
    // The constructor exists, so the surface can explain instead of vanishing.
    expect(browserSpeechRecognitionPresent()).toBe(true);
  });

  it('returns null when processLocally does not read back true', () => {
    class IgnoringRecognition extends ServerOnlyRecognition {
      constructor() {
        super();
        Object.defineProperty(this, 'processLocally', {
          get: () => false,
          set: () => { /* ignored */ },
        });
      }
    }
    vi.stubGlobal('window', { SpeechRecognition: IgnoringRecognition });
    expect(createBrowserSpeechRecognition()).toBeNull();
  });

  it('availability is unsupported without available(), and ensure() is false', async () => {
    vi.stubGlobal('window', { SpeechRecognition: LocalRecognition });
    expect(await localJapaneseRecognitionAvailability()).toBe('unsupported');
    expect(await ensureLocalJapaneseRecognition()).toBe(false);
  });

  it('ensure() passes when the Japanese pack is available', async () => {
    class AvailableRecognition extends LocalRecognition {
      static async available(options: { langs: string[]; processLocally: boolean }) {
        expect(options).toEqual({ langs: ['ja-JP'], processLocally: true });
        return 'available';
      }
    }
    vi.stubGlobal('window', { SpeechRecognition: AvailableRecognition });
    expect(await ensureLocalJapaneseRecognition()).toBe(true);
  });

  it('ensure() installs a downloadable pack and rechecks', async () => {
    let installed = false;
    class DownloadableRecognition extends LocalRecognition {
      static async available() { return installed ? 'available' : 'downloadable'; }
      static async install() { installed = true; return true; }
    }
    vi.stubGlobal('window', { SpeechRecognition: DownloadableRecognition });
    expect(await ensureLocalJapaneseRecognition()).toBe(true);
    expect(installed).toBe(true);
  });

  it('ensure() stays false when install fails or pack is unavailable', async () => {
    class UnavailableRecognition extends LocalRecognition {
      static async available() { return 'unavailable'; }
      static async install() { return true; }
    }
    vi.stubGlobal('window', { SpeechRecognition: UnavailableRecognition });
    expect(await ensureLocalJapaneseRecognition()).toBe(false);
  });
});
