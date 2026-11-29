import { MapPin } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { OriginLanguage } from '../i18n';
import { cn } from '../utils';

type LocationPermissionState = 'granted' | 'denied' | 'prompt';

const PERMISSION_TEXT: Record<LocationPermissionState, { ja: string; en: string }> = {
  granted: {
    ja: '位置情報の許可：許可されています。',
    en: 'Location permission: allowed.',
  },
  denied: {
    ja: '位置情報の許可：拒否されています。使うには、ブラウザの設定で許可してください。',
    en: 'Location permission: blocked. To use it, allow location in your browser settings.',
  },
  prompt: {
    ja: '位置情報の許可：まだ確認されていません。位置を使う質問のときに、端末が確認します。',
    en: 'Location permission: not asked yet. Your device will ask when a question needs your location.',
  },
};

/**
 * The device's geolocation permission state, read through the
 * Permissions API while the toggle is on (Q13-01, 2026-11-29: the
 * settings screen previously gave no sign whether permission had
 * been granted, refused, or never asked, so an "on but refused"
 * state looked identical to a working one). Read-only: this never
 * requests permission and never acquires a position. Where the
 * Permissions API is unavailable the state stays null and nothing
 * extra is shown.
 */
function useLocationPermissionState(enabled: boolean): LocationPermissionState | null {
  const [state, setState] = useState<LocationPermissionState | null>(null);
  useEffect(() => {
    if (!enabled) {
      setState(null);
      return;
    }
    let cancelled = false;
    let status: PermissionStatus | null = null;
    const onChange = () => {
      if (!cancelled && status) setState(status.state as LocationPermissionState);
    };
    try {
      const permissions = (navigator as { permissions?: Permissions }).permissions;
      if (!permissions || typeof permissions.query !== 'function') return;
      permissions.query({ name: 'geolocation' as PermissionName })
        .then((result) => {
          if (cancelled) return;
          status = result;
          setState(result.state as LocationPermissionState);
          result.addEventListener?.('change', onChange);
        })
        .catch(() => { /* the state stays unknown; nothing extra is shown */ });
    } catch { /* same */ }
    return () => {
      cancelled = true;
      status?.removeEventListener?.('change', onChange);
    };
  }, [enabled]);
  return state;
}

interface Props {
  language: OriginLanguage;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
}

function ToggleSwitch({ checked, onChange, ariaLabel }: { checked: boolean; onChange: (next: boolean) => void; ariaLabel: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={(event) => { event.stopPropagation(); onChange(!checked); }}
      className={cn('relative h-7 w-12 shrink-0 rounded-full border transition', checked ? 'origin-primary-button border-transparent' : 'origin-secondary-button')}
    >
      <span aria-hidden="true" className={cn('absolute top-1/2 h-5 w-5 -translate-y-1/2 rounded-full bg-white shadow', checked ? 'right-1' : 'left-1')} />
    </button>
  );
}

/**
 * "Current location" settings section (location phase 1,
 * owner-approved 2026-11-29).
 *
 * One deliberate opt-in toggle, default OFF — the same posture as
 * the alter-ego switch. While it is off, no code path acquires the
 * device position at all. While it is on, the position is acquired
 * only at the moment a request actually needs it (nearby places,
 * the local weather, directions from here), used for that answer,
 * and never stored — the privacy line under the toggle states this
 * in plain words, and the location modules are built to match it
 * (rounded coordinates, memory-only, server stores nothing).
 * While the toggle is on, the section also shows the device's
 * permission state (allowed / blocked / not asked yet), so an
 * "on but refused" state is visible here instead of surfacing
 * only as a silently location-less answer (Q13-01).
 */
export default function LocationSettings({ language, enabled, onToggle }: Props) {
  const ja = language === 'ja';
  const permissionState = useLocationPermissionState(enabled);
  const heading = ja ? '現在地' : 'Current location';
  const toggleLabel = ja ? '現在地を使う' : 'Use my current location';
  return (
    <section aria-labelledby="location-heading" data-testid="location-section" className="space-y-3 border-t border-[var(--border-default)] pt-5">
      <h3 id="location-heading" className="flex items-center gap-2 text-sm font-bold"><MapPin className="h-4 w-4 text-[var(--accent-primary)]" aria-hidden="true" />{heading}</h3>
      <p className="origin-muted text-[13px] leading-5">
        {ja
          ? '近くの場所や今いる地域の天気、現在地からの行き方を聞いたときに、端末の位置を使って答えます。'
          : 'Answers questions about nearby places, the weather where you are, and directions from here, using this device’s location.'}
      </p>
      <div className="flex min-h-14 items-center justify-between gap-3">
        <span className="text-sm font-semibold">{toggleLabel}</span>
        <ToggleSwitch checked={enabled} ariaLabel={toggleLabel} onChange={onToggle} />
      </div>
      <p className="origin-muted text-[13px] leading-5">
        {ja
          ? '位置は使うときだけ取得し、保存しません。'
          : 'Your location is fetched only when used, and is never saved.'}
      </p>
      {enabled && (
        <p className="origin-muted text-[13px] leading-5">
          {ja
            ? 'オンの間は、位置を使う質問のときに、端末が許可を求めることがあります。'
            : 'While this is on, your device may ask for location permission when a question needs it.'}
        </p>
      )}
      {enabled && permissionState && (
        <p className="origin-muted text-[13px] leading-5" data-testid="location-permission-state">
          {ja ? PERMISSION_TEXT[permissionState].ja : PERMISSION_TEXT[permissionState].en}
        </p>
      )}
    </section>
  );
}
