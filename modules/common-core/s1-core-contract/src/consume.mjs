// Single-use consumption store: the ONE place approvals are consumed
// (H-4). S1 and S3 both go through here, so an approval consumed via
// either API cannot be consumed again via the other. The store is an
// append-only, hash-chained log (`consumed.log` inside storeDir):
// each entry carries seq + prevHash + entryHash, appends are fsync'd
// (file and directory), and check-and-append is serialized with an
// exclusive lock directory carrying an owner record (pid + random
// token + hostname). A lock left behind by a crashed holder is
// recovered once it is stale AND its owner is demonstrably gone
// (D8 + D-4 Perplexity); a lock whose owner is still alive is never
// stolen however old it looks (slow fsync / stopped process), and
// release only removes a lock still carrying our own token, never a
// successor's. A fresh lock fails closed.
//
// Honest limit: deleting the whole log resets consumption. That is
// only detectable against a pinned head hash held elsewhere
// (opts.expectedHeadHash / readConsumedHead); wiring must pin it in a
// place the requester cannot rewrite. Multi-host durability is out of
// scope for this isolated slice: pid liveness is same-host only, a
// foreign-host owner is treated as alive (fail closed), and pid
// reuse can make a dead holder look alive (timeout, manual removal)
// but never makes a live holder look dead on the same host.
import {
  appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync,
  readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import {
  MAX_OPERATIONS, MAX_IDENTIFIER_LENGTH, isBoundedId, isApprovalAudience,
  parseIsoInstant,
} from './validator.mjs';

export const CONSUMED_LOG_NAME = 'consumed.log';
export const GENESIS_PREV_HASH = '0'.repeat(64);
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)
  ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');
const isHex64 = (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

export function consumedLogPath(storeDir) {
  return join(storeDir, CONSUMED_LOG_NAME);
}

// Reads and verifies the chain. Any corruption (truncated line, bad
// JSON, hash/seq/prev break, malformed entry) throws: fail closed.
export function readConsumedLog(logPath) {
  if (!existsSync(logPath)) return [];
  const text = readFileSync(logPath, 'utf8');
  if (text.length === 0) return [];
  if (!text.endsWith('\n')) throw new Error('CONSUMED_LOG_TRUNCATED_LINE');
  const entries = text.slice(0, -1).split('\n').map((line) => {
    // D-3 (Claude v10): a legitimate line is a few hundred bytes
    // (bounded approvalId + hashes); an unbounded line is corruption,
    // not something to hash/parse at attacker-chosen size.
    if (line.length > 4096) throw new Error('CONSUMED_LOG_CORRUPT');
    const entry = JSON.parse(line);
    const ENTRY_FIELDS = ['seq', 'approvalId', 'targetHash', 'audience',
      'consumedAt', 'prevHash', 'entryHash'];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
        || Object.keys(entry).length !== ENTRY_FIELDS.length
        || Object.keys(entry).some((k) => !ENTRY_FIELDS.includes(k))
        || !isBoundedId(entry.approvalId)
        || !isHex64(entry.targetHash)
        || !isApprovalAudience(entry.audience)
        || !Number.isInteger(entry.seq) || entry.seq < 0
        || !isHex64(entry.prevHash) || !isHex64(entry.entryHash)
        || !Number.isFinite(parseIsoInstant(entry.consumedAt))) {
      throw new Error('CONSUMED_LOG_CORRUPT');
    }
    return entry;
  });
  entries.forEach((entry, i) => {
    if (entry.seq !== i) throw new Error('CONSUMED_LOG_SEQ_BREAK');
    const expectedPrev = i === 0 ? GENESIS_PREV_HASH : entries[i - 1].entryHash;
    if (entry.prevHash !== expectedPrev) throw new Error('CONSUMED_LOG_CHAIN_BREAK');
    const { entryHash, ...rest } = entry;
    if (sha256Hex(canon(rest)) !== entryHash) throw new Error('CONSUMED_LOG_HASH_MISMATCH');
  });
  return entries;
}
export function readConsumedHead(storeDir) {
  const entries = readConsumedLog(consumedLogPath(storeDir));
  return entries.length ? entries[entries.length - 1].entryHash : GENESIS_PREV_HASH;
}

