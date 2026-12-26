import type { Sealer } from './gateStore.js';

export const HEARTBEAT_TTL_MS = 5_000;
export const HANDSHAKE_TTL_MS = 10_000;
export const RECEIPT_TTL_MS = 10_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const helloMsg = (c: string, n: string) => `hello|${c}|${n}`;
export const beatMsg = (c: string, seq: number) => `hb|${c}|${seq}`;
export const ackMsg = (c: string, seq: number, id: string) => `ack|${c}|${seq}|${id}`;

export interface Receipt {
  readonly ackId: string; readonly requestId: string; readonly logId: string;
  readonly connId: string; readonly at: number; readonly expiresAt: number;
}
const issued = new WeakSet<Receipt>();
const consumed = new WeakSet<Receipt>();
/** Presence が検証して発行した受領証だけが true。 */
export const isReceipt = (r: unknown): r is Receipt => typeof r === 'object' && r !== null && issued.has(r as Receipt);
/** 単回使用・期限・依頼インスタンス(requestId)・AckLog インスタンス(logId)への束縛を検証する。
 *  保存成功後に markReceiptUsed を呼ぶこと(CAS 失敗時の再試行を妨げないため)。 */
export function validateReceipt(r: unknown, ackId: string, requestId: string | null,
                                logId: string, nowMs: number): r is Receipt {
  return isReceipt(r) && !consumed.has(r) && r.ackId === ackId && requestId !== null
    && r.requestId === requestId && r.logId === logId && nowMs <= r.expiresAt;
}
export function markReceiptUsed(r: Receipt) { consumed.add(r); }
export const isReceiptUsed = (r: Receipt) => consumed.has(r);

interface Conn { id: string; seq: number; lastSeen: number; pending: Map<string, { requestId: string; logId: string }> }

/** 状態: DISCONNECTED → (hello検証) → CONNECTED → (期限切れ/切断/時計逆行) → DISCONNECTED */
export class Presence {
  private conn: Conn | null = null;
  private challenge: { connId: string; nonce: string; at: number } | null = null;
  private gen = 0;
  /** pairing は端末ペアリング時に共有した鍵。now は受信側の時計のみ使う。 */
  constructor(private pairing: Sealer, private now: () => number = Date.now) {}

  private live(): Conn | null {
    const c = this.conn;
    if (!c) return null;
    const age = this.now() - c.lastSeen;
    if (!(age >= 0 && age < HEARTBEAT_TTL_MS)) { this.conn = null; return null; }
    return c;
  }
  get state(): 'CONNECTED' | 'DISCONNECTED' { return this.live() ? 'CONNECTED' : 'DISCONNECTED'; }

  beginHandshake() {
    this.challenge = { connId: crypto.randomUUID(), nonce: crypto.randomUUID(), at: this.now() };
    return { connId: this.challenge.connId, nonce: this.challenge.nonce };
  }
  async hello(connId: string, mac: string): Promise<boolean> {
    const ch = this.challenge, gen = this.gen;
    if (!ch || ch.connId !== connId) return false;
    if (!(await this.pairing.verify(helloMsg(ch.connId, ch.nonce), mac))) return false;
    const age = this.now() - ch.at;
    if (this.challenge !== ch || gen !== this.gen || !(age >= 0 && age < HANDSHAKE_TTL_MS)) return false;
    this.challenge = null;
    this.conn = { id: connId, seq: 0, lastSeen: this.now(), pending: new Map() };
    return true;
  }
  private async verified(connId: string, seq: number, msg: string, mac: string): Promise<Conn | null> {
    const c = this.live();
    if (!c || c.id !== connId || !Number.isSafeInteger(seq) || seq <= c.seq) return null;
    if (!(await this.pairing.verify(msg, mac))) return null;
    if (this.live() !== c || seq <= c.seq) return null; // 検証中の切断・再送を拒否
    c.seq = seq;
    return c;
  }
  async heartbeat(connId: string, seq: number, mac: string): Promise<boolean> {
    const c = await this.verified(connId, seq, beatMsg(connId, seq), mac);
    if (c) c.lastSeen = this.now();
    return !!c;
  }
  /** 依頼を出す時に呼ぶ。未接続なら確認対象なし(記録のみ)。
   *  AWAITING の時は依頼インスタンス requestId を返し、AckLog 側の記録へ束縛する。 */
  requestAck(ackId: string, logId: string): { state: 'AWAITING'; requestId: string } | { state: 'NO_TARGET'; requestId: null } {
    const c = this.live();
    if (!c || !ID.test(ackId) || !ID.test(logId)) return { state: 'NO_TARGET', requestId: null };
    const requestId = crypto.randomUUID();
    c.pending.set(ackId, { requestId, logId });
    return { state: 'AWAITING', requestId };
  }
  async acceptAck(connId: string, seq: number, ackId: string, mac: string): Promise<Receipt | null> {
    if (!ID.test(ackId)) return null;
    const c = await this.verified(connId, seq, ackMsg(connId, seq, ackId), mac);
    const pend = c?.pending.get(ackId);
    if (!c || !pend) return null;
    c.pending.delete(ackId);
    const at = this.now();
    const r: Receipt = Object.freeze({ ackId, requestId: pend.requestId, logId: pend.logId,
                                       connId, at, expiresAt: at + RECEIPT_TTL_MS });
    issued.add(r);
    return r;
  }
  disconnect() { this.gen++; this.conn = null; this.challenge = null; }
}
