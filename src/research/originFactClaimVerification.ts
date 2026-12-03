import {
  extractRecoveryValues,
  type RecoveryValueSourceInput,
} from "./groundedResearchValueExtraction.js";
import { buildOriginFactRecords, type OriginFactRecord } from "./originFactLedger.js";

/**
 * Fact-ledger L3: claim → fact correspondence verification.
 *
 * The synthesis adoption gate validates citation STRUCTURE (every
 * unit cited, every cited source real, no number that no cited
 * excerpt supports anywhere in the pool). This module is the
 * independent source-verification step §55 separates from display
 * formatting: for each value a delivered answer states, it asks
 * whether the fact records of the sources THE CLAIM CITES back
 * that value — the cited source stating the value, with a status
 * that lets it be presented as published. Three failure kinds,
 * mirroring §55's three separate checks (the value exists / the
 * source exists / the source supports the value):
 *
 * - "unsupported": no cited source's records state the value.
 *   Citation drift — the value lives in another source, or in
 *   none — is this shape (the SP-F4 type: a correct-looking
 *   value bound to a provenance that does not state it).
 * - "forecast-as-published": the cited sources state the value
 *   only in forecast statements, while the claim presents it as
 *   a published fact (§66's final-answer status check).
 * - "evidence-empty": every cited source carries no evidence
 *   text at all, so the claim's "sourced" appearance is empty
 *   (§55's generalized rule: an answer whose evidence text is
 *   empty does not pass as a sourced answer).
 *
 * A value backed only by component records (stated as a part of
 * a larger figure) counts as supported but is tallied separately
 * (componentBackedCount) — observation, not a failure, in this
 * stage.
 *
 * Shadow in this stage: the report is computed and recorded; the
 * delivered text is never changed by it. Enforcement, from the
 * statistical types outward, waits on the measured false-positive
 * rate (the plan's L3 rule). Values are verified for the
 * question's answer type only — the same typing the extraction
 * and the vote use; a claim stating a value of another type is
 * outside this stage's scope. Claims phrased as forecasts are not
 * presented as facts and are not checked.
 */

export type OriginClaimVerificationFindingKind =
  | "unsupported"
  | "forecast-as-published"
  | "evidence-empty";

export interface OriginClaimVerificationFinding {
  kind: OriginClaimVerificationFindingKind;
  /** The claim's value, as normalized by the extraction. */
  value: string;
  unit?: string;
  /** 0-based indexes of the sources the claim cites. */
  citedSourceIndexes: readonly number[];
}

export interface OriginFactClaimVerificationReport {
  /** Claim values that carried at least one citation and were checked. */
  claimsChecked: number;
  /** Checked values backed by a cited source's records. */
  supportedCount: number;
  /** Supported values backed only by component records. */
  componentBackedCount: number;
  findings: readonly OriginClaimVerificationFinding[];
  verdict: "pass" | "fail";
}

const CITATION_PATTERN = /\[S(\d+)\]\([^)]*\)/g;
const CITATION_TOKEN = /\[S\d+\]\([^)]*\)/g;

function groupKeyOf(value: string, unit: string | undefined): string {
  return `${value}\u0000${unit ?? ""}`;
}

function sourceHasEvidenceText(source: RecoveryValueSourceInput): boolean {
  return (
    (source.excerpt ?? source.body ?? "").trim() !== "" ||
    (source.title ?? "").trim() !== ""
  );
}

/**
 * The answer's claim units. The synthesis places a unit's
 * citations AFTER its sentence-ending punctuation ("…でした。
 * [S1](url)"), so a unit is a sentence plus the citation tokens
 * that trail it — splitting naively on the punctuation would
 * strand the citations in the next fragment, bound to nothing.
 */
function claimUnitsOf(answerText: string): { text: string; citedSourceIndexes: number[] }[] {
  const units: { text: string; citedSourceIndexes: number[] }[] = [];
  for (const line of answerText.split(/\n+/)) {
    const chunks = line.match(/[^。！？!?]+[。！？!?]?(?:\s*\[S\d+\]\([^)]*\))*/g) ?? [];
    for (const chunk of chunks) {
      const trimmed = chunk.trim();
      if (!trimmed) continue;
      const citedSourceIndexes = [...trimmed.matchAll(CITATION_PATTERN)].map(
        (match) => Number(match[1]) - 1,
      );
      units.push({ text: trimmed, citedSourceIndexes });
    }
  }
  return units;
}

export function verifyOriginAnswerClaimsAgainstFacts(input: {
  answerText: string;
  sources: readonly RecoveryValueSourceInput[];
  question: string;
}): OriginFactClaimVerificationReport {
  const records = buildOriginFactRecords(
    extractRecoveryValues(input.sources, input.question, { includeForecast: true }),
    null,
  );
  const recordsBySource = new Map<number, OriginFactRecord[]>();
  for (const record of records) {
    const sourceIndex = Number(record.sourceId.slice(4, record.sourceId.indexOf(":")));
    const list = recordsBySource.get(sourceIndex) ?? [];
    list.push(record);
    recordsBySource.set(sourceIndex, list);
  }

  const findings: OriginClaimVerificationFinding[] = [];
  let claimsChecked = 0;
  let supportedCount = 0;
  let componentBackedCount = 0;

  for (const unit of claimUnitsOf(input.answerText)) {
    if (unit.citedSourceIndexes.length === 0) continue;
    const claimCandidates = extractRecoveryValues(
      [
        {
          title: "",
          url: "https://claim.invalid/",
          domain: "claim.invalid",
          excerpt: unit.text.replace(CITATION_TOKEN, ""),
        },
      ],
      input.question,
      { includeForecast: true },
    ).filter((candidate) => candidate.statementStatus !== "forecast");
    if (claimCandidates.length === 0) continue;

    const citedRecords = unit.citedSourceIndexes.flatMap(
      (sourceIndex) => recordsBySource.get(sourceIndex) ?? [],
    );
    const allCitedEmpty =
      unit.citedSourceIndexes.length > 0 &&
      unit.citedSourceIndexes.every(
        (sourceIndex) =>
          input.sources[sourceIndex] === undefined ||
          !sourceHasEvidenceText(input.sources[sourceIndex]),
      );

    for (const claim of claimCandidates) {
      claimsChecked += 1;
      const key = groupKeyOf(claim.normalizedValue, claim.unit);
      const backing = citedRecords.filter(
        (record) => groupKeyOf(record.value, record.unit) === key,
      );
      if (backing.length === 0) {
        findings.push({
          kind: allCitedEmpty ? "evidence-empty" : "unsupported",
          value: claim.normalizedValue,
          ...(claim.unit ? { unit: claim.unit } : {}),
          citedSourceIndexes: unit.citedSourceIndexes,
        });
        continue;
      }
      if (backing.every((record) => record.informationStatus === "forecast")) {
        findings.push({
          kind: "forecast-as-published",
          value: claim.normalizedValue,
          ...(claim.unit ? { unit: claim.unit } : {}),
          citedSourceIndexes: unit.citedSourceIndexes,
        });
        continue;
      }
      supportedCount += 1;
      if (backing.every((record) => record.role === "component")) {
        componentBackedCount += 1;
      }
    }
  }

  return {
    claimsChecked,
    supportedCount,
    componentBackedCount,
    findings,
    verdict: findings.length === 0 ? "pass" : "fail",
  };
}
