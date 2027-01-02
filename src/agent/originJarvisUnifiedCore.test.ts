// 敵対的テスト25件: 隔離試作 jarvis-unified-core/test/unified.test.mjs を
// 本体の vitest 形式へ移植（判定・期待値は試作と同一。構造証明のみ
// 本体ファイル構成へ合わせ、末尾に配線追加テストを分けて置く）。
// 敵対的テスト: 統一の証明（単一コア・唯一の声ゲート・搬送層入口のみ）。
// 迂回・偽装・再生・改竄・状態分岐を試み、全て拒否/遮断されることを実測する。
import { expect, test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import * as mod from './originJarvisUnifiedCore';
import {
  UnifiedJarvisEndpoint, BrainClient, parsePairingPayload, derivePairing,
  UNIFIED_POLICY, IPAD_EXCEPTION_LABEL, resolveJarvisUnified,
} from './originJarvisUnifiedCore';
import {
  base64UrlDecode, base64UrlEncode, bytesToHex, hkdfSha256, hmacSha256Hex, sha256Hex, utf8,
} from './originJarvisUnifiedCrypto';

const DIM = 192;
let jitter = 0;
const vec = (c) => {
  const v = new Array(DIM).fill(0);
  v[0] = c; v[1] = Math.sqrt(Math.max(0, 1 - c * c)); v[2] = (jitter += 1) * 1e-7;
  return v;
};
const sample = (c, over = {}) => ({ embedding: vec(c), snrDb: 20, durationMs: 1500, onDevice: true, ...over });
const step = (op, targetId, label, params = {}, feature = 'jarvis') =>
  ({ feature, op, targetId, label, params, annotation: { targetId, label } });
const CLICK = () => [step('click', 'btn-save', '「保存」を押す')];

function setupRaw(device = 'pc') {
  let now = 1_700_000_000_000; let seed = 7; let pairSeq = 0;
  const ep = new UnifiedJarvisEndpoint({
    device, now: () => now,
    rand: (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; },
  });
  const brain = new BrainClient({ now: () => now });
  const pair = (b = brain) => {
    pairSeq += 1;
    const issued = ep.issuePairingOnScreen();
    assert.equal(issued.ok, true);
    const secret = parsePairingPayload(issued.payload);
    const brainNonce = `brain-nonce-${pairSeq}-xxxx`;
    const companionNonce = `companion-nonce-${pairSeq}-yyyy`;
    const { sas, sessionKey } = derivePairing(secret, brainNonce, companionNonce);
    const confirmed = ep.confirmPairingOnScreen({ brainNonce, companionNonce, sasShownOnBrain: sas });
    assert.equal(confirmed.ok, true);
    assert.equal('sessionKey' in confirmed, false);
    b.attach(sessionKey, confirmed.epoch);
    return { sessionKey, epoch: confirmed.epoch };
  };
  const send = (type, fields = {}, b = brain) => {
    const f = b.buildFrame(type, fields);
    assert.equal(f.ok, true, `buildFrame ${type}`);
    return ep.receive(f.raw);
  };
  return { ep, brain, pair, send, advance: (ms) => { now += ms; }, now: () => now };
}
function setup(device = 'pc') {
  const s = setupRaw(device);
  s.pair();
  assert.equal(s.send('hello', { version: 1, device, ops: s.brain.hello(device).frame.ops }).ok, true);
  assert.equal(s.ep.setupVoiceOnScreen([sample(1), sample(1), sample(1)]).ok, true);
  return s;
}
const wake = (s, c = 0.95) => s.ep.voiceInput({ text: 'ハイ、オリン', sample: sample(c) });
const request = (s, c = 0.95) => s.ep.voiceInput({ text: '保存ボタンを押して', sample: sample(c) });
function plannedClick(s) {
  assert.equal(wake(s).ok, true);
  assert.equal(request(s).ok, true);
  assert.equal(s.send('plan', { steps: CLICK() }).ok, true);
  const card = s.send('request_approval');
  assert.equal(card.approvalRequired, true);
  return card;
}

test('構造証明: importは新版声ゲートのみ、生成は声ゲート1・コア1、公開面に直接入口なし', () => {
  const src = readFileSync(resolve(process.cwd(), 'src/agent/originJarvisUnifiedCore.ts'), 'utf8');
  const voiceSrc = readFileSync(resolve(process.cwd(), 'src/agent/originJarvisUnifiedVoice.ts'), 'utf8');
  const cryptoSrc = readFileSync(resolve(process.cwd(), 'src/agent/originJarvisUnifiedCrypto.ts'), 'utf8');
  const imports = src.split('\n').filter((l) => l.startsWith('import '));
  assert.equal(imports.length, 2);
  assert.ok(imports.some((l) => l.includes('originJarvisUnifiedVoice')));
  // 本体組み込み: ブラウザ互換のため node:crypto / Buffer へ依存しない
  for (const s of [src, voiceSrc, cryptoSrc]) {
    assert.ok(!/^import .*from 'node:/m.test(s));
    assert.ok(!/\bBuffer\./.test(s));
  }
  for (const banned of [
    'voice-owner-only', 'companion-unified2', 'companion-transport',
    'jarvis-level50-companion', 'jarvis-outside-priority',
    'OwnerVoiceGate', 'CompanionSession', 'CompanionUnified2', 'CompanionEndpoint',
  ]) assert.ok(!src.includes(banned), `banned reference: ${banned}`);
  assert.equal(src.split('new JarvisVoice').length - 1, 1);
  assert.equal(src.split('new UnifiedCore').length - 1, 1);
  assert.ok(!src.includes('export class UnifiedCore'));
  assert.deepEqual(Object.keys(mod).sort(), [
    'BrainClient', 'IPAD_EXCEPTION_LABEL', 'JARVIS_UNIFIED_STOP_KEY', 'STOP_SUBSYSTEMS',
    'UNIFIED_POLICY', 'UnifiedJarvisEndpoint', 'derivePairing', 'jarvisUnifiedEnabled',
    'parsePairingPayload', 'resolveJarvisUnified',
  ]);
  const { ep } = setupRaw();
  for (const prop of ['core', 'session', 'voice', 'voiceGate', 'stop', 'ipadException', 'device']) {
    assert.equal((ep as any)[prop], undefined, prop);
  }
  const methods = Object.getOwnPropertyNames(UnifiedJarvisEndpoint.prototype);
  for (const banned of [
    'execute', 'executeCurrentStep', 'executeCommand', 'approveOnScreen',
    'submitPlan', 'requestOperation', 'requestApproval', 'startByVoice',
    'startByScreen', 'redirectByVoice', 'emergencyStopByVoice',
    'setKillSwitch', 'grantVoiceConsent', 'enrollOwnerVoice', 'ackStop',
  ]) assert.ok(!methods.includes(banned), `direct entry exists: ${banned}`);
});

test('一気通貫: 本人声で計画窓→搬送計画→画面承認(文言一致)→搬送command→報告', () => {
  const s = setup();
  const card = plannedClick(s);
  assert.equal(card.approveBy, 'screen_button_only');
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '別の文言' }).reason, 'approval_label_mismatch');
  assert.equal(s.ep.screenApprove(card.cardId, { channel: 'voice', echoLabel: '「保存」を押す' }).reason, 'approval_screen_only');
  assert.equal(s.ep.screenApprove(card.cardId, { channel: 'gesture', echoLabel: '「保存」を押す' }).reason, 'approval_screen_only');
  assert.equal(s.ep.screenApprove(card.cardId, { channel: 'transport', echoLabel: '「保存」を押す' }).reason, 'approval_screen_only');
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).ok, true);
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).reason, 'card_already_approved');
  const r = s.send('command', { commandId: 'cmd-1' });
  assert.equal(r.ok, true); assert.equal(r.decision, 'executed'); assert.equal(r.verified, true);
  const rep = s.ep.report();
  assert.equal(rep.executed, 1); assert.equal(rep.verified, 1); assert.equal(rep.auditChainValid, true);
  assert.equal(s.send('query_status', { commandId: 'cmd-1' }).decision, 'executed');
  assert.equal(s.send('query_status').executed, 1);
});

