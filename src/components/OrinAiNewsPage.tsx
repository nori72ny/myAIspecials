import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { OriginLanguage } from '../i18n';
import { ORIN_AI_NEWS_DIGEST } from './orinAiNewsDigest';
import { useGestureListOrder } from '../gesture/useGestureListOrder';
import {
  getOrinAiNewsCache,
  orinAiNewsDigestIsFresh,
  orinAiNewsDigestUpdatedText,
  orinAiNewsFetchedAtText,
  orinAiNewsRelativeTime,
  parseOrinAiNewsPayload,
  storeOrinAiNewsCache,
  type OrinAiNewsPayload,
} from './orinAiNews';

/**
 * 「AIニュース」ページ（オーナー指示 2026-11-25 17:14：
 * オリンパネルのタブから左サイドバーの項目＋専用ページへ移設。
 * 設計は ORIN_PANEL_EXPANSION_DESIGN_2026-11-25 §8 を適用）。
 *
 * 2層構成は設計どおり：(1) 週次ダイジェスト（水曜の外部動向
 * ウォッチと一緒に作る同梱データ。デプロイで差し替える静的
 * データで、表示のみ）、(2) 最新の見出しは取得口
 * （GET /api/orin/ai-news、サーバー側の固定クエリのみ・保存
 * なし・個人データなし）から開くたびに取る。開くたびの LLM
 * 要約はしない（枠・捏造・遅延のため）。取得結果はメモリ内
 * だけに持ち、同一セッション30分以内は再利用する。見出し層が
 * 取れない時はその層だけ畳み、ダイジェストは出し続ける。
 *
 * ページとして広く使えるため、要約は行数で切らず全文を出す。
 *
 * 見出し層の状態表示の是正（2026-11-27、診断
 * AI_NEWS_HEADLINES_DIAGNOSIS_2026-11-27 の案B）：取得に時間が
 * かかる時はその旨を出し、上限を超えたら失敗として扱って
 * 「もう一度試す」で取り直せるようにする。「読み込み中のまま
 * 無言」をなくし、遅いと失敗を必ず区別する。
 */
/** 取得が長引いた時に「時間がかかっています」を出すまでの時間。 */
const ORIN_AI_NEWS_SLOW_MS = 10_000;
/** 取得の上限。これを超えたら中断して失敗として扱う。 */
const ORIN_AI_NEWS_FETCH_LIMIT_MS = 30_000;

type NewsState =
  | { kind: 'loading' }
  | { kind: 'ready'; payload: OrinAiNewsPayload }
  | { kind: 'error' };

