import { describe, expect, it } from 'vitest';
import {
  SafetyKernel,
  evaluateRouteEvidence,
  inspectOutgoingText,
  operationDigestOf,
  type RouteEvidence,
} from './safetyKernel';

const NOW = Date.parse('2026-12-23T13:00:00.000Z');
const goodEvidence: RouteEvidence = {
  costUsd: 0,
  zeroDataRetention: true,
  trainingUse: false,
  verifiedAt: '2026-12-21T00:00:00.000Z',
  reviewAfter: '2026-12-31T00:00:00.000Z',
};

function kernel(env: NodeJS.ProcessEnv = {}) {
  let now = NOW;
  return { k: new SafetyKernel({ env, now: () => now }), advance: (ms: number) => { now += ms; } };
}

describe('approval is screen-button only', () => {
  it.each(['voice', 'chat_text', 'operator_api', 'agent_self', 'schedule', 'unknown'] as const)(
    'refuses to mint an approval from %s',
    (source) => {
      const { k } = kernel();
      const r = k.issueScreenApproval({ source, actionClass: 'publish', operationDigest: 'd' });
      expect(r.ok).toBe(false);
    },
  );

  it('consequential action without approval is denied; with bound screen approval allowed once', () => {
    const { k } = kernel();
    const digest = operationDigestOf({ pr: 1 });
    expect(k.evaluate({ actionClass: 'publish', operationDigest: digest }).allowed).toBe(false);
    const issued = k.issueScreenApproval({ source: 'screen_button', actionClass: 'publish', operationDigest: digest });
    if (issued.ok === false) throw new Error('mint failed');
    expect(k.evaluate({ actionClass: 'publish', operationDigest: digest, approvalToken: issued.approval.token }).allowed).toBe(true);
    // single-use: replay is denied
    expect(k.evaluate({ actionClass: 'publish', operationDigest: digest, approvalToken: issued.approval.token }).allowed).toBe(false);
  });

  it('approval bound to a different operation or class does not transfer', () => {
    const { k } = kernel();
    const issued = k.issueScreenApproval({ source: 'screen_button', actionClass: 'merge', operationDigest: operationDigestOf({ pr: 1 }) });
    if (issued.ok === false) throw new Error('mint failed');
    expect(k.evaluate({ actionClass: 'merge', operationDigest: operationDigestOf({ pr: 2 }), approvalToken: issued.approval.token }).allowed).toBe(false);
    expect(k.evaluate({ actionClass: 'publish', operationDigest: operationDigestOf({ pr: 1 }), approvalToken: issued.approval.token }).allowed).toBe(false);
  });

  it('approval expires', () => {
    const { k, advance } = kernel();
    const digest = operationDigestOf({ x: 1 });
    const issued = k.issueScreenApproval({ source: 'screen_button', actionClass: 'external_send', operationDigest: digest });
    if (issued.ok === false) throw new Error('mint failed');
    advance(2 * 60 * 1000 + 1);
    expect(k.evaluate({ actionClass: 'external_send', operationDigest: digest, approvalToken: issued.approval.token }).allowed).toBe(false);
  });

  it('prepare/read need no approval (autonomous loop can work while owner absent)', () => {
    const { k } = kernel();
    expect(k.evaluate({ actionClass: 'prepare', operationDigest: 'd' }).allowed).toBe(true);
    expect(k.evaluate({ actionClass: 'status_read', operationDigest: 'd' }).allowed).toBe(true);
  });
});