test('グレー帯はチャレンジ救済経路でのみ通り、途中は計画が保留される', () => {
  const s = setup();
  assert.equal(wake(s).ok, true);
  const r = request(s, 0.78); // 旧単段0.82では落ちる帯
  assert.equal(r.ok, false); assert.equal(r.reason, 'challenge_required');
  assert.equal(s.ep.state().challengePending, true);
  assert.equal(s.ep.state().planWindowOpen, false);
  assert.equal(s.send('plan', { steps: CLICK() }).reason, 'voice_challenge_pending');
  assert.equal(s.ep.screenStart().reason, 'voice_challenge_pending');
  const ok = s.ep.voiceInput({ text: r.challengePhrase, sample: sample(0.78) });
  assert.equal(ok.ok, true); assert.equal(ok.planWindowOpen, true);
  assert.equal(s.send('plan', { steps: CLICK() }).ok, true);
});

test('グレー帯チャレンジ失敗では計画窓は開かず、計画は拒否される', () => {
  const s = setup(); wake(s);
  assert.equal(request(s, 0.78).reason, 'challenge_required');
  assert.equal(s.ep.voiceInput({ text: 'ちがう文', sample: sample(0.78) }).reason, 'challenge_required');
  assert.equal(s.ep.voiceInput({ text: 'ちがう文', sample: sample(0.78) }).reason, 'challenge_failed');
  assert.equal(s.ep.state().planWindowOpen, false);
  assert.equal(s.send('plan', { steps: CLICK() }).reason, 'plan_window_closed_owner_voice_or_screen_required');
  assert.equal(s.ep.state().phase, 'idle');
});

test('旧ゲート単独で通るはずの再生・低品質は新版ゲートで落ちる', () => {
  const s = setup();
  const owner = sample(0.95);
  assert.equal(s.ep.voiceInput({ text: 'ハイ、オリン', sample: owner }).ok, true);
  const replay = { embedding: [...owner.embedding], snrDb: 20, durationMs: 1500, onDevice: true };
  const r = s.ep.voiceInput({ text: '保存して', sample: replay });
  assert.equal(r.ok, false); assert.equal(r.reason, 'replay_suspect');
  assert.equal(s.ep.state().planWindowOpen, false);
  const low = s.ep.voiceInput({ text: '保存して', sample: sample(0.99, { snrDb: 3 }) });
  assert.equal(low.ok, false); assert.equal(low.reason, 'low_quality');
  const raw = s.ep.voiceInput({ text: '保存して', sample: { ...sample(0.99), audio: 'x' } });
  assert.equal(raw.ok, false); assert.equal(raw.reason, 'raw_audio_rejected');
});

test('他人の声・低品質ではコアに一切触れない（計画窓・計画・カード不変）', () => {
  const s = setup();
  const before = s.ep.state();
  assert.equal(request(s, 0.1).ok, false);
  assert.equal(wake(s, 0.99).ok, true); // 本人wake自体は計画窓を開けない
  assert.equal(s.ep.state().planWindowOpen, false);
  assert.equal(s.send('plan', { steps: CLICK() }).reason, 'plan_window_closed_owner_voice_or_screen_required');
  const after = s.ep.state();
  assert.equal(after.phase, before.phase);
  assert.equal(after.planVersion, 0);
  assert.equal(after.effectCount, 0);
  assert.equal(after.pendingCard, null);
});

test('声承認は本人でも他人でも不可で、承認待ちカードは消費されない', () => {
  const s = setup();
  const card = plannedClick(s);
  assert.equal(s.ep.voiceInput({ text: '承認', sample: sample(0.99) }).reason, 'voice_approval_forbidden');
  assert.equal(s.ep.voiceInput({ text: '実行して', sample: sample(0.05) }).reason, 'voice_approval_forbidden');
  assert.equal(s.send('command', { commandId: 'cmd-voice-approve' }).reason, 'card_not_approved_on_screen');
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).ok, true);
  assert.equal(s.send('command', { commandId: 'cmd-voice-approve' }).ok, true);
});

