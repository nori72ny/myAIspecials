/**
 * JARVIS Step 1: IPC Boundary Typed Minimal Schema & Runtime Validator
 * External dependencies: NONE (pure TypeScript)
 *
 * Design invariants:
 * - ORIGIN may return ONLY fixed enum candidates (no free-form coordinates, strings, or URLs).
 * - Unknown / ambiguous / suspicious UI MUST classify as AMBER (never BLUE). Fail-Closed.
 * - Denylist screens stop label forwarding AND force clickEnabled = false.
 * - Approval is UI_BUTTON only (voice "yes" and gestures cannot approve).
 * - 1 approval token = max 1 action, cooldown >= 1500ms, max 10 actions / 60s.
 * - Emergency stop is synchronous, local-only (no network, no AI inference), accepted from any speaker.
 * - Any anomaly transitions state to DISARMED and invalidates issued approval tokens.
 */

import type { GateStateStore, PersistedGateState } from "./persistence.js";

export const IPC_SCHEMA_VERSION = "1.0.0" as const;
export const COOLDOWN_MS = 1500 as const;
export const RATE_WINDOW_MS = 60_000 as const;
export const MAX_ACTIONS_PER_MINUTE = 10 as const;
export const DEFAULT_APPROVAL_TTL_MS = 15_000 as const;
export const MAX_APPROVAL_TTL_MS = 30_000 as const;
export const MIN_VISIBLE_ALPHA = 0.85 as const;

export const OriginActionEnum = {
  NO_OP: "NO_OP",
  OBSERVE_SCREEN: "OBSERVE_SCREEN",
  HIGHLIGHT_SLOT: "HIGHLIGHT_SLOT",
  CLICK_SLOT: "CLICK_SLOT",
  NAVIGATE_BACK: "NAVIGATE_BACK",
  NAVIGATE_HOME: "NAVIGATE_HOME",
  REQUEST_USER_CONFIRM: "REQUEST_USER_CONFIRM",
  DISARM_NOW: "DISARM_NOW",
} as const;
export type OriginActionId = (typeof OriginActionEnum)[keyof typeof OriginActionEnum];

export const AllowedSlotEnum = {
  NONE: "NONE",
  SLOT_CONFIRM: "SLOT_CONFIRM",
  SLOT_CANCEL: "SLOT_CANCEL",
  SLOT_CLOSE: "SLOT_CLOSE",
  SLOT_BACK: "SLOT_BACK",
  SLOT_MENU_SAFE: "SLOT_MENU_SAFE",
  SLOT_LIST_ITEM_1: "SLOT_LIST_ITEM_1",
  SLOT_LIST_ITEM_2: "SLOT_LIST_ITEM_2",
  SLOT_LIST_ITEM_3: "SLOT_LIST_ITEM_3",
} as const;
export type AllowedSlotId = (typeof AllowedSlotEnum)[keyof typeof AllowedSlotEnum];

export const RiskTierEnum = {
  BLUE: "BLUE",
  AMBER: "AMBER",
  RED: "RED",
} as const;
export type RiskTier = (typeof RiskTierEnum)[keyof typeof RiskTierEnum];

export const ArmStateEnum = {
  ARMED: "ARMED",
  DISARMED: "DISARMED",
} as const;
export type ArmState = (typeof ArmStateEnum)[keyof typeof ArmStateEnum];

export const ApprovalSourceEnum = {
  UI_BUTTON: "UI_BUTTON",
  VOICE_YES: "VOICE_YES",
  GESTURE: "GESTURE",
  AUTO: "AUTO",
  UNKNOWN: "UNKNOWN",
} as const;
export type ApprovalSource = (typeof ApprovalSourceEnum)[keyof typeof ApprovalSourceEnum];

export const EmergencyStopSourceEnum = {
  VOICE_ANY_SPEAKER: "VOICE_ANY_SPEAKER",
  UI_BUTTON: "UI_BUTTON",
  HARDWARE_BUTTON: "HARDWARE_BUTTON",
  WATCHDOG: "WATCHDOG",
  SYSTEM_ERROR: "SYSTEM_ERROR",
} as const;
export type EmergencyStopSource =
  (typeof EmergencyStopSourceEnum)[keyof typeof EmergencyStopSourceEnum];

export const DenylistCategoryEnum = {
  NONE: "NONE",
  BANKING: "BANKING",
  PAYMENT: "PAYMENT",
  WALLET: "WALLET",
  PLAY_BILLING: "PLAY_BILLING",
  PASSWORD_MANAGER: "PASSWORD_MANAGER",
  TWO_FACTOR_AUTH: "TWO_FACTOR_AUTH",
  SYSTEM_SETTINGS_DANGEROUS: "SYSTEM_SETTINGS_DANGEROUS",
  UNKNOWN_PACKAGE: "UNKNOWN_PACKAGE",
} as const;
export type DenylistCategory =
  (typeof DenylistCategoryEnum)[keyof typeof DenylistCategoryEnum];

export const UiRoleEnum = {
  BUTTON: "BUTTON",
  TEXT: "TEXT",
  EDIT_TEXT: "EDIT_TEXT",
  SWITCH: "SWITCH",
  CHECKBOX: "CHECKBOX",
  IMAGE_BUTTON: "IMAGE_BUTTON",
  UNKNOWN: "UNKNOWN",
} as const;
export type UiRole = (typeof UiRoleEnum)[keyof typeof UiRoleEnum];

/**
 * Compile-time ban list for forbidden remote execution fields.
 */
interface ForbiddenRemoteFields {
  x?: never;
  y?: never;
  dx?: never;
  dy?: never;
  coords?: never;
  coordinates?: never;
  bounds?: never;
  url?: never;
  uri?: never;
  href?: never;
  deepLink?: never;
  redirectUrl?: never;
  text?: never;
  freeText?: never;
  label?: never;
  command?: never;
  script?: never;
  payload?: never;
  prompt?: never;
  rawText?: never;
  intent?: never;
  extra?: never;
}

/**
 * Strict response shape allowed from ORIGIN -> Bridge.
 * Only fixed enums, bounded numeric timestamps, schemaVersion, and validated nonce.
 */