describe('emergency stop latch', () => {
  it('any source can stop; stop blocks execution but not status; pending approvals die', () => {
    const { k } = kernel();
    const digest = operationDigestOf({ pr: 9 });
    const issued = k.issueScreenApproval({ source: 'screen_button', actionClass: 'publish', operationDigest: digest });
    if (issued.ok === false) throw new Error('mint failed');
    k.requestEmergencyStop('voice');
    expect(k.stopped).toBe(true);
    expect(k.evaluate({ actionClass: 'prepare', operationDigest: 'd' }).allowed).toBe(false);
    expect(k.evaluate({ actionClass: 'status_read', operationDigest: 'd' }).allowed).toBe(true);
    // pre-stop approval must not survive a later resume
    const resume = k.issueResumeApproval('screen_button');
    if (resume.ok === false) throw new Error('resume mint failed');
    expect(k.resumeFromStop({ source: 'screen_button', approvalToken: resume.approval.token }).allowed).toBe(true);
    expect(k.evaluate({ actionClass: 'publish', operationDigest: digest, approvalToken: issued.approval.token }).allowed).toBe(false);
  });

  it('voice/chat/operator/agent can never resume', () => {
    const { k } = kernel();
    k.requestEmergencyStop('screen_button');
    for (const source of ['voice', 'chat_text', 'operator_api', 'agent_self'] as const) {
      expect(k.resumeFromStop({ source }).allowed).toBe(false);
      expect(k.issueResumeApproval(source).ok).toBe(false);
    }
    expect(k.stopped).toBe(true);
  });

  it('env kill switch starts stopped (fail-closed deployment)', () => {
    const { k } = kernel({ ORIGIN_SAFETY_STOP: '1' });
    expect(k.stopped).toBe(true);
    expect(k.evaluate({ actionClass: 'execute_local', operationDigest: 'd' }).allowed).toBe(false);
  });

  it('resume token is single-use', () => {
    const { k } = kernel();
    k.requestEmergencyStop('voice');
    const resume = k.issueResumeApproval('screen_button');
    if (resume.ok === false) throw new Error('mint failed');
    expect(k.resumeFromStop({ source: 'screen_button', approvalToken: resume.approval.token }).allowed).toBe(true);
    k.requestEmergencyStop('voice');
    expect(k.resumeFromStop({ source: 'screen_button', approvalToken: resume.approval.token }).allowed).toBe(false);
  });
});

describe('route evidence gate ($0 / ZDR / no training)', () => {
  it('accepts current zero-cost ZDR no-training evidence', () => {
    expect(evaluateRouteEvidence(goodEvidence, NOW).allowed).toBe(true);
  });
  it.each([
    [{ ...goodEvidence, costUsd: 0.01 }, 'cost_not_zero'],
    [{ ...goodEvidence, zeroDataRetention: false }, 'zdr_unconfirmed'],
    [{ ...goodEvidence, trainingUse: true }, 'training_use_not_excluded'],
    [{ ...goodEvidence, verifiedAt: '2026-12-24T00:00:00.000Z' }, 'evidence_verified_in_future'],
    [{ ...goodEvidence, reviewAfter: '2026-12-23T12:59:59.000Z' }, 'evidence_expired'],
    [null, 'evidence_missing'],
  ])('refuses %o', (evidence, code) => {
    const r = evaluateRouteEvidence(evidence as RouteEvidence | null, NOW);
    expect(r.allowed).toBe(false);
    expect(r.reasons).toContain(code);
  });

  it('external route without evidence is denied inside evaluate()', () => {
    const { k } = kernel();
    const r = k.evaluate({ actionClass: 'prepare', operationDigest: 'd', usesExternalRoute: true });
    expect(r.allowed).toBe(false);
    expect(r.reasons).toContain('evidence_missing');
  });
});

describe('outgoing payload inspection', () => {
  it.each([
    '連絡先は090-1234-5678です',
    '連絡先は０９０-１２３４-５６７８です', // full-width bypass attempt
    'mail: someone@example.com',
    'mail: someone＠example.com', // full-width @
    '番号 1234 5678 9012', // spaced 12-digit personal number
    'card 4111-1111-1111-1111',
    'key gsk_abcdefghijklmnopqrstuv',
    'パスワードは秘密です',
    '〒100-0001 東京都',
  ])('blocks: %s', (payload) => {
    expect(inspectOutgoingText(payload).allowed).toBe(false);
  });

  it.each([
    '2026年12月23日の売上は1,357円でした',
    'PV530、成約4件、想定128万円',
    'TypeScriptの型エラーを修正する計画',
  ])('allows ordinary work text: %s', (payload) => {
    expect(inspectOutgoingText(payload).allowed).toBe(true);
  });

  it('reason codes never echo the payload', () => {
    const r = inspectOutgoingText('090-1234-5678');
    expect(JSON.stringify(r)).not.toContain('090');
  });
});

describe('audit chain', () => {
  it('verifies intact chain and detects tampering', () => {
    const { k } = kernel();
    k.evaluate({ actionClass: 'prepare', operationDigest: 'a' });
    k.requestEmergencyStop('voice');
    expect(k.verifyAuditChain()).toBe(true);
    const log = k.auditLog() as unknown as Array<{ allowed: boolean }>;
    log[0].allowed = false;
    expect(k.verifyAuditChain()).toBe(false);
  });
});
