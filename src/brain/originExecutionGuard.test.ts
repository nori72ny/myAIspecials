import { describe, expect, it } from "vitest";
import {
  decideOriginExecutionGuard,
  summarizeOriginFailureCases,
} from "./originExecutionGuard.js";

describe("originExecutionGuard", () => {
  it("class A never executes without approval, even with UI off", () => {
    expect(
      decideOriginExecutionGuard({
        supportState: "CLEAR_SUPPORTED",
        sideEffectClass: "A",
        confirmationAvailable: false,
        approved: false,
      }).action,
    ).toBe("stop");
    expect(
      decideOriginExecutionGuard({
        supportState: "AMBIGUOUS",
        sideEffectClass: "A",
        confirmationAvailable: true,
        approved: false,
      }).action,
    ).toBe("confirm");
    expect(
      decideOriginExecutionGuard({
        supportState: "CLEAR_SUPPORTED",
        sideEffectClass: "A",
        confirmationAvailable: false,
        approved: true,
      }).action,
    ).toBe("proceed");
  });

  it("missing entry requests input; unsupported stops", () => {
    expect(
      decideOriginExecutionGuard({
        supportState: "MISSING_ENTRY",
        sideEffectClass: "C",
        confirmationAvailable: true,
        approved: false,
      }).action,
    ).toBe("request-input");
    expect(
      decideOriginExecutionGuard({
        supportState: "UNSUPPORTED",
        sideEffectClass: "C",
        confirmationAvailable: true,
        approved: false,
      }).action,
    ).toBe("stop");
  });

  it("ambiguous reversible confirms or asks; clear proceeds", () => {
    expect(
      decideOriginExecutionGuard({
        supportState: "AMBIGUOUS",
        sideEffectClass: "B",
        confirmationAvailable: true,
        approved: false,
      }).action,
    ).toBe("confirm");
    expect(
      decideOriginExecutionGuard({
        supportState: "AMBIGUOUS",
        sideEffectClass: "C",
        confirmationAvailable: true,
        approved: false,
      }).action,
    ).toBe("request-input");
    expect(
      decideOriginExecutionGuard({
        supportState: "CLEAR_SUPPORTED",
        sideEffectClass: "C",
        confirmationAvailable: false,
        approved: false,
      }).action,
    ).toBe("proceed");
  });

  it("case registry counts overlap by case id, not by class sum", () => {
    const summary = summarizeOriginFailureCases([
      {
        caseId: "case-1",
        classes: ["ambiguous-misplan", "regression"],
        expectedAction: "confirm",
      },
      {
        caseId: "case-1",
        classes: ["missing-entry"],
        expectedAction: "confirm",
      },
      {
        caseId: "case-2",
        classes: ["missing-entry"],
        expectedAction: "request-input",
      },
    ]);
    expect(summary.totalCases).toBe(2);
    expect(summary.perClass).toEqual({
      "ambiguous-misplan": 1,
      "missing-entry": 2,
      regression: 1,
    });
    expect(summary.overlappingCases).toBe(1);
    expect(summary.perExpectedAction.confirm).toBe(1);
    expect(summary.perExpectedAction["request-input"]).toBe(1);
  });
});
