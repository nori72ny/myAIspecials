// originSplitReviewPlanner.ts
// 自己完結・外部依存なし・決定論的 分割レビュー計画モジュール。
// Provenance: imported 2026-12-26 from the isolated split-review artifact
// (~/workspace/origin-fix/antigravity-e05-split/split-review-planner.ts,
// 7-section tests passing, previously unwired) per
// E05_SPLIT_WIRING_DESIGN_2026-12-26.md slice S1. Not wired into any
// production path; the single-batch findings-JSON contract
// (originReviewFindingsJson.ts, incl. partial adoption) is untouched and
// remains the contract for one-function requests such as E-05, which
// split into a single batch and therefore gain nothing from splitting.
// One deliberate deviation from the artifact: aggregateReviewResults
// may report "complete" only when at least one chunk exists, every
// batch succeeded, and no unknown/duplicate outcome was supplied — an
// empty or mismatched aggregation must never read as a full review.
export type FindingSeverity = "critical" | "high" | "medium" | "low";
export type ChunkSplitReason =
  | "function"
  | "top-level"
  | "blank-line"
  | "block-boundary"
  | "line-fallback";
export type BudgetErrorCode =
  | "INVALID_BUDGET_CONFIG"
  | "INSTRUCTION_EXCEEDS_BUDGET"
  | "CHUNK_EXCEEDS_BUDGET";
export type ContractViolationCode =
  | "INVALID_OUTPUT_FORMAT"
  | "TOO_MANY_FINDINGS"
  | "INVALID_FINDING_ITEM"
  | "MISSING_LOCATION"
  | "INVALID_LOCATION_RANGE"
  | "MISSING_KIND"
  | "INVALID_SEVERITY"
  | "MISSING_EVIDENCE";
export type BatchStatus = "complete" | "partial" | "failed";
export interface ReviewChunk {
  id: string;
  name: string;
  startLine: number;
  endLine: number;
  estimatedTokens: number;
  code: string;
  splitReason: ChunkSplitReason;
  isSubChunk: boolean;
  partIndex: number;
  partTotal: number;
}
export interface RejectedChunk {
  chunk: ReviewChunk;
  reasonCode: Exclude<BudgetErrorCode, "INVALID_BUDGET_CONFIG">;
  detail: string;
}
export interface BudgetConfigError {
  code: BudgetErrorCode;
  message: string;
}
export interface ReviewBatch {
  id: string;
  chunks: ReviewChunk[];
  instructionTokens: number;
  chunkTokens: number;
  overheadTokens: number;
  totalTokens: number;
  maxInputTokens: number;
  remainingTokens: number;
}
export interface SplitReviewConfig {
  maxInputTokens: number;
  instructionTokens: number;
  /** 1断片ごとの区切りプロンプト等のオーバーヘッド見積もり（既定: 0） */
  framingTokensPerChunk?: number;
  /** 1回あたりの最大指摘件数（既定: 5） */
  maxFindingsPerBatch?: number;
  /** 独自トークン推定器（未指定時は決定論的な文字種ベース推定を使用） */
  tokenEstimator?: (text: string) => number;
}
export interface ResolvedSplitReviewConfig {
  maxInputTokens: number;
  instructionTokens: number;
  framingTokensPerChunk: number;
  maxFindingsPerBatch: number;
}
export interface SplitReviewPlan {
  config: ResolvedSplitReviewConfig;
  chunks: ReviewChunk[];
  batches: ReviewBatch[];
  rejectedChunks: RejectedChunk[];
  errors: BudgetConfigError[];
}
export interface FindingLocation {
  file?: string;
  startLine: number;
  endLine: number;
  symbol?: string;
}
export interface ReviewFinding {
  location: FindingLocation;
  kind: string;
  severity: FindingSeverity;
  evidence: string;
  message?: string;
}
export interface ReviewOutputContract {
  findings: ReviewFinding[];
}
export interface ContractViolation {
  code: ContractViolationCode;
  message: string;
  batchId: string;
  findingIndex?: number;
}
export interface BatchValidationResult {
  valid: boolean;
  batchId: string;
  findings: ReviewFinding[];
  rawCount: number;
  violations: ContractViolation[];
}
export interface BatchFindingsInput {
  batchId: string;
  findings: readonly ReviewFinding[];
}
export interface MergedFinding extends ReviewFinding {
  sourceBatchIds: string[];
  mergedCount: number;
}
export interface MergeResult {
  findings: MergedFinding[];
  totalReceivedCount: number;
  deduplicatedCount: number;
  finalCount: number;
}
export type BatchExecutionOutcome =
  | {
      batchId: string;
      status: "ok";
      output: unknown;
    }
  | {
      batchId: string;
      status: "failed";
      errorCode: string;
      errorMessage: string;
    };
