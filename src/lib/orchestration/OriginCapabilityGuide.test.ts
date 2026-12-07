import { describe, expect, it } from "vitest";

import {
  createOriginCapabilityGuide,
  isOriginCapabilityQuestion,
} from "./OriginCapabilityGuide";

describe("OriginCapabilityGuide", () => {
  it.each([
    "あなたは何ができるのですか？",
    "ORIGINのできることを教えて",
    "このサービスの機能一覧を教えて",
    "What can you do?",
  ])("detects a concise capability question: %s", (input) => {
    expect(isOriginCapabilityQuestion(input)).toBe(true);
  });

  it("does not intercept a concrete creation request", () => {
    expect(isOriginCapabilityQuestion(
      "あなたができる範囲で、新商品の提案書を完成させてください",
    )).toBe(false);
  });

  it("describes the capabilities that are actually connected in the current release", () => {
    const guide = createOriginCapabilityGuide("あなたは何ができますか？");

    expect(guide.language).toBe("ja");
    expect(guide.content).toContain("Grounded Research");
    expect(guide.content).toContain("PDF、DOCX、XLSX、PPTX");
    expect(guide.content).toContain("Web / App Builder");
    expect(guide.content).toContain("Agentic Coding");
    expect(guide.content).toContain("検証済みSVG");
    expect(guide.content).toContain("有料fallbackは行いません");
    expect(guide.content).not.toContain("リアルタイム検索、画像ファイル生成、スライドファイル生成、アプリやWebサイトの公開はまだ接続されていません");
    expect(guide.nextActions[0]).toContain("一文で入力");
  });

  it("states the remaining product boundaries instead of understating connected capabilities", () => {
    const guide = createOriginCapabilityGuide("あなたは何ができますか？");

    expect(guide.content).toContain("Gitへ自動公開");
    expect(guide.content).toContain("MCP経由");
    expect(guide.limitations.join("\n")).toContain("自動Deploy");
  });

  it("never asserts raster generation or editing is impossible when readiness is unconfirmed (audit ⑥, 2026-12-07)", () => {
    // No status at all: the registry probe has not confirmed
    // anything. The guide must stay silent about raster features
    // rather than listing them under "not yet possible", because
    // the shipped feature and the catalog both treat them as live.
    const guide = createOriginCapabilityGuide("あなたは何ができますか？");

    expect(guide.content).not.toContain("- モデルによるラスター画像生成");
    expect(guide.content).not.toContain("- モデルによる参照画像編集");
    expect(guide.limitations.join("\n")).not.toContain("モデルによるラスター画像生成");
    expect(guide.limitations.join("\n")).not.toContain("モデルによる参照画像編集");
    expect(guide.content).toContain("inpaint");
    expect(guide.content).toContain("outpaint");
  });

  it("advertises raster generation and editing independently from live runtime readiness", () => {
    const generationOnly = createOriginCapabilityGuide("あなたは何ができますか？", {
      rasterTextToImageReady: true,
      rasterImageEditingReady: false,
    });

    expect(generationOnly.content).toContain("実画像生成");
    expect(generationOnly.content).toContain("PNG/JPEG/WebP");
    expect(generationOnly.content).not.toContain("実画像編集");
    // Editing readiness unconfirmed: not advertised, but also not
    // asserted as impossible (audit ⑥, 2026-12-07).
    expect(generationOnly.content).not.toContain("- モデルによる参照画像編集");
    expect(generationOnly.content).toContain("inpaint");
    expect(generationOnly.content).toContain("outpaint");

    const generationAndEditing = createOriginCapabilityGuide("あなたは何ができますか？", {
      rasterTextToImageReady: true,
      rasterImageEditingReady: true,
    });

    expect(generationAndEditing.content).toContain("実画像生成");
    expect(generationAndEditing.content).toContain("実画像編集");
    expect(generationAndEditing.content).toContain("別案作成と指示ベース編集");
    expect(generationAndEditing.content).not.toContain("- モデルによるラスター画像生成");
    expect(generationAndEditing.content).not.toContain("- モデルによる参照画像編集");
    expect(generationAndEditing.content).toContain("inpaint");
    expect(generationAndEditing.content).toContain("outpaint");
    expect(generationAndEditing.limitations.join("\n")).toContain("inpaint");
  });

  it("provides the same truthful product boundary in English", () => {
    const guide = createOriginCapabilityGuide("What can ORIGIN do?", {
      rasterTextToImageReady: true,
      rasterImageEditingReady: true,
    });

    expect(guide.language).toBe("en");
    expect(guide.content).toContain("Grounded Research");
    expect(guide.content).toContain("PDF, DOCX, XLSX, and PPTX");
    expect(guide.content).toContain("Agentic Coding");
    expect(guide.content).toContain("Real image generation");
    expect(guide.content).toContain("Real image editing");
    expect(guide.content).toContain("instruction-guided edits");
    expect(guide.content).toContain("Mask-directed inpainting");
    expect(guide.content).toContain("canvas-expansion outpainting");
    expect(guide.content).toContain("MCP connections");
    expect(guide.content).toContain("fails closed");
    expect(guide.content).not.toContain("- Reference-image editing");
  });
});
