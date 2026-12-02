/**
 * Deterministic department → business-line check (B-2, rerun
 * diagnosis AGENT_RERUN_20261127_DIAGNOSIS_2026-11-27 §2.2).
 *
 * The Basel rerun's business-line errors were systematic, not
 * random: every brokerage-department event （证券营业部/经纪业务部，
 * mapped to BL8 零售经纪 by the set's own mapping table) was
 * classified into a neighboring line, and the one department the
 * table names for BL3 was read as BL4 — while the analyzer had
 * the mapping table in its reference block the whole time. A
 * stated mapping is not a matter of judgment: when the set
 * itself declares which line a department belongs to, the
 * output rows are checked against that declaration
 * deterministically, the same way the numeric copy checks
 * copied numbers.
 *
 * The check is deliberately narrow:
 * - It reads the mapping from the set's own files (a delimited
 *   table whose header carries a BL-code column and a
 *   departments column) — no mapping is baked into the code, so
 *   a set without such a table is untouched, byte-identical.
 * - A department the table names for two different lines is
 *   ambiguous and dropped from the map: no correction is ever
 *   made on an ambiguous basis.
 * - A department named exactly after a line itself — the
 *   table's own local-language name for the line plus the
 *   department suffix （公司金融部 for the line the table calls
 *   公司金融） — is also a basis in the materials and maps the
 *   same way, under the same ambiguity discipline (blind
 *   scoring follow-up 2026-12-01: the corporate-finance
 *   department's events carried no stated basis at all).
 * - An event whose department the table does NOT name is left
 *   exactly as the model classified it and reported in
 *   `unmappedDepartments` and, per event, in `unmappedEvents`
 *   — the check never assigns a line without a basis in the
 *   materials (the diagnosis's rule for unmapped departments).
 *   The per-event record rides the bundle into the execution
 *   log, so a delivered report states which lines rest on the
 *   classifier's judgment instead of presenting them with the
 *   same confidence as table-grounded assignments.
 * - Corrections are recorded (event key, department, from, to)
 *   in the bundle as observability, in the style of the
 *   coverage block's discarded-row count.
 */

import type { AgentDataRow } from './agentAttachmentData.js';
import { parseEventDescriptions } from './agentBaselEventCategories.js';

export type AgentBusinessLineCorrection = {
  key: string;
  department: string;
  from: string;
  to: string;
};

export type AgentBusinessLineUnmappedEvent = {
  key: string;
  department: string;
  /** The business line the row carries (the classifier's
   * judgment, left untouched). */
  assigned: string;
};

/** The grades of basis a business-line assignment can rest
 * on (external evaluation stage 2, extended stage 3): the
 * mapping table names the event's department ('table'); the
 * department is the line's own name plus the department
 * suffix, an interpretation of the materials rather than a
 * literal table entry ('line-name'); the event text itself
 * states the assigned line's distinctive activity, although
 * no department basis exists ('activity' — the stage-3 relay
 * review's distinction: OR013/OR027 are grounded by their
 * text even though their departments are unmapped); or no
 * basis anywhere, so the value is the classifier's judgment
 * ('judgment'). The report discloses the grades separately —
 * an interpretation must never read as a literal table entry,
 * and a judgment must never read as confirmed. */
export type AgentBusinessLineBasis = 'table' | 'line-name' | 'activity' | 'judgment';

export type AgentBusinessLineEventBasis = {
  key: string;
  department: string;
  basis: AgentBusinessLineBasis;
  /** The business line the row carries after the check. */
  assigned: string;
};