export interface FailedBatchRecord {
  batchId: string;
  errorCode: string;
  errorMessage: string;
  violations?: ContractViolation[];
}
export interface UnreviewedRange {
  batchId: string | null;
  chunkId: string;
  name: string;
  startLine: number;
  endLine: number;
  reasonCode: string;
  detail: string;
}
export interface AggregatedReviewResult {
  status: BatchStatus;
  findings: MergedFinding[];
  totalReceivedCount: number;
  deduplicatedCount: number;
  finalCount: number;
  succeededBatchIds: string[];
  failedBatches: FailedBatchRecord[];
  unreviewedRanges: UnreviewedRange[];
  totalChunkCount: number;
  reviewedChunkCount: number;
  unknownBatchIds: string[];
  duplicateBatchIds: string[];
  planErrors: BudgetConfigError[];
}
export const DEFAULT_MAX_FINDINGS_PER_BATCH = 5;
export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};
const CONTROL_FLOW_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "finally",
  "else",
  "do",
  "try",
  "with",
  "return",
  "throw",
  "new",
  "typeof",
  "delete",
  "void",
  "await",
  "yield",
]);
interface LexState {
  inBlockComment: boolean;
  inTemplate: boolean;
  templateBraceStack: number[];
}
interface ScannedLine {
  sanitized: string;
  openCount: number;
  closeCount: number;
}
interface LineDepthInfo {
  depthBefore: number;
  depthAfter: number;
  openCount: number;
  closeCount: number;
  sanitized: string;
}
interface ClassContext {
  name: string;
  bodyDepth: number;
}
interface ActiveFunction {
  name: string;
  startLine: number;
  startDepth: number;
  seenBodyBrace: boolean;
}
interface RawSegment {
  name: string;
  startLine: number;
  endLine: number;
  baseReason: "function" | "top-level";
}
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isFindingSeverity(value: string): value is FindingSeverity {
  return (
    value === "critical" ||
    value === "high" ||
    value === "medium" ||
    value === "low"
  );
}
function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}
/**
 * 外部依存なしの決定論的トークン推定器。
 * ASCII 4文字 ≒ 1トークン、非ASCII文字（日本語コメント等）1文字 ≒ 1トークンで概算する。
 */
