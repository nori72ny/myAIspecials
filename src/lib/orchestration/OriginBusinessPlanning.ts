import type { OriginRequestIntent } from "./OriginRequestIntent.js";
import {
  buildOriginBusinessCalendarAnchor,
  computeOriginBusinessCalendarAnchor,
  formatOriginBusinessCalendarAnchorCompact,
  formatOriginBusinessCurrentDateInstruction,
} from "./OriginBusinessCalendarAnchor.js";
import {
  computeSalesKpiTree,
  detectStalledDeals,
  parseSalesAnalysisFigures,
  reconcileForecastVsActual,
  SALES_GRADE_WEIGHTS_PROVISIONAL,
  type SalesAnalysisFigures,
  type SalesKpiComputation,
  type SalesReconciliation,
  type SalesStallDetection,
} from "./OriginSalesKpi.js";

// Business planning & marketing capability for chat answers.
//
// Design canon: BUSINESS_CAPABILITY_PROGRAM_2026-11-13.md §2.1 (marketing
// playbook), §3 (the four "beyond the request" actions), §3.5 (hard
// boundaries: no fabricated numbers, every placeholder labelled).
//
// The chat-side shape of the capability is three deterministic pieces:
//  1. detection — classify a planning/marketing request into a kind so the
//     matching playbook (型) is applied;
//  2. figure parsing + funnel backcast — numbers the user actually supplied
//     are extracted and the reverse calculation (goal -> orders -> meetings
//     -> SQL -> MQL -> leads -> reach) is computed by code, never by the
//     model, so the arithmetic in the answer can be exact;
//  3. the instruction — the playbook structure, the assumption-labelling
//     discipline, and the §3 actions, appended to the answer quality policy
//     instruction by OriginAnswerQualityPolicy when a kind is detected.
//
// Nothing here creates a new route or a paid element: the instruction rides
// on the existing quality-policy section of the chat system prompt.

export type OriginBusinessPlanningKind =
  | "marketing-spec"
  | "funnel-design"
  | "market-competition"
  | "campaign-plan"
  | "promotion-ideas"
  | "proposal-outline"
  | "marketing-plan"
  | "sales-analysis"
  | "outing-plan";

export interface OriginBusinessPlanningFigures {
  /** User-supplied revenue goal, in yen. */
  goalRevenueYen?: number;
  /** User-supplied order/contract count goal. */
  goalOrders?: number;
  /** User-supplied average unit price, in yen. */
  unitPriceYen?: number;
  /** User-supplied meeting -> order conversion rate (0-1). */
  meetingToOrderRate?: number;
  /** User-supplied SQL -> meeting conversion rate (0-1). */
  sqlToMeetingRate?: number;
}

export interface OriginFunnelBackcastStage {
  stage: "orders" | "meetings" | "sql" | "mql" | "leads" | "reach";
  count: number;
  /** Rate used to derive this stage from the next one, when a rate was used. */
  derivedWithRate?: number;
}

export interface OriginFunnelBackcast {
  stages: OriginFunnelBackcastStage[];
  /** Earliest derived stage recomputed with every used rate halved. */
  sensitivity: { stage: OriginFunnelBackcastStage["stage"]; baseCount: number; halvedRateCount: number } | null;
}

export interface OriginBusinessPlanningProfile {
  kind: OriginBusinessPlanningKind;
  figures: OriginBusinessPlanningFigures;
  backcast: OriginFunnelBackcast | null;
  /** Two-stage personal-plan strength (§107 classification
   * expansion, 2026-12-07): set only for kind "outing-plan".
   * "confirmed" = a personal signal or a constraint-bound
   * figure accompanied the activity + intent; "weak" =
   * activity + intent alone. Observability only — the
   * instruction and the audit treat both strengths alike. */
  personalStrength?: "confirmed" | "weak";
  /** Sales-analysis bundle (slice 1, 2026-11-30): present only when
   * kind is "sales-analysis", so every other kind's profile object —
   * and the instruction built from it — stays exactly as before. */
  salesAnalysis?: OriginSalesAnalysisBundle;
}

export interface OriginSalesAnalysisBundle {
  figures: SalesAnalysisFigures;
  kpi: SalesKpiComputation;
  stalled: SalesStallDetection | null;
  reconciliation: SalesReconciliation | null;
  /** True when the request names deal figures (grades/deal amounts) but
   * none could be read deterministically. The pipeline and everything
   * derived from it are 未確定 in that case — never a computed 0, which
   * the model would otherwise "fix" with invented weights (2026-11-30
   * production question: A=1.0/B=0.5 substituted for the engine's
   * provisional 0.7/0.45). */
  pipelineUndetermined: boolean;
}

const KIND_RULES: readonly { kind: OriginBusinessPlanningKind; patterns: readonly RegExp[] }[] = [
  {
    kind: "marketing-spec",
    patterns: [
      /(?:マーケティング|マーケ|キャンペーン).{0,6}仕様書/,
      /マーケティング仕様/,
      /\bmarketing (?:spec|specification)\b/i,
    ],
  },
  {
    kind: "funnel-design",
    patterns: [
      /ファネル(?:の)?(?:設計|構築|計画)/,
      /ファネルを(?:設計|作|組み立て)/,
      /リード\s*(?:→|->|から)\s*MQL/i,
      /\bfunnel (?:design|planning)\b/i,
    ],
  },
  {
    kind: "market-competition",
    patterns: [
      /(?:市場|競合)(?:の|を)?(?:分析|調査)/,
      /市場規模|市場参入|競合他社|ポジショニング/,
      /\b(?:market|competitive|competitor) analysis\b/i,
    ],
  },
  {
    kind: "campaign-plan",
    patterns: [
      /(?:キャンペーン|プロモーション)(?:の)?(?:計画|企画|設計|案)/,
      /キャンペーンを(?:考え|作|企画|計画|立案)/,
      /販促キャンペーン/,
      /\bcampaign plan(?:ning)?\b/i,
    ],
  },
  {
    kind: "promotion-ideas",
    patterns: [
      /販促(?:案|企画|施策)/,
      /集客(?:案|施策|を増やす)/,
      /販促を(?:考え|提案)/,
      /\bpromotion ideas?\b/i,
    ],
  },
  {
    kind: "proposal-outline",
    patterns: [
      /企画書|事業企画|企画案/,
      /企画を(?:考え|立て|立案)/,
      /新規事業.{0,12}企画/,
      /\bbusiness proposal\b|\bproposal outline\b/i,
    ],
  },
  {
    kind: "marketing-plan",
    patterns: [
      /マーケティング(?:の)?(?:計画|戦略|施策|プラン)/,
      /マーケティング戦略/,
      /\bmarketing (?:plan|strategy)\b/i,
    ],
  },
];

// Pure definition/explanation questions ("マーケティングとは何ですか") are
// knowledge questions, not planning requests: the playbook must not fire.
const DEFINITION_QUESTION = /(?:とは)(?:何|なに|どういう)/;

// Outing plan (§107 DR-P90, 2026-12-07, external design advice A-5):
// a personal, executable day plan is not a business proposal outline,
// although the Q3 production request's wording （「企画を考えて」)
// matches proposal-outline exactly. A business-plan signal vetoes
// the match, so a business proposal for a family-travel product
// stays with the business kinds.
//
// Two-stage entry (§107 classification expansion, Claude design
// 2026-12-07): the original rule required ALL THREE signals
// (personal / activity / intent), so the production re-check
// question — a drive plan with a distance limit and a deadline
// but no family mention — classified as null and the planning
// instruction, the audit and the stage-2 gate all stayed
// silently off on every route (production-verified 2026-12-07).
// Now: activity + intent + (personal signal OR a constraint-
// bound figure) classifies as a CONFIRMED outing plan, and
// activity + intent alone classifies as a WEAK one (the
// instruction still applies; the numeric checks simply find
// nothing when the request carries no figures). Intent stays
// mandatory — an information question ("往復100kmは遠いです
// か？") is not a plan — and a constraint figure must be BOUND
// to a constraint word （以内・まで・上限・期限・予算）, so a
// past report ("先週100km走りました") never counts. Business
// work words （訪問・納品・巡回・出張・現場・顧客） veto the
// personal branch and are evaluated before it: a work request
// without a business noun must not leak into the personal plan.
const OUTING_PERSONAL_RE = /(?:家族(?:で|と|旅行)|家族\d+\s*人|子どもと|子供と|子連れ|親子で|妻と|夫と|一人で|友達と|友人と|両親と|夫婦で|母と|父と|彼女と|彼氏と)/;
const OUTING_ACTIVITY_RE = /(?:日帰り|ドライブ|お出かけ|遠足|ピクニック|ハイキング|キャンプ|旅行|温泉|登山|サイクリング|バーベキュー|スキー|釣り)/;
const OUTING_INTENT_RE = /(?:企画|計画|プラン|行程|コース|スケジュール|旅程|日程)/;
const OUTING_BUSINESS_VETO_RE = /(?:事業計画|経営計画|開業計画|事業企画|新規事業|会社設立|法人)/;
const OUTING_BUSINESS_WORK_VETO_RE = /(?:訪問|納品|巡回|出張|現場|顧客)/;

