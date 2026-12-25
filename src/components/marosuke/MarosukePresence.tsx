import { useEffect, useState } from 'react';
import type { OriginCatStateKind } from '../OriginCatState';
import MarosukeCharacter from './MarosukeCharacter';
import {
  loadMarosukeCustomize,
  MAROSUKE_CUSTOMIZE_CHANGED_EVENT,
  type MarosukeCustomize,
} from './marosukeCustomize';
import type { MarosukeActivity } from './marosukeMotion';

/**
 * まろすけ既定表示（2026-12-24 ノリ承認）。
 * 旧猫 OriginCatState の状態11種をまろすけの動きへ写像し、
 * 設定「まろすけの見た目」で保存したカスタマイズを常駐・パネル・
 * おまかせ・ライブパネルの全配置へ反映する。設定変更は同一タブの
 * カスタムイベントと他タブの storage イベントの両方で追従する。
 * ロールバックはこの置換を含む PR の revert 1回（保存形式は不変）。
 */
export const MAROSUKE_ACTIVITY_BY_STATE: Record<OriginCatStateKind, MarosukeActivity> = {
  idle: 'idle',
  thinking: 'thinking',
  searching: 'searching',
  working: 'coding',
  making: 'drawing',
  waiting: 'idle',
  done: 'complete',
  sorry: 'error',
  sleep: 'idle',
  listening: 'listening',
  celebration: 'complete',
};

function readCustomize(): MarosukeCustomize {
  return loadMarosukeCustomize(typeof window === 'undefined' ? null : window.localStorage);
}

export default function MarosukePresence({
  state,
  size,
}: {
  state: OriginCatStateKind;
  size: number;
}) {
  const [customize, setCustomize] = useState<MarosukeCustomize>(readCustomize);
  useEffect(() => {
    const refresh = () => setCustomize(readCustomize());
    window.addEventListener(MAROSUKE_CUSTOMIZE_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(MAROSUKE_CUSTOMIZE_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);
  return (
    <MarosukeCharacter
      customize={customize}
      size={size}
      activity={MAROSUKE_ACTIVITY_BY_STATE[state]}
    />
  );
}
