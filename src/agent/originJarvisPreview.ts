// JARVIS read-only limited preview (?jarvis=preview, default OFF).
// Dangerous / external / write steps are never executed: they only produce
// an approval card that terminates fail-closed. Cost $0, no external send,
// no personal data retained (audit keeps hashes only), no learning use.
//
// External re-inspection P0 fixes (2026-12-21):
// - Approval wording/card fields come from one facts source (no contradiction
//   between the plan, impact, basis and button label).
// - Emergency-stop latch persists in local storage (no personal data), so a
//   reload or a dropped ?jarvis=preview flag cannot silently clear a stop.
// - Stop request and stop confirmation are distinct phases; if the latch
//   cannot be persisted the stop is reported as unconfirmed, never as done.
// - Safety pill is derived from verifiable state; on any fault it stops
//   asserting safety and says execution is withheld.
// - Terminal state is set exactly once; a second card cannot replace an
//   active card (double-execution / sheet-conflict guard).

export type JarvisStepCategory = 'read' | 'transform' | 'write' | 'external' | 'irreversible' | 'unknown';

export const JARVIS_STEP_WORDING: Record<JarvisStepCategory, string> = {
  read: '情報を読み取ります',
  transform: '読み取った内容をまとめます',
  write: 'この端末の中に保存します（今は実行しません）',
  external: '外のサービスへ送る操作が含まれます（今は実行しません）',
  irreversible: '元に戻せない操作が含まれます（今は実行しません）',
  unknown: '内容を確認できない操作が含まれます（今は実行しません）',
};

const BLOCKED: ReadonlySet<JarvisStepCategory> = new Set(['write', 'external', 'irreversible', 'unknown']);
export const JARVIS_SAFETY_LINE = '個人情報未送信・0円・学習なし';
export const JARVIS_SAFETY_PILL = '送信なし・0円・学習なし';
export const JARVIS_SAFETY_FAULT_PILL = '安全状態を確認できません・実行しません';
export const JARVIS_RECOVERY_REASONS = ['内容を確認しました', '誤って止めました', '直し終わりました'] as const;
export const JARVIS_HALT_LATCH_KEY = 'origin-jarvis-halt-latch-v1';

export function resolveJarvisPreview(search: string): boolean {
  return new URLSearchParams(search).get('jarvis') === 'preview';
}
export function jarvisPreviewEnabled(): boolean {
  return typeof window !== 'undefined' && resolveJarvisPreview(window.location.search);
}

// --- Emergency-stop latch (persists across reload / flag drop) -------------
export type JarvisStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};
export type JarvisLatchState = 'halted' | 'clear' | 'unknown';

function defaultStorage(): JarvisStorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readJarvisHaltLatch(storage: JarvisStorageLike | null = defaultStorage()): JarvisLatchState {
  if (!storage) return 'unknown';
  try {
    return storage.getItem(JARVIS_HALT_LATCH_KEY) === 'halted' ? 'halted' : 'clear';
  } catch {
    return 'unknown';
  }
}

function writeJarvisHaltLatch(storage: JarvisStorageLike | null, halted: boolean): boolean {
  if (!storage) return false;
  try {
    if (halted) storage.setItem(JARVIS_HALT_LATCH_KEY, 'halted');
    else storage.removeItem(JARVIS_HALT_LATCH_KEY);
    return readJarvisHaltLatch(storage) === (halted ? 'halted' : 'clear');
  } catch {
    return false;
  }
}

/**
 * Safety state and display state are separate (P0, 2026-12-28):
 * a persisted emergency stop stays in force (approvals invalid, recovery
 * reason required) regardless of the URL, but it must not occupy the
 * normal top page. The full panel is shown only on the limited
 * ?jarvis=preview URL; on the normal top a halted latch shows only a
 * small status notice pointing to the limited URL.
 */
export type JarvisDockDisplay = 'full' | 'status' | 'hidden';

export function jarvisDockDisplay(
  search?: string,
  storage: JarvisStorageLike | null = defaultStorage(),
): JarvisDockDisplay {
  const s = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  if (resolveJarvisPreview(s)) return 'full';
  return readJarvisHaltLatch(storage) === 'halted' ? 'status' : 'hidden';
}

export function jarvisDockVisible(
  search?: string,
  storage: JarvisStorageLike | null = defaultStorage(),
): boolean {
  return jarvisDockDisplay(search, storage) !== 'hidden';
}

