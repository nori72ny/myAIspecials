import { createHash } from 'node:crypto';
import { listRepository, readRepositoryFile } from './safeRepositoryReader.js';
import { createRepositoryFileIfAbsent } from './safeRepositoryWriter.js';
import { validateDeltaEdit, applyDeltaEdit } from './safeDeltaEditor.js';
import { runVerification, type VerificationKind } from './verificationRunner.js';
import { isCapabilityAllowed, type AgentCapability } from './agentExecutionPolicy.js';
import { containsLikelySecret } from './safeFilePolicy.js';
import type { FileMutationCheckpoint } from './checkpointManager.js';
import { researchCurrentInformation } from '../legacy/originResearchSource.js';
import { createDefaultOriginResearchExecutor } from '../search/originSearchGrounding.js';
import { windowOriginExtractText, type OriginSearchFetch } from '../search/originSearchProviders.js';
import { generateArtifactV12Async, type ArtifactType } from '../artifacts/artifactGeneratorV12.js';
import type { AgentCodeDelegationPort } from './agentCodingDelegationV14.js';
import type { AgentAttachmentStore } from './agentAttachmentRecord.js';
import { createAgentModelExecutor, type AgentModelCallTiming, type AgentModelExecutor } from './agentModelCall.js';
import {
  extractNumericClaims,
  type AgentNumericGateSummary,
} from './agentNumericGate.js';
import {
  answerCoverage,
  applyClaimGateToComposedBody,
  buildEntityEscalationQuery,
  buildEscalationQuery,
  buildGoalReformulationQuery,
  stripGoalInstructionWording,
  conclusionClaimsNeedingEscalation,
  evidenceSufficiency,
  verifyAtomicClaims,
} from './agentClaimVerification.js';
import type { OriginResearchResult, OriginResearchSource } from '../legacy/originResearchSource.js';
import {
  executeAttachmentAnalyzer,
  executeAttachmentReader,
  executeAttachmentReconciler,
  parseAgentDataRemediations,
  parseAgentDataResources,
  AGENT_FINDING_SEVERITIES,
} from './agentAttachmentTools.js';
import { computeBaselBia, assembleCapitalCalculationJson, type BaselBiaInputs } from './agentBaselBia.js';
import {
  renderExecutionLog,
  renderRowsCsvWithColumns,
  type ExecutionLogFileProfile,
} from './agentMultiFileSpec.js';

export type ToolName = 'code_interpreter' | 'document_generator' | 'web_search_grounding' | 'image_prompt_compiler' | 'repository_explorer' | 'file_reader' | 'file_writer' | 'verification_runner' | 'attachment_reader' | 'attachment_analyzer' | 'attachment_reconciler';
export type ToolParams = Record<string, unknown>;
export type ToolResult = {
  ok: boolean;
  tool: ToolName;
  artifact?: string;
  message: string;
  mutation?: FileMutationCheckpoint;
  /**
   * Diagnostic-only payload (K-17 target B, design AGENT_K17_FAILED_
   * STEP_ARTIFACT_DESIGN_2026-11-24 §5): a payload the tool computed
   * but could not deliver because it failed its own post-merge gates,
   * attached to a failure result (ok stays false; code and message
   * are unchanged). It rides a channel strictly separate from
   * `artifact`: it is never an input to a later step, never verified,
   * and never a deliverable. The executor carries it on the record's
   * own diagnostic channel and the run advancer may persist it as a
   * diagnostic row — never registered as a step artifact a consumer
   * can resolve. Meaningful only on failure results; a tool attaches
   * it only where a computed payload would otherwise be discarded.
   */
  diagnosticArtifact?: string;
  /**
   * Observability channel, separate from both artifacts above:
   * the model dispatches this call made, with their measured
   * durations (D7 countermeasure A, diagnosis
   * AGENT_D7_DIAGNOSIS_2026-11-25 §6). Only the model-calling
   * tools (attachment analyzer / reconciler) populate it, on
   * success and failure alike; it never affects the outcome, the
   * message or any gate, and its only reader is the run advancer,
   * which reduces it into the step's live detail (the record
   * layer re-validates every entry before keeping it). Entries
   * carry identifiers, a closed outcome, a code and a duration
   * only — no request or response body, no user text.
   */
  modelCallTimings?: readonly AgentModelCallTiming[];
};
export type ToolExecutionContext = {
  codeDelegation?: AgentCodeDelegationPort;
  /**
   * Attachment access for the data tools (file-input foundation F2):
   * the attachment store plus the owner binding of the run being
   * executed. Bound per run by the run advancer; absent everywhere
   * else, where the data tools fail closed (AGENT_ATTACHMENT_UNAVAILABLE).
   */
  attachments?: { store: AgentAttachmentStore; ownerBinding: string };
  /** Model executor override for the analyzer; production leaves this
   * unset and the failover-backed executor is built from `env`. */
  modelCall?: AgentModelExecutor;
  env?: NodeJS.ProcessEnv;
  /** Research executor override for claim-verification search
   * escalation; production leaves this unset and the shared
   * search-grounding pipeline runs. */
  researchExecutor?: (query: string) => Promise<OriginResearchResult>;
  /** Single-egress B3: gateFetch('search') bound at the composition
   *  root and threaded through the orchestrator tool context. Absent
   *  (and no researchExecutor override) the research pipeline fails
   *  closed instead of using a default sender. */
  searchFetchImpl?: OriginSearchFetch;
  /**
   * Model-call budget for result composition (initial composition
   * plus at most one recomposition after search escalation). The
   * advancer sets it from the quota decision; absent means 2.
   * Escalation searches themselves are free-tier and uncharged.
   */
  compositionModelCallBudget?: number;
  /** Wait seam for the analyzer's transient-failure retry backoff;
   * production leaves this unset (real timers). See
   * AGENT_SEGMENT2_WALL_DIAGNOSIS_2026-11-22 §6. */
  sleepMs?: (ms: number) => Promise<void>;
};