export type AgentBusinessLineCheck = {
  corrections: AgentBusinessLineCorrection[];
  /** Corrections the policy gate made (B-2, stage 3 re-rerun;
   * determinacy condition added round 3, DR-G22): the event
   * text stated exactly one other line's distinctive activity
   * and none of the assigned line's, while the assigned value
   * rested on a department basis (table or line-name) — so
   * under the adopted policy (the stated activity governs over
   * the department) the row was corrected onto the activity
   * line. Recorded separately from table corrections: the value
   * changed because the activity governs, not because the
   * mapping table names the department for another line. Only
   * the DETERMINATE shape is corrected: at least one stated
   * marker of the activity line must determine that line on
   * the facts in the text (see INDETERMINATE_ACTIVITY_MARKERS).
   * A text stating several lines' activities, a judgment-based
   * value with no department basis at all, or a single activity
   * resting on indeterminate markers alone is flagged in
   * `conflicts` instead and left as classified. */
  policyCorrections: AgentBusinessLineCorrection[];
  /** Departments of checked events that the set's mapping table
   * does not name (unique, first-seen order, capped). Their rows
   * were left as classified — never assigned without basis. */
  unmappedDepartments: string[];
  /** Per-event detail of the unmapped rows (first-seen order,
   * capped), for the execution log's disclosure. */
  unmappedEvents: AgentBusinessLineUnmappedEvent[];
  /** Every checked event's basis grade (row order), the single
   * source the report's basis counts are derived from, so a
   * printed count always equals the printed list. */
  eventBases: AgentBusinessLineEventBasis[];
  /** Judgment-based assignments whose text signals the
   * stage-3 confusion — a failure that OCCURRED in a
   * shared-service department while the loss fell on a
   * business the text names (branch operations bank-wide).
   * The value is left as classified; the note requires review
   * so the deliverable never presents the failure's location
   * as the loss-bearing line without a flag. */
  reviewNotes: AgentBusinessLineReviewNote[];
  /** Assignments with no basis in the materials at all — no
   * mapping entry, no line-name reading, and no activity in
   * the text tying the event to the assigned line (stage 3
   * relay review). These are UNAPPROVED exceptions, not
   * confirmed classifications: each entry states the
   * additional information that would settle the assignment. */
  exceptions: AgentBusinessLineException[];
  /** Department/activity conflicts the policy gate could NOT
   * resolve (stage 3 relay review, extended round 3): the text
   * states a DIFFERENT line's distinctive activity and none of
   * the assigned line's, but the gate leaves the value as
   * classified — either the assigned value rests on no
   * department basis at all (a judgment whose text names an
   * affected activity but does not determine which line bears
   * the loss), or the single stated activity does not determine
   * its line on the facts given (DR-G22: the markers are in
   * INDETERMINATE_ACTIVITY_MARKERS, so the deciding fact is
   * missing from the text). Each entry names the candidate
   * lines and the fact that would decide between them; these
   * entries are flags for confirmation, not corrections. (A
   * text stating several lines' activities is NOT a conflict:
   * the adopted policy's rule (2) leaves the table value
   * standing.) */
  conflicts: AgentBusinessLineConflict[];
};

export type AgentBusinessLineException = {
  key: string;
  department: string;
  assigned: string;
  /** The additional information that would settle the
   * assignment, keyed to the department's kind. */
  needed: string;
};

export type AgentBusinessLineConflict = {
  key: string;
  department: string;
  assigned: string;
  /** The grade the assigned value rests on. */
  assignedBasis: AgentBusinessLineBasis;
  /** The line whose distinctive activity the text states. */
  activityLine: string;
  activityMarkers: string[];
  /** The resolution the adopted policy implies. */
  implied: string;
};

export type AgentBusinessLineReviewNote = {
  key: string;
  department: string;
  assigned: string;
  note: string;
};

const UNMAPPED_DEPARTMENTS_MAX = 20;
const UNMAPPED_EVENTS_MAX = 100;

type BaselTextFile = { name: string; text: string };

/** Splits one delimited table file into header + rows of cells,
 * in the BaselBia style: `## sheet:` heading lines are skipped
 * and the delimiter is the header line's own (tab, else comma).
 * Returns null when no header line carries both wanted columns. */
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

/**
 * The set's department → business-line map WITH the grade of
 * basis for each department (stage 2, 2026-12-02), from the
 * mapping table the set itself carries (a `BL_Code` column and
 * a `Key_Departments` column of comma-separated department
 * names) plus the line-name derivation (a department named
 * exactly after the line itself — the table's own BL_Name_CN
 * plus the department suffix 部）. Null when the set carries no
 * such table. A department named under two different lines —
 * from either source — is removed: ambiguous entries correct
 * nothing and ground nothing.
 */