export function defaultEstimateTokens(text: string): number {
  if (text.length === 0) return 0;
  let asciiChars = 0;
  let nonAsciiChars = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) {
      asciiChars += 1;
    } else {
      nonAsciiChars += 1;
    }
  }
  return Math.max(1, Math.ceil(asciiChars / 4 + nonAsciiChars));
}
function scanLineBraces(line: string, state: LexState): ScannedLine {
  let sanitized = "";
  let openCount = 0;
  let closeCount = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    const next = line[i + 1];
    if (ch === undefined) break;
    if (state.inBlockComment) {
      if (ch === "*" && next === "/") {
        state.inBlockComment = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (state.inTemplate) {
      if (ch === "\\") {
        i += 2;
      } else if (ch === "`") {
        state.inTemplate = false;
        i += 1;
      } else if (ch === "$" && next === "{") {
        state.inTemplate = false;
        state.templateBraceStack.push(0);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      break;
    }
    if (ch === "/" && next === "*") {
      state.inBlockComment = true;
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < line.length) {
        const strCh = line[i];
        if (strCh === undefined) break;
        if (strCh === "\\") {
          i += 2;
          continue;
        }
        if (strCh === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      sanitized += " ";
      continue;
    }
    if (ch === "`") {
      state.inTemplate = true;
      sanitized += " ";
      i += 1;
      continue;
    }
    if (ch === "{") {
      if (state.templateBraceStack.length > 0) {
        const topIndex = state.templateBraceStack.length - 1;
        const current = state.templateBraceStack[topIndex] ?? 0;
        state.templateBraceStack[topIndex] = current + 1;
      }
      openCount += 1;
      sanitized += ch;
      i += 1;
      continue;
    }
    if (ch === "}") {
      if (state.templateBraceStack.length > 0) {
        const topIndex = state.templateBraceStack.length - 1;
        const current = state.templateBraceStack[topIndex] ?? 0;
        if (current === 0) {
          state.templateBraceStack.pop();
          state.inTemplate = true;
          i += 1;
          continue;
        }
        state.templateBraceStack[topIndex] = current - 1;
      }
      closeCount += 1;
      sanitized += ch;
      i += 1;
      continue;
    }
    sanitized += ch;
    i += 1;
  }
  return { sanitized, openCount, closeCount };
}
function findAssignmentEquals(text: string, fromIndex: number): number {
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let i = fromIndex; i < text.length; i += 1) {
    const ch = text[i];
    const prev = text[i - 1];
    const next = text[i + 1];
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "{") braceDepth += 1;
    else if (ch === "}" && braceDepth > 0) braceDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;
    else if (
      ch === "=" &&
      parenDepth === 0 &&
      braceDepth === 0 &&
      bracketDepth === 0
    ) {
      if (next === ">" || next === "=" || prev === "=" || prev === "!" || prev === "<" || prev === ">") {
        if (next === ">") {
          i += 1;
        }
        continue;
      }
      return i;
    }
  }
  return -1;
}
function detectFunctionStart(
  sanitizedLine: string,
  depthBefore: number,
  currentClass: ClassContext | undefined,
): { name: string; isArrowWithoutBrace: boolean } | null {
  const trimmed = sanitizedLine.trim();
  if (trimmed.length === 0) return null;
  if (depthBefore === 0) {
    const fnMatch =
      /^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\*?\s*([A-Za-z_$][\w$]*)?\s*(?:<[^>]*>)?\s*\(/.exec(
        trimmed,
      );
    if (fnMatch) {
      return { name: fnMatch[1] ?? "<anonymous>", isArrowWithoutBrace: false };
    }
    const varHeader =
      /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
    if (varHeader) {
      const varName = varHeader[1] ?? "<anonymous>";
      const eqIndex = findAssignmentEquals(trimmed, varHeader[0].length);
      if (eqIndex !== -1) {
        const rhs = trimmed.slice(eqIndex + 1).trim();
        if (/^(?:async\s+)?function\*?\b/.test(rhs)) {
          return { name: varName, isArrowWithoutBrace: false };
        }
        const looksLikeArrowStart =
          /^(?:async\s+)?(?:\(|<|[A-Za-z_$][\w$]*\s*=>)/.test(rhs);
        if (looksLikeArrowStart && rhs.includes("=>")) {
          const hasOpenBrace = rhs.includes("{");
          return {
            name: varName,
            isArrowWithoutBrace: !hasOpenBrace && rhs.endsWith(";"),
          };
        }
      }
    }
  }
  if (currentClass && depthBefore === currentClass.bodyDepth) {
    const methodMatch =
      /^(?:(?:public|private|protected|static|readonly|override|async|abstract|get|set)\s+)*\*?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(
        trimmed,
      );
    if (methodMatch) {
      const methodName = methodMatch[1];
      if (
        methodName &&
        !CONTROL_FLOW_KEYWORDS.has(methodName) &&
        !trimmed.endsWith(";")
      ) {
        return {
          name: `${currentClass.name}.${methodName}`,
          isArrowWithoutBrace: false,
        };
      }
    }
  }
  return null;
}
function detectClassStart(sanitizedLine: string): string | null {
  const trimmed = sanitizedLine.trim();
  const match =
    /^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(
      trimmed,
    );
  return match?.[1] ?? null;
}
function trimLeadingBlankLines(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): number {
  let start = startLine;
  while (start <= endLine && (lines[start - 1] ?? "").trim().length === 0) {
    start += 1;
  }
  return start;
}
function trimTrailingBlankLines(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): number {
  let end = endLine;
  while (end > startLine && (lines[end - 1] ?? "").trim().length === 0) {
    end -= 1;
  }
  return end;
}
function splitOversizedSegment(
  lines: readonly string[],
  segment: RawSegment,
  lineDepths: readonly LineDepthInfo[],
  maxChunkTokens: number,
  estimateTokens: (text: string) => number,
  nextChunkSeq: () => number,
): ReviewChunk[] {
  const trimmedStart = trimLeadingBlankLines(
    lines,
    segment.startLine,
    segment.endLine,
  );
  if (trimmedStart > segment.endLine) return [];
  const trimmedEnd = trimTrailingBlankLines(lines, trimmedStart, segment.endLine);
  const fullText = lines.slice(trimmedStart - 1, trimmedEnd).join("\n");
  const fullTokens = estimateTokens(fullText);
  if (!Number.isFinite(maxChunkTokens) || fullTokens <= maxChunkTokens) {
    return [
      {
        id: `chunk-${String(nextChunkSeq()).padStart(3, "0")}`,
        name: segment.name,
        startLine: trimmedStart,
        endLine: trimmedEnd,
        estimatedTokens: fullTokens,
        code: fullText,
        splitReason: segment.baseReason,
        isSubChunk: false,
        partIndex: 1,
        partTotal: 1,
      },
    ];
  }
  const parts: Array<{
    startLine: number;
    endLine: number;
    splitReason: ChunkSplitReason;
    code: string;
    estimatedTokens: number;
  }> = [];
  let cursor = trimmedStart;
  while (cursor <= trimmedEnd) {
    cursor = trimLeadingBlankLines(lines, cursor, trimmedEnd);
    if (cursor > trimmedEnd) break;
    let exceededAt: number | null = null;
    let lastBlankLine: number | null = null;
    let bestBlockLine: number | null = null;
    let bestBlockDepth = Number.POSITIVE_INFINITY;
    for (let lineNo = cursor; lineNo <= trimmedEnd; lineNo += 1) {
      const candidateText = lines.slice(cursor - 1, lineNo).join("\n");
      const candidateTokens = estimateTokens(candidateText);
      if (candidateTokens > maxChunkTokens) {
        exceededAt = lineNo;
        break;
      }
      const lineText = lines[lineNo - 1] ?? "";
      if (lineText.trim().length === 0) {
        lastBlankLine = lineNo;
      } else {
        const depthInfo = lineDepths[lineNo - 1];
        if (depthInfo && depthInfo.depthAfter < depthInfo.depthBefore) {
          if (depthInfo.depthAfter <= bestBlockDepth) {
            bestBlockDepth = depthInfo.depthAfter;
            bestBlockLine = lineNo;
          }
        }
      }
    }
    if (exceededAt === null) {
      const partEnd = trimTrailingBlankLines(lines, cursor, trimmedEnd);
      const partText = lines.slice(cursor - 1, partEnd).join("\n");
      parts.push({
        startLine: cursor,
        endLine: partEnd,
        splitReason: segment.baseReason,
        code: partText,
        estimatedTokens: estimateTokens(partText),
      });
      break;
    }
    if (exceededAt === cursor) {
      // 単一行だけで予算超過: 無限ループを防ぎ、後段の予算判定で理由コード付き拒否へ回す
      const singleLine = lines[cursor - 1] ?? "";
      parts.push({
        startLine: cursor,
        endLine: cursor,
        splitReason: "line-fallback",
        code: singleLine,
        estimatedTokens: estimateTokens(singleLine),
      });
      cursor += 1;
      continue;
    }
    let splitEnd: number;
    let splitReason: ChunkSplitReason;
    let nextCursor: number;
    if (lastBlankLine !== null && lastBlankLine > cursor) {
      splitEnd = trimTrailingBlankLines(lines, cursor, lastBlankLine - 1);
      splitReason = "blank-line";
      nextCursor = lastBlankLine + 1;
    } else if (bestBlockLine !== null) {
      splitEnd = trimTrailingBlankLines(lines, cursor, bestBlockLine);
      splitReason = "block-boundary";
      nextCursor = bestBlockLine + 1;
    } else {
      splitEnd = trimTrailingBlankLines(lines, cursor, exceededAt - 1);
      splitReason = "line-fallback";
      nextCursor = exceededAt;
    }
    const partText = lines.slice(cursor - 1, splitEnd).join("\n");
    parts.push({
      startLine: cursor,
      endLine: splitEnd,
      splitReason,
      code: partText,
      estimatedTokens: estimateTokens(partText),
    });
    cursor = nextCursor;
  }
  const partTotal = parts.length;
  return parts.map((part, index) => ({
    id: `chunk-${String(nextChunkSeq()).padStart(3, "0")}`,
    name: segment.name,
    startLine: part.startLine,
    endLine: part.endLine,
    estimatedTokens: part.estimatedTokens,
    code: part.code,
    splitReason: part.splitReason,
    isSubChunk: partTotal > 1,
    partIndex: index + 1,
    partTotal,
  }));
}
/**
 * 入力コードを関数・メソッド境界で分割し、上限を超える巨大関数は
 * 安全な境界（空行 → ブロック境界 → 行フォールバック）でさらに分割する。
 */
export function splitCodeIntoChunks(
  code: string,
  maxChunkTokens: number = Number.POSITIVE_INFINITY,
  tokenEstimator: (text: string) => number = defaultEstimateTokens,
): ReviewChunk[] {
  const normalized = code.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (normalized.trim().length === 0) return [];
  const lines = normalized.split("\n");
  const lexState: LexState = {
    inBlockComment: false,
    inTemplate: false,
    templateBraceStack: [],
  };
  const lineDepths: LineDepthInfo[] = [];
  let braceDepth = 0;
  for (const line of lines) {
    const scanned = scanLineBraces(line, lexState);
    const depthBefore = braceDepth;
    const depthAfter = Math.max(
      0,
      braceDepth + scanned.openCount - scanned.closeCount,
    );
    lineDepths.push({
      depthBefore,
      depthAfter,
      openCount: scanned.openCount,
      closeCount: scanned.closeCount,
      sanitized: scanned.sanitized,
    });
    braceDepth = depthAfter;
  }
  const rawSegments: RawSegment[] = [];
  const classStack: ClassContext[] = [];
  let pendingStart: number | null = null;
  let pendingLabel = "<top-level>";
  let activeFn: ActiveFunction | null = null;
  const flushPending = (endLine: number): void => {
    if (pendingStart === null || endLine < pendingStart) {
      pendingStart = null;
      return;
    }
    const start = trimLeadingBlankLines(lines, pendingStart, endLine);
    if (start <= endLine) {
      const end = trimTrailingBlankLines(lines, start, endLine);
      rawSegments.push({
        name: pendingLabel,
        startLine: start,
        endLine: end,
        baseReason: "top-level",
      });
    }
    pendingStart = null;
  };
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 1;
    const lineText = lines[idx] ?? "";
    const depthInfo = lineDepths[idx];
    if (!depthInfo) continue;
    const currentClass = classStack[classStack.length - 1];
    if (activeFn !== null) {
      if (depthInfo.depthAfter > activeFn.startDepth) {
        activeFn.seenBodyBrace = true;
      }
      if (activeFn.seenBodyBrace && depthInfo.depthAfter <= activeFn.startDepth) {
        rawSegments.push({
          name: activeFn.name,
          startLine: activeFn.startLine,
          endLine: lineNo,
          baseReason: "function",
        });
        activeFn = null;
      }
    } else {
      const fnStart = detectFunctionStart(
        depthInfo.sanitized,
        depthInfo.depthBefore,
        currentClass,
      );
      if (fnStart !== null) {
        flushPending(lineNo - 1);
        if (
          fnStart.isArrowWithoutBrace ||
          (depthInfo.openCount > 0 && depthInfo.depthAfter <= depthInfo.depthBefore)
        ) {
          rawSegments.push({
            name: fnStart.name,
            startLine: lineNo,
            endLine: lineNo,
            baseReason: "function",
          });
        } else {
          activeFn = {
            name: fnStart.name,
            startLine: lineNo,
            startDepth: depthInfo.depthBefore,
            seenBodyBrace: depthInfo.depthAfter > depthInfo.depthBefore,
          };
        }
      } else {
        const className = detectClassStart(depthInfo.sanitized);
        if (
          className !== null &&
          depthInfo.openCount > 0 &&
          depthInfo.depthAfter > depthInfo.depthBefore
        ) {
          if (pendingStart === null && lineText.trim().length > 0) {
            pendingStart = lineNo;
            pendingLabel = `class:${className}`;
          } else if (pendingLabel !== `class:${className}`) {
            flushPending(lineNo - 1);
            pendingStart = lineNo;
            pendingLabel = `class:${className}`;
          }
          classStack.push({ name: className, bodyDepth: depthInfo.depthAfter });
        } else if (pendingStart === null && lineText.trim().length > 0) {
          pendingStart = lineNo;
          pendingLabel = currentClass ? `class:${currentClass.name}` : "<top-level>";
        }
      }
    }
    while (
      classStack.length > 0 &&
      depthInfo.depthAfter < (classStack[classStack.length - 1]?.bodyDepth ?? 0)
    ) {
      classStack.pop();
    }
  }
  if (activeFn !== null) {
    // 閉じ波括弧が欠けているコードも無言で落とさずEOFまで1断片にする
    rawSegments.push({
      name: activeFn.name,
      startLine: activeFn.startLine,
      endLine: trimTrailingBlankLines(lines, activeFn.startLine, lines.length),
      baseReason: "function",
    });
  } else {
    flushPending(lines.length);
  }
  let seq = 0;
  const nextChunkSeq = (): number => {
    seq += 1;
    return seq;
  };
  const chunks: ReviewChunk[] = [];
  for (const segment of rawSegments) {
    const split = splitOversizedSegment(
      lines,
      segment,
      lineDepths,
      maxChunkTokens,
      tokenEstimator,
      nextChunkSeq,
    );
    chunks.push(...split);
  }
  return chunks;
}
/**
 * 入力予算（指示＋断片＋区切りオーバーヘッド）内に収まるよう断片を束ね、
 * 予算超過は理由コード付きで rejectedChunks に記録する。
 */
export function buildSplitReviewPlan(
  code: string,
  config: SplitReviewConfig,
): SplitReviewPlan {
  const framingTokensPerChunk = config.framingTokensPerChunk ?? 0;
  const maxFindingsPerBatch =
    config.maxFindingsPerBatch ?? DEFAULT_MAX_FINDINGS_PER_BATCH;
  const tokenEstimator = config.tokenEstimator ?? defaultEstimateTokens;
  const resolvedConfig: ResolvedSplitReviewConfig = {
    maxInputTokens: config.maxInputTokens,
    instructionTokens: config.instructionTokens,
    framingTokensPerChunk,
    maxFindingsPerBatch,
  };
  const errors: BudgetConfigError[] = [];
  if (
    !Number.isFinite(resolvedConfig.maxInputTokens) ||
    resolvedConfig.maxInputTokens <= 0 ||
    !Number.isFinite(resolvedConfig.instructionTokens) ||
    resolvedConfig.instructionTokens < 0 ||
    !Number.isFinite(framingTokensPerChunk) ||
    framingTokensPerChunk < 0 ||
    !Number.isInteger(maxFindingsPerBatch) ||
    maxFindingsPerBatch < 1
  ) {
    errors.push({
      code: "INVALID_BUDGET_CONFIG",
      message:
        "予算設定が不正です（maxInputTokens > 0, instructionTokens >= 0, framingTokensPerChunk >= 0, maxFindingsPerBatch >= 1 の整数が必要）",
    });
    return {
      config: resolvedConfig,
      chunks: [],
      batches: [],
      rejectedChunks: [],
      errors,
    };
  }
  const availableForBatch =
    resolvedConfig.maxInputTokens - resolvedConfig.instructionTokens;
  const availableForSingleChunk = availableForBatch - framingTokensPerChunk;
  if (availableForSingleChunk <= 0) {
    const chunks = splitCodeIntoChunks(
      code,
      Number.POSITIVE_INFINITY,
      tokenEstimator,
    );
    const message = `指示トークン数(${resolvedConfig.instructionTokens})と区切りオーバーヘッド(${framingTokensPerChunk})が上限(${resolvedConfig.maxInputTokens})以上です`;
    errors.push({
      code: "INSTRUCTION_EXCEEDS_BUDGET",
      message,
    });
    return {
      config: resolvedConfig,
      chunks,
      batches: [],
      rejectedChunks: chunks.map((chunk) => ({
        chunk,
        reasonCode: "INSTRUCTION_EXCEEDS_BUDGET",
        detail: message,
      })),
      errors,
    };
  }
  const chunks = splitCodeIntoChunks(
    code,
    availableForSingleChunk,
    tokenEstimator,
  );
  const batches: ReviewBatch[] = [];
  const rejectedChunks: RejectedChunk[] = [];
  let currentChunks: ReviewChunk[] = [];
  let currentChunkTokens = 0;
  let currentOverheadTokens = 0;
  const finalizeBatch = (): void => {
    if (currentChunks.length === 0) return;
    const totalTokens =
      resolvedConfig.instructionTokens +
      currentChunkTokens +
      currentOverheadTokens;
    batches.push({
      id: `batch-${String(batches.length + 1).padStart(3, "0")}`,
      chunks: currentChunks,
      instructionTokens: resolvedConfig.instructionTokens,
      chunkTokens: currentChunkTokens,
      overheadTokens: currentOverheadTokens,
      totalTokens,
      maxInputTokens: resolvedConfig.maxInputTokens,
      remainingTokens: resolvedConfig.maxInputTokens - totalTokens,
    });
    currentChunks = [];
    currentChunkTokens = 0;
    currentOverheadTokens = 0;
  };
  for (const chunk of chunks) {
    const chunkCost = chunk.estimatedTokens + framingTokensPerChunk;
    if (chunkCost > availableForBatch) {
      finalizeBatch();
      rejectedChunks.push({
        chunk,
        reasonCode: "CHUNK_EXCEEDS_BUDGET",
        detail: `断片 ${chunk.name}(L${chunk.startLine}-L${chunk.endLine}) の必要トークン数(${chunkCost})が利用可能予算(${availableForBatch})を超過しています`,
      });
      continue;
    }
    if (
      currentChunks.length > 0 &&
      currentChunkTokens + currentOverheadTokens + chunkCost > availableForBatch
    ) {
      finalizeBatch();
    }
    currentChunks.push(chunk);
    currentChunkTokens += chunk.estimatedTokens;
    currentOverheadTokens += framingTokensPerChunk;
  }
  finalizeBatch();
  return {
    config: resolvedConfig,
    chunks,
    batches,
    rejectedChunks,
    errors,
  };
}
/**
 * 1回分のレビュー出力を契約（最大5件、各指摘は場所・種類・重さ・根拠必須）で検証する。
 */
export function validateBatchOutput(
  batchId: string,
  rawOutput: unknown,
  maxFindings: number = DEFAULT_MAX_FINDINGS_PER_BATCH,
): BatchValidationResult {
  const violations: ContractViolation[] = [];
  if (!isPlainObject(rawOutput) || !Array.isArray(rawOutput["findings"])) {
    violations.push({
      code: "INVALID_OUTPUT_FORMAT",
      message: "出力は findings 配列を持つオブジェクトである必要があります",
      batchId,
    });
    return {
      valid: false,
      batchId,
      findings: [],
      rawCount: 0,
      violations,
    };
  }
  const rawFindings = rawOutput["findings"];
  if (rawFindings.length > maxFindings) {
    violations.push({
      code: "TOO_MANY_FINDINGS",
      message: `指摘件数が上限(${maxFindings}件)を超えています: ${rawFindings.length}件`,
      batchId,
    });
  }
  const normalizedFindings: ReviewFinding[] = [];
  for (let i = 0; i < rawFindings.length; i += 1) {
    const item = rawFindings[i];
    if (!isPlainObject(item)) {
      violations.push({
        code: "INVALID_FINDING_ITEM",
        message: `指摘[${i}]はオブジェクトである必要があります`,
        batchId,
        findingIndex: i,
      });
      continue;
    }
    let itemValid = true;
    const locRaw = item["location"];
    let normalizedLocation: FindingLocation | null = null;
    if (!isPlainObject(locRaw)) {
      violations.push({
        code: "MISSING_LOCATION",
        message: `指摘[${i}]に有効な場所(location)がありません`,
        batchId,
        findingIndex: i,
      });
      itemValid = false;
    } else {
      const startLine = locRaw["startLine"];
      const endLine = locRaw["endLine"];
      const fileRaw = locRaw["file"];
      const symbolRaw = locRaw["symbol"];
      if (
        typeof startLine !== "number" ||
        !Number.isInteger(startLine) ||
        startLine < 1 ||
        typeof endLine !== "number" ||
        !Number.isInteger(endLine) ||
        endLine < 1
      ) {
        violations.push({
          code: "MISSING_LOCATION",
          message: `指摘[${i}]の startLine / endLine は1以上の整数である必要があります`,
          batchId,
          findingIndex: i,
        });
        itemValid = false;
      } else if (endLine < startLine) {
        violations.push({
          code: "INVALID_LOCATION_RANGE",
          message: `指摘[${i}]の endLine(${endLine}) が startLine(${startLine}) より小さいです`,
          batchId,
          findingIndex: i,
        });
        itemValid = false;
      } else if (
        fileRaw !== undefined &&
        (typeof fileRaw !== "string" || fileRaw.trim().length === 0)
      ) {
        violations.push({
          code: "MISSING_LOCATION",
          message: `指摘[${i}]の location.file が空または不正です`,
          batchId,
          findingIndex: i,
        });
        itemValid = false;
      } else if (
        symbolRaw !== undefined &&
        (typeof symbolRaw !== "string" || symbolRaw.trim().length === 0)
      ) {
        violations.push({
          code: "MISSING_LOCATION",
          message: `指摘[${i}]の location.symbol が空または不正です`,
          batchId,
          findingIndex: i,
        });
        itemValid = false;
      } else {
        normalizedLocation = { startLine, endLine };
        if (typeof fileRaw === "string") {
          normalizedLocation.file = fileRaw.trim();
        }
        if (typeof symbolRaw === "string") {
          normalizedLocation.symbol = symbolRaw.trim();
        }
      }
    }
    const kindRaw = item["kind"];
    let normalizedKind = "";
    if (typeof kindRaw !== "string" || kindRaw.trim().length === 0) {
      violations.push({
        code: "MISSING_KIND",
        message: `指摘[${i}]に種類(kind)がありません`,
        batchId,
        findingIndex: i,
      });
      itemValid = false;
    } else {
      normalizedKind = kindRaw.trim();
    }
    const severityRaw = item["severity"];
    let normalizedSeverity: FindingSeverity | null = null;
    if (typeof severityRaw !== "string" || !isFindingSeverity(severityRaw)) {
      violations.push({
        code: "INVALID_SEVERITY",
        message: `指摘[${i}]の重さ(severity)は critical / high / medium / low のいずれかである必要があります`,
        batchId,
        findingIndex: i,
      });
      itemValid = false;
    } else {
      normalizedSeverity = severityRaw;
    }
    const evidenceRaw = item["evidence"];
    let normalizedEvidence = "";
    if (typeof evidenceRaw !== "string" || evidenceRaw.trim().length === 0) {
      violations.push({
        code: "MISSING_EVIDENCE",
        message: `指摘[${i}]に根拠(evidence)がありません`,
        batchId,
        findingIndex: i,
      });
      itemValid = false;
    } else {
      normalizedEvidence = evidenceRaw.trim();
    }
    const messageRaw = item["message"];
    if (
      itemValid &&
      normalizedLocation !== null &&
      normalizedSeverity !== null
    ) {
      const finding: ReviewFinding = {
        location: normalizedLocation,
        kind: normalizedKind,
        severity: normalizedSeverity,
        evidence: normalizedEvidence,
      };
      if (typeof messageRaw === "string" && messageRaw.trim().length > 0) {
        finding.message = messageRaw.trim();
      }
      normalizedFindings.push(finding);
    }
  }
  const valid = violations.length === 0;
  return {
    valid,
    batchId,
    findings: valid ? normalizedFindings : [],
    rawCount: rawFindings.length,
    violations,
  };
}
function buildFindingDedupKey(finding: ReviewFinding): string {
  const file = (finding.location.file ?? "").trim();
  const kind = finding.kind.trim().toLowerCase();
  return `${file}\u0000${finding.location.startLine}\u0000${finding.location.endLine}\u0000${kind}`;
}
interface DedupCandidate {
  finding: ReviewFinding;
  winnerBatchId: string;
  winnerIndex: number;
  sourceBatchIds: Set<string>;
  mergedCount: number;
}
function shouldReplaceCandidate(
  current: DedupCandidate,
  incoming: ReviewFinding,
  incomingBatchId: string,
  incomingIndex: number,
): boolean {
  const rankDiff =
    SEVERITY_RANK[incoming.severity] - SEVERITY_RANK[current.finding.severity];
  if (rankDiff !== 0) return rankDiff > 0;
  const evidenceLenDiff =
    incoming.evidence.trim().length - current.finding.evidence.trim().length;
  if (evidenceLenDiff !== 0) return evidenceLenDiff > 0;
  const batchDiff = compareStrings(incomingBatchId, current.winnerBatchId);
  if (batchDiff !== 0) return batchDiff < 0;
  return incomingIndex < current.winnerIndex;
}
/**
 * 複数回の指摘を「同じ場所・同じ種類」で重複除去（重い方を残す）し、
 * 重さ順（降順）→ 行番号順（昇順）に決定論的に並べて結合する。
 */
export function mergeFindings(
  batchInputs: readonly BatchFindingsInput[],
): MergeResult {
  const dedupMap = new Map<string, DedupCandidate>();
  let totalReceivedCount = 0;
  let deduplicatedCount = 0;
  for (const batch of batchInputs) {
    for (let i = 0; i < batch.findings.length; i += 1) {
      const finding = batch.findings[i];
      if (!finding) continue;
      totalReceivedCount += 1;
      const key = buildFindingDedupKey(finding);
      const existing = dedupMap.get(key);
      if (!existing) {
        dedupMap.set(key, {
          finding,
          winnerBatchId: batch.batchId,
          winnerIndex: i,
          sourceBatchIds: new Set([batch.batchId]),
          mergedCount: 1,
        });
      } else {
        deduplicatedCount += 1;
        existing.sourceBatchIds.add(batch.batchId);
        existing.mergedCount += 1;
        if (shouldReplaceCandidate(existing, finding, batch.batchId, i)) {
          existing.finding = finding;
          existing.winnerBatchId = batch.batchId;
          existing.winnerIndex = i;
        }
      }
    }
  }
  const merged: MergedFinding[] = Array.from(dedupMap.values()).map((entry) => ({
    ...entry.finding,
    sourceBatchIds: Array.from(entry.sourceBatchIds).sort(compareStrings),
    mergedCount: entry.mergedCount,
  }));
  merged.sort((a, b) => {
    const rankDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    if (rankDiff !== 0) return rankDiff;
    const startDiff = a.location.startLine - b.location.startLine;
    if (startDiff !== 0) return startDiff;
    const endDiff = a.location.endLine - b.location.endLine;
    if (endDiff !== 0) return endDiff;
    const kindDiff = compareStrings(
      a.kind.trim().toLowerCase(),
      b.kind.trim().toLowerCase(),
    );
    if (kindDiff !== 0) return kindDiff;
    const fileDiff = compareStrings(
      a.location.file ?? "",
      b.location.file ?? "",
    );
    if (fileDiff !== 0) return fileDiff;
    return compareStrings(a.sourceBatchIds[0] ?? "", b.sourceBatchIds[0] ?? "");
  });
  return {
    findings: merged,
    totalReceivedCount,
    deduplicatedCount,
    finalCount: merged.length,
  };
}
/**
 * 分割計画と各回の実行結果を統合する。
 * 失敗・結果欠落・契約違反・予算超過の断片はすべて unreviewedRanges に明示する。
 */
export function aggregateReviewResults(
  plan: SplitReviewPlan,
  outcomes: readonly BatchExecutionOutcome[],
): AggregatedReviewResult {
  const planBatchIds = new Set(plan.batches.map((b) => b.id));
  const outcomeMap = new Map<string, BatchExecutionOutcome>();
  const unknownBatchIds: string[] = [];
  const duplicateBatchIds: string[] = [];
  for (const outcome of outcomes) {
    if (!planBatchIds.has(outcome.batchId)) {
      unknownBatchIds.push(outcome.batchId);
      continue;
    }
    if (outcomeMap.has(outcome.batchId)) {
      duplicateBatchIds.push(outcome.batchId);
      continue;
    }
    outcomeMap.set(outcome.batchId, outcome);
  }
  const succeededBatchIds: string[] = [];
  const failedBatches: FailedBatchRecord[] = [];
  const validBatchFindings: BatchFindingsInput[] = [];
  const unreviewedRanges: UnreviewedRange[] = [];
  for (const rejected of plan.rejectedChunks) {
    unreviewedRanges.push({
      batchId: null,
      chunkId: rejected.chunk.id,
      name: rejected.chunk.name,
      startLine: rejected.chunk.startLine,
      endLine: rejected.chunk.endLine,
      reasonCode: rejected.reasonCode,
      detail: rejected.detail,
    });
  }
  for (const batch of plan.batches) {
    const outcome = outcomeMap.get(batch.id);
    if (!outcome) {
      const detail = `バッチ ${batch.id} の実行結果が渡されていません`;
      failedBatches.push({
        batchId: batch.id,
        errorCode: "MISSING_BATCH_RESULT",
        errorMessage: detail,
      });
      for (const chunk of batch.chunks) {
        unreviewedRanges.push({
          batchId: batch.id,
          chunkId: chunk.id,
          name: chunk.name,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          reasonCode: "MISSING_BATCH_RESULT",
          detail,
        });
      }
      continue;
    }
    if (outcome.status === "failed") {
      failedBatches.push({
        batchId: batch.id,
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      });
      for (const chunk of batch.chunks) {
        unreviewedRanges.push({
          batchId: batch.id,
          chunkId: chunk.id,
          name: chunk.name,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          reasonCode: outcome.errorCode,
          detail: outcome.errorMessage,
        });
      }
      continue;
    }
    const validation = validateBatchOutput(
      batch.id,
      outcome.output,
      plan.config.maxFindingsPerBatch,
    );
    if (!validation.valid) {
      const detail = `バッチ ${batch.id} の出力が契約違反です(${validation.violations.length}件)`;
      failedBatches.push({
        batchId: batch.id,
        errorCode: "CONTRACT_VIOLATION",
        errorMessage: detail,
        violations: validation.violations,
      });
      for (const chunk of batch.chunks) {
        unreviewedRanges.push({
          batchId: batch.id,
          chunkId: chunk.id,
          name: chunk.name,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          reasonCode: "CONTRACT_VIOLATION",
          detail,
        });
      }
      continue;
    }
    succeededBatchIds.push(batch.id);
    validBatchFindings.push({
      batchId: batch.id,
      findings: validation.findings,
    });
  }
  unreviewedRanges.sort((a, b) => {
    const startDiff = a.startLine - b.startLine;
    if (startDiff !== 0) return startDiff;
    const endDiff = a.endLine - b.endLine;
    if (endDiff !== 0) return endDiff;
    return compareStrings(a.chunkId, b.chunkId);
  });
  const merged = mergeFindings(validBatchFindings);
  let status: BatchStatus;
  if (
    plan.errors.length === 0 &&
    failedBatches.length === 0 &&
    plan.rejectedChunks.length === 0 &&
    plan.chunks.length > 0 &&
    succeededBatchIds.length === plan.batches.length &&
    unknownBatchIds.length === 0 &&
    duplicateBatchIds.length === 0
  ) {
    status = "complete";
  } else if (succeededBatchIds.length > 0) {
    status = "partial";
  } else {
    status = "failed";
  }
  const totalChunkCount = plan.chunks.length;
  const reviewedChunkCount = Math.max(0, totalChunkCount - unreviewedRanges.length);
  return {
    status,
    findings: merged.findings,
    totalReceivedCount: merged.totalReceivedCount,
    deduplicatedCount: merged.deduplicatedCount,
    finalCount: merged.finalCount,
    succeededBatchIds,
    failedBatches,
    unreviewedRanges,
    totalChunkCount,
    reviewedChunkCount,
    unknownBatchIds: unknownBatchIds.sort(compareStrings),
    duplicateBatchIds: duplicateBatchIds.sort(compareStrings),
    planErrors: plan.errors,
  };
}
