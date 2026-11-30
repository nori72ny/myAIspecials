import { describe, expect, it } from "vitest";
import { sanitizePreEgress } from "./securitySanitizer";

// DR-P08 round 2 (2026-11-30): the entropy pass masked the grounded
// research packet's source URLs whenever they appeared as JSON
// strings — the quotes tip the token over the entropy threshold — so
// the synthesis model never saw a citable URL and every synthesis was
// discarded for zero coverage. A well-formed public URL is not a
// secret; credential-carrying URLs keep the masking.
//
// The credential-shaped fixtures below are assembled from fragments
// on purpose: secret scanners match whole literals (and scan commit
// history), so a fake key written out in full would fail CI forever
// even though it is synthetic. The runtime strings are unchanged.
const resetToken = "Ab3dEf6h" + "IjKlMnOp" + "QrStUvWx";
const signedSig =
  "9f8e7d6c" + "5b4a3928" + "1706f5e4" + "d3c2b1a0" + "9f8e7d6c" + "5b4a3928";
const userinfoSecret = "Xk9fJ2hQ" + "8wZxN4vB" + "7mP3sD6";
const fakeApiKey = "sk-" + "1234567890" + "abcdefghijklmnop";
const looseToken = "xK9fJ2hQ" + "8wZxN4vB" + "7mP3sD6aH5";
const looseTokenLong = looseToken + "tG";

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
    const out = sanitizePreEgress(`https://example.com/reset/${resetToken}`);
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain(resetToken);
  });

  it("still masks a signed URL whose query carries a high-entropy signature", () => {
    const out = sanitizePreEgress(
      `https://storage.example.com/file.pdf?X-Amz-Signature=${signedSig}`,
    );
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain(signedSig);
  });

  it("still masks a URL with userinfo", () => {
    const out = sanitizePreEgress(`https://operator:${userinfoSecret}@internal.example.com/console`);
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain(userinfoSecret);
  });

  it("still redacts credential-shaped assignments and unpatterned high-entropy tokens", () => {
    expect(sanitizePreEgress(`api_key = ${fakeApiKey}`)).toContain("[REDACTED_SECRET]");
    expect(sanitizePreEgress(`token: ${looseToken}`)).toContain("[REDACTED_SECRET]");
    expect(sanitizePreEgress(looseTokenLong)).toContain("[REDACTED_SECRET]");
  });

  it("does not disturb ordinary prose", () => {
    const prose = "夏目漱石は日本の小説家です。This is an ordinary sentence about literature.";
    expect(sanitizePreEgress(prose)).toBe(prose);
  });
});

// DR-P08 round 3 (2026-11-30): production 379a7155 still discarded
// every synthesis with citedUnits 0 after the round-2 fix, because
// the packet's citation_token field — `[S1](URL)`, the one field the
// output contract tells the model to copy character-for-character —
// was masked: the entropy pass strips the brackets as punctuation,
// leaving a core that does not start with the scheme, so the round-2
// exemption missed it and the model received
// `citation_token: [[REDACTED_SECRET])`. The exemption now covers the
// S-numbered citation-token shape, with the wrapped URL judged by the
// same public-URL rules as the bare form.
describe("sanitizePreEgress — citation-token exemption (DR-P08 round 3)", () => {
  const sosekiUrl = "https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3";

  it("keeps the packet's citation_token line intact", () => {
    const line = `citation_token: [S1](${sosekiUrl})`;
    expect(sanitizePreEgress(line)).toBe(line);
  });

  it("keeps citation tokens intact in prose and history shapes", () => {
    expect(sanitizePreEgress(`[S1](${sosekiUrl})`)).toBe(`[S1](${sosekiUrl})`);
    expect(sanitizePreEgress(`[S12](${sosekiUrl})`)).toBe(`[S12](${sosekiUrl})`);
    const history = `夏目漱石は小説家です。[S2](${sosekiUrl}) 詳しくは出典を参照。`;
    expect(sanitizePreEgress(history)).toBe(history);
    expect(sanitizePreEgress(`"[S1](${sosekiUrl})"`)).toBe(`"[S1](${sosekiUrl})"`);
  });

  it("still masks a citation token wrapping a credential-shaped URL", () => {
    const out = sanitizePreEgress(`[S1](https://example.com/reset/${resetToken})`);
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain(resetToken);
    const signed = sanitizePreEgress(
      `[S1](https://storage.example.com/file.pdf?X-Amz-Signature=${signedSig})`,
    );
    expect(signed).toContain("[REDACTED_SECRET]");
    expect(signed).not.toContain(signedSig);
  });

  it("does not extend the exemption to non-citation link shapes", () => {
    const out = sanitizePreEgress(`[Click here](${sosekiUrl})`);
    expect(out).toContain("[REDACTED_SECRET]");
    expect(out).not.toContain(sosekiUrl);
  });
});
