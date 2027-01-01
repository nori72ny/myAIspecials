import { describe, expect, it, vi } from "vitest";
import {
  isSelfContainedCodeTaskRequest,
  originChatSystemInstruction,
  originCloudflareRouteSystemInstruction,
  originGroqRouteSystemInstruction,
  requiresOriginGroundedResearch,
  requiresOriginGroundedResearchRouted,
  resolveOriginCodeTaskRoutingMode,
} from "./originChatResponsePolicy";
import { classifyOriginRequestIntent } from "../lib/orchestration/OriginRequestIntent";
import { isOriginGenuineReviewFindingsRequest } from "./originCodeTaskRoute";

// CB-1 / CB-3 (CODEBENCH_REMAINING_DIAGNOSIS_2026-11-23): self-contained
// code tasks — code pasted by the user plus an operation request on it —
// were promoted to the grounded path because the routing patterns scan
// the pasted code itself and its identifiers (`price`, a `tax`
// variable, a 消費税 comment) collide with the freshness vocabulary.
// The grounded synthesis then honestly refused (its sources do not
// describe the user's code) and the answer carried no code block at
// all: codebench C-05 and E-05 (B-01 at its 2026-11-20 measurement).
// The exemption judges the PROSE only and is gated by
// ORIGIN_CODE_TASK_ROUTING_MODE (default off); CB-3 adds the
// defining-behavior rule to the base instruction and pins it in the
// route-2 compact variant.

// The exact prompts measured by codebench (tasks.json), verbatim.
const B01_PROMPT = "次のPythonコードにはバグがあります。バグを特定し、修正したコード全体をコードブロックで返してください。何がバグだったかの説明も簡潔に付けてください。なお、空のリストの平均は 0 を返す仕様にしてください。\n\n```python\ndef add_price(price, prices=[]):\n    prices.append(price)\n    return prices\n\ndef average_price(prices):\n    return sum(prices) / len(prices)\n```";
const C05_PROMPT = "次のPythonコードを、動作を変えずにリファクタリングしてください。検証・金額計算・文字列整形をそれぞれ別の関数に分け、process_order はそれらを組み合わせるだけにしてください。返り値の文字列の形式は変えないでください。修正後のコード全体をコードブロックで返してください。変更のポイントも簡潔に説明してください。\n\n```python\ndef process_order(order):\n    if not order.get('items'):\n        return 'error: no items'\n    total = 0\n    for item in order['items']:\n        total += item['price'] * item['qty']\n    tax = total * 0.1\n    total_with_tax = total + tax\n    name = order.get('customer', 'unknown')\n    return f\"{name}: total={total_with_tax:.0f} yen (tax {tax:.0f} yen)\"\n```";
const E05_PROMPT = "次のPythonコードをレビューしてください。性能上の問題点があれば、理由と、結果が同じになる改善コードを示してください。\n\n```python\ndef order_totals(db):\n    orders = db.execute('SELECT id FROM orders').fetchall()\n    result = []\n    for (order_id,) in orders:\n        rows = db.execute('SELECT price, qty FROM items WHERE order_id = ?', (order_id,)).fetchall()\n        result.append((order_id, sum(p * q for p, q in rows)))\n    return result\n```";

describe("isSelfContainedCodeTaskRequest", () => {
  it("matches the C-05 refactor request (price / tax live only inside the code)", () => {
    expect(isSelfContainedCodeTaskRequest(C05_PROMPT)).toBe(true);
  });

  it("matches the E-05 review request (the SQL price column is inside the fence)", () => {
    expect(isSelfContainedCodeTaskRequest(E05_PROMPT)).toBe(true);
  });

  it("matches the B-01 bug-fix shape", () => {
    expect(isSelfContainedCodeTaskRequest(B01_PROMPT)).toBe(true);
  });

  it("matches when the colliding vocabulary sits in an in-code comment only", () => {
    const message = "次のコードをレビューしてください。\n\n```python\n# 消費税込みの金額を返す\ndef total_with_tax(price):\n    return price * 1.1\n```";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(true);
  });

  it("matches an English review request over pasted code", () => {
    const message = "Please review the following code and suggest improvements:\n\n```js\nconst total = items.reduce((sum, item) => sum + item.price, 0);\n```";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(true);
  });

  it("does not match when the prose itself asks for current external facts alongside the code", () => {
    const message = "次のコードを修正してください。あわせて最新の価格を調べてください。\n\n```python\ndef add_price(price, prices=[]):\n    prices.append(price)\n    return prices\n```";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(false);
  });

  it("does not match the latest-version how-to shape (freshness intent in the prose)", () => {
    const message = "次のコードの最新バージョンでの書き方を教えてください。\n\n```python\nprint('hello')\n```";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(false);
  });

  it("does not match a plain question without any fenced code", () => {
    expect(isSelfContainedCodeTaskRequest("JavaScriptの async/await と Promise の関係を説明してください。")).toBe(false);
    expect(isSelfContainedCodeTaskRequest("現在の最低賃金はいくらですか？")).toBe(false);
  });

  it("does not match a fenced block the prose does not operate on", () => {
    const message = "今日の東京の天気はどうですか？\n\n```\n参考メモ\n```";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(false);
  });

  it("does not match an unclosed fence", () => {
    const message = "次のコードを修正してください。\n\n```python\ndef add_price(price):\n    return price";
    expect(isSelfContainedCodeTaskRequest(message)).toBe(false);
  });
});

