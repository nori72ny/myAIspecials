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
 * - the primary cause for composite events: an external
 *   deception plus a bank-side verification failure settles
 *   as EL2 ONLY when the primary-cause evidence is complete —
 *   an external actor is deterministically identified as the
 *   deception's author. When it is not (the false instrument
 *   is named but its author is not, and the text states the
 *   loss through the bank's failure to verify), the event is
 *   flagged for re-judgment with both candidates (EL2/EL7)
 *   and the grounds for each recorded — the stage-3 relay
 *   review showed an automatic overwrite asserting a cause
 *   ranking the materials never established (OR054).
 * - the client-duty axis (stage 3): a breach of the
 *   professional duty owed to clients (fiduciary breach,
 *   conflict of interest, improper recommendation, selling
 *   continued after the client's refusal) is EL4 as the
 *   primary cause. When the same text ALSO states an
 *   intentional falsification of records by staff — itself an
 *   EL1 ground — the two readings genuinely compete and the
 *   materials do not rank them: the event is a boundary case,
 *   flagged with both grounds and both candidates recorded,
 *   never silently flipped (OR026, per the relay review's
 *   adjudication; OR028/OR033 carry no competing ground and
 *   are corrected).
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
  | 'internal-fraud'
  | 'client-duty-breach'
  | 'client-duty-boundary';

export type AgentEventCategoryCheckEntry = {
  key: string;
  /** The category the row carries after the check. */
  assigned: string;
  outcome: 'classifier' | 'corrected' | 'flagged';
  rule?: AgentEventCategoryRule;
  from?: string;
  /** The deterministic reason, naming the signals found. */
  reason: string;
  /** The source description's opening (stage 3): the audit
   * record quotes what the classification rests on, so a
   * reader can trace the judgment to the original text. */
  excerpt?: string;
  /** The assigned category's own definition from the set's
   * category table (stage 3), quoted next to the judgment. */
  definition?: string;
  /** Why the neighbouring categories were not chosen (stage
   * 3), derived from the same marker scan: which axes were
   * tested and what they found. */
  alternatives?: string;
  /** For a flagged event whose primary cause the materials
   * do not settle: the candidate categories between which a
   * human re-judgment must choose (stage 3 relay review). */
  candidates?: string[];
};

export type AgentEventCategoryCheck = {
  /** One entry per checked event (row order) — the single
   * source the report's counts are derived from. */
  entries: AgentEventCategoryCheckEntry[];
  corrections: { key: string; from: string; to: string; rule: AgentEventCategoryRule }[];
  flagged: { key: string; assigned: string; reason: string; candidates?: string[] }[];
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
/** System / configuration-error markers (stage 3, 3-3): a
 * setting, parameter or threshold stated to be wrong. This
 * family is deliberately SEPARATE from the operational-error
 * markers above: it never corrects and never flags. Its role
 * is comparative — a parameter-setting error is EL7
 * (execution / process management) territory, so when the
 * classifier has placed such an event in EL4 the audit record
 * must show the EL4/EL7 comparison instead of reporting
 * "operational error: none" (OR058: an AML monitoring
 * threshold set wrong, classified EL4 with the EL7 reading
 * never examined). */
const CONFIGURATION_ERROR_MARKERS: readonly string[] = ['设置有误', '设置错误', '设定有误', '设定错误', '参数有误', '配置有误', '配置错误'];
/** Client-data aspect markers (stage 3, 3-3): the event
 * involves clients' data or privacy — an EL4 aspect (the duty
 * owed to clients over their data). When the same text states
 * an internal actor's unauthorized gain, the primary-cause
 * judgment between the internal fraud (EL1) and this aspect
 * must be recorded explicitly (OR005). */
const CLIENT_DATA_MARKERS: readonly string[] = ['客户数据库', '客户数据', '客户信息', '个人信息', '隐私'];

/** Positive grounding markers per category (stage 3 round 3,
 * DR-G24): the concrete facts in an event text that fall
 * under the category's own definition. The classification
 * reasons are built from these — a reason must tie the
 * assignment to the specific act, cause and loss the text
 * states, not merely report that no contradiction was found
 * (the boilerplate the re-evaluation kept citing: "No
 * deception or operational-error markers; no deterministic
 * inconsistency detected"). Grounding is textual only: it
 * never corrects, flags or changes an outcome. */
const CATEGORY_GROUNDING_MARKERS: Readonly<Record<string, { markers: readonly string[]; gloss: string }>> = {
  EL3: {
    markers: ['工伤', '职业病', '劳动仲裁', '劳动合同', '就业歧视', '社会保险', '骚扰', '消防', '安全隐患', '安全生产', '过度疲劳', '急救'],
    gloss: 'employment-practice and workplace-safety facts (work injury, occupational disease, labour dispute, discrimination, harassment, a fire-safety hazard)',
  },
  EL5: {
    markers: ['洪水', '台风', '火灾', '爆炸', '自然灾害', '损毁', '烧毁', '报废', '撞击', '地震'],
    gloss: 'damage to physical assets (flood, typhoon, fire, explosion or collision destroying premises, archives or equipment)',
  },
  EL6: {
    markers: ['系统故障', '业务中断', '系统中断', '中断', '崩溃', '宕机', '兼容性', '同步异常', '锁竞争', '无法正常办理'],
    gloss: 'business-disruption and system-failure facts (an outage, crash or incompatibility halting business)',
  },
  EL7: {
    markers: ['延误', '逾期', '遗漏', '差错', '偏差', '失误', '过期', '未更新', '不一致', '映射错误', '公式引用'],
    gloss: 'execution, delivery and process-management facts (a delay, omission, miscalculation or stale parameter in processing)',
  },
};
/** Client-duty (EL4) primary-cause markers (stage 3): the
 * set's own EL4 definition names fiduciary breach, conflict of
 * interest, unsuitable/improper recommendation and unfair
 * sales practice. These phrases state a breach of the duty
 * owed to clients as the loss's cause; calibrated against the
 * set, they occur only in client-duty events. Selling that
 * continues after the client's explicit refusal is the same
 * breach in pair form (refusal marker + selling marker). */
const CLIENT_DUTY_STRONG_MARKERS: readonly string[] = [
  '利益冲突', '不当推荐', '不当销售', '误导销售', '未按照约定', '未按约定', '超比例配置', '违反约定', '产品缺陷', '不当披露',
];
const CLIENT_REFUSAL_MARKERS: readonly string[] = ['客户明确拒绝', '客户拒绝', '明确拒绝'];
const SELLING_MARKERS: readonly string[] = ['推销', '营销', '销售'];
/** Weaker client-duty aspect markers: they support an EL4 the
 * classifier already chose; alone they never flip a category. */
const CLIENT_DUTY_WEAK_MARKERS: readonly string[] = ['误导性', '适当性', '隐私'];
/** Misappropriation markers strong enough to rival a
 * client-duty reading: when both families are present the
 * primary cause is genuinely ambiguous and the event is
 * flagged rather than flipped. */
const MISAPPROPRIATION_STRONG_MARKERS: readonly string[] = ['挪用', '侵占', '盗取'];
/** Record-falsification markers, named as the secondary
 * factor when a client-duty breach is the primary cause
 * (stage 3, OR026's shape: the falsified consent record
 * serves the unfair sale; it is not the loss's cause). */
const RECORD_FALSIFICATION_MARKERS: readonly string[] = ['篡改', '标注为同意', '伪造记录', '虚假记录'];

function markersFound(text: string, markers: readonly string[]): string[] {
  return markers.filter((marker) => text.includes(marker));
}

/** Actor-attribution masking (stage 3 relay review): compound
 * words that CONTAIN an actor marker without naming that actor
 * — internal roles built on 客户 (客户经理 a relationship
 * manager, 客户服务中心 a service centre) and referenced
 * parties （核心企业 the core enterprise whose letter is being
 * verified) — are replaced, length-preserving so marker
 * positions stay valid, before the actor scan reads the text.
 * Without this, OR054's relationship manager made an internal
 * verification failure look like an external deception. */
const ACTOR_MASK_REPLACEMENTS: readonly (readonly [string, string])[] = [
  ['客户服务中心', '内部服务中心'],
  ['客户服务部', '内部服务部'],
  ['客户经理', '内部岗位'],
  ['客户服务', '内部服务'],
  ['核心企业', '核心单位'],
  ['客户部', '内部部'],
];

function maskActorCompounds(text: string): string {
  let masked = text;
  for (const [from, to] of ACTOR_MASK_REPLACEMENTS) {
    masked = masked.split(from).join(to);
  }
  return masked;
}

/** The set's category definitions (Category_Code → name and
 * definition), from its own category table when present. */
export function parseCategoryDefinitions(
  files: readonly BaselTextFile[],
): ReadonlyMap<string, { name: string; definition: string }> | null {
  const table = parseDelimitedTable(files, ['Category_Code', 'Definition']);
  if (!table) return null;
  const codeIndex = table.header.indexOf('Category_Code');
  const nameIndex = table.header.indexOf('Category_Name_EN');
  const definitionIndex = table.header.indexOf('Definition');
  const definitions = new Map<string, { name: string; definition: string }>();
  for (const row of table.rows) {
    const code = (row[codeIndex] ?? '').trim();
    if (!code || definitions.has(code)) continue;
    definitions.set(code, {
      name: nameIndex >= 0 ? (row[nameIndex] ?? '').trim() : '',
      definition: (row[definitionIndex] ?? '').trim(),
    });
  }
  return definitions.size > 0 ? definitions : null;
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
  const definitions = parseCategoryDefinitions(input.files);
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
    const dutyStrong = markersFound(description, CLIENT_DUTY_STRONG_MARKERS);
    const refusalPair = markersFound(description, CLIENT_REFUSAL_MARKERS).length > 0
      && markersFound(description, SELLING_MARKERS).length > 0;
    const dutyMarkers = [
      ...dutyStrong,
      ...(refusalPair ? ['continued selling after the client\'s explicit refusal'] : []),
    ];
    const dutyWeak = markersFound(description, CLIENT_DUTY_WEAK_MARKERS);
    const misappropriation = markersFound(description, MISAPPROPRIATION_STRONG_MARKERS);
    const failures = markersFound(description, VERIFICATION_FAILURE_MARKERS);
    const configErrors = markersFound(description, CONFIGURATION_ERROR_MARKERS);
    const gains = markersFound(description, INTERNAL_GAIN_MARKERS);
    const clientData = markersFound(description, CLIENT_DATA_MARKERS);
    // The stage-3 audit record: every entry carries the source
    // excerpt, the assigned category's own definition, and the
    // axis scan from which "why not the neighbouring
    // categories" is answered.
    const scanAlternatives = `Axes scanned — deception: ${deception.length > 0 ? deception.join('/') : 'none'}; operational error: ${errors.length > 0 ? errors.join('/') : 'none'}; system/configuration error: ${configErrors.length > 0 ? configErrors.join('/') : 'none'}; client-duty breach: ${dutyMarkers.length > 0 ? dutyMarkers.join('/') : 'none'}; bank-side verification failure: ${failures.length > 0 ? failures.join('/') : 'none'}.`;
    // The concrete text basis of the assigned category
    // (DR-G24): the grounding facts the text states for the
    // assigned category, quoted by their markers; when no
    // grounding marker family matches, the text's operative
    // clause itself, quoted verbatim. A classification reason
    // is built on this basis, never on the absence of a
    // contradiction alone.
    const textBasis = (): string => {
      const grounding = CATEGORY_GROUNDING_MARKERS[assigned];
      const found = grounding ? markersFound(description, grounding.markers) : [];
      if (grounding && found.length > 0) {
        return `Text basis: the event text states ${found.join('/')} — ${grounding.gloss}, which fall under the assigned category ${assigned}`;
      }
      const clause = (description.split(/[，。；]/)[0] ?? '').trim();
      const quoted = clause.length >= 8 ? clause : description.slice(0, 40).trim();
      return `Text basis: the event text describes "${quoted}" — the operative facts on which the classifier's ${assigned} assignment rests`;
    };
    const record = (entry: AgentEventCategoryCheckEntry): void => {
      const definitionEntry = definitions?.get(entry.assigned);
      entries.push({
        ...entry,
        excerpt: description.slice(0, 90),
        ...(definitionEntry
          ? { definition: `${entry.assigned} ${definitionEntry.name} — ${definitionEntry.definition.slice(0, 220)}` }
          : {}),
        alternatives: entry.alternatives ?? scanAlternatives,
      });
    };
    const correct = (to: string, rule: AgentEventCategoryRule, reason: string, alternatives?: string): void => {
      corrections.push({ key, from: assigned, to, rule });
      row[column] = to;
      record({ key, assigned: to, outcome: 'corrected', rule, from: assigned, reason, ...(alternatives ? { alternatives } : {}) });
    };
    // Axis 2 (intent) first: an operational slip with no
    // deception is an execution error, never a fraud — whoever
    // committed it.
    if (errors.length > 0 && deception.length === 0) {
      if (assigned === 'EL1' || assigned === 'EL2') {
        correct('EL7', 'unintentional-error',
          `Unintentional operational error (markers: ${errors.join('/')}); no deception markers — an execution/process failure, not fraud.`);
      } else {
        record({ key, assigned, outcome: 'classifier', reason: `Operational error stated in the text (markers: ${errors.join('/')}): an unintentional execution slip with no deception markers — the stated facts are consistent with the assigned category ${assigned}.` });
      }
      continue;
    }
    // Client-duty axis (stage 3): a breach of the professional
    // duty owed to clients — fiduciary breach, conflict of
    // interest, improper recommendation, selling continued
    // after the client's explicit refusal — is the PRIMARY
    // cause when its markers state it, even when a secondary
    // aspect (a record falsified to serve the sale) is also
    // present. The stage-3 review's three misses all had this
    // shape and had been pulled to EL1/EL7 by the secondary
    // aspect or by a process reading.
    if (dutyMarkers.length > 0) {
      const falsification = markersFound(description, RECORD_FALSIFICATION_MARKERS);
      if (falsification.length > 0) {
        // Boundary case (stage 3 relay adjudication, OR026):
        // the client-duty breach (EL4 ground) and the staff's
        // intentional falsification of the record (EL1 ground)
        // are both stated, and the materials do not rank them
        // — the primary cause is a human judgment, so the
        // value stands and the boundary is recorded with both
        // grounds, whichever side it currently sits on.
        const candidates = [...new Set([assigned, 'EL4', 'EL1'])];
        const reason = `Boundary case between EL1 and EL4. EL4 ground: a breach of the duty owed to clients (markers: ${dutyMarkers.join('/')}). EL1 ground: an intentional falsification of records by staff (markers: ${falsification.join('/')}). The materials state both acts and do not establish which was the primary cause of the loss, so the category is not settled deterministically; left as classified and flagged for re-judgment.`;
        flagged.push({ key, assigned, reason, candidates });
        record({ key, assigned, outcome: 'flagged', rule: 'client-duty-boundary', reason, candidates });
      } else if (misappropriation.length > 0) {
        const reason = `Client-duty markers (${dutyMarkers.join('/')}) and misappropriation markers (${misappropriation.join('/')}) are both present; the primary cause cannot be attributed deterministically; left as classified and flagged for re-judgment.`;
        flagged.push({ key, assigned, reason });
        record({ key, assigned, outcome: 'flagged', reason });
      } else if (assigned !== 'EL4') {
        correct('EL4', 'client-duty-breach',
          `Primary cause is a breach of the professional duty owed to clients (markers: ${dutyMarkers.join('/')}) — the set's EL4 covers fiduciary breach, conflict of interest, improper recommendation and unfair sales practice.`,
          'EL1 was not retained: no internal-fraud authorship is stated as the loss\'s cause; EL7 was not retained: no operational-error markers — a deliberate breach of duty toward clients, not a processing slip.');
      } else {
        record({ key, assigned, outcome: 'classifier', reason: `Client-duty markers present (${dutyMarkers.join('/')}); consistent with EL4.` });
      }
      continue;
    }
    if (deception.length === 0) {
      if (configErrors.length > 0 && (assigned === 'EL4' || assigned === 'EL7')) {
        // EL4/EL7 comparison (stage 3, 3-3; OR058's shape): the
        // concrete failure the text states is a system or
        // parameter setting error — EL7 territory — while the
        // EL4 reading rests on the duty the failed system
        // serves. Neither side is deterministically decisive
        // (no client-duty markers are stated, and a setting
        // error inside a duty-bearing system is not a plain
        // processing slip either), so the value stands and
        // BOTH grounds are recorded; the old record reported
        // "operational error: none" and never examined EL7.
        const comparison = assigned === 'EL4'
          ? `EL4/EL7 comparison — EL7 ground: the concrete failure stated in the text is a system/parameter setting error (markers: ${configErrors.join('/')}), an execution and process-management failure, which is EL7's territory. EL4 ground: no client-duty markers are stated in the text (the client-duty scan found none); the EL4 assignment rests on the classifier's reading of the duty the failed system serves (a monitoring/compliance obligation owed in the bank's business practices). The materials state the setting error directly and do not rank the duty aspect above the process error, so the value is not changed deterministically; both grounds are recorded for the reviewer.`
          : `EL4/EL7 comparison — EL7 ground: the concrete failure stated in the text is a system/parameter setting error (markers: ${configErrors.join('/')}), an execution and process-management failure, consistent with EL7. EL4 considered: no client-duty markers are stated in the text, and no failure of a professional obligation toward clients is described; the duty the system serves does not displace the stated setting error as the primary cause.`;
        record({
          key, assigned, outcome: 'classifier',
          reason: `System/configuration-error markers present (${configErrors.join('/')}); the EL4/EL7 comparison is recorded in the alternatives — no deterministic override.`,
          alternatives: comparison,
        });
      } else if (assigned === 'EL1' && gains.length > 0 && clientData.length > 0) {
        // Primary-cause judgment (stage 3, 3-3; OR005's
        // shape): internal staff acting without authorization
        // for personal gain exfiltrated client data. The EL4
        // aspect (the duty owed to clients over their data) is
        // real but is the OBJECT of the misappropriation, not
        // a failure of a professional service owed to clients;
        // the primary cause is the internal fraud. The old
        // record stated neither side.
        record({
          key, assigned, outcome: 'classifier',
          reason: `Primary-cause judgment: the loss event was authored by internal staff acting without authorization for personal gain (markers: ${gains.join('/')}), who exfiltrated client data (markers: ${clientData.join('/')}). The primary cause is the internal fraud (EL1); the judgment and the EL4 aspect are recorded in the alternatives.`,
          alternatives: `EL4 considered: the act breaches the duty owed to clients over their data (${clientData.join('/')}), an EL4 aspect of the event. It does not displace EL1 as the primary cause: the breach arises from the staff's intentional misappropriation itself, not from a failure to meet a professional obligation in serving clients (no advice, sale, suitability or fiduciary-service failure is stated). Primary cause: EL1 (internal fraud); the client-data breach is its object and consequence.`,
        });
      } else if (assigned === 'EL4' && dutyWeak.length > 0) {
        record({ key, assigned, outcome: 'classifier', reason: `Client-duty aspect markers present (${dutyWeak.join('/')}): the client-facing conduct the text states is what EL4 (clients, products & business practices) covers.` });
      } else {
        record({ key, assigned, outcome: 'classifier', reason: `${textBasis()}. The deterministic scan found no deception, client-duty or operational-error signals that would displace the assigned category.` });
      }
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
    // Actor attribution reads the masked text (internal-role
    // and referenced-party compounds removed), so a 客户经理
    // never counts as the external actor 客户.
    const maskedDescription = maskActorCompounds(description);
    const prefix = maskedDescription.slice(0, firstDeceptionIndex);
    const windowAfter = maskedDescription.slice(firstDeceptionIndex, firstDeceptionIndex + 8);
    const externalBefore = markersFound(prefix, EXTERNAL_ACTOR_MARKERS);
    const internalBefore = markersFound(prefix, INTERNAL_ACTOR_MARKERS);
    const externalNear = externalBefore.length > 0
      ? externalBefore
      : markersFound(windowAfter, EXTERNAL_ACTOR_MARKERS);
    const internalAuthored = internalBefore.length > 0 && externalBefore.length === 0;
    const externalAuthored = externalNear.length > 0 && internalBefore.length === 0;
    const internalFraud = internalAuthored || (internalBefore.length > 0 && gains.length > 0 && externalBefore.length === 0);
    if (failures.length > 0 && deception.length > 0) {
      // Composite event (stage 3 relay adjudication): an
      // external deception plus a bank-side verification
      // failure. The primary cause settles deterministically
      // ONLY when an external actor is identified as the
      // deception's author; otherwise the materials state the
      // loss through the verification failure and merely name
      // a false instrument — who fabricated it, and whether
      // the deception rather than the failure caused the loss,
      // is not established, so both candidates are recorded
      // and the value stands for human re-judgment (OR054).
      if (externalAuthored) {
        if (assigned !== 'EL2') {
          correct('EL2', 'primary-cause-external',
            `Primary cause is the external party's deception (markers: ${deception.join('/')}; actor markers: ${externalNear.join('/')}); the bank-side verification failure (${failures.join('/')}) is a contributing factor, not the primary cause.`);
        } else {
          record({ key, assigned, outcome: 'classifier', reason: `External deception (markers: ${deception.join('/')}; actor markers: ${externalNear.join('/')}) with a bank-side verification failure (markers: ${failures.join('/')}): the primary cause is the external party's deception, consistent with EL2; the verification failure is a contributing factor.` });
        }
      } else {
        const candidates = [...new Set([assigned, 'EL2', 'EL7'])];
        const reason = `Composite event: a false instrument is named (deception markers: ${deception.join('/')}) and the text states the loss through a bank-side verification failure (markers: ${failures.join('/')}), but no external actor is identified as the deception's author — the primary-cause evidence is incomplete (who fabricated the instrument, and why the verification failure should not be the primary classification, are not established in the materials). Candidates: EL2 (external fraud, if the deception originated the loss) / EL7 (execution & delivery — the stated verification failure). Left as classified and flagged for re-judgment.`;
        flagged.push({ key, assigned, reason, candidates });
        record({ key, assigned, outcome: 'flagged', rule: 'primary-cause-external', reason, candidates });
      }
      continue;
    }
    if (internalFraud) {
      if (assigned === 'EL2') {
        correct('EL1', 'internal-fraud',
          `Deception authored by internal staff (actor markers before the deception: ${internalBefore.join('/')}); corrected to EL1 (internal fraud).`);
      } else {
        record({ key, assigned, outcome: 'classifier', reason: `Internal authorship of the deception is stated in the text (deception markers: ${deception.join('/')}; actor markers before the deception: ${internalBefore.join('/')}) — the stated facts are consistent with the assigned category ${assigned}.` });
      }
      continue;
    }
    if (externalAuthored) {
      if (assigned === 'EL1' || assigned === 'EL7') {
        correct('EL2', 'external-fraud',
          `Deception by an external party (markers: ${deception.join('/')}; actor markers: ${externalNear.join('/')}); EL1 is fraud by internal staff and EL7 is process failure — neither fits an external fraud's primary cause.`);
      } else {
        record({ key, assigned, outcome: 'classifier', reason: `External deception stated in the text (markers: ${deception.join('/')}; actor markers: ${externalNear.join('/')}) — the stated facts are consistent with the assigned category ${assigned}.` });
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
    record({
      key,
      assigned,
      outcome: 'flagged',
      reason: `Deception markers (${deception.join('/')}) present, but the fraud actor cannot be attributed deterministically; left as classified and flagged for re-judgment.`,
    });
  }
  return { entries, corrections, flagged };
}
