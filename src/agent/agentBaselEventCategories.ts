/**
 * Deterministic event-category (EL) plausibility check
 * (external evaluation stage 2, 2026-12-02 — the classification
 * counterpart of the B-2 business-line check).
 *
 * The Basel stage-2 review found the loss-event categories had
 * no deterministic check at all: an external company's falsified
 * financial statements were classified EL1 (internal fraud), and
 * an unintentional trade-direction entry error was classified
 * EL1 as well. Both errors are decidable from the event text
 * alone, on three axes the set's own category definitions draw:
 *
 * - the fraud actor: EL1 is fraud committed BY internal staff;
 *   fraud committed by a third party against or through the
 *   institution is EL2, whoever discovers it;
 * - intent: a deception (falsified documents, fabricated
 *   statements) is fraud; an operational slip with no deception
 *   （误将/误操作/录入错误） is an execution error, EL7;
 * - the primary cause for composite events: when an external
 *   party's false document originates the loss and a bank-side
 *   verification failure lets it through, the primary cause is
 *   the originating deception (EL2) and the bank's failure is a
 *   contributing factor — stated in the recorded reason, so the
 *   judgment is auditable rather than silent.
 *
 * The rules are deliberately narrow, in the B-2 style. A rule
 * corrects only when its signals are unambiguous in the text;
 * deception whose actor cannot be attributed deterministically
 * is FLAGGED for re-judgment with its reason recorded — never
 * silently passed, never corrected on a guess. Every checked
 * event gets a record entry (corrected / flagged / classifier
 * judgment with no deterministic inconsistency), so the
 * execution log can state each event's EL basis the way it
 * states each event's BL basis.
 *
 * Like B-2, the check reads everything from the set's own
 * files: it activates only when the set carries an event table
 * with a description column and the output carries a
 * loss-event-category column. Every other set is untouched.
 */

import type { AgentDataRow } from './agentAttachmentData.js';

export type AgentEventCategoryRule =
  | 'external-fraud'
  | 'unintentional-error'
  | 'primary-cause-external'
  | 'internal-fraud';

export type AgentEventCategoryCheckEntry = {
  key: string;
  /** The category the row carries after the check. */
  assigned: string;
  outcome: 'classifier' | 'corrected' | 'flagged';
  rule?: AgentEventCategoryRule;
  from?: string;
  /** The deterministic reason, naming the signals found. */
  reason: string;
};

export type AgentEventCategoryCheck = {
  /** One entry per checked event (row order) — the single
   * source the report's counts are derived from. */
  entries: AgentEventCategoryCheckEntry[];
  corrections: { key: string; from: string; to: string; rule: AgentEventCategoryRule }[];
  flagged: { key: string; assigned: string; reason: string }[];
};

type BaselTextFile = { name: string; text: string };

/** Splits one delimited table file into header + rows of cells
 * (the B-2 module's convention): `## sheet:` heading lines are
 * skipped and the delimiter is the header line's own. Returns
 * null when no file's header carries both wanted columns. */
function parseDelimitedTable(
  files: readonly BaselTextFile[],
  wantedColumns: readonly string[],
): { header: string[]; rows: string[][] } | null {
  for (const file of files) {
    const lines = file.text.split(/\r?\n/).filter((line) => line.trim().length > 0 && !line.startsWith('## '));
    if (lines.length < 2) continue;
    const delimiter = lines[0].includes('\t') ? '\t' : ',';
    const header = lines[0].split(delimiter).map((cell) => cell.trim());
    if (!wantedColumns.every((column) => header.includes(column))) continue;
    return {
      header,
      rows: lines.slice(1).map((line) => line.split(delimiter).map((cell) => cell.trim())),
    };
  }
  return null;
}

/** Each event's description, from the set's event table (an
 * `Event_ID` column and a description column — `Event_Description`
 * or a suffixed variant such as the set's `Event_Description_CN`),
 * keyed by event id. Null when the set carries no such table. */
export function parseEventDescriptions(
  files: readonly BaselTextFile[],
): ReadonlyMap<string, string> | null {
  const table = parseDelimitedTable(files, ['Event_ID']);
  if (!table) return null;
  const idIndex = table.header.indexOf('Event_ID');
  const descriptionIndex = table.header.findIndex(
    (column) => column === 'Event_Description' || column.startsWith('Event_Description'),
  );
  if (descriptionIndex < 0) return null;
  const descriptions = new Map<string, string>();
  for (const row of table.rows) {
    const id = (row[idIndex] ?? '').trim();
    const description = (row[descriptionIndex] ?? '').trim();
    if (id && description && !descriptions.has(id)) descriptions.set(id, description);
  }
  return descriptions.size > 0 ? descriptions : null;
}

