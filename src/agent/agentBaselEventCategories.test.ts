import { describe, expect, it } from 'vitest';
import type { AgentDataRow } from './agentAttachmentData.js';
import { applyEventCategoryCheck, parseEventDescriptions } from './agentBaselEventCategories.js';

/**
 * Event-category check fixtures (stage 2, 2026-12-02). The
 * event texts are the production Basel set's own descriptions
 * for the events the stage-2 review named (OR016 / OR046 /
 * OR054 / OR014) and the internal-fraud events whose correct
 * EL1 must survive the check untouched (OR001 / OR003 / OR007).
 */
const EVENTS = [
  '## sheet: Sheet1',
  ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
  ['OR016', '某企业在申请贷款时提交了经会计师事务所审计的虚假财务报表，银行在贷后检查中发现其真实财务状况严重恶化。', '4200000', '2023-07-22', '公司金融部'].join('\t'),
  ['OR046', '债券交易结算人员误将一笔面值5000万的国债卖出交易录入为买入方向，导致交易对手方和风险敞口完全相反。', '1250000', '2022-01-15', '交易部'].join('\t'),
  ['OR054', '供应链金融业务的应收账款核对流程中，客户经理未及时核验核心企业的付款确认函真伪，导致基于虚假应收账款的融资出现风险。', '4230000', '2023-05-08', '供应链金融部'].join('\t'),
  ['OR014', '一名客户提交的进出口贸易单据系伪造，银行在其贴现信用证后发现单据所对应的基础贸易根本不存在。', '3650000', '2023-02-25', '国际结算部'].join('\t'),
  ['OR001', '前台交易员张某未经授权超出授权额度进行外汇保证金交易，并通过篡改后台风险报告数据掩盖亏损，累计造成损失。', '100', '2023-01-01', '交易部'].join('\t'),
  ['OR003', '支行柜员王某在下班后使用同事未退出的系统账号，虚构多笔现金存取交易，将资金转入其控制的第三方账户。', '100', '2023-01-02', '零售银行部'].join('\t'),
  ['OR007', '托管部业务主管陈某伪造托管资产的估值报告，将实际上已发生贬值的债券资产按虚高价格报告给投资者。', '100', '2023-01-03', '托管部'].join('\t'),
  ['OR010', '一名客户使用高度仿真的虚假身份证件和伪造的企业营业执照。', '100', '2023-01-04', '零售银行部'].join('\t'),
].join('\n');

const FILES = [{ name: 'operational_risk_events.tsv.txt', text: EVENTS }];

const row = (Event_ID: string, Loss_Event_Category: string): AgentDataRow => ({
  Event_ID, Loss_Event_Category, Business_Line: 'BL1', Loss_Amount_CNY: '100',
});

const run = (rows: AgentDataRow[]) => applyEventCategoryCheck({
  files: FILES, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
});

