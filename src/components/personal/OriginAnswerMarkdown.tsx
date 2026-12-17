import { Children, cloneElement, Fragment, isValidElement, useMemo, useState, type ReactNode } from 'react';
import { Check, Copy, WrapText } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { OriginLanguage } from '../../i18n';
import { safeExternalUrl } from '../../research/researchReport';
import MarkdownTableV12 from '../MarkdownTableV12';
import { splitPartialAnswerSources, type PartialAnswerSourceCard, type PartialAnswerSourcesSection } from './partialAnswerSourceCards';
import { normalizeAnswerMath } from './answerMathNormalization';
import { normalizeAnswerEmphasis } from './answerEmphasisNormalization';
import { isSourcesOnlyPartialLead, reshapeReconstructionLanding, SOURCES_ONLY_FOUND_HEADING, SOURCES_ONLY_STATUS_LINE } from './sourcesOnlyLanding';
import SpeakAnswerButton from '../SpeakAnswerButton';

export type AnswerRefinementKind = 'depth' | 'example' | 'plan' | 'summary';

// 結果の種別。種別ごとに付ける操作の規律はこの部品側で固定する
// （2026-11-28 品質検査の提案7：Q7-06／Q6-04 の共通対策）。
// - 'answer'（通常のテキスト回答）：コピー＋読み上げのアイコン行
//   ＋条件付き調整チップ（回答下の操作項目 監査 2026-12-05 の調整案）
// - 'image'（画像の結果）：文章用の操作は付けない（画像の操作は
//   画像側の表示が担う）。読み上げだけは種別にかかわらず付く。
// - 'failure'（失敗・「確認できませんでした」等のカード）：文章用の
//   操作は付けない（再試行は呼び出し側の専用ボタンが担う）。
//   読み上げだけは種別にかかわらず付く。
// 呼び出し側は種別を渡すだけで、出し分けの判断はここに置く。
export type OriginAnswerResultKind = 'answer' | 'image' | 'failure';

type OriginAnswerMarkdownProps = {
  content: string;
  language: OriginLanguage;
  resultKind?: OriginAnswerResultKind;
  // 生成中（ストリーミング中）・再生中は、種別にかかわらず操作を
  // 出さない（2026-11-20 外部デザイン評価の指摘：まだ回答が無いのに
  // 「回答をコピー」が出ている）。タイミングの軸は種別とは別に持つ。
  actionsSuspended?: boolean;
  // 第1引数はモデルへ送る完全な内部指示文、第2引数は利用者の吹き出しに
  // 表示する短いラベル（ピルの表示文そのもの）。内部指示文をそのまま
  // 吹き出しに出さないため、表示文は必ず分けて渡す。
  onRefine?: (prompt: string, displayLabel: string) => void;
  // 直前の利用者の質問文（P6、週次品質検査 第2回 欠陥#7、2026-11-30）。
  // 調整チップの出し分けにだけ使う：企画・計画系の質問では
  // 「実務向けに詳しく」が文脈に合わないため出さない。
  questionText?: string;
  // 会話メッセージの ID。読み上げボタン（SpeakAnswerButton）の
  // 再生 ID として使う。渡さない場合は読み上げボタンを出さない
  // （成果物プレビュー等の単独表示）。
  messageId?: string;
};

// 企画・計画系の質問の目印。決め打ちの語で判定する（推測で
// 広げない）：イベント・旅行・献立など「計画を立てる」依頼。
const PLANNING_QUESTION_CUES = [
  '企画', 'イベント', 'プラン', '旅行', '観光', 'お出かけ', '日帰り', '遠足', '運動会',
  'パーティー', 'プレゼント', '献立', 'メニュー', '遊び', 'レジャー', '行程', '旅程',
  'ツアー', 'ピクニック', 'キャンプ', '誕生日', '発表会', '文化祭', 'バザー',
] as const;

export function isPlanningLikeQuestion(text: string): boolean {
  if (PLANNING_QUESTION_CUES.some((cue) => text.includes(cue))) return true;
  return /\b(plan|trip|itinerary|event|party|menu|picnic|tour|birthday|camping|outing)\b/i.test(text);
}

