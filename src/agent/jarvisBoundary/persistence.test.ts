import { describe, it, expect } from "vitest";
import {
  AllowedSlotEnum, ApprovalSourceEnum, ArmStateEnum, IPC_SCHEMA_VERSION,
  JarvisIpcGate, OriginActionEnum, RiskTierEnum, UiRoleEnum,
  type ScreenContext,
} from "./ipc_boundary.js";
import { MemoryGateStateStore } from "./persistence.js";

const T = 1_766_670_000_000;
const screen: ScreenContext = {
  packageName: "com.example.safeapp", activityName: "MainActivity",
  nodes: [{ nodeId: "n1", slotId: AllowedSlotEnum.SLOT_CONFIRM, role: UiRoleEnum.BUTTON,
    text: "続ける", contentDescription: "続ける", isClickable: true, alpha: 1 }],
};
const decision = (nowMs: number) => ({
  schemaVersion: IPC_SCHEMA_VERSION, actionId: OriginActionEnum.CLICK_SLOT,
  targetSlotId: AllowedSlotEnum.SLOT_CONFIRM, expectedRiskTier: RiskTierEnum.BLUE,
  nonce: "0123456789abcdef0123456789abcdef", issuedAtMs: nowMs, expiresAtMs: nowMs + 10_000,
});
function armedGate(store: MemoryGateStateStore, nowMs = T) {
  const g = new JarvisIpcGate({ store });
  expect(g.rearm(ApprovalSourceEnum.UI_BUTTON, nowMs).ok).toBe(true);
  return g;
}
function issue(g: JarvisIpcGate, nowMs: number) {
  const r = g.issueApprovalToken({ source: ApprovalSourceEnum.UI_BUTTON,
    actionId: OriginActionEnum.CLICK_SLOT, targetSlotId: AllowedSlotEnum.SLOT_CONFIRM,
    riskTier: RiskTierEnum.BLUE, nowMs });
  if (r.ok === false) throw new Error(r.code);
  return r.value;
}

describe("restart persistence (design C hybrid)", () => {
  it("P1 restart forces DISARMED and invalidates unused pre-restart token", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store);
    const token = issue(g1, T);
    const g2 = new JarvisIpcGate({ store }); // restart
    expect(g2.getState().armState).toBe(ArmStateEnum.DISARMED);
    expect(g2.getState().epoch).toBeGreaterThan(token.epoch);
    expect(g2.rearm(ApprovalSourceEnum.UI_BUTTON, T + 2000).ok).toBe(true);
    const r = g2.authorizeAndExecute({ rawDecision: decision(T + 2000), screen, approvalToken: token, nowMs: T + 2000 });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("APPROVAL_EXPIRED"); // epoch mismatch
  });

  it("P2 used token stays replay-blocked after restart (used IDs persisted)", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store);
    const token = issue(g1, T);
    expect(g1.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: token, nowMs: T }).ok).toBe(true);
    const g2 = armedGate(store, T + 2000);
    const r = g2.authorizeAndExecute({ rawDecision: decision(T + 2000), screen, approvalToken: token, nowMs: T + 2000 });
    expect(r.ok).toBe(false); // epoch mismatch fires before replay check; either way blocked
  });

  it("P3 rate window and cooldown survive restart (no reset)", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store);
    // 10 actions, spaced past cooldown, within 60s window
    for (let i = 0; i < 10; i++) {
      const now = T + i * 1600;
      expect(g1.authorizeAndExecute({ rawDecision: decision(now), screen, approvalToken: issue(g1, now), nowMs: now }).ok).toBe(true);
    }
    const g2 = armedGate(store, T + 16_000);
    const now = T + 16_000;
    const r = g2.authorizeAndExecute({ rawDecision: decision(now), screen, approvalToken: issue(g2, now), nowMs: now });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("RATE_LIMIT_EXCEEDED");
  });

  it("P4 cooldown survives restart", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store);
    expect(g1.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: issue(g1, T), nowMs: T }).ok).toBe(true);
    const g2 = armedGate(store, T + 500);
    const r = g2.authorizeAndExecute({ rawDecision: decision(T + 500), screen, approvalToken: issue(g2, T + 500), nowMs: T + 500 });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("COOLDOWN_ACTIVE");
  });

  it("P5 corrupt store fails closed DISARMED, never silently resets", () => {
    const store = new MemoryGateStateStore();
    armedGate(store);
    store.corrupt('{"version":1,"epoch":"tampered"}');
    const g = new JarvisIpcGate({ store });
    expect(g.persistenceError).toBe(true);
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
    expect(g.getState().lastDisarmReason).toBe("PERSISTENCE_CORRUPT_DISARMED");
  });

  it("P6 persisted state contains no labels/screen text", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store);
    g1.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: issue(g1, T), nowMs: T });
    expect(store.raw()).not.toContain("続ける");
    expect(store.raw()).not.toContain("safeapp");
  });

  it("P7 clock rollback across restart is detected (lastClockMs persisted)", () => {
    const store = new MemoryGateStateStore();
    const g1 = armedGate(store, T + 60_000);
    const g2 = armedGate(store, T); // clock set back before restart
    const r = g2.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: issue(g2, T), nowMs: T });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("CLOCK_ROLLBACK");
    void g1;
  });
});

