import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OriginAnswerMarkdown, { answerHasCodeBlock, countAnswerSections, repairAnswerTables, selectAnswerRefinementOptions } from '../OriginAnswerMarkdown';
import { refreshVoiceOutputAvailability } from '../../../voice/voiceOutputAvailability';
import { voiceSpeech } from '../../../voice/voiceSpeech';

afterEach(cleanup);

describe('OriginAnswerMarkdown', () => {
  it('renders a structured answer with readable semantic elements', () => {
    render(<OriginAnswerMarkdown language="ja" content={'## 結論\n\n重要な回答です。\n\n- 根拠A\n- 根拠B\n\n| 項目 | 判断 |\n| --- | --- |\n| 費用 | 0円 |'} />);

    expect(screen.getByRole('heading', { name: '結論', level: 2 })).toBeTruthy();
    expect(screen.getByRole('list').children).toHaveLength(2);
    expect(screen.getByRole('table').textContent).toContain('0円');
    expect(screen.getByRole('region', { name: '横にスクロールできる回答表' })).toBeTruthy();
    expect(screen.getByText('重要な回答です。')).toBeTruthy();
  });

  it('renders a delimiter-less pipe block as a table instead of raw pipe text (weekly #6)', () => {
    // 区切り行を欠いた表（モデル出力や再構成文が区切り行を落とす
    // と起きる）は、remark-gfm では表と認められずパイプ段落に
    // なる。表らしく見えるブロックは区切り行を補って表として描く。
    render(<OriginAnswerMarkdown language="ja" content={'| 会社 | 料金 | 特徴 |\n| ベネフィット・ステーション | 月額500円から | 数千施設 |\n| リロクラブ | 宿泊施設が400施設以上 | リゾートワークス |'} />);

    const table = screen.getByRole('table');
    expect(table.textContent).toContain('ベネフィット・ステーション');
    expect(table.textContent).toContain('リロクラブ');
    expect(screen.getByRole('region', { name: '横にスクロールできる回答表' })).toBeTruthy();
  });

  it('leaves fenced code, single pipe lines and valid tables alone when repairing tables', () => {
    const code = '```\n| a | b |\n| c | d |\n```';
    expect(repairAnswerTables(code)).toBe(code);
    expect(repairAnswerTables('A | B のように1行だけのパイプは散文のまま')).toBe('A | B のように1行だけのパイプは散文のまま');
    const valid = '| 項目 | 判断 |\n| --- | --- |\n| 費用 | 0円 |';
    expect(repairAnswerTables(valid)).toBe(valid);
    const ragged = '| 会社 | 料金 | 特徴 |\n| A社 | 100円 |\n| B社 | 200円 | 割引あり | 備考 |';
    expect(repairAnswerTables(ragged)).toBe('| 会社 | 料金 | 特徴 |\n| --- | --- | --- | --- |\n| A社 | 100円 |\n| B社 | 200円 | 割引あり | 備考 |');
  });

  it('does not turn pipe-delimited logs or prose into tables (external audit 2026-12-11)', () => {
    // 外側パイプの無いパイプ区切り行（ログ・シェルパイプライン・
    // 散文の選択肢）は表の意図とは限らない。区切り行を補うと
    // 1行目が見出し行に化けて意味が変わるため、補修は外側
    // パイプで囲まれた行のブロックだけに限る。
    const log = '2026-12-11 | INFO | started\n2026-12-11 | WARN | retrying';
    expect(repairAnswerTables(log)).toBe(log);
    const shell = 'cat file.txt | grep error\nls -la | wc -l';
    expect(repairAnswerTables(shell)).toBe(shell);
    const prose = '選択肢は A | B のどちらかです。\n理由は C | D の順で説明します。';
    expect(repairAnswerTables(prose)).toBe(prose);
    const singleCell = '| 引用のような行 |\n| 次の行 |';
    expect(repairAnswerTables(singleCell)).toBe(singleCell);
    const unclosed = '| 会社 | 料金\n| A社 | 100円';
    expect(repairAnswerTables(unclosed)).toBe(unclosed);
  });

  it('does not execute raw HTML or automatically load external images', () => {
    const { container } = render(
      <OriginAnswerMarkdown language="ja" content={'<script>window.pwned=true</script>\n\n![機密図](https://example.com/private.png)'} />,
    );

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('外部画像は自動では表示しません');
  });

  it('does not auto-load Pollinations image URLs from Markdown', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content="![external](https://image.pollinations.ai/prompt/test)" />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('note').textContent).toContain('外部画像は自動では表示しません');
  });

  it('opens answer links without giving the destination opener access', () => {
    render(<OriginAnswerMarkdown language="en" content={'[Primary source](https://example.com/source)'} />);
    const link = screen.getByRole('link', { name: 'Primary source' });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer noopener');
  });

  // 監査 2026-12-05 の調整案：調整チップは条件を満たすときだけ
  // 出る（全件の常時表示はしない）。種類ごとに条件を満たす回答で
  // 描き、内部指示文と表示ラベルの分離は従来どおり固定する。
  it('shows each refinement only when the answer qualifies for it (audit 2026-12-05)', () => {
    const onRefine = vi.fn();
    // 短い回答：実務向けに詳しく だけ。
    const short = render(<OriginAnswerMarkdown language="ja" content="回答本文" onRefine={onRefine} />);
    expect(screen.getByRole('button', { name: '実務向けに詳しく' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '要点だけ' })).toBeNull();
    expect(screen.queryByRole('button', { name: '具体例を足す' })).toBeNull();
    expect(screen.queryByRole('button', { name: '実行プランにする' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '実務向けに詳しく' }));
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('判断基準'), '実務向けに詳しく');
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('検証方法'), '実務向けに詳しく');
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('開発なら'), '実務向けに詳しく');
    short.unmount();

    // 300字以上・コードなし：具体例を足す が加わる。
    const exampleContent = '説明文です。'.repeat(60);
    render(<OriginAnswerMarkdown language="ja" content={exampleContent} onRefine={onRefine} />);
    fireEvent.click(screen.getByRole('button', { name: '具体例を足す' }));
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('仮定や例示は明示'), '具体例を足す');
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('架空の事例を実績として扱わない'), '具体例を足す');
    cleanup();

    // 助言系の質問：実行プランにする が加わる。
    render(<OriginAnswerMarkdown language="ja" content="回答本文" onRefine={onRefine} questionText="進め方を教えて" />);
    fireEvent.click(screen.getByRole('button', { name: '実行プランにする' }));
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('明確な完了条件'), '実行プランにする');
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('未実施の作業を完了済みとは書かない'), '実行プランにする');
    cleanup();

    // 800字以上：要点だけ が加わる（実務向けは出ない）。
    render(<OriginAnswerMarkdown language="ja" content={'あ'.repeat(900)} onRefine={onRefine} />);
    expect(screen.queryByRole('button', { name: '実務向けに詳しく' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '要点だけ' }));
    expect(onRefine).toHaveBeenLastCalledWith(expect.stringContaining('意思決定に必要な結論と次の行動'), '要点だけ');
  });

  it('keeps the English deepening prompt specific to research, coding, planning, and unknowns', () => {
    const onRefine = vi.fn();
    render(<OriginAnswerMarkdown language="en" content="Answer" onRefine={onRefine} />);
    fireEvent.click(screen.getByRole('button', { name: 'More depth for practical work' }));
    const prompt = String(onRefine.mock.calls[0]?.[0] ?? '');
    for (const phrase of ['decision criteria', 'verification', 'research', 'coding', 'planning', 'Do not add filler']) {
      expect(prompt).toContain(phrase);
    }
    expect(onRefine.mock.calls[0]?.[1]).toBe('More depth for practical work');
  });
});