// 助言系の質問の目印。P6 の企画・計画系と同じく決め打ちの語で
// 判定する（推測で広げない）：「どうすれば」「方法」「対策」など
// 助言を求める依頼。「実行プランにする」チップの表示条件に使う。
const ADVICE_QUESTION_CUES = [
  'どうすれば', 'どうしたら', 'どうやって', 'どうする', '方法', '対策',
  'おすすめ', 'オススメ', '教えて', 'アドバイス', 'コツ', '手順', 'やり方',
] as const;

export function isAdviceLikeQuestion(text: string): boolean {
  if (ADVICE_QUESTION_CUES.some((cue) => text.includes(cue))) return true;
  return /\b(how (do|can|should) i|how to|advice|recommend|suggest|best way|steps? to|what should i do)\b/i.test(text);
}

// 回答の「節」の数。ATX 見出し（#〜######）の行を数える。
// フェンスコード内の # は見出しではないため先に除く。
export function countAnswerSections(content: string): number {
  const lines = content.split('\n');
  let inFence = false;
  let count = 0;
  for (const line of lines) {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (/^#{1,6}\s/.test(line)) count += 1;
  }
  return count;
}

export function answerHasCodeBlock(content: string): boolean {
  return /^\s{0,3}(```|~~~)/m.test(content);
}

/**
 * 調整チップの表示条件（回答下の操作項目 監査 2026-12-05 の調整案）。
 * 決定的に判定できるものだけを使う。文字数は trim 後の文字数。
 * - 要点だけ：800字以上、または節（ATX 見出し）が3つ以上
 * - 実務向けに詳しく：800字未満。企画・計画系では出さない（P6 維持）
 * - 具体例を足す：300字以上で、コードブロックを含まない
 * - 実行プランにする：企画・計画系、または助言系の質問
 * 優先順は 要点だけ＞実務向けに詳しく＞具体例を足す＞実行プランに
 * する。同時に該当しても最大3件まで。
 */
export function selectAnswerRefinementOptions(content: string, questionText?: string): AnswerRefinementKind[] {
  const length = content.trim().length;
  const planning = !!questionText && isPlanningLikeQuestion(questionText);
  const advice = !!questionText && isAdviceLikeQuestion(questionText);
  const picked: AnswerRefinementKind[] = [];
  if (length >= 800 || countAnswerSections(content) >= 3) picked.push('summary');
  if (length < 800 && !planning) picked.push('depth');
  if (length >= 300 && !answerHasCodeBlock(content)) picked.push('example');
  if (planning || advice) picked.push('plan');
  return picked.slice(0, 3);
}

function CopyButton({ text, language, label, variant = 'text' }: { text: string; language: OriginLanguage; label: string; variant?: 'text' | 'icon' }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  // 'icon'（回答下の操作項目 監査 2026-12-05 の調整案）：枠なし・
  // 背景なしのゴーストアイコン（17px）。当たり判定 44px は CSS 側
  // で維持し、コピー後のチェックアイコン切替も維持する。状態文は
  // 画面には出さず読み上げにだけ残す。'text' はコードブロックの
  // ツールバー用で従来どおり文字付きボタンのまま。
  return <span className="origin-copy-control">
    <button type="button" data-gesture-allow="copy" aria-label={variant === 'icon' ? label : undefined} className={variant === 'icon' ? 'origin-answer-action-icon' : undefined} onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('copied');
      } catch { setStatus('failed'); }
    }}>{variant === 'icon'
      ? (status === 'copied' ? <Check aria-hidden="true" size={17} strokeWidth={2.1} /> : <Copy aria-hidden="true" size={17} strokeWidth={2.1} />)
      : <><Copy aria-hidden="true" size={14} strokeWidth={2.1} />{label}</>}</button>
    <span role="status" aria-live="polite" className={variant === 'icon' ? 'sr-only' : undefined}>{status === 'copied'
      ? (language === 'en' ? 'Copied' : 'コピーしました')
      : status === 'failed' ? (language === 'en' ? 'Select and copy the text manually.' : '本文を選択してコピーしてください。') : ''}</span>
  </span>;
}

function AnswerCodeBlock({ children, language }: { children: ReactNode; language: OriginLanguage }) {
  const [wrap, setWrap] = useState(false);
  const child = Children.toArray(children)[0];
  const props = isValidElement<{ children?: ReactNode; className?: string }>(child) ? child.props : undefined;
  const code = typeof props?.children === 'string' ? props.children : '';
  const codeLanguage = props?.className?.match(/language-([\w+-]+)/)?.[1] ?? (language === 'en' ? 'Code' : 'コード');
  return <section className="origin-answer-code" aria-label={language === 'en' ? 'Code block' : 'コードブロック'}>
    <div className="origin-answer-code-toolbar">
      <span>{codeLanguage}</span>
      <div>
        <button type="button" data-gesture-allow="code-wrap-toggle" aria-pressed={wrap} onClick={() => setWrap(!wrap)}><WrapText aria-hidden="true" size={14} strokeWidth={2.1} />{language === 'en' ? 'Wrap lines' : '折り返し'}</button>
        <CopyButton text={code} language={language} label={language === 'en' ? 'Copy code' : 'コードをコピー'} />
      </div>
    </div>
    <pre tabIndex={0} className={wrap ? 'origin-code-wrap' : undefined}>{children}</pre>
  </section>;
}

const refinementPrompt = (language: OriginLanguage, kind: AnswerRefinementKind) => {
  if (language === 'en') {
    if (kind === 'depth') return 'Upgrade your previous answer to professional working depth. Keep the direct conclusion, then fill the material gaps with decision criteria, evidence or reasoning, relevant conditions, trade-offs, risks, concrete steps, verification, and explicit unknowns. Adapt the structure to the task: research needs sources/conditions/comparison logic; coding needs usable changes, integration, tests, and limitations; planning needs deliverables, dependencies, ownership, and completion criteria. Do not add filler or invent facts.';
    if (kind === 'example') return 'Add a concrete, directly usable example that fits my request and show how it connects to the recommendation. Label illustrative assumptions, preserve important constraints, and never present an invented example as an observed result.';
    if (kind === 'plan') return 'Turn the previous answer into an executable plan. Preserve the conclusion and constraints, then give the ordered actions, dependencies, decision points, verification for each material step, and a clear definition of done. For coding work, name the files or components to change and the tests/checks that prove completion. Do not invent completed work.';
    return 'Compress the previous answer to the decision-critical conclusion and next action. Preserve material conditions, risks, and uncertainty; remove repetition rather than removing necessary caveats.';
  }
  if (kind === 'depth') return '直前の回答を、実務でそのまま判断・実行に使える深さまで引き上げてください。結論は明確に保ちつつ、不足している判断基準、根拠、適用条件、比較、トレードオフ、リスク、具体手順、検証方法、未確認点を補ってください。依頼の種類に合わせ、調査なら出典・条件・比較理由、開発なら使える変更内容・組込み方・テスト・制約、計画なら成果物・依存関係・担当・完了条件を含めてください。文字数を増やすための一般論や、未確認の事実の創作はしないでください。';
  if (kind === 'example') return '直前の回答に、私の依頼に直接使える具体例を追加し、その例が結論や提案にどうつながるかまで示してください。仮定や例示は明示し、重要な条件を落とさず、架空の事例を実績として扱わないでください。';
  if (kind === 'plan') return '直前の回答を、実際に進められる実行プランに変換してください。結論と制約を維持し、実施順、依存関係、判断ポイント、各重要工程の検証方法、明確な完了条件まで示してください。開発作業なら変更対象のファイルやコンポーネント、完了を証明するテストやチェックも具体化してください。未実施の作業を完了済みとは書かないでください。';
  return '直前の回答を、意思決定に必要な結論と次の行動がすぐ分かる形に圧縮してください。重要な条件、リスク、不確実性は残し、必要情報ではなく重複を削ってください。';
};

/**
 * K-15（2026-11-24）：モデル出力に混ざる生の改行タグ対策。
 * ReactMarkdown は raw HTML を描画しないため、モデルが意図した
 * 改行の `<br>` がそのまま文字列として表示されていた（実働検査
 * LIVE-3：企画回答の表セル内）。許可するのは br のみ、という
 * 安全側で2段に分けて扱う。
 *
 * (1) 本文側（この前処理）：フェンスコード・表ブロック・コード
 * スパンの外側にある `<br>` 系（エスケープ形 `&lt;br&gt;` を含む）
 * を Markdown の hard break（行末バックスラッシュ）に変える。
 * 表ブロックは行を割ると表自体が壊れるため触らない。
 * (2) 表セル側（下の splitCellBreaks）：td/th のテキストに残った
 * `<br>` リテラルを実際の改行要素に分割して描く。
 * コピー操作は従来どおり原文を使う（表示だけを整える）。
 */
const BREAK_TAG_PATTERN = /<br\s*\/?>|&lt;br\s*\/?&gt;/gi;
const BREAK_PLACEHOLDER = '\u0001';

function convertBreaksOnLine(line: string): string {
  // コードスパン（バッククォート列で囲まれた範囲）の中は
  // 文字列として見せるのが正しいので変換しない。開いた列と
  // 同じ長さの列で閉じる、という CommonMark の規則で追う。
  let result = '';
  let rest = line;
  let openTicks = 0;
  while (rest) {
    const tickMatch = rest.match(/`+/);
    if (!tickMatch || tickMatch.index === undefined) {
      result += openTicks ? rest : rest.replace(BREAK_TAG_PATTERN, BREAK_PLACEHOLDER);
      break;
    }
    const before = rest.slice(0, tickMatch.index);
    result += openTicks ? before : before.replace(BREAK_TAG_PATTERN, BREAK_PLACEHOLDER);
    const ticks = tickMatch[0];
    result += ticks;
    rest = rest.slice(tickMatch.index + ticks.length);
    if (!openTicks) openTicks = ticks.length;
    else if (ticks.length === openTicks) openTicks = 0;
  }
  return result;
}