const CONSTRAINT_BEFORE_RE = /(?:上限|予算|期限|締切|〆切)[^\d。]{0,6}\d/;
const CONSTRAINT_DATE_RE = /(?:\d{4}年)?\d{1,2}月\d{1,2}日/;
const CONSTRAINT_UNITS: readonly string[] = [
  "キロメートル", "km", "キロ", "万円", "円", "人", "名", "分", "時間", "時", "日間", "日", "泊", "個", "歳", "才", "％", "%",
];
const CONSTRAINT_WORDS: readonly string[] = ["以内", "以下", "未満", "まで"];

/**
 * "100km以内" shape, checked by a linear scan instead of one
 * stacked-quantifier regex (CodeQL js/polynomial-redos on the
 * original `\d[\d,.]*\s*(unit)?\s*(word)` form, PR #1717):
 * for each number, skip spaces, consume at most one unit, skip
 * spaces, and require a constraint word. Every step moves the
 * cursor forward, so the check is linear in the text length.
 */
function constraintAfterHit(text: string): boolean {
  for (const match of text.matchAll(/\d[\d,.]*/g)) {
    let rest = text.slice(match.index + match[0].length, match.index + match[0].length + 14).replace(/^\s+/, "");
    for (const unit of CONSTRAINT_UNITS) {
      if (rest.startsWith(unit)) {
        rest = rest.slice(unit.length).replace(/^\s+/, "");
        break;
      }
    }
    if (CONSTRAINT_WORDS.some((word) => rest.startsWith(word))) return true;
  }
  return false;
}

/** A figure bound to a constraint word, or a date tied to a
 * deadline frame — the only numerics that count as a planning
 * constraint (a bare or past-tense number does not). */
export function originPlanningConstraintHit(text: string): boolean {
  if (constraintAfterHit(text) || CONSTRAINT_BEFORE_RE.test(text)) return true;
  return CONSTRAINT_DATE_RE.test(text) && /(期限|締切|まで|以内)/.test(text);
}

export interface OriginPlanningSignalHits {
  personal: boolean;
  activity: boolean;
  intent: boolean;
  constraint: boolean;
  business: boolean;
}

/** Per-group signal hits, shared by the classifier, the
 * partial-hit log and the near-miss fallback (§107 expansion,
 * Claude design 2026-12-07 §4). */
export function originPlanningSignalHits(text: string): OriginPlanningSignalHits {
  return {
    personal: OUTING_PERSONAL_RE.test(text),
    activity: OUTING_ACTIVITY_RE.test(text),
    intent: OUTING_INTENT_RE.test(text),
    constraint: originPlanningConstraintHit(text),
    business: OUTING_BUSINESS_VETO_RE.test(text),
  };
}

export interface OriginBusinessPlanningClassification {
  kind: OriginBusinessPlanningKind;
  /** Present only for the outing-plan kind: the two-stage
   * entry's strength (§107 expansion). Absent = not a personal
   * plan (business kinds carry no strength). */
  personalStrength?: "confirmed" | "weak";
}

export function classifyOriginBusinessPlanning(
  input: string,
): OriginBusinessPlanningClassification | null {
  const text = input.trim();
  if (!text || DEFINITION_QUESTION.test(text)) return null;
  const hits = originPlanningSignalHits(text);
  const businessVeto = hits.business || OUTING_BUSINESS_WORK_VETO_RE.test(text);
  // Confirmed stage: wins over the business kinds, exactly as
  // the original three-signal rule did (the Q3 wording matches
  // proposal-outline and must still land on the outing plan).
  if (!businessVeto && hits.activity && hits.intent && (hits.personal || hits.constraint)) {
    return { kind: "outing-plan", personalStrength: "confirmed" };
  }
  const businessKind = detectBusinessKindAfterPersonal(text);
  if (businessKind) return { kind: businessKind };
  // Weak stage: only for requests no business rule claims, so
  // a business document about a travel product (「旅行商品の
  // 企画書…」) keeps its business kind.
  if (!businessVeto && hits.activity && hits.intent) {
    return { kind: "outing-plan", personalStrength: "weak" };
  }
  return null;
}

/**
 * Near-miss (§107 expansion §4): the classification is null
 * but at least two of the personal-plan signal groups hit —
 * the measurable "possibly dropped" set. The audit gate's
 * minimal fallback and the partial-hit log both key on this.
 */
export function detectOriginPlanningNearMiss(input: string): boolean {
  const text = input.trim();
  if (!text || DEFINITION_QUESTION.test(text)) return false;
  if (classifyOriginBusinessPlanning(text) !== null) return false;
  const hits = originPlanningSignalHits(text);
  const count = [hits.personal, hits.activity, hits.intent, hits.constraint].filter(Boolean).length;
  return count >= 2;
}

/** FNV-1a hash of the normalized text — the partial-hit log
 * identifies a question shape without storing its text. */
function originPlanningTextHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text.replace(/\s+/g, " ").trim()) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

let originPlanningPartialHitCount = 0;

/**
 * Partial-hit observability (§107 expansion §4-①②): when a
 * request classifies as null despite hitting at least two
 * personal-plan signal groups, record ONE structured line —
 * the question's hash (never its text), each group's hit, and
 * the running partial-hit count, whose growth is the direct
 * dropped-classification indicator. Ordinary nulls (fewer
 * than two groups) stay silent: most chat is not planning.
 */
function logOriginPlanningPartialHit(text: string): void {
  const hits = originPlanningSignalHits(text);
  const count = [hits.personal, hits.activity, hits.intent, hits.constraint].filter(Boolean).length;
  if (count < 2) return;
  originPlanningPartialHitCount += 1;
  console.info("[origin-planning] classification partial-hit (kind=null)", {
    questionHash: originPlanningTextHash(text),
    personal: hits.personal,
    activity: hits.activity,
    intent: hits.intent,
    constraint: hits.constraint,
    business: hits.business,
    partialHitCount: originPlanningPartialHitCount,
  });
}

export function detectOriginBusinessPlanningKind(
  input: string,
  _intent?: OriginRequestIntent,
): OriginBusinessPlanningKind | null {
  return classifyOriginBusinessPlanning(input)?.kind ?? null;
}

function detectBusinessKindAfterPersonal(
  text: string,
): OriginBusinessPlanningKind | null {
  for (const rule of KIND_RULES) {
    if (rule.patterns.some((pattern) => pattern.test(text))) return rule.kind;
  }
  // Numeric-goal planning fallback: an explicit sales/order goal combined
  // with a request to plan or back-calculate is a planning request even
  // without a marketing keyword (e.g. 「売上目標は6,000万円…逆算して達成
  // 計画を立てて」). The goal must be a labelled figure, not a bare number.
  if (/(?:達成計画|逆算|計画を立て)/.test(text)) {
    const figures = parseBusinessPlanningFigures(text);
    if (typeof figures.goalRevenueYen === "number" || typeof figures.goalOrders === "number") {
      return "campaign-plan";
    }
  }
  // Sales analysis (slice 1, ANALYSIS_PROPOSAL_STRENGTHENING_2026-11-30
  // §3.2): a sales-work context AND an analysis intent, both required —
  // mirroring the both-required structure of the plan fallback above.
  // Until this kind existed, a monthly sales report / KPI shortfall
  // request matched no kind and fell through to a raw model answer
  // with no deterministic calculation, no premise table and no audit.
  // It runs after every marketing kind and the numeric-goal fallback
  // (a 達成計画/逆算 request stays campaign-plan), and before the
  // generic business-plan pattern (a 売上計画 with an analysis intent
  // is an analysis request, not a plan draft).
  if (SALES_ANALYSIS_CONTEXT.test(text) && SALES_ANALYSIS_INTENT.test(text)) {
    return "sales-analysis";
  }
  // Business-plan coverage (BUSINESS_ANCHOR_DIAGNOSIS_2026-11-18, item 3):
  // a business noun compounded with a plan noun （運営計画・開業計画・
  // 事業計画・経営計画・店舗計画・売上計画・集客計画）, or a business
  // noun tied to a plan verb inside one clause （事業を始める計画を立て
  // て), is a planning request even with no marketing vocabulary — the
  // 2026-11-17 production check （焼き菓子店の運営計画） detected null
  // and received no playbook on any route. This runs last so every
  // specific kind and the numeric-goal fallback keep their precedence,
  // and it always requires the business noun: a bare 計画/プラン （旅行
  // の計画・勉強計画） never fires on its own, and neither does a bare
  // business noun （開業したい). The (?!性) keeps 事業計画性のような
  // derived nouns out.
  if (BUSINESS_PLAN_PATTERN.test(text)) return "marketing-plan";
  return null;
}