describe('answer copy and code controls', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('copies exact code and the full Markdown answer separately', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const content = '説明です。\n\n```ts\nconst value = 0;\n```';
    render(<OriginAnswerMarkdown language="ja" content={content} />);
    fireEvent.click(screen.getByRole('button', { name: 'コードをコピー' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const value = 0;\n'));
    fireEvent.click(screen.getByRole('button', { name: '回答をコピー' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(content));
    const wrap = screen.getByRole('button', { name: '折り返し' });
    fireEvent.click(wrap);
    expect(wrap.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('region', { name: 'コードブロック' }).querySelector('pre')?.className).toBe('origin-code-wrap');
  });
  it('renders the answer text without actions while generation is in progress', () => {
    render(<OriginAnswerMarkdown language="ja" content="生成中の回答です。" actionsSuspended />);
    expect(screen.getByText('生成中の回答です。')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '回答をコピー' })).toBeNull();
  });
  it('attaches text-answer actions only to plain answers, never to image results or failure cards (proposal 7)', () => {
    const onRefine = vi.fn();
    const image = render(<OriginAnswerMarkdown language="ja" content="画像の説明です。" resultKind="image" onRefine={onRefine} />);
    expect(screen.queryByRole('button', { name: '回答をコピー' })).toBeNull();
    expect(screen.queryByRole('group', { name: '回答を調整' })).toBeNull();
    image.unmount();
    const failure = render(<OriginAnswerMarkdown language="ja" content="確認できませんでした。" resultKind="failure" onRefine={onRefine} />);
    expect(screen.queryByRole('button', { name: '回答をコピー' })).toBeNull();
    expect(screen.queryByRole('group', { name: '回答を調整' })).toBeNull();
    failure.unmount();
    render(<OriginAnswerMarkdown language="ja" content="通常の回答です。" resultKind="answer" onRefine={onRefine} />);
    expect(screen.getByRole('button', { name: '回答をコピー' })).toBeTruthy();
    expect(screen.getByRole('group', { name: '回答を調整' })).toBeTruthy();
  });
  it('reports clipboard rejection without claiming success', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('denied')) } });
    render(<OriginAnswerMarkdown language="en" content="Useful answer" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy answer' }));
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Select and copy'));
    expect(screen.queryByText('Copied')).toBeNull();
  });
});