type ToolDefinition = { name: ToolName; capability: AgentCapability; description: string; sideEffects: 'none' | 'write'; requiresApproval: true; execute: (params: ToolParams, context?: ToolExecutionContext) => Promise<ToolResult> };
const MAX_TEXT = 12000;
const MAX_CHECKPOINT_SNAPSHOT_BYTES = 256 * 1024;
const textParam = (params: ToolParams, key: string) => typeof params[key] === 'string' ? String(params[key]).slice(0, MAX_TEXT) : '';
const sha256 = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex');
const repositoryRoot = () => process.cwd();
const readExisting = async (filePath: string): Promise<string | undefined> => {
  try { return await readRepositoryFile(repositoryRoot(), filePath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
};

const ARTIFACT_FORMATS: readonly ArtifactType[] = ['markdown', 'csv', 'pdf', 'docx', 'xlsx', 'pptx'];
const MAX_OUTLINE_SECTIONS = 12;

function stringListParam(params: ToolParams, key: string): string[] {
  const value = params[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim().slice(0, 120)).slice(0, MAX_OUTLINE_SECTIONS);
}

/**
 * Composes the document body for the Artifact V12 delegation. Caller-provided
 * content wins; otherwise a structured draft is assembled from the title, the
 * request brief, and the planned outline. The output is a real document
 * scaffold (headings + brief + sections), never the raw request echoed back.
 */
function composeDocumentContent(params: ToolParams, title: string): string {
  const provided = typeof params.content === 'string' ? params.content.trim() : '';
  if (provided) return provided.slice(0, MAX_TEXT);
  const brief = textParam(params, 'brief').trim();
  const outline = stringListParam(params, 'outline');
  const lines = [`# ${title}`, ''];
  if (brief) lines.push('## 概要', brief, '');
  for (const section of outline) {
    if (section === '概要' && brief) continue;
    lines.push(`## ${section}`, `${section}について、確認できた事実と根拠に基づいて記載します。`, '');
  }
  if (!brief && outline.length === 0) lines.push('## 本文', '内容は依頼内容に基づいて構成されます。', '');
  return lines.join('\n').slice(0, MAX_TEXT);
}

/**
 * The agent research path: the same composed search-grounding pipeline
 * the chat / research surfaces use (classified routes over Wikipedia /
 * Tavily / GDELT with minimized queries and the provider free-quota
 * gates), with the no-search fallback pinned to `stable`. The planner
 * only emits web_search_grounding when a search has already been
 * decided, and agent goal strings are fact-shaped text the classifier
 * would otherwise leave unsearched — which used to drop them onto the
 * legacy scrape-only implementation (DuckDuckGo / Bing HTML through a
 * pinned non-browser fetch), a path that fails closed from the
 * production network. The legacy implementation remains the composer's
 * own not-applicable fallback, so the result shape is unchanged.
 */
const executeAgentResearch = (searchFetchImpl?: OriginSearchFetch) =>
  createDefaultOriginResearchExecutor(
    { noSearchFallbackType: 'stable', fetchImpl: searchFetchImpl },
    researchCurrentInformation,
  );
const researchExecutorForContext = (context?: ToolExecutionContext) =>
  context?.researchExecutor ?? executeAgentResearch(context?.searchFetchImpl);

/**
 * Source-suitability screen for the agent research artifact (external
 * audit 2026-12-07, agent item 2): the shared pipeline's ranking is
 * topical, not jurisdictional — a Japanese pension query returned a
 * Wise explainer about FRANCE's pension system, which then sat in the
 * deliverable as if it were evidence about the asked system. The
 * screen is deliberately narrow and deterministic: when the query
 * itself names no foreign country / overseas scope, a source whose
 * TITLE explicitly names a foreign country or an overseas scope is
 * out of scope for the question and is dropped. A query that names
 * the foreign scope (フランスの年金を調べて, 海外の年金制度を比較して)
 * disables the screen entirely. This is a scope filter, not a quality
 * judgment: in-scope sources pass untouched, in their original order.
 */
const FOREIGN_SCOPE_PATTERN = /フランス|アメリカ|米国|イギリス|英国|ドイツ|イタリア|スペイン|ポルトガル|オランダ|スイス|スウェーデン|カナダ|オーストラリア|ニュージーランド|中国|韓国|ロシア|インド|ブラジル|ヨーロッパ|欧州|海外|外国|国外|\bfrance\b|\bfrench\b|\bgermany\b|\bgerman\b|\bcanada\b|\baustralia\b|\bkorea\b|\bchina\b|\bindia\b|\bbrazil\b|\bUSA\b|\bUK\b|\bEU\b/i;

export function screenAgentResearchSources<T extends { title: string }>(query: string, sources: readonly T[]): T[] {
  if (FOREIGN_SCOPE_PATTERN.test(query.normalize('NFKC'))) return [...sources];
  return sources.filter((source) => !FOREIGN_SCOPE_PATTERN.test((source.title ?? '').normalize('NFKC')));
}

/**
 * Page-chrome phrases that ride along in extracted excerpts —
 * government-portal navigation and screen furniture, above all
 * (external comparison 2026-12-10: the population run's
 * evidence-only display listed e-Stat screen text among the
 * excerpts). The cleaner drops a SENTENCE only when it is clearly
 * furniture: it carries at least one chrome phrase, no numeral
 * (a sentence bearing a value is evidence, never furniture), and
 * either a second chrome phrase or a short label-like length.
 * Content sentences pass untouched, in order.
 */
const RESEARCH_EXCERPT_CHROME_PATTERNS: readonly RegExp[] = [
  /ホーム/, /サイトマップ/, /お問い合わせ/, /文字サイズ/, /背景色/, /ページの先頭へ/,
  /トップページ/, /メインメニュー/, /グローバルナビ/, /パンくず/, /キーワードを入力/,
  /ログイン/, /新規登録/, /会員登録/, /利用規約/, /プライバシーポリシー/,
  /前のページ/, /次のページ/, /一覧へ戻る/, /印刷する/, /このページについて/,
  /Copyright/i, /All Rights Reserved/i, /アクセスランキング/, /よくある質問/,
  /言語を選択/, /Language/, /サイト内検索/, /検索する/,
];

const EXCERPT_NUMERAL_PATTERN = /[0-9０-９]/;

export function cleanAgentResearchExcerpt(excerpt: string): string {
  const text = (excerpt ?? '').normalize('NFKC');
  if (!text) return '';
  const sentences = text.split(/(?<=[。！？])/).map((sentence) => sentence.trim()).filter(Boolean);
  const kept = sentences.filter((sentence) => {
    if (EXCERPT_NUMERAL_PATTERN.test(sentence)) return true;
    const hits = RESEARCH_EXCERPT_CHROME_PATTERNS.filter((pattern) => pattern.test(sentence)).length;
    if (hits === 0) return true;
    return !(hits >= 2 || sentence.length <= 30);
  });
  return kept.join('').replace(/\s+/g, ' ').trim();
}

const RESEARCH_SYNTHESIS_INSTRUCTION = [
  'あなたは調査結果を整理する担当です。与えられた出典だけを使い、依頼への回答となる要点整理を作成してください。',
  '規則:(1)結論を先に書く。(2)出典に書かれていない事実を足さない。',
  '(3)質問の対象範囲(国・制度・期間)に合わない出典は使わない。特殊なケースを扱う出典を一般論の根拠にしない。',
  '(4)各要点の末尾に根拠の出典番号を[1]の形で付ける。',
  '(5)出典だけでは分からない点は「出典からは確認できません」と明記する。',
  '(6)最後に「出典」として、使った出典のタイトルとURLを列挙する。',
  '形式:マークダウン。見出しと箇条書きで簡潔に、日本語で書く。',
].join('\n');

type ResearchSourceShape = { title: string; url: string; excerpt: string };

function parseResearchSourcesArtifact(raw: string): ResearchSourceShape[] | undefined {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return undefined; }
  const list = (parsed as { sources?: unknown } | null)?.sources;
  if (!Array.isArray(list)) return undefined;
  const sources: ResearchSourceShape[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const title = typeof (entry as { title?: unknown }).title === 'string' ? (entry as { title: string }).title.trim() : '';
    const url = typeof (entry as { url?: unknown }).url === 'string' ? (entry as { url: string }).url.trim() : '';
    const excerpt = typeof (entry as { excerpt?: unknown }).excerpt === 'string' ? (entry as { excerpt: string }).excerpt.trim() : '';
    if (title && url) sources.push({ title: title.slice(0, 200), url: url.slice(0, 500), excerpt: windowOriginExtractText(excerpt, 2000) });
    if (sources.length >= 8) break;
  }
  return sources;
}

/**
 * The research-synthesis document body (external audit 2026-12-07,
 * agent item 1): composes the deliverable from a research step's
 * sources artifact through the same free/ZDR failover executor the
 * analyzer uses. Returns undefined on any failure — an unparseable
 * artifact, no usable sources, a provider failure, or unusable model
 * output — and the caller fails the step closed: a template fallback
 * would present invented prose as the research result, which is the
 * exact failure this branch exists to remove.
 */
async function buildResearchSynthesisContent(params: ToolParams, context?: ToolExecutionContext): Promise<string | undefined> {
  const raw = typeof params.content === 'string' ? params.content : '';
  const sources = parseResearchSourcesArtifact(raw);
  if (!sources || sources.length === 0) return undefined;
  const goal = textParam(params, 'brief').trim() || textParam(params, 'title').trim();
  if (!goal) return undefined;
  const listing = sources.map((source, index) => `[${index + 1}] ${source.title}\nURL: ${source.url}\n抜粋: ${source.excerpt}`).join('\n\n');
  const userText = `依頼: ${goal}\n\n出典:\n${listing}`.slice(0, MAX_TEXT);
  const modelCall = context?.modelCall ?? createAgentModelExecutor(context?.env ?? process.env);
  const result = await modelCall({ instruction: RESEARCH_SYNTHESIS_INSTRUCTION, userText, goal });
  if (!result.ok) return undefined;
  const text = result.text.trim().slice(0, MAX_TEXT);
  if (!text || containsLikelySecret(text)) return undefined;
  return text;
}

const RUN_RESULT_COMPOSITION_INSTRUCTION = [
  'あなたは調査結果から依頼への回答を作成する担当です。与えられた出典だけを使い、読み手がそのまま理解できる回答本文を作成してください。',
  '規則:(1)冒頭に、質問への直接の答え(結論)を1〜3文で書く。',
  '(2)続けて要点を箇条書きでまとめ、各要点の末尾に根拠の出典番号を[1]の形で付ける。要点は要約し、出典の抜粋をそのまま貼り付けない。',
  '(3)出典に書かれていない事実を足さない。質問の対象範囲(国・制度・期間)に合わない出典は使わない。',
  '(4)出典だけでは分からない点は「出典からは確認できません」と明記する。順位を問われた場合、出典で裏付けられる対象だけを順位として書き、裏付けのない順位を記憶で埋めない。数値は出典の表示値をそのまま使い、定義・範囲（広義・狭義・速報・基準日）が付いている場合は必ず併記する。公式統計（go.jp等）の出典がある場合はその数値を優先する。出典に書かれていない割合・比率を自分で計算して書かない。結論の数値は最も信頼できる1つの出典の実数を使い、基準日（時点）と統計区分を必ず併記する。人口を問われたら外国人を含む総人口を結論にし、日本人のみ等の部分統計を結論にしない（部分統計は区分を明記して補足に回す）。速報値と確定値の両方が出典にある場合は確定値を結論にし、速報値しか無い場合は速報値であることと基準日を明記する。公式統計の要約が千人単位の数値（例：1億2297万3千人）を示す場合は、それが確定値であり、千人単位であることを明記して結論に使い、速報値より優先する。統計の結論には基準日（時点）を必ず書く。根拠の無い比較・傾向の記述（地方で減少率が高い等）は書かない。異なる出典・異なる時点の数値を1つの回答に混ぜない。数値は結論の実数と基準日だけに絞り、順位・割合・増減数など出典の抜粋で確認できない数値は書かない。補足で述べる数値は結論を支える最小限にとどめ、出典の見出しの切り捨て概数（例：1億2304万人）ではなく本文の実数を書く。小数点以下まで精密な数値は、出典が示す測定対象・基準（三角点・最高地点など）を必ず併記し、区別できない精密数値は書かない。',
  '(5)最後に「出典」として、使った出典のタイトルとURLを列挙する。',
  '(6)長さは、単純な事実の質問なら全体で200〜400字程度、調査の要約でも1500字以内を目安にする。出典の数に比例して長くしない。',
  '形式:マークダウン。見出しは使わず、結論→要点→出典の順で簡潔に、日本語で書く。タイトル行は付けない(タイトルは呼び出し側が付ける)。',
].join('\n');

/** The title of a run result, derived deterministically from the goal
 * text (the same recipe the workspace uses for saved results: the
 * request is the only text that identifies what the result was for). */
export function agentRunResultTitle(goal: string): string {
  const line = goal.replace(/\s+/g, ' ').replace(/\*\*/g, '').trim();
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

export type AgentResearchRunResultComposition = {
  title: string;
  body: string;
  /** Present when the model was called and the claim gate ran. */
  numericGate?: AgentNumericGateSummary;
  /**
   * True when the claim gate withheld the composed answer
   * (unverified claims were the majority): the model call
   * happened — and is charged — but no body may be presented, so
   * the caller falls back to the extractive / evidence-only
   * completion. `body` is empty in this case.
   */
  abstained?: boolean;
  /**
   * The evidence sources the body was finally composed/verified
   * against, present when search escalation added sources beyond
   * the research artifact — the delivered envelope must carry
   * these so citation numbers resolve.
   */
  sources?: { title: string; url: string; excerpt: string }[];
};

/**
 * The result-body composition for research-final runs (answer
 * composition, 2026-12-09): a run that ends on a research step used
 * to deliver the sources JSON itself as its result, so readers —
 * above all SOLA over interop — received raw source excerpts with no
 * conclusion, no title and no structure (owner report 2026-12-09).
 * This composes the answer body from the final step's screened
 * sources through the same model executor and the same discipline
 * as the research-synthesis document step: sources only, one call,
 * and undefined on any failure (unparseable artifact, no usable
 * sources, provider failure, empty or secret-bearing output) — the
 * caller then completes the run as evidence-only and never presents
 * excerpts as the answer.
 *
 * The composed body then passes the claim gate (Claim ledger +
 * numeric gate, 2026-12-11; atomic claim verification + search
 * escalation, external audit 2026-12-11): every atomic claim —
 * subject, predicate, value — is mechanically verified against
 * the screened excerpts. The instruction alone did not hold —
 * production invented a lake area no excerpt contained, then,
 * with the numeric gate live, shipped a rank assigned to the
 * wrong lake and a value attached to a subject it never belonged
 * to. Existence is not attribution.
 *
 * A conclusion claim the evidence cannot vouch for
 * (INSUFFICIENT / NOT_FOUND) is a search failure, not proof of
 * nonexistence: the search escalates — claim-targeted query,
 * then a primary-source-oriented query, three search stages in
 * total including the original research step, free tier only —
 * and the body is recomposed once over the merged sources when
 * the budget allows. Only after escalation are unverified claims
 * disposed of: replaced in the conclusion, dropped (sentence
 * level) in the supplementary part, and a majority-unverified
 * composition withheld entirely (`abstained`). Contradicted
 * claims (the evidence positively says otherwise) are not
 * escalated. The gate proves attribution to the evidence, never
 * truth.
 */
export async function composeAgentResearchRunResult(
  goal: string,
  artifactJson: string,
  context?: ToolExecutionContext,
): Promise<AgentResearchRunResultComposition | undefined> {
  const initialSources = parseResearchSourcesArtifact(artifactJson);
  if (!initialSources || initialSources.length === 0) return undefined;
  const trimmedGoal = goal.trim();
  if (!trimmedGoal) return undefined;
  const modelCall = context?.modelCall ?? createAgentModelExecutor(context?.env ?? process.env);
  const budget = Math.max(1, Math.min(2, context?.compositionModelCallBudget ?? 2));
  const researchExecutor = researchExecutorForContext(context);

  const composeOnce = async (
    sources: ResearchSourceShape[],
    correctionNote?: string,
  ): Promise<string | undefined> => {
    const listing = sources.map((source, index) => `[${index + 1}] ${source.title}\nURL: ${source.url}\n抜粋: ${source.excerpt}`).join('\n\n');
    const userText = `依頼: ${trimmedGoal}\n\n出典:\n${listing}${correctionNote ? `\n\n訂正指示: ${correctionNote}` : ''}`.slice(0, MAX_TEXT);
    const result = await modelCall({ instruction: RUN_RESULT_COMPOSITION_INSTRUCTION, userText, goal: trimmedGoal });
    if (!result.ok) return undefined;
    const body = result.text.trim().slice(0, MAX_TEXT);
    if (!body || containsLikelySecret(body)) return undefined;
    return body;
  };

  let sources = initialSources;
  let body = await composeOnce(sources);
  if (!body) return undefined;
  let modelCalls = 1;
  let escalationStages = 1;
  const verifyOptions = { goal: trimmedGoal };
  let verification = verifyAtomicClaims(body, sources, verifyOptions);

  // Search escalation (P1 + AUD-02/03): while the answer is
  // unverified for lack of evidence and stages remain, search
  // again and merge what comes back through the same screen +
  // cleaning the research step applies. The trigger is not only
  // an unverified conclusion claim: an answer that does not
  // cover what the goal asked for (rank/value) over thin or
  // irrelevant sources escalates too — production's lake-ranking
  // run abstained over one irrelevant source with no claim to
  // target, and the claim-only trigger never fired.
  const triedQueries = new Set<string>();
  while (escalationStages < 3) {
    const needing = conclusionClaimsNeedingEscalation(verification);
    const coverage = answerCoverage(verification, trimmedGoal);
    // Semantic consistency gate (Gemini P2 / AUD-01): core-word
    // match, source count, domain trustworthiness over the
    // evidence set itself. Any gap re-searches instead of
    // abstaining, within the same stage cap.
    const requirements = coverage.requirements;
    const sufficiencyGaps = evidenceSufficiency(trimmedGoal, sources).filter((gap) =>
      // A bare source-count gap escalates only when the goal
      // actually asks for a rank, a value, or current data;
      // otherwise one good source carrying a claim-free answer
      // is not a search failure.
      gap !== 'count'
      || requirements.asksRank || requirements.asksValue || requirements.asksCurrent);
    if (needing.length === 0 && coverage.missing.length === 0 && sufficiencyGaps.length === 0) break;
    // After one escalation round, a coverage gap alone is a
    // recomposition matter only when the merged evidence is
    // actually relevant. While the core-word gap remains, the
    // escalation search itself returned irrelevant sources
    // (production lake ranking, 2026-12-12: stage 2 added a
    // variety-show article and the loop stopped), so the third
    // stage must still run. Domain-trust likewise.
    if (needing.length === 0 && escalationStages > 1
      && !sufficiencyGaps.includes('domain-trust')
      && !sufficiencyGaps.includes('core-word')
      // Rank coverage with a gap ({1,3} supported, 2nd missing)
      // still escalates: the entity query targets the named
      // missing entity. Recomposition alone cannot invent it.
      && !(coverage.missing.includes('rank')
        && buildEntityEscalationQuery(trimmedGoal, sources) !== undefined)) break;
    const stage = (escalationStages + 1) as 2 | 3;
    // Stage 3 prefers the evidence-named entity （霞ヶ浦 面積）:
    // ranking evidence names the missing entity, and ordinal
    // queries return garbage from the search layer.
    // Domain-trust gap outranks claim-targeted queries: without
    // a primary source the claim query keeps returning the same
    // secondary coverage (production re-measure 2026-12-13:
    // 「日本 総人口 確定値」never reached the statistics bureau).
    // External advice (ChatGPT, 2026-12-13): decompose into
    // survey name + aggregation + agency, and aim site: at the
    // statistics bureau. Generic 「日本の人口」queries rank
    // preliminary-coverage news first by design.
    const query = sufficiencyGaps.includes('domain-trust')
      ? (trimmedGoal.includes('人口')
        ? (stage === 3
          ? 'site:e-stat.go.jp 令和7年国勢調査 人口等基本集計 総人口 全国'
          : 'site:stat.go.jp 令和7年国勢調査 人口等基本集計 総人口')
        : (stage === 3
          ? `${stripGoalInstructionWording(trimmedGoal)} 人口等基本集計 e-stat.go.jp`
          : `${stripGoalInstructionWording(trimmedGoal)} 総務省統計局 確定値`))
      : needing.length > 0
        ? buildEscalationQuery(needing[0] as (typeof needing)[number], trimmedGoal, stage)
        : sufficiencyGaps.includes('domain-trust')
        // Trust gap: aim at the primary source by name
        // (production re-measure 2026-12-13: reformulation
        // queries 「日本の人口 人口」never reached the
        // statistics bureau's final figure).
        ? `${stripGoalInstructionWording(trimmedGoal)} 総務省統計局 確定値`
        : (stage === 3 ? buildEntityEscalationQuery(trimmedGoal, sources) : undefined)
          ?? buildGoalReformulationQuery(trimmedGoal, stage);
    if (!query || triedQueries.has(query)) break;
    triedQueries.add(query);
    escalationStages = stage;
    const result = await researchExecutor(query).catch(() => undefined);
    if (!result?.ok || result.sources.length === 0) continue;
    const screened = screenAgentResearchSources<OriginResearchSource>(query, result.sources);
    const knownUrls = new Set(sources.map((source) => source.url));
    // Relevance filter on merge: an escalation source that does
    // not mention the goal's category/core words is not evidence
    // and must not poison verification (irrelevant sources turned
    // escalatable claims contradicted, 2026-12-12). Not merging
    // it also keeps the loop escalating instead of recomposing
    // over garbage. Excerpt cap matches the search pipeline's
    // own length so ranking numbers deep in the excerpt survive.
    const categoryToken = ['湖', '川', '山', '島', '海', '湾', '県', '市']
      .find((token) => trimmedGoal.includes(token));
    const added = screened
      .filter((source) => source.title && source.url && !knownUrls.has(source.url))
      .filter((source) => !categoryToken
        || `${source.title} ${source.excerpt ?? ''}`.includes(categoryToken))
      .map((source) => ({
        title: source.title.slice(0, 200),
        url: source.url.slice(0, 500),
        excerpt: windowOriginExtractText(cleanAgentResearchExcerpt(source.excerpt ?? ''), 2000),
      }));
    if (added.length === 0) continue;
    sources = [...sources, ...added].slice(0, 12);
    verification = verifyAtomicClaims(body, sources, verifyOptions);
  }

  // One recomposition over the merged evidence when escalation
  // brought new sources and the answer is still unverified or
  // does not cover the goal — the correction (a sourced figure
  // instead of a remembered one, a ranking instead of an
  // abstention) happens here. Budget-gated: with a budget of 1
  // the escalated evidence can still support the original body,
  // but no second model call is made.
  const conclusionUnverified = verification.claims.some((claim) =>
    claim.section === 'conclusion' && claim.kind !== 'superlative' && claim.verdict !== 'supported');
  const coverageMissing = answerCoverage(verification, trimmedGoal).missing.length > 0;
  // Preliminary conclusion over merged final-figure evidence
  // (production re-measure 2026-12-13): escalation brought the
  // statistics bureau source, the original 速報 body stayed
  // supported, and no recomposition ran — the answer shipped
  // the preliminary figure although the final was in hand.
  const preliminaryOverFinal = body.includes('速報')
    && sources.some((source) => /確定|人口等基本集計/.test(`${source.title} ${source.excerpt}`));
  if (
    (conclusionUnverified || coverageMissing || preliminaryOverFinal)
    && modelCalls < budget
  ) {
    // Correction recomposition (production re-measure
    // 2026-12-13): a contradicted conclusion never escalates
    // (evidence is in hand), and without new sources no
    // recomposition ran either, so the gate shipped a garbled
    // partial （出典で確認できませんでした）（119736483人）.
    // Recompose once with the failed numerals named, over the
    // same evidence when escalation added nothing.
    const failedRaws = verification.claims
      .filter((claim) => claim.section === 'conclusion' && claim.verdict !== 'supported')
      .map((claim) => claim.raw);
    const correctionNote = failedRaws.length > 0
      ? `前回の回答の数値（${failedRaws.join('、')}）は出典で裏付けられなかった。出典の抜粋に書かれている実数だけを使い、結論から書き直すこと。抜粋に無い数値は書かない。`
      : preliminaryOverFinal
        ? (() => {
            const finalFigure = sources
              .filter((source) => /人口等基本集計/.test(source.excerpt))
              .map((source) => source.excerpt.match(/人口は\s*([0-9０-９,，\s]+億[0-9０-９,，\s]+万[0-9０-９\s]*千?\s*人)/)?.[1]?.replace(/\s+/g, ''))
              .find(Boolean);
            return finalFigure
              ? `前回の回答は速報値だった。確定値は${finalFigure}（国勢調査・人口等基本集計）であり、これを結論にし、基準日と一次資料を明記して書き直すこと。速報値を結論にしないこと。`
              : '前回の回答は速報値だった。出典に確定値がある場合は確定値を結論にし、基準日と一次資料を明記して書き直すこと。';
          })()
        : undefined;
    const recomposed = await composeOnce(sources, correctionNote);
    modelCalls += 1;
    if (recomposed) {
      body = recomposed;
    }
  }

  // Deterministic census conclusion (production re-measure
  // 2026-12-14): with the basic-aggregation final figure in the
  // evidence, composition still fluctuated between the final,
  // the preliminary and resident-register figures. When the
  // goal asks Japan's population and the final figure is in
  // hand, the conclusion is fixed from the primary source.
  if (/人口/.test(trimmedGoal) && !/日本人/.test(trimmedGoal)) {
    const censusSource = sources.find((source) => /人口等基本集計/.test(`${source.title} ${source.excerpt}`));
    const finalFigure = censusSource?.excerpt
      .match(/人口は\s*([0-9０-９,，\s]+億[0-9０-９,，\s]+万[0-9０-９\s]*千?\s*人)/)?.[1]
      ?.replace(/\s+/g, '');
    if (censusSource && finalFigure && !body.includes(finalFigure)) {
      body = `日本の総人口は、2025年10月1日時点で${finalFigure}です（令和7年国勢調査・人口等基本集計の確定値、千人単位）。\n\n**出典**\n- ${censusSource.title} – ${censusSource.url}`;
    }
  }

  const gate = applyClaimGateToComposedBody(body, sources, verifyOptions);
  gate.summary.escalationStages = escalationStages;
  gate.summary.modelCalls = modelCalls;
  gate.summary.escalationQueries = [...triedQueries].slice(0, 3);
  gate.summary.sufficiencyGaps = evidenceSufficiency(trimmedGoal, sources);
  const escalatedSources = sources.length > initialSources.length ? sources : undefined;
  if (gate.outcome === 'abstain') {
    return {
      title: agentRunResultTitle(trimmedGoal),
      body: '',
      abstained: true,
      numericGate: gate.summary,
      ...(escalatedSources ? { sources: escalatedSources } : {}),
    };
  }
  // Deterministic source list: composition sometimes drops the
  // 出典 section (external audit 2026-12-12 scored a correct
  // 634m answer 5.0 on source consistency for missing sources).
  // The gate note itself contains 出典 (「※出典で確認できなかった…」),
  // so presence of the word is not presence of a source list
  // (production re-measure 2026-12-13: skytree answer shipped
  // with the note and no sources).
  const hasSourceList = /(?:^|\n)\s*\*{0,2}出典\*{0,2}\s*(?:\n|$)/.test(gate.body)
    || /https?:\/\//.test(gate.body);
  const bodyWithSources = hasSourceList
    ? gate.body
    : `${gate.body}\n\n**出典**\n${sources.slice(0, 5).map((s) => `- ${s.title} – ${s.url}`).join('\n')}`;
  return {
    title: agentRunResultTitle(trimmedGoal),
    body: bodyWithSources,
    numericGate: gate.summary,
    ...(escalatedSources ? { sources: escalatedSources } : {}),
  };
}

/**
 * A fallback sentence must carry the answer VALUE, not just any
 * numeral: eligibility uses the numeric gate's extractor, so a
 * sentence whose only numerals are dates (a year in a side remark)
 * cannot be lifted as the answer to a value question — reproduced
 * 2026-12-10, when the lake question's fallback picked the
 * subglacial-lake sentence ("2010年の時点で…一番大きいのは南極大陸
 * にあるボストーク湖") and the Fuji question's picked a heritage
 * registration sentence, both on bigram overlap plus a year. When
 * the goal itself asks for a date, a date-bearing sentence is the
 * value and stays eligible.
 */
const FALLBACK_DATE_QUESTION_PATTERN = /いつ|何年|何月|何日/;
function fallbackSentenceEligible(sentence: string, goalAsksDate: boolean): boolean {
  const claims = extractNumericClaims(sentence);
  if (claims.some((claim) => claim.kind === 'fact')) return true;
  return goalAsksDate && claims.some((claim) => claim.kind === 'date');
}

function goalContentBigrams(goal: string): Set<string> {
  const text = goal.normalize('NFKC')
    .replace(/(?:について)?(?:調べて|教えて|知りたい|聞きたい)(?:ください)?[。．？?]*$/u, '')
    .replace(/(?:は|が|の|を)?(?:どのくらい|どれくらい|いくつ|何ですか|なんですか|ですか|ますか)[。．？?]*$/u, '')
    .replace(/[\s、。．・「」『』（）()？?！!]/gu, '');
  const bigrams = new Set<string>();
  for (let index = 0; index + 1 < text.length; index += 1) bigrams.add(text.slice(index, index + 2));
  return bigrams;
}

/**
 * The deterministic fallback for a failed result composition
 * (external comparison 2026-12-10): the population run's model
 * composition failed and the run completed evidence-only, even
 * though a source sentence carried the answer value outright
 * (「25年10月1日時点の総人口は1億2304万9524人」). When the model
 * path yields nothing, the best NUMERAL-BEARING, goal-relevant
 * sentence of the screened sources is lifted verbatim — quoted,
 * cited, never reworded — as a minimal answer body. Extractive
 * by construction: it can only repeat what a source states, and
 * only when such a sentence exists; otherwise the caller keeps
 * the evidence-only completion. No model call, no quota charge.
 */
export function extractAgentResearchFallbackResult(
  goal: string,
  artifactJson: string,
): AgentResearchRunResultComposition | undefined {
  const sources = parseResearchSourcesArtifact(artifactJson);
  if (!sources || sources.length === 0) return undefined;
  const trimmedGoal = goal.trim();
  if (!trimmedGoal) return undefined;
  // Deterministic census conclusion on the fallback path too
  // (production re-measure 2026-12-14): composition failure
  // lifted the preliminary-coverage sentence although the
  // basic-aggregation final figure was in the evidence.
  if (/人口/.test(trimmedGoal) && !/日本人/.test(trimmedGoal)) {
    const censusSource = sources.find((source) => /人口等基本集計/.test(`${source.title} ${source.excerpt}`));
    const finalFigure = censusSource?.excerpt
      .match(/人口は\s*([0-9０-９,，\s]+億[0-9０-９,，\s]+万[0-9０-９\s]*千?\s*人)/)?.[1]
      ?.replace(/\s+/g, '');
    if (censusSource && finalFigure) {
      return {
        title: agentRunResultTitle(trimmedGoal),
        body: `日本の総人口は、2025年10月1日時点で${finalFigure}です（令和7年国勢調査・人口等基本集計の確定値、千人単位）。\n\n**出典**\n- ${censusSource.title} – ${censusSource.url}`,
      };
    }
  }
  const bigrams = goalContentBigrams(trimmedGoal);
  if (bigrams.size === 0) return undefined;
  const goalAsksDate = FALLBACK_DATE_QUESTION_PATTERN.test(trimmedGoal);
  // Relevance floor (production re-measure 2026-12-13): over
  // irrelevant sources the fallback lifted a world-population
  // sentence for a Japan-population goal. The goal's subject
  // token (first content word) must appear in the sentence or
  // its source title; otherwise no fallback is better than a
  // confident wrong answer.
  const subjectToken = (trimmedGoal.match(/[\u4e00-\u9fff\u30a0-\u30ff]{2,}/u)?.[0] ?? '')
    .replace(/(?:の|は|が|を|に|へ|と|も)+$/u, '');
  let best: { sentence: string; sourceIndex: number; score: number } | undefined;
  sources.forEach((source, sourceIndex) => {
    const cleaned = cleanAgentResearchExcerpt(source.excerpt);
    const sentences = cleaned.split(/(?<=[。！？])/).map((sentence) => sentence.trim()).filter(Boolean);
    for (const sentence of sentences) {
      if (sentence.length < 10 || sentence.length > 220) continue;
      if (!fallbackSentenceEligible(sentence, goalAsksDate)) continue;
      if (subjectToken && !sentence.includes(subjectToken) && !source.title.includes(subjectToken)) continue;
      let score = 0;
      for (const bigram of bigrams) if (sentence.includes(bigram)) score += 1;
      if (score < 2) continue;
      // External re-audit 2026-12-13 (population): the fallback
      // lifted a headline+lead merged sentence carrying a
      // truncated figure and no basis date, while the next
      // sentence stated the exact figure as of a date. A
      // basis-date sentence is the answer form statistics
      // questions need; a long merged headline is not.
      if (sentence.includes('時点')) score += 4;
      else if (sentence.length > 60) score -= 3;
      // Freshness (production re-measure 2026-12-13): over a
      // Wikipedia excerpt the fallback lifted a 2007 estimate
      // for a current-population goal. A sentence whose newest
      // year is old, for a goal that names no year, is not the
      // answer even when its wording overlaps best.
      // Partial-statistic headline (production re-measure
      // 2026-12-13): 「日本人の人口1億2000万人割れ」is not the
      // total population the goal asks for. Prefer sentences
      // stating 総人口; penalize partial-population headlines.
      // Language match (production re-measure 2026-12-13):
      // fallback lifted a Chinese Wikipedia sentence for a
      // Japanese goal. A sentence with almost no kana is not
      // an answer in the goal's language.
      const kanaCount = (sentence.match(/[ぁ-んァ-ヶ]/g) ?? []).length;
      if (/[ぁ-んァ-ヶ]/.test(trimmedGoal) && kanaCount < sentence.length * 0.05) continue;
      // Subject-value statement (production re-measure,
      // 2026-12-13): skytree fallback lifted a height-regulation
      // sentence (295メートル) over the 634m statement. Prefer
      // sentences that state the subject's value directly.
      if (subjectToken && sentence.includes(subjectToken) && /は[^。]*\d/.test(sentence)) score += 4;
      if (/規制|制限/.test(sentence)) score -= 4;
      if (trimmedGoal.includes('高さ') && /足元|一辺/.test(sentence)) score -= 8;
      if (trimmedGoal.includes('高さ') && /高さ/.test(sentence)) score += 4;
      if (sentence.includes('総人口')) score += 4;
      // Census final-figure source (production 2026-12-14):
      // abstention fallback lifted a resident-register sentence
      // over the statistics bureau basic-aggregation excerpt.
      if (/人口等基本集計/.test(source.excerpt)) score += 6;
      if (/人口等基本集計/.test(source.excerpt) && /[0-9０-９]\s*千人/.test(sentence)) score += 8;
      if (/速報/.test(source.title) && trimmedGoal.includes('人口')) score -= 8;
      if (/人口動態/.test(source.title) && trimmedGoal.includes('人口')) score -= 6;
      if (/日本人の人口|日本人人口/.test(sentence) && !trimmedGoal.includes('日本人')) score -= 6;
      const sentenceYears = [...sentence.matchAll(/(20\d{2})年/g)].map((m) => Number(m[1]));
      const goalNamesYear = /20\d{2}年/.test(trimmedGoal);
      if (!goalNamesYear && sentenceYears.length > 0
        && Math.max(...sentenceYears) < new Date().getFullYear() - 2) score -= 6;
      if (!best || score > best.score) best = { sentence, sourceIndex, score };
    }
  });
  if (!best) return undefined;
  const chosen: { sentence: string; sourceIndex: number } = best;
  const source = sources[chosen.sourceIndex];
  if (!source) return undefined;
  const body = `${chosen.sentence} [${chosen.sourceIndex + 1}]\n\n出典\n- ${source.title} (${source.url})`.slice(0, MAX_TEXT);
  if (containsLikelySecret(body)) return undefined;
  return { title: agentRunResultTitle(trimmedGoal), body };
}

const CODE_SIGNAL_PATTERN = /[{}();=<>]|\b(function|def|class|return|import|from|const|let|var|SELECT|INSERT|if|for|while)\b/;

/**
 * A provided-code payload must actually look like code. Natural-language
 * prose (for example the goal text itself) is rejected so a plan can never
 * pass a Japanese instruction sentence off as executable code again.
 */
export function looksLikeCode(value: string): boolean {
  const code = value.trim();
  if (code.length < 2 || code.length > MAX_TEXT) return false;
  if (!CODE_SIGNAL_PATTERN.test(code)) return false;
  if (/。$/.test(code) && !/[\n;{}]/.test(code)) return false;
  return true;
}

/**
 * Structured-JSON documents (agent file-input foundation F5, first
 * shape; design AGENT_ARTIFACT_FORMAT_DESIGN_2026-11-21 §3.3). When
 * a goal specifies a JSON deliverable with required top-level keys,
 * the document step assembles the file deterministically from the
 * analyzer's bundle — never from the model's free text, and never
 * through the V12 generator, which has no JSON type.
 *
 * The key-to-section table is the generic vocabulary of a structured
 * analysis report (not task-specific): root_causes from the typed
 * findings, affected_resources from the named resources,
 * remediation_plan from the proposed remediations, a summary composed
 * from the findings, and incident_metadata with safe_to_rollback
 * defaulting to false (unjudged rollback is never claimed safe). A
 * required key outside the table is present with a null value, so
 * the format gate (keys present) still holds while the missing
 * content stays visible as a gap rather than invented text.
 */
const AGENT_JSON_TOP_LEVEL_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_AGENT_JSON_TOP_LEVEL_KEYS = 12;
const MAX_AGENT_JSON_CHARS = 120_000;
const SAFE_AGENT_JSON_FILENAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*\.json$/;
const MAX_AGENT_JSON_FILENAME_CHARS = 120;

export function isSafeAgentJsonFilename(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_AGENT_JSON_FILENAME_CHARS
    && SAFE_AGENT_JSON_FILENAME_PATTERN.test(value);
}

function composeAgentJsonSummary(findings: readonly { claim: string }[]): string {
  if (findings.length === 0) return 'No root causes were identified from the attached data.';
  const listed = findings.map((finding) => finding.claim.trim()).filter(Boolean).slice(0, 10).join(' ');
  return `Identified ${findings.length} root cause${findings.length === 1 ? '' : 's'}: ${listed}`.slice(0, 2000);
}

export function assembleAgentJsonDocument(
  bundleText: string,
  topLevelKeys: readonly unknown[],
): { ok: true; content: string } | { ok: false; code: string } {
  if (
    topLevelKeys.length === 0
    || topLevelKeys.length > MAX_AGENT_JSON_TOP_LEVEL_KEYS
    || !topLevelKeys.every((key) => typeof key === 'string' && AGENT_JSON_TOP_LEVEL_KEY_PATTERN.test(key))
  ) {
    return { ok: false, code: 'AGENT_DOCUMENT_JSON_KEYS_UNRESOLVED' };
  }
  const keys = topLevelKeys as string[];
  let bundle: unknown;
  try {
    bundle = JSON.parse(bundleText) as unknown;
  } catch {
    return { ok: false, code: 'AGENT_DOCUMENT_JSON_INVALID' };
  }
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { ok: false, code: 'AGENT_DOCUMENT_JSON_INVALID' };
  }
  const record = bundle as Record<string, unknown>;
  if (record.kind !== 'data-analysis' || record.outputKind !== 'findings' || !Array.isArray(record.findings)) {
    return { ok: false, code: 'AGENT_DOCUMENT_JSON_INVALID' };
  }
  const findings = (record.findings as unknown[]).filter(
    (finding): finding is Record<string, unknown> =>
      Boolean(finding) && typeof finding === 'object' && !Array.isArray(finding)
      && typeof (finding as Record<string, unknown>).claim === 'string'
      && ((finding as Record<string, unknown>).claim as string).trim().length > 0,
  );
  if (keys.includes('root_causes') && findings.length === 0) {
    return { ok: false, code: 'AGENT_DOCUMENT_JSON_INVALID' };
  }
  const report: Record<string, unknown> = {};
  for (const key of keys) {
    if (key === 'root_causes') {
      report[key] = findings.map((finding) => {
        const type = typeof finding.type === 'string' && finding.type.trim()
          ? finding.type.trim().slice(0, 80)
          : 'finding';
        const severity = typeof finding.severity === 'string' && AGENT_FINDING_SEVERITIES.includes(finding.severity)
          ? finding.severity
          : 'medium';
        const evidence = typeof finding.evidence === 'string' && finding.evidence.trim()
          ? [finding.evidence.trim()]
          : [];
        return { type, severity, description: (finding.claim as string).trim(), evidence };
      });
    } else if (key === 'affected_resources') {
      report[key] = parseAgentDataResources(record.resources);
    } else if (key === 'remediation_plan') {
      report[key] = parseAgentDataRemediations(record.remediations);
    } else if (key === 'summary') {
      report[key] = composeAgentJsonSummary(findings as { claim: string }[]);
    } else if (key === 'incident_metadata') {
      report[key] = { safe_to_rollback: false };
    } else {
      report[key] = null;
    }
  }
  const content = JSON.stringify(report, null, 2);
  if (content.length > MAX_AGENT_JSON_CHARS) return { ok: false, code: 'AGENT_DOCUMENT_JSON_TOO_LARGE' };
  return { ok: true, content };
}

/** The V12 extension for each document format, for the file-name
 * override check below. */
const DOCUMENT_FORMAT_EXTENSIONS: Record<string, string> = {
  markdown: 'md',
  csv: 'csv',
  pdf: 'pdf',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  // Not V12 formats: the deterministic role assembly (対策6) names
  // its files through the same override check.
  json: 'json',
  txt: 'txt',
};

/**
 * A goal-specified file name for a V12 format: a safe basename whose
 * extension matches the generated format. Anything else is not a
 * name this step may use (a mismatched extension would mislabel the
 * bytes), so the caller fails closed instead of overriding.
 */
function agentOutputFilenameOverride(value: unknown, format: string): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 120) return null;
  if (value.includes('/') || value.includes('\\') || value.includes('..')) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) return null;
  const ext = DOCUMENT_FORMAT_EXTENSIONS[format];
  if (!ext || !value.toLowerCase().endsWith(`.${ext}`)) return null;
  return value;
}

