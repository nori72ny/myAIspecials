import { describe, expect, it } from "vitest";
import {
  evidenceAfterAllReviewMs,
  evidenceBeforeMs,
  evidenceDuringMs,
  type OriginEvidenceWindowEntry,
} from "./OriginEvidenceWindow.fixtures";

const catalog: OriginEvidenceWindowEntry[] = [
  { verifiedAt: "2026-12-29T21:22:00.000Z", reviewAfter: "2027-01-08T21:22:00.000Z" },
  { verifiedAt: "2026-12-21T11:17:00.000Z", reviewAfter: "2026-12-31T11:17:00.000Z" },
];

describe("evidence window fixtures", () => {
  it("derives a moment inside the head entry's window", () => {
    const during = evidenceDuringMs(catalog);
    expect(during).toBeGreaterThan(Date.parse(catalog[0]!.verifiedAt));
    expect(during).toBeLessThan(Date.parse(catalog[0]!.reviewAfter));
  });

  it("derives a moment after every review deadline", () => {
    const after = evidenceAfterAllReviewMs(catalog);
    for (const entry of catalog) {
      expect(after).toBeGreaterThan(Date.parse(entry.reviewAfter));
    }
  });

  it("derives a moment before any verification", () => {
    const before = evidenceBeforeMs(catalog);
    for (const entry of catalog) {
      expect(before).toBeLessThan(Date.parse(entry.verifiedAt));
    }
  });

  it("moves with a refresh that prepends a new head entry", () => {
    // The 2026-12-30 failure shape: a refresh prepends a head entry whose
    // window starts after the previously hardcoded fixture date. Derived
    // fixtures must land inside the new window without any test edit.
    const refreshed: OriginEvidenceWindowEntry[] = [
      { verifiedAt: "2027-01-08T10:00:00.000Z", reviewAfter: "2027-01-18T10:00:00.000Z" },
      ...catalog,
    ];
    const during = evidenceDuringMs(refreshed);
    expect(during).toBeGreaterThan(Date.parse(refreshed[0]!.verifiedAt));
    expect(during).toBeLessThan(Date.parse(refreshed[0]!.reviewAfter));
    expect(evidenceAfterAllReviewMs(refreshed)).toBeGreaterThan(
      Date.parse(refreshed[0]!.reviewAfter),
    );
  });

  it("stays inside a short window", () => {
    const short: OriginEvidenceWindowEntry[] = [
      { verifiedAt: "2027-01-01T00:00:00.000Z", reviewAfter: "2027-01-01T12:00:00.000Z" },
    ];
    const during = evidenceDuringMs(short);
    expect(during).toBeGreaterThan(Date.parse(short[0]!.verifiedAt));
    expect(during).toBeLessThan(Date.parse(short[0]!.reviewAfter));
  });

  it("rejects an empty catalog", () => {
    expect(() => evidenceDuringMs([])).toThrow("evidence catalog is empty");
    expect(() => evidenceAfterAllReviewMs([])).toThrow("evidence catalog is empty");
    expect(() => evidenceBeforeMs([])).toThrow("evidence catalog is empty");
  });
});
