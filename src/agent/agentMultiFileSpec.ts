/**
 * Multi-file deliverable support (failure diagnosis 2026-11-24,
 * 対策6).
 *
 * A goal may name several deliverable files; the single-file
 * specification (`extractAttachmentOutputFileSpec`) can only
 * express one `output/<name>.json|md`, so a goal naming three
 * files produced one title-derived document instead. The helpers
 * here are the pure core of the multi-file path:
 *
 * - `extractAttachmentOutputFileSpecs` lists the goal's
 *   deliverables (csv / json / txt / md) in the order named.
 * - `renderRowsCsvWithColumns` draws rows in a FIXED column
 *   order (the output schema's), unlike the rows renderer's
 *   first-seen order: a deliverable whose column order the
 *   schema fixes must not depend on which chunk reported first.
 * - `renderExecutionLog` generates the run log from the run's
 *   deterministic trace — the files inspected, the rules
 *   applied, the BIA steps with the actual numbers — never from
 *   model prose.
 *
 * Wiring lives in the planner (one document step per file), the
 * analyzer (the BIA inputs ride the final bundle) and the
 * document step's role assembly in the tool registry.
 */

import type { BaselBiaResult } from './agentBaselBia.js';

export type AttachmentOutputFileFormat = 'csv' | 'json' | 'txt' | 'markdown';

export type AttachmentOutputFileEntry = {
  filename: string;
  format: AttachmentOutputFileFormat;
};

/** The document-step role a deliverable file is assembled by
 * (対策6 layer 3). Carried as the step's `outputRole` param; the
 * registry assembles each role deterministically from the
 * analyzer bundle. */
export type AgentOutputRole = 'rows-csv' | 'capital-json' | 'execution-log';

const OUTPUT_FILENAME_PATTERN = /([A-Za-z0-9][A-Za-z0-9._-]*\.(csv|json|txt|md|markdown))\b/g;
const OUTPUT_SCHEMA_NAME_PATTERN = /\.schema\./i;
const REQUIRED_OUTPUTS_HEADING_PATTERN = /required outputs/i;
const MAX_OUTPUT_FILES = 4;
const MAX_OUTPUT_FILENAME_CHARS = 120;

/**
 * Lists a goal's deliverable files in the order the goal names
 * them. Unlike the single-file `extractAttachmentOutputFileSpec`
 * (json / md, `output/<name>` form only), this reads the bulleted
 * "Required Outputs" style as well and admits csv and txt. Two
 * exclusions keep input files out of the list: when the goal has
 * a "Required Outputs" section, only that section is scanned (the
 * inputs section names the set's files, schemas included), and
 * `*.schema.*` names are never deliverables — a schema is an
 * input even when an outputs item references it ("in the format
 * of execution_log.schema.txt"). The planner, not the detector,
 * decides which roles it can build; an unbuildable entry keeps
 * the multi-file mode off rather than being half-supported here.
 */
