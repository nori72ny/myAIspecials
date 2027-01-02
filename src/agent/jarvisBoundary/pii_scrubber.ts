/**
 * JARVIS Step 1: Pure PII Scrubber & Structural Cloud-Send Gate
 * External dependencies: NONE (pure TypeScript)
 *
 * Design invariants:
 * - All scrubbing functions are pure (immutable input, zero I/O, zero global state).
 * - Phone numbers, emails, card-like digit sequences, password fields, and editable input values
 *   are removed/masked BEFORE screen labels cross the local consumer boundary.
 * - Raw screen text, raw audio, and screenshots CANNOT be passed to the cloud sender:
 *   enforced structurally at BOTH compile-time (branded enum-only CloudSafeEvent type)
 *   AND runtime (strict allowlist validator inside sendCloudSafeEvent).
 */

import {
  AllowedSlotEnum,
  DenylistCategoryEnum,
  IPC_SCHEMA_VERSION,
  RiskTierEnum,
  UiRoleEnum,
  evaluateDenylist,
  hasPromptInjectionSignal,
  normalizeForInspection,
  type AllowedSlotId,
  type DenylistCategory,
  type RawScreenNode,
  type RiskTier,
  type ScreenContext,
} from "./ipc_boundary.js";

// ============================================================================
// Redaction Tokens
// ============================================================================

export const MASK_PHONE = "[MASKED_PHONE]" as const;
export const MASK_EMAIL = "[MASKED_EMAIL]" as const;
export const MASK_CARD = "[MASKED_CARD]" as const;
export const MASK_PASSWORD = "[MASKED_PASSWORD]" as const;
export const MASK_INPUT = "[REDACTED_INPUT]" as const;
export const MASK_SECRET = "[MASKED_SECRET]" as const;
export const MASK_OTP = "[MASKED_OTP]" as const;
export const MASK_MYNUMBER = "[MASKED_ID]" as const;

export interface ScrubbedNode {
  readonly nodeId: string;
  readonly slotId: AllowedSlotId;
  readonly role: string;
  readonly scrubbedLabel: string;
  readonly scrubbedDescription: string;
  readonly redactionsApplied: readonly string[];
  readonly isPasswordField: boolean;
  readonly isEditableField: boolean;
  readonly injectionSignalDetected: boolean;
}

export interface ScrubbedScreenResult {
  readonly denylistBlocked: boolean;
  readonly denylistCategory: DenylistCategory;
  readonly labelsForwarded: boolean;
  readonly clickEnabled: boolean;
  readonly nodes: readonly ScrubbedNode[];
  readonly totalRedactions: number;
}

// ============================================================================
// Pure Text Scrubbing Helpers
// ============================================================================

const ZERO_WIDTH_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

// JWT (header.payload.sig) or common API key prefixes
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g;
const API_KEY_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._-]{16,})/gi;

// Email (standard + obfuscated after NFKC normalization)
const EMAIL_RE =
  /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const EMAIL_OBFUSCATED_RE =
  /\b[A-Za-z0-9._%+-]+\s*(?:\[at\]|\(at\))\s*[A-Za-z0-9-]+(?:\s*(?:\[dot\]|\(dot\)|\.)\s*[A-Za-z0-9-]+)+\b/gi;

// Candidate card-like sequences (13 to 19 digits with optional space/hyphen separators)
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;

// Phone numbers: international (+81...), Japanese mobile/landline with or without separators
const PHONE_INTL_RE = /(?<![A-Za-z0-9])\+\d{1,3}[ -.]?(?:\(\d{1,4}\)|\d{1,4})(?:[ -.]?\d{2,4}){2,4}(?!\d)/g;
const PHONE_JP_HYPHEN_RE = /(?<!\d)(?:\(?0\d{1,4}\)?)[ -.]\d{1,4}[ -.]\d{3,4}(?!\d)/g;
const PHONE_JP_COMPACT_RE = /(?<!\d)0(?:[789]0\d{8}|[1-9]\d{8,9})(?!\d)/g;
const PHONE_US_RE = /(?<!\d)\(?\d{3}\)?[ -.]\d{3}[ -.]\d{4}(?!\d)/g;

// OTP / verification code proximity pattern (4-8 digits near OTP/code keywords)
const OTP_CONTEXT_RE =
  /((?:OTP|2FA|MFA|認証コード|確認コード|ワンタイム|セキュリティコード|verification\s+code|passcode|pin)\s*[:：\-]?\s*)(\d{4,8})(?!\d)/gi;

