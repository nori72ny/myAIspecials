import { Router } from "express";
import { createOriginAnswerEnvelope, type OriginAnswerEnvelope } from "../lib/orchestration/OriginAnswerEnvelope.js";
import { extractProvidedOriginEvidence } from "../lib/orchestration/OriginAnswerEvidence.js";
import { buildOriginExecutionPlan } from "../lib/orchestration/OriginExecutionPolicy.js";
import type { OriginFreeModelEvidence } from "../lib/orchestration/OriginFreeModelCatalog.js";
import { buildGroundedResearchPartialAnswer, buildGroundedResearchReport } from "../research/groundedResearchV11.js";
import {
  adoptGroundedResearchSynthesis,
  buildGroundedResearchSynthesisInstruction,
  buildGroundedResearchSynthesisPrompt,
  diagnoseGroundedResearchSynthesisUnits,
  executeGroundedResearchSynthesisWithRetry,
  GROUNDED_RESEARCH_SYNTHESIS_RETRY_TIME_GATE_MS,
  isGroundedResearchSynthesisRetryEnabled,
  type QuoteFirstAdoptionContext,
} from "../research/groundedResearchSynthesisV12.js";
import { buildQuoteFirstContractInstruction, buildQuoteFirstRegistry, buildQuoteFirstRegistrySection, describeQuoteFirstEngagement, resolveQuoteFirstMode } from "../research/groundedResearchQuoteFirst.js";
import { executeGroundedResearchRecordsSynthesis, isGroundedResearchRecordsEnabled, RECORDS_PACKET_EXCERPT_CHARS } from "../research/groundedResearchRecordsV13.js";
import { evaluateSynthesisTriageShadow, resolveSynthesisTriageShadowEnabled, type SynthesisTriageShadowRecord } from "../research/groundedResearchSynthesisTriageShadow.js";
import { isRefinementOfPreviousAnswer, originClientPolicy, screenConversationForSend, type OriginChatBody, validateOriginChatMessages } from "./originChatValidation.js";
import { isSelfContainedCodeTaskRequest, resolveOriginCodeTaskRoutingMode } from "./originChatResponsePolicy.js";
import { buildResearchReport } from "./originResearchReport.js";
import { researchCurrentInformation, type OriginResearchResult, type OriginResearchSource } from "./originResearchSource.js";
import { buildOriginProviderFailureDiagnostic, measureOriginProviderRequestChars, OriginProviderError, summarizeOriginProviderAttempts, type OriginProviderAttemptDiagnostic, type OriginProviderExecutionRequest, type OriginProviderExecutionResult } from "./originProviderClient.js";
import { ORIGIN_CLOUDFLARE_WORKERS_AI_FREE_PROVIDER_ID, ORIGIN_GROQ_FREE_PROVIDER_ID } from "../lib/orchestration/OriginExecutionPolicy.js";
import { ORIGIN_CLOUDFLARE_FREE_MODEL } from "../lib/orchestration/OriginCloudflareFreeModelCatalog.js";
import { ORIGIN_GROQ_FREE_MODEL_ID } from "../lib/orchestration/OriginGroqFreeModelCatalog.js";
import { assertOriginZeroCostExecutionResultWithFailover } from "./originProviderFailover.js";
import { assertGroundedResearchRecordsZeroCost, createGroundedResearchRecordsRetryExecutorWithDetail, createGroundedResearchSynthesisProviderRetryExecutor, type GroundedResearchSynthesisProviderRetryExecutor, type GroundedResearchSynthesisProviderRetryOutcome } from "./originRecordsRetryRoute.js";
import {
  createDefaultOriginResearchExecutor,
  type OriginSearchGroundingDeps,
} from "../search/originSearchGrounding.js";

export type OriginResearchSynthesisExecutor = (request: OriginProviderExecutionRequest) => Promise<OriginProviderExecutionResult>;

export interface OriginResearchRouterOptions {
  env?: NodeJS.ProcessEnv;
  research?: (query: string) => Promise<OriginResearchResult>;
  searchGrounding?: OriginSearchGroundingDeps;
  /**
   * Bounded synthesis executor (same verified zero-cost failover executor the
   * chat router uses). When wired, retrieved sources are first offered to the
   * citation-validated synthesis stage; any failure degrades safely to the
   * deterministic extractive report. Null/absent keeps the historical
   * extractive-only behaviour (direct unit-test composition).
   */
  researchSynthesis?: OriginResearchSynthesisExecutor | null;
  /**
   * Provider-failure retry for the text synthesis (round-5 measure
   * 5-2b): the same executor the chat router wires (K-06 案A). When
   * the initial synthesis execution throws a provider failure, the
   * request is executed once on a free route the failed dispatch
   * did not already execute. Null keeps a test-supplied executor
   * seam; absent builds the default from the router's env.
   */
  researchSynthesisProviderRetry?: GroundedResearchSynthesisProviderRetryExecutor | null;
  catalogNow?: () => number;
  freeModelCatalog?: readonly OriginFreeModelEvidence[];
}

const MAX_PROVIDER_ATTEMPT_TIMEOUT_MS = 52_000;

