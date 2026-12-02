import { describe, expect, it } from 'vitest';
import type { AgentDataRow } from './agentAttachmentData.js';
import {
  applyBusinessLineDepartmentCheck,
  parseBusinessLineDepartmentMap,
  parseEventDepartments,
} from './agentBaselBusinessLines.js';

/**
 * B-2 fixtures mirror the production Basel set's tables (same
 * headers, the departments the rerun diagnosis named): BL8's
 * Key_Departments carry 证券营业部/经纪业务部， BL6 carries the
 * similar-named 证券服务部， BL3 carries 零售银行部.
 */
const MAPPING = [
  '## sheet: Sheet1',
  ['BL_Code', 'BL_Name_EN', 'BL_Name_CN', 'Description', 'Key_Departments', 'Key_Keywords'].join('\t'),
  ['BL3', 'Retail Banking', '零售银行', 'Retail deposits and loans', '零售银行部, 个人银行部', 'retail'].join('\t'),
  ['BL6', 'Agency Services', '代理服务', 'Custody and agency', '证券服务部, 托管部', 'agency'].join('\t'),
  ['BL8', 'Retail Brokerage', '零售经纪', 'Retail brokerage', '经纪业务部, 证券营业部, 网上交易部', 'brokerage'].join('\t'),
].join('\n');

const EVENTS = [
  ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
  ['OR001', '营业部员工违规销售', '100', '2023-01-01', '证券营业部'].join('\t'),
  ['OR002', '零售贷款欺诈', '200', '2023-01-02', '零售银行部'].join('\t'),
  ['OR003', '系统故障', '300', '2023-01-03', '信息技术部'].join('\t'),
].join('\n');

const FILES = [
  { name: 'operational_risk_events.tsv.txt', text: EVENTS },
  { name: 'business_line_mapping.tsv.txt', text: MAPPING },
];

const row = (Event_ID: string, Business_Line: string): AgentDataRow => ({
  Event_ID, Loss_Event_Category: 'EL7', Business_Line, Loss_Amount_CNY: '100',
});

describe('parseBusinessLineDepartmentMap / parseEventDepartments (B-2)', () => {
  it('reads the set’s own mapping, including the similar-name trap', () => {
    const map = parseBusinessLineDepartmentMap(FILES);
    expect(map?.get('证券营业部')).toBe('BL8');
    expect(map?.get('经纪业务部')).toBe('BL8');
    expect(map?.get('证券服务部')).toBe('BL6');
    expect(map?.get('零售银行部')).toBe('BL3');
    const departments = parseEventDepartments(FILES);
    expect(departments?.get('OR001')).toBe('证券营业部');
    expect(departments?.get('OR003')).toBe('信息技术部');
  });

  it('returns null when the set carries no mapping table', () => {
    expect(parseBusinessLineDepartmentMap([{ name: 'events.tsv', text: EVENTS }])).toBeNull();
    expect(parseEventDepartments([{ name: 'mapping.tsv', text: MAPPING }])).toBeNull();
  });

  it('drops a department the table names for two different lines', () => {
    const ambiguous = [
      { name: 'mapping.tsv', text: [
        ['BL_Code', 'Key_Departments'].join('\t'),
        ['BL1', '共同部, 単独部署'].join('\t'),
        ['BL2', '共同部'].join('\t'),
      ].join('\n') },
    ];
    const map = parseBusinessLineDepartmentMap(ambiguous);
    expect(map?.has('共同部')).toBe(false);
    expect(map?.get('単独部署')).toBe('BL1');
  });
});

