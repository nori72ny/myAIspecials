// Single-use guard for the executor (the only part that does I/O).
// Call immediately before the irreversible operation; proceed only on true.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export function consumeApproval(storeDir, approvalId) {
  if (typeof approvalId !== 'string' || approvalId.length === 0) return false;
  mkdirSync(storeDir, { recursive: true });
  const name = createHash('sha256').update(approvalId).digest('hex');
  try {
    writeFileSync(join(storeDir, name), new Date().toISOString(), { flag: 'wx' }); // atomic create
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}