function isFreshnessRequest(message: string): boolean {
  return /最新(?:の)?(?:情報|ニュース|料金|価格|株価|相場|仕様|バージョン|モデル|状況|結果)|今日の(?:ニュース|料金|価格|株価|相場|結果)|現在の(?:ニュース|料金|価格|株価|相場|仕様|バージョン|状況)|リアルタイム/.test(message)
    || /\b(?:news|pricing|prices?|real[- ]time)\b/i.test(message)
    || /\b(?:latest|current|today'?s?)\s+(?:information|news|pricing|prices?|rates?|status|results?|version|model)\b/i.test(message);
}

function isWeatherRequest(message: string): boolean {
  return message.includes("天気") || message.includes("傘は必要") || message.includes("傘いる") || message.includes("雨降る") || message.includes("雨？") || /\bweather\b/i.test(message);
}

function languageOf(message: string): "ja" | "en" { return /[ぁ-んァ-ヶ一-龠]/.test(message) ? "ja" : "en"; }

function sourceLabel(source: { domain?: string; sourceType?: string; url: string }): string {
  if (source.domain) return source.domain;
  try { return new URL(source.url).hostname; } catch { return source.sourceType === "encyclopedia" ? "Wikipedia" : "Web search"; }
}

type ResearchEvidenceSource = {
  domain?: string;
  sourceType?: string;
  url: string;
  excerpt: string;
  evidenceLevel: "snippet" | "page-verified";
  freshness: "recent" | "older" | "unknown";
};

type SourceAssessment = {
  domain: string;
  publisherKind: "encyclopedia-reference" | "public-web";
  officialStatus: "not-assessed";
  officialityBasis: "none";
  independenceBasis: "domain-only";
  domainOccurrenceCount: number;
  independenceStatus: "domain-distinct" | "same-domain";
  evidenceStrength: "strong" | "moderate" | "limited";
  confidenceBasis: string[];
};

type EvidenceComparison = {
  sourceCount: number;
  distinctDomainCount: number;
  encyclopediaReferenceCount: number;
  publicWebCount: number;
  officialSourceCount: null;
  officialStatus: "not-assessed";
  distinctSourceCount: number;
  repeatedDomainSourceCount: number;
  strongEvidenceCount: number;
  moderateEvidenceCount: number;
  limitedEvidenceCount: number;
  confidenceLevel: "strong" | "moderate" | "limited";
  confidenceScope: "retrieval-evidence-only";
  pageVerifiedCount: number;
  snippetCount: number;
  recentCount: number;
  olderCount: number;
  unknownFreshnessCount: number;
  duplicateTextGroupCount: number;
  semanticAgreement: "not-assessed";
  semanticConflict: "not-assessed";
};

function assessSources(sources: ResearchEvidenceSource[]): SourceAssessment[] {
  const domains = sources.map((source) => sourceLabel(source).toLocaleLowerCase());
  const domainCounts = new Map<string, number>();
  for (const domain of domains) domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
  return sources.map((source, index) => {
    const domainOccurrenceCount = domainCounts.get(domains[index]) ?? 1;
    const evidenceStrength = source.evidenceLevel === "page-verified"
      ? source.freshness === "recent" ? "strong" : "moderate"
      : source.freshness === "recent" ? "moderate" : "limited";
    return {
      domain: domains[index],
      publisherKind: source.sourceType === "encyclopedia" ? "encyclopedia-reference" : "public-web",
      officialStatus: "not-assessed",
      officialityBasis: "none",
      independenceBasis: "domain-only",
      domainOccurrenceCount,
      independenceStatus: domainOccurrenceCount === 1 ? "domain-distinct" : "same-domain",
      evidenceStrength,
      confidenceBasis: [source.evidenceLevel, source.freshness, domainOccurrenceCount === 1 ? "unique-domain" : "repeated-domain"],
    };
  });
}

function sourceNatureLabel(assessment: SourceAssessment, language: "ja" | "en"): string {
  if (language === "ja") {
    return `媒体区分: ${assessment.publisherKind === "encyclopedia-reference" ? "百科事典型の参考情報" : "公開Web"}\n公式性: 未判定（確認根拠なし）\n独立性: ${assessment.independenceStatus === "domain-distinct" ? "他ソースと異なるドメイン" : "同一ドメインの別ソースあり"}（ドメイン単位のみ）\n取得証拠の強さ: ${assessment.evidenceStrength}`;
  }
  return `Publisher type: ${assessment.publisherKind === "encyclopedia-reference" ? "Encyclopedia reference" : "Public web"}\nOfficial status: not assessed (no verification basis)\nIndependence: ${assessment.independenceStatus === "domain-distinct" ? "distinct domain" : "same domain as another source"} (domain-level only)\nRetrieval evidence strength: ${assessment.evidenceStrength}`;
}

function normalizeEvidenceText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function buildEvidenceComparison(sources: ResearchEvidenceSource[]): EvidenceComparison {
  const normalizedTextCounts = new Map<string, number>();
  const assessments = assessSources(sources);
  const distinctDomainCount = new Set(assessments.map((assessment) => assessment.domain)).size;
  const pageVerifiedCount = sources.filter((source) => source.evidenceLevel === "page-verified").length;
  const recentCount = sources.filter((source) => source.freshness === "recent").length;
  const confidenceLevel = distinctDomainCount >= 2 && pageVerifiedCount >= 2 && recentCount >= 1
    ? "strong"
    : distinctDomainCount >= 2 && (pageVerifiedCount >= 1 || recentCount >= 1)
      ? "moderate"
      : "limited";
  for (const source of sources) {
    const normalized = normalizeEvidenceText(source.excerpt);
    if (normalized) normalizedTextCounts.set(normalized, (normalizedTextCounts.get(normalized) ?? 0) + 1);
  }
  return {
    sourceCount: sources.length,
    distinctDomainCount,
    encyclopediaReferenceCount: assessments.filter((assessment) => assessment.publisherKind === "encyclopedia-reference").length,
    publicWebCount: assessments.filter((assessment) => assessment.publisherKind === "public-web").length,
    officialSourceCount: null,
    officialStatus: "not-assessed",
    distinctSourceCount: assessments.filter((assessment) => assessment.independenceStatus === "domain-distinct").length,
    repeatedDomainSourceCount: assessments.filter((assessment) => assessment.independenceStatus === "same-domain").length,
    strongEvidenceCount: assessments.filter((assessment) => assessment.evidenceStrength === "strong").length,
    moderateEvidenceCount: assessments.filter((assessment) => assessment.evidenceStrength === "moderate").length,
    limitedEvidenceCount: assessments.filter((assessment) => assessment.evidenceStrength === "limited").length,
    confidenceLevel,
    confidenceScope: "retrieval-evidence-only",
    pageVerifiedCount,
    snippetCount: sources.filter((source) => source.evidenceLevel === "snippet").length,
    recentCount,
    olderCount: sources.filter((source) => source.freshness === "older").length,
    unknownFreshnessCount: sources.filter((source) => source.freshness === "unknown").length,
    duplicateTextGroupCount: [...normalizedTextCounts.values()].filter((count) => count > 1).length,
    semanticAgreement: "not-assessed",
    semanticConflict: "not-assessed",
  };
}

function comparisonContent(comparison: EvidenceComparison, language: "ja" | "en"): string {
  if (language === "ja") {
    return `## 証拠比較
- 情報源: ${comparison.sourceCount}件（独立ドメイン ${comparison.distinctDomainCount}、ドメイン単位のみ）
- 媒体区分: 百科事典型 ${comparison.encyclopediaReferenceCount}件 / 公開Web ${comparison.publicWebCount}件
- 公式情報源: 未判定（確認根拠がない限り推測しません）
- 独立性: 異なるドメインのソース ${comparison.distinctSourceCount}件 / 同一ドメイン重複 ${comparison.repeatedDomainSourceCount}件
- 取得証拠の強さ: ${comparison.confidenceLevel}（取得証拠のみ。内容の真偽や媒体の信頼性は未評価）
- 証拠: ページ確認済み ${comparison.pageVerifiedCount}件 / 検索スニペット ${comparison.snippetCount}件
- 鮮度: 30日以内 ${comparison.recentCount}件 / 30日超 ${comparison.olderCount}件 / 不明 ${comparison.unknownFreshnessCount}件
- 重複テキスト: ${comparison.duplicateTextGroupCount}グループ
- 意味上の一致・矛盾: 未判定（取得テキストだけから推測しません）`;
  }
  return `## Evidence comparison
- Sources: ${comparison.sourceCount} (distinct domains: ${comparison.distinctDomainCount}; domain-level only)
- Publisher types: ${comparison.encyclopediaReferenceCount} encyclopedia reference / ${comparison.publicWebCount} public web
- Official sources: not assessed (ORIGIN requires explicit verification evidence)
- Independence: ${comparison.distinctSourceCount} distinct-domain source(s) / ${comparison.repeatedDomainSourceCount} repeated-domain source(s)
- Retrieval evidence confidence: ${comparison.confidenceLevel} (retrieval evidence only; factual accuracy and publisher trust are not assessed)
- Evidence: ${comparison.pageVerifiedCount} page verified / ${comparison.snippetCount} search snippets
- Freshness: ${comparison.recentCount} within 30 days / ${comparison.olderCount} older / ${comparison.unknownFreshnessCount} unknown
- Duplicate text: ${comparison.duplicateTextGroupCount} group(s)
- Semantic agreement or conflict: not assessed (ORIGIN does not infer this from retrieved text alone)`;
}

function freshnessLabel(freshness: "recent" | "older" | "unknown", language: "ja" | "en"): string {
  if (language === "ja") {
    if (freshness === "recent") return "更新確認: 取得時点から30日以内";
    if (freshness === "older") return "更新確認: 取得時点から30日超";
    return "更新日時不明";
  }
  if (freshness === "recent") return "Update recency: within 30 days of retrieval";
  if (freshness === "older") return "Update recency: more than 30 days before retrieval";
  return "Update date unknown";
}

function envelope(content: string, language: "ja" | "en", status: "passed" | "not-run", summary: string, evidence: ReturnType<typeof extractProvidedOriginEvidence>): OriginAnswerEnvelope {
  const result = createOriginAnswerEnvelope({
    language,
    conclusion: content.split("\n\n")[0].slice(0, 500),
    answer: content,
    evidence,
    verification: { status, independentReviewPerformed: status === "passed", summary },
    limitations: [language === "ja" ? "情報には検索スニペットと、取得できた原典本文の抜粋が含まれます。本文取得は事実の真偽の検証ではありません。検索結果の掲載順・内容は変動するため、重要な価格・契約・公式発表などは原典を開いて最終確認してください。" : "Evidence includes search snippets and original passages where retrieval succeeded. Retrieval does not verify factual accuracy. Rankings and content can change, so verify important prices, contracts, and official announcements against the original source."],
    nextActions: [language === "ja" ? "重要な事実の一致・矛盾は、各原典を開いて確認してください。" : "Open each original source to verify agreement or conflict on important facts."],
  });
  if (result.ok === false) throw new Error(result.code);
  return result.value;
}

/**
 * Total-length ceiling for the records-validation failure body
 * (R-PR-9a): defense in depth so this fallback can never again grow
 * into a dump, whatever the retrieved titles contain.
 */
export const RESEARCH_RECORDS_FAILURE_MAX_CONTENT_CHARS = 4_000;

/**
 * Answer body for a records-path failure on this router
 * (R-PR-9a, RPR9_DESIGN_2026-11-15 §2 R9-A; extended by R-PR-9d to
 * the records helper's own provider failure): the same deterministic
 * partial answer the chat router falls back to — an honest lead
 * stating that no summarized answer could be produced, and the
 * confirmed scope as one card per source (id, domain, linked title) —
 * instead of the extractive report plus the full-excerpt
 * concatenation (the F-12 dump). The records outcome exposes no
 * verified material on failure, so the body is built from retrieval
 * facts only and pastes no source text; nothing is completed by
 * invention. Defense in depth: no single line (the largest unit an
 * evidence quote could occupy in this body) exceeds the records
 * packet excerpt cap, and the whole body is capped at
 * RESEARCH_RECORDS_FAILURE_MAX_CONTENT_CHARS, truncated at a line
 * boundary with an explicit omission note.
 */
export function buildResearchRecordsValidationFailureAnswer(
  sources: readonly OriginResearchSource[],
  language: "ja" | "en",
  question = "",
): string {
  // N-2b: the partial answer's quotes are the sources' evidence-card
  // claim sentences, selected against the question when the caller
  // has it (the route handler below does).
  const partial = buildGroundedResearchPartialAnswer(sources, language, question);
  const cappedLines = partial.split("\n").map((line) =>
    line.length <= RECORDS_PACKET_EXCERPT_CHARS
      ? line
      : `${line.slice(0, RECORDS_PACKET_EXCERPT_CHARS - 1)}…`,
  );
  let content = cappedLines.join("\n");
  if (content.length > RESEARCH_RECORDS_FAILURE_MAX_CONTENT_CHARS) {
    const note = language === "ja" ? "（出典一覧の一部を省略しました）" : "(Part of the source list was omitted.)";
    const budget = RESEARCH_RECORDS_FAILURE_MAX_CONTENT_CHARS - note.length - 1;
    const head = content.slice(0, budget);
    const lastBreak = head.lastIndexOf("\n");
    content = `${lastBreak > 0 ? head.slice(0, lastBreak) : head}\n${note}`;
  }
  return content;
}

export function createOriginResearchRouter(options: OriginResearchRouterOptions = {}) {
  const router = Router();
  const env = options.env ?? process.env;
  const catalogNow = options.catalogNow ?? Date.now;
  const researchSynthesis = options.researchSynthesis ?? null;
  // Source-layer wiring: when the app supplies env / search-grounding options
  // (production does, via createOriginApp), freshness questions are served by
  // the search-grounding pipeline (GDELT / Tavily / Wikipedia / JMA
  // under the $0 evidence catalog) in front of the legacy research function,
  // which remains the fallback for questions with no enabled grounding route.
  // With no options the router keeps its historical direct use of the legacy
  // research function. Either way the fail-closed contract below is unchanged:
  // no verified sources -> 503 RESEARCH_SOURCE_UNAVAILABLE, never a model
  // completion.
  const research = options.research ?? (options.env || options.searchGrounding
    ? createDefaultOriginResearchExecutor(
        { env: options.env ?? process.env, ...(options.searchGrounding ?? {}) },
        researchCurrentInformation,
      )
    : researchCurrentInformation);
  router.post("/api/chat", async (req, res, next) => {
    // Handler start, recorded for the synthesis retry time gate
    // (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2.4). This router has no injected
    // wall clock of its own, so the catalog clock doubles as the timer.
    const handlerStartedAt = catalogNow();
    const body = (req.body ?? {}) as OriginChatBody;
    const messages = validateOriginChatMessages(body.messages);
    if (!messages || messages[messages.length - 1].role !== "user") return next();
    const query = messages[messages.length - 1].content;
    const explicitResearch = /調査レポート|出典付き|出典つき|ファクトチェック|複数ソース|\b(?:research report|fact[- ]check|compare sources)\b/i.test(query);
    // CB-1 passthrough (CODE_TASK_PREDICATE_PROD_GAP_DIAGNOSIS_2026-11-23,
    // 案1): this router's own freshness scan runs over the raw text —
    // fenced code included — so a self-contained code task whose pasted
    // code merely contains words like `price` was intercepted here and
    // never reached the chat routers' policy layer where the CB-1
    // exemption lives. When the code-task routing mode is not off, a
    // request the shared predicate accepts is handed down to the chat
    // routers instead, exactly like the weather exclusion above. The
    // predicate itself already refuses any prose with explicit
    // freshness intent, and an explicit research request is still
    // intercepted here in every mode. With the mode off (the default)
    // the predicate is not evaluated and interception is unchanged.
    const codeTaskPassthrough = !explicitResearch
      && resolveOriginCodeTaskRoutingMode(env) !== "off"
      && isSelfContainedCodeTaskRequest(query);
    // P1 countermeasure 2: a client-marked refinement of the previous
    // answer is a transformation of that answer, never a research
    // request, so it passes through without the text scans above —
    // the marker is an explicit request field, not a text pattern,
    // and it counts only when a previous answer actually exists (see
    // isRefinementOfPreviousAnswer).
    const refinementPassthrough = isRefinementOfPreviousAnswer(body, messages);
    if ((!isFreshnessRequest(query) && !explicitResearch) || isWeatherRequest(query) || codeTaskPassthrough || refinementPassthrough) return next();
    // S-1b: the same shared structured screen as the chat routers. This
    // router never sends conversation history externally (only the final
    // user query and source-derived prompts leave), so a sanitized
    // outcome simply proceeds; blocked outcomes keep the 422 below.
    const screenResult = screenConversationForSend(messages);
    if (screenResult.outcome === "sanitized") console.info("[origin-research] sensitive input in assistant history noted for send screening", { sensitiveKinds: screenResult.redactedKinds, redactionCount: screenResult.redactionCount, attribution: "assistant" });
    if (screenResult.outcome === "blocked") return res.status(422).json({ code: "SENSITIVE_INPUT_BLOCKED", message: "秘密情報の可能性がある内容を検出したため、外部情報源への送信を停止しました。", retryable: false, sensitiveKinds: screenResult.sensitiveKinds });

    const language = languageOf(query);
    const result = await research(query);
    if (!result.ok) {
      // Observability (RESEARCH_FLOOR_DESIGN_2026-11-17 §3 R-0): this
      // branch previously logged nothing, so a zero-source outcome on
      // the research route could not be attributed after the fact. The
      // grounding reason and the freshness / candidate aggregates are
      // recorded as flat scalars (nested objects collapse in serialized
      // log output), counts and codes only — no titles or text.
      console.warn("[origin-research] research grounding unavailable", {
        ...(result.groundingFailure ? { groundingFailure: result.groundingFailure } : {}),
        ...(result.failure ? { failureStage: result.failure.stage, failureCode: result.failure.code } : {}),
        ...(result.grounding
          ? {
              searchGrounding: result.grounding,
              groundingVerifiedFreshCount: result.grounding.verifiedFreshSourceCount,
              groundingUnknownDateCount: result.grounding.unknownDateSourceCount,
              groundingDroppedStaleCount: result.grounding.droppedStaleSourceCount,
              groundingDroppedUndatedCount: result.grounding.droppedUndatedSourceCount,
              ...(result.grounding.candidateStats
                ? {
                    groundingCandidateTotalCount: result.grounding.candidateStats.totalCount,
                    groundingCandidateDroppedByScreenCount: result.grounding.candidateStats.droppedByScreenCount,
                    groundingCandidateDroppedByFreshnessCount: result.grounding.candidateStats.droppedByFreshnessCount,
                    // Full disposition chain (案1): same flat scalars
                    // as the chat router's fail-closed line.
                    ...(result.grounding.candidateStats.keptCount !== undefined
                      ? { groundingCandidateKeptCount: result.grounding.candidateStats.keptCount }
                      : {}),
                    ...(result.grounding.candidateStats.selectedCount !== undefined
                      ? { groundingCandidateSelectedCount: result.grounding.candidateStats.selectedCount }
                      : {}),
                    ...(result.grounding.candidateStats.droppedBySelectionCount !== undefined
                      ? { groundingCandidateDroppedBySelectionCount: result.grounding.candidateStats.droppedBySelectionCount }
                      : {}),
                    ...(result.grounding.candidateStats.selectionDropReasonCounts
                      ? {
                          groundingSelectionDroppedMissingIdentityCount: result.grounding.candidateStats.selectionDropReasonCounts.missingIdentity ?? 0,
                          groundingSelectionDroppedDuplicateUrlCount: result.grounding.candidateStats.selectionDropReasonCounts.duplicateUrl ?? 0,
                          groundingSelectionDroppedDuplicateDomainCount: result.grounding.candidateStats.selectionDropReasonCounts.duplicateDomain ?? 0,
                          groundingSelectionDroppedOverLimitCount: result.grounding.candidateStats.selectionDropReasonCounts.overLimit ?? 0,
                        }
                      : {}),
                  }
                : {}),
            }
          : {}),
      });
      const message = language === "ja"
        ? "現在、無料の公開情報源から最新情報を取得できませんでした。未確認の内容を通常AIで補完せず、安全に停止しました。時間をおいて手動で再度お試しください。"
        : "Current information could not be retrieved from the free public sources. ORIGIN stopped safely instead of filling the gap with an unverified model answer. Please try again manually later.";
      return res.status(503).json({
        code: "RESEARCH_SOURCE_UNAVAILABLE",
        message,
        retryable: true,
        retryAttempted: false,
        costEvidenceStatus: "NOT_MEASURED",
        costUsd: 0,
        freeOnly: true,
        paidFallbackUsed: false,
        research: { sources: [], status: "unavailable", failure: result.failure, fallback: result.fallback, ...(result.groundingFailure ? { groundingFailure: result.groundingFailure } : {}) },
      });
    }

    const comparison = buildEvidenceComparison(result.sources);
    const sourceAssessments = assessSources(result.sources);
    const report = buildResearchReport(result.sources, language);

    // Bounded synthesis (the same citation-validated contract as the chat
    // router's research stage): one verified zero-cost model call turns the
    // retrieved packet into a direct answer with per-claim citations. Any
    // failure — plan unavailable, provider error, or citation validation —
    // degrades safely to the deterministic extractive report below; an
    // answer is never invented and the request never becomes unanswerable.
    let synthesisStatus: string = researchSynthesis ? "not-run" : "disabled";
    let synthesisFailureCode: string | undefined;
    // Provider-attempt observation + provider-retry record
    // (round-5 measures 5-2a/5-2b): same fields and discipline as
    // the chat router — the whitelisted attempt summaries of a
    // provider-failed synthesis ride the final return's
    // research.synthesis record, so this router's failures are
    // attributable to a route and model from the response itself.
    let synthesisProviderAttempts: OriginProviderAttemptDiagnostic[] = [];
    // PR-A observation: the V12 synthesis request's payload size,
    // recorded with the attempt record (see the chat router).
    let synthesisPayloadChars: number | undefined;
    // Synthesis triage stage 1, shadow half
    // (SYNTHESIS_RELIABILITY_DESIGN_2026-11-27 §8.2 / §9 PR-B):
    // same wiring as the chat router — evaluated immediately
    // before the synthesis dispatch, recorded on every
    // downstream routing block, never alters delivery.
    let synthesisTriageShadow: SynthesisTriageShadowRecord | undefined;
    let synthesisProviderRetryRoute: 2 | 3 | null = null;
    let synthesisProviderRetrySkipDetail: string | null = null;
    let synthesisProviderRetryFailed = false;
    // Set when the records path itself settled this branch with a
    // failure — a validation failure, or the records helper
    // throwing (which surfaces as provider-failed). R-PR-9d: both
    // take the deterministic partial answer at the final return;
    // a provider failure of the TEXT synthesis does not set this
    // flag and keeps the extractive body.
    let recordsFailure = false;
    const safeSources = result.sources.filter((source) => {
      try {
        const url = new URL(source.url);
        return url.protocol === "https:" && !url.username && !url.password;
      } catch {
        return false;
      }
    }).slice(0, 8);
    if (researchSynthesis && safeSources.length > 0) {
      const synthesisPlan = buildOriginExecutionPlan(
        { goal: query.trim(), requiresCodeChanges: false, requiresFreshResearch: true, containsSecrets: false },
        { openRouterConfigured: Boolean(env.OPENROUTER_API_KEY) },
        originClientPolicy(body),
        { freeModelCatalog: options.freeModelCatalog, nowMs: catalogNow() },
      );
      if (synthesisPlan.ok === true) {
        // Triage shadow (§8.2): same wiring as the chat router —
        // evaluated on the exact pool the dispatch is about to
        // read, before either the records or the text path runs;
        // recorded (log + routing, counts and codes only) and
        // otherwise ignored. Switch
        // ORIGIN_SYNTHESIS_TRIAGE_MODE=off disables recording.
        if (resolveSynthesisTriageShadowEnabled(env)) {
          synthesisTriageShadow = evaluateSynthesisTriageShadow({
            question: query,
            sources: safeSources,
            nowMs: catalogNow(),
            language,
          });
          console.info("[origin-research] synthesis triage shadow", {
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
        // R-PR-3): the shared records helper is offered the synthesis.
        // With the kill switch OFF it reports not-attempted and the
        // text path below runs exactly as before. With it ON, the
        // records outcome settles this branch: adoption returns the
        // rendered answer, and any records failure degrades to the
        // extractive report (fail-closed, §12) — the text path is
        // never run for a records-selected request. This router has
        // no downstream artifact stage, so §7.4's output-form route
        // selection does not apply here.
        let recordsSettled = false;
        try {
          const recordsOutcome = await executeGroundedResearchRecordsSynthesis(researchSynthesis, {
            plan: { ...synthesisPlan.plan, timeoutMs: Math.min(synthesisPlan.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS) },
            query,
            sources: safeSources,
            language,
            enabled: isGroundedResearchRecordsEnabled(env),
            // The records assertion dispatches per result shape: the
            // retry's bare route-2/route-3 results are verified by
            // their own route's assertion (R-PR-5); composites and
            // bare route-1 results keep the standing assertion.
            assertZeroCost: (result) => assertGroundedResearchRecordsZeroCost(result, synthesisPlan.plan.modelId),
            // Fresh retry (§10): re-execute the records request on the
            // route after the one that served the initial result; the
            // time gate runs on this router's catalog clock pair
            // (handlerStartedAt / catalogNow). The detailed executor
            // (R-PR-8d) names the derivation stage when no next route
            // exists, recorded as retrySkipDetail.
            executeRetry: createGroundedResearchRecordsRetryExecutorWithDetail({ env, nowMs: catalogNow(), deadlineAtMs: handlerStartedAt + GROUNDED_RESEARCH_SYNTHESIS_RETRY_TIME_GATE_MS, now: catalogNow }),
            startedAtMs: handlerStartedAt,
            now: catalogNow,
          });
          // Round-6 measure 6-1a: same records-path attempt record
          // as the chat router — the outcome's consumed execution
          // result carries the attempts (success durations included)
          // that were previously attributable nowhere.
          if (recordsOutcome.attempted && synthesisProviderAttempts.length === 0) {
            synthesisProviderAttempts = summarizeOriginProviderAttempts(recordsOutcome.result?.attempts);
          }
          if (recordsOutcome.attempted) {
            recordsSettled = true;
            if (recordsOutcome.adopted === true && recordsOutcome.text !== undefined && recordsOutcome.result !== undefined) {
              const recordsText = recordsOutcome.text;
              const recordsResult = recordsOutcome.result;
              console.info("[origin-research] research records completed", {
                synthesisPath: "records",
                ...recordsOutcome.metrics,
              });
              const recordsReason = language === "ja"
                ? "無料公開Web検索で取得した証拠を、検証済み$0モデルの1回実行でレコード形式で取得し、逐語検証を通ったレコードだけから決定的に組み立てました。主張の真偽・網羅性・媒体の権威性は独立検証していません。"
                : "Retrieved public evidence was obtained in records form with one verified zero-cost model execution and assembled deterministically from records whose quotes passed verbatim checks. Claim truth, completeness, and publisher authority were not independently verified.";
              return res.status(200).json({
                status: 200,
                content: recordsText,
                answer: envelope(recordsText, language, "not-run", recordsReason, extractProvidedOriginEvidence(recordsText)),
                routing: {
                  model: synthesisPlan.plan.providerLabel,
                  provider: result.searchProvider ?? "DuckDuckGo",
                  cost: recordsResult.actualCostUsd,
                  actualCostUsd: recordsResult.actualCostUsd,
                  costEvidenceStatus: "NOT_MEASURED",
                  freeOnly: true,
                  verificationStatus: "not-run",
                  answerMode: "research",
                  synthesisStatus: "records-validated",
                  synthesisPath: "records",
                  synthesisSourceCount: recordsOutcome.usedSourceIds.length,
                  ...(recordsOutcome.partial ? { synthesisPartial: true } : {}),
                  sourceCount: safeSources.length,
                  ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}),
                },
                research: {
                  source: result.searchProvider ?? "DuckDuckGo",
                  sources: result.sources,
                  report,
                  sourceAssessments,
                  comparison,
                  fallback: result.fallback,
                  ...(result.grounding ? { grounding: result.grounding } : {}),
                  synthesis: {
                    status: "records-validated",
                    path: "records",
                    sourceCount: recordsOutcome.usedSourceIds.length,
                    ...(recordsOutcome.partial ? { partial: true } : {}),
                    ...(synthesisProviderAttempts.length > 0 ? { attempts: synthesisProviderAttempts } : {}),
                    ...(recordsOutcome.payloadChars !== undefined ? { payloadChars: recordsOutcome.payloadChars } : {}),
                  },
                },
              });
            }
            synthesisStatus = "records-validation-failed";
            synthesisFailureCode = recordsOutcome.failureCode;
            recordsFailure = true;
            console.warn("[origin-research] research records discarded", {
              synthesisPath: "records",
              code: recordsOutcome.failureCode,
              ...recordsOutcome.metrics,
            });
          }
        } catch (error) {
          recordsSettled = true;
          synthesisStatus = "provider-failed";
          synthesisFailureCode = error instanceof OriginProviderError ? error.code : "PROVIDER_INTERNAL_ERROR";
          // Round-5 measure 5-2a: the attempt record also rides
          // the response, not only the log line below.
          if (error instanceof OriginProviderError) {
            synthesisProviderAttempts = buildOriginProviderFailureDiagnostic(error).failoverAttempts;
          }
          recordsFailure = true;
          // Observability (RESEARCH_FLOOR_DESIGN_2026-11-17 §3 R-0):
          // the whitelisted failover-attempt summary rides the log line
          // so an unavailability can be attributed to the route that
          // actually failed, not only to the final surfaced code.
          console.warn("[origin-research] research records unavailable; partial answer fallback applies", {
            code: synthesisFailureCode,
            ...(error instanceof OriginProviderError ? { failureDiagnostic: buildOriginProviderFailureDiagnostic(error) } : {}),
          });
        }
        if (!recordsSettled) try {
          // Quote-first generation contract (ORIGIN_QUOTE_FIRST_MODE,
          // default off; groundedResearchQuoteFirst.ts): same wiring
          // as the chat router — shadow / enforce add the registry and
          // contract and run adoption under the quote-first context;
          // off, or an empty evidence packet, changes nothing.
          const quoteFirstMode = resolveQuoteFirstMode(env);
          const quoteFirstRegistry = quoteFirstMode === "off"
            ? null
            : buildQuoteFirstRegistry(safeSources, query);
          const quoteFirstContext: QuoteFirstAdoptionContext | undefined =
            quoteFirstRegistry && quoteFirstRegistry.entries.length > 0 && quoteFirstMode !== "off"
              ? { mode: quoteFirstMode, registry: quoteFirstRegistry }
              : undefined;
          if (quoteFirstRegistry) {
            // Quote-first engagement (shadow observation protocol,
            // SEARCH_RELIABILITY_95_PLAN_2026-11-24 §4 item 2): same
            // line as the chat router — counts and codes only, before
            // execution, so armed-but-not-engaged requests (empty
            // registry) and pre-adoption failures stay on record as
            // the observation's denominator.
            const quoteFirstEngagement = describeQuoteFirstEngagement(quoteFirstMode, quoteFirstRegistry);
            if (quoteFirstEngagement) {
              console.info("[origin-research] research synthesis quote-first engagement", {
                ...quoteFirstEngagement,
              });
            }
          }
          const synthesisRequest: OriginProviderExecutionRequest = {
            plan: { ...synthesisPlan.plan, timeoutMs: Math.min(synthesisPlan.plan.timeoutMs, MAX_PROVIDER_ATTEMPT_TIMEOUT_MS) },
            // Answer-length package (2026-11-29, item 6): same
            // source-count mark as the chat router's synthesis, so
            // the rich-source budget floor applies here too.
            synthesisSourceCount: safeSources.length,
            messages: [{
              role: "user",
              content: buildGroundedResearchSynthesisPrompt(
                query,
                safeSources,
                buildGroundedResearchReport(query, safeSources).conflicts,
                language,
                [],
                quoteFirstContext ? buildQuoteFirstRegistrySection(quoteFirstContext.registry, language) : undefined,
              ),
            }],
            systemInstruction: buildGroundedResearchSynthesisInstruction(
              language,
              [],
              quoteFirstContext ? buildQuoteFirstContractInstruction(language) : undefined,
            ),
          };
          synthesisPayloadChars = measureOriginProviderRequestChars(synthesisRequest);
          // Provider-failure retry (round-5 measure 5-2b): this
          // router previously had NO retry for the text synthesis —
          // a provider failure threw straight to the extractive
          // landing while the chat router retried on a route the
          // failed dispatch did not execute (K-06 案A). The same
          // executor is wired here now, with the same discipline:
          // validation rejections never reach this layer (they do
          // not throw), integrity failures are not eligible, a
          // retry failure rethrows the ORIGINAL error so the
          // standing provider-failed handling below records the
          // first failure exactly as before, and the retry's bare
          // route results are verified by the records assertion
          // (the chat router's R-PR-5 shape). Free routes only —
          // the executor's candidates are routes 2 and 3.
          const synthesisProviderRetryExecutor: GroundedResearchSynthesisProviderRetryExecutor =
            options.researchSynthesisProviderRetry
            ?? createGroundedResearchSynthesisProviderRetryExecutor({ env, nowMs: catalogNow(), deadlineAtMs: handlerStartedAt + GROUNDED_RESEARCH_SYNTHESIS_RETRY_TIME_GATE_MS, now: catalogNow });
          let initialSynthesisResult: OriginProviderExecutionResult;
          try {
            initialSynthesisResult = await researchSynthesis(synthesisRequest);
            assertOriginZeroCostExecutionResultWithFailover(initialSynthesisResult, synthesisPlan.plan.modelId);
          } catch (initialSynthesisError) {
            // Round-5 measure 5-2a: keep the failed dispatch's
            // attempt record for the response; the retry branches
            // append their own attempt when one executes and fails.
            const initialAttempts: OriginProviderAttemptDiagnostic[] =
              initialSynthesisError instanceof OriginProviderError
                ? buildOriginProviderFailureDiagnostic(initialSynthesisError).failoverAttempts
                : [];
            synthesisProviderAttempts = initialAttempts;
            let retryOutcome: GroundedResearchSynthesisProviderRetryOutcome | null = null;
            const providerRetryStartedAt = catalogNow();
            try {
              retryOutcome = await synthesisProviderRetryExecutor(
                synthesisRequest,
                initialSynthesisError,
                Math.max(0, catalogNow() - handlerStartedAt),
              );
              if (retryOutcome.kind === "executed") {
                assertGroundedResearchRecordsZeroCost(retryOutcome.result, synthesisPlan.plan.modelId);
                // Round-6 measure 6-1a: a SUCCESSFUL provider retry
                // joins the attempt record too (same construction as
                // the chat router: the bare result's routing evidence
                // plus the measured executor duration, or the
                // composite result's own attempts when it carries
                // them).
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
                        durationMs: Math.max(0, catalogNow() - providerRetryStartedAt),
                      }])),
                ];
              }
            } catch {
              retryOutcome = null;
              synthesisProviderRetryFailed = true;
            }
            if (!retryOutcome) {
              console.warn("[origin-research] research synthesis provider retry failed", {
                code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
              });
              throw initialSynthesisError;
            }
            if (retryOutcome.kind === "skipped") {
              synthesisProviderRetrySkipDetail = retryOutcome.skipDetail;
              console.info("[origin-research] research synthesis provider retry skipped", {
                synthesisProviderRetrySkipDetail: retryOutcome.skipDetail,
                code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
              });
              throw initialSynthesisError;
            }
            if (retryOutcome.kind === "failed") {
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
              console.warn("[origin-research] research synthesis provider retry attempt failed", {
                synthesisProviderRetryRoute: retryOutcome.route,
                code: retryOutcome.errorCode,
              });
              throw initialSynthesisError;
            }
            synthesisProviderRetryRoute = retryOutcome.route;
            console.info("[origin-research] research synthesis provider retry executed", {
              synthesisProviderRetryRoute: retryOutcome.route,
              code: initialSynthesisError instanceof OriginProviderError ? initialSynthesisError.code : "PROVIDER_INTERNAL_ERROR",
            });
            initialSynthesisResult = retryOutcome.result;
          }
          // Same adoption gate as the chat router (synthesis salvage, §3):
          // the unchanged citation validator decides; an
          // UNCITED_FACTUAL_UNIT-only failure may be salvaged by removing
          // the uncited unit lines and re-running the same validator.
          const initialAdoption = adoptGroundedResearchSynthesis(
            initialSynthesisResult.text,
            safeSources,
            quoteFirstContext ? { quoteFirst: quoteFirstContext } : undefined,
          );
          // Feedback retry (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2): the
          // same shared helper as the chat router makes at most one
          // corrective retry when the adoption gate still rejects the
          // synthesis; on a retry failure the initial verdict stands.
          const retryOutcome = await executeGroundedResearchSynthesisWithRetry(researchSynthesis, {
            initialRequest: synthesisRequest,
            initialResult: initialSynthesisResult,
            initialAdoption,
            sources: safeSources,
            language,
            elapsedMs: Math.max(0, catalogNow() - handlerStartedAt),
            enabled: isGroundedResearchSynthesisRetryEnabled(env),
            quoteFirst: quoteFirstContext,
            assertZeroCost: (result) => assertOriginZeroCostExecutionResultWithFailover(result, synthesisPlan.plan.modelId),
            onRetryAttempt: (info) => console.info("[origin-research] research synthesis retry attempted", {
              synthesisRetryAttempted: true,
              ...info,
            }),
          });
          const adoption = retryOutcome.adoption;
          if (adoption.quoteFirst) {
            // Quote-first observability: counts, codes, and the mode
            // only — no answer text, quote text, or question text.
            console.info("[origin-research] research synthesis quote-first", {
              ...adoption.quoteFirst,
            });
          }
          if (adoption.redactionRemnantsRemoved) {
            // Redaction-remnant scrub observability (A-02 fix):
            // counts only — no answer text, unit text, or marker
            // context is ever logged.
            console.info("[origin-research] research synthesis redaction remnants scrubbed", {
              redactionRemnantsRemoved: adoption.redactionRemnantsRemoved,
              redactionUnitsDropped: adoption.redactionUnitsDropped ?? 0,
            });
          }
          // The execution result the rest of this branch consumes: the
          // retry's when a retry ran and was adopted, otherwise the
          // initial one.
          const synthesisResult = retryOutcome.result;
          // Round-6 measure 6-1a: record the successful executions'
          // attempts — durations included — exactly as the chat
          // router does, so this router's success-duration
          // distribution is measurable from the response too.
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
          if (adoption.adopted === true) {
            const synthesizedContent = adoption.text;
            const synthesizedReason = retryOutcome.retried
              ? language === "ja"
                ? "無料公開Web検索で取得した証拠を、検証済み$0モデルの2回実行（初回と検証フィードバックによる再試行）で統合しました。引用先が取得済みソースと一致することは機械検証しましたが、主張の真偽・網羅性・媒体の権威性は独立検証していません。"
                : "Retrieved public evidence was synthesized with verified zero-cost model executions: the initial run plus one validation-feedback retry. Citation structure was validated against the retrieved sources; claim truth, completeness, and publisher authority were not independently verified."
              : language === "ja"
                ? "無料公開Web検索で取得した証拠を、検証済み$0モデルの1回実行で統合しました。引用先が取得済みソースと一致することは機械検証しましたが、主張の真偽・網羅性・媒体の権威性は独立検証していません。"
                : "Retrieved public evidence was synthesized with one verified zero-cost model execution. Citation structure was validated against the retrieved sources; claim truth, completeness, and publisher authority were not independently verified.";
            if (adoption.salvaged) {
              // Completion log for a salvaged adoption (§3.7): counts only.
              // The unit diagnostics describe the ORIGINAL synthesis text;
              // after a feedback retry, the adopted text came from the
              // retry execution, so the diagnostics describe its text.
              const unitDiagnostics = diagnoseGroundedResearchSynthesisUnits(synthesisResult.text);
              console.info("[origin-research] research synthesis completed", {
                synthesisSalvaged: true,
                synthesisSalvageRemovedUnits: adoption.removedUnits,
                ...(retryOutcome.retried ? { synthesisRetried: true } : {}),
                totalFactualUnits: unitDiagnostics.totalFactualUnits,
                citedUnits: unitDiagnostics.citedUnits,
                uncitedUnits: unitDiagnostics.uncitedUnits,
                uncitedUnitsWithUrlLike: unitDiagnostics.uncitedUnitsWithUrlLike,
              });
            }
            return res.status(200).json({
              status: 200,
              content: synthesizedContent,
              answer: envelope(synthesizedContent, language, "not-run", synthesizedReason, extractProvidedOriginEvidence(synthesizedContent)),
              routing: {
                model: synthesisPlan.plan.providerLabel,
                provider: result.searchProvider ?? "DuckDuckGo",
                cost: synthesisResult.actualCostUsd,
                actualCostUsd: synthesisResult.actualCostUsd,
                costEvidenceStatus: "NOT_MEASURED",
                freeOnly: true,
                verificationStatus: "not-run",
                answerMode: "research",
                synthesisStatus: "citation-validated",
                synthesisSourceCount: adoption.usedSourceIds.length,
                ...(adoption.salvaged ? { synthesisSalvaged: true, synthesisSalvageRemovedUnits: adoption.removedUnits } : {}),
                ...(retryOutcome.retried ? { synthesisRetried: true } : {}),
                ...(synthesisProviderRetryRoute ? { synthesisProviderRetried: true, synthesisProviderRetryRoute } : {}),
                sourceCount: safeSources.length,
                ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}),
              },
              research: {
                source: result.searchProvider ?? "DuckDuckGo",
                sources: result.sources,
                report,
                sourceAssessments,
                comparison,
                fallback: result.fallback,
                ...(result.grounding ? { grounding: result.grounding } : {}),
                synthesis: {
                  status: "citation-validated",
                  sourceCount: adoption.usedSourceIds.length,
                  ...(adoption.salvaged ? { salvaged: true, salvageRemovedUnits: adoption.removedUnits } : {}),
                  ...(retryOutcome.retried ? { retried: true } : {}),
                  ...(synthesisProviderRetryRoute ? { providerRetried: true, providerRetryRoute: synthesisProviderRetryRoute } : {}),
                  ...(synthesisProviderAttempts.length > 0 ? { attempts: synthesisProviderAttempts } : {}),
                  ...(synthesisPayloadChars !== undefined ? { payloadChars: synthesisPayloadChars } : {}),
                },
              },
            });
          }
          synthesisStatus = "citation-validation-failed";
          // The discard keeps the FIRST validation failure code (§3.7);
          // a salvage abort is recorded separately, counts and code only.
          synthesisFailureCode = adoption.failureCode;
          if (adoption.salvageAttempted) {
            console.warn("[origin-research] research synthesis salvage aborted", {
              salvageAttempted: true,
              salvageRemovedUnits: adoption.salvageRemovedUnits,
              ...(adoption.salvageAbortCode ? { salvageAbortCode: adoption.salvageAbortCode } : {}),
              ...(adoption.remainingUncitedUnits !== undefined ? { remainingUncitedUnits: adoption.remainingUncitedUnits } : {}),
            });
          }
          // Discard diagnostics (counts only), same fields as the chat
          // router, including the feedback-retry outcome and the initial
          // dispatch duration (SYNTHESIS_RETRY_DESIGN_2026-11-14 §2.6).
          const unitDiagnostics = diagnoseGroundedResearchSynthesisUnits(initialSynthesisResult.text);
          console.warn("[origin-research] research synthesis discarded", {
            code: adoption.failureCode,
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
          // came from the feedback retry's own execution), take
          // them from this error so the response still names the
          // tried routes.
          if (synthesisProviderAttempts.length === 0 && error instanceof OriginProviderError) {
            synthesisProviderAttempts = buildOriginProviderFailureDiagnostic(error).failoverAttempts;
          }
          // Observability (RESEARCH_FLOOR_DESIGN_2026-11-17 §3 R-0):
          // same failover-attempt summary as the records path above.
          console.warn("[origin-research] research synthesis unavailable; extractive report retained", {
            code: synthesisFailureCode,
            ...(error instanceof OriginProviderError ? { failureDiagnostic: buildOriginProviderFailureDiagnostic(error) } : {}),
          });
        }
      } else {
        synthesisStatus = "plan-unavailable";
        synthesisFailureCode = synthesisPlan.code;
      }
    }

    const sourceContent = language === "ja"
      ? `無料の公開Web検索を実行しました。検索結果は複数の公開Webソースから取得しています。\n\n${comparisonContent(comparison, "ja")}\n\n${result.sources.map((source, index) => `### ${source.title}\n${source.excerpt}\n\n〔出典: [${sourceLabel(source)}](${source.url})〕\n証拠レベル: ${source.evidenceLevel === "page-verified" ? "ページ確認済み" : "検索スニペットのみ"}\n取得日時: ${source.retrievedAt}\n鮮度: ${freshnessLabel(source.freshness, "ja")}\n${sourceNatureLabel(sourceAssessments[index], "ja")}${source.rank ? `\n検索順位: ${source.rank}` : ""}${source.revisionTimestamp ? `\n最終更新: ${source.revisionTimestamp}` : ""}`).join("\n\n")}`
      : `I ran a free public web search and retrieved multiple public web sources.\n\n${comparisonContent(comparison, "en")}\n\n${result.sources.map((source, index) => `### ${source.title}\n${source.excerpt}\n\n〔Source: [${sourceLabel(source)}](${source.url})〕\nEvidence level: ${source.evidenceLevel === "page-verified" ? "Page verified" : "Search snippet only"}\nRetrieved at: ${source.retrievedAt}\nFreshness: ${freshnessLabel(source.freshness, "en")}\n${sourceNatureLabel(sourceAssessments[index], "en")}${source.rank ? `\nSearch rank: ${source.rank}` : ""}${source.revisionTimestamp ? `\nLatest revision: ${source.revisionTimestamp}` : ""}`).join("\n\n")}`;
    // R-PR-9a (RPR9_DESIGN_2026-11-15 §2 R9-A): a records-validation
    // failure — reachable only with the records kill switch ON —
    // no longer degrades to the extractive dump; it returns the
    // deterministic partial answer, unified with the chat router's
    // fallback. R-PR-9d extends the same treatment to the case the
    // 9a pass deferred: the records helper itself throwing, which
    // surfaces as provider-failed (recordsFailure above) — that
    // failure is a records-path failure, so it takes the partial
    // answer too. Every other status reaching this return (synthesis
    // disabled / not run / plan unavailable / citation-validation
    // failure / provider failure of the text synthesis, i.e. all
    // switch-OFF behaviour — with the switch OFF the records helper
    // reports not-attempted and cannot throw) keeps the historical
    // extractive body byte-for-byte.
    const recordsFailureAnswer = recordsFailure
      ? buildResearchRecordsValidationFailureAnswer(safeSources, language, query)
      : undefined;
    const content = recordsFailureAnswer ?? `${report.markdown}\n\n${sourceContent}`;
    const evidence = extractProvidedOriginEvidence(content);
    const reason = recordsFailureAnswer !== undefined
      ? language === "ja"
        ? "無料公開Web検索で取得した証拠をレコード形式で検証しましたが、検証を通ったレコードが不足し、検証済みの回答を組み立てられませんでした。要約した回答は作成せず、確認できた範囲と出典の一覧のみを示しています。主張の真偽・網羅性・媒体の権威性は独立検証していません。"
        : "Retrieved public evidence was checked in records form, but too few records passed verification to assemble a verified answer. No summarized answer was produced; only the confirmed scope and the source list are shown. Claim truth, completeness, and publisher authority were not independently verified."
      : language === "ja" ? "無料公開Web検索が実行され、取得した複数ソースを回答に添付しました。証拠レベルを各ソースに明示しています。独立AIレビューは実行していません。" : "The free public web search executed and attached multiple retrieved sources. Evidence level is explicit for each source. No independent AI review was performed.";
    return res.status(200).json({ status: 200, content, answer: envelope(content, language, "not-run", reason, evidence), routing: { model: "ORIGIN 無料公開Web検索", provider: result.searchProvider ?? "DuckDuckGo", cost: 0, actualCostUsd: 0, costEvidenceStatus: "NOT_MEASURED", freeOnly: true, verificationStatus: "not-run", synthesisStatus, ...(synthesisTriageShadow ? { synthesisTriageShadow } : {}) }, research: { source: result.searchProvider ?? "DuckDuckGo", sources: result.sources, report, sourceAssessments, comparison, fallback: result.fallback, ...(result.grounding ? { grounding: result.grounding } : {}), synthesis: { status: synthesisStatus, ...(synthesisFailureCode ? { failureCode: synthesisFailureCode } : {}), ...(synthesisProviderAttempts.length > 0 ? { attempts: synthesisProviderAttempts } : {}), ...(synthesisPayloadChars !== undefined ? { payloadChars: synthesisPayloadChars } : {}), ...(synthesisProviderRetrySkipDetail ? { providerRetrySkipDetail: synthesisProviderRetrySkipDetail } : {}), ...(synthesisProviderRetryFailed ? { providerRetryFailed: true } : {}) } } });
  });
  return router;
}