export function parseBusinessLineDepartmentBasisMap(
  files: readonly BaselTextFile[],
): ReadonlyMap<string, { line: string; basis: Exclude<AgentBusinessLineBasis, 'judgment'> }> | null {
  const table = parseDelimitedTable(files, ['BL_Code', 'Key_Departments']);
  if (!table) return null;
  const codeIndex = table.header.indexOf('BL_Code');
  const departmentsIndex = table.header.indexOf('Key_Departments');
  const map = new Map<string, { line: string; basis: Exclude<AgentBusinessLineBasis, 'judgment'> }>();
  const ambiguous = new Set<string>();
  for (const row of table.rows) {
    const code = (row[codeIndex] ?? '').normalize('NFKC').trim();
    if (!/^BL\d+$/.test(code)) continue;
    for (const rawDepartment of (row[departmentsIndex] ?? '').split(/[,、，]/)) {
      const department = rawDepartment.normalize('NFKC').trim();
      if (!department) continue;
      const existing = map.get(department);
      if (existing !== undefined && existing.line !== code) {
        ambiguous.add(department);
      } else {
        map.set(department, { line: code, basis: 'table' });
      }
    }
  }
  for (const department of ambiguous) map.delete(department);
  // Line-name basis, merged under the same ambiguity discipline:
  // a derived name that collides with a different line's
  // assignment — from either source — is dropped, never
  // resolved by order.
  const nameTable = parseDelimitedTable(files, ['BL_Code', 'BL_Name_CN']);
  if (nameTable) {
    const nameCodeIndex = nameTable.header.indexOf('BL_Code');
    const nameIndex = nameTable.header.indexOf('BL_Name_CN');
    const derived = new Map<string, string>();
    const derivedAmbiguous = new Set<string>();
    for (const row of nameTable.rows) {
      const code = (row[nameCodeIndex] ?? '').normalize('NFKC').trim();
      if (!/^BL\d+$/.test(code)) continue;
      const lineName = (row[nameIndex] ?? '').normalize('NFKC').trim();
      if (!lineName) continue;
      const department = `${lineName}部`;
      const existing = derived.get(department);
      if (existing !== undefined && existing !== code) {
        derivedAmbiguous.add(department);
      } else {
        derived.set(department, code);
      }
    }
    for (const [department, code] of derived) {
      if (derivedAmbiguous.has(department)) continue;
      const existing = map.get(department);
      if (existing !== undefined && existing.line !== code) {
        map.delete(department);
      } else if (existing === undefined) {
        map.set(department, { line: code, basis: 'line-name' });
      }
    }
  }
  return map.size > 0 ? map : null;
}

/**
 * The set's department → business-line map, from the mapping
 * table the set itself carries. Null when the set carries no
 * such table. A department named under two different lines is
 * removed — ambiguous entries correct nothing.
 */
export function parseBusinessLineDepartmentMap(
  files: readonly BaselTextFile[],
): ReadonlyMap<string, string> | null {
  const basisMap = parseBusinessLineDepartmentBasisMap(files);
  if (!basisMap) return null;
  return new Map([...basisMap.entries()].map(([department, entry]) => [department, entry.line]));
}

/**
 * Each event's involved department, from the set's event table
 * (an `Event_ID` column and an `Involved_Department` column),
 * keyed by event id. Null when the set carries no such table.
 */
export function parseEventDepartments(
  files: readonly BaselTextFile[],
): ReadonlyMap<string, string> | null {
  const table = parseDelimitedTable(files, ['Event_ID', 'Involved_Department']);
  if (!table) return null;
  const idIndex = table.header.indexOf('Event_ID');
  const departmentIndex = table.header.indexOf('Involved_Department');
  const departments = new Map<string, string>();
  for (const row of table.rows) {
    const id = (row[idIndex] ?? '').trim();
    const department = (row[departmentIndex] ?? '').normalize('NFKC').trim();
    if (id && department && !departments.has(id)) departments.set(id, department);
  }
  return departments.size > 0 ? departments : null;
}

/** The output's business-line column: the required output
 * column the schema names for it, else a row key of that name.
 * Undefined when the output carries no business-line column at
 * all — then there is nothing to check. */
function businessLineColumnOf(
  rows: readonly AgentDataRow[],
  requiredOutputColumns?: readonly string[],
): string | undefined {
  const fromSchema = (requiredOutputColumns ?? []).find((column) => /business/i.test(column) && /line/i.test(column));
  if (fromSchema) return fromSchema;
  for (const row of rows) {
    const key = Object.keys(row).find((column) => /^business_?line$/i.test(column));
    if (key) return key;
  }
  return undefined;
}