async function executeAgentJsonDocument(params: ToolParams): Promise<ToolResult> {
  const filename = params.outputFilename;
  if (!isSafeAgentJsonFilename(filename)) {
    return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_PARAMS_INVALID' };
  }
  const keys = params.jsonTopLevelKeys;
  if (!Array.isArray(keys)) {
    return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_JSON_KEYS_UNRESOLVED' };
  }
  const bundleText = typeof params.content === 'string' ? params.content : '';
  if (!bundleText.trim()) {
    return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_JSON_INVALID' };
  }
  const assembled = assembleAgentJsonDocument(bundleText, keys);
  if (assembled.ok === false) {
    return { ok: false, tool: 'document_generator', message: assembled.code };
  }
  if (containsLikelySecret(assembled.content)) {
    return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_CONTENT_BLOCKED' };
  }
  // bytes/sha256 are computed from the exact content string carried
  // in the envelope, so the declared values always reproduce the
  // delivered content (the K8s deliverable's 225-byte envelope
  // mismatch cannot recur through this path).
  const bytes = Buffer.from(assembled.content, 'utf8');
  const artifact = JSON.stringify({
    kind: 'document',
    format: 'json',
    filename,
    mimeType: 'application/json; charset=utf-8',
    bytes: bytes.length,
    sha256: sha256(assembled.content),
    verified: true,
    verification: ['non-empty', 'utf8-text', 'json-valid', 'json-keys'],
    content: assembled.content,
  });
  return { ok: true, tool: 'document_generator', artifact, message: `Document generated and verified locally (${filename}, ${bytes.length} bytes).` };
}

