import { randomUUID } from "node:crypto";
import { Router, type NextFunction, type Request, type Response } from "express";
import { getAlterEgoPersonaId, isAlterEgoMode } from "../lib/orchestration/alterEgoRequestStore.js";
import { voiceConversationTurnSuffix } from "../voice/voiceConversationTurn.js";
import { DEFAULT_ORIGIN_CONTEXT_POLICY, minimizeOriginContext, type OriginContextPolicy } from "../lib/orchestration/OriginContextPolicy.js";
import { buildOriginExecutionPlan } from "../lib/orchestration/OriginExecutionPolicy.js";
import type { OriginFreeModelEvidence } from "../lib/orchestration/OriginFreeModelCatalog.js";
import { decideOriginReviewForMessage } from "../lib/orchestration/OriginReviewPolicy.js";
import { classifyOriginRequestIntent, originIntentInputFromContext, type OriginRequestIntent } from "../lib/orchestration/OriginRequestIntent.js";
import { buildOriginAgentWorkPlan, type OriginAgentWorkPlan } from "../lib/orchestration/OriginAgentWorkPlan.js";
import { isOriginCapabilityQuestion } from "../lib/orchestration/OriginCapabilityGuide.js";
import { originAnswerQualityInstruction, resolveOriginAnswerQualityPolicy } from "../lib/orchestration/OriginAnswerQualityPolicy.js";
import {
  applyOriginBusinessPlanningAuditGate,
  applyOriginGeneralNumericConsistencyGate,
  logOriginBusinessPlanningAuditShadow,
  logOriginGeneralNumericConsistencyShadow,
  logOriginProseQuantitativeClaimsShadow,
  originBusinessPlanningAuditEnforcementActive,
  originGeneralNumericGateMayArm,
  type OriginBusinessPlanningAuditGateOutcome,
} from "../lib/orchestration/OriginBusinessPlanningAudit.js";
import { detectOriginPlanningNearMiss } from "../lib/orchestration/OriginBusinessPlanning.js";
import {
  applyOriginBusinessPlanningPremiseRecordsGate,
  logOriginBusinessPlanningPremiseRecordsShadow,
  resolveOriginBusinessPlanningPremiseRecordsMode,
} from "../lib/orchestration/OriginBusinessPlanningPremiseRecords.js";
import { resolveOriginAgentWorkPlan, type OriginResolvedWorkPlan } from "../lib/orchestration/OriginServiceRegistry.js";
import {
  applyOriginPublicationGate,
  logOriginPublicationGateShadow,
  publicationGateFiringKinds,
  resolveOriginPublicationGateMode,
  type OriginPublicationGateOutcome,
  type OriginPublicationGateSummary,
} from "../lib/orchestration/OriginPublicationGate.js";
import {
  applyOriginDateWeekdayVerificationGate,
  logOriginDateWeekdayVerificationShadow,
  originDateWeekdayVerificationMayApply,
  resolveOriginDateWeekdayVerificationMode,
  type OriginDateWeekdayVerificationOutcome,
} from "../lib/orchestration/OriginDateWeekdayVerification.js";
import { buildOriginProviderFailureDiagnostic, mergeContinuation, originDetailExpansionRequired, originExplicitBrevityRequested, originExplicitDetailRequested, OriginProviderError, type OriginProviderExecutionRequest } from "./originProviderClient.js";
import { type OriginProviderStreamExecutor, type OriginProviderStreamHandlers } from "./originProviderStreamClient.js";
import {
  analyzeRefusalLikeOutput,
  resolveRecoveryRefusalValidationMode,
  RECOVERY_REFUSAL_RETRY_INSTRUCTION,
} from "../research/groundedResearchRefusalValidation.js";
import { executeOriginProviderStreamWithFailover, originVerificationBudgetAvailable } from "./originProviderFailover.js";
import { createDefaultOriginResearchExecutor, type OriginSearchGroundingDeps } from "../search/originSearchGrounding.js";
import { researchCurrentInformation } from "./originResearchSource.js";
import { attemptOriginGateHoldResearchRetry, type OriginGateHoldResearchRetryRecord, type OriginResearchExecutor } from "./originChatRouter.js";
import {
  classifyDirectAnswerVerificationTarget,
  resolveOriginAnswerVerificationEffectiveMode,
  runOriginAnswerVerificationShadow,
  verifyOriginAnswerCrossRoute,
  type OriginAnswerVerificationDailyUsageReader,
} from "./originAnswerVerification.js";
import {
  classifyOriginCodeEquivalenceTarget,
  resolveOriginCodeEquivalenceVerificationEffectiveMode,
  runOriginCodeEquivalenceVerificationShadow,
  verifyOriginCodeEquivalenceCrossRoute,
} from "./originCodeEquivalenceVerification.js";
import {
  planOriginPremiseGuard,
  resolveOriginIntentPremiseGuardEffectiveMode,
  runOriginIntentPremiseGuardShadow,
} from "./originIntentPremiseGuard.js";
import { applyOriginUngroundedAssertionGate, extractOriginAnswerUrls, originAnswerMayCarryRiskyUrl, originAnswerNeedsAssertionGate, isSelfContainedCodeTaskRequest, originChatSystemInstruction, originCloudflareRouteSystemInstruction, originCurrentDateInstruction, originDetailExpansionInstruction, originDetailLengthInstruction, originGroqRouteSystemInstruction, requiresOriginGroundedResearchRouted, stripUnverifiedAnswerUrls } from "./originChatResponsePolicy.js";
import { applyOriginCodePatternGate } from "./originCodeDataEquivalence.js";
import { applyOriginCommercialNumericGate, originAnswerMayCarryCommercialNumeric, resolveOriginCommercialNumericGateMode } from "./originCommercialNumericGate.js";
import { resolveOriginCodeAnswerQualityGuardMode } from "./originCodeAnswerQualityGuard.js";
import { applyOriginCodeAnswerQualityGuardWithRegeneration } from "./originCodeGuardRepairPlan.js";
import { extractPromptOriginalCode } from "./originCodeClaude57.js";
import { cleanWeeklyQualityAnswer, weeklyQualityCleanupMayArm } from "./originWeeklyQuality.js";
import { normalizeLatexToPlainText } from "../lib/orchestration/OriginLatexPlainText.js";
import {
  buildProposalDeckChatArtifact,
  PROPOSAL_DECK_FAILURE_NOTE,
  PROPOSAL_DECK_SKELETON_INSTRUCTION,
} from "./originProposalDeckChat.js";
import {
  resolveProposalDeckFinishGateMode,
  resolveProposalDeckNumericGroundingMode,
} from "../artifacts/proposalDeckSelfCheckV1.js";
import {
  buildDeckRecordsChatArtifact,
  isDeckRecordsEnabled,
  isProposalDeckRecordsChatRequest,
  matchesDeckRecordsRequestText,
  planDeckRecordsRequest,
  type DeckRecordsRequestPlan,
  type DeckRecordsStageMetrics,
} from "./originProposalDeckRecordsChat.js";
import type { ProposalDeckAnswerShape } from "../artifacts/proposalDeckFailureShapeV1.js";
import type { OriginSupervisorArtifactPayloadV2 } from "../lib/orchestration/OriginSupervisorV2.js";
import {
  isOriginFollowUpToPreviousAnswer,
  isOriginWeatherRequest,
  isRefinementOfPreviousAnswer,
  originClientPolicy,
  parseOriginLocationContext,
  parseOriginLocationFailure,
  screenConversationForSend,
  type OriginChatBody,
  validateOriginChatMessages,
} from "./originChatValidation.js";
import { parseOriginDeterministicCalculationQuestion } from "../search/originDeterministicCalculationAnswer.js";
import { parseOriginDeterministicNumericQuestion } from "../search/originDeterministicNumericAnswer.js";
import { parseOriginDeterministicFinanceProbabilityQuestion } from "../search/originDeterministicFinanceProbabilityAnswer.js";
import { parseOriginDeterministicDateQuestion } from "../search/originDeterministicDateAnswer.js";
import { parseOriginDeterministicDateArithmeticQuestion } from "../search/originDeterministicDateArithmetic.js";
import { resolveOriginStableFactAnswer, resolveOriginStableFactTableMode } from "../search/originStableFacts.js";
import { buildOriginDirectionsAnswer, isOriginCurrentLocationDependent, parseOriginDirectionsQuestion } from "../location/originDirections.js";
import { detectOriginEntityAttributeQuestion, resolveOriginEntityGateMode } from "../search/originEntityGate.js";

export interface OriginStreamingChatRouterOptions {
  env?: NodeJS.ProcessEnv;
  streamExecute?: OriginProviderStreamExecutor;
  /** Research executor for the publication-gate hold retry
   * (DR-P37); defaults to the same grounded research executor the
   * non-streaming router builds. */
  research?: OriginResearchExecutor;
  searchGrounding?: OriginSearchGroundingDeps;
  answerVerification?: { verify?: typeof verifyOriginAnswerCrossRoute; readDailyNeuronsUsed?: OriginAnswerVerificationDailyUsageReader };
  codeEquivalenceVerification?: { verify?: typeof verifyOriginCodeEquivalenceCrossRoute };
  now?: () => number;
  catalogNow?: () => number;
  freeModelCatalog?: readonly OriginFreeModelEvidence[];
  contextPolicy?: OriginContextPolicy;
  createRequestId?: () => string;
}

const MAX_PROVIDER_ATTEMPT_TIMEOUT_MS = 52_000;

