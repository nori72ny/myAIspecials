import { MapPin } from 'lucide-react';
import type { OriginLanguage } from '../i18n';
import { cn } from '../utils';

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
 */
export default function LocationSettings({ language, enabled, onToggle }: Props) {
  const ja = language === 'ja';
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
    </section>
  );
}
