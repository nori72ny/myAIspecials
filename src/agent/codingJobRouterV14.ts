import { Router, type Request, type Response } from 'express';
import { rateLimit, type AugmentedRequest } from 'express-rate-limit';
import {
  CODING_JOB_ID_PATTERN,
  codingJobCryptoConfiguredV14,
  codingJobDataKeyConfiguredV14,
  codingJobOwnerHashConfiguredV14,
  createCodingJobEnvelopeV14,
  hashCodingJobOwnerV14,
} from './codingJobCryptoV14.js';
import {
  codingJobDispatchConfiguredV14,
  type CodingJobDispatchReceiptV14,
} from './codingJobDispatchV14.js';
import {
  authenticateCodingJobOperatorV14,
  CODING_JOB_OPERATOR_OWNER_BINDING_V14,
  codingJobAuthorizationModeV14,
  codingJobOperatorConfiguredV14,
} from './codingJobOperatorAuthV14.js';
import { decryptCodingJobResultV14, type CodingJobResultV14 } from './codingJobResultV14.js';
import type { PostgresCodingJobResultStoreV14 } from './codingJobResultStoreV14.js';
import type { CodingJobPublicRecordV14, PostgresCodingJobStoreV14 } from './supabaseCodingJobStoreV14.js';

const FIXED_TARGET_KEY = 'origin:self';
const DEFAULT_TTL_MINUTES = 24 * 60;
const MAX_TTL_MINUTES = 7 * 24 * 60;
const WORKER_ENABLED_ENV = 'ORIGIN_CODING_WORKER_ENABLED';
const READINESS_PROBE_JOB_ID = 'coding-0000000000000000000000';
const READINESS_PROBE_OWNER_HASH = '0'.repeat(64);
const SAFE_PROBE_ERROR_CODE = /^[A-Za-z0-9_.:-]{1,80}$/;
const loggedProbeFailures = new Set<string>();

type CodingJobApiStoreV14 = Pick<PostgresCodingJobStoreV14, 'create' | 'getJob' | 'requestCancel'>;
type CodingJobApiResultStoreV14 = Pick<PostgresCodingJobResultStoreV14, 'get' | 'delete'>;
type DispatchFn = (jobId: string, env: NodeJS.ProcessEnv) => Promise<CodingJobDispatchReceiptV14>;
type ResultDetailsState = 'pending' | 'available' | 'unavailable' | 'not_applicable';
type DatabaseProbeStoreV14 = 'job-store' | 'result-store';

type CodingJobReadinessV14 = {
  ready: boolean;
  controlPlaneReady: boolean;
  databaseReady: boolean;
  storeConfigured: boolean;
  resultStoreConfigured: boolean;
  storeReady: boolean;
  resultStoreReady: boolean;
  authorizationReady: boolean;
  ownerBindingReady: boolean;
  dataKeyReady: boolean;
  cryptoReady: boolean;
  dispatchReady: boolean;
  workerEnabled: boolean;
};

function safeDatabaseProbeFailureCode(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('code' in error && typeof error.code === 'string' && SAFE_PROBE_ERROR_CODE.test(error.code)) return error.code;
    if ('name' in error && typeof error.name === 'string' && SAFE_PROBE_ERROR_CODE.test(error.name)) return error.name;
  }
  return 'UNKNOWN';
}

function logDatabaseProbeFailure(store: DatabaseProbeStoreV14, error: unknown): void {
  const code = safeDatabaseProbeFailureCode(error);
  const key = `${store}:${code}`;
  if (loggedProbeFailures.has(key)) return;
  loggedProbeFailures.add(key);
  // Do not log exception messages, stacks, SQL, host names, environment values,
  // or connection strings. A bounded class/code is enough for production triage.
  console.error('ORIGIN_CODING_DB_PROBE_FAILED', { store, code });
}