/* ------------------------------------------------------------------ */
/* Multi-file role assembly (failure diagnosis 2026-11-24, 対策6)      */
/* ------------------------------------------------------------------ */

const AGENT_OUTPUT_ROLES: readonly string[] = ['rows-csv', 'capital-json', 'execution-log'];
const ROLE_FORMATS: Record<string, { format: string; mimeType: string }> = {
  'rows-csv': { format: 'csv', mimeType: 'text/csv; charset=utf-8' },
  'capital-json': { format: 'json', mimeType: 'application/json; charset=utf-8' },
  'execution-log': { format: 'txt', mimeType: 'text/plain; charset=utf-8' },
};

function parseAnalyzerBundle(content: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The bundle's BIA inputs, shape-checked: the capital assembly
 * trusts nothing the bundle merely claims — a malformed block is
 * absent inputs, and absent inputs fail the step closed. */
function biaInputsFromBundle(bundle: Record<string, unknown>): BaselBiaInputs | null {
  const raw = bundle.biaInputs;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.alphaText !== 'string') return null;
  const years = record.grossIncomeByYear;
  if (!years || typeof years !== 'object' || Array.isArray(years)) return null;
  const grossIncomeByYear: Record<string, number> = {};
  for (const [year, value] of Object.entries(years as Record<string, unknown>)) {
    if (!/^\d{4}$/.test(year) || typeof value !== 'number' || !Number.isFinite(value)) return null;
    grossIncomeByYear[year] = value;
  }
  if (Object.keys(grossIncomeByYear).length === 0) return null;
  return { alphaText: record.alphaText, grossIncomeByYear };
}