function normalizeAnswerBreaks(text: string): string {
  const lines = text.split('\n');
  // 表ブロックの範囲を先に確定する：区切り行（--- を含む行）が
  // 見つかったら、その前行（見出し行）から、パイプを含む行が
  // 続く間を表ブロックとして保護する。
  const protectedLine = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const isSeparator = /^[|\s:-]+$/.test(line) && /-{3,}/.test(line);
    if (!isSeparator) continue;
    let start = i;
    if (start > 0 && lines[start - 1].includes('|')) start -= 1;
    let end = i;
    while (end + 1 < lines.length && lines[end + 1].includes('|')) end += 1;
    for (let j = start; j <= end; j += 1) protectedLine[j] = true;
  }
  let inFence = false;
  const converted = lines.map((line, index) => {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      return line;
    }
    if (inFence || protectedLine[index]) return line;
    return convertBreaksOnLine(line);
  });
  // プレースホルダを hard break に戻す。直後の改行は吸収し、
  // 段落分離（二重改行）にはしない。
  return converted.join('\n').replace(new RegExp(`${BREAK_PLACEHOLDER}\\n?`, 'g'), '\\\n');
}

/**
 * K-27（2026-11-24）：参考リンクの表示名。モデルがリンク文に
 * URL そのものを書いた場合（自動リンク化された素の URL を含む）、
 * 長いエンコード URL がそのまま表示されて折り返しが乱れた
 * （実働検査 LIVE-4）。その場合は表示をドメインに留め、URL は
 * リンク先にだけ残す。タイトル付きのリンクは従来どおり表示する。
 */