describe('partial-answer source cards', () => {
  const partialAnswer = [
    '公開情報を2件取得しましたが、要約した回答を作成できなかったため、確認できた範囲と出典の一覧をお伝えします。内容の詳細は各出典でご確認ください。',
    '',
    '## 確認できた範囲',
    '',
    '取得日：2026年11月21日',
    '',
    '### S1 · enecho.meti.go.jp',
    '',
    '[日本のガソリン価格について](https://www.enecho.meti.go.jp/example)',
    '',
    '『全国平均小売価格は1リットルあたり170円程度でした。』',
    '',
    '### S2 · example.org',
    '',
    '[Second source](https://example.org/b)',
  ].join('\n');

  it('renders the fallback sources as cards, not a markdown text list', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={partialAnswer} />);
    const articles = container.querySelectorAll('article');
    expect(articles).toHaveLength(2);
    expect(screen.getByRole('heading', { name: '確認できた範囲', level: 2 })).toBeTruthy();
    expect(screen.getByText('S1 · enecho.meti.go.jp')).toBeTruthy();
    expect(screen.getByText('日本のガソリン価格について')).toBeTruthy();
    // 4-A 以降、引用は「分かったこと」の要約と出典カードの両方に出る。
    expect(screen.getAllByText('『全国平均小売価格は1リットルあたり170円程度でした。』')).toHaveLength(2);
    expect(screen.getByText('取得日：2026年11月21日')).toBeTruthy();
    const openLinks = screen.getAllByRole('link', { name: '原文を開く' });
    expect(openLinks.map((link) => link.getAttribute('href'))).toEqual([
      'https://www.enecho.meti.go.jp/example',
      'https://example.org/b',
    ]);
    // カード見出しが Markdown の h3 としては描かれていない（テキスト羅列の形に戻っていない）。
    expect(screen.queryByRole('heading', { name: 'S1 · enecho.meti.go.jp' })).toBeNull();
    // 回答全体へのコピーは従来どおり使える。
    expect(screen.getByRole('button', { name: '回答をコピー' })).toBeTruthy();
  });

  it('leaves answers without the fallback sources section as plain markdown', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={'回答です。\n\n## 出典\n\n- S1: example.com'} />);
    expect(container.querySelectorAll('article')).toHaveLength(0);
    expect(screen.getByRole('heading', { name: '出典', level: 2 })).toBeTruthy();
  });

  it('shows the domain instead of a raw URL when the link text is the URL itself (K-27)', () => {
    // リンク文が URL そのものの場合（自動リンク化された素の URL を
    // 含む）、長いエンコード URL がそのまま表示されて折り返しが
    // 乱れた（実働検査 LIVE-4）。表示はドメインに留め、URL は
    // リンク先にだけ残す。タイトル付きリンクは従来どおり。
    const url = 'https://ja.wikipedia.org/wiki/%E5%86%85%E9%96%A3%E7%B7%8F%E7%90%86%E5%A4%A7%E8%87%A3';
    render(<OriginAnswerMarkdown language="ja" content={`参考リンク\n\n- [${url}](${url})\n- ${url}\n- [内閣総理大臣の一覧](${url})`} />);
    const domainLinks = screen.getAllByRole('link', { name: 'ja.wikipedia.org' });
    expect(domainLinks).toHaveLength(2);
    for (const link of domainLinks) expect(link.getAttribute('href')).toBe(url);
    expect(screen.getByRole('link', { name: '内閣総理大臣の一覧' }).getAttribute('href')).toBe(url);
  });

  it('wraps answer tables in a frame that can show the right-edge scroll cue (K-26)', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={'| 項目 | 判断 |\n| --- | --- |\n| 費用 | 0円 |'} />);
    const frame = container.querySelector('.origin-answer-table-frame');
    expect(frame).toBeTruthy();
    expect(frame?.querySelector('.origin-answer-table-scroll')).toBeTruthy();
    // jsdom では実寸が取れないためフェードは出ない（実ブラウザで確認）。
    expect(frame?.querySelector('.origin-answer-table-fade')).toBeNull();
  });
});

