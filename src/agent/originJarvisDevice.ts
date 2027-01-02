// JARVIS統一コアの端末判定（配線スライス 2026-12-21）。
// 置き換え対象: OriginJarvisPreview.tsx の `device: 'pc'` 固定。
// 固定のままだと iPad / Android で開いても PC の能力（click 等）が
// 統一コアへ渡る。dry-run の間は実害がないが、実注入配線の日に
// そのまま危険になるため、実注入より前に実端末判定へ配線する。
//
// 原則: 不明・矛盾・未対応は device=null で fail-closed（統一コアを
// 生成しない）。UA は詐称可能なので、これは信頼境界ではない。
// 能力の上限を下げる方向にだけ使い、承認・停止の規律は統一コア側が
// 従来どおり持つ。相棒アプリ配線時は端末申告の真正性確認が別途必要。
// 費用$0・外部送信なし・保存なし（判定結果は画面表示のみ）。

export type JarvisDevice = 'pc' | 'android' | 'ipad';

export type JarvisDeviceResolution = {
  device: JarvisDevice | null;
  /** 機械可読の理由コード（個人情報を含まない）。 */
  reason: string;
  /** 画面表示用。何ができて何ができないかを一文で。 */
  capabilityLabel: string;
};

export type JarvisDeviceSignals = {
  userAgent?: string | null;
  platform?: string | null;
  maxTouchPoints?: number | null;
};

const LABELS: Record<JarvisDevice, string> = {
  pc: 'この端末はPCとして判定しました。危険な操作は画面承認なしに進みません。',
  android: 'この端末はAndroidとして判定しました。コード実行はできません。危険な操作は画面承認なしに進みません。',
  ipad: 'この端末はiPadとして判定しました。移動と読み取りのみで、他のアプリの操作（クリック等）はできません。',
};

function blocked(reason: string): JarvisDeviceResolution {
  return {
    device: null,
    reason,
    capabilityLabel: '端末を判定できないため、統一コアを開始しません。PC・Android・iPadのブラウザで開き直してください。',
  };
}

function resolved(device: JarvisDevice, reason: string): JarvisDeviceResolution {
  return { device, reason, capabilityLabel: LABELS[device] };
}

/**
 * 端末信号から統一コアへ渡す device を決める純粋関数。
 * 判定順は「能力が低い方を先に確定させる」: iPad / Android の
 * 明示信号があるのに PC へ落とす経路を作らない。
 */
export function resolveJarvisDevice(signals: JarvisDeviceSignals): JarvisDeviceResolution {
  const ua = typeof signals.userAgent === 'string' ? signals.userAgent : '';
  const platform = typeof signals.platform === 'string' ? signals.platform : '';
  const touch = typeof signals.maxTouchPoints === 'number' && Number.isFinite(signals.maxTouchPoints)
    ? signals.maxTouchPoints
    : 0;
  if (ua.length === 0 && platform.length === 0) return blocked('device_signals_missing');

  const hasIpad = /\biPad\b/.test(ua) || platform === 'iPad';
  const hasAndroid = /\bAndroid\b/.test(ua);
  const hasIphone = /\biPhone\b|\biPod\b/.test(ua) || platform === 'iPhone' || platform === 'iPod';
  // iPadOS はデスクトップUA（Macintosh）を名乗る。タッチ点数が
  // 2以上ある Mac は iPad として扱い、PC能力を与えない。
  const macLike = /\bMacintosh\b/.test(ua) || platform === 'MacIntel' || platform === 'MacPPC';
  const ipadDesktopUa = macLike && touch > 1;

  const claims = [hasIpad || ipadDesktopUa, hasAndroid, hasIphone].filter(Boolean).length;
  if (claims > 1) return blocked('device_signals_conflicting');
  if (hasIpad) return resolved('ipad', 'ipad_signal');
  if (ipadDesktopUa) return resolved('ipad', 'ipad_desktop_ua_touch');
  if (hasAndroid) return resolved('android', 'android_signal');
  // iPhone は統一コアの能力表に無い。PCへ落とさず開始しない。
  if (hasIphone) return blocked('device_unsupported_iphone');

  const pcLike = /\bWindows NT\b/.test(ua)
    || (macLike && touch <= 1)
    || /\bCrOS\b/.test(ua)
    || (/\bLinux\b/.test(ua) && /\bX11\b/.test(ua))
    || platform.startsWith('Win')
    || platform === 'Linux x86_64';
  if (pcLike) return resolved('pc', 'pc_signal');

  return blocked('device_unknown');
}

/** 現在のブラウザ信号で判定する。navigator が無い環境では fail-closed。 */
export function currentJarvisDevice(): JarvisDeviceResolution {
  if (typeof navigator === 'undefined') return blocked('device_signals_missing');
  return resolveJarvisDevice({
    userAgent: navigator.userAgent ?? null,
    platform: navigator.platform ?? null,
    maxTouchPoints: navigator.maxTouchPoints ?? null,
  });
}
