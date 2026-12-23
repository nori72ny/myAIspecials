/**
 * まろすけの作業状態と動きの正本（試作）。
 * 既存の作業状態（生成中・描画中・聞き取り・停止など）から
 * この状態へ写像して渡す。動き自体は CSS transform/opacity のみで、
 * レイアウトを動かさず性能劣化を避ける。
 */
export type MarosukeActivity =
  | 'idle' | 'listening' | 'thinking' | 'searching' | 'coding'
  | 'drawing' | 'document' | 'complete' | 'error' | 'emergency-stop';

export interface MarosukeMotionParams {
  label: string;
  /** 呼吸（体のわずかな伸縮）の周期ms */
  breathMs: number;
  /** 浮遊の上下幅px（SVG座標系） */
  floatAmp: number;
  floatMs: number;
  /** 傾きの振幅deg */
  tiltDeg: number;
  tiltMs: number;
  /** 視線の向き -1..1 */
  gazeX: number;
  gazeY: number;
  /** 星結晶・コアの光の周期ms（0=点滅なし） */
  glowMs: number;
  /** 小物の追従遅れms（二次運動） */
  accessoryLagMs: number;
  /** 動きを止める（緊急停止） */
  frozen: boolean;
}

export const MAROSUKE_MOTION: Record<MarosukeActivity, MarosukeMotionParams> = {
  idle:            { label: '待機中',     breathMs: 3600, floatAmp: 1.6, floatMs: 4200, tiltDeg: 1.2, tiltMs: 5200, gazeX: 0,    gazeY: 0,    glowMs: 3600, accessoryLagMs: 180, frozen: false },
  listening:       { label: '聞いています', breathMs: 2600, floatAmp: 1.0, floatMs: 3000, tiltDeg: 3.5, tiltMs: 2600, gazeX: 0.6,  gazeY: 0.1,  glowMs: 1200, accessoryLagMs: 120, frozen: false },
  thinking:        { label: '考えています', breathMs: 3000, floatAmp: 0.8, floatMs: 3600, tiltDeg: 4.0, tiltMs: 3400, gazeX: -0.5, gazeY: -0.7, glowMs: 1800, accessoryLagMs: 220, frozen: false },
  searching:       { label: '調べています', breathMs: 2400, floatAmp: 1.2, floatMs: 2800, tiltDeg: 2.5, tiltMs: 2200, gazeX: 0.9,  gazeY: -0.2, glowMs: 900,  accessoryLagMs: 140, frozen: false },
  coding:          { label: 'コードを作っています', breathMs: 1800, floatAmp: 0.7, floatMs: 1600, tiltDeg: 1.8, tiltMs: 1400, gazeX: 0.2, gazeY: 0.6, glowMs: 700, accessoryLagMs: 90, frozen: false },
  drawing:         { label: '絵を描いています', breathMs: 2800, floatAmp: 2.2, floatMs: 3200, tiltDeg: 5.0, tiltMs: 3000, gazeX: -0.3, gazeY: 0.4, glowMs: 1400, accessoryLagMs: 260, frozen: false },
  document:        { label: '資料を作っています', breathMs: 2600, floatAmp: 1.0, floatMs: 3000, tiltDeg: 2.0, tiltMs: 2000, gazeX: 0.1, gazeY: 0.5, glowMs: 1100, accessoryLagMs: 160, frozen: false },
  complete:        { label: '完了しました', breathMs: 2200, floatAmp: 2.6, floatMs: 900,  tiltDeg: 2.0, tiltMs: 900,  gazeX: 0,    gazeY: -0.2, glowMs: 600,  accessoryLagMs: 200, frozen: false },
  error:           { label: 'うまくいきませんでした', breathMs: 4200, floatAmp: 0.5, floatMs: 4600, tiltDeg: 3.0, tiltMs: 4200, gazeX: 0, gazeY: 0.8, glowMs: 0, accessoryLagMs: 300, frozen: false },
  'emergency-stop':{ label: '緊急停止中', breathMs: 0, floatAmp: 0, floatMs: 0, tiltDeg: 0, tiltMs: 0, gazeX: 0, gazeY: 0.3, glowMs: 0, accessoryLagMs: 0, frozen: true },
};

/** 既存画面の作業信号から状態を決める。優先順位は安全側（停止＞エラー＞作業＞聞き取り＞待機）。 */
export function resolveMarosukeActivity(signals: {
  emergencyStopped?: boolean;
  error?: boolean;
  drawing?: boolean;
  coding?: boolean;
  document?: boolean;
  searching?: boolean;
  thinking?: boolean;
  listening?: boolean;
  justCompleted?: boolean;
}): MarosukeActivity {
  if (signals.emergencyStopped) return 'emergency-stop';
  if (signals.error) return 'error';
  if (signals.drawing) return 'drawing';
  if (signals.coding) return 'coding';
  if (signals.document) return 'document';
  if (signals.searching) return 'searching';
  if (signals.thinking) return 'thinking';
  if (signals.listening) return 'listening';
  if (signals.justCompleted) return 'complete';
  return 'idle';
}