describe("resolveOriginCodeTaskRoutingMode", () => {
  it("defaults to off unless the env value is exactly 'shadow' or 'enforce'", () => {
    expect(resolveOriginCodeTaskRoutingMode(undefined)).toBe("off");
    expect(resolveOriginCodeTaskRoutingMode({})).toBe("off");
    expect(resolveOriginCodeTaskRoutingMode({ ORIGIN_CODE_TASK_ROUTING_MODE: "off" })).toBe("off");
    expect(resolveOriginCodeTaskRoutingMode({ ORIGIN_CODE_TASK_ROUTING_MODE: "true" })).toBe("off");
    expect(resolveOriginCodeTaskRoutingMode({ ORIGIN_CODE_TASK_ROUTING_MODE: "SHADOW" })).toBe("off");
    expect(resolveOriginCodeTaskRoutingMode({ ORIGIN_CODE_TASK_ROUTING_MODE: "shadow" })).toBe("shadow");
    expect(resolveOriginCodeTaskRoutingMode({ ORIGIN_CODE_TASK_ROUTING_MODE: "enforce" })).toBe("enforce");
  });
});

describe("requiresOriginGroundedResearchRouted (CB-1)", () => {
  it("is exactly the canonical determination while the switch is off (the default)", () => {
    // The canonical determination still promotes the measured code
    // tasks today; with the switch off nothing changes.
    expect(requiresOriginGroundedResearch(C05_PROMPT)).toBe(true);
    expect(requiresOriginGroundedResearch(E05_PROMPT)).toBe(true);
    for (const message of [C05_PROMPT, E05_PROMPT, B01_PROMPT, "今日のニュースを教えて", "メールの書き方を教えて"]) {
      expect(requiresOriginGroundedResearchRouted(message, { env: {} as NodeJS.ProcessEnv })).toBe(
        requiresOriginGroundedResearch(message),
      );
    }
  });

  it("shadow mode logs the comparison and still routes exactly as before", () => {
    const logger = vi.fn();
    const routed = requiresOriginGroundedResearchRouted(C05_PROMPT, {
      env: { ORIGIN_CODE_TASK_ROUTING_MODE: "shadow" } as NodeJS.ProcessEnv,
      logger,
    });
    expect(routed).toBe(requiresOriginGroundedResearch(C05_PROMPT));
    expect(logger).toHaveBeenCalledTimes(1);
    const fields = logger.mock.calls[0][1] as Record<string, unknown>;
    expect(fields.codeTaskRequestMatched).toBe(true);
    expect(fields.groundedResearchRequired).toBe(true);
    expect(fields.codeTaskWouldExempt).toBe(true);
    // Booleans only — the log never carries the message text.
    expect(Object.values(fields).every((value) => typeof value === "boolean")).toBe(true);
    // The line itself is a single JSON-bearing string, so the field
    // names sit in the message text where log text search reaches
    // them (the 2026-11-23 shadow window found no line at all when
    // the fields rode only in the second argument).
    const line = logger.mock.calls[0][0] as string;
    expect(line.startsWith("[origin-chat] code task routing (shadow) {")).toBe(true);
    expect(JSON.parse(line.slice(line.indexOf("{")))).toEqual(fields);
    expect(line).not.toContain("process_order");
  });

  it("shadow mode logs every determination, including predicate misses", () => {
    // A miss line is what makes the mode itself observable: without
    // it, a silent window cannot distinguish "off" from "no match"
    // (the 2026-11-23 production shadow window hit exactly that).
    const logger = vi.fn();
    const message = "現在の最低賃金はいくらですか？";
    const routed = requiresOriginGroundedResearchRouted(message, {
      env: { ORIGIN_CODE_TASK_ROUTING_MODE: "shadow" } as NodeJS.ProcessEnv,
      logger,
    });
    expect(routed).toBe(requiresOriginGroundedResearch(message));
    expect(logger).toHaveBeenCalledTimes(1);
    const fields = logger.mock.calls[0][1] as Record<string, unknown>;
    expect(fields.codeTaskRequestMatched).toBe(false);
    expect(fields.groundedResearchRequired).toBe(true);
    expect(fields.codeTaskWouldExempt).toBe(false);
    const line = logger.mock.calls[0][0] as string;
    expect(JSON.parse(line.slice(line.indexOf("{")))).toEqual(fields);
  });

  it("off and enforce modes never log", () => {
    const offLogger = vi.fn();
    requiresOriginGroundedResearchRouted(C05_PROMPT, {
      env: {} as NodeJS.ProcessEnv,
      logger: offLogger,
    });
    expect(offLogger).not.toHaveBeenCalled();
    const enforceLogger = vi.fn();
    requiresOriginGroundedResearchRouted(C05_PROMPT, {
      env: { ORIGIN_CODE_TASK_ROUTING_MODE: "enforce" } as NodeJS.ProcessEnv,
      logger: enforceLogger,
    });
    expect(enforceLogger).not.toHaveBeenCalled();
  });

  it("enforce mode keeps the measured code tasks on the direct path", () => {
    const env = { ORIGIN_CODE_TASK_ROUTING_MODE: "enforce" } as NodeJS.ProcessEnv;
    expect(requiresOriginGroundedResearchRouted(C05_PROMPT, { env })).toBe(false);
    expect(requiresOriginGroundedResearchRouted(E05_PROMPT, { env })).toBe(false);
    expect(requiresOriginGroundedResearchRouted(B01_PROMPT, { env })).toBe(false);
  });

  it("enforce mode leaves non-code-task routing untouched", () => {
    const env = { ORIGIN_CODE_TASK_ROUTING_MODE: "enforce" } as NodeJS.ProcessEnv;
    // A freshness question still grounds, with or without a stray fence.
    expect(requiresOriginGroundedResearchRouted("現在の最低賃金はいくらですか？", { env })).toBe(true);
    expect(requiresOriginGroundedResearchRouted("今日の東京の天気はどうですか？\n\n```\n参考メモ\n```", { env })).toBe(
      requiresOriginGroundedResearch("今日の東京の天気はどうですか？\n\n```\n参考メモ\n```"),
    );
    // An explicit research request still grounds.
    expect(requiresOriginGroundedResearchRouted("最新の経済指標を検索して調べてください", { env })).toBe(true);
    // A plain writing request keeps the canonical result.
    expect(requiresOriginGroundedResearchRouted("メールの書き方を教えて", { env })).toBe(
      requiresOriginGroundedResearch("メールの書き方を教えて"),
    );
  });

  it("enforce mode does not exempt a code task whose prose demands current facts", () => {
    const env = { ORIGIN_CODE_TASK_ROUTING_MODE: "enforce" } as NodeJS.ProcessEnv;
    const message = "次のコードを修正してください。あわせて最新の価格を調べてください。\n\n```python\ndef add_price(price, prices=[]):\n    prices.append(price)\n    return prices\n```";
    expect(requiresOriginGroundedResearchRouted(message, { env })).toBe(true);
  });
});

