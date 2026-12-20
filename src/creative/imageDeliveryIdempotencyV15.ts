/**
 * Image-audit delivery idempotency (lane3 2026-12-17, from axis2
 * prototype). Invariant: INTENT is recorded before external delivery,
 * CONFIRMED after. If the process dies in between and the sink gives
 * no idempotency guarantee, recovery marks RESULT_UNKNOWN and
 * automatic resend is forbidden (manual reconcile only). With a
 * declared guarantee, resend reuses the same idempotency key.
 * The store MUST be shared/atomic across hosts in production; a
 * per-host store was measured to double-deliver (axis2) and must not
 * be used. This module only defines the gate over an injected store.
 */
export type DeliveryState = 'NONE' | 'INTENT_UNCONFIRMED' | 'CONFIRMED' | 'RESULT_UNKNOWN';
export interface DeliveryStore {
  state(verdictId: string): DeliveryState;
  recordIntent(verdictId: string, payloadHash: string): void;
  recordConfirmed(verdictId: string): void;
  recordUnknown(verdictId: string): void;
  isRevoked(verdictId: string): boolean;
  intentIds(): string[];
}
export type DeliveryOutcome =
  | { ok: true; code: 'DELIVERED_CONFIRMED' }
  | { ok: false; code: 'REVOKED' | 'ALREADY_CONFIRMED' | 'RESULT_UNKNOWN_AUTO_RESEND_FORBIDDEN'; retryable: false };

export class ImageDeliveryGate {
  constructor(
    private store: DeliveryStore,
    private deliverExternal: (verdictId: string, idempotencyKey: string) => void,
    private idempotencyGuaranteed = false,
  ) {}
  recover(): string[] {
    if (this.idempotencyGuaranteed) return [];
    const out: string[] = [];
    for (const id of this.store.intentIds()) {
      if (this.store.state(id) === 'INTENT_UNCONFIRMED') { this.store.recordUnknown(id); out.push(id); }
    }
    return out;
  }
  deliver(verdictId: string, payloadHash: string): DeliveryOutcome {
    if (this.store.isRevoked(verdictId)) return { ok: false, code: 'REVOKED', retryable: false };
    const st = this.store.state(verdictId);
    if (st === 'CONFIRMED') return { ok: false, code: 'ALREADY_CONFIRMED', retryable: false };
    if (st === 'RESULT_UNKNOWN') return { ok: false, code: 'RESULT_UNKNOWN_AUTO_RESEND_FORBIDDEN', retryable: false };
    if (st === 'INTENT_UNCONFIRMED' && !this.idempotencyGuaranteed) {
      this.recover();
      return { ok: false, code: 'RESULT_UNKNOWN_AUTO_RESEND_FORBIDDEN', retryable: false };
    }
    if (st === 'NONE') this.store.recordIntent(verdictId, payloadHash);
    this.deliverExternal(verdictId, verdictId);
    this.store.recordConfirmed(verdictId);
    return { ok: true, code: 'DELIVERED_CONFIRMED' };
  }
}

/** Shared in-memory store for tests / single-process use only. */
export class MemoryDeliveryStore implements DeliveryStore {
  private states = new Map<string, DeliveryState>();
  private revoked = new Set<string>();
  state(id: string): DeliveryState { return this.states.get(id) ?? 'NONE'; }
  recordIntent(id: string): void { if (!this.states.has(id)) this.states.set(id, 'INTENT_UNCONFIRMED'); }
  recordConfirmed(id: string): void { this.states.set(id, 'CONFIRMED'); }
  recordUnknown(id: string): void { this.states.set(id, 'RESULT_UNKNOWN'); }
  isRevoked(id: string): boolean { return this.revoked.has(id); }
  revoke(id: string): void { this.revoked.add(id); }
  intentIds(): string[] { return [...this.states.keys()]; }
}