// Japanese MyNumber-like 12-digit sequence (hyphen/space separated or compact)
const MYNUMBER_RE = /(?<!\d)\d{4}[ -]?\d{4}[ -]?\d{4}(?!\d)/g;

const PASSWORD_META_RE = /password|passwd|passcode|pin_entry|pin_code|secret|pwd|暗証番号|パスワード/i;
const EDITABLE_HINT_VALUE_RE = /入力中|typed|current_value/i;

function digitsOnly(value: string): string {
  return value.replace(/\D/g, "");
}

function passesLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let doubleDigit = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (doubleDigit) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleDigit = !doubleDigit;
  }
  return sum % 10 === 0;
}

function looksLikeCardSequence(candidate: string): boolean {
  const digits = digitsOnly(candidate);
  if (digits.length < 13 || digits.length > 19) return false;
  if (passesLuhn(digits)) return true;
  // Fail-closed: mask grouped 4-4-4-4 / 4-6-5 / 16-digit sequences even if synthetic/non-Luhn.
  if (digits.length === 16) return true;
  if (/^\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{1,7}$/.test(candidate.trim())) return true;
  if (/^\d{4}[ -]\d{6}[ -]\d{5}$/.test(candidate.trim())) return true;
  return false;
}

export const MAX_SCRUB_INPUT_CHARS = 4096 as const;

export function scrubText(raw: string): {
  readonly text: string;
  readonly redactions: readonly string[];
} {
  const redactions: string[] = [];

  // Bound regex work (ReDoS / DoS guard): overlong labels are truncated and the tail is dropped.
  if (raw.length > MAX_SCRUB_INPUT_CHARS) {
    redactions.push("INPUT_TRUNCATED");
    raw = raw.slice(0, MAX_SCRUB_INPUT_CHARS);
  }

  // Normalize fullwidth chars (e.g. ０９０, ＠, ．) and remove invisible spoofing controls.
  let out = raw.normalize("NFKC").replace(ZERO_WIDTH_BIDI_RE, "");

  // 1. Secrets / tokens / JWT
  out = out.replace(JWT_RE, () => {
    redactions.push("JWT");
    return MASK_SECRET;
  });
  out = out.replace(API_KEY_RE, () => {
    redactions.push("API_KEY");
    return MASK_SECRET;
  });

  // 2. Email addresses
  out = out.replace(EMAIL_RE, () => {
    redactions.push("EMAIL");
    return MASK_EMAIL;
  });
  out = out.replace(EMAIL_OBFUSCATED_RE, () => {
    redactions.push("EMAIL_OBFUSCATED");
    return MASK_EMAIL;
  });

  // 3. Card-like digit sequences (must run BEFORE phone/12-digit checks)
  out = out.replace(CARD_CANDIDATE_RE, (match) => {
    if (looksLikeCardSequence(match)) {
      redactions.push("CARD");
      return MASK_CARD;
    }
    return match;
  });

  // 4. Phone numbers (intl -> JP hyphen -> JP compact -> US)
  out = out.replace(PHONE_INTL_RE, () => {
    redactions.push("PHONE_INTL");
    return MASK_PHONE;
  });
  out = out.replace(PHONE_JP_HYPHEN_RE, () => {
    redactions.push("PHONE_JP");
    return MASK_PHONE;
  });
  out = out.replace(PHONE_JP_COMPACT_RE, () => {
    redactions.push("PHONE_JP_COMPACT");
    return MASK_PHONE;
  });
  out = out.replace(PHONE_US_RE, () => {
    redactions.push("PHONE_US");
    return MASK_PHONE;
  });

  // 5. OTP / verification code in labeled context
  out = out.replace(OTP_CONTEXT_RE, (_full, prefix: string) => {
    redactions.push("OTP");
    return `${prefix}${MASK_OTP}`;
  });

  // 6. 12-digit ID / MyNumber-like sequences
  out = out.replace(MYNUMBER_RE, () => {
    redactions.push("ID_12DIGIT");
    return MASK_MYNUMBER;
  });

  return {
    text: out.trim().slice(0, MAX_SCRUB_INPUT_CHARS),
    redactions: Object.freeze(redactions),
  };
}

