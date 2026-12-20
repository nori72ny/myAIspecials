import { useEffect, useState } from 'react';
import {
  gestureGuideHeadline,
  gestureGuideItems,
  gestureGuideSummary,
  loadGuideDensity,
  saveGuideDensity,
  visibleGuideItems,
  type GestureGuideContext,
  type GestureGuideDensity,
  type GestureGuideItem,
  type GestureGuideItemId,
} from '../gesture/gestureGuide';
import './GestureGuide.css';

/**
 * Always-on guide shown for the whole time gesture mode is ON.
 * Bottom-centre glass bar above the composer. Density is the
 * user's choice (ChatGPT advice 2026-12-16): standard shows the
 * context-relevant few plus an "n/6" summary, expanded shows all
 * six with their conditions, compact is a small pill that still
 * carries the headline so pause/hand-loss is never hidden.
 * Folding the guide never stops gesture mode. It never intercepts
 * the gesture pointer except its own density buttons, which are
 * touch/mouse only and excluded from gesture targeting.
 */
function GuideIcon({ id }: { id: GestureGuideItem['id'] }) {
  const common = {
    width: 20,
    height: 20,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  switch (id) {
    case 'point': // index finger up
      return (
        <svg {...common}>
          <path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11" />
          <path d="M12 10V4.5a1.5 1.5 0 0 1 3 0V11" />
          <path d="M15 11V7a1.5 1.5 0 0 1 3 0v6a7 7 0 0 1-7 7h-.6a7 7 0 0 1-5.5-2.7L3.4 13a1.6 1.6 0 0 1 2.6-1.7L7.5 13V7" />
        </svg>
      );
    case 'press': // pinch: two fingertips meeting
      return (
        <svg {...common}>
          <circle cx="12" cy="10" r="2.4" />
          <path d="M12 4v3.2M12 12.8V16M6.5 6.5l2.2 2.2M17.5 6.5l-2.2 2.2" />
          <path d="M5 20h14" />
        </svg>
      );
    case 'grab': // hold and move
      return (
        <svg {...common}>
          <rect x="7" y="7" width="10" height="10" rx="2.5" />
          <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3" />
        </svg>
      );
    case 'zoom': // two hands apart
      return (
        <svg {...common}>
          <path d="M9 9L4 4M4 8V4h4" />
          <path d="M15 15l5 5M20 16v4h-4" />
          <circle cx="12" cy="12" r="2.2" />
        </svg>
      );
    case 'swipe': // horizontal sweep
      return (
        <svg {...common}>
          <path d="M4 12h13M13 6l6 6-6 6" />
          <path d="M4 6v12" opacity="0.45" />
        </svg>
      );
    case 'stop': // fist / pause
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M9.5 8.5v7M14.5 8.5v7" />
        </svg>
      );
  }
}

export default function GestureGuide({
  context,
  performing,
}: {
  context: GestureGuideContext;
  performing?: GestureGuideItemId;
}) {
  const [density, setDensity] = useState<GestureGuideDensity>(() =>
    typeof window === 'undefined' ? 'standard' : loadGuideDensity(window.localStorage),
  );
  const [standardCount, setStandardCount] = useState(3);
  useEffect(() => {
    const update = () => setStandardCount(window.innerWidth >= 641 ? 4 : 3);
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const items = gestureGuideItems(context, performing);
  const visible = visibleGuideItems(items, density, standardCount, context);
  const choose = (next: GestureGuideDensity) => {
    setDensity(next);
    saveGuideDensity(window.localStorage, next);
  };
  return (
    <section
      className={`origin-gesture-guide is-${density}`}
      aria-label="ジェスチャーでできること"
    >
      <div className="origin-gesture-guide__head">
        <span className="origin-gesture-guide__dot" aria-hidden="true" />
        <p className="origin-gesture-guide__headline" role="status">
          {density === 'compact' ? `ジェスチャーON — ${gestureGuideHeadline(context)}` : gestureGuideHeadline(context)}
        </p>
        {density !== 'compact' && (
          <span className="origin-gesture-guide__summary">{gestureGuideSummary(items)}</span>
        )}
        <div className="origin-gesture-guide__controls">
          {density === 'standard' && (
            <button type="button" className="origin-gesture-guide__toggle" data-gesture-exclude="guide-toggle" aria-expanded={false} onClick={() => choose('expanded')}>
              すべて見る
            </button>
          )}
          {density === 'expanded' && (
            <button type="button" className="origin-gesture-guide__toggle" data-gesture-exclude="guide-toggle" aria-expanded={true} onClick={() => choose('standard')}>
              {standardCount}件に戻す
            </button>
          )}
          {density !== 'compact' ? (
            <button type="button" className="origin-gesture-guide__toggle" data-gesture-exclude="guide-toggle" aria-label="ガイドを小さくする（ジェスチャーは止まりません）" onClick={() => choose('compact')}>
              小さく
            </button>
          ) : (
            <button type="button" className="origin-gesture-guide__toggle" data-gesture-exclude="guide-toggle" aria-expanded={false} aria-label="できることを開く" onClick={() => choose('standard')}>
              開く
            </button>
          )}
        </div>
      </div>
      {visible.length > 0 && (
        <ul className="origin-gesture-guide__items">
          {visible.map((item) => (
            <li
              key={item.id}
              className={`origin-gesture-guide__item is-${item.state}`}
              aria-label={`${item.what}。${item.how}。${item.statusLabel}${item.condition ? `。${item.condition}` : ''}`}
            >
              <GuideIcon id={item.id} />
              <span className="origin-gesture-guide__what">{item.what}</span>
              <span className="origin-gesture-guide__how">{item.how}</span>
              <span className="origin-gesture-guide__status">{item.statusLabel}</span>
              {density === 'expanded' && item.condition && (
                <span className="origin-gesture-guide__condition">{item.condition}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