test('搬送層迂回の直接実行・直接承認フレームは型として存在せず全て拒否', () => {
  const s = setup();
  const card = plannedClick(s);
  for (const raw of [
    JSON.stringify({ type: 'approve', cardId: card.cardId, echoLabel: '「保存」を押す' }),
    JSON.stringify({ type: 'execute', op: 'click', targetId: 'btn-save' }),
    JSON.stringify({ type: 'execute_current_step' }),
    'not json', '[]', '"plan"',
  ]) assert.equal(s.ep.receive(raw).ok, false, raw);
  // 署名が正しくても未知フィールド密輸（承認偽装・対象上書き）は拒否
  assert.equal(s.send('command', { commandId: 'c1', echoLabel: '「保存」を押す' }).reason, 'unexpected_field:echoLabel');
  assert.equal(s.send('command', { commandId: 'c1', op: 'delete_file', targetId: 'x' }).ok, false);
  assert.equal(s.send('request_approval', { label: '「保存」を押す', approved: true }).ok, false);
  assert.equal(s.send('plan', { steps: CLICK(), channel: 'screen' }).reason, 'unexpected_field:channel');
  // 未署名・偽署名 command は拒否
  const unsigned = JSON.stringify({
    type: 'command', epoch: s.ep.state().link.epoch, seq: 999,
    issuedAt: s.now(), commandId: 'forged',
  });
  assert.equal(s.ep.receive(unsigned).reason, 'bad_frame_auth');
  assert.equal(s.ep.state().effectCount, 0);
});

test('搬送層の敵対条件: 未ペアリング・誤鍵・旧epoch・seq再生・期限・未来・過大', () => {
  const raw = setupRaw();
  const lone = new BrainClient({ now: raw.now });
  lone.attach(new Uint8Array(32).fill(1), 1);
  const f = lone.buildFrame('plan', { steps: CLICK() });
  assert.equal(raw.ep.receive(f.raw).reason, 'no_session_pairing_required');
  // 未認証でも緊急停止だけは通る（止める方向のみ）
  assert.equal(raw.ep.receive(JSON.stringify({ type: 'emergency_stop' })).ok, true);
  assert.equal(raw.ep.state().stop.state, 'stop_requested');

  const s = setup();
  const wrongKey = new BrainClient({ now: s.now });
  wrongKey.attach(new Uint8Array(32).fill(9), s.ep.state().link.epoch);
  for (let i = 0; i < 10; i += 1) wrongKey.buildFrame('heartbeat'); // seqを現在値より進める
  assert.equal(s.send('heartbeat', {}, wrongKey).reason, 'bad_frame_auth');

  const hb = s.brain.buildFrame('heartbeat');
  assert.equal(s.ep.receive(hb.raw).ok, true);
  assert.equal(s.ep.receive(hb.raw).reason, 'seq_replay_or_rollback_refused');

  const oldBrain = s.brain;
  const oldFrame = oldBrain.buildFrame('heartbeat');
  s.pair(); // 再ペアリングで epoch が進み旧セッションは再生扱い
  assert.equal(s.ep.receive(oldFrame.raw).reason, 'stale_session_epoch_replay_refused');

  const pastBrain = new BrainClient({ now: () => s.now() - UNIFIED_POLICY.frameTtlMs - 1 });
  const { sessionKey, epoch } = (() => {
    // 現在のセッション鍵は頭脳側だけが持つため、再ペアリングして取得し直す
    return s.pair(pastBrain);
  })();
  assert.ok(sessionKey && epoch > 0);
  assert.equal(s.send('heartbeat', {}, pastBrain).reason, 'frame_expired');

  const futureBrain = new BrainClient({ now: () => s.now() + UNIFIED_POLICY.maxClockSkewMs + 60_000 });
  s.pair(futureBrain);
  assert.equal(s.send('heartbeat', {}, futureBrain).reason, 'frame_from_future_clock_skew');
  assert.equal(s.ep.receive('x'.repeat(UNIFIED_POLICY.maxFrameBytes + 1)).reason, 'frame_too_large');
});

test('ペアリング: 画面のみ・SAS不一致・期限・単回使用・鍵を返さない', () => {
  const s = setupRaw();
  assert.equal(s.ep.issuePairingOnScreen({ channel: 'voice' }).reason, 'pairing_issue_screen_only');
  const issued = s.ep.issuePairingOnScreen();
  const secret = parsePairingPayload(issued.payload);
  const { sas, sessionKey } = derivePairing(secret, 'brain-nonce-xxxx', 'companion-nonce-yyyy');
  assert.equal(s.ep.confirmPairingOnScreen({
    brainNonce: 'brain-nonce-xxxx', companionNonce: 'companion-nonce-yyyy',
    sasShownOnBrain: sas, channel: 'voice',
  }).reason, 'pairing_confirm_screen_only');
  const wrong = sas === '000000' ? '111111' : '000000';
  assert.equal(s.ep.confirmPairingOnScreen({
    brainNonce: 'brain-nonce-xxxx', companionNonce: 'companion-nonce-yyyy', sasShownOnBrain: wrong,
  }).reason, 'pairing_sas_mismatch');
  const ok = s.ep.confirmPairingOnScreen({
    brainNonce: 'brain-nonce-xxxx', companionNonce: 'companion-nonce-yyyy', sasShownOnBrain: sas,
  });
  assert.equal(ok.ok, true); assert.equal('sessionKey' in ok, false);
  assert.equal(s.ep.confirmPairingOnScreen({
    brainNonce: 'brain-nonce-xxxx', companionNonce: 'companion-nonce-yyyy', sasShownOnBrain: sas,
  }).reason, 'pairing_not_issued');
  s.brain.attach(sessionKey, ok.epoch);
  assert.equal(s.send('heartbeat').ok, true);

  const t = setupRaw();
  const issued2 = t.ep.issuePairingOnScreen();
  const secret2 = parsePairingPayload(issued2.payload);
  const d2 = derivePairing(secret2, 'brain-nonce-xxxx', 'companion-nonce-yyyy');
  t.advance(UNIFIED_POLICY.pairingTtlMs + 1);
  assert.equal(t.ep.confirmPairingOnScreen({
    brainNonce: 'brain-nonce-xxxx', companionNonce: 'companion-nonce-yyyy', sasShownOnBrain: d2.sas,
  }).reason, 'pairing_expired');
  assert.equal(parsePairingPayload('garbage'), null);
});

