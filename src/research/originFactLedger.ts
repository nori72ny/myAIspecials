/**
 * The fact ledger (register §62, plan FACT_LEDGER_PLAN_2026-12-03):
 * the deterministic record of what the retrieved evidence actually
 * states, built from the value extraction's candidates and the
 * vote's groups — never from model output.
 *
 * L0 (this module's first stage) generates the records and observes
 * them only: the builder is pure, the observation is counts and a
 * breakdown, and nothing in the answer path reads the records yet.
 * Later stages use them (L1: information status and role; L2:
 * vote arbitration through the ledger; L3: claim-to-fact
 * correspondence; L4: deterministic completion; L5: name facts).
 *
 * L1 (2026-12-03) populated the statement attributes from the
 * extraction: informationStatus (forecast / published / unknown,
 * with the §58 scheduled-publication fix in the classifier),
 * the statement's meaning (decision / background), the source's
 * material role (§54), the lead-sentence role rule, and the
 * packet sentence index in statementId.
 *
 * The remaining deliberate limits:
 * - timeAttribute is stamped from the question's classification
 *   when the caller supplies it (slice (b), register §64: the
 *   classifier's T1–T5); callers that do not supply it keep
 *   "unknown".
 * - verification is derived from the vote's groups only (a winner
 *   stated by two or more independent domains is "supported", a
 *   single-domain winner is "unverified", a losing group's value
 *   is "contested"). That is agreement, not independent
 *   correspondence checking — L3 replaces it.
 */
import type {
  RecoveryAnswerType,
  RecoveryCandidateValue,
  RecoveryValueVote,
} from "./groundedResearchValueExtraction.js";

export type OriginFactInformationStatus =
  | "forecast"
  | "estimate"
  | "preliminary"
  | "published"
  | "revised"
  | "confirmed"
  | "unknown";

export type OriginFactTimeAttribute = "T1" | "T2" | "T3" | "T4" | "T5" | "unknown";

export type OriginFactRole = "headline" | "component" | "reference" | "unknown";

export type OriginFactKind = "scalar" | "entity-name" | "date" | "statement";

export type OriginFactVerification = "supported" | "contested" | "unverified";

export type OriginFactStatementMeaning = "decision" | "background" | "unknown";

export type OriginFactSourceRole = "decision-release" | "briefing" | "major-report" | "minutes-archive" | "index-page" | "unknown";

export interface OriginFactRecord {
  factId: string;
  kind: OriginFactKind;
  /** Canonical form used for cross-source agreement. */
  value: string;
  /** The value as written in the source. */
  displayValue: string;
  unit?: string;
  /** The reference period the value belongs to (edition label or stated date). */
  period?: string;
  informationStatus: OriginFactInformationStatus;
  timeAttribute: OriginFactTimeAttribute;
  role: OriginFactRole;
  /** What the statement does with the value (L1). */
  meaning: OriginFactStatementMeaning;
  /** The source's material role (§54, L1). */
  sourceRole: OriginFactSourceRole;
  /** The source's authority tier (L2: the arbitration reads it). */
  authorityTier: RecoveryCandidateValue["authorityTier"];
  /**
   * The applicability scope the source's statement attaches to
   * this value (§68(b)): present when the stating sentence limits
   * the value to a cohort or case. A claim presenting the value
   * without the scope is the RM-3 shape.
   */
  scope?: string;
  sourceId: string;
  statementId: string;
  verification: OriginFactVerification;
}

export interface OriginFactLedgerObservation {
  recordCount: number;
  byKind: Readonly<Record<string, number>>;
  byRole: Readonly<Record<string, number>>;
  byVerification: Readonly<Record<string, number>>;
  byStatus: Readonly<Record<string, number>>;
  byMeaning: Readonly<Record<string, number>>;
  byTimeAttribute: Readonly<Record<string, number>>;
  /** Records carrying role "headline". */
  headlineRecordCount: number;
  /** Distinct sources that carry at least one headline record. */
  sourcesWithHeadline: number;
  /** Records whose value carries an applicability scope (§68(b)). */
  scopedRecordCount: number;
}

function factKindOf(type: RecoveryAnswerType): OriginFactKind {
  switch (type) {
    case "rate_percent":
    case "price_money":
    case "count_people":
    case "count_seats":
    case "age":
      return "scalar";
    case "date":
      return "date";
    case "person_name":
    case "team_name":
      return "entity-name";
    default:
      return "statement";
  }
}