describe('applyBusinessLineDepartmentCheck (B-2)', () => {
  it('corrects rows whose department the mapping names, and records the corrections', () => {
    const rows = [row('OR001', 'BL6'), row('OR002', 'BL4')];
    const result = applyBusinessLineDepartmentCheck({
      files: FILES, rows, keyField: 'Event_ID',
      requiredOutputColumns: ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'],
    });
    expect(rows.map((entry) => entry.Business_Line)).toEqual(['BL8', 'BL3']);
    expect(result?.corrections).toEqual([
      { key: 'OR001', department: '证券营业部', from: 'BL6', to: 'BL8' },
      { key: 'OR002', department: '零售银行部', from: 'BL4', to: 'BL3' },
    ]);
    expect(result?.unmappedDepartments).toEqual([]);
  });

  it('leaves an unmapped department’s row untouched and reports it — never assigns without basis', () => {
    const rows = [row('OR003', 'BL5')];
    const result = applyBusinessLineDepartmentCheck({
      files: FILES, rows, keyField: 'Event_ID',
      requiredOutputColumns: ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'],
    });
    expect(rows[0]?.Business_Line).toBe('BL5');
    expect(result?.corrections).toEqual([]);
    expect(result?.unmappedDepartments).toEqual(['信息技术部']);
    expect(result?.unmappedEvents).toEqual([
      { key: 'OR003', department: '信息技术部', assigned: 'BL5' },
    ]);
    // A bare system failure with no stated business impact
    // draws no review note.
    expect(result?.reviewNotes).toEqual([]);
  });

  it('flags the occurrence-versus-impact confusion for review (stage 3, OR039’s shape)', () => {
    const files = [
      {
        name: 'operational_risk_events.tsv.txt',
        text: [
          ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
          ['OR039', '核心银行系统在夜间批量处理过程中遭遇存储阵列故障，导致次日全行网点无法正常办理业务长达6小时。', '15200000', '2022-04-18', '信息技术部'].join('\t'),
        ].join('\n'),
      },
      { name: 'business_line_mapping.tsv.txt', text: MAPPING },
    ];
    const rows = [row('OR039', 'BL5')];
    const result = applyBusinessLineDepartmentCheck({
      files, rows, keyField: 'Event_ID',
      requiredOutputColumns: ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'],
    });
    // The value is NOT changed — the note requires review.
    expect(rows[0]?.Business_Line).toBe('BL5');
    expect(result?.reviewNotes).toHaveLength(1);
    expect(result?.reviewNotes[0].key).toBe('OR039');
    expect(result?.reviewNotes[0].note).toContain('not necessarily the business line that bears the loss');
  });

  it('maps a department named exactly after a line (BL_Name_CN + 部） on the table’s own basis', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        ['OR010', '企业提交虚假财务报表骗取贷款', '100', '2023-01-01', '公司金融部'].join('\t'),
      ].join('\n') },
      { name: 'business_line_mapping.tsv.txt', text: [
        '## sheet: Sheet1',
        ['BL_Code', 'BL_Name_EN', 'BL_Name_CN', 'Description', 'Key_Departments', 'Key_Keywords'].join('\t'),
        ['BL1', 'Corporate Finance', '公司金融', 'M&A advisory and underwriting', '投资银行部, 企业融资部', 'corporate finance'].join('\t'),
        ['BL8', 'Retail Brokerage', '零售经纪', 'Retail brokerage', '经纪业务部, 证券营业部', 'brokerage'].join('\t'),
      ].join('\n') },
    ];
    const map = parseBusinessLineDepartmentMap(files);
    expect(map?.get('公司金融部')).toBe('BL1');
    const rows = [row('OR010', 'BL4')];
    const result = applyBusinessLineDepartmentCheck({
      files, rows, keyField: 'Event_ID',
      requiredOutputColumns: ['Event_ID', 'Loss_Event_Category', 'Business_Line', 'Loss_Amount_CNY'],
    });
    expect(rows[0]?.Business_Line).toBe('BL1');
    expect(result?.corrections).toEqual([
      { key: 'OR010', department: '公司金融部', from: 'BL4', to: 'BL1' },
    ]);
    expect(result?.unmappedEvents).toEqual([]);
  });

  it('drops the line-name basis when Key_Departments assigns that department to another line', () => {
    const files = [
      { name: 'business_line_mapping.tsv.txt', text: [
        ['BL_Code', 'BL_Name_CN', 'Key_Departments'].join('\t'),
        ['BL1', '公司金融', '投资银行部'].join('\t'),
        ['BL4', '商业银行', '公司金融部'].join('\t'),
      ].join('\n') },
    ];
    const map = parseBusinessLineDepartmentMap(files);
    expect(map?.has('公司金融部')).toBe(false);
    expect(map?.get('投资银行部')).toBe('BL1');
  });

  it('is a no-op (null) for a set without the mapping tables', () => {
    const rows = [row('OR001', 'BL6')];
    const result = applyBusinessLineDepartmentCheck({
      files: [{ name: 'events.tsv', text: EVENTS }], rows, keyField: 'Event_ID',
    });
    expect(result).toBeNull();
    expect(rows[0]?.Business_Line).toBe('BL6');
  });

  it('records the three basis grades per event, partitioning the checked rows (stage 2)', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        ['OR001', '营业部事件', '100', '2023-01-01', '证券营业部'].join('\t'),
        ['OR002', '公司金融事件', '100', '2023-01-02', '公司金融部'].join('\t'),
        ['OR003', '情報技術事件', '100', '2023-01-03', '信息技术部'].join('\t'),
      ].join('\n') },
      { name: 'business_line_mapping.tsv.txt', text: [
        '## sheet: Sheet1',
        ['BL_Code', 'BL_Name_EN', 'BL_Name_CN', 'Key_Departments'].join('\t'),
        ['BL1', 'Corporate Banking', '公司金融', '投资银行部'].join('\t'),
        ['BL8', 'Retail Brokerage', '零售经纪', '经纪业务部, 证券营业部'].join('\t'),
      ].join('\n') },
    ];
    const rows = [row('OR001', 'BL8'), row('OR002', 'BL4'), row('OR003', 'BL5')];
    const result = applyBusinessLineDepartmentCheck({ files, rows, keyField: 'Event_ID' });
    expect(result?.eventBases).toEqual([
      { key: 'OR001', department: '证券营业部', basis: 'table', assigned: 'BL8' },
      { key: 'OR002', department: '公司金融部', basis: 'line-name', assigned: 'BL1' },
      { key: 'OR003', department: '信息技术部', basis: 'judgment', assigned: 'BL5' },
    ]);
    // Self-consistency: the grades partition the checked rows,
    // with distinct keys — the log's counts derive from this
    // list, so they can never disagree with it.
    const bases = result?.eventBases ?? [];
    expect(new Set(bases.map((entry) => entry.key)).size).toBe(bases.length);
    expect(['table', 'line-name', 'judgment'].reduce(
      (sum, grade) => sum + bases.filter((entry) => entry.basis === grade).length, 0,
    )).toBe(bases.length);
    // The line-name event was still corrected onto its line.
    expect(rows[1]?.Business_Line).toBe('BL1');
  });
});

