/**
 * Browser-standard speech recognition (VC-2 input route,
 * VOICE_CONVERSATION_DESIGN 2026-11-18 stage 2).
 *
 * A thin, injectable wrapper over the Web Speech API's
 * SpeechRecognition (Chrome/Edge: webkitSpeechRecognition; Safari
 * ships it behind the same webkit name). Recognition runs through
 * the browser's own machinery: ORIGIN's servers never see the audio,
 * and nothing — audio or transcript — is stored by this module. The
 * transcript is handed to the caller, which places it in the
 * composer for the owner to review and send themselves.
 *
 * Local-only rule (owner decision 2026-12-24): recognition may
 * start only when on-device processing is forced and confirmed
 * (`processLocally === true` read back, plus the Japanese language
 * pack reported available). Where that cannot be confirmed the
 * factory returns null and no session opens — fail closed, so
 * surrounding speech is never handed to a browser vendor's server
 * by the wake-phrase standby or any other route through here.
 */

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  /** On-device processing request (Chrome/Edge 139+). Absent where
   * the browser cannot force local recognition. */
  processLocally?: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type SpeechRecognitionFactory = () => SpeechRecognitionLike | null;

interface SpeechRecognitionConstructorLike {
  new (): SpeechRecognitionLike;
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>;
  install?: (options: { langs: string[]; processLocally: boolean }) => Promise<boolean>;
}

interface SpeechRecognitionWindow {
  SpeechRecognition?: unknown;
  webkitSpeechRecognition?: unknown;
}

function browserRecognitionConstructor(): SpeechRecognitionConstructorLike | null {
  if (typeof window === 'undefined') return null;
  const candidate = window as unknown as SpeechRecognitionWindow;
  const ctor = candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition;
  return typeof ctor === 'function' ? (ctor as SpeechRecognitionConstructorLike) : null;
}

/** Whether this browser has a recognition constructor at all,
 * regardless of local-only support. Lets the surface keep its entry
 * visible so pressing it can explain why recognition will not
 * start, instead of silently disappearing. */
export function browserSpeechRecognitionPresent(): boolean {
  return browserRecognitionConstructor() !== null;
}

/**
 * A recognizer with on-device processing forced, or null when the
 * browser has none OR local processing cannot be confirmed
 * (no `processLocally`, or the assignment does not read back true).
 * Fail closed: a null here must never be retried into a server-side
 * session. Never throws.
 */
export function createBrowserSpeechRecognition(): SpeechRecognitionLike | null {
  const ctor = browserRecognitionConstructor();
  if (!ctor) return null;
  try {
    const recognition = new ctor();
    if (!('processLocally' in recognition)) return null;
    recognition.processLocally = true;
    if (recognition.processLocally !== true) return null;
    return recognition;
  } catch {
    return null;
  }
}

export type LocalRecognitionAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

/**
 * Whether the Japanese on-device language pack is ready. Anything
 * other than 'available' means a session must not start yet:
 * 'downloadable'/'downloading' may become ready via install (user
 * gesture), the rest will not on this browser/device.
 */
export async function localJapaneseRecognitionAvailability(): Promise<LocalRecognitionAvailability> {
  const ctor = browserRecognitionConstructor();
  if (!ctor || typeof ctor.available !== 'function') return 'unsupported';
  try {
    const status = await ctor.available({ langs: ['ja-JP'], processLocally: true });
    return status === 'available' || status === 'downloadable' || status === 'downloading'
      ? status
      : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** Asks the browser to install the Japanese on-device pack. Needs a
 * user gesture; resolves false when it cannot. Never throws. */
export async function installLocalJapaneseRecognition(): Promise<boolean> {
  const ctor = browserRecognitionConstructor();
  if (!ctor || typeof ctor.install !== 'function') return false;
  try {
    return (await ctor.install({ langs: ['ja-JP'], processLocally: true })) === true;
  } catch {
    return false;
  }
}

/**
 * The full local-only gate used before any session opens: pack
 * available now, or downloadable and install succeeds and a recheck
 * confirms 'available'. Everything else is false (do not start).
 */
export async function ensureLocalJapaneseRecognition(): Promise<boolean> {
  const status = await localJapaneseRecognitionAvailability();
  if (status === 'available') return true;
  if (status !== 'downloadable' && status !== 'downloading') return false;
  if (!(await installLocalJapaneseRecognition())) return false;
  return (await localJapaneseRecognitionAvailability()) === 'available';
}

export function speechRecognitionSupported(factory: SpeechRecognitionFactory = createBrowserSpeechRecognition): boolean {
  try {
    return factory() !== null;
  } catch {
    return false;
  }
}

export interface ExtractedTranscripts {
  /** Finalized text from this event (may be several results). */
  finalText: string;
  /** The current interim (not yet finalized) text. */
  interimText: string;
}

/**
 * Splits one recognition event into its final and interim text.
 * Only results from `resultIndex` onward are new; earlier results in
 * the list were already delivered by previous events when continuous
 * recognition is used. Each result contributes its first (best)
 * alternative.
 */
export function extractTranscripts(event: SpeechRecognitionEventLike): ExtractedTranscripts {
  let finalText = '';
  let interimText = '';
  for (let index = event.resultIndex; index < event.results.length; index += 1) {
    const result = event.results[index];
    if (!result) continue;
    const alternative = result[0];
    const transcript = alternative?.transcript ?? '';
    if (!transcript) continue;
    if (result.isFinal) finalText += transcript;
    else interimText += transcript;
  }
  return { finalText, interimText };
}

/** Primary wake phrase after the 2026-12-28 rename: 「ハイ、ピクセル」.
 * The former 「ハイ、のりん」「ハイ、まろすけ」「ハイ、オリン」 stay accepted during the transition so
 * habit and recognition differences never lock the owner out. */
export const WAKE_PHRASE = 'ハイ、ピクセル';
export const WAKE_PHRASES = [WAKE_PHRASE, 'ハイ、のりん', 'ハイ、まろすけ', 'ハイ、オリン'] as const;

/**
 * Normalizes heard text for wake-phrase matching: full/half width
 * unified, katakana folded to hiragana, and every separator
 * (spaces, punctuation) removed, so 「はい、オリン」「ハイ オリン」
 * and 「はいおりん」 all read the same.
 */
export function normalizeHeardText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60))
    .replace(/[\s、。,．・ー!！?？]/g, '')
    .toLowerCase();
}