/** Deterministic short hash (djb2, hex) for stable fact/statement ids. */
function shortHash(text: string): string {
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function groupKeyOfValue(normalizedValue: string, unit: string | undefined): string {
  return `${normalizedValue}\u0000${unit ?? ""}`;
}

/**
 * Build the ledger's records from the extraction's candidates and
 * the vote's groups. Pure and deterministic: the same candidates
 * and vote always build the same records.
 *
 * Role rule (L1): a title-only occurrence is a "reference" (the
 * value is named in the title, not stated as the page's finding);
 * a value stated as a component of a larger figure is a
 * "component"; a value in the source's lead excerpt sentence is
 * that source's "headline"; every other value is a "component".
 */
export function buildOriginFactRecords(
  candidates: readonly RecoveryCandidateValue[],
  vote: RecoveryValueVote | null,
  options?: { timeAttribute?: OriginFactTimeAttribute },
): OriginFactRecord[] {
  const winningKey = vote ? groupKeyOfValue(vote.normalizedValue, vote.unit) : null;
  const winningDomains = new Set(vote?.domains ?? []);
  // A title-only occurrence of a value the same source also states
  // in its excerpt is the same statement named twice (the title
  // names it, the excerpt states it): fold it into the excerpt
  // occurrence so the ledger holds one record per statement.
  const excerptKeys = new Set(
    candidates
      .filter((candidate) => !candidate.inTitleOnly)
      .map((candidate) => `${candidate.sourceIndex}\u0000${groupKeyOfValue(candidate.normalizedValue, candidate.unit)}`),
  );
  const deduped = candidates.filter(
    (candidate) =>
      !candidate.inTitleOnly ||
      !excerptKeys.has(`${candidate.sourceIndex}\u0000${groupKeyOfValue(candidate.normalizedValue, candidate.unit)}`),
  );
  return deduped.map((candidate) => {
    const key = groupKeyOfValue(candidate.normalizedValue, candidate.unit);
    const isWinner = winningKey !== null && key === winningKey;
    const verification: OriginFactVerification = !isWinner
      ? "contested"
      : winningDomains.size >= 2
        ? "supported"
        : "unverified";
    const role: OriginFactRole = candidate.inTitleOnly
      ? "reference"
      : candidate.isComponentValue
        ? "component"
        : candidate.inLeadSentence
          ? "headline"
          : "component";
    return {
      factId: `fact-${candidate.sourceIndex}-${shortHash(`${candidate.normalizedValue}\u0000${candidate.unit ?? ""}`)}`,
      kind: factKindOf(candidate.type),
      value: candidate.normalizedValue,
      displayValue: candidate.displayValue,
      ...(candidate.unit ? { unit: candidate.unit } : {}),
      ...(candidate.editionLabel ?? candidate.statedDate
        ? { period: candidate.editionLabel ?? candidate.statedDate }
        : {}),
      informationStatus: candidate.statementStatus ?? "unknown",
      // Slice (b) classifies the time attribute; the field is
      // present from L0 so the shape does not change when it lands.
      timeAttribute: options?.timeAttribute ?? "unknown",
      role,
      meaning: candidate.statementMeaning ?? "unknown",
      sourceRole: candidate.sourceRole ?? "unknown",
      authorityTier: candidate.authorityTier,
      ...(candidate.statementScope ? { scope: candidate.statementScope } : {}),
      sourceId: `src-${candidate.sourceIndex}:${candidate.domain}`,
      statementId: candidate.packetSentenceIndex !== undefined
        ? `stmt-${candidate.sourceIndex}-${candidate.packetSentenceIndex}`
        : `stmt-${candidate.sourceIndex}-${shortHash(candidate.displayValue)}`,
      verification,
    };
  });
}

function tally(records: readonly OriginFactRecord[], pick: (record: OriginFactRecord) => string): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const record of records) {
    const key = pick(record);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

/** The observation L0 records in routing: counts and a breakdown only. */
export function summarizeOriginFactRecords(
  records: readonly OriginFactRecord[],
): OriginFactLedgerObservation {
  const headlineRecords = records.filter((record) => record.role === "headline");
  return {
    recordCount: records.length,
    byKind: tally(records, (record) => record.kind),
    byRole: tally(records, (record) => record.role),
    byVerification: tally(records, (record) => record.verification),
    byStatus: tally(records, (record) => record.informationStatus),
    byMeaning: tally(records, (record) => record.meaning),
    byTimeAttribute: tally(records, (record) => record.timeAttribute),
    headlineRecordCount: headlineRecords.length,
    sourcesWithHeadline: new Set(headlineRecords.map((record) => record.sourceId)).size,
    scopedRecordCount: records.filter((record) => record.scope !== undefined).length,
  };
}