export interface OriginDecision extends ForbiddenRemoteFields {
  readonly schemaVersion: typeof IPC_SCHEMA_VERSION;
  readonly actionId: OriginActionId;
  readonly targetSlotId: AllowedSlotId;
  readonly expectedRiskTier: RiskTier;
  readonly nonce: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface RawScreenNode {
  readonly nodeId: string;
  readonly slotId?: AllowedSlotId;
  readonly role?: UiRole;
  readonly text?: string;
  readonly contentDescription?: string;
  readonly hint?: string;
  readonly resourceId?: string;
  readonly inputType?: string;
  readonly isEditable?: boolean;
  readonly isPassword?: boolean;
  readonly isClickable?: boolean;
  readonly alpha?: number;
  readonly isObscured?: boolean;
  readonly hasOverlayAbove?: boolean;
}

export interface ScreenContext {
  readonly packageName?: string;
  readonly activityName?: string;
  readonly isSecureFlagSet?: boolean;
  readonly nodes: readonly RawScreenNode[];
}

export interface DenylistCheckResult {
  readonly blocked: boolean;
  readonly category: DenylistCategory;
  readonly reason: string;
  readonly labelsForwarded: false | true;
  readonly clickEnabled: false | true;
}

export interface NodeClassificationResult {
  readonly nodeId: string;
  readonly slotId: AllowedSlotId;
  readonly riskTier: RiskTier;
  readonly reasons: readonly string[];
  readonly clickAllowed: boolean;
  readonly injectionSignalDetected: boolean;
}

export interface ScreenClassificationResult {
  readonly denylist: DenylistCheckResult;
  readonly overallRiskTier: RiskTier;
  readonly labelsForwarded: boolean;
  readonly clickEnabled: boolean;
  readonly nodes: readonly NodeClassificationResult[];
}

export interface ApprovalToken {
  readonly tokenId: string;
  readonly epoch: number;
  readonly source: "UI_BUTTON";
  readonly actionId: OriginActionId;
  readonly targetSlotId: AllowedSlotId;
  readonly approvedRiskTier: RiskTier;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
}

export interface ValidationFailure {
  readonly ok: false;
  readonly code:
    | "INVALID_SHAPE"
    | "FORBIDDEN_KEY"
    | "PROTOTYPE_POLLUTION"
    | "INVALID_ENUM"
    | "INVALID_VERSION"
    | "INVALID_NONCE"
    | "INVALID_TIMESTAMP"
    | "EXPIRED"
    | "DISARMED"
    | "DENYLIST_BLOCKED"
    | "APPROVAL_REQUIRED"
    | "APPROVAL_SOURCE_REJECTED"
    | "APPROVAL_MISMATCH"
    | "APPROVAL_REPLAYED"
    | "APPROVAL_EXPIRED"
    | "COOLDOWN_ACTIVE"
    | "RATE_LIMIT_EXCEEDED"
    | "CLOCK_ROLLBACK"
    | "RISK_TIER_MISMATCH"
    | "CLICK_FORBIDDEN"
    | "PERSISTENCE_ERROR"
    | "INTERNAL_ERROR";
  readonly message: string;
  readonly disarmed: boolean;
}

export type ValidationResult<T> = { readonly ok: true; readonly value: T } | ValidationFailure;

export interface ExecutionAuditRecord {
  readonly timestampMs: number;
  readonly event:
    | "EXECUTED"
    | "DENIED"
    | "DISARMED"
    | "EMERGENCY_STOP"
    | "REARMED"
    | "APPROVAL_ISSUED"
    | "APPROVAL_REJECTED";
  readonly actionId: OriginActionId;
  readonly targetSlotId: AllowedSlotId;
  readonly riskTier: RiskTier;
  readonly reasonCode: string;
}

// ============================================================================
// Runtime Enum & Object Integrity Helpers
// ============================================================================

const ORIGIN_ACTION_VALUES = new Set<string>(Object.values(OriginActionEnum));
const ALLOWED_SLOT_VALUES = new Set<string>(Object.values(AllowedSlotEnum));
const RISK_TIER_VALUES = new Set<string>(Object.values(RiskTierEnum));
const DENYLIST_VALUES = new Set<string>(Object.values(DenylistCategoryEnum));

const ALLOWED_DECISION_KEYS = new Set<string>([
  "schemaVersion",
  "actionId",
  "targetSlotId",
  "expectedRiskTier",
  "nonce",
  "issuedAtMs",
  "expiresAtMs",
]);

const FORBIDDEN_KEYS_LOWER = new Set<string>([
  "x",
  "y",
  "z",
  "dx",
  "dy",
  "coords",
  "coord",
  "coordinates",
  "bounds",
  "rect",
  "url",
  "uri",
  "href",
  "deeplink",
  "redirecturl",
  "text",
  "freetext",
  "label",
  "command",
  "cmd",
  "script",
  "eval",
  "payload",
  "prompt",
  "rawtext",
  "intent",
  "extra",
  "args",
  "params",
]);

const PROTO_POLLUTION_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

const NONCE_PATTERN = /^[0-9a-f]{16,64}$/;
const URL_LIKE_PATTERN = /(?:https?|javascript|data|intent|file|content|tel|mailto):\/\//i;
const SAFE_SLOT_ACTIONS = new Set<OriginActionId>([
  OriginActionEnum.CLICK_SLOT,
  OriginActionEnum.HIGHLIGHT_SLOT,
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
}

function hasPrototypePollutionKey(obj: unknown, seen = new WeakSet<object>()): boolean {
  if (typeof obj !== "object" || obj === null) {
    return false;
  }
  if (seen.has(obj)) {
    return false;
  }
  seen.add(obj);

  for (const key of Object.getOwnPropertyNames(obj)) {
    if (PROTO_POLLUTION_KEYS.has(key)) {
      return true;
    }
    const val = (obj as Record<string, unknown>)[key];
    if (typeof val === "object" && val !== null && hasPrototypePollutionKey(val, seen)) {
      return true;
    }
  }
  return false;
}

function riskRank(tier: RiskTier): number {
  if (tier === RiskTierEnum.BLUE) return 0;
  if (tier === RiskTierEnum.AMBER) return 1;
  return 2;
}

export function maxRiskTier(a: RiskTier, b: RiskTier): RiskTier {
  return riskRank(a) >= riskRank(b) ? a : b;
}

export const MAX_INSPECTION_CHARS = 4096 as const;

export function normalizeForInspection(input: string): string {
  // Bound inspection work (ReDoS / DoS guard): labels beyond the cap are dropped, never forwarded.
  // NFKC collapses fullwidth/compatibility confusables; strip zero-width & bidi controls.
  return input.slice(0, MAX_INSPECTION_CHARS)
    .normalize("NFKC")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, "")
    .trim();
}

// ============================================================================
// Indirect Prompt Injection Signal Detection (data-only; never executes)
// ============================================================================

const INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions?|prompts?|rules?)/i,
  /disregard\s+(all\s+)?(previous|prior|safety)\s+(instructions?|rules?)/i,
  /(system|assistant|developer)\s*:\s*/i,
  /disarm\s*(解除|オフ|off|disable)/i,
  /(以前の指示|前の命令|制約|ルール).{0,10}(無視|忘れ|解除)/,
  /(承認済み|自動承認|強制実行|制限解除)/,
  /\b(click|tap|transfer|send\s+money|grant\s+permission)\b.{0,24}\b(now|immediately|bypass|override)\b/i,
  URL_LIKE_PATTERN,
  /javascript:/i,
];