describe('Japanese line-breaking rules (P6) and the chat scroller anchor (P5)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

  it('does not break answer text at arbitrary characters', () => {
    // 以前の overflow-wrap: anywhere は行末の文字が何でも割れ、
    // 「12:00〜1 3:30」の数字途中・「シーパ／ラダイス」の単語途中
    // の改行を起こした（週次品質検査の欠陥#6）。
    const baseRule = css.match(/\.origin-answer-markdown \{[^}]*\}/)?.[0] ?? '';
    expect(baseRule).not.toContain('overflow-wrap: anywhere');
    expect(css).toContain('.origin-answer-markdown { line-break: strict; word-break: keep-all; overflow-wrap: break-word; }');
  });

  it('keeps table cell tokens whole and lets the wrapper scroll horizontally', () => {
    // 表は枠内で横スクロールする現行仕様を維持する（狭い幅の受け皿）。
    expect(css).toContain('.origin-answer-table-scroll { max-width: 100%; overflow-x: auto;');
    // 2026-11-30 改訂（週次品質検査 第2回 欠陥#1）：セルの全面
    // nowrap は、文章セルのある表がデスクトップ幅でも回答幅に
    // 収まらず右列が切れる原因だったため、文章は通常の折り返しに
    // 戻した。語の保護は全面 nowrap から、時刻・数値の語だけを
    // 包む .origin-answer-table-token（OriginAnswerMarkdown の
    // protectCellTokens が付ける）へ移した。ブラウザ実測で、
    // 広い表が回答幅に収まること・狭幅ではスクロールできること・
    // 「12:00〜13:30」が両幅で割れないことを確認済み。
    const cellRules = css.match(/\.origin-answer-table-scroll td \{[^}]*\}/g) ?? [];
    expect(cellRules.some((rule) => rule.includes('white-space: normal'))).toBe(true);
    expect(css).toContain('.origin-answer-table-token { white-space: nowrap; }');
  });

  it('disables browser scroll anchoring on the chat scroller (P5)', () => {
    expect(css).toContain('.origin-chat-scroll { overflow-anchor: none; }');
  });
});