const BUSINESS_PLAN_PATTERN =
  /(?:運営|開業|事業|経営|店舗|売上|集客)(?:の)?(?:計画|プラン)(?!性)|(?:事業|経営|開業|店舗|運営|営業|販路)(?:の)?[^。！？\n]{0,6}(?:計画|プラン)(?:を|の)?(?:立て|作|考え|練|策定)/;

const SALES_ANALYSIS_CONTEXT =
  /(?:売上|営業|受注|商談|案件|パイプライン|フォーキャスト|達成率|成約率|客単価|平均単価)|\b(?:sales|pipeline|forecast|quota)\b/i;
const SALES_ANALYSIS_INTENT =
  /(?:分析|未達|対策|要因|見込み|報告|レビュー|振り返り|届かない|足りな|ギャップ|停滞)|\b(?:analy[sz]e|analysis|gap|shortfall|review)\b/i;

// ---------------------------------------------------------------------------
// Figure parsing: only explicitly labelled numbers are taken. A bare number
// in the text is never treated as a goal or a rate.
// ---------------------------------------------------------------------------

function normalizeNumericText(text: string): string {
  return text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[，、]/g, ",")
    .replace(/．/g, ".");
}

const YEN_UNITS: Record<string, number> = { "億円": 1e8, "万円": 1e4, "千円": 1e3, "円": 1, "億": 1e8, "万": 1e4 };

function parseYenAmount(rawNumber: string, unit: string | undefined): number | null {
  const value = Number(rawNumber.replace(/,/g, ""));
  if (!Number.isFinite(value) || value <= 0) return null;
  const multiplier = unit ? YEN_UNITS[unit] ?? 1 : 1;
  return value * multiplier;
}

function firstMatch(text: string, patterns: readonly RegExp[]): RegExpMatchArray | null {
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match) return match;
  }
  return null;
}

// The decimal part hangs off the literal dot, so a digit run has
// exactly one parse: previously the run could split between the
// comma class and a trailing digit run while backtracking (CodeQL
// js/polynomial-redos). The matched language is unchanged.
const AMOUNT = "([0-9][0-9,]*(?:\\.[0-9]*)?)";
const YEN_UNIT = "(億円|万円|千円|円|億|万)?";

export function parseBusinessPlanningFigures(input: string): OriginBusinessPlanningFigures {
  const text = normalizeNumericText(input);
  const figures: OriginBusinessPlanningFigures = {};

  const goalRevenue = firstMatch(text, [
    new RegExp(`(?:目標売上|売上目標|目標金額|売上高目標)(?:は|が|を|：|:|\\s)*${AMOUNT}\\s*${YEN_UNIT}`),
    new RegExp(`売上(?:目標)?(?:は|を)?\\s*${AMOUNT}\\s*(億円|万円|千円|円)(?:を|に)?(?:目標|目指)`),
  ]);
  if (goalRevenue) {
    const yen = parseYenAmount(goalRevenue[1], goalRevenue[2]);
    if (yen !== null) figures.goalRevenueYen = yen;
  }

  const goalOrders = firstMatch(text, [
    new RegExp(`(?:目標)?(?:受注|契約|販売)(?:件数|数)?(?:の)?目標(?:は|：|:|\\s)*${AMOUNT}\\s*件`),
    new RegExp(`受注(?:は|を)?\\s*${AMOUNT}\\s*件(?:を|が)?(?:目標|目指)`),
    new RegExp(`目標(?:は|：|:)?\\s*(?:受注|契約|販売)\\s*${AMOUNT}\\s*件`),
  ]);
  if (goalOrders) {
    const count = Number(goalOrders[1].replace(/,/g, ""));
    if (Number.isFinite(count) && count > 0) figures.goalOrders = Math.round(count);
  }

  const unitPrice = firstMatch(text, [
    new RegExp(`(?:平均単価|客単価|商品単価|単価)(?:は|が|：|:|\\s)*${AMOUNT}\\s*${YEN_UNIT}`),
  ]);
  if (unitPrice) {
    const yen = parseYenAmount(unitPrice[1], unitPrice[2]);
    if (yen !== null) figures.unitPriceYen = yen;
  }

  const meetingToOrder = firstMatch(text, [
    /(?:成約率|受注率|クロージング率)(?:は|が|：|:|\s)*([0-9]+(?:\.[0-9]*)?)\s*(?:%|％|パーセント)/,
  ]);
  if (meetingToOrder) {
    const rate = Number(meetingToOrder[1]) / 100;
    if (rate > 0 && rate <= 1) figures.meetingToOrderRate = rate;
  }

  const sqlToMeeting = firstMatch(text, [
    /(?:商談化率|アポ率|面談化率|面談率)(?:は|が|：|:|\s)*([0-9]+(?:\.[0-9]*)?)\s*(?:%|％|パーセント)/,
  ]);
  if (sqlToMeeting) {
    const rate = Number(sqlToMeeting[1]) / 100;
    if (rate > 0 && rate <= 1) figures.sqlToMeetingRate = rate;
  }

  return figures;
}

// ---------------------------------------------------------------------------
// Deterministic funnel backcast. Standard stage vocabulary (canon §2.1):
// リーチ -> リード -> MQL -> SQL -> 商談 -> 受注. Derivation walks backwards
// from the order goal through the rates that were actually supplied and
// stops at the first missing rate — it never invents a rate.
// ---------------------------------------------------------------------------

export interface OriginFunnelRates {
  meetingToOrder?: number;
  sqlToMeeting?: number;
  mqlToSql?: number;
  leadToMql?: number;
  reachToLead?: number;
}

const BACKWARD_STEPS: readonly { stage: OriginFunnelBackcastStage["stage"]; rateKey: keyof OriginFunnelRates }[] = [
  { stage: "meetings", rateKey: "meetingToOrder" },
  { stage: "sql", rateKey: "sqlToMeeting" },
  { stage: "mql", rateKey: "mqlToSql" },
  { stage: "leads", rateKey: "leadToMql" },
  { stage: "reach", rateKey: "reachToLead" },
];

export function computeFunnelBackcast(
  figures: OriginBusinessPlanningFigures,
  extraRates: OriginFunnelRates = {},
): OriginFunnelBackcast | null {
  let orders: number | null = null;
  if (typeof figures.goalOrders === "number" && figures.goalOrders > 0) {
    orders = Math.ceil(figures.goalOrders);
  } else if (
    typeof figures.goalRevenueYen === "number" && figures.goalRevenueYen > 0
    && typeof figures.unitPriceYen === "number" && figures.unitPriceYen > 0
  ) {
    orders = Math.ceil(figures.goalRevenueYen / figures.unitPriceYen);
  }
  if (orders === null) return null;

  const rates: OriginFunnelRates = {
    meetingToOrder: figures.meetingToOrderRate ?? extraRates.meetingToOrder,
    sqlToMeeting: figures.sqlToMeetingRate ?? extraRates.sqlToMeeting,
    mqlToSql: extraRates.mqlToSql,
    leadToMql: extraRates.leadToMql,
    reachToLead: extraRates.reachToLead,
  };

  const stages: OriginFunnelBackcastStage[] = [{ stage: "orders", count: orders }];
  const usedRates: number[] = [];
  let current = orders;
  for (const step of BACKWARD_STEPS) {
    const rate = rates[step.rateKey];
    if (typeof rate !== "number" || rate <= 0 || rate > 1) break;
    current = Math.ceil(current / rate);
    stages.push({ stage: step.stage, count: current, derivedWithRate: rate });
    usedRates.push(rate);
  }

  let sensitivity: OriginFunnelBackcast["sensitivity"] = null;
  if (usedRates.length > 0) {
    let halved = orders;
    for (const rate of usedRates) halved = Math.ceil(halved / (rate / 2));
    const earliest = stages[stages.length - 1];
    sensitivity = { stage: earliest.stage, baseCount: earliest.count, halvedRateCount: halved };
  }

  return { stages, sensitivity };
}

export function resolveOriginBusinessPlanning(input: string, intent?: OriginRequestIntent): OriginBusinessPlanningProfile | null {
  const classification = classifyOriginBusinessPlanning(input);
  if (!classification) {
    // Partial-hit observability (§107 expansion §4): a null
    // with two or more signal groups hit is a possible dropped
    // classification and is recorded; ordinary nulls are not.
    logOriginPlanningPartialHit(input);
    return null;
  }
  const kind = classification.kind;
  const figures = parseBusinessPlanningFigures(input);
  if (kind === "sales-analysis") {
    // Sales analysis runs on the KPI tree, not the funnel backcast:
    // the tree carries its own required-orders / required-meetings
    // derivation, so backcast stays null for this kind.
    return { kind, figures, backcast: null, salesAnalysis: buildSalesAnalysisBundle(input, figures) };
  }
  const backcast = computeFunnelBackcast(figures);
  return {
    kind,
    figures,
    backcast,
    ...(classification.personalStrength ? { personalStrength: classification.personalStrength } : {}),
  };
}

