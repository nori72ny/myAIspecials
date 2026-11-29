import { getUnlockedPasskeyKey } from '../security/passkeyKeyDerivation';

/**
 * The awaiting-approval plan's on-device home (adjudication
 * 2026-11-29, plan retention): until now an unapproved plan
 * lived only in the agent screen's component state, so
 * navigating away destroyed it — the plan token's only copy
 * was in memory, and no warning was shown. The adjudicated
 * shape: the plan id rides the URL (`?plan=<runId>`), the plan
 * body is stored in the browser, each step carries a state
 * (pending | done | failed) and an input hash, and resuming
 * restores the plan as-is — re-planning happens only when the
 * goal itself changed.
 *
 * Storage discipline mirrors the checkpoint store
 * (indexedDbCheckpointStore.ts): the body is encrypted at rest
 * with AES-GCM in its own IndexedDB database, preferring the
 * unlocked passkey key and falling back to a device-local key,
 * because the body carries the plan token — a capability —
 * which is never written to plaintext web storage. Every load
 * is fail-soft: an unavailable store reads as "no stored plan",
 * never as an error the screen must handle.
 *
 * The store is a resume aid only. Approval still runs the
 * server's own capability and digest checks; a restored plan
 * whose server-side capability has lapsed is refused there,
 * and this module's own expiry check keeps the screen from
 * presenting a plan it already knows is dead.
 */

const DB_NAME = 'origin-agent-plans-v1';
const STORE_NAME = 'plans';
const KEY_NAME = 'aes-gcm-256';
const RECORD_KEY = 'current-plan';
const MAX_PAYLOAD_BYTES = 2_000_000;

export type AgentPlanStepStatus = 'pending' | 'done' | 'failed';

export type StoredAgentPlanStepState = {
  status: AgentPlanStepStatus;
  /** Deterministic hash of the step's tool name and canonical
   * params (agentPlanStepInputHash). A resume whose recomputed
   * hashes differ is a changed input, not a resumable plan. */
  inputHash: string;
};

export type StoredAgentPlan = {
  planId: string;
  goal: string;
  planToken: string;
  expiresAt: string;
  selectedTool: string;
  params: Record<string, unknown>;
  steps: { toolName: string; params: Record<string, unknown> }[];
  plan: { id: string; title: string }[];
  attachments?: {
    fileCount: number;
    totalChars: number;
    files: { name: string; charCount: number }[];
  };
  stepStates: StoredAgentPlanStepState[];
  savedAt: number;
};

/** Canonical JSON for hashing: object keys sorted recursively,
 * so the same params hash identically regardless of the key
 * order the server happened to emit. */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
}

/**
 * One step's input hash (FNV-1a over the canonical form). This
 * is a client-side consistency marker — it detects that a
 * stored plan's inputs no longer match what resume would
 * approve — not a security check; the server's approval digest
 * remains the authoritative one.
 */