function isPasswordNode(node: RawScreenNode): boolean {
  if (node.isPassword === true) return true;
  const meta = `${node.inputType ?? ""} ${node.resourceId ?? ""}`;
  if (PASSWORD_META_RE.test(meta)) return true;
  const labelHint = `${node.hint ?? ""}`;
  if (PASSWORD_META_RE.test(labelHint) && node.isEditable === true) return true;
  return false;
}

function isEditableNode(node: RawScreenNode): boolean {
  if (node.isEditable === true) return true;
  if (node.role === UiRoleEnum.EDIT_TEXT) return true;
  if (typeof node.inputType === "string" && node.inputType.trim().length > 0) return true;
  if (typeof node.resourceId === "string" && EDITABLE_HINT_VALUE_RE.test(node.resourceId)) {
    return true;
  }
  return false;
}

/**
 * Pure function: scrubs a single UI node before its label is exposed downstream.
 * - Password fields: completely replaced with [MASKED_PASSWORD].
 * - Editable input fields: contents completely replaced with [REDACTED_INPUT].
 * - All other nodes: scrubbed for phone, email, card-like digits, JWT/API keys, OTP, 12-digit IDs.
 */
export function scrubScreenNode(node: RawScreenNode): ScrubbedNode {
  const redactions: string[] = [];
  const passwordField = isPasswordNode(node);
  const editableField = isEditableNode(node);
  const injectionDetected =
    hasPromptInjectionSignal(node.text) ||
    hasPromptInjectionSignal(node.contentDescription) ||
    hasPromptInjectionSignal(node.hint);

  if (passwordField) {
    redactions.push("PASSWORD_FIELD");
    return Object.freeze({
      nodeId: node.nodeId,
      slotId: node.slotId ?? AllowedSlotEnum.NONE,
      role: node.role ?? UiRoleEnum.UNKNOWN,
      scrubbedLabel: MASK_PASSWORD,
      scrubbedDescription: MASK_PASSWORD,
      redactionsApplied: Object.freeze(redactions),
      isPasswordField: true,
      isEditableField: true,
      injectionSignalDetected: injectionDetected,
    });
  }

  if (editableField) {
    redactions.push("EDITABLE_INPUT_CONTENT");
    return Object.freeze({
      nodeId: node.nodeId,
      slotId: node.slotId ?? AllowedSlotEnum.NONE,
      role: node.role ?? UiRoleEnum.EDIT_TEXT,
      scrubbedLabel: MASK_INPUT,
      scrubbedDescription: MASK_INPUT,
      redactionsApplied: Object.freeze(redactions),
      isPasswordField: false,
      isEditableField: true,
      injectionSignalDetected: injectionDetected,
    });
  }

  const labelResult = scrubText(node.text ?? "");
  const descResult = scrubText(node.contentDescription ?? "");
  redactions.push(...labelResult.redactions, ...descResult.redactions);

  return Object.freeze({
    nodeId: node.nodeId,
    slotId: node.slotId ?? AllowedSlotEnum.NONE,
    role: node.role ?? UiRoleEnum.UNKNOWN,
    scrubbedLabel: normalizeForInspection(labelResult.text),
    scrubbedDescription: normalizeForInspection(descResult.text),
    redactionsApplied: Object.freeze(redactions),
    isPasswordField: false,
    isEditableField: false,
    injectionSignalDetected: injectionDetected,
  });
}

/**
 * Pure function: scrubs an entire screen context.
 * On Denylist match (or missing packageName), stops label forwarding completely
 * (returns empty nodes[]) and forces clickEnabled = false.
 */
export function scrubScreenForLocalConsumer(screen: ScreenContext): ScrubbedScreenResult {
  const denylist = evaluateDenylist(screen);
  if (denylist.blocked) {
    return Object.freeze({
      denylistBlocked: true,
      denylistCategory: denylist.category,
      labelsForwarded: false,
      clickEnabled: false,
      nodes: Object.freeze([]),
      totalRedactions: 0,
    });
  }

  const nodes = screen.nodes.map((n) => scrubScreenNode(n));
  const totalRedactions = nodes.reduce((acc, n) => acc + n.redactionsApplied.length, 0);

  return Object.freeze({
    denylistBlocked: false,
    denylistCategory: DenylistCategoryEnum.NONE,
    labelsForwarded: true,
    clickEnabled: true,
    nodes: Object.freeze(nodes),
    totalRedactions,
  });
}

