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

describe("code gate third unseen set (2026-12-23 night)", () => {
  // Measured before the fix: 8/15 clean answers false-flagged and
  // an unclosed block comment missed. None copied from prior sets.
  const clean = [
    "```ts\n/* (未閉鎖の説明 */\nconst a = 1;\n```",
    "```ts\nconst re = /\\(/;\n```",
    "```ts\nconst re = /}/;\n```",
    "```bash\ncase \"$x\" in\n  a) echo A ;;\n  *) echo other ;;\nesac\n```",
    "```bash\ncase \"$x\" in\n  (a|b) echo AB ;;\nesac\n```",
    "```python\ns = '''(未閉鎖'''\nprint(s)\n```",
    "```ts\nconst label = \"TODOリスト\";\n```",
    "````md\n```ts\nconst a = 1;\n```\n````",
    "~~~ts\nconst a = 1;\n~~~",
    "```html\n<!-- ( -->\n<p>hi</p>\n```",
    "```css\n#main { color: red; }\n```",
    "```python\nx = 10 // 3\nprint(x)\n```",
    "```ts\nconst a = x / 2; const b = (a + 1);\n```",
    "```tsx\nexport const A = () => (\n  <div>{1 + 2}</div>\n);\n```",
  ];
  const defective: { answer: string; kind: string }[] = [
    { answer: "```ts\n/* 説明\nconst a = 1;\n```", kind: "bracket-imbalance" },
    { answer: "```ts\nfunction f() { doThing(...); }\n```", kind: "placeholder-left" },
    { answer: "~~~ts\nconst a = {\n~~~", kind: "bracket-imbalance" },
    { answer: "```ts\nconst a = 1;", kind: "unclosed-fence" },
    { answer: "```html\n<!-- 説明\n<p>hi</p>\n```", kind: "bracket-imbalance" },
  ];
  it("does not flag clean tricky answers", () => {
    for (const answer of clean) {
      expect(inspectOriginCodeBlockSanity(answer).findings, answer).toEqual([]);
    }
  });
  it("still detects defective answers with the expected kind", () => {
    for (const { answer, kind } of defective) {
      expect(
        inspectOriginCodeBlockSanity(answer).findings.some((f) => f.kind === kind),
        answer,
      ).toBe(true);
    }
  });
  it("counts a nested four-backtick block as one block", () => {
    expect(inspectOriginCodeBlockSanity("````md\n```ts\nconst a = 1;\n```\n````").blockCount).toBe(1);
  });
});