function requiresGroundedResearch(message: string, env?: NodeJS.ProcessEnv): boolean { return requiresOriginGroundedResearchRouted(message, { env }); }

function systemInstruction(
  intent?: OriginRequestIntent,
  workPlan?: OriginAgentWorkPlan,
  resolvedPlan?: OriginResolvedWorkPlan,
  qualityInstruction?: string,
): string {
  return originChatSystemInstruction(intent, workPlan, resolvedPlan, qualityInstruction);
}

function wantsUpstreamStreaming(req: Request): boolean {
  return String(req.headers.accept ?? "").toLowerCase().includes("text/event-stream");
}

function sendSafeProviderFailure(res: Response, error: OriginProviderError, requestId: string) {
  res.setHeader("Cache-Control", "no-store");
  return res.status(error.status).json({
    code: error.code,
    message: error.message,
    retryable: error.retryable,
    retryAfterSeconds: error.retryAfterSeconds,
    requestId,
    retryAttempted: false,
    diagnostic: buildOriginProviderFailureDiagnostic(error),
  });
}

export function createOriginStreamingChatRouter(options: OriginStreamingChatRouterOptions = {}) {
  const router = Router();
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const catalogNow = options.catalogNow ?? Date.now;
  const contextPolicy = options.contextPolicy ?? DEFAULT_ORIGIN_CONTEXT_POLICY;
  const createRequestId = options.createRequestId ?? (() => `origin-stream-${now()}-${randomUUID()}`);
  const streamExecute = options.streamExecute ?? ((request, handlers) => executeOriginProviderStreamWithFailover(request, handlers, env));
  const searchGroundingDeps: OriginSearchGroundingDeps = { env, ...(options.searchGrounding ?? {}) };
  const research = options.research ?? createDefaultOriginResearchExecutor(searchGroundingDeps, (query: string) => researchCurrentInformation(query));

  router.post("/api/chat", async (req, res, next: NextFunction) => {
    if (!wantsUpstreamStreaming(req)) return next();

    const body = (req.body ?? {}) as OriginChatBody;
    const messages = validateOriginChatMessages(body.messages);
    if (!messages || messages.at(-1)?.role !== "user") return next();

    const lastUserMessage = messages.at(-1)?.content ?? "";
    // P1 countermeasure 2: a client-marked refinement of the previous
    // answer stays on the direct path instead of being delegated to
    // the research routing (see originChatRouter).
    const refinementOfPreviousAnswer = isRefinementOfPreviousAnswer(body, messages);
    // S-1b: the shared structured screen decides. A blocked screen keeps
    // delegating to the non-streaming router, which answers the same 422;
    // a sanitized screen continues here on the single redacted copy.
    const screenResult = screenConversationForSend(messages);
    // DG-1 修正（原因3）＋資料第1波（2026-11-25）: 資料化依頼は鮮度
    // 要求として調査経路へ振り分けず、本ルーターの資料経路で処理
    // する（DG-1 の S-3・S-4 は素材つき資料化依頼が調査経路に振り
    // 分けられて棄権した）。DG-1 ではこの免除をレコード経路の
    // スイッチ ON の範囲に限ったが、本番の主経路はスイッチ OFF の
    // 旧経路であり、同じ棄権が本番で再現した（資料専門検査
    // 2026-11-25 欠陥3）。文面判定は経路に依らない「資料の作成
    // 依頼」そのものの判定であるため、免除はスイッチに依らず適用
    // する。振り分けの先の処理（骨格経路かレコード経路か）は
    // 従来どおりスイッチが決める。
    const deckRequestText = matchesDeckRecordsRequestText(lastUserMessage);
    if ((isOriginWeatherRequest(lastUserMessage) && !refinementOfPreviousAnswer)
      || (isOriginCapabilityQuestion(lastUserMessage) && !refinementOfPreviousAnswer)
      // Deterministic calculation questions (Q9-01) delegate to
      // the non-streaming router, whose deterministic calculation
      // branch computes the answer exactly — the streamed model
      // path must not re-decide arithmetic the question already
      // determines.
      || (parseOriginDeterministicCalculationQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      // Numeric Phase 1 shapes (A/S patterns) delegate the same way.
      || (parseOriginDeterministicNumericQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      || (parseOriginDeterministicFinanceProbabilityQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      // Date arithmetic is answered deterministically by the
      // non-streaming router's date-arithmetic branch (its phased
      // stream serves SSE requests), never by this router's model —
      // the same delegation discipline as the research route.
      || (parseOriginDeterministicDateArithmeticQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      // Stable-fact questions (consumption tax rate, BOJ policy
      // rate) delegate to the non-streaming router's table branch
      // when the rollout switch is ON — the streamed model path
      // must not re-decide a value the bundled table owns. In
      // shadow / off this router's routing is unchanged.
      || (resolveOriginStableFactTableMode(env) === "on"
        && resolveOriginStableFactAnswer(lastUserMessage, now()).status === "hit"
        && !refinementOfPreviousAnswer)
      // Deterministic directions links (location phase 1,
      // 2026-11-29) delegate to the non-streaming router, whose
      // directions branch answers with the Google Maps / Flights
      // link — the same delegation discipline as calculation. The
      // clause mirrors the branch's own firing condition exactly
      // (a flight ask with no origin anywhere does not fire there,
      // so it does not delegate here either).
      || (!refinementOfPreviousAnswer && (() => { const directionsQuestion = parseOriginDirectionsQuestion(lastUserMessage); return directionsQuestion !== null && buildOriginDirectionsAnswer(directionsQuestion, parseOriginLocationContext(body.locationContext), parseOriginLocationFailure(body.locationFailure)) !== null; })())
      // Location-dependent questions with a failed acquisition
      // (Q13-01, 2026-11-29) delegate the same way: the blocking
      // router answers them deterministically with the failure in
      // plain language, where the streamed model path could only
      // guess at the area.
      || (!refinementOfPreviousAnswer && parseOriginLocationFailure(body.locationFailure) !== null && parseOriginLocationContext(body.locationContext) === null && isOriginCurrentLocationDependent(lastUserMessage))
      // Plain date / weekday questions (「今日は何曜日？」) delegate
      // the same way (Q11-01, 2026-11-29 post-deploy inspection):
      // this was the one deterministic date family missing from the
      // delegation list, so the streamed model path answered it
      // itself — and, deriving "today" from the runtime's own clock
      // sense (UTC on Vercel) instead of the Asia/Tokyo civil date,
      // answered for the previous day while the arithmetic shapes
      // beside it delegated and answered in JST. "Today" must not
      // depend on which route a question happens to land on.
      || (parseOriginDeterministicDateQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      || (requiresGroundedResearch(lastUserMessage, env) && !deckRequestText && !refinementOfPreviousAnswer)
      // Entity gate (fabrication countermeasure, 2026-11-29): an
      // existence-presupposing attribute question (a named person's
      // biography, a named company's outline) delegates to the
      // non-streaming router, whose entity gate resolves the entity
      // against keyless primary sources before any generation — the
      // same delegation discipline as the research route. Detection
      // here is the gate module's synchronous pattern match only;
      // the existence resolution itself runs in the blocking router.
      // Shadow mode does not delegate (routing stays byte-identical;
      // the blocking router's shadow logging covers the questions
      // that reach it), and the switch's off value disables the
      // clause entirely.
      || (resolveOriginEntityGateMode(env) === "enforce" && detectOriginEntityAttributeQuestion(lastUserMessage) !== null && !refinementOfPreviousAnswer)
      || screenResult.outcome === "blocked") {
      return next();
    }

    const contextResult = minimizeOriginContext(screenResult.messages, contextPolicy);
    if (contextResult.ok === false) return next();

    const planningResult = buildOriginExecutionPlan(
      {
        goal: lastUserMessage.trim(),
        requiresCodeChanges: /実装|修正|コード|implement|fix/i.test(lastUserMessage),
        requiresFreshResearch: false,
        containsSecrets: false,
      },
      { openRouterConfigured: Boolean(env.OPENROUTER_API_KEY) },
      originClientPolicy(body),
      { freeModelCatalog: options.freeModelCatalog, nowMs: catalogNow() },
    );
    if (planningResult.ok === false) return next();

    const requestId = createRequestId();
    const startedAt = now();
    if (screenResult.outcome === "sanitized") console.info("[origin-chat] sensitive input redacted from assistant history", { requestId, sensitiveKinds: screenResult.redactedKinds, redactionCount: screenResult.redactionCount, attribution: "assistant" });
    let downstreamStarted = false;
    let providerDeltaCount = 0;
    // Stage timing (speed measurement 2026-11-16): when the first answer
    // text actually reached the client. Buffered paths (assertion gate,
    // deck records) release text only at completion, so this is the
    // perceived wait; it is logged as a number only, never the text.
    let firstDeltaAtMs: number | null = null;

    try {
      const intentInput = originIntentInputFromContext(contextResult.window.messages);
      const requestIntent = classifyOriginRequestIntent(intentInput, planningResult.plan.taskType);
      // PR-3a: proposal/presentation requests additionally carry the fixed
      // deck skeleton in the system instruction so the single ordinary
      // generation can be converted into a deck afterwards.
      // DG-1 修正（原因4）＋資料第1波（2026-11-25）: 資料リクエストの
      // 判定には、種別語＋作成依頼の動詞句による文面拡張
      // （isProposalDeckRecordsChatRequest）をスイッチに依らず常に
      // 重ねる。「経営レポート資料を作ってください」が資料リクエスト
      // と判定されず通常チャットに流れた DG-1 の S-6 は、本番の旧
      // 経路でも同じだったためである。スイッチが分けるのは判定では
      // なく、後段の処理（レコード経路の計画を作るかどうか）だけに
      // なった。経路3への指示の同席は下記の deckGroqSuffix で行う。
      const deckRequested = isProposalDeckRecordsChatRequest(requestIntent, intentInput, lastUserMessage);
      // D-PR-6: with the deck-records kill switch ON, a proposal-deck
      // request takes the records path instead of the skeleton path.
      // The plan is computed before generation (mode detection; for
      // mode A the deterministic placement is already attempted) and
      // decides which instruction the generation carries: the draft
      // instruction (mode B), the placement instruction plus the
      // material list (mode A, deterministic placement insufficient),
      // or none (mode A, deterministic placement already satisfied —
      // the generated text is then not used for the deck at all).
      // With the switch OFF the plan is null and no records processing
      // runs; the request takes the skeleton path below. (The request
      // detection and the route-3 instruction carriage no longer depend
      // on the switch — 資料第1波 2026-11-25 — but the records path
      // itself stays behind the switch.)
      const deckRecordsPlan: DeckRecordsRequestPlan | null =
        deckRequested && isDeckRecordsEnabled(env)
          ? planDeckRecordsRequest(lastUserMessage)
          : null;
      const deckInstruction = deckRecordsPlan
        ? deckRecordsPlan.instruction
        : PROPOSAL_DECK_SKELETON_INSTRUCTION;
      const workPlan = buildOriginAgentWorkPlan(requestIntent);
      const resolvedPlan = resolveOriginAgentWorkPlan(workPlan);
      const reviewDecision = decideOriginReviewForMessage(planningResult.plan.taskType, lastUserMessage);
      const answerQualityPolicy = resolveOriginAnswerQualityPolicy({
        intent: requestIntent,
        taskType: planningResult.plan.taskType,
        independentReviewRequired: reviewDecision.required,
        promptText: intentInput,
        // Deck variant of the planning instruction (DOCUMENT_WAVE2 §4
        // unit 1): for a deck request the planning instruction keeps
        // only its number discipline — its structural demands competed
        // with the deck skeleton and produced the S-5 form failure.
        deckRequest: deckRequested,
      });
      const fullSystemInstruction = systemInstruction(
        requestIntent,
        workPlan,
        resolvedPlan,
        originAnswerQualityInstruction(answerQualityPolicy),
      )
        + `\n\n${originCurrentDateInstruction(now(), /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en")}`
        + (deckRequested && deckInstruction ? `\n\n${deckInstruction}` : "");
      // Intent premise guard (I5-PR2, shadow; design sections
      // 3.2-3.3): the premise ledger block — the conversation's
      // operative premises restated as a structured addendum — is
      // appended to every route's instruction (full, route-2 and
      // route-3 compact alike; the block is a dynamic addendum under
      // its own caps in the guard module, not part of the compact
      // base's character contract). Deck paths stay out of scope,
      // exactly as they are for the guard's checks below. Mode off
      // (the default) computes no plan and the instructions are
      // exactly as before; an empty ledger appends nothing.
      const premiseGuardPlan = resolveOriginIntentPremiseGuardEffectiveMode(env) === "shadow" && !deckRequested
        ? planOriginPremiseGuard({ messages, nowMs: now() })
        : null;
      const premiseGuardBlockSuffix = premiseGuardPlan?.block ? `\n\n${premiseGuardPlan.block.text}` : "";
      // Voice conversation turns carry an explicit request field;
      // their brevity instruction rides the same suffix transport
      // as the premise guard block, on every route's instruction.
      const voiceTurnSuffix = voiceConversationTurnSuffix(req.body);
      // DG-1 修正（原因1）＋資料第1波（2026-11-25）: 資料の指示は
      // 経路1・2の指示（fullSystemInstruction）には従来どおり乗る
      // が、経路3（Groq）の固定コンパクト指示には乗らず、経路3が
      // 応答した資料依頼は指示不在のまま成立しなかった（DG-1 の
      // S-1・S-2 はレコード経路で配置も起草もできず insufficient に
      // なり、旧骨格経路では経路3の回答が骨格に一致せずファイルが
      // 作られなかった）。資料リクエストのときだけ、その生成が
      // 従うべき指示（レコード経路の計画があれば配置・起草指示、
      // 無ければ固定骨格指示。いずれも fullSystemInstruction に
      // 乗っている deckInstruction そのもの）を動的付加として
      // コンパクト基底の後ろに足す（前提ガードのブロックと同じ
      // 運搬方式。固定基底の文字数契約には触れない）。資料リク
      // エストでないとき、およびレコード経路で決定的配置が済み
      // 生成文を使わないとき（deckInstruction が無いとき）は空
      // 文字列であり、経路3の指示は従来とバイト単位で同一になる。
      // DR-P10 stage 1 (defect register §9): same per-request suffix
      // as the non-streaming router — an explicit 「詳しく」 becomes
      // a concrete length floor on every route's instruction. Voice
      // turns are exempt (spoken-summary form by design).
      const detailLengthSuffix = !voiceTurnSuffix && originExplicitDetailRequested(contextResult.window.messages) && !originExplicitBrevityRequested(contextResult.window.messages)
        ? `\n\n${originDetailLengthInstruction(/[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en")}`
        : "";
      const deckGroqSuffix = deckRequested && deckInstruction
        ? `\n\n${deckInstruction}`
        : "";
      const providerRequest: OriginProviderExecutionRequest = {
        plan: {
          ...planningResult.plan,
          timeoutMs: Math.min(planningResult.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS),
        },
        messages: contextResult.window.messages,
        systemInstruction: fullSystemInstruction + premiseGuardBlockSuffix + voiceTurnSuffix + detailLengthSuffix,
        cloudflareSystemInstruction: originCloudflareRouteSystemInstruction(fullSystemInstruction, planningResult.plan.taskType) + premiseGuardBlockSuffix + voiceTurnSuffix + detailLengthSuffix,
        groqSystemInstruction: originGroqRouteSystemInstruction(answerQualityPolicy.businessPlanning, { forDeck: deckRequested, alterEgo: isAlterEgoMode(), alterEgoPersona: getAlterEgoPersonaId() }) + premiseGuardBlockSuffix + deckGroqSuffix + voiceTurnSuffix + detailLengthSuffix,
        // Progressive display for responses that need no verification: the
        // upstream executor forwards each fragment as it is generated (after
        // that fragment's own routing/billing checks), so the first characters
        // appear within seconds instead of after the full generation. Requests
        // the review policy flags keep the original behavior — no text is
        // released until the stream terminates and every check has passed.
        // Admission is unchanged either way: the client still accepts the
        // answer only on the verified completion event below.
        streamRelease: reviewDecision.required ? "hold-until-verified" : "incremental",
        // Deck mark for the route-3 completion-budget floor
        // (DOCUMENT_WAVE2 §4 unit 3): present only on deck requests, so
        // every other request's provider payload is unchanged.
        ...(deckRequested ? { deckRequest: true } : {}),
      };

      // Assertion gate arming (S-PR-1 output side): when the question
      // touches a volatile fact, streamed deltas are buffered instead of
      // forwarded, so the deterministic gate can reject an ungrounded
      // current-form assertion before any of it reaches the client. A
      // passing answer is flushed in order once the stream completes;
      // questions outside the volatile set keep the original progressive
      // forwarding untouched.
      const assertionGateArmed = originAnswerNeedsAssertionGate(lastUserMessage);
      // Numeric audit gate, stage 2 (enforcement): with
      // ORIGIN_BUSINESS_PLANNING_AUDIT_MODE=enforce, a planning/marketing
      // answer is buffered like an assertion-gated one so the
      // deterministic audit can correct figures and append its
      // disclosure note before anything is released; the enforced text
      // is emitted once at completion (the trade-off is that planning
      // answers lose progressive display while the mode is on). In
      // shadow mode (the default) nothing is buffered here and the
      // audit stays the log-only hook below. Deck paths are outside the
      // audit's scope, exactly as in shadow mode.
      // Minimal fallback arming (§107 expansion §4-③): a
      // near-miss request (classification null, at least two
      // signal groups hit) also buffers for the gate when an
      // item is enforced, so the gate's minimal fallback can
      // note the two kind-independent items on this route too.
      const planningNearMiss =
        !answerQualityPolicy.businessPlanning && detectOriginPlanningNearMiss(intentInput);
      const auditGateArmed =
        // Global enforce, or any per-item enforce (§107 F3): with
        // a per-item switch on, the answer must be buffered for
        // the gate exactly as in global enforce, or the enforced
        // item's note could never reach the streamed answer.
        originBusinessPlanningAuditEnforcementActive(env) &&
        (Boolean(answerQualityPolicy.businessPlanning) || planningNearMiss) &&
        // Sales-analysis stays outside the audit gate's scope in
        // slice 1 (coordinator ruling, 2026-11-30): its answers are
        // never buffered for an audit that will not run on them.
        answerQualityPolicy.businessPlanning?.kind !== "sales-analysis" &&
        !deckRequested &&
        !deckRecordsPlan;
      // Premise-records gate, stage 2 (enforcement connection, K-05
      // rollout, owner-approved 2026-11-30): same buffering shape as
      // the audit gate — with the mode on, planning answers are held
      // so the gate can correct premise-table figures and append its
      // disclosure note before anything is released. The gate's scope
      // is the shadow hook's scope (all planning kinds, including
      // sales-analysis, whose answers also carry a premise table).
      // In shadow mode (the default) nothing is buffered here and
      // the gate stays the log-only hook below.
      const premiseRecordsGateArmed =
        resolveOriginBusinessPlanningPremiseRecordsMode(env) === "enforce" &&
        Boolean(answerQualityPolicy.businessPlanning) &&
        !deckRequested &&
        !deckRecordsPlan;
      // Publication gate, stage 2 (enforcement connection, N-5b): with
      // ORIGIN_PUBLICATION_GATE_MODE=enforce, every non-deck direct
      // answer is buffered like an assertion-gated one so the
      // deterministic gate can hold an answer carrying an
      // evidence-required claim (an unverified statute name, an
      // enforcement date, a statutory capacity, an age condition, a
      // position/status assertion — never an amount alone) before any
      // of it reaches the client; the held answer is replaced by the
      // tier-T4 hold text. In shadow mode (the default) nothing is
      // buffered here and the gate stays the log-only hook below.
      // Deck paths stay out of scope, exactly as in shadow mode.
      const publicationGateArmed =
        resolveOriginPublicationGateMode(env) === "enforce" &&
        !deckRequested &&
        !deckRecordsPlan &&
        // DR-P21: a coding task's answer is about the supplied
        // artifact; the gate never holds it (detection still runs
        // in the completion shadow hook below).
        planningResult.plan.capabilityDecision.capability !== "coding";
      // Date/weekday verification, enforcement: with
      // ORIGIN_DATE_WEEKDAY_VERIFICATION_MODE=enforce, an answer to a
      // date-bearing question (a date expression, an N日後/日前
      // offset, or a weekday question) is buffered like an
      // assertion-gated one so the deterministic verifier can correct
      // date/weekday errors before anything is released. Questions
      // without date material keep progressive streaming; their
      // answers are still detection-logged by the shadow hook below.
      // In shadow mode (the default) nothing is buffered here.
      const dateGateArmed =
        resolveOriginDateWeekdayVerificationMode(env) === "enforce" &&
        !deckRequested &&
        !deckRecordsPlan &&
        originDateWeekdayVerificationMayApply(lastUserMessage);
      // General numeric consistency gate (DR-P20, enforce from the
      // start by the coordinator's revised ruling 2026-12-01): a
      // calculation answer whose breakdown table contradicts the
      // request's own amount gets a concrete disclosure note before
      // release. The arming heuristic only decides buffering — the
      // request states exactly one yen figure and carries a rate or
      // tax/calculation marker — while the check itself is purely
      // structural (a table with a base or total row). Unarmed
      // answers are still gate-checked at completion in the plain
      // branch below, where the note rides a final delta.
      const generalNumericGateArmed =
        !deckRequested &&
        !deckRecordsPlan &&
        originGeneralNumericGateMayArm(lastUserMessage);
      // DR-P09 unverified-URL gate: a streamed answer cannot be
      // corrected after its deltas are emitted, so for the question
      // classes where a model-supplied link is plausible and
      // dangerous (institutional / procedural / official-site
      // questions — production Q14-03 was a My Number procedure
      // answer carrying an invented look-alike link), the answer is
      // buffered like an assertion-gated one and any URL the user did
      // not supply themselves is stripped before release. Other
      // questions keep progressive streaming untouched; the
      // non-streaming router strips every direct answer.
      const urlGateArmed =
        !deckRequested &&
        !deckRecordsPlan &&
        originAnswerMayCarryRiskyUrl(lastUserMessage);
      // Code pattern gate (pass condition (b), pattern-2/3 zero
      // occurrence): a code-task answer is buffered so its
      // finally-close shape and pattern-3 claim sentences can be
      // deterministically repaired before release, the same
      // trade-off the other gates make. Arming is question-side:
      // a self-contained code task, or a question carrying a
      // fenced code block for review.
      const codePatternGateArmed =
        !deckRequested &&
        !deckRecordsPlan &&
        (isSelfContainedCodeTaskRequest(lastUserMessage) || lastUserMessage.includes("```"));
      // Code answer quality guard: same arming scope as the code
      // pattern gate, and only when its switch is not off (default
      // off arms nothing, so streaming display is unchanged).
      const codeQualityGuardArmed =
        codePatternGateArmed &&
        resolveOriginCodeAnswerQualityGuardMode(env) !== "off";
      // Weekly quality 2026-12-28 (major 2): a budget/planning
      // answer is buffered so unrelated code disclosure / false
      // auto-check notes can be removed before release.
      const weeklyCleanupArmed =
        !deckRequested && !deckRecordsPlan && weeklyQualityCleanupMayArm(lastUserMessage);
      // Commercial numeric gate (§110 DR-P92): a question naming a
      // commercial figure or entity is buffered so unsourced
      // commercial-figure sentences can be removed before release.
      const commercialNumericGateArmed =
        resolveOriginCommercialNumericGateMode(env) === "enforce" &&
        !deckRequested &&
        !deckRecordsPlan &&
        originAnswerMayCarryCommercialNumeric(lastUserMessage);
      // Answer verification, shadow (V-PR-3; design sections 3-5):
      // the class-A core — an answer the review policy requires an
      // independent check for — joins the buffer-armed set, so the
      // completion-time cross-route check below runs on text that has
      // not been released yet, under exactly the trade-off the
      // existing gates already make (a buffered answer loses
      // progressive display; the delivered bytes never change).
      // Class-B answers are not armed: they keep incremental display
      // and only their completion event waits for the check (design
      // section 5.1). Mode off (the default) arms nothing and the
      // router behaves exactly as before; the enforce value resolves
      // to shadow until V-PR-4, exactly as in the blocking router.
      const answerVerificationArmed =
        resolveOriginAnswerVerificationEffectiveMode(env) === "shadow" && originVerificationBudgetAvailable(startedAt, now()) &&
        reviewDecision.required &&
        !deckRequested &&
        !deckRecordsPlan;
      // Intent premise guard arming (I5-PR2, shadow; design section
      // 3.3): a turn the deterministic arming decision flags — the
      // conversation carries a correction, or the latest user turn
      // asserts a rate for a stable-fact registry concept — joins
      // the buffer-armed set below, under the same trade-off the
      // existing gates make (a buffered answer loses progressive
      // display; the delivered bytes never change). This is what
      // lets a later enforce step (I5-PR3) intervene before release
      // on exactly these turns. The refusal-retry buffered set is
      // the recovery track's own scope and is deliberately not
      // extended here.
      const premiseGuardArmed =
        premiseGuardPlan !== null &&
        premiseGuardPlan.arming.armed &&
        !deckRequested &&
        !deckRecordsPlan;
      const bufferedDeltas: string[] = [];
      const emitDelta = (delta: string) => {
        if (!downstreamStarted) {
          downstreamStarted = true;
          res.status(200);
          res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
          res.setHeader("Cache-Control", "no-store, no-transform");
          res.setHeader("X-Accel-Buffering", "no");
          res.setHeader("X-Origin-Free-Only", "true");
          res.setHeader("X-Origin-Cost-Evidence", "NOT_MEASURED");
          res.setHeader("X-Origin-Model-Id", planningResult.plan.modelId);
          res.setHeader("X-Origin-Stream-Source", "upstream");
          res.setHeader("X-Origin-Stream-Protocol", "origin-verified-sse-v1");
          res.flushHeaders?.();
        }
        if (firstDeltaAtMs === null) firstDeltaAtMs = now();
        providerDeltaCount += 1;
        res.write(`data: ${JSON.stringify({ type: "delta", text: delta })}\n\n`);
      };

      const streamHandlers: OriginProviderStreamHandlers = {
        onDelta: (delta) => {
          if (!delta) return;
          // D-PR-6: on the records path the raw generation (a tag
          // draft or a placement plan) is never shown as-is; deltas
          // are buffered like the assertion-gate ones and replaced
          // after completion by the deterministic chat rendering
          // (design §5, §13-5 (a): hold until complete).
          if (assertionGateArmed || deckRecordsPlan || auditGateArmed || premiseRecordsGateArmed || publicationGateArmed || dateGateArmed || answerVerificationArmed || premiseGuardArmed || urlGateArmed || generalNumericGateArmed || codePatternGateArmed || codeQualityGuardArmed || weeklyCleanupArmed || commercialNumericGateArmed) {
            bufferedDeltas.push(delta);
            return;
          }
          emitDelta(delta);
        },
      };
      const result = await streamExecute(providerRequest, streamHandlers);

      if (!result.text.trim()) {
        throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true);
      }
      // PR-5: the result the gates and the delivery below consume.
      // It stays the first execution's result unless the bounded
      // refusal retry adopts its re-execution (see below); the
      // canonical first call above keeps its shape deliberately.
      let adoptedResult = result;

      // Recovery build Stage 1, PR-5: refusal output validation
      // with ONE bounded re-execution (J-05). A streamed answer can
      // be re-executed only when nothing has reached the client yet
      // — i.e. when one of the gates armed the buffered delivery
      // above (in production the publication gate's enforce mode
      // buffers every non-deck direct answer). On an incrementally
      // released stream the refusal is already on the user's
      // screen and the retry does not apply, exactly as the design
      // bounds it. The retry carries the design's fixed minimal
      // instruction (the compact route-3 instruction is left
      // untouched, as in the non-streaming router); its output
      // replaces the original only when it is not itself
      // refusal-like, and a failed or refused retry restores the
      // original text AND its buffered deltas, so the gates below
      // see exactly the first answer (never worse). Deck paths are
      // out of scope: their raw generation is a draft/placement,
      // not an answer. Switch ORIGIN_RECOVERY_REFUSAL_VALIDATION_MODE:
      // off (default) does nothing; shadow logs the detection only;
      // enforce runs the single retry.
      const refusalValidationMode = resolveRecoveryRefusalValidationMode(env);
      const refusalRetryBuffered = assertionGateArmed || auditGateArmed || premiseRecordsGateArmed || publicationGateArmed || dateGateArmed || urlGateArmed;
      if (refusalValidationMode !== "off" && refusalRetryBuffered && !deckRequested && !deckRecordsPlan) {
        const streamLanguage = /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en";
        const refusalAnalysis = analyzeRefusalLikeOutput(result.text, streamLanguage);
        if (refusalAnalysis.isRefusal) {
          console.info("[origin-chat] recovery refusal validation", {
            requestId,
            recoveryRefusalSite: "direct-stream",
            recoveryRefusalMode: refusalValidationMode,
            recoveryRefusalKind: "direct-retry",
            recoveryRefusalTooShort: refusalAnalysis.signals.tooShort,
            recoveryRefusalLanguageMismatch: refusalAnalysis.signals.languageMismatch,
            recoveryRefusalFired: refusalValidationMode === "enforce",
          });
          if (refusalValidationMode === "enforce") {
            const firstAttemptDeltas = bufferedDeltas.slice();
            try {
              bufferedDeltas.length = 0;
              const retryResult = await streamExecute(
                {
                  ...providerRequest,
                  systemInstruction: `${providerRequest.systemInstruction}\n\n${RECOVERY_REFUSAL_RETRY_INSTRUCTION}`,
                  cloudflareSystemInstruction: providerRequest.cloudflareSystemInstruction
                    ? `${providerRequest.cloudflareSystemInstruction}\n\n${RECOVERY_REFUSAL_RETRY_INSTRUCTION}`
                    : providerRequest.cloudflareSystemInstruction,
                },
                streamHandlers,
              );
              if (retryResult.text.trim() && !analyzeRefusalLikeOutput(retryResult.text, streamLanguage).isRefusal) {
                adoptedResult = retryResult;
                console.info("[origin-chat] recovery refusal retry adopted", { requestId });
              } else {
                bufferedDeltas.length = 0;
                bufferedDeltas.push(...firstAttemptDeltas);
                console.info("[origin-chat] recovery refusal retry also refusal-like; original kept", { requestId });
              }
            } catch {
              bufferedDeltas.length = 0;
              bufferedDeltas.push(...firstAttemptDeltas);
              console.warn("[origin-chat] recovery refusal retry failed; original kept", { requestId });
            }
          }
        }
      }
      // DR-P10 stage 2 (defect register §9): the same narrow trigger
      // as the non-streaming router — eligible task type, explicit
      // detail request, finished answer under half the floor, not
      // truncated, not a voice turn, not a deck. ONE expansion
      // generation runs silently (its deltas are never forwarded:
      // the text is an addition to an answer already being delivered,
      // adopted only when usable). The merged text replaces
      // adoptedResult before every gate below; how the addition
      // reaches the client depends on the delivery branch — buffered
      // answers emit the merged text once (flush disabled below),
      // progressively streamed answers receive the addition as a
      // final delta in the plain branch.
      let detailExpansionSuffix = "";
      if (
        !deckRequested && !deckRecordsPlan && !voiceTurnSuffix && adoptedResult.truncated !== true &&
        originDetailExpansionRequired(planningResult.plan.taskType, contextResult.window.messages, adoptedResult.text)
      ) {
        const expansionLanguage = /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en";
        try {
          const expansion = await streamExecute(
            {
              ...providerRequest,
              messages: [
                ...providerRequest.messages,
                { role: "assistant", content: adoptedResult.text },
                { role: "user", content: originDetailExpansionInstruction(expansionLanguage) },
              ],
            },
            { onDelta: () => {} },
          );
          if (expansion.text.trim() && expansion.text.trim() !== adoptedResult.text.trim() && !analyzeRefusalLikeOutput(expansion.text, expansionLanguage).isRefusal) {
            detailExpansionSuffix = `\n\n${expansion.text.trim()}`;
            adoptedResult = { ...adoptedResult, text: `${adoptedResult.text.trim()}${detailExpansionSuffix}` };
            console.info("[origin-chat] detail expansion adopted (stream)", { requestId, expandedChars: expansion.text.trim().length });
          } else {
            console.info("[origin-chat] detail expansion unusable; original kept (stream)", { requestId });
          }
        } catch {
          console.warn("[origin-chat] detail expansion failed; original kept (stream)", { requestId });
        }
      }
      // Q17-01: rewrite LaTeX notation in the adopted text to plain
      // formula text before the gates run (the client does not render
      // LaTeX). When the rewrite changes the text, the gated branch
      // below runs and emits the plain text once, like a gate rewrite.
      const latexNormalizedText = normalizeLatexToPlainText(adoptedResult.text);
      const latexNormalized = latexNormalizedText !== adoptedResult.text;
      if (latexNormalized) adoptedResult = { ...adoptedResult, text: latexNormalizedText };
      let assertionGateReplaced = false;
      let urlGateRemovedCount = 0;
      let auditGateOutcome: OriginBusinessPlanningAuditGateOutcome | null = null;
      let publicationGateOutcome: OriginPublicationGateOutcome | null = null;
      let gateHoldResearchRetry: OriginGateHoldResearchRetryRecord | null = null;
      let dateGateOutcome: OriginDateWeekdayVerificationOutcome | null = null;
      // Publication gate, stage 1 shadow (EXTERNAL_CONSULT_STALE_ADOPTION
      // _2026-11-17 adoptions 1–2): the exact text this branch delivers
      // as the answer body, captured for the log-only detector below.
      // Deck paths replace the body with their own deterministic
      // rendering and stay out of scope (null), exactly as they are for
      // the numeric audit gate.
      let publicationGateAnswerText: string | null = null;
      // DR-P20: set when the general numeric consistency gate already
      // ran in a delivery branch below, so the completion-time shadow
      // hook does not log the same answer twice.
      let generalNumericGateApplied = false;
      // The publication gate's shadow summary for the delivered text,
      // captured from the log-only hook below so the answer
      // verification targeting can tell whether the gate fired on
      // this answer (a class-A signal) without re-running detection.
      let publicationGateShadowSummary: OriginPublicationGateSummary | null = null;
      // PR-3a / D-PR-6 deck outcomes, filled by whichever deck path
      // runs below and consumed by the completion log and event.
      let deckArtifact: OriginSupervisorArtifactPayloadV2 | undefined;
      let deckFailureCode: string | undefined;
      let deckViolationCodes: readonly string[] | undefined;
      let deckFailureShape: ProposalDeckAnswerShape | undefined;
      // Deck numeric grounding (shadow, DOCUMENT_WAVE2 §4 unit 2):
      // detection codes from the created outcome, logged below as codes
      // only. Never affects whether the file is created.
      let deckGroundingViolationCodes: readonly string[] | undefined;
      // Deck finish gate (shadow): same treatment as numeric grounding —
      // detection codes from the created outcome, logged below as codes
      // only. Never affects whether the file is created.
      let deckFinishGateViolationCodes: readonly string[] | undefined;
      // Deck continuation (unit 3): set when the single continuation
      // generation for a truncated deck draft fired, and whether the
      // merged draft then assembled into a deck.
      let deckContinuationOutcome: "recovered" | "failed" | undefined;
      let deckRecordsMetrics: DeckRecordsStageMetrics | undefined;
      if (deckRecordsPlan) {
        // D-PR-6 records path: assemble → convert → render from the
        // finished generation (mode B draft / mode A placement) or
        // from the pre-generation deterministic assembly (mode A).
        // The chat body is the deterministic rendering of the
        // assembled document (or the insufficiency / failure text),
        // emitted as a single delta in place of the buffered raw
        // generation. On failure of the new path there is no fallback
        // to the skeleton path (fail-closed, adjudication §13-2 (a)).
        const outcome = buildDeckRecordsChatArtifact({
          requestText: lastUserMessage,
          answerText: adoptedResult.text,
          plan: deckRecordsPlan,
          durationMs: Math.max(0, now() - startedAt),
        });
        deckRecordsMetrics = outcome.metrics;
        if (outcome.status === "created") {
          deckArtifact = outcome.artifact;
        } else if (outcome.status === "failed") {
          deckFailureCode = outcome.failureCode;
          deckViolationCodes = outcome.violationCodes;
        }
        emitDelta(outcome.chatText);
      } else if (assertionGateArmed || auditGateArmed || premiseRecordsGateArmed || publicationGateArmed || dateGateArmed || answerVerificationArmed || premiseGuardArmed || urlGateArmed || generalNumericGateArmed || codePatternGateArmed || codeQualityGuardArmed || weeklyCleanupArmed || commercialNumericGateArmed || latexNormalized) {
        const assertionGate = assertionGateArmed
          ? applyOriginUngroundedAssertionGate(lastUserMessage, adoptedResult.text, false)
          : { replaced: false, text: adoptedResult.text };
        assertionGateReplaced = assertionGate.replaced;
        // The text the earlier gates leave for delivery, and whether
        // delivering it means flushing the buffered deltas in order
        // (no earlier gate rewrote the text) or emitting it once.
        let gatedText: string;
        let flushBuffered = false;
        if (assertionGate.replaced) {
          gatedText = assertionGate.text;
        } else if (auditGateArmed) {
          auditGateOutcome = applyOriginBusinessPlanningAuditGate({
            requestId,
            profile: answerQualityPolicy.businessPlanning,
            answerText: adoptedResult.text,
            requestText: lastUserMessage,
            fallbackText: intentInput,
            env,
            now: new Date(now()),
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          });
          gatedText = auditGateOutcome.answerText;
        } else {
          gatedText = adoptedResult.text;
          flushBuffered = true;
        }
        // Premise-records gate, stage 2: runs on the audit-gated text
        // (same relative order as the non-streaming router), so its
        // corrections and note ride the delivered text. When armed,
        // the text is emitted once below, never flushed from the
        // buffered deltas.
        if (premiseRecordsGateArmed) {
          const premiseRecordsGate = applyOriginBusinessPlanningPremiseRecordsGate({
            requestId,
            profile: answerQualityPolicy.businessPlanning,
            answerText: gatedText,
            requestText: lastUserMessage,
            env,
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          });
          gatedText = premiseRecordsGate.answerText;
          flushBuffered = false;
        }
        // DR-P09: strip unverified URLs from the text the earlier
        // gates decided to deliver, before the date and publication
        // gates see it — the same relative order as the non-streaming
        // router. A stripped answer is emitted once below, never
        // flushed from the buffered deltas.
        if (urlGateArmed) {
          const urlGate = stripUnverifiedAnswerUrls(gatedText, extractOriginAnswerUrls(lastUserMessage));
          if (urlGate.removedCount > 0) {
            gatedText = urlGate.text;
            flushBuffered = false;
            urlGateRemovedCount = urlGate.removedCount;
            console.info("[origin-chat] unverified answer URLs stripped (stream)", { requestId, removedCount: urlGate.removedCount });
          }
        }
        // Code pattern gate: detect pattern-2/3 shapes in the
        // text the earlier gates decided to deliver and append a
        // specific note (no rewriting since 2026-12-30) — the
        // same relative order as the non-streaming router. A
        // noted answer is emitted once below, never flushed from
        // the buffered deltas.
        if (codePatternGateArmed) {
          const codePatternGate = applyOriginCodePatternGate(gatedText);
          if (codePatternGate.repaired.length > 0 || codePatternGate.remaining.length > 0) {
            gatedText = codePatternGate.text;
            flushBuffered = false;
            console.info("[origin-chat] code pattern gate (stream)", { requestId, repaired: codePatternGate.repaired, remaining: codePatternGate.remaining });
          }
        }
        if (codeQualityGuardArmed) {
          // Buffered delivery only (this branch): disclose-mode
          // surviving P0 gets ONE silent bounded regeneration,
          // adopted only after guard re-check plus the
          // verified-adoption gate; any failure keeps the
          // safe-fail disclosure.
          const codeQualityGuard = await applyOriginCodeAnswerQualityGuardWithRegeneration(
            gatedText,
            env,
            async (instruction) => {
              const regeneration = await streamExecute(
                {
                  ...providerRequest,
                  messages: [
                    ...providerRequest.messages,
                    { role: "assistant", content: gatedText },
                    { role: "user", content: instruction },
                  ],
                },
                { onDelta: () => {} },
              );
              if (regeneration.actualCostUsd !== 0 || regeneration.usage.costUsd !== 0) {
                throw new OriginProviderError("PROVIDER_COST_UNVERIFIED", "無料実行の費用を確認できません。", 502, false);
              }
              return regeneration.text;
            },
            { originalCode: extractPromptOriginalCode(lastUserMessage) },
          );
          if (codeQualityGuard.violations.length > 0) {
            console.info("[origin-chat] code answer quality guard (stream)", { requestId, mode: codeQualityGuard.mode, violations: codeQualityGuard.violations, disclosed: codeQualityGuard.disclosed, action: codeQualityGuard.action, repaired: codeQualityGuard.repairedViolations, remaining: codeQualityGuard.remainingViolations, regenerated: codeQualityGuard.regenerated });
          }
          if (codeQualityGuard.text !== gatedText) {
            gatedText = codeQualityGuard.text;
            flushBuffered = false;
          }
        }
        // Weekly quality 2026-12-28 (major 2): same cleanup as the
        // non-streaming router, on the buffered text before release.
        {
          const weeklyCleanup = cleanWeeklyQualityAnswer({ requestText: lastUserMessage, answerText: gatedText });
          if (weeklyCleanup.removed.length > 0) {
            console.info("[origin-chat] weekly quality cleanup (stream)", { requestId, removed: weeklyCleanup.removed });
            gatedText = weeklyCleanup.text;
            flushBuffered = false;
          }
        }
        // Commercial numeric gate (§110 DR-P92): after weekly
        // cleanup, before the date gate — same relative order as
        // the non-streaming router. Only armed turns reach here
        // buffered; a changed answer is emitted once below.
        if (commercialNumericGateArmed) {
          const commercialNumericGate = applyOriginCommercialNumericGate(lastUserMessage, gatedText, { mode: resolveOriginCommercialNumericGateMode(env) });
          if (commercialNumericGate.removedCount > 0) {
            gatedText = commercialNumericGate.text;
            flushBuffered = false;
            console.info("[origin-chat] commercial numeric gate (stream)", { requestId, mode: commercialNumericGate.mode, removedCount: commercialNumericGate.removedCount, replaced: commercialNumericGate.replaced });
          }
        }
        // DR-P10: an adopted detail expansion is part of gatedText
        // (adoptedResult was merged before this branch), so the
        // buffered deltas — which hold only the pre-expansion text —
        // must not be flushed; the merged text is emitted once below.
        if (detailExpansionSuffix) flushBuffered = false;
        // Q17-01: a LaTeX-normalized text likewise must be emitted
        // once, never flushed from the raw buffered deltas.
        if (latexNormalized) flushBuffered = false;
        // Date/weekday verification runs on the text the earlier
        // gates decided to deliver (or on the raw answer when none of
        // them fired), before the publication gate sees it — the same
        // relative order as the non-streaming router, where the
        // publication gate scans the date-verified text. The gate's
        // answer text is emitted once by the delivery logic below
        // (never flushed from the buffered deltas), exactly as the
        // pre-merge branch delivered a date-gated answer.
        if (dateGateArmed) {
          dateGateOutcome = applyOriginDateWeekdayVerificationGate({
            requestId,
            answerText: gatedText,
            requestText: lastUserMessage,
            env,
            now: new Date(now()),
          });
          gatedText = dateGateOutcome.answerText;
          flushBuffered = false;
        }
        // General numeric consistency gate (DR-P20): runs on the
        // text the earlier gates decided to deliver, before the
        // publication gate sees it (the note carries no evidence
        // claim). A base-figure note means the text is emitted once
        // below, never flushed from the buffered deltas. Deck
        // requests stay out of scope, as for every other gate here.
        if (!deckRequested) {
          const generalNumericGate = applyOriginGeneralNumericConsistencyGate({
            requestId,
            requestText: lastUserMessage,
            answerText: gatedText,
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          });
          generalNumericGateApplied = true;
          if (generalNumericGate.answerText !== gatedText) {
            gatedText = generalNumericGate.answerText;
            flushBuffered = false;
          }
          // Prose quantitative claims (DR-P25, shadow): records
          // unsourced multiplier / percentage-change assertions in
          // the gated text. Log-only; never alters the text.
          logOriginProseQuantitativeClaimsShadow({
            requestId,
            requestText: lastUserMessage,
            answerText: gatedText,
          });
        }
        if (publicationGateArmed) {
          // Stage-2 enforcement runs on the exact text that would be
          // delivered: a firing gate replaces it with the tier-T4 hold
          // before anything is emitted; a passing answer is delivered
          // exactly as the earlier gates left it.
          publicationGateOutcome = applyOriginPublicationGate({
            requestId,
            answerText: gatedText,
            query: lastUserMessage,
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
            env,
          });
          publicationGateAnswerText = publicationGateOutcome.answerText;
          if (publicationGateOutcome.held && !refinementOfPreviousAnswer && !isOriginFollowUpToPreviousAnswer(messages) && !deckRequested) {
            // DR-P37 (coordinator adjudication 2026-12-03): before
            // the hold text is emitted, retry the question once
            // through the grounded research route; the research
            // answer replaces the hold only when it rests on
            // verified sources and passes the same publication
            // gate. Every other outcome emits the hold text exactly
            // as before. Nothing has been emitted yet on this
            // buffered path, so the substitution is invisible to
            // the stream's ordering.
            const retryOutcome = await attemptOriginGateHoldResearchRetry({
              requestId,
              query: lastUserMessage,
              language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
              env,
              research,
            });
            gateHoldResearchRetry = retryOutcome.record;
            if (retryOutcome.record.adopted && retryOutcome.answerText !== undefined && retryOutcome.gate) {
              publicationGateOutcome = retryOutcome.gate;
              publicationGateAnswerText = retryOutcome.answerText;
              emitDelta(retryOutcome.answerText);
            } else {
              emitDelta(publicationGateOutcome.answerText);
            }
          } else if (publicationGateOutcome.held) {
            emitDelta(publicationGateOutcome.answerText);
          } else if (flushBuffered) {
            for (const buffered of bufferedDeltas) emitDelta(buffered);
          } else {
            emitDelta(publicationGateOutcome.answerText);
          }
        } else {
          publicationGateAnswerText = gatedText;
          if (flushBuffered) {
            for (const buffered of bufferedDeltas) emitDelta(buffered);
          } else {
            emitDelta(gatedText);
          }
        }
      } else if (!deckRequested) {
        // Plain incremental streaming: the delivered body is the model
        // answer itself, already forwarded delta by delta above. A
        // DR-P10 detail expansion adopted after streaming is appended
        // as a final delta so the delivered body still equals
        // adoptedResult.text.
        if (detailExpansionSuffix) emitDelta(detailExpansionSuffix);
        publicationGateAnswerText = adoptedResult.text;
        // General numeric consistency gate (DR-P20): the unarmed
        // path — the answer streamed progressively, so a base-figure
        // disclosure note is appended as a final delta, exactly like
        // the detail expansion above, and the delivered-text record
        // below sees the noted text.
        const generalNumericGate = applyOriginGeneralNumericConsistencyGate({
          requestId,
          requestText: lastUserMessage,
          answerText: adoptedResult.text,
          language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
        });
        generalNumericGateApplied = true;
        if (generalNumericGate.answerText !== adoptedResult.text) {
          emitDelta(generalNumericGate.answerText.slice(adoptedResult.text.length));
          publicationGateAnswerText = generalNumericGate.answerText;
        }
      }
      if (!downstreamStarted) {
        throw new OriginProviderError("PROVIDER_INVALID_RESPONSE", "無料AIから有効な応答を取得できません。", 502, true);
      }
      // A truncated result (PKG-2) is a completed exchange with an incomplete
      // answer: the log records the fact so the measurement track (PKG-9) can
      // count truncation rates, and the completion event carries the flag so
      // the client keeps the displayed partial text and appends the explicit
      // incomplete notice instead of treating the answer as finished.
      // PR-3a: for a proposal-deck request, convert the finished answer into
      // a PPTX artifact deterministically (skeleton parse → build → self-check
      // → render; no extra model call, $0). On any failure no file is attached
      // and a short note rides as a final delta instead, so the user can tell
      // the file was not produced. The artifact payload matches the
      // Supervisor/parseOriginArtifacts contract verbatim and is added as the
      // last key of the completion event; non-deck completions stay
      // byte-identical to before. D-PR-6: this skeleton path runs only
      // when the deck-records kill switch is OFF; the records path
      // above already filled the same outcome fields when it is ON.
      if (deckRequested && !deckRecordsPlan) {
        // Numeric grounding (shadow, DOCUMENT_WAVE2 §4 unit 2): the
        // user-role messages of the served window are the material the
        // deck's numbers must trace back to (the DG-1 composition puts
        // the request and the materials in the user turns). The texts
        // are used inside this call only and never stored or logged;
        // detections ride the outcome as codes and never change
        // whether the file is created.
        const deckGroundingOptions = {
          numericGroundingSourceTexts: contextResult.window.messages
            .filter((message) => message.role === "user")
            .map((message) => message.content),
          referenceDate: new Date(now()),
          // Deck gates, stage 2 (DOCUMENT_WAVE2 §4 unit 4,
          // owner-approved 2026-11-30): each gate's mode is selected
          // by its own environment switch (default shadow).
          numericGroundingMode: resolveProposalDeckNumericGroundingMode(env),
          finishGateMode: resolveProposalDeckFinishGateMode(env),
        };
        let outcome = buildProposalDeckChatArtifact(adoptedResult.text, deckGroundingOptions);
        // Completion recovery (unit 3, S-6 shape): the draft was cut
        // off by the completion budget (finish_reason=length) and the
        // skeleton cannot be assembled. Exactly ONE continuation
        // generation runs — the non-streaming client's segment
        // continuation is the precedent, with the same instruction —
        // and the merged draft is assembled once more. The
        // continuation is never streamed to the client (its text is
        // a draft fragment, not an answer), and any failure leaves
        // the original outcome untouched.
        if (outcome.status !== "created" && adoptedResult.truncated === true) {
          deckContinuationOutcome = "failed";
          try {
            const continuation = await streamExecute(
              {
                ...providerRequest,
                messages: [
                  ...providerRequest.messages,
                  { role: "assistant", content: adoptedResult.text },
                  { role: "user", content: "直前の回答が出力上限で途切れました。途切れた箇所から最後まで不足部分だけを続けてください。" },
                ],
              },
              { onDelta: () => {} },
            );
            if (continuation.text.trim()) {
              const mergedOutcome = buildProposalDeckChatArtifact(
                mergeContinuation(adoptedResult.text, continuation.text),
                deckGroundingOptions,
              );
              if (mergedOutcome.status === "created") {
                outcome = mergedOutcome;
                deckContinuationOutcome = "recovered";
              }
            }
          } catch {
            // The original failure stands; the outcome field above
            // already records that the continuation did not recover it.
          }
        }
        if (outcome.status === "created") {
          deckArtifact = outcome.artifact;
          deckGroundingViolationCodes = outcome.numericGroundingViolationCodes;
          deckFinishGateViolationCodes = outcome.finishGateViolationCodes;
        } else {
          deckFailureCode = outcome.failureCode;
          deckViolationCodes = outcome.violationCodes;
          deckFailureShape = outcome.failureShape;
        }
      }
      // Numeric audit gate: when the delivered chat text is exactly the
      // model answer (no deck path replaced it and the assertion gate
      // did not rewrite it), a planning/marketing answer is re-checked
      // deterministically. In shadow mode (default) the outcome is only
      // logged — delivery is never altered by the audit. In enforce
      // mode the gate already ran in the buffered branch above and the
      // enforced text was emitted there, so this log-only hook is
      // skipped to avoid counting the same answer twice.
      if (!deckRecordsPlan && !deckRequested && !assertionGateReplaced && !auditGateArmed && !premiseRecordsGateArmed) {
        logOriginBusinessPlanningAuditShadow({ requestId, profile: answerQualityPolicy.businessPlanning, answerText: adoptedResult.text, requestText: lastUserMessage, fallbackText: intentInput, now: new Date(now()) });
        // Premise-records verification, wave 2 stage 0 (shadow): the
        // records-based counterpart of the audit above, sharing only
        // this connection point. Log-only — counts and codes, never
        // text — and the delivered stream is never altered by it.
        logOriginBusinessPlanningPremiseRecordsShadow({ requestId, profile: answerQualityPolicy.businessPlanning, answerText: adoptedResult.text, requestText: lastUserMessage });
      }
      // Publication gate, stage 1 shadow: scan the delivered direct
      // answer for evidence-required claim shapes and check its statute
      // names against the bundled e-Gov list. Log-only — kinds and
      // counts, never text — and the delivered stream above is never
      // altered by it. Runs on every non-deck direct answer (including
      // assertion-gate and audit-gate deliveries, whose final text is
      // what the user actually receives), so the shadow counts measure
      // the delivered surface, not the raw model output. In enforce
      // mode the gate already ran (and logged) in the buffered branch
      // above, so this hook is skipped to avoid counting the same
      // answer twice — the same treatment as the audit gate's hook.
      if (publicationGateAnswerText !== null && !deckRequested && publicationGateOutcome === null) {
        publicationGateShadowSummary = logOriginPublicationGateShadow({ requestId, answerText: publicationGateAnswerText });
      }
      // Date/weekday verification, log-only hook: when the enforce
      // gate in the buffered branch already processed this answer it
      // logged its own summary, so this detection runs only for
      // deliveries the gate did not touch (shadow mode generally, or
      // enforce mode on a question the arming heuristic left
      // streaming). Counts and codes only, never text; the delivered
      // stream above is never altered by it.
      if (publicationGateAnswerText !== null && !deckRequested && dateGateOutcome === null) {
        logOriginDateWeekdayVerificationShadow({
          requestId,
          answerText: publicationGateAnswerText,
          questionText: lastUserMessage,
          env,
          now: new Date(now()),
        });
      }
      // General numeric consistency, shadow record (DR-P20): the
      // gate in the delivery branches above already logged every
      // firing for the text it processed; this hook covers only
      // deliveries no branch gate-checked (and re-checks nothing).
      // TOTAL_PROSE_MISMATCH reaches the record through both paths
      // and never alters delivery anywhere.
      if (publicationGateAnswerText !== null && !deckRequested && !generalNumericGateApplied) {
        logOriginGeneralNumericConsistencyShadow({
          requestId,
          requestText: lastUserMessage,
          answerText: publicationGateAnswerText,
        });
      }
      // Answer verification (V-PR-3, shadow; design sections 3-5):
      // after every deterministic gate has settled the delivered
      // text, the OTHER production route cross-checks the answer and
      // the outcome is recorded — the structured log the runner emits
      // and the metadata block on the completion log and event below.
      // Shadow never changes the delivered stream: the delta events
      // above are exactly what mode off would have sent, and only the
      // completion event waits for the check. Targeting mirrors the
      // blocking router (V-PR-2): class A is a review-required answer
      // or one the publication gate fired on (the enforce outcome's
      // summary, or the shadow summary captured above); a gate-held
      // answer is not a target, and deck paths stay out of scope —
      // their delivered text is a deterministic rendering, not the
      // model answer. The runner never throws, so a broken check
      // degrades to a recorded not-run and the stream completes
      // exactly as before (fail open, design D5).
      let answerVerification: Record<string, unknown> | null = null;
      if (
        resolveOriginAnswerVerificationEffectiveMode(env) === "shadow" &&
        publicationGateAnswerText !== null &&
        !deckRequested &&
        !deckRecordsPlan
      ) {
        const publicationGateSummary = publicationGateOutcome
          ? publicationGateOutcome.summary
          : publicationGateShadowSummary;
        const publicationGateFired = publicationGateSummary !== null
          && (publicationGateFiringKinds(publicationGateSummary).length > 0
            || publicationGateSummary.counts["official-price"] > 0);
        const verificationTarget = classifyDirectAnswerVerificationTarget({
          reviewRequired: reviewDecision.required,
          publicationGateFired,
          publicationGateHeld: publicationGateOutcome?.held === true,
        });
        if (verificationTarget.targeted) {
          const verificationOutcome = await runOriginAnswerVerificationShadow({
            requestId,
            path: "direct",
            answerClass: verificationTarget.answerClass,
            question: lastUserMessage,
            answerText: publicationGateAnswerText,
            generationResult: adoptedResult,
            sourcePlan: providerRequest.plan,
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          }, { env, nowMs: now(), verify: options.answerVerification?.verify, readDailyNeuronsUsed: options.answerVerification?.readDailyNeuronsUsed });
          answerVerification = verificationOutcome.metadata;
        }
      }
      // Code equivalence verification (B-1, shadow;
      // CODE_CB7_CONFIRM_DIAGNOSIS_2026-11-27 sections 4.3/6): for a
      // review/rewrite answer, the OTHER production route compares
      // the delivered main replacement code against the original
      // the user supplied and the outcome is recorded — the
      // structured log the runner emits and the metadata block on
      // the completion log and event below. Shadow never changes
      // the delivered stream: the delta events above are exactly
      // what mode off would have sent, and only the completion
      // event waits for the check. Targeting mirrors the blocking
      // router: fenced original code, a review/rewrite operation,
      // and a fenced replacement; a gate-held answer and deck paths
      // stay out of scope. The runner never throws (fail open).
      let codeEquivalenceVerification: Record<string, unknown> | null = null;
      if (
        // The streaming router always runs the shadow stage: the
        // answer is already delivered when the check runs, so an
        // "enforce" configuration is recorded here exactly as
        // shadow is (the runner's stage label stays "shadow").
        // Enforcement lives only in the non-streaming router.
        resolveOriginCodeEquivalenceVerificationEffectiveMode(env) !== "off" && originVerificationBudgetAvailable(startedAt, now()) &&
        publicationGateAnswerText !== null &&
        !deckRequested &&
        !deckRecordsPlan
      ) {
        const codeEquivalenceTarget = classifyOriginCodeEquivalenceTarget({
          message: lastUserMessage,
          answerText: publicationGateAnswerText,
          publicationGateHeld: publicationGateOutcome?.held === true,
        });
        if (codeEquivalenceTarget.targeted) {
          const codeEquivalenceOutcome = await runOriginCodeEquivalenceVerificationShadow({
            requestId,
            message: lastUserMessage,
            answerText: publicationGateAnswerText,
            generationResult: adoptedResult,
            sourcePlan: providerRequest.plan,
          }, { env, nowMs: now(), verify: options.codeEquivalenceVerification?.verify });
          codeEquivalenceVerification = codeEquivalenceOutcome.metadata;
        }
      }
      // Intent premise guard (I5-PR1/PR2, shadow; design
      // INTENT_I5_DESIGN sections 3-4): the same deterministic
      // ledger checks as the blocking router — C-1 old-value reuse,
      // C-2 stable-fact applied value, C-4 fabricated-citation form
      // — over the delivered text. The I-1 measurement runner uses
      // this streaming path, so this wiring is what makes the guard
      // observable in R4. Shadow only logs and never alters the
      // text; on an armed turn (PR2) the stream above was buffered
      // before release, but the delivered bytes are exactly what
      // mode off would have sent. Gate-held answers and deck paths
      // stay out of scope, mirroring the verification block above.
      if (
        resolveOriginIntentPremiseGuardEffectiveMode(env) === "shadow" &&
        publicationGateAnswerText !== null &&
        publicationGateOutcome?.held !== true &&
        !deckRequested &&
        !deckRecordsPlan
      ) {
        runOriginIntentPremiseGuardShadow({
          requestId,
          messages,
          answerText: publicationGateAnswerText,
          nowMs: now(),
          ...(premiseGuardPlan ? { plan: premiseGuardPlan } : {}),
        });
      }
      console.info("[origin-chat] upstream stream completed", {
        requestId,
        durationMs: Math.max(0, now() - startedAt),
        // Stage timing (speed measurement 2026-11-16): first delivered
        // text, which route actually served, and how long each executed
        // route attempt took. Numbers and fixed codes only; no text.
        firstDeltaMs: firstDeltaAtMs === null ? null : Math.max(0, firstDeltaAtMs - startedAt),
        servedModel: adoptedResult.routingEvidence.servedModel,
        fallbackUsed: adoptedResult.routingEvidence.fallbackUsed,
        routeAttempts: (adoptedResult.attempts ?? []).map((attempt) => ({
          providerId: attempt.providerId,
          outcome: attempt.outcome,
          ...(attempt.durationMs !== undefined ? { durationMs: attempt.durationMs } : {}),
        })),
        modelId: planningResult.plan.modelId,
        costEvidenceStatus: "NOT_MEASURED",
        providerDeltaCount,
        truncated: adoptedResult.truncated === true,
        ...(assertionGateArmed ? { ungroundedAssertionGate: assertionGateReplaced ? "replaced" : "passed" } : {}),
        ...(urlGateArmed ? { unverifiedUrlGate: urlGateRemovedCount > 0 ? "stripped" : "passed", unverifiedUrlsRemoved: urlGateRemovedCount } : {}),
        ...(assertionGateReplaced ? { failClosedReasonCode: "GATE_REPLACED" } : {}),
        ...(auditGateOutcome ? { businessPlanningAuditMode: "enforce" as const, businessPlanningAuditFixedCount: auditGateOutcome.fixedCount, businessPlanningAuditNotedCodes: auditGateOutcome.notedCodes } : {}),
        ...(dateGateOutcome ? { dateWeekdayVerificationMode: "enforce" as const, dateWeekdayVerificationCorrectedCount: dateGateOutcome.summary?.correctedCount ?? 0 } : {}),
        ...(answerVerification ? { answerVerification } : {}),
        ...(codeEquivalenceVerification ? { codeEquivalenceVerification } : {}),
        ...(publicationGateOutcome ? { publicationGateMode: publicationGateOutcome.mode, publicationGateHeld: publicationGateOutcome.held, ...(publicationGateOutcome.landing ? { researchTier: publicationGateOutcome.landing.tier, researchOutcome: publicationGateOutcome.landing.outcome, researchAbstainReason: publicationGateOutcome.landing.abstainReason } : {}) } : {}),
        ...(gateHoldResearchRetry ? { publicationGateResearchRetry: gateHoldResearchRetry } : {}),
        proposalDeck: deckRequested ? (deckRecordsMetrics ? deckRecordsMetrics.finalForm : deckArtifact ? "created" : "failed") : "not-requested",
        ...(deckFailureCode ? { proposalDeckFailureCode: deckFailureCode } : {}),
        ...(deckViolationCodes ? { proposalDeckViolationCodes: deckViolationCodes } : {}),
        ...(deckFailureShape ? { proposalDeckFailureShape: deckFailureShape } : {}),
        ...(deckRecordsMetrics ? { proposalDeckRecords: deckRecordsMetrics } : {}),
        ...(deckGroundingViolationCodes ? { proposalDeckNumericGroundingCodes: deckGroundingViolationCodes } : {}),
        ...(deckFinishGateViolationCodes ? { proposalDeckFinishGateCodes: deckFinishGateViolationCodes } : {}),
        ...(deckContinuationOutcome ? { proposalDeckContinuation: deckContinuationOutcome } : {}),
      });
      if (deckRequested && !deckArtifact && !deckRecordsPlan) {
        res.write(`data: ${JSON.stringify({ type: "delta", text: PROPOSAL_DECK_FAILURE_NOTE })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({
        type: "complete",
        modelId: planningResult.plan.modelId,
        servedModel: adoptedResult.routingEvidence.servedModel,
        costEvidenceStatus: "NOT_MEASURED",
        fallbackUsed: adoptedResult.routingEvidence.fallbackUsed,
        ...(adoptedResult.truncated === true && deckContinuationOutcome !== "recovered" && !assertionGateReplaced && publicationGateOutcome?.held !== true && gateHoldResearchRetry?.adopted !== true ? { truncated: true } : {}),
        ...(deckArtifact ? { artifacts: [deckArtifact] } : {}),
        ...(answerVerification ? { answerVerification } : {}),
        ...(codeEquivalenceVerification ? { codeEquivalenceVerification } : {}),
      })}\n\n`);
      res.end("data: [DONE]\n\n");
      return;
    } catch (error) {
      const safeError = error instanceof OriginProviderError
        ? error
        : new OriginProviderError("PROVIDER_INTERNAL_ERROR", "無料AIとの通信に失敗しました。", 503, true);
      console.warn("[origin-chat] upstream stream failed", {
        requestId,
        durationMs: Math.max(0, now() - startedAt),
        firstDeltaMs: firstDeltaAtMs === null ? null : Math.max(0, firstDeltaAtMs - startedAt),
        code: safeError.code,
        status: safeError.status,
        retryable: safeError.retryable,
        diagnostic: JSON.stringify(buildOriginProviderFailureDiagnostic(safeError)),
        downstreamStarted,
        providerDeltaCount,
      });
      if (!downstreamStarted && !res.headersSent) return sendSafeProviderFailure(res, safeError, requestId);
      res.end(`data: ${JSON.stringify({ type: "error" })}\n\n`);
      return;
    }
  });

  return router;
}
