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
});
