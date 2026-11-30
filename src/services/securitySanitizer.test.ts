import { describe, expect, it } from "vitest";
import { sanitizePreEgress } from "./securitySanitizer";

// DR-P08 round 2 (2026-11-30): the entropy pass masked the grounded
// research packet's source URLs whenever they appeared as JSON
// strings — the quotes tip the token over the entropy threshold — so
// the synthesis model never saw a citable URL and every synthesis was
// discarded for zero coverage. A well-formed public URL is not a
// secret; credential-carrying URLs keep the masking.
describe("sanitizePreEgress — public URL exemption (DR-P08 round 2)", () => {
  const sosekiUrl = "https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3";

  it("keeps a JSON-quoted public URL intact (the packet's url_json form)", () => {
    expect(sanitizePreEgress(`url_json: "${sosekiUrl}"`)).toBe(`url_json: "${sosekiUrl}"`);
    expect(sanitizePreEgress(`"${sosekiUrl}"`)).toBe(`"${sosekiUrl}"`);
  });

  it("keeps bare and raw-CJK public URLs intact", () => {
    expect(sanitizePreEgress(sosekiUrl)).toBe(sosekiUrl);
    expect(sanitizePreEgress("https://ja.wikipedia.org/wiki/夏目漱石")).toBe("https://ja.wikipedia.org/wiki/夏目漱石");
    const population = "https://ja.wikipedia.org/wiki/%E5%9C%B0%E7%90%83%E3%81%AE%E4%BA%BA%E5%8F%A3";
    expect(sanitizePreEgress(`"${population}"`)).toBe(`"${population}"`);
  });

  it("still masks a URL whose path carries a high-entropy token (reset-link shape)", () => {
    const out = sanitizePreEgress("https://example.com/reset/Ab3dEf6hIjKlMnOpQrStUvWx");
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain("Ab3dEf6hIjKlMnOpQrStUvWx");
  });

  it("still masks a signed URL whose query carries a high-entropy signature", () => {
    const out = sanitizePreEgress(
      "https://storage.example.com/file.pdf?X-Amz-Signature=9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928",
    );
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain("9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928");
  });

  it("still masks a URL with userinfo", () => {
    const out = sanitizePreEgress("https://operator:Xk9fJ2hQ8wZxN4vB7mP3sD6@internal.example.com/console");
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain("Xk9fJ2hQ8wZxN4vB7mP3sD6");
  });

  it("still redacts credential-shaped assignments and unpatterned high-entropy tokens", () => {
    expect(sanitizePreEgress("api_key = sk-1234567890abcdefghijklmnop")).toContain("[REDACTED_SECRET]");
    expect(sanitizePreEgress("token: xK9fJ2hQ8wZxN4vB7mP3sD6aH5")).toContain("[REDACTED_SECRET]");
    expect(sanitizePreEgress("xK9fJ2hQ8wZxN4vB7mP3sD6aH5tG")).toContain("[REDACTED_SECRET]");
  });

  it("does not disturb ordinary prose", () => {
    const prose = "夏目漱石は日本の小説家です。This is an ordinary sentence about literature.";
    expect(sanitizePreEgress(prose)).toBe(prose);
  });
});