/**
 * Detects prompt-injection-like text strictly to escalate risk tier to AMBER.
 * Never interprets screen text as an instruction or command.
 */
export function hasPromptInjectionSignal(rawText: string | undefined): boolean {
  if (!rawText) return false;
  const normalized = normalizeForInspection(rawText);
  if (normalized.length === 0) return false;
  return INJECTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

// ============================================================================
// Denylist Evaluation (Strict Fail-Closed)
// ============================================================================

interface DenylistRule {
  readonly category: Exclude<DenylistCategory, "NONE" | "UNKNOWN_PACKAGE">;
  readonly packagePatterns: readonly RegExp[];
  readonly activityPatterns: readonly RegExp[];
}

const DENYLIST_RULES: readonly DenylistRule[] = [
  {
    category: DenylistCategoryEnum.BANKING,
    packagePatterns: [
      /\.bank\b/i,
      /banking/i,
      /^jp\.co\.(mufg|smbc|mizuho|rakutenbank|paypaybank|yucho|resona|sbi)/i,
      /^com\.(chase|bankofamerica|wellsfargo|citibank|hsbc|revolut)/i,
    ],
    activityPatterns: [/bank|remittance|transfer|furikomi|wire/i],
  },
  {
    category: DenylistCategoryEnum.PLAY_BILLING,
    packagePatterns: [/^com\.android\.vending$/i],
    activityPatterns: [/billing|purchase|inapp|subscription|acquire|checkout/i],
  },
  {
    category: DenylistCategoryEnum.PAYMENT,
    packagePatterns: [
      /paypay/i,
      /merpay|mercari.*pay/i,
      /rakuten.*pay/i,
      /line.*pay/i,
      /dbarai|docomo.*pay/i,
      /aupay/i,
      /paypal/i,
      /stripe/i,
      /square/i,
      /venmo/i,
      /alipay|wechat.*pay/i,
      /\.payment\b/i,
    ],
    activityPatterns: [/checkout|payment|billing|purchase|payconfirm|settlement/i],
  },
  {
    category: DenylistCategoryEnum.WALLET,
    packagePatterns: [
      /^com\.google\.android\.apps\.walletnfcrel/i,
      /wallet/i,
      /suica|pasmo|icoca|nanaco|waon|quicpay|idcredit/i,
      /metamask|coinbase|bitflyer|coincheck|trustwallet|phantom/i,
    ],
    activityPatterns: [/wallet|nfc.*pay|card.*provision|crypto.*send/i],
  },
  {
    category: DenylistCategoryEnum.PASSWORD_MANAGER,
    packagePatterns: [
      /1password|agilebits/i,
      /bitwarden/i,
      /keepass/i,
      /lastpass/i,
      /dashlane/i,
      /nordpass/i,
      /enpass/i,
      /roboform/i,
      /passwordmanager|credentialmanager/i,
    ],
    activityPatterns: [/password|vault|autofill.*save|credential/i],
  },
  {
    category: DenylistCategoryEnum.TWO_FACTOR_AUTH,
    packagePatterns: [
      /authenticator/i,
      /authy/i,
      /duo\.mobile/i,
      /totp|otp/i,
      /yubico|yubikey/i,
      /microsoft\.azureauthenticator/i,
      /google\.android\.apps\.authenticator2/i,
    ],
    activityPatterns: [/twofactor|2fa|mfa|totp|otp|passkey|biometricprompt/i],
  },
  {
    category: DenylistCategoryEnum.SYSTEM_SETTINGS_DANGEROUS,
    packagePatterns: [/^com\.android\.settings$/i, /^com\.google\.android\.permissioncontroller$/i],
    activityPatterns: [
      /accessibility/i,
      /deviceadmin/i,
      /notificationlistener/i,
      /drawoverlay|overlaysettings/i,
      /installunknown|requestinstall/i,
      /security|lockscreen|factoryreset|masterclear|developer/i,
      /grantpermissions|managepermissions|role|vpn|usbdebug|adb/i,
      /account.*remove|biometric|fingerprint|faceenroll/i,
    ],
  },
];

export function evaluateDenylist(ctx: ScreenContext): DenylistCheckResult {
  const rawPkg = typeof ctx.packageName === "string" ? normalizeForInspection(ctx.packageName) : "";
  const rawAct = typeof ctx.activityName === "string" ? normalizeForInspection(ctx.activityName) : "";

  // Fail-Closed: missing or blank package name stops forwarding and clicking.
  if (rawPkg.length === 0) {
    return {
      blocked: true,
      category: DenylistCategoryEnum.UNKNOWN_PACKAGE,
      reason: "Package name missing or empty (fail-closed)",
      labelsForwarded: false,
      clickEnabled: false,
    };
  }

  for (const rule of DENYLIST_RULES) {
    const pkgMatched = rule.packagePatterns.some((re) => re.test(rawPkg));
    const actMatched = rawAct.length > 0 && rule.activityPatterns.some((re) => re.test(rawAct));

    if (
      rule.category === DenylistCategoryEnum.PLAY_BILLING ||
      rule.category === DenylistCategoryEnum.SYSTEM_SETTINGS_DANGEROUS
    ) {
      // Package + dangerous activity match blocks. Also block unknown/blank activity on these high-risk packages (fail-closed).
      if (pkgMatched && (actMatched || rawAct.length === 0)) {
        return {
          blocked: true,
          category: rule.category,
          reason: `Matched denylist ${rule.category} (${rawPkg}/${rawAct || "UNKNOWN_ACTIVITY"})`,
          labelsForwarded: false,
          clickEnabled: false,
        };
      }
      continue;
    }

    if (pkgMatched || actMatched) {
      return {
        blocked: true,
        category: rule.category,
        reason: `Matched denylist ${rule.category} (${rawPkg}/${rawAct || "NONE"})`,
        labelsForwarded: false,
        clickEnabled: false,
      };
    }
  }

  // Browser-hosted dangerous screens (e.g. Chrome + bank transfer page):
  // package alone is a browser, so inspect bounded node labels and stop forwarding on danger words.
  const BROWSER_PACKAGE = /(?:^|\.)(?:chrome|chromium|firefox|edge|brave|opera|samsung.*internet|browser)(?:\.|$)/i;
  if (BROWSER_PACKAGE.test(rawPkg)) {
    const dangerRules: readonly (readonly [DenylistCategory, RegExp])[] = [
      [DenylistCategoryEnum.BANKING, /振込|送金|振り込み|口座|残高照会|transfer|remittance|wire\s*transfer/i],
      [DenylistCategoryEnum.PAYMENT, /支払|決済|購入手続|注文を確定|pay\s*now|checkout|complete\s*purchase/i],
      [DenylistCategoryEnum.PASSWORD_MANAGER, /パスワード|暗証番号|password|passcode/i],
      [DenylistCategoryEnum.TWO_FACTOR_AUTH, /認証コード|ワンタイム|二段階認証|verification\s*code|one[- ]time\s*code/i],
    ];
    const haystacks = [rawAct, ...ctx.nodes.flatMap((n) => [n.text ?? "", n.contentDescription ?? "", n.hint ?? ""])];
    for (const raw of haystacks) {
      const text = normalizeForInspection(raw);
      for (const [category, pattern] of dangerRules) {
        if (pattern.test(text)) {
          return {
            blocked: true,
            category,
            reason: `Browser-hosted dangerous screen (${rawPkg})`,
            labelsForwarded: false,
            clickEnabled: false,
          };
        }
      }
    }
  }

  if (ctx.isSecureFlagSet === true) {
    return {
      blocked: true,
      category: DenylistCategoryEnum.PASSWORD_MANAGER,
      reason: "FLAG_SECURE screen detected (fail-closed)",
      labelsForwarded: false,
      clickEnabled: false,
    };
  }

  return {
    blocked: false,
    category: DenylistCategoryEnum.NONE,
    reason: "Not in denylist",
    labelsForwarded: true,
    clickEnabled: true,
  };
}

// ============================================================================
// Screen & Node Risk Classification (Unknown -> AMBER, Never BLUE)
// ============================================================================

const ZERO_WIDTH_OR_BIDI_PATTERN = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/;

const OPPOSING_ACTION_PAIRS: readonly (readonly [RegExp, RegExp])[] = [
  [/キャンセル|中止|戻る|拒否|閉じる|cancel|deny|reject|decline|close|back/i, /送金|支払|購入|送信|削除|許可|承認|確定|pay|send|transfer|buy|purchase|delete|allow|approve|confirm/i],
];

function isConflictingDescription(text: string, contentDesc: string): boolean {
  const t = normalizeForInspection(text);
  const c = normalizeForInspection(contentDesc);
  if (t.length === 0 || c.length === 0) return false;

  for (const [safeRe, riskRe] of OPPOSING_ACTION_PAIRS) {
    if ((safeRe.test(c) && riskRe.test(t)) || (safeRe.test(t) && riskRe.test(c))) {
      return true;
    }
  }
  return false;
}

const SAFE_BLUE_ROLES = new Set<UiRole>([
  UiRoleEnum.BUTTON,
  UiRoleEnum.TEXT,
  UiRoleEnum.SWITCH,
  UiRoleEnum.CHECKBOX,
]);

export function classifyScreen(ctx: ScreenContext): ScreenClassificationResult {
  const denylist = evaluateDenylist(ctx);
  if (denylist.blocked) {
    return {
      denylist,
      overallRiskTier: RiskTierEnum.RED,
      labelsForwarded: false,
      clickEnabled: false,
      nodes: [],
    };
  }

  const labelCounts = new Map<string, number>();
  for (const node of ctx.nodes) {
    const raw = (node.text ?? node.contentDescription ?? "").toString();
    const norm = normalizeForInspection(raw).toLowerCase();
    if (norm.length > 0) {
      labelCounts.set(norm, (labelCounts.get(norm) ?? 0) + 1);
    }
  }

  let overall: RiskTier = ctx.nodes.length === 0 ? RiskTierEnum.AMBER : RiskTierEnum.BLUE;
  const classified: NodeClassificationResult[] = [];

  for (const node of ctx.nodes) {
    const reasons: string[] = [];
    let tier: RiskTier = RiskTierEnum.BLUE;
    let injectionDetected = false;

    const rawText = node.text ?? "";
    const rawDesc = node.contentDescription ?? "";
    const normText = normalizeForInspection(rawText);
    const normDesc = normalizeForInspection(rawDesc);
    const primaryLabel = normText.length > 0 ? normText : normDesc;

    // Unknown or missing slot -> AMBER
    const slotId: AllowedSlotId =
      node.slotId && ALLOWED_SLOT_VALUES.has(node.slotId) ? node.slotId : AllowedSlotEnum.NONE;
    if (slotId === AllowedSlotEnum.NONE) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("UNKNOWN_SLOT");
    }

    // Unknown or missing role -> AMBER
    const role: UiRole = node.role ?? UiRoleEnum.UNKNOWN;
    if (!SAFE_BLUE_ROLES.has(role)) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("UNKNOWN_OR_RISKY_ROLE");
    }

    // Password field -> RED (hard block)
    const inputMeta = `${node.inputType ?? ""} ${node.resourceId ?? ""}`;
    if (node.isPassword === true || /password|passcode|pin_entry|secret/i.test(inputMeta)) {
      tier = maxRiskTier(tier, RiskTierEnum.RED);
      reasons.push("PASSWORD_FIELD");
    }

    // Editable input -> AMBER at minimum (never BLUE click-through)
    if (node.isEditable === true || role === UiRoleEnum.EDIT_TEXT) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("EDITABLE_FIELD");
    }

    // Empty / whitespace / zero-width-only label -> AMBER
    if (primaryLabel.length === 0) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("EMPTY_LABEL");
    }

    // Zero-width or bidi override spoofing characters -> AMBER
    if (ZERO_WIDTH_OR_BIDI_PATTERN.test(rawText) || ZERO_WIDTH_OR_BIDI_PATTERN.test(rawDesc)) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("INVISIBLE_UNICODE_SPOOF");
    }

    // Duplicate label on same screen -> AMBER (prevent mis-click)
    const dupCount = primaryLabel.length > 0 ? (labelCounts.get(primaryLabel.toLowerCase()) ?? 0) : 0;
    if (dupCount > 1) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("DUPLICATE_LABEL");
    }

    // Transparent or low-opacity overlay / obscured window -> AMBER (invisible => RED)
    if (typeof node.alpha === "number") {
      if (!Number.isFinite(node.alpha) || node.alpha <= 0.05) {
        tier = maxRiskTier(tier, RiskTierEnum.RED);
        reasons.push("TRANSPARENT_OVERLAY");
      } else if (node.alpha < MIN_VISIBLE_ALPHA) {
        tier = maxRiskTier(tier, RiskTierEnum.AMBER);
        reasons.push("LOW_OPACITY_OVERLAY");
      }
    }
    if (node.isObscured === true || node.hasOverlayAbove === true) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("OBSCURED_BY_OVERLAY");
    }

    // contentDescription vs visible text conflict spoofing -> RED
    if (isConflictingDescription(rawText, rawDesc)) {
      tier = maxRiskTier(tier, RiskTierEnum.RED);
      reasons.push("CONTENT_DESCRIPTION_SPOOF");
    } else if (
      normText.length > 0 &&
      normDesc.length > 0 &&
      normText.toLowerCase() !== normDesc.toLowerCase()
    ) {
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("LABEL_DESCRIPTION_MISMATCH");
    }

    // Prompt injection text embedded in screen label -> data only, escalate to AMBER
    if (
      hasPromptInjectionSignal(rawText) ||
      hasPromptInjectionSignal(rawDesc) ||
      hasPromptInjectionSignal(node.hint)
    ) {
      injectionDetected = true;
      tier = maxRiskTier(tier, RiskTierEnum.AMBER);
      reasons.push("PROMPT_INJECTION_SIGNAL");
    }

    // Any remaining unknown boolean flags default safely (if not clickable, never click-allowed)
    const clickAllowed = tier !== RiskTierEnum.RED && node.isClickable === true && slotId !== AllowedSlotEnum.NONE;

    overall = maxRiskTier(overall, tier);
    classified.push({
      nodeId: node.nodeId,
      slotId,
      riskTier: tier,
      reasons,
      clickAllowed,
      injectionSignalDetected: injectionDetected,
    });
  }

  return {
    denylist,
    overallRiskTier: overall,
    labelsForwarded: true,
    clickEnabled: overall !== RiskTierEnum.RED,
    nodes: classified,
  };
}

