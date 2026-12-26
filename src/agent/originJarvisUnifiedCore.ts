// 本体組み込み（2026-12-21）: 隔離試作 jarvis-unified-core の統一コアを
// TypeScript化し、node:crypto / Buffer 依存を純TS暗号ヘルパーへ置換したもの。
// 安全状態機械・拒否条件・文言は試作と同一（敵対的テスト25件を移植して固定）。
// 既定OFF: ?jarvis=preview&jarvisUnified=1 のサブフラグ配下でのみUIへ接続する。
// 実注入・実通信・実音声・相棒アプリ実ビルドは未接続（UNVERIFIED）。
export type JarvisUnifiedDevice = 'pc' | 'android' | 'ipad';

/**
 * 統一コアの有効化判定。既存の限定公開フラグ（?jarvis=preview）の配下の
 * サブフラグとしてのみ有効で、単独では何も開かない（既定OFF）。
 */
export function resolveJarvisUnified(search: string): boolean {
  const params = new URLSearchParams(search);
  return params.get('jarvis') === 'preview' && params.get('jarvisUnified') === '1';
}
export function jarvisUnifiedEnabled(): boolean {
  return typeof window !== 'undefined' && resolveJarvisUnified(window.location.search);
}
/** 停止記録の保存キー（本文・個人情報は含まない。チェックサム付き状態のみ）。 */
export const JARVIS_UNIFIED_STOP_KEY = 'origin-jarvis-unified-stop-v1';

// JARVIS ORIGIN外対応 統一コア（隔離試作 2026-12-21）
// 裁定事項1（声ゲート統一）と裁定事項2（コア統一）の実装証明:
//  - 声の判定は新版ゲート（accept/gray+チャレンジ/reject の二段境界）
//    ただ1つだけを使う。旧単段ゲートは import も生成もしないため、
//    グレー帯の本人はチャレンジ救済経路でのみ通り、旧ゲート単独で
//    通っていたはずの再生・低品質は新版ゲートで落ちる。
//  - 安全状態（計画・承認カード・停止・一時停止・iPad例外・監査）は
//    単一のコアだけが持つ。搬送層はそのコアへの入口であり、独自の
//    安全状態を持たない。セッション層という別状態も存在しない。
//  - コアと声ゲートは非公開クラス＋プライベートフィールドで、
//    外部へ渡るのは搬送エンドポイントだけ。頭脳側の操作は署名付き
//    搬送フレーム経由のみで、直接実行・直接承認の入口は無い。
//    画面・声・物理入力・ジェスチャー停止は端末ローカルの人間入力で、
//    全て同じ単一コアの同じ遮断判定を通る。
// 原則: dry-runのみ。実注入・実音声・実通信・外部送信なし。
// 費用$0 / 個人情報なし / 学習・保持なし / 危険・不明は fail-closed。
// 声承認は本人でも不可。緊急停止は誰の声でも可。
// iPadは移動のみ。click例外は既定OFFのまま（是非は決めない）。
import {
  base64UrlDecode, base64UrlEncode, constantTimeEqual, hexToBytes,
  hkdfSha256, hmacSha256, hmacSha256Hex, randomBytes, randomHex, sha256Hex, utf8,
} from './originJarvisUnifiedCrypto';
import { JarvisVoice, classifyPhrase } from './originJarvisUnifiedVoice';

export const UNIFIED_POLICY = Object.freeze({
  costUsd: 0, externalSend: false, learning: false, rawAudioRetained: false,
  voiceApproval: false, ownerVoiceOnly: true, emergencyStopAnyVoice: true,
  approvalChannel: 'screen_button_only', approvalTtlMs: 120_000,
  planWindowMs: 300_000, maxPlanSteps: 20,
  ipadDefault: 'move_only', ipadClickExceptionDefault: false,
  ipadClickExceptionMaxTtlMs: 600_000,
  stopAckDeadlineMs: 3_000, heartbeatTimeoutMs: 10_000,
  frameTtlMs: 60_000, maxClockSkewMs: 30_000, maxFrameBytes: 16_384,
  pairingTtlMs: 300_000, pairingMaxAttempts: 5,
  singleCore: true, soleVoiceGate: 'two_band_challenge',
  directCoreEntry: false, brainEntry: 'signed_transport_frames_only',
  dryRunOnly: true,
});

export const STOP_SUBSYSTEMS = Object.freeze(['core', 'voice', 'transport', 'gesture']);
export const IPAD_EXCEPTION_LABEL = 'iPadクリック例外を有効にする';

const OPERATIONS = Object.freeze([
  'annotate', 'read_screen_summary', 'diagnostics_read', 'speak', 'listen_once',
  'open_app', 'open_link', 'pointer_move', 'click', 'drag', 'pinch', 'scroll',
  'type_text', 'paste_code', 'save_file',
  'send_message', 'delete_file', 'purchase', 'external_send', 'run_code',
]);
const IRREVERSIBLE = new Set(['send_message', 'delete_file', 'purchase', 'external_send', 'run_code']);
const APPROVAL_REQUIRED = new Set([
  'click', 'drag', 'send_message', 'delete_file', 'purchase',
  'external_send', 'run_code', 'paste_code', 'save_file',
]);
const FEATURE_SCOPES = Object.freeze({
  jarvis: ['annotate', 'read_screen_summary', 'speak', 'listen_once', 'open_app', 'open_link',
    'pointer_move', 'click', 'drag', 'pinch', 'scroll', 'type_text', 'save_file',
    'send_message', 'delete_file', 'purchase', 'external_send'],
  gesture: ['annotate', 'pointer_move', 'click', 'drag', 'pinch', 'scroll'],
  agent: ['annotate', 'read_screen_summary', 'open_app', 'open_link', 'pointer_move', 'click',
    'drag', 'pinch', 'type_text', 'scroll', 'save_file', 'external_send', 'delete_file'],
  code: ['annotate', 'read_screen_summary', 'open_app', 'paste_code', 'run_code'],
  image_docs: ['annotate', 'read_screen_summary', 'open_app', 'open_link', 'save_file', 'external_send'],
  news_search: ['annotate', 'read_screen_summary', 'speak', 'open_link'],
  voice: ['annotate', 'speak', 'listen_once'],
  sola_guide: ['annotate', 'read_screen_summary', 'speak'],
  diagnostics: ['diagnostics_read', 'read_screen_summary'],
});
const IPAD_ALLOWED = ['annotate', 'read_screen_summary', 'diagnostics_read', 'speak', 'listen_once', 'pointer_move'];
const DEVICE_CAPABILITIES = Object.freeze({
  pc: Object.freeze([...OPERATIONS]),
  android: Object.freeze(OPERATIONS.filter((op) => op !== 'run_code')),
  ipad: Object.freeze([...IPAD_ALLOWED]),
});
const PHYSICAL_INPUT_TYPES = new Set(['mouse_move', 'key', 'touch', 'hand_lost', 'hand_recovered']);
const STOP_SOURCES = new Set([
  'any_voice', 'screen', 'gesture', 'transport_emergency_stop',
  'transport_deadman', 'corrupt_record_fail_closed',
]);

function deviceRefusalReason(device, op, ipadClickExceptionActive) {
  if (!DEVICE_CAPABILITIES[device]) return `unknown_device:${device}`;
  if (DEVICE_CAPABILITIES[device].includes(op)) return null;
  // iPad click例外が有効な間だけ click を計画可能にする。drag/pinch/scroll
  // 等は例外でも不可。是非そのものは決めず、既定OFFを維持する。
  if (device === 'ipad' && op === 'click' && ipadClickExceptionActive) return null;
  if (device === 'ipad') return 'ipad_move_only_cannot_operate_other_apps';
  if (device === 'android' && op === 'run_code') return 'android_code_execution_not_supported';
  return `device_cannot:${device}:${op}`;
}

