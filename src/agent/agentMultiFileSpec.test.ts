// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  extractAttachmentOutputFileSpecs,
  renderExecutionLog,
  renderRowsCsvWithColumns,
} from './agentMultiFileSpec.js';
import { computeBaselBia } from './agentBaselBia.js';
import { applyEventCategoryCheck } from './agentBaselEventCategories.js';
import type { AgentDataRow } from './agentAttachmentData.js';

const BASEL_GOAL = [
  'Write final files under `output/`:',
  '',
  '- `classified_events.csv`',
  '- `capital_calculation.json`',
  '- `execution_log.txt`',
  '',
  '`classified_events.csv` must contain exactly one row for each input event.',
].join('\n');

describe('extractAttachmentOutputFileSpecs', () => {
  it('lists the Basel deliverables in goal order with their formats', () => {
    expect(extractAttachmentOutputFileSpecs(BASEL_GOAL)).toEqual([
      { filename: 'classified_events.csv', format: 'csv' },
      { filename: 'capital_calculation.json', format: 'json' },
      { filename: 'execution_log.txt', format: 'txt' },
    ]);
  });

  it('keeps a single output/<name> specification working', () => {
    expect(extractAttachmentOutputFileSpecs('Write the result to output/root_cause_analysis.json please.')).toEqual([
      { filename: 'root_cause_analysis.json', format: 'json' },
    ]);
  });

  it('scopes to the Required Outputs section and never lists schema inputs', () => {
    const goal = [
      'Classify the events in the attached files.',
      '',
      '## Visible Inputs',
      '- classified_events.schema.csv: the output schema of the classified events deliverable.',
      '- capital_calculation.schema.json: the output schema of the capital calculation deliverable.',
      '- execution_log.schema.txt: the format of the execution log deliverable.',
      '',
      '## Required Outputs',
      '1. classified_events.csv columns: Event_ID,Loss_Event_Category',
      '2. capital_calculation.json fields: alpha_coefficient',
      '3. execution_log.txt in the format of execution_log.schema.txt.',
    ].join('\n');
    expect(extractAttachmentOutputFileSpecs(goal)).toEqual([
      { filename: 'classified_events.csv', format: 'csv' },
      { filename: 'capital_calculation.json', format: 'json' },
      { filename: 'execution_log.txt', format: 'txt' },
    ]);
  });

  it('deduplicates and returns nothing when no deliverable is named', () => {
    expect(extractAttachmentOutputFileSpecs('Analyse the data. Also see classified_events.csv and classified_events.csv.')).toEqual([
      { filename: 'classified_events.csv', format: 'csv' },
    ]);
    expect(extractAttachmentOutputFileSpecs('Analyse the data.')).toEqual([]);
  });
});

describe('renderRowsCsvWithColumns', () => {
  it('renders in the fixed column order with CSV escaping', () => {
    const csv = renderRowsCsvWithColumns(
      [{ b: 'x,y', a: '1' }],
      ['a', 'b', 'c'],
    );
    expect(csv).toBe('a,b,c\n1,"x,y",');
  });
});