export function agentPlanStepInputHash(toolName: string, params: Record<string, unknown>): string {
  const text = `${toolName}\n${canonicalJson(params)}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Builds the stored form of a freshly created plan: every
 * step pending, each with its input hash. */
export function buildStoredAgentPlan(plan: {
  runId: string;
  goal: string;
  planToken: string;
  expiresAt: string;
  selectedTool: string;
  params: Record<string, unknown>;
  steps: { toolName: string; params: Record<string, unknown> }[];
  plan: { id: string; title: string }[];
  attachments?: StoredAgentPlan['attachments'];
}, savedAt: number): StoredAgentPlan {
  return {
    planId: plan.runId,
    goal: plan.goal,
    planToken: plan.planToken,
    expiresAt: plan.expiresAt,
    selectedTool: plan.selectedTool,
    params: plan.params,
    steps: plan.steps,
    plan: plan.plan,
    ...(plan.attachments ? { attachments: plan.attachments } : {}),
    stepStates: plan.steps.map((step) => ({
      status: 'pending' as const,
      inputHash: agentPlanStepInputHash(step.toolName, step.params),
    })),
    savedAt,
  };
}

export type AgentPlanRestoreDecision =
  | { kind: 'restore' }
  | { kind: 'expired' }
  | { kind: 'input_changed' };

/**
 * Whether a stored plan may be restored as the awaiting-
 * approval plan: it must be unexpired, and every step's input
 * hash must still match the stored steps — a mismatch means
 * the inputs changed under the plan, which is the one case
 * where re-planning is correct (the adjudication: re-plan
 * only when the goal changed). Pure and synchronous so the
 * decision is testable without a browser.
 */
export function evaluateStoredAgentPlanRestore(stored: StoredAgentPlan, nowMs: number): AgentPlanRestoreDecision {
  if (stored.expiresAt && Date.parse(stored.expiresAt) <= nowMs) return { kind: 'expired' };
  if (stored.stepStates.length !== stored.steps.length) return { kind: 'input_changed' };
  for (let index = 0; index < stored.steps.length; index += 1) {
    const step = stored.steps[index];
    const state = stored.stepStates[index];
    if (!step || !state) return { kind: 'input_changed' };
    if (state.inputHash !== agentPlanStepInputHash(step.toolName, step.params)) {
      return { kind: 'input_changed' };
    }
  }
  return { kind: 'restore' };
}

/** Maps live run step statuses onto the stored plan's step
 * states (completed → done, failed → failed, anything else
 * stays pending), preserving the input hashes. */
export function withLiveStepStates(
  stored: StoredAgentPlan,
  liveStatuses: readonly (string | undefined)[],
): StoredAgentPlan {
  return {
    ...stored,
    stepStates: stored.stepStates.map((state, index) => {
      const live = liveStatuses[index];
      const status: AgentPlanStepStatus = live === 'completed' ? 'done' : live === 'failed' ? 'failed' : state.status;
      return { ...state, status };
    }),
  };
}

/** The plan id in the URL — the resume address the
 * adjudication assigns. Reading is fail-soft (no window, no
 * param, malformed URL all read as "no plan addressed"). */
export function readAgentPlanIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const value = new URLSearchParams(window.location.search).get('plan');
    return value && value.trim().length > 0 ? value : null;
  } catch {
    return null;
  }
}

/** Writes (or clears) the plan id in the URL without
 * navigating: the app's workspace switching is state-based,
 * so the param is an address for resume, not a route. */
export function writeAgentPlanIdToUrl(planId: string | null): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (planId) url.searchParams.set('plan', planId);
    else url.searchParams.delete('plan');
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    // A URL that cannot be rewritten never blocks the plan.
  }
}

type EncryptedRecord = {
  version: 1;
  iv: string;
  ciphertext: string;
};

const isBrowser = () =>
  typeof window !== 'undefined' &&
  typeof indexedDB !== 'undefined' &&
  !!window.crypto?.subtle;

const toBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const fromBase64 = (value: string): Uint8Array => {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE_NAME)) request.result.createObjectStore(STORE_NAME);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('PLAN_DB_OPEN_FAILED'));
  });
}

async function loadOrCreateLocalKey(): Promise<CryptoKey> {
  const db = await openDb();
  const existing = await new Promise<CryptoKey | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get(KEY_NAME);
    request.onsuccess = () => resolve(request.result as CryptoKey | undefined);
    request.onerror = () => reject(request.error ?? new Error('PLAN_KEY_READ_FAILED'));
  });
  if (existing) return existing;
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(key, KEY_NAME);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('PLAN_KEY_WRITE_FAILED'));
  });
  return key;
}

async function encrypt(plan: StoredAgentPlan, key: CryptoKey): Promise<EncryptedRecord> {
  const encoded = new TextEncoder().encode(JSON.stringify(plan));
  if (encoded.byteLength > MAX_PAYLOAD_BYTES) throw new Error('PLAN_PAYLOAD_TOO_LARGE');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return { version: 1, iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(ciphertext)) };
}

function isStoredAgentPlan(value: unknown): value is StoredAgentPlan {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const plan = value as Partial<StoredAgentPlan>;
  return typeof plan.planId === 'string'
    && typeof plan.goal === 'string'
    && typeof plan.planToken === 'string'
    && typeof plan.expiresAt === 'string'
    && typeof plan.selectedTool === 'string'
    && Boolean(plan.params) && typeof plan.params === 'object'
    && Array.isArray(plan.steps)
    && Array.isArray(plan.plan)
    && Array.isArray(plan.stepStates)
    && typeof plan.savedAt === 'number';
}

async function decrypt(record: EncryptedRecord, key: CryptoKey): Promise<StoredAgentPlan | null> {
  if (record.version !== 1) throw new Error('PLAN_VERSION_UNSUPPORTED');
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64(record.iv) }, key, fromBase64(record.ciphertext));
  const parsed: unknown = JSON.parse(new TextDecoder().decode(plaintext));
  return isStoredAgentPlan(parsed) ? parsed : null;
}

async function readRecord(): Promise<EncryptedRecord | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const request = tx.objectStore(STORE_NAME).get(RECORD_KEY);
    request.onsuccess = () => resolve(request.result as EncryptedRecord | undefined);
    request.onerror = () => reject(request.error ?? new Error('PLAN_READ_FAILED'));
  });
}

async function writeRecord(record: EncryptedRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record, RECORD_KEY);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('PLAN_WRITE_FAILED'));
  });
}

/** Saves the current awaiting-approval plan (single slot: a
 * new plan replaces the previous one, exactly like the
 * screen's own single plan state). */
export async function saveAgentPlanToIndexedDB(plan: StoredAgentPlan): Promise<void> {
  if (!isBrowser()) return;
  const key = getUnlockedPasskeyKey() ?? await loadOrCreateLocalKey();
  await writeRecord(await encrypt(plan, key));
}

/** Loads the stored plan, or null when none is stored or the
 * store cannot be read — fail-soft by design. */
export async function loadAgentPlanFromIndexedDB(): Promise<StoredAgentPlan | null> {
  if (!isBrowser()) return null;
  try {
    const record = await readRecord();
    if (!record) return null;
    const preferred = getUnlockedPasskeyKey();
    if (preferred) {
      try {
        return await decrypt(record, preferred);
      } catch {
        // A local-key record may exist; do not discard it
        // merely because a passkey is locked (checkpoint store
        // discipline).
      }
    }
    return await decrypt(record, await loadOrCreateLocalKey());
  } catch {
    return null;
  }
}

/** Removes the stored plan (approval consumed it, it expired,
 * or its inputs changed). Fail-soft like the load. */
export async function clearAgentPlanFromIndexedDB(): Promise<void> {
  if (!isBrowser()) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(RECORD_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('PLAN_DELETE_FAILED'));
    });
  } catch {
    // Clearing is best-effort; a stale record is still refused
    // by the restore decision and the server's own checks.
  }
}
