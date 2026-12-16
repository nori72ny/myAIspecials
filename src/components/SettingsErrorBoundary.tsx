import { Component, type ErrorInfo, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  /** Called when the fallback's close button is used, so the owner can
      also clear its own "settings open" state. */
  onClose?: () => void;
  /** When this value changes, a latched error is cleared. The owner
      passes the settings open flag, so closing and reopening settings
      retries the real modal instead of trapping the user on the
      fallback overlay (external inspection P0, 2026-12-16: the
      fallback had no exit but a full reload and stayed up even after
      settings were closed, reading as a blank white screen). */
  resetKey?: unknown;
};
type State = { hasError: boolean };

/** Settings must never take down the surrounding chat tree. */
export default class SettingsErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Fail closed: do not expose internal exception details.
  }

  componentDidUpdate(prevProps: Props): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  private handleClose = (): void => {
    this.setState({ hasError: false });
    this.props.onClose?.();
  };

  render(): ReactNode {
    if (!this.state.hasError) return this.props.children;
    return (
      <div role="dialog" aria-modal="true" aria-labelledby="settings-fallback-title" className="origin-dialog-overlay fixed inset-0 z-[60] flex items-center justify-center p-4">
        <div className="origin-surface w-full max-w-md rounded-2xl border p-5 shadow-xl">
          <h2 id="settings-fallback-title" className="text-base font-bold">設定を簡易表示しています</h2>
          <p className="origin-muted mt-2 text-sm leading-6">設定の一部を読み込めなかったため、標準の設定で表示しています。閉じてから開き直すか、ページを読み直してください。直らない場合は、ブラウザーのサイトデータを確認してください。</p>
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" data-testid="settings-fallback-close" className="origin-secondary-button min-h-11 flex-[1_1_auto] rounded-xl px-4 text-sm font-semibold" onClick={this.handleClose}>閉じる</button>
            <button type="button" className="origin-primary-button min-h-11 flex-[1_1_auto] rounded-xl px-4 text-sm font-semibold" onClick={() => window.location.reload()}>再読み込み</button>
          </div>
        </div>
      </div>
    );
  }
}
