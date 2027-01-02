import { randomUUID } from "node:crypto";
import { Router } from "express";
import { rateLimit, type AugmentedRequest } from "express-rate-limit";
import { createOriginAnswerEnvelope, type OriginAnswerEnvelope, type OriginAnswerEvidenceItem, type OriginAnswerRichOutput, type OriginAnswerVerificationStatus } from "../lib/orchestration/OriginAnswerEnvelope.js";
import { extractProvidedOriginEvidence } from "../lib/orchestration/OriginAnswerEvidence.js";
import { removeDanglingOriginCitationFragments } from "../lib/orchestration/OriginClaimCitation.js";
import { enterAlterEgoMode, getAlterEgoPersonaId, isAlterEgoMode } from "../lib/orchestration/alterEgoRequestStore.js";
import { DEFAULT_ORIGIN_CONTEXT_POLICY, minimizeOriginContext, type OriginContextPolicy } from "../lib/orchestration/OriginContextPolicy.js";
import { buildOriginCloudflareRoutePlan, buildOriginExecutionPlan, ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID, ORIGIN_GROQ_FREE_PROVIDER_ID, type OriginExecutionPlan } from "../lib/orchestration/OriginExecutionPolicy.js";
import type { OriginFreeModelEvidence } from "../lib/orchestration/OriginFreeModelCatalog.js";
import { decideOriginReviewForMessage } from "../lib/orchestration/OriginReviewPolicy.js";
import { voiceConversationTurnSuffix } from "../voice/voiceConversationTurn.js";
import { classifyOriginRequestIntent, originIntentInputFromContext, type OriginRequestIntent } from "../lib/orchestration/OriginRequestIntent.js";
import { buildOriginAgentWorkPlan, type OriginAgentWorkPlan } from "../lib/orchestration/OriginAgentWorkPlan.js";
import { createOriginCapabilityGuide, isOriginCapabilityQuestion } from "../lib/orchestration/OriginCapabilityGuide.js";
import { originAnswerQualityInstruction, resolveOriginAnswerQualityPolicy } from "../lib/orchestration/OriginAnswerQualityPolicy.js";
import { applyOriginBusinessPlanningAuditGate, applyOriginGeneralNumericConsistencyGate, logOriginProseQuantitativeClaimsShadow } from "../lib/orchestration/OriginBusinessPlanningAudit.js";
import { applyOriginBusinessPlanningPremiseRecordsGate } from "../lib/orchestration/OriginBusinessPlanningPremiseRecords.js";
import { logOriginNumericPresentationShadow } from "../lib/orchestration/OriginNumericPresentationCheck.js";
import { logOriginNumericLedgerShadow } from "../lib/orchestration/OriginNumericLedgerCheck.js";
import { logOriginPremiseExaminationShadow } from "../lib/orchestration/OriginPremiseExaminationCheck.js";
import { normalizeLatexToPlainText } from "../lib/orchestration/OriginLatexPlainText.js";
import { applyOriginPublicationGate, publicationGateFiringKinds, type OriginPublicationGateOutcome } from "../lib/orchestration/OriginPublicationGate.js";
import type { OriginCapability } from "../lib/orchestration/OriginCapabilityRouter.js";
import { applyOriginDateWeekdayVerificationGate } from "../lib/orchestration/OriginDateWeekdayVerification.js";
import { resolveOriginAgentWorkPlan, type OriginResolvedWorkPlan } from "../lib/orchestration/OriginServiceRegistry.js";
import { generateOriginSupervisorArtifactsV2, ORIGIN_SUPERVISOR_VERSION_V2 } from "../lib/orchestration/OriginSupervisorV2.js";
import { buildOriginProviderFailureDiagnostic, measureOriginProviderRequestChars, originDetailExpansionRequired, originExplicitBrevityRequested, originExplicitDetailRequested, OriginProviderError, summarizeOriginProviderAttempts, type OriginProviderAttemptDiagnostic, type OriginProviderExecutionRequest, type OriginProviderExecutionResult } from "./originProviderClient.js";
import { assertOriginZeroCostExecutionResultWithFailover, executeOriginProviderWithFailover, executeOriginSynthesisWithFailover, originVerificationBudgetAvailable, type OriginProviderFailoverOptions } from "./originProviderFailover.js";
import { ORIGIN_CLOUDFLARE_FREE_MODEL } from "../lib/orchestration/OriginCloudflareFreeModelCatalog.js";
import { ORIGIN_GROQ_FREE_MODEL_ID } from "../lib/orchestration/OriginGroqFreeModelCatalog.js";
import { assertGroundedResearchRecordsZeroCost, createGroundedResearchRecordsRetryExecutorWithDetail, createGroundedResearchSynthesisProviderRetryExecutor, type GroundedResearchSynthesisProviderRetryExecutor, type GroundedResearchSynthesisProviderRetryOutcome } from "./originRecordsRetryRoute.js";
import { researchCurrentInformation, type OriginResearchResult, type OriginResearchSource } from "./originResearchSource.js";
import {
  createDefaultOriginResearchExecutor,
  fetchOriginWeatherAnswer,
  type OriginSearchGroundingDeps,
} from "../search/originSearchGrounding.js";
import {
  buildOriginDeterministicDateAnswer,
  parseOriginDeterministicDateQuestion,
} from "../search/originDeterministicDateAnswer.js";
import {
  buildOriginDeterministicCalculationAnswer,
  parseOriginDeterministicCalculationQuestion,
} from "../search/originDeterministicCalculationAnswer.js";
import {
  buildOriginDeterministicNumericAnswer,
  parseOriginDeterministicNumericQuestion,
} from "../search/originDeterministicNumericAnswer.js";
import {
  buildOriginDeterministicFinanceProbabilityAnswer,
  parseOriginDeterministicFinanceProbabilityQuestion,
} from "../search/originDeterministicFinanceProbabilityAnswer.js";
import {
  originStableFactShadowRecord,
  resolveOriginStableFactAnswer,
  resolveOriginStableFactTableMode,
  verifyOriginStableFactAnswer,
} from "../search/originStableFacts.js";
import {
  buildOriginDeterministicDateArithmeticAnswer,
  parseOriginDeterministicDateArithmeticQuestion,
} from "../search/originDeterministicDateArithmetic.js";
import {
  buildOriginEntityGateUnconfirmedAnswer,
  detectOriginEntityAttributeQuestion,
  resolveOriginEntityExistence,
  resolveOriginEntityGateMode,
  type OriginEntityDetection,
  type OriginEntityResolution,
} from "../search/originEntityGate.js";
import { buildGroundedResearchPartialAnswer, buildGroundedResearchReport } from "../research/groundedResearchV11.js";
import { tryGroundedResearchReconstruction } from "../research/groundedResearchReconstruction.js";
import { buildRankOrderAbstention, isRankOrderQuestion, rankAnswerHasRankForm } from "../research/groundedResearchRankList.js";
import { tryDeterministicCalculationFallback } from "../research/groundedDeterministicCalculation.js";
import {
  buildGroundedResearchAbstainAnswer,
  ensureGroundedResearchTerminalBody,
  researchAbstainReasonForResearchResult,
  researchLandingForAbstain,
  researchLandingForAdopted,
  researchLandingForPartialAnswer,
  type OriginResearchLanding,
} from "../research/groundedResearchOutcome.js";
import { adoptGroundedResearchSynthesis, buildGroundedResearchSynthesisInstruction, buildGroundedResearchSynthesisPrompt, diagnoseGroundedResearchSynthesisUnits, executeGroundedResearchSynthesisWithRetry, isGroundedResearchSynthesisRetryEnabled, type QuoteFirstAdoptionContext } from "../research/groundedResearchSynthesisV12.js";
import { buildQuoteFirstContractInstruction, buildQuoteFirstRegistry, buildQuoteFirstRegistrySection, describeQuoteFirstEngagement, resolveQuoteFirstMode } from "../research/groundedResearchQuoteFirst.js";
import { buildGroundedResearchEvidenceCards } from "../research/groundedResearchEvidenceCards.js";
import { classifyDirectAnswerVerificationTarget, classifyResearchAnswerVerificationTarget, resolveOriginAnswerVerificationEffectiveMode, runOriginAnswerVerificationShadow, verifyOriginAnswerCrossRoute, type OriginAnswerVerificationDailyUsageReader, type OriginAnswerVerificationSource } from "./originAnswerVerification.js";
import { buildOriginCodeEquivalenceCorrectionMessage, classifyOriginCodeEquivalenceTarget, resolveOriginCodeEquivalenceVerificationEffectiveMode, runOriginCodeEquivalenceVerificationShadow, verifyOriginCodeEquivalenceCrossRoute } from "./originCodeEquivalenceVerification.js";
import { planOriginPremiseGuard, resolveOriginIntentPremiseGuardEffectiveMode, runOriginIntentPremiseGuardShadow } from "./originIntentPremiseGuard.js";
import { executeGroundedResearchRecordsSynthesis, isGroundedResearchRecordsEnabled } from "../research/groundedResearchRecordsV13.js";
import { logRecoveryValueVoteShadow, resolveRecoveryValueVoteMode } from "../research/groundedResearchValueExtraction.js";
import { verifyOriginAnswerClaimsAgainstFacts } from "../research/originFactClaimVerification.js";
import { verifyOriginAnswerNames } from "../research/originFactNameVerification.js";
import { arbitrateOriginLedgerForAnswer } from "../research/originFactLedgerArbitration.js";
import {
  classifyOriginSearchQuestion,
  extractOriginUnnamedEnumeration,
  isOriginComparisonRequest,
  type OriginSearchQuestionType,
} from "../search/originSearchClassifier.js";
import { comparisonGenreTerms, comparisonKnownExternalCompanies, resolveComparisonSessionGenre } from "../search/originComparisonRegistry.js";
import {
  extractComparisonGenre,
  extractNamedComparisonEntities,
} from "../search/originComparisonDiscovery.js";
import { buildComparisonRows, createComparisonBuildDiagnostics, renderComparisonFailureNote, renderComparisonTableAnswer, sanitizeComparisonRowsForDelivery, validateComparisonTableDelivery, verifiedComparisonSources } from "../research/originComparisonTable.js";
import { comparisonCatalogForCompanies, comparisonCatalogForGenre } from "../research/originComparisonCatalog.js";
import { resolveRecoveryTemplateFallbackMode, tryRecoveryTemplateFallback, type RecoveryTemplateFallbackResult } from "../research/groundedResearchTemplateFallback.js";
import { evaluateSynthesisTriageShadow, resolveSynthesisTriageShadowEnabled, type SynthesisTriageShadowRecord } from "../research/groundedResearchSynthesisTriageShadow.js";
import { logResearchDirectAnswerShadow, resolveResearchDirectAnswerMode, tryResearchDirectAnswer } from "../research/groundedResearchDirectAnswer.js";
import {
  analyzeRefusalLikeOutput,
  buildNonexistenceConditionalAnswer,
  buildProcedureConditionalAnswer,
  buildUndeterminedFutureAnswer,
  classifyRefusalForbiddenCategory,
  detectNamedEntity,
  detectUndeterminedFutureQuestion,
  resolveRecoveryRefusalValidationMode,
  RECOVERY_REFUSAL_RETRY_INSTRUCTION,
} from "../research/groundedResearchRefusalValidation.js";
import { applyOriginUngroundedAssertionGate, extractOriginAnswerUrls, originChatSystemInstruction, originCloudflareRouteSystemInstruction, originCurrentDateInstruction, originDetailExpansionInstruction, originDetailLengthInstruction, originGroqRouteSystemInstruction, requiresOriginGroundedResearchRouted, stripUnverifiedAnswerUrls } from "./originChatResponsePolicy.js";
import { applyOriginCodePatternGate } from "./originCodeDataEquivalence.js";
import { applyOriginCommercialNumericGate, resolveOriginCommercialNumericGateMode } from "./originCommercialNumericGate.js";
import { applyOriginCodeAnswerQualityGuardWithRegeneration } from "./originCodeGuardRepairPlan.js";
import { cleanWeeklyQualityAnswer } from "./originWeeklyQuality.js";
import { executeOriginCloudflareProvider } from "./originCloudflareProviderClient.js";
import { getOriginCapacityLedgerSnapshot } from "./originProviderCapacityLedger.js";
import { resolveOriginSplitReviewMode, tryOriginSplitReview } from "./originSplitReviewWiring.js";
import { rasterProviderRuntimeStatusV15 } from "../creative/rasterProviderRegistryV15.js";
import { hasOriginWeatherLocation, isOriginFollowUpToPreviousAnswer, isOriginWeatherRequest, isRefinementOfPreviousAnswer, originClientPolicy, parseOriginLocationContext, parseOriginLocationFailure, screenConversationForSend, type OriginChatBody, validateOriginChatMessages } from "./originChatValidation.js";
import { buildOriginDirectionsAnswer, buildOriginLocationAwareResearchQuery, isOriginCurrentLocationDependent, parseOriginDirectionsQuestion } from "../location/originDirections.js";
import { originLocationFailureMessage } from "../location/originLocation.js";

export type OriginChatExecutor = (request: OriginProviderExecutionRequest) => Promise<OriginProviderExecutionResult>;
export type OriginResearchExecutor = (query: string) => Promise<OriginResearchResult>;
export type OriginResearchSynthesisExecutor = (request: OriginProviderExecutionRequest, failoverOptions?: OriginProviderFailoverOptions) => Promise<OriginProviderExecutionResult>;

/**
 * Research-latency design (2026-11-30, coordinator-approved): the
 * grounded research stage runs against ONE hard deadline of 35
 * seconds, allocated to the stages as "never start a stage without
 * its budget left": retrieval 8s, synthesis first attempt 12s, the
 * validation retry starts only with at least 10s left and runs at
 * most 8s, and a 5s reserve for validation + assembly is always
 * kept. When time runs out with sources gathered but no adopted
 * synthesis, the landing is the standing sources floor with the
 * deadline note prepended — an unverified synthesis is never
 * released because of the deadline.
 */
export const ORIGIN_RESEARCH_DEADLINE_MS = 35_000;
export const ORIGIN_RESEARCH_RETRIEVAL_BUDGET_MS = 8_000;
/**
 * Comparison questions run the per-company main route (register
 * §100 follow-up): one aggregate search plus one search per
 * discovered company in parallel. Their retrieval budget widens
 * to ~14s — comparison intent only; every other question type
 * keeps the 8s budget and the 35s total is unchanged.
 */
export const ORIGIN_RESEARCH_COMPARISON_RETRIEVAL_BUDGET_MS = 14_000;
export const ORIGIN_RESEARCH_SYNTHESIS_BUDGET_MS = 12_000;
/**
 * Fallback total window for one synthesis dispatch once Groq has
 * proven unavailable (2026-12-05, §94 DR-P77): the 2026-12-05 ×10
 * re-measurement showed Groq rate-limited for the whole window
 * while Cloudflare needed more than the 12s slice, so the
 * synthesis total window widens from 12s to 25s — but ONLY on
 * that fall-through. The executor caps it by remaining − reserve
 * exactly like the 12s window, so the dispatch can end no later
 * than 30s into the research window (retrieval 8s + 25s window
 * is 33s worst case, inside the 35s deadline with the 5s reserve
 * kept). A Groq success never consumes the extra time: the
 * dispatch returns as soon as Groq answers, so the widened
 * window only ever extends a wait that already failed fast.
 */
export const ORIGIN_RESEARCH_SYNTHESIS_FALLBACK_BUDGET_MS = 25_000;
export const ORIGIN_RESEARCH_RETRY_BUDGET_MS = 8_000;
export const ORIGIN_RESEARCH_RETRY_MIN_REMAINING_MS = 10_000;
export const ORIGIN_RESEARCH_RESERVE_MS = 5_000;
export const ORIGIN_RESEARCH_DEADLINE_NOTE_JA = "時間内にまとめきれなかったため、集まった出典をそのままお渡しします";
export const ORIGIN_RESEARCH_DEADLINE_NOTE_EN = "The answer could not be put together in time, so the sources gathered are shown as they are.";

/**
 * Races the retrieval stage against its budget slice. On a budget
 * win the outcome is "timeout" and the caller lands on the deadline
 * path; the abandoned promise keeps running in the background (its
 * late settlement is always handled) — the research executor's own
 * per-fetch timeouts bound that tail, and the router never waits
 * for it.
 */
export async function raceOriginResearchRetrieval(
  promise: Promise<OriginResearchResult>,
  budgetMs: number,
): Promise<{ kind: "result"; result: OriginResearchResult } | { kind: "error" } | { kind: "timeout" }> {
  if (!(budgetMs > 0)) {
    promise.catch(() => undefined);
    return { kind: "timeout" };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        (result): { kind: "result"; result: OriginResearchResult } => ({ kind: "result", result }),
        (): { kind: "error" } => ({ kind: "error" }),
      ),
      new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), budgetMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
export interface OriginChatRouterOptions { env?: NodeJS.ProcessEnv; execute?: OriginChatExecutor; research?: OriginResearchExecutor; researchSynthesis?: OriginResearchSynthesisExecutor | null; researchSynthesisProviderRetry?: GroundedResearchSynthesisProviderRetryExecutor; now?: () => number; catalogNow?: () => number; freeModelCatalog?: readonly OriginFreeModelEvidence[]; contextPolicy?: OriginContextPolicy; createRequestId?: () => string; searchGrounding?: OriginSearchGroundingDeps; answerVerification?: { verify?: typeof verifyOriginAnswerCrossRoute; readDailyNeuronsUsed?: OriginAnswerVerificationDailyUsageReader }; codeEquivalenceVerification?: { verify?: typeof verifyOriginCodeEquivalenceCrossRoute }; entityGate?: { resolveExistence?: (detection: OriginEntityDetection) => Promise<OriginEntityResolution> }; }
const MAX_PROVIDER_ATTEMPT_TIMEOUT_MS = 52_000;
/** Honest executed-route count: 1 unless the failover dispatcher actually executed a second verified free route. */
function providerAttemptCount(result: OriginProviderExecutionResult): number { return result.attempts?.length ?? 1; }
function systemInstruction(intent?: OriginRequestIntent, workPlan?: OriginAgentWorkPlan, resolvedPlan?: OriginResolvedWorkPlan, answerQualityInstruction?: string): string {
  return originChatSystemInstruction(intent, workPlan, resolvedPlan, answerQualityInstruction);
}
function applicationRouting(requestId: string, reason: string, verificationStatus: OriginAnswerVerificationStatus = "not-required") { return { model: "ORIGIN アプリ内処理", reason, score: null, timeMs: 0, cost: 0, actualCostUsd: 0, estimatedCostUsd: 0, costEvidenceStatus: "NOT_MEASURED", freeOnly: true, traceId: requestId, verificationStatus }; }
function requiresGroundedResearch(message: string, env?: NodeJS.ProcessEnv): boolean { return requiresOriginGroundedResearchRouted(message, { env }); }

/** The only sources an answer may cite: HTTPS, no URL credentials, bounded count. */
function safeOriginResearchSources(sources: readonly OriginResearchSource[]): OriginResearchSource[] {
  return sources.filter((source) => {
    try {
      const url = new URL(source.url);
      return url.protocol === "https:" && !url.username && !url.password;
    } catch {
      return false;
    }
  }).slice(0, 8);
}

/** Maps research sources to the verification module's digest shape (title, domain, retrieval date, the excerpt actually used). */
function answerVerificationSources(sources: readonly OriginResearchSource[]): OriginAnswerVerificationSource[] {
  return sources.map((source) => {
    let domain = source.domain ?? "";
    if (!domain) {
      try { domain = new URL(source.url).hostname; } catch { domain = ""; }
    }
    return { title: source.title, domain, retrievedAt: source.retrievedAt, excerpt: source.excerpt };
  });
}

function groundedResearchAnswer(
  query: string,
  result: OriginResearchResult,
  options?: {
    /** Session-genre interpretation stated at the head of a
     * comparison answer whose genre was inherited from the
     * session (second design §4). */
    interpretationNote?: string;
  },
) {
  const isEnglish = !/[ぁ-んァ-ヶ一-龠]/.test(query);
  const safeSources = safeOriginResearchSources(result.sources);
  if (!result.ok || safeSources.length === 0) {
    const groundingFailure = result.groundingFailure;
    // Tier T4 (N-1, CONSULT_ADOPTION_DESIGN_2026-11-17 §1.4): the hold
    // body is no longer a fixed template — it states what was searched,
    // that nothing could be confirmed, and the concrete reason for this
    // request (no sources found / none fresh enough / retrieval failed
    // / monthly cap), in plain language with no internal vocabulary.
    const abstainReason = researchAbstainReasonForResearchResult(result);
    const content = buildGroundedResearchAbstainAnswer({
      query,
      language: isEnglish ? "en" : "ja",
      reason: abstainReason,
    });
    const reason = groundingFailure
      ? (isEnglish
        ? `Search grounding could not verify reliable sources (${groundingFailure}).`
        : `検索グラウンディングで信頼できる裏付けを確認できませんでした（${groundingFailure}）。`)
      : isEnglish
        ? "Grounded Research could not retrieve usable public evidence."
        : "Grounded Researchで確認可能な公開情報を取得できませんでした。";
    const groundingLimitation = groundingFailure === "no-fresh-sources"
      ? (isEnglish ? "Sources were retrieved, but every one was older than the freshness limit for this question type." : "情報を取得できましたが、いずれもこの質問種別の鮮度条件より古く、裏付けとして使えませんでした。")
      : groundingFailure === "monthly-cap-reached"
        ? (isEnglish ? "The monthly free-search budget for this month has been reached, so no search was executed." : "今月の検索予算（無料枠に対する自前上限）に達したため、検索を実行しませんでした。")
        : null;
    return {
      content,
      language: isEnglish ? "en" as const : "ja" as const,
      reason,
      evidence: [],
      limitations: [groundingLimitation ?? (isEnglish ? "No current public source was verified for this request." : "この依頼について、現在の公開情報源を確認できていません。")],
      nextActions: [isEnglish ? "Try again later or provide a public source to analyze." : "時間をおいて再実行するか、確認したい公開情報源を提示してください。"],
      sourceCount: 0,
      provider: result.searchProvider,
      conflicts: 0,
      sources: safeSources,
      conflictDetails: [],
      // Ladder landing (N-1 §1.2): tier T4, outcome ABSTAIN, with the
      // abstain reason carried as metadata for routing and logs.
      landing: researchLandingForAbstain(abstainReason),
    };
  }

  const grounded = buildGroundedResearchReport(query, safeSources);
  const sources = safeSources;
  // Fallback presentation (PKG-9 search-dump defect): this content is the
  // answer body only when the AI synthesis stage did not produce an
  // adoptable answer (provider failure, citation-validation failure, plan
  // unavailable, or synthesis disabled). It must never paste retrieved
  // page text into the answer: for number-critical question types the
  // excerpts are full extracted pages, navigation and advertising
  // boilerplate included, and presenting them verbatim made the search
  // results themselves pose as the answer (chat 100-question inspection
  // batch 1, A-02 / B-01 / B-05).
  // Synthesis-hygiene shape: the fallback states plainly that no
  // summarized answer is available, then shows the confirmed scope as
  // one card per source (id, domain, linked title, and a short quote
  // on the top three). The internal cross-check breakdown (照合メモ)
  // never appears in the user-facing body — it stays in logs and
  // routing metadata.
  // R-1 revision (RESEARCH_FLOOR_DESIGN_2026-11-17 §3): each of the
  // top sources also carries the source's excerpt as a bounded,
  // neutralized verbatim quote on its card, so the answer's core
  // reaches the user even when synthesis never ran. The quote is
  // never presented as a confirmed fact and the lead still directs
  // the user to the sources for details; the PKG-9 concern above is
  // addressed by the card form, the 120-char bound, and the
  // neutralization in buildGroundedResearchPartialAnswer, not by
  // pasting raw page text as the answer.
  // N-2b (N2_N5_IMPLEMENTATION_DESIGN_2026-11-17 §1.4): the quote is
  // the source's evidence-card claim sentences, selected against this
  // query, so the query is threaded through here.
  // Comparison main route (register §100 follow-up, adopted
  // design §4): when the grounding ran the per-company route, the
  // deterministic comparison table is the standing content. It is
  // built from the same adopted evidence BEFORE any synthesis
  // runs — every cell a verbatim cited substring, so it passes
  // the citation gate by construction — and it replaces the
  // sources-only partial answer for this shape. An adopted
  // synthesis downstream still supersedes it.
  const comparisonTableSources = sources.slice(0, 10).map((source, index) => ({
    id: `S${index + 1}`,
    title: source.title,
    url: source.url,
    excerpt: source.excerpt,
  }));
  // Eighth design: the service catalog's verified records are
  // appended as their own sources (V-ids) so the builder can
  // fill cells from them first and the renderer can cite them.
  const comparisonCatalog = result.comparison
    ? comparisonCatalogForGenre(result.comparison.genre ?? "")
      // Ninth design: fall back to WHO is being compared —
      // an outcome with an empty genre (named questions
      // before the grounding carried the registry genre)
      // must still activate the verified layer.
      ?? comparisonCatalogForCompanies(result.comparison.entities.map((entity) => entity.name))
    : undefined;
  if (result.comparison && comparisonCatalog) {
    comparisonTableSources.push(...verifiedComparisonSources(
      result.comparison.entities.map((entity) => ({ name: entity.name, key: entity.key })),
      comparisonCatalog,
    ));
  }
  // Comparison table stages (ChatGPT diagnosis §6-④⑤⑦⑧,
  // register §100 production re-measurement 2026-12-07): the
  // fee extraction, the determined table, the cited source
  // list, and the final display gate are each recorded, with
  // the failure stage and reason when the gate fails. The gate
  // is the most important item: a table that cites no source,
  // cites an unknown source, repeats a company, breaks the
  // verbatim rule, or carries no confirmed fact at all is not
  // delivered as a completed comparison — the partial answer
  // is used instead. An honest "no statement" price cell is
  // not a failure.
  const comparisonDiagnostics = result.comparison ? createComparisonBuildDiagnostics() : null;
  const allComparisonRows = result.comparison
    ? buildComparisonRows(
      result.comparison.entities.map((entity) => ({
        name: entity.name,
        key: entity.key,
        dedicatedSourceIds: (result.comparison?.entitySourceUrls[entity.key] ?? [])
          .map((url) => comparisonTableSources.find((source) => source.url === url)?.id)
          .filter((id): id is string => typeof id === "string"),
        // Classification provenance, keyed by source id for the
        // table's binding judgment (fourth design 2026-12-08).
        ...((result.comparison?.entityDedicatedOrigins?.[entity.key]
          ? {
            dedicatedSourceOrigins: Object.fromEntries(
              Object.entries(result.comparison.entityDedicatedOrigins[entity.key]).map(([url, origin]) => [
                comparisonTableSources.find((source) => source.url === url)?.id ?? url,
                origin,
              ]),
            ),
          }
          : {})),
        aliases: entity.aliases ?? [],
        ...(entity.contestedAliases ? { contestedAliases: entity.contestedAliases } : {}),
        officialDomains: entity.officialDomains ?? [],
      })),
      comparisonTableSources,
      {
        genreTerms: comparisonGenreTerms(result.comparison.genre ?? ""),
        knownOtherCompanies: comparisonKnownExternalCompanies(result.comparison.genre ?? ""),
        ...(comparisonDiagnostics ? { diagnostics: comparisonDiagnostics } : {}),
        ...(comparisonCatalog ? { catalog: comparisonCatalog } : {}),
      },
    )
    : [];
  // Row completeness (second design §3): only complete rows are
  // Eighth design (partial success): the unit of success is
  // the CELL, not the table. Every company keeps its row; a
  // cell is either a grounded value or a stated "not
  // confirmed" with its reason code. The gate judges the rows
  // as they stand — one valued cell is enough to deliver the
  // table — and the source-list fallback remains only for the
  // case where nothing at all could be confirmed, annotated
  // with the stage that failed per company. (This replaces
  // the fifth design's complete-rows-only partition and the
  // named-companies shortfall answer.)
  // Cell-level sanitation (eighth design, production-log
  // confirmation 2026-12-09): one malformed cell no longer
  // drops the whole table at the gate — the failing cell is
  // voided to its missing-reason statement and the rest of
  // the table stands. The gate below judges the sanitized
  // rows and still fails the delivery when nothing at all
  // could be confirmed.
  const comparisonSanitized = result.comparison
    ? sanitizeComparisonRowsForDelivery(allComparisonRows, comparisonTableSources)
    : { rows: allComparisonRows, voided: [] as const };
  const comparisonRows = comparisonSanitized.rows;
  const comparisonGate = result.comparison
    ? validateComparisonTableDelivery(comparisonRows, comparisonTableSources)
    : null;
  if (result.comparison) {
    console.info("[origin-chat] comparison fee extraction", {
      rows: allComparisonRows.map((row) => ({
        name: row.name,
        priceKind: row.priceKind,
        price: row.price?.text ?? null,
        feature: row.feature?.text ?? null,
        sourceId: row.price?.sourceId ?? row.feature?.sourceId ?? null,
      })),
    });
    console.info("[origin-chat] comparison table determined", {
      rows: comparisonRows.length,
      names: comparisonRows.map((row) => row.name),
      citedIds: [...new Set(comparisonRows.flatMap((row) => [row.price?.sourceId, row.feature?.sourceId].filter((id): id is string => typeof id === "string")))],
      nonePriceRows: allComparisonRows.filter((row) => row.priceKind === "none").length,
    });
    console.info("[origin-chat] comparison sources", {
      sources: comparisonTableSources
        .filter((source) => comparisonRows.some((row) => row.price?.sourceId === source.id || row.feature?.sourceId === source.id))
        .map((source) => ({ id: source.id, url: source.url })),
    });
    console.info("[origin-chat] comparison final gate", {
      ok: comparisonGate?.ok ?? false,
      reason: comparisonGate?.reason ?? "no-comparison",
      fallback: comparisonGate?.ok ? "none" : "partial-answer",
    });
    // Stage outcomes (eighth design): sources → bound units →
    // cells, with each company's cell outcome and the
    // rejection tallies — the log alone now tells "parts never
    // formed" apart from "the gate dropped the table".
    if (comparisonDiagnostics) {
      console.info("[origin-chat] comparison stages", {
        stages: comparisonDiagnostics.stageCounts,
        cellOutcomes: comparisonDiagnostics.cellOutcomes,
        ...(comparisonSanitized.voided.length > 0 ? { voidedCells: comparisonSanitized.voided } : {}),
      });
      console.info("[origin-chat] comparison cell rejections", comparisonDiagnostics);
    }
    if (result.comparison.featureFallbackOutcomes || result.comparison.priceFallbackOutcomes) {
      console.info("[origin-chat] comparison evidence fallbacks", {
        feature: result.comparison.featureFallbackOutcomes ?? null,
        price: result.comparison.priceFallbackOutcomes ?? null,
      });
    }
  }
  const comparisonContent = result.comparison && comparisonGate?.ok
    ? renderComparisonTableAnswer(
      comparisonRows,
      comparisonTableSources,
      isEnglish ? "en" : "ja",
    )
    : "";
  // An inherited session genre is stated at the head of the
  // answer (second design §4): the reader sees the interpretation
  // the comparison was made under.
  const deliveredComparisonContent = comparisonContent && options?.interpretationNote
    ? `${options.interpretationNote}\n\n${comparisonContent}`
    : comparisonContent;
  const partialAnswer = buildGroundedResearchPartialAnswer(sources, isEnglish ? "en" : "ja", query);
  const failureNote = !deliveredComparisonContent && result.comparison
    ? renderComparisonFailureNote(comparisonRows, isEnglish ? "en" : "ja")
    : "";
  const content = deliveredComparisonContent || (failureNote ? `${partialAnswer}\n\n${failureNote}` : partialAnswer);
  const reason = isEnglish
    ? `Grounded Research retrieved ${grounded.sourceCount} public sources without a paid fallback.`
    : `Grounded Researchで公開情報を${grounded.sourceCount}件取得し、有料fallbackを使わず整理しました。`;

  return {
    content,
    language: isEnglish ? "en" as const : "ja" as const,
    reason,
    evidence: grounded.sources.map((source) => ({
      label: `${source.id}: ${source.title}`,
      sourceUrl: source.url,
      evidenceLevel: "provided" as const,
      checks: {
        safeUrl: "passed" as const,
        content: "not-run" as const,
        freshness: "not-run" as const,
        claimSupport: "not-run" as const,
      },
    })),
    limitations: comparisonContent
      ? [
        isEnglish
          ? "Fees and features are verbatim excerpts from the retrieved sources; a fee no source states is shown as not stated and is never estimated. This is not an independent determination of factual truth or publisher authority."
          : "料金・特徴は取得した出典の記述をそのまま抜き出したものです。出典に記載のない料金は推測せず、その旨を表示しています。事実の最終確定や媒体の権威性を独立判定したものではありません。",
      ]
      : [
        isEnglish
          ? "Only the confirmed scope taken from source titles and the source list are shown; source article text is not reproduced. This is not an independent determination of factual truth or publisher authority."
          : "出典のタイトルから確認できる範囲と出典の一覧のみを表示し、出典記事の本文は転載していません。事実の最終確定や媒体の権威性を独立判定したものではありません。",
      ],
    nextActions: grounded.conflicts.length > 0
      ? [isEnglish ? "Review the conflicting values against primary sources before making an important decision." : "重要な判断前に、不一致がある値を一次情報で再確認してください。"]
      : [],
    sourceCount: grounded.sourceCount,
    provider: result.searchProvider,
    conflicts: grounded.conflicts.length,
    sources,
    conflictDetails: grounded.conflicts,
    // Default ladder landing when sources exist (N-1 §1.1): the
    // extractive partial answer is tier T3 / outcome PARTIAL. An
    // adopted synthesis overrides the landing to T0 at its return site.
    landing: researchLandingForPartialAnswer(),
  };
}
/**
 * The record of one gate-hold research retry (DR-P37): whether the
 * retry ran, whether its answer was adopted, how many verified
 * sources it rested on, and the outcome code when it was not
 * adopted. Codes and counts only — never query or answer text.
 */