function fsyncDir(dir) {
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
const sleepSync = (ms) => {
  // Block without busy-spinning (prototype-scale contention only).
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

const LOCK_OWNER_FILE = 'owner.json';
function readLockOwner(lockDir) {
  try {
    const owner = JSON.parse(readFileSync(join(lockDir, LOCK_OWNER_FILE), 'utf8'));
    if (!owner || typeof owner !== 'object' || Array.isArray(owner)) return null;
    if (!Number.isInteger(owner.pid) || owner.pid <= 0) return null;
    if (typeof owner.token !== 'string' || owner.token.length === 0) return null;
    return owner;
  } catch { return null; }
}
function ownerAlive(owner) {
  if (!owner) return false;
  // Foreign host: pid means nothing here; fail closed (never steal).
  if (owner.hostname !== undefined && owner.hostname !== hostname()) return true;
  try { process.kill(owner.pid, 0); return true; }
  catch (e) { return e.code === 'EPERM'; }
}
function acquireLock(storeDir, { lockTimeoutMs = 1000, lockStaleMs = 30000 } = {}) {
  const lockDir = join(storeDir, '.consumed.lock');
  const deadline = Date.now() + lockTimeoutMs;
  for (;;) {
    try {
      mkdirSync(lockDir);
      const token = randomUUID();
      try {
        writeFileSync(join(lockDir, LOCK_OWNER_FILE),
          JSON.stringify({ pid: process.pid, token, hostname: hostname() }),
          { flag: 'wx' });
        fsyncDir(lockDir);
      } catch (e) {
        rmSync(lockDir, { recursive: true, force: true });
        throw e;
      }
      return { lockDir, token };
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    // Stale-lock recovery (D8 + D-4): age alone never steals. The
    // lock is recoverable only when it is stale AND its owner is gone
    // (dead pid on this host), or it carries no readable owner at all
    // (crash between mkdir and owner write; pre-owner-format lock).
    // A live owner is waited on until the deadline, then fail closed.
    // Only one contender wins the rename; the owner token is
    // re-checked immediately before renaming so a successor's fresh
    // lock is not the one moved.
    try {
      const owner = readLockOwner(lockDir);
      const age = Date.now() - statSync(lockDir).mtimeMs;
      if (age > lockStaleMs && !ownerAlive(owner)) {
        const again = readLockOwner(lockDir);
        const stillStale = Date.now() - statSync(lockDir).mtimeMs > lockStaleMs;
        if (stillStale && (again?.token ?? null) === (owner?.token ?? null)
            && !ownerAlive(again)) {
          const trash = `${lockDir}.stale-${process.pid}-${Date.now()}-${randomUUID()}`;
          renameSync(lockDir, trash);
          const moved = readLockOwner(trash);
          if ((moved?.token ?? null) !== (owner?.token ?? null)) {
            // Moved a successor's lock in the residual race: put it
            // back if the path is still free, never delete it.
            try { renameSync(trash, lockDir); } catch { /* path retaken; leave trash */ }
          } else {
            rmSync(trash, { recursive: true, force: true });
          }
          continue;
        }
      }
    } catch { /* lock vanished or was recovered by another contender */ }
    if (Date.now() >= deadline) return null;
    sleepSync(5);
  }
}
function lockStillOurs(lock) {
  return readLockOwner(lock.lockDir)?.token === lock.token;
}
function releaseLock(lock) {
  // Only remove the lock if it still carries our token; a stolen /
  // recovered lock now belongs to a successor and must survive us.
  if (lockStillOurs(lock)) rmSync(lock.lockDir, { recursive: true, force: true });
}

// Consume approvals exactly once, as ONE batch under ONE lock
// (F-07, ChatGPT v9): every id is checked (pin, log, markers,
// duplicates) before anything is written, then all markers are
// created and all log lines appended in a single write. A failure
// found in pre-check therefore burns nothing -- previously the
// execution entry consumed sequentially and a later failure left
// earlier approvals burned on a denied decision. A filesystem
// failure while creating markers can still burn the markers already
// created (fail closed, never reusable); those ids are reported in
// consumedApprovalIds so the caller can re-pin honestly.
//
// F-04 (ChatGPT v9): expectedHeadHash is REQUIRED. Omitting the
// external pin previously let a wiped store resurrect consumed
// approvals; pin absence is now a named refusal with no side effect.
// The pin must come from an external anchor (reviewed commit /
// signed manifest), never derived from the store itself at call time
// by an untrusted requester.
// opts: {now (epoch ms), expectedHeadHash, lockTimeoutMs, lockStaleMs}
// entries: [{approvalId, targetHash}] read by index, never by a
// caller-supplied iterator (F-02).
export function consumeApprovalIds(storeDir, rawEntries, rawOpts = {}) {
  let opts;
  try {
    opts = {
      now: rawOpts.now,
      expectedHeadHash: rawOpts.expectedHeadHash,
      lockTimeoutMs: rawOpts.lockTimeoutMs, lockStaleMs: rawOpts.lockStaleMs,
    };
  } catch { return { ok: false, errors: ['TRUSTED_OPTS_NOT_READABLE'], consumedApprovalIds: [] }; }
  if (typeof storeDir !== 'string' || storeDir.length === 0) {
    return { ok: false, errors: ['STORE_DIR_REQUIRED'], consumedApprovalIds: [] };
  }
  if (!isHex64(opts.expectedHeadHash)) {
    return { ok: false, errors: ['CONSUMED_HEAD_PIN_REQUIRED'], consumedApprovalIds: [] };
  }
  let entries;
  try {
    if (!Array.isArray(rawEntries)) throw new Error('not-array');
    if (rawEntries.length === 0) {
      return { ok: false, errors: ['APPROVAL_ID_REQUIRED'], consumedApprovalIds: [] };
    }
    if (rawEntries.length > MAX_OPERATIONS) {
      return { ok: false, errors: ['TOO_MANY_OPERATIONS'], consumedApprovalIds: [] };
    }
    entries = [];
    for (let i = 0; i < rawEntries.length; i++) {
      const e = rawEntries[i];
      entries.push({
        approvalId: e?.approvalId,
        targetHash: e?.targetHash,
        audience: e?.audience,
      });
    }
  } catch {
    return { ok: false, errors: ['APPROVAL_ENTRIES_NOT_READABLE'], consumedApprovalIds: [] };
  }
  if (entries.some((e) => !isBoundedId(e.approvalId))) {
    return { ok: false, errors: [entries.some((e) => typeof e.approvalId === 'string'
      && e.approvalId.length > MAX_IDENTIFIER_LENGTH)
      ? 'IDENTIFIER_TOO_LONG:approvalId' : 'APPROVAL_ID_REQUIRED'],
      consumedApprovalIds: [] };
  }
  // D-4 (Claude v10): consumption records WHAT was consumed, for
  // WHOM. A missing/invalid targetHash or audience is a named
  // refusal, never silently recorded as null.
  if (entries.some((e) => !isHex64(e.targetHash))) {
    return { ok: false, errors: ['TARGET_HASH_REQUIRED'], consumedApprovalIds: [] };
  }
  if (entries.some((e) => !isApprovalAudience(e.audience))) {
    return { ok: false, errors: ['AUDIENCE_REQUIRED'], consumedApprovalIds: [] };
  }
  // Lock timing options must be finite and bounded: NaN previously
  // made the deadline NaN and the wait loop never exit (hang), and
  // an unbounded timeout is a self-inflicted stall.
  for (const [name, v, max] of [['lockTimeoutMs', opts.lockTimeoutMs, 60000],
    ['lockStaleMs', opts.lockStaleMs, 3600000]]) {
    if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v)
        && v >= 0 && v <= max)) {
      return { ok: false, errors: [`LOCK_OPTION_INVALID:${name}`], consumedApprovalIds: [] };
    }
  }
  if (new Set(entries.map((e) => e.approvalId)).size !== entries.length) {
    return { ok: false, errors: ['APPROVAL_REUSED_ACROSS_OPERATIONS'], consumedApprovalIds: [] };
  }
  if (opts.now !== undefined && !(typeof opts.now === 'number'
      && Number.isFinite(opts.now) && Math.abs(opts.now) <= 8.64e15)) {
    return { ok: false, errors: ['TRUSTED_NOW_INVALID'], consumedApprovalIds: [] };
  }
  mkdirSync(storeDir, { recursive: true });
  const lock = acquireLock(storeDir, opts);
  if (!lock) return { ok: false, errors: ['CONSUMED_LOG_LOCK_TIMEOUT'], consumedApprovalIds: [] };
  try {
    try { const t = new Date(); utimesSync(lock.lockDir, t, t); } catch { /* age is advisory */ }
    const logPath = consumedLogPath(storeDir);
    const existing = readConsumedLog(logPath); // corrupt log throws, fail closed
    const head = existing.length ? existing[existing.length - 1].entryHash : GENESIS_PREV_HASH;
    if (opts.expectedHeadHash !== head) {
      return { ok: false, errors: ['CONSUMED_HEAD_MISMATCH_VS_PIN'], consumedApprovalIds: [] };
    }
    const idsDir = join(storeDir, 'ids');
    // Pre-check EVERY id before burning any (F-07).
    for (const e of entries) {
      if (existing.some((x) => x.approvalId === e.approvalId)
          || existsSync(join(idsDir, sha256Hex(e.approvalId)))) {
        return { ok: false, errors: ['ALREADY_CONSUMED'], consumedApprovalIds: [] };
      }
    }
    if (!lockStillOurs(lock)) {
      return { ok: false, errors: ['CONSUMED_LOCK_LOST'], consumedApprovalIds: [] };
    }
    // Atomic single-use markers (RE4): O_EXCL create per approvalId
    // holds even if the directory lock is broken under a live holder.
    // Markers precede the log append, so a crash between them fails
    // closed (consumed), never reusable.
    mkdirSync(idsDir, { recursive: true });
    const burned = [];
    for (const e of entries) {
      try { closeSync(openSync(join(idsDir, sha256Hex(e.approvalId)), 'wx')); }
      catch (err) {
        if (err.code === 'EEXIST') {
          return { ok: false, errors: ['ALREADY_CONSUMED'], consumedApprovalIds: burned };
        }
        throw err;
      }
      burned.push(e.approvalId);
    }
    fsyncDir(idsDir);
    if (!lockStillOurs(lock)) {
      return { ok: false, errors: ['CONSUMED_LOCK_LOST'], consumedApprovalIds: burned };
    }
    const nowMs = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now();
    let prevHash = head;
    const lines = entries.map((e, i) => {
      const entry = {
        seq: existing.length + i,
        approvalId: e.approvalId,
        targetHash: e.targetHash,
        audience: e.audience,
        consumedAt: new Date(nowMs).toISOString(),
        prevHash,
      };
      entry.entryHash = sha256Hex(canon(entry));
      prevHash = entry.entryHash;
      return JSON.stringify(entry);
    });
    const fd = openSync(logPath, 'a');
    try {
      appendFileSync(fd, lines.join('\n') + '\n');
      fsyncSync(fd);
    } finally { closeSync(fd); }
    fsyncDir(storeDir);
    return { ok: true, errors: [], headHash: prevHash, consumedApprovalIds: burned };
  } finally {
    releaseLock(lock);
  }
}

