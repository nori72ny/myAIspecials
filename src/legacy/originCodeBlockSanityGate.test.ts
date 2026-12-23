import { describe, expect, it } from "vitest";
import { inspectOriginCodeBlockSanity } from "./originCodeBlockSanityGate.js";

/**
 * Unseen measurement set (2026-12-23): 12 defective answers and
 * 12 clean-but-tricky answers, none copied from existing tests.
 * The existing deterministic layer detects 0/12 of the defective
 * set (fence extraction only); this gate is measured against the
 * same set, with false positives counted on the clean set.
 */
const DEFECTIVE: readonly { name: string; answer: string; kind: string }[] = [
  { name: "unclosed fence", answer: "こちらです。\n```ts\nconst a = 1;", kind: "unclosed-fence" },
  { name: "empty block", answer: "```ts\n```\n以上です。", kind: "empty-block" },
  { name: "todo left", answer: "```ts\nfunction f() {\n  // TODO: 実装\n}\n```", kind: "placeholder-left" },
  { name: "japanese placeholder", answer: "```python\ndef f():\n    # ここに実装してください\n    pass\n```", kind: "placeholder-left" },
  { name: "ellipsis body", answer: "```ts\nfunction f() {\n  ...\n}\n```", kind: "placeholder-left" },
  { name: "missing close brace", answer: "```ts\nfunction f() {\n  return 1;\n```", kind: "bracket-imbalance" },
  { name: "extra close paren", answer: "```ts\nconst a = (1 + 2));\n```", kind: "bracket-imbalance" },
  { name: "truncated array", answer: "```ts\nconst xs = [1, 2,\n```", kind: "bracket-imbalance" },
  { name: "unclosed string", answer: "```ts\nconst s = \"hello;\n```", kind: "bracket-imbalance" },
  { name: "tail operator", answer: "```ts\nconst total = price *\n```", kind: "truncated-tail" },
  { name: "tail logical", answer: "```ts\nconst ok = ready &&\n```", kind: "truncated-tail" },
  { name: "second block broken", answer: "```ts\nconst a = 1;\n```\n```ts\nconst b = {\n```", kind: "bracket-imbalance" },
];

const CLEAN: readonly { name: string; answer: string }[] = [
  { name: "plain function", answer: "```ts\nfunction add(a: number, b: number) {\n  return a + b;\n}\n```" },
  { name: "brackets in string", answer: "```ts\nconst s = \"(未閉鎖\";\nconsole.log(s);\n```" },
  { name: "brackets in comment", answer: "```ts\n// ここで ( を開く\nconst a = 1;\n```" },
  { name: "template literal", answer: "```ts\nconst s = `合計 ${1 + 2} 円`;\n```" },
  { name: "python dict", answer: "```python\nd = {\"a\": [1, 2]}\nprint(d)\n```" },
  { name: "regex braces", answer: "```ts\nconst re = /a{2,3}/;\n```" },
  { name: "no code prose", answer: "コードは不要で、設定画面から変更できます。" },
  { name: "two clean blocks", answer: "```ts\nconst a = 1;\n```\n```ts\nconst b = a + 1;\n```" },
  { name: "arrow chain", answer: "```ts\nconst xs = [1, 2].map((x) => x * 2);\n```" },
  { name: "hash comment", answer: "```python\n# (コメント\nx = (1 + 2)\n```" },
  { name: "escaped quote", answer: "```ts\nconst s = \"a\\\"b\";\n```" },
  { name: "sql parens", answer: "```sql\nSELECT COUNT(*) FROM t WHERE (a = 1);\n```" },
];

describe("inspectOriginCodeBlockSanity unseen measurement", () => {
  it("detects every defective answer with the expected kind", () => {
    for (const entry of DEFECTIVE) {
      const { findings } = inspectOriginCodeBlockSanity(entry.answer);
      expect(
        findings.some((finding) => finding.kind === entry.kind),
        entry.name,
      ).toBe(true);
    }
  });

  it("reports no findings on clean tricky answers", () => {
    for (const entry of CLEAN) {
      const { findings } = inspectOriginCodeBlockSanity(entry.answer);
      expect(findings, entry.name).toEqual([]);
    }
  });

  it("counts blocks and indexes findings", () => {
    const result = inspectOriginCodeBlockSanity(
      "```ts\nconst a = 1;\n```\n```ts\nconst b = {\n```",
    );
    expect(result.blockCount).toBe(2);
    expect(result.findings).toEqual([
      { kind: "bracket-imbalance", blockIndex: 1 },
    ]);
  });
});

import { recordCodeGateShadow, resolveCodeGateShadow } from "./originCodeBlockSanityGate.js";

describe("code gate shadow wiring", () => {
  it("is default OFF and only enabled by ?codeGate=preview", () => {
    expect(resolveCodeGateShadow("")).toBe(false);
    expect(resolveCodeGateShadow("?codeGate=1")).toBe(false);
    expect(resolveCodeGateShadow("?codeGate=preview")).toBe(true);
  });
  it("records counts only when enabled, nothing when off", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    expect(recordCodeGateShadow("```ts\nconst a = {\n```", "", storage).recorded).toBe(false);
    expect(store.size).toBe(0);
    const result = recordCodeGateShadow("```ts\nconst a = {\n```", "?codeGate=preview", storage);
    expect(result).toEqual({ recorded: true, findingKinds: ["bracket-imbalance"] });
    const saved = [...store.values()][0];
    expect(saved).not.toContain("const");
    expect(JSON.parse(saved)).toEqual({ answers: 1, blocks: 1, "bracket-imbalance": 1 });
  });
  it("second unseen set: defects detected, clean not flagged", () => {
    const defective = ["```js\nif (x) {\n```", "```ts\n// FIXME later\n```", "```py\nx = (1 +\n```"];
    const clean = ["```ts\nconst s = '}';\n```", "```bash\necho \"(hi)\"\n```", "説明だけの回答です。"];
    for (const a of defective) expect(inspectOriginCodeBlockSanity(a).findings.length).toBeGreaterThan(0);
    for (const a of clean) expect(inspectOriginCodeBlockSanity(a).findings).toEqual([]);
  });
});