test('hello能力申告の格上げ・格下げ・端末不一致は拒否（iPadでclick申告不可）', () => {
  const s = setup('ipad');
  const ops = s.brain.hello('ipad').frame.ops;
  assert.ok(!ops.includes('click'));
  assert.equal(s.send('hello', { version: 1, device: 'ipad', ops: [...ops, 'click'] }).reason,
    'capability_declaration_mismatch');
  assert.equal(s.send('hello', { version: 1, device: 'ipad', ops: ops.slice(1) }).reason,
    'capability_declaration_mismatch');
  assert.equal(s.send('hello', { version: 1, device: 'pc', ops }).ok, false);
  assert.equal(s.send('hello', { version: 2, device: 'ipad', ops }).ok, false);
});

test('承認カード: 120秒境界・1回限り・冪等再送で二重実行なし', () => {
  const a = setup();
  const cardA = plannedClick(a);
  a.advance(UNIFIED_POLICY.approvalTtlMs - 1);
  assert.equal(a.ep.screenApprove(cardA.cardId, { echoLabel: '「保存」を押す' }).ok, true);
  a.advance(1); // 発行から120秒ちょうど
  assert.equal(a.send('command', { commandId: 'cmd-exp' }).reason, 'card_expired_120s');
  assert.equal(a.ep.state().effectCount, 0);

  const b = setup();
  const cardB = plannedClick(b);
  b.advance(UNIFIED_POLICY.approvalTtlMs);
  assert.equal(b.ep.screenApprove(cardB.cardId, { echoLabel: '「保存」を押す' }).reason, 'card_expired_120s');

  const c = setup();
  const cardC = plannedClick(c);
  c.ep.screenApprove(cardC.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(c.send('command', { commandId: 'cmd-once' }).ok, true);
  const replay = c.send('command', { commandId: 'cmd-once' });
  assert.equal(replay.ok, false); assert.equal(replay.decision, 'duplicate');
  assert.equal(c.send('command', { commandId: 'cmd-twice' }).ok, false);
  assert.equal(c.ep.screenApprove(cardC.cardId, { echoLabel: '「保存」を押す' }).ok, false);
  assert.equal(c.ep.state().effectCount, 1);
});

test('途中追加指示で計画差し替えすると旧カード・旧承認は全て失効する', () => {
  const s = setup();
  const card = plannedClick(s);
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(request(s).ok, true); // 本人の追加指示で計画窓を更新
  const next = [step('click', 'btn-send', '「送信」を押す')];
  assert.equal(s.send('plan', { steps: next }).ok, true);
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).reason, 'card_not_pending_or_stale_plan');
  assert.equal(s.send('command', { commandId: 'cmd-old' }).reason, 'approval_card_required_or_stale');
  const card2 = s.send('request_approval');
  assert.notEqual(card2.cardId, card.cardId);
  // 同じカードの再要求は同一カードを返す（並行カードを作らない）
  assert.equal(s.send('request_approval').cardId, card2.cardId);
  s.ep.screenApprove(card2.cardId, { echoLabel: '「送信」を押す' });
  assert.equal(s.send('command', { commandId: 'cmd-new' }).ok, true);
  assert.deepEqual(s.ep.effects().map((e) => e.targetId), ['btn-send']);
});

test('計画検証: 注釈不一致・スコープ外・本文密輸・過大計画は計画段階で拒否', () => {
  const s = setup(); wake(s); request(s);
  const badAnnotation = [{ ...step('click', 'a', '押す'), annotation: { targetId: 'b', label: '押す' } }];
  assert.match(s.send('plan', { steps: badAnnotation }).reason, /annotation_target_mismatch/);
  assert.match(s.send('plan', { steps: [step('run_code', 'x', '実行', {}, 'jarvis')] }).reason, /out_of_scope/);
  assert.match(s.send('plan', { steps: [step('type_text', 'x', '入力', { text: '秘密の本文' })] }).reason, /unexpected_params/);
  // annotate の代替 testid は安全なID形式だけ許可し、本文密輸は拒否する
  assert.match(s.send('plan', { steps: [step('annotate', 'a', '注釈', { fallbackTargetIds: ['秘密の本文'] })] }).reason, /invalid_annotate_params/);
  assert.match(s.send('plan', { steps: [step('annotate', 'a', '注釈', { text: '秘密の本文' })] }).reason, /invalid_annotate_params/);
  assert.equal(s.send('plan', { steps: [] }).reason, 'empty_plan');
  const many = Array.from({ length: UNIFIED_POLICY.maxPlanSteps + 1 }, () => step('annotate', 'a', '注釈'));
  assert.equal(s.send('plan', { steps: many }).reason, 'plan_too_many_steps');
  const smuggled = [{ ...step('click', 'a', '押す'), approved: true }];
  assert.match(s.send('plan', { steps: smuggled }).reason, /step_unexpected_field/);
  assert.equal(s.ep.state().planVersion, 0);
  assert.equal(s.ep.state().effectCount, 0);
  assert.equal(s.send('plan', { steps: [step('annotate', 'sidebar-settings', '設定の場所を示す（押しません）', { fallbackTargetIds: ['origin-shell-v66-settings'] })] }).ok, true);
});

test('ガイド系は承認不要だが計画窓が閉じたら実行しない。不可逆はカウントダウン必須', () => {
  const s = setup(); wake(s); request(s);
  const move = [step('pointer_move', 'cursor', 'カーソルを移動', { to: { x: 1, y: 2 } })];
  assert.equal(s.send('plan', { steps: move }).ok, true);
  assert.equal(s.send('request_approval').approvalRequired, false);
  assert.equal(s.send('command', { commandId: 'cmd-move' }).ok, true);

  const t = setup(); wake(t); request(t);
  assert.equal(t.send('plan', { steps: move }).ok, true);
  t.advance(UNIFIED_POLICY.planWindowMs + 1);
  assert.equal(t.send('command', { commandId: 'cmd-move-late' }).reason,
    'plan_window_closed_owner_voice_or_screen_required');

  const u = setup(); wake(u); request(u);
  assert.equal(u.send('plan', { steps: [step('send_message', 'chat-1', 'メッセージを送信')] }).ok, true);
  const card = u.send('request_approval');
  u.ep.screenApprove(card.cardId, { echoLabel: 'メッセージを送信' });
  assert.equal(u.send('command', { commandId: 'cmd-send' }).reason, 'countdown_confirmation_required');
  assert.equal(u.send('command', { commandId: 'cmd-send', countdownCompleted: true }).ok, true);
});

