/**
 * Deterministic sanity gate for generated code blocks (shadow
 * prototype, 2026-12-23 code level-up lane).
 *
 * Measurement on 24 unseen synthetic answers showed the existing
 * deterministic layer (fence extraction + equivalence-target
 * classification) detects none of the mechanical failure types a
 * generated answer can carry: unclosed fences, empty blocks,
 * leftover placeholders, and bracket imbalance from truncation.
 * Those failures are silent — the answer looks complete while the
 * code cannot run. This module detects exactly those types with
 * no model call, so it can run in shadow (record only) before any
 * enforcement decision. It deliberately does NOT judge semantics:
 * undefined variables, wrong logic, and equivalence drops remain
 * the cross-route verifier's job.
 *
 * Fail-open posture: this module only reports findings. Wiring,
 * regeneration, and user-facing wording are separate decisions.
 */

export type OriginCodeBlockSanityFindingKind =
  | "unclosed-fence"
  | "empty-block"
  | "placeholder-left"
  | "bracket-imbalance"
  | "truncated-tail";

export interface OriginCodeBlockSanityFinding {
  kind: OriginCodeBlockSanityFindingKind;
  /** 0-based block index, or null for whole-answer findings. */
  blockIndex: number | null;
}

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /\bTODO\b/i,
  /\bFIXME\b/i,
  /実装してください|ここに実装|後で実装|省略します|（省略）|\(省略\)/,
  /^\s*\.\.\.\s*$/m,
  /your[_-]?code[_-]?here/i,
];

/**
 * Counts bracket balance while skipping string literals and
 * line comments, so brackets inside text do not false-positive.
 * Template literals are treated as strings (interpolation braces
 * inside them are balanced by construction in valid code, and a
 * truncated template still surfaces via the unclosed string).
 */
function bracketImbalance(code: string): boolean {
  const stack: string[] = [];
  const pairs: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
  let quote: string | null = null;
  let escaped = false;
  for (let i = 0; i < code.length; i += 1) {
    const ch = code[i];
    if (quote !== null) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      const end = code.indexOf("\n", i);
      i = end === -1 ? code.length : end;
      continue;
    }
    if (ch === "#") {
      const end = code.indexOf("\n", i);
      i = end === -1 ? code.length : end;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") {
      stack.push(ch);
    } else if (ch === ")" || ch === "]" || ch === "}") {
      if (stack.pop() !== pairs[ch]) return true;
    }
  }
  return stack.length > 0 || quote !== null;
}

/** Last meaningful line ends mid-expression: a truncation smell. */
function truncatedTail(code: string): boolean {
  const lines = code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length === 0) return false;
  const last = lines[lines.length - 1];
  return /(?:[+\-*/%=<>!&|?:,.(]|\b(?:return|const|let|var|if|for|while|await|new|typeof))$/.test(
    last,
  );
}

export function inspectOriginCodeBlockSanity(answerText: string): {
  findings: OriginCodeBlockSanityFinding[];
  blockCount: number;
} {
  const findings: OriginCodeBlockSanityFinding[] = [];
  const fenceCount = (answerText.match(/^```/gm) ?? []).length;
  if (fenceCount % 2 === 1) {
    findings.push({ kind: "unclosed-fence", blockIndex: null });
  }
  const blocks: string[] = [];
  for (const match of answerText.matchAll(/```[^\n]*\n?([\s\S]*?)```/g)) {
    blocks.push(match[1]);
  }
  blocks.forEach((block, blockIndex) => {
    if (block.trim().length === 0) {
      findings.push({ kind: "empty-block", blockIndex });
      return;
    }
    if (PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(block))) {
      findings.push({ kind: "placeholder-left", blockIndex });
    }
    if (bracketImbalance(block)) {
      findings.push({ kind: "bracket-imbalance", blockIndex });
    } else if (truncatedTail(block)) {
      findings.push({ kind: "truncated-tail", blockIndex });
    }
  });
  return { findings, blockCount: blocks.length };
}

/** Shadow wiring (2026-12-23): default OFF, ?codeGate=preview only. */
export function resolveCodeGateShadow(search: string): boolean {
  return new URLSearchParams(search).get("codeGate") === "preview";
}

export const CODE_GATE_SHADOW_STORAGE_KEY = "origin-code-gate-shadow-v1";

/**
 * Records counts only (never answer content) on-device when the
 * shadow flag is on. Fail-safe: storage errors are swallowed so
 * observation can never break delivery.
 */
export function recordCodeGateShadow(
  answerText: string,
  search: string,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): { recorded: boolean; findingKinds: OriginCodeBlockSanityFindingKind[] } {
  if (!resolveCodeGateShadow(search) || storage === null) {
    return { recorded: false, findingKinds: [] };
  }
  const { findings, blockCount } = inspectOriginCodeBlockSanity(answerText);
  const findingKinds = findings.map((finding) => finding.kind);
  try {
    const raw = storage.getItem(CODE_GATE_SHADOW_STORAGE_KEY);
    const prior = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    const next: Record<string, number> = { ...prior };
    next.answers = (next.answers ?? 0) + 1;
    next.blocks = (next.blocks ?? 0) + blockCount;
    for (const kind of findingKinds) next[kind] = (next[kind] ?? 0) + 1;
    storage.setItem(CODE_GATE_SHADOW_STORAGE_KEY, JSON.stringify(next));
    return { recorded: true, findingKinds };
  } catch {
    return { recorded: false, findingKinds };
  }
}