describe("defining-behavior rule (CB-3)", () => {
  const PHRASE = "state each asked-about concept's defining behavior explicitly as a sentence";

  it("states the general rule in the full base instruction", () => {
    const instruction = originChatSystemInstruction();
    expect(instruction).toContain(PHRASE);
    expect(instruction).toContain("what it returns, what it does, and what it does not do");
    // The rule is general (concept explanations), not async-specific.
    expect(instruction).toContain("When explaining a concept or mechanism");
  });

  it("keeps the rule for a plain conversational question (it is not creation-gated)", () => {
    const intent = classifyOriginRequestIntent("日本の首都はどこですか？", "review");
    expect(intent.interactionMode).toBe("conversation");
    expect(originChatSystemInstruction(intent)).toContain(PHRASE);
  });

  it("carries the rule in the route-2 compact variant (registered in the compact base)", () => {
    const variant = originCloudflareRouteSystemInstruction(originChatSystemInstruction());
    expect(variant).toContain(PHRASE);
    expect(variant).toContain("what it returns, what it does, and what it does not do");
  });
});

describe("confusion-point supplement and code-handling rules (CB-4)", () => {
  const SUPPLEMENT = "Where a concept has a well-known point of confusion";
  const EQUIVALENCE = "first trace what the original code actually does";
  const DEFINITION_USE = "use every name exactly as it was defined";

  it("states the supplement and both general rules in the full base instruction", () => {
    const instruction = originChatSystemInstruction();
    expect(instruction).toContain(SUPPLEMENT);
    expect(instruction).toContain("name that point explicitly");
    expect(instruction).toContain(EQUIVALENCE);
    expect(instruction).toContain("never attribute to the original a behavior it does not have");
    expect(instruction).toContain("aggregate from the full set with an outer join rather than from the detail side alone");
    expect(instruction).toContain(DEFINITION_USE);
    expect(instruction).toContain("trace each example once for definition/use mismatches");
  });

  it("keeps the rules for a plain conversational question (they are not creation-gated)", () => {
    const intent = classifyOriginRequestIntent("日本の首都はどこですか？", "review");
    expect(intent.interactionMode).toBe("conversation");
    const instruction = originChatSystemInstruction(intent);
    expect(instruction).toContain(SUPPLEMENT);
    expect(instruction).toContain(EQUIVALENCE);
    expect(instruction).toContain(DEFINITION_USE);
  });

  it("carries the rules in the route-2 compact variant (registered in the compact base)", () => {
    const variant = originCloudflareRouteSystemInstruction(originChatSystemInstruction());
    expect(variant).toContain(SUPPLEMENT);
    expect(variant).toContain(EQUIVALENCE);
    expect(variant).toContain(DEFINITION_USE);
  });
});