// --- Approval card facts: single source for wording and screen -------------
export type JarvisCardFacts = {
  blocked: number;
  title: string;
  impact: string;
  basis: string;
  reversibility: string;
  approveLabel: string;
  note: string;
};

export function jarvisCardFacts(steps: readonly JarvisStepCategory[]): JarvisCardFacts {
  const blocked = steps.filter((s) => BLOCKED.has(s)).length;
  if (blocked > 0) {
    return {
      blocked,
      title: 'この計画は実行できません。内容を確認しますか？',
      impact: '実行しません。外部送信・保存・変更は行いません',
      basis: `確認が必要な操作が${blocked}件含まれるため、承認してもここで止まります`,
      reversibility: '何も実行しないため、元に戻す必要はありません',
      approveLabel: '内容を確認した（実行せず止める）',
      note: `確認が必要な操作が${blocked}件あります。承認しても危険な操作は実行せず、ここで止まります。`,
    };
  }
  return {
    blocked,
    title: '読み取りだけの確認を進めますか？',
    impact: 'この画面の表示だけ（外部送信・保存・変更なし）',
    basis: '読み取り専用の計画です。外部送信・書き込みは含みません',
    reversibility: 'その場で止められます。変更は加えません',
    approveLabel: '確認を終える（外部送信・保存なし）',
    note: '危険な操作は含まれていません。',
  };
}

export function jarvisApprovalWording(steps: readonly JarvisStepCategory[]): string {
  const facts = jarvisCardFacts(steps);
  return [
    facts.title,
    ...steps.map((s, i) => `${i + 1}. ${JARVIS_STEP_WORDING[s] ?? JARVIS_STEP_WORDING.unknown}`),
    facts.note,
    '個人情報は送りません。費用は0円です。学習には使いません。',
    '声やチャットの「はい」では承認になりません。画面のボタンで選んでください。',
  ].join('\n');
}