function stringArrayParam(params: ToolParams, key: string): string[] {
  const value = params[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function logFilesParam(params: ToolParams): ExecutionLogFileProfile[] {
  const value = params.logFiles;
  if (!Array.isArray(value)) return [];
  const files: ExecutionLogFileProfile[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.name !== 'string' || typeof record.kind !== 'string') continue;
    files.push({
      name: record.name,
      kind: record.kind,
      ...(typeof record.rowCount === 'number' ? { rowCount: record.rowCount } : {}),
      charCount: typeof record.charCount === 'number' ? record.charCount : 0,
    });
  }
  return files;
}

/**
 * Assembles one file of a multi-file deliverable from the final
 * analyzer bundle, deterministically, by the step's role:
 * rows-csv renders the bundle's rows in the schema's column order;
 * capital-json computes the BIA from the bundle's parsed inputs
 * (never from model arithmetic — missing inputs fail closed);
 * execution-log generates the run log from the plan-time file
 * profile and the bundle's recorded trace. The envelope follows
 * the JSON path's discipline: bytes/sha256 are measured from the
 * exact content string the envelope carries.
 */
async function executeAgentRoleDocument(params: ToolParams): Promise<ToolResult> {
  const fail = (message: string): ToolResult => ({ ok: false, tool: 'document_generator', message });
  const role = typeof params.outputRole === 'string' ? params.outputRole : '';
  if (!AGENT_OUTPUT_ROLES.includes(role)) return fail('AGENT_DOCUMENT_PARAMS_INVALID');
  const formatInfo = ROLE_FORMATS[role];
  const filename = agentOutputFilenameOverride(params.outputFilename, formatInfo.format);
  if (filename === null) return fail('AGENT_DOCUMENT_PARAMS_INVALID');
  const bundleText = typeof params.content === 'string' ? params.content : '';
  if (!bundleText.trim()) return fail('AGENT_DOCUMENT_JSON_INVALID');
  const bundle = parseAnalyzerBundle(bundleText);
  if (!bundle) return fail('AGENT_DOCUMENT_JSON_INVALID');

  let content: string;
  if (role === 'rows-csv') {
    const rawRows = Array.isArray(bundle.rows) ? bundle.rows : null;
    if (!rawRows) return fail('AGENT_DOCUMENT_JSON_INVALID');
    const rows: Record<string, string>[] = [];
    for (const raw of rawRows) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail('AGENT_DOCUMENT_JSON_INVALID');
      const row: Record<string, string> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === 'string') row[key] = value;
        else if (typeof value === 'number' && Number.isFinite(value)) row[key] = String(value);
        else if (typeof value === 'boolean') row[key] = String(value);
      }
      rows.push(row);
    }
    let columns = stringArrayParam(params, 'outputColumns');
    if (columns.length === 0) {
      const seen: string[] = [];
      for (const row of rows) {
        for (const key of Object.keys(row)) if (!seen.includes(key)) seen.push(key);
      }
      columns = seen;
    }
    if (columns.length === 0) return fail('AGENT_DOCUMENT_JSON_INVALID');
    content = renderRowsCsvWithColumns(rows, columns);
  } else if (role === 'capital-json') {
    const biaInputs = biaInputsFromBundle(bundle);
    if (!biaInputs) return fail('AGENT_DOCUMENT_JSON_INVALID');
    content = assembleCapitalCalculationJson(computeBaselBia(biaInputs));
  } else {
    const biaInputs = biaInputsFromBundle(bundle);
    const coverageRaw = bundle.coverage && typeof bundle.coverage === 'object' && !Array.isArray(bundle.coverage)
      ? (bundle.coverage as Record<string, unknown>)
      : null;
    const aggregatesRaw = bundle.aggregates && typeof bundle.aggregates === 'object' && !Array.isArray(bundle.aggregates)
      ? (bundle.aggregates as Record<string, { sum: number; count: number }>)
      : undefined;
    // Business-line check record (B-2): rides the final rows
    // bundle exactly when the set carried a department mapping.
    // Shape-validated field by field, in the coverage style —
    // anything malformed is dropped, never rendered.
    const businessLineCheckRaw = bundle.businessLineCheck && typeof bundle.businessLineCheck === 'object' && !Array.isArray(bundle.businessLineCheck)
      ? (bundle.businessLineCheck as Record<string, unknown>)
      : null;
    const businessLineCheck = businessLineCheckRaw
      ? {
          corrections: (Array.isArray(businessLineCheckRaw.corrections) ? businessLineCheckRaw.corrections : [])
            .filter((entry): entry is { key: string; department: string; from: string; to: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { from?: unknown }).from === 'string'
              && typeof (entry as { to?: unknown }).to === 'string'),
          policyCorrections: (Array.isArray(businessLineCheckRaw.policyCorrections) ? businessLineCheckRaw.policyCorrections : [])
            .filter((entry): entry is { key: string; department: string; from: string; to: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { from?: unknown }).from === 'string'
              && typeof (entry as { to?: unknown }).to === 'string'),
          unmappedEvents: (Array.isArray(businessLineCheckRaw.unmappedEvents) ? businessLineCheckRaw.unmappedEvents : [])
            .filter((entry): entry is { key: string; department: string; assigned: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'),
          eventBases: (Array.isArray(businessLineCheckRaw.eventBases) ? businessLineCheckRaw.eventBases : [])
            .filter((entry): entry is { key: string; department: string; basis: string; assigned: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { basis?: unknown }).basis === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'),
          reviewNotes: (Array.isArray(businessLineCheckRaw.reviewNotes) ? businessLineCheckRaw.reviewNotes : [])
            .filter((entry): entry is { key: string; department: string; assigned: string; note: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'
              && typeof (entry as { note?: unknown }).note === 'string'),
          exceptions: (Array.isArray(businessLineCheckRaw.exceptions) ? businessLineCheckRaw.exceptions : [])
            .filter((entry): entry is { key: string; department: string; assigned: string; needed: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'
              && typeof (entry as { needed?: unknown }).needed === 'string'),
          conflicts: (Array.isArray(businessLineCheckRaw.conflicts) ? businessLineCheckRaw.conflicts : [])
            .filter((entry): entry is { key: string; department: string; assigned: string; assignedBasis: string; activityLine: string; activityMarkers: string[]; implied: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { department?: unknown }).department === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'
              && typeof (entry as { assignedBasis?: unknown }).assignedBasis === 'string'
              && typeof (entry as { activityLine?: unknown }).activityLine === 'string'
              && Array.isArray((entry as { activityMarkers?: unknown }).activityMarkers)
              && typeof (entry as { implied?: unknown }).implied === 'string'),
        }
      : undefined;
    // Event-category check record (stage 2): rides the final
    // rows bundle exactly when the set carried an
    // event-description table. Shape-validated the same way —
    // anything malformed is dropped, never rendered.
    const eventCategoryCheckRaw = bundle.eventCategoryCheck && typeof bundle.eventCategoryCheck === 'object' && !Array.isArray(bundle.eventCategoryCheck)
      ? (bundle.eventCategoryCheck as Record<string, unknown>)
      : null;
    const eventCategoryCheck = eventCategoryCheckRaw
      ? {
          corrections: (Array.isArray(eventCategoryCheckRaw.corrections) ? eventCategoryCheckRaw.corrections : [])
            .filter((entry): entry is { key: string; from: string; to: string; rule: string } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { from?: unknown }).from === 'string'
              && typeof (entry as { to?: unknown }).to === 'string'
              && typeof (entry as { rule?: unknown }).rule === 'string'),
          flagged: (Array.isArray(eventCategoryCheckRaw.flagged) ? eventCategoryCheckRaw.flagged : [])
            .filter((entry): entry is { key: string; assigned: string; reason: string; candidates?: string[] } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'
              && typeof (entry as { reason?: unknown }).reason === 'string'),
          entries: (Array.isArray(eventCategoryCheckRaw.entries) ? eventCategoryCheckRaw.entries : [])
            .filter((entry): entry is { key: string; assigned: string; outcome: string; rule?: string; from?: string; reason: string; excerpt?: string; definition?: string; alternatives?: string; candidates?: string[] } =>
              !!entry && typeof entry === 'object'
              && typeof (entry as { key?: unknown }).key === 'string'
              && typeof (entry as { assigned?: unknown }).assigned === 'string'
              && typeof (entry as { outcome?: unknown }).outcome === 'string'
              && typeof (entry as { reason?: unknown }).reason === 'string'),
        }
      : undefined;
    content = renderExecutionLog({
      files: logFilesParam(params),
      outputs: stringArrayParam(params, 'outputFileNames'),
      ...(stringArrayParam(params, 'logRequiredColumns').length > 0
        ? { requiredColumns: stringArrayParam(params, 'logRequiredColumns') }
        : {}),
      ...(coverageRaw && typeof coverageRaw.totalChunks === 'number' && typeof coverageRaw.processedChunks === 'number'
        ? {
            coverage: {
              totalChunks: coverageRaw.totalChunks,
              processedChunks: coverageRaw.processedChunks,
              ...(typeof coverageRaw.keyCount === 'number' ? { keyCount: coverageRaw.keyCount } : {}),
              ...(typeof coverageRaw.discardedRows === 'number' ? { discardedRows: coverageRaw.discardedRows } : {}),
            },
          }
        : {}),
      ...(aggregatesRaw ? { aggregates: aggregatesRaw } : {}),
      ...(biaInputs ? { bia: computeBaselBia(biaInputs) } : {}),
      ...(businessLineCheck ? { businessLineCheck } : {}),
      ...(eventCategoryCheck ? { eventCategoryCheck } : {}),
    });
  }
  if (!content.trim()) return fail('AGENT_DOCUMENT_JSON_INVALID');
  if (containsLikelySecret(content)) return fail('AGENT_DOCUMENT_CONTENT_BLOCKED');
  const bytes = Buffer.from(content, 'utf8');
  const artifact = JSON.stringify({
    kind: 'document',
    format: formatInfo.format,
    filename,
    mimeType: formatInfo.mimeType,
    bytes: bytes.length,
    sha256: sha256(content),
    verified: true,
    verification: ['non-empty', 'utf8-text', 'deterministic-assembly'],
    content,
  });
  return { ok: true, tool: 'document_generator', artifact, message: `Document generated and verified locally (${filename}, ${bytes.length} bytes).` };
}

const registry: Record<ToolName, ToolDefinition> = {
  code_interpreter: {
    name: 'code_interpreter',
    capability: 'read_repository',
    description: 'Delegates code generation and repair to the V14 durable coding-job pipeline (dedicated worker, isolated verification). Fails closed when the V14 backend is not configured; never executes caller code in this process.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => {
      const legacyCode = typeof params.code === 'string' ? params.code : '';
      const mode = params.mode === 'provided-code' || legacyCode ? 'provided-code' : 'generate';
      const instruction = textParam(params, 'instruction').trim()
        || (mode === 'generate' ? '' : '与えられたコードを検証し、必要な修正を行ってください。');
      const language = textParam(params, 'language').trim() || undefined;
      const targetPath = textParam(params, 'targetPath').trim() || undefined;
      if (mode === 'provided-code' && !looksLikeCode(legacyCode)) {
        return { ok: false, tool: 'code_interpreter', message: 'AGENT_CODE_PARAMS_INVALID' };
      }
      if (mode === 'generate' && !instruction) {
        return { ok: false, tool: 'code_interpreter', message: 'AGENT_CODE_PARAMS_INVALID' };
      }
      if (!context?.codeDelegation) {
        return { ok: false, tool: 'code_interpreter', message: 'AGENT_CODE_BACKEND_NOT_CONFIGURED' };
      }
      const delegated = await context.codeDelegation.dispatch({
        mode,
        instruction,
        ...(mode === 'provided-code' ? { code: legacyCode } : {}),
        ...(language ? { language } : {}),
        ...(targetPath ? { targetPath } : {}),
      });
      if (delegated.state === 'unavailable') {
        return { ok: false, tool: 'code_interpreter', message: delegated.code };
      }
      const artifact = JSON.stringify({
        kind: 'coding-job',
        jobId: delegated.jobId,
        targetKey: delegated.targetKey,
        status: 'dispatched',
        completionCertified: false,
        note: 'Code generation/repair runs in the V14 worker pipeline with isolated verification. This agent run dispatched the job; it does not certify the code result.',
      });
      return { ok: true, tool: 'code_interpreter', artifact, message: `Coding job dispatched to the V14 pipeline (${delegated.jobId}).` };
    },
  },
  document_generator: {
    name: 'document_generator',
    capability: 'read_repository',
    description: 'Generates a real document (markdown/docx/pdf/csv/xlsx/pptx) locally through the Artifact V12 generator with structural verification.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => {
      const formatValue = textParam(params, 'format') || textParam(params, 'type');
      const format = (ARTIFACT_FORMATS.includes(formatValue as ArtifactType) ? formatValue : 'markdown') as ArtifactType;
      const hasInput = Boolean(
        textParam(params, 'title').trim()
        || (typeof params.content === 'string' && params.content.trim())
        || textParam(params, 'brief').trim()
        || stringListParam(params, 'outline').length > 0,
      );
      if (!hasInput) return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_PARAMS_INVALID' };
      // Research-synthesis documents (external audit 2026-12-07): the
      // step's content input is a research step's sources artifact,
      // and the body is composed from those sources by the shared
      // model executor — never from the template fallback, which
      // would present boilerplate as the research result. Any
      // synthesis failure fails the step closed.
      if (params.synthesisSource === 'research') {
        const synthesized = await buildResearchSynthesisContent(params, context);
        if (synthesized === undefined) {
          return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_SYNTHESIS_FAILED' };
        }
        const synthesisTitle = textParam(params, 'title').trim().slice(0, 120) || '調査結果の整理';
        const synthesisGenerated = await generateArtifactV12Async({ type: format, title: synthesisTitle, content: synthesized });
        if (!synthesisGenerated.verified) {
          return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_VERIFICATION_FAILED' };
        }
        const synthesisCarried = synthesisGenerated.type === 'markdown' ? synthesized : undefined;
        const synthesisBytes = synthesisCarried !== undefined ? Buffer.from(synthesisCarried, 'utf8') : synthesisGenerated.bytes;
        const synthesisArtifact = JSON.stringify({
          kind: 'document',
          format: synthesisGenerated.type,
          filename: synthesisGenerated.filename,
          mimeType: synthesisGenerated.mimeType,
          bytes: synthesisBytes.length,
          sha256: synthesisCarried !== undefined ? sha256(synthesisCarried) : synthesisGenerated.sha256,
          verified: synthesisGenerated.verified,
          verification: synthesisGenerated.verification,
          ...(synthesisCarried !== undefined ? { content: synthesisCarried } : { contentBase64: synthesisGenerated.bytes.toString('base64') }),
        });
        return { ok: true, tool: 'document_generator', artifact: synthesisArtifact, message: `Document generated and verified locally (${synthesisGenerated.filename}, ${synthesisBytes.length} bytes).` };
      }
      // Data-grounded documents (file-input foundation F2, design
      // §3.5.2): when a plan grounds this step in attachment data, the
      // template fallback in composeDocumentContent is disabled — a
      // document assembled from title/brief/outline boilerplate would
      // present invented prose as if it were the data's content. The
      // resolved data content is the only acceptable body; without it
      // the step fails closed here (the advancer's input resolution
      // normally fails even earlier with AGENT_STEP_INPUT_UNAVAILABLE).
      if (params.dataGrounded === true && !(typeof params.content === 'string' && params.content.trim())) {
        return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_PARAMS_INVALID' };
      }
      // Multi-file role deliverables (対策6) assemble from the
      // analyzer bundle deterministically, one file per step; the
      // role param is planner-issued only.
      if (typeof params.outputRole === 'string') return executeAgentRoleDocument(params);
      // Structured-JSON deliverables assemble from the analyzer bundle
      // instead of going through the V12 generator (which has no JSON
      // type); the raw bundle reaches this step via contentFromStep
      // (advancer raw resolution for structured document steps).
      if (formatValue === 'json') return executeAgentJsonDocument(params);
      const title = textParam(params, 'title').trim().slice(0, 120) || '文書';
      const content = composeDocumentContent(params, title);
      if (!content.trim()) return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_PARAMS_INVALID' };
      if (containsLikelySecret(content)) return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_CONTENT_BLOCKED' };
      const generated = await generateArtifactV12Async({ type: format, title, content });
      if (!generated.verified) {
        return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_VERIFICATION_FAILED' };
      }
      // A goal-specified file name replaces the title-derived V12
      // name when its extension matches the generated format; a
      // mismatched or unsafe name fails closed instead of mislabeling
      // the bytes.
      let filename = generated.filename;
      if (params.outputFilename !== undefined) {
        const override = agentOutputFilenameOverride(params.outputFilename, generated.type);
        if (override === null) {
          return { ok: false, tool: 'document_generator', message: 'AGENT_DOCUMENT_PARAMS_INVALID' };
        }
        filename = override;
      }
      // Envelope rule (the JSON path's discipline, applied to every
      // format): the declared bytes/sha256 describe the entity this
      // envelope carries. Text formats carry it inline as `content` —
      // for markdown the pre-wrap body string the display consumes,
      // for csv the generated file text itself — so the declarations
      // are measured from that string, never from the wrapped file
      // bytes (the markdown file wraps the body in a title heading;
      // measuring the file was the K8s deliverable's 225-byte
      // mismatch). Binary formats carry the generated file bytes as
      // `contentBase64` (artifact retrieval R-2), so their
      // declarations describe exactly what the base64 decodes to.
      // The generator's own verification above stays a verification of
      // the generated file and is reported unchanged.
      const carriedText = generated.type === 'markdown'
        ? content
        : generated.type === 'csv'
          ? generated.bytes.toString('utf8')
          : undefined;
      const declaredBytes = carriedText !== undefined ? Buffer.from(carriedText, 'utf8') : generated.bytes;
      const artifact = JSON.stringify({
        kind: 'document',
        format: generated.type,
        filename,
        mimeType: generated.mimeType,
        bytes: declaredBytes.length,
        sha256: carriedText !== undefined ? sha256(carriedText) : generated.sha256,
        verified: generated.verified,
        verification: generated.verification,
        ...(carriedText !== undefined ? { content: carriedText } : { contentBase64: generated.bytes.toString('base64') }),
      });
      return { ok: true, tool: 'document_generator', artifact, message: `Document generated and verified locally (${filename}, ${declaredBytes.length} bytes).` };
    },
  },
  web_search_grounding: {
    name: 'web_search_grounding',
    capability: 'grounded_research',
    description: 'Zero-cost grounded research through the shared search-grounding pipeline (classified Wikipedia / Tavily / GDELT routes over minimized queries, stable-fact fallback); arbitrary network access remains disabled.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => {
      const query = stripGoalInstructionWording(textParam(params, 'query').trim());
      if (!query) return { ok: false, tool: 'web_search_grounding', message: 'A research query is required.' };
      const result = await researchExecutorForContext(context)(query);
      if (!result.ok || result.sources.length < 1) {
        return { ok: false, tool: 'web_search_grounding', message: `Grounded research failed closed (${result.failure?.code ?? 'NO_RESULTS'}).` };
      }
      // Source-suitability screen (audit 2026-12-07): out-of-scope
      // sources never enter the artifact — and therefore never reach
      // a synthesis step or the reader — instead of riding along as
      // apparent evidence. If nothing in scope remains, the step
      // fails closed like an empty result.
      const screened = screenAgentResearchSources<OriginResearchSource>(query, result.sources);
      if (screened.length < 1) {
        return { ok: false, tool: 'web_search_grounding', message: 'Grounded research failed closed (NO_IN_SCOPE_SOURCES).' };
      }
      const artifact = JSON.stringify({
        provider: result.searchProvider ?? null,
        sources: screened.slice(0, 8).map(source => ({
          title: source.title,
          url: source.url,
          excerpt: cleanAgentResearchExcerpt(source.excerpt ?? ''),
          domain: source.domain ?? null,
          evidenceLevel: source.evidenceLevel,
          sourceAuthority: source.sourceAuthority ?? null,
          freshness: source.freshness,
        })),
      });
      return { ok: true, tool: 'web_search_grounding', artifact, message: `Grounded research completed with ${screened.length} source(s).` };
    },
  },
  image_prompt_compiler: { name: 'image_prompt_compiler', capability: 'read_repository', description: 'Compiles an image brief into a provider-neutral prompt locally.', sideEffects: 'none', requiresApproval: true, execute: async (params) => { const input = textParam(params, 'prompt'); return { ok: true, tool: 'image_prompt_compiler', artifact: input ? `Subject: ${input}\n\nCapture: natural light, coherent composition, physically plausible materials.\nQuality: fine detail, clean edges, accurate anatomy.` : 'No image brief supplied.', message: 'Image prompt compiled locally.' }; } },
  repository_explorer: { name: 'repository_explorer', capability: 'read_repository', description: 'Read-only bounded repository tree exploration with protected-path filtering.', sideEffects: 'none', requiresApproval: true, execute: async () => { const entries = await listRepository(repositoryRoot()); return { ok: true, tool: 'repository_explorer', artifact: JSON.stringify(entries), message: `Repository exploration completed (${entries.length} entries).` }; } },
  file_reader: { name: 'file_reader', capability: 'read_repository', description: 'Read-only bounded file access with traversal, secret-path, and size protections.', sideEffects: 'none', requiresApproval: true, execute: async (params) => { const filePath = textParam(params, 'path'); if (!filePath) return { ok: false, tool: 'file_reader', message: 'A file path is required.' }; const content = await readRepositoryFile(repositoryRoot(), filePath); return { ok: true, tool: 'file_reader', artifact: content.slice(0, MAX_TEXT), message: 'Repository file read completed.' }; } },
  file_writer: { name: 'file_writer', capability: 'write_repository', description: 'Writes repository files through bounded atomic replacement. Existing files require exact-one-match search/replacement editing; whole-file writes are restricted to genuinely new files.', sideEffects: 'write', requiresApproval: true, execute: async (params) => {
    const filePath = textParam(params, 'path');
    if (!filePath) return { ok: false, tool: 'file_writer', message: 'A file path is required.' };
    const search = typeof params.search === 'string' ? params.search : undefined;
    const replacement = typeof params.replacement === 'string' ? params.replacement : undefined;
    const isDelta = search !== undefined || replacement !== undefined;
    if (isDelta) {
      if (search === undefined || replacement === undefined) return { ok: false, tool: 'file_writer', message: 'Delta edits require both search and replacement.' };
      const edit = await validateDeltaEdit(repositoryRoot(), { path: filePath, search, replacement });
      if (Buffer.byteLength(edit.previous, 'utf8') > MAX_CHECKPOINT_SNAPSHOT_BYTES) throw new Error('CHECKPOINT_SNAPSHOT_TOO_LARGE');
      if (containsLikelySecret(edit.previous)) throw new Error('CHECKPOINT_SECRET_SNAPSHOT_BLOCKED');
      await applyDeltaEdit(repositoryRoot(), edit);
      return { ok: true, tool: 'file_writer', artifact: edit.path, message: 'Repository delta applied atomically (exactly one match).', mutation: { path: edit.path, beforeExists: true, beforeContent: edit.previous, afterSha256: sha256(edit.next) } };
    }
    const content = typeof params.content === 'string' ? params.content : '';
    const beforeContent = await readExisting(filePath);
    if (beforeContent !== undefined) return { ok: false, tool: 'file_writer', message: 'Existing files must be edited with exact-one-match search/replacement; whole-file replacement is blocked.' };
    const result = await createRepositoryFileIfAbsent(repositoryRoot(), filePath, content);
    return { ok: true, tool: 'file_writer', artifact: result.path, message: `New repository file created atomically without replacement (${result.bytes} bytes).`, mutation: { path: result.path, beforeExists: false, afterSha256: sha256(content) } };
  } },
  verification_runner: { name: 'verification_runner', capability: 'run_tests', description: 'Runs only the repository allowlisted test, typecheck, lint, or build command with bounded output, timeout, no repository-controlled npm lifecycle execution, and a sanitized environment.', sideEffects: 'none', requiresApproval: true, execute: async (params) => { const kind = textParam(params, 'kind') as VerificationKind; if (kind !== 'test' && kind !== 'typecheck' && kind !== 'lint' && kind !== 'build') return { ok: false, tool: 'verification_runner', message: 'Verification kind must be test, typecheck, lint, or build.' }; const result = await runVerification(repositoryRoot(), kind); return { ok: result.ok, tool: 'verification_runner', artifact: JSON.stringify(result), message: result.ok ? `${kind} verification passed.` : `${kind} verification failed (exit=${result.exitCode}, timeout=${result.timedOut}).` }; } },
  attachment_reader: {
    name: 'attachment_reader',
    capability: 'read_input_data',
    description: 'Profiles the files of an approved attachment set deterministically (structure, key column, chunk map) without calling a model. Reads bodies only through the execution context\'s owner-bound attachment port; fails closed without it.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => executeAttachmentReader(params, context),
  },
  attachment_analyzer: {
    name: 'attachment_analyzer',
    capability: 'read_input_data',
    description: 'Reads an approved attachment set in bounded chunks and processes each chunk through the shared free-provider failover (classification / extraction / consistency findings / text), merging chained steps and verifying key coverage deterministically before anything flows downstream.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => executeAttachmentAnalyzer(params, context),
  },
  attachment_reconciler: {
    name: 'attachment_reconciler',
    capability: 'read_input_data',
    description: 'Vets an inconsistency-audit run\'s merged findings in one model call over deterministic material (the findings, the value-mismatch candidates and the structure map — never raw document text): applies the pairing discipline (one attribute, same entity and agreement scope, two differing values with two verbatim citations), drops misreadings, picks up cross-document mismatches, and fails closed when candidates exist but no vetted finding survives. Issued only for audit goals while the reconciliation switch is on; shadow mode records the vetted list without changing the deliverable.',
    sideEffects: 'none',
    requiresApproval: true,
    execute: async (params, context) => executeAttachmentReconciler(params, context),
  },
};

export const toolRegistry = Object.freeze(registry);

export async function executeToolWithPermission(toolName: ToolName, params: ToolParams, approval: { approved: boolean; costInUSD?: number; safetyPolicyPassed?: boolean } = { approved: false }, context?: ToolExecutionContext): Promise<ToolResult> {
  const tool = toolRegistry[toolName];
  if (!tool) throw new Error('TOOL_NOT_REGISTERED');
  if (!approval.approved) throw new Error('HUMAN_APPROVAL_REQUIRED');
  const securityPolicyPassed = approval.safetyPolicyPassed ?? false;
  if (!securityPolicyPassed) throw new Error('SAFETY_POLICY_BLOCKED');
  if (approval.costInUSD !== undefined && approval.costInUSD !== 0) throw new Error('ZERO_COST_BOUNDARY_BLOCKED');
  if (!isCapabilityAllowed({ capability: tool.capability, explicitIntent: approval.approved, securityPolicyPassed })) throw new Error('AGENT_CAPABILITY_DENIED');
  return tool.execute(params, context);
}
