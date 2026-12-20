import { describe, expect, it } from 'vitest';
import { ImageDeliveryGate, MemoryDeliveryStore } from './imageDeliveryIdempotencyV15.js';

describe('image delivery idempotency gate', () => {
  it('crash window without guarantee: unknown, resend forbidden, external once', () => {
    const store = new MemoryDeliveryStore();
    let external = 0;
    const crashing = new ImageDeliveryGate(store, () => { external += 1; throw new Error('crash'); });
    expect(() => crashing.deliver('v1', 'h')).toThrow();
    const gate = new ImageDeliveryGate(store, () => { external += 1; });
    expect(gate.recover()).toEqual(['v1']);
    for (let i = 0; i < 3; i += 1) {
      expect(gate.deliver('v1', 'h')).toEqual({ ok: false, code: 'RESULT_UNKNOWN_AUTO_RESEND_FORBIDDEN', retryable: false });
    }
    expect(external).toBe(1);
  });
  it('with guarantee: same-key resend confirms', () => {
    const store = new MemoryDeliveryStore();
    const keys: string[] = [];
    const crashing = new ImageDeliveryGate(store, (_id, k) => { keys.push(k); throw new Error('crash'); }, true);
    expect(() => crashing.deliver('v2', 'h')).toThrow();
    const gate = new ImageDeliveryGate(store, (_id, k) => { keys.push(k); }, true);
    expect(gate.deliver('v2', 'h')).toEqual({ ok: true, code: 'DELIVERED_CONFIRMED' });
    expect(keys).toEqual(['v2', 'v2']);
    expect(gate.deliver('v2', 'h').ok).toBe(false);
  });
  it('revoked verdict never delivers', () => {
    const store = new MemoryDeliveryStore(); store.revoke('v3');
    let external = 0;
    const gate = new ImageDeliveryGate(store, () => { external += 1; });
    expect(gate.deliver('v3', 'h')).toEqual({ ok: false, code: 'REVOKED', retryable: false });
    expect(external).toBe(0);
  });
});