async function liveStoreReady(store: CodingJobApiStoreV14 | undefined): Promise<boolean> {
  if (!store) return false;
  try {
    await store.getJob(READINESS_PROBE_JOB_ID, READINESS_PROBE_OWNER_HASH);
    return true;
  } catch (error) {
    logDatabaseProbeFailure('job-store', error);
    return false;
  }
}

async function liveResultStoreReady(resultStore: CodingJobApiResultStoreV14 | undefined): Promise<boolean> {
  if (!resultStore) return false;
  try {
    await resultStore.get(READINESS_PROBE_JOB_ID);
    return true;
  } catch (error) {
    logDatabaseProbeFailure('result-store', error);
    return false;
  }
}

async function readiness(
  env: NodeJS.ProcessEnv,
  store: CodingJobApiStoreV14 | undefined,
  resultStore: CodingJobApiResultStoreV14 | undefined,
): Promise<CodingJobReadinessV14> {
  const storeConfigured = Boolean(store);
  const resultStoreConfigured = Boolean(resultStore);
  const [storeReady, resultStoreReady] = await Promise.all([
    liveStoreReady(store),
    liveResultStoreReady(resultStore),
  ]);
  const authorizationReady = codingJobOperatorConfiguredV14(env);
  const ownerBindingReady = codingJobOwnerHashConfiguredV14(env);
  const dataKeyReady = codingJobDataKeyConfiguredV14(env);
  const cryptoReady = codingJobCryptoConfiguredV14(env);
  const dispatchReady = codingJobDispatchConfiguredV14(env);
  const workerEnabled = env[WORKER_ENABLED_ENV] === 'true';
  const databaseReady = storeReady && resultStoreReady;
  const controlPlaneReady = storeReady && authorizationReady && ownerBindingReady;
  return {
    ready: controlPlaneReady && resultStoreReady && dataKeyReady && dispatchReady && workerEnabled,
    controlPlaneReady,
    databaseReady,
    storeConfigured,
    resultStoreConfigured,
    storeReady,
    resultStoreReady,
    authorizationReady,
    ownerBindingReady,
    dataKeyReady,
    cryptoReady,
    dispatchReady,
    workerEnabled,
  };
}

