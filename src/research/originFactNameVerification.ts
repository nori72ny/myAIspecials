import { originSuperlativeNameCategory } from "../search/originSearchClassifier.js";
import type { RecoveryValueSourceInput } from "./groundedResearchValueExtraction.js";

/**
 * Fact-ledger L5 (slice (c)'s foundation): name-fact records and
 * the verification of an answer's asserted names against them.
 *
 * The failure this stage exists for is D-03 (register §57): the
 * direct path answered 「日本で一番長い川はどこですか？」 with a
 * river that does not exist (信州川) while the length and the
 * geography around it were right — a fabricated NAME is invisible
 * to every value check. Slice (c) routes this question shape to
 * the sourced path (the classifier predicate + the response
 * policy's promotion); this module is the verification that runs
 * there:
 *
 * - name records are built deterministically from the sources:
 *   an encyclopedia/official article's TITLE is the entity's
 *   name, and a lead sentence's subject position states it too;
 * - a name is CONFIRMED when an official/encyclopedia title
 *   carries it, or when two or more independent domains state
 *   it;
 * - the answer's asserted names (the quoted form 「X」, and the
 *   はXです form, restricted to names ending in the question's
 *   feature category) are checked: an asserted name no source
 *   mentions at all is "name-unverified" — the D-03 shape; one
 *   the sources mention but do not confirm is "name-unconfirmed".
 *
 * Shadow in this stage: the report is recorded; the delivered
 * text is not changed by it. The deterministic replacement for
 * an unverified name (replaceUnverifiedOriginName) is part of
 * the foundation and unit-tested, but applying it to delivered
 * text is a separate enforcement decision.
 */

export interface OriginNameFactRecord {
  name: string;
  sourceIndex: number;
  domain: string;
  via: "title" | "lead-subject";
  confirmed: boolean;
}

export type OriginNameVerificationFindingKind = "name-unverified" | "name-unconfirmed";

export interface OriginNameVerificationFinding {
  kind: OriginNameVerificationFindingKind;
  assertedName: string;
}

export interface OriginNameVerificationReport {
  /** The question's feature category (川, 山, …), or null when the question is not the name shape. */
  category: string | null;
  assertedNames: readonly string[];
  confirmedNames: readonly string[];
  findings: readonly OriginNameVerificationFinding[];
  verdict: "pass" | "fail" | "not-applicable";
}

/** A source title's name part: the text before any separator / parenthetical, when it ends with the category. */
function nameFromTitle(title: string | undefined, category: string): string | null {
  if (!title) return null;
  const head = title.split(/[｜|【［（(・\-—–:：]/)[0].trim();
  if (head.length < 2 || head.length > 16) return null;
  return head.endsWith(category) ? head : null;
}

/** The lead sentence's subject, when it ends with the category. */
function nameFromLeadSubject(excerpt: string | undefined, category: string): string | null {
  if (!excerpt) return null;
  const firstSentence = excerpt.split(/[。\n]/)[0] ?? "";
  const match = /^([^\s、,]{2,16}?)は/.exec(firstSentence);
  if (!match) return null;
  return match[1].endsWith(category) ? match[1] : null;
}

export function buildOriginNameFactRecords(
  sources: readonly RecoveryValueSourceInput[],
  question: string,
): OriginNameFactRecord[] {
  const category = originSuperlativeNameCategory(question);
  if (!category) return [];
  const raw: Omit<OriginNameFactRecord, "confirmed">[] = [];
  sources.forEach((source, sourceIndex) => {
    const domain = source.domain ?? "";
    const titleName = nameFromTitle(source.title, category);
    if (titleName) raw.push({ name: titleName, sourceIndex, domain, via: "title" });
    const leadName = nameFromLeadSubject(source.excerpt ?? source.body, category);
    if (leadName && leadName !== titleName) {
      raw.push({ name: leadName, sourceIndex, domain, via: "lead-subject" });
    }
  });
  const domainsByName = new Map<string, Set<string>>();
  const authoritativeTitleNames = new Set<string>();
  for (const record of raw) {
    const domains = domainsByName.get(record.name) ?? new Set<string>();
    domains.add(record.domain);
    domainsByName.set(record.name, domains);
    const source = sources[record.sourceIndex];
    if (
      record.via === "title" &&
      (source?.authorityTier === "official" || source?.authorityTier === "specialist")
    ) {
      authoritativeTitleNames.add(record.name);
    }
  }
  return raw.map((record) => ({
    ...record,
    confirmed:
      authoritativeTitleNames.has(record.name) ||
      (domainsByName.get(record.name)?.size ?? 0) >= 2,
  }));
}

/** The names an answer asserts: quoted 「X」 forms and はXです forms ending with the category. */
function assertedNamesOf(answerText: string, category: string): string[] {
  const names: string[] = [];
  const push = (candidate: string) => {
    const name = candidate.replace(/（[^）]*）$/, "").trim();
    if (name.length >= 2 && name.length <= 16 && name.endsWith(category) && !names.includes(name)) {
      names.push(name);
    }
  };
  for (const match of answerText.matchAll(/「([^」]{2,24}?)」/g)) push(match[1]);
  for (const match of answerText.matchAll(/は([^\s、。「]{2,12}?)です/g)) push(match[1]);
  return names.slice(0, 3);
}

export function verifyOriginAnswerNames(input: {
  answerText: string;
  sources: readonly RecoveryValueSourceInput[];
  question: string;
}): OriginNameVerificationReport {
  const category = originSuperlativeNameCategory(input.question);
  if (!category) {
    return { category: null, assertedNames: [], confirmedNames: [], findings: [], verdict: "not-applicable" };
  }
  const records = buildOriginNameFactRecords(input.sources, input.question);
  const confirmedNames = [...new Set(records.filter((r) => r.confirmed).map((r) => r.name))];
  const assertedNames = assertedNamesOf(input.answerText, category);
  const allSourceText = input.sources
    .map((source) => `${source.title ?? ""}\n${source.excerpt ?? source.body ?? ""}`)
    .join("\n");
  const findings: OriginNameVerificationFinding[] = [];
  for (const assertedName of assertedNames) {
    if (confirmedNames.includes(assertedName)) continue;
    findings.push({
      kind: allSourceText.includes(assertedName) ? "name-unconfirmed" : "name-unverified",
      assertedName,
    });
  }
  return {
    category,
    assertedNames,
    confirmedNames,
    findings,
    verdict: findings.length === 0 ? "pass" : "fail",
  };
}

/**
 * The deterministic replacement: an unverified asserted name is
 * replaced by the confirmed name. A kana reading parenthetical
 * that immediately follows the wrong name belongs to the wrong
 * name and is dropped with it. Foundation only in this stage —
 * not applied to delivered text.
 */
export function replaceUnverifiedOriginName(
  answerText: string,
  assertedName: string,
  confirmedName: string,
): string {
  const escaped = assertedName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return answerText.replace(
    new RegExp(`${escaped}(?:（[ぁ-んァ-ヶー]+）)?`, "g"),
    confirmedName,
  );
}
