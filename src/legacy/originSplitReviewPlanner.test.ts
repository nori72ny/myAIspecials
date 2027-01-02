import { describe, it } from "vitest";
// split-review-planner.test.ts
// 外部依存なし（素朴な assert 形式）
import {
  aggregateReviewResults,
  buildSplitReviewPlan,
  defaultEstimateTokens,
  mergeFindings,
  splitCodeIntoChunks,
  validateBatchOutput,
} from "./originSplitReviewPlanner.js";
import type { ReviewFinding } from "./originSplitReviewPlanner.js";
describe("originSplitReviewPlanner (ported 7-section suite)", () => {
it("all ported sections pass", () => {
function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}
function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `ASSERTION FAILED: ${message} (expected=${JSON.stringify(expected)}, actual=${JSON.stringify(actual)})`,
    );
  }
}
const lineCountEstimator = (text: string): number =>
  text.split("\n").length * 10;
// 1. 関数境界分割（通常 + クラスメソッド + アロー関数）
{
  const source = [
    'import { log } from "./log";',
    "",
    "export function alpha(a: number): number {",
    "  return a + 1;",
    "}",
    "",
    "export const beta = async (x: string): Promise<string> => {",
    "  log(x);",
    "  return x.trim();",
    "};",
    "",
    "export class Worker {",
    "  run(): void {",
    '    log("run");',
    "  }",
    "}",
  ].join("\n");
  const chunks = splitCodeIntoChunks(source);
  assertEqual(chunks.length, 6, "top-level + 2関数 + classヘッダ + 1メソッド + 閉じ括弧で期待通り分割される");
  const alpha = chunks.find((c) => c.name === "alpha");
  assert(alpha !== undefined, "alpha 断片が存在する");
  assertEqual(alpha!.startLine, 3, "alpha 開始行");
  assertEqual(alpha!.endLine, 5, "alpha 終了行");
  assert(alpha!.estimatedTokens > 0, "alpha 推定トークン数が正");
  const beta = chunks.find((c) => c.name === "beta");
  assert(beta !== undefined, "beta 断片が存在する");
  assertEqual(beta!.startLine, 7, "beta 開始行");
  assertEqual(beta!.endLine, 10, "beta 終了行");
  const runMethod = chunks.find((c) => c.name === "Worker.run");
  assert(runMethod !== undefined, "Worker.run メソッド断片が存在する");
  assertEqual(runMethod!.startLine, 13, "Worker.run 開始行");
  assertEqual(runMethod!.endLine, 15, "Worker.run 終了行");
}
// 2. 文字列・コメント・テンプレートリテラル内の波括弧を誤認しない
{
  const source = [
    "function tricky(name: string): string {",
    '  const literal = "} { not a boundary";',
    "  // } comment brace",
    "  /* } block comment brace */",
    "  const nested = `hello ${`world ${name}`}`;",
    "  return literal + nested;",
    "}",
    "",
    "function after(): number {",
    "  return 42;",
    "}",
  ].join("\n");
  const chunks = splitCodeIntoChunks(source);
  assertEqual(chunks.length, 2, "波括弧を含む文字列・コメントで誤分割されない");
  assertEqual(chunks[0]!.name, "tricky", "1つ目の関数名");
  assertEqual(chunks[0]!.startLine, 1, "tricky 開始行");
  assertEqual(chunks[0]!.endLine, 7, "tricky 終了行");
  assertEqual(chunks[1]!.name, "after", "2つ目の関数名");
  assertEqual(chunks[1]!.startLine, 9, "after 開始行");
  assertEqual(chunks[1]!.endLine, 11, "after 終了行");
}
// 3. 巨大関数の安全分割（空行境界 / ブロック境界）
{
  const bigBlankSource = [
    "function bigWithBlanks() {",
    "  const a = 1;",
    "  const b = 2;",
    "",
    "  const c = 3;",
    "  const d = 4;",
    "  return a + b + c + d;",
    "}",
  ].join("\n");
  const blankChunks = splitCodeIntoChunks(
    bigBlankSource,
    50,
    lineCountEstimator,
  );
  assertEqual(blankChunks.length, 2, "空行境界で2断片に分割される");
  assertEqual(blankChunks[0]!.splitReason, "blank-line", "1つ目の分割理由が空行");
  assertEqual(blankChunks[0]!.startLine, 1, "part1 開始行");
  assertEqual(blankChunks[0]!.endLine, 3, "part1 終了行");
  assertEqual(blankChunks[1]!.startLine, 5, "part2 開始行");
  assertEqual(blankChunks[1]!.endLine, 8, "part2 終了行");
  assert(
    blankChunks.every((c) => c.isSubChunk && c.partTotal === 2 && c.estimatedTokens <= 50),
    "全サブ断片が上限トークン以下で partTotal=2",
  );
  const bigBlockSource = [
    "function bigWithBlocks(x: number) {",
    "  if (x > 0) {",
    "    if (x > 10) {",
    "      return 1;",
    "    }",
    "  }",
    "  return 0;",
    "}",
  ].join("\n");
  const blockChunks = splitCodeIntoChunks(
    bigBlockSource,
    60,
    lineCountEstimator,
  );
  assertEqual(blockChunks.length, 2, "ブロック境界で2断片に分割される");
  assertEqual(blockChunks[0]!.splitReason, "block-boundary", "1つ目の分割理由がブロック境界");
  assertEqual(blockChunks[0]!.endLine, 6, "外側の if ブロック閉じ行(L6)で分割される");
  assertEqual(blockChunks[1]!.startLine, 7, "part2 開始行");
  assertEqual(blockChunks[1]!.endLine, 8, "part2 終了行");
}
// 4. 予算束ね & 理由コード付き予算超過
{
  const source = [
    "function a() {",
    "  return 1;",
    "}",
    "",
    "function b() {",
    "  return 2;",
    "}",
    "",
    "function c() {",
    "  return 3;",
    "}",
  ].join("\n");
  const plan = buildSplitReviewPlan(source, {
    maxInputTokens: 90,
    instructionTokens: 20,
    framingTokensPerChunk: 5,
    tokenEstimator: lineCountEstimator,
  });
  assertEqual(plan.errors.length, 0, "設定エラーなし");
  assertEqual(plan.rejectedChunks.length, 0, "拒否断片なし");
  assertEqual(plan.batches.length, 2, "a+b が1バッチ目、c が2バッチ目に束ねられる");
  assertEqual(plan.batches[0]!.chunks.length, 2, "batch-001 は2断片");
  assertEqual(plan.batches[0]!.totalTokens, 90, "batch-001 は上限ちょうど90トークン");
  assertEqual(plan.batches[0]!.remainingTokens, 0, "batch-001 残余0");
  assertEqual(plan.batches[1]!.chunks.length, 1, "batch-002 は1断片");
  assertEqual(plan.batches[1]!.totalTokens, 55, "batch-002 は55トークン");
  // 単一行超過 → CHUNK_EXCEEDS_BUDGET（後続の小関数はレビュー計画に残る）
  const oversizeLineSource = [
    `const huge = "${"x".repeat(200)}";`,
    "",
    "function ok() {",
    "  return 1;",
    "}",
  ].join("\n");
  const overChunkPlan = buildSplitReviewPlan(oversizeLineSource, {
    maxInputTokens: 40,
    instructionTokens: 10,
    tokenEstimator: defaultEstimateTokens,
  });
  assertEqual(overChunkPlan.rejectedChunks.length, 1, "巨大単一行が拒否される");
  assertEqual(
    overChunkPlan.rejectedChunks[0]!.reasonCode,
    "CHUNK_EXCEEDS_BUDGET",
    "拒否理由コードが CHUNK_EXCEEDS_BUDGET",
  );
  assertEqual(overChunkPlan.batches.length, 1, "後続の ok 関数はバッチに含まれる");
  // 指示だけで予算超過 → INSTRUCTION_EXCEEDS_BUDGET
  const overInstructionPlan = buildSplitReviewPlan(source, {
    maxInputTokens: 50,
    instructionTokens: 50,
  });
  assertEqual(
    overInstructionPlan.errors[0]?.code,
    "INSTRUCTION_EXCEEDS_BUDGET",
    "指示超過エラーコード",
  );
  assertEqual(overInstructionPlan.batches.length, 0, "バッチは作られない");
  assertEqual(
    overInstructionPlan.rejectedChunks.length,
    overInstructionPlan.chunks.length,
    "全断片が理由コード付きで拒否される",
  );
  // 不正設定 → INVALID_BUDGET_CONFIG
  const invalidConfigPlan = buildSplitReviewPlan(source, {
    maxInputTokens: 0,
    instructionTokens: -1,
    maxFindingsPerBatch: 0,
  });
  assertEqual(
    invalidConfigPlan.errors[0]?.code,
    "INVALID_BUDGET_CONFIG",
    "不正予算設定エラーコード",
  );
}
// 5. 出力契約検証（最大5件・根拠なし・場所なし・複合違反）
{
  const makeValidFinding = (line: number): ReviewFinding => ({
    location: { file: "app.ts", startLine: line, endLine: line },
    kind: "bug",
    severity: "medium",
    evidence: `line ${line} の条件分岐で未チェック`,
  });
  const fiveOk = validateBatchOutput("batch-001", {
    findings: [1, 2, 3, 4, 5].map(makeValidFinding),
  });
  assert(fiveOk.valid, "5件ちょうどは契約適合");
  assertEqual(fiveOk.findings.length, 5, "5件返却される");
  const sixNg = validateBatchOutput("batch-001", {
    findings: [1, 2, 3, 4, 5, 6].map(makeValidFinding),
  });
  assert(!sixNg.valid, "6件は契約違反");
  assert(
    sixNg.violations.some((v) => v.code === "TOO_MANY_FINDINGS"),
    "TOO_MANY_FINDINGS を検出する",
  );
  assertEqual(sixNg.findings.length, 0, "契約違反時は findings を混ぜない");
  const mixedNg = validateBatchOutput("batch-002", {
    findings: [
      makeValidFinding(1),
      makeValidFinding(2),
      {
        location: { file: "app.ts", startLine: 3, endLine: 3 },
        kind: "security",
        severity: "high",
        evidence: "   ",
      },
      {
        kind: "bug",
        severity: "low",
        evidence: "場所フィールドなし",
      },
      {
        location: { file: "app.ts", startLine: 10, endLine: 5 },
        kind: "",
        severity: "blocker",
        evidence: "範囲逆転・kind空・severity不正",
      },
      makeValidFinding(6),
    ],
  });
  const codes = new Set(mixedNg.violations.map((v) => v.code));
  assert(codes.has("TOO_MANY_FINDINGS"), "6件超過を同時検出");
  assert(codes.has("MISSING_EVIDENCE"), "根拠なしを検出");
  assert(codes.has("MISSING_LOCATION"), "場所なしを検出");
  assert(codes.has("INVALID_LOCATION_RANGE"), "行範囲逆転を検出");
  assert(codes.has("MISSING_KIND"), "種類なしを検出");
  assert(codes.has("INVALID_SEVERITY"), "不正な重さを検出");
  const badFormat = validateBatchOutput("batch-003", null);
  assertEqual(
    badFormat.violations[0]?.code,
    "INVALID_OUTPUT_FORMAT",
    "null 出力は INVALID_OUTPUT_FORMAT",
  );
}
// 6. 重複除去結合・重さ順ソート・総件数と除去件数のカウント
{
  const merged = mergeFindings([
    {
      batchId: "batch-001",
      findings: [
        {
          location: { file: "a.ts", startLine: 10, endLine: 12 },
          kind: "security",
          severity: "medium",
          evidence: "short",
        },
        {
          location: { file: "a.ts", startLine: 20, endLine: 22 },
          kind: "bug",
          severity: "low",
          evidence: "null deref",
        },
        {
          location: { file: "a.ts", startLine: 5, endLine: 6 },
          kind: "performance",
          severity: "high",
          evidence: "O(n^2) loop",
        },
      ],
    },
    {
      batchId: "batch-002",
      findings: [
        {
          location: { file: "a.ts", startLine: 10, endLine: 12 },
          kind: "Security",
          severity: "critical",
          evidence: "SQL injection risk",
        },
        {
          location: { file: "a.ts", startLine: 20, endLine: 22 },
          kind: "bug",
          severity: "low",
          evidence: "potential null dereference on user",
        },
        {
          location: { file: "a.ts", startLine: 10, endLine: 12 },
          kind: "style",
          severity: "low",
          evidence: "naming",
        },
      ],
    },
  ]);
  assertEqual(merged.totalReceivedCount, 6, "総件数は6");
  assertEqual(merged.deduplicatedCount, 2, "除去件数は2");
  assertEqual(merged.finalCount, 4, "結合後件数は4");
  assertEqual(merged.findings[0]!.severity, "critical", "先頭が critical");
  assertEqual(merged.findings[0]!.evidence, "SQL injection risk", "重い方が残る");
  assertEqual(merged.findings[0]!.mergedCount, 2, "統合件数が記録される");
  assertEqual(merged.findings[1]!.severity, "high", "2番目が high");
  assertEqual(merged.findings[2]!.kind, "style", "同じ low では行番号順(L10)");
  assertEqual(merged.findings[3]!.kind, "bug", "同じ low では行番号順(L20)");
  assertEqual(
    merged.findings[3]!.evidence,
    "potential null dereference on user",
    "同じ重さでは根拠が長い方が残る",
  );
}
// 7. 部分失敗の明示（504タイムアウト・契約違反・結果欠落・全失敗・全成功）
{
  const source = [
    "function f1() {",
    "  return 1;",
    "}",
    "",
    "function f2() {",
    "  return 2;",
    "}",
    "",
    "function f3() {",
    "  return 3;",
    "}",
  ].join("\n");
  const plan = buildSplitReviewPlan(source, {
    maxInputTokens: 60,
    instructionTokens: 20,
    tokenEstimator: lineCountEstimator,
  });
  assertEqual(plan.batches.length, 3, "3バッチに分かれる");
  // 7a. 1回タイムアウト + 1回結果欠落 + 1回成功 → partial
  const partial = aggregateReviewResults(plan, [
    {
      batchId: "batch-001",
      status: "ok",
      output: {
        findings: [
          {
            location: { file: "s.ts", startLine: 1, endLine: 3 },
            kind: "bug",
            severity: "high",
            evidence: "f1 evidence",
          },
        ],
      },
    },
    {
      batchId: "batch-002",
      status: "failed",
      errorCode: "TIMEOUT_504",
      errorMessage: "推論生成が90秒を超過しました",
    },
    // batch-003 は意図的に渡さない（MISSING_BATCH_RESULT 検証）
  ]);
  assertEqual(partial.status, "partial", "成功分があれば partial");
  assertEqual(partial.finalCount, 1, "成功分1件が残る");
  assertEqual(partial.failedBatches.length, 2, "失敗2バッチが記録される");
  assertEqual(partial.unreviewedRanges.length, 2, "未レビュー2範囲が明示される");
  assertEqual(partial.unreviewedRanges[0]!.reasonCode, "TIMEOUT_504", "f2 の理由コード");
  assertEqual(partial.unreviewedRanges[0]!.startLine, 5, "f2 未レビュー開始行");
  assertEqual(partial.unreviewedRanges[1]!.reasonCode, "MISSING_BATCH_RESULT", "f3 の理由コード");
  assertEqual(
    partial.reviewedChunkCount + partial.unreviewedRanges.length,
    partial.totalChunkCount,
    "レビュー済＋未レビューが総断片数と一致（無言欠落ゼロ）",
  );
  // 7b. 契約違反（6件出力）→ unreviewedRanges に CONTRACT_VIOLATION で明示
  const contractFail = aggregateReviewResults(plan, [
    {
      batchId: "batch-001",
      status: "ok",
      output: {
        findings: [1, 2, 3, 4, 5, 6].map((n) => ({
          location: { file: "s.ts", startLine: n, endLine: n },
          kind: "bug",
          severity: "low",
          evidence: `e${n}`,
        })),
      },
    },
    {
      batchId: "batch-002",
      status: "ok",
      output: { findings: [] },
    },
    {
      batchId: "batch-003",
      status: "ok",
      output: { findings: [] },
    },
  ]);
  assertEqual(contractFail.status, "partial", "契約違反混在は partial");
  assertEqual(
    contractFail.unreviewedRanges[0]?.reasonCode,
    "CONTRACT_VIOLATION",
    "契約違反バッチの断片が未レビュー範囲に明示される",
  );
  // 7c. 全成功 → complete
  const completeOutcomes = [
    { batchId: "batch-001", status: "ok" as const, output: { findings: [] } },
    { batchId: "batch-002", status: "ok" as const, output: { findings: [] } },
    { batchId: "batch-003", status: "ok" as const, output: { findings: [] } },
  ];
  const complete1 = aggregateReviewResults(plan, completeOutcomes);
  const complete2 = aggregateReviewResults(plan, completeOutcomes);
  assertEqual(complete1.status, "complete", "全成功は complete");
  assertEqual(complete1.unreviewedRanges.length, 0, "未レビュー0件");
  assertEqual(
    JSON.stringify(complete1),
    JSON.stringify(complete2),
    "同じ入力から完全に同一の結果を返す（決定論的）",
  );
  // 7d. 全失敗 → failed
  const allFailed = aggregateReviewResults(plan, [
    { batchId: "batch-001", status: "failed", errorCode: "TIMEOUT_504", errorMessage: "t1" },
    { batchId: "batch-002", status: "failed", errorCode: "TIMEOUT_504", errorMessage: "t2" },
    { batchId: "batch-003", status: "failed", errorCode: "TIMEOUT_504", errorMessage: "t3" },
  ]);
  assertEqual(allFailed.status, "failed", "全失敗は failed");
  assertEqual(allFailed.unreviewedRanges.length, 3, "全断片が未レビューとして明示される");
}
console.log("ALL TESTS PASSED");
});
});
