// Safety kernel for autonomous self-improvement (2026-12-23).
//
// Purpose: the single fail-closed gate that ORIGIN/SOLA self-update,
// self-repair and agent execution must pass when the owner is absent.
// It unifies the five standing rules that were previously scattered
// across JARVIS voice stop, agent approval tokens, provider evidence
// catalogs and outgoing PII guards:
//
//   1. Cost is exactly $0.00 (evidence-backed, not assumed).
//   2. No personal information leaves the device/service boundary.
//   3. No training use and zero data retention on every route.
//   4. Consequential actions are approved ONLY by an on-screen button
//      press. Voice, chat text, operator API calls and the agent
//      itself can never approve publish / merge / external send /
//      billing / permission change / self-update application.
//   5. Emergency stop: anyone, any voice, any surface can stop.
//      Stopping is sticky and fail-safe; resuming requires a fresh
//      screen-button approval. Voice/chat can never resume.
//
// This module makes no external calls, stores no payload content
// (audit entries carry digests and reason codes only), and denies by
// default: any missing, expired, future-dated or unverifiable input
// is a refusal, never a pass.
//
// Honest limitation: a pure module cannot prove a physical button
// press. It enforces the contract (source kind, operation binding,
// short TTL, single use, nonce) so that UI wiring only has one
// lawful call site: the button handler. Wiring into production
// paths is a separate, owner-approved step; until then this kernel
// is additive and changes no existing behaviour.

import { createHash, randomBytes } from 'node:crypto';

export type SafetyActionClass =
  | 'status_read'
  | 'prepare' // draft / plan / local test: reversible, no external effect
  | 'execute_local'
  | 'external_send'
  | 'merge'
  | 'publish'
  | 'billing'
  | 'permission_change'
  | 'self_update_apply';

export type ApprovalSource =
  | 'screen_button'
  | 'voice'
  | 'chat_text'
  | 'operator_api'
  | 'agent_self'
  | 'schedule'
  | 'unknown';

/** Classes that change the outside world or the product itself. */
export const CONSEQUENTIAL_CLASSES: ReadonlySet<SafetyActionClass> = new Set([
  'external_send',
  'merge',
  'publish',
  'billing',
  'permission_change',
  'self_update_apply',
]);

export interface RouteEvidence {
  /** Exact price. Anything other than literal 0 is refused. */
  costUsd: number;
  zeroDataRetention: boolean;
  trainingUse: boolean;
  /** ISO timestamps. verifiedAt must be in the past, reviewAfter in the future. */
  verifiedAt: string;
  reviewAfter: string;
}

export interface SafetyDecision {
  allowed: boolean;
  /** Stable reason codes only. Never contains payload text. */
  reasons: string[];
}

export interface ScreenApproval {
  token: string;
  actionClass: SafetyActionClass;
  operationDigest: string;
  expiresAt: number;
}