// ============================================================================
// Structural Cloud-Send Gate (NO raw screen text / audio / screenshot path)
// ============================================================================

export const CloudEventTypeEnum = {
  INTENT_REQUEST: "INTENT_REQUEST",
  RISK_NOTICE: "RISK_NOTICE",
  DENYLIST_BLOCK_NOTICE: "DENYLIST_BLOCK_NOTICE",
  DISARM_NOTICE: "DISARM_NOTICE",
  HEALTH_PING: "HEALTH_PING",
} as const;
export type CloudEventType = (typeof CloudEventTypeEnum)[keyof typeof CloudEventTypeEnum];

export const CloudIntentIdEnum = {
  NONE: "NONE",
  INTENT_SUMMARIZE_STATUS: "INTENT_SUMMARIZE_STATUS",
  INTENT_ASK_CONFIRM_UI: "INTENT_ASK_CONFIRM_UI",
  INTENT_REPORT_AMBER: "INTENT_REPORT_AMBER",
  INTENT_REPORT_BLOCKED: "INTENT_REPORT_BLOCKED",
  INTENT_NAVIGATE_BACK: "INTENT_NAVIGATE_BACK",
  INTENT_NAVIGATE_HOME: "INTENT_NAVIGATE_HOME",
} as const;
export type CloudIntentId = (typeof CloudIntentIdEnum)[keyof typeof CloudIntentIdEnum];

/**
 * Private unexported brand symbol. External callers cannot forge a CloudSafeEvent.
 */
declare const CLOUD_SAFE_BRAND: unique symbol;

/**
 * Strict payload shape permitted on any cloud egress path.
 * Notice: NO free-form string, NO label, NO audio buffer, NO image/screenshot field exists.
 */
export interface CloudSafeEvent {
  readonly [CLOUD_SAFE_BRAND]: true;
  readonly schemaVersion: typeof IPC_SCHEMA_VERSION;
  readonly eventType: CloudEventType;
  readonly intentId: CloudIntentId;
  readonly riskTier: RiskTier;
  readonly denylistCategory: DenylistCategory;
  readonly nodeCountBucket: 0 | 1 | 2 | 3; // 0=empty, 1=1-5, 2=6-20, 3=21+
  readonly bucketedTimestampMs: number; // rounded down to 60_000ms bucket
}

const CLOUD_EVENT_TYPES = new Set<string>(Object.values(CloudEventTypeEnum));
const CLOUD_INTENT_IDS = new Set<string>(Object.values(CloudIntentIdEnum));
const RISK_TIER_SET = new Set<string>(Object.values(RiskTierEnum));
const DENYLIST_SET = new Set<string>(Object.values(DenylistCategoryEnum));

const ALLOWED_CLOUD_KEYS = new Set<string>([
  "schemaVersion",
  "eventType",
  "intentId",
  "riskTier",
  "denylistCategory",
  "nodeCountBucket",
  "bucketedTimestampMs",
]);

function bucketNodeCount(count: number): 0 | 1 | 2 | 3 {
  if (!Number.isFinite(count) || count <= 0) return 0;
  if (count <= 5) return 1;
  if (count <= 20) return 2;
  return 3;
}

/**
 * Only authorized constructor for CloudSafeEvent.
 * Accepts strictly fixed enums and coarse counts/timestamps (never raw text/audio/images).
 */
export function buildCloudSafeEvent(input: {
  readonly eventType: CloudEventType;
  readonly intentId: CloudIntentId;
  readonly riskTier: RiskTier;
  readonly denylistCategory: DenylistCategory;
  readonly nodeCount: number;
  readonly nowMs: number;
}): CloudSafeEvent {
  if (!CLOUD_EVENT_TYPES.has(input.eventType)) {
    throw new Error("CLOUD_EGRESS_REJECTED: invalid eventType");
  }
  if (!CLOUD_INTENT_IDS.has(input.intentId)) {
    throw new Error("CLOUD_EGRESS_REJECTED: invalid intentId");
  }
  if (!RISK_TIER_SET.has(input.riskTier)) {
    throw new Error("CLOUD_EGRESS_REJECTED: invalid riskTier");
  }
  if (!DENYLIST_SET.has(input.denylistCategory)) {
    throw new Error("CLOUD_EGRESS_REJECTED: invalid denylistCategory");
  }
  if (!Number.isFinite(input.nowMs) || input.nowMs < 0) {
    throw new Error("CLOUD_EGRESS_REJECTED: invalid timestamp");
  }

  const event = {
    schemaVersion: IPC_SCHEMA_VERSION,
    eventType: input.eventType,
    intentId: input.intentId,
    riskTier: input.riskTier,
    denylistCategory: input.denylistCategory,
    nodeCountBucket: bucketNodeCount(input.nodeCount),
    bucketedTimestampMs: Math.floor(input.nowMs / 60_000) * 60_000,
  };

  return Object.freeze(event) as CloudSafeEvent;
}

