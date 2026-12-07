/**
 * Tiered company-name discovery for unnamed-enumeration comparison
 * questions (register §100, external design adopted 2026-12-07).
 *
 * The first §100 discovery harvested every 、-joined run in the
 * adopted pool and kept the longest six: on real comparison
 * roundups that returned prose fragments of the articles themselves
 * (「ス提供に注力しており」「健康診断データ管理な」…) and no
 * company names at all (production Stage B, 2026-12-07). This
 * module replaces that harvest with document-structure extraction:
 *
 * T1 bracket enumerations ( 〔〕 ()), ≥3 items
 * T2 ranking headings (第1位 X / No.1 X / 1. X / ①X / ## X)
 * T3 table first columns under a fee-bearing header
 * T4 、-enumerations immediately followed by a comparison
 * trigger (など／といった／の比較／の違い／の料金／のN社）
 * T5 corporate-suffix names (株式会社X / X株式会社 / X(株）),
 * admitted only with corpus agreement
 *
 * Every candidate then passes a name-likeness screen (the measured
 * fragments all fail it), a corpus-agreement count (df: in how many
 * distinct domains' texts the name appears — real providers recur
 * across roundups, a prose fragment occurs once), and a fee-term
 * co-occurrence check. Admission and ordering are by score, never
 * by raw length. At most K=5 are admitted (the requested count plus
 * reserves the per-company route can backfill from).
 */

export interface DiscoveredComparisonEntity {
/** Display name, as found in the sources. */
  name: string;
/** Identity key: NFKC, ・・whitespace and legal forms removed. */
  key: string;
  tier: 1 | 2 | 3 | 4 | 5;
/** Distinct domains whose title/excerpt contains the key. */
  df: number;
/** A fee term appears within 80 chars of the key somewhere. */
  priceNear: boolean;
  score: number;
/**
 * Service / brand name aliases of the same company, when a
 * company registry entry fixed this entity (register §100,
 * second design 2026-12-07). The corpus speaks in these names;
 * classification, coverage and binding resolve through them.
 */
  aliases?: readonly string[];
/** Aliases another real company also uses (registry-fixed). */
  contestedAliases?: readonly string[];
/** Official domains of the company, when registry-fixed. */
  officialDomains?: readonly string[];
}

export const COMPARISON_DISCOVERY_LIMIT = 5;

const NAME_STOPWORDS: ReadonlySet<string> = new Set([
    "福利厚生", "サービス", "料金", "特徴", "比較", "費用", "おすすめ", "大手", "中小企業",
    "企業", "導入", "会社", "最新", "徹底比較", "メリット", "デメリット", "一覧", "まとめ",
  ]);

/**
 * Name-likeness screen (adopted design R2). `strong` relaxes only
 * the leading-hiragana rule (names like えらべる倶楽部 exist) when
 * the candidate already has structural or corpus support.
 */
export function isComparisonNameLike(value: string, strong: boolean): boolean {
  const s = value.trim();
  if (s.length < 2 || s.length > 20 || NAME_STOPWORDS.has(s)) return false;
  if (/(選|社|位|年|円|％|%|倍|件)$/.test(s) || /^\d/.test(s)) return false;
  // Ends in hiragana: an inflected verb/adjective tail or a
  // particle — prose, not a name （注力しており／仕組みで／管理な).
  if (/[ぁ-ん]$/.test(s)) return false;
  // A particle wedged between non-hiragana characters is a clause
  // seam （他社の約…, 中小企業でも… is caught by the verb-tail rule).
  if (/[^ぁ-ん][がをにはでとへもやの][^ぁ-ん]/.test(s)) return false;
  if (/(して|ます|です|ない|など|こと|もの|ため|から|まで|ので|でも|ており|できる|する)/.test(s)) return false;
  const hiragana = (s.match(/[ぁ-ん]/g)?? []).length / s.length;
  // The hiragana share cap is what prose fails; with strong
  // structural evidence it relaxes so a genuine hiragana-led
  // brand （えらべる倶楽部, share 0.57) can pass — the ending,
  // particle and verb-tail rules above are NOT relaxed, and they
  // are what kill the measured fragments.
  if (hiragana > (strong ? 0.6 : 0.35)) return false;
  if (/^[ぁ-ん]/.test(s) &&!strong) return false;
  return true;
}