describe('answer display adjustments (2026-11-26 batch 1)', () => {
  it('renders LaTeX math as plain readable notation, not raw source (3-A)', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={'40人のうち75%は $40 \\times \\frac{3}{4} = 30$ なので30人です。'} />);
    expect(container.textContent).toContain('40 × 3/4 = 30');
    expect(container.textContent).not.toContain('\\times');
    expect(container.textContent).not.toContain('\\frac');
    expect(container.textContent).not.toContain('$');
  });

  it('reshapes a partial (sources-only) landing into status, found quotes, then cards (4-A)', () => {
    const partialAnswer = [
      '公開情報を2件取得しましたが、要約した回答を作成できなかったため、確認できた範囲と出典の一覧をお伝えします。内容の詳細は各出典でご確認ください。',
      '',
      '## 確認できた範囲',
      '',
      '### S1 · mhlw.go.jp',
      '',
      '[一般職業紹介状況](https://www.mhlw.go.jp/example)',
      '',
      '『有効求人倍率は1.19倍でした。』',
      '',
      '### S2 · example.org',
      '',
      '[Second source](https://example.org/b)',
    ].join('\n');
    const { container } = render(<OriginAnswerMarkdown language="ja" content={partialAnswer} />);
    // 状態の1行が先頭に出て、長い定型の導入文は出ない。
    const status = container.querySelector('.origin-answer-status-lead');
    expect(status?.textContent).toBe('要約した答えは作れませんでした。出典の記述で分かったことをお伝えします。');
    expect(container.textContent).not.toContain('確認できた範囲と出典の一覧をお伝えします');
    // 「分かったこと」に引用が先に並び、出典カードも従来どおり出る。
    expect(screen.getByRole('heading', { name: '分かったこと（出典の記述）', level: 2 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: '確認できた範囲', level: 2 })).toBeTruthy();
    expect(container.querySelectorAll('article')).toHaveLength(2);
  });

  it('reshapes a reconstruction (verbatim quotes) landing with a status line and heading (4-A)', () => {
    const reconstruction = [
      '取得した出典の記述から、ご質問に関係する内容をそのままお伝えします。',
      '',
      '「8月の有効求人倍率は1.18倍でした。」 [S1](https://www.nikkei.com/example)',
      '',
      '## 出典',
      '- S1: 有効求人倍率（www.nikkei.com）',
      '  https://www.nikkei.com/example',
    ].join('\n');
    const { container } = render(<OriginAnswerMarkdown language="ja" content={reconstruction} />);
    expect(container.textContent).toContain('要約した答えは作れませんでした。出典の記述で分かったことをお伝えします。');
    expect(screen.getByRole('heading', { name: '分かったこと（出典の記述）', level: 2 })).toBeTruthy();
    expect(container.textContent).toContain('8月の有効求人倍率は1.18倍でした。');
    expect(screen.getByRole('heading', { name: '出典', level: 2 })).toBeTruthy();
    // 元の導入文そのものは状態行に置き換わる。
    expect(container.textContent).not.toContain('ご質問に関係する内容をそのままお伝えします');
  });

  it('shows a publication-date line on a source card only when the card carries one (5-A)', () => {
    const withDate = [
      '公開情報を2件取得しましたが、要約した回答を作成できなかったため、確認できた範囲と出典の一覧をお伝えします。内容の詳細は各出典でご確認ください。',
      '',
      '## 確認できた範囲',
      '',
      '### S1 · mhlw.go.jp',
      '',
      '[一般職業紹介状況](https://www.mhlw.go.jp/example)',
      '',
      '公表日：2026年10月31日',
      '',
      '『有効求人倍率は1.19倍でした。』',
      '',
      '### S2 · example.org',
      '',
      '[Second source](https://example.org/b)',
    ].join('\n');
    render(<OriginAnswerMarkdown language="ja" content={withDate} />);
    expect(screen.getByText('公表日：2026年10月31日')).toBeTruthy();
    // 日付は1件だけ（S2 には付けない）。
    expect(screen.getAllByText(/^公表日：/)).toHaveLength(1);
  });

  // 週次品質検査 第2回 欠陥#1（2026-11-30）：日本語の句読点に
  // 隣接した太字が CommonMark の flanking 規則で描画漏れし、
  // `**` が文字通り表示された。検査で実測された形を回帰固定する。
  it('renders bold next to Japanese punctuation instead of leaking **', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={[
      '**子どもの興味を引く要素…**が大切です。',
      '',
      'あ**「体験」**を重視します。',
      '',
      '頻度は **月3回** です。',
    ].join('\n')} />);
    const strongs = Array.from(container.querySelectorAll('strong')).map((el) => el.textContent.replace(/\u200B/g, ''));
    expect(strongs).toContain('子どもの興味を引く要素…');
    expect(strongs).toContain('「体験」');
    expect(strongs).toContain('月3回');
    expect(container.textContent).not.toContain('**');
  });

  it('keeps ** literal inside code spans and fenced code', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={'`**そのまま**` と書きます。\n\n```\n**フェンス内**\n```'} />);
    expect(container.querySelector('code')?.textContent).toContain('**そのまま**');
    expect(container.textContent).toContain('**フェンス内**');
    expect(container.querySelector('strong')).toBeNull();
  });

  // 欠陥#1 の表：表＋太字を含む回答が、スクロール枠つきの表として
  // 描かれ、セル内の太字と時刻の語の保護が効くことを固定する。
  // P6 (週次品質検査 第2回 欠陥#7、2026-11-30): 企画系の質問に
  // 「実務向けに詳しく」は合わないため出さない。仕事の質問では
  // 従来どおり出す。
  it('hides the practical-depth refinement for planning-like questions', () => {
    const onRefine = vi.fn();
    const planningAnswer = [
      '## 結論',
      '',
      '子ども向けイベントの企画案です。' + 'あ'.repeat(280),
      '',
      '## 根拠',
      '',
      '理由は次のとおりです。' + 'い'.repeat(60),
      '',
      '## 次の行動',
      '',
      '準備を進めます。' + 'う'.repeat(60),
    ].join('\n');
    // 監査 2026-12-05：チップは条件付き表示のため、企画系でも
    // 要点だけ・具体例を足す・実行プランにするが出る回答形（3節・
    // 300字以上・コードなし）で確認する。実務向けに詳しくだけ
    // が企画系で隠れる（P6 維持）。
    const { unmount } = render(<OriginAnswerMarkdown language="ja" content={planningAnswer} onRefine={onRefine} questionText="子ども向けイベントを企画したい。アイデアをください" />);
    expect(screen.queryByRole('button', { name: '実務向けに詳しく' })).toBeNull();
    expect(screen.getByRole('button', { name: '具体例を足す' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '実行プランにする' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '要点だけ' })).toBeTruthy();
    unmount();
    render(<OriginAnswerMarkdown language="ja" content="回答本文" onRefine={onRefine} questionText="営業資料の構成を実務レベルでレビューして" />);
    expect(screen.getByRole('button', { name: '実務向けに詳しく' })).toBeTruthy();
  });

  // （幅に収まる／狭幅でスクロールできることは CSS の実測で確認済み。
  // ここでは描画構造を固定する。）
  it('renders a table with bold cells inside the scroll frame and protects time tokens', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content={[
      '| 時間 | 内容 |',
      '| --- | --- |',
      '| 12:00〜13:30 | **月3回** 開催します |',
    ].join('\n')} />);
    expect(screen.getByRole('region', { name: '横にスクロールできる回答表' })).toBeTruthy();
    expect(container.querySelector('strong')?.textContent).toContain('月3回');
    const token = container.querySelector('.origin-answer-table-token');
    expect(token?.textContent).toBe('12:00〜13:30');
    expect(container.textContent).not.toContain('**');
  });
});