function answerLinkLabel(children: ReactNode, href: string | undefined): ReactNode {
  if (typeof children !== 'string' || !href) return children;
  const text = children.trim();
  if (text !== href && !/^https?:\/\/\S+$/.test(text)) return children;
  try {
    return new URL(href).hostname || children;
  } catch {
    return children;
  }
}

/**
 * 表セルの語の保護（P6 の維持、2026-11-30）：セル全体の nowrap を
 * やめて文章を折り返すようにした（欠陥#1）代わりに、時刻・数値の
 * 語（例「12:00〜13:30」）だけを nowrap の span で包み、語の途中
 * （〜の前後を含む）で割れないようにする。文章は通常どおり
 * 折り返され、表は回答幅に収まる。
 */
const TABLE_TOKEN_PATTERN = /(\d(?:[\d.,:〜~\-–—/]*\d)?)/g;

function protectCellTokens(text: string, keyPrefix: string): ReactNode {
  if (!/\d/.test(text)) return text;
  const parts = text.split(TABLE_TOKEN_PATTERN);
  if (parts.length === 1) return text;
  return parts.map((part, index) => (index % 2 === 1
    ? <span key={`${keyPrefix}-tok-${index}`} className="origin-answer-table-token">{part}</span>
    : part));
}

function splitCellBreaks(node: ReactNode): ReactNode {
  if (typeof node === 'string') {
    const parts = node.split(/(<br\s*\/?>|&lt;br\s*\/?&gt;)/gi);
    if (parts.length === 1) return protectCellTokens(node, 'cell');
    return parts.map((part, index) => (index % 2 === 1 ? <br key={index} /> : protectCellTokens(part, `cell-${index}`)));
  }
  if (Array.isArray(node)) {
    return node.map((child, index) => <Fragment key={index}>{splitCellBreaks(child)}</Fragment>);
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    // コードの中の <br> は文字列として見せるのが正しい。
    if (node.type === 'code' || !node.props.children) return node;
    return cloneElement(node, undefined, splitCellBreaks(node.props.children));
  }
  return node;
}