/** The output's loss-event-category column: the required output
 * column the schema names for it, else a row key of that shape. */
function eventCategoryColumnOf(
  rows: readonly AgentDataRow[],
  requiredOutputColumns?: readonly string[],
): string | undefined {
  const fromSchema = (requiredOutputColumns ?? []).find(
    (column) => /loss/i.test(column) && /categor/i.test(column),
  );
  if (fromSchema) return fromSchema;
  for (const row of rows) {
    const key = Object.keys(row).find((column) => /^loss_?event_?category$/i.test(column) || /^event_?category$/i.test(column));
    if (key) return key;
  }
  return undefined;
}

/** Deception markers: a falsified or fabricated object, or a
 * fraud act. Their presence makes the event a fraud-axis event;
 * their absence with error markers makes it an execution one. */
const DECEPTION_MARKERS: readonly string[] = ['虚假', '伪造', '欺诈', '诈骗', '篡改', '虚构', '假冒'];
/** Actors outside the bank: customers, companies applying or
 * transacting, third parties. */
const EXTERNAL_ACTOR_MARKERS: readonly string[] = ['客户', '企业', '第三方', '外部', '借款人', '不法分子', '犯罪分子', '团伙', '供应商'];
/** Internal actors — evidence of internal fraud only together
 * with a misappropriation marker below; an internal actor alone
 * proves nothing (staff also discover, process and err). */
const INTERNAL_ACTOR_MARKERS: readonly string[] = ['员工', '职员', '内部人员', '内部员工', '柜员', '经办人', '客户经理', '交易员', '结算人员', '主管'];
/** Misappropriation / personal-gain markers: the signals that
 * tie an internal actor to a deception as its author. */
const INTERNAL_GAIN_MARKERS: readonly string[] = ['篡改', '挪用', '侵占', '受贿', '盗用', '私自', '谋取', '回扣'];
/** Bank-side verification-failure markers: the contributing
 * factor of a composite event, never its primary cause when an
 * external deception originates the loss. */
const VERIFICATION_FAILURE_MARKERS: readonly string[] = ['未及时', '未核验', '未核实', '未予核验', '疏忽', '失职', '未发现', '审核不严'];
/** Unintentional operational-error markers: a slip in entry,
 * direction or processing, with no deception. */
const OPERATIONAL_ERROR_MARKERS: readonly string[] = ['误将', '误操作', '操作失误', '录入错误', '输入错误', '误录', '错录', '误入'];

function markersFound(text: string, markers: readonly string[]): string[] {
  return markers.filter((marker) => text.includes(marker));
}

/**
 * Checks the final rows' event categories against the
 * deterministic signal rules, correcting in place the rows a
 * rule decides and flagging the ones it cannot. Returns null —
 * and touches nothing — when the set carries no
 * event-description table or the output has no category column.
 */
