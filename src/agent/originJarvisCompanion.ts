// JARVIS outside-ORIGIN / system-wide gate (prototype, work-copy only).
// A web page cannot operate the whole device. System-wide work requires a
// companion app per platform; this module is the single fail-closed gate
// that decides what may even be dispatched to a companion.
// Cost $0, no personal data leaves the device, no learning use.

export type JarvisPlatform = 'android' | 'pc' | 'ipad' | 'web';
export type JarvisCompanionAction =
  | 'move_pointer' | 'click' | 'drag' | 'expand_shrink'
  | 'read_screen_state' | 'type_text' | 'open_app' | 'unknown';

export interface JarvisCompanionCapability {
  platform: JarvisPlatform;
  companionRequired: boolean;
  possible: boolean;
  note: string;
}

export const JARVIS_COMPANION_CAPABILITY: Record<JarvisPlatform, JarvisCompanionCapability> = {
  android: { platform: 'android', companionRequired: true, possible: true,
    note: '相棒アプリ（アクセシビリティ＋オーバーレイ＋カメラ前景サービス）で端末全体を操作可能。画面内容は読まない。' },
  pc: { platform: 'pc', companionRequired: true, possible: true,
    note: '相棒アプリで端末全体を操作可能。既定は移動のみ、クリック以降は段階ゲート。' },
  ipad: { platform: 'ipad', companionRequired: true, possible: false,
    note: 'iPad単体では端末全体操作は不可。Bluetooth HID橋渡しは移動のみ、クリックは既定無効（対象を判別できないため）。' },
  web: { platform: 'web', companionRequired: false, possible: false,
    note: 'Webページ内のみ。ORIGINを閉じたら使えない。' },
};

export interface JarvisDispatchRequest {
  platform: JarvisPlatform;
  action: JarvisCompanionAction;
  companionInstalled: boolean;
  companionPermissionGranted: boolean;
  /** Screen approval card was approved with exact wording, in date, once. */
  screenApproved: boolean;
  halted: boolean;
  /** Owner explicitly approved the physical-mouse-equivalent exception (iPad click). */
  ipadClickExceptionApproved?: boolean;
}

export type JarvisDispatchDecision =
  | { ok: true; reason: 'DISPATCH_ALLOWED' }
  | { ok: false; reason: string };

const DANGEROUS: ReadonlySet<JarvisCompanionAction> = new Set(
  ['click', 'drag', 'type_text', 'open_app', 'unknown']);

export function decideJarvisCompanionDispatch(req: JarvisDispatchRequest): JarvisDispatchDecision {
  if (req.halted) return { ok: false, reason: 'EMERGENCY_HALTED' };
  const cap = JARVIS_COMPANION_CAPABILITY[req.platform];
  if (req.platform === 'web') return { ok: false, reason: 'WEB_PAGE_ONLY' };
  if (!req.companionInstalled) return { ok: false, reason: 'COMPANION_NOT_INSTALLED' };
  if (!req.companionPermissionGranted) return { ok: false, reason: 'COMPANION_PERMISSION_MISSING' };
  if (req.action === 'read_screen_state') return { ok: false, reason: 'SCREEN_READING_FORBIDDEN' };
  if (req.platform === 'ipad' && req.action !== 'move_pointer') {
    if (!(req.action === 'click' && req.ipadClickExceptionApproved && req.screenApproved)) {
      return { ok: false, reason: 'IPAD_MOVE_ONLY' };
    }
  }
  if (!cap.possible && req.platform !== 'ipad') return { ok: false, reason: 'PLATFORM_NOT_POSSIBLE' };
  if (DANGEROUS.has(req.action) && !req.screenApproved) {
    return { ok: false, reason: 'SCREEN_APPROVAL_REQUIRED' };
  }
  if (req.action === 'unknown') return { ok: false, reason: 'UNKNOWN_ACTION_FAIL_CLOSED' };
  return { ok: true, reason: 'DISPATCH_ALLOWED' };
}
