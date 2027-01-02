import { AtomicBackend, Sealer, ScreenPress, ScreenPressIssuer, seal, unseal } from './gateStore.js';
import { Receipt, validateReceipt, markReceiptUsed } from './presence.js';

export type AckSource = 'screen' | 'companion';
export type CompanionState = 'CONFIRMED' | 'AWAITING' | 'NO_TARGET' | 'UNKNOWN';
export interface AckEntry { id: string; at: number; ackSources: AckSource[]; companion: CompanionState; req: string | null }

export const label: Record<CompanionState, string> = {
  CONFIRMED: '相棒の受領を確認', AWAITING: '相棒の確認待ち',
  NO_TARGET: '確認対象なし（記録のみ）', UNKNOWN: '相棒の確認は不明',
};
const CAP = 200;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const STATES = Object.keys(label);
const base = (e: any) => !!e && typeof e.id === 'string' && ID.test(e.id) && Number.isSafeInteger(e.at) && e.at >= 0;

/** v2 は厳格に検査。旧記録(配列, MACなし)は id/at だけ引き継ぎ、全て不明。 */
function parseEntry(e: any): AckEntry {
  const s = e?.ackSources;
  const ok = base(e) && Object.keys(e).length === 5 && Array.isArray(s)
    && s.every((x: unknown) => x === 'screen' || x === 'companion') && STATES.includes(e.companion)
    && (e.companion === 'CONFIRMED') === s.includes('companion')
    && (e.req === null || (typeof e.req === 'string' && ID.test(e.req)))
    && (e.companion !== 'AWAITING' && e.companion !== 'CONFIRMED' || e.req !== null);
  if (!ok) throw new Error('entry');
  return { id: e.id, at: e.at, ackSources: [...s], companion: e.companion, req: e.req };
}

export class AckLog {
  private queue: Promise<unknown> = Promise.resolve();
  readonly instanceId = crypto.randomUUID();
  private constructor(private be: AtomicBackend, private sealer: Sealer,
                      private pressIssuer: ScreenPressIssuer, private now: () => number) {}
  health: 'OK' | 'LEGACY' | 'CORRUPT' = 'OK';
  private entries: AckEntry[] = [];
  private raw: string | null = null;

  static async open(be: AtomicBackend, sealer: Sealer,
                    pressIssuer: ScreenPressIssuer = new ScreenPressIssuer(),
                    now: () => number = Date.now) {
    const log = new AckLog(be, sealer, pressIssuer, now);
    try {
      log.raw = await be.read();
      if (log.raw !== null) await log.parse(log.raw);
    } catch { log.health = 'CORRUPT'; log.entries = []; }
    // 再読み込みで接続は失われるので確認待ちは不明になる
    log.entries = log.entries.map(e => (e.companion === 'AWAITING' ? { ...e, companion: 'UNKNOWN' } : e));
    return log;
  }
  private async parse(raw: string) {
    const top = JSON.parse(raw);
    if (Array.isArray(top)) {
      if (!top.every(base)) throw new Error('legacy');
      this.health = 'LEGACY';
      this.entries = top.slice(-CAP).map((e: any) => ({ id: e.id, at: e.at, ackSources: [], companion: 'UNKNOWN' as const, req: null }));
      return;
    }
    const v: any = await unseal(this.sealer, 'ack', raw);
    if (!Array.isArray(v)) throw new Error('shape');
    this.entries = v.map(parseEntry);
  }
  view(id: string): { companion: CompanionState; text: string; confirmed: boolean } {
    const companion = this.entries.find(e => e.id === id)?.companion ?? 'UNKNOWN';
    return { companion, text: label[companion], confirmed: companion === 'CONFIRMED' };
  }
  list(): readonly AckEntry[] { return this.entries.map(e => ({ ...e, ackSources: [...e.ackSources] })); }

  /** 保存できた内容だけをメモリに反映。破損中は上書きしない(証拠保全)。
   *  多タブ CAS 競合時は再読み込みして最新状態へ再適用し、最大5回再試行する。 */
  private update(f: (cur: AckEntry[]) => AckEntry[] | null, onSuccess?: () => void): Promise<boolean> {
    const run = async () => {
      for (let i = 0; i < 5; i++) {
        if (this.health === 'CORRUPT') return false;
        const next = f(this.entries);
        if (!next) return false;
        try {
          const cut = next.slice(-CAP);
          const out = await seal(this.sealer, 'ack', cut);
          if (await this.be.compareAndSwap(this.raw, out)) {
            this.raw = out; this.entries = cut; this.health = 'OK';
            onSuccess?.();
            return true;
          }
          // CAS 失敗 = 他タブが先に書いた。再読み込みして再適用する
          this.raw = await this.be.read();
          if (this.raw === null) { this.entries = []; this.health = 'OK'; }
          else await this.parse(this.raw);
        } catch { 
          // 再読み込み自体が壊れていたら破損として上書きを止める
          try { if (this.raw !== null) await this.parse(this.raw); } catch { this.health = 'CORRUPT'; this.entries = []; }
          return false;
        }
      }
      return false;
    };
    const p = this.queue.then(run);
    this.queue = p;
    return p;
  }
  add(id: string, at: number, companion: 'AWAITING' | 'NO_TARGET', requestId: string | null = null) {
    return this.update(cur => {
      if (!base({ id, at }) || cur.some(e => e.id === id)) return null;
      if (companion === 'AWAITING' && !(typeof requestId === 'string' && ID.test(requestId))) return null;
      if (companion === 'NO_TARGET' && requestId !== null) return null;
      if (companion !== 'AWAITING' && companion !== 'NO_TARGET') return null;
      return [...cur, { id, at, ackSources: [], companion, req: requestId }];
    });
  }
  /** 切断・期限切れ・再接続の時に呼ぶ。格下げは保存に失敗しても表示に反映する。 */
  async connectionLost() {
    const down = (cur: readonly AckEntry[]) => cur.map(e => (e.companion === 'AWAITING' ? { ...e, companion: 'UNKNOWN' as const } : e));
    const saved = await this.update(down);
    this.entries = down(this.entries);
    return saved;
  }
  screenAck(id: string, press: ScreenPress) {
    if (!this.pressIssuer.consume(press, 'screen-ack')) return Promise.resolve(false);
    return this.update(cur => cur.some(e => e.id === id)
      ? cur.map(e => e.id === id ? { ...e, ackSources: Array.from(new Set<AckSource>([...e.ackSources, 'screen'])) } : e) : null);
  }
  confirm(r: Receipt) {
    return this.update(cur => {
      const e = cur.find(x => x.id === r?.ackId && x.companion === 'AWAITING');
      // 単回使用・期限・依頼インスタンス・この AckLog インスタンスへの束縛
      return e && validateReceipt(r, e.id, e.req, this.instanceId, this.now())
        ? cur.map(x => x.id === e.id ? { ...x, companion: 'CONFIRMED' as const, ackSources: [...x.ackSources, 'companion' as const] } : x)
        : null;
    }, () => markReceiptUsed(r));
  }
}
