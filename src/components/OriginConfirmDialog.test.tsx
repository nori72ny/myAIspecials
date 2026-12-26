import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import OriginConfirmDialog from "./OriginConfirmDialog";
import { decideConfirmation } from "../brain/originConfirmDecision";

describe("OriginConfirmDialog", () => {
  it("shows what, target, destination, reversibility, and cost", () => {
    const decision = decideConfirmation(
      [{ toolId: "file_writer", operationKind: "send_email", target: "報告書", destination: "メール" }],
      { interpretationNote: "最新の報告書を送る解釈です" },
    );
    const html = renderToStaticMarkup(
      <OriginConfirmDialog decision={decision} onApprove={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain("実行する前に確認してください");
    expect(html).toContain("対象：報告書");
    expect(html).toContain("宛先：メール");
    expect(html).toContain("取り消せません");
    expect(html).toContain("解釈の前提：最新の報告書を送る解釈です");
    expect(html).toContain("費用は$0です");
    expect(html).toContain("ここに書かれていない操作は実行されません");
    expect(html).not.toContain("file_writer");
    expect(html).not.toContain("send_email");
  });

  it("defaults focus to cancel and labels buttons by outcome", () => {
    const decision = decideConfirmation([{ toolId: "image_generator", quotaUnits: 5000 }]);
    const html = renderToStaticMarkup(
      <OriginConfirmDialog decision={decision} onApprove={() => {}} onCancel={() => {}} />,
    );
    expect(html).toContain("やめる");
    expect(html).toContain("この内容で実行する");
    expect(html).toContain("取り消せます");
    expect(html).toContain("無料枠を約5000単位使います");
    // autoFocus renders on the cancel button only.
    const cancelIndex = html.indexOf("origin-confirm-cancel");
    const autofocusIndex = html.indexOf("autofocus");
    expect(autofocusIndex).toBeGreaterThan(-1);
    expect(Math.abs(autofocusIndex - cancelIndex)).toBeLessThan(200);
  });
});
