import { createHash, randomUUID } from 'node:crypto';
import express, { type Request, type Router } from 'express';
import { rateLimit, type AugmentedRequest } from 'express-rate-limit';
import {
  canonicalParamsDigest,
  isSameOriginBrowserRequest,
  planSnapshotFromSteps,
  plannedStepsForGoal,
  type AgentRunConsumptionStore,
} from './agentOrchestratorV3.js';
import { planAgentToolsV3 } from './agentToolPlannerV3.js';
import {
  advanceAgentRun,
  textualArtifactOf,
  type AgentRunArtifactVerifier,
  type AgentRunToolRunner,
} from './agentRunAdvancer.js';
import type { AgentCodeDelegationPort } from './agentCodingDelegationV14.js';
import type { AgentModelExecutor } from './agentModelCall.js';
import type { AgentRunWriteLockStore } from './agentRunWriteLock.js';
import type { AgentAttachmentStore } from './agentAttachmentRecord.js';
import type { ToolExecutionContext, ToolName } from './toolRegistry.js';
import { containsLikelySecret } from './safeFilePolicy.js';
import {
  INTEROP_RUN_OWNER_BINDING,
  interopConfigured,
  interopSessionIssuanceEnabled,
  isInteropCapability,
  issueInteropToken,
  verifyInteropToken,
  INTEROP_IMPLEMENTED_CAPABILITIES,
  type InteropCapability,
} from './agentInteropToken.js';
import {
  MAX_AGENT_RUN_TTL_MS,
  type AgentRunRecord,
  type AgentRunStore,
} from './agentRunRecord.js';
import { createOriginChatRateLimiter } from '../server/originSecurity.js';

/**
 * ORIGIN×SOLA interop surface, slice 1: the `agent.run` pass-through
 * (design ORIGIN_SOLA_INTEROP_DESIGN_2026-12-04 §6.0/§6.4/§7, ruled
 * in §10). SOLA asks ORIGIN to run an agent task; the task becomes a
 * normal durable run under the interop owner binding, created with
 * the same planner and plan construction as the /api/agent/v3 flow.
 * The run is advanced by the interop status read itself (run-progress
 * fix, 2026-12-07): the advancer only runs when driven, and the v3
 * advance endpoint — the only previous driver — is unreachable for
 * interop runs, so without the advance-on-read the run sat queued
 * forever. State and result are read back in the existing run view
 * shape; a completed run additionally carries `result`, its final
 * answer rendered as readable text from its persisted final-step
 * artifact (interop result read, 2026-12-07), so SOLA can display
 * it without a second fetch.
 *
 * Receiver-side defenses (§7.3):
 * - owner binding is mandatory: every run is created and read under
 *   INTEROP_RUN_OWNER_BINDING, and reads under any other binding are
 *   indistinguishable from a missing run;
 * - capability-scoped authorization: the session token must carry the
 *   requested capability in its scopes;
 * - `containsPersonal: 'confirmed'` input is refused with the
 *   PERSONAL_DATA_NOT_PERMITTED reason code for every capability
 *   except the ones the design permits it for (§6.2 text.generate —
 *   not implemented in this slice, so nothing here accepts it);
 * - audit events carry counts, reason codes and digests only — never
 *   request bodies, goals, tokens or bindings.
 *
 * Idempotency (§6.0): the run id is derived deterministically from
 * (owner binding, requestId), so a re-sent request returns the
 * existing run instead of executing twice. A re-send whose payload
 * digest differs from the stored run's is a conflict (409), never a
 * silent re-run.
 */

export type InteropAuditEvent = {
  event: 'session-issued' | 'request-accepted' | 'request-replayed' | 'request-rejected' | 'run-read';
  capability?: InteropCapability;
  outcome: 'ok' | 'rejected';
  reasonCode?: string;
  /** SHA-256 of the request goal (agent.run) — never the goal itself. */
  requestDigest?: string;
  runId?: string;
  at: number;
};

export type InteropAuditSink = (event: InteropAuditEvent) => void;