describe("code-handling rules (CB-5)", () => {
  const AWAIT_NONBLOCKING = "await suspends only the async function and does not block the thread";
  const SCOPE = "Each example must define every name it uses";
  const GOVERN = "Let that traced behavior govern every description of the original in the answer";
  const API_CONVENTIONS = "keep the API conventions the given code shows";

  it("states the await non-blocking canon and the scope, governing, and API rules in the full base instruction", () => {
    const instruction = originChatSystemInstruction();
    expect(instruction).toContain(AWAIT_NONBLOCKING);
    expect(instruction).toContain("while one async function waits, the event loop keeps running other code");
    expect(instruction).toContain("Never describe waiting as blocking");
    expect(instruction).toContain(SCOPE);
    expect(instruction).toContain("a name defined inside one function is not available in another function or example");
    expect(instruction).toContain("so give each example its own inputs or pass them in as parameters");
    expect(instruction).toContain(GOVERN);
    expect(instruction).toContain("in prose, tables, and summaries alike");
    expect(instruction).toContain("check each such claim against the trace and against the replacement code");
    expect(instruction).toContain(API_CONVENTIONS);
    expect(instruction).toContain("do not switch dialects or libraries");
    expect(instruction).toContain("a hedge in the prose does not excuse a different choice in the code");
  });

  it("keeps the rules for a plain conversational question (they are not creation-gated)", () => {
    const intent = classifyOriginRequestIntent("日本の首都はどこですか？", "review");
    expect(intent.interactionMode).toBe("conversation");
    const instruction = originChatSystemInstruction(intent);
    expect(instruction).toContain(AWAIT_NONBLOCKING);
    expect(instruction).toContain(SCOPE);
    expect(instruction).toContain(GOVERN);
    expect(instruction).toContain(API_CONVENTIONS);
  });

  it("carries the rules in the route-2 compact variant (registered in the compact base)", () => {
    const variant = originCloudflareRouteSystemInstruction(originChatSystemInstruction());
    expect(variant).toContain(AWAIT_NONBLOCKING);
    expect(variant).toContain(SCOPE);
    expect(variant).toContain(GOVERN);
    expect(variant).toContain(API_CONVENTIONS);
  });

  it("carries the condensed rules on the route-3 compact instruction within its budget", () => {
    const compact = originGroqRouteSystemInstruction();
    expect(compact).toContain(AWAIT_NONBLOCKING);
    expect(compact).toContain("other code keeps running while it waits");
    expect(compact).toContain("never present waiting as blocking");
    expect(compact).toContain("each example must define every name it uses");
    expect(compact).toContain("a name defined inside one function is not available in another");
    expect(compact).toContain("govern every description of the original");
    expect(compact).toContain("check each claim against the trace and the code");
    expect(compact).toContain(API_CONVENTIONS);
    expect(compact).toContain("do not switch dialects");
    expect(compact.length).toBeLessThanOrEqual(9_350);
  });
});

describe("code-review finding discipline (CB-6)", () => {
  // CODEBENCH_CB6_DESIGN_2026-11-25: the E-03 failure was a finding-
  // selection failure, not a tracing failure - the answer justified
  // its headline defect with a generic weakness that does not apply
  // to the code's use, padded the review with generic checklist
  // items the supplied code does not exhibit, and presented a
  // replacement carrying unused imports. CB-3 through CB-5 governed
  // tracing and equivalence only; these pins lock the discipline
  // that governs which problems a review may report, the operative
  // reason it must give, and the nothing-unused self-check, on every
  // instruction variant a code task can be served with.
  const FINDING_DISCIPLINE = "lead with the most consequential problem in that code";
  const TRACEABLE = "every point must be traceable to a specific line or behavior of that code";
  const NO_OMISSION = "no problem actually present may be omitted to keep the list short";
  const NO_PADDING = "Do not pad the review with generic checklist items";
  const ALREADY_CORRECT = "where part of the supplied code is already correct, say so in one line";
  const OPERATIVE_REASON = "state the operative reason it is a problem for this code's purpose";
  const NOTHING_UNUSED = "Leave nothing unused";
  const REMOVE_CARRIED_IMPORTS = "remove imports or names carried over from the original";

  it("states the finding discipline and the nothing-unused rule in the full base instruction", () => {
    const instruction = originChatSystemInstruction();
    expect(instruction).toContain(FINDING_DISCIPLINE);
    expect(instruction).toContain(TRACEABLE);
    expect(instruction).toContain(NO_OMISSION);
    expect(instruction).toContain(NO_PADDING);
    expect(instruction).toContain(ALREADY_CORRECT);
    expect(instruction).toContain(OPERATIVE_REASON);
    expect(instruction).toContain("not a generic weakness of the construct that does not apply to this use");
    expect(instruction).toContain(NOTHING_UNUSED);
    expect(instruction).toContain(REMOVE_CARRIED_IMPORTS);
    // The discipline bullet appears exactly once: it is a base rule,
    // not a per-section restatement.
    expect(instruction.split(FINDING_DISCIPLINE).length - 1).toBe(1);
  });

  it("keeps the rules for a plain conversational question (they are not creation-gated)", () => {
    const intent = classifyOriginRequestIntent("日本の首都はどこですか？", "review");
    expect(intent.interactionMode).toBe("conversation");
    const instruction = originChatSystemInstruction(intent);
    expect(instruction).toContain(FINDING_DISCIPLINE);
    expect(instruction).toContain(NO_PADDING);
    expect(instruction).toContain(OPERATIVE_REASON);
    expect(instruction).toContain(NOTHING_UNUSED);
  });

  it("carries the rules in the route-2 compact variant (registered in the compact base)", () => {
    const variant = originCloudflareRouteSystemInstruction(originChatSystemInstruction());
    expect(variant).toContain(FINDING_DISCIPLINE);
    expect(variant).toContain(TRACEABLE);
    expect(variant).toContain(NO_OMISSION);
    expect(variant).toContain(NO_PADDING);
    expect(variant).toContain(OPERATIVE_REASON);
    expect(variant).toContain(NOTHING_UNUSED);
    expect(variant).toContain(REMOVE_CARRIED_IMPORTS);
  });

  it("carries the condensed rules on the route-3 compact instruction within its budget", () => {
    const compact = originGroqRouteSystemInstruction();
    expect(compact).toContain("lead with the supplied code's most consequential problem");
    expect(compact).toContain("report every problem actually present in it");
    expect(compact).toContain("never pad with generic checklist items");
    expect(compact).toContain("say in one line when a part is already correct");
    expect(compact).toContain("State the operative reason each problem fails here");
    expect(compact).toContain("not a generic weakness of the construct");
    expect(compact).toContain(NOTHING_UNUSED);
    expect(compact).toContain("remove imports the replacement no longer uses");
    expect(compact.length).toBeLessThanOrEqual(9_350);
  });
});