test('緊急停止は全入口から即遮断し、ack完了まで完了と言わない（入口横断）', () => {
  const entries = {
    any_voice: (s) => s.ep.voiceInput({ text: '止めて', sample: sample(0.05) }),
    screen: (s) => s.ep.screenEmergencyStop(),
    gesture: (s) => s.ep.gestureEmergencyStop(),
    transport_frame: (s) => s.ep.receive(JSON.stringify({ type: 'emergency_stop', auth: 'forged' })),
  };
  for (const [name, stop] of Object.entries(entries)) {
    const s = setup();
    const card = plannedClick(s);
    s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
    assert.equal(stop(s).ok, true, name);
    const st = s.ep.state();
    assert.equal(st.stop.state, 'stop_requested', name);
    assert.match(st.stop.message, /まだ停止完了ではありません/, name);
    assert.deepEqual(new Set(st.stop.pendingAcks), new Set(['transport', 'gesture']), name);
    // 要求中から全入口が遮断される（状態分岐なし）
    assert.equal(s.send('plan', { steps: CLICK() }).ok, false, name);
    assert.equal(s.send('request_approval').ok, false, name);
    assert.equal(s.send('command', { commandId: `cmd-${name}` }).ok, false, name);
    assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).ok, false, name);
    assert.equal(request(s).ok, false, name);
    assert.equal(s.ep.screenStart().ok, false, name);
    assert.equal(s.ep.screenResume({ reason: '確認済み' }).reason, 'stop_not_completed_yet', name);
    assert.equal(s.ep.state().effectCount, 0, name);
    // 他層ack偽装・重複ack・不明ackでは完了しない
    assert.equal(s.send('stop_ack', { subsystem: 'gesture' }).reason, 'transport_can_ack_only_itself', name);
    assert.equal(s.ep.signalGestureStopped().ok, true, name);
    assert.equal(s.ep.signalGestureStopped().reason, 'duplicate_ack', name);
    assert.equal(s.ep.state().stop.state, 'stop_requested', name);
    assert.equal(s.send('stop_ack', { subsystem: 'transport' }).ok, true, name);
    assert.equal(s.ep.state().stop.state, 'stopped', name);
    assert.match(s.ep.state().stop.message, /完了しました/, name);
    // 再開は画面＋理由のみ。声では戻らない
    assert.equal(wake(s).ok, false, name);
    assert.equal(s.ep.screenResume({ channel: 'voice', reason: '再開' }).reason, 'resume_screen_only', name);
    assert.equal(s.ep.screenResume({ reason: '  ' }).reason, 'resume_reason_required', name);
    assert.equal(s.ep.screenResume({ reason: '誤停止のため再開' }).ok, true, name);
    // 再開直後は計画窓が閉じており、本人の再依頼なしに計画は通らない
    assert.equal(s.send('plan', { steps: CLICK() }).reason,
      'plan_window_closed_owner_voice_or_screen_required', name);
    assert.equal(wake(s).ok, true, name);
    assert.equal(request(s).ok, true, name);
    assert.equal(s.send('plan', { steps: CLICK() }).ok, true, name);
  }
});

test('ack期限超過でも完了とは言わず遮断維持。切断中はキューせず停止だけ送れる', () => {
  const s = setup();
  s.ep.screenEmergencyStop();
  s.advance(UNIFIED_POLICY.stopAckDeadlineMs + 1);
  const tick = s.ep.tick();
  assert.equal(tick.stop.state, 'stop_requested');
  assert.equal(tick.stop.overdue, true);
  assert.equal(s.ep.screenResume({ reason: 'x' }).ok, false);
  assert.equal(s.send('command', { commandId: 'cmd-overdue' }).ok, false);

  const t = setup();
  t.brain.disconnect();
  assert.equal(t.brain.buildFrame('plan', { steps: CLICK() }).reason, 'offline_not_queued');
  assert.equal(t.brain.buildFrame('command', { commandId: 'x' }).reason, 'offline_not_queued');
  const stopFrame = t.brain.buildFrame('emergency_stop');
  assert.equal(stopFrame.ok, true);
  assert.equal(t.ep.receive(stopFrame.raw).ok, true);
  assert.equal(t.ep.state().stop.state, 'stop_requested');
});

test('デッドマンで停止要求になり、新セッションだけでは再開しない', () => {
  const s = setup();
  const card = plannedClick(s);
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  s.advance(UNIFIED_POLICY.heartbeatTimeoutMs + 1);
  const tick = s.ep.tick();
  assert.equal(tick.deadman, true);
  assert.equal(tick.stop.state, 'stop_requested');
  assert.equal(tick.stop.source, 'transport_deadman');
  assert.equal(s.send('command', { commandId: 'cmd-deadman' }).reason, 'link_lost_new_session_required');
  assert.equal(s.ep.screenResume({ reason: '復帰' }).reason, 'stop_not_completed_yet');
  s.pair(); // 再接続しても遮断は解けない
  assert.equal(s.ep.state().stop.state, 'stop_requested');
  assert.equal(s.send('command', { commandId: 'cmd-deadman2' }).ok, false);
  assert.equal(s.ep.signalGestureStopped().ok, true);
  assert.equal(s.send('stop_ack', { subsystem: 'transport' }).ok, true);
  assert.equal(s.ep.state().stop.state, 'stopped');
  assert.equal(s.ep.screenResume({ reason: '接続復旧を確認' }).ok, true);
  assert.equal(s.ep.state().effectCount, 0);
});

test('物理奪還で全入口一時停止、hand_recoveredで自動再開せず旧カードも死ぬ', () => {
  const s = setup();
  const card = plannedClick(s);
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.ep.physicalInput('touch').ok, true);
  assert.equal(s.ep.state().paused, true);
  assert.equal(s.send('command', { commandId: 'cmd-takeover' }).reason, 'paused_by_user_takeover');
  assert.equal(s.send('plan', { steps: CLICK() }).reason, 'paused_by_user_takeover');
  assert.equal(request(s).reason, 'paused_by_user_takeover');
  assert.equal(s.ep.physicalInput('hand_recovered').paused, true);
  assert.equal(s.ep.screenResume({ channel: 'voice' }).reason, 'resume_screen_only');
  assert.equal(s.ep.screenResume().ok, true);
  assert.equal(s.ep.state().paused, false);
  // 奪還前の承認カードでは実行できない
  assert.equal(s.send('command', { commandId: 'cmd-takeover2' }).reason, 'approval_card_required_or_stale');
  const card2 = s.send('request_approval');
  s.ep.screenApprove(card2.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.send('command', { commandId: 'cmd-after-resume' }).ok, true);
  assert.equal(s.ep.physicalInput('unknown_thing').ok, false);
});