/**
 * The one cross-origin caller of this surface: SOLA's production
 * origin. SOLA is a browser app on another origin, so without CORS
 * its fetch cannot even complete the preflight for an
 * Authorization-bearing request, and the browser would withhold every
 * response (including error responses) from the page. The allowlist
 * is this single exact origin — no wildcard, no pattern matching.
 *
 * CORS only controls whether a browser lets the calling page read
 * the response. It is NOT authentication and changes nothing about
 * the token verification below: a caller from the allowed origin
 * still needs a valid interop token, and a caller from anywhere else
 * gains nothing (its browser simply cannot read the answers).
 */
export const INTEROP_ALLOWED_ORIGIN = 'https://sola-personal.nori72ny.workers.dev';
const INTEROP_CORS_ALLOW_METHODS = 'GET, POST, OPTIONS';
const INTEROP_CORS_ALLOW_HEADERS = 'Authorization, Content-Type';

const defaultAuditSink: InteropAuditSink = (event) => {
  console.info('ORIGIN_INTEROP_AUDIT', JSON.stringify(event));
};

const MAX_GOAL_CHARS = 4000;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

const digestText = (text: string) => createHash('sha256').update(text).digest('hex');

/** The run id a (binding, requestId) pair maps to. Deterministic so a
 * re-send lands on the same run in any process. */
export function interopRunIdForRequest(requestId: string): string {
  return `run-interop-${digestText(`${INTEROP_RUN_OWNER_BINDING}:${requestId}`).slice(0, 32)}`;
}

/**
/**
 * The public run view, field-for-field the same shape as
 * publicAgentRunView in agentOrchestratorV3.ts (the existing runs
 * retrieval shape the design §6.0 requires interop reads to use),
 * plus `result` — the completed run's final answer text (interop
 * result read, 2026-12-07). SOLA reads `run.result` first when it
 * renders a terminal run, so the field carries readable text, never
 * a raw artifact JSON string. It is present only for completed runs
 * whose final artifact rendered to text; queued, running, held and
 * failed runs carry no `result` key at all.
 */
function interopRunView(record: AgentRunRecord, result?: string) {
  return {
    runId: record.runId,
    status: record.status,
    goal: record.goal,
    plan: record.plan,
    planDigest: record.planDigest,
    stepsState: record.stepsState,
    parentRunId: record.parentRunId,
    priority: record.priority,
    hold: record.hold,
    quotaLedger: record.quotaLedger,
    approvalDeadlineAt: record.approvalDeadlineAt ? new Date(record.approvalDeadlineAt).toISOString() : null,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    expiresAt: new Date(record.expiresAt).toISOString(),
    ...(result !== undefined ? { result } : {}),
  };
}

/** Upper bound on the rendered result text in a run read response. */
const MAX_INTEROP_RESULT_CHARS = 8000;

/**
 * The notice a research-final run's `result` opens with when the
 * answer composition was not possible (answer composition join,
 * 2026-12-09): the sources are evidence, not the answer, and the
 * read says so instead of carrying no `result` at all, which the
 * SOLA side would misread as a missing result.
 */
export const INTEROP_EVIDENCE_ONLY_NOTICE = '答えの文章を作成できなかったため、集めた出典のみを表示しています。出典は根拠資料であり、答えそのものではありません。';

/**
 * Renders a completed run's final step artifact as the readable
 * answer text SOLA displays (interop result read, 2026-12-07).
 * The artifact itself is never returned raw: a search artifact is
 * a sources JSON envelope, a document artifact a content JSON
 * envelope — neither is a final answer a person can read. Only the
 * tools with a defined textual form render; anything else (a
 * repository listing, a verification JSON, a file path) yields
 * undefined so the read carries no `result` rather than a
 * misleading one. Lines that trip the likely-secret screen are
 * dropped, the same screen the live detail applies to sources.
 */
export function interopResultText(toolName: ToolName, artifact: string): string | undefined {
  if (toolName === 'web_search_grounding') return renderSearchResultText(artifact);
  let text: string | undefined;
  if (toolName === 'code_interpreter' || toolName === 'image_prompt_compiler') {
    text = artifact;
  } else {
    text = textualArtifactOf(toolName, artifact);
  }
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  if (!trimmed || containsLikelySecret(trimmed)) return undefined;
  return trimmed.slice(0, MAX_INTEROP_RESULT_CHARS);
}