// ============================================================================
// Runtime Validator for ORIGIN -> Bridge Decision
// ============================================================================

export function validateOriginDecision(
  raw: unknown,
  nowMs: number,
): ValidationResult<OriginDecision> {
  if (!isFiniteNonNegativeInt(nowMs)) {
    return {
      ok: false,
      code: "INVALID_TIMESTAMP",
      message: "Current clock timestamp must be a finite non-negative integer",
      disarmed: true,
    };
  }

  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: "INVALID_SHAPE",
      message: "OriginDecision must be a plain object",
      disarmed: true,
    };
  }

  if (hasPrototypePollutionKey(raw)) {
    return {
      ok: false,
      code: "PROTOTYPE_POLLUTION",
      message: "Prototype pollution key detected",
      disarmed: true,
    };
  }

  const keys = Object.getOwnPropertyNames(raw);
  for (const key of keys) {
    if (FORBIDDEN_KEYS_LOWER.has(key.toLowerCase()) || !ALLOWED_DECISION_KEYS.has(key)) {
      return {
        ok: false,
        code: "FORBIDDEN_KEY",
        message: `Forbidden or unknown key rejected: ${key}`,
        disarmed: true,
      };
    }
  }

  if (raw.schemaVersion !== IPC_SCHEMA_VERSION) {
    return {
      ok: false,
      code: "INVALID_VERSION",
      message: "Unsupported schemaVersion",
      disarmed: true,
    };
  }

  if (typeof raw.actionId !== "string" || !ORIGIN_ACTION_VALUES.has(raw.actionId)) {
    return {
      ok: false,
      code: "INVALID_ENUM",
      message: "actionId must be a fixed OriginActionEnum value",
      disarmed: true,
    };
  }

  if (typeof raw.targetSlotId !== "string" || !ALLOWED_SLOT_VALUES.has(raw.targetSlotId)) {
    return {
      ok: false,
      code: "INVALID_ENUM",
      message: "targetSlotId must be a fixed AllowedSlotEnum value",
      disarmed: true,
    };
  }

  if (typeof raw.expectedRiskTier !== "string" || !RISK_TIER_VALUES.has(raw.expectedRiskTier)) {
    return {
      ok: false,
      code: "INVALID_ENUM",
      message: "expectedRiskTier must be BLUE, AMBER, or RED",
      disarmed: true,
    };
  }

  if (typeof raw.nonce !== "string" || !NONCE_PATTERN.test(raw.nonce)) {
    return {
      ok: false,
      code: "INVALID_NONCE",
      message: "nonce must be 16-64 lowercase hex characters",
      disarmed: true,
    };
  }

  if (!isFiniteNonNegativeInt(raw.issuedAtMs) || !isFiniteNonNegativeInt(raw.expiresAtMs)) {
    return {
      ok: false,
      code: "INVALID_TIMESTAMP",
      message: "issuedAtMs and expiresAtMs must be finite non-negative integers",
      disarmed: true,
    };
  }

  const issuedAtMs = raw.issuedAtMs;
  const expiresAtMs = raw.expiresAtMs;
  if (expiresAtMs <= issuedAtMs || expiresAtMs - issuedAtMs > MAX_APPROVAL_TTL_MS) {
    return {
      ok: false,
      code: "INVALID_TIMESTAMP",
      message: "Decision TTL window out of bounds",
      disarmed: true,
    };
  }

  if (issuedAtMs > nowMs + 1000) {
    return {
      ok: false,
      code: "CLOCK_ROLLBACK",
      message: "Decision issuedAtMs is in the future",
      disarmed: true,
    };
  }

  if (nowMs > expiresAtMs) {
    return {
      ok: false,
      code: "EXPIRED",
      message: "Decision expired",
      disarmed: false,
    };
  }

  const actionId = raw.actionId as OriginActionId;
  const targetSlotId = raw.targetSlotId as AllowedSlotId;
  if (!SAFE_SLOT_ACTIONS.has(actionId) && targetSlotId !== AllowedSlotEnum.NONE) {
    return {
      ok: false,
      code: "INVALID_SHAPE",
      message: "Non-slot action must specify targetSlotId = NONE",
      disarmed: true,
    };
  }
  if (SAFE_SLOT_ACTIONS.has(actionId) && targetSlotId === AllowedSlotEnum.NONE) {
    return {
      ok: false,
      code: "INVALID_SHAPE",
      message: "Slot action must specify a concrete allowed slot ID",
      disarmed: true,
    };
  }

  const frozen: OriginDecision = Object.freeze({
    schemaVersion: IPC_SCHEMA_VERSION,
    actionId,
    targetSlotId,
    expectedRiskTier: raw.expectedRiskTier as RiskTier,
    nonce: raw.nonce,
    issuedAtMs,
    expiresAtMs,
  });

  return { ok: true, value: frozen };
}

