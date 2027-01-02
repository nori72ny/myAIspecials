/**
 * JARVIS gate state persistence (prototype, isolated copy only).
 * Recommended design C (hybrid):
 * - Restart always DISARMED; boot increments a persisted monotonic epoch,
 *   so every pre-restart approval token is invalid (epoch mismatch).
 * - Persist only safety counters: epoch, tokenSeq, used approval IDs,
 *   action timestamps (rate window), lastActionAtMs, lastClockMs, disarm reason.
 * - No labels, screen text, audio, or personal data are persisted.
 * - Corrupt / unreadable store => fail-closed (DISARMED, epoch bumped in memory,
 *   persistenceError flagged); never silently reset counters to zero.
 */
export interface PersistedGateState {
  readonly version: 1;
  readonly epoch: number;
  readonly tokenSeq: number;
  readonly usedApprovalIds: readonly string[];
  readonly actionTimestamps: readonly number[];
  readonly lastActionAtMs: number | null;
  readonly lastClockMs: number;
  readonly lastDisarmReason: string | null;
}

export interface GateStateStore {
  load(): PersistedGateState | null;
  save(state: PersistedGateState): void;
}

/** In-memory store for tests / restart simulation (same object across gate instances = disk). */
export class MemoryGateStateStore implements GateStateStore {
  private data: string | null = null;
  load(): PersistedGateState | null {
    return this.data === null ? null : parsePersistedGateState(this.data);
  }
  save(state: PersistedGateState): void {
    this.data = JSON.stringify(state);
  }
  /** Test hook: simulate disk corruption / tampering. */
  corrupt(raw: string): void { this.data = raw; }
  raw(): string | null { return this.data; }
}

const MAX_USED_IDS = 10_000;
const MAX_TIMESTAMPS = 1_000;

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** Strict parse; throws on any corruption so caller can fail closed. */
export function parsePersistedGateState(raw: string): PersistedGateState {
  const v: unknown = JSON.parse(raw);
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error("not object");
  const o = v as Record<string, unknown>;
  if (o.version !== 1) throw new Error("version");
  if (!isNonNegInt(o.epoch) || o.epoch < 1) throw new Error("epoch");
  if (!isNonNegInt(o.tokenSeq)) throw new Error("tokenSeq");
  if (!Array.isArray(o.usedApprovalIds) || o.usedApprovalIds.length > MAX_USED_IDS ||
      !o.usedApprovalIds.every((x) => typeof x === "string" && x.length <= 128)) throw new Error("usedApprovalIds");
  if (!Array.isArray(o.actionTimestamps) || o.actionTimestamps.length > MAX_TIMESTAMPS ||
      !o.actionTimestamps.every(isNonNegInt)) throw new Error("actionTimestamps");
  if (!(o.lastActionAtMs === null || isNonNegInt(o.lastActionAtMs))) throw new Error("lastActionAtMs");
  if (!isNonNegInt(o.lastClockMs)) throw new Error("lastClockMs");
  if (!(o.lastDisarmReason === null || (typeof o.lastDisarmReason === "string" && o.lastDisarmReason.length <= 256))) throw new Error("lastDisarmReason");
  return {
    version: 1, epoch: o.epoch, tokenSeq: o.tokenSeq,
    usedApprovalIds: [...o.usedApprovalIds], actionTimestamps: [...o.actionTimestamps],
    lastActionAtMs: o.lastActionAtMs as number | null, lastClockMs: o.lastClockMs as number, lastDisarmReason: o.lastDisarmReason as string | null,
  };
}
