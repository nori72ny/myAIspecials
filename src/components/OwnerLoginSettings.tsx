import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';

// 本物認証 S5（2026-12-25）：設定「連携・安全」のログイン節。
// 影配線（既定OFF）の間も節と理由を常時表示し、無言失敗にしない。
// パスフレーズは送信後に即消去し、保存・表示しない。
type OwnerAuthState =
  | { kind: 'loading' }
  | { kind: 'disabled' }
  | { kind: 'unauthenticated' }
  | { kind: 'authenticated'; expiresAt?: number; absoluteExpiresAt?: number; csrfToken?: string }
  | { kind: 'error'; message: string };

async function readPayload(response: Response): Promise<Record<string, unknown>> {
  try {
    const payload: unknown = await response.json();
    return payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  } catch { return {}; }
}

export default function OwnerLoginSettings({ language }: { language: 'ja' | 'en' }) {
  const ja = language === 'ja';
  const [state, setState] = useState<OwnerAuthState>({ kind: 'loading' });
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const refresh = useCallback(async () => {
    try {
      const response = await fetch('/api/owner/session/status', { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
      const payload = await readPayload(response);
      if (response.status === 503) { setState({ kind: 'disabled' }); return; }
      if (!response.ok) { setState({ kind: 'error', message: ja ? 'ログイン状態を確認できませんでした。' : 'Could not check sign-in status.' }); return; }
      setState(payload.authenticated === true
        ? { kind: 'authenticated', expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined, absoluteExpiresAt: typeof payload.absoluteExpiresAt === 'number' ? payload.absoluteExpiresAt : undefined, csrfToken: typeof payload.csrfToken === 'string' ? payload.csrfToken : undefined }
        : { kind: 'unauthenticated' });
    } catch {
      setState({ kind: 'error', message: ja ? 'ログイン状態を確認できませんでした。通信を確認してください。' : 'Could not check sign-in status. Check your connection.' });
    }
  }, [ja]);

  useEffect(() => { void refresh(); }, [refresh]);

  const login = async () => {
    if (!passphrase || busy) return;
    setBusy(true); setNotice('');
    try {
      const response = await fetch('/api/owner/session/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin', cache: 'no-store',
        body: JSON.stringify({ passphrase }),
      });
      const payload = await readPayload(response);
      setPassphrase('');
      if (response.status === 503) { setState({ kind: 'disabled' }); return; }
      if (response.status === 401) { setNotice(ja ? 'パスフレーズが違います。' : 'Incorrect passphrase.'); setState({ kind: 'unauthenticated' }); return; }
      if (response.status === 403) { setNotice(ja ? 'この画面からはログインできません。ORIGINの画面を開き直してください。' : 'Sign-in is not allowed from this page. Reopen ORIGIN and try again.'); return; }
      if (response.status === 429) { setNotice(ja ? '試行が多すぎます。少し待ってからもう一度お試しください。' : 'Too many attempts. Wait a moment and try again.'); return; }
      if (!response.ok || payload.authenticated !== true) { setNotice(ja ? 'ログインできませんでした。' : 'Sign-in failed.'); return; }
      setState({ kind: 'authenticated', expiresAt: typeof payload.expiresAt === 'number' ? payload.expiresAt : undefined, absoluteExpiresAt: typeof payload.absoluteExpiresAt === 'number' ? payload.absoluteExpiresAt : undefined, csrfToken: typeof payload.csrfToken === 'string' ? payload.csrfToken : undefined });
      setNotice(ja ? 'ログインしました。' : 'Signed in.');
    } catch {
      setPassphrase('');
      setNotice(ja ? 'ログインできませんでした。通信を確認してください。' : 'Sign-in failed. Check your connection.');
    } finally { setBusy(false); }
  };

  const logout = async () => {
    if (busy) return;
    setBusy(true); setNotice('');
    try {
      const csrfToken = state.kind === 'authenticated' ? state.csrfToken : undefined;
      const response = await fetch('/api/owner/session/logout', { method: 'POST', headers: { Accept: 'application/json', ...(csrfToken ? { 'x-origin-csrf': csrfToken } : {}) }, credentials: 'same-origin', cache: 'no-store' });
      if (response.status === 503) { setState({ kind: 'disabled' }); return; }
      if (response.status === 401) { setState({ kind: 'unauthenticated' }); setNotice(ja ? 'すでにログアウトしています。' : 'Already signed out.'); return; }
      if (!response.ok) { setNotice(ja ? 'ログアウトできませんでした。' : 'Sign-out failed.'); return; }
      setState({ kind: 'unauthenticated' });
      setNotice(ja ? 'ログアウトしました。' : 'Signed out.');
    } catch {
      setNotice(ja ? 'ログアウトできませんでした。通信を確認してください。' : 'Sign-out failed. Check your connection.');
    } finally { setBusy(false); }
  };

  return (
    <section aria-labelledby="owner-login-heading" className="space-y-3 border-t border-[var(--border-default)] pt-5">
      <h3 id="owner-login-heading" className="flex items-center gap-2 text-sm font-bold">
        <ShieldCheck className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />
        {ja ? '本人ログイン' : 'Owner sign-in'}
      </h3>
      <p className="origin-muted text-[13px] leading-5">
        {ja
          ? 'このORIGINの本人確認です。パスフレーズは保存されず、ログイン状態はこの端末のブラウザにだけ保持されます（最長7日、30日で必ず再ログイン）。'
          : 'Owner verification for this ORIGIN. The passphrase is never saved; sign-in is kept only in this browser (up to 7 days, re-sign-in required after 30 days).'}
      </p>
      {state.kind === 'loading' && <p role="status" className="origin-muted text-sm">{ja ? 'ログイン状態を確認しています…' : 'Checking sign-in status…'}</p>}
      {state.kind === 'disabled' && (
        <p role="status" className="origin-muted text-sm leading-5">
          {ja ? '本人ログインは現在有効になっていません。有効化されると、ここからログインできるようになります。' : 'Owner sign-in is not enabled yet. Once enabled, you can sign in here.'}
        </p>
      )}
      {state.kind === 'error' && (
        <div className="space-y-2">
          <p role="status" className="text-sm text-[var(--danger)]">{state.message}</p>
          <button type="button" onClick={() => void refresh()} className="origin-secondary-button min-h-11 rounded-xl px-3 text-sm font-semibold">{ja ? 'もう一度確認する' : 'Check again'}</button>
        </div>
      )}
      {state.kind === 'unauthenticated' && (
        <div className="space-y-2">
          <p role="status" className="origin-muted text-sm">{ja ? '現在ログインしていません。' : 'You are not signed in.'}</p>
          <div>
            <label htmlFor="settings-owner-passphrase" className="text-[13px] font-semibold">{ja ? 'パスフレーズ' : 'Passphrase'}</label>
            <input
              id="settings-owner-passphrase" type="password" autoComplete="current-password" value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void login(); } }}
              className="mt-1 min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-transparent px-3 text-sm"
            />
          </div>
          <button type="button" disabled={!passphrase || busy} onClick={() => void login()} className="origin-primary-button min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50">
            {busy ? (ja ? 'ログインしています…' : 'Signing in…') : (ja ? 'ログインする' : 'Sign in')}
          </button>
          <p className="origin-muted text-[13px] leading-5">
            {ja
              ? 'パスフレーズを忘れた場合、この画面からは復旧できません（本人以外が再発行できないためです）。再発行はサーバー設定の管理者が新しいパスフレーズのハッシュへ差し替える形で行います。なお現在の影配線の間は、ログインしなくても通常の利用に影響はありません。'
              : 'If you forget the passphrase, it cannot be recovered from this screen. Reissue is done by the server administrator replacing the stored hash. During the current shadow phase, normal use is unaffected without signing in.'}
          </p>
        </div>
      )}
      {state.kind === 'authenticated' && (
        <div className="space-y-2">
          <p role="status" className="text-sm font-semibold">
            {ja ? 'ログイン中です。' : 'You are signed in.'}
            {state.expiresAt ? ` ${ja ? '有効期限' : 'Expires'}: ${new Date(state.expiresAt).toLocaleString(ja ? 'ja-JP' : 'en-US')}` : ''}
            {state.absoluteExpiresAt ? `（${ja ? '再ログイン期限' : 'Re-sign-in by'}: ${new Date(state.absoluteExpiresAt).toLocaleString(ja ? 'ja-JP' : 'en-US')}）` : ''}
          </p>
          <button type="button" disabled={busy} onClick={() => void logout()} className="origin-secondary-button min-h-11 rounded-xl px-4 text-sm font-semibold disabled:opacity-50">
            {busy ? (ja ? 'ログアウトしています…' : 'Signing out…') : (ja ? 'ログアウトする' : 'Sign out')}
          </button>
        </div>
      )}
      {notice && <p role="status" aria-live="polite" className="origin-muted text-sm">{notice}</p>}
    </section>
  );
}