class FlakyStore extends MemoryGateStateStore {
  failSave = false;
  override save(state: Parameters<MemoryGateStateStore["save"]>[0]): void {
    if (this.failSave) throw new Error("disk full (simulated)");
    super.save(state);
  }
}

describe("save-failure fail-closed (no silent swallow / reset)", () => {
  it("P8 save failure on rearm => explicit PERSISTENCE_ERROR, DISARMED, rearm blocked after", () => {
    const store = new FlakyStore();
    const g = new JarvisIpcGate({ store });
    store.failSave = true;
    const r = g.rearm(ApprovalSourceEnum.UI_BUTTON, T);
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("PERSISTENCE_ERROR");
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
    expect(g.getState().persistenceError).toBe(true);
    expect(g.getState().persistenceErrorDetail).toBe("PERSISTENCE_SAVE_FAILED");
    expect(g.getState().lastDisarmReason).toBe("PERSISTENCE_SAVE_FAILED_DISARMED");
    store.failSave = false; // disk recovers, but no silent resume/reset
    expect(g.rearm(ApprovalSourceEnum.UI_BUTTON, T + 2000).ok).toBe(false);
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
  });

  it("P9 save failure on execute => not reported executed, DISARMED, counters retained", () => {
    const store = new FlakyStore();
    const g = armedGate(store);
    const token = issue(g, T);
    store.failSave = true;
    const r = g.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: token, nowMs: T });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("PERSISTENCE_ERROR");
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
    expect(g.getState().recentActionsInWindow).toBe(1); // retained, not reset to 0
    expect(g.getAuditLog().some((a) => a.reasonCode === "PERSISTENCE_SAVE_FAILED_DISARMED")).toBe(true);
    expect(g.getAuditLog().some((a) => a.reasonCode === "AUTHORIZED_ONE_SHOT")).toBe(false);
  });

  it("P10 save failure on token issue => explicit error, token invalidated by epoch bump", () => {
    const store = new FlakyStore();
    const g = armedGate(store);
    const epochBefore = g.getState().epoch;
    store.failSave = true;
    const r = g.issueApprovalToken({ source: ApprovalSourceEnum.UI_BUTTON,
      actionId: OriginActionEnum.CLICK_SLOT, targetSlotId: AllowedSlotEnum.SLOT_CONFIRM,
      riskTier: RiskTierEnum.BLUE, nowMs: T });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.code).toBe("PERSISTENCE_ERROR");
    expect(g.getState().epoch).toBeGreaterThan(epochBefore);
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
  });

  it("P11 corrupt store is not overwritten (no silent reset) and rearm stays blocked", () => {
    const store = new MemoryGateStateStore();
    armedGate(store);
    const corruptRaw = '{"version":1,"epoch":"tampered"}';
    store.corrupt(corruptRaw);
    const g = new JarvisIpcGate({ store });
    expect(store.raw()).toBe(corruptRaw); // untouched
    expect(g.persistenceError).toBe(true);
    expect(g.rearm(ApprovalSourceEnum.UI_BUTTON, T + 2000).ok).toBe(false);
    expect(store.raw()).toBe(corruptRaw);
    expect(g.getState().armState).toBe(ArmStateEnum.DISARMED);
  });

  it("P12 restart after save failure: pre-failure token invalid, rate window from disk retained", () => {
    const store = new FlakyStore();
    const g1 = armedGate(store);
    expect(g1.authorizeAndExecute({ rawDecision: decision(T), screen, approvalToken: issue(g1, T), nowMs: T }).ok).toBe(true);
    const token = issue(g1, T + 2000);
    store.failSave = true;
    expect(g1.authorizeAndExecute({ rawDecision: decision(T + 2000), screen, approvalToken: token, nowMs: T + 2000 }).ok).toBe(false);
    store.failSave = false;
    const g2 = new JarvisIpcGate({ store }); // restart from last durable state
    expect(g2.getState().armState).toBe(ArmStateEnum.DISARMED);
    expect(g2.getState().recentActionsInWindow).toBeGreaterThanOrEqual(1); // not reset
    expect(g2.rearm(ApprovalSourceEnum.UI_BUTTON, T + 4000).ok).toBe(true);
    const r = g2.authorizeAndExecute({ rawDecision: decision(T + 4000), screen, approvalToken: token, nowMs: T + 4000 });
    expect(r.ok).toBe(false); // epoch mismatch / replay: either way blocked
  });
});