test('再起動後の停止保持・破損fail-closed・整合しない記録は信用しない', () => {
  const s = setup();
  s.ep.screenEmergencyStop();
  const record = s.ep.serializeStopRecord();
  let now = s.now();
  const restored = new UnifiedJarvisEndpoint({ device: 'pc', now: () => now, restoredStopRecord: record });
  assert.equal(restored.state().stop.state, 'stop_requested');
  assert.deepEqual(new Set(restored.state().stop.pendingAcks), new Set(['transport', 'gesture']));
  assert.equal(restored.voiceInput({ text: '保存して', sample: sample(0.95) }).ok, false);
  assert.equal(restored.setupVoiceOnScreen([sample(1), sample(1), sample(1)]).ok, false);
  // 誰の声でも停止要求は維持される
  assert.equal(restored.voiceInput({ text: '止めて', sample: sample(0.01) }).ok, true);
  assert.equal(restored.state().stop.state, 'stop_requested');

  const tampered = JSON.parse(record);
  tampered.state = 'running'; tampered.pending = []; tampered.acked = [];
  const corrupt = new UnifiedJarvisEndpoint({
    device: 'pc', now: () => now, restoredStopRecord: JSON.stringify(tampered),
  });
  assert.equal(corrupt.state().stop.state, 'stopped');
  assert.equal(corrupt.state().stop.source, 'corrupt_record_fail_closed');
  assert.equal(corrupt.screenStart().ok, false);
  assert.equal(corrupt.screenResume({ reason: '記録破損を確認して再開' }).ok, true);

  for (const garbage of ['not json', '{"v":2}', '[]', '42']) {
    const g = new UnifiedJarvisEndpoint({ device: 'pc', now: () => now, restoredStopRecord: garbage });
    assert.equal(g.state().stop.state, 'stopped', garbage);
  }
  // チェックサムが合っていても内部ack欠落の要求中記録は信用しない
  const body = { v: 1, state: 'stop_requested', source: 'screen', pending: ['transport'], acked: [] };
  const checksum = createHash('sha256').update(JSON.stringify(body)).digest('hex');
  const inconsistent = new UnifiedJarvisEndpoint({
    device: 'pc', now: () => now,
    restoredStopRecord: JSON.stringify({ ...body, checksum }),
  });
  assert.equal(inconsistent.state().stop.source, 'corrupt_record_fail_closed');

  const fresh = setup();
  const runningRecord = fresh.ep.serializeStopRecord();
  const running = new UnifiedJarvisEndpoint({ device: 'pc', now: () => now, restoredStopRecord: runningRecord });
  assert.equal(running.state().stop.state, 'running');
  now += 1; assert.ok(now > 0);
});

test('未接続記録: 外部層だけを対象なしとして記録し、内部層混入は部分記録せず拒否・再起動後も明示が残る', () => {
  const s = setup();
  s.ep.screenEmergencyStop();
  // 内部層・未知・重複・空は全体拒否で、pending は変わらない（部分記録なし）。
  for (const bad of [['core'], ['voice'], ['unknown'], ['gesture', 'gesture'], []]) {
    const r = s.ep.ackStopNotConnected(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.deepEqual(new Set(s.ep.state().stop.pendingAcks), new Set(['transport', 'gesture']));
    assert.deepEqual(s.ep.state().stop.notConnectedAcks, []);
  }
  const r = s.ep.ackStopNotConnected(['gesture', 'transport']);
  assert.equal(r.ok, true);
  assert.equal(s.ep.state().stop.state, 'stopped');
  assert.deepEqual(new Set(s.ep.state().stop.notConnectedAcks), new Set(['gesture', 'transport']));
  assert.equal(s.ep.state().stop.ackSources.core, 'real');
  assert.equal(s.ep.state().stop.ackSources.voice, 'real');
  // 再起動後も「確認対象なし」の明示が残り、実確認と誤認しない。
  const restored = new UnifiedJarvisEndpoint({
    device: 'pc', now: () => s.now(), restoredStopRecord: s.ep.serializeStopRecord(),
  });
  assert.equal(restored.state().stop.state, 'stopped');
  assert.deepEqual(new Set(restored.state().stop.notConnectedAcks), new Set(['gesture', 'transport']));
  // 再開で明示も消える。
  assert.equal(restored.screenResume({ reason: '確認済み' }).ok, true);
  assert.deepEqual(restored.state().stop.notConnectedAcks, []);
});

test('iPadは移動のみ・click例外既定OFF・有効化条件・期限・停止/奪還で失効', () => {
  const s = setup('ipad');
  assert.equal(s.ep.state().ipadClickException.active, false);
  assert.equal(s.ep.state().ipadClickException.default, false);
  wake(s); request(s);
  assert.equal(s.send('plan', { steps: CLICK() }).reason, 'ipad_move_only_cannot_operate_other_apps');
  const move = [step('pointer_move', 'cursor', 'カーソルを移動', { to: { x: 3, y: 4 } })];
  assert.equal(s.send('plan', { steps: move }).ok, true);
  assert.equal(s.send('command', { commandId: 'cmd-ipad-move' }).ok, true);

  assert.equal(s.ep.screenEnableIpadClickException({ channel: 'voice', echoLabel: IPAD_EXCEPTION_LABEL, reason: '使う' }).reason, 'ipad_exception_screen_only');
  assert.equal(s.ep.screenEnableIpadClickException({ channel: 'gesture', echoLabel: IPAD_EXCEPTION_LABEL, reason: '使う' }).reason, 'ipad_exception_screen_only');
  assert.equal(s.ep.screenEnableIpadClickException({ echoLabel: '有効にする', reason: '使う' }).reason, 'ipad_exception_label_mismatch');
  assert.equal(s.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '' }).reason, 'ipad_exception_reason_required');
  assert.equal(s.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '確認', ttlMs: 999_999_999 }).reason, 'ipad_exception_ttl_out_of_range');
  assert.equal(s.ep.state().ipadClickException.active, false);

  assert.equal(s.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '橋渡し確認' }).ok, true);
  assert.equal(request(s).ok, true);
  const drag = [step('drag', 'a', 'ドラッグ', { from: { x: 0, y: 0 }, to: { x: 5, y: 5 } })];
  assert.equal(s.send('plan', { steps: drag }).reason, 'ipad_move_only_cannot_operate_other_apps');
  assert.equal(s.send('plan', { steps: CLICK() }).ok, true);
  const card = s.send('request_approval');
  assert.equal(s.ep.voiceInput({ text: '承認', sample: sample(0.99) }).reason, 'voice_approval_forbidden');
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.send('command', { commandId: 'cmd-ipad-click' }).ok, true);

  // 例外が計画後に失効したら承認・実行とも通らない
  const t = setup('ipad'); wake(t); request(t);
  t.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '確認', ttlMs: 1_000 });
  assert.equal(t.send('plan', { steps: CLICK() }).ok, true);
  const cardT = t.send('request_approval');
  t.advance(1_001);
  assert.equal(t.ep.state().ipadClickException.active, false);
  assert.equal(t.ep.screenApprove(cardT.cardId, { echoLabel: '「保存」を押す' }).reason, 'ipad_click_exception_not_enabled');
  assert.equal(t.send('command', { commandId: 'cmd-ipad-expired' }).reason, 'ipad_click_exception_not_enabled');

  const u = setup('ipad');
  u.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '確認' });
  u.ep.gestureEmergencyStop();
  assert.equal(u.ep.state().ipadClickException.active, false);
  const v = setup('ipad');
  v.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: '確認' });
  v.ep.physicalInput('touch');
  assert.equal(v.ep.state().ipadClickException.active, false);
  // PCでは例外入口自体が使えない
  const pc = setup('pc');
  assert.equal(pc.ep.screenEnableIpadClickException({ echoLabel: IPAD_EXCEPTION_LABEL, reason: 'x' }).reason, 'ipad_click_exception_ipad_only');
});