function renderSearchResultText(artifact: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(artifact);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  // Answer composition join (2026-12-09): an answer envelope — the
  // composed result body the advancer delivers for a research-final
  // run — renders as its title and body, the composed answer itself,
  // never as its evidence blocks.
  const envelope = parsed as { kind?: unknown; title?: unknown; body?: unknown };
  if (envelope.kind === 'agent-answer'
    && typeof envelope.title === 'string' && envelope.title.trim()
    && typeof envelope.body === 'string' && envelope.body.trim()
    && !containsLikelySecret(envelope.body)) {
    return `${envelope.title.trim()}\n\n${envelope.body.trim()}`.slice(0, MAX_INTEROP_RESULT_CHARS);
  }
  const rawSources = (parsed as { sources?: unknown }).sources;
  if (!Array.isArray(rawSources)) return undefined;
  const blocks: string[] = [];
  for (const raw of rawSources) {
    if (blocks.length >= 8) break;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue;
    const candidate = raw as { title?: unknown; url?: unknown; excerpt?: unknown };
    if (typeof candidate.title !== 'string' || typeof candidate.url !== 'string') continue;
    const title = candidate.title.trim();
    const url = candidate.url.trim();
    if (!title || !url || containsLikelySecret(title) || containsLikelySecret(url)) continue;
    const lines = [`【${title}】`];
    if (typeof candidate.excerpt === 'string') {
      const excerpt = candidate.excerpt.trim();
      if (excerpt && !containsLikelySecret(excerpt)) lines.push(excerpt);
    }
    lines.push(url);
    blocks.push(lines.join('\n'));
  }
  if (blocks.length === 0) return undefined;
  const rendered = blocks.join('\n\n');
  // An artifact the advancer marked evidence-only (composition was
  // not possible) opens with the notice, like the composed-result
  // path in readInteropResult.
  if ((parsed as { resultKind?: unknown }).resultKind === 'evidence-only') {
    return `${INTEROP_EVIDENCE_ONLY_NOTICE}\n\n${rendered}`.slice(0, MAX_INTEROP_RESULT_CHARS);
  }
  return rendered.slice(0, MAX_INTEROP_RESULT_CHARS);
}

/**
 * Reads a completed run's final answer (interop result read,
 * 2026-12-07; answer composition join, 2026-12-09). A research-final
 * run's composed result, recorded on the final step's live detail,
 * takes precedence: an answer renders as the answer, evidence-only
 * as the notice plus the source blocks. Otherwise the answer is
 * rendered from the persisted final-step artifact — the only
 * durable home for the final output, since the completing advance's
 * hand-off is delivery-only — so a run completed in an earlier
 * advance, or before this fix was deployed, has no row and yields
 * undefined. Fail-soft throughout: a store read failure or a row
 * that does not match the completed final step (attempt or index)
 * means no `result`, never a broken read.
 */
async function readInteropResult(runStore: AgentRunStore, record: AgentRunRecord): Promise<string | undefined> {
  const finalIndex = record.plan.length - 1;
  if (finalIndex < 0) return undefined;
  const finalState = record.stepsState[finalIndex];
  if (!finalState || finalState.status !== 'completed') return undefined;
  let rows: Awaited<ReturnType<AgentRunStore['listStepArtifacts']>>;
  try {
    rows = await runStore.listStepArtifacts(record.runId);
  } catch {
    return undefined;
  }
  const row = rows
    .filter((candidate) => candidate.stepIndex === finalIndex && candidate.attempt === finalState.attempts)
    .sort((a, b) => b.attempt - a.attempt)[0];
  const step = record.plan[finalIndex];
  const artifactText = row && step ? interopResultText(step.toolName, row.artifact) : undefined;
  // Answer composition join (2026-12-09): the advancer records the
  // composed result on the final step's live detail at completion.
  // An answer renders as its title and body — the composed answer
  // itself, ahead of any artifact rendering. Evidence-only opens
  // with the notice and continues with the source blocks, so the
  // read never presents excerpts as the answer and never drops the
  // `result` the SOLA side reads first.
  const composed = finalState.liveDetail?.composedResult;
  if (composed?.kind === 'answer') {
    const text = `${composed.title}\n\n${composed.body}`.trim();
    if (text && !containsLikelySecret(text)) return text.slice(0, MAX_INTEROP_RESULT_CHARS);
  }
  if (composed?.kind === 'evidence-only') {
    return artifactText !== undefined && !artifactText.startsWith(INTEROP_EVIDENCE_ONLY_NOTICE)
      ? `${INTEROP_EVIDENCE_ONLY_NOTICE}\n\n${artifactText}`.slice(0, MAX_INTEROP_RESULT_CHARS)
      : (artifactText ?? INTEROP_EVIDENCE_ONLY_NOTICE);
  }
  return artifactText;
}