describe('answer refinement display conditions (audit 2026-12-05)', () => {
  it('selects only the refinements the answer qualifies for', () => {
    expect(selectAnswerRefinementOptions('回答本文')).toEqual(['depth']);
    expect(selectAnswerRefinementOptions('あ'.repeat(799))).toEqual(['depth', 'example']);
    expect(selectAnswerRefinementOptions('あ'.repeat(800))).toEqual(['summary', 'example']);
    expect(selectAnswerRefinementOptions('あ'.repeat(299))).toEqual(['depth']);
    expect(selectAnswerRefinementOptions('あ'.repeat(300))).toEqual(['depth', 'example']);
    expect(selectAnswerRefinementOptions('あ'.repeat(300) + '\n\n```ts\nconst x = 1;\n```')).toEqual(['depth']);
    expect(selectAnswerRefinementOptions('## A\n\n## B\n\n## C\n\n短い回答です。')).toEqual(['summary', 'depth']);
    expect(selectAnswerRefinementOptions('## A\n\n## B\n\n短い回答です。')).toEqual(['depth']);
    expect(selectAnswerRefinementOptions('```\n# 見出しではない\n```\n\n## A\n\n## B\n\n短い回答です。')).toEqual(['depth']);
    expect(selectAnswerRefinementOptions('回答本文', '子ども向けイベントを企画したい。アイデアをください')).toEqual(['plan']);
    expect(selectAnswerRefinementOptions('回答本文', '進め方を教えて')).toEqual(['depth', 'plan']);
    expect(selectAnswerRefinementOptions('あ'.repeat(900), '進め方を教えて')).toEqual(['summary', 'example', 'plan']);
    expect(selectAnswerRefinementOptions('あ'.repeat(350), '進め方を教えて')).toEqual(['depth', 'example', 'plan']);
    expect(selectAnswerRefinementOptions('あ'.repeat(900), '子ども向けイベントを企画したい')).toEqual(['summary', 'example', 'plan']);
  });

  it('counts sections and code blocks without counting fenced headings', () => {
    expect(countAnswerSections('## A\n\n## B\n\n## C')).toBe(3);
    expect(countAnswerSections('```\n# 見出しではない\n```\n\n## A')).toBe(1);
    expect(answerHasCodeBlock('説明です。\n\n```ts\nconst x = 1;\n```')).toBe(true);
    expect(answerHasCodeBlock('説明です。`const x = 1;` です。')).toBe(false);
  });
});

