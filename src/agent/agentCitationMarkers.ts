/**
 * 出典マーカー（[1] 形と全角括弧形）の孤児掃除（本番欠陥 2026-12-17）。
 *
 * 合成指示は出典番号を [1] 形で付けるよう求めるが、モデルは
 * 全角括弧形で出すことがある。数値ゲートが裏付けの無い文を落とすと、
 * その文に付いていたマーカーだけが単独行として本文末尾に残り、
 * 保存済み結果にもそのまま表示されていた（[n] 形だけを孤児判定
 * していたため）。ここでは両形（全角数字含む）を同じ出典
 * マーカーとして扱い、「マーカーだけの行」を取り除く。
 * 文に付いたマーカーは正当な出典表示なので残す。
 */

const CITATION_MARKER_RE = /(?:\[[0-9０-９]+\]|【[0-9０-９]+】)/g;
const CITATION_MARKER_TEST_RE = /(?:\[[0-9０-９]+\]|【[0-9０-９]+】)/;

/** マーカーと句読点・空白だけからなる断片か（主張を持たない残り）。 */
export function isCitationMarkerOnly(text: string): boolean {
  if (!CITATION_MARKER_TEST_RE.test(text)) return false;
  return text.replace(CITATION_MARKER_RE, '').replace(/[。、，,\s・:：-]/g, '') === '';
}

/**
 * マーカーだけの行（箇条書き・番号の接頭辞付き含む）を取り除く。
 * 保存済みの旧結果の表示時掃除にも使うため、本文の他の行は
 * 一切書き換えない。
 */
export function stripOrphanCitationMarkerLines(text: string): string {
  const kept = text.split('\n').filter((line) => {
    const trimmed = line.trim();
    if (!trimmed) return true;
    const withoutPrefix = trimmed.replace(/^(?:[-・*]|\d+[.)])\s+/, '');
    return !isCitationMarkerOnly(withoutPrefix);
  });
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
}