export function extractAttachmentOutputFileSpecs(goal: string): AttachmentOutputFileEntry[] {
  const normalized = goal.normalize('NFKC');
  const headingIndex = normalized.search(REQUIRED_OUTPUTS_HEADING_PATTERN);
  const scope = headingIndex >= 0 ? normalized.slice(headingIndex) : normalized;
  const entries: AttachmentOutputFileEntry[] = [];
  for (const match of scope.matchAll(OUTPUT_FILENAME_PATTERN)) {
    const filename = match[1];
    if (filename.length > MAX_OUTPUT_FILENAME_CHARS) continue;
    if (OUTPUT_SCHEMA_NAME_PATTERN.test(filename)) continue;
    if (entries.some((entry) => entry.filename === filename)) continue;
    const extension = match[2].toLowerCase();
    const format: AttachmentOutputFileFormat = extension === 'csv'
      ? 'csv'
      : extension === 'json'
        ? 'json'
        : extension === 'txt'
          ? 'txt'
          : 'markdown';
    entries.push({ filename, format });
    if (entries.length >= MAX_OUTPUT_FILES) break;
  }
  return entries;
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Renders rows as CSV in a FIXED column order (the output
 * schema's). Cells a row does not carry render empty —
 * completeness is the coverage / required-columns gates'
 * judgment, not the renderer's.
 */
export function renderRowsCsvWithColumns(
  rows: readonly Record<string, string>[],
  columns: readonly string[],
): string {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) {
    lines.push(columns.map((column) => csvCell(row[column] ?? '')).join(','));
  }
  return lines.join('\n');
}

export type ExecutionLogFileProfile = {
  name: string;
  kind: string;
  rowCount?: number;
  charCount: number;
};

export type ExecutionLogInput = {
  /** The set's files as inspected (the reader's profile shape). */
  files: readonly ExecutionLogFileProfile[];
  /** The deliverable file names produced, in plan order. */
  outputs: readonly string[];
  /** Required output columns of the set's schema, when present. */
  requiredColumns?: readonly string[];
  /** The final bundle's coverage block, when recorded. */
  coverage?: { totalChunks: number; processedChunks: number; keyCount?: number; discardedRows?: number };
  /** The primary table's deterministic aggregates, when present. */
  aggregates?: Readonly<Record<string, { sum: number; count: number }>>;
  /** The BIA outcome, when the set carried a parameter table. */
  bia?: BaselBiaResult;
  /** The final bundle's business-line check record (B-2), when
   * the set carried a department mapping: the corrections the
   * deterministic check applied and the events whose lines rest
   * on the classifier's judgment without a mapping-table basis.
   * The log discloses both, so a delivered report never presents
   * a judgment-only line with table-grounded confidence. */
  businessLineCheck?: {
    corrections: readonly { key: string; department: string; from: string; to: string }[];
    /** Corrections the policy gate made (B-2): the stated
     * activity unambiguously implied another line than the
     * department basis assigned. */
    policyCorrections?: readonly { key: string; department: string; from: string; to: string }[];
    unmappedEvents: readonly { key: string; department: string; assigned: string }[];
    /** Every checked event's basis grade ('table' / 'line-name'
     * / 'judgment'), when the check recorded it. The basis
     * counts in the log are derived from this list itself, so a
     * printed count always equals the printed list. */
    eventBases?: readonly { key: string; department: string; basis: string; assigned: string }[];
    /** Occurrence-versus-impact review notes (stage 3), when
     * the check recorded them. */
    reviewNotes?: readonly { key: string; department: string; assigned: string; note: string }[];
    /** Unapproved exceptions (stage 3 relay review): judgment
     * assignments with no basis anywhere, each with the
     * additional information that would settle it. */
    exceptions?: readonly { key: string; department: string; assigned: string; needed: string }[];
    /** Department/activity conflicts (stage 3 relay review),
     * with the resolution the adopted policy implies. */
    conflicts?: readonly {
      key: string; department: string; assigned: string; assignedBasis: string;
      activityLine: string; activityMarkers: readonly string[]; implied: string;
    }[];
  };
  /** The final bundle's event-category check record (stage 2),
   * when the set carried an event-description table: the
   * deterministic corrections with their rule, the events
   * flagged for re-judgment with their reason, and every
   * checked event's EL basis entry. */
  eventCategoryCheck?: {
    corrections: readonly { key: string; from: string; to: string; rule: string }[];
    flagged: readonly { key: string; assigned: string; reason: string; candidates?: readonly string[] }[];
    entries: readonly {
      key: string; assigned: string; outcome: string; rule?: string; from?: string; reason: string;
      excerpt?: string; definition?: string; alternatives?: string; candidates?: readonly string[];
    }[];
  };
};

/**
 * Generates `execution_log.txt` from the run's deterministic
 * trace: the files inspected, the rules applied and — when a BIA
 * was assembled — its steps with the actual numbers. This is the
 * text the log's schema asks for ("Describe the files inspected,
 * rules applied, and BIA calculation steps"), produced from facts
 * the pipeline itself recorded; no model prose enters it.
 */
export function renderExecutionLog(input: ExecutionLogInput): string {
  const lines: string[] = ['Execution Log', ''];
  lines.push('Files inspected:');
  for (const file of input.files) {
    const detail = file.kind === 'table' && typeof file.rowCount === 'number'
      ? `table, ${file.rowCount} data row(s), ${file.charCount} char(s)`
      : `${file.kind}, ${file.charCount} char(s)`;
    lines.push(`- ${file.name}: ${detail}`);
  }
  lines.push('');
  lines.push('Rules applied:');
  lines.push('- One output row per input event, keyed by the primary table key; numeric columns copied verbatim from the input.');
  if (input.requiredColumns && input.requiredColumns.length > 0) {
    lines.push(`- Required output columns enforced: ${input.requiredColumns.join(', ')}.`);
  }
  if (input.coverage) {
    lines.push(`- Coverage verified deterministically: ${input.coverage.processedChunks}/${input.coverage.totalChunks} chunk(s) processed${typeof input.coverage.keyCount === 'number' ? `, ${input.coverage.keyCount} key(s)` : ''}.`);
  }
  if (input.aggregates) {
    for (const [column, aggregate] of Object.entries(input.aggregates)) {
      lines.push(`- Input aggregate ${column}: sum ${aggregate.sum} over ${aggregate.count} value(s).`);
    }
  }
  if (input.businessLineCheck && input.businessLineCheck.corrections.length > 0) {
    const corrections = input.businessLineCheck.corrections
      .map((correction) => `${correction.key} (${correction.department}) ${correction.from} -> ${correction.to}`)
      .join('; ');
    lines.push(`- Business-line check: ${input.businessLineCheck.corrections.length} assignment(s) corrected to the set's department mapping: ${corrections}.`);
  }
  if (input.businessLineCheck?.policyCorrections && input.businessLineCheck.policyCorrections.length > 0) {
    const corrections = input.businessLineCheck.policyCorrections
      .map((correction) => `${correction.key} (${correction.department}) ${correction.from} -> ${correction.to}`)
      .join('; ');
    lines.push(`- Business-line policy gate (B-2): ${input.businessLineCheck.policyCorrections.length} assignment(s) corrected to the activity the event text states, which governs over the department under the adopted policy: ${corrections}. The policy-implied value and the CSV value now agree for these events.`);
  }
  if (input.businessLineCheck && input.businessLineCheck.unmappedEvents.length > 0) {
    const events = input.businessLineCheck.unmappedEvents
      .map((event) => `${event.key} (${event.department}, assigned ${event.assigned})`)
      .join('; ');
    lines.push(`- Business lines without a mapping-table basis: the set's mapping table does not name the department of ${input.businessLineCheck.unmappedEvents.length} event(s): ${events}. Their Business_Line values are the classifier's judgment from the event text, not assignments from the mapping table.`);
  }
  if (input.businessLineCheck?.reviewNotes && input.businessLineCheck.reviewNotes.length > 0) {
    const notes = input.businessLineCheck.reviewNotes
      .map((entry) => `${entry.key} (assigned ${entry.assigned}: ${entry.note})`)
      .join('; ');
    lines.push(`- Business-line review notes: ${input.businessLineCheck.reviewNotes.length} judgment-based assignment(s) require review: ${notes}.`);
  }
  if (input.businessLineCheck?.eventBases && input.businessLineCheck.eventBases.length > 0) {
    // Basis partition (stage 2): the counts are counted FROM
    // the per-event list itself — the same list the
    // Classification basis section below prints — so the counts
    // and the list can never disagree.
    const bases = input.businessLineCheck.eventBases;
    const tableCount = bases.filter((entry) => entry.basis === 'table').length;
    const lineNameCount = bases.filter((entry) => entry.basis === 'line-name').length;
    const activityCount = bases.filter((entry) => entry.basis === 'activity').length;
    const judgmentCount = bases.filter((entry) => entry.basis === 'judgment').length;
    lines.push(`- Business-line basis: ${tableCount} assignment(s) rest on the mapping table's department entries, ${lineNameCount} on a line-name interpretation (the department is the line's own name plus the department suffix — an interpretation of the materials, not a literal table entry), ${activityCount} on the activity stated in the event text itself, and ${judgmentCount} on the classifier's judgment with no basis in the materials (${bases.length} checked event(s) in total).`);
  }
  if (input.businessLineCheck?.conflicts && input.businessLineCheck.conflicts.length > 0) {
    // Department/activity conflicts and the policy that
    // resolves them (stage 3 relay review). The policy is
    // ADOPTED BY THIS AUDIT — it is not a rule stated in the
    // case materials, and the log says so.
    lines.push('- Department/activity conflicts — classification policy adopted for this audit (a policy adopted by the reviewer, NOT a rule stated in the case materials): (1) where the event text identifies the concrete business activity, the activity governs over the department; (2) where the activity is ambiguous, the mapping table\'s department entry governs; (3) a shared function serving several lines is not forced into a single line — it remains an unapproved exception below until an allocation basis exists; (4) where neither the text nor the table resolves the assignment, the case is escalated in the exceptions list rather than silently fixed. The policy gate corrects the value only when the stated activity determines another line from facts actually in the text; the conflicts below are the cases the gate could not resolve deterministically, each left as classified and recorded as unresolved, naming the candidate lines and the fact missing from the text that would decide between them.');
    for (const conflict of input.businessLineCheck.conflicts) {
      lines.push(`  - ${conflict.key} (${conflict.department}, assigned ${conflict.assigned} on a ${conflict.assignedBasis} basis): the event text states ${conflict.activityLine}'s activity (markers: ${conflict.activityMarkers.join('/')}) and none of ${conflict.assigned}'s — ${conflict.implied}.`);
    }
  }
  if (input.businessLineCheck?.exceptions && input.businessLineCheck.exceptions.length > 0) {
    // Unapproved exceptions (stage 3 relay review): these
    // assignments are NOT confirmed classifications. The CSV
    // keeps the classifier's value, as the output
    // specification fixes its columns; the distinction lives
    // here, with what each case needs to be settled.
    lines.push(`- Unapproved exceptions — business-line assignments without a basis in the materials (not confirmed classifications): ${input.businessLineCheck.exceptions.length} event(s). Each requires the stated additional information before the assignment can be approved:`);
    for (const exception of input.businessLineCheck.exceptions) {
      lines.push(`  - ${exception.key} (${exception.department}, assigned ${exception.assigned}): no mapping entry names the department and no activity in the event text ties the event to ${exception.assigned}. Needed: ${exception.needed}.`);
    }
  }
  if (input.eventCategoryCheck && input.eventCategoryCheck.corrections.length > 0) {
    const corrections = input.eventCategoryCheck.corrections
      .map((correction) => `${correction.key} ${correction.from} -> ${correction.to} (${correction.rule})`)
      .join('; ');
    lines.push(`- Event-category check: ${input.eventCategoryCheck.corrections.length} assignment(s) corrected by the deterministic signal rules (fraud actor / intent / primary cause): ${corrections}.`);
  }
  if (input.eventCategoryCheck && input.eventCategoryCheck.flagged.length > 0) {
    const flagged = input.eventCategoryCheck.flagged
      .map((entry) => `${entry.key} (assigned ${entry.assigned}: ${entry.reason})`)
      .join('; ');
    lines.push(`- Event-category check: ${input.eventCategoryCheck.flagged.length} event(s) flagged for re-judgment and left as classified: ${flagged}.`);
  }
  if (input.bia) {
    const bia = input.bia;
    lines.push('');
    lines.push('BIA calculation steps:');
    lines.push(`- Alpha coefficient: ${bia.alphaCoefficient}.`);
    for (const [year, value] of Object.entries(bia.grossIncomeYears)) {
      lines.push(`- Gross income ${year}: ${value} CNY${value > 0 ? '' : ' (non-positive: contributes 0 to the numerator, still counts in the denominator)'}.`);
    }
    const nonPositiveYears = Object.entries(bia.grossIncomeYears).filter(([, value]) => value <= 0);
    if (nonPositiveYears.length > 0) {
      // The treatment's basis, stated explicitly (stage-3
      // cross-check): a negative year is floored to zero in
      // the sum and kept in the year count, per the rule the
      // case materials themselves state — not by convention.
      const years = nonPositiveYears.map(([year, value]) => `${year} (${value} CNY)`).join(', ');
      lines.push(`- Basis for the non-positive year(s): ${years} enter(s) the positive sum as 0 and still count(s) in the ${bia.numberOfYears}-year denominator, following the Basic Indicator Approach rule stated in the case materials (each year's gross income is floored at zero; the average is taken over the full period).`);
    }
    lines.push(`- Positive gross income sum: ${bia.positiveGiSumCny} CNY over ${bia.numberOfYears} year(s).`);
    lines.push(`- Average annual gross income: ${bia.positiveGiSumCny} / ${bia.numberOfYears} = ${bia.averageAnnualGiCny} CNY.`);
    lines.push(`- OR regulatory capital: ${bia.alphaCoefficient} * ${bia.averageAnnualGiCny} = ${bia.orRegulatoryCapitalCny} CNY${bia.capitalRounded ? ' (rounded to the nearest integer)' : ''}.`);
  }
  const blBases = input.businessLineCheck?.eventBases ?? [];
  const elEntries = input.eventCategoryCheck?.entries ?? [];
  if (blBases.length > 0 || elEntries.length > 0) {
    // Per-event classification basis (stage 2): every checked
    // event's BL basis grade and EL basis, one compact line per
    // event, so any single assignment in the deliverable can be
    // traced to the grade of basis it rests on.
    const elByKey = new Map(elEntries.map((entry) => [entry.key, entry]));
    const keys: string[] = [];
    for (const entry of blBases) if (!keys.includes(entry.key)) keys.push(entry.key);
    for (const entry of elEntries) if (!keys.includes(entry.key)) keys.push(entry.key);
    const blByKey = new Map(blBases.map((entry) => [entry.key, entry]));
    lines.push('');
    lines.push('Classification basis (per event):');
    for (const key of keys) {
      const parts: string[] = [];
      const bl = blByKey.get(key);
      if (bl) {
        const grade = bl.basis === 'table'
          ? 'mapping table'
          : bl.basis === 'line-name'
            ? 'line-name interpretation'
            : bl.basis === 'activity'
              ? 'activity stated in the event text'
              : "classifier's judgment";
        parts.push(`BL ${bl.assigned} — ${grade} (${bl.department})`);
      }
      const el = elByKey.get(key);
      if (el) {
        // Stage-3 audit form: source text → the category's own
        // definition → the judgment → why the neighbouring
        // categories were not chosen. Entries recorded before
        // the structured fields existed fall back to the
        // compact one-line grade.
        const grade = el.outcome === 'corrected'
          ? `corrected ${el.from ?? ''} -> ${el.assigned} (${el.rule ?? 'deterministic rule'})`
          : el.outcome === 'flagged'
            ? 'flagged for re-judgment, left as classified'
            : "classifier's judgment";
        const structured = el.excerpt || el.definition || el.alternatives
          ? [
              `EL ${el.assigned} — ${grade}.`,
              ...(el.excerpt ? [`Source text: "${el.excerpt}"`] : []),
              ...(el.definition ? [`Definition: ${el.definition}`] : []),
              `Judgment: ${el.reason}`,
              ...(el.alternatives ? [`Alternatives considered: ${el.alternatives}`] : []),
              ...(el.candidates && el.candidates.length > 0 ? [`Candidates for re-judgment: ${el.candidates.join(' / ')}.`] : []),
            ].join(' ')
          : `EL ${el.assigned} — ${el.outcome === 'classifier' ? `${grade} (${el.reason})` : `${grade}: ${el.reason}`}${el.candidates && el.candidates.length > 0 ? ` Candidates for re-judgment: ${el.candidates.join(' / ')}.` : ''}`;
        parts.push(structured);
      }
      lines.push(`- ${key}: ${parts.join('; ')}`);
    }
  }
  lines.push('');
  lines.push(`Outputs written: ${input.outputs.join(', ')}.`);
  return lines.join('\n');
}