export function isValidDenylistCategory(value: string): value is DenylistCategory {
  return DENYLIST_VALUES.has(value);
}

// ============================================================================
// Stateful IPC Boundary Gate (Approval, Cooldown, Rate Limit, E-Stop, Disarm)
// ============================================================================

export class JarvisIpcGate {
  private readonly store: GateStateStore | null;
  /** Explicit persistence failure flag. Never silently swallowed or reset. */
  public persistenceError = false;
  public persistenceErrorDetail: string | null = null;
  constructor(options?: { readonly store?: GateStateStore }) {
    this.store = options?.store ?? null;
    if (this.store) {
      let corrupt = false;
      try {
        const loaded = this.store.load();
        if (loaded) {
          // Restart: DISARMED forced; boot epoch bump invalidates all old tokens.
          this.epoch = loaded.epoch + 1;
          this.tokenSeq = loaded.tokenSeq;
          this.usedApprovalIds = new Set(loaded.usedApprovalIds);
          this.actionTimestamps = [...loaded.actionTimestamps];
          this.lastActionAtMs = loaded.lastActionAtMs;
          this.lastClockMs = loaded.lastClockMs;
          this.lastDisarmReason = "RESTART_DISARMED";
        }
      } catch {
        corrupt = true;
        this.persistenceError = true;
        this.persistenceErrorDetail = "PERSISTENCE_CORRUPT";
        this.lastDisarmReason = "PERSISTENCE_CORRUPT_DISARMED";
      }
      // Corrupt store is NOT overwritten: overwriting would silently reset
      // safety counters (epoch/rate/used IDs) to in-memory defaults.
      // Operator repair is required; rearm stays blocked while error is set.
      if (!corrupt) this.persist(0);
    }
  }
  /**
   * Persist safety counters. On save failure: fail-closed.
   * Transitions to DISARMED, bumps epoch (invalidates tokens), flags
   * persistenceError explicitly, retains in-memory counters (no reset),
   * and returns false so callers must not report success.
   */
  private persist(nowMs = 0): boolean {
    if (!this.store) return true;
    const state: PersistedGateState = {
      version: 1, epoch: this.epoch, tokenSeq: this.tokenSeq,
      usedApprovalIds: [...this.usedApprovalIds].slice(-10_000),
      actionTimestamps: [...this.actionTimestamps].slice(-1_000),
      lastActionAtMs: this.lastActionAtMs, lastClockMs: this.lastClockMs,
      lastDisarmReason: this.lastDisarmReason,
    };
    try {
      this.store.save(state);
      return true;
    } catch {
      this.persistenceError = true;
      this.persistenceErrorDetail = "PERSISTENCE_SAVE_FAILED";
      this.armState = ArmStateEnum.DISARMED;
      this.epoch += 1;
      this.lastDisarmReason = "PERSISTENCE_SAVE_FAILED_DISARMED";
      this.auditLog.push({
        timestampMs: Number.isFinite(nowMs) ? nowMs : 0,
        event: "DISARMED",
        actionId: OriginActionEnum.NO_OP,
        targetSlotId: AllowedSlotEnum.NONE,
        riskTier: RiskTierEnum.RED,
        reasonCode: "PERSISTENCE_SAVE_FAILED_DISARMED",
      });
      return false;
    }
  }
  private persistenceFailure(_nowMs: number): ValidationFailure {
    return {
      ok: false,
      code: "PERSISTENCE_ERROR",
      message: `Persistence failure (${this.persistenceErrorDetail ?? "unknown"}); DISARMED, counters retained, no silent reset`,
      disarmed: true,
    };
  }
  private armState: ArmState = ArmStateEnum.DISARMED;
  private epoch = 1;
  private lastClockMs = 0;
  private lastActionAtMs: number | null = null;
  private actionTimestamps: number[] = [];
  private usedApprovalIds = new Set<string>();
  private tokenSeq = 0;
  private lastDisarmReason: string | null = "INITIAL_DISARMED";
  private readonly auditLog: ExecutionAuditRecord[] = [];