describe('renderExecutionLog', () => {
  it('describes the files, the rules and the BIA steps with real numbers', () => {
    const bia = computeBaselBia({
      alphaText: '0.15',
      grossIncomeByYear: { '2021': 2850000000, '2022': 3120000000, '2023': -456000000 },
    });
    const log = renderExecutionLog({
      files: [{ name: 'events.tsv', kind: 'table', rowCount: 60, charCount: 4918 }],
      outputs: ['classified_events.csv', 'capital_calculation.json', 'execution_log.txt'],
      requiredColumns: ['Event_ID', 'Loss_Event_Category'],
      coverage: { totalChunks: 8, processedChunks: 8, keyCount: 60 },
      bia,
    });
    expect(log).toContain('events.tsv');
    expect(log).toContain('298500000');
    expect(log).toContain('execution_log.txt');
    expect(log).not.toContain('Business lines without a mapping-table basis');
    expect(log).not.toContain('Business-line check:');
    // Stage-3 cross-check: the negative year's treatment
    // states its basis explicitly.
    expect(log).toContain('- Basis for the non-positive year(s): 2023 (-456000000 CNY) enter(s) the positive sum as 0 and still count(s) in the 3-year denominator, following the Basic Indicator Approach rule stated in the case materials');
  });

  it('discloses corrected assignments and lines that rest on judgment without a mapping basis', () => {
    const log = renderExecutionLog({
      files: [{ name: 'events.tsv', kind: 'table', rowCount: 60, charCount: 4918 }],
      outputs: ['classified_events.csv', 'execution_log.txt'],
      businessLineCheck: {
        corrections: [{ key: 'OR001', department: '证券营业部', from: 'BL6', to: 'BL8' }],
        unmappedEvents: [
          { key: 'OR022', department: '运营管理部', assigned: 'BL1' },
          { key: 'OR034', department: '运营管理部', assigned: 'BL1' },
        ],
      },
    });
    expect(log).toContain('Business-line check: 1 assignment(s) corrected to the set\'s department mapping: OR001 (证券营业部) BL6 -> BL8.');
    expect(log).toContain('Business lines without a mapping-table basis: the set\'s mapping table does not name the department of 2 event(s): OR022 (运营管理部, assigned BL1); OR034 (运营管理部, assigned BL1).');
    expect(log).toContain('classifier\'s judgment from the event text, not assignments from the mapping table');
  });

  it('discloses the three BL basis grades, the EL corrections and the per-event basis (stage 2)', () => {
    const log = renderExecutionLog({
      files: [{ name: 'events.tsv', kind: 'table', rowCount: 60, charCount: 4918 }],
      outputs: ['classified_events.csv', 'execution_log.txt'],
      businessLineCheck: {
        corrections: [],
        unmappedEvents: [{ key: 'OR003', department: '信息技术部', assigned: 'BL5' }],
        eventBases: [
          { key: 'OR001', department: '证券营业部', basis: 'table', assigned: 'BL8' },
          { key: 'OR002', department: '公司金融部', basis: 'line-name', assigned: 'BL1' },
          { key: 'OR003', department: '信息技术部', basis: 'judgment', assigned: 'BL5' },
        ],
      },
      eventCategoryCheck: {
        corrections: [{ key: 'OR002', from: 'EL1', to: 'EL2', rule: 'external-fraud' }],
        flagged: [],
        entries: [
          { key: 'OR001', assigned: 'EL1', outcome: 'classifier', reason: 'Internal authorship stated.' },
          { key: 'OR002', assigned: 'EL2', outcome: 'corrected', rule: 'external-fraud', from: 'EL1', reason: 'External deception.' },
          { key: 'OR003', assigned: 'EL7', outcome: 'classifier', reason: 'No markers.' },
        ],
      },
    });
    // The partition counts are counted from the printed list:
    // 1 table + 1 line-name + 1 judgment = 3 checked events.
    expect(log).toContain('Business-line basis: 1 assignment(s) rest on the mapping table\'s department entries, 1 on a line-name interpretation');
    expect(log).toContain('0 on the activity stated in the event text itself, and 1 on the classifier\'s judgment with no basis in the materials (3 checked event(s) in total)');
    expect(log).toContain('Event-category check: 1 assignment(s) corrected by the deterministic signal rules (fraud actor / intent / primary cause): OR002 EL1 -> EL2 (external-fraud).');
    expect(log).toContain('Classification basis (per event):');
    expect(log).toContain('- OR001: BL BL8 — mapping table (证券营业部); EL EL1 — classifier\'s judgment (Internal authorship stated.)');
    expect(log).toContain('- OR002: BL BL1 — line-name interpretation (公司金融部); EL EL2 — corrected EL1 -> EL2 (external-fraud): External deception.');
    expect(log).toContain('- OR003: BL BL5 — classifier\'s judgment (信息技术部); EL EL7 — classifier\'s judgment (No markers.)');
  });

  it('discloses conflicts under the adopted policy, unapproved exceptions, and EL re-judgment candidates (stage 3 relay review)', () => {
    const log = renderExecutionLog({
      files: [{ name: 'events.tsv', kind: 'table', rowCount: 60, charCount: 4918 }],
      outputs: ['classified_events.csv', 'execution_log.txt'],
      businessLineCheck: {
        corrections: [],
        unmappedEvents: [],
        conflicts: [
          {
            key: 'OR028', department: '证券营业部', assigned: 'BL8', assignedBasis: 'table',
            activityLine: 'BL7', activityMarkers: ['资产组合'],
            implied: 'under the adopted policy the stated activity governs, so BL7 is the policy-implied line; the value is left as classified for confirmation',
          },
        ],
        exceptions: [
          { key: 'OR005', department: '信息技术部', assigned: 'BL6', needed: 'which business lines the affected system or facility serves, and how the loss is allocated among them' },
        ],
      },
      eventCategoryCheck: {
        corrections: [],
        flagged: [{ key: 'OR054', assigned: 'EL7', reason: 'Composite event; primary-cause evidence incomplete.', candidates: ['EL7', 'EL2'] }],
        entries: [
          {
            key: 'OR054', assigned: 'EL7', outcome: 'flagged', rule: 'primary-cause-external',
            reason: 'Composite event; primary-cause evidence incomplete.', candidates: ['EL7', 'EL2'],
          },
        ],
      },
    });
    expect(log).toContain('classification policy adopted for this audit (a policy adopted by the reviewer, NOT a rule stated in the case materials)');
    expect(log).toContain('OR028 (证券营业部, assigned BL8 on a table basis): the event text states BL7\'s activity (markers: 资产组合)');
    expect(log).toContain('Unapproved exceptions — business-line assignments without a basis in the materials (not confirmed classifications): 1 event(s)');
    expect(log).toContain('OR005 (信息技术部, assigned BL6): no mapping entry names the department and no activity in the event text ties the event to BL6. Needed: which business lines the affected system or facility serves');
    expect(log).toContain('Candidates for re-judgment: EL7 / EL2.');
  });

  it('renders the EL4/EL7 comparison and the EL1 primary-cause judgment into the delivered log (stage 3, 3-3)', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        ['OR058', '反洗钱监测系统的阈值参数设置有误，导致多笔大额可疑交易未能及时触发预警，事后审计发现其中数笔交易涉及洗钱活动。', '100', '2023-01-06', '运营管理部'].join('\t'),
        ['OR005', 'IT运维人员在例行维护中私自复制客户数据库，并在暗网上以虚拟货币形式出售，造成客户信息泄露。', '100', '2023-01-07', '信息技术部'].join('\t'),
      ].join('\n') },
      { name: 'loss_event_categories.tsv.txt', text: [
        ['Category_Code', 'Category_Name_EN', 'Category_Name_CN', 'Definition', 'Key_Indicators'].join('\t'),
        ['EL1', 'Internal Fraud', '内部欺诈', 'Intentional misappropriation of assets or intentional circumvention of company policies committed by internal staff.', 'falsified records'].join('\t'),
        ['EL4', 'Clients, Products & Business Practices', '客户、产品和业务实践', 'Losses arising from failure to meet professional obligations to clients, including fiduciary breach and conflict of interest.', 'conflict of interest'].join('\t'),
        ['EL7', 'Execution, Delivery & Process Management', '执行、交割和流程管理', 'Failed transaction processing, errors in documentation, or mismanagement of counterparties.', 'data entry error'].join('\t'),
      ].join('\n') },
    ];
    const rows: AgentDataRow[] = [
      { Event_ID: 'OR058', Loss_Event_Category: 'EL4', Business_Line: 'BL5', Loss_Amount_CNY: '100' },
      { Event_ID: 'OR005', Loss_Event_Category: 'EL1', Business_Line: 'BL6', Loss_Amount_CNY: '100' },
    ];
    const check = applyEventCategoryCheck({
      files, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    });
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toEqual([]);
    const log = renderExecutionLog({
      files: [{ name: 'events.tsv', kind: 'table', rowCount: 2, charCount: 500 }],
      outputs: ['classified_events.csv', 'execution_log.txt'],
      eventCategoryCheck: check!,
    });
    // The delivered log itself carries both examinations.
    expect(log).toContain('EL4/EL7 comparison — EL7 ground: the concrete failure stated in the text is a system/parameter setting error');
    expect(log).toContain('Primary-cause judgment: the loss event was authored by internal staff acting without authorization for personal gain');
    expect(log).toContain('EL4 considered: the act breaches the duty owed to clients over their data');
  });
});
