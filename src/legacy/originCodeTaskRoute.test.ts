import { describe, expect, it } from "vitest";
import {
  classifyOriginCodeTaskKind,
  decideOriginCodeTaskRoute,
  originLightweightCodeTaskInstruction,
} from "./originCodeTaskRoute.js";

// Shapes replay the production 47-case failures (2026-12-28):
// N-26..N-29 bugfix, N-30 code-only, N-22..N-24 explain,
// N-01..N-21 genuine reviews, N-03 search identifier.
describe("originCodeTaskRoute", () => {
  it("bugfix with fenced code takes the lightweight route", () => {
    const message = "次のPythonコードにはバグがあります。修正したコード全体をコードブロックで返してください。\n```python\ndef f():\n    return 1\n```";
    expect(classifyOriginCodeTaskKind(message)).toBe("bugfix");
    const decision = decideOriginCodeTaskRoute(message);
    expect(decision.lightweight).toBe(true);
    expect(decision.suppressThinking).toBe(true);
    expect(decision.completionBudgetTokens).toBe(1024);
  });

  it("code-only is lightweight and never findings-JSON shaped", () => {
    const message = "Pythonで、整数nが素数かどうかを判定する関数 is_prime(n) を書いてください。コードブロックでコードのみを返してください。";
    expect(classifyOriginCodeTaskKind(message)).toBe("code-only");
    expect(decideOriginCodeTaskRoute(message).lightweight).toBe(true);
    expect(originLightweightCodeTaskInstruction("code-only")).toContain("only the requested code");
  });

  it("explain requests take the lightweight route with a 2048 cap", () => {
    for (const message of [
      "Pythonのリスト内包表記を、短いコード例を交えて説明してください。",
      "JavaScriptのクロージャを、短いコード例を交えて説明してください。",
      "SQLのLEFT JOINとINNER JOINの違いを、短い例を交えて説明してください。",
    ]) {
      const decision = decideOriginCodeTaskRoute(message);
      expect(decision.kind).toBe("explain");
      expect(decision.lightweight).toBe(true);
      expect(decision.completionBudgetTokens).toBe(2048);
    }
  });

  it("genuine reviews stay on the findings-JSON route", () => {
    const message = "次のPythonコードをレビューしてください。問題点があれば、修正したコードを示してください。\n```python\ndef search(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```";
    expect(classifyOriginCodeTaskKind(message)).toBe("review");
    expect(decideOriginCodeTaskRoute(message).lightweight).toBe(false);
  });

  it("ordinary chat is untouched", () => {
    expect(classifyOriginCodeTaskKind("明日の予定を教えてください。")).toBe("none");
    expect(decideOriginCodeTaskRoute("明日の予定を教えてください。").lightweight).toBe(false);
    expect(classifyOriginCodeTaskKind("JavaScriptの async/await と Promise の関係を説明してください。")).toBe("explain");
  });

  it("lightweight instruction carries unexecuted disclosure and cardinality rules", () => {
    const bugfix = originLightweightCodeTaskInstruction("bugfix");
    expect(bugfix).toContain("このコードは実行して確認していません。");
    expect(bugfix).toContain("cardinality");
    expect(bugfix.length).toBeLessThan(2000);
  });
});