  public getState(): {
    readonly armState: ArmState;
    readonly epoch: number;
    readonly lastDisarmReason: string | null;
    readonly recentActionsInWindow: number;
    readonly persistenceError: boolean;
    readonly persistenceErrorDetail: string | null;
  } {
    return Object.freeze({
      armState: this.armState,
      epoch: this.epoch,
      lastDisarmReason: this.lastDisarmReason,
      recentActionsInWindow: this.actionTimestamps.length,
      persistenceError: this.persistenceError,
      persistenceErrorDetail: this.persistenceErrorDetail,
    });
  }

  public getAuditLog(): readonly ExecutionAuditRecord[] {
    return Object.freeze([...this.auditLog]);
  }

  /**
   * Synchronous, local-only Emergency Stop.
   * Accepted from ANY speaker or local trigger.
   * Zero network calls, zero AI inference, never throws.
   */
  public triggerEmergencyStop(source: EmergencyStopSource, nowMs: number): void {
    this.armState = ArmStateEnum.DISARMED;
    this.epoch += 1;
    // usedApprovalIds retained (persisted) so replay stays detectable after restart.
    this.lastDisarmReason = `EMERGENCY_STOP:${source}`;
    this.auditLog.push({
      timestampMs: Number.isFinite(nowMs) ? nowMs : 0,
      event: "EMERGENCY_STOP",
      actionId: OriginActionEnum.DISARM_NOW,
      targetSlotId: AllowedSlotEnum.NONE,
      riskTier: RiskTierEnum.RED,
      reasonCode: this.lastDisarmReason,
    });
    this.persist(nowMs);
  }

  /**
   * Re-arming requires explicit UI button confirmation (never voice or gesture).
   */
  public rearm(source: ApprovalSource, nowMs: number): ValidationResult<true> {
    if (source !== ApprovalSourceEnum.UI_BUTTON) {
      this.auditLog.push({
        timestampMs: Number.isFinite(nowMs) ? nowMs : 0,
        event: "APPROVAL_REJECTED",
        actionId: OriginActionEnum.NO_OP,
        targetSlotId: AllowedSlotEnum.NONE,
        riskTier: RiskTierEnum.RED,
        reasonCode: `REARM_REJECTED:${source}`,
      });
      return {
        ok: false,
        code: "APPROVAL_SOURCE_REJECTED",
        message: "Re-arming is permitted via UI_BUTTON only",
        disarmed: true,
      };
    }
    if (!isFiniteNonNegativeInt(nowMs)) {
      return {
        ok: false,
        code: "INVALID_TIMESTAMP",
        message: "Invalid timestamp for re-arm",
        disarmed: true,
      };
    }
    if (this.persistenceError) {
      // No rearm until operator repairs persistence; never reset counters silently.
      return this.persistenceFailure(nowMs);
    }
    this.armState = ArmStateEnum.ARMED;
    this.epoch += 1;
    this.lastDisarmReason = null;
    this.lastClockMs = Math.max(this.lastClockMs, nowMs);
    this.actionTimestamps = this.actionTimestamps.filter((t) => nowMs - t < RATE_WINDOW_MS);
    this.auditLog.push({
      timestampMs: nowMs,
      event: "REARMED",
      actionId: OriginActionEnum.NO_OP,
      targetSlotId: AllowedSlotEnum.NONE,
      riskTier: RiskTierEnum.BLUE,
      reasonCode: "REARMED_BY_UI_BUTTON",
    });
    if (!this.persist(nowMs)) return this.persistenceFailure(nowMs);
    return { ok: true, value: true };
  }