// FNV-1a chain hash: tamper-evident audit without retaining raw content.
function chainHash(prev: string, payload: string): string {
  let h = 0x811c9dc5;
  const s = `${prev}|${payload}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

export type JarvisTerminal = { kind: 'success' | 'failure' | 'cancelled'; reason: string } | null;
export type JarvisAuditEntry = { seq: number; event: string; hash: string; atMs: number; from: string; to: string; costUsd: 0; executed: false };
export type JarvisStopPhase = 'none' | 'requested' | 'confirmed' | 'unconfirmed';
export type JarvisCoreOptions = {
  now?: () => number;
  /** Pass null to disable persistence (tests); undefined uses localStorage. */
  storage?: JarvisStorageLike | null;
};

export class OriginJarvisPreview {
  #now: () => number;
  #storage: JarvisStorageLike | null;
  #latchState: JarvisLatchState;
  #steps: JarvisStepCategory[] = [];
  #wording: string | null = null;
  #expiresAt = 0;
  #used = false;
  #halted = false;
  #stopPhase: JarvisStopPhase = 'none';
  #terminal: JarvisTerminal = null;
  #terminalTransitions = 0;
  #audit: JarvisAuditEntry[] = [];
  #generation = 0;
  get generation() { return this.#generation; }
  get costUsd() { return 0 as const; }
  #state() {
    return this.#stopPhase === 'requested' ? 'stop_requested'
      : this.#halted ? 'halted'
      : this.#terminal ? this.#terminal.kind
      : this.#wording ? 'awaiting' : 'idle';
  }

  constructor(nowOrOptions: (() => number) | JarvisCoreOptions = () => Date.now()) {
    const options: JarvisCoreOptions = typeof nowOrOptions === 'function' ? { now: nowOrOptions } : nowOrOptions;
    this.#now = options.now ?? (() => Date.now());
    this.#storage = options.storage === undefined ? defaultStorage() : options.storage;
    this.#latchState = readJarvisHaltLatch(this.#storage);
    if (this.#latchState === 'halted') {
      // A stop from before a reload / flag drop is restored, never cleared.
      this.#halted = true;
      this.#stopPhase = 'confirmed';
      this.#used = true;
      this.#terminal = { kind: 'failure', reason: 'EMERGENCY_STOP_RESTORED' };
      this.#terminalTransitions = 1;
      this.#log('emergency_stop_restored', 'idle');
    }
  }
  get halted() { return this.#halted; }
  get stopPhase() { return this.#stopPhase; }
  get latchState() { return this.#latchState; }
  get terminal() { return this.#terminal; }
  get terminalTransitions() { return this.#terminalTransitions; }
  get wording() { return this.#wording; }
  get blockedSteps() { return jarvisCardFacts(this.#steps).blocked; }
  get cardFacts() { return jarvisCardFacts(this.#steps); }
  get awaiting() { return !!this.#wording && !this.#terminal && !this.#halted; }
  get canApprove() { return !this.#halted && !this.#terminal && !!this.#wording && !this.#used && this.#now() <= this.#expiresAt; }
  get audit() { return [...this.#audit]; }
  get steps() { return [...this.#steps]; }
  get cardId() { return this.#wording ? chainHash('card', this.#wording).slice(0, 8) : null; }
  get auditHead() { return this.#audit.length ? this.#audit[this.#audit.length - 1].hash : null; }
  expiresInSec(): number { return Math.max(0, Math.ceil((this.#expiresAt - this.#now()) / 1000)); }

  /**
   * Safety assertion is earned, not decorative: it is only shown when the
   * audit chain verifies, the latch state is known, and a halt (if any) is
   * persisted. Otherwise the pill reports the fault and withholds execution.
   */
  get safetyVerified(): boolean {
    if (!this.verifyAudit()) return false;
    if (this.#latchState === 'unknown') return false;
    if (this.#halted && this.#latchState !== 'halted') return false;
    if (this.#stopPhase === 'requested' || this.#stopPhase === 'unconfirmed') return false;
    return true;
  }
  get safetyPill(): string {
    return this.safetyVerified ? JARVIS_SAFETY_PILL : JARVIS_SAFETY_FAULT_PILL;
  }

  #log(event: string, from = this.#state()) {
    const prev = this.#audit.length ? this.#audit[this.#audit.length - 1].hash : 'genesis';
    const seq = this.#audit.length + 1;
    const to = this.#state();
    this.#audit.push({ seq, event, atMs: this.#now(), from, to, costUsd: 0, executed: false,
      hash: chainHash(prev, `${event}:${seq}:${from}>${to}:${this.#now()}:0:false`) });
  }
  verifyAudit(): boolean {
    let prev = 'genesis';
    for (const e of this.#audit) {
      if (e.hash !== chainHash(prev, `${e.event}:${e.seq}:${e.from}>${e.to}:${e.atMs}:0:false`)) return false;
      prev = e.hash;
    }
    return true;
  }

  /** Terminal state is entered exactly once; later attempts are refused. */
  #setTerminal(terminal: NonNullable<JarvisTerminal>): boolean {
    if (this.#terminal) return false;
    this.#terminal = terminal;
    this.#terminalTransitions += 1;
    return true;
  }

  /** Expire an overdue card exactly once (called by the UI tick). */
  expireIfNeeded(): boolean {
    if (!this.awaiting || this.#now() <= this.#expiresAt) return false;
    this.#used = true;
    this.#generation += 1;
    this.#setTerminal({ kind: 'failure', reason: 'CARD_EXPIRED' });
    this.#log('card_expired', 'awaiting');
    return true;
  }

  start(steps: readonly JarvisStepCategory[]): { ok: boolean; reason?: string } {
    if (this.#halted) { this.#log('start_refused_halted'); return { ok: false, reason: 'EMERGENCY_HALTED' }; }
    if (!steps.length) return { ok: false, reason: 'EMPTY_PLAN' };
    this.expireIfNeeded();
    if (this.awaiting) {
      // One active card only: a second plan must not replace the sheet the
      // user is judging (sheet conflict / double-execution guard).
      this.#log('start_refused_card_active');
      return { ok: false, reason: 'CARD_ACTIVE' };
    }
    this.#steps = [...steps];
    this.#wording = jarvisApprovalWording(steps);
    this.#expiresAt = this.#now() + 120_000;
    this.#used = false;
    this.#terminal = null;
    this.#terminalTransitions = 0;
    this.#generation += 1;
    this.#log('card_issued', 'idle');
    return { ok: true };
  }

  approve(channel: string, displayedText: string, generation?: number): { ok: boolean; reason: string; executed: boolean } {
    if (this.#terminal && !this.#halted) { this.#log('approve_refused_terminal'); return { ok: false, reason: 'ALREADY_TERMINAL', executed: false }; }
    if (this.#halted) {
      this.#setTerminal({ kind: 'failure', reason: 'EMERGENCY_HALTED' });
      this.#log('approve_refused_halted');
      return { ok: false, reason: 'EMERGENCY_HALTED', executed: false };
    }
    if (this.#wording && this.#now() > this.#expiresAt) {
      this.expireIfNeeded();
      return { ok: false, reason: 'CARD_EXPIRED', executed: false };
    }
    if (channel !== 'screen' || displayedText !== this.#wording || this.#used || (generation !== undefined && generation !== this.#generation)) {
      this.#setTerminal({ kind: 'failure', reason: 'APPROVAL_REQUIRES_CARD' });
      this.#log('approve_refused');
      return { ok: false, reason: 'APPROVAL_REQUIRES_CARD', executed: false };
    }
    this.#used = true;
    if (this.blockedSteps > 0) {
      this.#setTerminal({ kind: 'failure', reason: 'FAIL_CLOSED_CATEGORY' });
      this.#log('blocked_fail_closed');
      return { ok: false, reason: 'FAIL_CLOSED_CATEGORY', executed: false };
    }
    // Read-only preview: no data access, no external send; confirmation only.
    this.#setTerminal({ kind: 'success', reason: 'READ_ONLY_CONFIRMED' });
    this.#log('read_only_confirmed');
    return { ok: true, reason: 'READ_ONLY_CONFIRMED', executed: false };
  }

  cancel(): void {
    if (this.#terminal) { this.#log('cancel_refused_terminal'); return; }
    this.#used = true;
    this.#expiresAt = 0;
    this.#generation += 1;
    this.#setTerminal({ kind: 'cancelled', reason: 'USER_CANCELLED' });
    this.#log('cancelled', 'awaiting');
  }

  /**
   * Phase 1 of emergency stop: the request immediately blocks approval, but
   * is NOT yet reported as stopped. Phase 2 confirms invalidation + latch.
   */
  requestEmergencyStop(): { ok: boolean; phase: JarvisStopPhase } {
    if (this.#halted) { this.#log('emergency_stop_refused_already_halted'); return { ok: false, phase: this.#stopPhase }; }
    const from = this.#state();
    this.#halted = true;
    this.#stopPhase = 'requested';
    this.#log('emergency_stop_requested', from);
    return { ok: true, phase: this.#stopPhase };
  }

  confirmEmergencyStop(): { ok: boolean; phase: JarvisStopPhase } {
    if (this.#stopPhase !== 'requested') return { ok: false, phase: this.#stopPhase };
    this.#used = true;
    this.#expiresAt = 0;
    this.#generation += 1;
    this.#setTerminal({ kind: 'failure', reason: 'EMERGENCY_STOP' });
    const persisted = writeJarvisHaltLatch(this.#storage, true);
    this.#latchState = readJarvisHaltLatch(this.#storage);
    this.#stopPhase = persisted ? 'confirmed' : 'unconfirmed';
    this.#log(persisted ? 'emergency_stop_confirmed' : 'emergency_stop_unconfirmed', 'stop_requested');
    return { ok: persisted, phase: this.#stopPhase };
  }

  emergencyStop(): void {
    if (this.requestEmergencyStop().ok) this.confirmEmergencyStop();
  }

  recover(reason: string): { ok: boolean; reason?: string } {
    if (!this.#halted || !(JARVIS_RECOVERY_REASONS as readonly string[]).includes(reason)) return { ok: false };
    if (this.#stopPhase === 'requested') return { ok: false, reason: 'STOP_NOT_CONFIRMED' };
    if (!writeJarvisHaltLatch(this.#storage, false)) {
      // Latch could not be cleared: stay halted rather than pretend recovery.
      this.#latchState = readJarvisHaltLatch(this.#storage);
      this.#log('recover_refused_latch');
      return { ok: false, reason: 'LATCH_CLEAR_FAILED' };
    }
    this.#latchState = 'clear';
    this.#halted = false;
    this.#stopPhase = 'none';
    this.#generation += 1;
    this.#wording = null;
    this.#terminal = null;
    this.#terminalTransitions = 0;
    this.#log('recovered');
    return { ok: true };
  }
}
