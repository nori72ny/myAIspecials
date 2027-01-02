import { useEffect, useRef, useState } from 'react';

// オフライン判定（2026-12-25是正）。
//
// 従来は navigator.onLine と online/offline イベントだけが信号で、
// ブラウザ側が「オフライン」と誤って報告する環境（確認用ブラウザ等）
// では、実際に通信できていてもオフライン案内が消えず、送信も
// 送信待ちに止まり続けた。
//
// 是正: navigator がオフラインと言うときだけ、同一オリジンの
// /api/health へ疎通確認する（Service Worker は /api/ を素通しする
// ためキャッシュ応答で誤判定しない）。HTTP応答が返れば（状態コード
// によらず）到達可能＝オンラインとして扱い、案内と送信停止を解除
// する。応答が無いときだけオフラインを維持し、15秒ごとと
// フォーカス復帰時に再確認する。個人情報は送らず、費用は$0。
export const ONLINE_PROBE_URL = '/api/health';
export const ONLINE_PROBE_TIMEOUT_MS = 3000;
export const ONLINE_REPROBE_INTERVAL_MS = 15000;

export type OnlineProbe = () => Promise<boolean>;

export async function probeOnline(
  fetchFn: typeof fetch,
  url: string = ONLINE_PROBE_URL,
  timeoutMs: number = ONLINE_PROBE_TIMEOUT_MS,
): Promise<boolean> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      ...(controller ? { signal: controller.signal } : {}),
    });
    return true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultProbe: OnlineProbe = () =>
  typeof fetch === 'function' ? probeOnline(fetch) : Promise.resolve(false);

export function useIsOffline(probe: OnlineProbe = defaultProbe): boolean {
  const [isOffline, setIsOffline] = useState(
    () => typeof navigator !== 'undefined' && !navigator.onLine,
  );
  const probeRef = useRef(probe);
  probeRef.current = probe;

  useEffect(() => {
    let cancelled = false;
    let generation = 0;
    const check = () => {
      const mine = ++generation;
      void probeRef.current()
        .then((reachable) => {
          if (cancelled || mine !== generation) return;
          if (reachable) setIsOffline(false);
        })
        .catch(() => { /* 疎通確認自体の失敗はオフライン維持 */ });
    };
    const onOffline = () => { setIsOffline(true); check(); };
    const onOnline = () => { generation += 1; setIsOffline(false); };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && typeof navigator !== 'undefined' && !navigator.onLine) check();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisible);
    // 初期状態で navigator がオフラインなら、表示を信じ切らず即確認する。
    if (typeof navigator !== 'undefined' && !navigator.onLine) check();
    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  // オフライン表示中は定期的に再確認し、復帰したら自動で解除する。
  useEffect(() => {
    if (!isOffline) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void probeRef.current()
        .then((reachable) => { if (!cancelled && reachable) setIsOffline(false); })
        .catch(() => { /* 維持 */ });
    }, ONLINE_REPROBE_INTERVAL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [isOffline]);

  return isOffline;
}