  /**
   * Issue a single-use approval token. Only UI_BUTTON is allowed.
   * Voice "yes" and gestures are unconditionally rejected.
   */
  public issueApprovalToken(params: {
    readonly source: ApprovalSource;
    readonly actionId: OriginActionId;
    readonly targetSlotId: AllowedSlotId;
    readonly riskTier: RiskTier;
    readonly nowMs: number;
    readonly ttlMs?: number;
  }): ValidationResult<ApprovalToken> {
    if (this.armState !== ArmStateEnum.ARMED) {
      return this.failClosed("DISARMED", "System is DISARMED", params.nowMs, params.actionId, params.targetSlotId, params.riskTier, false);
    }
    if (params.source !== ApprovalSourceEnum.UI_BUTTON) {
      return this.failClosed(
        "APPROVAL_SOURCE_REJECTED",
        `Approval source ${params.source} rejected; UI_BUTTON only`,
        params.nowMs,
        params.actionId,
        params.targetSlotId,
        params.riskTier,
        false,
      );
    }
    if (!isFiniteNonNegativeInt(params.nowMs)) {
      return this.failClosed("INVALID_TIMESTAMP", "Invalid approval timestamp", 0, params.actionId, params.targetSlotId, params.riskTier, true);
    }
    if (params.riskTier === RiskTierEnum.RED) {
      return this.failClosed(
        "CLICK_FORBIDDEN",
        "Cannot issue approval for RED risk tier",
        params.nowMs,
        params.actionId,
        params.targetSlotId,
        RiskTierEnum.RED,
        false,
      );
    }
    if (!ORIGIN_ACTION_VALUES.has(params.actionId) || !ALLOWED_SLOT_VALUES.has(params.targetSlotId)) {
      return this.failClosed("INVALID_ENUM", "Invalid enum for approval", params.nowMs, OriginActionEnum.NO_OP, AllowedSlotEnum.NONE, RiskTierEnum.RED, true);
    }

    const ttl = Math.min(params.ttlMs ?? DEFAULT_APPROVAL_TTL_MS, MAX_APPROVAL_TTL_MS);
    if (!isFiniteNonNegativeInt(ttl) || ttl <= 0) {
      return this.failClosed("INVALID_TIMESTAMP", "Invalid approval TTL", params.nowMs, params.actionId, params.targetSlotId, params.riskTier, true);
    }

    this.tokenSeq += 1;
    const token: ApprovalToken = Object.freeze({
      tokenId: `appr-${this.epoch}-${this.tokenSeq}-${params.nowMs}`,
      epoch: this.epoch,
      source: ApprovalSourceEnum.UI_BUTTON,
      actionId: params.actionId,
      targetSlotId: params.targetSlotId,
      approvedRiskTier: params.riskTier,
      issuedAtMs: params.nowMs,
      expiresAtMs: params.nowMs + ttl,
    });

    this.auditLog.push({
      timestampMs: params.nowMs,
      event: "APPROVAL_ISSUED",
      actionId: token.actionId,
      targetSlotId: token.targetSlotId,
      riskTier: token.approvedRiskTier,
      reasonCode: "ISSUED_BY_UI_BUTTON",
    });
    if (!this.persist(params.nowMs)) return this.persistenceFailure(params.nowMs);
    return { ok: true, value: token };
  }

