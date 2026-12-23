import {
  MAROSUKE_NAME,
  marosukeAccentFill,
  marosukeBodyFill,
  type MarosukeCustomize,
} from './marosukeCustomize';
import { MAROSUKE_MOTION, type MarosukeActivity } from './marosukeMotion';
import './MarosukeCharacter.css';

/**
 * 星雫のナビゲーター「まろすけ」SVG（試作）。
 * 画像ファイルに依存せず、色・表情・小物を即時反映する。
 * 小さいサイズでも雫＋星のシルエットが残る形にする。
 */
export default function MarosukeCharacter({
  customize,
  size = 96,
  activity = 'idle',
}: {
  customize: MarosukeCustomize;
  size?: number;
  activity?: MarosukeActivity;
}) {
  const motion = MAROSUKE_MOTION[activity];
  const body = marosukeBodyFill(customize.body);
  const crystal = marosukeAccentFill(customize.crystal);
  const core = marosukeAccentFill(customize.core);
  const dark = customize.body === 'slate';
  const eye = dark ? '#F7F5F0' : '#334155';

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      role="img"
      aria-label={`${MAROSUKE_NAME}（${motion.label}）`}
      className="marosuke-root"
      data-activity={activity}
      style={{
        ['--mk-breath-ms' as string]: `${motion.breathMs}ms`,
        ['--mk-float-ms' as string]: `${motion.floatMs}ms`,
        ['--mk-float-amp' as string]: motion.floatAmp,
        ['--mk-tilt-ms' as string]: `${motion.tiltMs}ms`,
        ['--mk-tilt-deg' as string]: motion.tiltDeg,
        ['--mk-gaze-x' as string]: motion.gazeX,
        ['--mk-gaze-y' as string]: motion.gazeY,
        ['--mk-glow-ms' as string]: `${motion.glowMs || 3600}ms`,
        ['--mk-lag-ms' as string]: `${motion.accessoryLagMs}ms`,
      }}
      data-testid="marosuke-character"
      data-body={customize.body}
      data-expression={customize.expression}
      data-accessory={customize.accessory}
    >
      <defs>
        <linearGradient id="marosuke-body" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={body.fill} />
          <stop offset="100%" stopColor={body.shade} />
        </linearGradient>
      </defs>

      <g className="marosuke-accessory">
      {customize.accessory === 'ring' && (
        <ellipse cx="50" cy="58" rx="42" ry="13" fill="none" stroke={crystal} strokeWidth="2.5" opacity="0.85" transform="rotate(-12 50 58)" />
      )}
      {customize.accessory === 'star-trail' && (
        <path d="M12 78 Q34 92 58 84 T92 62" fill="none" stroke={crystal} strokeWidth="2.5" strokeLinecap="round" strokeDasharray="1 6" />
      )}

      </g>
      <g className="marosuke-float"><g className="marosuke-tilt"><g className="marosuke-breath">
      {/* 雫型の体（頭と体が一体、上部は流れる曲線） */}
      <path
        d="M50 8 C56 20 78 34 78 58 C78 78 66 90 50 90 C34 90 22 78 22 58 C22 36 42 22 50 8 Z"
        fill="url(#marosuke-body)"
        stroke={body.shade}
        strokeWidth="1.5"
      />

      {customize.accessory === 'scarf-light' && (
        <path d="M30 66 Q50 76 70 66 L74 76 Q50 88 26 76 Z" fill={crystal} opacity="0.75" />
      )}

      {/* 額の星結晶（非対称） */}
      <path
        d="M50 18 L53 27 L62 28 L55 33 L57 42 L50 36 L43 42 L45 33 L38 28 L47 27 Z"
        fill={crystal}
        data-testid="marosuke-crystal"
        className="marosuke-glow"
      />

      <g className="marosuke-gaze"><g className="marosuke-blink">
      {/* 表情 */}
      {customize.expression === 'wink' ? (
        <>
          <circle cx="40" cy="54" r="3.2" fill={eye} />
          <path d="M56 54 Q60 51 64 54" fill="none" stroke={eye} strokeWidth="2.4" strokeLinecap="round" />
        </>
      ) : customize.expression === 'calm' ? (
        <>
          <path d="M36 54 Q40 51 44 54" fill="none" stroke={eye} strokeWidth="2.4" strokeLinecap="round" />
          <path d="M56 54 Q60 51 64 54" fill="none" stroke={eye} strokeWidth="2.4" strokeLinecap="round" />
        </>
      ) : (
        <>
          <circle cx="40" cy="54" r={customize.expression === 'eager' ? 3.8 : 3.2} fill={eye} />
          <circle cx="60" cy="54" r={customize.expression === 'eager' ? 3.8 : 3.2} fill={eye} />
          <circle cx="41.2" cy="52.8" r="1" fill="#FFFFFF" />
          <circle cx="61.2" cy="52.8" r="1" fill="#FFFFFF" />
        </>
      )}
      </g>
      <path
        d={customize.expression === 'eager' ? 'M44 64 Q50 70 56 64' : 'M45 64 Q50 68 55 64'}
        fill="none"
        stroke={eye}
        strokeWidth="2.4"
        strokeLinecap="round"
      />

      </g>
      {/* 胸のコア */}
      <circle cx="50" cy="78" r="4.5" fill={core} data-testid="marosuke-core" className="marosuke-core-glow" />
      <circle cx="50" cy="78" r="7.5" fill="none" stroke={core} strokeWidth="1.2" opacity="0.55" />
      </g></g></g>
    </svg>
  );
}
