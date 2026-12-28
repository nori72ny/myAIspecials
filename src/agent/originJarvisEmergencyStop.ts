// Emergency-stop natural-language classifier (2026-12-22).
// Shared by originJarvisUnifiedVoice (classifyPhrase) and
// originJarvisVoice (classifyJarvisVoice). Stopping is the fail-safe
// direction, so stop intent wins over every other intent, for any
// voice, even inside a polite / prefixed / suffixed sentence. Only
// explicit negation, "how to stop" questions and meta-quotes are
// excluded. No external calls, no retention, cost $0.

export function normalizeStopText(text: unknown): string {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\s、。,.!！?？・~〜「」『』]/g, '')
    .replace(/^(はいぴくせる|はいピクセル|ハイピクセル|ぴくせる|ピクセル|はいのりん|ハイノリン|のりん|ノリン|はいまろすけ|ハイマロスケ|まろすけ|マロスケ|はいおりん|ハイオリン|おりん|オリン|じゃーびす|ジャービス|jarvis)/u, '');
}

const NOT_STOP_RE = new RegExp([
  '(止め|とめ|やめ|停止|ていし|中止|ちゅうし|ストップ|すとっぷ)(ないで|ない|ずに|ず|なくて|なくていい|るな)',
  '(止めて|とめて|やめて)(ない|いない|なかった)',
  '(止め方|とめ方|やめ方|停止方法|中止方法|止める方法|やめる方法)',
  '(止めて|やめて|ストップ)(という|と言って|と言った|って言って|って言葉|という言葉)',
  // Other verbs ending in とめて/やめて are not stop intent.
  '(まとめて|つとめて|もとめて|とどめて|おさめて|しずめて|あつめて)',
].join('|'), 'u');

const STOP_STEM = [
  '緊急停止', 'きんきゅうていし',
  '止めて', 'とめて', '止めなさい', 'とめなさい',
  '止まれ', 'とまれ', '止まって', 'とまって', '止まらない', 'とまらない',
  '止めたい', 'とめたい',
  '停止して', 'ていしして', '停止しなさい',
  '中止して', 'ちゅうしして', '中止しなさい',
  'やめて', 'やめなさい',
  'キャンセルして', 'きゃんせるして',
  'ストップして', 'すとっぷして', 'ストップ', 'すとっぷ', 'stop',
].join('|');

const STOP_RE = new RegExp(
  `(?:${STOP_STEM})(?:ください|下さい|くれ|ほしい|欲しい|ちょうだい|頂戴|お願いします|お願い|ね|よ|な|もいい|おいて|いて)?$`
  + `|(?:緊急停止|きんきゅうていし)`,
  'u',
);

const STOP_MID_RE = new RegExp(
  `(?:止めて|とめて|やめて|停止して|中止して|ストップして)(?:ください|下さい)?(?:それ以上|もう|今すぐ|すぐに|直ちに)`,
  'u',
);

export function isEmergencyStopUtterance(text: unknown): boolean {
  const n = normalizeStopText(text);
  if (!n) return false;
  if (NOT_STOP_RE.test(n)) return false;
  return STOP_RE.test(n) || STOP_MID_RE.test(n);
}
