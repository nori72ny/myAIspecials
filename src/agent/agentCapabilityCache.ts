/**
 * エージェント利用可否（/api/agent/v3/status）の短期キャッシュ
 * （本番欠陥修正レーンC、2026-12-17）。
 *
 * 従来はエージェント画面がマウントのたびに状態確認を最初から
 * 行い、確認が終わるまで「利用できるか確認しています」で実行
 * ボタンが無効だった。画面は遷移のたびにアンマウントされる
 * ため、他画面から戻るたびに同じ待ちが繰り返されていた。
 *
 * ここでは直近の確認結果をメモリ上に短時間だけ保持し、画面を
 * 開いた時点でその結果を即座に使えるようにする。あわせて
 * シェルがアイドル時に先回り確認（prefetch）しておくことで、
 * 初回遷移でも確認済みの状態から始められる。
 *
 * 安全側（fail closed）の維持：
 * - キャッシュが無い／期限切れのときは「未確認」として扱い、
 *   呼び出し側はボタンを無効のままにする。
 * - 確認が失敗したらキャッシュを破棄する（古い「利用できる」
 *   を残さない）。
 * - 画面を開くたびに裏で再確認し、結果が変われば即座に反映
 *   する。キャッシュは表示と操作可否の初期値にすぎず、
 *   サーバー側の実行可否判定は従来どおり各リクエストで行う。
 */

export type AgentCapability = {
  ready: boolean;
  approvalSigningConfigured: boolean;
  replayProtectionConfigured: boolean;
  browserApprovalEnabled: boolean;
  attachmentsEnabled: boolean;
  freeOnly: boolean;
  costUsd: number;
  paidFallbackEnabled: boolean;
};

/** キャッシュを信用できる長さ。画面遷移の往復を覆い、状態の
 * 変化を取りこぼし続けない短さにする。 */
export const AGENT_CAPABILITY_CACHE_TTL_MS = 30_000;

/** 状態確認の時間上限（従来の画面側 10 秒と同値）。 */
export const AGENT_CAPABILITY_CHECK_TIMEOUT_MS = 10_000;

let cached: { capability: AgentCapability; checkedAt: number } | null = null;
let inFlight: Promise<AgentCapability> | null = null;

/** 期限内のキャッシュだけを返す。期限切れ・未確認は null
 * （呼び出し側は未確認＝無効として扱う）。 */
export function getCachedAgentCapability(now: number = Date.now()): AgentCapability | null {
  if (!cached) return null;
  if (now - cached.checkedAt > AGENT_CAPABILITY_CACHE_TTL_MS) return null;
  return cached.capability;
}

function parseAgentCapability(data: Partial<AgentCapability>): AgentCapability {
  return {
    ready: data.ready === true,
    approvalSigningConfigured: data.approvalSigningConfigured === true,
    replayProtectionConfigured: data.replayProtectionConfigured === true,
    browserApprovalEnabled: data.browserApprovalEnabled === true,
    attachmentsEnabled: data.attachmentsEnabled === true,
    freeOnly: data.freeOnly === true,
    costUsd: typeof data.costUsd === 'number' ? data.costUsd : -1,
    paidFallbackEnabled: data.paidFallbackEnabled === true,
  };
}

/**
 * 状態確認を行う。同時に複数呼ばれてもリクエストは1本に
 * まとめる（先回り確認と画面マウント時の確認が重なっても
 * 二重に叩かない）。失敗時はキャッシュを破棄して例外を投げる。
 */
export function fetchAgentCapability(): Promise<AgentCapability> {
  if (inFlight) return inFlight;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), AGENT_CAPABILITY_CHECK_TIMEOUT_MS);
  inFlight = (async () => {
    try {
      const response = await fetch('/api/agent/v3/status', { signal: controller.signal, cache: 'no-store' });
      const data = await response.json() as Partial<AgentCapability>;
      if (!response.ok) throw new Error('AGENT_STATUS_UNAVAILABLE');
      const capability = parseAgentCapability(data);
      cached = { capability, checkedAt: Date.now() };
      return capability;
    } catch (error) {
      // 確認できなかったら古い結果を残さない（fail closed）。
      cached = null;
      throw error;
    } finally {
      window.clearTimeout(timeoutId);
      inFlight = null;
    }
  })();
  return inFlight;
}

/**
 * シェルのアイドル時など、画面を開く前に先回りで確認しておく。
 * 期限内のキャッシュがあるときは何もしない。失敗しても
 * 例外は外へ出さない（画面を開いたときに改めて確認する）。
 */
export function prefetchAgentCapability(): void {
  if (getCachedAgentCapability()) return;
  void fetchAgentCapability().catch(() => undefined);
}

/** テスト用：キャッシュと進行中リクエストの記録を初期化する。 */
export function clearAgentCapabilityCache(): void {
  cached = null;
  inFlight = null;
}