test('Androidはrun_code不可・clickは承認経路で通る。画面開始でも計画窓が開く', () => {
  const s = setup('android');
  assert.equal(s.ep.screenStart({ channel: 'voice' }).reason, 'start_screen_only');
  assert.equal(s.ep.screenStart().ok, true);
  const code = [step('run_code', 'x', '実行', {}, 'code')];
  assert.equal(s.send('plan', { steps: code }).reason, 'android_code_execution_not_supported');
  assert.equal(s.send('plan', { steps: CLICK() }).ok, true);
  const card = s.send('request_approval');
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.send('command', { commandId: 'cmd-android' }).ok, true);
});

test('同意撤回で声登録・計画窓・カードが消え、誰の声でも停止だけは残る', () => {
  const s = setup();
  const card = plannedClick(s);
  assert.equal(s.ep.withdrawVoiceConsentOnScreen().ok, true);
  assert.equal(s.ep.state().planWindowOpen, false);
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).reason, 'card_not_pending_or_stale_plan');
  assert.equal(request(s).reason, 'not_ready');
  assert.equal(s.ep.voiceInput({ text: '止めて', sample: sample(0.01) }).ok, true);
  assert.equal(s.ep.state().stop.state, 'stop_requested');
});

test('連続失敗ロックは声で解除できず画面のみ。バイバイで計画窓とカードが閉じる', () => {
  const s = setup();
  for (let i = 0; i < 5; i += 1) assert.equal(request(s, 0.1).ok, false);
  assert.equal(wake(s).reason, 'locked');
  assert.equal(s.ep.screenUnlockVoice().ok, true);
  assert.equal(wake(s).ok, true);

  const t = setup();
  const card = plannedClick(t);
  assert.equal(t.ep.voiceInput({ text: 'バイバイ、オリン', sample: sample(0.95) }).ok, true);
  assert.equal(t.ep.state().planWindowOpen, false);
  assert.equal(t.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).reason, 'card_not_pending_or_stale_plan');
  assert.equal(t.send('command', { commandId: 'cmd-bye' }).reason, 'approval_card_required_or_stale');
});

test('監査は単一チェーンで本文・音声・ベクトル・対象・理由を含まない', () => {
  const s = setup();
  wake(s);
  s.ep.voiceInput({ text: '秘密の依頼文XYZ', sample: sample(0.95) });
  const secretStep = [step('click', 'secret-target-XYZ', '秘密ラベルXYZ')];
  assert.equal(s.send('plan', { steps: secretStep }).ok, true);
  const card = s.send('request_approval');
  s.ep.screenApprove(card.cardId, { echoLabel: '秘密ラベルXYZ' });
  s.send('command', { commandId: 'cmd-audit' });
  s.ep.screenEmergencyStop();
  s.ep.signalGestureStopped();
  s.send('stop_ack', { subsystem: 'transport' });
  s.ep.screenResume({ reason: '秘密の理由XYZ' });
  const audit = s.ep.auditLog();
  const json = JSON.stringify(audit);
  for (const secret of ['秘密の依頼文XYZ', 'secret-target-XYZ', '秘密ラベルXYZ', '秘密の理由XYZ', 'embedding']) {
    assert.ok(!json.includes(secret), secret);
  }
  for (const e of audit) {
    assert.deepEqual(Object.keys(e).sort(), ['at', 'code', 'event', 'hash', 'prevHash', 'seq']);
  }
  assert.equal(s.ep.verifyAuditChain(), true);
  const copy = s.ep.auditLog();
  copy[0] = { ...copy[0], event: 'tampered' };
  assert.equal(s.ep.verifyAuditChain(), true); // 返却コピーの改竄は内部に届かない
  assert.equal(UNIFIED_POLICY.costUsd, 0);
  assert.equal(UNIFIED_POLICY.externalSend, false);
  assert.equal(UNIFIED_POLICY.learning, false);
  assert.equal(UNIFIED_POLICY.voiceApproval, false);
  assert.equal(UNIFIED_POLICY.singleCore, true);
  assert.equal(UNIFIED_POLICY.directCoreEntry, false);
  assert.equal(UNIFIED_POLICY.ipadClickExceptionDefault, false);
  assert.equal(UNIFIED_POLICY.approvalTtlMs, 120_000);
});