/**
 * 区切り行のない表の補修（週次品質検査 第3回 欠陥#6）。
 * モデル出力や再構成文が区切り行（| --- | --- |）を落とすと、
 * remark-gfm は表と認めずパイプ段落として描く。表のつもりの
 * ブロックには見出し行の直後に列数分の区切り行を補って表と
 * して描く。フェンスコード内は触らず、1行だけのパイプは散文
 * のままにする。既に区切り行がある表はそのまま。狭い幅の横
 * スクロールは MarkdownTableV12＋CSS の既存の仕組みが担う。
 *
 * 補修の対象は「全行が外側パイプで囲まれ、見出し行が2セル
 * 以上」のブロックだけに限る（外部監査 2026-12-11）。パイプ
 * 区切りのログ・シェルパイプライン・散文の選択肢まで表化
 * すると1行目が見出し行に化けて意味が変わる。外側パイプの
 * 無い表は補修されずパイプ段落のままになるが、見た目の問題
 * であって意味は壊れないため、安全側に倒す。
 */
function isTableDelimiterRow(line: string): boolean {
  const cells = line.split('|').map((cell) => cell.trim()).filter((cell) => cell !== '');
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell));
}

function countTableCells(line: string): number {
  const parts = line.split('|');
  // 先頭・末尾のパイプは空セルになるため除く。
  if (parts.length > 0 && parts[0].trim() === '') parts.shift();
  if (parts.length > 0 && parts[parts.length - 1].trim() === '') parts.pop();
  return parts.length;
}

/** 外側パイプで囲まれた表行の形か（`| a | b |`）。 */
function isOuterPipeRow(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= 2 && trimmed.startsWith('|') && trimmed.endsWith('|');
}

