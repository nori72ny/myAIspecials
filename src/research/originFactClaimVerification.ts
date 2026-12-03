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
 * Three further kinds were added under the 2026-12-03
 * adjudications for §68/§69 (the production re-measurement
 * findings RM-3/RM-5): "status-label-mismatch" (the claim's
 * release-stage label contradicts the cited records' stage),
 * "scope-dropped" (a uniformly scoped backing presented without
 * its scope), and "denial-collides-with-source" (a cited denial
 * that the cited source itself affirms against). All remain
 * shadow: recorded, never enforced here.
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
  | "evidence-empty"
  /**
   * §69 (2026-12-03): the claim labels its value with a release
   * stage (1次速報 / 改定値) that the cited sources' records
   * uniformly contradict — the RM-5 shape, where a revision
   * article's figure was presented as the first release. The
   * value itself is supported; its stage label is not.
   */
  | "status-label-mismatch"
  /**
   * §68(b) (2026-12-03): every record backing the claim carries
   * an applicability scope, and the claim presents the value
   * without restating it — the RM-3 shape (a cohort-limited
   * footnote value presented as the general rule).
   */
  | "scope-dropped"
  /**
   * §68(a) (2026-12-03): the claim denies a capability or
   * existence (〜ことはできません / 存在しません) while a cited
   * source AFFIRMS the same topic (a shared kanji stem in a
   * sentence carrying an affirmation pattern). The RM-3 shape:
   * the answer said early receipt was impossible, citing the
   * page that says it can be chosen. The finding's `value`
   * carries the shared topic stem, not a numeric value.
   */
  | "denial-collides-with-source";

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
 * The release stage a claim sentence asserts for its value (§69):
 * "preliminary" for a first-release label (1次速報／速報値),
 * "revised" for a revision label (改定値／2次速報／確報値).
 * Null when the sentence asserts no stage.
 */
function releaseStageOfClaim(text: string): "preliminary" | "revised" | null {
  if (/改定値|修正値|２次速報|2次速報|二次速報|確報値/.test(text)) return "revised";
  if (/1次速報|一次速報|速報値/.test(text)) return "preliminary";
  return null;
}

/**
 * Whether a claim restates a record's scope (§68(b)): the claim
 * carries the scope when it contains the scope text itself, or
 * the scope's leading date (the cohort boundary is the part a
 * restatement cannot omit and stay accurate).
 */
function claimRestatesScope(claimText: string, scope: string): boolean {
  if (claimText.includes(scope)) return true;
  const dateToken = /[^\s、。]{0,6}\d{1,4}年\d{1,2}月\d{1,2}日/.exec(scope)?.[0];
  return dateToken !== undefined && claimText.includes(dateToken);
}

/** Capability/existence denials (§68(a)). */
const DENIAL_PATTERN = /ことはできません|できません|存在しません|存在しない|認められていません|不可能です/;
/** Affirmations of an option or existence in a source sentence. */
const AFFIRMATION_PATTERN = /することができます|することが可能|可能です|できます|認められています|受給できます/;

/** Kanji topic stems (2+ characters) of a sentence. */
function kanjiStemsOf(text: string): string[] {
  return [...new Set(text.match(/[一-龯]{2,}/g) ?? [])];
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
      // §69: the release-stage label the claim itself asserts vs
      // the stage the backing records uniformly carry.
      const claimStage = releaseStageOfClaim(unit.text);
      if (
        claimStage !== null &&
        backing.every((record) => record.informationStatus !== "unknown") &&
        backing.every(
          (record) =>
            (claimStage === "preliminary" && record.informationStatus === "revised") ||
            (claimStage === "revised" && record.informationStatus === "published"),
        )
      ) {
        findings.push({
          kind: "status-label-mismatch",
          value: claim.normalizedValue,
          ...(claim.unit ? { unit: claim.unit } : {}),
          citedSourceIndexes: unit.citedSourceIndexes,
        });
        continue;
      }
      // §68(b): the backing is uniformly scoped and the claim
      // restates none of the scopes — the value is presented as
      // the general rule while its sources limit it.
      const scopes = backing.map((record) => record.scope).filter((scope) => scope !== undefined);
      if (
        scopes.length === backing.length &&
        scopes.length > 0 &&
        !scopes.some((scope) => claimRestatesScope(unit.text, scope))
      ) {
        findings.push({
          kind: "scope-dropped",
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

  // §68(a): denial-vs-affirmation pass. Independent of the value
  // claims above — a denial is a non-scalar claim, so it never
  // enters the value loop. A unit is flagged when it denies a
  // capability/existence AND one of its cited sources affirms a
  // sentence sharing a kanji topic stem with the denial.
  for (const unit of claimUnitsOf(input.answerText)) {
    if (unit.citedSourceIndexes.length === 0) continue;
    if (!DENIAL_PATTERN.test(unit.text)) continue;
    const stems = kanjiStemsOf(unit.text);
    if (stems.length === 0) continue;
    let collidedStem: string | undefined;
    for (const sourceIndex of unit.citedSourceIndexes) {
      const source = input.sources[sourceIndex];
      const text = source?.excerpt ?? source?.body ?? "";
      for (const sentence of text.split(/(?<=。)/)) {
        if (!AFFIRMATION_PATTERN.test(sentence)) continue;
        collidedStem = stems.find((stem) => sentence.includes(stem));
        if (collidedStem) break;
      }
      if (collidedStem) break;
    }
    if (collidedStem) {
      findings.push({
        kind: "denial-collides-with-source",
        value: collidedStem,
        citedSourceIndexes: unit.citedSourceIndexes,
      });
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