// Sales-analysis bundle assembly: parse the sales figures from the
// same text, run the deterministic engine, and attach stall detection
// and forecast reconciliation when their inputs exist. Nothing here
// invents an input: a missing revenue goal reaches the engine as 0
// and comes back as the TARGET_MISSING reason, which the instruction
// turns into 未確定 parts rather than estimated figures.
function buildSalesAnalysisBundle(input: string, figures: OriginBusinessPlanningFigures): OriginSalesAnalysisBundle {
  const salesFigures = parseSalesAnalysisFigures(input);
  const kpi = computeSalesKpiTree({
    targetRevenueYen: figures.goalRevenueYen ?? salesFigures.targetRevenueYen ?? 0,
    achievedRevenueYen: salesFigures.achievedRevenueYen,
    deals: salesFigures.deals,
    averageCycleDays: salesFigures.averageCycleDays,
    winRate: figures.meetingToOrderRate,
  });
  const stalled = salesFigures.deals.length > 0
    ? detectStalledDeals(salesFigures.deals, { averageCycleDays: salesFigures.averageCycleDays })
    : null;
  const reconciliation = typeof salesFigures.forecastRevenueYen === "number" && typeof salesFigures.achievedRevenueYen === "number"
    ? reconcileForecastVsActual({ forecastYen: salesFigures.forecastRevenueYen, actualYen: salesFigures.achievedRevenueYen })
    : null;
  // Deal figures the parser could not read at all, although the request
  // names them: grade tokens or a deal amount. With no deal read, the
  // tree's pipeline 0 is not a computed fact, so the instruction must
  // not present it as one.
  const pipelineUndetermined = salesFigures.deals.length === 0 && UNPARSED_DEAL_SIGNAL.test(input);
  return { figures: salesFigures, kpi, stalled, reconciliation, pipelineUndetermined };
}

// A deal the parser could not read: a grade token, or 案件 with an
// amount next to it. Full-width grades are covered as well.
const UNPARSED_DEAL_SIGNAL = /確度\s*[ABCＡＢＣ]|[ABCＡＢＣ]\s*ランク|案件\s*(?:は|が|の)?\s*[0-9０-９]/;

// ---------------------------------------------------------------------------
// Instruction (the 型). Appended by the answer quality policy only when a
// planning/marketing kind was detected; all other answers are byte-identical
// to before.
// ---------------------------------------------------------------------------

const STAGE_LABEL_JA: Record<OriginFunnelBackcastStage["stage"], string> = {
  orders: "受注",
  meetings: "商談",
  sql: "SQL",
  mql: "MQL",
  leads: "リード",
  reach: "リーチ",
};

function formatYen(value: number): string {
  return `${value.toLocaleString("ja-JP")}円`;
}

function suppliedFigureParts(figures: OriginBusinessPlanningFigures): string[] {
  const supplied: string[] = [];
  if (typeof figures.goalRevenueYen === "number") supplied.push(`revenue goal ${formatYen(figures.goalRevenueYen)}`);
  if (typeof figures.goalOrders === "number") supplied.push(`order goal ${figures.goalOrders}件`);
  if (typeof figures.unitPriceYen === "number") supplied.push(`average unit price ${formatYen(figures.unitPriceYen)}`);
  if (typeof figures.meetingToOrderRate === "number") supplied.push(`meeting->order rate ${Math.round(figures.meetingToOrderRate * 1000) / 10}%`);
  if (typeof figures.sqlToMeetingRate === "number") supplied.push(`SQL->meeting rate ${Math.round(figures.sqlToMeetingRate * 1000) / 10}%`);
  return supplied;
}

function formatBackcastBlock(profile: OriginBusinessPlanningProfile): string[] {
  const { figures, backcast } = profile;
  const lines: string[] = [];
  const supplied = suppliedFigureParts(figures);
  if (supplied.length > 0) {
    lines.push(`- User-supplied figures (treat as given facts, do not alter them): ${supplied.join("; ")}.`);
  }
  if (backcast) {
    const chain = backcast.stages
      .map((stage) => `${STAGE_LABEL_JA[stage.stage]} ${stage.count.toLocaleString("ja-JP")}件`)
      .join(" <- ");
    lines.push(`- Deterministic backcast computed by the system from those figures (use these exact counts; do not recompute, round differently, or substitute your own arithmetic): ${chain}.`);
    if (backcast.sensitivity) {
      lines.push(`- Sensitivity of that backcast: if every conversion rate above halved, the required ${STAGE_LABEL_JA[backcast.sensitivity.stage]} would rise from ${backcast.sensitivity.baseCount.toLocaleString("ja-JP")} to ${backcast.sensitivity.halvedRateCount.toLocaleString("ja-JP")}. State this kind of sensitivity next to the backcast.`);
    }
  }
  return lines;
}

const KIND_EMPHASIS: Record<OriginBusinessPlanningKind, string> = {
  "marketing-spec": "Shape the answer as a specification: purpose, target, current state and premises, funnel design, channel plan, measures and content plan, KPI definitions, measurement method (fix the MQL/SQL判定条件, the aggregation period, the data source, and one attribution model; include channel identifier naming such as UTM rules), schedule and ownership, risks and alternatives. A reader must be able to execute from it without a follow-up meeting.",
  "funnel-design": "Define every funnel stage by observable entry and exit criteria — especially the MQL and SQL判定条件 — before assigning any rate. Give each stage its own KPI and measurement definition. Rates without a stage definition are meaningless; say so if a stage cannot be defined from what was supplied.",
  "market-competition": "Frame competitors in three classes — direct, indirect, and substitute behaviour — and end with an explicit positioning statement (for whom, against what alternative, on which decisive difference). Every market size or share figure needs a checked source with its date; a figure you cannot source must be labelled as an estimate （推定） or omitted. Never state an unsourced market number as fact.",
  "campaign-plan": "Fix the period, the offer, and the channel mix up front, and tie every measure to the funnel stage it moves. If a budget is given, treat it as a hard constraint and show the split by channel; if none is given, label any cost figure as an assumption. Sequence the measures on a timeline with owners.",
  "promotion-ideas": "Give each idea the same four parts: who it targets, the mechanism, the cost feel against any stated budget, and how its effect will be measured. Rank the ideas by expected effect x certainty / effort and put the ranking first; do not present an unordered idea dump. Respect a stated budget as a hard constraint.",
  "proposal-outline": "Return the outline itself as the deliverable: open with who decides what and by when (the decision-maker framing), then the chapter list; under each chapter state the single claim it must land and the evidence or material needed to support it. Do not write the full proposal body unless asked — the outline plus what each chapter must prove is the sharp deliverable.",
  "marketing-plan": "Cover the full standard structure below; where the request is narrow, keep the structure but compress the parts that do not bind the decision.",
  "sales-analysis": "Shape the answer as a sales analysis and report: the verdict first — whether the goal is reachable on the supplied numbers, with the computed gap — then the KPI tree table built from the system-computed values, the gap levers, forecast vs actual, and next actions. Every figure is user-supplied or system-computed; a figure the request did not supply and the system did not compute is marked 未確定, never silently estimated, and no deal, rate, or pipeline amount may be invented.",
  "outing-plan": "Decide ONE destination and build the whole answer around it — a list of candidates is not a plan. Lay the day out as a timetable with clock times: departure, each drive leg with its distance and duration, breaks, arrival, the stay, meals, the return leg, and the time back home. Keep the figures consistent: the legs add up to the stated total distance and duration, and no total exceeds a limit the plan itself states. Itemise the costs and close them with a total. State what changes because a child is along. Anything the user did not specify that the plan depends on (the budget, the departure time, who drives) is an assumption: label it 仮置き（仮定） where it is used, and never present an inferred personal attribute — an adult's age band, or a family member's role — as fact; use role names （運転担当・予約担当） instead. Close with what still needs confirming （確認事項）, kept separate from what is decided.",
};

