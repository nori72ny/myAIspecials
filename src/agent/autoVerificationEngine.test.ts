// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { verifyAndSelfFixArtifact } from './autoVerificationEngine.js';

describe('verifyAndSelfFixArtifact binary deliverable envelopes (R-2)', () => {
  it('returns a base64-carrying document envelope byte-for-byte, past the textual cap', async () => {
    const entity = Buffer.alloc(150_000, 0x5a);
    const envelope = JSON.stringify({
      kind: 'document',
      format: 'xlsx',
      filename: 'capital.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      bytes: entity.length,
      sha256: 'a'.repeat(64),
      verified: true,
      verification: ['non-empty', 'zip-signature', 'xlsx-package'],
      contentBase64: entity.toString('base64'),
    });
    // The envelope is far past MAX_ARTIFACT_CHARS: truncating it
    // would corrupt the payload the envelope exists to carry, so a
    // clean envelope passes through untouched (detection runs on a
    // probe copy with the payload elided).
    expect(envelope.length).toBeGreaterThan(120_000);
    const result = await verifyAndSelfFixArtifact(envelope, 'document_generator');
    expect(result.ok).toBe(true);
    expect(result.selfFixed).toBe(false);
    expect(result.attempts).toBe(0);
    expect(result.artifact).toBe(envelope);
  });

  it('keeps the existing truncation for an ordinary oversize text artifact', async () => {
    const result = await verifyAndSelfFixArtifact('x'.repeat(150_000), 'document_generator');
    expect(result.ok).toBe(true);
    expect(result.artifact.length).toBe(120_000);
  });

  // Production run defect (2026-12-24): a dispatched coding job
  // (completionCertified: false) passed verification and the run
  // reported 完了 with no deliverable. It must fail closed, and the
  // repair rerun must not dispatch a second job.
  it('refuses an uncertified dispatched coding job without re-running the tool', async () => {
    const receipt = JSON.stringify({
      kind: 'coding-job',
      jobId: 'job-1',
      targetKey: 'origin:self',
      status: 'dispatched',
      completionCertified: false,
    });
    let reruns = 0;
    const result = await verifyAndSelfFixArtifact(receipt, 'code_interpreter', async () => {
      reruns += 1;
      return { ok: true, tool: 'code_interpreter', artifact: receipt, message: 'dispatched again' };
    });
    expect(result.ok).toBe(false);
    expect(result.issues).toContain('uncertified');
    expect(result.artifact).toBe(receipt);
    expect(reruns).toBe(0);
  });
});