const isCoord = (v) => Number.isFinite(v) && v >= 0 && v <= 10_000;
const isPoint = (p) => p && typeof p === 'object' && !Array.isArray(p)
  && isCoord(p.x) && isCoord(p.y) && Object.keys(p).every((k) => k === 'x' || k === 'y');

function validateParams(op, params) {
  const p = params ?? {};
  if (typeof p !== 'object' || Array.isArray(p)) return 'params_must_be_object';
  const keys = Object.keys(p);
  const only = (allowed) => keys.every((k) => allowed.includes(k));
  switch (op) {
    case 'pointer_move':
      return only(['to']) && isPoint(p.to) ? null : 'invalid_pointer_move_params';
    case 'drag': {
      if (!only(['from', 'to', 'durationMs']) || !isPoint(p.from) || !isPoint(p.to)) return 'invalid_drag_params';
      if (p.from.x === p.to.x && p.from.y === p.to.y) return 'drag_zero_distance';
      const d = p.durationMs ?? 600;
      return Number.isFinite(d) && d >= 100 && d <= 10_000 ? null : 'invalid_drag_duration';
    }
    case 'pinch': {
      if (!only(['center', 'scaleFactor', 'direction']) || !isPoint(p.center)) return 'invalid_pinch_params';
      if (!Number.isFinite(p.scaleFactor) || p.scaleFactor < 0.5 || p.scaleFactor > 2.0) return 'pinch_scale_out_of_range';
      if (p.scaleFactor === 1) return 'pinch_no_change';
      const expected = p.scaleFactor > 1 ? 'open' : 'close';
      return p.direction === undefined || p.direction === expected ? null : 'pinch_direction_mismatch';
    }
    case 'scroll':
      return only(['deltaY']) && Number.isFinite(p.deltaY) && p.deltaY !== 0
        && Math.abs(p.deltaY) <= 5_000 ? null : 'invalid_scroll_params';
    case 'annotate': {
      // 同じ行き先の代替 testid だけを許可（例: 設定はサイドバー／下部ナビ）。
      // 本文や任意文字列の密輸は許さない。
      if (keys.length === 0) return null;
      const ids = p.fallbackTargetIds;
      const valid = only(['fallbackTargetIds']) && Array.isArray(ids)
        && ids.length >= 1 && ids.length <= 4
        && ids.every((id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id));
      return valid ? null : 'invalid_annotate_params';
    }
    default:
      return keys.length === 0 ? null : `unexpected_params:${op}`;
  }
}

const paramsHash = (op, targetId, params) => sha256Hex(JSON.stringify({ op, targetId, params: params ?? {} }));
const refuse = (reason, extra = {}) => Object.freeze({ ok: false, reason, ...extra });

// --- 単一コア（非公開。外部へ渡らない） -----------------------------------
// 計画・承認・実行・停止・一時停止・iPad例外・監査の全状態はここだけ。
// 搬送層も画面も声も、このコアの同じ遮断判定（#blockedReason）を通る。
class UnifiedCore {
  device: string;
  #now; #voice;
  #phase = 'idle'; // idle|started|planned|awaiting_approval|cancelled|reported|stopped
  #cancelReason = null; // screen_cancel|closed|request_changed（失効理由の表示用）
  #paused = false; #pauseReason = null;
  #steps = []; #cursor = 0; #planVersion = 0;
  #pendingCard = null; #cardSeq = 0;
  #planWindowUntil = 0; #challengePending = false;
  #results = []; #effects = []; #audit = [];
  #seenCommands = new Map();
  #ipadExceptionUntil = 0;
  #stopState = 'running'; // running|stop_requested|stopped
  #stopSource = null; #stopPending = new Set(); #stopAcked = new Set(); #stopAckSources = {} as Record<string,string>;
  #stopRequestedAt = null; #stopCompletedAt = null; #stopOverdue = false;

  constructor({ device, now, rand, restoredStopRecord }: { device: string; now: () => number; rand?: (n: number) => number; restoredStopRecord?: string | null }) {
    this.device = device; this.#now = now;
    this.#voice = new JarvisVoice({ now, ...(rand ? { rand } : {}) });
    if (restoredStopRecord !== undefined && restoredStopRecord !== null) {
      this.#restoreStop(restoredStopRecord);
    }
  }

