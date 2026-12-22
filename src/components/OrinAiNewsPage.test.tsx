import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import OrinAiNewsPage from './OrinAiNewsPage';
import { clearOrinAiNewsCache } from './orinAiNews';

function stubFetch(handler: (url: string) => Response) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => handler(String(input))));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearOrinAiNewsCache();
});

/** 同梱ダイジェスト（updatedAt 2026-11-25）が「今週」と言える日時に固定する。 */
function pinDigestFreshNow() {
  vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 10, 28, 12, 0, 0).getTime());
}

describe('OrinAiNewsPage (expansion design §8, moved to a sidebar page 2026-11-25)', () => {
  it('shows the weekly digest and live headlines', async () => {
    pinDigestFreshNow();
    stubFetch((url) => {
      if (url.includes('/api/orin/ai-news')) {
        return new Response(JSON.stringify({
          ok: true,
          fetchedAt: new Date().toISOString(),
          items: [{ title: 'テスト見出し', url: 'https://example.com/news', source: 'example.com', publishedAt: new Date().toISOString() }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render(<OrinAiNewsPage language="ja" />);
    const page = screen.getByTestId('origin-ai-news-page');
    // ページ見出しは「AIの最新情報」、第1層は週次ダイジェスト
    expect(page.textContent).toContain('AIの最新情報');
    expect(page.textContent).toContain('今週のまとめ');
    expect(page.textContent).toContain('11月25日更新');
    // 第2層の見出し（出典ドメイン＋相対時刻つき）
    expect(await within(page).findByText('テスト見出し')).toBeTruthy();
    expect(page.textContent).toContain('example.com');
    expect(page.textContent).toContain('たった今');
  });

  it('renders an unresolved headline without a link and a resolved one with a link (Q7-03)', async () => {
    stubFetch((url) => {
      if (url.includes('/api/orin/ai-news')) {
        return new Response(JSON.stringify({
          ok: true,
          fetchedAt: new Date().toISOString(),
          items: [
            { title: 'リンクあり見出し', url: 'https://example.com/news', source: 'example.com', publishedAt: new Date().toISOString() },
            { title: 'リンクなし見出し', url: null, source: 'ITmedia', publishedAt: new Date().toISOString() },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render(<OrinAiNewsPage language="ja" />);
    const page = screen.getByTestId('origin-ai-news-page');
    const linked = await within(page).findByText('リンクあり見出し');
    expect(linked.closest('a')?.getAttribute('href')).toBe('https://example.com/news');
    const unlinked = await within(page).findByText('リンクなし見出し');
    expect(unlinked.closest('a')).toBeNull();
    expect(page.textContent).toContain('ITmedia');
    expect(page.textContent).toContain('リンクのある見出しは、出典元でそのまま読めます。');
  });

  it('keeps the digest visible when the live headlines cannot be loaded', async () => {
    pinDigestFreshNow();
    stubFetch((url) => {
      if (url.includes('/api/orin/ai-news')) {
        return new Response(JSON.stringify({ ok: false }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render(<OrinAiNewsPage language="ja" />);
    expect(await screen.findByTestId('origin-ai-news-error')).toBeTruthy();
    expect(screen.getByTestId('origin-ai-news-error').textContent).toBe('最新の見出しを取得できませんでした');
    expect(screen.getByTestId('origin-ai-news-page').textContent).toContain('今週のまとめ');
  });

  it('relabels a stale digest and drops the weekly claim (external audit 2026-12-11)', async () => {
    // updatedAt 2026-11-25 から15日後。古い同梱データを「今週」
    // と言わず、固定の解説として出す（項目自体は残す）。
    vi.spyOn(Date, 'now').mockReturnValue(new Date(2026, 11, 10, 12, 0, 0).getTime());
    stubFetch((url) => {
      if (url.includes('/api/orin/ai-news')) {
        return new Response(JSON.stringify({
          ok: true,
          fetchedAt: new Date().toISOString(),
          items: [{ title: 'テスト見出し', url: null, source: 'ITmedia', publishedAt: new Date().toISOString() }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render(<OrinAiNewsPage language="ja" />);
    const page = screen.getByTestId('origin-ai-news-page');
    expect(await within(page).findByText('テスト見出し')).toBeTruthy();
    // 日次巡回 2026-12-21：鮮度切れは「前回のまとめ」と名乗り、
    // 年つき更新日で当日の内容でないことを示す。
    expect(page.textContent).toContain('前回のまとめ');
    expect(page.textContent).toContain('2026年11月25日更新');
    expect(page.textContent).not.toContain('主要トピックのまとめ');
    // 更新停止の注意は古い項目を読む前に目に入る位置（見出し直下）。
    const staleNote = screen.getByTestId('origin-ai-news-digest-stale');
    // 2026-12-23方針：最新の見出しが前回のまとめより前に出る。
    const latestHeading = within(page).getByText('最新の見出し');
    expect(latestHeading.compareDocumentPosition(staleNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.textContent).not.toContain('今週のまとめ');
    expect(page.textContent).not.toContain('週に一度のまとめ');
    expect(page.textContent).toContain('11月25日更新');
    // 古いままであることを明示し、最新の見出しへ誘導する
    // （プレビュー残課題 2026-12-16：11月25日更新が古いまま
    // 「今日のまとめ」のように見えた）。
    expect(screen.getByTestId('origin-ai-news-digest-stale').textContent).toContain('更新が止まっています');
  });

  it('does not promise linked headlines when every url is null (external audit 2026-12-11)', async () => {
    pinDigestFreshNow();
    stubFetch((url) => {
      if (url.includes('/api/orin/ai-news')) {
        return new Response(JSON.stringify({
          ok: true,
          fetchedAt: new Date().toISOString(),
          items: [
            { title: '見出しA', url: null, source: 'ITmedia', publishedAt: new Date().toISOString() },
            { title: '見出しB', url: null, source: 'Impress Watch', publishedAt: new Date().toISOString() },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    render(<OrinAiNewsPage language="ja" />);
    const page = screen.getByTestId('origin-ai-news-page');
    expect(await within(page).findByText('見出しA')).toBeTruthy();
    expect(page.textContent).not.toContain('リンクのある見出しは、出典元でそのまま読めます。');
  });

  it('lets the reader retry from the error state and then shows the headlines', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ ok: false }), { status: 502, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        ok: true,
        fetchedAt: new Date().toISOString(),
        items: [{ title: 'テスト見出し', url: 'https://example.com/news', source: 'example.com', publishedAt: new Date().toISOString() }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    render(<OrinAiNewsPage language="ja" />);
    expect(await screen.findByTestId('origin-ai-news-error')).toBeTruthy();
    const retryButton = screen.getByTestId('origin-ai-news-retry');
    expect(retryButton.textContent).toBe('もう一度試す');
    fireEvent.click(retryButton);
    expect(await screen.findByText('テスト見出し')).toBeTruthy();
    expect(calls).toBe(2);
  });

  it('says the load is taking a while, then gives up at the limit and offers a retry', async () => {
    vi.useFakeTimers();
    try {
      // 応答が返らず、中断（abort）された時だけ失敗する取得。
      vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
      })));
      render(<OrinAiNewsPage language="ja" />);
      expect(screen.getByTestId('origin-ai-news-loading').textContent).toContain('読み込んでいます');
      // 10秒を超えたら、読み込み中である旨に加えて時間がかかって
      // いることを知らせる。
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
      expect(screen.getByTestId('origin-ai-news-loading').textContent).toContain('読み込みに時間がかかっています');
      // 上限（30秒）を超えたら失敗として扱い、再試行できるように
      // する（読み込み中のまま無言にしない）。
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(screen.getByTestId('origin-ai-news-error')).toBeTruthy();
      expect(screen.getByTestId('origin-ai-news-retry')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('OrinAiNewsPage category badge (2026-12-23)', () => {
  it('shows new-version badge with vendor', async () => {
    stubFetch(() => new Response(JSON.stringify({
      ok: true,
      fetchedAt: new Date().toISOString(),
      items: [{ title: 'Gemini 5を発表', url: 'https://example.com/n', source: 'ITmedia', category: 'new-version', vendor: 'Google / Gemini', publishedAt: new Date().toISOString() }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    render(<OrinAiNewsPage language="ja" />);
    expect(await screen.findByTestId('origin-ai-news-category')).toBeTruthy();
    expect(screen.getByTestId('origin-ai-news-category').textContent).toContain('新バージョン');
    expect(screen.getByTestId('origin-ai-news-category').textContent).toContain('Google / Gemini');
  });
});