/**
 * Checks the final rows against the set's department mapping,
 * correcting in place any row whose event's department the
 * mapping names for a different line. Returns null — and
 * touches nothing — when the set carries no mapping table, no
 * event-department table, or no business-line column: every
 * other set's behavior is unchanged.
 */
/** Distinctive activity markers per business line (stage 3
 * relay review), drawn from the mapping table's own line
 * descriptions and keywords and rendered in the event texts'
 * terms: BL1 underwriting/IPO/syndication, BL2 market
 * making/derivatives, BL3 personal deposits/cards/ATM, BL4
 * SME/corporate lending and trade/supply-chain finance, BL5
 * payment/clearing/remittance, BL6 custody/trust, BL7
 * portfolio/fund/wealth management, BL8 brokerage execution.
 * Generic words （交易/业务/转账） are deliberately excluded —
 * they occur across lines and would manufacture conflicts. */
const ACTIVITY_MARKERS_BY_LINE: Readonly<Record<string, readonly string[]>> = {
  BL1: ['并购', '承销', '银团', '首次公开发行'],
  BL2: ['做市', '衍生品', '自营交易', '外汇交易', '保证金交易'],
  BL3: ['信用卡', '个人贷款', '存款', '房贷', 'ATM', '现金存取'],
  BL4: ['供应链金融', '贸易融资', '中小企业', '企业贷款', '申请贷款', '流动资金'],
  BL5: ['支付结算', '清算', '汇款', '跨境支付', '资金划拨', '资金转移', '国际结算'],
  // BL6 custody is the client-asset compounds only: bare 托管
  // also means infrastructure hosting (OR044's systems were
  // "hosted on" a cloud platform — not the custody business).
  BL6: ['资产托管', '托管资产', '托管服务', '托管业务', '信托', '证券借贷', '注册登记'],
  BL7: ['资产组合', '投资组合', '资产管理', '基金管理', '财富管理', '养老金', '公募基金'],
  BL8: ['经纪', '网上交易', '证券委托', '佣金'],
};

/** Activity markers that do NOT determine their line on their
 * own (stage 3 round 3, DR-G22): the marker's activity falls
 * within two lines' definitions, and the fact that would
 * decide between them — stated in `missingFact` — is a fact
 * about the event the text may simply not give. A policy-gate
 * correction onto a line is deterministic only when at least
 * one stated marker of that line is NOT in this table (a
 * marker can also state the deciding fact itself, as 中小企业
 * states the borrower's size). When the single stated other
 * activity rests on these markers alone, the gate does not
 * correct; the case is recorded as an unresolved conflict
 * naming the candidates and the missing fact. Generic lending
 * vocabulary （申请贷款 / 企业贷款 / 流动资金） sits inside
 * both BL4's definition (lending to small and mid-sized
 * enterprises) and BL1's (large-corporate and syndicated
 * lending), so a loan application alone never determines the
 * line. */
const INDETERMINATE_ACTIVITY_MARKERS: ReadonlyMap<string, { alsoWithin: string; missingFact: string }> = new Map([
  ['申请贷款', { alsoWithin: 'BL1', missingFact: 'the size of the borrowing enterprise and the form of the loan (a syndicated or large-corporate facility falls under BL1; lending to a small or mid-sized enterprise falls under BL4)' }],
  ['企业贷款', { alsoWithin: 'BL1', missingFact: 'the size of the borrowing enterprise and the form of the loan (a syndicated or large-corporate facility falls under BL1; lending to a small or mid-sized enterprise falls under BL4)' }],
  ['流动资金', { alsoWithin: 'BL1', missingFact: 'the size of the borrowing enterprise and the form of the loan (a syndicated or large-corporate facility falls under BL1; lending to a small or mid-sized enterprise falls under BL4)' }],
]);

/** The business lines whose distinctive activity the event
 * text states, with the markers found (line order). */
export function scanBusinessLineActivity(description: string): { line: string; markers: string[] }[] {
  const found: { line: string; markers: string[] }[] = [];
  for (const [line, markers] of Object.entries(ACTIVITY_MARKERS_BY_LINE)) {
    const present = markers.filter((marker) => description.includes(marker));
    if (present.length > 0) found.push({ line, markers: present });
  }
  return found;
}

/** The additional information that would settle an unapproved
 * exception, keyed to the department's kind (the relay
 * review's per-kind list). */