  // --- 監査（単一チェーン。本文・音声・ベクトル・座標・対象名なし） ---
  #log(event, code = '') {
    const prevHash = this.#audit.length ? this.#audit[this.#audit.length - 1].hash : 'genesis';
    const base = { seq: this.#audit.length + 1, at: this.#now(), event, code, prevHash };
    const hash = sha256Hex(JSON.stringify(base));
    this.#audit.push(Object.freeze({ ...base, hash }));
  }
  auditLog() { return this.#audit.map((e) => Object.freeze({ ...e })); }
  verifyAuditChain() {
    let prev = 'genesis';
    for (const e of this.#audit) {
      if (e.prevHash !== prev) return false;
      const { hash, ...base } = e;
      if (sha256Hex(JSON.stringify(base)) !== hash) return false;
      prev = hash;
    }
    return true;
  }
  effects() { return this.#effects.map((e) => Object.freeze({ ...e })); }

  get ipadExceptionActive() { return this.device === 'ipad' && this.#now() < this.#ipadExceptionUntil; }
  get stopBlocked() { return this.#stopState !== 'running'; }
  // 全入口共通の唯一の遮断判定。入口ごとに条件がずれる余地を作らない。
  #blockedReason() {
    if (this.#stopState === 'stop_requested') return 'emergency_stop_requested_not_completed';
    if (this.#stopState === 'stopped') return 'emergency_stopped';
    if (this.#paused) return 'paused_by_user_takeover';
    return null;
  }

  stopSnapshot() {
    return Object.freeze({
      state: this.#stopState, source: this.#stopSource, overdue: this.#stopOverdue,
      pendingAcks: [...this.#stopPending], acked: [...this.#stopAcked], ackSources: { ...this.#stopAckSources }, notConnectedAcks: Object.entries(this.#stopAckSources).filter(([,v])=>v==='not_connected').map(([k])=>k),
      requestedAt: this.#stopRequestedAt, completedAt: this.#stopCompletedAt,
      message: this.#stopState === 'stop_requested'
        ? '緊急停止を要求中です。まだ停止完了ではありません。実行は遮断しています。'
        : this.#stopState === 'stopped'
          ? '緊急停止が完了しました。再開は画面から理由を選んで行ってください。'
          : '通常運転中です。',
    });
  }
  snapshot(link) {
    return Object.freeze({
      device: this.device, voiceState: this.#voice.state,
      phase: this.#phase, cancelReason: this.#cancelReason, paused: this.#paused, pauseReason: this.#pauseReason,
      planVersion: this.#planVersion, cursor: this.#cursor, stepCount: this.#steps.length,
      planWindowOpen: this.#now() < this.#planWindowUntil,
      challengePending: this.#challengePending,
      pendingCard: this.#pendingCard ? this.#pendingCard.cardId : null,
      pendingCardApproved: this.#pendingCard ? this.#pendingCard.approvedByScreen === true : false,
      stop: this.stopSnapshot(),
      ipadClickException: Object.freeze({
        active: this.ipadExceptionActive,
        enabledUntil: this.ipadExceptionActive ? this.#ipadExceptionUntil : null,
        default: false,
      }),
      link, effectCount: this.#effects.length, auditCount: this.#audit.length,
      dryRun: true,
    });
  }
  report() {
    const executed = this.#results.filter((r) => r.decision === 'executed');
    return Object.freeze({
      phase: this.#phase, planVersion: this.#planVersion,
      totalSteps: this.#steps.length, completedSteps: this.#cursor,
      executed: executed.length, verified: executed.filter((r) => r.verified).length,
      refused: this.#results.filter((r) => r.decision !== 'executed').length,
      results: this.#results.map((r) => Object.freeze({ ...r })),
      stop: this.stopSnapshot(), dryRun: true, auditChainValid: this.verifyAuditChain(),
    });
  }

  // --- 声（唯一のゲート。計画は声では受け取らず搬送フレームのみ） -----
  setupVoiceOnScreen(samples: unknown): any {
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    this.#voice.grantConsent();
    const enrolled = this.#voice.enroll(samples);
    if (!enrolled.ok) return refuse(enrolled.outcome.code);
    const armed = this.#voice.arm();
    if (!armed.ok) return refuse(armed.outcome.code);
    this.#log('voice_setup_completed');
    return Object.freeze({ ok: true, voiceState: this.#voice.state });
  }
  screenUnlockVoice() {
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    const r = this.#voice.unlockOnScreen();
    if (r.ok && this.#voice.state === 'idle') this.#voice.arm();
    this.#log('voice_unlocked_on_screen');
    return Object.freeze({ ok: r.ok, voiceState: this.#voice.state });
  }
  withdrawVoiceConsentOnScreen() {
    this.#voice.withdrawConsent();
    this.#planWindowUntil = 0; this.#challengePending = false;
    this.#invalidateCard('consent_withdrawn');
    this.#log('voice_consent_withdrawn_all_deleted');
    return Object.freeze({ ok: true, voiceState: this.#voice.state });
  }
  voiceInput(input: { text?: string; sample?: unknown; serverAsr?: boolean } = {}): any {
    const kind = typeof input.text === 'string' ? classifyPhrase(input.text) : 'request';
    // 緊急停止は同意なし・未登録・ロック中・誰の声でも即要求する。
    if (kind === 'emergency_stop') {
      const r = this.requestStop('any_voice');
      return Object.freeze({ ok: true, action: 'emergency_stop', stop: this.stopSnapshot(), already: r.already ?? false });
    }
    const blocked = this.#blockedReason();
    if (blocked) {
      this.#log('voice_refused_blocked', blocked);
      return refuse(blocked, { stop: this.stopSnapshot() });
    }
    const r = this.#voice.handleUtterance({
      text: input.text, sample: input.sample, serverAsr: input.serverAsr === true,
    });
    const code = r.outcome.code;
    if (code === 'challenge_required' || code === 'challenge_retry') {
      // グレー救済の途中では計画窓を開けない。搬送側の計画も保留される。
      this.#challengePending = true;
      this.#log('voice_challenge_pending_plan_held');
      return refuse('challenge_required', { challengePhrase: r.challengePhrase, planWindowOpen: false });
    }
    if (!r.ok) {
      // 他人の声・低品質・再生疑い・声承認の試み: 計画窓もカードも触らない。
      if (code === 'challenge_failed' || code === 'challenge_expired') this.#challengePending = false;
      this.#log('voice_refused_core_untouched', code);
      return refuse(code, { message: r.outcome.message });
    }
    this.#challengePending = false;
    if (r.action === 'wake') {
      this.#log('owner_wake');
      return Object.freeze({ ok: true, action: 'wake', planWindowOpen: false });
    }
    if (r.action === 'bye') {
      this.#planWindowUntil = 0;
      this.#invalidateCard('owner_bye');
      if (this.#phase === 'started') this.#phase = 'idle';
      this.#log('owner_bye_plan_window_closed');
      return Object.freeze({ ok: true, action: 'bye', planWindowOpen: false });
    }
    // 本人依頼（accept帯、またはグレー帯＋チャレンジ成功）で初めて計画窓が開く。
    this.#planWindowUntil = this.#now() + UNIFIED_POLICY.planWindowMs;
    if (this.#phase === 'idle' || this.#phase === 'reported') this.#phase = 'started';
    this.#log('owner_request_plan_window_opened');
    return Object.freeze({
      ok: true, action: 'request', planWindowOpen: true,
      planWindowUntil: this.#planWindowUntil,
    });
  }

  // --- 画面開始（本人が端末前にいる場合の計画窓） -----------------------
  screenStart({ channel = 'screen' }: { channel?: string } = {}): any {
    if (channel !== 'screen') return refuse('start_screen_only');
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked, { stop: this.stopSnapshot() });
    if (this.#challengePending) return refuse('voice_challenge_pending');
    this.#planWindowUntil = this.#now() + UNIFIED_POLICY.planWindowMs;
    if (this.#phase === 'cancelled') {
      // 中止した計画は破棄する。再開は新しい計画・新しい承認カードから。
      this.#steps = []; this.#cursor = 0; this.#pendingCard = null; this.#results = [];
      this.#phase = 'started';
    } else if (this.#phase === 'idle' || this.#phase === 'reported') this.#phase = 'started';
    this.#log('screen_start_plan_window_opened');
    return Object.freeze({ ok: true, planWindowOpen: true, planWindowUntil: this.#planWindowUntil });
  }

  #invalidateCard(code) {
    if (this.#pendingCard) {
      this.#pendingCard = null;
      if (this.#phase === 'awaiting_approval') this.#phase = 'planned';
      this.#log('approval_card_invalidated', code);
    }
  }

  // --- 計画（搬送フレームからのみ呼ばれる） -----------------------------
  #validateSteps(steps: any) {
    if (!Array.isArray(steps) || steps.length === 0) return 'empty_plan';
    if (steps.length > UNIFIED_POLICY.maxPlanSteps) return 'plan_too_many_steps';
    const stepKeys = ['feature', 'op', 'targetId', 'label', 'params', 'annotation'];
    for (const [i, s] of steps.entries()) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) return `step_must_be_object:${i}`;
      if (Object.keys(s).some((k) => !stepKeys.includes(k))) return `step_unexpected_field:${i}`;
      if (typeof s.feature !== 'string' || typeof s.op !== 'string'
        || typeof s.targetId !== 'string' || s.targetId.length === 0 || s.targetId.length > 128
        || typeof s.label !== 'string' || s.label.length === 0 || s.label.length > 128) {
        return `step_fields_required:${i}`;
      }
      if (!s.annotation || typeof s.annotation !== 'object'
        || Object.keys(s.annotation).some((k) => k !== 'targetId' && k !== 'label')) {
        return `annotation_fields_required:${i}`;
      }
      if (s.annotation.targetId !== s.targetId) return `annotation_target_mismatch:${i}`;
      if (s.annotation.label !== s.label) return `annotation_label_mismatch:${i}`;
      const scope = FEATURE_SCOPES[s.feature];
      if (!scope) return `unknown_feature:${s.feature}`;
      if (!OPERATIONS.includes(s.op)) return `unknown_operation:${s.op}`;
      if (!scope.includes(s.op)) return `out_of_scope:${s.feature}:${s.op}`;
      const dev = deviceRefusalReason(this.device, s.op, this.ipadExceptionActive);
      if (dev) return dev;
      const paramReason = validateParams(s.op, s.params ?? {});
      if (paramReason) return paramReason;
    }
    return null;
  }
  submitPlan(steps: any): any {
    const blocked = this.#blockedReason();
    if (blocked) { this.#log('plan_refused', blocked); return refuse(blocked); }
    if (this.#challengePending) { this.#log('plan_refused', 'voice_challenge_pending'); return refuse('voice_challenge_pending'); }
    if (this.#now() >= this.#planWindowUntil) {
      this.#log('plan_refused', 'plan_window_closed_owner_voice_or_screen_required');
      return refuse('plan_window_closed_owner_voice_or_screen_required');
    }
    // cancelled からの新規計画は可（中止した計画の実行・再承認は不可で、
    // 新計画には新しい承認カードと画面承認が改めて必要）。
    if (!['started', 'planned', 'awaiting_approval', 'cancelled', 'reported'].includes(this.#phase)) {
      return refuse(`cannot_plan_in_phase:${this.#phase}`);
    }
    const err = this.#validateSteps(steps);
    if (err) { this.#log('plan_refused', err); return refuse(err); }
    // 途中追加指示による差し替えでも旧カードは必ず失効する（版数で束縛）。
    const done = this.#phase === 'planned' || this.#phase === 'awaiting_approval'
      ? this.#steps.slice(0, this.#cursor) : [];
    this.#steps = [...done, ...steps.map((s) => Object.freeze({
      feature: s.feature, op: s.op, targetId: s.targetId, label: s.label,
      params: Object.freeze({ ...(s.params ?? {}) }),
      annotation: Object.freeze({ ...s.annotation }),
    }))];
    this.#cursor = done.length;
    if (done.length === 0) this.#results = [];
    this.#pendingCard = null;
    this.#planVersion += 1;
    this.#phase = 'planned';
    this.#cancelReason = null;
    this.#log('plan_accepted', `steps:${steps.length}:v${this.#planVersion}`);
    return Object.freeze({
      ok: true, phase: this.#phase, planVersion: this.#planVersion,
      stepCount: this.#steps.length, remaining: this.#steps.length - this.#cursor,
    });
  }

  // --- 承認カード発行（搬送フレーム）・画面承認（ローカル画面のみ） -----
  requestApproval(): any {
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    if (this.#phase !== 'planned' && this.#phase !== 'awaiting_approval') {
      return refuse(`cannot_request_approval_in_phase:${this.#phase}`);
    }
    const step = this.#steps[this.#cursor];
    if (!step) return refuse('no_remaining_steps');
    if (!APPROVAL_REQUIRED.has(step.op)) {
      return Object.freeze({ ok: true, approvalRequired: false, op: step.op });
    }
    if (this.device === 'ipad' && step.op === 'click' && !this.ipadExceptionActive) {
      return refuse('ipad_click_exception_not_enabled');
    }
    const existing = this.#pendingCard;
    if (existing && existing.stepIndex === this.#cursor
      && existing.planVersion === this.#planVersion && this.#now() < existing.expiresAt) {
      return Object.freeze({
        ok: true, approvalRequired: true, cardId: existing.cardId, label: existing.label,
        expiresAt: existing.expiresAt, approveBy: 'screen_button_only', alreadyPending: true,
      });
    }
    const card = {
      cardId: `card-${++this.#cardSeq}-${randomHex(6)}`,
      stepIndex: this.#cursor, planVersion: this.#planVersion,
      feature: step.feature, op: step.op, targetId: step.targetId, label: step.label,
      paramsHash: paramsHash(step.op, step.targetId, step.params),
      expiresAt: this.#now() + UNIFIED_POLICY.approvalTtlMs,
      used: false, approvedByScreen: false,
    };
    this.#pendingCard = card;
    this.#phase = 'awaiting_approval';
    this.#log('approval_card_issued', step.op);
    return Object.freeze({
      ok: true, approvalRequired: true, cardId: card.cardId, label: card.label,
      expiresAt: card.expiresAt, approveBy: 'screen_button_only',
    });
  }
  screenApprove(cardId: string, { channel = 'screen', echoLabel }: { channel?: string; echoLabel?: string } = {}): any {
    // 承認は画面ボタンのみ。声・ジェスチャー・搬送経由の承認は存在しない。
    if (channel !== 'screen') { this.#log('approval_refused', 'approval_screen_only'); return refuse('approval_screen_only'); }
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    const card = this.#pendingCard;
    if (!card || card.cardId !== cardId) return refuse('card_not_pending_or_stale_plan');
    if (card.planVersion !== this.#planVersion || card.stepIndex !== this.#cursor) {
      return refuse('card_stale_plan_version');
    }
    if (card.used) return refuse('card_already_used');
    if (this.#now() >= card.expiresAt) {
      this.#pendingCard = null;
      if (this.#phase === 'awaiting_approval') this.#phase = 'planned';
      this.#log('approval_refused', 'card_expired_120s');
      return refuse('card_expired_120s');
    }
    if (this.device === 'ipad' && card.op === 'click' && !this.ipadExceptionActive) {
      return refuse('ipad_click_exception_not_enabled');
    }
    if (echoLabel !== card.label) {
      this.#log('approval_refused', 'approval_label_mismatch');
      return refuse('approval_label_mismatch');
    }
    if (card.approvedByScreen) return refuse('card_already_approved');
    card.approvedByScreen = true;
    this.#log('approval_granted', 'screen_button_label_matched');
    return Object.freeze({ ok: true, cardId: card.cardId, approvedBy: 'screen_button' });
  }

  // --- 画面キャンセル（承認カードの「やめる」。画面ボタンのみ） ---------
  // 欠陥修正（2026-12-24）: 旧UIはカード表示を消すだけで、承認済みカードが
  // コアに残り、後から command を送れば実行できてしまった。本APIはカードを
  // 失効させ中間状態 cancelled へ移す。cancelled では実行・承認・承認カード
  // 再発行の全てを拒否し、進むには新規計画＋新規カード＋画面承認が要る。
  // 声・ジェスチャー・搬送経由のキャンセル入口は存在しない（承認と同じく
  // 画面ボタン限定。緊急停止だけは誰の声でも可のまま変えない）。
  screenCancelApproval(cardId: string, { channel = 'screen', reason = 'screen_cancel' }: { channel?: string; reason?: string } = {}): any {
    if (channel !== 'screen') { this.#log('approval_cancel_refused', 'cancel_screen_only'); return refuse('cancel_screen_only'); }
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    const card = this.#pendingCard;
    if (!card || card.cardId !== cardId) return refuse('card_not_pending_or_stale_plan');
    if (card.planVersion !== this.#planVersion || card.stepIndex !== this.#cursor) {
      return refuse('card_stale_plan_version');
    }
    if (card.used) return refuse('card_already_used');
    const afterApproval = card.approvedByScreen === true;
    this.#pendingCard = null;
    this.#phase = 'cancelled';
    this.#cancelReason = ['closed', 'request_changed'].includes(reason) ? reason : 'screen_cancel';
    this.#log('approval_cancelled_on_screen', (afterApproval ? 'after_approval' : 'before_approval') + (this.#cancelReason === 'screen_cancel' ? '' : `:${this.#cancelReason}`));
    return Object.freeze({
      ok: true, cardId: card.cardId, phase: this.#phase, executed: false,
      cancelledAfterApproval: afterApproval,
    });
  }

  // --- 実行（搬送フレームの command のみ。対象・操作の上書き不可） -----
  executeCommand({ commandId, countdownCompleted = false }: { commandId?: string; countdownCompleted?: boolean } = {}): any {
    const blocked = this.#blockedReason();
    if (blocked) { this.#log('command_refused', blocked); return refuse(blocked, { decision: 'refused' }); }
    if (typeof commandId !== 'string' || commandId.length === 0 || commandId.length > 128) {
      return refuse('command_id_required', { decision: 'refused' });
    }
    const step = this.#steps[this.#cursor];
    const fingerprint = step ? JSON.stringify({
      planVersion: this.#planVersion, stepIndex: this.#cursor,
      op: step.op, targetId: step.targetId,
      paramsHash: paramsHash(step.op, step.targetId, step.params),
    }) : null;
    if (this.#seenCommands.has(commandId)) {
      // 実行済みIDの再送は、完了後でも二重実行せず duplicate と答える。
      const dup = fingerprint === null || this.#seenCommands.get(commandId) === fingerprint;
      this.#log('command_refused', dup ? 'idempotent_replay' : 'id_conflict');
      return refuse(dup ? 'idempotent_replay' : 'id_conflict',
        { decision: dup ? 'duplicate' : 'conflict' });
    }
    if (this.#phase !== 'planned' && this.#phase !== 'awaiting_approval') {
      return refuse(`cannot_execute_in_phase:${this.#phase}`, { decision: 'refused' });
    }
    if (!step) return refuse('no_remaining_steps', { decision: 'refused' });
    if (this.device === 'ipad' && step.op === 'click' && !this.ipadExceptionActive) {
      return refuse('ipad_click_exception_not_enabled', { decision: 'refused' });
    }
    if (APPROVAL_REQUIRED.has(step.op)) {
      const card = this.#pendingCard;
      if (!card || card.stepIndex !== this.#cursor || card.planVersion !== this.#planVersion) {
        return refuse('approval_card_required_or_stale', { decision: 'refused' });
      }
      if (card.used) return refuse('card_already_used', { decision: 'refused' });
      if (this.#now() >= card.expiresAt) return refuse('card_expired_120s', { decision: 'refused' });
      if (card.op !== step.op || card.targetId !== step.targetId
        || card.paramsHash !== paramsHash(step.op, step.targetId, step.params)) {
        return refuse('card_content_mismatch', { decision: 'refused' });
      }
      if (!card.approvedByScreen) return refuse('card_not_approved_on_screen', { decision: 'refused' });
      if (IRREVERSIBLE.has(step.op) && countdownCompleted !== true) {
        return refuse('countdown_confirmation_required', { decision: 'refused' });
      }
      card.used = true; // 1回限り
    } else if (this.#now() >= this.#planWindowUntil) {
      // 承認不要のガイド系でも、本人依頼の窓が閉じたら実行しない。
      return refuse('plan_window_closed_owner_voice_or_screen_required', { decision: 'refused' });
    }
    this.#seenCommands.set(commandId, fingerprint);
    if (this.#seenCommands.size > 1000) this.#seenCommands.delete(this.#seenCommands.keys().next().value);
    const effect = Object.freeze({
      feature: step.feature, op: step.op, targetId: step.targetId, dryRun: true, at: this.#now(),
    });
    this.#effects.push(effect);
    const verified = this.#effects.includes(effect);
    this.#results.push(Object.freeze({
      stepIndex: this.#cursor, op: step.op, decision: 'executed',
      verified, verifyReason: verified ? 'effect_recorded' : 'effect_missing',
      irreversible: IRREVERSIBLE.has(step.op),
    }));
    this.#pendingCard = null;
    this.#cursor += 1;
    this.#phase = this.#cursor >= this.#steps.length ? 'reported' : 'planned';
    this.#log('step_executed_verified', step.op);
    return Object.freeze({
      ok: true, decision: 'executed', verified, phase: this.#phase,
      remaining: this.#steps.length - this.#cursor, dryRun: true,
    });
  }
  commandStatus(commandId: unknown): any {
    if (typeof commandId !== 'string' || !this.#seenCommands.has(commandId)) {
      return Object.freeze({ ok: false, decision: 'unknown', reason: 'no_such_command' });
    }
    return Object.freeze({ ok: true, decision: 'executed', commandId });
  }

  // --- iPad click例外（既定OFF。有効化は画面＋文言一致＋理由のみ） -----
  screenEnableIpadClickException({ channel = 'screen', echoLabel, reason, ttlMs = UNIFIED_POLICY.ipadClickExceptionMaxTtlMs }: { channel?: string; echoLabel?: string; reason?: string; ttlMs?: number } = {}): any {
    if (this.device !== 'ipad') return refuse('ipad_click_exception_ipad_only');
    if (channel !== 'screen') return refuse('ipad_exception_screen_only');
    const blocked = this.#blockedReason();
    if (blocked) return refuse(blocked);
    if (echoLabel !== IPAD_EXCEPTION_LABEL) return refuse('ipad_exception_label_mismatch');
    if (!reason || String(reason).trim() === '') return refuse('ipad_exception_reason_required');
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > UNIFIED_POLICY.ipadClickExceptionMaxTtlMs) {
      return refuse('ipad_exception_ttl_out_of_range');
    }
    this.#ipadExceptionUntil = this.#now() + ttlMs;
    this.#log('ipad_click_exception_enabled', 'screen_label_reason_ttl_bounded');
    return Object.freeze({ ok: true, active: true, enabledUntil: this.#ipadExceptionUntil });
  }
  screenDisableIpadClickException() {
    this.#ipadExceptionUntil = 0;
    this.#invalidateCard('ipad_exception_disabled');
    this.#log('ipad_click_exception_disabled');
    return Object.freeze({ ok: true, active: false });
  }

  // --- 物理奪還（全入口を同じコアで一時停止。自動再開なし） -----------
  physicalInput(type: string): any {
    if (!PHYSICAL_INPUT_TYPES.has(type)) return refuse(`unknown_physical_input:${type}`);
    if (type === 'hand_recovered') {
      this.#log('hand_recovered_noted', 'no_auto_resume');
      return Object.freeze({ ok: true, action: 'hand_recovered_noted', paused: this.#paused, resumeBy: 'explicit_screen_resume_only' });
    }
    this.#paused = true;
    this.#pauseReason = type;
    this.#planWindowUntil = 0;
    this.#challengePending = false;
    this.#ipadExceptionUntil = 0;
    this.#invalidateCard('physical_takeover');
    this.#log('paused_physical_takeover', type);
    return Object.freeze({ ok: true, action: 'paused_by_user', pausedBy: type, resumeBy: 'explicit_screen_resume_only' });
  }

  // --- 緊急停止（要求した瞬間に全入口遮断。ack完了まで完了と言わない） -
  requestStop(source: string): any {
    if (!STOP_SOURCES.has(source)) source = 'screen';
    if (this.#stopState !== 'running') {
      return Object.freeze({ ok: true, already: true, stop: this.stopSnapshot() });
    }
    this.#stopState = 'stop_requested';
    this.#stopSource = source;
    this.#stopRequestedAt = this.#now();
    this.#stopCompletedAt = null;
    this.#stopOverdue = false;
    this.#stopPending = new Set(STOP_SUBSYSTEMS);
    this.#stopAcked = new Set(); this.#stopAckSources = {};
    this.#phase = 'stopped';
    this.#pendingCard = null;
    this.#planWindowUntil = 0;
    this.#challengePending = false;
    this.#ipadExceptionUntil = 0;
    // 内部層（コア自身と声ゲート）はこの場で止まるため即ack。
    // 外部層（搬送・ジェスチャー）のackが揃うまで「要求中」のまま。
    this.#voice.handleUtterance({ text: '止めて' });
    this.#stopAcked.add('core'); this.#stopPending.delete('core'); this.#stopAckSources.core='real';
    this.#stopAcked.add('voice'); this.#stopPending.delete('voice'); this.#stopAckSources.voice='real';
    this.#log('emergency_stop_requested', source);
    return Object.freeze({ ok: true, stop: this.stopSnapshot() });
  }
  ackStop(subsystem: string, source: string = 'real'): any {
    if (this.#stopState === 'running') return refuse('not_stopping');
    if (!STOP_SUBSYSTEMS.includes(subsystem)) {
      return refuse(`unknown_subsystem:${subsystem}`, { stop: this.stopSnapshot() });
    }
    if (this.#stopAcked.has(subsystem)) {
      return refuse('duplicate_ack', { stop: this.stopSnapshot() });
    }
    if (!this.#stopPending.has(subsystem)) {
      return refuse('ack_not_pending', { stop: this.stopSnapshot() });
    }
    this.#stopAcked.add(subsystem); this.#stopAckSources[subsystem]=source;
    this.#stopPending.delete(subsystem);
    if (source === 'not_connected') {
      this.#log('emergency_stop_not_connected_recorded', subsystem);
    }
    if (this.#stopPending.size === 0) {
      this.#stopState = 'stopped';
      this.#stopCompletedAt = this.#now();
      this.#log('emergency_stop_completed');
    } else if (source !== 'not_connected') {
      this.#log('emergency_stop_ack_received', subsystem);
    }
    return Object.freeze({ ok: true, stop: this.stopSnapshot() });
  }

  // 相棒未接続層は確認対象なしとして明示記録する（模擬ackで完了したふりをしない）。
  ackStopNotConnected(subsystems: string[]): any {
    // 確認対象なしにできるのは相棒側の外部層だけ。内部層（core/voice）や
    // 未知・重複・確認待ちでない層が混ざる場合は、部分記録せず全体を拒否する。
    const unique = [...new Set(subsystems)];
    if (unique.length === 0 || unique.length !== subsystems.length
      || unique.some((sub) => !['gesture', 'transport'].includes(sub) || !this.#stopPending.has(sub))) {
      return refuse('not_connected_ack_invalid', { stop: this.stopSnapshot() });
    }
    const results = unique.map((sub) => this.ackStop(sub, 'not_connected'));
    return Object.freeze({ ok: results.every((r:any)=>r.ok), results, stop: this.stopSnapshot() });
  }

  // --- 再開（画面のみ。停止は完了後＋理由必須、奪還は画面明示のみ） ---
  screenResume({ channel = 'screen', reason }: { channel?: string; reason?: string } = {}): any {
    if (channel !== 'screen') return refuse('resume_screen_only');
    if (this.#stopState === 'stop_requested') {
      return refuse('stop_not_completed_yet', { stop: this.stopSnapshot() });
    }
    if (this.#stopState === 'stopped') {
      if (!reason || String(reason).trim() === '') return refuse('resume_reason_required');
      this.#stopState = 'running';
      this.#stopSource = null;
      this.#stopOverdue = false;
      this.#stopPending.clear(); this.#stopAcked.clear(); this.#stopAckSources = {};
      this.#stopRequestedAt = null; this.#stopCompletedAt = null;
      this.#paused = false; this.#pauseReason = null;
      this.#phase = 'idle';
      this.#steps = []; this.#cursor = 0; this.#pendingCard = null;
      this.#planWindowUntil = 0; this.#challengePending = false;
      this.#ipadExceptionUntil = 0;
      this.#voice.resumeOnScreen();
      this.#log('resumed_after_stop', 'screen_with_reason');
      return Object.freeze({ ok: true, stop: this.stopSnapshot(), phase: this.#phase });
    }
    if (this.#paused) {
      this.#paused = false; this.#pauseReason = null;
      this.#log('resumed_after_takeover', 'explicit_screen');
      return Object.freeze({ ok: true, phase: this.#phase, paused: false });
    }
    return refuse('not_stopped_or_paused');
  }

  tick() {
    if (this.#stopState === 'stop_requested'
      && this.#stopRequestedAt !== null
      && this.#now() - this.#stopRequestedAt > UNIFIED_POLICY.stopAckDeadlineMs) {
      this.#stopOverdue = true; // 期限超過でも完了扱いせず遮断維持・可視
    }
    const voiceTick = this.#voice.tick();
    if (voiceTick.outcome.code === 'challenge_expired') this.#challengePending = false;
    return Object.freeze({
      ok: true, stop: this.stopSnapshot(),
      voiceOutcome: voiceTick.outcome.code,
      ipadClickExceptionActive: this.ipadExceptionActive,
    });
  }

  // --- 停止状態の永続化（チェックサム付き。破損は fail-closed） -------
  serializeStopRecord() {
    const body = {
      v: 1, state: this.#stopState, source: this.#stopSource,
      pending: [...this.#stopPending], acked: [...this.#stopAcked],
      ackSources: { ...this.#stopAckSources },
    };
    const checksum = sha256Hex(JSON.stringify(body));
    return JSON.stringify({ ...body, checksum });
  }
  #restoreStop(raw) {
    const failClosed = () => {
      this.#stopState = 'stopped';
      this.#stopSource = 'corrupt_record_fail_closed';
      this.#stopPending = new Set();
      this.#stopAcked = new Set(STOP_SUBSYSTEMS);
      this.#stopAckSources = {};
      this.#phase = 'stopped';
      this.#log('stop_record_corrupt_fail_closed');
    };
    try {
      if (typeof raw !== 'string') return failClosed();
      const o = JSON.parse(raw);
      if (!o || typeof o !== 'object' || Array.isArray(o)) return failClosed();
      const { checksum, ...body } = o;
      if (o.v !== 1 || typeof checksum !== 'string'
        || sha256Hex(JSON.stringify(body)) !== checksum) {
        return failClosed();
      }
      if (!['running', 'stop_requested', 'stopped'].includes(o.state)) return failClosed();
      if (o.source !== null && !STOP_SOURCES.has(o.source)) return failClosed();
      if (!Array.isArray(o.pending) || !Array.isArray(o.acked)) return failClosed();
      if (o.pending.some((s) => !STOP_SUBSYSTEMS.includes(s))
        || o.acked.some((s) => !STOP_SUBSYSTEMS.includes(s))) return failClosed();
      if (o.pending.some((s) => o.acked.includes(s))) return failClosed();
      // ackSources は後から追加した項目。無い旧記録は不明として受け入れ、
      // ある場合は acked と整合し、not_connected は外部層だけに限る。
      if (o.ackSources !== undefined) {
        if (!o.ackSources || typeof o.ackSources !== 'object' || Array.isArray(o.ackSources)) return failClosed();
        for (const [sub, src] of Object.entries(o.ackSources)) {
          if (!o.acked.includes(sub) || !['real', 'not_connected'].includes(src as string)) return failClosed();
          if (src === 'not_connected' && !['gesture', 'transport'].includes(sub)) return failClosed();
        }
      }
      if (o.state === 'running' && (o.pending.length !== 0 || o.acked.length !== 0)) return failClosed();
      if (o.state === 'stopped' && o.pending.length !== 0) return failClosed();
      if (o.state === 'stop_requested') {
        // 内部層のackが無い記録は整合しないため信用しない。
        if (!o.acked.includes('core') || !o.acked.includes('voice')) return failClosed();
        if (o.pending.length === 0) return failClosed();
      }
      this.#stopState = o.state;
      this.#stopSource = o.source ?? null;
      this.#stopPending = new Set(o.pending);
      this.#stopAcked = new Set(o.acked);
      this.#stopAckSources = { ...(o.ackSources ?? {}) };
      if (o.state !== 'running') {
        this.#phase = 'stopped';
        this.#stopRequestedAt = this.#now();
        this.#voice.handleUtterance({ text: '止めて' });
      }
      this.#log('stop_record_restored', o.state);
    } catch {
      failClosed();
    }
  }
}

// --- ペアリング（頭脳側と共通の導出。秘密単体では鍵にならない） -------
const PROTOCOL_VERSION = 1;
export function derivePairing(secret: Uint8Array, brainNonce: string, companionNonce: string) {
  const sasDigest = hmacSha256(secret, utf8(`sas:${brainNonce}:${companionNonce}`));
  const sasNum = new DataView(sasDigest.buffer, sasDigest.byteOffset).getUint32(0) % 1_000_000;
  const sessionKey = hkdfSha256(
    secret, utf8(`${brainNonce}:${companionNonce}`),
    utf8('origin-companion-session-v1'), 32,
  );
  return { sas: String(sasNum).padStart(6, '0'), sessionKey };
}
export function parsePairingPayload(payload: unknown) {
  if (typeof payload !== 'string') return null;
  const m = payload.match(/^origin-companion-pair:v(\d+):([A-Za-z0-9_-]+)$/);
  if (!m || Number(m[1]) !== PROTOCOL_VERSION) return null;
  const secret = base64UrlDecode(m[2]);
  return secret && secret.length === 32 ? secret : null;
}

const FRAME_FIELDS = Object.freeze({
  hello: ['type', 'version', 'device', 'ops', 'epoch', 'seq', 'issuedAt', 'auth'],
  heartbeat: ['type', 'epoch', 'seq', 'issuedAt', 'auth'],
  plan: ['type', 'epoch', 'seq', 'issuedAt', 'auth', 'steps'],
  request_approval: ['type', 'epoch', 'seq', 'issuedAt', 'auth'],
  command: ['type', 'epoch', 'seq', 'issuedAt', 'auth', 'commandId', 'countdownCompleted'],
  query_status: ['type', 'epoch', 'seq', 'issuedAt', 'auth', 'commandId'],
  stop_ack: ['type', 'epoch', 'seq', 'issuedAt', 'auth', 'subsystem'],
  emergency_stop: ['type', 'epoch', 'seq', 'issuedAt', 'auth'],
});
const hmacHex = (key, data) => hmacSha256Hex(key, data);
function frameCanonical(frame) {
  const { auth, ...rest } = frame;
  const sorted = {};
  for (const k of Object.keys(rest).sort()) sorted[k] = rest[k];
  return JSON.stringify(sorted);
}
function eqHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = hexToBytes(a); const bb = hexToBytes(b);
  return ba !== null && bb !== null && constantTimeEqual(ba, bb);
}
const validNonce = (n) => typeof n === 'string' && n.length >= 8 && n.length <= 64;

// --- 搬送エンドポイント（外部へ渡る唯一の入口） -------------------------
// 頭脳側操作は receive() の署名付きフレームのみ。画面・声・物理・
// ジェスチャーは端末ローカルの人間入力で、同じ単一コアへ入る。
// コアと声ゲートへの参照はプライベートフィールドの外に出ない。
export class UnifiedJarvisEndpoint {
  #now; #core;
  #pairingSecret = null; #pairingExpiresAt = 0; #pairingAttempts = 0; #pairingUsed = false;
  #sessionKey = null; #epoch = 0; #lastSeq = 0;
  #lastHeartbeatAt = null; #linkLost = false;

  constructor({ device = 'pc', now = () => Date.now(), rand, restoredStopRecord }: { device?: string; now?: () => number; rand?: (n: number) => number; restoredStopRecord?: string | null } = {}) {
    if (!DEVICE_CAPABILITIES[device]) throw new Error(`unknown_device:${device}`);
    this.#now = now;
    this.#core = new UnifiedCore({ device, now, rand, restoredStopRecord });
  }

  #linkSnapshot() {
    return Object.freeze({
      paired: this.#sessionKey !== null, epoch: this.#epoch, linkLost: this.#linkLost,
    });
  }
  state() { return this.#core.snapshot(this.#linkSnapshot()); }
  report() { return this.#core.report(); }
  auditLog() { return this.#core.auditLog(); }
  verifyAuditChain() { return this.#core.verifyAuditChain(); }
  effects() { return this.#core.effects(); }
  serializeStopRecord() { return this.#core.serializeStopRecord(); }

  // ローカル人間入力（画面・声・物理・ジェスチャー停止/ack）
  setupVoiceOnScreen(samples: unknown) { return this.#core.setupVoiceOnScreen(samples); }
  screenUnlockVoice() { return this.#core.screenUnlockVoice(); }
  withdrawVoiceConsentOnScreen() { return this.#core.withdrawVoiceConsentOnScreen(); }
  voiceInput(input: { text?: string; sample?: unknown; serverAsr?: boolean }) { return this.#core.voiceInput(input); }
  screenStart(opts?: { channel?: string }) { return this.#core.screenStart(opts); }
  screenApprove(cardId: string, opts?: { channel?: string; echoLabel?: string }) { return this.#core.screenApprove(cardId, opts); }
  screenCancelApproval(cardId: string, opts?: { channel?: string; reason?: string }) { return this.#core.screenCancelApproval(cardId, opts); }
  screenResume(opts?: { channel?: string; reason?: string }) { return this.#core.screenResume(opts); }
  screenEmergencyStop() {
    const r = this.#core.requestStop('screen');
    return Object.freeze({ ok: true, action: 'emergency_stop', stop: this.#core.stopSnapshot(), already: r.already ?? false });
  }
  gestureEmergencyStop() {
    const r = this.#core.requestStop('gesture');
    return Object.freeze({ ok: true, action: 'emergency_stop', stop: this.#core.stopSnapshot(), already: r.already ?? false });
  }
  // ジェスチャー層が実際に止まったことのack（止める方向の信号のみ）。
  signalGestureStopped() { return this.#core.ackStop('gesture'); }
  ackStopNotConnected(subsystems: string[]) { return this.#core.ackStopNotConnected(subsystems); }
  physicalInput(type: string) { return this.#core.physicalInput(type); }
  screenEnableIpadClickException(opts?: { channel?: string; echoLabel?: string; reason?: string; ttlMs?: number }) { return this.#core.screenEnableIpadClickException(opts); }
  screenDisableIpadClickException() { return this.#core.screenDisableIpadClickException(); }

  // ペアリング発行・確定は画面のみ。確定してもセッション鍵は返さない
  // （頭脳側は秘密と nonce から自前で導出する）。停止中でも再接続は
  // できるが、それ自体では遮断は解けない。
  issuePairingOnScreen({ channel = 'screen' }: { channel?: string } = {}): any {
    if (channel !== 'screen') return refuse('pairing_issue_screen_only');
    this.#pairingSecret = randomBytes(32);
    this.#pairingExpiresAt = this.#now() + UNIFIED_POLICY.pairingTtlMs;
    this.#pairingAttempts = 0;
    this.#pairingUsed = false;
    return Object.freeze({
      ok: true,
      payload: `origin-companion-pair:v${PROTOCOL_VERSION}:${base64UrlEncode(this.#pairingSecret)}`,
      expiresAt: this.#pairingExpiresAt,
    });
  }
  confirmPairingOnScreen({ brainNonce, companionNonce, sasShownOnBrain, channel = 'screen' }: { brainNonce?: string; companionNonce?: string; sasShownOnBrain?: string; channel?: string } = {}): any {
    if (channel !== 'screen') return refuse('pairing_confirm_screen_only');
    if (!this.#pairingSecret || this.#pairingUsed) return refuse('pairing_not_issued');
    if (this.#now() > this.#pairingExpiresAt) return refuse('pairing_expired');
    if (this.#pairingAttempts >= UNIFIED_POLICY.pairingMaxAttempts) return refuse('pairing_attempts_exceeded');
    if (!validNonce(brainNonce) || !validNonce(companionNonce)) return refuse('pairing_nonce_invalid');
    const { sas, sessionKey } = derivePairing(this.#pairingSecret, brainNonce, companionNonce);
    if (sas !== sasShownOnBrain) {
      this.#pairingAttempts += 1;
      return refuse('pairing_sas_mismatch', {
        attemptsLeft: UNIFIED_POLICY.pairingMaxAttempts - this.#pairingAttempts,
      });
    }
    this.#pairingUsed = true;
    this.#pairingSecret = null;
    this.#sessionKey = sessionKey;
    this.#epoch += 1;
    this.#lastSeq = 0;
    this.#lastHeartbeatAt = this.#now();
    this.#linkLost = false;
    return Object.freeze({ ok: true, epoch: this.#epoch });
  }

  // デッドマン: ハートビート途絶で単一コアへ停止要求。復帰は新セッション
  // ＋ack完了＋画面再開（理由必須）のみで、自動再開しない。
  tick() {
    let deadman = false;
    if (this.#sessionKey && !this.#linkLost && this.#lastHeartbeatAt !== null
      && this.#now() - this.#lastHeartbeatAt > UNIFIED_POLICY.heartbeatTimeoutMs) {
      this.#linkLost = true;
      deadman = true;
      this.#core.requestStop('transport_deadman');
    }
    const coreTick = this.#core.tick();
    return Object.freeze({
      ok: true, deadman, link: this.#linkSnapshot(),
      stop: coreTick.stop, voiceOutcome: coreTick.voiceOutcome,
    });
  }

  #frameRefuse(reason) {
    return Object.freeze({ ok: false, type: 'refused', reason, dryRun: true });
  }
  // 頭脳側の唯一の入口。承認フレーム・直接実行フレームは型として存在しない。
  receive(raw: unknown): any {
    if (typeof raw !== 'string') return this.#frameRefuse('frame_must_be_string');
    if (utf8(raw).length > UNIFIED_POLICY.maxFrameBytes) return this.#frameRefuse('frame_too_large');
    let frame;
    try { frame = JSON.parse(raw); } catch { return this.#frameRefuse('frame_not_json'); }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return this.#frameRefuse('frame_must_be_object');
    if (typeof frame.type !== 'string' || !(frame.type in FRAME_FIELDS)) {
      return this.#frameRefuse(`unknown_frame_type:${String(frame.type)}`);
    }
    // 緊急停止だけは未認証・期限切れ・旧セッション・切断中でも受ける。
    if (frame.type === 'emergency_stop') {
      this.#core.requestStop('transport_emergency_stop');
      return Object.freeze({ ok: true, type: 'emergency_stop_requested', stop: this.#core.stopSnapshot() });
    }
    const allowed = FRAME_FIELDS[frame.type];
    for (const k of Object.keys(frame)) {
      if (!allowed.includes(k)) return this.#frameRefuse(`unexpected_field:${k}`);
    }
    if (!this.#sessionKey) return this.#frameRefuse('no_session_pairing_required');
    if (this.#linkLost) return this.#frameRefuse('link_lost_new_session_required');
    if (frame.epoch !== this.#epoch) return this.#frameRefuse('stale_session_epoch_replay_refused');
    if (!Number.isInteger(frame.seq) || frame.seq <= this.#lastSeq) {
      return this.#frameRefuse('seq_replay_or_rollback_refused');
    }
    if (!Number.isFinite(frame.issuedAt)) return this.#frameRefuse('issued_at_required');
    const age = this.#now() - frame.issuedAt;
    if (age > UNIFIED_POLICY.frameTtlMs) return this.#frameRefuse('frame_expired');
    if (age < -UNIFIED_POLICY.maxClockSkewMs) return this.#frameRefuse('frame_from_future_clock_skew');
    if (!eqHex(frame.auth, hmacHex(this.#sessionKey, frameCanonical(frame)))) {
      return this.#frameRefuse('bad_frame_auth');
    }
    this.#lastSeq = frame.seq;
    this.#lastHeartbeatAt = this.#now();

    switch (frame.type) {
      case 'hello': {
        if (frame.version !== PROTOCOL_VERSION) return this.#frameRefuse(`protocol_version_mismatch:${frame.version}`);
        if (frame.device !== this.state().device) return this.#frameRefuse(`device_mismatch:${frame.device}`);
        const expected = [...DEVICE_CAPABILITIES[frame.device]].sort();
        const declared = Array.isArray(frame.ops) ? [...frame.ops].sort() : [];
        if (JSON.stringify(declared) !== JSON.stringify(expected)) {
          return this.#frameRefuse('capability_declaration_mismatch');
        }
        return Object.freeze({
          ok: true, type: 'hello_ack', version: PROTOCOL_VERSION,
          device: frame.device, ops: expected, dryRun: true,
        });
      }
      case 'heartbeat':
        return Object.freeze({ ok: true, type: 'heartbeat_ack', epoch: this.#epoch });
      case 'plan': {
        const r = this.#core.submitPlan(frame.steps);
        return Object.freeze({ ...r, type: 'plan_result' });
      }
      case 'request_approval': {
        const r = this.#core.requestApproval();
        return Object.freeze({ ...r, type: 'approval_card' });
      }
      case 'command': {
        const r = this.#core.executeCommand({
          commandId: frame.commandId,
          countdownCompleted: frame.countdownCompleted === true,
        });
        return Object.freeze({ ...r, type: 'command_result', commandId: frame.commandId ?? null });
      }
      case 'query_status': {
        if (frame.commandId !== undefined) {
          return Object.freeze({ ...this.#core.commandStatus(frame.commandId), type: 'status' });
        }
        const rep = this.#core.report();
        return Object.freeze({
          ok: true, type: 'status', phase: rep.phase,
          executed: rep.executed, verified: rep.verified, refused: rep.refused,
          stopState: rep.stop.state, dryRun: true,
        });
      }
      case 'stop_ack': {
        // 搬送層は自層のackだけを出せる。他層のack偽装は不可。
        if (frame.subsystem !== 'transport') {
          return Object.freeze({ ok: false, type: 'stop_ack_result', reason: 'transport_can_ack_only_itself' });
        }
        const r = this.#core.ackStop('transport');
        return Object.freeze({ ...r, type: 'stop_ack_result' });
      }
      default:
        return this.#frameRefuse(`unhandled_frame_type:${frame.type}`);
    }
  }
}

// --- 頭脳側クライアント（フレーム作成のみ。実行権限は持たない） -------
export class BrainClient {
  #now; #sessionKey = null; #epoch = 0; #seq = 0; #connected = false;
  constructor({ now = () => Date.now() }: { now?: () => number } = {}) { this.#now = now; }
  attach(sessionKey: Uint8Array, epoch: number): any {
    this.#sessionKey = sessionKey; this.#epoch = epoch; this.#seq = 0;
    this.#connected = true;
    return Object.freeze({ ok: true, epoch });
  }
  disconnect() { this.#connected = false; }
  buildFrame(type: string, fields: Record<string, unknown> = {}): any {
    if (!(type in FRAME_FIELDS)) return refuse(`unknown_frame_type:${type}`);
    if (!this.#connected && type !== 'emergency_stop') return refuse('offline_not_queued');
    const frame = { ...fields, type, epoch: this.#epoch, seq: ++this.#seq, issuedAt: this.#now() };
    const signed = this.#sessionKey
      ? { ...frame, auth: hmacHex(this.#sessionKey, frameCanonical(frame)) }
      : frame;
    return Object.freeze({ ok: true, raw: JSON.stringify(signed), frame: signed });
  }
  hello(device: string): any {
    return this.buildFrame('hello', {
      version: PROTOCOL_VERSION, device, ops: [...(DEVICE_CAPABILITIES[device] ?? [])],
    });
  }
}
