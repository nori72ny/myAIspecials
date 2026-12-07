import { describe, it, expect } from "vitest";
import {
  requiresOriginCurrentInformation,
  requiresOriginGroundedResearch,
} from "./originChatResponsePolicy.js";

/**
 * Register §100, production re-measurement 2026-12-07 (1/5 passed):
 * the five production questions all classify as comparison, but only
 * the one naming price/feature attributes reached grounded research —
 * the other four were answered by the generative path with no sources,
 * so the comparison machinery (discovery, per-company search,
 * deterministic table) never ran. A comparison request asks about
 * current market facts, so the classifier's comparison type promotes
 * to the grounded path, exactly like news / market / price_spec /
 * policy. The exemptions still take precedence: a comparison inside a
 * planning request, or a purely conceptual comparison, stays direct.
 */
describe("comparison routing (§100 production re-measurement)", () => {
  const productionQuestions = [
    "福利厚生サービスの大手3社を比較して",
    "ベネフィット・ワンとリロクラブとイーウェルの違いを教えて",
    "福利厚生のアウトソーシング大手3社の料金と特徴を比較して",
    "福利厚生サービスの比較表を作って",
    "大手3社の違い",
  ];
  it.each(productionQuestions)(
    "routes %s to grounded research",
    (question) => {
      expect(requiresOriginCurrentInformation(question)).toBe(true);
      expect(requiresOriginGroundedResearch(question)).toBe(true);
    },
  );

  it("keeps the exemptions ahead of the comparison promotion", () => {
    // A comparison inside a planning request stays on the direct path.
    expect(
      requiresOriginGroundedResearch("競合3社の料金を比較した企画書を作ってください"),
    ).toBe(false);
    // A purely conceptual comparison (stable knowledge, no market fact)
    // does not classify as a comparison request and stays direct.
    expect(
      requiresOriginGroundedResearch(
        "WebSocketと通常のHTTPポーリングを『リアルタイム性』『実装複雑性』『接続維持コスト』で比較してください。",
      ),
    ).toBe(false);
    // A supplied-price comparison stays direct (existing exemption).
    expect(
      requiresOriginGroundedResearch(
        "新サービスの価格を月額5,000円か8,000円で迷っています。データがない段階でどう検証すべきか説明してください。",
      ),
    ).toBe(false);
  });
});