// Required parts per kind, in the canon's part vocabulary. These are the
// same parts the fixed briefs score as mustInclude
// (OriginBusinessPlanningBriefs.ts) — but until now they existed only on
// the scoring side and were never injected into the instruction, while the
// instruction itself offered one generic structure for every kind with a
// compression allowance. Measured answers dropped required parts on every
// brief. The lists below are therefore the union of the briefs'
// mustInclude per kind (a unit test pins that equality), and
// buildOriginBusinessPlanningInstruction renders them as a hard checklist.
// "仮置き" is not a section heading: it is the assumption-labelling
// requirement, rendered as its own clause in the checklist line.
export const ORIGIN_BUSINESS_PLANNING_REQUIRED_PARTS: Record<OriginBusinessPlanningKind, readonly string[]> = {
  "marketing-spec": ["目的とゴール", "対象", "提供価値", "施策とチャネル", "数値の逆算", "KPIと計測方法", "リスクと代替案", "次の一手", "仮置き"],
  "funnel-design": ["目的とゴール", "対象", "施策とチャネル", "KPIと計測方法", "リスクと代替案", "次の一手", "仮置き"],
  // §107 DR-P90 (2026-12-07, external design advice A-4): the
  // assumption-labelling part （仮置き） is common to every planning
  // kind — market-competition, promotion-ideas and proposal-outline
  // carried it on neither side until now, which is how the Q3 answer
  // shipped invented premises (a budget, age bands, family roles)
  // with no labelling requirement and no audit signal. The briefs'
  // mustInclude lists carry the same addition, so the union pin
  // still holds.
  "market-competition": ["目的とゴール", "対象", "提供価値", "市場・競合の見立て", "リスクと代替案", "次の一手", "仮置き"],
  "campaign-plan": ["目的とゴール", "対象", "提供価値", "施策とチャネル", "数値の逆算", "KPIと計測方法", "リスクと代替案", "次の一手", "仮置き"],
  "promotion-ideas": ["目的とゴール", "対象", "提供価値", "施策とチャネル", "KPIと計測方法", "リスクと代替案", "次の一手", "仮置き"],
  "proposal-outline": ["目的とゴール", "対象", "提供価値", "リスクと代替案", "次の一手", "仮置き"],
  // No fixed brief covers marketing-plan; it takes the full standard structure.
  "marketing-plan": ["目的とゴール", "対象", "提供価値", "市場・競合の見立て", "施策とチャネル", "数値の逆算", "KPIと計測方法", "リスクと代替案", "次の一手", "仮置き"],
  // Sales analysis (slice 1, 2026-11-30): the part vocabulary of the
  // sales playbook （プログラム §2.2/§2.3). 前提表 is not a part here
  // either — it is rendered by the premise-table line, as for every
  // other kind.
  "sales-analysis": ["結論", "KPIツリー", "ギャップと打ち手", "予測vs実績", "次の一手", "仮置き"],
  // Outing plan (§107 DR-P90, 2026-12-07, external design advice
  // A-5): the deliverable is one decided day, not an outline — one
  // destination, a timetable, an itemised cost, the child-specific
  // considerations, and the still-undecided items kept separate.
  "outing-plan": ["目的地", "行程表", "費用の内訳", "子どもへの配慮", "確認事項", "仮置き"],
};

// Kinds whose deliverable is an execution plan: every measure and next
// action must carry an owner and a deadline (canon candidate axis 17 —
// the axis every measured answer, the external ones included, was weak on,
// because nothing forced it).
const EXECUTION_PLAN_KINDS: ReadonlySet<OriginBusinessPlanningKind> = new Set([
  "marketing-spec",
  "campaign-plan",
  "promotion-ideas",
  "proposal-outline",
  "marketing-plan",
]);

// Exported for the numeric audit gate (OriginBusinessPlanningAudit),
// which checks owner/deadline presence for exactly these kinds. The set
// itself stays defined here so the vocabulary has a single owner.
export const ORIGIN_BUSINESS_PLANNING_EXECUTION_PLAN_KINDS = EXECUTION_PLAN_KINDS;

function formatRequiredPartsLine(kind: OriginBusinessPlanningKind): string {
  const parts = ORIGIN_BUSINESS_PLANNING_REQUIRED_PARTS[kind];
  const sections = parts.filter((part) => part !== "仮置き");
  const assumptionClause = parts.includes("仮置き")
    ? " Labelling every assumed figure 「仮置き（仮定）」 at the point of use is likewise a required part for this kind, not an optional style."
    : "";
  return `- Required parts for this kind — a checklist, not a suggestion: the answer must contain every part below as its own headed section, in this order, under these exact part names: ${sections.join(" / ")}.${assumptionClause} Do not omit, merge, or compress away any listed part; a part with little to say still appears and states in one line why it is small. Parts not listed for this kind are optional.`;
}

// Premise-table structure (external-consult adoption
// EXTERNAL_CONSULT_BUSINESS_ADOPTION_2026-11-17, item 2): the answer opens
// with a table that fixes every figure's provenance before the body uses
// it, and the body may only reference those rows. This is what makes the
// number discipline above checkable — a figure that appears in the body
// without a premise row, or with a different value, is a visible defect —
// and it gives the numeric audit gate a fixed place to find each figure's
// stated basis. The unit rule (one of 円 / 万円 throughout, never 千円)
// removes the unit-mixing and digit-slip class the measurements kept
// hitting (BP-4 currency mixing, 千円/万円 slips).
//
// 2026-11-20 (knowhow 案1・案2 — EXTERNAL_KNOWHOW_BUSINESS_DOCS_2026-11-19
// §3, ICAEW financial-modelling principles 14/15): two further
// disciplines on top of the reference-only body, targeting failure type
// A (formula/value disagreement) and type E (a sensitivity
// recomputation presented under another figure's name, round-5 BP-7).
// 案1: a 計算結果 row's formula takes the premise table's own rows as
// operands, referenced by row name — a figure's current value is never
// embedded as a bare literal, because the value can change while the
// formula must stay true; a value shown beside its row name for
// readability goes in parentheses as an annotation (the shape the
// audit's premise-formula scanner already treats as annotation, and the
// shape the passing BP-1/BP-4 answers use). 案2: every derived figure
// is computed exactly once, in its premise-table row; the 要点 summary,
// the body, and the sensitivity analysis reuse the (指標名, 値) pair by
// reference — never recomputed, never restated with a different value,
// never presented under a different row's name — and a sensitivity
// figure gets its own premise-table row, under a name that states both
// the figure and the varied premise.
const PREMISE_TABLE_LINE =
  "- Answer structure — premise table first: before the first required section, open with a premise table listing every figure the plan uses, one row per figure, under the columns 指標 / 値 / 単位 / 対象期間 / 種別 / 根拠. 種別 is exactly one of 入力事実 (supplied by the user), 仮置き（仮定） (an assumption you are making), 計算結果 (computed from other rows — its 根拠 cell shows the formula, and for a rate the numerator and denominator it divides, e.g. 受注 120件 ÷ 商談 600件), or 未確定 (cannot be fixed from what was supplied — its 値 cell states what is missing instead of a number). After the premise table, the body only references figures that appear in it: introduce no new number in the body, and never restate a figure with a different value from its premise-table row. A 計算結果 row's formula takes the premise table's own rows as its operands, referenced by row name: never embed a figure's current value as a bare literal in a formula, because the value can change while the formula must stay true — a rate the formula uses is itself a premise-table row and is referenced by name (write 商談必要数 ÷ SQL→商談 コンバージョン率, not ÷ 0.5); if you show a row's value beside its name for readability, put it in parentheses as an annotation, e.g. 商談必要数 ÷ SQL→商談 コンバージョン率 (0.5). The only literals a formula may contain are constants that are not figures of the plan (12 months in a year, 100 in a percent conversion). Compute every derived figure exactly once, in its premise-table row; everywhere else — the 要点 summary, the body, the sensitivity analysis — reuse the figure by copying its (指標名, 値) pair from the premise table: never recompute a figure outside its row, and never present one row's value under a different row's name. A sensitivity figure is the same chain recomputed with one premise varied: give it its own premise-table row, under a name that states both the figure and the varied premise (e.g. 必要商談数（成約率半減時）), so a recomputed value can never be read as another stage's count. Amounts use exactly one unit across the whole answer — 円 or 万円, chosen once — and 千円 amounts are never written (rewrite 50千円 as 50,000円, or as 5万円 in the chosen unit).";

// ---------------------------------------------------------------------------
// Sales-analysis instruction block (slice 1, 2026-11-30): the computed
// KPI tree, the provisional grade weights with their ±0.1 sensitivity,
// the stalled deals and the forecast reconciliation, formatted for the
// model to copy verbatim — the same role formatBackcastBlock plays for
// the funnel kinds. Fields the engine could not determine are listed
// as not supplied, so the answer marks them 未確定 instead of
// estimating them.
// ---------------------------------------------------------------------------

const SALES_PARTS_CARRY_LINE =
  "- What the parts must carry: 結論 states the verdict — reachable or not on the supplied numbers — with the size of the computed gap, in its first lines. KPIツリー presents the tree as a table （目標 / 実績 / 達成率 / パイプライン（生） / パイプライン（確度加重） / ギャップ / カバレッジ / ベロシティ / 必要受注数 / 必要商談数） using the system-computed values verbatim; a value the system could not determine is written as 未確定, never replaced by an estimate. ギャップと打ち手 works the four levers — 新規開拓 (new deals), 単価 (deal size), 成約率 (win rate), 既存深耕 (existing accounts) — and states in numbers how much of the gap each lever can close; if the four levers together cannot close the computed gap, say plainly that the gap does not close （埋まらない） and give the remaining size — never raise a rate, invent deals, or shrink the gap on paper. 予測vs実績 compares the supplied forecast and actual (amount, difference rate, and per-deal unit price) when both were supplied; when they were not, the part still appears and states in one line that the forecast/actual pair was not supplied. 次の一手 names concrete actions — stalled deals by name when the system detected them — each as who does what, by when.";

