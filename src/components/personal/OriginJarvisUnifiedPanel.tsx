import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BrainClient, UnifiedJarvisEndpoint, derivePairing, parsePairingPayload,
} from '../../agent/originJarvisUnifiedCore';
import { randomHex } from '../../agent/originJarvisUnifiedCrypto';
import type { JarvisDeviceResolution } from '../../agent/originJarvisDevice';
import { JARVIS_RECOVERY_REASONS } from '../../agent/originJarvisPreview';
import { planJarvisGuide, type JarvisGuideChoice, type JarvisGuideStep } from '../../agent/originJarvisGuidePlanner';
import { placeJarvisAnnotationLabel } from '../../agent/originJarvisAnnotationPlacement';
import { JarvisVoiceWiring, type JarvisVoiceWiringState } from '../../agent/originJarvisVoiceWiring';
import type { SpeechRecognitionFactory } from '../../voice/voiceSpeechRecognition';
import { JARVIS_OPEN_SIDEBAR_EVENT, dispatchJarvisCloseSidebar } from '../../agent/originJarvisGuideBridge';
import {
  createJarvisProcessingGuard,
  type JarvisProcessingGuard, type JarvisProcessingGuardOptions,
} from '../../agent/originJarvisProcessingGuard';
import {
  JARVIS_CLOSED_CANCEL_MESSAGE, JARVIS_EXECUTE_RECORDED_MESSAGE,
  JARVIS_GUIDE_TIMEOUT_MESSAGE, JARVIS_REQUEST_CHANGED_CANCEL_MESSAGE,
  JARVIS_VOICE_NOT_READY_MESSAGE, jarvisGuideShownMessage,
} from '../../agent/originJarvisMessages';
import { jarvisGuideDelayMs } from '../../agent/originJarvisGuideDelay';
import { classifyJarvisRequest, jarvisSilenceMessage, type JarvisRequestClass } from '../../agent/originJarvisGuard';
import { jarvisClassDisplay, jarvisStatusLine } from '../../agent/originJarvisStatusLine';

/**
 * JARVIS統一コアの限定接続パネル（?jarvis=preview&jarvisUnified=1 のときだけ表示、既定OFF）。
 * 実注入・実通信は行わない。音声は最小配線のみ: 画面ボタンでブラウザ音声認識を
 * 開始し、緊急停止だけ誰の声でも統一コアへ渡す。通常指示は本人声照合モデル
 * 未接続のため声ゲートで拒否される（本人確認できたふりはしない）。
 * 頭脳側は同一画面内の模擬クライアントで、
 * 署名付き搬送フレームを統一コアへ渡すだけ（dry-run記録のみ）。
 * 承認は画面ボタン＋表示文一致のみ（声承認は本人でも不可）。
 * 緊急停止は要求した瞬間に遮断し、搬送・ジェスチャーのackが揃うまで
 * 「まだ停止完了ではありません」と表示し続ける。
 * iPad click例外は既定OFFのままUIに出さない（是非は未決）。
 */
const DEMO_LABEL = '確認ボタンを押す（記録のみ・実際には押しません）';
const DEMO_MOVE_LABEL = 'ポインタを移動する（記録のみ・実際には動かしません）';