describe('stage 3 relay review: activity grounding, exceptions, conflicts', () => {
  const FILES_S3 = [
    { name: 'operational_risk_events.tsv.txt', text: [
      ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
      ['OR013', '诈骗团伙冒充银行客服人员致电老年客户，以账户异常需要资金保全为由，诱骗客户将存款转入安全账户。', '100', '2023-01-01', '客户服务中心'].join('\t'),
      ['OR005', 'IT运维人员在例行维护中私自复制客户数据库，并在暗网上以虚拟货币形式出售。', '100', '2023-01-02', '信息技术部'].join('\t'),
      ['OR016', '某企业在申请贷款时提交了经会计师事务所审计的虚假财务报表，银行在贷后检查中发现其真实财务状况严重恶化。', '100', '2023-01-03', '公司金融部'].join('\t'),
      ['OR028', '投资顾问在管理客户资产组合时，未按照约定的投资范围和比例进行配置，超比例配置了受限行业的股票资产。', '100', '2023-01-04', '证券营业部'].join('\t'),
      ['OR045', '银行的核心网络设备在软件升级后出现兼容性问题，导致全国范围内的ATM取款和转账业务中断近4小时。', '100', '2023-01-05', '信息技术部'].join('\t'),
      ['OR091', '银行向某企业提供贸易融资服务并完成放款。', '100', '2023-01-07', '公司金融部'].join('\t'),
      ['OR092', '某中小企业在申请贷款时获得流动资金支持。', '100', '2023-01-08', '公司金融部'].join('\t'),
    ].join('\n') },
    { name: 'business_line_mapping.tsv.txt', text: [
      '## sheet: Sheet1',
      ['BL_Code', 'BL_Name_EN', 'BL_Name_CN', 'Description', 'Key_Departments', 'Key_Keywords'].join('\t'),
      ['BL1', 'Corporate Finance', '公司金融', 'M&A advisory, underwriting, IPO, syndicated loans', '投资银行部, 企业融资部', 'corporate finance'].join('\t'),
      ['BL3', 'Retail Banking', '零售银行', 'Personal banking', '零售银行部, 信用卡中心', 'retail'].join('\t'),
      ['BL4', 'Commercial Banking', '商业银行', 'SME and corporate loans, trade finance', '商业银行部, 供应链金融部', 'commercial'].join('\t'),
      ['BL5', 'Payment & Settlement', '支付和结算', 'Payments and settlement', '支付清算部, 国际结算部', 'payment'].join('\t'),
      ['BL7', 'Asset Management', '资产管理', 'Portfolio and fund management', '资产管理部, 基金管理部', 'asset management'].join('\t'),
      ['BL8', 'Retail Brokerage', '零售经纪', 'Brokerage execution', '经纪业务部, 证券营业部', 'brokerage'].join('\t'),
    ].join('\n') },
  ];
  const runS3 = (rows: AgentDataRow[]) => applyBusinessLineDepartmentCheck({ files: FILES_S3, rows, keyField: 'Event_ID' });

  it('grounds OR013 by its text activity (retail deposits) although the department is unmapped', () => {
    const result = runS3([row('OR013', 'BL3')]);
    expect(result?.eventBases).toEqual([
      { key: 'OR013', department: '客户服务中心', basis: 'activity', assigned: 'BL3' },
    ]);
    expect(result?.exceptions).toEqual([]);
    expect(result?.conflicts).toEqual([]);
  });

  it('lists OR005 as an unapproved exception with the information that would settle it', () => {
    const result = runS3([row('OR005', 'BL6')]);
    expect(result?.eventBases[0]?.basis).toBe('judgment');
    expect(result?.exceptions).toHaveLength(1);
    expect(result?.exceptions[0]?.key).toBe('OR005');
    expect(result?.exceptions[0]?.needed).toContain('which business lines the affected system or facility serves');
  });

  it('policy gate (B-2): corrects OR028 onto the stated activity; OR016 stays unresolved (indeterminate lending marker, DR-G22) and OR045 is flagged (DR-G23)', () => {
    // The re-rerun evaluation (stage 3, B-2) found the package
    // internally contradictory: the log stated the policy
    // (activity governs over department) while the CSV kept the
    // department-based values. The gate reconciles the two
    // mechanically for the DETERMINATE shape (one other line's
    // activity stated and determining that line on the facts
    // given, none of the assigned line's, value resting on a
    // department basis). Round 3 (DR-G22): OR016's only stated
    // activity is 申请贷款 — generic lending vocabulary that
    // falls within both BL1 (syndicated / large-corporate
    // lending) and BL4 (SME lending), and the text states
    // neither the borrower's size nor the loan's form, so BL4
    // does NOT follow from the facts in the text: the gate no
    // longer corrects it and records it as an unresolved
    // conflict naming the candidates and the missing fact.
    // OR028's 资产组合 is BL7's own definition with no
    // competing line, so its correction stands. OR045's value
    // rests on judgment with no department basis; its conflict
    // records the stated activity (ATM), the candidates and
    // the missing loss-attribution fact — without the earlier
    // unsupported "the full scope may span both" claim (DR-G23).
    const rows = [row('OR016', 'BL1'), row('OR028', 'BL8'), row('OR045', 'BL5')];
    const result = runS3(rows);
    expect(rows.map((item) => item.Business_Line)).toEqual(['BL1', 'BL7', 'BL5']);
    expect(result?.policyCorrections).toEqual([
      { key: 'OR028', department: '证券营业部', from: 'BL8', to: 'BL7' },
    ]);
    // OR016 keeps its department basis; OR028 now rests on the
    // stated activity; OR045 remains a judgment.
    expect(result?.eventBases).toEqual([
      { key: 'OR016', department: '公司金融部', basis: 'line-name', assigned: 'BL1' },
      { key: 'OR028', department: '证券营业部', basis: 'activity', assigned: 'BL7' },
      { key: 'OR045', department: '信息技术部', basis: 'judgment', assigned: 'BL5' },
    ]);
    // Two unresolved conflicts, in row order: OR016 (mapped,
    // indeterminate marker) and OR045 (unmapped, judgment).
    expect(result?.conflicts).toHaveLength(2);
    expect(result?.conflicts[0]?.key).toBe('OR016');
    expect(result?.conflicts[0]?.activityLine).toBe('BL4');
    expect(result?.conflicts[0]?.assignedBasis).toBe('line-name');
    expect(result?.conflicts[0]?.implied).toContain('does not determine the line on the facts given');
    expect(result?.conflicts[0]?.implied).toContain('candidates: BL1 / BL4');
    expect(result?.conflicts[0]?.implied).toContain('missing fact: the size of the borrowing enterprise');
    expect(result?.conflicts[1]?.key).toBe('OR045');
    expect(result?.conflicts[1]?.activityLine).toBe('BL3');
    expect(result?.conflicts[1]?.assignedBasis).toBe('judgment');
    expect(result?.conflicts[1]?.implied).toContain('recorded as unresolved (candidates: BL3 / BL5');
    expect(result?.conflicts[1]?.implied).not.toContain('may span both');
    // Conflicts are not no-basis exceptions.
    expect(result?.exceptions).toEqual([]);
  });

  it('policy gate: a determinate BL4 marker still corrects (trade finance; borrower size stated)', () => {
    // The DR-G22 determinacy condition narrows the gate only
    // where the deciding fact is missing: 贸易融资 is BL4's
    // own business (not BL1's), and 中小企业 states the
    // borrower's size in the text itself, so both shapes still
    // correct deterministically onto BL4.
    const rows = [row('OR091', 'BL1'), row('OR092', 'BL1')];
    const result = runS3(rows);
    expect(rows.map((item) => item.Business_Line)).toEqual(['BL4', 'BL4']);
    expect(result?.policyCorrections).toEqual([
      { key: 'OR091', department: '公司金融部', from: 'BL1', to: 'BL4' },
      { key: 'OR092', department: '公司金融部', from: 'BL1', to: 'BL4' },
    ]);
    expect(result?.conflicts).toEqual([]);
  });

  it('policy gate: an ambiguous activity (several lines stated) leaves the table value standing', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        // Both a BL4 activity (申请贷款) and a BL7 activity
        // （资产组合） are stated: the policy's rule (2) says
        // the table governs, so the gate must not pick one.
        ['OR090', '企业在申请贷款时提交了资产组合的虚假估值报告。', '100', '2023-01-06', '证券营业部'].join('\t'),
      ].join('\n') },
      { name: 'business_line_mapping.tsv.txt', text: [
        '## sheet: Sheet1',
        ['BL_Code', 'BL_Name_EN', 'BL_Name_CN', 'Description', 'Key_Departments', 'Key_Keywords'].join('\t'),
        ['BL4', 'Commercial Banking', '商业银行', 'SME and corporate loans', '商业银行部', 'commercial'].join('\t'),
        ['BL7', 'Asset Management', '资产管理', 'Portfolio management', '资产管理部', 'asset management'].join('\t'),
        ['BL8', 'Retail Brokerage', '零售经纪', 'Brokerage execution', '经纪业务部, 证券营业部', 'brokerage'].join('\t'),
      ].join('\n') },
    ];
    const rows = [row('OR090', 'BL8')];
    const result = applyBusinessLineDepartmentCheck({ files, rows, keyField: 'Event_ID' });
    expect(rows[0]?.Business_Line).toBe('BL8');
    expect(result?.policyCorrections).toEqual([]);
    expect(result?.conflicts).toEqual([]);
    expect(result?.eventBases).toEqual([
      { key: 'OR090', department: '证券营业部', basis: 'table', assigned: 'BL8' },
    ]);
  });
});