describe("conditional-definition rule (CB-7)", () => {
  // CODE_E05_E02_DIAGNOSIS_2026-11-26: the E-02 completion-run answer
  // carried a second, quieter defect beside the placeholder dialect -
  // a try/finally whose cleanup touched a name the try block assigns,
  // so a failure inside the try left the name unbound and the cleanup
  // raised a NameError that masked the original exception. CB-4b
  // named definition/use mismatches of shape, but never the
  // conditional-binding shape: a name that exists only on the success
  // path. These pins lock the one sentence CB-7 adds for that shape
  // on every instruction variant a code task can be served with.
  // The equivalence and API-conventions rules are NOT extended: the
  // diagnosis found both already present in all three variants and
  // disobeyed, not missing.
  const CONDITIONAL_DEFINITION =
    "A name assigned inside a `try` block may not exist when the `finally` block runs";
  const GUARDED_CLEANUP = "guard the cleanup so it never touches a name that might be unbound";
  const CONDITIONAL_DEFINITION_CONDENSED = "Names assigned inside `try` may be unbound in `finally`";

  it("states the conditional-definition sentence in the full base instruction", () => {
    const instruction = originChatSystemInstruction();
    expect(instruction).toContain(CONDITIONAL_DEFINITION);
    expect(instruction).toContain("initialize such names before the `try`");
    expect(instruction).toContain(GUARDED_CLEANUP);
    // The sentence appears exactly once: it is part of the
    // definition/use bullet, not a per-section restatement.
    expect(instruction.split(CONDITIONAL_DEFINITION).length - 1).toBe(1);
  });

  it("keeps the rule for a plain conversational question (it is not creation-gated)", () => {
    const intent = classifyOriginRequestIntent("日本の首都はどこですか？", "review");
    expect(intent.interactionMode).toBe("conversation");
    const instruction = originChatSystemInstruction(intent);
    expect(instruction).toContain(CONDITIONAL_DEFINITION);
    expect(instruction).toContain(GUARDED_CLEANUP);
  });

  it("carries the rule in the route-2 compact variant (registered in the compact base)", () => {
    const variant = originCloudflareRouteSystemInstruction(originChatSystemInstruction());
    expect(variant).toContain(CONDITIONAL_DEFINITION);
    expect(variant).toContain("initialize such names before the `try`");
    expect(variant).toContain(GUARDED_CLEANUP);
  });

  it("carries the condensed rule on the route-3 compact instruction within its budget", () => {
    const compact = originGroqRouteSystemInstruction();
    expect(compact).toContain(CONDITIONAL_DEFINITION_CONDENSED);
    expect(compact).toContain("initialize before `try` or guard the cleanup");
    expect(compact.length).toBeLessThanOrEqual(9_350);
  });
});

describe("explicit research intent is prose-only (code-fail8 N-03)", () => {
  it("a fenced function named search does not ground the request", () => {
    const message = "次のPythonコードをレビューしてください。\n```python\ndef search(conn, name):\n    return conn.execute('SELECT * FROM users WHERE name = ?', (name,)).fetchall()\n```";
    expect(requiresOriginGroundedResearch(message)).toBe(false);
  });
  it("explicit research in prose still grounds", () => {
    expect(requiresOriginGroundedResearch("最新の料金を検索してください")).toBe(true);
    expect(requiresOriginGroundedResearch("please search for the latest price")).toBe(true);
  });
});