const NORMALIZED_WAKE_PHRASES = WAKE_PHRASES.map((phrase) => normalizeHeardText(phrase));

export interface WakePhraseMatch {
  matched: boolean;
  /** What was heard after the wake phrase (may be ''). When the
   * owner says 「ハイ、オリン、明日の天気は」 in one breath, the
   * remainder is the start of their request. */
  remainder: string;
}

/**
 * Detects the wake phrase anywhere in the heard text. Matching runs
 * on the normalized form; the remainder is recovered from the
 * original text by length so the caller can seed the listening turn
 * with it.
 */
export function matchWakePhrase(heard: string): WakePhraseMatch {
  const normalized = normalizeHeardText(heard);
  let at = -1;
  let matchedLength = 0;
  for (const phrase of NORMALIZED_WAKE_PHRASES) {
    const found = normalized.indexOf(phrase);
    if (found >= 0 && (at < 0 || found < at)) { at = found; matchedLength = phrase.length; }
  }
  if (at < 0) return { matched: false, remainder: '' };
  // Map the normalized end position back onto the original string:
  // normalization only removes or folds characters, so walking the
  // original while counting normalized characters finds the cut.
  const endNormalized = at + matchedLength;
  let counted = 0;
  let cut = heard.length;
  for (let index = 0; index < heard.length; index += 1) {
    if (counted >= endNormalized) {
      cut = index;
      break;
    }
    if (normalizeHeardText(heard[index]!).length > 0) counted += 1;
    if (index === heard.length - 1 && counted < endNormalized) cut = heard.length;
  }
  const remainder = heard.slice(cut).replace(/^[\s、。,．・]+/, '').trim();
  return { matched: true, remainder };
}

/** Primary end phrase after the rename; former phrase stays accepted. */
export const END_PHRASE = 'バイバイ、ピクセル';
export const END_PHRASES = [END_PHRASE, 'バイバイ、のりん', 'バイバイ、まろすけ', 'バイバイ、オリン'] as const;

const NORMALIZED_END_PHRASES = END_PHRASES.map((phrase) => normalizeHeardText(phrase));

/**
 * Short farewells that may follow the end phrase without turning
 * the utterance into an ordinary one. Kept deliberately small:
 * anything else after the phrase is real speech, not a farewell.
 */
const END_PHRASE_TRAILING_GREETINGS = ['ありがとう', 'またね', 'おやすみ', 'さようなら']
  .map((greeting) => normalizeHeardText(greeting));

/**
 * Strict end-phrase matching (a false end is worse than a missed
 * one): the whole normalized utterance must be the end phrase,
 * optionally followed by exactly one of the short farewells above.
 * Merely mentioning the phrase inside a sentence — 「バイバイ、
 * オリンってどういう意味？」 — does not match and stays an
 * ordinary utterance, and neither does the shorter 「バイ、オリン」
 * on its own.
 */
export function matchEndPhrase(heard: string): boolean {
  const normalized = normalizeHeardText(heard);
  if (!normalized) return false;
  for (const phrase of NORMALIZED_END_PHRASES) {
    if (normalized === phrase) return true;
    if (normalized.startsWith(phrase)) {
      const remainder = normalized.slice(phrase.length);
      if (END_PHRASE_TRAILING_GREETINGS.includes(remainder)) return true;
    }
  }
  return false;
}
