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

  it('corrects OR054 under the primary-cause rule and records the contributing failure', () => {
    const rows = [row('OR054', 'EL7')];
    const check = run(rows);
    expect(rows[0].Loss_Event_Category).toBe('EL2');
    expect(check?.corrections).toEqual([
      { key: 'OR054', from: 'EL7', to: 'EL2', rule: 'primary-cause-external' },
    ]);
    const entry = check?.entries.find((item) => item.key === 'OR054');
    expect(entry?.reason).toContain('Primary cause');
    expect(entry?.reason).toContain('contributing factor');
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
    expect(check?.corrections).toHaveLength(3);
    expect(check?.entries.filter((entry) => entry.outcome === 'corrected')).toHaveLength(3);
  });

  it('parseEventDescriptions reads the set’s suffixed description column', () => {
    const descriptions = parseEventDescriptions(FILES);
    expect(descriptions?.get('OR016')).toContain('虚假财务报表');
    expect(descriptions?.size).toBe(8);
  });
});