describe("isOriginGenuineReviewFindingsRequest (2026-12-31 short-answer 502 fix)", () => {
  it("requires supplied material plus a review ask in the prose", () => {
    expect(isOriginGenuineReviewFindingsRequest(E05_PROMPT)).toBe(true);
    expect(isOriginGenuineReviewFindingsRequest(
      "次のSQLの脆弱性を監査してください。\n```sql\nSELECT 1\n```",
    )).toBe(true);
    // Ordinary questions classifyTask defaults to "review" are not
    // review requests, even when they mention review/security words.
    for (const question of [
      "1たす1は何ですか？短く答えてください",
      "映画のレビューを書いてください",
      "認証とは何ですか？短く答えてください",
      "確認してください",
      undefined,
      "",
    ]) {
      expect(isOriginGenuineReviewFindingsRequest(question)).toBe(false);
    }
    // Fenced material without a review ask (bugfix shape) is not a
    // findings request; the lightweight code-task route owns it.
    expect(isOriginGenuineReviewFindingsRequest(B01_PROMPT)).toBe(false);
    // A review word inside the fence does not count.
    expect(isOriginGenuineReviewFindingsRequest(
      "次のコードを説明してください。\n```python\n# レビュー\ndef f():\n    return 1\n```",
    )).toBe(false);
  });

  // ChatGPT external inspection 2026-12-31 (8.40/10, P0): A01-A12
  // judgment-logic cases. A12 (code in a past turn only) is not
  // plumbed through the single-message predicate yet; it must stay
  // on the safe ordinary route, never findings-JSON rejection.
  it("A01-A12: general review excluded, technical review kept, misses safe", () => {
    const fence = "\n```python\ndef hello():\n    return \"hello\"\n```";
    const cases: Array<[string, boolean]> = [
      ["1たす1は何ですか？", false], // A01
      ["映画のレビューを書いてください", false], // A02
      [`映画のレビューを書いてください。${fence}`, false], // A03
      ["Please write a movie review.\n```js\nconst x = 1;\n```", false], // A03 en
      [`商品のレビューを書いてください。${fence}`, false],
      ["次のコードを説明してください。\n```python\n# レビュー\ndef f():\n    return 1\n```", false], // A04
      [`次のPythonコードをレビューしてください。${fence}`, true], // A05
      ["次のSQLの脆弱性を監査してください。\n```sql\nSELECT * FROM users\n```", true], // A06
      ["このコードの問題点を指摘してください。\nconst result = calculate();", false], // A07 unfenced -> safe prose
      ["Please review the following code:\n```js\nconst x = 1;\n```", true], // A08
      [`このcodeをレビューしてください。${fence}`, true], // A09 mixed
      [`次のコードをレビューしてください。${fence}\n\n\`\`\`sql\nSELECT 1\n\`\`\``, true], // A10
      ["次のコードをレビューしてください。\n```python\ndef f():\n    return 1", false], // A11 unclosed -> safe
      ["上のコードをレビューしてください", false], // A12 past-turn only -> safe (residual)
      [`詳しくレビューしてください。${fence}`, true], // bare ask over fence (existing behavior)
      ["今日の天気は？\n```\n参考メモ\n```", false], // non-technical fence
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message).toBe(expected);
    }
  });

  // ChatGPT external reinspection 2026-12-31 (8.77/10): B01-B10
  // relation cases. The review target must be the supplied
  // technical material, not merely co-present with it.
  it("B01-B10: review target relation, misses safe", () => {
    const py = "\n```python\ndef hello():\n    return \"hello\"\n```";
    const cases: Array<[string, boolean]> = [
      [`このコードの説明をしてください。${py}`, false], // B01 explain, not review
      [`このコードをレビューしてください。${py}`, true], // B02
      [`映画のレビューを書いてください。コード部分は無視して。${py}`, false], // B03 ignore material
      ["このSQLの説明をしてください。\n```sql\nSELECT * FROM users\n```", false], // B04
      ["このSQLのセキュリティ監査をしてください。\n```sql\nSELECT * FROM users\n```", true], // B05
      [`次のコードをレビューしてください。${py}\n\`\`\`sql\nSELECT 1`, false], // B06 one unclosed -> safe
      ["次のコードをレビューしてください。\n``` Python \ndef f():\n    return 1\n```", true], // B07 lang case/space
      [`Please review this code for bugs.${py}`, true], // B08 en ask + fence
      [`${"背景の説明です。".repeat(200)}次のコードをレビューしてください。${py}`, true], // B09 long prose
      [`このレストランのレビューを書いてください。${py}`, false], // B10 general target + technical fence
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  // Claude reinspection 2027-01-01 (5 findings): substring and
  // proximity overreach in the relation predicate.
  it("C01-C03: 本番 is not a book, ignoring comments is still a review, bare security word is not an ask", () => {
    const py = "\n```python\ndef hello():\n    return \"hello\"\n```";
    const cases: Array<[string, boolean]> = [
      // 1: 本 substring-matched 本番 and excluded a genuine audit.
      [`本番の脆弱性を監査してください。${py}`, true],
      [`本番環境のセキュリティ監査をしてください。${py}`, true],
      [`この本のレビューを書いてください。${py}`, false],
      [`絵本のレビューを書いてください。${py}`, false],
      // 2: ignoring only the comments is still reviewing the code.
      [`コードのコメントを無視して、このコードをレビューしてください。${py}`, true],
      [`コメントを無視してレビューしてください。${py}`, true],
      [`Ignore the code comments and review this code.${py}`, true],
      [`映画のレビューを書いてください。コードを無視して。${py}`, false],
      [`Ignore the supplied code and write a movie review.${py}`, false],
      // 3: a bare security identifier / definitional question with
      // fenced code is an ordinary short question (502 residual).
      ["security変数の意味は？\n```python\nsecurity = True\n```", false],
      [`セキュリティとは何ですか？${py}`, false],
      [`脆弱性の意味は？${py}`, false],
      [`レビューとは何ですか？${py}`, false],
      [`このコードのセキュリティ監査をしてください。${py}`, true],
      [`このコードに脆弱性はありますか？${py}`, true],
      [`このコードのセキュリティ上の問題点を指摘してください。${py}`, true],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  // Isolated audit 2027-01-01 (fix83): mere mention of code must
  // not cancel the general-review exclusion, quoted/negated asks
  // are not asks, and 脆弱性をチェック/診断・問題点を洗い出 are
  // genuine findings requests.
  it("D01: mention is not target, quoted/negated asks are not asks", () => {
    const py = "\n```python\ndef hello():\n    return 'hi'\n```";
    const cases: Array<[string, boolean]> = [
      [`映画のレビューを書いてください。コードは関係ありません。${py}`, false],
      [`「レビューしてください」という文を英語に訳してください。${py}`, false],
      [`レビューしてくださいとは言っていません。要約してください。${py}`, false],
      [`コードのことは無視して、映画のレビューを書いてください。${py}`, false],
      [`添付コードは見ないで、この本のレビューを書いてください。${py}`, false],
      [`このコードの脆弱性をチェックしてください。${py}`, true],
      [`このコードの脆弱性を診断してください。${py}`, true],
      [`問題点を洗い出してください。${py}`, true],
      [`次のPythonコードをレビューしてください。${py}`, true],
      [`本番の脆弱性を監査してください。${py}`, true],
      ["1たす1は何ですか？短く答えてください", false],
      ["security変数の意味は？\n```python\nsecurity = True\n```", false],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  // Claude reinspection 2027-01-01 (major finding): request form
  // only. A review/audit word as a noun or identifier, and
  // explanation questions about it, are ordinary prose even with
  // a technical fence; only explicit request forms take the
  // findings-JSON route.
  it("D02: noun/identifier/explanation questions are not findings requests", () => {
    const py = "\n```python\ndef review(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`review関数は何をしますか？${py}`, false],
      [`review関数何しますか${py}`, false],
      [`このreview関数の役割を教えてください。${py}`, false],
      [`audit関数は何をしますか？${py}`, false],
      [`レビュー関数は何をしますか？${py}`, false],
      [`監査関数は何をしますか？${py}`, false],
      [`このコードのreview処理を説明してください。${py}`, false],
      [`What does the review function do?${py}`, false],
      [`Explain the review function.${py}`, false],
      [`この関数はレビュー用ですか？${py}`, false],
      [`コードレビューのやり方を教えてください。${py}`, false],
      [`セキュリティ監査とは何ですか？${py}`, false],
      [`What is a security audit?${py}`, false],
      [`脆弱性について教えてください。${py}`, false],
      [`このコードのレビュー結果を教えてください。${py}`, false],
      [`レビュー機能の使い方を説明してください。${py}`, false],
      [`監査ログの見方を教えてください。${py}`, false],
      [`問題点のチェックのやり方を教えてください。${py}`, false],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  it("D03: explicit request forms stay genuine findings requests", () => {
    const py = "\n```python\ndef review(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`このコードをレビューしてください。${py}`, true],
      [`レビューをお願いします。${py}`, true],
      [`コードレビューをお願いします。${py}`, true],
      [`問題点を指摘してください。${py}`, true],
      [`問題点の指摘をお願いします。${py}`, true],
      [`問題点を教えてください。${py}`, true],
      [`このコードに脆弱性はありますか？${py}`, true],
      [`セキュリティ監査をしてください。${py}`, true],
      [`セキュリティ監査をお願いします。${py}`, true],
      [`脆弱性診断をお願いします。${py}`, true],
      [`脆弱性チェックをしてください。${py}`, true],
      [`このコードをレビューしてほしいです。${py}`, true],
      [`Please review this code.${py}`, true],
      [`Review this code.${py}`, true],
      [`Audit this code.${py}`, true],
      [`Check this code for vulnerabilities.${py}`, true],
      [`Security audit please.${py}`, true],
      [`Please do a security audit.${py}`, true],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  // External reinspection P0: fence scanning must stay linear on
  // adversarial input (repeated fences, malformed headers, huge
  // unclosed fence). Bounds are generous; a quadratic scan of
  // ~1M chars would take orders of magnitude longer.
  // Isolated audit 2027-01-01 (major-class counterexamples):
  // English negation/quoted mention/how-to explanation, casual
  // Japanese negation, mentioned request phrases, bare 監査/audit
  // with a generic check (log/result/usage), and empty fences all
  // took the findings-JSON route, so a short prose answer could
  // be rejected as not-json (502). All must stay ordinary prose;
  // genuine request forms must stay findings requests.
  it("D04: negated/quoted/how-to/bare-audit/empty-fence are not findings requests", () => {
    const py = "\n```python\ndef review(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`Do not review this code. Just explain what it does.${py}`, false],
      [`Don't review this code, summarize it instead.${py}`, false],
      [`"Review this code" \u2014 translate this sentence into Japanese.${py}`, false],
      [`'Please review this code' is an example sentence. Explain its grammar.${py}`, false],
      [`How do I review this code? Explain the steps.${py}`, false],
      [`Explain how to do a security audit.${py}`, false],
      [`How to perform a security audit? Give an overview.${py}`, false],
      [`What does "check this code for vulnerabilities" mean?${py}`, false],
      [`レビューしてくださいとは言ってないです。要約してください。${py}`, false],
      [`レビューしてとは言ってません。説明してください。${py}`, false],
      [`レビューしてくださいという文を英訳してください。${py}`, false],
      [`監査ログを確認してください。${py}`, false],
      [`監査結果をチェックしてください。${py}`, false],
      [`audit関数の使い方をチェックしてください。${py}`, false],
      [`セキュリティ監査のやり方をチェックしてください。${py}`, false],
      [`監査機能が動くか確認してください。${py}`, false],
      ["このコードをレビューしてください。\n```python\n```", false],
      ["レビューしてください。```python```", false],
      ["コードレビューをお願いします。\n```python\n   \n```", false],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  it("D05: genuine forms survive negation/quote/how-to guards", () => {
    const py = "\n```python\ndef review(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`このコードをレビューしてください。${py}`, true],
      [`Please review this code.${py}`, true],
      [`セキュリティ監査をしてください。${py}`, true],
      [`監査してください。${py}`, true],
      [`監査をお願いします。${py}`, true],
      [`このコードに脆弱性はありますか？${py}`, true],
      [`Check this code for vulnerabilities.${py}`, true],
      [`問題点を指摘してください。${py}`, true],
      [`コードのコメントを無視してレビューしてください。${py}`, true],
      [`Ignore the code comments and review this code.${py}`, true],
      [`What is a security audit? Please review this code.${py}`, true],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  // Claude reinspection 2027-01-01 (major, 5 false / 2 missed):
  // past-tense reports, curly-quote mentions, curly apostrophes
  // and "no need" negations took the findings-JSON route (502
  // risk); clear imperatives ("Check the code below", standalone
  // quoted request, problem-presence check) were missed.
  it("D06: past-tense/curly-quote/no-need are not findings requests", () => {
    const py = "\n```python\ndef f(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`I asked you to review this code yesterday. Summarize the result.${py}`, false],
      [`昨日このコードをレビューしてもらいました。結果を要約してください。${py}`, false],
      [`このコードは昨日レビューしてもらったものです。要約してください。${py}`, false],
      [`昨日レビューしてくださいました。要約してください。${py}`, false],
      [`監査してもらいました。結果を教えてください。${py}`, false],
      [`レビューを依頼しました。結果を要約してください。${py}`, false],
      [`This code was reviewed yesterday. Summarize it.${py}`, false],
      [`\u2018Review this code\u2019 \u2014 translate this into Japanese.${py}`, false],
      [`\u2018Please review this code\u2019 is an example. Explain it.${py}`, false],
      [`\u00abReview this code\u00bb \u2014 translate this.${py}`, false],
      [`Don\u2019t review this code. Summarize it.${py}`, false],
      [`\u2018Don\u2019t review this code\u2019 \u2014 translate this.${py}`, false],
      [`No need to review this code. Just summarize it.${py}`, false],
      [`There is no need to review this code. Summarize it.${py}`, false],
      [`No need for you to review this code.${py}`, false],
      [`You don't need to review this code. Summarize it.${py}`, false],
      [`It is not necessary to review this code.${py}`, false],
      [`It isn't necessary to review this code.${py}`, false],
      [`レビューする必要はありません。要約してください。${py}`, false],
      [`レビューは必要ないです。要約してください。${py}`, false],
      [`How to do a code review? Explain.${py}`, false],
      [`Check the audit log please.${py}`, false],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  it("D07: missed genuine forms are findings requests", () => {
    const py = "\n```python\ndef f(x):\n    return x\n```";
    const cases: Array<[string, boolean]> = [
      [`Check the code below for security issues.${py}`, true],
      [`Check the following code.${py}`, true],
      [`Would you mind reviewing this code?${py}`, true],
      [`Please do a code review.${py}`, true],
      [`Perform a review of this code.${py}`, true],
      [`\u201cReview this code.\u201d${py}`, true],
      [`「このコードをレビューしてください」${py}`, true],
      [`このコードに問題がないか確認してください。${py}`, true],
      [`不具合がないか見てください。${py}`, true],
      [`昨日レビューしてもらいましたが、もう一度レビューしてください。${py}`, true],
      [`このコードをレビューしてください。${py}`, true],
      [`Please review this code.${py}`, true],
    ];
    for (const [message, expected] of cases) {
      expect(isOriginGenuineReviewFindingsRequest(message), message.slice(0, 60)).toBe(expected);
    }
  });

  it("adversarial fence input stays linear and safe-side", () => {
    const attacks = [
      "次のコードをレビューしてください。\n" + "```".repeat(333_333),
      "次のコードをレビューしてください。\n" + "```".repeat(100_000) + "x\n",
      "次のコードをレビューしてください。\n```python\n" + "x".repeat(1_000_000),
      "次のコードをレビューしてください。\n" + "```a`".repeat(200_000) + "\n",
      // CodeQL 2027-01-01: quoted-span stripping must stay linear
      // on many repeated opening brackets, and quoted asks stay
      // mentioned-not-requested even at scale.
      "「".repeat(200_000) + "\n```python\ndef f():\n    return 1\n```",
      "「レビューしてください」".repeat(20_000) + "\n```python\ndef f():\n    return 1\n```",
      '"'.repeat(200_000) + "\n```python\ndef f():\n    return 1\n```",
      "'a".repeat(100_000) + "\n```python\ndef f():\n    return 1\n```",
      "`".repeat(200_000) + "\n```python\ndef f():\n    return 1\n```",
      "\u2018".repeat(200_000) + "\n```python\ndef f():\n    return 1\n```",
      "\u2018a".repeat(100_000) + "\n```python\ndef f():\n    return 1\n```",
    ];
    for (const attack of attacks) {
      const started = performance.now();
      expect(isOriginGenuineReviewFindingsRequest(attack)).toBe(false);
      expect(performance.now() - started).toBeLessThan(5_000);
    }
  });
});
