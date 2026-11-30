import { describe, expect, it } from "vitest";
import { sanitizePreEgress } from "../services/securitySanitizer";
import {
  adoptGroundedResearchSynthesis,
  buildGroundedResearchSynthesisPrompt,
} from "./groundedResearchSynthesisV12";

// DR-P08 round 2 (2026-11-30): production main 08b75941 discarded the
// Soseki synthesis again with citedUnits 0 / INSUFFICIENT_SOURCE_
// COVERAGE even with the bare-marker repair in place. Runtime logs +
// this reproduction pin the mechanism: the pre-egress sanitizer
// entropy-masked the packet's url_json (the JSON quotes tip the URL
// token over the threshold), so the model never saw a citable URL;
// its masked-copy citations ([S1]([REDACTED_SECRET])) were torn out
// by the redaction scrub, dropping the cited units wholesale. With
// the sanitizer's public-URL exemption, the packet carries the real
// URL again and a contract-shaped draft adopts.
describe("evidence packet through the pre-egress sanitizer (DR-P08 round 2)", () => {
  const url = "https://ja.wikipedia.org/wiki/%E5%A4%8F%E7%9B%AE%E6%BC%B1%E7%9F%B3";
  const source = {
    title: "夏目漱石",
    url,
    excerpt:
      "夏目漱石（1867年2月9日 - 1916年12月9日）は、日本の小説家・英文学者である。本名は夏目金之助。1900年にイギリスへ留学し、1903年に帰国した。帰国後は東京帝国大学で英文学を講じた。1905年に『吾輩は猫である』を発表した。",
  } as never;

  it("the packet the model receives still names the source URL", () => {
    const prompt = buildGroundedResearchSynthesisPrompt("夏目漱石の経歴を教えてください", [source], [], "ja");
    const sanitized = sanitizePreEgress(prompt);
    const urlLine = sanitized.split("\n").find((line) => line.includes("url_json"));
    expect(urlLine).toContain(url);
    expect(urlLine).not.toContain("REDACTED");
  });

  // Round 3 (production 379a7155): url_json survived after round 2,
  // yet the syntheses still discarded with citedUnits 0 — the
  // packet's citation_token field itself (`[S1](URL)`) was masked to
  // `[[REDACTED_SECRET])`, so the model never saw the token the
  // contract orders it to copy verbatim. The sanitizer now exempts
  // the citation-token shape; the whole packet must come through
  // with no redaction marker anywhere.
  it("the packet's citation_token reaches the model intact, with no redaction anywhere", () => {
    const prompt = buildGroundedResearchSynthesisPrompt("夏目漱石の経歴を教えてください", [source], [], "ja");
    const sanitized = sanitizePreEgress(prompt);
    const tokenLine = sanitized.split("\n").find((line) => line.includes("citation_token"));
    expect(tokenLine).toContain(`[S1](${url})`);
    expect(sanitized).not.toContain("REDACTED");
  });

  it("a draft citing the token copied from the sanitized packet adopts", () => {
    const prompt = buildGroundedResearchSynthesisPrompt("夏目漱石の経歴を教えてください", [source], [], "ja");
    const sanitized = sanitizePreEgress(prompt);
    const tokenLine = sanitized.split("\n").find((line) => line.includes("citation_token"));
    const token = tokenLine?.split("citation_token:")[1]?.trim() ?? "";
    expect(token).toBe(`[S1](${url})`);
    const draft = [
      `夏目漱石（1867年2月9日 - 1916年12月9日）は、日本の小説家・英文学者です。本名は夏目金之助です。${token}`,
      `1900年にイギリスへ留学し、1903年に帰国しました。帰国後は東京帝国大学で英文学を講じました。${token}`,
      `1905年に『吾輩は猫である』を発表しました。${token}`,
    ].join("\n");
    const adoption = adoptGroundedResearchSynthesis(draft, [source]);
    expect(adoption.adopted).toBe(true);
  });

  it("a draft citing the packet URL adopts (the chain the production request needed)", () => {
    const draft = [
      `夏目漱石（1867年2月9日 - 1916年12月9日）は、日本の小説家・英文学者です。本名は夏目金之助です。[S1](${url})`,
      `1900年にイギリスへ留学し、1903年に帰国しました。帰国後は東京帝国大学で英文学を講じました。[S1](${url})`,
      `1905年に『吾輩は猫である』を発表しました。[S1](${url})`,
    ].join("\n");
    const adoption = adoptGroundedResearchSynthesis(draft, [source]);
    expect(adoption.adopted).toBe(true);
  });
});