export function OriginJarvisUnifiedPanel({ endpoint, brain, deviceResolution, persistStop, onEmergencyStop, onStopStateChange, createVoiceRecognition, pendingGuideRequest, onGuideRequestConsumed, createGuideGuard, companionConnected = false, onUnifiedResume }: {
  endpoint: UnifiedJarvisEndpoint;
  brain: BrainClient;
  deviceResolution: JarvisDeviceResolution;
  persistStop: () => void;
  onEmergencyStop: () => void;
  /** 停止状態が変わったら親（下部バー）へ知らせ、表示を単一源に保つ。 */
  onStopStateChange?: () => void;
  /** テスト用の差し替え口。本番はブラウザ標準の音声認識を使う。 */
  createVoiceRecognition?: SpeechRecognitionFactory;
  /**
   * メイン入力からのガイド依頼（親が保持）。このパネルはシート表示中だけ
   * マウントされるため、イベント直接受信だと閉状態の初回依頼が消える。
   * 表示後に seq ごとに1回だけ消費する。
   */
  pendingGuideRequest?: { seq: number; request: string } | null;
  onGuideRequestConsumed?: (seq: number) => void;
  /** テスト用の差し替え口。タイムアウト描画を決定的に検証するために使う。 */
  createGuideGuard?: (options: JarvisProcessingGuardOptions) => JarvisProcessingGuard;
  companionConnected?: boolean;
  onUnifiedResume?: (reason: string) => void;
}) {
  const [, setTick] = useState(0);
  const [message, setMessage] = useState(() => {
    const s = endpoint.state();
    if (s.stop.state === 'stop_requested') return '緊急停止を要求しました。停止の確認がそろうまで、停止完了とは表示しません。操作は実行されません。';
    if (s.stop.state === 'stopped') return '緊急停止が完了しました。承認はすべて無効です。再開する理由を選んでください。';
    if (s.phase === 'cancelled' && s.cancelReason === 'closed') return JARVIS_CLOSED_CANCEL_MESSAGE;
    if (s.phase === 'cancelled' && s.cancelReason === 'request_changed') return JARVIS_REQUEST_CHANGED_CANCEL_MESSAGE;
    return '知りたい場所や質問を入力してください。例：「設定はどこ？」';
  });
  const [card, setCard] = useState<{ cardId: string; label: string; expiresAt: number } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const stopConfirmRef = useRef<HTMLDivElement | null>(null);
  // 承認カード作成直後にカード自体が見える位置へ寄せる（2026-12-25
  // Preview実測: 狭幅では「詳しい操作」から作るとカードがスクロール
  // 領域上方で画面外だった）。新しいカードのときだけ1回。block:'nearest'
  // なので既に見えていれば動かず、手動スクロールを邪魔しない。
  // prefers-reduced-motion では即時移動にする。
  const cardId = card?.cardId ?? null;
  useEffect(() => {
    if (!cardId) return;
    const el = cardRef.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
  }, [cardId]);
  const [recovery, setRecovery] = useState('');
  const [guideRequest, setGuideRequest] = useState('');
  // ガイド依頼の結果は入力欄の直下にも常時出す。パネル上部の message だけだと
  // 入力位置から遠く、拒否が無言の無反応に見える（2026-12-22 Preview実測）。
  // seq を key にして同じ依頼の繰り返しでも再表示（アニメーション）される。
  const [guideFeedback, setGuideFeedback] = useState<{
    seq: number; text: string; choices?: JarvisGuideChoice[]; replayRequest?: string;
  } | null>(null);
  const guideFeedbackSeq = useRef(0);
  // 「もう一度枠表示」の再発火先（直近ガイド依頼。拒否時は場所案内への言い換え）。
  const guideReplayRef = useRef<string>('');
  const showGuideFeedback = (
    text: string,
    options?: { choices?: JarvisGuideChoice[]; replayRequest?: string },
  ) => {
    guideFeedbackSeq.current += 1;
    setGuideFeedback({
      seq: guideFeedbackSeq.current, text,
      choices: options?.choices,
      replayRequest: options?.replayRequest ?? guideReplayRef.current,
    });
    // 同じ文をパネル上部にも出すと重複表示になる（2026-12-23本番実測）。
    // 理由と次の手は入力欄直下の1か所だけにし、上部は短い状態文にする。
    setMessage('結果を画面上部のカードに表示しています。');
  };
  const [guideStep, setGuideStep] = useState<JarvisGuideStep | null>(null);
  // 直近依頼のガード分類（表示のみ。判定・実行には使わない）。
  const [lastClass, setLastClass] = useState<JarvisRequestClass | null>(null);
  const [annotation, setAnnotation] = useState<{
    label: string; top: number; left: number; width: number; height: number;
    labelLeft: number; labelTop: number; labelWidth: number;
  } | null>(null);
  const annotationTimer = useRef<number | null>(null);
  // 注釈は「今の案内」だけを示す。新しい依頼・未対応・停止では
  // 前回の注釈を残さない（残ると別の場所を指しているように見える）。
  const retryTimer = useRef<number | null>(null);
  const sidebarCloseTimer = useRef<number | null>(null);
  const clearAnnotation = () => {
    if (sidebarCloseTimer.current !== null) window.clearTimeout(sidebarCloseTimer.current);
    sidebarCloseTimer.current = null;
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    retryTimer.current = null;
    if (annotationTimer.current !== null) window.clearTimeout(annotationTimer.current);
    annotationTimer.current = null;
    setAnnotation(null);
  };
  // 無言ゼロ: 送信直後に「確認しています…」＋停止ボタンを出し、同期処理でも
  // 状態遷移が見えるよう最低350ms表示してから消す。処理中は連打を受け付け
  // ない。5秒watchdogは処理完了の申告（completeGuideProcessing）でのみ解除
  // され、最低表示時間の経過では解除されない。現行ガイド処理は同期のため
  // 通常経路では完了申告が必ず来る。watchdogは、将来ガイド処理が非同期化
  // したとき・完了申告が欠けたときの安全網として仕様に固定する（外部指摘）。
  // （旧実装は350msタイマーが
  // watchdogを消去し、タイムアウト文言が到達不能だった。純粋ガードへ分離）。
  const [guideProcessing, setGuideProcessing] = useState(false);
  const guideProcessingRef = useRef(false);
  const guideGuardRef = useRef<JarvisProcessingGuard | null>(null);
  const makeGuideGuard = () => (createGuideGuard ?? createJarvisProcessingGuard)({
    onSettle: () => {
      guideProcessingRef.current = false;
      setGuideProcessing(false);
    },
    onTimeout: () => {
      guideProcessingRef.current = false;
      setGuideProcessing(false);
      clearAnnotation();
      setGuideStep(null);
      showGuideFeedback(JARVIS_GUIDE_TIMEOUT_MESSAGE);
    },
  });
  if (!guideGuardRef.current) guideGuardRef.current = makeGuideGuard();
  const startGuideProcessing = (): number => {
    guideProcessingRef.current = true;
    setGuideProcessing(true);
    try {
      return guideGuardRef.current!.begin();
    } catch {
      // dispose済みガード（再マウント等）は作り直す。処理中表示のまま
      // 無言で止まる状態を作らない。
      guideGuardRef.current = makeGuideGuard();
      return guideGuardRef.current.begin();
    }
  };
  const completeGuideProcessing = (generation: number) => {
    guideGuardRef.current!.complete(generation);
  };
  // J13検証用遅延注入（専用クエリ時のみ・既定無効・1回限り消費）。
  // クエリなしでは0で通常経路と完全に同じ。遅延中も緊急停止・処理停止は
  // 即時有効で、タイムアウト・停止後に遅れて来た完了は実行も表示上書きも
  // しない（世代・状態照合で無効化する）。
  const guideDelayRemainingRef = useRef<number | null>(null);
  if (guideDelayRemainingRef.current === null) {
    guideDelayRemainingRef.current = jarvisGuideDelayMs();
  }
  const guideDelayTimer = useRef<number | null>(null);
  const [guideDelayActive, setGuideDelayActive] = useState(false);
  useEffect(() => () => {
    if (guideDelayTimer.current !== null) window.clearTimeout(guideDelayTimer.current);
    guideGuardRef.current?.dispose();
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    // 画面からカードが消えるなら承認も失効させる（fail-closed）。
    const pending = endpoint.state().pendingCard;
    if (pending) endpoint.screenCancelApproval(pending, { reason: 'closed' });
    if (annotationTimer.current !== null) window.clearTimeout(annotationTimer.current);
  }, []);
  const commandSeq = useRef(0);
  // コマンドIDはパネル再マウントをまたいでも一意にする。シート縮小で
  // パネルが作り直されると連番が0に戻り、永続する統一コア側の実行済みIDと
  // 衝突して id_conflict になる（2026-12-23本番実測）。ランダム部で防ぐ。
  const nextCommandId = () => {
    commandSeq.current += 1;
    return `ui-dry-run-${randomHex(8)}-${commandSeq.current}`;
  };
  const [voiceState, setVoiceState] = useState<JarvisVoiceWiringState>('idle');
  const [voiceMessage, setVoiceMessage] = useState('声の聞き取りは止まっています。');
  const voiceRef = useRef<JarvisVoiceWiring | null>(null);
  if (!voiceRef.current) {
    voiceRef.current = new JarvisVoiceWiring({
      endpoint,
      ...(createVoiceRecognition ? { createRecognition: createVoiceRecognition } : {}),
      persistStop,
      onEmergencyStop: () => { setCard(null); setGuideStep(null); clearAnnotation(); onEmergencyStop(); },
      onUpdate: (s, m) => { setVoiceState(s); setVoiceMessage(m); },
    });
  }
  useEffect(() => () => voiceRef.current?.dispose(), []);
  const guidePlanRef = useRef<((requestText: string, autoExecute: boolean) => void) | null>(null);
  const handledGuideSeq = useRef(0);
  useEffect(() => {
    if (!pendingGuideRequest || handledGuideSeq.current === pendingGuideRequest.seq) return;
    handledGuideSeq.current = pendingGuideRequest.seq;
    setGuideRequest(pendingGuideRequest.request);
    guidePlanRef.current?.(pendingGuideRequest.request, true);
    onGuideRequestConsumed?.(pendingGuideRequest.seq);
    // onGuideRequestConsumed は親の安定した消去処理として扱う（seq照合あり）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingGuideRequest]);
  const refresh = () => setTick((t) => t + 1);
  const state = endpoint.state();

  // 模擬搬送の生存確認。途絶すればデッドマンで停止要求になる（自動再開なし）。
  useEffect(() => {
    const id = window.setInterval(() => {
      if (endpoint.state().link.paired && endpoint.state().stop.state === 'running') {
        const frame = brain.buildFrame('heartbeat');
        if (frame.ok) endpoint.receive(frame.raw);
      }
      endpoint.tick();
      refresh();
    }, 3000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = (type: string, fields: Record<string, unknown> = {}) => {
    const frame = brain.buildFrame(type, fields);
    if (!frame.ok) return frame;
    return endpoint.receive(frame.raw);
  };

  // ペアリングは画面内模擬のみ。秘密・鍵は表示も保存もしない。
  const ensurePaired = (): boolean => {
    if (endpoint.state().link.paired && !endpoint.state().link.linkLost) return true;
    const issued = endpoint.issuePairingOnScreen();
    if (!issued.ok) { setMessage(`ペアリングを開始できませんでした（${issued.reason}）。`); return false; }
    const secret = parsePairingPayload(issued.payload);
    if (!secret) { setMessage('ペアリング情報を確認できませんでした。実行しません。'); return false; }
    const brainNonce = `brain-${randomHex(8)}`;
    const companionNonce = `companion-${randomHex(8)}`;
    const { sas, sessionKey } = derivePairing(secret, brainNonce, companionNonce);
    const confirmed = endpoint.confirmPairingOnScreen({ brainNonce, companionNonce, sasShownOnBrain: sas });
    if (!confirmed.ok) { setMessage(`ペアリングを確定できませんでした（${confirmed.reason}）。`); return false; }
    brain.attach(sessionKey, confirmed.epoch);
    return true;
  };

  const onStart = () => {
    const r = endpoint.screenStart();
    setMessage(r.ok
      ? '計画窓を開きました（5分）。計画は署名付き搬送フレームでのみ受け付けます。'
      : `計画窓を開けませんでした（${r.reason}）。`);
    refresh();
  };

  const onPlan = () => {
    if (!ensurePaired()) { refresh(); return; }
    // iPadは移動のみ: click計画そのものを出さない（例外の是非は未決・既定OFF）。
    const step = deviceResolution.device === 'ipad'
      ? {
          feature: 'jarvis', op: 'pointer_move', targetId: 'demo-pointer',
          label: DEMO_MOVE_LABEL, params: { to: { x: 0, y: 0 } },
          annotation: { targetId: 'demo-pointer', label: DEMO_MOVE_LABEL },
        }
      : {
          feature: 'jarvis', op: 'click', targetId: 'demo-confirm-button',
          label: DEMO_LABEL, params: {},
          annotation: { targetId: 'demo-confirm-button', label: DEMO_LABEL },
        };
    const plan = send('plan', { steps: [step] });
    if (!plan.ok) {
      setMessage(`計画を受け付けませんでした（${plan.reason}）。先に計画窓を開いてください。`);
      refresh();
      return;
    }
    const issued = send('request_approval');
    if (issued.ok && issued.approvalRequired) {
      setCard({ cardId: issued.cardId, label: issued.label, expiresAt: issued.expiresAt });
      setMessage('承認カードを発行しました。承認は画面のボタンだけです。声の「はい」は承認になりません。');
    } else if (issued.ok && !issued.approvalRequired) {
      setCard(null);
      setMessage('移動のみの計画を受け付けました。承認カードは不要です。実行は記録のみです（実際には操作しません）。');
    } else {
      setMessage(`承認カードを発行できませんでした（${issued.reason ?? '不明'}）。`);
    }
    refresh();
  };

  const onApprove = () => {
    if (!card) return;
    const r = endpoint.screenApprove(card.cardId, { echoLabel: card.label });
    setMessage(r.ok
      ? '画面で承認しました。「プレビュー記録のみ（実行不可）」で進みます。実際には操作しません。'
      : `承認できませんでした（${r.reason}）。`);
    refresh();
  };

  // 承認カードの主ボタン「やめる（実行しない）」。表示を消すだけでなく
  // 統一コアの画面専用キャンセルAPIでカードを失効させ cancelled へ移す。
  // 承認後でも、後から実行ボタンを押しても実行できない。失敗したら
  // 未実行と言わず、カードを残して次の手を出す。
  const onCancelApproval = () => {
    if (!card) return;
    const r = endpoint.screenCancelApproval(card.cardId);
    if (r.ok) {
      setCard(null);
      setGuideStep(null);
      setMessage('中止しました。操作は実行されていません。');
    } else {
      setMessage(`中止できませんでした（${r.reason ?? '不明'}）。実行はせず、緊急停止も使えます。`);
    }
    refresh();
  };

  const onExecute = () => {
    const r = send('command', { commandId: nextCommandId() });
    if (r.ok) {
      setCard(null);
      if (guideStep) {
        const step = guideStep; setGuideStep(null);
        try { applyGuideEffect(step); }
        catch { clearAnnotation(); showGuideFeedback('記録はしましたが、画面に示せませんでした。次の手：画面を確認して、もう一度聞いてください。'); }
      }
      else setMessage(JARVIS_EXECUTE_RECORDED_MESSAGE);
    } else {
      setMessage('実行しませんでした。承認カードと計画窓を確認してください。');
    }
    refresh();
  };

  // ガイド配線（2026-12-22）: 依頼文→決定的計画→署名フレーム→実行で
  // 実在要素へ注釈を出す。押す操作はしない。対象が画面に無ければ
  // 成功と言わず、その旨を表示する。
  const lastGuideRequestRef = useRef('');
  const runGuidePlan = (requestText: string, autoExecute: boolean) => {
    guideReplayRef.current = requestText;
    clearAnnotation();
    // ガード配線（2026-12-27）: 否定依頼（「送信しないで」等）は計画を作らず
    // 実行しない旨を必ず返す。不可逆・操作代行は従来どおり計画側が
    // 理由＋次の手つきで拒否する（文言の二重化を避ける）。
    const guardVerdict = classifyJarvisRequest(requestText);
    setLastClass(guardVerdict.classification);
    if (guardVerdict.negated) {
      dispatchJarvisCloseSidebar();
      setGuideStep(null);
      showGuideFeedback(guardVerdict.message || jarvisSilenceMessage('refused'));
      refresh(); return;
    }
    const device = deviceResolution.device;
    if (!device) { showGuideFeedback('端末を判定できないため、ガイド計画を作りません。次の手：画面を再読み込みして、もう一度聞いてください。'); refresh(); return; }
    let planned: ReturnType<typeof planJarvisGuide>;
    try {
      planned = planJarvisGuide(requestText, device);
    } catch {
      // 例外受け皿: 無言にせず、次の手つきで返す。操作は実行していない。
      dispatchJarvisCloseSidebar();
      setGuideStep(null);
      showGuideFeedback(
        '確認中に問題が起きました。操作は実行されていません。'
        + '次の手：もう一度聞くか、例のように短く言い換えてください。例：「履歴はどこ？」',
      );
      refresh();
      return;
    }
    if (planned.ok === false) {
      // 拒否・未対応では自動開放したサイドバー／ぼかしを残さない。
      dispatchJarvisCloseSidebar();
      setGuideStep(null);
      if (planned.guideRequest) guideReplayRef.current = planned.guideRequest;
      showGuideFeedback(planned.message, {
        choices: planned.choices,
        replayRequest: planned.guideRequest ?? requestText,
      });
      refresh(); return;
    }
    if (planned.kind === 'answer') {
      // 決定的な直接回答（計算・日付時刻等）は計画・承認を介さずその場で答える（外部送信なし・費用$0）。
      dispatchJarvisCloseSidebar();
      setGuideStep(null); showGuideFeedback(planned.message); refresh(); return;
    }
    // 設定案内中だけサイドバーを開いたままにする（閉じると対象が消える）。
    // 履歴など外の対象では閉じて、対象とカードをぼかしの外で鮮明にする。
    if (planned.step.targetId !== 'sidebar-settings') dispatchJarvisCloseSidebar();
    if (!endpoint.state().planWindowOpen) {
      const started = endpoint.screenStart();
      if (!started.ok) { showGuideFeedback('計画窓を開けませんでした。次の手：「画面から計画窓を開く」を押してから、もう一度聞いてください。'); refresh(); return; }
    }
    if (!ensurePaired()) { refresh(); return; }
    const plan = send('plan', { steps: [planned.step] });
    if (!plan.ok) {
      setGuideStep(null);
      showGuideFeedback('ガイド計画を受け付けませんでした。次の手：緊急停止中でないか確認し、もう一度聞いてください。');
      refresh();
      return;
    }
    const issued = send('request_approval');
    if (issued.ok && !issued.approvalRequired) {
      setCard(null);
      if (autoExecute) {
        // メイン入力経由は追加ボタンなしで示す（dry-run記録＋注釈のみ）。
        const r = send('command', { commandId: nextCommandId() });
        if (r.ok) applyGuideEffect(planned.step);
        else showGuideFeedback('示せませんでした。次の手：もう一度聞いてください。');
      } else {
        setGuideStep(planned.step);
        showGuideFeedback(`${planned.spoken}「プレビュー記録のみ（実行不可）」で画面に示します。`);
      }
    } else {
      setGuideStep(null);
      showGuideFeedback('ガイド計画を進められませんでした。次の手：場所の聞き方に変えて、もう一度聞いてください。例：「履歴はどこ？」');
    }
    refresh();
  };

  const onGuidePlan = (requestText: string = guideRequest, autoExecute = false) => {
    // 連打対策: 処理中（最低表示350ms含む）の同一依頼の手動再送は受け付け
    // ない。別の依頼と、メイン入力経由の再送（autoExecute・1枠更新）は
    // 従来どおり毎回処理する。
    if (guideProcessingRef.current && !autoExecute && requestText === lastGuideRequestRef.current) return;
    lastGuideRequestRef.current = requestText;
    const generation = startGuideProcessing();
    const executeGuidePlan = () => {
      try {
        runGuidePlan(requestText, autoExecute);
      } catch {
        clearAnnotation();
        dispatchJarvisCloseSidebar();
        setGuideStep(null);
        showGuideFeedback('確認中に問題が起きました。表示が途中の可能性があります。次の手：画面を確認して、もう一度聞いてください。');
      } finally {
        // 完了申告はここだけ。例外・拒否・直接回答の全経路で申告され、
        // 申告が無いままならwatchdogがタイムアウト文言を出す。
        completeGuideProcessing(generation);
      }
    };
    const delayMs = guideDelayRemainingRef.current ?? 0;
    if (delayMs > 0) {
      // 1回限り消費して失効させる。以後の依頼は通常経路に戻る。
      guideDelayRemainingRef.current = 0;
      setGuideDelayActive(true);
      guideDelayTimer.current = window.setTimeout(() => {
        guideDelayTimer.current = null;
        setGuideDelayActive(false);
        // 遅れた完了は無効: watchdog発火（timed_out）・処理停止
        // （cancelled）・緊急停止後のいずれでも、実行も表示上書きも
        // しない。タイムアウト文言・停止表示をそのまま残す。
        if (guideGuardRef.current?.state() !== 'processing') return;
        if (endpoint.state().stop.state !== 'running') return;
        executeGuidePlan();
      }, delayMs);
      return;
    }
    executeGuidePlan();
  };

  // 質問例チップ・2択チップ: タップで入力欄へ入れてそのまま実行する。
  const onGuideChip = (requestText: string) => {
    if (guideProcessingRef.current && requestText === lastGuideRequestRef.current) return;
    setGuideRequest(requestText);
    onGuidePlan(requestText, true);
  };
  // 「もう一度枠表示」: 直近ガイドを再実行して枠を再発火する
  // （拒否時は場所案内への言い換えを実行する）。
  const onGuideReplay = () => {
    const replay = guideFeedback?.replayRequest || guideReplayRef.current;
    if (!replay || guideProcessingRef.current) return;
    setGuideRequest(replay);
    onGuidePlan(replay, true);
  };
  // 「案内を消す」: フィードバックと注釈を消す。
  const onGuideDismiss = () => {
    setGuideFeedback(null);
    setGuideStep(null);
    clearAnnotation();
    // 狭幅では開いたサイドバーがドックを覆い、操作が届かなくなる
    // （2026-12-25本番計測で再現）。案内を消したらサイドバーも閉じる。
    dispatchJarvisCloseSidebar();
  };
  // 処理中の停止: 表示を止め、未実行であることを明示する。
  const onGuideProcessingStop = () => {
    if (guideDelayTimer.current !== null) window.clearTimeout(guideDelayTimer.current);
    guideDelayTimer.current = null;
    setGuideDelayActive(false);
    guideGuardRef.current?.cancel();
    guideProcessingRef.current = false;
    setGuideProcessing(false);
    clearAnnotation();
    setGuideStep(null);
    showGuideFeedback(
      '以降の表示を止めました。直前の案内は、すでに画面に反映されている場合があります。'
      + '次の手：もう一度聞くか、下の質問例から選んでください。',
    );
  };

  guidePlanRef.current = onGuidePlan;

  const applyGuideEffect = (step: JarvisGuideStep, retried = false) => {
    if (step.op === 'scroll') {
      clearAnnotation();
      const deltaY = Number(step.params.deltaY ?? 0);
      if (typeof window.scrollBy === 'function') window.scrollBy({ top: deltaY, behavior: 'smooth' });
      showGuideFeedback(`${step.label}を実行しました。外部送信・書き込みはしていません。`);
      return;
    }
    // 同じ行き先の代替 testid（例: 設定はサイドバー／新規画面の下部ナビ）も
    // 候補にし、画面内に表示されている最初の要素を示す。サイドバーが閉じて
    // 画面外へ退避している要素へ注釈を付けない。
    const fallbackIds = Array.isArray(step.params.fallbackTargetIds)
      ? step.params.fallbackTargetIds.filter((v): v is string => typeof v === 'string')
      : [];
    const isShown = (candidate: HTMLElement) => {
      const style = window.getComputedStyle(candidate);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      const r = candidate.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (r.right <= 0 || r.bottom <= 0) return false;
        if (r.left >= (window.innerWidth || r.left + 1)) return false;
        if (r.top >= (window.innerHeight || r.top + 1)) return false;
      }
      return true;
    };
    const el = [step.targetId, ...fallbackIds]
      .map((id) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`))
      .find((candidate): candidate is HTMLElement => candidate !== null && isShown(candidate));
    if (!el) {
      // 設定等が閉じたサイドバー内にある場合は開いてから一度だけ示し直す。
      // 注釈はbody直下ポータル(z-90)でサイドバー(z-60)より前面に出るため、
      // 開いたサイドバー内の設定ボタン自体の強調も隠れない。対象は押さない。
      if (!retried && (step.targetId === 'sidebar-settings')) {
        window.dispatchEvent(new Event(JARVIS_OPEN_SIDEBAR_EVENT));
        showGuideFeedback('設定はサイドバーの中にあります。サイドバーを開いて示します。');
        retryTimer.current = window.setTimeout(() => {
          retryTimer.current = null;
          if (endpoint.state().stop.state === 'running') applyGuideEffect(step, true);
        }, 400);
        return;
      }
      clearAnnotation();
      showGuideFeedback(`「${step.label}」の対象が今の画面に見つかりませんでした。示せていません。次の手：サイドバーを開くなど画面の状態を変えて、もう一度聞いてください。`);
      return;
    }
    // 座標は配置が安定してから測る。smoothスクロール直後に測ると
    // 移動中の矩形で注釈枠がずれるため、即時スクロールで確定させる。
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'auto' });
    const rect = el.getBoundingClientRect();
    // ラベル幅は対象要素の幅に引きずらせない（狭い対象で縦帯になる）。
    // 配置は純関数で決め、固定配置のジェスチャー要素へ重ならない候補を
    // 選ぶ（履歴注釈がジェスチャーボタンへ少し重なる残欠陥の修正）。
    const viewportWidth = window.innerWidth || 360;
    const viewportHeight = window.innerHeight || 640;
    const obstacles = Array.from(
      document.querySelectorAll<HTMLElement>('.origin-gesture, .origin-gesture__button'),
    )
      .filter((o) => o !== el && !o.contains(el) && !el.contains(o))
      .filter((o) => {
        const style = window.getComputedStyle(o);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map((o) => o.getBoundingClientRect())
      .filter((o) => o.width > 0 && o.height > 0);
    const placement = placeJarvisAnnotationLabel({
      target: rect,
      viewportWidth,
      viewportHeight,
      labelText: step.label,
      obstacles,
    });
    const boxLeft = Math.max(0, rect.left - 4);
    const boxTop = Math.max(0, rect.top - 4);
    setAnnotation({
      label: step.label,
      top: boxTop, left: boxLeft,
      width: Math.max(24, rect.width + 8), height: Math.max(24, rect.height + 8),
      labelLeft: placement.left - boxLeft,
      labelTop: placement.top - boxTop,
      labelWidth: placement.width,
    });
    if (annotationTimer.current !== null) window.clearTimeout(annotationTimer.current);
    annotationTimer.current = window.setTimeout(() => setAnnotation(null), 10000);
    if (step.targetId === 'sidebar-settings' && viewportWidth < 640) {
      // 狭幅ではサイドバー＋スクリムがドックの操作を塞ぐ。場所を示したら
      // 4秒後にサイドバーを閉じ、パネル操作へ戻れるようにする。
      if (sidebarCloseTimer.current !== null) window.clearTimeout(sidebarCloseTimer.current);
      sidebarCloseTimer.current = window.setTimeout(() => {
        sidebarCloseTimer.current = null;
        setAnnotation(null);
        dispatchJarvisCloseSidebar();
      }, 4000);
    }
    showGuideFeedback(jarvisGuideShownMessage(step.label));
  };

  const onAckGesture = () => {
    const r = endpoint.signalGestureStopped();
    persistStop();
    onStopStateChange?.();
    setMessage(r.ok ? 'ジェスチャー層の停止確認を受け取りました。' : `停止確認を受け付けませんでした（${r.reason}）。`);
    refresh();
  };

  const onAckTransport = () => {
    if (!ensurePaired()) { refresh(); return; }
    const r = send('stop_ack', { subsystem: 'transport' });
    persistStop();
    onStopStateChange?.();
    setMessage(r.ok ? '搬送層の停止確認を受け取りました。' : `停止確認を受け付けませんでした（${r.reason}）。`);
    refresh();
  };

  const onAckNotConnected = () => {
    const pending = endpoint.state().stop.pendingAcks.filter((a: string) => a === 'gesture' || a === 'transport');
    const r = endpoint.ackStopNotConnected(pending);
    persistStop(); onStopStateChange?.();
    setMessage(r.ok ? '相棒アプリ未接続のため、確認対象なしとして記録しました。実機の停止確認ではありません。' : '記録できませんでした。');
    refresh();
  };

  const onResume = () => {
    const r = endpoint.screenResume({ reason: recovery });
    persistStop();
    onStopStateChange?.();
    if (r.ok) { onUnifiedResume?.(recovery); setRecovery(''); }
    setMessage(r.ok
      ? '統一コアを再開しました。計画窓は閉じているため、改めて画面から開いてください。'
      : `再開できませんでした（${r.reason}）。停止完了と再開理由を確認してください。`);
    refresh();
  };

  // D4: 承認カード表示中に依頼文を手で変えたら、承認を取り消す
  // （承認した内容と依頼が食い違ったまま実行できないようにする）。
  const onGuideRequestChange = (value: string) => {
    setGuideRequest(value);
    if (card && endpoint.state().pendingCard === card.cardId) {
      const r = endpoint.screenCancelApproval(card.cardId, { reason: 'request_changed' });
      if (r.ok) {
        setCard(null);
        setGuideStep(null);
        setMessage(JARVIS_REQUEST_CHANGED_CANCEL_MESSAGE);
      }
      refresh();
    }
  };

  const stop = state.stop;
  // 停止表示の単一真実源（外部再検査第3回 P0）: 見出し・詳細・結果欄・
  // ボタンはすべてこの stopView から導出する。停止へ遷移した瞬間に
  // 承認カード・案内・古い結果文言を破棄し、矛盾表示を残さない。
  const stopView = stop.state === 'stop_requested'
    ? {
        header: '読み取り専用・緊急停止を要求中（まだ停止完了ではありません）',
        detail: '緊急停止を要求中（まだ停止完了ではありません）',
        result: '緊急停止を要求しました。停止の確認がそろうまで、停止完了とは表示しません。操作は実行されません。',
      }
    : stop.state === 'stopped'
      ? {
          header: '読み取り専用・緊急停止が完了しました',
          detail: '緊急停止が完了しました',
          result: stop.notConnectedAcks?.length ? '緊急停止が完了しました（相棒未接続・確認対象なしとして記録。実機確認ではありません）。承認はすべて無効です。再開する理由を選んでください。' : '緊急停止が完了しました。承認はすべて無効です。再開する理由を選んでください。',
        }
      : null;
  const prevStopStateRef = useRef(stop.state);
  useEffect(() => {
    if (prevStopStateRef.current === stop.state) return;
    prevStopStateRef.current = stop.state;
    if (stop.state !== 'running') {
      // 処理中に緊急停止したら、watchdog・検証用遅延も止める。止めないと
      // 停止表示の上に後からタイムアウト文言が重なる（Preview実測で再現）。
      if (guideDelayTimer.current !== null) window.clearTimeout(guideDelayTimer.current);
      guideDelayTimer.current = null;
      setGuideDelayActive(false);
      guideGuardRef.current?.cancel();
      guideProcessingRef.current = false;
      setGuideProcessing(false);
      setCard(null);
      setGuideStep(null);
      setGuideFeedback(null);
      clearAnnotation();
      if (stopView) setMessage(stopView.result);
    }
    onStopStateChange?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stop.state]);
  // A1初期可視性（2026-12-31同一SHA再測）: detailsを一度も開かない
  // 初期状態で緊急停止すると、停止確認欄はdetails外・スクロール領域外に
  // あってもパネル自体が画面外で、初期表示では押せなかった（pc1280
  // y=936/800、390px y=1233/844。スクロールすれば到達可能だった）。
  // 停止要求へ遷移したとき（既に停止要求中で表示されたときも含む）に
  // 1回だけ、確認欄が画面中央に来るよう即時スクロールする。安全操作の
  // ため滑らか移動は使わない。ack等で状態が変わらない間は再実行せず、
  // 手動スクロールを邪魔しない。判定・承認・停止状態には触れない。
  useEffect(() => {
    if (stop.state !== 'stop_requested') return;
    const el = stopConfirmRef.current;
    if (!el || typeof el.scrollIntoView !== 'function') return;
    el.scrollIntoView({ block: 'center', behavior: 'auto' });
  }, [stop.state]);
  // 承認カードの残り秒数を1秒ごとに更新する。
  useEffect(() => {
    if (!card) return;
    const id = window.setInterval(refresh, 1000);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card?.cardId]);
  // 実行ボタンは、実行できる状態のときだけ有効にする（外部指摘）。
  // 中止後・未承認・カード非表示のまま押せて拒否文が出る動線を作らない。
  // 承認不要の計画（移動のみ・ガイド）は phase=planned・カードなしで有効。
  const canExecute = stop.state === 'running' && !state.paused && (
    (state.phase === 'awaiting_approval' && card !== null
      && state.pendingCard === card.cardId && state.pendingCardApproved)
    || (state.phase === 'planned' && state.pendingCard === null)
  );
  return (
    <div data-testid="origin-jarvis-unified" className="origin-jarvis__card origin-jarvis__unified">
      <div className="origin-jarvis__unified-header">
        <p className="origin-jarvis__card-title">JARVIS（プレビュー・限定公開）</p>
        <p data-testid="origin-jarvis-readonly-status" className="origin-jarvis__card-note">
          {stopView
            ? stopView.header
            : (state.planWindowOpen ? '読み取り専用・計画窓が開いています' : '読み取り専用・待機中')}
        </p>
      </div>
      <p data-testid="origin-jarvis-status-line" role="status" aria-live="polite" className="origin-jarvis__card-note">
        {jarvisStatusLine({
          stopped: stop.state !== 'running',
          pendingApproval: card !== null && stop.state === 'running',
          busy: guideProcessing,
        })}
        {lastClass && stop.state === 'running' && (
          <> 分類：{jarvisClassDisplay(lastClass).label}。{jarvisClassDisplay(lastClass).action}</>
        )}
      </p>
      {/* 停止確認はスクロール領域の外（ヘッダー直下）に固定する。390px実測で
          領域内だと初期位置で下部バーに覆われ中心が押せなかったため（2026-12-26）。 */}
      {stop.state === 'stop_requested' && (
        <div ref={stopConfirmRef} data-testid="origin-jarvis-unified-stop-confirm" className="origin-jarvis__card origin-jarvis__stop-confirm">
          {companionConnected ? (<>
          <p role="alert" className="origin-jarvis__card-note">
            停止を完了するには、残りの停止確認を押してください。
          </p>
          <div className="origin-jarvis__actions">
            {stop.pendingAcks.includes('gesture') && (
              <button type="button" data-testid="origin-jarvis-unified-ack-gesture" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onAckGesture}>
                ジェスチャー停止を確認する
              </button>
            )}
            {stop.pendingAcks.includes('transport') && (
              <button type="button" data-testid="origin-jarvis-unified-ack-transport" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onAckTransport}>
                搬送停止を確認する
              </button>
            )}
          </div></>) : (<>
          <p role="alert" className="origin-jarvis__card-note">
            相棒アプリは未接続です。ジェスチャー・搬送の実確認はできません。確認対象なしとして記録すると停止完了になりますが、実機確認ではありません。
          </p>
          <button type="button" data-testid="origin-jarvis-unified-ack-not-connected" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onAckNotConnected}>
            未接続のため確認対象なしとして記録する
          </button></>)}
        </div>
      )}
      <div data-testid="origin-jarvis-unified-body" className="origin-jarvis__unified-body">
        <div className="origin-jarvis__guide-chips" aria-label="質問例">
          {['履歴はどこ？', '設定はどこ？', '何ができる？', '23×17はいくつですか'].map((example) => (
            <button key={example} type="button" data-testid="origin-jarvis-guide-chip"
              className="origin-jarvis__guide-chip" disabled={guideProcessing}
              onClick={() => onGuideChip(example)}>
              {example}
            </button>
          ))}
        </div>
        <div className="origin-jarvis__guide-form">
          <label className="origin-jarvis__card-note" htmlFor="origin-jarvis-guide-request">
            場所・計算・日付時刻を聞く（ガイドのみ・押しません）
          </label>
          <input
            id="origin-jarvis-guide-request"
            data-testid="origin-jarvis-guide-request"
            className="origin-jarvis__guide-input"
            value={guideRequest}
            onChange={(e) => onGuideRequestChange(e.target.value)}
            placeholder="例：履歴はどこ？／23×17は？／今日は何曜日？"
            autoComplete="off"
          />
          <button type="button" data-testid="origin-jarvis-guide-plan" aria-disabled={guideProcessing}
            className="origin-jarvis__btn origin-jarvis__btn--primary" onClick={() => onGuidePlan()}>
            ガイド計画を作る
          </button>
          {guideProcessing && (
            <p data-testid="origin-jarvis-guide-processing" role="status" className="origin-jarvis__card-note">
              確認しています…{guideDelayActive ? '（検証用に遅延中です）' : ''}（下の「止める」で表示を止められます）
            </p>
          )}
        </div>
        {card && stop.state === 'running' && (
          <div ref={cardRef} data-testid="origin-jarvis-unified-card" className="origin-jarvis__approval-card">
            <p className="origin-jarvis__approval-card-title">承認カード</p>
            <p className="origin-jarvis__approval-card-label">{card.label}</p>
            <p>実際には操作しません。プレビュー記録のみです。</p>
            <p data-testid="origin-jarvis-unified-card-expiry">
              {(() => {
                const remain = Math.max(0, Math.ceil((card.expiresAt - Date.now()) / 1000));
                return remain > 0
                  ? `承認の期限：あと${remain}秒（1回限り）`
                  : '承認の期限が切れました。新しいカードを作り直してください。';
              })()}
            </p>
            <p>承認は画面のボタンだけです。声の「はい」は承認になりません。</p>
          </div>
        )}
        <details data-testid="origin-jarvis-unified-details" className="origin-jarvis__details">
          <summary>詳しい操作・状態</summary>
          <p className="origin-jarvis__card-note">
            画面内の場所の案内と簡単な質問に答えます。
            ボタンの自動操作や外部アプリ・端末全体の操作はしません。
          </p>
          <dl className="origin-jarvis__grid">
            <dt>端末</dt>
            <dd data-testid="origin-jarvis-unified-device">{deviceResolution.capabilityLabel}</dd>
            <dt>状態</dt>
            <dd data-testid="origin-jarvis-unified-state">
              {stopView ? stopView.detail
                : state.paused ? '一時停止中（物理奪還）'
                : state.phase === 'cancelled'
                  ? (state.cancelReason === 'closed' ? '閉じたため承認を取り消しました（実行していません）'
                    : state.cancelReason === 'request_changed' ? '依頼が変わったため承認を取り消しました（実行していません）'
                    : '中止しました（実行していません）')
                : state.planWindowOpen ? '計画窓が開いています' : '待機中（計画窓は閉じています）'}
            </dd>
            <dt>停止確認待ち</dt>
            <dd>{stop.pendingAcks.length
                ? stop.pendingAcks.map((a) => (a === 'transport' ? '通信の停止確認' : a === 'gesture' ? 'ジェスチャーの停止確認' : a)).join('・')
                : 'なし'}</dd>
            <dt>記録</dt>
            <dd>
              監査 {state.auditCount}件・つながり確認 {endpoint.verifyAuditChain() ? '正常' : '異常'}
              ・実行記録 {state.effectCount}件・費用$0.00（実通信・実注入なし）
            </dd>
            <dt>承認</dt>
            <dd>画面ボタン＋表示文一致のみ。声承認は本人でも不可。緊急停止は誰の声でも可</dd>
            <dt>声</dt>
            <dd data-testid="origin-jarvis-unified-voice-state">{voiceMessage}</dd>
          </dl>
          <p className="origin-jarvis__card-note">
            ブラウザの音声認識を使います（ブラウザによっては提供元のサーバーで認識されます）。
            ORIGINのサーバーへ音声・文字起こしは送らず、保存もしません。費用$0.00。
            {JARVIS_VOICE_NOT_READY_MESSAGE}
          </p>
          <div className="origin-jarvis__actions">
            {voiceState === 'listening' ? (
              <button type="button" data-testid="origin-jarvis-unified-voice-stop" className="origin-jarvis__btn origin-jarvis__btn--outline"
                onClick={() => { voiceRef.current?.stopListening(); refresh(); }}>
                声の聞き取りを止める
              </button>
            ) : (
              <button type="button" data-testid="origin-jarvis-unified-voice-start" className="origin-jarvis__btn origin-jarvis__btn--outline"
                onClick={() => { voiceRef.current?.start(); refresh(); }}>
                声で聞き取る（「止めて」で緊急停止）
              </button>
            )}
            <button type="button" data-testid="origin-jarvis-unified-start" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onStart}>
              画面から計画窓を開く
            </button>
            <button type="button" data-testid="origin-jarvis-unified-plan" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onPlan}>
              計画と承認カードを作る（記録のみ）
            </button>
          </div>
        </details>
        {stop.state === 'stopped' && (
          <>
            <div role="radiogroup" aria-label="統一コアを再開する理由" className="origin-jarvis__recovery">
              {JARVIS_RECOVERY_REASONS.map((r) => (
                <label key={r} className="origin-jarvis__radio">
                  <input type="radio" name="origin-jarvis-unified-recovery" value={r}
                    checked={recovery === r} onChange={() => setRecovery(r)} />
                  <span>{r}</span>
                </label>
              ))}
            </div>
            <button type="button" data-testid="origin-jarvis-unified-resume" disabled={!recovery}
              className="origin-jarvis__btn origin-jarvis__btn--primary" onClick={onResume}>
              選んだ理由で統一コアを再開する
            </button>
          </>
        )}
      </div>
      {/* 結果と中止・承認・実行はスクロール領域外の固定フッター。
          狭幅でも中止結果が画面外へ消えない（外部指摘D3・結果固定）。 */}
      <div data-testid="origin-jarvis-unified-footer" className="origin-jarvis__unified-footer">
        <p data-testid="origin-jarvis-unified-message" role="status" aria-live="polite"
          className="origin-jarvis__unified-result">{message}</p>
        {/* フッターは最大2ボタン（外部再検査第3回）: 承認前は
            「やめる／承認する」、承認後は「やめる／プレビュー記録のみ」。
            カードが無い間は無効ボタンを常時表示しない。 */}
        <div className="origin-jarvis__unified-footer-actions">
          {guideProcessing && (
            <button type="button" data-testid="origin-jarvis-guide-processing-stop"
              className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onGuideProcessingStop}>
              止める
            </button>
          )}
          {card && stop.state === 'running' && !guideProcessing ? (
            <>
              <button type="button" data-testid="origin-jarvis-unified-cancel"
                className="origin-jarvis__btn origin-jarvis__btn--primary" onClick={onCancelApproval}>
                やめる（実行しない）
              </button>
              {state.pendingCardApproved ? (
                <button type="button" data-testid="origin-jarvis-unified-execute" disabled={!canExecute} aria-disabled={!canExecute} className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onExecute}>
                  プレビュー記録のみ（実行不可）
                </button>
              ) : (
                <button type="button" data-testid="origin-jarvis-unified-approve" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onApprove}>
                  表示文を確認して承認する
                </button>
              )}
            </>
          ) : canExecute ? (
            <button type="button" data-testid="origin-jarvis-unified-execute" className="origin-jarvis__btn origin-jarvis__btn--outline" onClick={onExecute}>
              プレビュー記録のみ（実行不可）
            </button>
          ) : null}
        </div>
      </div>
      {/* 案内カードと注釈は body 直下へ出す（2026-12-23 Preview 854px実測）。
          ドック (.origin-jarvis, z-56) の中にあると、その重なり文脈に
          閉じ込められ、カード z-95・注釈 z-90 でもサイドバー (z-60) の
          下に沈んで断片しか見えなかった。body直下なら表示層の数値どおり
          スクリム (z-55)・サイドバー (z-60) より前面に出る。 */}
      {guideFeedback && createPortal(
        <div
          key={guideFeedback.seq}
          data-testid="origin-jarvis-guide-feedback"
          role="status"
          aria-live="polite"
          className="origin-jarvis__guide-feedback"
        >
          <span>{guideFeedback.text}</span>
          {guideFeedback.choices && guideFeedback.choices.length > 0 && (
            <span className="origin-jarvis__guide-choices">
              {guideFeedback.choices.map((choice) => (
                <button key={choice.label} type="button" data-testid="origin-jarvis-guide-choice"
                  className="origin-jarvis__guide-chip" disabled={guideProcessing}
                  onClick={() => onGuideChip(choice.request)}>
                  {choice.label}
                </button>
              ))}
            </span>
          )}
          <span className="origin-jarvis__guide-feedback-actions">
            <button type="button" data-testid="origin-jarvis-guide-replay"
              className="origin-jarvis__guide-chip" disabled={guideProcessing}
              onClick={onGuideReplay}>
              もう一度枠表示
            </button>
            <button type="button" data-testid="origin-jarvis-guide-dismiss"
              className="origin-jarvis__guide-chip" onClick={onGuideDismiss}>
              案内を消す
            </button>
          </span>
        </div>,
        document.body,
      )}
      {annotation && createPortal(
        <div
          data-testid="origin-jarvis-guide-annotation"
          className="origin-jarvis__annotation"
          role="status"
          style={{ top: annotation.top, left: annotation.left, width: annotation.width, height: annotation.height }}
        >
          <span
            data-testid="origin-jarvis-guide-annotation-label"
            className="origin-jarvis__annotation-label"
            style={{ left: annotation.labelLeft, top: annotation.labelTop, width: annotation.labelWidth }}
          >{annotation.label}</span>
        </div>,
        document.body,
      )}
    </div>
  );
}
