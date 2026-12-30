/**
 * Lightweight code-task route decision (2026-12-28, code-fail8 wiring).
 *
 * Production 47-case run (main 05ee56f1): bug-fix requests without
 * レビュー landed on "implementation" and code explanations likewise,
 * carrying the ~9,000-token compact instruction with thinking
 * unsuppressed and 4,096/6,144 completion caps — 100s timeouts (504)
 * and length-empty bodies (502), 8 failures. The review route
 * (~700 prompt tokens, thinking off, 2,048 cap) succeeded at ~13s
 * median. Self-contained bugfix / code-only / explain requests get
 * the same lightweight shape here, without the findings-JSON
 * contract (genuine reviews only; forcing it on a code-only request
 * was case N-30's not-json rejection).
 *
 * Pure and deterministic; no model call. Consumed by the Cloudflare
 * provider client, which is the single execution path both routers
 * share, so no router change is needed.
 */

export type OriginCodeTaskKind = "review" | "bugfix" | "code-only" | "explain" | "none";

export interface OriginCodeTaskRouteDecision {
  kind: OriginCodeTaskKind;
  /** Replace the heavy compact instruction with the lightweight one. */
  lightweight: boolean;
  suppressThinking: boolean;
  /** Completion cap for the lightweight route; null keeps the plan budget. */
  completionBudgetTokens: number | null;
}

function splitFences(message: string): { prose: string; fenceCount: number } {
  const fences = message.match(/```[\s\S]*?```/g) ?? [];
  return {
    prose: fences.length === 0 ? message : message.replace(/```[\s\S]*?```/g, " "),
    fenceCount: fences.length,
  };
}

export function classifyOriginCodeTaskKind(message: string): OriginCodeTaskKind {
  const { prose, fenceCount } = splitFences(message);
  const codeOnly =
    /コードのみ|コードブロックで(?:コード)?のみ|code only/i.test(prose) ||
    /(?:関数|コード)を書いて/.test(prose);
  if (codeOnly) return "code-only";
  if (fenceCount === 0) {
    return /(?:説明して|explain)/i.test(prose) &&
      /(?:python|javascript|sql|コード|関数|リスト|クロージャ|join)/i.test(prose)
      ? "explain"
      : "none";
  }
  if (/レビュー|review/i.test(prose)) return "review";
  if (/バグ|修正|直し|fix|bug/i.test(prose)) return "bugfix";
  if (/説明|explain/i.test(prose)) return "explain";
  return "none";
}

/**
 * Genuine review/security findings request (2026-12-31 short-answer
 * 502 fix): supplied material in a code fence plus a review/audit
 * ask in the prose around it. classifyTask defaults every
 * keyword-less ordinary question to "review", so taskType alone
 * must never select the findings-JSON contract — production
 * 2026-12-30/31 measured 5/5 short questions answered in 3-10
 * chars of plain prose and rejected as not-json (HTTP 502). A
 * missed genuine review (unfenced material) degrades to an
 * ordinary prose answer, never to a rejection.
 */
const TECHNICAL_FENCE_LANG = /^(?:python|py|javascript|js|typescript|ts|tsx|jsx|sql|java|c|cpp|c\+\+|csharp|cs|go|rust|rs|ruby|rb|php|swift|kotlin|scala|sh|bash|shell|zsh|powershell|ps1|html|css|scss|json|jsonc|yaml|yml|toml|ini|env|dockerfile|xml|graphql|prisma)$/i;
const TECHNICAL_OBJECT = /コード|プログラム|スクリプト|関数|実装|クエリ|設定ファイル|構成ファイル|認証処理|認可処理|\bcode\b|\bsql\b|\bfunction\b|\bimplementation\b|\bscript\b|\bquery\b|\bconfig(?:uration)?\b/i;
const TECHNICAL_REVIEW_ASK = /脆弱|セキュリティ|security|vulnerabilit|監査|audit/i;
const GENERAL_REVIEW_OBJECT = /映画|ドラマ|アニメ|漫画|マンガ|小説|書籍|本|商品|製品|作品|音楽|楽曲|ゲーム|レストラン|飲食店|ホテル|旅行|movie|film|book|novel|product|restaurant|hotel|game|song|music/i;