describe('applyEventCategoryCheck (stage 2: fraud actor / intent / primary cause)', () => {
  it('corrects OR016: an external company’s falsified statements are EL2, not EL1', () => {
    const rows = [row('OR016', 'EL1')];
    const check = run(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL2');
    expect(check?.corrections).toEqual([
      { key: 'OR016', from: 'EL1', to: 'EL2', rule: 'external-fraud' },
    ]);
    const entry = check?.entries.find((item) => item.key === 'OR016');
    expect(entry?.outcome).toBe('corrected');
    expect(entry?.reason).toContain('external party');
  });

  it('corrects OR046: an unintentional direction entry error is EL7, not EL1', () => {
    const rows = [row('OR046', 'EL1')];
    const check = run(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL7');
    expect(check?.corrections).toEqual([
      { key: 'OR046', from: 'EL1', to: 'EL7', rule: 'unintentional-error' },
    ]);
  });

  it('flags OR054 for re-judgment: the composite evidence is incomplete (stage 3 relay adjudication)', () => {
    // The text names a false instrument and states the loss
    // through the bank's failure to verify it, but identifies
    // no external author — the only "customer" in the text is
    // the bank's own relationship manager (客户经理) and the
    // only "enterprise" is the referenced core enterprise
    // （核心企业）, neither of which is the deception's author.
    // The stage-2 automatic EL7 -> EL2 overwrite asserted a
    // cause ranking the materials never established.
    const rows = [row('OR054', 'EL7')];
    const check = run(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL7');
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toHaveLength(1);
    expect(check?.flagged[0]?.key).toBe('OR054');
    expect(check?.flagged[0]?.candidates).toEqual(['EL7', 'EL2']);
    const entry = check?.entries.find((item) => item.key === 'OR054');
    expect(entry?.outcome).toBe('flagged');
    expect(entry?.rule).toBe('primary-cause-external');
    expect(entry?.reason).toContain('primary-cause evidence is incomplete');
  });

  it('leaves OR014 (already EL2) and the internal-fraud events (EL1) untouched', () => {
    const rows = [row('OR014', 'EL2'), row('OR001', 'EL1'), row('OR003', 'EL1'), row('OR007', 'EL1'), row('OR010', 'EL2')];
    const check = run(rows);
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toEqual([]);
    expect(rows.map((item) => item.Loss_Event_Category)).toEqual(['EL2', 'EL1', 'EL1', 'EL1', 'EL2']);
    // OR003 names a third-party ACCOUNT (the staff's own
    // destination) after the deception — position attribution
    // must not read it as an external fraud actor.
    const or003 = check?.entries.find((item) => item.key === 'OR003');
    expect(or003?.outcome).toBe('classifier');
    expect(or003?.reason).toContain('Internal authorship');
  });

  it('corrects an internal fraud classified EL2 back to EL1', () => {
    const rows = [row('OR007', 'EL2')];
    const check = run(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL1');
    expect(check?.corrections).toEqual([
      { key: 'OR007', from: 'EL2', to: 'EL1', rule: 'internal-fraud' },
    ]);
  });

  it('flags a deception whose actor cannot be attributed, without changing the value', () => {
    const files = [{
      name: 'events.tsv.txt',
      text: [
        ['Event_ID', 'Event_Description', 'Loss_Amount_CNY'].join('\t'),
        ['OR900', '某部门在例行检查中发现一批贷款档案中的财务报表系虚假材料，但未注明材料的提交方。', '100'].join('\t'),
      ].join('\n'),
    }];
    const rows = [row('OR900', 'EL7')];
    const check = applyEventCategoryCheck({
      files, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    });
    expect(rows[0].Loss_Event_Category).toBe('EL7');
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toHaveLength(1);
    expect(check?.flagged[0].key).toBe('OR900');
    expect(check?.entries[0].outcome).toBe('flagged');
  });

  it('returns null and touches nothing when the set carries no description table or no category column', () => {
    const rows = [row('OR016', 'EL1')];
    expect(applyEventCategoryCheck({
      files: [{ name: 'mapping.tsv', text: 'BL_Code\tBL_Name_CN\nBL1\t公司金融' }],
      rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    })).toBeNull();
    expect(rows[0].Loss_Event_Category).toBe('EL1');
    const noColumn = [{ Event_ID: 'OR016', Business_Line: 'BL1' }];
    expect(applyEventCategoryCheck({
      files: FILES, rows: noColumn, keyField: 'Event_ID', requiredOutputColumns: ['Business_Line'],
    })).toBeNull();
  });

  it('records one entry per checked event, so counts derive from the list itself', () => {
    const rows = [row('OR016', 'EL1'), row('OR046', 'EL1'), row('OR054', 'EL7'), row('OR014', 'EL2')];
    const check = run(rows);
    expect(check?.entries).toHaveLength(4);
    expect(new Set(check?.entries.map((entry) => entry.key)).size).toBe(4);
    // OR016 + OR046 correct; OR054 is flagged, not corrected
    // (stage 3 relay adjudication).
    expect(check?.corrections).toHaveLength(2);
    expect(check?.entries.filter((entry) => entry.outcome === 'corrected')).toHaveLength(2);
    expect(check?.entries.filter((entry) => entry.outcome === 'flagged')).toHaveLength(1);
  });

  it('parseEventDescriptions reads the set’s suffixed description column', () => {
    const descriptions = parseEventDescriptions(FILES);
    expect(descriptions?.get('OR016')).toContain('虚假财务报表');
    expect(descriptions?.size).toBe(8);
  });
});

describe('applyEventCategoryCheck (stage 3: client-duty primary cause + structured audit record)', () => {
  // The production set's own texts for the three events the
  // stage-3 review found misclassified, plus its category
  // table (definitions quoted into the audit record).
  const EVENTS_S3 = [
    '## sheet: Sheet1',
    ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
    ['OR026', '信用卡中心在客户明确拒绝的情况下，仍通过电话营销向其推销分期付款业务并将通话记录标注为同意办理。', '380000', '2022-09-18', '信用卡中心'].join('\t'),
    ['OR028', '投资顾问在管理客户资产组合时，未按照约定的投资范围和比例进行配置，超比例配置了受限行业的股票资产。', '1680000', '2023-01-10', '证券营业部'].join('\t'),
    ['OR033', '证券分析师发布的研究报告中包含了对其重仓持有的个股的不当推荐，被证券业协会认定为存在利益冲突的违规行为。', '1120000', '2023-11-05', '研究部'].join('\t'),
    ['OR030', '基金销售团队在推销某债券型基金时夸大预期收益率，未提示该基金投资于低评级信用债的违约风险，投资者集体投诉。', '100', '2023-01-05', '基金管理部'].join('\t'),
  ].join('\n');
  const CATEGORIES = [
    ['Category_Code', 'Category_Name_EN', 'Category_Name_CN', 'Definition', 'Key_Indicators'].join('\t'),
    ['EL1', 'Internal Fraud', '内部欺诈', 'Intentional misappropriation of assets or intentional circumvention of company policies committed by internal staff.', 'falsified records'].join('\t'),
    ['EL4', 'Clients, Products & Business Practices', '客户、产品和业务实践', 'Losses arising from failure to meet professional obligations to clients, or from the nature/design of products and services, including: suitability violations, misleading sales, fiduciary breach, conflict of interest, unfair sales practice.', 'conflict of interest, unfair sales practice'].join('\t'),
    ['EL7', 'Execution, Delivery & Process Management', '执行、交割和流程管理', 'Failed transaction processing, errors in documentation, or mismanagement of counterparties.', 'data entry error'].join('\t'),
  ].join('\n');
  const FILES_S3 = [
    { name: 'operational_risk_events.tsv.txt', text: EVENTS_S3 },
    { name: 'loss_event_categories.tsv.txt', text: CATEGORIES },
  ];
  const runS3 = (rows: AgentDataRow[]) => applyEventCategoryCheck({
    files: FILES_S3, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
  });

  it('corrects OR028: a breach of the agreed investment scope is EL4, not EL7', () => {
    const rows = [row('OR028', 'EL7')];
    const check = runS3(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL4');
    expect(check?.corrections).toEqual([
      { key: 'OR028', from: 'EL7', to: 'EL4', rule: 'client-duty-breach' },
    ]);
  });

  it('corrects OR033: a conflict-of-interest recommendation is EL4, not EL1', () => {
    const rows = [row('OR033', 'EL1')];
    const check = runS3(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL4');
    expect(check?.corrections).toEqual([
      { key: 'OR033', from: 'EL1', to: 'EL4', rule: 'client-duty-breach' },
    ]);
    const entry = check?.entries.find((item) => item.key === 'OR033');
    expect(entry?.reason).toContain('利益冲突');
  });

  it('flags OR026 as a boundary case: EL4 selling ground and EL1 falsification ground compete', () => {
    // Stage 3 relay adjudication: the continued selling after
    // refusal (EL4) and the deliberate falsification of the
    // consent record (EL1) are both stated and the materials
    // do not rank them — the value stands, the boundary and
    // both grounds are recorded. Regression-fixed as a flag,
    // NOT as an EL4 correction (OR028/OR033 only).
    const rows = [row('OR026', 'EL1')];
    const check = runS3(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL1');
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toHaveLength(1);
    expect(check?.flagged[0]?.candidates).toEqual(['EL1', 'EL4']);
    const entry = check?.entries.find((item) => item.key === 'OR026');
    expect(entry?.outcome).toBe('flagged');
    expect(entry?.rule).toBe('client-duty-boundary');
    expect(entry?.reason).toContain('Boundary case between EL1 and EL4');
    expect(entry?.reason).toContain('标注为同意');
  });

  it('records the EL4/EL7 comparison for a parameter-setting error classified EL4, without overriding or flagging (stage 3, 3-3; OR058)', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        ['OR058', '反洗钱监测系统的阈值参数设置有误，导致多笔大额可疑交易未能及时触发预警，事后审计发现其中数笔交易涉及洗钱活动。', '100', '2023-01-06', '运营管理部'].join('\t'),
      ].join('\n') },
      { name: 'loss_event_categories.tsv.txt', text: CATEGORIES },
    ];
    const rows = [row('OR058', 'EL4')];
    const check = applyEventCategoryCheck({
      files, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    });
    // No deterministic override, no flag: the assignment and
    // the flag state are untouched (stage-3 condition: on the
    // production set, corrections remain OR028/OR033 only and
    // flags OR026/OR054 only).
    expect(rows[0].Loss_Event_Category).toBe('EL4');
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toEqual([]);
    const entry = check?.entries.find((item) => item.key === 'OR058');
    expect(entry?.outcome).toBe('classifier');
    // Both sides of the comparison are in the record — the
    // old record reported "operational error: none" and never
    // examined the EL7 reading.
    expect(entry?.reason).toContain('System/configuration-error markers present (设置有误)');
    expect(entry?.alternatives).toContain('EL4/EL7 comparison');
    expect(entry?.alternatives).toContain('EL7 ground: the concrete failure stated in the text is a system/parameter setting error');
    expect(entry?.alternatives).toContain('EL4 ground: no client-duty markers are stated in the text');
    expect(entry?.alternatives).toContain('the value is not changed deterministically');
    // The axis scan itself now names the configuration axis.
    const other = applyEventCategoryCheck({
      files, rows: [row('OR058', 'EL7')], keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    });
    const el7Entry = other?.entries.find((item) => item.key === 'OR058');
    expect(el7Entry?.alternatives).toContain('EL4/EL7 comparison');
    expect(el7Entry?.alternatives).toContain('consistent with EL7');
  });

  it('records the primary-cause judgment for staff exfiltrating client data classified EL1 (stage 3, 3-3; OR005)', () => {
    const files = [
      { name: 'operational_risk_events.tsv.txt', text: [
        ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
        ['OR005', 'IT运维人员在例行维护中私自复制客户数据库，并在暗网上以虚拟货币形式出售，造成客户信息泄露。', '100', '2023-01-07', '信息技术部'].join('\t'),
      ].join('\n') },
      { name: 'loss_event_categories.tsv.txt', text: CATEGORIES },
    ];
    const rows = [row('OR005', 'EL1')];
    const check = applyEventCategoryCheck({
      files, rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
    });
    expect(rows[0].Loss_Event_Category).toBe('EL1');
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toEqual([]);
    const entry = check?.entries.find((item) => item.key === 'OR005');
    expect(entry?.outcome).toBe('classifier');
    // The judgment is explicit: why EL1 is the primary cause
    // and how the EL4 (client-data duty) aspect relates.
    expect(entry?.reason).toContain('Primary-cause judgment');
    expect(entry?.reason).toContain('私自');
    expect(entry?.reason).toContain('客户数据库');
    expect(entry?.alternatives).toContain('EL4 considered');
    expect(entry?.alternatives).toContain('does not displace EL1 as the primary cause');
    expect(entry?.alternatives).toContain('Primary cause: EL1 (internal fraud)');
  });

  it('carries the structured audit fields: source excerpt, the category definition, the axis scan', () => {
    const rows = [row('OR028', 'EL7'), row('OR030', 'EL4')];
    const check = runS3(rows);
    const corrected = check?.entries.find((item) => item.key === 'OR028');
    expect(corrected?.excerpt).toContain('投资顾问在管理客户资产组合时');
    expect(corrected?.definition).toContain('EL4 Clients, Products & Business Practices');
    expect(corrected?.definition).toContain('fiduciary breach');
    expect(corrected?.alternatives).toContain('EL7 was not retained');
    // An already-EL4 client-duty event is confirmed, not moved,
    // and its record carries the generic axis scan.
    expect(rows[1].Loss_Event_Category).toBe('EL4');
    expect(check?.corrections).toHaveLength(1);
    const confirmed = check?.entries.find((item) => item.key === 'OR030');
    expect(confirmed?.outcome).toBe('classifier');
    expect(confirmed?.alternatives).toContain('Axes scanned');
  });
});

describe('classification reasons state the concrete text basis (stage 3 round 3, DR-G24 / 3-4)', () => {
  // The round-2 re-evaluation found the per-event reasons were
  // boilerplate ("No deception or operational-error markers;
  // no deterministic inconsistency detected") — including for
  // OR022, an EL3 workplace-safety event whose text states a
  // blocked fire passage, a serious safety hazard, a
  // correction order and a fine. Reasons are now built from
  // the text basis: the grounding facts the text states for
  // the assigned category (or the operative clause quoted).
  // Outcomes are unchanged — this is wording only.
  const EVENTS_R3 = [
    '## sheet: Sheet1',
    ['Event_ID', 'Event_Description_CN', 'Loss_Amount_CNY', 'Event_Date', 'Involved_Department'].join('\t'),
    ['OR022', '分支机构因消防通道被办公设备堵塞，在消防检查中被认定存在严重安全隐患并被责令整改和罚款。', '320000', '2023-03-25', '运营管理部'].join('\t'),
    ['OR017', '一名前台柜员因长期在拥挤昏暗的办公环境下工作，发生腰椎间盘突出的职业病，向银行申请工伤赔偿并提起诉讼。', '100', '2023-01-01', '零售银行部'].join('\t'),
    ['OR034', '某分行所在地区遭遇百年一遇的特大暴雨洪水灾害，洪水灌入地下金库和机房，造成大量纸质档案损毁和服务器报废。', '100', '2023-01-02', '运营管理部'].join('\t'),
    ['OR045', '银行的核心网络设备在软件升级后出现兼容性问题，导致全国范围内的ATM取款和转账业务中断近4小时。', '100', '2023-01-03', '信息技术部'].join('\t'),
    ['OR052', '基金会计在计算ETF基金的每日净值时，遗漏了一笔大额赎回申请的份额扣减，导致公布的IOPV存在重大偏差。', '100', '2023-01-04', '基金管理部'].join('\t'),
  ].join('\n');
  const runR3 = (rows: AgentDataRow[]) => applyEventCategoryCheck({
    files: [{ name: 'operational_risk_events.tsv.txt', text: EVENTS_R3 }],
    rows, keyField: 'Event_ID', requiredOutputColumns: ['Loss_Event_Category'],
  });

  it('OR022 (EL3): the reason cites the stated safety facts, not a boilerplate scan result', () => {
    const check = runR3([row('OR022', 'EL3')]);
    const entry = check?.entries.find((item) => item.key === 'OR022');
    expect(entry?.outcome).toBe('classifier');
    expect(entry?.reason).toContain('Text basis');
    expect(entry?.reason).toContain('消防');
    expect(entry?.reason).toContain('安全隐患');
    expect(entry?.reason).toContain('EL3');
  });

  it('every fallback reason carries its category grounding (EL3/EL5/EL6/EL7) and no reason is the old boilerplate', () => {
    const rows = [row('OR017', 'EL3'), row('OR034', 'EL5'), row('OR045', 'EL6'), row('OR052', 'EL7')];
    const check = runR3(rows);
    const byKey = new Map((check?.entries ?? []).map((entry) => [entry.key, entry]));
    expect(byKey.get('OR017')?.reason).toContain('工伤');
    expect(byKey.get('OR034')?.reason).toContain('洪水');
    expect(byKey.get('OR045')?.reason).toContain('兼容性');
    expect(byKey.get('OR052')?.reason).toContain('遗漏');
    for (const entry of check?.entries ?? []) {
      expect(entry.reason).not.toContain('no deterministic inconsistency detected');
      expect(entry.reason).not.toContain('No deception or operational-error markers');
      expect(entry.outcome).toBe('classifier');
    }
    expect(check?.corrections).toEqual([]);
    expect(check?.flagged).toEqual([]);
  });
});