// Consume approvalId exactly once. Returns {ok, errors, headHash?}.
// opts: {targetHash, now (epoch ms), expectedHeadHash (REQUIRED, F-04),
//        lockTimeoutMs, lockStaleMs}
export function consumeApprovalId(storeDir, approvalId, rawOpts = {}) {
  // D2: opts read exactly once (a shifting expectedHeadHash getter
  // must not answer the pin check and the write differently).
  let opts;
  try {
    opts = {
      targetHash: rawOpts.targetHash, audience: rawOpts.audience,
      now: rawOpts.now,
      expectedHeadHash: rawOpts.expectedHeadHash,
      lockTimeoutMs: rawOpts.lockTimeoutMs, lockStaleMs: rawOpts.lockStaleMs,
    };
  } catch { return { ok: false, errors: ['TRUSTED_OPTS_NOT_READABLE'] }; }
  if (!isBoundedId(approvalId)) {
    return { ok: false, errors: [typeof approvalId === 'string'
      && approvalId.length > MAX_IDENTIFIER_LENGTH
      ? 'IDENTIFIER_TOO_LONG:approvalId' : 'APPROVAL_ID_REQUIRED'] };
  }
  const r = consumeApprovalIds(storeDir,
    [{ approvalId, targetHash: opts.targetHash, audience: opts.audience }], opts);
  return r.ok ? { ok: true, errors: [], headHash: r.headHash }
    : { ok: false, errors: r.errors };
}

// Legacy boolean API, now backed by the same unified log (H-4): an ID
// consumed here is consumed for S3 as well, and vice versa. The
// external head pin is required here too (F-04); without it this
// returns false and consumes nothing.
export function consumeApproval(storeDir, approvalId, expectedHeadHash, opts = {}) {
  return consumeApprovalId(storeDir, approvalId,
    { expectedHeadHash, targetHash: opts.targetHash, audience: opts.audience }).ok;
}