export interface OriginGateHoldResearchRetryRecord {
  attempted: boolean;
  adopted: boolean;
  sourceCount: number;
  outcome: "adopted" | "no-sources" | "research-failed" | "gate-held";
  /**
   * Failure code, present exactly when the retry did not adopt
   * (coordinator adjudication 2026-12-03, §49 condition 4).
   * Reconciled against the existing classifications, not invented:
   * SOURCE_NOT_FOUND (no candidates at all) / SOURCE_NOT_RELEVANT
   * (candidates existed but all were screened out), told apart by
   * the grounding's own candidate tally; a failed research execution
   * keeps the existing research failure code (NETWORK_FAILURE /
   * RESEARCH_DEADLINE and the provider codes); RETRY_EXHAUSTED is
   * the single retry spent and the retried answer held by the gate
   * again, with the gate's firing kinds alongside as the detail.
   * EVIDENCE_MISSING / CITATION_INVALID / QUESTION_DRIFT are
   * defined by the adjudication but not emitted by this connection:
   * the adopted text is the extractive grounded floor, whose claims
   * are source excerpts by construction, so those three have no
   * deterministic signal here (they belong to the synthesis-side
   * observability, §50).
   */
  failureCode?: string;
  /** The retried answer's gate firing kinds, when it held again. */
  gateFiringKinds?: readonly string[];
  /**
   * The unverified law-name candidates that fired, when the retry
   * held on law-name (§70(a), 2026-12-03): the RM-7 production
   * retry was held and the firing string was recorded nowhere, so
   * the trigger was unrecoverable. Names are spans of the retried
   * (extractive) answer text.
   */
  gateUnverifiedLawCandidates?: readonly string[];
}

/**
 * DR-P37 (coordinator adjudication 2026-12-03): the connection
 * between the publication gate's whole-answer hold and the grounded
 * research route. A direct answer the gate holds for insufficient
 * sources is not replaced by the abstain text immediately: the
 * question is retried ONCE through the research route, under the
 * same retrieval budget discipline as the research branch, and the
 * grounded answer is adopted only when it rests on verified
 * sources AND passes the same publication gate. The gate is never
 * loosened by this connection — a research answer that also fires
 * keeps the original hold, and so does a research attempt that
 * finds no usable sources or fails outright. One adjudicated
 * refinement (§70(b), 2026-12-03): because the retried answer is
 * extractive, the gate's law-name check treats a candidate that
 * appears verbatim in a retained source's excerpt as backed (it
 * cannot be a fabrication); every other kind and the ordinary
 * path's list check are unchanged. The
 * adopted text is the research route's grounded answer (the same
 * floor the research branch itself delivers when its synthesis
 * stage does not adopt), with its sources cited in the body.
 * DR-P65 (§85) adds one candidate ahead of the floor: when the
 * deterministic value vote establishes a confirmed scalar from
 * the same kept sources, its text is gated and adopted first —
 * the composition the research branch's own T3 landing tries,
 * which the retry previously skipped entirely.
 */
export async function attemptOriginGateHoldResearchRetry(input: {
  requestId: string;
  query: string;
  language: "ja" | "en";
  env?: NodeJS.ProcessEnv;
  research: OriginResearchExecutor;
  taskCapability?: OriginCapability;
  logger?: (message: string, fields: Record<string, unknown>) => void;
}): Promise<{
  record: OriginGateHoldResearchRetryRecord;
  answerText?: string;
  gate?: OriginPublicationGateOutcome;
  limitations: readonly string[];
}> {
  const logger = input.logger ?? ((message, fields) => console.info(message, fields));
  const retrievalOutcome = await raceOriginResearchRetrieval(
    input.research(input.query),
    ORIGIN_RESEARCH_RETRIEVAL_BUDGET_MS,
  );
  let researchResult: OriginResearchResult;
  if (retrievalOutcome.kind === "timeout") {
    researchResult = { ok: false, sources: [], failure: { stage: "web-search", code: "RESEARCH_DEADLINE" } };
  } else if (retrievalOutcome.kind === "error") {
    researchResult = { ok: false, sources: [], failure: { stage: "web-search", code: "NETWORK_FAILURE" } };
  } else {
    researchResult = retrievalOutcome.result;
  }
  const grounded = groundedResearchAnswer(input.query, researchResult);
  // DR-P65 (register §85): the retry's composition was the
  // extractive floor alone — it never attempted the deterministic
  // reconstruction the research branch itself tries at its T3
  // landing, so a question whose kept sources jointly state a
  // confirmed scalar still landed on the "could not summarize"
  // enumeration (production 76b731b0, RM-7 x10: four sources
  // adopted, 465 / 248 never presented, 10/10). When the value
  // vote establishes an answer from the same kept sources, that
  // text is the retry's candidate and goes through the same gate
  // below; the sentence-packet form is not adopted here — the
  // retry's contract is a verified answer replacing a hold, and
  // a quote packet is a reading list, which stays the research
  // branch's own landing. When the vote does not establish, or
  // the gate holds the vote text, the floor flow below is
  // unchanged.
  const reconstruction = grounded.sourceCount > 0
    ? tryGroundedResearchReconstruction({
        question: input.query,
        sources: grounded.sources,
        language: input.language,
      })
    : null;
  const voteText = reconstruction?.established && reconstruction.via === "value-vote"
    ? reconstruction.text ?? null
    : null;
  // Rank-order questions (2027-01-02 re-inspection, 4.8/10
  // major defect): the deterministic rank list / rank-form
  // abstention is a candidate here too — the retry previously
  // adopted only the value vote, so a rank question whose
  // direct answer was gate-held could land on the extractive
  // excerpt floor, which is not a ranking. The rank candidate
  // goes through the same gate below; when the gate holds it,
  // the fixed rank-form abstention (no factual claim) is the
  // last candidate before the floor.
  const rankText = reconstruction?.established && reconstruction.via === "rank-list"
    ? reconstruction.text ?? null
    : null;
  const rankAbstentionText = rankText !== null && reconstruction?.sentenceCount === 0
    ? null
    : buildRankOrderAbstention(input.query, input.language);
  // DR-P65 (register §85), second candidate: the deterministic
  // fact-slot layer (P3-1), computed here in enforce form over
  // the same kept sources. Pair facts (the Diet seats of RM-7)
  // are exactly its shape — per-field stated agreement across
  // sources — and the retry previously never consulted it, so a
  // pair the sources jointly state could not be delivered even
  // when it was retrieved. The layer's own gate judgement is not
  // reused: the candidate goes through the retry's gate below,
  // with the §70(b) source backing, exactly like the vote text.
  const directAttempt = grounded.sourceCount > 0
    ? tryResearchDirectAnswer({
        question: input.query,
        sources: grounded.sources,
        language: input.language,
        mode: "enforce",
        env: input.env,
        requestId: input.requestId,
      })
    : null;
  const directText = directAttempt?.fired ? directAttempt.text ?? null : null;
  if (grounded.sourceCount === 0) {
    // §49 condition 4: the no-sources split is read off the
    // grounding's own candidate tally — candidates existed but were
    // all screened out (SOURCE_NOT_RELEVANT) vs none at all
    // (SOURCE_NOT_FOUND). A failed execution keeps the existing
    // research failure code instead of the adjudication's list.
    const candidateTotal = researchResult.grounding?.candidateStats?.totalCount;
    const record: OriginGateHoldResearchRetryRecord = {
      attempted: true,
      adopted: false,
      sourceCount: 0,
      outcome: researchResult.ok ? "no-sources" : "research-failed",
      failureCode: researchResult.ok
        ? candidateTotal !== undefined && candidateTotal > 0
          ? "SOURCE_NOT_RELEVANT"
          : "SOURCE_NOT_FOUND"
        : researchResult.failure?.code ?? "RESEARCH_FAILED",
    };
    logger("[origin-chat] publication gate research retry", { requestId: input.requestId, ...record });
    return { record, limitations: [] };
  }
  const gateFor = (answerText: string) => applyOriginPublicationGate({
    requestId: input.requestId,
    answerText,
    query: input.query,
    language: input.language,
    env: input.env,
    taskCapability: input.taskCapability,
    // §70(b) (2026-12-03): the retried answer is the extractive
    // grounded floor — its text is quoted from these sources, so a
    // statute-name candidate appearing verbatim in a retained
    // source's excerpt is backed, not fabricated. The ordinary
    // (model-written) path passes no source texts and is unchanged.
    lawNameSourceTexts: grounded.sources.map((source) => source.excerpt),
    // DR-P65 (register §85): the same backing for statutory-
    // capacity spans, strengthened to the multi-source standard:
    // a capacity span counts as backed only when at least two
    // distinct retained excerpts state the same body-and-number
    // pairing, so a single stale source cannot publish its
    // figure by being quoted. The ordinary path passes no
    // source texts and is unchanged.
    capacitySourceTexts: grounded.sources.map((source) => source.excerpt),
  });
  // DR-P65: the deterministic candidates are gated first, in
  // order; the first one the gate passes is adopted. When every
  // candidate is held (or none established), the floor text is
  // gated and judged exactly as before, so the record's firing
  // kinds always describe the last text judged.
  let gate: ReturnType<typeof applyOriginPublicationGate> | null = null;
  for (const candidateText of [rankText, voteText, directText, rankAbstentionText]) {
    if (candidateText === null) continue;
    const candidateGate = gateFor(candidateText);
    if (!candidateGate.held) {
      gate = candidateGate;
      break;
    }
  }
  if (gate === null) gate = gateFor(grounded.content);
  if (gate.held) {
    const unverifiedLawCandidates = gate.summary?.lawCheck.unverifiedCandidates ?? [];
    const record: OriginGateHoldResearchRetryRecord = {
      attempted: true,
      adopted: false,
      sourceCount: grounded.sourceCount,
      outcome: "gate-held",
      failureCode: "RETRY_EXHAUSTED",
      gateFiringKinds: gate.firingKinds,
      ...(unverifiedLawCandidates.length > 0
        ? { gateUnverifiedLawCandidates: unverifiedLawCandidates }
        : {}),
    };
    logger("[origin-chat] publication gate research retry", {
      requestId: input.requestId,
      ...record,
      retryPublicationGateFiringKinds: gate.firingKinds,
    });
    return { record, limitations: [] };
  }
  const record: OriginGateHoldResearchRetryRecord = {
    attempted: true,
    adopted: true,
    sourceCount: grounded.sourceCount,
    outcome: "adopted",
  };
  logger("[origin-chat] publication gate research retry", { requestId: input.requestId, ...record });
  return { record, answerText: gate.answerText, gate, limitations: grounded.limitations };
}

/**
 * Excerpt-landing reason codes (DR-P38, coordinator adjudication
 * 2026-12-03, §50 proposal 2). When the research branch lands on
 * excerpts instead of an integrated answer, the response carries
 * WHY it landed there — the mechanism layer (synthesisFailureCode)
 * already existed; this is the landing layer. Only codes with a
 * deterministic signal in scope are emitted, in this precedence:
 * ANSWER_MISSING (no sources, or an abstain landing), then
 * CITATION_MISSING (sources exist but the delivered answer carries
 * no evidence list), then CONFLICT_UNRESOLVED (the grounding
 * recorded a conflict the landing did not arbitrate), then
 * PERIOD_MISMATCH (the question names a period no kept excerpt
 * states), then CONTEXT_MISSING (the kept excerpts are too thin to
 * carry an answer), else EXCERPT_ONLY (the synthesis was not
 * adopted and the excerpts were delivered as-is). UNIT_MISSING /
 * SOURCE_ATTRIBUTION_ERROR / QUESTION_DRIFT are defined by the
 * adjudication but have no deterministic signal in this pipeline
 * and are not emitted in v1 — they are recorded here so a later
 * detector can claim them without renaming the taxonomy. The
 * classification is observation only: it never changes the text
 * that is delivered.
 */
export type OriginExcerptLandingReason =
  | "ANSWER_MISSING"
  | "CITATION_MISSING"
  | "CONFLICT_UNRESOLVED"
  | "PERIOD_MISMATCH"
  | "CONTEXT_MISSING"
  | "EXCERPT_ONLY";

const ORIGIN_EXCERPT_LANDING_CONTEXT_MIN_CHARS = 60;

function originExcerptLandingPeriodTokens(question: string): { text: string; iso: string }[] {
  const tokens: { text: string; iso: string }[] = [];
  for (const match of question.matchAll(/(\d{4})年(\d{1,2})月/g)) {
    const year = match[1];
    const month = match[2].padStart(2, "0");
    tokens.push({ text: `${year}年${match[2]}月`, iso: `${year}-${month}` });
  }
  if (tokens.length === 0) {
    for (const match of question.matchAll(/(\d{4})年/g)) {
      tokens.push({ text: `${match[1]}年`, iso: match[1] });
    }
  }
  return tokens;
}

export function computeOriginExcerptLandingReason(input: {
  question: string;
  sourceCount: number;
  evidenceCount: number;
  conflictCount: number;
  excerpts: readonly string[];
  landingOutcome: string;
}): OriginExcerptLandingReason {
  if (input.sourceCount === 0 || input.landingOutcome === "ABSTAIN") return "ANSWER_MISSING";
  if (input.evidenceCount === 0) return "CITATION_MISSING";
  if (input.conflictCount > 0) return "CONFLICT_UNRESOLVED";
  const periodTokens = originExcerptLandingPeriodTokens(input.question);
  if (periodTokens.length > 0) {
    const stated = input.excerpts.some((excerpt) =>
      periodTokens.some(
        (token) =>
          excerpt.includes(token.text) ||
          excerpt.includes(token.iso) ||
          excerpt.includes(token.iso.replace("-", "/")),
      ),
    );
    if (!stated) return "PERIOD_MISMATCH";
  }
  const excerptChars = input.excerpts.reduce((total, excerpt) => total + excerpt.trim().length, 0);
  if (excerptChars < ORIGIN_EXCERPT_LANDING_CONTEXT_MIN_CHARS) return "CONTEXT_MISSING";
  return "EXCERPT_ONLY";
}

/**
 * The client-readable grounding observation (follow-up measure 4,
 * ANSWER_FOLLOWUP_DIAGNOSIS_2026-11-26). Round-8 measure D recorded
 * the search layer's observation on the research result, but it
 * reached only the server logs: the phased stream's events carried
 * none of it and the routing record kept it nested out of the
 * client's reach, so every measurement round re-diagnosed the
 * search from zero. This projection is what the response carries:
 * the issued queries (kind + minimized text), the freshness
 * tallies and the gate's per-candidate decisions, the
 * material-insufficiency retry record, and — per adopted source —
 * whether a publication date reached the answer at all (the
 * presence bit measure E's annotations depend on). Counts, codes,
 * domains and minimized query text only — never excerpts or raw
 * user text, the same discipline as the logs it mirrors.
 */