const APPROVAL_TTL_MS = 2 * 60 * 1000;
const MAX_PENDING = 256;

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort().map((k) => `${JSON.stringify(k)}:${canonical(object[k])}`).join(',')}}`;
}

export function operationDigestOf(operation: unknown): string {
  return sha256(canonical(operation));
}

// ---------------------------------------------------------------------------
// Outgoing payload inspection (personal information / secrets).
// Normalizes full-width and separator tricks before matching so that
// ０９０-１２３４-５６７８ or "1234 5678 9012" cannot slip past ASCII rules.
// Returns reason codes only; matched text is never returned or logged.
// ---------------------------------------------------------------------------

const PII_RULES: Array<{ code: string; pattern: RegExp }> = [
  { code: 'pii_email', pattern: /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i },
  { code: 'pii_phone', pattern: /(?:0\d{1,4}-\d{1,4}-\d{3,4}|0[789]0\d{8}|\+81\d{9,10})/ },
  { code: 'pii_postal_or_address', pattern: /〒?\d{3}-\d{4}/ },
  { code: 'secret_token', pattern: /(?:gsk_|sk-|AIza|ghp_|github_pat_|xox[baprs]-|Bearer\s+[A-Za-z0-9._-]{16,})/ },
  { code: 'secret_label', pattern: /(?:パスワード|暗証番号|password|passwd|cvv|秘密鍵|private[_ ]?key)/i },
];

export function inspectOutgoingText(payload: string): SafetyDecision {
  const reasons: string[] = [];
  // NFKC folds full-width digits/letters and the full-width ＠ to ASCII.
  const normalized = String(payload ?? '').normalize('NFKC');
  for (const rule of PII_RULES) {
    if (rule.pattern.test(normalized)) reasons.push(rule.code);
  }
  // Digit-run checks on a separator-stripped copy catch spaced or
  // hyphenated card / personal-number forms. Runs are length-checked
  // so ordinary short numbers and dates stay allowed.
  const digitRuns = normalized.match(/\d[\d -]{10,}\d/g) ?? [];
  for (const run of digitRuns) {
    const digits = run.replace(/\D/g, '');
    if (digits.length === 12) reasons.push('pii_personal_number_12');
    if (digits.length >= 13 && digits.length <= 19) reasons.push('pii_card_number');
  }
  const unique = [...new Set(reasons)];
  return { allowed: unique.length === 0, reasons: unique };
}

// ---------------------------------------------------------------------------
// Route evidence gate ($0 / ZDR / no training).
// ---------------------------------------------------------------------------

export function evaluateRouteEvidence(evidence: RouteEvidence | null | undefined, now = Date.now()): SafetyDecision {
  const reasons: string[] = [];
  if (!evidence) return { allowed: false, reasons: ['evidence_missing'] };
  if (evidence.costUsd !== 0) reasons.push('cost_not_zero');
  if (evidence.zeroDataRetention !== true) reasons.push('zdr_unconfirmed');
  if (evidence.trainingUse !== false) reasons.push('training_use_not_excluded');
  const verifiedAt = Date.parse(evidence.verifiedAt);
  const reviewAfter = Date.parse(evidence.reviewAfter);
  if (!Number.isFinite(verifiedAt) || !Number.isFinite(reviewAfter)) {
    reasons.push('evidence_dates_invalid');
  } else {
    if (verifiedAt > now) reasons.push('evidence_verified_in_future');
    if (reviewAfter <= now) reasons.push('evidence_expired');
    if (reviewAfter <= verifiedAt) reasons.push('evidence_window_invalid');
  }
  return { allowed: reasons.length === 0, reasons };
}

// ---------------------------------------------------------------------------
// Hash-chained audit log. Entries carry digests/reason codes only.
// ---------------------------------------------------------------------------

export interface SafetyAuditEntry {
  seq: number;
  at: number;
  event: string;
  actionClass: SafetyActionClass | 'emergency_stop' | 'resume';
  allowed: boolean;
  reasons: string[];
  operationDigest: string;
  prevHash: string;
  hash: string;
}

// ---------------------------------------------------------------------------
// Kernel
// ---------------------------------------------------------------------------

export interface SafetyKernelOptions {
  /** Env kill switch: ORIGIN_SAFETY_STOP=1 starts latched-stopped. */
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

export class SafetyKernel {
  #stopped: boolean;
  #stopSource: string | null = null;
  #pending = new Map<string, ScreenApproval & { used: boolean }>();
  #audit: SafetyAuditEntry[] = [];
  #now: () => number;

  constructor(options: SafetyKernelOptions = {}) {
    this.#now = options.now ?? Date.now;
    const env = options.env ?? process.env;
    this.#stopped = env.ORIGIN_SAFETY_STOP === '1';
    if (this.#stopped) this.#stopSource = 'env_kill_switch';
  }

  get stopped(): boolean {
    return this.#stopped;
  }

  get stopSource(): string | null {
    return this.#stopSource;
  }

  /** Anyone / any voice / any surface may stop. Always succeeds. */
  requestEmergencyStop(source: ApprovalSource | string): SafetyDecision {
    const already = this.#stopped;
    this.#stopped = true;
    this.#stopSource = String(source);
    // Pending approvals die with the stop: nothing pre-approved may
    // execute after a stop, even if the stop is later resumed.
    this.#pending.clear();
    this.#append('emergency_stop', 'emergency_stop', true, already ? ['already_stopped'] : [], '');
    return { allowed: true, reasons: already ? ['already_stopped'] : [] };
  }

  /**
   * Issue a single-use approval. Lawful only from a screen-button
   * handler; every other source kind is refused here, so voice/chat/
   * operator/agent code paths cannot mint approvals even by mistake.
   */
  issueScreenApproval(input: {
    source: ApprovalSource;
    actionClass: SafetyActionClass;
    operationDigest: string;
  }): { ok: true; approval: ScreenApproval } | { ok: false; reasons: string[] } {
    if (input.source !== 'screen_button') {
      this.#append('approval_issue_refused', input.actionClass, false, ['approval_source_not_screen_button'], input.operationDigest);
      return { ok: false, reasons: ['approval_source_not_screen_button'] };
    }
    if (this.#stopped && input.actionClass !== 'status_read') {
      // While stopped, the only issuable approval is the resume
      // approval, requested through resumeFromStop's own path.
      return { ok: false, reasons: ['emergency_stopped'] };
    }
    return { ok: true, approval: this.#mint(input.actionClass, input.operationDigest) };
  }

  /** Resume is a consequential act: screen button + fresh token only. */
  resumeFromStop(input: {
    source: ApprovalSource;
    approvalToken?: string;
  }): SafetyDecision {
    if (!this.#stopped) return { allowed: true, reasons: ['not_stopped'] };
    if (input.source !== 'screen_button') {
      this.#append('resume_refused', 'resume', false, ['resume_source_not_screen_button'], '');
      return { allowed: false, reasons: ['resume_source_not_screen_button'] };
    }
    // The resume token is minted by the button handler via
    // issueResumeApproval() immediately before this call and is
    // bound to the fixed resume digest, single-use, short TTL.
    const consumed = this.#consume(input.approvalToken, 'self_update_apply', RESUME_DIGEST);
    if (consumed === false) {
      this.#append('resume_refused', 'resume', false, ['resume_approval_invalid'], '');
      return { allowed: false, reasons: ['resume_approval_invalid'] };
    }
    this.#stopped = false;
    this.#stopSource = null;
    this.#append('resumed', 'resume', true, [], '');
    return { allowed: true, reasons: [] };
  }

  /** Button-handler-only mint for the resume token (works while stopped). */
  issueResumeApproval(source: ApprovalSource): { ok: true; approval: ScreenApproval } | { ok: false; reasons: string[] } {
    if (source !== 'screen_button') return { ok: false, reasons: ['approval_source_not_screen_button'] };
    return { ok: true, approval: this.#mint('self_update_apply', RESUME_DIGEST) };
  }

  /**
   * The one gate every autonomous step must pass.
   * - Stop latch blocks everything except status_read.
   * - Consequential classes need a valid screen-button approval
   *   bound to this exact operation digest.
   * - Any external route needs current $0/ZDR/no-training evidence.
   * - Any outgoing payload must pass PII/secret inspection.
   */
  evaluate(input: {
    actionClass: SafetyActionClass;
    operationDigest: string;
    approvalToken?: string;
    routeEvidence?: RouteEvidence | null;
    outgoingPayload?: string;
    usesExternalRoute?: boolean;
  }): SafetyDecision {
    const reasons: string[] = [];
    if (this.#stopped && input.actionClass !== 'status_read') reasons.push('emergency_stopped');

    if (CONSEQUENTIAL_CLASSES.has(input.actionClass)) {
      if (!this.#consume(input.approvalToken, input.actionClass, input.operationDigest)) {
        reasons.push('screen_approval_required');
      }
    }

    if (input.usesExternalRoute === true || input.routeEvidence !== undefined) {
      reasons.push(...evaluateRouteEvidence(input.routeEvidence, this.#now()).reasons);
    }

    if (input.outgoingPayload !== undefined) {
      reasons.push(...inspectOutgoingText(input.outgoingPayload).reasons);
    }

    const decision = { allowed: reasons.length === 0, reasons: [...new Set(reasons)] };
    this.#append('evaluate', input.actionClass, decision.allowed, decision.reasons, input.operationDigest);
    return decision;
  }

  auditLog(): readonly SafetyAuditEntry[] {
    return this.#audit;
  }

  verifyAuditChain(): boolean {
    let prev = GENESIS_HASH;
    for (const entry of this.#audit) {
      if (entry.prevHash !== prev) return false;
      const { hash, ...rest } = entry;
      if (sha256(canonical(rest)) !== hash) return false;
      prev = hash;
    }
    return true;
  }

  #mint(actionClass: SafetyActionClass, operationDigest: string): ScreenApproval {
    const now = this.#now();
    for (const [token, record] of this.#pending) {
      if (record.used || record.expiresAt <= now) this.#pending.delete(token);
    }
    while (this.#pending.size >= MAX_PENDING) {
      const oldest = this.#pending.keys().next().value as string | undefined;
      if (!oldest) break;
      this.#pending.delete(oldest);
    }
    const approval: ScreenApproval = {
      token: randomBytes(32).toString('base64url'),
      actionClass,
      operationDigest,
      expiresAt: now + APPROVAL_TTL_MS,
    };
    this.#pending.set(approval.token, { ...approval, used: false });
    return approval;
  }

  #consume(token: string | undefined, actionClass: SafetyActionClass, operationDigest: string): boolean {
    if (!token) return false;
    const record = this.#pending.get(token);
    if (!record || record.used || record.expiresAt <= this.#now()) return false;
    if (record.actionClass !== actionClass || record.operationDigest !== operationDigest) return false;
    record.used = true;
    this.#pending.delete(token);
    return true;
  }

  #append(event: string, actionClass: SafetyAuditEntry['actionClass'], allowed: boolean, reasons: string[], operationDigest: string): void {
    const prevHash = this.#audit.length ? this.#audit[this.#audit.length - 1].hash : GENESIS_HASH;
    const base = {
      seq: this.#audit.length,
      at: this.#now(),
      event,
      actionClass,
      allowed,
      reasons,
      operationDigest,
      prevHash,
    };
    this.#audit.push({ ...base, hash: sha256(canonical(base)) });
  }
}

const GENESIS_HASH = '0'.repeat(64);
const RESUME_DIGEST = operationDigestOf({ action: 'safety_kernel_resume' });