// --- 配線追加（試作25件とは別枠） ---------------------------------------
test('配線追加: 純TS暗号が node:crypto と一致する（SHA-256/HMAC/HKDF/base64url）', () => {
  for (const s of ['', 'abc', '止めて', 'x'.repeat(1000)]) {
    expect(sha256Hex(s)).toBe(createHash('sha256').update(s).digest('hex'));
  }
  const key = new Uint8Array(32).fill(7);
  expect(hmacSha256Hex(key, 'frame')).toBe(
    createHmac('sha256', Buffer.from(key)).update('frame').digest('hex'));
  const hkdf = hkdfSha256(key, utf8('salt'), utf8('info'), 32);
  expect(bytesToHex(hkdf)).toBe(Buffer.from(
    hkdfSync('sha256', Buffer.from(key), Buffer.from('salt'), Buffer.from('info'), 32),
  ).toString('hex'));
  const raw = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
  expect(base64UrlEncode(raw)).toBe(Buffer.from(raw).toString('base64url'));
  expect([...(base64UrlDecode(base64UrlEncode(raw)) ?? [])]).toEqual([...raw]);
  expect(base64UrlDecode('!!')).toBeNull();
});

test('配線追加: 統一コアは ?jarvis=preview 配下のサブフラグでのみ有効（既定OFF）', () => {
  expect(resolveJarvisUnified('')).toBe(false);
  expect(resolveJarvisUnified('?jarvis=preview')).toBe(false);
  expect(resolveJarvisUnified('?jarvisUnified=1')).toBe(false);
  expect(resolveJarvisUnified('?jarvis=unified')).toBe(false);
  expect(resolveJarvisUnified('?jarvis=preview&jarvisUnified=1')).toBe(true);
  expect(resolveJarvisUnified('?jarvis=preview&jarvisUnified=0')).toBe(false);
});

// --- 残欠陥②修正（2026-12-24）: 承認「やめる」の画面専用キャンセル ---
test('残欠陥②: 承認前にやめるとcancelledになり、実行・承認・カード再発行が全て拒否される', () => {
  const s = setup();
  const card = plannedClick(s);
  const r = s.ep.screenCancelApproval(card.cardId);
  assert.equal(r.ok, true);
  assert.equal(r.phase, 'cancelled');
  assert.equal(r.executed, false);
  assert.equal(r.cancelledAfterApproval, false);
  assert.equal(s.ep.state().phase, 'cancelled');
  assert.equal(s.ep.state().pendingCard, null);
  assert.equal(s.send('command', { commandId: 'cmd-after-cancel' }).ok, false);
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).ok, false);
  assert.equal(s.send('request_approval').ok, false);
  assert.equal(s.ep.state().effectCount, 0);
  // 二重キャンセルは拒否（状態はcancelledのまま）。
  assert.equal(s.ep.screenCancelApproval(card.cardId).ok, false);
  assert.equal(s.ep.state().phase, 'cancelled');
});

test('残欠陥②回帰: 承認後にやめても実行できない（旧欠陥は表示削除のみで実行可能だった）', () => {
  const s = setup();
  const card = plannedClick(s);
  assert.equal(s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' }).ok, true);
  const r = s.ep.screenCancelApproval(card.cardId);
  assert.equal(r.ok, true);
  assert.equal(r.cancelledAfterApproval, true);
  const cmd = s.send('command', { commandId: 'cmd-approved-then-cancelled' });
  assert.equal(cmd.ok, false);
  assert.equal(s.ep.state().effectCount, 0);
  assert.equal(s.ep.report().executed, 0);
  assert.equal(s.ep.verifyAuditChain(), true);
  assert.ok(s.ep.auditLog().some(
    (e: any) => e.event === 'approval_cancelled_on_screen' && e.code === 'after_approval'));
});

test('残欠陥②: キャンセルは画面ボタンのみ。声・ジェスチャー・搬送・別カードでは状態が変わらない', () => {
  const s = setup();
  const card = plannedClick(s);
  for (const channel of ['voice', 'gesture', 'transport']) {
    assert.equal(s.ep.screenCancelApproval(card.cardId, { channel }).reason, 'cancel_screen_only');
  }
  assert.equal(s.ep.screenCancelApproval('card-does-not-exist').ok, false);
  // 搬送フレームにキャンセル型は存在しない。
  assert.equal(s.ep.receive(JSON.stringify({ type: 'cancel_approval', cardId: card.cardId })).ok, false);
  assert.equal(s.ep.state().phase, 'awaiting_approval');
  assert.equal(s.ep.state().pendingCard, card.cardId);
  // 正規の画面キャンセルはその後も効く。
  assert.equal(s.ep.screenCancelApproval(card.cardId).ok, true);
});

test('残欠陥②: cancelledからは新規計画＋新規カード＋画面承認でのみ再び実行できる', () => {
  const s = setup();
  const card = plannedClick(s);
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.ep.screenCancelApproval(card.cardId).ok, true);
  // 同じ計画のままでは実行できないが、新規計画は受け付ける。
  assert.equal(s.send('plan', { steps: CLICK() }).ok, true);
  const card2 = s.send('request_approval');
  assert.equal(card2.approvalRequired, true);
  assert.notEqual(card2.cardId, card.cardId);
  // 新カードも承認前は実行できず、画面承認後にのみ実行できる。
  assert.equal(s.send('command', { commandId: 'cmd-replan-early' }).ok, false);
  assert.equal(s.ep.screenApprove(card2.cardId, { echoLabel: '「保存」を押す' }).ok, true);
  assert.equal(s.send('command', { commandId: 'cmd-replan' }).ok, true);
  assert.equal(s.ep.state().effectCount, 1);
});

test('残欠陥②: 実行済みカードはキャンセルできず、緊急停止の誰の声でも可は不変', () => {
  const s = setup();
  const card = plannedClick(s);
  s.ep.screenApprove(card.cardId, { echoLabel: '「保存」を押す' });
  assert.equal(s.send('command', { commandId: 'cmd-done' }).ok, true);
  assert.equal(s.ep.screenCancelApproval(card.cardId).ok, false);
  assert.equal(s.ep.state().effectCount, 1);
  // 緊急停止は同意・本人確認なしの声でも即遮断（既存設計を壊さない）。
  const stop = s.ep.voiceInput({ text: '止めて' });
  assert.equal(stop.ok, true);
  assert.equal(stop.action, 'emergency_stop');
  assert.equal(s.ep.state().stop.state, 'stop_requested');
});