/** Identity key for a candidate name (design R3/R5 alias merging). */
export function comparisonEntityKey(name: string): string {
  return (name?? "")
  .normalize("NFKC")
  .replace(/株式会社|有限会社|（株）|\(株\)/g, "")
  .replace(/[・\s　]/g, "")
  .trim();
}

interface Candidate {
  name: string;
  tier: 1 | 2 | 3 | 4 | 5;
/** Best (lowest) position inside its enumeration, 0-based. */
  rank: number;
  /** Strong structural evidence from the extraction context. */
  strong?: boolean;
}

function splitEnumeration(inner: string): string[] {
  const byComma = inner.split(/[、／/]/).map((part) => part.trim()).filter((part) => part.length > 0);
  if (byComma.length >= 3) return byComma;
  // ・ is also the separator INSIDE names like ベネフィット・ワン,
  // so it is used as a list separator only when the comma split
  // did not already yield an enumeration.
  const byDot = inner.split("・").map((part) => part.trim()).filter((part) => part.length > 0);
  return byDot.length > byComma.length? byDot: byComma;
}

function extractBracketEnumerations(text: string, out: Candidate[]): void {
  for (const match of text.matchAll(/【([^\u3010\u3011]{4,200})】|〔([^〔〕]{4,200})〕|\(([^()]{4,200})\)/g)) {
    const inner = match[1]?? match[2]?? match[3]?? "";
    const items = splitEnumeration(inner);
    if (items.length < 3) continue;
    items.forEach((name, rank) => out.push({ name, tier: 1, rank}));
  }
}