describe("code gate external-review boundary set (2026-12-24)", () => {
  // External review measured 39/47 everyday clean answers flagged
  // and commented-out omissions missed. Reproduced before the fix:
  // 32/39 clean flagged, 7/7 defects missed, shadow JSON corrupted.
  const clean = [
    // Language aliases must normalise to their comment/regex rules.
    "```typescript\n// (説明\nconst a = 1;\n```",
    "```typescript\n/* (説明 */\nconst a = 1;\n```",
    "```javascript\nconst re = /\\(/;\n```",
    "```golang\ns := `C:\\`\nfmt.Println(s)\n```",
    "```csharp\nvar s = @\"C:\\\";\n```",
    "```c++\n// (x\nint a = 1;\n```",
    "```c#\n// (x\nint a = 1;\n```",
    "```mts\nconst re = /}/;\n```",
    "```cts\nconst re = /}/;\n```",
    // TODO/FIXME are case-sensitive: identifiers are not leftovers.
    "```ts\ninterface Todo { id: number }\n```",
    "```css\n.todo-list { color: red; }\n```",
    "```ts\nconst t = Todo();\n```",
    // JSX text, fragments, self-closing and consecutive closers.
    "```tsx\nexport const A = () => <p>Don't worry</p>;\n```",
    "```tsx\nexport const A = () => <>\n  <p>hi</p>\n</>\n```",
    "```tsx\nexport const A = () => <img\n  src=\"x.png\"\n/>\n```",
    "```tsx\nexport function A() {\n  return <div><span>hi</span></div>\n}\n```",
    // Template interpolation stays code, literal text is masked.
    "```ts\nconst s = `合計 ${ { a: 1 }.a } 円`;\n```",
    "```ts\nconst s = `${'}'} ${`内側 ${1}`}`;\n```",
    // Shell expansions, paths, same-line case, quoted backslash.
    "```bash\necho ${#arr[@]}\n```",
    "```bash\necho $#\n```",
    "```bash\ncp a .\n```",
    "```bash\nmkdir -p dist/\n```",
    "```bash\ncase \"$x\" in a) echo A;; b) echo B;; esac\n```",
    "```bash\ncase \"$x\" in\n  a) echo A ;;\n  b|c) echo BC ;;\nesac\n```",
    "```bash\necho 'C:\\'\n```",
    // SQL comments and non-backslash strings.
    "```sql\n-- (説明\nSELECT 1;\n```",
    "```sql\n/* (説明 */\nSELECT 'C:\\';\n```",
    // Rust lifetimes and raw strings.
    "```rust\nfn f<'a>(x: &'a str) -> &'a str { x }\n```",
    "```rust\nlet s = r#\"}\"#;\n```",
    // Go/PowerShell/C# trailing-backslash strings.
    "```go\ns := `C:\\`\n```",
    "```powershell\n$s = \"C:\\\"\n```",
    "```cs\nvar s = @\"C:\\\";\n```",
    // Python stub idioms and bare return.
    "```python\nfrom typing import Protocol\nclass P(Protocol):\n    def f(self) -> int: ...\n```",
    "```python\ndef f():\n    return\n```",
    "```ts\nlet i = 0;\ni++\n```",
    // Non-code blocks: content brackets/TODO are not defects.
    "```diff\n- const a = {\n+ const a = 1;\n```",
    "```text\nTODO: (未閉鎖の説明\n```",
    "```md\n# TODO リスト (説明\n```",
    "```log\nERROR (timeout TODO\n```",
    "```mermaid\ngraph TD\n  A[TODO (x] --> B\n```",
  ];
  const defective: { answer: string; kind: string }[] = [
    { answer: "```typescript\n/* 説明\nconst a = 1;\n```", kind: "bracket-imbalance" },
    { answer: "```javascript\n/* 説明\nconst a = 1;\n```", kind: "bracket-imbalance" },
    { answer: "```sql\n/* 説明\nSELECT 1;\n```", kind: "bracket-imbalance" },
    { answer: "```ts\nfunction f() {\n  // ...\n}\n```", kind: "placeholder-left" },
    { answer: "```python\ndef f():\n    # ...\n    pass\n```", kind: "placeholder-left" },
    { answer: "```ts\n// ... existing code ...\nconst a = 1;\n```", kind: "placeholder-left" },
    { answer: "```ts\n// 省略\nconst a = 1;\n```", kind: "placeholder-left" },
  ];
  it("does not flag everyday clean answers", () => {
    for (const answer of clean) {
      expect(inspectOriginCodeBlockSanity(answer).findings, answer).toEqual([]);
    }
  });
  it("detects unclosed comments and commented-out omissions", () => {
    for (const { answer, kind } of defective) {
      expect(
        inspectOriginCodeBlockSanity(answer).findings.some((f) => f.kind === kind),
        answer,
      ).toBe(true);
    }
  });
  it("recovers from corrupted shadow JSON instead of concatenating", () => {
    for (const raw of ["null", "[]", '"hi"', '{"answers":"1"}', '{"answers":1e999}']) {
      const store = new Map<string, string>([["origin-code-gate-shadow-v1", raw]]);
      const storage = {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v); },
      };
      const result = recordCodeGateShadow(
        "```ts\nconst a = 1;\n```",
        "?codeGate=preview",
        storage,
      );
      expect(result.recorded, raw).toBe(true);
      expect(JSON.parse(store.get("origin-code-gate-shadow-v1") as string), raw)
        .toEqual({ answers: 1, blocks: 1 });
    }
  });
});