type InteropRequestBody = {
  formatVersion?: unknown;
  requestId?: unknown;
  from?: unknown;
  capability?: unknown;
  input?: unknown;
  privacy?: unknown;
  callback?: unknown;
};

function bearerToken(req: Request): string | undefined {
  const header = req.get('authorization');
  if (!header || !header.startsWith('Bearer ')) return undefined;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : undefined;
}

/** containsPersonal declared anywhere it can appear: the request-level
 * privacy block, or the privacy block of an envelope/package input.
 * The strictest declaration wins — a 'confirmed' at any level is
 * never masked by a weaker declaration at another level. */
function declaredContainsPersonal(body: InteropRequestBody): string | undefined {
  const fromBlock = (value: unknown): string | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const declared = (value as { containsPersonal?: unknown }).containsPersonal;
    return typeof declared === 'string' ? declared : undefined;
  };
  const declared = [
    fromBlock(body.privacy),
    fromBlock((body.input as { privacy?: unknown } | undefined)?.privacy),
  ].filter((value) => value !== undefined);
  if (declared.includes('confirmed')) return 'confirmed';
  return declared[0];
}

export type AgentInteropV1Deps = {
  runStore?: AgentRunStore;
  now?: () => number;
  audit?: InteropAuditSink;
  /**
   * Advancement deps (run-progress fix, 2026-12-07): the pieces
   * `advanceAgentRun` needs, wired in createOriginApp from the same
   * stores the /api/agent/v3 router uses. When `consumptionStore`
   * is absent the run read stays read-only (the previous behavior)
   * instead of failing the status poll — advancement is unavailable
   * without replay protection, never a reason to break the read.
   * `runTool` / `verifyArtifact` / `verifyCompletion` are test
   * overrides only; production leaves them at the advancer defaults.
   */
  consumptionStore?: AgentRunConsumptionStore;
  writeLockStore?: AgentRunWriteLockStore;
  attachmentStore?: AgentAttachmentStore;
  codeDelegation?: AgentCodeDelegationPort;
  modelCall?: AgentModelExecutor;
  searchFetchImpl?: ToolExecutionContext['searchFetchImpl'];
  runTool?: AgentRunToolRunner;
  verifyArtifact?: AgentRunArtifactVerifier;
  verifyCompletion?: () => Promise<{ ok: boolean }>;
};