function extractRankingHeadings(text: string, out: Candidate[]): void {
  for (const line of text.split(/\n/)) {
    const trimmed = line.trim();
    const patterns: RegExp[] = [
      /^#{1,4}\s*(?:第\s*\d+\s*位|No\.?\s*\d+|\d+\s*[.．、]|[①-⑩])\s*[:：]?\s*([^\s、。（(【]{2,20})/,
      /第\s*\d+\s*位\s*[:：]?\s*([^\s、。（(【]{2,20})/,
      /[①-⑩]\s*([^\s、。（(【]{2,20})/,
    ];
    for (const pattern of patterns) {
      const match = pattern.exec(trimmed);
      if (match?.[1]) {
        out.push({ name: match[1], tier: 2, rank: 0});
        break;
      }
    }
  }
}

function extractTableHeads(text: string, out: Candidate[]): void {
  const lines = text.split(/\n/).map((line) => line.trim()).filter((line) => line.includes("|"));
  if (lines.length < 2) return;
  const hasFeeHeader = lines.some((line) => /(料金|費用|月額)/.test(line) && line.split("|").length >= 3);
  if (!hasFeeHeader) return;
  let row = 0;
  for (const line of lines) {
    const cells = line.split("|").map((cell) => cell.trim()).filter((cell) => cell.length > 0);
    const first = cells[0];
    if (first &&!/^(-+|料金|費用|月額|特徴|サービス名|会社名|事業者)$/.test(first)) {
      out.push({ name: first, tier: 3, rank: row});
      row += 1;
    }
  }
}

const ENUMERATION_TRIGGERS =
  /(など|といった|の比較|の違い|の料金|の\d+社|の[一二三四五六七八九十]+社|を取り上げ|を紹介)/g;

function extractTriggeredEnumerations(text: string, out: Candidate[]): void {
  // Scan BACKWARD from each trigger phrase: the enumeration is the
  // trailing 、-run of the sentence fragment that precedes it.
  // Scanning forward instead would let the last segment swallow
  // the trigger itself （弥生会計などの料金を… as one "segment"),
  // and a forward segment charset narrow enough to prevent that
  // would also cut genuine names containing hiragana
  // （えらべる倶楽部）. Cutting AT the trigger avoids both.
  for (const match of text.matchAll(ENUMERATION_TRIGGERS)) {
    const start = match.index ?? 0;
    const before = text.slice(Math.max(0, start - 120), start);
    const boundary = Math.max(
      before.lastIndexOf("。"),
      before.lastIndexOf("！"),
      before.lastIndexOf("？"),
      before.lastIndexOf("\n"),
      before.lastIndexOf("【"),
      before.lastIndexOf("（"),
      before.lastIndexOf("("),
    );
    const fragment = before.slice(boundary + 1);
    const segments = fragment.split("、").map((segment) => segment.trim()).filter((segment) => segment.length > 0);
    // The enumeration is the trailing run of short segments; a
    // long or spaced segment is prose lead-in and ends the run.
    const run: string[] = [];
    for (let i = segments.length - 1; i >= 0 && run.length < 6; i -= 1) {
      const segment = segments[i];
      if (segment.length > 20 || /\s/.test(segment)) break;
      run.unshift(segment);
    }
    if (run.length < 2) continue;
    // A run of ≥3 whose siblings mostly pass the strict screen is
    // strong structural evidence: it relaxes the screen for the
    // remaining members （えらべる倶楽部 among katakana brands).
    const strictPasses = run.filter((segment) => isComparisonNameLike(segment, false)).length;
    const strong = run.length >= 3 && strictPasses >= 2;
    run.forEach((name, rank) => out.push({ name, tier: 4, rank, strong }));
  }
}

function extractCorporateNames(text: string, out: Candidate[]): void {
  for (const match of text.matchAll(/株式会社\s*([^\s、。・]{2,20})|([^\s、。・]{2,20})\s*株式会社|([^\s、。・]{2,20})\(株\)/g)) {
    const name = match[1]?? match[2]?? match[3];
    if (name) out.push({ name, tier: 5, rank: 0});
  }
}

const FEE_TERM_PATTERN = /(円|無料|月額|年額|初期費用|見積|問い合わせ|プラン)/;

function feeTermNear(text: string, key: string): boolean {
  let from = 0;
  for (;;) {
    const index = text.indexOf(key, from);
    if (index < 0) return false;
    const window = text.slice(Math.max(0, index - 80), index + key.length + 80);
    if (FEE_TERM_PATTERN.test(window)) return true;
    from = index + key.length;
  }
}

function brandShape(name: string): boolean {
  if (/(倶楽部|クラブ|ウェル|ライフ)$/.test(name)) return true;
  // Mostly katakana or Latin letters: a brand shape, not a clause.
  const brandChars = (name.match(/[ァ-ヶA-Za-z0-9ー・\-]/g)?? []).length;
  return name.length > 0 && brandChars / name.length >= 0.8;
}

const TIER_WEIGHT: Readonly<Record<number, number>> = { 1: 5, 2: 4, 3: 4, 4: 3, 5: 2};

/**
 * Discover the member companies of an unnamed-enumeration
 * comparison from the adopted pool. Returns at most
 * COMPARISON_DISCOVERY_LIMIT admitted entities, best first.
 */
export function discoverComparisonEntities(
  sources: readonly { title?: string; excerpt?: string; domain?: string}[],
  questionText: string,
): DiscoveredComparisonEntity[] {
  const question = (questionText?? "").normalize("NFKC");
  const candidates: Candidate[] = [];
  const corpus: { domain: string; text: string; keyText: string}[] = [];
  for (const source of sources) {
    const title = (source.title?? "").normalize("NFKC");
    const excerpt = (source.excerpt?? "").normalize("NFKC");
    const joined = `${title}\n${excerpt}`;
    corpus.push({ domain: source.domain?? "", text: joined, keyText: comparisonEntityKey(joined)});
    for (const text of [title, excerpt]) {
      extractBracketEnumerations(text, candidates);
      extractRankingHeadings(text, candidates);
      extractTableHeads(text, candidates);
      extractTriggeredEnumerations(text, candidates);
      extractCorporateNames(text, candidates);
    }
  }
  // Merge aliases by key, keeping the best tier and rank and the
  // display form from the strongest occurrence.
  const byKey = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const key = comparisonEntityKey(candidate.name);
    if (!key) continue;
    const existing = byKey.get(key);
    if (!existing || candidate.tier < existing.tier || (candidate.tier === existing.tier && candidate.rank < existing.rank)) {
      byKey.set(key, { ...candidate, strong: candidate.strong === true || existing?.strong === true });
    } else if (candidate.strong === true && existing.strong !== true) {
      byKey.set(key, { ...existing, strong: true });
    }
  }
  const admitted: DiscoveredComparisonEntity[] = [];
  for (const candidate of byKey.values()) {
    const key = comparisonEntityKey(candidate.name);
    const domains = new Set<string>();
    let priceNear = false;
    for (const entry of corpus) {
      // df counts the name in either its display form or its
      // key form (aliases with and without ・ must agree).
      if (entry.text.includes(candidate.name) || entry.keyText.includes(key)) {
        domains.add(entry.domain || entry.text.slice(0, 24));
        if (!priceNear && (feeTermNear(entry.text, candidate.name) || feeTermNear(entry.keyText, key))) priceNear = true;
      }
    }
    const df = domains.size;
    const strong = candidate.tier <= 3 || df >= 2 || candidate.strong === true;
    if (!isComparisonNameLike(candidate.name, strong)) continue;
    if (!(candidate.tier <= 4 || (df >= 2 && priceNear))) continue;
    // A name the question itself states is not a discovery.
    if (question.includes(candidate.name) || (key && question.includes(key))) continue;
    const score =
    4 * (TIER_WEIGHT[candidate.tier]?? 1) +
    2 * Math.min(df, 4) +
    3 * (priceNear? 1: 0) +
    1.5 * (1 / (candidate.rank + 1)) +
    (brandShape(candidate.name)? 1: 0);
    admitted.push({ name: candidate.name, key, tier: candidate.tier, df, priceNear, score});
  }
  admitted.sort((a, b) => b.score - a.score || a.tier - b.tier || b.df - a.df);
  return admitted.slice(0, COMPARISON_DISCOVERY_LIMIT);
}

/**
 * The members a comparison question names itself
 * （「ベネフィット・ワンとリロクラブとイーウェルの違いを教えて」).
 * Split on と／や／、 and keep ・ inside names: the old
 * extractEnumeratedEntities splits ・-runs on ・, which mangles
 * ・-names （ベネフィット・ワン → ベネフィット／ワンとリロクラブとイ,
 * production re-measurement 2026-12-07). That extractor is shared
 * with other question types, so this dedicated one serves the
 * comparison route only. A leading genre phrase attached to the
 * first member （「福利厚生サービスのAとB」) is stripped when it
 * carries a genre word （サービス／業界／分野／市場／会社／企業／製品);
 * the genre itself is recovered separately by
 * extractComparisonGenre over the message with the names removed.
 * Returns [] when the question names fewer than two members.
 */
/**
 * Cut a question at the first keyword of `pattern`, dropping the
 * keyword and everything after it — the same cut the old
 * `.replace(/KEYWORD.*$/, "")` form made, without its shape.
 *
 * The old form was flagged by CodeQL (js/polynomial-redos, PR #1711
 * alerts #994/#995): an optional prefix plus an alternation followed
 * by `.*` makes the engine backtrack through the whole tail at every
 * start position on a non-matching input. The keyword pattern alone
 * is linear (an optional single character plus one alternation, no
 * following quantifier), so the search below is linear too.
 *
 * Equivalence with the old form: `KEYWORD.*$` matches at the
 * leftmost position where the keyword matches AND the rest of the
 * string holds no newline (`.` excludes newlines, `$` needs the end
 * of the string). The loop reproduces exactly that — it walks the
 * keyword matches left to right and cuts at the first one whose tail
 * to the end of the string holds no newline; when no candidate
 * qualifies, the string is returned unchanged, exactly as the old
 * form returned it.
 */
function cutTailAtKeyword(value: string, pattern: RegExp): string {
  const global = new RegExp(pattern.source, "g");
  let match: RegExpExecArray | null;
  while ((match = global.exec(value)) !== null) {
    const tail = value.slice(match.index + match[0].length);
    if (!tail.includes("\n")) return value.slice(0, match.index);
  }
  return value;
}

export function extractNamedComparisonEntities(message: string): string[] {
  const text = (message ?? "").normalize("NFKC").trim();
  const cleanMember = (raw: string): string => {
    let part = raw.trim();
    // A genre prefix on the first member only: 「福利厚生サービスのA」.
    const noIndex = part.lastIndexOf("の");
    if (noIndex > 0) {
      const head = part.slice(0, noIndex);
      if (head.length >= 4 && /(サービス|業界|分野|市場|会社|企業|製品)/.test(head)) {
        part = part.slice(noIndex + 1);
      }
    }
    // A trailing particle left by the tail cut （「AとBを比較して」→「Bを」).
    for (let i = 0; i < 3; i += 1) {
      const next = part.replace(/(?:を|は|が|の|に|へ|と|や|から|まで)$/, "");
      if (next === part) break;
      part = next;
    }
    return part.trim();
  };
  const usable = (parts: string[]): string[] | null => {
    const cleaned = parts.map(cleanMember).filter((part) => part.length >= 2 && isComparisonNameLike(part, false));
    return cleaned.length >= 2 ? cleaned : null;
  };
  // Parenthesised list: （A、B、C） — split on 、，, only; ・ inside
  // a name is preserved.
  for (const match of text.matchAll(/[（(]([^（）()]{2,120})[）)]/g)) {
    const found = usable((match[1] ?? "").split(/[、，,]/));
    if (found) return found;
  }
  // Bare run: cut the comparison / attribute tail as one unit
  // （「の違いを教えて」「の料金を比較して」「を比較して」),
  // then split the head.
  const head = cutTailAtKeyword(
    cutTailAtKeyword(text, /(?:の)?(?:違い|差|比較|対比|料金|価格|費用|特徴|特長|プラン|機能)/),
    /(?:を)?(?:教えて|ください|下さい|作って|作成して|まとめて)/,
  ).trim();
  if (/[とや、]/.test(head)) {
    const found = usable(head.split(/[とや、]/));
    if (found) return found;
  }
  return [];
}

/**
 * The genre term of a comparison question ("福利厚生サービス" for
 * 「福利厚生サービスの主要3社の料金と特徴を比較してください」):
 * the question minus its enumeration, attribute, comparison and
 * politeness words. Used to build per-company queries that carry
 * the field, so short brand names (HQ, miive) stay unambiguous.
 */
export function extractComparisonGenre(questionText: string): string {
  let text = (questionText?? "").normalize("NFKC").trim();
  text = text
  .replace(/(?:の)?比較表(?:を)?(?:作って|作成して|まとめて)?(?:ください|下さい)?$/, "")
  .replace(/(?:について)?(?:比較|比べ|対比)(?:して)?(?:ください|下さい)?$/, "")
  .replace(/(?:を|について)?(?:教えて|おしえて)(?:ください|下さい)?$/, "")
  .replace(/(?:を)?(?:作って|作成して|まとめて)(?:ください|下さい)?$/, "")
  .replace(/(?:ください|下さい)$/, "")
  .replace(/(?:主要|大手|上位|代表的)な?\s*(?:\d+|[一二三四五六七八九十]+)\s*(?:社|つ|件|サービス|製品)/g, "")
  .replace(/(?:\d+|[一二三四五六七八九十]+)\s*大/g, "")
  .replace(/(?:主要|大手|上位|代表的)な?/g, "")
  .replace(/(?:の)?(?:料金|価格|費用)(?:と|や|・|、)?(?:特徴|特長|プラン|機能|内容)?/g, "")
  .replace(/(?:の)?(?:特徴|特長)(?:と|や|・|、)?(?:料金|価格|費用)?/g, "")
  .replace(/(?:の)?(?:違い|差)(?:は|が|を)?/g, "")
  .replace(/^[のとはがをにへもや\s]+/, "")
  .replace(/[のとはがをにへもや\s]+$/, "")
  .replace(/\s+/g, " ")
  .trim();
  return text;
}