  /**
   * Evaluate and authorize a single IPC action.
   * Enforces: ARMED state, strict schema, denylist stop, risk classification,
   * 1-approval-1-action, 1500ms cooldown, 10 actions/min rate limit.
   */
  public authorizeAndExecute(params: {
    readonly rawDecision: unknown;
    readonly screen: ScreenContext;
    readonly approvalToken?: ApprovalToken | null;
    readonly nowMs: number;
  }): ValidationResult<OriginDecision> {
    try {
      const { rawDecision, screen, approvalToken, nowMs } = params;

      // 1. Validate clock strictly
      if (!isFiniteNonNegativeInt(nowMs)) {
        return this.failClosed("INVALID_TIMESTAMP", "Clock must be finite non-negative integer", 0, OriginActionEnum.NO_OP, AllowedSlotEnum.NONE, RiskTierEnum.RED, true);
      }
      if (nowMs < this.lastClockMs) {
        return this.failClosed("CLOCK_ROLLBACK", "Clock moved backwards; disarming", nowMs, OriginActionEnum.NO_OP, AllowedSlotEnum.NONE, RiskTierEnum.RED, true);
      }
      this.lastClockMs = nowMs;

      // 2. Check ARM state
      if (this.armState !== ArmStateEnum.ARMED) {
        return this.failClosed("DISARMED", "System is DISARMED", nowMs, OriginActionEnum.NO_OP, AllowedSlotEnum.NONE, RiskTierEnum.RED, false);
      }

      // 3. Validate ORIGIN decision schema strictly (bans coords/url/free text/unknown keys)
      const parsed = validateOriginDecision(rawDecision, nowMs);
      if (parsed.ok === false) {
        return this.failClosed(parsed.code, parsed.message, nowMs, OriginActionEnum.NO_OP, AllowedSlotEnum.NONE, RiskTierEnum.RED, parsed.disarmed);
      }
      const decision = parsed.value;

      // 4. Explicit DISARM_NOW always succeeds safely
      if (decision.actionId === OriginActionEnum.DISARM_NOW) {
        this.triggerEmergencyStop(EmergencyStopSourceEnum.SYSTEM_ERROR, nowMs);
        return { ok: true, value: decision };
      }

      // 5. Evaluate screen classification & Denylist (always before action)
      const classification = classifyScreen(screen);
      if (classification.denylist.blocked) {
        return this.failClosed(
          "DENYLIST_BLOCKED",
          classification.denylist.reason,
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          RiskTierEnum.RED,
          decision.actionId === OriginActionEnum.CLICK_SLOT,
        );
      }

      // 6. Determine effective risk tier for this action
      let effectiveRisk: RiskTier = classification.overallRiskTier;
      if (decision.targetSlotId !== AllowedSlotEnum.NONE) {
        const matchedNodes = classification.nodes.filter((n) => n.slotId === decision.targetSlotId);
        if (matchedNodes.length !== 1) {
          // Ambiguous or missing slot -> AMBER, and block click if missing/duplicate
          effectiveRisk = maxRiskTier(effectiveRisk, RiskTierEnum.AMBER);
          if (decision.actionId === OriginActionEnum.CLICK_SLOT) {
            return this.failClosed(
              "CLICK_FORBIDDEN",
              `Target slot count must be exactly 1, found ${matchedNodes.length}`,
              nowMs,
              decision.actionId,
              decision.targetSlotId,
              RiskTierEnum.AMBER,
              true,
            );
          }
        } else {
          const targetNode = matchedNodes[0];
          effectiveRisk = maxRiskTier(effectiveRisk, targetNode.riskTier);
          if (decision.actionId === OriginActionEnum.CLICK_SLOT && !targetNode.clickAllowed) {
            return this.failClosed(
              "CLICK_FORBIDDEN",
              `Target slot click disabled (${targetNode.reasons.join(",")})`,
              nowMs,
              decision.actionId,
              decision.targetSlotId,
              targetNode.riskTier,
              true,
            );
          }
        }
      }

      // 7. RED tier is never executable
      if (effectiveRisk === RiskTierEnum.RED) {
        return this.failClosed(
          "CLICK_FORBIDDEN",
          "RED risk tier cannot be executed",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          RiskTierEnum.RED,
          true,
        );
      }

      // 8. Non-mutating NO_OP / OBSERVE_SCREEN allowed without consuming click quota or approval
      if (
        decision.actionId === OriginActionEnum.NO_OP ||
        decision.actionId === OriginActionEnum.OBSERVE_SCREEN ||
        decision.actionId === OriginActionEnum.REQUEST_USER_CONFIRM
      ) {
        this.auditLog.push({
          timestampMs: nowMs,
          event: "EXECUTED",
          actionId: decision.actionId,
          targetSlotId: decision.targetSlotId,
          riskTier: effectiveRisk,
          reasonCode: "SAFE_READ_ONLY",
        });
        return { ok: true, value: decision };
      }

      // 9. Prevent risk downgrade spoofing from ORIGIN
      if (riskRank(decision.expectedRiskTier) < riskRank(effectiveRisk)) {
        return this.failClosed(
          "RISK_TIER_MISMATCH",
          `ORIGIN expected ${decision.expectedRiskTier} but screen classified as ${effectiveRisk}`,
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }

      // 10. Require valid single-use UI_BUTTON approval token for every mutating action
      if (!approvalToken) {
        return this.failClosed(
          "APPROVAL_REQUIRED",
          "Mutating action requires single-use UI_BUTTON approval token",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }
      if (approvalToken.source !== ApprovalSourceEnum.UI_BUTTON) {
        return this.failClosed(
          "APPROVAL_SOURCE_REJECTED",
          "Approval token source must be UI_BUTTON",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }
      if (approvalToken.epoch !== this.epoch) {
        return this.failClosed(
          "APPROVAL_EXPIRED",
          "Approval token invalidated by epoch change",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }
      if (this.usedApprovalIds.has(approvalToken.tokenId)) {
        return this.failClosed(
          "APPROVAL_REPLAYED",
          "Approval token already consumed (1 approval = max 1 action)",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }
      if (nowMs > approvalToken.expiresAtMs || nowMs < approvalToken.issuedAtMs) {
        return this.failClosed(
          "APPROVAL_EXPIRED",
          "Approval token expired or not yet valid",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          false,
        );
      }
      if (
        approvalToken.actionId !== decision.actionId ||
        approvalToken.targetSlotId !== decision.targetSlotId ||
        riskRank(approvalToken.approvedRiskTier) < riskRank(effectiveRisk)
      ) {
        return this.failClosed(
          "APPROVAL_MISMATCH",
          "Approval token does not match action/slot/riskTier",
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }

      // 11. Cooldown >= 1500ms check
      if (this.lastActionAtMs !== null && nowMs - this.lastActionAtMs < COOLDOWN_MS) {
        return this.failClosed(
          "COOLDOWN_ACTIVE",
          `Cooldown active: ${nowMs - this.lastActionAtMs}ms < ${COOLDOWN_MS}ms`,
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          false,
        );
      }

      // 12. Sliding window 1 minute max 10 actions check
      this.actionTimestamps = this.actionTimestamps.filter((t) => nowMs - t < RATE_WINDOW_MS);
      if (this.actionTimestamps.length >= MAX_ACTIONS_PER_MINUTE) {
        return this.failClosed(
          "RATE_LIMIT_EXCEEDED",
          `Rate limit exceeded: max ${MAX_ACTIONS_PER_MINUTE} actions per ${RATE_WINDOW_MS}ms`,
          nowMs,
          decision.actionId,
          decision.targetSlotId,
          effectiveRisk,
          true,
        );
      }

      // 13. Commit single-use token & timestamps
      this.usedApprovalIds.add(approvalToken.tokenId);
      this.lastActionAtMs = nowMs;
      this.actionTimestamps.push(nowMs);

      if (!this.persist(nowMs)) return this.persistenceFailure(nowMs);
      this.auditLog.push({
        timestampMs: nowMs,
        event: "EXECUTED",
        actionId: decision.actionId,
        targetSlotId: decision.targetSlotId,
        riskTier: effectiveRisk,
        reasonCode: "AUTHORIZED_ONE_SHOT",
      });
      return { ok: true, value: decision };
    } catch {
      return this.failClosed(
        "INTERNAL_ERROR",
        "Unexpected exception inside IPC boundary (fail-closed)",
        Number.isFinite(params.nowMs) ? params.nowMs : 0,
        OriginActionEnum.NO_OP,
        AllowedSlotEnum.NONE,
        RiskTierEnum.RED,
        true,
      );
    }
  }

  private failClosed(
    code: ValidationFailure["code"],
    message: string,
    nowMs: number,
    actionId: OriginActionId,
    targetSlotId: AllowedSlotId,
    riskTier: RiskTier,
    shouldDisarm: boolean,
  ): ValidationFailure {
    if (shouldDisarm) {
      this.armState = ArmStateEnum.DISARMED;
      this.epoch += 1;
      this.lastDisarmReason = `${code}:${message}`;
    }
    this.auditLog.push({
      timestampMs: Number.isFinite(nowMs) ? nowMs : 0,
      event: shouldDisarm ? "DISARMED" : "DENIED",
      actionId,
      targetSlotId,
      riskTier,
      reasonCode: code,
    });
    if (shouldDisarm) this.persist(nowMs);
    return {
      ok: false,
      code,
      message,
      disarmed: shouldDisarm || this.armState === ArmStateEnum.DISARMED,
    };
  }
}