export function createAgentInteropV1Router(
  env: NodeJS.ProcessEnv = process.env,
  deps?: AgentInteropV1Deps,
): Router {
  const router = express.Router();
  const now = deps?.now ?? Date.now;
  const audit = deps?.audit ?? defaultAuditSink;
  const runStore = deps?.runStore;
  const consumptionStore = deps?.consumptionStore;
  // The tool context is built exactly as createAgentOrchestratorV3Router
  // builds it: the advancer's default tool runner executes steps with
  // this context, so an interop run's steps run with the same tools,
  // code delegation and model executor as a v3 run's.
  const toolContext: ToolExecutionContext = {
    codeDelegation: deps?.codeDelegation,
    env,
    ...(deps?.modelCall ? { modelCall: deps.modelCall } : {}),
    ...(deps?.searchFetchImpl ? { searchFetchImpl: deps.searchFetchImpl } : {}),
  };

  // CORS for the SOLA browser app (see INTEROP_ALLOWED_ORIGIN above).
  // Runs before every route in this router — and only this router —
  // so error responses carry the headers too and the browser can read
  // the reason codes. Preflights are answered here directly: they
  // carry no token by design, so they must not reach the token checks
  // (or the rate limiters) at all.
  router.use((req, res, next) => {
    const allowed = req.get('origin') === INTEROP_ALLOWED_ORIGIN;
    if (allowed) {
      res.setHeader('Access-Control-Allow-Origin', INTEROP_ALLOWED_ORIGIN);
      res.vary('Origin');
    }
    if (req.method === 'OPTIONS') {
      if (allowed) {
        res.setHeader('Access-Control-Allow-Methods', INTEROP_CORS_ALLOW_METHODS);
        res.setHeader('Access-Control-Allow-Headers', INTEROP_CORS_ALLOW_HEADERS);
      }
      return res.status(204).end();
    }
    return next();
  });

  // Same two-layer rate limiting as /api/agent/v3 (outer sustained
  // ceiling recognized by static analysis + inner shared POST bucket).
  const rateLimitGuard = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      const resetTime = (req as AugmentedRequest).rateLimit?.resetTime;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil(((resetTime?.getTime() ?? Date.now() + 60_000) - Date.now()) / 1_000),
      );
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        code: 'CHAT_RATE_LIMITED',
        message: '短時間の依頼が集中しています。少し待ってから再度お試しください。',
        retryable: true,
        requestId: `origin-${randomUUID()}`,
        retryAfterSeconds,
        retryAfterMs: retryAfterSeconds * 1_000,
      });
    },
  });
  const postLimiter = createOriginChatRateLimiter(Date.now, ['POST']);

  const reject = (
    res: express.Response,
    status: number,
    code: string,
    event: Partial<InteropAuditEvent> = {},
  ) => {
    audit({ event: 'request-rejected', outcome: 'rejected', reasonCode: code, at: now(), ...event });
    return res.status(status).json({ ok: false, formatVersion: 1, code });
  };

  // -- Session issuance (§7.2 案1) ------------------------------------
  // The owner's browser is redirected to ORIGIN once; a page on the
  // ORIGIN origin mints the short-lived token here. A same-origin
  // Origin header is forgeable by any non-browser client, so it is
  // not authentication: issuance is disabled unless
  // ORIGIN_INTEROP_SESSION_ENABLED=true (see
  // interopSessionIssuanceEnabled), and even then this route refuses
  // any non-same-origin caller.
  router.post('/api/interop/v1/session', rateLimitGuard, postLimiter, (req, res) => {
    if (!interopSessionIssuanceEnabled(env)) {
      return reject(res, 503, 'INTEROP_SESSION_DISABLED');
    }
    if (!interopConfigured(env)) {
      return reject(res, 503, 'INTEROP_NOT_CONFIGURED');
    }
    // M-04＋外部8.05/10是正: 発行口は同Host厳格判定のみ。APP_URL越境
    // 例外・Fetch Metadata矛盾・非直列化Originでは発行しない。
    // requests側はSOLAの越境呼出が設計どおりのため対象外
    // （トークン認証が本体）。
    if (!isSameOriginBrowserRequest(req, env)) {
      return reject(res, 403, 'AUTH_REQUIRED');
    }
    const requested = (req.body ?? {}) as { scopes?: unknown };
    const scopes: InteropCapability[] = [];
    if (requested.scopes !== undefined) {
      if (!Array.isArray(requested.scopes) || requested.scopes.some((scope) => !isInteropCapability(scope))) {
        return reject(res, 400, 'INTEROP_REQUEST_INVALID');
      }
      for (const scope of requested.scopes as InteropCapability[]) {
        if (!scopes.includes(scope)) scopes.push(scope);
      }
    }
    if (scopes.length === 0) scopes.push('agent.run');
    const unimplemented = scopes.find((scope) => !INTEROP_IMPLEMENTED_CAPABILITIES.includes(scope));
    if (unimplemented) {
      return reject(res, 422, 'CAPABILITY_UNAVAILABLE', { capability: unimplemented });
    }
    const issued = issueInteropToken(scopes, env, now());
    audit({ event: 'session-issued', outcome: 'ok', at: now() });
    return res.status(201).json({
      ok: true,
      formatVersion: 1,
      token: issued.token,
      tokenType: 'Bearer',
      scopes,
      expiresAt: new Date(issued.expiresAt).toISOString(),
    });
  });

  // -- Request intake (§6.0) ------------------------------------------
  router.post('/api/interop/v1/requests', rateLimitGuard, postLimiter, async (req, res) => {
    if (!interopConfigured(env)) {
      return reject(res, 503, 'INTEROP_NOT_CONFIGURED');
    }
    const token = verifyInteropToken(bearerToken(req), env, now());
    if (!token) {
      return reject(res, 401, 'AUTH_REQUIRED');
    }
    const body = (req.body ?? {}) as InteropRequestBody;
    if (body.formatVersion !== 1) {
      return reject(res, 400, 'INTEROP_FORMAT_VERSION_UNSUPPORTED');
    }
    if (typeof body.requestId !== 'string' || !REQUEST_ID_PATTERN.test(body.requestId)) {
      return reject(res, 400, 'INTEROP_REQUEST_INVALID');
    }
    if (body.from !== 'sola') {
      return reject(res, 400, 'INTEROP_REQUEST_INVALID');
    }
    if (!isInteropCapability(body.capability)) {
      return reject(res, 400, 'INTEROP_REQUEST_INVALID');
    }
    const capability = body.capability;
    if (!INTEROP_IMPLEMENTED_CAPABILITIES.includes(capability)) {
      return reject(res, 422, 'CAPABILITY_UNAVAILABLE', { capability });
    }
    if (!token.scopes.includes(capability)) {
      return reject(res, 403, 'CAPABILITY_NOT_PERMITTED', { capability });
    }
    if (body.callback !== 'run') {
      return reject(res, 422, 'INTEROP_CALLBACK_UNSUPPORTED', { capability });
    }
    // Privacy gate (§7.3): confirmed personal data is accepted only by
    // the capabilities the design permits it for (§6.2 text.generate).
    // agent.run is not one of them in this slice, so it is refused
    // here — before any planning or storage — with the reason code.
    const containsPersonal = declaredContainsPersonal(body);
    if (containsPersonal !== undefined && containsPersonal !== 'none' && containsPersonal !== 'possible') {
      if (containsPersonal === 'confirmed') {
        return reject(res, 403, 'PERSONAL_DATA_NOT_PERMITTED', { capability });
      }
      return reject(res, 400, 'INTEROP_REQUEST_INVALID', { capability });
    }

    // agent.run input: { params: { goal } } (§6.0 params form).
    const input = (body.input ?? {}) as { params?: { goal?: unknown } };
    const goal = typeof input.params?.goal === 'string' ? input.params.goal.trim() : '';
    if (!goal || goal.length > MAX_GOAL_CHARS) {
      return reject(res, 400, 'INTEROP_REQUEST_INVALID', { capability });
    }
    const requestDigest = digestText(goal);

    if (!runStore) {
      return reject(res, 503, 'INTEROP_RUN_STORE_UNAVAILABLE', { capability, requestDigest });
    }

    const planned = planAgentToolsV3(goal);
    if (!planned.ok) {
      return reject(res, 422, 'INTEROP_PLAN_UNAVAILABLE', { capability, requestDigest });
    }
    const steps = plannedStepsForGoal(goal, planned.steps);
    const planDigest = canonicalParamsDigest(steps);
    const runId = interopRunIdForRequest(body.requestId);

    try {
      const created = await runStore.create({
        runId,
        ownerBinding: INTEROP_RUN_OWNER_BINDING,
        goal,
        status: 'queued',
        plan: planSnapshotFromSteps(steps),
        planDigest,
        stepsState: steps.map((_, index) => ({ id: `task-${index + 1}`, status: 'queued' as const, attempts: 0 })),
        expiresAt: now() + MAX_AGENT_RUN_TTL_MS,
      });
      if (!created) {
        // Idempotent replay: the same (binding, requestId) already has
        // its run. Return it when the payload is the same one; a
        // different payload under the same requestId is a conflict,
        // never a second execution.
        const existing = await runStore.get(runId, INTEROP_RUN_OWNER_BINDING);
        if (existing && existing.planDigest === planDigest && digestText(existing.goal) === requestDigest) {
          audit({ event: 'request-replayed', capability, outcome: 'ok', requestDigest, runId, at: now() });
          return res.status(200).json({
            ok: true,
            formatVersion: 1,
            requestId: body.requestId,
            runId,
            idempotent: true,
            run: interopRunView(existing),
          });
        }
        return reject(res, 409, 'INTEROP_REQUEST_ID_CONFLICT', { capability, requestDigest, runId });
      }
      audit({ event: 'request-accepted', capability, outcome: 'ok', requestDigest, runId, at: now() });
      return res.status(201).json({
        ok: true,
        formatVersion: 1,
        requestId: body.requestId,
        runId,
        run: interopRunView(created),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.startsWith('AGENT_RUN_')) return reject(res, 400, message, { capability, requestDigest, runId });
      return reject(res, 500, 'INTEROP_RUN_STORE_FAILURE', { capability, requestDigest, runId });
    }
  });

  // -- Run read-back (§6.0: state and result via the runs shape) -------
  // Run-progress fix (2026-12-07): a run advances only when something
  // calls `advanceAgentRun` on it, and the only caller was the v3
  // advance endpoint, which interop runs can never reach (SOLA holds
  // no v3 credentials and the interop binding is distinct). So an
  // interop run sat queued forever — 41 minutes in the production
  // repro, attempts 0. The read now advances a queued/running run
  // before answering, driven by the same polling SOLA already does:
  // each status poll moves the run one advance forward, and the
  // response carries the fresh view, exactly as the v3 advance
  // endpoint re-reads after advancing. Advancement never breaks the
  // read: a missing advance dependency leaves the read read-only, an
  // advance failure is swallowed, and the next poll retries.
  router.get('/api/interop/v1/runs/:runId', rateLimitGuard, async (req, res) => {
    if (!interopConfigured(env)) {
      return reject(res, 503, 'INTEROP_NOT_CONFIGURED');
    }
    const token = verifyInteropToken(bearerToken(req), env, now());
    if (!token) {
      return reject(res, 401, 'AUTH_REQUIRED');
    }
    if (!token.scopes.includes('agent.run')) {
      return reject(res, 403, 'CAPABILITY_NOT_PERMITTED', { capability: 'agent.run' });
    }
    const runId = typeof req.params.runId === 'string' ? req.params.runId : '';
    if (!runId.startsWith('run-')) {
      return reject(res, 400, 'INTEROP_REQUEST_INVALID');
    }
    if (!runStore) {
      return reject(res, 503, 'INTEROP_RUN_STORE_UNAVAILABLE');
    }
    try {
      const record = await runStore.get(runId, INTEROP_RUN_OWNER_BINDING);
      if (!record) {
        return reject(res, 404, 'INTEROP_RUN_NOT_FOUND', { runId });
      }
      let viewRecord = record;
      if ((record.status === 'queued' || record.status === 'running') && consumptionStore) {
        try {
          const outcome = await advanceAgentRun(
            {
              runStore,
              consumptionStore,
              toolContext,
              writeLockStore: deps?.writeLockStore,
              attachmentStore: deps?.attachmentStore,
              // Interop result read (2026-12-07): persist step
              // artifacts and the final step's artifact for interop
              // runs, so a completed run's final answer stays
              // readable in the store after the completing advance's
              // one-time hand-off is gone. Scoped to interop runs
              // only — the v3 flow keeps its env-gated default.
              stepArtifactsEnabled: true,
              persistFinalStepArtifact: true,
              ...(deps?.runTool ? { runTool: deps.runTool } : {}),
              ...(deps?.verifyArtifact ? { verifyArtifact: deps.verifyArtifact } : {}),
              ...(deps?.verifyCompletion ? { verifyCompletion: deps.verifyCompletion } : {}),
              now,
            },
            record,
            `driver-interop-${randomUUID()}`,
          );
          const refreshed = await runStore.get(runId, INTEROP_RUN_OWNER_BINDING).catch(() => null);
          viewRecord = refreshed ?? outcome.record;
        } catch {
          // Advancement failed; the run is still readable and the next
          // poll retries the advance from the persisted state.
        }
      }
      // Interop result read (2026-12-07): a completed run carries
      // its final answer text so SOLA can display it. The read stays
      // readable when the result cannot be found — the run simply
      // carries no `result` key.
      const result = viewRecord.status === 'completed'
        ? await readInteropResult(runStore, viewRecord)
        : undefined;
      audit({ event: 'run-read', capability: 'agent.run', outcome: 'ok', runId, at: now() });
      return res.json({ ok: true, formatVersion: 1, run: interopRunView(viewRecord, result) });
    } catch {
      return reject(res, 500, 'INTEROP_RUN_STORE_FAILURE', { runId });
    }
  });

  return router;
}
