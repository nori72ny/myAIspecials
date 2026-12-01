// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  extractAttachmentOutputFileSpecs,
  renderExecutionLog,
  renderRowsCsvWithColumns,
} from './agentMultiFileSpec.js';
import { computeBaselBia } from './agentBaselBia.js';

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
    expect(log).toContain('and 1 on the classifier\'s judgment with no basis in the materials (3 checked event(s) in total)');
    expect(log).toContain('Event-category check: 1 assignment(s) corrected by the deterministic signal rules (fraud actor / intent / primary cause): OR002 EL1 -> EL2 (external-fraud).');
    expect(log).toContain('Classification basis (per event):');
    expect(log).toContain('- OR001: BL BL8 — mapping table (证券营业部); EL EL1 — classifier\'s judgment (Internal authorship stated.)');
    expect(log).toContain('- OR002: BL BL1 — line-name interpretation (公司金融部); EL EL2 — corrected EL1 -> EL2 (external-fraud): External deception.');
    expect(log).toContain('- OR003: BL BL5 — classifier\'s judgment (信息技术部); EL EL7 — classifier\'s judgment (No markers.)');
  });
});