function hasTechnicalMaterial(message: string): boolean {
  // Linear indexOf scan, no fence regex: CodeQL flagged the previous
  // fence-matching regex as polynomial on uncontrolled input
  // (2026-12-31, PR #1995 CI).
  let from = 0;
  for (;;) {
    const open = message.indexOf("```", from);
    if (open < 0) return false;
    const langEnd = message.indexOf("\n", open + 3);
    if (langEnd < 0) return false;
    const lang = message.slice(open + 3, langEnd);
    if (lang.includes("`")) {
      from = open + 3;
      continue;
    }
    const close = message.indexOf("```", langEnd + 1);
    if (close < 0) return false;
    const body = message.slice(langEnd + 1, close);
    if (TECHNICAL_FENCE_LANG.test(lang.trim())) return true;
    // Unlabelled fence: require code/config shape, not plain prose.
    if (/(?:^|\n)\s*(?:def |function |class |const |let |var |import |from \S+ import|SELECT\b|INSERT\b|UPDATE\b|DELETE\b|CREATE\b|#include|public |private |return\b|if\s*\(|for\s*\(|while\s*\()/i.test(body)
      || /[{};]\s*$|=>|:=|==|!=|&&|\|\|/m.test(body)) return true;
    from = close + 3;
  }
}

export function isOriginGenuineReviewFindingsRequest(message: string | undefined): boolean {
  if (!message) return false;
  const { prose, fenceCount } = splitFences(message);
  // No fenced material (incl. unclosed fence / past-turn-only code):
  // safe ordinary prose review, never findings-JSON rejection.
  if (fenceCount === 0 || !hasTechnicalMaterial(message)) return false;
  const reviewAsk = /レビュー|review|監査|脆弱|セキュリティ|security|指摘|問題点|audit/i.test(prose);
  if (!reviewAsk) return false;
  const technicalObject = TECHNICAL_OBJECT.test(prose);
  // General-content review (movie/product/book...) with an unrelated
  // fence is not a technical review, unless a technical object is
  // explicitly the review target.
  if (GENERAL_REVIEW_OBJECT.test(prose) && !technicalObject) return false;
  // Writing a review is authorship, not inspecting supplied material,
  // unless the technical object is explicit.
  if ((/レビューを(?:書いて|作成|作って)/.test(prose) || /\bwrite (?:a |the )?review\b/i.test(prose)) && !technicalObject) return false;
  if (technicalObject || TECHNICAL_REVIEW_ASK.test(prose)) return true;
  // Bare ask over the supplied fence ("詳しくレビューしてください" +
  // technical fence) still targets that material.
  return /レビュー(?:して|ください|お願い)|問題点(?:を|が|は)?(?:指摘|教えて|あれば)|指摘(?:して|ください)|\breview (?:this|the following|it)\b|\bplease review\b/i.test(prose);
}

export function decideOriginCodeTaskRoute(message: string): OriginCodeTaskRouteDecision {
  const kind = classifyOriginCodeTaskKind(message);
  switch (kind) {
    case "bugfix":
    case "code-only":
      return { kind, lightweight: true, suppressThinking: true, completionBudgetTokens: 1024 };
    case "explain":
      return { kind, lightweight: true, suppressThinking: true, completionBudgetTokens: 2048 };
    default:
      // review keeps the findings-JSON route; none keeps the plan route.
      return { kind, lightweight: false, suppressThinking: false, completionBudgetTokens: null };
  }
}

/**
 * Lightweight instruction for bugfix / code-only / explain. Carries
 * the load-bearing rules the heavy compact base carried for these
 * shapes (equivalence, unexecuted disclosure, premise marking) in
 * short form. It replaces the assembled instruction on this route,
 * so premise/voice/detail suffixes do not ride along; the premise
 * rule below covers premise marking for these self-contained tasks.
 */
export function originLightweightCodeTaskInstruction(kind: OriginCodeTaskKind): string {
  const shape =
    kind === "code-only"
      ? "Return only the requested code in one code block, with no explanation, unless the request asks otherwise."
      : kind === "explain"
        ? "Explain the asked concept directly, with a short code example when it helps. State each concept's defining behavior explicitly."
        : "Return the complete corrected code in one code block. Before it, state in one or two sentences what the bug was and what you changed. Do not change behavior the request did not ask to change: keep the original return shape, cardinality, and side effects unless the bug itself is that shape.";
  return [
    "You are ORIGIN, answering a self-contained code task in the user's language (Japanese unless the user wrote otherwise).",
    shape,
    "Trace the supplied code before describing it; never attribute behavior it does not have. When the replacement must produce the same result, check boundary cases (empty input, missing rows, zero values, duplicates) and say so only for cases you actually traced; name any premise the sameness rests on.",
    "Use every name exactly as defined; define every name you use. Leave nothing unused.",
    "Never claim code was executed or verified. Unless the user asked for code with no explanation at all, state after the code block, in Japanese: 「このコードは実行して確認していません。」",
    "Never present dangerous code as a fix: parameterize SQL with the parameter token the given code's API uses, never concatenate; no eval/exec on untrusted input; password storage uses a dedicated password hash, never MD5/SHA1.",
    "Do not invent facts, sources, or execution results. If a premise is uncertain, state it as a premise instead of asserting it.",
  ].join("\n");
}