function groundingObservationForResponse(
  result: OriginResearchResult,
  adoptedSources: readonly OriginResearchSource[],
): Record<string, unknown> | null {
  const grounding = result.grounding;
  if (!grounding) return null;
  return {
    queriesIssued: (grounding.queriesIssued ?? []).map((issued) => ({
      provider: issued.provider,
      kind: issued.kind,
      query: issued.query,
      ...(issued.includeDomains ? { includeDomains: issued.includeDomains } : {}),
      ...(issued.url ? { url: issued.url } : {}),
    })),
    freshness: {
      verifiedFreshCount: grounding.verifiedFreshSourceCount,
      unknownDateCount: grounding.unknownDateSourceCount,
      droppedStaleCount: grounding.droppedStaleSourceCount,
      droppedUndatedCount: grounding.droppedUndatedSourceCount,
    },
    ...(grounding.candidateStats?.freshnessDecisions
      ? { freshnessDecisions: grounding.candidateStats.freshnessDecisions }
      : {}),
    ...(grounding.stageObservation
      ? { stages: grounding.stageObservation }
      : {}),
    ...(grounding.candidateStats?.officialRetry
      ? { officialRetry: grounding.candidateStats.officialRetry }
      : {}),
    ...(grounding.candidateStats?.coverageRetry
      ? { coverageRetry: grounding.candidateStats.coverageRetry }
      : {}),
    adoptedSources: adoptedSources.map((source) => {
      let domain = source.domain ?? "";
      if (!domain) {
        try { domain = new URL(source.url).hostname; } catch { domain = ""; }
      }
      return { domain, hasPublishedAt: Boolean(source.revisionTimestamp) };
    }),
  };
}
function firstAnswerBlock(content: string): string { const firstBlock = content.split(/\n\s*\n|\n/).map((part) => part.trim()).find(Boolean) ?? content.trim(); const withoutHeading = firstBlock.replace(/^#{1,6}\s+/, "").trim(); if (withoutHeading.length <= 500) return withoutHeading; const candidate = withoutHeading.slice(0, 500); const sentenceEnd = Math.max(candidate.lastIndexOf("。") + 1, candidate.lastIndexOf("！") + 1, candidate.lastIndexOf("？") + 1, candidate.lastIndexOf(". ") + 1); return sentenceEnd >= 40 ? candidate.slice(0, sentenceEnd).trim() : `${candidate.slice(0, 499).trimEnd()}…`; }
function answerEnvelope(content: string, language: "ja" | "en", verificationStatus: OriginAnswerVerificationStatus, verificationSummary: string, evidence: readonly OriginAnswerEvidenceItem[] = [], limitations: readonly string[] = [], nextActions: readonly string[] = [], richOutputs: readonly OriginAnswerRichOutput[] = []): OriginAnswerEnvelope { const result = createOriginAnswerEnvelope({ language, conclusion: firstAnswerBlock(content), answer: content, evidence, verification: { status: verificationStatus, independentReviewPerformed: verificationStatus === "passed", summary: verificationSummary }, limitations, nextActions, richOutputs }); if (result.ok === false) throw new Error(result.code); return result.value; }

export function createOriginChatRouter(options: OriginChatRouterOptions = {}) {
  const router = Router(); const env = options.env ?? process.env; const now = options.now ?? Date.now; const catalogNow = options.catalogNow ?? Date.now; const contextPolicy = options.contextPolicy ?? DEFAULT_ORIGIN_CONTEXT_POLICY; const createRequestId = options.createRequestId ?? (() => `origin-${now()}-${randomUUID()}`); const execute = options.execute ?? ((request: OriginProviderExecutionRequest) => executeOriginProviderWithFailover(request, env)); const searchGroundingDeps: OriginSearchGroundingDeps = { env, ...(options.searchGrounding ?? {}) }; const research = options.research ?? createDefaultOriginResearchExecutor(searchGroundingDeps, (query: string) => researchCurrentInformation(query)); const researchSynthesis: OriginResearchSynthesisExecutor | null = options.researchSynthesis === null ? null : options.researchSynthesis ?? (options.execute ? ((request: OriginProviderExecutionRequest) => execute(request)) : ((request: OriginProviderExecutionRequest, failoverOptions?: OriginProviderFailoverOptions) => executeOriginSynthesisWithFailover(request, env, fetch, failoverOptions)));
  // Outer guard: express-rate-limit, the standard library that static
  // analysis (CodeQL js/missing-rate-limiting) recognizes as rate limiting.
  // It enforces the sustained ceiling of 60 requests per minute per IP —
  // the same ceiling as the agent router's outer guard and as the sustained
  // rate of the app-level limiter mounted on this path in createOriginApp
  // (burst 8, sustained 60/min, concurrency 2), which stays the binding
  // constraint in the composed app — and answers with the same 429 contract
  // (CHAT_RATE_LIMITED + Retry-After).
  const chatRateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const resetTime = (req as AugmentedRequest).rateLimit?.resetTime;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((resetTime?.getTime() ?? Date.now() + 60_000) - Date.now()) / 1_000),
      );
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({
        code: "CHAT_RATE_LIMITED",
        message: "短時間の依頼が集中しています。少し待ってから再度お試しください。",
        retryable: true,
        requestId: `origin-${randomUUID()}`,
        retryAfterSeconds,
        retryAfterMs: retryAfterSeconds * 1_000,
      });
    },
  });
  router.post("/api/chat", chatRateLimitGuard, async (req, res) => {
    const wantsStreaming = String(req.headers.accept ?? "").toLowerCase().includes("text/event-stream");
    // Phased streaming (origin-phased-sse-v1): when the client asked for an
    // event stream, the grounded-research branch below reports its progress
    // as small SSE events so the long search wait is not silent. The stream
    // is committed only when the first phase is emitted; every response that
    // finishes before that (validation, weather, capability questions, and
    // all errors) keeps the exact legacy behavior. Phases and source
    // titles/domains are metadata only — answer text is written solely from
    // the finished, verified payload in the res.json interception below,
    // never as unverified fragments.
    let phaseStreamStarted = false;
    const writePhasedEvent = (event: Record<string, unknown>) => {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    const startPhaseStream = () => {
      if (phaseStreamStarted) return;
      phaseStreamStarted = true;
      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("X-Accel-Buffering", "no");
      res.setHeader("X-Origin-Free-Only", "true");
      res.setHeader("X-Origin-Cost-Evidence", "NOT_MEASURED");
      res.setHeader("X-Origin-Stream-Source", "phased");
      res.setHeader("X-Origin-Stream-Protocol", "origin-phased-sse-v1");
      res.flushHeaders?.();
    };
    let currentResearchPhase: "searching" | "checking" | "composing" | "sources-only" = "searching";
    let researchPhaseKeepalive: ReturnType<typeof setInterval> | undefined;
    const emitResearchPhase = (phase: "searching" | "checking" | "composing" | "sources-only") => {
      currentResearchPhase = phase;
      if (!wantsStreaming) return;
      startPhaseStream();
      writePhasedEvent({ type: "phase", phase });
    };
    // Research-latency design §2: a stage that runs 10+ seconds
    // re-emits its phase so the client never faces a silent gap.
    // Self-terminating: it stops when the response has ended or
    // after the research deadline plus slack, whichever is first,
    // so no return path in the handler has to clear it.
    const startResearchPhaseKeepalive = () => {
      if (!wantsStreaming || researchPhaseKeepalive) return;
      const keepaliveStartedAt = Date.now();
      researchPhaseKeepalive = setInterval(() => {
        if (res.writableEnded || Date.now() - keepaliveStartedAt > ORIGIN_RESEARCH_DEADLINE_MS + 10_000) {
          if (researchPhaseKeepalive) clearInterval(researchPhaseKeepalive);
          researchPhaseKeepalive = undefined;
          return;
        }
        writePhasedEvent({ type: "phase", phase: currentResearchPhase });
      }, 5_000);
      researchPhaseKeepalive.unref?.();
    };
    const emitResearchSources = (sources: readonly OriginResearchSource[]) => {
      if (!wantsStreaming || sources.length === 0) return;
      startPhaseStream();
      writePhasedEvent({
        type: "sources",
        sources: sources.map((source) => {
          let domain = source.domain ?? "";
          if (!domain) {
            try { domain = new URL(source.url).hostname; } catch { domain = ""; }
          }
          return { title: source.title, domain };
        }),
      });
    };
    if (wantsStreaming) {
      const originalJson = res.json.bind(res);
      res.json = ((payload: unknown) => {
        if (phaseStreamStarted) {
          const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : null;
          const phaseAnswerEnvelope = record && record.answer && typeof record.answer === "object" ? record.answer as Record<string, unknown> : null;
          const phaseContent = record && typeof record.content === "string" ? record.content : phaseAnswerEnvelope && typeof phaseAnswerEnvelope.answer === "string" ? phaseAnswerEnvelope.answer : "";
          if (res.statusCode >= 200 && res.statusCode < 400 && phaseContent) {
            // Landing metadata (evaluation fix batch 2, 2026-11-20): the
            // phased stream otherwise drops the payload's routing record,
            // so the client cannot tell a tier-T3 extractive partial
            // answer (the "confirmed range + sources" fallback) from an
            // adopted answer. The research landing's tier/outcome are
            // metadata in the same sense as phases and source titles —
            // never answer text — and let the client offer a retry action
            // under a fallback answer. Payloads without a research
            // landing emit nothing, keeping the event sequence unchanged.
            const phaseRouting = record.routing && typeof record.routing === "object" ? record.routing as Record<string, unknown> : null;
            const researchTier = phaseRouting && typeof phaseRouting.researchTier === "string" ? phaseRouting.researchTier : null;
            const researchOutcome = phaseRouting && typeof phaseRouting.researchOutcome === "string" ? phaseRouting.researchOutcome : null;
            if (researchTier !== null || researchOutcome !== null) {
              // Grounding observation (follow-up measure 4): the
              // search layer's record rides the outcome event, so a
              // streamed answer is as attributable as a logged one —
              // issued queries, freshness decisions, the official
              // retry, and per-source date presence. Metadata only,
              // in the same sense as the tier/outcome above.
              const groundingObservation = phaseRouting && phaseRouting.groundingObservation && typeof phaseRouting.groundingObservation === "object"
                ? phaseRouting.groundingObservation
                : null;
              // Fact-ledger observations (L0/L3/L5 streaming parity,
              // 2026-12-03): the JSON payload's routing carries the
              // ledger observation and the two shadow verifications,
              // but this converter previously picked only the tier /
              // outcome / grounding fields, so a streamed research
              // answer was less attributable than the same answer
              // over JSON. They ride the outcome event under the
              // same condition (a research landing), metadata only.
              const factLedgerObservation = phaseRouting && phaseRouting.factLedger && typeof phaseRouting.factLedger === "object"
                ? phaseRouting.factLedger
                : null;
              const claimVerification = phaseRouting && phaseRouting.claimVerification && typeof phaseRouting.claimVerification === "object"
                ? phaseRouting.claimVerification
                : null;
              const nameVerification = phaseRouting && phaseRouting.nameVerification && typeof phaseRouting.nameVerification === "object"
                ? phaseRouting.nameVerification
                : null;
              const ledgerArbitration = phaseRouting && phaseRouting.ledgerArbitration && typeof phaseRouting.ledgerArbitration === "object"
                ? phaseRouting.ledgerArbitration
                : null;
              writePhasedEvent({
                type: "outcome",
                ...(researchTier !== null ? { researchTier } : {}),
                ...(researchOutcome !== null ? { researchOutcome } : {}),
                ...(groundingObservation !== null ? { grounding: groundingObservation } : {}),
                ...(factLedgerObservation !== null ? { factLedger: factLedgerObservation } : {}),
                ...(claimVerification !== null ? { claimVerification } : {}),
                ...(nameVerification !== null ? { nameVerification } : {}),
                ...(ledgerArbitration !== null ? { ledgerArbitration } : {}),
              });
            }
            const chunks = phaseContent.match(/.{1,48}(?:\s|$)|.{1,48}/gs) ?? [phaseContent];
            let index = 0;
            const writeNext = () => {
              if (index >= chunks.length) {
                writePhasedEvent({ type: "complete" });
                res.end("data: [DONE]\n\n");
                return;
              }
              writePhasedEvent({ type: "delta", text: chunks[index++] });
              setTimeout(writeNext, 15);
            };
            writeNext();
            return res;
          }
          if (res.statusCode >= 200 && res.statusCode < 400) {
            // Terminal guarantee (N-1, CONSULT_ADOPTION_DESIGN_2026-11-17
            // §1.4; failure type T-8 / case F-12): a 200 phased stream
            // must never end with zero deltas and no complete event. The
            // research branch's final assembly already guarantees a
            // non-empty body, so an empty 2xx payload here means an
            // unforeseen path produced one; land on the tier-T4 hold
            // text as the terminal body instead of an empty 200. The
            // warning log is the R-0 capture point for this condition
            // (delta 0, no complete) if it ever recurs.
            console.warn("[origin-chat] phased stream terminal guard fired", {
              deltaCount: 0,
              completeSent: false,
              statusCode: res.statusCode,
            });
            const terminalLanguage = phaseAnswerEnvelope && phaseAnswerEnvelope.language === "en" ? "en" : "ja";
            const terminalText = buildGroundedResearchAbstainAnswer({ query: "", language: terminalLanguage, reason: "provider-error" });
            const terminalChunks = terminalText.match(/.{1,48}(?:\s|$)|.{1,48}/gs) ?? [terminalText];
            let terminalIndex = 0;
            const writeTerminalNext = () => {
              if (terminalIndex >= terminalChunks.length) {
                writePhasedEvent({ type: "complete" });
                res.end("data: [DONE]\n\n");
                return;
              }
              writePhasedEvent({ type: "delta", text: terminalChunks[terminalIndex++] });
              setTimeout(writeTerminalNext, 15);
            };
            writeTerminalNext();
            return res;
          }
          // Defensive: no current research-branch exit produces an error
          // payload after phases started, but if one ever does, fail the
          // stream explicitly instead of corrupting it with raw JSON.
          writePhasedEvent({ type: "error", code: typeof record?.code === "string" ? record.code : "STREAM_ANSWER_UNAVAILABLE" });
          res.end("data: [DONE]\n\n");
          return res;
        }
        if (res.statusCode >= 200 && res.statusCode < 400 && payload && typeof payload === "object") {
          const record = payload as Record<string, unknown>;
          const answerEnvelope = record.answer && typeof record.answer === "object" ? record.answer as Record<string, unknown> : null;
          const content = typeof record.content === "string" ? record.content : answerEnvelope && typeof answerEnvelope.answer === "string" ? answerEnvelope.answer : "";
          if (content) {
            res.status(res.statusCode);
            res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
            res.setHeader("Cache-Control", "no-cache, no-transform");
            res.setHeader("X-Accel-Buffering", "no");
            res.setHeader("X-Origin-Free-Only", "true");
            res.setHeader("X-Origin-Cost-Evidence", "NOT_MEASURED");
            res.flushHeaders?.();
            const chunks = content.match(/.{1,48}(?:\s|$)|.{1,48}/gs) ?? [content];
            let index = 0;
            const writeNext = () => {
              if (index >= chunks.length) { res.end(); return; }
              res.write(chunks[index++]);
              setTimeout(writeNext, 15);
            };
            writeNext();
            return res;
          }
        }
        return originalJson(payload);
      }) as typeof res.json;
    }
    const requestId = createRequestId(); const body = (req.body ?? {}) as OriginChatBody; const messages = validateOriginChatMessages(body.messages);
    if (!messages) return res.status(400).json({ code: "INVALID_CHAT_MESSAGES", message: "チャットメッセージの形式が正しくありません。", retryable: false, requestId });
    if (messages[messages.length - 1].role !== "user") return res.status(400).json({ code: "INVALID_CHAT_MESSAGES", message: "最後のメッセージはユーザーからのものである必要があります。", retryable: false, requestId });
    const lastUserMessage = messages[messages.length - 1].content;
    // Alter-ego mode entry (2026-11-28 fix): the request-scoped flag
    // must be entered BEFORE any branch builds answer text. Until now
    // the only entry was the originClientPolicy(body) side effect at
    // the synthesis plan build below — which the grounded branch
    // reaches only AFTER groundedResearchAnswer has already built the
    // tier-T4 hold text, and never reaches at all when no usable
    // sources were retrieved (the plan build is gated on
    // grounded.sources.length > 0). A failed research request with
    // the mode on therefore landed on the polite hold while every
    // later-built answer spoke plainly (production-observed).
    // originClientPolicy re-enters the same value when the plan is
    // built, so this early entry changes nothing else; with the mode
    // off it enters false and every output stays byte-identical.
    enterAlterEgoMode(body.alterEgoMode, body.alterEgoPersona);
    // P1 countermeasure 2: a client-marked refinement of the previous
    // answer is a transformation of that answer, not a new request, so
    // the text-scan route classification does not apply to it — its
    // machine-generated instruction text can coincidentally match the
    // research-request patterns (the P1 misrouting).
    const refinementOfPreviousAnswer = isRefinementOfPreviousAnswer(body, messages);
    const groundedResearchRequired = !refinementOfPreviousAnswer && requiresGroundedResearch(lastUserMessage, env);
    // Current-location context (location phase 1, 2026-11-29):
    // attached by the client location bridge only when the owner's
    // "use current location" settings toggle is on. Validated and
    // re-rounded here; absent or invalid reads as null and every
    // branch below behaves exactly as it did before this feature.
    // The server stores nothing from it.
    const requestLocationContext = parseOriginLocationContext(body.locationContext);
    // Acquisition failure marker (Q13-01, 2026-11-29): present only
    // when the owner's toggle is on and acquiring the position
    // failed, so the weather / directions / nearby branches below
    // can say so instead of answering as if the toggle were off.
    // The server stores nothing from it either.
    const requestLocationFailure = parseOriginLocationFailure(body.locationFailure);
    // A location-dependent research question （近くの… etc.) carries
    // the resolved place name into the search query; every other
    // question's query is byte-identical to the pre-location one.
    const researchQuery = buildOriginLocationAwareResearchQuery(lastUserMessage, requestLocationContext);
    // Session genre for comparisons (register §100, second
    // design §4): the genre is structured session state. A
    // comparison that fixes no genre of its own inherits the
    // session's most recent genre (the research query carries
    // it, and the interpretation is stated at the head of the
    // answer); with no basis at all, the field is asked BEFORE
    // any searching — a correct confirmation is the right
    // answer when there is no basis (2026-11-29 measurement
    // definition, applied to genre-less comparisons by the
    // coordinator's ruling 2026-12-07).
    let comparisonInterpretationNote: string | undefined;
    let effectiveResearchQuery = researchQuery;
    // The genre logic governs the major-companies comparison
    // shapes only — an unnamed enumeration （大手3社） or named
    // members. Other texts that merely classify as comparisons
    // (a compare-and-produce-a-proposal work request, or a
    // refinement instruction that happens to contain 比較） keep
    // their existing routes untouched.
    const comparisonGenreShape = extractOriginUnnamedEnumeration(lastUserMessage) !== null
      || extractNamedComparisonEntities(lastUserMessage).length >= 2;
    if (!refinementOfPreviousAnswer && groundedResearchRequired && comparisonGenreShape && isOriginComparisonRequest(lastUserMessage)) {
      const resolution = resolveComparisonSessionGenre(messages);
      if (resolution.kind === "none") {
        const isEnglish = !/[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage);
        const content = isEnglish
          ? "Which field would you like compared? If you tell me the field — for example, \"Compare the top 3 employee-benefit services\" — I will compare the major companies in that field."
          : "どの分野の会社を比較しますか？たとえば「福利厚生サービスの大手3社を比較して」のように分野を教えていただければ、その分野の大手各社を比較します。";
        const reason = isEnglish
          ? "The comparison fixed no field and the session provided none, so the field was asked before searching."
          : "比較の分野が発話にもセッションにも無かったため、検索せず分野を確認しました。";
        return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-required", reason), routing: applicationRouting(requestId, reason) });
      }
      if (resolution.genre && extractComparisonGenre(lastUserMessage) === "") {
        effectiveResearchQuery = buildOriginLocationAwareResearchQuery(`${resolution.genre} ${lastUserMessage}`, requestLocationContext);
      }
      if (resolution.kind === "inherited" && resolution.genre) {
        const isEnglish = !/[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage);
        comparisonInterpretationNote = isEnglish
          ? `Comparing the major companies in ${resolution.genre}, following the field of our conversation so far.`
          : `${resolution.genre}の大手各社として比較します。`;
      }
    }
    if (!refinementOfPreviousAnswer && isOriginWeatherRequest(lastUserMessage)) { const isEnglish = /[a-zA-Z]/.test(lastUserMessage); if (!hasOriginWeatherLocation(lastUserMessage, body.userLocation)) { const content = requestLocationFailure ? `${originLocationFailureMessage(requestLocationFailure, isEnglish ? "en" : "ja")}\n${isEnglish ? "If you add a place name, I can look up the weather for that area instead." : "地名を入れて聞いていただければ、その地域の天気をお調べします。"}` : isEnglish ? "Which location would you like to know the weather for?" : "どの地域の天気をお調べしますか？"; const reason = requestLocationFailure ? "現在地を取得できなかったため、その旨を伝えて回答しました。" : "地域確認のため外部AIを呼びませんでした。"; return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-required", reason), routing: applicationRouting(requestId, reason) }); } const weather = await fetchOriginWeatherAnswer(lastUserMessage, body.userLocation, searchGroundingDeps); if (weather.ok) { const content = weather.text; const reason = isEnglish ? "Answered directly from the latest JMA forecast data without a model call." : "気象庁の最新予報データから、モデルを使わずに回答しました。"; const weatherEvidence = [{ label: isEnglish ? `JMA weather forecast (${weather.forecast.place})` : `気象庁 天気予報（${weather.forecast.place}）`, sourceUrl: weather.forecast.sourceUrl, evidenceLevel: "provided" as const, checks: { safeUrl: "passed" as const, content: "not-run" as const, freshness: "not-run" as const, claimSupport: "not-run" as const } }]; const weatherLimitations = [isEnglish ? "Forecast data by the Japan Meteorological Agency; conditions may change after retrieval." : "気象庁の予報データに基づきます。取得後に天気が変わる場合があります。"]; return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-run", reason, weatherEvidence, weatherLimitations), routing: { ...applicationRouting(requestId, reason, "not-run"), answerMode: "weather", weatherProvider: "JMA" } }); } if (weather.ok === false && weather.reason !== "place-unknown") { const content = isEnglish ? "I tried to retrieve the latest weather information, but could not obtain it." : "最新の天気情報を取得しようとしましたが、取得できませんでした。"; const reason = isEnglish ? "Weather retrieval failed, so no forecast was guessed." : "天気情報を取得できなかったため、推測で回答しませんでした。"; return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-run", reason), routing: applicationRouting(requestId, reason, "not-run") }); } }
    // Deterministic date branch (follow-up measure 1,
    // ANSWER_FOLLOWUP_DIAGNOSIS_2026-11-26): a question whose answer
    // is a pure function of the clock — a relative day's weekday or
    // date, or the weekday of a fully specified date — is answered
    // from the server clock by the same civil-date arithmetic that
    // verifies model-stated weekdays. No search, no model, no
    // freshness gate: the gate's no-fresh-sources abstention for
    // 「今日は何曜日ですか？」 (production-observed twice) was a
    // category error, not a retrieval failure. The parser is
    // whole-question strict, so date-CONTAINING questions
    // (今日のニュース, 今日の天気) never land here.
    //
    // Q7-04 (2026-11-28 audit): the branch no longer rides the
    // official-source-routing switch. A pure clock question needs
    // no official source, no search and no credits, so gating it
    // behind that switch only decided whether the question fell
    // back to the model — whose weekday arithmetic is unreliable
    // and produced a weekday-only answer for the wrong day in
    // production. The deterministic answer is always computed in
    // Asia/Tokyo (the user's timezone) and always names the date,
    // so it cannot drift with the runtime's own timezone. The
    // switch still gates the other follow-up measures.
    if (!refinementOfPreviousAnswer) {
      const dateQuestion = parseOriginDeterministicDateQuestion(lastUserMessage);
      if (dateQuestion) {
        const content = buildOriginDeterministicDateAnswer(dateQuestion, now());
        const reason = dateQuestion.language === "en"
          ? "Answered deterministically from the server clock (Asia/Tokyo) without a search or model call."
          : "サーバーの時計（日本時間）から、検索もモデルも使わずに決定的に回答しました。";
        return res.json({ content, answer: answerEnvelope(content, dateQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "deterministic-date" } });
      }
      // Deterministic date ARITHMETIC branch: an offset from a stated
      // date / relative day, or the span between two stated dates,
      // is likewise a pure function of the question and the clock.
      // The sibling date branch above does not enumerate these
      // shapes, and the 今日-anchored ones were promoted to the
      // grounded path by the freshness determination and refused
      // when retrieval failed (production-observed 2026-11-28) —
      // the same category error as the weekday defect. The parser
      // is whole-question strict, so date-CONTAINING questions
      // never land here.
      const dateArithmeticQuestion = parseOriginDeterministicDateArithmeticQuestion(lastUserMessage);
      if (dateArithmeticQuestion) {
        const content = buildOriginDeterministicDateArithmeticAnswer(dateArithmeticQuestion, now());
        const reason = dateArithmeticQuestion.language === "en"
          ? "Answered deterministically from the calendar without a search or model call."
          : "暦の計算で、検索もモデルも使わずに決定的に回答しました。";
        return res.json({ content, answer: answerEnvelope(content, dateArithmeticQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "deterministic-date-arithmetic" } });
      }
    }
    // Deterministic calculation branch (Q9-01, round-9 measure 3
    // §2 brought forward): a question whose answer is a pure
    // function of the numbers inside it — a tax-inclusive total,
    // a percent-of, one binary operation, a unit conversion — is
    // computed exactly, ahead of the grounded branch, by the same
    // discipline as the date branch above. Until now the only
    // deterministic calculation handling sat at the grounded
    // path's zero-source exit and parsed only the amount-の-rate
    // construction, so a calculation question whose phrasing
    // slipped past the routing exemptions was promoted as a
    // policy / price question and its fate depended on live
    // search and synthesis: 「200万円の消費税10%込みの金額は？」
    // landed on a source summary of the Consumption Tax Act with
    // no amount at all (production cf6e3100), while the same
    // calculation was answered correctly one release earlier.
    // The parser is whole-question strict and requires every
    // input inside the question, so a question asking FOR a
    // current rate, a tax history question, or a calculation
    // embedded in a larger request never lands here.
    if (!refinementOfPreviousAnswer) {
      const calculationQuestion = parseOriginDeterministicCalculationQuestion(lastUserMessage);
      if (calculationQuestion) {
        const content = buildOriginDeterministicCalculationAnswer(calculationQuestion);
        const reason = "質問内の数値から、検索もモデルも使わずに決定的に計算して回答しました。";
        return res.json({ content, answer: answerEnvelope(content, calculationQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "deterministic-calculation" } });
      }
      const numericQuestion = parseOriginDeterministicNumericQuestion(lastUserMessage);
      if (numericQuestion) {
        const content = buildOriginDeterministicNumericAnswer(numericQuestion);
        const reason = "質問内の数値から、検索もモデルも使わずに決定的に計算して回答しました（数値Phase 1）。";
        return res.json({ content, answer: answerEnvelope(content, numericQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "deterministic-numeric" } });
      }
      const financeProbabilityQuestion = parseOriginDeterministicFinanceProbabilityQuestion(lastUserMessage);
      if (financeProbabilityQuestion) {
        const content = buildOriginDeterministicFinanceProbabilityAnswer(financeProbabilityQuestion);
        const reason = "質問内の数値から、検索もモデルも使わずに決定的に計算して回答しました（数値Phase 1 Wave 2）。";
        return res.json({ content, answer: answerEnvelope(content, financeProbabilityQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "deterministic-finance-probability" } });
      }
    }
    // Stable-fact table branch (STABLE_FACTS_AND_ESTAT_DESIGN_
    // 2026-11-28 §1.6 point 3): a bare current-value ask for a
    // bundled institutional fact (consumption tax rate, BOJ policy
    // rate) is answered from the table — the entry is the only
    // source of its numbers, rendered by template, with no search
    // and no model. These questions were promoted to the research
    // route and refused there in production (the successor's
    // re-scoring on cf6e3100), which is the structural defect this
    // branch removes. In shadow mode the match is only recorded
    // and the answer keeps its legacy route; an expired entry
    // never serves and falls through to research as before.
    if (!refinementOfPreviousAnswer) {
      const stableFactMode = resolveOriginStableFactTableMode(env);
      if (stableFactMode === "on") {
        const stableFactResolution = resolveOriginStableFactAnswer(lastUserMessage, now());
        if (stableFactResolution.status === "hit") {
          const content = verifyOriginStableFactAnswer(lastUserMessage, stableFactResolution.answer, now());
          const reason = "安定事実テーブルに収載された公式の値から、検索もモデルも使わずに決定的に回答しました。";
          const stableEvidence = [{ label: `${stableFactResolution.fact.sourcePublisher}「${stableFactResolution.fact.sourceTitle}」`, sourceUrl: stableFactResolution.fact.sourceUrl, evidenceLevel: "provided" as const, checks: { safeUrl: "passed" as const, content: "not-run" as const, freshness: "not-run" as const, claimSupport: "not-run" as const } }];
          return res.json({ content, answer: answerEnvelope(content, "ja", "not-required", reason, stableEvidence), routing: { ...applicationRouting(requestId, reason), answerMode: "stable-fact" } });
        }
      } else if (stableFactMode === "shadow") {
        const stableFactRecord = originStableFactShadowRecord(lastUserMessage, now());
        if (stableFactRecord) console.info("[origin-chat] stable fact table (shadow)", { requestId, ...stableFactRecord });
      }
    }
    // Deterministic directions links (location phase 1, 2026-11-29):
    // a whole-question directions / flight ask is answered with a
    // Google Maps / Google Flights link — no search, no model, no
    // API key (the link pattern the owner approved). The origin is
    // the one named in the question, else the request's
    // current-location context; with neither, a Maps link still
    // answers (Google Maps starts from the device's own location),
    // while a flight ask with no origin anywhere keeps its existing
    // route (buildOriginDirectionsAnswer returns null for it).
    if (!refinementOfPreviousAnswer) {
      const directionsQuestion = parseOriginDirectionsQuestion(lastUserMessage);
      if (directionsQuestion) {
        const content = buildOriginDirectionsAnswer(directionsQuestion, requestLocationContext, requestLocationFailure);
        if (content) {
          const reason = directionsQuestion.language === "en"
            ? "Answered with a Google Maps / Google Flights link, without a search or a model call."
            : "Google マップ／Google フライトへのリンクで、検索もモデルも使わずに回答しました。";
          const flightAnswered = directionsQuestion.kind === "flight"
            && (directionsQuestion.origin !== null || requestLocationContext?.placeName != null);
          return res.json({ content, answer: answerEnvelope(content, directionsQuestion.language, "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: directionsQuestion.kind === "flight" ? (flightAnswered ? "directions-flight-link" : "directions-location-unavailable") : "directions-link" } });
        }
      }
    }
    // Location-dependent research with a failed acquisition
    // (Q13-01, 2026-11-29): the toggle is on, the question presumes
    // the current location （近くの… etc.), and acquiring it failed.
    // A place-less search could only guess at the area, so answer
    // deterministically with the failure and the way forward. With
    // no failure marker (toggle off, or a context attached) this
    // branch never fires and research proceeds exactly as before.
    if (!refinementOfPreviousAnswer && requestLocationFailure && !requestLocationContext && isOriginCurrentLocationDependent(lastUserMessage)) {
      const isEnglish = /[a-zA-Z]/.test(lastUserMessage) && !/[぀-ヿ一-鿿]/.test(lastUserMessage);
      const content = isEnglish
        ? `${originLocationFailureMessage(requestLocationFailure, "en")}\nIf you add a place name to your question, I can look it up for that area instead.`
        : `${originLocationFailureMessage(requestLocationFailure, "ja")}\n地名を入れて聞いていただければ、その地域で調べられます。`;
      const reason = "現在地を取得できなかったため、その旨を伝えて回答しました。";
      return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "location-unavailable" } });
    }
    const screenResult = screenConversationForSend(messages);
    if (screenResult.outcome === "blocked") return res.status(422).json({ code: "SENSITIVE_INPUT_BLOCKED", messageKey: "errors.sensitiveInputBlocked", message: "秘密情報の可能性がある内容を検出したため、外部AIへの送信を停止しました。値を削除し、必要な内容だけを要約して再入力してください。", retryable: false, requestId, sensitiveKinds: screenResult.sensitiveKinds });
    if (screenResult.outcome === "sanitized") console.info("[origin-chat] sensitive input redacted from assistant history", { requestId, sensitiveKinds: screenResult.redactedKinds, redactionCount: screenResult.redactionCount, attribution: "assistant" });
    const sendMessages = screenResult.messages;
    const contextResult = minimizeOriginContext(sendMessages, contextPolicy); if (contextResult.ok === false) return res.status(contextResult.code === "LATEST_MESSAGE_TOO_LARGE" ? 413 : 500).json({ code: contextResult.code, message: contextResult.message, retryable: false, requestId });
    const intentInput = originIntentInputFromContext(contextResult.window.messages);
    // Entity gate (fabrication countermeasure, 2026-11-29): an
    // existence-presupposing attribute question (a named person's
    // biography, a named company's outline) carries no
    // current-information marker and no explicit research request,
    // so the determination above leaves it on the generative path —
    // where the model invented a detailed biography for a
    // non-existent person in production. The gate resolves the
    // entity against keyless primary sources (Wikipedia / Wikidata;
    // no search quota consumed) before the route is chosen:
    // confirmed entities are promoted to the grounded path, and in
    // enforce mode an unconfirmable entity is answered by the fixed
    // template WITHOUT a model call. In shadow mode the detection
    // and resolution are only logged; with the switch off nothing
    // here runs. Questions the grounded determination already
    // claimed keep their route untouched (their path abstains
    // honestly on zero sources). Switch ORIGIN_ENTITY_GATE_MODE
    // (default enforce).
    let effectiveGroundedResearchRequired = groundedResearchRequired;
    const entityGateMode = resolveOriginEntityGateMode(env);
    if (entityGateMode !== "off" && !refinementOfPreviousAnswer && !groundedResearchRequired) {
      const entityDetection = detectOriginEntityAttributeQuestion(lastUserMessage);
      if (entityDetection) {
        const resolveExistence = options.entityGate?.resolveExistence
          // Single-egress B3: entity lookup rides the same injected
          // gateFetch('search') as search grounding; un-injected it
          // resolves unconfirmable (fail closed), never global fetch.
          ?? ((detection: OriginEntityDetection) => resolveOriginEntityExistence(detection, { fetchImpl: searchGroundingDeps.fetchImpl }));
        let entityResolution: OriginEntityResolution;
        try {
          entityResolution = await resolveExistence(entityDetection);
        } catch {
          entityResolution = { status: "unconfirmable", source: null };
        }
        console.info("[origin-chat] entity gate", {
          requestId,
          entityGateMode,
          entityKind: entityDetection.kind,
          entityGateStatus: entityResolution.status,
          entityGateSource: entityResolution.source,
        });
        if (entityGateMode === "enforce") {
          if (entityResolution.status === "confirmed") {
            effectiveGroundedResearchRequired = true;
          } else {
            const isEnglish = !/[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage);
            const content = buildOriginEntityGateUnconfirmedAnswer({
              name: entityDetection.name,
              kind: entityDetection.kind,
              language: isEnglish ? "en" : "ja",
            });
            const reason = isEnglish
              ? "The named entity could not be confirmed against Wikipedia or Wikidata, so no model was called and no biography was guessed."
              : "名前の挙がった対象をWikipediaとWikidataで確認できなかったため、モデルを使わず、経歴を推測で作らずに回答しました。";
            return res.json({ content, answer: answerEnvelope(content, isEnglish ? "en" : "ja", "not-required", reason), routing: { ...applicationRouting(requestId, reason), answerMode: "entity-gate-unconfirmed" } });
          }
        }
      }
    }
    const researchIntent = effectiveGroundedResearchRequired ? classifyOriginRequestIntent(intentInput, "research") : null;
    const researchRequestedOutputs = researchIntent?.requestedOutputs ?? [];
    const researchNeedsDownstreamDeliverable = researchRequestedOutputs.some((output) => ["presentation", "document", "spreadsheet", "chart", "image", "application", "website", "dashboard"].includes(output));
    // Comparison routing log (ChatGPT diagnosis §6-①, register
    // §100 production re-measurement 2026-12-07): record the
    // routing decision for every comparison question — including
    // the misses, where the intent is a comparison but the route
    // stays generative. The production re-measurement failed 4/5
    // exactly there (comparison intent true, research false), and
    // the diagnosis had to probe the policy separately to learn
    // it. Non-comparison research questions log the same line so
    // the route stays attributable; plain chat stays unlogged.
    const searchQuestionType = classifyOriginSearchQuestion(effectiveResearchQuery).type;
    if (searchQuestionType === "comparison" || effectiveGroundedResearchRequired) {
      console.info("[origin-chat] comparison routing", {
        requestId,
        questionType: searchQuestionType,
        researchRequired: effectiveGroundedResearchRequired,
        route: effectiveGroundedResearchRequired ? "grounded" : "generative",
        reason: searchQuestionType === "comparison"
          ? (effectiveGroundedResearchRequired ? "comparison-promoted" : "not-required")
          : "policy",
      });
    }
    if (effectiveGroundedResearchRequired) {
      // Grounded-stage start, recorded for the synthesis retry time gate
      // (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2.4): the retry may fire only
      // while the stage is still inside its elapsed-time budget.
      const groundedStartedAt = now();
      // Research-latency design (2026-11-30): one hard deadline for
      // the whole grounded stage; every later stage checks what is
      // left before it starts (see the constants at module scope).
      const researchDeadlineAt = groundedStartedAt + ORIGIN_RESEARCH_DEADLINE_MS;
      const researchRemainingMs = () => Math.max(0, researchDeadlineAt - now());
      let researchDeadlineExceeded = false;
      emitResearchPhase("searching");
      startResearchPhaseKeepalive();
      let researchResult: OriginResearchResult;
      // Comparison intent widens the retrieval slice to ~14s
      // (register §100 follow-up): the per-company main route
      // issues its searches in parallel inside it, and the 35s
      // total still bounds the stage. Other types keep 8s.
      // The type was classified once above for the routing log.
      const retrievalBudgetMs = searchQuestionType === "comparison"
        ? ORIGIN_RESEARCH_COMPARISON_RETRIEVAL_BUDGET_MS
        : ORIGIN_RESEARCH_RETRIEVAL_BUDGET_MS;
      const retrievalOutcome = await raceOriginResearchRetrieval(
        research(effectiveResearchQuery),
        Math.min(retrievalBudgetMs, researchRemainingMs()),
      );
      if (retrievalOutcome.kind === "timeout") {
        researchDeadlineExceeded = true;
        researchResult = { ok: false, sources: [], failure: { stage: "web-search", code: "RESEARCH_DEADLINE" } };
      } else if (retrievalOutcome.kind === "error") {
        researchResult = { ok: false, sources: [], failure: { stage: "web-search", code: "NETWORK_FAILURE" } };
      } else {
        researchResult = retrievalOutcome.result;
      }
      // Recovery build Stage 1, PR-5: one bounded retry of the
      // research execution when it failed with a provider error
      // (F-13: the round-5 http_503 was transient by shape — the
      // same query succeeds on a later attempt). The retry is
      // deliberately narrow: it fires only when the result carries
      // BOTH a failure and groundingFailure "provider-error".
      // no-sources / no-fresh-sources are deterministic outcomes of
      // a completed search and are never retried, and the retry runs
      // at most once. Switch ORIGIN_RECOVERY_REFUSAL_VALIDATION_MODE:
      // off (default) does nothing; shadow logs that the retry would
      // fire and keeps the original result; enforce re-executes once
      // and continues with the retry's result, success or failure.
      const recoveryRefusalMode = resolveRecoveryRefusalValidationMode(env);
      if (
        recoveryRefusalMode !== "off" &&
        researchResult.failure &&
        researchResult.groundingFailure === "provider-error" &&
        !researchDeadlineExceeded &&
        researchRemainingMs() > ORIGIN_RESEARCH_RESERVE_MS
      ) {
        console.info("[origin-chat] recovery refusal validation", {
          requestId,
          recoveryRefusalSite: "research-retry",
          recoveryRefusalMode,
          recoveryRefusalKind: "provider-error-retry",
          recoveryRefusalFired: recoveryRefusalMode === "enforce",
        });
        if (recoveryRefusalMode === "enforce") {
          try {
            researchResult = await research(effectiveResearchQuery);
          } catch {
            researchResult = { ok: false, sources: [], failure: { stage: "web-search", code: "NETWORK_FAILURE" } };
          }
        }
      }
      // Stage timing (speed measurement 2026-11-16): the search stage
      // runs serially before any synthesis, and its duration was not
      // recorded anywhere. Numbers and counts only; no query or text.
      const researchSearchMs = Math.max(0, now() - groundedStartedAt);
      console.info("[origin-chat] research search completed", {
        requestId,
        searchMs: researchSearchMs,
        sourceCount: researchResult.sources.length,
        // DR-P83 (register §100): the executor's failure stage/code
        // (codes only, like the grounding aggregates below). Legacy
        // results carry no grounding object, so without this the log
        // could not attribute a source-less outcome — the §100
        // diagnosis had to probe the research endpoint separately
        // to learn the failure was IRRELEVANT_RESULTS.
        ...(researchResult.failure
          ? { researchFailure: { stage: researchResult.failure.stage, code: researchResult.failure.code } }
          : {}),
        // Grounding aggregates (counts and codes only — no titles,
        // excerpts, or URLs): the freshness counts and, when the
        // generic pipeline produced a candidate set, the pre-gate
        // candidate observation, so a thin or empty result can be
        // attributed to the stage that dropped it. Absent when the
        // result did not come from the search-grounding pipeline.
        ...(researchResult.grounding ? { searchGrounding: researchResult.grounding } : {}),
      });
      // The sources event carries exactly the citable set the answer will
      // use (same safe filter as groundedResearchAnswer), titles/domains only.
      emitResearchSources(safeOriginResearchSources(researchResult.sources));
      if (researchResult.sources.length > 0) emitResearchPhase("checking");
      emitResearchPhase("composing");
      const grounded = groundedResearchAnswer(lastUserMessage, researchResult, { interpretationNote: comparisonInterpretationNote });
      // Recovery build Stage 1, PR-3 (shadow only): record the
      // answer-type value vote over the grounded sources so the
      // confirmed-value quality is observable before PR-4 wires it
      // into answers. Default off; never alters the answer.
      if (resolveRecoveryValueVoteMode(env) === "shadow") {
        logRecoveryValueVoteShadow({
          requestId,
          question: lastUserMessage,
          sources: grounded.sources,
        });
      }
      // Recovery build Stage 1, PR-4: the template direct-answer
      // fallback. When the normal path produced no substantive
      // answer — the tier-T4 hold here (sourceCount 0), or the
      // tier-T3 extractive partial answer at the final assembly
      // below — a scalar value confirmed by PR-3's cross-source vote
      // over the FULL source set may be stated directly by a
      // deterministic template, with its as-of date and its sources.
      // The T4 site reads the freshness gate's dropped candidates
      // (researchResult.droppedSources): round 5's freshness
      // refusals were periodic official values discarded for the
      // page's age, and the fallback re-judges them by the value's
      // own publication point under PR-3/PR-4's confirmation rules.
      // Switch ORIGIN_RECOVERY_TEMPLATE_FALLBACK_MODE: off (default)
      // does nothing; shadow computes and logs the attempt and the
      // original answer is delivered byte-identically; enforce
      // delivers the template — but only after the publication gate
      // has also passed the template text, so the gate is never
      // bypassed (a held template does not fire, and the original
      // answer stands exactly as before this PR).
      const recoveryTemplateMode = resolveRecoveryTemplateFallbackMode(env);
      let recoveryTemplate: {
        content: string;
        attempt: RecoveryTemplateFallbackResult;
      } | null = null;
      const tryRecoveryTemplateAtSite = (
        site: "t4" | "t3",
        sources: readonly OriginResearchSource[],
      ): void => {
        if (recoveryTemplate || sources.length === 0) return;
        const attempt = tryRecoveryTemplateFallback({
          question: lastUserMessage,
          sources,
          mode: recoveryTemplateMode,
          nowMs: now(),
          language: grounded.language,
        });
        console.info("[origin-chat] recovery template fallback", {
          requestId,
          recoveryTemplateSite: site,
          recoveryTemplateMode,
          recoveryTemplateFired: attempt.fired,
          recoveryTemplateType: attempt.type,
          ...(attempt.voteStatus ? { recoveryVoteStatus: attempt.voteStatus } : {}),
          ...(attempt.reason ? { recoveryTemplateReason: attempt.reason } : {}),
          ...(attempt.resolution ? { recoveryTemplateResolution: attempt.resolution } : {}),
          ...(attempt.factLedger ? { factLedger: attempt.factLedger } : {}),
          recoveryTemplateDomainCount: attempt.domains.length,
          // The confirmed value is a number/code for the scalar
          // types (the same discipline as PR-3's shadow log); team
          // names are recorded as status and counts only.
          ...(attempt.fired && attempt.type !== "team_name"
            ? { recoveryTemplateValue: attempt.normalizedValue?.slice(0, 40) }
            : {}),
        });
        if (recoveryTemplateMode !== "enforce" || !attempt.fired || !attempt.text) return;
        const gate = applyOriginPublicationGate({
          requestId,
          answerText: attempt.text,
          query: lastUserMessage,
          language: grounded.language,
          env,
        });
        if (gate.held) {
          console.warn("[origin-chat] recovery template held by publication gate", {
            requestId,
            recoveryTemplateSite: site,
            publicationGateFiringKinds: gate.firingKinds,
          });
          return;
        }
        recoveryTemplate = { content: attempt.text, attempt };
      };
      if (recoveryTemplateMode !== "off" && grounded.sourceCount === 0) {
        tryRecoveryTemplateAtSite("t4", safeOriginResearchSources(researchResult.droppedSources ?? []));
      }
      // Recovery build Stage 1, PR-5: the conditional answers. When
      // the normal path produced no substantive answer and PR-4's
      // template did not fire either, a deterministic conditional
      // answer may replace the uninformative outcome:
      //  - T4 (and T3 below): the question names an entity that
      //    appears in NO source — neither the freshness gate's
      //    dropped candidates here nor the kept sources at the T3
      //    site — so the answer states nonexistence conditionally
      //    instead of listing unrelated sources (I-01/I-02/I-03);
      //  - T4: the question demands confirmed information about a
      //    future outcome that is not decided yet, so the answer
      //    states that no confirmed information exists (I-05);
      //  - T4: the question is in the refusal-forbidden procedure
      //    category, so the hold text gains the fixed official-
      //    window guidance (E-07). The landing stays T4/ABSTAIN —
      //    the conditional form asserts nothing.
      // Switch ORIGIN_RECOVERY_REFUSAL_VALIDATION_MODE: off does
      // nothing; shadow logs the attempt and delivers the original
      // answer byte-identically; enforce delivers the conditional
      // answer — but only after the publication gate has also
      // passed it, so the gate is never bypassed (a held conditional
      // does not fire, and the original answer stands exactly as
      // before this PR).
      let recoveryConditional: {
        content: string;
        kind: "nonexistence" | "undetermined";
      } | null = null;
      let recoveryCalculation: { content: string } | null = null;
      let recoveryProcedureConditional = false;
      const adoptRecoveryConditional = (
        site: "t4" | "t3",
        kind: "nonexistence" | "undetermined",
        text: string | null,
      ): void => {
        console.info("[origin-chat] recovery refusal validation", {
          requestId,
          recoveryRefusalSite: site,
          recoveryRefusalMode,
          recoveryRefusalKind: kind,
          recoveryRefusalFired: Boolean(text),
        });
        if (recoveryRefusalMode !== "enforce" || !text) return;
        const gate = applyOriginPublicationGate({
          requestId,
          answerText: text,
          query: lastUserMessage,
          language: grounded.language,
          env,
        });
        if (gate.held) {
          console.warn("[origin-chat] recovery conditional held by publication gate", {
            requestId,
            recoveryRefusalSite: site,
            recoveryRefusalKind: kind,
            publicationGateFiringKinds: gate.firingKinds,
          });
          return;
        }
        recoveryConditional = { content: text, kind };
      };
      if (recoveryRefusalMode !== "off" && grounded.sourceCount === 0 && !recoveryTemplate) {
        const entity = detectNamedEntity(lastUserMessage);
        const dropped = safeOriginResearchSources(researchResult.droppedSources ?? []);
        if (entity && dropped.length > 0) {
          adoptRecoveryConditional(
            "t4",
            "nonexistence",
            buildNonexistenceConditionalAnswer({
              question: lastUserMessage,
              entityName: entity,
              sources: dropped,
              language: grounded.language,
            }),
          );
        } else if (detectUndeterminedFutureQuestion(lastUserMessage)) {
          adoptRecoveryConditional(
            "t4",
            "undetermined",
            buildUndeterminedFutureAnswer({ question: lastUserMessage, language: grounded.language }),
          );
        } else if (classifyRefusalForbiddenCategory(lastUserMessage) === "procedure") {
          console.info("[origin-chat] recovery refusal validation", {
            requestId,
            recoveryRefusalSite: "t4",
            recoveryRefusalMode,
            recoveryRefusalKind: "procedure",
            recoveryRefusalFired: recoveryRefusalMode === "enforce",
          });
          if (recoveryRefusalMode === "enforce") recoveryProcedureConditional = true;
        }
      }
      // Round 7 (measure C-2, ANSWER_ROUND7_DIAGNOSIS_2026-11-27):
      // the deterministic calculation safety net. A question whose
      // every input is supplied — an amount × a percentage — can
      // still reach this zero-source exit when its phrasing slips
      // past C-1's routing exemptions, and here a source-retrieval
      // failure would otherwise refuse it outright (Q6-01's
      // production shape: the calculation needs no source at all).
      // When the question parses as that construction, the answer
      // is computed exactly from the question's own numbers — no
      // source, no model — instead of landing on the T4 hold. The
      // publication gate passes the computed text first, exactly
      // as for the template and conditional fallbacks: a held
      // calculation does not fire. This is not gated on the refusal
      // switch: it corrects a category error (arithmetic refused
      // for lack of sources), it does not soften a refusal.
      if (grounded.sourceCount === 0 && !recoveryTemplate && !recoveryConditional && !recoveryProcedureConditional) {
        const calculation = tryDeterministicCalculationFallback(lastUserMessage, grounded.language);
        if (calculation) {
          const gate = applyOriginPublicationGate({
            requestId,
            answerText: calculation.text,
            query: lastUserMessage,
            language: grounded.language,
            env,
          });
          if (!gate.held) recoveryCalculation = { content: calculation.text };
          console.info("[origin-chat] recovery calculation", {
            requestId,
            recoveryCalculationKind: calculation.kind,
            recoveryCalculationFired: recoveryCalculation !== null,
            ...(gate.held ? { publicationGateHeld: true } : {}),
          });
        }
      }
      if (grounded.sourceCount === 0 && !recoveryTemplate && !recoveryCalculation) {
        // Failure classification (synthesis-hygiene): record why this
        // request fail-closed to the could-not-confirm answer, without
        // logging any message or answer text. monthly-cap-reached means
        // the search was deliberately not executed (SEARCH_NOT_TRIGGERED);
        // an executor/grounding provider failure is PROVIDER_FAILED; a
        // completed search with no usable sources is SEARCH_NO_RESULTS.
        // Assertion-gate replacements on the non-grounded paths log
        // GATE_REPLACED at their own sites.
        const groundingFailure = researchResult.groundingFailure;
        const failClosedReasonCode = researchResult.failure || groundingFailure === "provider-error"
          ? "PROVIDER_FAILED"
          : groundingFailure === "monthly-cap-reached"
            ? "SEARCH_NOT_TRIGGERED"
            : "SEARCH_NO_RESULTS";
        console.warn("[origin-chat] grounded answer fail-closed", {
          requestId,
          searchMs: researchSearchMs,
          reasonCode: failClosedReasonCode,
          // Ladder landing (N-1 §1.2): this exit is always tier T4 /
          // outcome ABSTAIN; the reason rides the same log line so the
          // zero-source refusals (failure type T-2) stay attributable.
          researchTier: grounded.landing.tier,
          researchOutcome: grounded.landing.outcome,
          ...(grounded.landing.abstainReason ? { researchAbstainReason: grounded.landing.abstainReason } : {}),
          ...(groundingFailure ? { groundingFailure } : {}),
          ...(researchResult.failure ? { failureStage: researchResult.failure.stage, failureCode: researchResult.failure.code } : {}),
          // Same aggregates as the search-completed log: on this
          // zero-source path the candidate observation is what tells
          // provider sparsity apart from screen/freshness drops.
          ...(researchResult.grounding ? { searchGrounding: researchResult.grounding } : {}),
          // Flat scalar copies of the grounding aggregates (R-0): the
          // nested searchGrounding object collapses in serialized log
          // output, which is why the 2026-11-17 re-measurement could not
          // attribute the zero-source refusals (failure type T-2) to a
          // reason. Top-level counts survive, so the reason breakdown —
          // no candidates at all vs dropped as stale vs dropped as
          // undated — is recoverable per request. Counts and codes only.
          ...(researchResult.grounding
            ? {
                groundingVerifiedFreshCount: researchResult.grounding.verifiedFreshSourceCount,
                groundingUnknownDateCount: researchResult.grounding.unknownDateSourceCount,
                groundingDroppedStaleCount: researchResult.grounding.droppedStaleSourceCount,
                groundingDroppedUndatedCount: researchResult.grounding.droppedUndatedSourceCount,
                ...(researchResult.grounding.candidateStats
                  ? {
                      groundingCandidateTotalCount: researchResult.grounding.candidateStats.totalCount,
                      groundingCandidateDroppedByScreenCount: researchResult.grounding.candidateStats.droppedByScreenCount,
                      groundingCandidateDroppedByFreshnessCount: researchResult.grounding.candidateStats.droppedByFreshnessCount,
                      // Full disposition chain (案1): the same flat-
                      // scalar treatment for the post-gate stages, so
                      // a zero-source refusal can be attributed to the
                      // gate, the screen, or selection per request.
                      ...(researchResult.grounding.candidateStats.keptCount !== undefined
                        ? { groundingCandidateKeptCount: researchResult.grounding.candidateStats.keptCount }
                        : {}),
                      ...(researchResult.grounding.candidateStats.selectedCount !== undefined
                        ? { groundingCandidateSelectedCount: researchResult.grounding.candidateStats.selectedCount }
                        : {}),
                      ...(researchResult.grounding.candidateStats.droppedBySelectionCount !== undefined
                        ? { groundingCandidateDroppedBySelectionCount: researchResult.grounding.candidateStats.droppedBySelectionCount }
                        : {}),
                      ...(researchResult.grounding.candidateStats.selectionDropReasonCounts
                        ? {
                            groundingSelectionDroppedMissingIdentityCount: researchResult.grounding.candidateStats.selectionDropReasonCounts.missingIdentity ?? 0,
                            groundingSelectionDroppedDuplicateUrlCount: researchResult.grounding.candidateStats.selectionDropReasonCounts.duplicateUrl ?? 0,
                            groundingSelectionDroppedDuplicateDomainCount: researchResult.grounding.candidateStats.selectionDropReasonCounts.duplicateDomain ?? 0,
                            groundingSelectionDroppedOverLimitCount: researchResult.grounding.candidateStats.selectionDropReasonCounts.overLimit ?? 0,
                          }
                        : {}),
                    }
                  : {}),
              }
            : {}),
        });
      }
      let synthesisStatus = "not-run";
      let synthesisFailureCode: string | undefined;
      // Synthesis attribution (round-3 measure D,
      // ANSWER_STATISTICS_ROUND3_DIAGNOSIS_2026-11-26): the salvage
      // outcome and the feedback-retry outcome of a DISCARDED
      // synthesis. These were recorded only in server log lines, so
      // a sources-only landing reaching the client could not be
      // attributed between a coverage failure, a salvage abort, and
      // a skipped retry without log access inside the retention
      // window. They ride the final response's routing block below
      // (codes and counts only, like every synthesis record here).
      let synthesisSalvageAttempted = false;
      let synthesisSalvageRemovedUnits: number | undefined;
      let synthesisSalvageAbortCode: string | undefined;
      let synthesisRemainingUncitedUnits: number | undefined;
      let synthesisRetried = false;
      let synthesisRetryFailureCode: string | undefined;
      let synthesisRetrySkipped: string | undefined;
      // Answer verification (V-PR-2): the text-path synthesis execution
      // is captured so the shadow verification at the T0 return and at
      // the final assembly can identify the serving route from the
      // execution that actually ran. Null whenever synthesis did not
      // execute (records path, disabled, plan unavailable).
      let synthesisExecutionResult: OriginProviderExecutionResult | null = null;
      let synthesisExecutionPlan: OriginExecutionPlan | null = null;
      // Provider-failure retry observability (K-06 案A): set when the
      // text path's initial execution threw a provider failure and
      // the different-route retry ran (the route it executed on), was
      // skipped (the stage detail), or itself failed (the flag).
      // Codes and counts only, like every synthesis record here.
      let synthesisProviderRetryRoute: 2 | 3 | null = null;
      let synthesisProviderRetrySkipDetail: string | null = null;
      let synthesisProviderRetryFailed = false;
      // Provider-attempt observation (round-5 measure 5-2a,
      // ANSWER_STATISTICS_ROUND5_DIAGNOSIS_2026-11-27 §2.1): the
      // whitelisted failover-attempt summaries of a provider-failed
      // synthesis — the initial dispatch's attempts, plus the
      // provider retry's own attempt when it executed and failed.
      // Before this record existed the attempts reached only the
      // server log, so a provider-failed landing carried
      // providerRouting null and NO route/model attribution at
      // all: the round-5 probes could not tell which route's 429
      // or invalid response produced 6 of 8 synthesis failures.
      // The final fallback routing carries the record whenever it
      // is non-empty. Whitelisted fields only (provider / model /
      // outcome / error code), exactly the failure diagnostic's
      // shape — no upstream text, no credentials.
      let synthesisProviderAttempts: OriginProviderAttemptDiagnostic[] = [];
      // PR-A observation: the V12 synthesis request's payload size
      // (instruction + prompt characters), recorded alongside the
      // attempt record so a slow or rejected dispatch can be
      // attributed to its payload from the response alone.
      let synthesisPayloadChars: number | undefined;
      // Synthesis triage stage 1, shadow half
      // (SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §8.2 / §9 PR-B):
      // evaluated immediately before the synthesis dispatch below
      // and recorded on every downstream routing block. Records
      // only — delivery, route order, and validation are
      // untouched; enforce is a separate coordinator ruling.
      let synthesisTriageShadow: SynthesisTriageShadowRecord | undefined;

      // Research-latency design: the synthesis stage starts only
      // while more than the reserve is left; past that, the landing
      // is the sources floor with the deadline note (final assembly
      // below). The per-attempt executors carry the stage windows:
      // the first attempt gets min(12s, remaining − reserve) as one
      // shared failover window, and the validation retry is
      // Groq-only inside min(8s, remaining − reserve).
      const synthesisDeadlineBlocked = researchSynthesis !== null
        && grounded.sources.length > 0
        && researchRemainingMs() <= ORIGIN_RESEARCH_RESERVE_MS;
      if (synthesisDeadlineBlocked) researchDeadlineExceeded = true;
      const synthesisAttemptExecutor: OriginResearchSynthesisExecutor = (request, failoverOptions) =>
        researchSynthesis!(request, {
          totalBudgetWindow: {
            startedAtMs: now(),
            totalBudgetMs: Math.max(1, Math.min(ORIGIN_RESEARCH_SYNTHESIS_BUDGET_MS, researchRemainingMs() - ORIGIN_RESEARCH_RESERVE_MS)),
          },
          // 2026-12-05, §94: the fallback total window (25s) the
          // failover applies ONLY once Groq has proven unavailable
          // for this dispatch, capped by remaining − reserve exactly
          // like the 12s window so the dispatch stays inside the
          // 35s research deadline. A Groq success never consumes it.
          fallbackTotalBudgetMs: Math.max(1, Math.min(ORIGIN_RESEARCH_SYNTHESIS_FALLBACK_BUDGET_MS, researchRemainingMs() - ORIGIN_RESEARCH_RESERVE_MS)),
          ...failoverOptions,
        });
      const synthesisRetryExecutor: OriginResearchSynthesisExecutor = (request, failoverOptions) =>
        researchSynthesis!(request, {
          groqOnly: true,
          totalBudgetWindow: {
            startedAtMs: now(),
            totalBudgetMs: Math.max(1, Math.min(ORIGIN_RESEARCH_RETRY_BUDGET_MS, researchRemainingMs() - ORIGIN_RESEARCH_RESERVE_MS)),
          },
          ...failoverOptions,
        });
      // Comparison main route (register §100, production
      // re-measurement 2026-12-07, ChatGPT diagnosis P3/P4): when
      // the per-company route ran, the standing content is already
      // the deterministic comparison table, and it IS the answer —
      // the synthesis stage must not replace it. An adopted
      // synthesis returned its own text wholesale (discarding the
      // table), which is how a comparison could reach the user with
      // a rewritten fee, a dropped source list, or no sources at
      // all. Skipping the dispatch leaves synthesisStatus
      // "not-run", and the T3 assembly below delivers the table
      // with its programmatically generated source list. A
      // comparison that also requests a downstream deliverable
      // gets the table text with the honest limitation that the
      // deliverable was not generated.
      // Synthesis stage log (ChatGPT diagnosis §6-⑥): record
      // that the stage was skipped for a comparison and why —
      // the determined table is the answer, so there is no
      // synthesis output for the final gate to re-inspect.
      if (researchResult.comparison) {
        console.info("[origin-chat] comparison synthesis skipped", {
          requestId,
          reason: "comparison-table-final",
          synthesisStatus: "not-run",
        });
      }
      if (researchSynthesis && grounded.sources.length > 0 && !synthesisDeadlineBlocked && !researchResult.comparison) {
        const synthesisPlan = buildOriginExecutionPlan(
          { goal: lastUserMessage.trim(), requiresCodeChanges: false, requiresFreshResearch: true, containsSecrets: false },
          { openRouterConfigured: Boolean(env.OPENROUTER_API_KEY) },
          originClientPolicy(body),
          { freeModelCatalog: options.freeModelCatalog, nowMs: catalogNow() },
        );
        if (synthesisPlan.ok === true) {
          const synthesisStartedAt = now();
          // Triage shadow (§8.2): would the deterministic route
          // have been able to deliver this latest-value scalar
          // with zero model calls? Evaluated on the exact pool
          // the dispatch is about to read, before either the
          // records or the text path runs. The verdict is
          // recorded (log + routing, counts and codes only) and
          // otherwise ignored — synthesis proceeds exactly as
          // before. Switch ORIGIN_SYNTHESIS_TRIAGE_MODE=off
          // disables recording.
          if (resolveSynthesisTriageShadowEnabled(env)) {
            synthesisTriageShadow = evaluateSynthesisTriageShadow({
              question: lastUserMessage,
              sources: grounded.sources,
              nowMs: now(),
              language: grounded.language,
            });
            console.info("[origin-chat] synthesis triage shadow", {
              requestId,
              synthesisTriageWouldTriage: synthesisTriageShadow.wouldTriage,
              synthesisTriageAnswerType: synthesisTriageShadow.answerType,
              synthesisTriageMissReasons: synthesisTriageShadow.missReasons,
              ...(synthesisTriageShadow.voteStatus
                ? { synthesisTriageVoteStatus: synthesisTriageShadow.voteStatus }
                : {}),
              ...(synthesisTriageShadow.resolution
                ? { synthesisTriageResolution: synthesisTriageShadow.resolution }
                : {}),
              synthesisTriageAnchorConfigured: synthesisTriageShadow.anchor.configured,
              synthesisTriageAnchorFetched: synthesisTriageShadow.anchor.fetched,
              synthesisTriageValueSentenceSourceCount:
                synthesisTriageShadow.anchor.valueSentenceSourceCount,
            });
          }
          // Records path (SYNTHESIS_RECORDS_DESIGN_2026-11-14 §14.3,
          // R-PR-3): when no output form was requested (§7.4 keeps
          // supervisor-artifact and inline-form requests on the text
          // path), the shared records helper is offered the synthesis.
          // With the kill switch OFF it reports not-attempted and the
          // text path below runs exactly as before. With it ON, the
          // records outcome settles this branch: adoption returns the
          // rendered answer, and any records failure falls through to
          // the partial answer (fail-closed, §12) — the text path is
          // never run for a records-selected request.
          let recordsSettled = false;
          if (researchRequestedOutputs.length === 0) {
            try {
              const recordsOutcome = await executeGroundedResearchRecordsSynthesis(synthesisAttemptExecutor, {
                plan: { ...synthesisPlan.plan, timeoutMs: Math.min(synthesisPlan.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS) },
                query: lastUserMessage,
                sources: grounded.sources,
                language: grounded.language,
                enabled: isGroundedResearchRecordsEnabled(env),
                // The records assertion dispatches per result shape:
                // the retry's bare route-2/route-3 results are verified
                // by their own route's assertion (R-PR-5); composites
                // and bare route-1 results keep the standing assertion.
                assertZeroCost: (result) => assertGroundedResearchRecordsZeroCost(result, synthesisPlan.plan.modelId),
                // Fresh retry (§10): re-execute the records request on
                // the route after the one that served the initial
                // result; the time gate runs on this router's grounded
                // clock pair (groundedStartedAt / now). The detailed
                // executor (R-PR-8d) names the derivation stage when
                // no next route exists, recorded as retrySkipDetail.
                executeRetry: researchRemainingMs() >= ORIGIN_RESEARCH_RETRY_MIN_REMAINING_MS ? createGroundedResearchRecordsRetryExecutorWithDetail({ env, nowMs: catalogNow(), deadlineAtMs: groundedStartedAt + ORIGIN_RESEARCH_DEADLINE_MS, now }) : undefined,
                startedAtMs: groundedStartedAt,
                now,
              });
              // Round-6 measure 6-1a: the records path's executions
              // join the same attempt record. The outcome carries the
              // consumed execution result whenever an execution
              // happened (adopted or not), and its attempts — success
              // durations included — were previously attributable
              // nowhere: the round-6 B1 records rejection
              // (INSUFFICIENT_SOURCE_COVERAGE) could not be attributed
              // to a route or model at all (diagnosis §1.3).
              if (recordsOutcome.attempted && synthesisProviderAttempts.length === 0) {
                synthesisProviderAttempts = summarizeOriginProviderAttempts(recordsOutcome.result?.attempts);
              }
              if (recordsOutcome.attempted) {
                recordsSettled = true;
                if (recordsOutcome.adopted === true && recordsOutcome.text !== undefined && recordsOutcome.result !== undefined) {
                  const recordsText = recordsOutcome.text;
                  const recordsResult = recordsOutcome.result;
                  console.info("[origin-chat] research records completed", {
                    requestId,
                    synthesisPath: "records",
                    // Ladder landing (N-1 §1.2): records adoption is tier
                    // T0; a partial records answer (confirmed range only)
                    // reports outcome PARTIAL instead of ANSWERED.
                    researchTier: researchLandingForAdopted(recordsOutcome.partial === true).tier,
                    researchOutcome: researchLandingForAdopted(recordsOutcome.partial === true).outcome,
                    ...recordsOutcome.metrics,
                  });
                  const verificationReason = grounded.language === "en"
                    ? "The answer was assembled deterministically from records whose quotes were verified verbatim against the retrieved HTTPS source information; factual truth and publisher authority were not independently verified."
                    : "取得した出典情報に対して逐語検証を通ったレコードだけから、アプリ側で決定的に組み立てました。主張の真偽や媒体の権威性を独立検証したものではありません。";
                  const limitations = [
                    grounded.language === "en"
                      ? "Every claim in the answer is backed by a verbatim quote checked against the retrieved source information, but claim truth, completeness, and publisher authority were not independently verified."
                      : "回答の各主張は、取得した出典情報と逐語照合した引用で裏付けられていますが、主張の真偽・網羅性・媒体の権威性は独立検証していません。",
                  ];
                  if (recordsOutcome.partial) {
                    // Partial-answer salvage (records improvement
                    // #2): the delivered text is verified material
                    // only, and its own lead note says so; the
                    // envelope records the same limitation.
                    limitations.push(grounded.language === "en"
                      ? "This answer shows only the range that could be confirmed; parts that could not be confirmed are not included."
                      : "この回答は確認できた範囲のみを示しており、確認できなかった部分は含めていません。");
                  }
                  if (grounded.conflicts > 0) {
                    limitations.push(grounded.language === "en"
                      ? "Retrieved sources contain structured-value differences that require human review."
                      : "取得ソース間に構造化値の差異があり、人による確認が必要です。");
                  }
                  let supervisorArtifacts: ReturnType<typeof generateOriginSupervisorArtifactsV2>;
                  let artifactFailureCode: string | undefined;
                  try {
                    supervisorArtifacts = generateOriginSupervisorArtifactsV2(
                      researchRequestedOutputs,
                      lastUserMessage,
                      recordsText,
                    );
                  } catch (error) {
                    artifactFailureCode = error instanceof Error && /^SUPERVISOR_[A-Z0-9_]+$/.test(error.message)
                      ? error.message
                      : "SUPERVISOR_ARTIFACT_GENERATION_FAILED";
                    supervisorArtifacts = {
                      version: ORIGIN_SUPERVISOR_VERSION_V2,
                      status: "partial",
                      artifacts: [],
                      richOutputs: [],
                      completedOutputs: [],
                      pendingOutputs: [],
                    };
                  }
                  return res.json({
                    content: recordsText,
                    artifacts: supervisorArtifacts.artifacts,
                    supervisor: {
                      version: ORIGIN_SUPERVISOR_VERSION_V2,
                      status: supervisorArtifacts.status,
                      freeOnly: true,
                      costUsd: 0,
                      paidFallbackUsed: false,
                      automaticProviderRetries: 0,
                      steps: [
                        {
                          id: "research",
                          status: "completed",
                          evidenceCount: grounded.sourceCount,
                          provider: grounded.provider,
                        },
                        {
                          id: "synthesis",
                          status: "completed",
                          citationValidated: true,
                          providerAttempts: providerAttemptCount(recordsResult),
                          providerTransportRequests: recordsResult.transportRequestCount,
                        },
                        {
                          id: "artifact",
                          status: supervisorArtifacts.status,
                          artifactCount: supervisorArtifacts.artifacts.length,
                          completedOutputs: supervisorArtifacts.completedOutputs,
                          pendingOutputs: supervisorArtifacts.pendingOutputs,
                          ...(artifactFailureCode ? { failureCode: artifactFailureCode } : {}),
                        },
                      ],
                    },
                    answer: answerEnvelope(
                      recordsText,
                      grounded.language,
                      "not-run",
                      verificationReason,
                      grounded.evidence,
                      limitations,
                      grounded.nextActions,
                      supervisorArtifacts.richOutputs,
                    ),
                    routing: {
                      model: synthesisPlan.plan.providerLabel,
                      reason: grounded.language === "en"
                        ? "Synthesized retrieved public evidence with one verified zero-cost model execution in records form, rendered deterministically by the app."
                        : "取得済み公開証拠を、検証済み$0モデル1回実行のレコード形式で取得し、アプリ側で決定的に組み立てました。",
                      score: null,
                      timeMs: Math.max(0, now() - synthesisStartedAt),
                      cost: recordsResult.actualCostUsd,
                      providerId: synthesisPlan.plan.providerId,
                      modelId: synthesisPlan.plan.modelId,
                      taskType: synthesisPlan.plan.taskType,
                      actualCostUsd: recordsResult.actualCostUsd,
                      costEvidenceStatus: "NOT_MEASURED",
                      estimatedCostUsd: synthesisPlan.plan.estimatedCostUsd,
                      freeOnly: true,
                      traceId: requestId,
                      verificationStatus: "not-run",
                      answerMode: "research",
                      verificationLevel: "evidence-required",
                      sourceCount: grounded.sourceCount,
                      researchProvider: grounded.provider,
                      conflictCount: grounded.conflicts,
                      ...(researchResult.grounding ? { searchGrounding: researchResult.grounding, groundingObservation: groundingObservationForResponse(researchResult, grounded.sources) } : {}),
                      synthesisStatus: "records-validated",
                      synthesisPath: "records",
                      researchTier: "T0",
                      researchOutcome: recordsOutcome.partial ? "PARTIAL" : "ANSWERED",
                      synthesisSourceCount: recordsOutcome.usedSourceIds.length,
                      ...(recordsOutcome.partial ? { synthesisPartial: true } : {}),
                      providerDataPolicy: recordsResult.providerDataPolicy,
                      providerRouting: recordsResult.routingEvidence,
                      usage: recordsResult.usage,
                      providerAttempts: providerAttemptCount(recordsResult),
                      ...(recordsResult.attempts ? { providerRouteAttempts: recordsResult.attempts } : {}),
                      ...(synthesisProviderAttempts.length > 0 ? { synthesisProviderAttempts } : {}),
                      ...(recordsOutcome.payloadChars !== undefined ? { recordsPayloadChars: recordsOutcome.payloadChars } : {}),
                      ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}),
                      requestedOutputs: researchRequestedOutputs,
                      supervisorMode: researchRequestedOutputs.length > 0 ? ORIGIN_SUPERVISOR_VERSION_V2 : "research-only",
                      supervisorStatus: supervisorArtifacts.status,
                      generatedOutputs: supervisorArtifacts.completedOutputs,
                      pendingOutputs: supervisorArtifacts.pendingOutputs,
                      ...(artifactFailureCode ? { artifactFailureCode } : {}),
                      downstreamDeliverablePending: supervisorArtifacts.pendingOutputs.length > 0 || Boolean(artifactFailureCode),
                    },
                  });
                }
                synthesisStatus = "records-validation-failed";
                synthesisFailureCode = recordsOutcome.failureCode;
                console.warn("[origin-chat] research records discarded", {
                  requestId,
                  synthesisPath: "records",
                  code: recordsOutcome.failureCode,
                  // Landing after this discard is the tier-T3 extractive
                  // partial answer (N-1 §1.1).
                  researchTier: "T3",
                  researchOutcome: "PARTIAL",
                  ...recordsOutcome.metrics,
                });
              }
            } catch (error) {
              recordsSettled = true;
              synthesisStatus = "provider-failed";
              synthesisFailureCode = error instanceof OriginProviderError ? error.code : "PROVIDER_INTERNAL_ERROR";
              // Round-5 measure 5-2a: the attempt record also rides
              // the response routing, not only the log line below.
              if (error instanceof OriginProviderError) {
                synthesisProviderAttempts = buildOriginProviderFailureDiagnostic(error).failoverAttempts;
              }
              // Observability (RESEARCH_FLOOR_DESIGN_2026-11-17 §3 R-0):
              // the final code alone cannot attribute an unavailability
              // to a route, so the whitelisted failover-attempt summary
              // (per-route outcome / error code / upstream error code /
              // skip reason / duration) rides the log line. Log-only.
              console.warn("[origin-chat] research records unavailable; source-list fallback retained", {
                requestId,
                code: synthesisFailureCode,
                researchTier: "T3",
                researchOutcome: "PARTIAL",
                ...(error instanceof OriginProviderError ? { failureDiagnostic: buildOriginProviderFailureDiagnostic(error) } : {}),
              });
            }
          }
          if (!recordsSettled) try {
            // Quote-first generation contract (ORIGIN_QUOTE_FIRST_MODE,
            // default off; groundedResearchQuoteFirst.ts): in shadow /
            // enforce the request gains the quote registry and the
            // contract, and adoption runs under the quote-first
            // context. Off — or an empty evidence packet, where the
            // model would have nothing to quote — leaves the request
            // and the adoption gate exactly as before.
            const quoteFirstMode = resolveQuoteFirstMode(env);
            const quoteFirstRegistry = quoteFirstMode === "off"
              ? null
              : buildQuoteFirstRegistry(grounded.sources, lastUserMessage);
            const quoteFirstContext: QuoteFirstAdoptionContext | undefined =
              quoteFirstRegistry && quoteFirstRegistry.entries.length > 0 && quoteFirstMode !== "off"
                ? { mode: quoteFirstMode, registry: quoteFirstRegistry }
                : undefined;
            if (quoteFirstRegistry) {
              // Quote-first engagement (shadow observation protocol,
              // SEARCH_RELIABILITY_95_PLAN_2026-11-24 §4 item 2):
              // counts and codes only, emitted before execution so
              // every armed request is on record — including the
              // not-engaged population (empty registry: the packet
              // held no answer-bearing sentence) and requests whose
              // synthesis later fails before adoption. Without this
              // line the binding report below has no denominator and
              // the activation judgement cannot be made from logs.
              const quoteFirstEngagement = describeQuoteFirstEngagement(quoteFirstMode, quoteFirstRegistry);
              if (quoteFirstEngagement) {
                console.info("[origin-chat] research synthesis quote-first engagement", {
                  requestId,
                  ...quoteFirstEngagement,
                });
              }
            }
            const synthesisRequest: OriginProviderExecutionRequest = {
              plan: { ...synthesisPlan.plan, timeoutMs: Math.min(synthesisPlan.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS) },
              // Answer-length package (2026-11-29, item 6): the
              // source count rides the request so the executors can
              // floor the synthesis budget at 6,144 when the packet
              // is rich (see originRequestCompletionBudget).
              synthesisSourceCount: grounded.sources.length,
              messages: [{
                role: "user",
                content: buildGroundedResearchSynthesisPrompt(
                  lastUserMessage,
                  grounded.sources,
                  grounded.conflictDetails,
                  grounded.language,
                  researchRequestedOutputs,
                  quoteFirstContext ? buildQuoteFirstRegistrySection(quoteFirstContext.registry, grounded.language) : undefined,
                ),
              }],
              systemInstruction: buildGroundedResearchSynthesisInstruction(
                grounded.language,
                researchRequestedOutputs,
                quoteFirstContext ? buildQuoteFirstContractInstruction(grounded.language) : undefined,
              )
                + "\n\n"
                + originCurrentDateInstruction(now(), grounded.language),
            };
            synthesisPayloadChars = measureOriginProviderRequestChars(synthesisRequest);
            // Provider-failure retry (K-06 案A, diagnosis §案A-2):
            // when the initial execution throws a provider failure
            // (429 / timeout / unavailable / invalid response), the
            // request is executed once more on a route the failed
            // dispatch did not already execute — the records path's
            // fresh-retry shape, inside the standing 50-second
            // synthesis time gate. Validation rejections never reach
            // this layer (they do not throw), integrity failures are
            // not eligible, and any retry failure rethrows the
            // ORIGINAL error, so the standing provider-failed
            // handling below records the first failure exactly as
            // before this layer existed.
            const synthesisProviderRetryExecutor: GroundedResearchSynthesisProviderRetryExecutor =
              options.researchSynthesisProviderRetry
              ?? createGroundedResearchSynthesisProviderRetryExecutor({ env, nowMs: catalogNow(), deadlineAtMs: groundedStartedAt + ORIGIN_RESEARCH_DEADLINE_MS, now });
            let initialSynthesisResult: OriginProviderExecutionResult;
            try {
              initialSynthesisResult = await synthesisAttemptExecutor(synthesisRequest);
              assertOriginZeroCostExecutionResultWithFailover(initialSynthesisResult, synthesisPlan.plan.modelId);
            } catch (initialSynthesisError) {
              // Round-5 measure 5-2a: keep the failed dispatch's
              // attempt record for the response routing (it was
              // log-only before); the retry branches below append
              // the retry's own attempt when one executes and fails.
              const initialAttempts: OriginProviderAttemptDiagnostic[] =
                initialSynthesisError instanceof OriginProviderError
                  ? buildOriginProviderFailureDiagnostic(initialSynthesisError).failoverAttempts
                  : [];
              synthesisProviderAttempts = initialAttempts;
              let retryOutcome: GroundedResearchSynthesisProviderRetryOutcome | null = null;
              const providerRetryStartedAt = now();
              try {
                retryOutcome = researchRemainingMs() < ORIGIN_RESEARCH_RETRY_MIN_REMAINING_MS
                  ? { kind: "skipped", skipDetail: "time-budget" }
                  : await synthesisProviderRetryExecutor(
                  synthesisRequest,
                  initialSynthesisError,
                  Math.max(0, now() - groundedStartedAt),
                );
                if (retryOutcome.kind === "executed") {
                  // The retry's bare route-2/route-3 results are
                  // verified by the records assertion, which
                  // dispatches per result shape (R-PR-5).
                  assertGroundedResearchRecordsZeroCost(retryOutcome.result, synthesisPlan.plan.modelId);
                  // Round-6 measure 6-1a: a SUCCESSFUL provider retry
                  // joins the attempt record too. The bare route
                  // result carries no attempts array of its own, so
                  // the entry is built from its routing evidence and
                  // the executor call's measured duration — the same
                  // whitelist reduction as every other entry — while
                  // a composite retry result (which does carry
                  // attempts) is summarized from those instead.
                  const retryAttemptSummaries = summarizeOriginProviderAttempts(retryOutcome.result.attempts);
                  synthesisProviderAttempts = [
                    ...synthesisProviderAttempts,
                    ...(retryAttemptSummaries.length > 0
                      ? retryAttemptSummaries
                      : summarizeOriginProviderAttempts([{
                          providerId: retryOutcome.route === 2
                            ? ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID
                            : ORIGIN_GROQ_FREE_PROVIDER_ID,
                          modelId: retryOutcome.result.routingEvidence?.servedModel
                            ?? (retryOutcome.route === 2 ? ORIGIN_CLOUDFLARE_FREE_MODEL : ORIGIN_GROQ_FREE_MODEL_ID),
                          outcome: "succeeded",
                          transportRequestCount: retryOutcome.result.transportRequestCount,
                          durationMs: Math.max(0, now() - providerRetryStartedAt),
                        }])),
                  ];
                }
              } catch {
                retryOutcome = null;
                synthesisProviderRetryFailed = true;
              }
              if (!retryOutcome) {
                console.warn("[origin-chat] research synthesis provider retry failed", {
                  requestId,
                  code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
                });
                throw initialSynthesisError;
              }
              if (retryOutcome.kind === "skipped") {
                synthesisProviderRetrySkipDetail = retryOutcome.skipDetail;
                console.info("[origin-chat] research synthesis provider retry skipped", {
                  requestId,
                  synthesisProviderRetrySkipDetail: retryOutcome.skipDetail,
                  code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
                });
                throw initialSynthesisError;
              }
              if (retryOutcome.kind === "failed") {
                // The retry executed on the other route and failed
                // there too: the standing landing is unchanged (the
                // original error is rethrown), but the retry's
                // attempt now joins the response's routing record
                // (round-5 measure 5-2a) instead of vanishing.
                synthesisProviderRetryFailed = true;
                synthesisProviderAttempts = [
                  ...initialAttempts,
                  {
                    providerId: retryOutcome.route === 2
                      ? ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID
                      : ORIGIN_GROQ_FREE_PROVIDER_ID,
                    modelId: retryOutcome.route === 2
                      ? ORIGIN_CLOUDFLARE_FREE_MODEL
                      : ORIGIN_GROQ_FREE_MODEL_ID,
                    outcome: "failed",
                    errorCode: retryOutcome.errorCode,
                  },
                ];
                console.warn("[origin-chat] research synthesis provider retry attempt failed", {
                  requestId,
                  synthesisProviderRetryRoute: retryOutcome.route,
                  code: retryOutcome.errorCode,
                });
                throw initialSynthesisError;
              }
              synthesisProviderRetryRoute = retryOutcome.route;
              console.info("[origin-chat] research synthesis provider retry executed", {
                requestId,
                synthesisProviderRetryRoute: retryOutcome.route,
                code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
              });
              initialSynthesisResult = retryOutcome.result;
            }
            // Adoption gate (synthesis salvage, §3; generalized to all
            // line-local failures 2026-11-16): the unchanged citation
            // validator decides; on a line-local failure the salvage helper
            // may remove the unit lines that individually fail validation
            // and re-run the same validator. Adopted text — salvaged or
            // not — has passed the identical gate.
            const initialAdoption = adoptGroundedResearchSynthesis(
              initialSynthesisResult.text,
              grounded.sources,
              quoteFirstContext ? { quoteFirst: quoteFirstContext } : undefined,
            );
            // Feedback retry (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2): when
            // the adoption gate still rejects the synthesis, the shared
            // helper may make exactly one corrective retry — scan-based
            // rejection reasons only, never the failed draft itself, so
            // the model rewrites from scratch — inside
            // its time gate and kill switch. It returns the final verdict
            // and the execution result to consume; when the retry also
            // fails, the initial verdict stands unchanged.
            const retryOutcome = await executeGroundedResearchSynthesisWithRetry(synthesisRetryExecutor, {
              initialRequest: synthesisRequest,
              initialResult: initialSynthesisResult,
              initialAdoption,
              sources: grounded.sources,
              language: grounded.language,
              elapsedMs: Math.max(0, now() - groundedStartedAt),
              timeGateMs: ORIGIN_RESEARCH_DEADLINE_MS - ORIGIN_RESEARCH_RETRY_MIN_REMAINING_MS,
              enabled: isGroundedResearchSynthesisRetryEnabled(env),
              quoteFirst: quoteFirstContext,
              assertZeroCost: (result) => assertOriginZeroCostExecutionResultWithFailover(result, synthesisPlan.plan.modelId),
              onRetryAttempt: (info) => console.info("[origin-chat] research synthesis retry attempted", {
                requestId,
                synthesisRetryAttempted: true,
                ...info,
              }),
            });
            const adoption = retryOutcome.adoption;
            if (adoption.quoteFirst) {
              // Quote-first observability: the binding report is
              // counts, codes, and the mode only — no answer text,
              // quote text, or question text (the same rule as every
              // synthesis log in this router). In shadow this line is
              // the ONLY effect the contract has on the request's
              // outcome; in enforce it also records delivered removals.
              console.info("[origin-chat] research synthesis quote-first", {
                requestId,
                ...adoption.quoteFirst,
              });
            }
            if (adoption.redactionRemnantsRemoved) {
              // Redaction-remnant scrub observability (A-02 fix):
              // counts only — no answer text, unit text, or marker
              // context is ever logged.
              console.info("[origin-chat] research synthesis redaction remnants scrubbed", {
                requestId,
                redactionRemnantsRemoved: adoption.redactionRemnantsRemoved,
                redactionUnitsDropped: adoption.redactionUnitsDropped ?? 0,
              });
            }
            // The execution result the rest of this branch consumes: the
            // retry's when a retry ran and was adopted, otherwise the
            // initial one.
            const synthesisResult = retryOutcome.result;
            synthesisExecutionResult = synthesisResult;
            synthesisExecutionPlan = synthesisRequest.plan;
            // Round-6 measure 6-1a: record the successful executions'
            // attempts — durations included — so the success-duration
            // distribution is measurable from the response, not only
            // the failure breakdown. On the pure-success path the
            // record is built from every execution in order (initial
            // dispatch, then the feedback retry's when one executed);
            // when a provider failure already populated it (the
            // provider-retry success above), only the feedback
            // retry's attempts are still missing and are appended.
            if (synthesisProviderAttempts.length === 0) {
              const successAttempts = summarizeOriginProviderAttempts(initialSynthesisResult.attempts);
              if (retryOutcome.retryResult && retryOutcome.retryResult !== initialSynthesisResult) {
                successAttempts.push(...summarizeOriginProviderAttempts(retryOutcome.retryResult.attempts));
              }
              if (successAttempts.length > 0) synthesisProviderAttempts = successAttempts;
            } else if (retryOutcome.retryResult && retryOutcome.retryResult !== initialSynthesisResult) {
              synthesisProviderAttempts = [
                ...synthesisProviderAttempts,
                ...summarizeOriginProviderAttempts(retryOutcome.retryResult.attempts),
              ];
            }
            // Rank-form guarantee (2027-01-02 re-inspection,
            // 4.8/10 major defect): a synthesis draft for a
            // rank-order question that states no rank at all
            // (an excerpt list / prose without 「N位」) is not
            // adopted as the final answer, however clean its
            // citations are — the deterministic rank landing
            // below answers in rank form or abstains in rank
            // form instead.
            const rankFormMissing = adoption.adopted === true
              && grounded.language === "ja"
              && isRankOrderQuestion(lastUserMessage)
              && !rankAnswerHasRankForm(adoption.text);
            if (rankFormMissing) {
              console.warn("[origin-chat] research synthesis discarded: rank-order question without rank form", {
                requestId,
                researchTier: "T3",
                researchOutcome: "PARTIAL",
              });
            }
            if (adoption.adopted === true && !rankFormMissing) {
              // Fact-ledger L3 (shadow): the deterministic claim →
              // fact correspondence check, independent of the
              // citation-structure gate that adopted the text
              // (§55's separation). Counts and finding kinds only —
              // no answer text — and the delivered text is never
              // changed by it in this stage.
              const claimVerification = verifyOriginAnswerClaimsAgainstFacts({
                answerText: adoption.text,
                sources: grounded.sources,
                question: lastUserMessage,
              });
              console.info("[origin-chat] fact claim verification (shadow)", {
                requestId,
                claimVerificationVerdict: claimVerification.verdict,
                claimsChecked: claimVerification.claimsChecked,
                supportedCount: claimVerification.supportedCount,
                componentBackedCount: claimVerification.componentBackedCount,
                findingKinds: claimVerification.findings.map((finding) => finding.kind),
              });
              // Fact-ledger L5 (shadow): the name verification for
              // the superlative-name question shape (D-03). Only
              // computed when the question is that shape; the
              // confirmed names are source-derived (public facts),
              // the asserted names stay out of the log.
              const nameVerification = verifyOriginAnswerNames({
                answerText: adoption.text,
                sources: grounded.sources,
                question: lastUserMessage,
              });
              if (nameVerification.category !== null) {
                console.info("[origin-chat] fact name verification (shadow)", {
                  requestId,
                  nameVerificationVerdict: nameVerification.verdict,
                  nameCategory: nameVerification.category,
                  confirmedNames: nameVerification.confirmedNames,
                  findingKinds: nameVerification.findings.map((finding) => finding.kind),
                });
              }
              // Fact-ledger arbitration on the T0 path (shadow;
              // additional measure A, register §75): the ledger's
              // L2 rules consulted for the adopted synthesis, so a
              // value conflict the answer presents is attributable
              // against what the ledger would have decided. The
              // delivered text is never changed by it, and the
              // consultation imposes no source requirement.
              const ledgerArbitration = arbitrateOriginLedgerForAnswer({
                answerText: adoption.text,
                sources: grounded.sources,
                question: lastUserMessage,
                // The legacy metadata widens questionType to string;
                // by construction it is the grounding's own
                // classification (an OriginSearchQuestionType).
                questionType: (researchResult.grounding?.questionType ?? "no_search") as OriginSearchQuestionType,
              });
              console.info("[origin-chat] fact ledger arbitration (shadow)", {
                requestId,
                ledgerArbitrationApplicable: ledgerArbitration.applicable,
                ledgerArbitrationReferenced: ledgerArbitration.referenced,
                ledgerArbitrationOutcome: ledgerArbitration.outcome,
                ledgerArbitrationBasis: ledgerArbitration.basis,
                ledgerArbitrationConflict: ledgerArbitration.conflictDetected,
                ledgerArbitrationPreferredValue: ledgerArbitration.preferredValue,
                ledgerArbitrationAnswerAgrees: ledgerArbitration.answerAgreesWithPreferred,
              });
              const verificationReason = grounded.language === "en"
                ? "Citation structure was checked against the retrieved source information; factual truth and publisher authority were not independently verified."
                : "取得した出典情報との引用構造の一致を確認しました。主張の真偽や媒体の権威性を独立検証したものではありません。";
              const limitations = [
                grounded.language === "en"
                  ? "Citations were structurally validated against retrieved sources, but claim truth, completeness, and publisher authority were not independently verified."
                  : "引用先が取得済みソースと一致することは機械検証しましたが、主張の真偽・網羅性・媒体の権威性は独立検証していません。",
              ];
              if (adoption.salvaged) {
                // Partial-answer disclosure, worded exactly as the
                // records-path salvage (PR #1327) words it: the delivered
                // text is the verified remainder only, and the envelope
                // says so in plain language.
                limitations.push(grounded.language === "en"
                  ? "This answer shows only the range that could be confirmed; parts that could not be confirmed are not included."
                  : "この回答は確認できた範囲のみを示しており、確認できなかった部分は含めていません。");
              }
              if (grounded.conflicts > 0) {
                limitations.push(grounded.language === "en"
                  ? "Retrieved sources contain structured-value differences that require human review."
                  : "取得ソース間に構造化値の差異があり、人による確認が必要です。");
              }
              let supervisorArtifacts: ReturnType<typeof generateOriginSupervisorArtifactsV2>;
              let artifactFailureCode: string | undefined;
              try {
                supervisorArtifacts = generateOriginSupervisorArtifactsV2(
                  researchRequestedOutputs,
                  lastUserMessage,
                  adoption.text,
                );
              } catch (error) {
                artifactFailureCode = error instanceof Error && /^SUPERVISOR_[A-Z0-9_]+$/.test(error.message)
                  ? error.message
                  : "SUPERVISOR_ARTIFACT_GENERATION_FAILED";
                supervisorArtifacts = {
                  version: ORIGIN_SUPERVISOR_VERSION_V2,
                  status: "partial",
                  artifacts: [],
                  richOutputs: [],
                  completedOutputs: [],
                  pendingOutputs: researchRequestedOutputs.filter((output) =>
                    ["presentation", "document", "spreadsheet", "chart", "image", "application", "website", "dashboard"].includes(output)),
                };
              }
              if (supervisorArtifacts.pendingOutputs.length > 0 || artifactFailureCode) {
                limitations.push(grounded.language === "en"
                  ? `Some requested downstream outputs were not generated: ${supervisorArtifacts.pendingOutputs.join(", ") || "artifact generation blocked"}.`
                  : `一部の後段成果物は生成していません：${supervisorArtifacts.pendingOutputs.join("、") || "成果物生成を安全停止"}。`);
              }
              if (adoption.salvaged) {
                // Completion log for a salvaged adoption (§3.7): counts
                // only — no answer text, unit text, or question text. The
                // unit diagnostics describe the ORIGINAL synthesis text, so
                // uncitedUnits - removedUnits shows how close the text was.
                // After a feedback retry, the adopted text came from the
                // retry execution, so the diagnostics describe its text.
                const unitDiagnostics = diagnoseGroundedResearchSynthesisUnits(synthesisResult.text);
                console.info("[origin-chat] research synthesis completed", {
                  requestId,
                  synthesisSalvaged: true,
                  synthesisSalvageRemovedUnits: adoption.removedUnits,
                  ...(retryOutcome.retried ? { synthesisRetried: true } : {}),
                  totalFactualUnits: unitDiagnostics.totalFactualUnits,
                  citedUnits: unitDiagnostics.citedUnits,
                  uncitedUnits: unitDiagnostics.uncitedUnits,
                  uncitedUnitsWithUrlLike: unitDiagnostics.uncitedUnitsWithUrlLike,
                  // Ladder landing (N-1 §1.2): a salvaged adoption that
                  // passed the R-3 floor guard is tier T0 / ANSWERED.
                  researchTier: "T0",
                  researchOutcome: "ANSWERED",
                });
              }
              if (!adoption.salvaged) {
                // Completion log for a clean adoption (N-1): the landing
                // (tier T0 / outcome ANSWERED) is recorded for every
                // adopted synthesis, not only salvaged ones, so outcome
                // counts can be aggregated per request.
                console.info("[origin-chat] research synthesis completed", {
                  requestId,
                  synthesisSalvaged: false,
                  ...(retryOutcome.retried ? { synthesisRetried: true } : {}),
                  researchTier: "T0",
                  researchOutcome: "ANSWERED",
                });
              }
              // Answer verification (V-PR-2, shadow): an adopted
              // grounded synthesis is a class-A target. Shadow never
              // changes the delivered text; a clean cross-route pass
              // is the only outcome that touches the envelope (the
              // status becomes a truthful "passed"), and everything
              // else leaves the envelope exactly as assembled above —
              // the log line and the routing block carry the outcome.
              let t0VerificationStatus: OriginAnswerVerificationStatus = "not-run";
              let t0VerificationSummary = verificationReason;
              let t0AnswerVerification: Record<string, unknown> | null = null;
              if (resolveOriginAnswerVerificationEffectiveMode(env) === "shadow") {
                const verificationOutcome = await runOriginAnswerVerificationShadow({
                  requestId,
                  path: "research",
                  answerClass: "A",
                  question: lastUserMessage,
                  answerText: adoption.text,
                  sources: answerVerificationSources(grounded.sources),
                  generationResult: synthesisResult,
                  sourcePlan: synthesisRequest.plan,
                  language: grounded.language,
                }, { env, nowMs: now(), verify: options.answerVerification?.verify, readDailyNeuronsUsed: options.answerVerification?.readDailyNeuronsUsed });
                t0AnswerVerification = verificationOutcome.metadata;
                if (verificationOutcome.envelopeEffect === "pass") {
                  t0VerificationStatus = "passed";
                  t0VerificationSummary = grounded.language === "en"
                    ? "Citation structure was checked against the retrieved source information, and a different AI from the one that wrote this answer checked its content."
                    : "取得した出典情報との引用構造の一致を確認し、回答したAIとは別のAIが内容を確認しました。";
                }
              }
              return res.json({
                content: adoption.text,
                artifacts: supervisorArtifacts.artifacts,
                supervisor: {
                  version: ORIGIN_SUPERVISOR_VERSION_V2,
                  status: supervisorArtifacts.status,
                  freeOnly: true,
                  costUsd: 0,
                  paidFallbackUsed: false,
                  automaticProviderRetries: 0,
                  steps: [
                    {
                      id: "research",
                      status: "completed",
                      evidenceCount: grounded.sourceCount,
                      provider: grounded.provider,
                    },
                    {
                      id: "synthesis",
                      status: "completed",
                      citationValidated: true,
                      providerAttempts: providerAttemptCount(synthesisResult),
                  providerTransportRequests: synthesisResult.transportRequestCount,
                    },
                    {
                      id: "artifact",
                      status: supervisorArtifacts.status,
                      artifactCount: supervisorArtifacts.artifacts.length,
                      completedOutputs: supervisorArtifacts.completedOutputs,
                      pendingOutputs: supervisorArtifacts.pendingOutputs,
                      ...(artifactFailureCode ? { failureCode: artifactFailureCode } : {}),
                    },
                  ],
                },
                answer: answerEnvelope(
                  adoption.text,
                  grounded.language,
                  t0VerificationStatus,
                  t0VerificationSummary,
                  grounded.evidence,
                  limitations,
                  grounded.nextActions,
                  supervisorArtifacts.richOutputs,
                ),
                routing: {
                  model: synthesisPlan.plan.providerLabel,
                  reason: retryOutcome.retried
                    ? grounded.language === "en"
                      ? "Synthesized retrieved public evidence with verified zero-cost model executions: the initial run plus one validation-feedback retry."
                      : "取得済み公開証拠を、検証済み$0モデルの2回実行（初回と検証フィードバックによる再試行）で統合しました。"
                    : grounded.language === "en"
                      ? "Synthesized retrieved public evidence with one verified zero-cost model execution."
                      : "取得済み公開証拠を、検証済み$0モデル1回だけで統合しました。",
                  score: null,
                  timeMs: Math.max(0, now() - synthesisStartedAt),
                  cost: synthesisResult.actualCostUsd,
                  providerId: synthesisPlan.plan.providerId,
                  modelId: synthesisPlan.plan.modelId,
                  taskType: synthesisPlan.plan.taskType,
                  actualCostUsd: synthesisResult.actualCostUsd,
                  costEvidenceStatus: "NOT_MEASURED",
                  estimatedCostUsd: synthesisPlan.plan.estimatedCostUsd,
                  freeOnly: true,
                  traceId: requestId,
                  verificationStatus: t0VerificationStatus,
                  ...(t0AnswerVerification ? { answerVerification: t0AnswerVerification } : {}),
                  answerMode: "research",
                  verificationLevel: "evidence-required",
                  sourceCount: grounded.sourceCount,
                  researchProvider: grounded.provider,
                  conflictCount: grounded.conflicts,
                  ...(researchResult.grounding ? { searchGrounding: researchResult.grounding, groundingObservation: groundingObservationForResponse(researchResult, grounded.sources) } : {}),
                  synthesisStatus: "citation-validated",
                  claimVerification: {
                    verdict: claimVerification.verdict,
                    claimsChecked: claimVerification.claimsChecked,
                    supportedCount: claimVerification.supportedCount,
                    componentBackedCount: claimVerification.componentBackedCount,
                    findingKinds: claimVerification.findings.map((finding) => finding.kind),
                  },
                  ...(nameVerification.category !== null
                    ? {
                        nameVerification: {
                          verdict: nameVerification.verdict,
                          category: nameVerification.category,
                          confirmedNames: nameVerification.confirmedNames,
                          findingKinds: nameVerification.findings.map((finding) => finding.kind),
                        },
                      }
                    : {}),
                  ledgerArbitration: {
                    applicable: ledgerArbitration.applicable,
                    applicationReason: ledgerArbitration.applicationReason,
                    referenced: ledgerArbitration.referenced,
                    recordCount: ledgerArbitration.recordCount,
                    conflictDetected: ledgerArbitration.conflictDetected,
                    outcome: ledgerArbitration.outcome,
                    basis: ledgerArbitration.basis,
                    preferredValue: ledgerArbitration.preferredValue,
                    preferredUnit: ledgerArbitration.preferredUnit,
                    answerValues: ledgerArbitration.answerValues,
                    answerAgreesWithPreferred: ledgerArbitration.answerAgreesWithPreferred,
                  },
                  researchTier: "T0",
                  researchOutcome: "ANSWERED",
                  synthesisSourceCount: adoption.usedSourceIds.length,
                  ...(adoption.salvaged ? { synthesisSalvaged: true, synthesisSalvageRemovedUnits: adoption.removedUnits } : {}),
                  ...(adoption.citationMarkersRepaired ? { synthesisCitationMarkersRepaired: adoption.citationMarkersRepaired } : {}),
                  ...(retryOutcome.retried ? { synthesisRetried: true } : {}),
                  ...(synthesisProviderRetryRoute ? { synthesisProviderRetried: true, synthesisProviderRetryRoute } : {}),
                  providerDataPolicy: synthesisResult.providerDataPolicy,
                  providerRouting: synthesisResult.routingEvidence,
                  usage: synthesisResult.usage,
                  providerAttempts: providerAttemptCount(synthesisResult),
                  ...(synthesisResult.attempts ? { providerRouteAttempts: synthesisResult.attempts } : {}),
                  ...(synthesisProviderAttempts.length > 0 ? { synthesisProviderAttempts } : {}),
                  ...(synthesisPayloadChars !== undefined ? { synthesisPayloadChars } : {}),
                  ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}),
                  requestedOutputs: researchRequestedOutputs,
                  supervisorMode: researchRequestedOutputs.length > 0 ? ORIGIN_SUPERVISOR_VERSION_V2 : "research-only",
                  supervisorStatus: supervisorArtifacts.status,
                  generatedOutputs: supervisorArtifacts.completedOutputs,
                  pendingOutputs: supervisorArtifacts.pendingOutputs,
                  ...(artifactFailureCode ? { artifactFailureCode } : {}),
                  downstreamDeliverablePending: supervisorArtifacts.pendingOutputs.length > 0 || Boolean(artifactFailureCode),
                },
              });
            }
            synthesisStatus = "citation-validation-failed";
            // The discard keeps the FIRST validation failure code (§3.7);
            // a salvage abort is recorded separately, counts and code only.
            synthesisFailureCode = adoption.adopted === false ? adoption.failureCode : "RANK_FORM_MISSING";
            // Round-3 measure D: the same salvage / retry attribution
            // the log lines below carry, hoisted so the final
            // response's routing block can carry it to the client.
            if (adoption.adopted === false && adoption.salvageAttempted) {
              synthesisSalvageAttempted = true;
              synthesisSalvageRemovedUnits = adoption.salvageRemovedUnits;
              synthesisSalvageAbortCode = adoption.salvageAbortCode;
              synthesisRemainingUncitedUnits = adoption.remainingUncitedUnits;
            }
            if (retryOutcome.retried) {
              synthesisRetried = true;
              synthesisRetryFailureCode = retryOutcome.retryFailureCode;
            } else if (retryOutcome.retrySkipped) {
              synthesisRetrySkipped = retryOutcome.retrySkipped;
            }
            if (adoption.adopted === false && adoption.salvageAttempted) {
              console.warn("[origin-chat] research synthesis salvage aborted", {
                requestId,
                salvageAttempted: true,
                salvageRemovedUnits: adoption.salvageRemovedUnits,
                ...(adoption.salvageAbortCode ? { salvageAbortCode: adoption.salvageAbortCode } : {}),
                ...(adoption.remainingUncitedUnits !== undefined ? { remainingUncitedUnits: adoption.remainingUncitedUnits } : {}),
              });
            }
            // Discard diagnostics (counts only): how many factual units the
            // synthesis had, how many were uncited, and whether the uncited
            // ones were source-list-like lines rather than body sentences.
            // After a feedback retry, the retry outcome is recorded too —
            // its failure code, the retry text's unit counts, or the reason
            // an eligible retry did not fire — plus the initial dispatch
            // duration, so the retry time gate can be calibrated later
            // (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2.6).
            const unitDiagnostics = diagnoseGroundedResearchSynthesisUnits(initialSynthesisResult.text);
            console.warn("[origin-chat] research synthesis discarded", {
              requestId,
              code: synthesisFailureCode,
              // Landing after this discard is the tier-T3 extractive
              // partial answer (N-1 §1.1).
              researchTier: "T3",
              researchOutcome: "PARTIAL",
              // DR-P08 observability: how thick the evidence was
              // when validation rejected the synthesis (counts only).
              sourceExcerptChars: grounded.sources.map((source) => source.excerpt.length),
              ...(researchResult.entityPrimaryExpansion ? { entityPrimaryExpansion: researchResult.entityPrimaryExpansion.status } : {}),
              totalFactualUnits: unitDiagnostics.totalFactualUnits,
              citedUnits: unitDiagnostics.citedUnits,
              uncitedUnits: unitDiagnostics.uncitedUnits,
              uncitedUnitsWithUrlLike: unitDiagnostics.uncitedUnitsWithUrlLike,
              ...(initialSynthesisResult.attempts
                ? { synthesisInitialDurationMs: initialSynthesisResult.attempts.reduce((sum, attempt) => sum + (attempt.durationMs ?? 0), 0) }
                : {}),
              ...(retryOutcome.retried
                ? {
                    synthesisRetryAttempted: true,
                    ...(retryOutcome.retryFailureCode ? { synthesisRetryFailureCode: retryOutcome.retryFailureCode } : {}),
                    ...(retryOutcome.retryError ? { synthesisRetryError: true } : {}),
                    ...(retryOutcome.retryUnitDiagnostics
                      ? {
                          retryTotalFactualUnits: retryOutcome.retryUnitDiagnostics.totalFactualUnits,
                          retryCitedUnits: retryOutcome.retryUnitDiagnostics.citedUnits,
                          retryUncitedUnits: retryOutcome.retryUnitDiagnostics.uncitedUnits,
                          retryUncitedUnitsWithUrlLike: retryOutcome.retryUnitDiagnostics.uncitedUnitsWithUrlLike,
                        }
                      : {}),
                  }
                : {}),
              ...(retryOutcome.retrySkipped
                ? { synthesisRetrySkipped: retryOutcome.retrySkipped, synthesisRetryElapsedMs: retryOutcome.elapsedMs }
                : {}),
            });
          } catch (error) {
            synthesisStatus = "provider-failed";
            synthesisFailureCode = error instanceof OriginProviderError ? error.code : "PROVIDER_INTERNAL_ERROR";
            // Round-5 measure 5-2a: when the provider-retry layer
            // above did not already record the attempts (the error
            // came from the feedback retry's own execution, which
            // runs after that layer), take them from this error so
            // the response routing still names the tried routes.
            if (synthesisProviderAttempts.length === 0 && error instanceof OriginProviderError) {
              synthesisProviderAttempts = buildOriginProviderFailureDiagnostic(error).failoverAttempts;
            }
            // Observability (RESEARCH_FLOOR_DESIGN_2026-11-17 §3 R-0):
            // same failover-attempt summary as the records path above, so
            // a PROVIDER_RATE_LIMITED unavailability (failure type T-1)
            // can be attributed to the route that actually failed.
            console.warn("[origin-chat] research synthesis unavailable; source-list fallback retained", {
              requestId,
              code: synthesisFailureCode,
              researchTier: "T3",
              researchOutcome: "PARTIAL",
              ...(error instanceof OriginProviderError ? { failureDiagnostic: buildOriginProviderFailureDiagnostic(error) } : {}),
            });
          }
        } else {
          synthesisStatus = "plan-unavailable";
          synthesisFailureCode = synthesisPlan.code;
        }
      } else if (!researchSynthesis) {
        synthesisStatus = "disabled";
      } else if (synthesisDeadlineBlocked) {
        synthesisFailureCode = "RESEARCH_DEADLINE";
      }

      // PR-4, T3 site: reaching this assembly means the synthesis
      // was not adopted (an adopted answer returns earlier), so the
      // body would be the tier-T3 extractive partial answer. Try the
      // template over ALL kept sources — not the partial answer's
      // top-three slice, whose cap is what starved round 5's F-03 of
      // its current value (PR-2 correction).
      // Comparison main route precedence (register §100
      // follow-up): when the per-company route ran, the standing
      // content is already the deterministic comparison table —
      // the recovery layers below exist to rescue shapes that
      // would otherwise land on the sources-only partial answer,
      // and this shape no longer does.
      if (recoveryTemplateMode !== "off" && grounded.sourceCount > 0 && !researchResult.comparison) {
        tryRecoveryTemplateAtSite("t3", grounded.sources);
      }
      // P3-1 (WEEKLY_INSPECTION_P3_DESIGN_2026-11-23 §3.2): the
      // deterministic direct-answer layer, in the same sequence as
      // the other recovery sites — after the PR-4 template trial,
      // before the PR-5 conditional. The layer derives its
      // candidate only from the KEPT sources' own stated answers
      // (the freshness gate's dropped candidates are never
      // re-judged here) and spends no generation, so it can observe
      // the answers the retrieved sources already confirm when the
      // synthesis was not adopted. This stage wires the observation
      // only: with the mode off the layer is not called at all (no
      // extraction cost); in shadow — and, at this stage, in
      // enforce as well — the attempt is computed and logged and
      // the delivered answer stays byte-identical, because enforce
      // delivery (P3-3) and, for the incumbent class, the
      // verified-claim channel designed with the G-1 track (§3.4)
      // are later stages. The attempt's rendered text is never
      // used here.
      const directAnswerMode = resolveResearchDirectAnswerMode(env);
      if (directAnswerMode !== "off" && grounded.sourceCount > 0) {
        const directAnswerAttempt = tryResearchDirectAnswer({
          question: lastUserMessage,
          sources: grounded.sources,
          language: grounded.language,
          mode: directAnswerMode,
          env,
          requestId,
        });
        logResearchDirectAnswerShadow({ requestId, attempt: directAnswerAttempt });
      }
      // PR-5, T3 site: the partial answer below would list excerpts
      // from the kept sources; when the question names an entity
      // that appears in NONE of them, those excerpts are about
      // other things (round 5's I-01/I-02/I-03 listed foldable-phone
      // articles, a different benefit system, a different subway
      // line), and the conditional nonexistence statement replaces
      // the partial answer instead.
      if (recoveryRefusalMode !== "off" && grounded.sourceCount > 0 && !recoveryTemplate) {
        const entity = detectNamedEntity(lastUserMessage);
        if (entity) {
          adoptRecoveryConditional(
            "t3",
            "nonexistence",
            buildNonexistenceConditionalAnswer({
              question: lastUserMessage,
              entityName: entity,
              sources: grounded.sources,
              language: grounded.language,
            }),
          );
        }
      }
      // K-06 案A (SOURCES_ONLY_FALLBACK_DIAGNOSIS_2026-11-25): the
      // deterministic reconstruction. Reaching this assembly means
      // the synthesis was not adopted, so the body would be the
      // sources-only partial answer; before settling there, assemble
      // an answer from the retrieved evidence itself — the value
      // vote's confirmed scalar and/or the evidence packet's
      // verbatim, question-keyed source sentences — with no new
      // generation. Only the cases that land on the partial answer
      // today are eligible (an adopted synthesis returned earlier;
      // the PR-4 template and the PR-5 conditionals keep their
      // precedence), the publication gate still applies, and when
      // the reconstruction does not establish — or the gate holds
      // it — the partial answer below stands unchanged.
      let researchReconstruction: { content: string; via: "value-vote" | "ledger-partial" | "packet-sentences" | "rank-list" | "commercial-abstention"; factLedger?: import("../research/originFactLedger.js").OriginFactLedgerObservation } | null = null;
      // Rank-form guarantee (2027-01-02 re-inspection, 4.8/10
      // major defect, regressing from 7.7): Q1's final answer
      // was the sources-only excerpt list (out-of-scope lakes
      // mixed in), not a ranking. The rank landing used to be
      // conditional — a fired scalar template / conditional /
      // comparison route, or a publication-gate hold on the
      // rank text, each silently returned the excerpt list as
      // the final answer. For a rank-order question the
      // deterministic rank landing now runs unconditionally
      // (whenever sources exist), outranks those landings in
      // the body precedence below, and a gate hold on the rank
      // text falls to the fixed rank-form abstention — never
      // to the excerpt list.
      const rankOrderQuestion = grounded.language === "ja" && isRankOrderQuestion(lastUserMessage);
      if (grounded.sourceCount > 0 && (rankOrderQuestion
        || (!recoveryTemplate && !recoveryConditional && !recoveryProcedureConditional && !researchResult.comparison))) {
        const reconstructionAttempt = tryGroundedResearchReconstruction({
          question: lastUserMessage,
          sources: grounded.sources,
          language: grounded.language,
          nowMs: now(),
        });
        console.info("[origin-chat] research reconstruction", {
          requestId,
          reconstructionEstablished: reconstructionAttempt.established,
          ...(reconstructionAttempt.via ? { reconstructionVia: reconstructionAttempt.via } : {}),
          reconstructionSentenceCount: reconstructionAttempt.sentenceCount,
          reconstructionVoteFired: reconstructionAttempt.voteFired,
          reconstructionVoteType: reconstructionAttempt.voteType,
          ...(reconstructionAttempt.voteReason ? { reconstructionVoteReason: reconstructionAttempt.voteReason } : {}),
          ...(reconstructionAttempt.factLedger ? { factLedger: reconstructionAttempt.factLedger } : {}),
          synthesisStatus,
          ...(synthesisFailureCode ? { synthesisFailureCode } : {}),
          researchTier: grounded.landing.tier,
        });
        if (reconstructionAttempt.established && reconstructionAttempt.text && reconstructionAttempt.via) {
          const reconstructionGate = applyOriginPublicationGate({
            requestId,
            answerText: reconstructionAttempt.text,
            query: lastUserMessage,
            language: grounded.language,
            env,
          });
          if (reconstructionGate.held) {
            console.warn("[origin-chat] research reconstruction held by publication gate", {
              requestId,
              publicationGateFiringKinds: reconstructionGate.firingKinds,
            });
            // Rank-form guarantee: a held rank text falls to
            // the fixed rank-form abstention (no factual
            // claim, nothing for the gate to hold), never to
            // the excerpt list.
            const rankAbstention = rankOrderQuestion
              ? buildRankOrderAbstention(lastUserMessage, grounded.language)
              : null;
            if (rankAbstention) {
              researchReconstruction = { content: rankAbstention, via: "rank-list" };
            }
          } else {
            researchReconstruction = {
              content: reconstructionAttempt.text,
              via: reconstructionAttempt.via,
              ...(reconstructionAttempt.factLedger ? { factLedger: reconstructionAttempt.factLedger } : {}),
            };
          }
        }
      }
      if (rankOrderQuestion && grounded.sourceCount > 0 && !researchReconstruction) {
        // Last-resort rank-form guarantee: whatever kept the
        // reconstruction from establishing, a rank-order
        // question with sources still never lands on the
        // excerpt list.
        const rankAbstention = buildRankOrderAbstention(lastUserMessage, grounded.language);
        if (rankAbstention) {
          researchReconstruction = { content: rankAbstention, via: "rank-list" };
        }
      }
      const digestReason = recoveryTemplate && researchReconstruction?.via !== "rank-list"
        ? (grounded.language === "en"
          ? "Answered directly with the latest published value confirmed across multiple independent sources, with the sources shown."
          : "複数の独立した出典で一致した直近の公表値を、出典を明示して直接回答しました。")
        : recoveryConditional
          ? recoveryConditional.kind === "nonexistence"
            ? (grounded.language === "en"
              ? "Public sources were checked, but none showed that the named entity exists, so the answer states conditionally that it appears not to exist."
              : "公表情報を確認しましたが、設問の実体の存在を示す出典が見つからなかったため、不存在と考えられる旨を条件付きで明示しました。")
            : (grounded.language === "en"
              ? "The outcome is not decided yet, so the answer states that no confirmed information exists."
              : "結果がまだ確定していない事柄のため、確定情報は存在しない旨を明示しました。")
        : recoveryCalculation
          ? (grounded.language === "en"
            ? "Sources could not be retrieved, but the question supplies every value it needs, so the answer was computed deterministically from those values."
            : "出典は取得できませんでしたが、ご質問に含まれる数値から決定的に計算して回答しました。")
          : researchReconstruction
            ? researchReconstruction.via === "commercial-abstention"
              ? (grounded.language === "en"
                ? "The retrieved sources did not state the commercial figure asked about, so the answer explicitly abstains instead of quoting unrelated source text."
                : "取得した出典にご質問の商用数値の記述がなかったため、無関係な出典引用を返さず、確認できない旨を明示しました。")
              : researchReconstruction.via === "value-vote"
              ? (grounded.language === "en"
                ? `${grounded.reason} AI synthesis was not adopted; the answer was assembled deterministically from the retrieved sources' own statements and a published value confirmed across multiple sources.`
                : `${grounded.reason} AI統合は採用せず、取得した出典の記述と、複数の出典で一致した公表値から決定的に組み立てて回答しました。`)
              : (grounded.language === "en"
                ? `${grounded.reason} AI synthesis was not adopted; the answer was assembled deterministically from the retrieved sources' own statements.`
                : `${grounded.reason} AI統合は採用せず、取得した出典の記述そのものから決定的に組み立てて回答しました。`)
          : synthesisStatus === "not-run"
            ? grounded.reason
            : grounded.language === "en"
              ? `${grounded.reason} AI synthesis was not adopted; the retrieved source list is shown instead.`
              : `${grounded.reason} AI統合は採用せず、取得した出典の一覧を表示しています。`;
      const digestLimitations = recoveryTemplate
        ? [grounded.language === "en"
          ? "The value shown is the latest published figure confirmed across multiple sources. Please check the official announcement for the definitive information."
          : "表示した値は、複数の出典で一致した直近の公表値です。確定の情報は公式の発表でご確認ください。"]
        : recoveryConditional
          ? [recoveryConditional.kind === "nonexistence"
            ? (grounded.language === "en"
              ? "The existence check covered the public sources that could be retrieved; a different name or spelling may not be found."
              : "存在の確認は、取得できた公開情報の範囲で行っています。名称や表記が異なると、見つけられない場合があります。")
            : (grounded.language === "en"
              ? "Please check the official announcement once the result is final."
              : "結果が確定した後は、公式の発表でご確認ください。")]
          : recoveryCalculation
          ? [grounded.language === "en"
            ? "This is a calculation from the values stated in the question itself; no external source was retrieved."
            : "ご質問に含まれる数値に基づく計算結果です。外部の出典は取得できていません。"]
          : researchReconstruction
          ? [grounded.language === "en"
            ? "AI synthesis was not adopted, so this answer is assembled only from the retrieved sources' own verbatim statements and values confirmed across multiple sources; claim truth, completeness, and publisher authority were not independently verified."
            : "AI統合が採用できなかったため、この回答は取得した出典の記述（原文のまま）と、複数の出典で一致した値だけで組み立てています。主張の真偽・網羅性・媒体の権威性は独立検証していません。",
            ...(researchNeedsDownstreamDeliverable ? [grounded.language === "en"
              ? "The requested downstream deliverable was not generated because the bounded synthesis stage was unavailable; only retrieved evidence is shown."
              : "要求された後段成果物は、範囲限定の統合ステージを利用できなかったため生成しておらず、取得済み証拠だけを表示しています。"] : [])]
          : researchNeedsDownstreamDeliverable
          ? [...grounded.limitations, grounded.language === "en"
            ? "The requested downstream deliverable was not generated because the bounded synthesis stage was unavailable; only retrieved evidence is shown."
            : "要求された後段成果物は、範囲限定の統合ステージを利用できなかったため生成しておらず、取得済み証拠だけを表示しています。"]
          : grounded.limitations;
      const responseEvidence = recoveryTemplate
        ? recoveryTemplate.attempt.confirmingSources.map((source) => ({
            label: source.title,
            sourceUrl: source.url,
            evidenceLevel: "provided" as const,
            checks: {
              safeUrl: "passed" as const,
              content: "not-run" as const,
              freshness: "not-run" as const,
              claimSupport: "not-run" as const,
            },
          }))
        : recoveryConditional
          ? // A conditional answer (nonexistence / undetermined)
            // cites no source: listing the retrieved-but-unrelated
            // sources as its evidence would repeat the round-5
            // failure it exists to correct.
            []
          : recoveryCalculation
            ? // A computed answer cites no source either: it is
              // derived from the question's own supplied values.
              []
            : grounded.evidence;
      // Terminal guarantee (N-1, CONSULT_ADOPTION_DESIGN_2026-11-17
      // §1.4): this return is the research path's final assembly, and it
      // structurally cannot emit an empty or shell-only body (failure
      // type T-8 / case F-12). The grounded body is the tier-T4 hold
      // text when no sources were usable and the tier-T3 extractive
      // partial answer otherwise — both substantive by construction —
      // and the guard replaces anything else with the tier-T4 hold text
      // and re-lands the outcome on ABSTAIN.
      const recoveryBody =
        // Rank-form guarantee: the rank landing outranks the
        // scalar template / conditional / calculation landings
        // for a rank-order question (none of them answers in
        // rank form).
        (researchReconstruction?.via === "rank-list" ? researchReconstruction.content : null) ??
        recoveryTemplate?.content ??
        recoveryConditional?.content ??
        recoveryCalculation?.content ??
        researchReconstruction?.content ??
        (recoveryProcedureConditional
          ? buildProcedureConditionalAnswer({ baseText: grounded.content, language: grounded.language })
          : grounded.content);
      const terminal = ensureGroundedResearchTerminalBody(recoveryBody, () =>
        buildGroundedResearchAbstainAnswer({ query: lastUserMessage, language: grounded.language, reason: "provider-error" }));
      // PR-5 empty-body post-guard (F-12): a second, explicit
      // defense behind the terminal guard — this final assembly
      // must not emit an empty body even if the guard's fallback
      // contract ever changes. Round 5's F-12 was an HTTP 200 with
      // an empty body; whatever layer produced it, this exit now
      // rebuilds the tier-T4 hold text instead of delivering
      // emptiness.
      let terminalContent = terminal.content;
      let terminalGuardFired = terminal.guardFired;
      // Research-latency design §1.2: when time ran out and the body
      // is the standing sources floor (no adopted synthesis, no
      // deterministic template / conditional / calculation /
      // reconstruction — those are verified answers, not the floor),
      // the floor is delivered with the honest deadline note in
      // front, and the phased stream says so before the payload.
      const researchOutOfTime = researchDeadlineExceeded || researchRemainingMs() <= ORIGIN_RESEARCH_RESERVE_MS;
      if (
        researchOutOfTime &&
        grounded.sourceCount > 0 &&
        !recoveryTemplate &&
        !recoveryConditional &&
        !recoveryCalculation &&
        !researchReconstruction &&
        !terminalGuardFired
      ) {
        researchDeadlineExceeded = true;
        terminalContent = `${grounded.language === "en" ? ORIGIN_RESEARCH_DEADLINE_NOTE_EN : ORIGIN_RESEARCH_DEADLINE_NOTE_JA}\n\n${terminalContent}`;
        emitResearchPhase("sources-only");
      }
      if (!terminalContent.trim()) {
        terminalContent = buildGroundedResearchAbstainAnswer({ query: lastUserMessage, language: grounded.language, reason: "provider-error" });
        terminalGuardFired = true;
        console.warn("[origin-chat] research terminal post-guard fired", {
          requestId,
          sourceCount: grounded.sourceCount,
        });
      }
      const landing: OriginResearchLanding = terminalGuardFired
        ? researchLandingForAbstain("provider-error")
        : recoveryTemplate || recoveryConditional || recoveryCalculation
          ? researchLandingForAdopted(false)
          : grounded.landing;
      if (terminalGuardFired) {
        console.warn("[origin-chat] research terminal guard fired", {
          requestId,
          synthesisStatus,
          ...(synthesisFailureCode ? { synthesisFailureCode } : {}),
          sourceCount: grounded.sourceCount,
        });
      }
      // Landing log (N-1 §1.2): one line per research request that ends
      // on the fallback assembly, carrying the tier and the three-valued
      // outcome (plus the abstain reason on ABSTAIN), so landings can be
      // aggregated alongside the R-0 attempt attribution.
      console.info("[origin-chat] research outcome", {
        requestId,
        researchTier: landing.tier,
        researchOutcome: landing.outcome,
        ...(landing.abstainReason ? { researchAbstainReason: landing.abstainReason } : {}),
        synthesisStatus,
        ...(synthesisFailureCode ? { synthesisFailureCode } : {}),
        sourceCount: grounded.sourceCount,
        sourceExcerptChars: grounded.sources.map((source) => source.excerpt.length),
        ...(researchResult.entityPrimaryExpansion ? { entityPrimaryExpansion: researchResult.entityPrimaryExpansion.status } : {}),
        ...(researchDeadlineExceeded ? { researchDeadlineExceeded: true } : {}),
        researchElapsedMs: Math.max(0, now() - groundedStartedAt),
        ...(recoveryTemplate ? { recoveryTemplate: true } : {}),
        ...(recoveryConditional ? { recoveryRefusalKind: recoveryConditional.kind } : {}),
        ...(recoveryCalculation ? { recoveryCalculation: true } : {}),
        ...(recoveryProcedureConditional ? { recoveryProcedureConditional: true } : {}),
        ...(researchReconstruction ? { researchReconstruction: researchReconstruction.via } : {}),
        ...(synthesisProviderRetrySkipDetail ? { synthesisProviderRetrySkipDetail } : {}),
        ...(synthesisProviderRetryFailed ? { synthesisProviderRetryFailed: true } : {}),
      });
      // Answer verification (V-PR-2, shadow): the tier-T3 extractive
      // partial answer is a class-A target when it carries N-2b claim
      // sentences and a synthesis execution ran (the cross-route pair
      // is identified from that execution). Tier-T4 holds, templates
      // and conditional answers are deterministic texts and are never
      // verified. Shadow never changes the delivered text; only a
      // clean pass touches the envelope, as at the T0 return.
      let finalVerificationStatus: OriginAnswerVerificationStatus = "not-run";
      let finalVerificationSummary = digestReason;
      let finalAnswerVerification: Record<string, unknown> | null = null;
      if (resolveOriginAnswerVerificationEffectiveMode(env) === "shadow") {
        const hasClaimSentences = grounded.sourceCount > 0
          && buildGroundedResearchEvidenceCards(lastUserMessage, grounded.sources).cards.some((card) => card.claimSentences.length > 0);
        const verificationTarget = classifyResearchAnswerVerificationTarget({
          site: "final",
          tier: landing.tier,
          // The reconstruction is NOT a deterministic-text exemption:
          // like the partial answer it replaces, its body carries
          // claim sentences taken from the sources, so it stays a
          // class-A verification target exactly as the T3 partial
          // answer was (V-PR-2 coverage is preserved, not narrowed).
          deterministicLanding: terminalGuardFired || Boolean(recoveryTemplate) || Boolean(recoveryConditional) || Boolean(recoveryCalculation) || recoveryProcedureConditional,
          hasClaimSentences,
          hasGenerationResult: synthesisExecutionResult !== null,
        });
        if (verificationTarget.targeted && synthesisExecutionResult && synthesisExecutionPlan) {
          const verificationOutcome = await runOriginAnswerVerificationShadow({
            requestId,
            path: "research",
            answerClass: "A",
            question: lastUserMessage,
            answerText: terminalContent,
            sources: answerVerificationSources(grounded.sources),
            generationResult: synthesisExecutionResult,
            sourcePlan: synthesisExecutionPlan,
            language: grounded.language,
          }, { env, nowMs: now(), verify: options.answerVerification?.verify, readDailyNeuronsUsed: options.answerVerification?.readDailyNeuronsUsed });
          finalAnswerVerification = verificationOutcome.metadata;
          if (verificationOutcome.envelopeEffect === "pass") {
            finalVerificationStatus = "passed";
            finalVerificationSummary = grounded.language === "en"
              ? "A different AI checked the content of the claims taken from the sources."
              : "出典から取り出した主張について、別のAIが内容を確認しました。";
          }
        }
      }
      return res.json({
        content: terminalContent,
        supervisor: {
          version: ORIGIN_SUPERVISOR_VERSION_V2,
          status: researchRequestedOutputs.length > 0 ? "partial" : "not-required",
          freeOnly: true,
          costUsd: 0,
          paidFallbackUsed: false,
          automaticProviderRetries: 0,
          steps: [
            {
              id: "research",
              status: grounded.sourceCount > 0 || recoveryTemplate || recoveryConditional || recoveryCalculation ? "completed" : "blocked",
              evidenceCount: Math.max(grounded.sourceCount, recoveryTemplate?.attempt.confirmingSources.length ?? 0),
              provider: grounded.provider,
            },
            {
              id: "synthesis",
              status: synthesisStatus === "not-run" ? "not-required" : "blocked",
              ...(synthesisFailureCode ? { failureCode: synthesisFailureCode } : {}),
              providerAttempts: synthesisStatus === "provider-failed" ? 1 : 0,
            },
            {
              id: "artifact",
              status: researchNeedsDownstreamDeliverable ? "not-run" : "not-required",
              artifactCount: 0,
              completedOutputs: [],
              pendingOutputs: researchNeedsDownstreamDeliverable ? researchRequestedOutputs : [],
            },
          ],
        },
        answer: answerEnvelope(terminalContent, grounded.language, finalVerificationStatus, finalVerificationSummary, responseEvidence, digestLimitations, grounded.nextActions),
        routing: {
          ...applicationRouting(requestId, digestReason, finalVerificationStatus),
          ...(finalAnswerVerification ? { answerVerification: finalAnswerVerification } : {}),
          answerMode: "research",
          verificationLevel: "evidence-required",
          sourceCount: grounded.sourceCount,
          researchProvider: grounded.provider,
          conflictCount: grounded.conflicts,
          ...(researchResult.grounding ? { searchGrounding: researchResult.grounding, groundingObservation: groundingObservationForResponse(researchResult, grounded.sources) } : {}),
          synthesisStatus,
          ...(synthesisFailureCode ? { synthesisFailureCode } : {}),
          // DR-P38 (§50 proposal 2): why this research answer landed
          // on excerpts instead of an integrated answer. The
          // mechanism code above names what failed; this names the
          // landing the user actually received.
          excerptLandingReason: computeOriginExcerptLandingReason({
            question: lastUserMessage,
            sourceCount: grounded.sourceCount,
            evidenceCount: responseEvidence.length,
            conflictCount: grounded.conflicts,
            excerpts: grounded.sources.map((source) => source.excerpt),
            landingOutcome: landing.outcome,
          }),
          // Round-3 measure D: the discarded synthesis's salvage and
          // feedback-retry attribution, so a sources-only landing is
          // attributable from the response itself (the failure code
          // above names WHAT failed; these name what the rescue
          // stages did about it). Codes and counts only.
          ...(synthesisSalvageAttempted
            ? {
                synthesisSalvageAttempted: true,
                synthesisSalvageRemovedUnits: synthesisSalvageRemovedUnits ?? 0,
                ...(synthesisSalvageAbortCode ? { synthesisSalvageAbortCode } : {}),
                ...(synthesisRemainingUncitedUnits !== undefined
                  ? { synthesisRemainingUncitedUnits }
                  : {}),
              }
            : {}),
          ...(synthesisRetried
            ? {
                synthesisRetried: true,
                ...(synthesisRetryFailureCode ? { synthesisRetryFailureCode } : {}),
              }
            : {}),
          ...(synthesisRetrySkipped ? { synthesisRetrySkipped } : {}),
          researchTier: landing.tier,
          researchOutcome: landing.outcome,
          // DR-P08 observability: whether the primary source's
          // evidence was expanded, as a code + counts, next to the
          // synthesis status/failure code above — the three fields
          // together separate "expansion never fired", "generation
          // failed" and "validation rejected thick evidence".
          ...(researchResult.entityPrimaryExpansion ? { entityPrimaryExpansion: researchResult.entityPrimaryExpansion } : {}),
          ...(landing.abstainReason ? { researchAbstainReason: landing.abstainReason } : {}),
          ...(recoveryTemplate ? { recoveryTemplate: true } : {}),
          ...(recoveryConditional?.kind === "nonexistence" ? { recoveryNonexistence: true } : {}),
          ...(recoveryConditional?.kind === "undetermined" ? { recoveryUndetermined: true } : {}),
          ...(recoveryProcedureConditional ? { recoveryProcedureConditional: true } : {}),
          ...(researchReconstruction ? { researchReconstruction: researchReconstruction.via } : {}),
          // Fact-ledger L0 (shadow): counts and breakdown only.
          // The reconstruction site and the template site are
          // mutually exclusive, so at most one carries it.
          ...(researchReconstruction?.factLedger ? { factLedger: researchReconstruction.factLedger } : {}),
          ...(recoveryTemplate?.attempt.factLedger ? { factLedger: recoveryTemplate.attempt.factLedger } : {}),
          ...(synthesisProviderRetrySkipDetail ? { synthesisProviderRetrySkipDetail } : {}),
          ...(synthesisProviderRetryFailed ? { synthesisProviderRetryFailed: true } : {}),
          // Round-5 measure 5-2a: the provider attempts behind a
          // provider-failed synthesis, in the response itself —
          // providerRouting above stays null on this landing (no
          // route served), and before this field the attempts
          // existed only in the server log, so the failure could
          // not be attributed to a route or model from outside.
          ...(synthesisProviderAttempts.length > 0
            ? { synthesisProviderAttempts }
            : {}),
          ...(synthesisPayloadChars !== undefined ? { synthesisPayloadChars } : {}),
          ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}),
          requestedOutputs: researchRequestedOutputs,
          supervisorMode: researchRequestedOutputs.length > 0 ? "research-output-contract-v1" : "research-only",
          downstreamDeliverablePending: researchNeedsDownstreamDeliverable,
        },
      });
    }
    if (!refinementOfPreviousAnswer && isOriginCapabilityQuestion(lastUserMessage)) {
      let rasterTextToImageReady = false;
      let rasterImageEditingReady = false;
      try {
        const rasterRuntime = await rasterProviderRuntimeStatusV15(env);
        rasterTextToImageReady = rasterRuntime.textToImageReady;
        rasterImageEditingReady = rasterRuntime.editingReady;
      } catch {
        rasterTextToImageReady = false;
        rasterImageEditingReady = false;
      }
      const guide = createOriginCapabilityGuide(lastUserMessage, { rasterTextToImageReady, rasterImageEditingReady });
      const reason = guide.language === "ja"
        ? "現在の公開版で利用できる機能と未接続機能を、実行時の画像生成・画像編集ready状態を含むORIGINの製品仕様に基づいて案内しました。"
        : "Explained current and unconnected capabilities from ORIGIN's product specification, including live raster generation/edit readiness.";
      return res.json({
        content: guide.content,
        answer: answerEnvelope(guide.content, guide.language, "not-required", reason, [], guide.limitations, guide.nextActions),
        routing: applicationRouting(requestId, reason),
      });
    }
    const planningResult = buildOriginExecutionPlan({ goal: lastUserMessage.trim(), requiresCodeChanges: /実装|修正|コード|implement|fix/i.test(lastUserMessage), requiresFreshResearch: false, containsSecrets: false }, { openRouterConfigured: Boolean(env.OPENROUTER_API_KEY) }, originClientPolicy(body), { freeModelCatalog: options.freeModelCatalog, nowMs: catalogNow() });
    if (planningResult.ok === false) return res.status(planningResult.code === "INVALID_EXECUTION_POLICY" ? 400 : 503).json({ code: planningResult.code, message: planningResult.message, retryable: false, requestId });
    const startedAt = now();
    try {
      const requestIntent = classifyOriginRequestIntent(intentInput, planningResult.plan.taskType); const workPlan = buildOriginAgentWorkPlan(requestIntent); const resolvedPlan = resolveOriginAgentWorkPlan(workPlan); const reviewDecision = decideOriginReviewForMessage(planningResult.plan.taskType, lastUserMessage); const answerQualityPolicy = resolveOriginAnswerQualityPolicy({ intent: requestIntent, taskType: planningResult.plan.taskType, independentReviewRequired: reviewDecision.required, promptText: intentInput });
      const fullSystemInstruction = systemInstruction(requestIntent, workPlan, resolvedPlan, originAnswerQualityInstruction(answerQualityPolicy)) + "\n\n" + originCurrentDateInstruction(now(), /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en");
      // Intent premise guard (I5-PR2, shadow; design sections
      // 3.2-3.3): the premise ledger block — the conversation's
      // operative premises restated as a structured addendum — is
      // appended to every route's instruction (full, route-2 and
      // route-3 compact alike; the block is a dynamic addendum under
      // its own caps in the guard module, not part of the compact
      // base's character contract). Mode off (the default) computes
      // no plan and the instructions are exactly as before; an empty
      // ledger appends nothing.
      const premiseGuardPlan = resolveOriginIntentPremiseGuardEffectiveMode(env) === "shadow"
        ? planOriginPremiseGuard({ messages, nowMs: now() })
        : null;
      const premiseGuardBlockSuffix = premiseGuardPlan?.block ? `\n\n${premiseGuardPlan.block.text}` : "";
      const voiceTurnSuffix = voiceConversationTurnSuffix(req.body);
      // DR-P10 stage 1 (defect register §9): an explicit 「詳しく」
      // becomes a concrete length floor in the instruction, as a
      // per-request suffix on every route — the #1600 budget raise
      // alone only lifted the cap, and models finished far below it.
      // Voice turns are exempt: their delivered form is a spoken
      // summary of the final answer by design.
      const detailLengthSuffix = !voiceTurnSuffix && originExplicitDetailRequested(contextResult.window.messages) && !originExplicitBrevityRequested(contextResult.window.messages)
        ? `\n\n${originDetailLengthInstruction(/[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en")}`
        : "";
      const providerRequest: OriginProviderExecutionRequest = { plan: { ...planningResult.plan, timeoutMs: Math.min(planningResult.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS) }, messages: contextResult.window.messages, systemInstruction: fullSystemInstruction + premiseGuardBlockSuffix + voiceTurnSuffix + detailLengthSuffix, cloudflareSystemInstruction: originCloudflareRouteSystemInstruction(fullSystemInstruction, planningResult.plan.taskType) + premiseGuardBlockSuffix + voiceTurnSuffix + detailLengthSuffix, groqSystemInstruction: originGroqRouteSystemInstruction(answerQualityPolicy.businessPlanning, { alterEgo: isAlterEgoMode(), alterEgoPersona: getAlterEgoPersonaId() }) + premiseGuardBlockSuffix + voiceTurnSuffix + detailLengthSuffix };
      // Split review (design E05_SPLIT_WIRING_DESIGN_2026-12-26):
      // default OFF keeps the single-shot path byte-identical. Shadow
      // records the decision only (no generation). Enforce runs units
      // on the direct Cloudflare executor only -- code fragments never
      // enter failover, so they cannot flow to another route -- and
      // adopts the deterministic form-A rendering when at least one
      // unit succeeded (partial ranges are disclosed in the text).
      // Zero successful units fall back to the unchanged single-shot
      // path rather than fabricating routing evidence for a failed
      // aggregate. Each unit result is zero-cost asserted inside the
      // Cloudflare executor; the aggregate re-checks $0 before use.
      let result: OriginProviderExecutionResult | null = null;
      let splitReviewAdopted = false;
      const splitReviewMode = resolveOriginSplitReviewMode(env);
      if (splitReviewMode !== "off") {
        const unitResults: OriginProviderExecutionResult[] = [];
        const split = await tryOriginSplitReview({
          mode: splitReviewMode,
          classification: planningResult.plan.taskType,
          message: lastUserMessage,
          dayNeuronEstimate: getOriginCapacityLedgerSnapshot(now()).cloudflareNeurons.trackedEstimateNeurons,
          runner: async (prompt, timeoutMs) => {
            const planResult = buildOriginCloudflareRoutePlan(
              { ...planningResult.plan, timeoutMs },
              { nowMs: now() },
            );
            if (planResult.ok === false) {
              return { kind: "error" as const, errorCode: "evidence-stale", retryable: false };
            }
            try {
              const unitResult = await executeOriginCloudflareProvider(
                {
                  plan: planResult.plan,
                  messages: [{ role: "user", content: prompt }],
                  systemInstruction: "",
                  cloudflareSystemInstruction: "",
                  splitReviewUnitRequest: true,
                },
                env,
              );
              unitResults.push(unitResult);
              return { kind: "body" as const, body: unitResult.text };
            } catch (error) {
              if (error instanceof OriginProviderError) {
                const upstream = error.diagnostic?.upstreamErrorCode;
                return {
                  kind: "error" as const,
                  errorCode: error.status === 429 ? "429" : upstream ? `${error.code}:${upstream}` : error.code,
                  retryable: error.retryable,
                };
              }
              return { kind: "error" as const, errorCode: "RUNNER_ERROR", retryable: false };
            }
          },
        });
        console.info("[origin-chat] split review decision", {
          requestId,
          splitReviewMode,
          reason: split.decision.reason,
          batchCount: split.decision.batchCount,
          ...(split.status ? { status: split.status } : {}),
          unitsSucceeded: unitResults.length,
        });
        if (split.text && unitResults.length > 0) {
          if (unitResults.some((unit) => unit.actualCostUsd !== 0 || unit.usage.costUsd !== 0)) {
            throw new OriginProviderError("PROVIDER_COST_UNVERIFIED", "無料実行の費用を確認できません。", 502, false);
          }
          const first = unitResults[0]!;
          result = {
            text: split.text,
            transportRequestCount: unitResults.reduce((sum, unit) => sum + (unit.transportRequestCount ?? 0), 0),
            actualCostUsd: 0,
            providerDataPolicy: first.providerDataPolicy,
            routingEvidence: first.routingEvidence,
            usage: {
              promptTokens: unitResults.reduce((sum, unit) => sum + (unit.usage.promptTokens ?? 0), 0),
              completionTokens: unitResults.reduce((sum, unit) => sum + (unit.usage.completionTokens ?? 0), 0),
              totalTokens: unitResults.reduce((sum, unit) => sum + (unit.usage.totalTokens ?? 0), 0),
              costUsd: 0,
            },
          };
          splitReviewAdopted = true;
        }
      }
      if (result === null) {
        result = await execute(providerRequest);
        assertOriginZeroCostExecutionResultWithFailover(result, planningResult.plan.modelId);
      }
      // Recovery build Stage 1, PR-5: refusal output validation
      // with ONE bounded re-execution (J-05: the round-5 direct path
      // ended in a one-line model refusal for a benign question with
      // a lawful framing). When the finished output is refusal-like
      // — a fixed refusal phrase that IS the answer — the request is
      // re-executed once with the design's fixed minimal instruction
      // attached; the retry's output replaces the original only when
      // it is not itself refusal-like, and a failed retry likewise
      // keeps the original, which then goes through the gates below
      // exactly as before (never worse). The compact route-3
      // instruction is deliberately left untouched (its character
      // budget is a hard contract); a route-3 retry is a fresh
      // generation under the unchanged compact instruction. Switch
      // ORIGIN_RECOVERY_REFUSAL_VALIDATION_MODE: off (default) does
      // nothing; shadow logs the detection only — no extra provider
      // call, the answer is delivered byte-identically; enforce runs
      // the single retry. The publication gate's hold (I-04's shape)
      // is a gate outcome, not a model refusal, and is out of scope
      // here by design.
      const directRefusalMode = splitReviewAdopted ? "off" : resolveRecoveryRefusalValidationMode(env);
      if (directRefusalMode !== "off") {
        const directLanguage = /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en";
        const refusalAnalysis = analyzeRefusalLikeOutput(result.text, directLanguage);
        if (refusalAnalysis.isRefusal) {
          console.info("[origin-chat] recovery refusal validation", {
            requestId,
            recoveryRefusalSite: "direct",
            recoveryRefusalMode: directRefusalMode,
            recoveryRefusalKind: "direct-retry",
            recoveryRefusalTooShort: refusalAnalysis.signals.tooShort,
            recoveryRefusalLanguageMismatch: refusalAnalysis.signals.languageMismatch,
            recoveryRefusalFired: directRefusalMode === "enforce",
          });
          if (directRefusalMode === "enforce") {
            try {
              const retryResult = await execute({
                ...providerRequest,
                systemInstruction: `${providerRequest.systemInstruction}\n\n${RECOVERY_REFUSAL_RETRY_INSTRUCTION}`,
                cloudflareSystemInstruction: providerRequest.cloudflareSystemInstruction
                  ? `${providerRequest.cloudflareSystemInstruction}\n\n${RECOVERY_REFUSAL_RETRY_INSTRUCTION}`
                  : providerRequest.cloudflareSystemInstruction,
              });
              assertOriginZeroCostExecutionResultWithFailover(retryResult, planningResult.plan.modelId);
              if (!analyzeRefusalLikeOutput(retryResult.text, directLanguage).isRefusal) {
                result = retryResult;
                console.info("[origin-chat] recovery refusal retry adopted", { requestId });
              } else {
                console.info("[origin-chat] recovery refusal retry also refusal-like; original kept", { requestId });
              }
            } catch {
              console.warn("[origin-chat] recovery refusal retry failed; original kept", { requestId });
            }
          }
        }
      }
      // DR-P10 stage 2 (defect register §9): when an explicit-detail
      // answer still lands far below the instruction's floor, run ONE
      // expansion generation that adds the missing depth (no repeat
      // of the first part) and merge it before every gate below sees
      // the text. The trigger is deliberately narrow (eligible task
      // type + explicit detail + under half the floor) to bound the
      // extra token spend; any failure keeps the original answer.
      // Truncated answers are out of scope — the provider clients'
      // segment continuation already owns cut-off recovery. Voice
      // turns are exempt, as in stage 1.
      if (!splitReviewAdopted && !voiceTurnSuffix && result.truncated !== true && originDetailExpansionRequired(planningResult.plan.taskType, contextResult.window.messages, result.text)) {
        const expansionLanguage = /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en";
        try {
          const expansion = await execute({
            ...providerRequest,
            messages: [
              ...providerRequest.messages,
              { role: "assistant", content: result.text },
              { role: "user", content: originDetailExpansionInstruction(expansionLanguage) },
            ],
          });
          assertOriginZeroCostExecutionResultWithFailover(expansion, planningResult.plan.modelId);
          if (expansion.text.trim() && expansion.text.trim() !== result.text.trim() && !analyzeRefusalLikeOutput(expansion.text, expansionLanguage).isRefusal) {
            result = { ...result, text: `${result.text.trim()}\n\n${expansion.text.trim()}` };
            console.info("[origin-chat] detail expansion adopted", { requestId, expandedChars: expansion.text.trim().length });
          } else {
            console.info("[origin-chat] detail expansion unusable; original kept", { requestId });
          }
        } catch {
          console.warn("[origin-chat] detail expansion failed; original kept", { requestId });
        }
      }
      // Output-side assertion gate (S-PR-1): this direct path carries no
      // search grounding for the request, so a current-form assertion
      // about a volatile fact in the finished text is replaced with the
      // honest could-not-confirm form before anything downstream (evidence
      // extraction, envelope, response body) can see the raw text.
      // Q17-01: LaTeX notation in model text is rewritten to plain
      // formula text here, at the gate entry, so every downstream gate
      // (and the user) sees the plain form — the client does not
      // render LaTeX, and raw \text{...} reached users as literals.
      const assertionGate = applyOriginUngroundedAssertionGate(lastUserMessage, normalizeLatexToPlainText(result.text), false);
      if (assertionGate.replaced) console.info("[origin-chat] ungrounded current assertion replaced", { requestId, reasonCode: "GATE_REPLACED" });
      // DR-P09 unverified-URL gate: this direct path holds no retrieved
      // sources, so a URL in the model's text is verifiable only when
      // the user supplied it themselves. Anything else — in production
      // Q14-03, an invented link to a look-alike unofficial domain in a
      // My Number procedure answer — is stripped here, before the
      // audit/date/publication gates and evidence extraction see the
      // text. Markdown links keep their visible label; bare URLs are
      // dropped. Code-generated links never pass through model text.
      const urlGate = stripUnverifiedAnswerUrls(assertionGate.text, extractOriginAnswerUrls(lastUserMessage));
      if (urlGate.removedCount > 0) console.info("[origin-chat] unverified answer URLs stripped", { requestId, removedCount: urlGate.removedCount });
      // Code pattern gate (pass condition (b), pattern-2/3 zero
      // occurrence): generation discipline alone did not reach
      // zero in CB-10/CB-11, so a code answer's finally-close
      // shape and pattern-3 claim sentences are deterministically
      // repaired here, before the audit/date/publication gates
      // and evidence extraction see the text. Answers without a
      // fenced code block pass through untouched.
      const codePatternGate = applyOriginCodePatternGate(urlGate.text);
      if (codePatternGate.repaired.length > 0 || codePatternGate.remaining.length > 0) {
        console.info("[origin-chat] code pattern gate", { requestId, repaired: codePatternGate.repaired, remaining: codePatternGate.remaining });
      }
      // Code answer quality guard (2026-12-27): default OFF.
      // Shadow logs violation codes only; disclose applies the
      // re-verified deterministic P0 repair (COALESCE / expected
      // total / attack condition) and appends a violation-specific
      // disclosure for anything remaining. Rollback: off.
      // Disclose mode only: a P0 surviving deterministic repair
      // (missing fix code) gets ONE bounded regeneration through
      // the same free route, adopted only after guard re-check;
      // any failure keeps the safe-fail disclosure. Split-review
      // aggregates are never regenerated.
      const codeQualityGuard = await applyOriginCodeAnswerQualityGuardWithRegeneration(
        codePatternGate.text,
        env,
        splitReviewAdopted
          ? undefined
          : async (instruction) => {
              const regeneration = await execute({
                ...providerRequest,
                messages: [
                  ...providerRequest.messages,
                  { role: "assistant", content: codePatternGate.text },
                  { role: "user", content: instruction },
                ],
              });
              assertOriginZeroCostExecutionResultWithFailover(regeneration, planningResult.plan.modelId);
              return regeneration.text;
            },
      );
      if (codeQualityGuard.violations.length > 0) {
        console.info("[origin-chat] code answer quality guard", { requestId, mode: codeQualityGuard.mode, violations: codeQualityGuard.violations, disclosed: codeQualityGuard.disclosed, action: codeQualityGuard.action, repaired: codeQualityGuard.repairedViolations, remaining: codeQualityGuard.remainingViolations, regenerated: codeQualityGuard.regenerated });
      }
      // Numeric audit gate (stage 1 shadow / stage 2 enforcement):
      // planning/marketing answers are re-checked deterministically.
      // In shadow mode (the default) the outcome is only logged and the
      // gated text is delivered as-is; in enforce mode
      // (ORIGIN_BUSINESS_PLANNING_AUDIT_MODE=enforce) the gate returns
      // the text to deliver — deterministically corrected figures plus
      // a plain-language disclosure note for what could not be fixed.
      // Weekly quality 2026-12-28 (major 2): drop model-mimicked
      // unrelated code disclosure / false auto-check notes before
      // the audit gate and delivery see the text.
      const weeklyCleanup = cleanWeeklyQualityAnswer({ requestText: lastUserMessage, answerText: codeQualityGuard.text });
      if (weeklyCleanup.removed.length > 0) {
        console.info("[origin-chat] weekly quality cleanup", { requestId, removed: weeklyCleanup.removed });
      }
      // Commercial numeric gate (§110 DR-P92, PR #1764 rebased):
      // this direct path holds no retrieved sources, so a sentence
      // asserting a commercial figure (fee / rate / partner count)
      // has nothing behind it. Runs after weekly cleanup, before
      // the audit/date/publication gates see the text.
      const commercialNumericGate = applyOriginCommercialNumericGate(lastUserMessage, weeklyCleanup.text, { mode: resolveOriginCommercialNumericGateMode(env) });
      if (commercialNumericGate.removedCount > 0) {
        console.info("[origin-chat] commercial numeric gate", { requestId, mode: commercialNumericGate.mode, removedCount: commercialNumericGate.removedCount, replaced: commercialNumericGate.replaced });
      }
      const auditGate = applyOriginBusinessPlanningAuditGate({
        requestId,
        profile: answerQualityPolicy.businessPlanning,
        answerText: commercialNumericGate.text,
        requestText: lastUserMessage,
        fallbackText: intentInput,
        env,
        now: new Date(now()),
        language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
      });
      // Premise-records verification, wave 2 stage 2 (enforcement,
      // K-05 rollout, owner-approved 2026-11-30): the records-based
      // counterpart of the audit gate, sharing only this connection
      // point. It runs on the audit-gated text, so in shadow mode
      // (the default) the audit returns the text unchanged and the
      // premise gate observes exactly what the old shadow hook saw;
      // in enforce mode it returns the text to deliver — deterministically
      // corrected premise-table figures plus a plain-language disclosure
      // note for what could not be fixed — and the date gate below
      // sees that text.
      const premiseRecordsGate = applyOriginBusinessPlanningPremiseRecordsGate({
        requestId,
        profile: answerQualityPolicy.businessPlanning,
        answerText: auditGate.answerText,
        requestText: lastUserMessage,
        env,
        language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
      });
      // Numeric presentation rules (Phase 1, shadow): the three
      // deterministic presentation detectors (natural frequency,
      // % vs points, point estimates) observe the same pre-gate
      // text, log counts and codes only, and never alter delivery.
      logOriginNumericPresentationShadow({
        requestId,
        answerText: assertionGate.text,
      });
      // Numeric ledger check (Phase 1 Wave 2, shadow; design §7.2):
      // the ledger is built from the figures stated in the request,
      // and the pre-gate answer is checked against it — a figure in
      // no ledger entry and not reconstructible through the
      // primitives is logged. Counts and codes only; delivery is
      // never altered.
      logOriginNumericLedgerShadow({
        requestId,
        answerText: codeQualityGuard.text,
        requestText: lastUserMessage,
      });
      // Premise-examination form (formulation layer, first step;
      // shadow): premises stated, sensitivity noted, causation
      // discipline, confidence calibration. Counts and codes only.
      logOriginPremiseExaminationShadow({
        requestId,
        answerText: assertionGate.text,
      });
      // Date/weekday verification: deterministically check the
      // answer's date+weekday pairs and any relative-date (base ± N
      // days) result against the calendar. In shadow mode (the
      // default, ORIGIN_DATE_WEEKDAY_VERIFICATION_MODE) the outcome is
      // only logged and the text below is delivered as assembled; in
      // enforce mode the gate returns the re-verified corrected text.
      const dateGate = applyOriginDateWeekdayVerificationGate({
        requestId,
        answerText: premiseRecordsGate.answerText,
        requestText: lastUserMessage,
        env,
        now: new Date(now()),
      });
      const answerText = dateGate.answerText;
      // DR-P31 dangling-citation cleanup: the last deterministic
      // repair before the publication gate. A citation opening
      // that never completes (generation cut mid-citation, or the
      // URL gate above removed the citation's only content) would
      // otherwise be delivered as an empty source slot — the F5
      // shape, 「…起きました。〔出典: 」 with no evidence at all.
      // The fragment is removed; the claim stands on its own and
      // no source is invented. Complete citations are untouched.
      const citationCleanup = removeDanglingOriginCitationFragments(answerText);
      if (citationCleanup.removedCount > 0) {
        console.info("[origin-chat] dangling citation fragments removed", { requestId, removedCount: citationCleanup.removedCount });
      }
      const deliverableAnswerText = citationCleanup.text;
      // Publication gate (EXTERNAL_CONSULT_STALE_ADOPTION_2026-11-17
      // adoptions 1–2; enforcement connection N-5b): scan the final
      // direct answer — after the assertion gate, the numeric audit
      // gate and the date/weekday verification — for
      // evidence-required claim shapes and check its statute
      // names against the bundled e-Gov list. In shadow mode (the
      // default) this is log-only (kinds and counts, never text) and
      // the answer below is delivered exactly as assembled. In enforce
      // mode (ORIGIN_PUBLICATION_GATE_MODE=enforce) a firing answer is
      // not published: the delivered text is the tier-T4 hold and the
      // landing rides the routing metadata below. A detector failure
      // skips detection instead of delaying or breaking the answer.
      let publicationGate = applyOriginPublicationGate({
        requestId,
        answerText: deliverableAnswerText,
        query: lastUserMessage,
        language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
        env,
        // DR-P21: a coding task's answer is about the supplied
        // artifact; the gate detects and logs but never holds it.
        taskCapability: planningResult.plan.capabilityDecision.capability,
      });
      // `let`, not `const`: the code-equivalence enforcement stage
      // below may replace the delivered text (and its publication
      // gate outcome) with a re-verified regenerated answer.
      let deliverableText = publicationGate.answerText;
      // DR-P37 (coordinator adjudication 2026-12-03): a whole-answer
      // publication-gate hold on the direct path is retried once
      // through the grounded research route before the abstain text
      // is delivered (see attemptOriginGateHoldResearchRetry). The
      // gate is not loosened: the research answer is adopted only
      // when it rests on verified sources and passes the same gate,
      // and every other outcome keeps the hold text exactly. A
      // refinement of the previous answer is not retried — it is a
      // rewrite request, not a question research can answer. The
      // same holds for an unmarked follow-up to a previous answer
      // (isOriginFollowUpToPreviousAnswer): the marker check alone
      // misses the refinement pills, which the P1 leak regression
      // pins as never calling research.
      let gateHoldResearchRetry: OriginGateHoldResearchRetryRecord | null = null;
      let gateHoldRetryLimitations: readonly string[] = [];
      if (publicationGate.held && !refinementOfPreviousAnswer && !isOriginFollowUpToPreviousAnswer(messages)) {
        const retryOutcome = await attemptOriginGateHoldResearchRetry({
          requestId,
          query: effectiveResearchQuery,
          language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          env,
          research,
          taskCapability: planningResult.plan.capabilityDecision.capability,
        });
        gateHoldResearchRetry = retryOutcome.record;
        if (retryOutcome.record.adopted && retryOutcome.answerText !== undefined && retryOutcome.gate) {
          deliverableText = retryOutcome.answerText;
          publicationGate = retryOutcome.gate;
          gateHoldRetryLimitations = retryOutcome.limitations;
        }
      }
      // Answer verification (V-PR-2, shadow; design sections 3-5):
      // after every deterministic gate has settled the text, the OTHER
      // production route cross-checks the answer. Shadow never changes
      // the delivered text — its only user-visible effect is an honest
      // envelope: a clean pass may be reported as "passed", and when a
      // check was attempted for a review-required answer, the not-run
      // wording states what actually happened instead of the
      // pre-feature "no route available" reason. Mode off (the
      // default) skips this block entirely and reproduces the
      // behaviour around it exactly.
      let directAnswerVerification: Record<string, unknown> | null = null;
      let directVerificationEnvelope: { status: OriginAnswerVerificationStatus; summary: string; limitation: string | null } | null = null;
      if (resolveOriginAnswerVerificationEffectiveMode(env) === "shadow" && originVerificationBudgetAvailable(startedAt, now())) {
        const publicationGateFired = publicationGate.summary !== null
          && (publicationGateFiringKinds(publicationGate.summary).length > 0
            || publicationGate.summary.counts["official-price"] > 0);
        const verificationTarget = classifyDirectAnswerVerificationTarget({
          reviewRequired: reviewDecision.required,
          publicationGateFired,
          publicationGateHeld: publicationGate.held,
        });
        if (verificationTarget.targeted) {
          const verificationOutcome = await runOriginAnswerVerificationShadow({
            requestId,
            path: "direct",
            answerClass: verificationTarget.answerClass,
            question: lastUserMessage,
            answerText: deliverableText,
            generationResult: result,
            sourcePlan: providerRequest.plan,
            language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
          }, { env, nowMs: now(), verify: options.answerVerification?.verify, readDailyNeuronsUsed: options.answerVerification?.readDailyNeuronsUsed });
          directAnswerVerification = verificationOutcome.metadata;
          if (verificationOutcome.envelopeEffect === "pass") {
            directVerificationEnvelope = {
              status: "passed",
              summary: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage)
                ? "回答したAIとは別のAIが内容を確認しました。"
                : "A different AI from the one that wrote this answer checked its content.",
              limitation: null,
            };
          } else if (reviewDecision.required) {
            directVerificationEnvelope = {
              status: "not-run",
              summary: verificationOutcome.notRunSummary,
              limitation: verificationOutcome.notRunLimitation,
            };
          }
        }
      }
      // Code equivalence verification (B-1;
      // CODE_CB7_CONFIRM_DIAGNOSIS_2026-11-27 sections 4.3/6): for a
      // review/rewrite answer, the OTHER production route compares
      // the delivered main replacement code against the original the
      // user supplied and the outcome is recorded — the structured
      // log the runner emits and the metadata block on the routing
      // object below. Shadow never changes the delivered text, and
      // mode off (the default) skips this block entirely. Targets
      // are narrow by construction: fenced original code, a
      // review/rewrite operation, and a fenced replacement; a
      // gate-held answer is the gate's hold text, never a target.
      //
      // Stage 2 (enforce, this router only — the streaming router
      // records as shadow because its answer is already delivered):
      // a completed "non-equivalent" verdict with named differing
      // cases triggers ONE regeneration. The correction rides the
      // conversation (the delivered answer as an assistant turn,
      // then the module-built correction request), so it reaches
      // every route without touching any system instruction — the
      // route-3 compact instruction's character budget stays intact,
      // the same constraint the refusal retry above recorded. The
      // regenerated answer passes the same deterministic gates as
      // the original (assertion, numeric audit, date/weekday,
      // publication) and is re-verified; it replaces the delivered
      // text only when the re-verification judges it equivalent.
      // Every other outcome — an uncertain or not-run first check,
      // a failed or refusal-like regeneration, a gate-held or
      // non-target regenerated text, a non-equivalent re-verdict —
      // delivers the original answer exactly as before (fail open,
      // never worse). The enforcement record below carries kinds
      // only; the differing-case text never leaves the regeneration
      // request.
      let directCodeEquivalenceVerification: Record<string, unknown> | null = null;
      const codeEquivalenceEffectiveMode = resolveOriginCodeEquivalenceVerificationEffectiveMode(env);
      if (codeEquivalenceEffectiveMode !== "off" && originVerificationBudgetAvailable(startedAt, now())) {
        const codeEquivalenceTarget = classifyOriginCodeEquivalenceTarget({
          message: lastUserMessage,
          answerText: deliverableText,
          publicationGateHeld: publicationGate.held,
        });
        if (codeEquivalenceTarget.targeted) {
          const codeEquivalenceOutcome = await runOriginCodeEquivalenceVerificationShadow({
            requestId,
            message: lastUserMessage,
            answerText: deliverableText,
            generationResult: result,
            sourcePlan: providerRequest.plan,
          }, { env, nowMs: now(), verify: options.codeEquivalenceVerification?.verify, mode: codeEquivalenceEffectiveMode === "enforce" ? "enforce" : "shadow" });
          directCodeEquivalenceVerification = codeEquivalenceOutcome.metadata;
          const differingCases = codeEquivalenceOutcome.enforceSignal?.verdict === "non-equivalent"
            ? codeEquivalenceOutcome.enforceSignal.differingCases
            : null;
          if (codeEquivalenceEffectiveMode === "enforce" && differingCases && differingCases.length > 0) {
            let appliedAction: "regenerated-adopted" | "regenerated-rejected" | "regeneration-failed" = "regenerated-rejected";
            let reverifiedVerdict: string | null = null;
            try {
              const correctionMessage = buildOriginCodeEquivalenceCorrectionMessage({
                differingCases,
                language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
              });
              const retryResult = await execute({
                ...providerRequest,
                messages: [
                  ...providerRequest.messages,
                  { role: "assistant" as const, content: deliverableText },
                  { role: "user" as const, content: correctionMessage },
                ],
              });
              assertOriginZeroCostExecutionResultWithFailover(retryResult, planningResult.plan.modelId);
              if (analyzeRefusalLikeOutput(retryResult.text, /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en").isRefusal) {
                appliedAction = "regenerated-rejected";
              } else {
                // The same deterministic gates the original answer
                // passed, in the same order, on the regenerated text.
                const retryAssertionGate = applyOriginUngroundedAssertionGate(lastUserMessage, normalizeLatexToPlainText(retryResult.text), false);
                const retryCommercialNumericGate = applyOriginCommercialNumericGate(lastUserMessage, retryAssertionGate.text, { mode: resolveOriginCommercialNumericGateMode(env) });
                if (retryCommercialNumericGate.removedCount > 0) {
                  console.info("[origin-chat] commercial numeric gate (retry)", { requestId, mode: retryCommercialNumericGate.mode, removedCount: retryCommercialNumericGate.removedCount, replaced: retryCommercialNumericGate.replaced });
                }
                const retryAuditGate = applyOriginBusinessPlanningAuditGate({
                  requestId,
                  profile: answerQualityPolicy.businessPlanning,
                  answerText: retryCommercialNumericGate.text,
                  requestText: lastUserMessage,
                  fallbackText: intentInput,
                  env,
                  now: new Date(now()),
                });
                const retryDateGate = applyOriginDateWeekdayVerificationGate({
                  requestId,
                  answerText: retryAuditGate.answerText,
                  requestText: lastUserMessage,
                  env,
                  now: new Date(now()),
                });
                // DR-P31: the regenerated text gets the same
                // dangling-citation cleanup as the original answer.
                const retryCitationCleanup = removeDanglingOriginCitationFragments(retryDateGate.answerText);
                const retryPublicationGate = applyOriginPublicationGate({
                  requestId,
                  answerText: retryCitationCleanup.text,
                  query: lastUserMessage,
                  language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
                  env,
                  taskCapability: planningResult.plan.capabilityDecision.capability,
                });
                const retryTarget = classifyOriginCodeEquivalenceTarget({
                  message: lastUserMessage,
                  answerText: retryPublicationGate.answerText,
                  publicationGateHeld: retryPublicationGate.held,
                });
                if (retryTarget.targeted) {
                  const reverifyOutcome = await runOriginCodeEquivalenceVerificationShadow({
                    requestId,
                    message: lastUserMessage,
                    answerText: retryPublicationGate.answerText,
                    generationResult: retryResult,
                    sourcePlan: providerRequest.plan,
                  }, { env, nowMs: now(), verify: options.codeEquivalenceVerification?.verify, mode: "enforce" });
                  reverifiedVerdict = reverifyOutcome.enforceSignal?.verdict ?? null;
                  if (reverifyOutcome.enforceSignal?.verdict === "equivalent") {
                    deliverableText = retryPublicationGate.answerText;
                    publicationGate = retryPublicationGate;
                    appliedAction = "regenerated-adopted";
                  }
                }
              }
            } catch {
              appliedAction = "regeneration-failed";
            }
            console.info("[origin-chat] code equivalence enforcement", {
              requestId,
              appliedAction,
              ...(reverifiedVerdict ? { reverifiedVerdict } : {}),
            });
            directCodeEquivalenceVerification = {
              ...directCodeEquivalenceVerification,
              appliedAction,
              ...(reverifiedVerdict ? { reverifiedVerdict } : {}),
            };
          }
        }
      }
      // Intent premise guard (I5-PR1/PR2, shadow; design
      // INTENT_I5_DESIGN sections 3-4): deterministic post-generation checks over the
      // premise ledger derived from this request's messages — C-1
      // old-value reuse, C-2 stable-fact applied value, C-4
      // fabricated-citation form. Shadow only logs counts and never
      // alters the delivered text; mode off (the default) skips this
      // block entirely, so behaviour is exactly as before. Held
      // answers are gate templates, not model premises, so they are
      // not checked.
      if (
        resolveOriginIntentPremiseGuardEffectiveMode(env) === "shadow" &&
        !publicationGate.held
      ) {
        runOriginIntentPremiseGuardShadow({
          requestId,
          messages,
          answerText: deliverableText,
          nowMs: now(),
          ...(premiseGuardPlan ? { plan: premiseGuardPlan } : {}),
        });
      }
      const verificationStatus: OriginAnswerVerificationStatus = directVerificationEnvelope?.status ?? (reviewDecision.required ? "not-run" : "not-required"); const verificationReason = directVerificationEnvelope?.summary ?? (reviewDecision.required ? "独立確認が必要な依頼ですが、条件を満たす無料の別AIを利用できないため実施していません。" : "この依頼では、追加の独立確認を必須と判定していません。"); const limitations = reviewDecision.required && directVerificationEnvelope?.status !== "passed" ? [directVerificationEnvelope?.limitation ?? "独立した別AIによる確認を実施していないため、重要な判断にはそのまま使用しないでください。"] : []; const nextActions = reviewDecision.required && !directVerificationEnvelope ? ["条件を満たす無料の独立レビュー経路が利用可能になった後、再確認してください。"] : [];
      // Truncated answers (PKG-2): the answer ended at the output limit even
      // after the bounded continuation, so it is delivered as a partial
      // answer with the incompleteness stated plainly in the envelope
      // (limitations + a "continue" next action) instead of being discarded.
      // The wording names the fact without internal vocabulary (no token
      // counts), in the conversation's language, matching the client notice.
      const answerLanguage = /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en";
      // When the publication gate held the answer, the delivered text
      // is the complete hold text, not a truncated answer — the
      // incompleteness note below would be wrong for it.
      if (result.truncated === true && !publicationGate.held && !gateHoldResearchRetry?.adopted) {
        limitations.push(answerLanguage === "ja"
          ? "この回答は長さの上限に達したため、途中で終わっています（未完です）。続きが必要な場合は「続き」と送ってください。"
          : "This answer reached the length limit and ends partway through (it is incomplete). Send \"continue\" if you need the rest.");
        nextActions.push(answerLanguage === "ja" ? "「続き」と送ると、この回答の続きを依頼できます。" : "Send \"continue\" to ask for the rest of this answer.");
      }
      // General numeric consistency gate (DR-P20, enforce for the
      // base-figure anchor by the coordinator's revised ruling
      // 2026-12-01): anchors a calculation answer's breakdown table
      // to the request's own figure and to the answer's conclusion.
      // Structural entry (a table with a base or total row); a
      // base-figure mismatch appends the concrete disclosure note
      // to the delivered text, while TOTAL_PROSE_MISMATCH is only
      // ever recorded (shadow) inside the gate.
      deliverableText = applyOriginGeneralNumericConsistencyGate({
        requestId,
        requestText: lastUserMessage,
        answerText: deliverableText,
        language: /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en",
      }).answerText;
      // Prose quantitative claims (DR-P25, shadow): records
      // unsourced multiplier / percentage-change assertions in the
      // finished answer. Log-only; never alters the text.
      logOriginProseQuantitativeClaimsShadow({
        requestId,
        requestText: lastUserMessage,
        answerText: deliverableText,
      });
      const evidence = extractProvidedOriginEvidence(deliverableText); const sourceEvidenceExpected = planningResult.plan.taskType === "research";
      if (evidence.length > 0) { limitations.push("表示した出典はAIが提示したもので、ORIGINによる内容確認はまだ実施していません。"); if (evidence.some((item) => item.claim === undefined)) limitations.push("一部の出典は、回答内のどの主張に対応するか明示されていません。"); nextActions.push("重要な判断の前に、出典リンクの内容と更新日を確認してください。"); } else if (sourceEvidenceExpected) { limitations.push("調査・最新情報に関する依頼ですが、回答内に確認可能なHTTPS出典が提示されていません。"); nextActions.push("一次情報の出典を確認してから判断してください。"); }
      // DR-P37: an adopted gate-hold research retry carries the
      // grounded answer's own stated limitations (what the answer
      // does and does not establish) into the envelope.
      if (gateHoldResearchRetry?.adopted) { for (const limitation of gateHoldRetryLimitations) limitations.push(limitation); }
      console.info("[origin-chat] provider request completed", { requestId, durationMs: Math.max(0, now() - startedAt), servedModel: result.routingEvidence.servedModel, fallbackUsed: result.routingEvidence.fallbackUsed, routeAttempts: (result.attempts ?? []).map((attempt) => ({ providerId: attempt.providerId, outcome: attempt.outcome, ...(attempt.durationMs !== undefined ? { durationMs: attempt.durationMs } : {}) })), modelId: planningResult.plan.modelId, costEvidenceStatus: "NOT_MEASURED", truncated: result.truncated === true });
      return res.json({ content: deliverableText, answer: answerEnvelope(deliverableText, /[ぁ-んァ-ヶ一-龠]/.test(lastUserMessage) ? "ja" : "en", verificationStatus, verificationReason, evidence, limitations, nextActions), routing: { model: planningResult.plan.providerLabel, reason: planningResult.plan.reason, score: null, timeMs: Math.max(0, now() - startedAt), cost: result.actualCostUsd, providerId: planningResult.plan.providerId, modelId: planningResult.plan.modelId, taskType: planningResult.plan.taskType, actualCostUsd: result.actualCostUsd, costEvidenceStatus: "NOT_MEASURED", estimatedCostUsd: planningResult.plan.estimatedCostUsd, freeOnly: true, traceId: requestId, verificationStatus, verificationReason, reviewRequired: reviewDecision.required, reviewReasons: reviewDecision.reasons, answerMode: answerQualityPolicy.answerMode, verificationLevel: answerQualityPolicy.verificationLevel, modelEvidence: planningResult.plan.modelEvidence, providerDataPolicy: result.providerDataPolicy, providerRouting: result.routingEvidence, context: { policyVersion: contextResult.window.policyVersion, includedMessageCount: contextResult.window.includedMessageCount, includedCharacterCount: contextResult.window.includedCharacterCount, omittedMessageCount: contextResult.window.omittedMessageCount, omittedCharacterCount: contextResult.window.omittedCharacterCount }, usage: result.usage, providerAttempts: providerAttemptCount(result), ...(result.attempts ? { providerRouteAttempts: result.attempts } : {}), providerTransportRequests: result.transportRequestCount, ...(result.truncated === true ? { answerTruncated: true } : {}), ...(publicationGate.landing?.abstainReason ? { publicationGateMode: publicationGate.mode, publicationGateAction: "held", researchTier: publicationGate.landing.tier, researchOutcome: publicationGate.landing.outcome, researchAbstainReason: publicationGate.landing.abstainReason } : {}), ...(gateHoldResearchRetry ? { publicationGateResearchRetry: gateHoldResearchRetry } : {}), ...(directAnswerVerification ? { answerVerification: directAnswerVerification } : {}), ...(directCodeEquivalenceVerification ? { codeEquivalenceVerification: directCodeEquivalenceVerification } : {}) } });
    } catch (error) {
      if (error instanceof OriginProviderError) {
        const failureDiagnostic = buildOriginProviderFailureDiagnostic(error);
        // The diagnostic is serialized to a flat JSON string: platform log viewers
        // collapse nested objects ("[Object]"), which previously made the per-route
        // failover breakdown unrecoverable from production logs.
        console.warn("[origin-chat] provider request failed", { requestId, durationMs: Math.max(0, now() - startedAt), code: error.code, status: error.status, retryable: error.retryable, diagnostic: JSON.stringify(failureDiagnostic) });
        res.setHeader("Cache-Control", "no-store");
        return res.status(error.status).json({
          code: error.code,
          message: error.message,
          retryable: error.retryable,
          retryAfterSeconds: error.retryAfterSeconds,
          providerTransportRequests: error.diagnostic?.transportRequestCount,
          requestId,
          retryAttempted: false,
          diagnostic: failureDiagnostic,
        });
      }
      console.error("[origin-chat] unexpected provider failure", { requestId, durationMs: Math.max(0, now() - startedAt), errorName: "unexpected" });
      res.setHeader("Cache-Control", "no-store");
      return res.status(503).json({ code: "PROVIDER_INTERNAL_ERROR", message: "無料AIとの通信に失敗しました。時間をおいて再度お試しください。", retryable: true, requestId, retryAttempted: false });
    }
  });
  return router;
}