export default function OrinAiNewsPage({ language }: { language: OriginLanguage }) {
  const ja = language !== 'en';
  const [newsState, setNewsState] = useState<NewsState>({ kind: 'loading' });
  const [slowLoad, setSlowLoad] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const cached = getOrinAiNewsCache(Date.now());
    if (cached) {
      setNewsState({ kind: 'ready', payload: cached });
      return;
    }
    let cancelled = false;
    setNewsState({ kind: 'loading' });
    setSlowLoad(false);
    const controller = new AbortController();
    const slowTimer = setTimeout(() => {
      if (!cancelled) setSlowLoad(true);
    }, ORIN_AI_NEWS_SLOW_MS);
    const limitTimer = setTimeout(() => {
      controller.abort();
    }, ORIN_AI_NEWS_FETCH_LIMIT_MS);
    void fetch('/api/orin/ai-news', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as unknown;
        if (cancelled) return;
        const payload = response.ok ? parseOrinAiNewsPayload(data) : null;
        if (!payload) {
          setNewsState({ kind: 'error' });
          return;
        }
        storeOrinAiNewsCache(payload);
        setNewsState({ kind: 'ready', payload });
      })
      .catch(() => {
        if (!cancelled) setNewsState({ kind: 'error' });
      })
      .finally(() => {
        clearTimeout(slowTimer);
        clearTimeout(limitTimer);
      });
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(slowTimer);
      clearTimeout(limitTimer);
    };
  }, [reloadKey]);

  // Gesture drag-and-drop reorders these lists on this device
  // (data-gesture-target below; Undo restores the prior order).
  const digestOrder = useGestureListOrder('news', ORIN_AI_NEWS_DIGEST.items.map((item) => item.sourceUrl));
  const digestItems = digestOrder
    .map((url) => ORIN_AI_NEWS_DIGEST.items.find((item) => item.sourceUrl === url))
    .filter((item): item is (typeof ORIN_AI_NEWS_DIGEST.items)[number] => Boolean(item));
  const headlineIds = newsState.kind === 'ready'
    ? newsState.payload.items.map((headline) => headline.url ?? headline.title)
    : [];
  const headlineOrder = useGestureListOrder('news-headline', headlineIds);
  const headlineItems = newsState.kind === 'ready' && new Set(headlineIds).size === headlineIds.length
    ? headlineOrder
      .map((id) => newsState.payload.items.find((headline) => (headline.url ?? headline.title) === id))
      .filter((headline): headline is (typeof newsState.payload.items)[number] => Boolean(headline))
    : newsState.kind === 'ready' ? newsState.payload.items : [];
  const digestUpdatedText = orinAiNewsDigestUpdatedText(ORIN_AI_NEWS_DIGEST.updatedAt, ja);
  const fetchedAtText = newsState.kind === 'ready' ? orinAiNewsFetchedAtText(newsState.payload.fetchedAt, ja) : null;
  const now = Date.now();
  // 外部監査 2026-12-11 第2弾の是正：
  // - ダイジェストが更新日から7日を超えたら「今週」と言わない
  //   （同梱の静的データが古いまま「今週」として出続けた）。
  // - リンクの案内文は、実際にリンクのある見出しが届いた時
  //   だけ出す（中継 URL を解決できない見出しが全件の通常時に、
  //   クリックできる約束をしない。Q7-03 の表示方針と一致）。
  const digestFresh = orinAiNewsDigestIsFresh(ORIN_AI_NEWS_DIGEST.updatedAt, now);
  const hasLinkedHeadline = newsState.kind === 'ready'
    && newsState.payload.items.some((headline) => headline.url !== null);
  const introText = ja
    ? `ベンチマーク対象AIの新バージョン・新機能を中心に、最新の見出しと${digestFresh ? '週に一度のまとめ' : '前回のまとめ'}でお伝えします。${hasLinkedHeadline ? 'リンクのある見出しは、出典元でそのまま読めます。' : ''}`
    : `New versions and new features from benchmark AI providers first, in the latest headlines and ${digestFresh ? 'a weekly digest' : 'the previous digest'}.${hasLinkedHeadline ? ' Linked headlines open at their source.' : ''}`;

  return (
    <div data-testid="origin-ai-news-page" className="origin-ai-news-page mx-auto w-full max-w-[var(--content-reading)] px-4 py-6 sm:px-6">
      <h1 className="m-0 text-xl font-bold">{ja ? 'AIの最新情報' : 'The latest in AI'}</h1>
      <p className="origin-muted m-0 mt-2 text-sm leading-[1.7]">
        {introText}
      </p>

      <section className="origin-orin-panel__section">
        <div className="origin-orin-panel__news-head">
          <h2 className="origin-orin-panel__section-title">{ja ? '最新の見出し' : 'Latest headlines'}</h2>
          {fetchedAtText && <span className="origin-orin-panel__row-meta">{fetchedAtText}</span>}
        </div>
        {newsState.kind === 'loading' ? (
          <div data-testid="origin-ai-news-loading" role="status" aria-busy="true" aria-label={ja ? '最新の見出しを読み込んでいます' : 'Loading the latest headlines'} className="origin-orin-panel__news-loading">
            <span aria-hidden="true" className="origin-orin-panel__skeleton-bar" />
            <span aria-hidden="true" className="origin-orin-panel__skeleton-bar" />
            <span aria-hidden="true" className="origin-orin-panel__skeleton-bar" />
            <p className="origin-orin-panel__row-sub">
              {slowLoad
                ? (ja ? '読み込みに時間がかかっています' : 'Taking longer than usual…')
                : (ja ? '読み込んでいます' : 'Loading…')}
            </p>
          </div>
        ) : newsState.kind === 'error' ? (
          <>
            <p data-testid="origin-ai-news-error" className="origin-orin-panel__row-sub">
              {ja ? '最新の見出しを取得できませんでした' : 'Could not load the latest headlines.'}
            </p>
            <button
              type="button"
              data-testid="origin-ai-news-retry" data-gesture-allow="news-retry" data-gesture-action="retry"
              onClick={() => setReloadKey((key) => key + 1)}
              className="origin-secondary-button mt-2 inline-flex min-h-11 items-center px-3 text-sm font-semibold"
            >
              {ja ? 'もう一度試す' : 'Try again'}
            </button>
          </>
        ) : (
          <ul className="origin-orin-panel__rows">
            {headlineItems.map((headline, index) => {
              const relative = orinAiNewsRelativeTime(headline.publishedAt, now, ja);
              // 欠落理由の透明化（再々監査 2026-12-12）：リンクや
              // 日時が無い見出しは、無いことをそのまま小さく出す。
              const missingNote = !headline.url
                ? (ja ? 'リンク未取得' : 'link unavailable')
                : !relative
                  ? (ja ? '日時未取得' : 'date unavailable')
                  : null;
              const row = (
                <>
                  <span className="origin-orin-panel__news-title">{headline.title}</span>
                  <span className="origin-orin-panel__news-meta">
                    {(headline.category === 'new-version' || headline.category === 'new-feature' || headline.category === 'spec-change') && (
                      <strong data-testid="origin-ai-news-category">
                        {headline.category === 'new-version'
                          ? (ja ? '新バージョン' : 'New version')
                          : headline.category === 'spec-change'
                            ? (ja ? '仕様変更' : 'Spec change')
                            : (ja ? '新機能' : 'New feature')}
                        {headline.vendor ? `（${headline.vendor}）` : ''}
                        {' ・ '}
                      </strong>
                    )}
                    {headline.source}
                    {relative && <>{' ・ '}{relative}</>}
                    {missingNote && <>{' ・ '}{missingNote}</>}
                  </span>
                </>
              );
              return (
                <li key={`${headline.title}-${index}`}>
                  {headline.url ? (
                    <a href={headline.url} target="_blank" rel="noopener noreferrer" data-gesture-target={`news-headline:${headline.url}`} data-gesture-safety="deny" data-gesture-action="navigate" className="origin-orin-panel__news-row">
                      {row}
                    </a>
                  ) : (
                    // Q7-03: 記事 URL へ解決できなかった見出しは
                    // リンクにしない（中継ページを記事と偽らない）。
                    <div className="origin-orin-panel__news-row">
                      {row}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className="origin-orin-panel__section">
        <h2 className="origin-orin-panel__section-title">
          {digestFresh
            ? (ja ? '今週のまとめ' : 'This week in AI')
            // 日次巡回 2026-12-21：鮮度切れのまとめは「前回のまとめ」と
            // 名乗り、見出し自体で当日の内容でないことを示す。
            : (ja ? '前回のまとめ' : 'Previous digest')}
        </h2>
        {!digestFresh && (
          <p data-testid="origin-ai-news-digest-stale" role="status" className="origin-orin-panel__row-sub">
            {ja
              ? 'このまとめは更新が止まっています。新しい情報は上の「最新の見出し」をご覧ください。'
              : 'This digest has not been updated recently. See the latest headlines above for newer information.'}
          </p>
        )}
        <ul className="origin-orin-panel__rows">
          {digestItems.map((item) => (
            <li key={item.sourceUrl}>
              <a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" data-gesture-target={`news:${item.sourceUrl}`} data-gesture-safety="deny" data-gesture-action="navigate" className="origin-orin-panel__news-row">
                <span className="origin-orin-panel__news-title">{ja ? item.title.ja : item.title.en}</span>
                <span className="origin-orin-panel__news-summary origin-ai-news-page__summary">{ja ? item.summary.ja : item.summary.en}</span>
                <span className="origin-orin-panel__news-source">
                  {item.sourceName}
                  <ExternalLink aria-hidden="true" size={12} />
                </span>
              </a>
            </li>
          ))}
        </ul>
        {digestUpdatedText && <p className="origin-orin-panel__news-updated">{digestUpdatedText}</p>}
      </section>

    </div>
  );
}