/**
 * Runtime structural firewall guaranteeing no raw text, audio, screenshot,
 * or unexpected properties can ever leave via the cloud transport.
 */
export function assertCloudSafeEvent(candidate: unknown): asserts candidate is CloudSafeEvent {
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    throw new Error("CLOUD_EGRESS_BLOCKED: payload must be a plain structured object");
  }
  if (candidate instanceof Uint8Array || candidate instanceof ArrayBuffer) {
    throw new Error("CLOUD_EGRESS_BLOCKED: binary payloads (audio/screenshot) are forbidden");
  }
  const proto = Object.getPrototypeOf(candidate);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error("CLOUD_EGRESS_BLOCKED: non-plain object prototype forbidden");
  }

  const record = candidate as Record<string, unknown>;
  const keys = Object.getOwnPropertyNames(record);
  for (const key of keys) {
    if (!ALLOWED_CLOUD_KEYS.has(key)) {
      throw new Error(`CLOUD_EGRESS_BLOCKED: forbidden or unknown field '${key}'`);
    }
  }
  for (const reqKey of ALLOWED_CLOUD_KEYS) {
    if (!(reqKey in record)) {
      throw new Error(`CLOUD_EGRESS_BLOCKED: missing required field '${reqKey}'`);
    }
  }

  if (record.schemaVersion !== IPC_SCHEMA_VERSION) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid schemaVersion");
  }
  if (typeof record.eventType !== "string" || !CLOUD_EVENT_TYPES.has(record.eventType)) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid eventType");
  }
  if (typeof record.intentId !== "string" || !CLOUD_INTENT_IDS.has(record.intentId)) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid intentId");
  }
  if (typeof record.riskTier !== "string" || !RISK_TIER_SET.has(record.riskTier)) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid riskTier");
  }
  if (
    typeof record.denylistCategory !== "string" ||
    !DENYLIST_SET.has(record.denylistCategory)
  ) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid denylistCategory");
  }
  if (
    record.nodeCountBucket !== 0 &&
    record.nodeCountBucket !== 1 &&
    record.nodeCountBucket !== 2 &&
    record.nodeCountBucket !== 3
  ) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid nodeCountBucket");
  }
  if (
    typeof record.bucketedTimestampMs !== "number" ||
    !Number.isFinite(record.bucketedTimestampMs) ||
    record.bucketedTimestampMs < 0 ||
    record.bucketedTimestampMs % 60_000 !== 0
  ) {
    throw new Error("CLOUD_EGRESS_BLOCKED: invalid bucketedTimestampMs");
  }
}

export type CloudTransport = (event: Readonly<Omit<CloudSafeEvent, typeof CLOUD_SAFE_BRAND>>) => void;

export interface CloudSender {
  send(event: CloudSafeEvent): void;
}

/**
 * Factory creating the ONLY sanctioned cloud egress sender.
 * Compile-time signature accepts CloudSafeEvent ONLY.
 * Runtime performs strict allowlist validation and passes a fresh frozen copy.
 */
export function createCloudSender(transport: CloudTransport): CloudSender {
  return Object.freeze({
    send(event: CloudSafeEvent): void {
      assertCloudSafeEvent(event);
      const copy = Object.freeze({
        schemaVersion: event.schemaVersion,
        eventType: event.eventType,
        intentId: event.intentId,
        riskTier: event.riskTier,
        denylistCategory: event.denylistCategory,
        nodeCountBucket: event.nodeCountBucket,
        bucketedTimestampMs: event.bucketedTimestampMs,
      });
      transport(copy as Readonly<Omit<CloudSafeEvent, typeof CLOUD_SAFE_BRAND>>);
    },
  });
}
