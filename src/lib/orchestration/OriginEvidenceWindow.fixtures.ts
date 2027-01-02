// Test fixtures for evidence-window dates.
//
// Evidence catalogs are append-only: each refresh prepends a new head entry
// with a fresh verifiedAt/reviewAfter window. A test that hardcodes "a
// moment inside the current window" breaks on every refresh — the
// 2026-12-30 Cloudflare refresh failed three CI jobs for exactly this
// reason, one day before the evidence deadline. Derive those moments from
// the catalog instead, so a refresh moves the fixtures with it.
//
// The one pin that must stay hardcoded is each catalog test's
// expect(entry.verifiedAt) / expect(entry.reviewAfter) tripwire on the head
// entry: it forces a human to look at a refresh before it lands. Fixtures
// that deliberately exercise a historical entry also stay pinned, because
// append-only history does not move.

export interface OriginEvidenceWindowEntry {
  readonly verifiedAt: string;
  readonly reviewAfter: string;
}

const DAY_MS = 86_400_000;

function requireCatalog(
  catalog: readonly OriginEvidenceWindowEntry[],
): readonly OriginEvidenceWindowEntry[] {
  if (catalog.length === 0) throw new Error("evidence catalog is empty");
  return catalog;
}

// A moment safely inside the head (newest) entry's window: one day after
// verification, clamped to the window's midpoint if a future refresh ever
// uses a shorter window.
export function evidenceDuringMs(
  catalog: readonly OriginEvidenceWindowEntry[],
): number {
  const head = requireCatalog(catalog)[0]!;
  const verifiedMs = Date.parse(head.verifiedAt);
  const reviewMs = Date.parse(head.reviewAfter);
  const midpointMs = verifiedMs + Math.floor((reviewMs - verifiedMs) / 2);
  return Math.min(verifiedMs + DAY_MS, Math.max(verifiedMs + 1, midpointMs));
}

// A moment after every entry's review deadline: all windows closed, so
// selection must fail closed as evidence-stale.
export function evidenceAfterAllReviewMs(
  catalog: readonly OriginEvidenceWindowEntry[],
): number {
  const latestReviewMs = Math.max(
    ...requireCatalog(catalog).map((entry) => Date.parse(entry.reviewAfter)),
  );
  return latestReviewMs + DAY_MS;
}

// A moment before any entry was verified.
export function evidenceBeforeMs(
  catalog: readonly OriginEvidenceWindowEntry[],
): number {
  const earliestVerifiedMs = Math.min(
    ...requireCatalog(catalog).map((entry) => Date.parse(entry.verifiedAt)),
  );
  return earliestVerifiedMs - DAY_MS;
}