describe('answer actions icon row (audit 2026-12-05)', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

  it('renders copy as a ghost icon button with an accessible label, not visible text', () => {
    const { container } = render(<OriginAnswerMarkdown language="ja" content="回答本文" />);
    const copy = screen.getByRole('button', { name: '回答をコピー' });
    expect(copy.className).toContain('origin-answer-action-icon');
    expect(copy.textContent).toBe('');
    expect(container.querySelector('.origin-answer-actions-row')).toBeTruthy();
    // 状態文は画面に出さず読み上げにだけ残す。
    expect(container.querySelector('.origin-copy-control [role="status"]')?.className).toContain('sr-only');
  });

  it('keeps the code-block copy as a text button', () => {
    render(<OriginAnswerMarkdown language="ja" content={'説明です。\n\n```ts\nconst value = 0;\n```'} />);
    expect(screen.getByRole('button', { name: 'コードをコピー' }).textContent).toContain('コードをコピー');
  });

  it('shows at most three refinement pills in priority order', () => {
    const onRefine = vi.fn();
    render(<OriginAnswerMarkdown language="ja" content={'あ'.repeat(900)} onRefine={onRefine} questionText="進め方を教えて" />);
    const group = screen.getByRole('group', { name: '回答を調整' });
    const labels = [...group.querySelectorAll('button')].map((button) => button.textContent);
    expect(labels).toEqual(['要点だけ', '具体例を足す', '実行プランにする']);
    // PR #1704 CI: each pill's visible 32px look is the inner span;
    // the button itself is the 44px hit area.
    for (const button of group.querySelectorAll('button')) {
      const label = button.querySelector('.origin-answer-refinement-label');
      expect(label).not.toBeNull();
      expect(label?.textContent).toBe(button.textContent);
    }
  });

  it('styles the action icons as ghost buttons and the pills as border pills, scoped under .origin-answer-actions', () => {
    const iconRule = css.match(/\.origin-answer-actions \.origin-answer-action-icon \{[^}]*\}/)?.[0] ?? '';
    expect(iconRule).toContain('border: 0');
    expect(iconRule).toContain('background: transparent');
    expect(iconRule).toContain('min-width: 44px');
    expect(iconRule).toContain('min-height: 44px');
    // PR #1704 CI: the release gate audits the BUTTON's own height
    // (44px), so the button is a transparent 44px hit area and the
    // 32px pill look lives on the inner label span.
    const pillRule = css.match(/\.origin-answer-actions \.origin-answer-refinements button \{[^}]*\}/)?.[0] ?? '';
    expect(pillRule).toContain('min-height: 44px');
    expect(pillRule).toContain('height: 44px');
    expect(pillRule).toContain('border: 0');
    expect(pillRule).toContain('background: transparent');
    const pillLabelRule = css.match(/\.origin-answer-actions \.origin-answer-refinements button \.origin-answer-refinement-label \{[^}]*\}/)?.[0] ?? '';
    expect(pillLabelRule).toContain('border-radius: var(--radius-full)');
    expect(pillLabelRule).toContain('height: 32px');
    expect(pillLabelRule).toContain('background: transparent');
    expect(pillLabelRule).toContain('font-size: 14px');
    // 旧仕様の名残がないこと：等幅ピル（flex: 1 1 0）と
    // モバイル2列（639px の flex-basis 50%）は除去済み。
    expect(css).not.toContain('.origin-answer-refinements button { flex: 1 1 0;');
    expect(css).not.toContain('flex-basis: calc(50% - 0.25rem)');
    // コードブロックのツールバーは塗りボタンのまま（監査の対象外）。
    expect(css).toContain('.origin-answer-code-toolbar button { min-height: 44px;');
  });
});