const SALES_VOCABULARY_LINE =
  "- KPI tree vocabulary is fixed: 売上 = 案件数 × 成約率 × 平均単価. Present the tree from the goal down: 目標 → 実績（達成率） → パイプライン（生 / 確度加重） → ギャップ → 必要受注数 → 必要商談数 → カバレッジ → ベロシティ. A rate is always result ÷ input — write the division beside the rate.";

function formatSalesKpiBlock(profile: OriginBusinessPlanningProfile): string[] {
  const bundle = profile.salesAnalysis;
  if (!bundle) return [];
  const { figures, kpi, stalled, reconciliation } = bundle;
  const lines: string[] = [];
  const supplied: string[] = [];
  if (typeof figures.achievedRevenueYen === "number") supplied.push(`achieved revenue ${formatYen(figures.achievedRevenueYen)}`);
  if (figures.deals.length > 0) supplied.push(`${figures.deals.length} deals enumerated in the request`);
  if (typeof figures.averageCycleDays === "number") supplied.push(`average sales cycle ${figures.averageCycleDays} days`);
  if (supplied.length > 0) {
    lines.push(`- User-supplied sales figures (treat as given facts, do not alter them): ${supplied.join("; ")}.`);
  }
  if (kpi.ok === false) {
    lines.push(`- The system's sales KPI engine could not run (reason: ${kpi.reason}) — no revenue goal was supplied in the request. Present no KPI figure as computed: mark the KPI tree's derived figures 未確定 in the premise table, state what is missing, and analyse only what was actually supplied.`);
    return lines;
  }
  const tree = kpi.tree;
  const parts: string[] = [];
  if (tree.achievementRatePercent !== null && tree.achievedRevenueYen !== null) {
    parts.push(`achievement rate ${tree.achievementRatePercent}% (achieved ${formatYen(tree.achievedRevenueYen)} of goal ${formatYen(tree.targetRevenueYen)})`);
  }
  if (!bundle.pipelineUndetermined) {
    parts.push(`pipeline raw ${formatYen(tree.pipelineRawYen)} across ${tree.dealCount} deals`);
    parts.push(`probability-weighted pipeline ${formatYen(tree.pipelineWeightedYen)}`);
    if (tree.gapYen !== null) {
      parts.push(tree.gapYen > 0
        ? `gap ${formatYen(tree.gapYen)} (= goal − achieved − weighted pipeline)`
        : `gap ${formatYen(tree.gapYen)} — the weighted pipeline already covers the goal by ${formatYen(-tree.gapYen)}`);
    }
    if (tree.coverageRaw !== null && tree.coverageWeighted !== null) {
      parts.push(`coverage raw ${Math.round(tree.coverageRaw * 100) / 100} / weighted ${Math.round(tree.coverageWeighted * 100) / 100}`);
    }
    if (tree.requiredAdditionalOrders !== null && tree.averageDealYen !== null) {
      parts.push(`required additional orders ${tree.requiredAdditionalOrders} (at the pipeline average deal size ${formatYen(tree.averageDealYen)})`);
    }
    if (tree.requiredAdditionalMeetings !== null && tree.requiredAdditionalOrders !== null && tree.requiredAdditionalOrders > 0) {
      parts.push(`required meetings ${tree.requiredAdditionalMeetings} at the supplied win rate`);
    }
    if (tree.velocityYenPerDay !== null) {
      parts.push(`velocity ${formatYen(tree.velocityYenPerDay)} per day (weighted pipeline ÷ average cycle)`);
    }
  }
  lines.push(`- Deterministic sales KPI computation by the system (use these exact figures; do not recompute, round differently, or substitute your own arithmetic): ${parts.join("; ")}.`);
  if (bundle.pipelineUndetermined) {
    lines.push(`- The request names deal figures (grades/deal amounts) that the system could not read deterministically, so the probability-weighted pipeline, the gap, and the required orders/meetings are 未確定 — do not compute them from the raw text, do not substitute your own grade weights, and do not present the pipeline as 0. State the pipeline as 未確定, analyse only the goal and the achieved revenue, and ask the user to list the deals one per line with grade and amount.`);
  }
  if (tree.unweightedDealCount > 0) {
    lines.push(`- ${tree.unweightedDealCount} of the enumerated deals carry no probability, grade, or stage in the request, so they count in the raw pipeline but contribute 0 to the weighted pipeline. Say so next to the weighted figure instead of silently dropping them.`);
  }
  if (tree.gradeWeightsProvisional && tree.gradeSensitivity) {
    const s = tree.gradeSensitivity;
    const gapNote = s.gapYenAtMinus !== null && s.gapYenAtPlus !== null
      ? `, and the gap moves from ${formatYen(s.gapYenAtMinus)} to ${formatYen(s.gapYenAtPlus)}`
      : "";
    lines.push(`- Grade weights are PROVISIONAL placeholders (仮置き): A = ${SALES_GRADE_WEIGHTS_PROVISIONAL.A}, B = ${SALES_GRADE_WEIGHTS_PROVISIONAL.B}, C = ${SALES_GRADE_WEIGHTS_PROVISIONAL.C}. Label them 「仮置き（仮定）」 at the point of use, and state the ±0.1 sensitivity next to the weighted pipeline: with every grade weight 0.1 lower the weighted pipeline is ${formatYen(s.weightedYenAtMinus)}, with every grade weight 0.1 higher it is ${formatYen(s.weightedYenAtPlus)}${gapNote}.`);
  }
  const undetermined: string[] = [];
  if (bundle.pipelineUndetermined) undetermined.push("the probability-weighted pipeline, the gap, and the required additional orders/meetings (the request names deal figures the system could not read deterministically)");
  if (tree.achievementRatePercent === null) undetermined.push("achieved revenue (so the achievement rate, the gap, and coverage are undetermined)");
  if (tree.requiredAdditionalOrders === null && tree.gapYen !== null && tree.gapYen > 0) undetermined.push("the required additional orders (no average deal size can be derived from the request)");
  if (tree.requiredAdditionalMeetings === null && tree.requiredAdditionalOrders !== null && tree.requiredAdditionalOrders > 0) undetermined.push("the required meetings (no win rate was supplied)");
  if (tree.velocityYenPerDay === null) undetermined.push("velocity (no average sales cycle was supplied)");
  if (undetermined.length > 0) {
    lines.push(`- Not supplied in the request: ${undetermined.join("; ")}. Mark these 未確定 in the premise table; do not estimate them.`);
  }
  if (stalled && stalled.stalled.length > 0) {
    const names = stalled.stalled.map((deal) => `${deal.name ?? deal.id} (${deal.daysSinceActivity} days without activity)`).join(", ");
    const basis = stalled.thresholdBasis === "fallback-45-days"
      ? "the provisional 45-day fallback, because no average cycle was supplied — label the threshold 仮置き"
      : "average cycle × 1.5";
    lines.push(`- Stalled deals detected by the system (no activity beyond the threshold of ${stalled.thresholdDays} days = ${basis}): ${names}. Name them in 次の一手, each with a concrete revival or close-out action.`);
  }
  if (reconciliation?.ok) {
    const r = reconciliation.reconciliation;
    const unitNote = r.unitDiffYen !== null && r.forecastUnitYen !== null && r.actualUnitYen !== null
      ? `; per-deal unit price forecast ${formatYen(r.forecastUnitYen)} vs actual ${formatYen(r.actualUnitYen)} (difference ${formatYen(r.unitDiffYen)})`
      : "";
    lines.push(`- Forecast vs actual, computed by the system: forecast ${formatYen(r.forecastYen)}, actual ${formatYen(r.actualYen)}, difference ${formatYen(r.diffYen)}${r.diffPercent !== null ? ` (${r.diffPercent}%)` : ""}${unitNote}. Use these exact figures in 予測vs実績.`);
  }
  return lines;
}