function requireApiAuth(req: Request, res: Response, env: NodeJS.ProcessEnv, store: CodingJobApiStoreV14 | undefined): { store: CodingJobApiStoreV14; ownerHash: string } | null {
  const controlReady = Boolean(store) && codingJobOperatorConfiguredV14(env) && codingJobOwnerHashConfiguredV14(env);
  if (!controlReady) {
    res.status(503).json({ ok: false, code: 'CODING_JOB_API_NOT_READY', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    return null;
  }
  if (!authenticateCodingJobOperatorV14(req, env)) {
    res.status(401).json({ ok: false, code: 'CODING_JOB_AUTHENTICATION_REQUIRED', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    return null;
  }
  try {
    return {
      store: store as CodingJobApiStoreV14,
      ownerHash: hashCodingJobOwnerV14(CODING_JOB_OPERATOR_OWNER_BINDING_V14, env),
    };
  } catch {
    res.status(503).json({ ok: false, code: 'CODING_JOB_API_NOT_READY', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    return null;
  }
}

function publicJson(record: CodingJobPublicRecordV14) {
  return {
    jobId: record.jobId,
    targetKey: record.targetKey,
    status: record.status,
    attempt: record.attempt,
    version: record.version,
    cancelRequested: record.cancelRequested,
    resultCode: record.resultCode,
    changedPaths: record.changedPaths,
    createdAt: new Date(record.createdAt).toISOString(),
    updatedAt: new Date(record.updatedAt).toISOString(),
    expiresAt: new Date(record.expiresAt).toISOString(),
  };
}

async function eraseCancelledResult(
  record: CodingJobPublicRecordV14,
  resultStore: CodingJobApiResultStoreV14 | undefined,
): Promise<void> {
  if (record.status !== 'cancelled' || !resultStore) return;
  await resultStore.delete(record.jobId).catch(() => undefined);
}

async function resultDetails(
  record: CodingJobPublicRecordV14,
  resultStore: CodingJobApiResultStoreV14 | undefined,
  env: NodeJS.ProcessEnv,
): Promise<{ result: CodingJobResultV14 | null; resultDetailsState: ResultDetailsState }> {
  if (record.status === 'cancelled') return { result: null, resultDetailsState: 'not_applicable' };
  if (!['verified', 'blocked', 'failed'].includes(record.status)) return { result: null, resultDetailsState: 'pending' };
  if (!resultStore) return { result: null, resultDetailsState: 'unavailable' };
  try {
    const encoded = await resultStore.get(record.jobId);
    if (!encoded) return { result: null, resultDetailsState: 'unavailable' };
    return { result: decryptCodingJobResultV14(record.jobId, encoded, env), resultDetailsState: 'available' };
  } catch {
    return { result: null, resultDetailsState: 'unavailable' };
  }
}

export function createCodingJobV14Router(
  env: NodeJS.ProcessEnv = process.env,
  store: CodingJobApiStoreV14 | undefined,
  // Required: dispatch bound to gateFetch('github-dispatch') at the
  // composition root. No default sender fallback.
  dispatch: DispatchFn,
  resultStore?: CodingJobApiResultStoreV14,
) {
  const router = Router();

  // The status route verifies operator credentials (its detailed view is
  // behind operator auth), so it is metered with the same express-rate-limit
  // pattern and ceiling as the agent v3 routes: 60 requests per minute per
  // IP (CodeQL js/missing-rate-limiting). Legitimate readiness probes stay
  // far below this ceiling.
  const codingStatusRateLimitGuard = rateLimit({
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
        ok: false,
        code: 'CODING_JOB_RATE_LIMITED',
        retryAfterSeconds,
        retryAfterMs: retryAfterSeconds * 1_000,
        freeOnly: true,
        costUsd: 0,
        paidFallbackUsed: false,
      });
    },
  });

  router.get('/api/coding/v1.4/status', codingStatusRateLimitGuard, async (req, res) => {
    const state = await readiness(env, store, resultStore);
    // Unauthenticated callers only learn that the capability exists and
    // whether it is ready. The readiness breakdown and configuration values
    // below (authorization mode, persistence and probe descriptors, target
    // alias) are reconnaissance material, so they are returned solely to a
    // request that authenticates as the coding operator.
    const publicStatus = {
      ok: true,
      version: '1.4',
      capability: 'durable-agentic-coding-jobs',
      ready: state.ready,
      freeOnly: true,
      costUsd: 0,
      paidFallbackEnabled: false,
      gitPublished: false,
      deployed: false,
    };
    if (!authenticateCodingJobOperatorV14(req, env)) {
      return res.status(200).json(publicStatus);
    }
    return res.status(200).json({
      ...publicStatus,
      ...state,
      resultDetailsReady: state.resultStoreReady,
      databaseProbe: 'live-schema-select',
      targetMode: 'server-owned-fixed-alias',
      targetKey: FIXED_TARGET_KEY,
      publicDispatchPayload: 'opaque-job-id-only',
      persistence: 'encrypted-bounded-postgres',
      resultPersistence: 'encrypted-bounded-postgres',
      authorizationMode: codingJobAuthorizationModeV14(env),
      authorizationScope: 'coding-v1.4-only-when-dedicated',
      workerOptInRequired: true,
    });
  });

  router.post('/api/coding/v1.4/jobs', async (req, res) => {
    const state = await readiness(env, store, resultStore);
    if (!state.ready) {
      return res.status(503).json({ ok: false, code: 'CODING_JOB_API_NOT_READY', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
    const auth = requireApiAuth(req, res, env, store);
    if (!auth) return;
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ ok: false, code: 'CODING_JOB_REQUEST_INVALID', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
    const input = body as Record<string, unknown>;
    if (!Object.keys(input).every(key => ['goal', 'confirmRun', 'ttlMinutes'].includes(key)) || input.confirmRun !== true || typeof input.goal !== 'string') {
      return res.status(400).json({ ok: false, code: 'CODING_JOB_CONFIRMATION_REQUIRED', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
    const ttlMinutes = input.ttlMinutes === undefined ? DEFAULT_TTL_MINUTES : input.ttlMinutes;
    if (!Number.isInteger(ttlMinutes) || Number(ttlMinutes) < 1 || Number(ttlMinutes) > MAX_TTL_MINUTES) {
      return res.status(400).json({ ok: false, code: 'CODING_JOB_TTL_INVALID', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }

    try {
      const envelope = createCodingJobEnvelopeV14({
        ownerBinding: CODING_JOB_OPERATOR_OWNER_BINDING_V14,
        targetKey: FIXED_TARGET_KEY,
        goal: input.goal,
        ttlMs: Number(ttlMinutes) * 60_000,
      }, env);
      const created = await auth.store.create(envelope);
      if (!created) return res.status(409).json({ ok: false, code: 'CODING_JOB_CREATE_CONFLICT', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
      try {
        await dispatch(created.jobId, env);
      } catch (error) {
        const cancelled = await auth.store.requestCancel(created.jobId, auth.ownerHash).catch(() => null);
        if (cancelled) await eraseCancelledResult(cancelled, resultStore);
        const dispatchCode = error instanceof Error && /^CODING_DISPATCH_[A-Z_]+$/.test(error.message)
          ? error.message.replace(/^CODING_DISPATCH_/, 'CODING_JOB_DISPATCH_')
          : 'CODING_JOB_DISPATCH_UNAVAILABLE';
        return res.status(503).json({ ok: false, code: dispatchCode, freeOnly: true, costUsd: 0, paidFallbackUsed: false });
      }
      return res.status(202).json({
        ok: true,
        job: publicJson(created),
        result: null,
        resultDetailsState: 'pending' satisfies ResultDetailsState,
        freeOnly: true,
        costUsd: 0,
        paidFallbackUsed: false,
      });
    } catch {
      return res.status(422).json({ ok: false, code: 'CODING_JOB_REQUEST_BLOCKED', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
  });

  router.get('/api/coding/v1.4/jobs/:jobId', async (req, res) => {
    const auth = requireApiAuth(req, res, env, store);
    if (!auth) return;
    const jobId = req.params.jobId;
    if (typeof jobId !== 'string' || !CODING_JOB_ID_PATTERN.test(jobId)) return res.status(404).json({ ok: false, code: 'CODING_JOB_NOT_FOUND' });
    try {
      const record = await auth.store.getJob(jobId, auth.ownerHash);
      if (!record) return res.status(404).json({ ok: false, code: 'CODING_JOB_NOT_FOUND' });
      const details = await resultDetails(record, resultStore, env);
      return res.status(200).json({ ok: true, job: publicJson(record), ...details, freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    } catch {
      return res.status(503).json({ ok: false, code: 'CODING_JOB_STORE_UNAVAILABLE', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
  });

  router.delete('/api/coding/v1.4/jobs/:jobId', async (req, res) => {
    const auth = requireApiAuth(req, res, env, store);
    if (!auth) return;
    const jobId = req.params.jobId;
    if (typeof jobId !== 'string' || !CODING_JOB_ID_PATTERN.test(jobId)) return res.status(404).json({ ok: false, code: 'CODING_JOB_NOT_FOUND' });
    try {
      const record = await auth.store.requestCancel(jobId, auth.ownerHash);
      if (!record) return res.status(404).json({ ok: false, code: 'CODING_JOB_NOT_FOUND' });
      await eraseCancelledResult(record, resultStore);
      const details = await resultDetails(record, resultStore, env);
      return res.status(200).json({ ok: true, job: publicJson(record), ...details, freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    } catch {
      return res.status(503).json({ ok: false, code: 'CODING_JOB_STORE_UNAVAILABLE', freeOnly: true, costUsd: 0, paidFallbackUsed: false });
    }
  });

  return router;
}
