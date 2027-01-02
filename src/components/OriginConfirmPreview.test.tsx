import { describe, expect, it } from "vitest";
import {
  CONFIRM_PREVIEW_SCENARIOS,
  isConfirmPreviewEnabled,
} from "./OriginConfirmPreview";
import { decideConfirmation } from "../brain/originConfirmDecision";

describe("OriginConfirmPreview gate", () => {
  it("enables only on exact single ?confirm=preview (default OFF)", () => {
    expect(isConfirmPreviewEnabled("?confirm=preview")).toBe(true);
    expect(isConfirmPreviewEnabled("")).toBe(false);
    expect(isConfirmPreviewEnabled("?confirm=on")).toBe(false);
    expect(isConfirmPreviewEnabled("?confirm=preview&confirm=preview")).toBe(false);
    expect(isConfirmPreviewEnabled("?jarvis=preview")).toBe(false);
  });

  it("scenarios route to confirm / confirm / execute / clarify", () => {
    const actions = CONFIRM_PREVIEW_SCENARIOS.map(
      (s) =>
        decideConfirmation(s.steps, { interpretationNote: s.interpretationNote, ambiguousPlan: s.ambiguousPlan }).action,
    );
    expect(actions).toEqual(["confirm", "confirm", "execute", "clarify"]);
  });

  it("scenario 1 heading matches its label (send, not file write)", () => {
    const s = CONFIRM_PREVIEW_SCENARIOS[0];
    const d = decideConfirmation(s.steps, { interpretationNote: s.interpretationNote });
    expect(d.displayItems[0].plainDescription).toBe("メールを送る");
    expect(d.displayItems[0].plainDescription).not.toContain("ファイルに書き込む");
  });
});