export function repairAnswerTables(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      inFence = !inFence;
      out.push(line);
      index += 1;
      continue;
    }
    if (inFence || !line.includes('|')) {
      out.push(line);
      index += 1;
      continue;
    }
    let end = index;
    while (end < lines.length && lines[end].includes('|') && !/^\s{0,3}(```|~~~)/.test(lines[end])) end += 1;
    const block = lines.slice(index, end);
    if (
      block.length >= 2
      && !isTableDelimiterRow(block[1])
      && block.every(isOuterPipeRow)
      && countTableCells(block[0]) >= 2
    ) {
      const columns = Math.max(1, ...block.map(countTableCells));
      out.push(block[0]);
      out.push(`| ${Array.from({ length: columns }, () => '---').join(' | ')} |`);
      out.push(...block.slice(1));
    } else {
      out.push(...block);
    }
    index = end;
  }
  return out.join('\n');
}

/**
 * 調査フォールバック（部分回答）の出典カード。通常経路（詳しく調べる
 * モードの ResearchSourcesSection）と見た目を揃える：出典ID・ドメイン、
 * タイトル、短い引用（要旨）、「原文を開く」。部分回答の本文は生成側が
 * Markdown で組み立てるため、出典セクションだけを
 * partialAnswerSourceCards で読み取り、ここでカードとして描く。
 */
function PartialAnswerSourceCardView({ card, language }: { card: PartialAnswerSourceCard; language: OriginLanguage }) {
  const isEn = language === 'en';
  const href = safeExternalUrl(card.url);
  return <article className="rounded-xl border border-origin-border p-3">
    <p className="m-0 text-[13px] font-bold text-[var(--accent-primary)]">{card.domain ? `${card.id} · ${card.domain}` : card.id}</p>
    <h4 className="mt-1 break-words text-sm font-bold">{card.title}</h4>
    {card.publishedLine ? <p className="origin-muted mt-1 text-[13px]">{card.publishedLine}</p> : null}
    {card.quote ? <p className="mt-1 text-sm leading-6">{isEn ? `\u201c${card.quote}\u201d` : `『${card.quote}』`}</p> : null}
    {href
      ? <a href={href} target="_blank" rel="noreferrer" className="origin-touch-link mt-2 inline-flex min-h-11 items-center break-all text-sm font-semibold text-[var(--accent-primary)] underline">{isEn ? 'Open original' : '原文を開く'}</a>
      : <p className="mt-2 text-[13px] font-semibold text-amber-700 dark:text-amber-300">{isEn ? 'The link was disabled because its safety could not be confirmed.' : 'リンク先の安全性を確認できなかったため、リンクを無効にしました。'}</p>}
  </article>;
}

/**
 * 4-A（回答表示の外部比較 2026-11-26 §4）：部分回答（出典のみ着地）の
 * 「分かったこと」。出典カードの引用を、出典の記述であることを明示
 * したまま先に並べ、利用者がカードを掘らなくても要点に届くように
 * する。引用を持つカードが無い場合は何も出さない（分かったことを
 * 無理に作らない）。
 */
function PartialAnswerFoundQuotes({ cards, language }: { cards: PartialAnswerSourceCard[]; language: OriginLanguage }) {
  const quoted = cards.filter((card) => card.quote);
  if (quoted.length === 0) return null;
  const isEn = language === 'en';
  const heading = isEn ? SOURCES_ONLY_FOUND_HEADING.en : SOURCES_ONLY_FOUND_HEADING.ja;
  return <section aria-label={heading}>
    <h2>{heading}</h2>
    <ul>
      {quoted.map((card) => <li key={card.id}>{isEn ? `\u201c${card.quote}\u201d` : `『${card.quote}』`} <span className="origin-muted">({card.id})</span></li>)}
    </ul>
  </section>;
}

function PartialAnswerSources({ section, language }: { section: PartialAnswerSourcesSection; language: OriginLanguage }) {
  return <section aria-label={language === 'en' ? 'Sources' : '出典'}>
    <h2>{section.heading}</h2>
    {section.retrievedLine ? <p className="origin-muted text-sm">{section.retrievedLine}</p> : null}
    <div className="mt-3 space-y-3">{section.cards.map((card) => <PartialAnswerSourceCardView key={card.id} card={card} language={language} />)}</div>
  </section>;
}

/**
 * Renders model-authored Markdown without enabling raw HTML or automatic
 * external image loading. Semantic elements are styled in index.css so long
 * answers remain readable on narrow screens.
 */
export default function OriginAnswerMarkdown({ content, language, onRefine, resultKind = 'answer', actionsSuspended = false, questionText, messageId }: OriginAnswerMarkdownProps) {
  // 操作行は通常のテキスト回答にだけ付ける。読み上げだけは種別に
  // かかわらず付く（従来は App.tsx で回答の下に単独のボタンとして
  // 出ていた。監査の調整案どおり 1行目へ統合する。画像・失敗カード
  // でも読み上げ自体は残す）。ストリーミング中・再生中はどちらも
  // 出さない（showActions／actionsSuspended の関門を維持）。
  const showActions = resultKind === 'answer' && !actionsSuspended;
  const showSpeak = !!messageId && !actionsSuspended;
  const refinementLabels: Record<AnswerRefinementKind, string> = {
    depth: language === 'en' ? 'More depth for practical work' : '実務向けに詳しく',
    example: language === 'en' ? 'Add an example' : '具体例を足す',
    plan: language === 'en' ? 'Make a plan' : '実行プランにする',
    summary: language === 'en' ? 'Key points' : '要点だけ',
  };
  const visibleRefinementOptions = selectAnswerRefinementOptions(content, questionText)
    .map((kind) => ({ kind, label: refinementLabels[kind] }));
  // 部分回答の出典セクションは、Markdown のテキスト羅列ではなく
  // 通常経路と同じ出典カードで描く（読み取れない書式なら従来どおり
  // Markdown のまま）。コピー等の操作は本文全体に対して従来どおり。
  const partialSources = useMemo(() => splitPartialAnswerSources(content), [content]);
  // 4-A：出典のみ着地の「答えの形」化。部分回答は「状態の1行＋
  // 分かったこと＋出典カード」に組み替え、再構成の逐語引用着地は
  // 状態行と見出しを付けた Markdown に組み替える。対象の形で
  // なければ従来どおり描く。
  const partialLanding = partialSources && isSourcesOnlyPartialLead(partialSources.before) ? partialSources : null;
  const reshapedReconstruction = useMemo(
    () => (partialSources ? null : reshapeReconstructionLanding(content, language === 'en' ? 'en' : 'ja')),
    [content, language, partialSources],
  );
  // Component identities must stay stable across re-renders:
  // an inline `pre` wrapper remounts AnswerCodeBlock on every
  // parent render, resetting its wrap toggle (E2E 2026-12-17).
  const markdownComponents = useMemo(() => ({
        pre: ({ children }: { children?: ReactNode }) => <AnswerCodeBlock language={language}>{children}</AnswerCodeBlock>,
        a: ({ children, href }) => (
          <a href={href} target="_blank" rel="noreferrer noopener">{answerLinkLabel(children, href)}</a>
        ),
        img: ({ alt, src, title }) => {
          const safeSource = typeof src === 'string' && (
            /^blob:/i.test(src)
            || /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(src)
          );
          return safeSource && typeof src === 'string'
            ? <img src={src} alt={alt ?? ''} title={title} loading="lazy" referrerPolicy="no-referrer" className="my-3 max-h-[70vh] max-w-full rounded-xl border border-[var(--border-default)] object-contain" />
            : <span role="note" className="origin-external-image-note">{language === 'en' ? `External images are not shown automatically${alt ? `: ${alt}` : ''}` : `外部画像は自動では表示しません${alt ? `：${alt}` : ''}`}</span>;
        },
        table: ({ children }) => <MarkdownTableV12 language={language}>{children}</MarkdownTableV12>,
        td: ({ children }) => <td>{splitCellBreaks(children)}</td>,
        th: ({ children }: { children?: ReactNode }) => <th>{splitCellBreaks(children)}</th>,
  }), [language]);
  const renderMarkdown = (text: string) => (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      components={markdownComponents}
    >
      {normalizeAnswerBreaks(normalizeAnswerMath(normalizeAnswerEmphasis(repairAnswerTables(text))))}
    </ReactMarkdown>
  );
  return (
    <div className="origin-answer-markdown markdown-body">
      {partialLanding ? <>
        <p className="origin-answer-status-lead"><strong>{language === 'en' ? SOURCES_ONLY_STATUS_LINE.en : SOURCES_ONLY_STATUS_LINE.ja}</strong></p>
        <PartialAnswerFoundQuotes cards={partialLanding.section.cards} language={language} />
        <PartialAnswerSources section={partialLanding.section} language={language} />
        {partialLanding.after ? renderMarkdown(partialLanding.after) : null}
      </> : partialSources ? <>
        {partialSources.before ? renderMarkdown(partialSources.before) : null}
        <PartialAnswerSources section={partialSources.section} language={language} />
        {partialSources.after ? renderMarkdown(partialSources.after) : null}
      </> : reshapedReconstruction ? renderMarkdown(reshapedReconstruction) : renderMarkdown(content)}
      {(showActions || showSpeak) && content.trim() && <div className="origin-answer-actions">
        <div className="origin-answer-actions-row">
          {showActions && <CopyButton text={content} language={language} label={language === 'en' ? 'Copy answer' : '回答をコピー'} variant="icon" />}
          {showSpeak && messageId && <SpeakAnswerButton messageId={messageId} text={content} language={language} variant="icon" />}
        </div>
        {showActions && onRefine && visibleRefinementOptions.length > 0 && <div className="origin-answer-refinements" role="group" aria-label={language === 'en' ? 'Refine this answer' : '回答を調整'}>
          {visibleRefinementOptions.map((option) => (
            <button key={option.kind} type="button" onClick={() => onRefine(refinementPrompt(language, option.kind), option.label)}><span className="origin-answer-refinement-label">{option.label}</span></button>
          ))}
        </div>}
      </div>}
    </div>
  );
}
