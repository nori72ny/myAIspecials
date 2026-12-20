// JARVIS read-only limited preview (?jarvis=preview, default OFF).
// Dangerous / external / write steps are never executed: they only produce
// an approval card that terminates fail-closed. Cost $0, no external send,
// no personal data retained (audit keeps hashes only), no learning use.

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
export const JARVIS_RECOVERY_REASONS = ['内容を確認しました', '誤って止めました', '直し終わりました'] as const;

export function resolveJarvisPreview(search: string): boolean {
  return new URLSearchParams(search).get('jarvis') === 'preview';
}
export function jarvisPreviewEnabled(): boolean {
  return typeof window !== 'undefined' && resolveJarvisPreview(window.location.search);
}

export function jarvisApprovalWording(steps: readonly JarvisStepCategory[]): string {
  const blocked = steps.filter((s) => BLOCKED.has(s)).length;
  return [
    'この内容で進めますか？',
    ...steps.map((s, i) => `${i + 1}. ${JARVIS_STEP_WORDING[s] ?? JARVIS_STEP_WORDING.unknown}`),
    blocked ? `確認が必要な操作が${blocked}件あります。危険な操作は実行しません。` : '危険な操作は含まれていません。',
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

export class OriginJarvisPreview {
  #now: () => number;
  #steps: JarvisStepCategory[] = [];
  #wording: string | null = null;
  #expiresAt = 0;
  #used = false;
  #halted = false;
  #terminal: JarvisTerminal = null;
  #audit: JarvisAuditEntry[] = [];
  #generation = 0;
  get generation() { return this.#generation; }
  get costUsd() { return 0 as const; }
  #state() { return this.#halted ? 'halted' : this.#terminal ? this.#terminal.kind : this.#wording ? 'awaiting' : 'idle'; }

  constructor(now: () => number = () => Date.now()) { this.#now = now; }
  get halted() { return this.#halted; }
  get terminal() { return this.#terminal; }
  get wording() { return this.#wording; }
  get blockedSteps() { return this.#steps.filter((s) => BLOCKED.has(s)).length; }
  get canApprove() { return !this.#halted && !this.#terminal && !!this.#wording && !this.#used && this.#now() <= this.#expiresAt; }
  get audit() { return [...this.#audit]; }
  get steps() { return [...this.#steps]; }
  get cardId() { return this.#wording ? chainHash('card', this.#wording).slice(0, 8) : null; }
  get auditHead() { return this.#audit.length ? this.#audit[this.#audit.length - 1].hash : null; }
  expiresInSec(): number { return Math.max(0, Math.ceil((this.#expiresAt - this.#now()) / 1000)); }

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

  start(steps: readonly JarvisStepCategory[]): { ok: boolean; reason?: string } {
    if (this.#halted) { this.#log('start_refused_halted'); return { ok: false, reason: 'EMERGENCY_HALTED' }; }
    if (!steps.length) return { ok: false, reason: 'EMPTY_PLAN' };
    this.#steps = [...steps];
    this.#wording = jarvisApprovalWording(steps);
    this.#expiresAt = this.#now() + 120_000;
    this.#used = false;
    this.#terminal = null;
    this.#generation += 1;
    this.#log('card_issued', 'idle');
    return { ok: true };
  }

  approve(channel: string, displayedText: string, generation?: number): { ok: boolean; reason: string; executed: boolean } {
    if (this.#terminal && !this.#halted) { this.#log('approve_refused_terminal'); return { ok: false, reason: 'ALREADY_TERMINAL', executed: false }; }
    if (this.#halted) { this.#terminal = { kind: 'failure', reason: 'EMERGENCY_HALTED' }; this.#log('approve_refused_halted'); return { ok: false, reason: 'EMERGENCY_HALTED', executed: false }; }
    if (this.#wording && this.#now() > this.#expiresAt) {
      this.#used = true;
      this.#terminal = { kind: 'failure', reason: 'CARD_EXPIRED' };
      this.#log('approve_refused_expired', 'awaiting');
      return { ok: false, reason: 'CARD_EXPIRED', executed: false };
    }
    if (channel !== 'screen' || displayedText !== this.#wording || this.#used || (generation !== undefined && generation !== this.#generation)) {
      this.#terminal = { kind: 'failure', reason: 'APPROVAL_REQUIRES_CARD' };
      this.#log('approve_refused');
      return { ok: false, reason: 'APPROVAL_REQUIRES_CARD', executed: false };
    }
    this.#used = true;
    if (this.blockedSteps > 0) {
      this.#terminal = { kind: 'failure', reason: 'FAIL_CLOSED_CATEGORY' };
      this.#log('blocked_fail_closed');
      return { ok: false, reason: 'FAIL_CLOSED_CATEGORY', executed: false };
    }
    // Read-only preview: no data access, no external send; confirmation only.
    this.#terminal = { kind: 'success', reason: 'READ_ONLY_CONFIRMED' };
    this.#log('read_only_confirmed');
    return { ok: true, reason: 'READ_ONLY_CONFIRMED', executed: false };
  }

  cancel(): void {
    if (this.#terminal) { this.#log('cancel_refused_terminal'); return; }
    this.#used = true;
    this.#expiresAt = 0;
    this.#generation += 1;
    this.#terminal = { kind: 'cancelled', reason: 'USER_CANCELLED' };
    this.#log('cancelled', 'awaiting');
  }

  emergencyStop(): void {
    if (this.#halted) { this.#log('emergency_stop_refused_already_halted'); return; }
    const from = this.#state();
    this.#halted = true;
    this.#used = true;
    this.#expiresAt = 0;
    this.#generation += 1;
    if (!this.#terminal) this.#terminal = { kind: 'failure', reason: 'EMERGENCY_STOP' };
    this.#log('emergency_stop', from);
  }

  recover(reason: string): { ok: boolean } {
    if (!this.#halted || !(JARVIS_RECOVERY_REASONS as readonly string[]).includes(reason)) return { ok: false };
    this.#halted = false;
    this.#generation += 1;
    this.#wording = null;
    this.#terminal = null;
    this.#log('recovered');
    return { ok: true };
  }
}