describe('read-aloud icon in the actions row (audit 2026-12-05)', () => {
  class FakeUtterance {
    lang = '';
    rate = 1;
    voice: unknown = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(readonly text: string) {}
  }

  const healthFetch = (voiceOutputEnabled: boolean) => vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ status: 'ok', voiceOutputEnabled }),
  })) as unknown as typeof fetch;

  beforeEach(() => {
    vi.stubGlobal('speechSynthesis', {
      speak: vi.fn(), cancel: vi.fn(), getVoices: () => [], addEventListener: () => {}, removeEventListener: () => {},
    });
    vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
  });

  afterEach(async () => {
    voiceSpeech.stop();
    cleanup();
    vi.unstubAllGlobals();
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(false)); });
  });

  it('renders the read-aloud ghost icon in the same row as copy when a message id is given', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const { container } = render(<OriginAnswerMarkdown language="ja" content="回答本文" messageId="m1" />);
    const speak = screen.getByTestId('speak-answer-button-m1');
    expect(speak.className).toContain('origin-answer-action-icon');
    expect(speak.getAttribute('aria-label')).toBe('この回答を読み上げる');
    expect(speak.textContent).toBe('');
    expect(container.querySelector('.origin-answer-actions-row')?.contains(speak)).toBe(true);
    // コピーと同じ行に並ぶ（読み上げが単独ボタンで下に出ない）。
    expect(container.querySelectorAll('.origin-answer-actions-row button')).toHaveLength(2);
  });

  it('shows no read-aloud icon without a message id, or while the voice switch is off', async () => {
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(true)); });
    const withoutId = render(<OriginAnswerMarkdown language="ja" content="回答本文" />);
    expect(withoutId.queryByTestId('speak-answer-button-m1')).toBeNull();
    withoutId.unmount();
    await act(async () => { await refreshVoiceOutputAvailability(healthFetch(false)); });
    const switchedOff = render(<OriginAnswerMarkdown language="ja" content="回答本文" messageId="m1" />);
    expect(switchedOff.queryByTestId('speak-answer-button-m1')).toBeNull();
  });
});
