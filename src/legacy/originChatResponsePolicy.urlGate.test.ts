import { describe, expect, it } from "vitest";
import {
  extractOriginAnswerUrls,
  originAnswerMayCarryRiskyUrl,
  stripUnverifiedAnswerUrls,
} from "./originChatResponsePolicy";

/**
 * DR-P09 unit tests (defect register §8): the direct path holds no
 * retrieved sources, so a URL in a direct answer is verifiable only
 * when the user supplied it. Everything else is stripped before
 * delivery — the production failure was a My Number procedure answer
 * carrying an invented link to a look-alike unofficial domain.
 */
describe("stripUnverifiedAnswerUrls (DR-P09)", () => {
  it("removes a fabricated markdown link but keeps its visible label", () => {
    const draft = "申請は[こちらの専用サイト](https://koza.mae-japan.jp/apply)から行えます。";
    const { text, removedCount } = stripUnverifiedAnswerUrls(draft, []);
    expect(removedCount).toBe(1);
    expect(text).not.toContain("koza.mae-japan.jp");
    expect(text).not.toContain("https://");
    expect(text).toContain("こちらの専用サイト");
    expect(text).toContain("申請は");
  });

  it("drops bare and autolinked URLs", () => {
    const draft = "詳しくは https://example-fake.jp/page をご覧ください。窓口案内は<https://ano-ther.example.jp>です。";
    const { text, removedCount } = stripUnverifiedAnswerUrls(draft, []);
    expect(removedCount).toBe(2);
    expect(text).not.toContain("example-fake.jp");
    expect(text).not.toContain("ano-ther.example.jp");
    expect(text).toContain("詳しくは");
    expect(text).toContain("窓口案内は");
  });

  it("keeps a URL the user supplied in their own message", () => {
    const question = "このページ https://www.city.example.lg.jp/shinsei の要点を教えて";
    const allowed = extractOriginAnswerUrls(question);
    const draft = "要点は次のとおりです。詳細は https://www.city.example.lg.jp/shinsei を確認してください。";
    const { text, removedCount } = stripUnverifiedAnswerUrls(draft, allowed);
    expect(removedCount).toBe(0);
    expect(text).toContain("https://www.city.example.lg.jp/shinsei");
  });

  it("leaves a URL-free answer byte-identical", () => {
    const draft = "マイナンバーカードの申請は、市区町村の窓口で受け付けています。";
    const { text, removedCount } = stripUnverifiedAnswerUrls(draft, []);
    expect(removedCount).toBe(0);
    expect(text).toBe(draft);
  });

  it("strips a www. bare host as well", () => {
    const { text, removedCount } = stripUnverifiedAnswerUrls("案内は www.fake-portal.example.jp からどうぞ。", []);
    expect(removedCount).toBe(1);
    expect(text).not.toContain("fake-portal");
  });
});

describe("originAnswerMayCarryRiskyUrl (streaming arming, DR-P09)", () => {
  it("arms for institutional / procedural questions", () => {
    expect(originAnswerMayCarryRiskyUrl("マイナンバーカードの申請方法を教えてください")).toBe(true);
    expect(originAnswerMayCarryRiskyUrl("確定申告の手続きを教えて")).toBe(true);
    expect(originAnswerMayCarryRiskyUrl("公式サイトへのリンクがほしい")).toBe(true);
  });

  it("does not arm for ordinary questions", () => {
    expect(originAnswerMayCarryRiskyUrl("光合成の仕組みを詳しく教えてください")).toBe(false);
    expect(originAnswerMayCarryRiskyUrl("明日の東京の天気は？")).toBe(false);
  });
});
