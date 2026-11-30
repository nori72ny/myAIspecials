import { describe, expect, it } from "vitest";
import { numericCompoundFutureValue } from "../../search/originNumericPrimitives.js";
import {
  buildNumericLedgerFromInputTexts,
  checkAnswerAgainstNumericLedger,
  ledgerEntryFromPrimitiveOutcome,
} from "./OriginNumericLedgerCheck.js";

describe("numeric ledger check (design §7.2)", () => {
  it("builds input entries with provenance", () => {
    const ledger = buildNumericLedgerFromInputTexts(["売上は100万円、原価は60万円で計画したい"]);
    expect(ledger).toHaveLength(2);
    expect(ledger[0]).toMatchObject({ value: 1000000, unit: "yen", provenance: "input" });
  });

  it("accepts figures stated in the input and primitive reconstructions", () => {
    const ledger = buildNumericLedgerFromInputTexts(["売上は100万円、原価は60万円で計画したい"]);
    const result = checkAnswerAgainstNumericLedger({
      answerText: "売上は100万円、粗利は40万円です。粗利率は40%です。",
      ledger,
    });
    // 40万円 = 100万 − 60万 (difference), 40% = share-of-total reconstruction.
    expect(result.violations).toHaveLength(0);
  });

  it("flags a figure that is in no ledger entry and not reconstructible", () => {
    const ledger = buildNumericLedgerFromInputTexts(["売上は100万円、原価は60万円で計画したい"]);
    const result = checkAnswerAgainstNumericLedger({
      answerText: "売上は100万円で、広告費は25万円です。",
      ledger,
    });
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({ code: "LEDGER_VALUE_NOT_IN_LEDGER", value: 250000 });
  });

  it("exempts figures in sentences that openly mark an assumption", () => {
    const ledger = buildNumericLedgerFromInputTexts(["売上は100万円で計画したい"]);
    const result = checkAnswerAgainstNumericLedger({
      answerText: "仮置きとして、広告費は25万円と想定します。",
      ledger,
    });
    expect(result.violations).toHaveLength(0);
    expect(result.checkedCount).toBe(0);
  });

  it("a primitive entry can only come from a self-checked outcome", () => {
    const ok = numericCompoundFutureValue(1000000, 5, 3);
    const entry = ledgerEntryFromPrimitiveOutcome({
      id: "L9", label: "3年後の将来価値", unit: "yen", primitiveName: "numericCompoundFutureValue", outcome: ok,
    });
    expect(entry?.provenance).toBe("primitive");
    expect(entry !== null && Math.abs(entry.value - 1157625) < 1e-6).toBe(true);
    const failed = numericCompoundFutureValue(1000000, -1, 3);
    expect(ledgerEntryFromPrimitiveOutcome({
      id: "L10", label: "x", unit: "yen", primitiveName: "numericCompoundFutureValue", outcome: failed,
    })).toBeNull();
  });
});