function exceptionNeededInfo(department: string): string {
  if (/人力资源|人事/.test(department)) return 'which business line the affected employees / the post in question belong to';
  if (/信息技术|信息科技|数据/.test(department)) return 'which business lines the affected system or facility serves, and how the loss is allocated among them';
  if (/财务/.test(department)) return 'the loss-allocation policy for shared corporate functions — which business line bears a head-office function\'s loss';
  if (/研究/.test(department)) return 'which business the research service is provided to or supports';
  if (/运营/.test(department)) return 'which business the affected facility or process serves, and how the loss is allocated';
  return 'a mapping-table entry naming the department, or materials tying the department\'s work to a specific business line';
}

export function applyBusinessLineDepartmentCheck(input: {
  files: readonly BaselTextFile[];
  rows: AgentDataRow[];
  keyField: string;
  requiredOutputColumns?: readonly string[];
}): AgentBusinessLineCheck | null {
  const departmentMap = parseBusinessLineDepartmentBasisMap(input.files);
  if (!departmentMap) return null;
  const departmentByEvent = parseEventDepartments(input.files);
  if (!departmentByEvent) return null;
  const column = businessLineColumnOf(input.rows, input.requiredOutputColumns);
  if (!column) return null;
  const corrections: AgentBusinessLineCorrection[] = [];
  const policyCorrections: AgentBusinessLineCorrection[] = [];
  const unmappedDepartments: string[] = [];
  const unmappedEvents: AgentBusinessLineUnmappedEvent[] = [];
  const eventBases: AgentBusinessLineEventBasis[] = [];
  const reviewNotes: AgentBusinessLineReviewNote[] = [];
  const exceptions: AgentBusinessLineException[] = [];
  const conflicts: AgentBusinessLineConflict[] = [];
  const descriptions = parseEventDescriptions(input.files);
  for (const row of input.rows) {
    const key = (row[input.keyField] ?? '').trim();
    if (!key) continue;
    const department = departmentByEvent.get(key);
    if (!department) continue;
    const description = descriptions?.get(key) ?? '';
    const activity = scanBusinessLineActivity(description);
    const mapped = departmentMap.get(department);
    if (mapped === undefined) {
      const assigned = (row[column] ?? '').normalize('NFKC').trim();
      if (!unmappedDepartments.includes(department) && unmappedDepartments.length < UNMAPPED_DEPARTMENTS_MAX) {
        unmappedDepartments.push(department);
      }
      if (unmappedEvents.length < UNMAPPED_EVENTS_MAX) {
        unmappedEvents.push({ key, department, assigned });
      }
      const ownActivity = activity.find((entry) => entry.line === assigned);
      const otherActivity = activity.find((entry) => entry.line !== assigned);
      if (ownActivity) {
        // The text itself states the assigned line's activity:
        // grounded by the text although no department basis
        // exists (OR013/OR027's shape).
        eventBases.push({ key, department, basis: 'activity', assigned });
      } else if (otherActivity) {
        // The text states a different line's activity: a
        // department/activity conflict with no department
        // basis at all (OR045's shape). The gate does not
        // correct here (round 3, DR-G23): there is no
        // department-based value for the stated activity to
        // govern over, and the activity the text names is the
        // affected service — which line BEARS the loss is a
        // further fact the text does not state. The conflict
        // therefore records what is stated, what is missing,
        // and the candidates, without asserting an unstated
        // possibility (the earlier "the full scope may span
        // both" wording claimed a possibility the source text
        // nowhere supports).
        eventBases.push({ key, department, basis: 'judgment', assigned });
        conflicts.push({
          key,
          department,
          assigned,
          assignedBasis: 'judgment',
          activityLine: otherActivity.line,
          activityMarkers: otherActivity.markers,
          implied: `no department basis exists for this value — it rests on judgment alone. The text states a ${otherActivity.line} activity (${otherActivity.markers.join('/')}) and no ${assigned} activity, but which line bears the loss is not determined by the text: the stated activity names the affected service, and the text does not state the line the loss is booked under. The value is left as classified and recorded as unresolved (candidates: ${otherActivity.line} / ${assigned}; missing fact: the business line the loss is booked under)`,
        });
      } else {
        eventBases.push({ key, department, basis: 'judgment', assigned });
        exceptions.push({ key, department, assigned, needed: exceptionNeededInfo(department) });
      }
      // Occurrence-versus-impact review note (stage 3): a
      // system failure recorded under a shared-service
      // department whose text states a bank-wide branch impact
      // — the department where the failure occurred is not
      // necessarily the business line that bears the loss.
      const failureMarkers = ['系统', '故障', '中断', '瘫痪', '停机'].filter((marker) => description.includes(marker));
      const impactMarkers = ['全行', '网点', '柜面'].filter((marker) => description.includes(marker));
      if (failureMarkers.length > 0 && impactMarkers.length > 0) {
        reviewNotes.push({
          key,
          department,
          assigned,
          note: `the failure occurred in ${department} (a shared-service department; markers: ${failureMarkers.join('/')}) while the recorded impact fell on branch operations bank-wide (markers: ${impactMarkers.join('/')}) — the department where a failure occurs is not necessarily the business line that bears the loss, so this judgment-based assignment requires review`,
        });
      }
      continue;
    }
    const current = (row[column] ?? '').normalize('NFKC').trim();
    if (current !== mapped.line) {
      corrections.push({ key, department, from: current, to: mapped.line });
      row[column] = mapped.line;
    }
    // Department/activity conflict (OR016/OR028's shape): the
    // department basis assigns one line while the text states
    // a different line's distinctive activity and none of the
    // assigned line's. The policy gate (B-2, stage 3 re-rerun)
    // reconciles the policy-implied value with the CSV value
    // mechanically: when the text states exactly ONE other
    // line's activity AND that activity determines the line on
    // the facts stated, the policy deterministically implies
    // that line and the row is corrected onto it — the gate
    // does not rewrite on a judgment call. Determinacy (round
    // 3, DR-G22): a correction target must follow from facts
    // actually in the text; when the single stated activity
    // rests only on markers that fall within two lines'
    // definitions (INDETERMINATE_ACTIVITY_MARKERS — generic
    // lending vocabulary is both BL1 and BL4 territory), the
    // deciding fact is missing from the text, so the gate does
    // NOT correct and records an unresolved conflict naming
    // the candidates and the missing fact. When the text
    // states several lines' activities, the policy determines
    // no single line (rule (2): the table governs) and no
    // conflict is recorded.
    const ownActivity = activity.find((entry) => entry.line === mapped.line);
    const otherActivities = activity.filter((entry) => entry.line !== mapped.line);
    const singleOther = !ownActivity && otherActivities.length === 1 ? otherActivities[0] : undefined;
    const indeterminate = singleOther
      ? singleOther.markers
        .map((marker) => ({ marker, info: INDETERMINATE_ACTIVITY_MARKERS.get(marker) }))
        .filter((entry) => entry.info !== undefined)
      : [];
    const determinative = singleOther
      ? singleOther.markers.filter((marker) => !INDETERMINATE_ACTIVITY_MARKERS.has(marker))
      : [];
    if (singleOther && determinative.length > 0) {
      const activityLine = singleOther.line;
      policyCorrections.push({ key, department, from: mapped.line, to: activityLine });
      row[column] = activityLine;
      eventBases.push({ key, department, basis: 'activity', assigned: activityLine });
    } else if (singleOther && indeterminate.length > 0) {
      const first = indeterminate[0];
      const missingFact = first?.info?.missingFact ?? '';
      const alsoWithin = first?.info?.alsoWithin ?? '';
      conflicts.push({
        key, department, assigned: mapped.line, assignedBasis: mapped.basis,
        activityLine: singleOther.line, activityMarkers: singleOther.markers,
        implied: `the stated activity does not determine the line on the facts given: ${indeterminate.map((entry) => entry.marker).join('/')} falls within both ${singleOther.line} and ${alsoWithin}, and the text does not state ${missingFact}. The assignment is left as classified and recorded as unresolved (candidates: ${mapped.line} / ${singleOther.line}; missing fact: ${missingFact})`,
      });
      eventBases.push({ key, department, basis: mapped.basis, assigned: mapped.line });
    } else {
      // Several lines' activities (or none of the assigned
      // line's, with no single other line either): the policy's
      // rule (2) — where the activity is ambiguous, the mapping
      // table's department entry governs — so the value stands
      // and no conflict is recorded.
      eventBases.push({ key, department, basis: mapped.basis, assigned: mapped.line });
    }
  }
  return { corrections, policyCorrections, unmappedDepartments, unmappedEvents, eventBases, reviewNotes, exceptions, conflicts };
}