export function buildOriginBusinessPlanningInstruction(
  profile: OriginBusinessPlanningProfile,
  now: Date = new Date(),
  options?: { forDeck?: boolean },
): string {
  // Deck variant (DOCUMENT_WAVE2 §4 unit 1, S-5 countermeasure): when the
  // answer is a proposal-deck draft, the deck skeleton instruction owns
  // the document structure. The planning instruction's structural demands
  // — premise-table-first, the fixed required parts under their exact
  // names and order, what each part must carry, the fixed funnel
  // presentation, ownership/deadline mandates, the KPI classes and the
  // closing-section shape — competed head-on with that skeleton in the
  // 2026-11-25 remeasurement (S-5 answered in the planning form and no
  // deck could be assembled). The deck variant therefore keeps ONLY the
  // number discipline: the number-discipline and number-sanity hard
  // rules, the supplied figures / deterministic backcast, and the
  // calendar anchor. Every non-deck call keeps the full instruction
  // byte-identical.
  const forDeck = options?.forDeck === true;
  return [
    "Business planning & marketing protocol (a planning/marketing request was detected; apply this playbook):",
    ...(forDeck ? [] : [
      `- Request kind: ${profile.kind}. ${KIND_EMPHASIS[profile.kind]}`,
      formatRequiredPartsLine(profile.kind),
      PREMISE_TABLE_LINE,
      ...(profile.kind === "sales-analysis" ? [
        SALES_PARTS_CARRY_LINE,
        SALES_VOCABULARY_LINE,
      ] : profile.kind === "outing-plan" ? [
        "- What the parts must carry: 目的地 names the single chosen destination and why it was chosen (one line on why each alternative was not chosen). 行程表 is a timetable — every row carries a clock time: departure, each drive leg with its distance and duration, breaks, arrival, the stay, meals, the return leg, home arrival. 費用の内訳 itemises every cost and ends with the total. 子どもへの配慮 states what changes because a child is along (break cadence, facilities, what to bring). 確認事項 lists only what is not yet decided or needs checking, kept separate from the decided plan.",
      ] : [
        "- What the parts must carry: 目的とゴール states the higher purpose behind the request in one line (if you inferred it, say it is your reading) and the goal in SMART form. 対象 defines who it is for — the ICP or persona by their problem and decision conditions, not demographics alone. 提供価値 states the value against that problem and the decisive difference from alternatives. 市場・競合の見立て rests on sourced facts and labels estimates as estimates. 施策とチャネル ties every measure to the funnel stage it moves.",
        "- Funnel vocabulary is fixed: リーチ -> リード -> MQL -> SQL -> 商談 -> 受注. Show the backcast from the goal backwards: goal -> required orders -> meetings -> SQL -> MQL -> leads -> reach, with the conversion rate written next to the stage it produces.",
      ]),
    ]),
    "- Number discipline (hard rule): every number in the plan is user-supplied, computed from user-supplied numbers by arithmetic you show, or an assumption. An assumed rate, price, or volume must be visibly labelled 「仮置き（仮定）」 at the point of use, with a note that it will be calibrated once actual results exist. Never fill a missing figure with a plausible-looking number presented as fact, and never raise a rate to make the plan appear to reach the goal — if the numbers do not close the gap, say plainly that they do not close it and show the size of the remaining gap.",
    "- Number sanity (hard rules, check before finishing): (a) A conversion rate is always result ÷ input — 成約率 = 受注数 ÷ 商談数, 商談化率 = 商談数 ÷ リード数 — never the inverse; whenever you state a rate, write the division it comes from next to it so the direction can be checked. (b) A figure presented with a formula — a market size built as 対象数 × 比率 × 単価 × 期間, a revenue forecast built from a unit price and a customer count — must equal the value that formula produces; recompute it before writing, and never let a forecast table drift away from the price model stated in the same answer. (c) Never present a statistic as fact dressed as 「業界平均」「調査によると」「統計によると」, or with an institution's name attached, when you cannot actually source it; an unsourced benchmark figure may appear only labelled 「仮置き（仮定）」. (d) The same quantity must carry the same value everywhere it appears — summary, tables, and body must agree; if two numbers for the same thing disagree, fix the inconsistency instead of shipping both.",
    ...(forDeck ? [] : [
      // §107 DR-P90 (2026-12-07, external design advice A-4): the
      // premise discipline common to every planning kind. The
      // request's own conditions are facts of the request; a
      // condition the plan supplies itself is an assumption and is
      // labelled where it is used — and a personal attribute is
      // never invented into either class.
      "- Premises the user did not state: distinguish the conditions the request itself supplied from the ones you are supplementing. A supplemented condition the plan depends on (a budget, a headcount, a schedule, a distance) is presented as a labelled assumption 「仮置き（仮定）」 at the point of use, with its value, why it was chosen, and what changes if it is wrong — never as a fact of the request. Never present an inferred personal attribute as fact: a person's age band, or who in a family drives or pays, is not yours to assign — use role names （運転担当・予約担当） unless the user named the person.",
      ...(EXECUTION_PLAN_KINDS.has(profile.kind) ? ["- Ownership and deadlines (required for this kind): every measure and every next action must name its 担当 (a role name is enough — e.g. マーケティング担当, 営業責任者, 経営者) and its 期限 as a calendar date or a relative deadline (e.g. 「2週間以内」「初月末まで」「3ヶ月目の第2週」). A measure or action without an owner and a deadline does not count as part of the plan."] : []),
      ...(profile.kind === "outing-plan" ? [
        "- If a limit the plan itself states (distance, time, or budget) cannot be met by the chosen destination, say so plainly and either choose a destination that fits or show the size of the excess — never quietly exceed a limit the plan states.",
        "- Keep the timetable the centre of the answer: every other part exists to make the day executable exactly as written.",
      ] : [
        "- KPIs come in three classes — result （結果）, process （過程）, efficiency （効率） — and a vanity metric (raw PV, follower counts, impressions alone) is never the primary KPI. Fix the measurement definitions (what counts as an MQL/SQL, the period, the source of the count) inside the plan, not later.",
        "- Beyond-the-request actions, within the plan only: (1) fill missing premises as explicit assumptions — ask at most one short question, and only when the answer would materially change the plan; otherwise proceed with a one-line stated premise. (2) Design to the higher purpose behind the request, but do not add deliverable types the user did not ask for. (3) Close with the separate final section （次の一手 / リスク / 代替案）: next actions named as who does what, by when, and how many; risks as the condition that breaks a premise and its impact; alternatives as the switch if a premise breaks, with sensitivity where you can give it. (4) If the conversation or the provided context contains relevant past plans or data, propose combining them — as a proposal only; never write as if past data exists when none was provided.",
        "- Keep the added sections smaller than the body of the plan. The plan itself, at decision-ready specificity, is the deliverable.",
      ]),
    ]),
    ...formatBackcastBlock(profile),
    ...formatSalesKpiBlock(profile),
    // Calendar anchor last (adoption item 1): the precomputed JST date
    // table sits at the end of the planning instruction — the position
    // closest to the user's request — so dates are copied from it rather
    // than computed by the model.
    buildOriginBusinessCalendarAnchor(now),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Route-3 (Groq) compact form of the playbook above.
//
// The full instruction runs 4,400–5,400 characters — more than the entire
// route-3 compact instruction (2,000–5,600 characters, pinned by test) —
// and the chat routers used to hand route 3 the compact substitute with
// no per-request addition at all. Route 3 is the last-resort route, but
// it is also the route that actually serves whenever route 2 fails or
// times out: in the 2026-11-16 round-2 production measurement it served
// all seven planning briefs, so the model never saw the mandatory parts
// of the playbook — no required-parts checklist, no number discipline,
// no owner/deadline mandate, no deterministic backcast — and every
// answer dropped required parts and every owner/deadline (adjudication:
// business-planning-measurement-2026-11-16-r2). This builder carries
// exactly that mandatory core, compressed, for the routers to append to
// the route-3 substitute when a planning kind is detected. The
// quality-shaping prose of the full instruction (kind emphasis, what
// each part must carry, KPI classes) stays exclusive to routes 1–2;
// what is not negotiable — the parts themselves, assumption labelling,
// number integrity, ownership and deadlines, and the system-computed
// figures — is all here, in well under a third of the full length.
//
// The premise table and the calendar anchor (external-consult adoption
// 2026-11-17, items 1-2) were initially NOT carried here: the route-3
// addendum was pinned to at most 1,700 characters by the route's token
// budget (originChatResponsePolicy.test.ts), and the compact text for
// the largest fixed brief already ran to 1,668 characters, so neither
// block fit without raising the pinned budget. The 2026-11-18 diagnosis
// (BUSINESS_ANCHOR_DIAGNOSIS_2026-11-18) showed what that omission cost:
// route 3 served 14/14 measured briefs across rounds 3-4, so the premise
// table appeared in 0/7 answers and BP-2 shipped ten past dates as
// future deadlines — the anchor's target defect recurring on the one
// route the anchor never reached, where the model was not even told
// today's date. The compact builder therefore now carries all three in
// compressed form: the premise table as one line (287 characters
// measured), the current-date line (88), and the calendar anchor in its
// compact one-line form (255; OriginBusinessCalendarAnchor.ts) — 633
// characters added, taking the largest brief (BP-7) to 2,301 characters
// and the combined route-3 payload to 5,275 (estimated 2,678 input
// tokens at the gate's characters/2, against the 8,000 tokens/minute
// Groq ceiling). The budget pins in the tests were raised on exactly
// that measured basis, and only that far.
//
// 2026-11-20 (knowhow 案1・案2, same adoption as PREMISE_TABLE_LINE):
// the Numbers line below also carries the two disciplines in compressed
// form — formulas name rows, not numbers; compute once, then cite by
// name — recovered against small compressions of the same line ("use
// only user-supplied figures, arithmetic you show from them" → "use
// user-supplied figures, shown arithmetic from them"). Measured after
// the change, the largest brief (BP-7) stays inside the existing 2,400
// pin, so no budget pin moved.
// ---------------------------------------------------------------------------

// Compressed premise-table line for route 3: the same contract as
// PREMISE_TABLE_LINE — provenance classes, formula-bearing basis column,
// body reference-only, one money unit, no 千円 — in a third of the
// characters. The wording is pinned by test at at most 300 characters.
const GROQ_PREMISE_TABLE_LINE =
  "- Premise table first: open with a table of every figure used — columns 指標 / 値 / 単位 / 対象期間 / 種別 / 根拠. 種別： 入力事実, 仮置き（仮定）, 計算結果 (根拠 = formula; a rate shows numerator ÷ denominator), 未確定 (値 = what is missing). The body uses only these figures, unchanged. One money unit — 円 or 万円； never 千円.";

function formatGroqBackcastLines(profile: OriginBusinessPlanningProfile): string[] {
  const { figures, backcast } = profile;
  const lines: string[] = [];
  const supplied = suppliedFigureParts(figures);
  if (supplied.length > 0) {
    lines.push(`- User-supplied figures (given facts; do not alter them): ${supplied.join("; ")}.`);
  }
  if (backcast) {
    const chain = backcast.stages
      .map((stage) => `${STAGE_LABEL_JA[stage.stage]} ${stage.count.toLocaleString("ja-JP")}件`)
      .join(" <- ");
    const sensitivity = backcast.sensitivity
      ? ` Sensitivity: with every rate halved, the required ${STAGE_LABEL_JA[backcast.sensitivity.stage]} rises from ${backcast.sensitivity.baseCount.toLocaleString("ja-JP")} to ${backcast.sensitivity.halvedRateCount.toLocaleString("ja-JP")} — state this beside the backcast.`
      : "";
    lines.push(`- System-computed backcast — use these exact counts; do not recompute or round differently: ${chain}.${sensitivity}`);
  }
  return lines;
}

// Compact sales lines for route 3: the computed tree and the
// provisional-weight sensitivity, compressed like the backcast lines.
function formatGroqSalesLines(profile: OriginBusinessPlanningProfile): string[] {
  const bundle = profile.salesAnalysis;
  if (!bundle) return [];
  const { figures, kpi, stalled } = bundle;
  const lines: string[] = [];
  const supplied: string[] = [];
  if (typeof figures.achievedRevenueYen === "number") supplied.push(`achieved revenue ${formatYen(figures.achievedRevenueYen)}`);
  if (figures.deals.length > 0) supplied.push(`${figures.deals.length} deals enumerated`);
  if (typeof figures.averageCycleDays === "number") supplied.push(`average cycle ${figures.averageCycleDays} days`);
  if (supplied.length > 0) lines.push(`- User-supplied sales figures (given facts; do not alter them): ${supplied.join("; ")}.`);
  if (kpi.ok === false) {
    lines.push(`- The sales KPI engine could not run (reason: ${kpi.reason}) — no revenue goal was supplied. Present no KPI figure as computed; mark derived figures 未確定 and state what is missing.`);
    return lines;
  }
  const tree = kpi.tree;
  const parts: string[] = [];
  if (tree.achievementRatePercent !== null) parts.push(`achievement rate ${tree.achievementRatePercent}%`);
  if (!bundle.pipelineUndetermined) {
    parts.push(`pipeline raw ${formatYen(tree.pipelineRawYen)}`);
    parts.push(`weighted pipeline ${formatYen(tree.pipelineWeightedYen)}`);
    if (tree.gapYen !== null) parts.push(`gap ${formatYen(tree.gapYen)}`);
    if (tree.requiredAdditionalOrders !== null) parts.push(`required additional orders ${tree.requiredAdditionalOrders}`);
    if (tree.requiredAdditionalMeetings !== null && tree.requiredAdditionalOrders !== null && tree.requiredAdditionalOrders > 0) parts.push(`required meetings ${tree.requiredAdditionalMeetings}`);
  }
  lines.push(`- System-computed sales KPI tree — use these exact figures; do not recompute or round differently: ${parts.join("; ")}.`);
  if (bundle.pipelineUndetermined) {
    lines.push(`- The request names deal figures the system could not read deterministically: pipeline, gap, and required orders/meetings are 未確定 — do not compute them from the raw text or substitute your own weights. Ask the user to list the deals one per line with grade and amount.`);
  }
  if (tree.gradeWeightsProvisional && tree.gradeSensitivity) {
    lines.push(`- Grade weights are PROVISIONAL (仮置き): A = ${SALES_GRADE_WEIGHTS_PROVISIONAL.A}, B = ${SALES_GRADE_WEIGHTS_PROVISIONAL.B}, C = ${SALES_GRADE_WEIGHTS_PROVISIONAL.C}; label them 「仮置き（仮定）」 and state the ±0.1 sensitivity (weighted pipeline ${formatYen(tree.gradeSensitivity.weightedYenAtMinus)} to ${formatYen(tree.gradeSensitivity.weightedYenAtPlus)}).`);
  }
  if (stalled && stalled.stalled.length > 0) {
    const names = stalled.stalled.map((deal) => `${deal.name ?? deal.id} (${deal.daysSinceActivity} days)`).join(", ");
    lines.push(`- Stalled deals (threshold ${stalled.thresholdDays} days${stalled.thresholdBasis === "fallback-45-days" ? ", provisional fallback — label 仮置き" : " = cycle × 1.5"}): ${names}. Name them in 次の一手.`);
  }
  return lines;
}

export function buildOriginGroqBusinessPlanningInstruction(
  profile: OriginBusinessPlanningProfile,
  now: Date = new Date(),
  options?: { forDeck?: boolean },
): string {
  const parts = ORIGIN_BUSINESS_PLANNING_REQUIRED_PARTS[profile.kind];
  const sections = parts.filter((part) => part !== "仮置き");
  const assumptionClause = parts.includes("仮置き")
    ? " Labelling every assumed figure 「仮置き（仮定）」 at the point of use is also a required part."
    : "";
  // One anchor computation feeds both date blocks, so the current-date
  // line and the calendar table always state the same base date.
  const anchor = computeOriginBusinessCalendarAnchor(now);
  // Deck variant (DOCUMENT_WAVE2 §4 unit 1): same rule as the full
  // builder — for a proposal-deck draft the skeleton instruction owns
  // the structure, so the required-parts mandate, the premise-table
  // line, the fixed funnel order and the ownership mandate are dropped
  // and only the number discipline (the Numbers line, the supplied
  // figures / backcast and the date blocks) remains. Non-deck calls are
  // byte-identical to before.
  const forDeck = options?.forDeck === true;
  return [
    `Business planning rules for this request (kind: ${profile.kind}) — mandatory, not optional structure advice:`,
    ...(forDeck ? [] : [
      `- Required parts: include EVERY part below as its own headed section, in this order, under these exact names: ${sections.join(" / ")}. Never omit or merge a part; a part with little to say still appears, with one line saying why it is small.${assumptionClause}`,
      GROQ_PREMISE_TABLE_LINE,
    ]),
    "- Numbers: use user-supplied figures, shown arithmetic from them, or assumptions labelled 「仮置き（仮定）」. A rate is result ÷ input — write the division beside the rate. A figure presented with a formula must equal that formula's result, and the same quantity must carry the same value in the summary, tables, and body. Formulas name rows, not numbers; compute once, then cite by name — never recompute or relabel. Never state an unsourced market size, competitor fact, or statistic as fact; label estimates as estimates （推定）.",
    ...(forDeck ? [] : [
      ...(profile.kind === "sales-analysis" ? [
        "- KPI tree order is fixed: 目標 → 実績（達成率） → パイプライン（生 / 確度加重） → ギャップ → 必要受注数 → 必要商談数 → カバレッジ → ベロシティ. A rate is result ÷ input — write the division beside it. In ギャップと打ち手, work the four levers （新規開拓 / 単価 / 成約率 / 既存深耕）; if they cannot close the computed gap, say plainly that it does not close （埋まらない） with the remaining size.",
      ] : profile.kind === "outing-plan" ? [
        "- Itinerary: pick ONE destination (with the reason it was chosen). Give the day as a timetable with clock times — departure, drive legs (distance + duration), breaks, arrival, stay, meals, return, home. The legs must add up to the stated total and stay within any distance limit the plan states. Itemise the costs with a total. Label every supplemented condition 仮置き（仮定）; never state an inferred age or family role as fact — use role names （運転担当）.",
      ] : [
        "- Funnel order is fixed: リーチ → リード → MQL → SQL → 商談 → 受注. Show the backcast from the goal backwards, with the conversion rate beside the stage it produces.",
      ]),
      ...(EXECUTION_PLAN_KINDS.has(profile.kind) ? ["- Ownership and deadlines: every measure and every next action must name its 担当 (a role name is enough) and its 期限 (a calendar date or a relative deadline such as 「2週間以内」). A measure or action without both does not count as part of the plan."] : []),
    ]),
    ...formatGroqBackcastLines(profile),
    ...formatGroqSalesLines(profile),
    // Date blocks last, mirroring the full instruction's recency
    // position for the anchor: the current-date line, then the compact
    // calendar anchor the answer's dates are copied from.
    formatOriginBusinessCurrentDateInstruction(anchor),
    formatOriginBusinessCalendarAnchorCompact(anchor),
  ].join("\n");
}