export function applyEventCategoryCheck(input: {
  files: readonly BaselTextFile[];
  rows: AgentDataRow[];
  keyField: string;
  requiredOutputColumns?: readonly string[];
}): AgentEventCategoryCheck | null {
  const descriptions = parseEventDescriptions(input.files);
  if (!descriptions) return null;
  const column = eventCategoryColumnOf(input.rows, input.requiredOutputColumns);
  if (!column) return null;
  const entries: AgentEventCategoryCheckEntry[] = [];
  const corrections: AgentEventCategoryCheck['corrections'] = [];
  const flagged: AgentEventCategoryCheck['flagged'] = [];
  for (const row of input.rows) {
    const key = (row[input.keyField] ?? '').trim();
    if (!key) continue;
    const description = descriptions.get(key);
    if (!description) continue;
    const assigned = (row[column] ?? '').normalize('NFKC').trim();
    const deception = markersFound(description, DECEPTION_MARKERS);
    const errors = markersFound(description, OPERATIONAL_ERROR_MARKERS);
    const correct = (to: string, rule: AgentEventCategoryRule, reason: string): void => {
      corrections.push({ key, from: assigned, to, rule });
      row[column] = to;
      entries.push({ key, assigned: to, outcome: 'corrected', rule, from: assigned, reason });
    };
    // Axis 2 (intent) first: an operational slip with no
    // deception is an execution error, never a fraud — whoever
    // committed it.
    if (errors.length > 0 && deception.length === 0) {
      if (assigned === 'EL1' || assigned === 'EL2') {
        correct('EL7', 'unintentional-error',
          `Unintentional operational error (markers: ${errors.join('/')}); no deception markers — an execution/process failure, not fraud.`);
      } else {
        entries.push({ key, assigned, outcome: 'classifier', reason: 'Operational-error markers present; no deterministic inconsistency with the assigned category.' });
      }
      continue;
    }
    if (deception.length === 0) {
      entries.push({ key, assigned, outcome: 'classifier', reason: 'No deception or operational-error markers; no deterministic inconsistency detected.' });
      continue;
    }
    // Fraud-axis event: attribute the deception's actor by
    // position. Chinese event texts state the actor before the
    // deception （某企业…提交虚假报表 / 柜员…虚构交易）, and the
    // subject carries across clauses, so the text BEFORE the
    // first deception marker decides authorship; an actor named
    // only later in the text (a third-party ACCOUNT the staff
    // controls, the discovering department) is not the author.
    // A short window after the marker covers the compound-word
    // shape （诈骗团伙 — the actor is part of the fraud noun).
    const firstDeceptionIndex = Math.min(
      ...deception.map((marker) => description.indexOf(marker)).filter((index) => index >= 0),
    );
    const prefix = description.slice(0, firstDeceptionIndex);
    const windowAfter = description.slice(firstDeceptionIndex, firstDeceptionIndex + 8);
    const externalBefore = markersFound(prefix, EXTERNAL_ACTOR_MARKERS);
    const internalBefore = markersFound(prefix, INTERNAL_ACTOR_MARKERS);
    const externalNear = externalBefore.length > 0
      ? externalBefore
      : markersFound(windowAfter, EXTERNAL_ACTOR_MARKERS);
    const gains = markersFound(description, INTERNAL_GAIN_MARKERS);
    const failures = markersFound(description, VERIFICATION_FAILURE_MARKERS);
    const internalAuthored = internalBefore.length > 0 && externalBefore.length === 0;
    const externalAuthored = externalNear.length > 0 && internalBefore.length === 0;
    const internalFraud = internalAuthored || (internalBefore.length > 0 && gains.length > 0 && externalBefore.length === 0);
    if (failures.length > 0 && externalBefore.length > 0 && !internalAuthored) {
      // Composite event: the primary-cause rule. The external
      // deception originates the loss; the bank's verification
      // failure contributes. OR054's shape — and the reason
      // records both halves so the judgment is auditable.
      if (assigned !== 'EL2') {
        correct('EL2', 'primary-cause-external',
          `Primary cause is the external party's deception (markers: ${deception.join('/')}); the bank-side verification failure (${failures.join('/')}) is a contributing factor, not the primary cause.`);
      } else {
        entries.push({ key, assigned, outcome: 'classifier', reason: 'External deception with a bank-side verification failure; the primary cause (external deception) is consistent with EL2.' });
      }
      continue;
    }
    if (internalFraud) {
      if (assigned === 'EL2') {
        correct('EL1', 'internal-fraud',
          `Deception authored by internal staff (actor markers before the deception: ${internalBefore.join('/')}); corrected to EL1 (internal fraud).`);
      } else {
        entries.push({ key, assigned, outcome: 'classifier', reason: 'Internal authorship of the deception is stated in the text; no deterministic inconsistency with the assigned category.' });
      }
      continue;
    }
    if (externalAuthored) {
      if (assigned === 'EL1' || assigned === 'EL7') {
        correct('EL2', 'external-fraud',
          `Deception by an external party (markers: ${deception.join('/')}; actor markers: ${externalNear.join('/')}); EL1 is fraud by internal staff and EL7 is process failure — neither fits an external fraud's primary cause.`);
      } else {
        entries.push({ key, assigned, outcome: 'classifier', reason: 'External deception markers present; no deterministic inconsistency with the assigned category.' });
      }
      continue;
    }
    // Deception whose actor the position rule cannot attribute
    // (both sides named before the deception with no failure
    // structure, or no actor named at all): the rules do not
    // decide the primary cause, so the value stands and the
    // doubt is disclosed.
    flagged.push({
      key,
      assigned,
      reason: `Deception markers (${deception.join('/')}) present, but the fraud actor cannot be attributed deterministically (external actors before the deception: ${externalBefore.join('/') || 'none'}; internal actors before the deception: ${internalBefore.join('/') || 'none'}); left as classified and flagged for re-judgment.`,
    });
    entries.push({
      key,
      assigned,
      outcome: 'flagged',
      reason: `Deception markers (${deception.join('/')}) present, but the fraud actor cannot be attributed deterministically; left as classified and flagged for re-judgment.`,
    });
  }
  return { entries, corrections, flagged };
}
