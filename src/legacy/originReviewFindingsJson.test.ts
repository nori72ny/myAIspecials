import { describe, expect, it } from "vitest";
import {
  ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION,
  isOriginReviewFindingsJsonInstruction,
  isOriginReviewFindingsPlainTextFallback,
  parseOriginReviewFindingsJson,
  parseOriginReviewFindingsJsonWithDiagnostic,
  renderOriginReviewFindings,
  renderOriginReviewFindingsPlainTextFallback,
} from "./originReviewFindingsJson.js";

const payload = {
  conclusion: "SQLインジェクションがあります。",
  findings: [
    {
      severity: "low",
      location: "2行目",
      title: "軽微な点",
      mechanism: "仕組み",
      fix: "対処",
    },
    {
      severity: "critical",
      location: "1行目",
      title: "文字列連結",
      mechanism: "' OR '1'='1 で全件返ります。",
      fix: "? プレースホルダを使います。",
    },
  ],
  improvedCode: "conn.execute('SELECT * FROM t WHERE name = ?', (name,))",
  equivalence: "同じ行が返ります。",
  boundary: "該当なしでは空です。",
  verificationCheck: "assert run() == []",
  selfReport: null,
};

describe("originReviewFindingsJson", () => {
  it("instruction is minimal, JSON-only, max five findings", () => {
    expect(isOriginReviewFindingsJsonInstruction(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION)).toBe(true);
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION).toContain("At most 5 findings");
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION).toContain("First character must be {");
    // Far below the previous dense rulebook (~3,300 chars).
    expect(ORIGIN_REVIEW_FINDINGS_JSON_INSTRUCTION.length).toBeLessThan(2_600);
  });

  it("parses and renders five sections with unexecuted disclosure", () => {
    const parsed = parseOriginReviewFindingsJson(JSON.stringify(payload));
    expect(parsed).not.toBeNull();
    const rendered = renderOriginReviewFindings(parsed!);
    for (const heading of ["## 結論", "## 理由", "## 改善コード", "## 結果の同等性と境界条件", "## 未実行の開示"]) {
      expect(rendered).toContain(heading);
    }
    expect(rendered).toContain("このコードは実行して確認していません。");
    // Severity order: critical before low regardless of model order.
    expect(rendered.indexOf("文字列連結")).toBeLessThan(rendered.indexOf("軽微な点"));
  });

  it("partially adopts contract violations instead of rejecting the whole payload", () => {
    // Sixth finding dropped, first five kept.
    const six = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: Array.from({ length: 6 }, (_, i) => ({ ...payload.findings[0], title: `t${i}` })),
    }));
    expect(six?.findings).toHaveLength(5);
    // Invalid severity becomes medium.
    const badSeverity = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: [{ ...payload.findings[0], severity: "fatal" }],
    }));
    expect(badSeverity?.findings[0].severity).toBe("medium");
    // Invalid selfReport becomes null; the rest survives.
    const badSelfReport = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      selfReport: { inputCount: 1 },
    }));
    expect(badSelfReport?.selfReport).toBeNull();
    expect(badSelfReport?.conclusion).toBe(payload.conclusion);
    // Over-cap fields truncate to the cap.
    const overCap = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      conclusion: "x".repeat(321),
      equivalence: "y".repeat(900),
      findings: [{ ...payload.findings[0], mechanism: "z".repeat(600) }],
    }));
    expect(overCap?.conclusion).toHaveLength(320);
    expect(overCap?.equivalence).toHaveLength(800);
    expect(overCap?.findings[0].mechanism).toHaveLength(480);
    // Missing optional fields default to empty; missing findings to [].
    const sparse = parseOriginReviewFindingsJson(JSON.stringify({ conclusion: "結論のみ。" }));
    expect(sparse).toMatchObject({ findings: [], improvedCode: "", equivalence: "", boundary: "", verificationCheck: "", selfReport: null });
  });

  it("rejects only empty / not-json / schema with reason code and body length", () => {
    expect(parseOriginReviewFindingsJsonWithDiagnostic("   "))
      .toEqual({ payload: null, rejectReason: "empty", bodyChars: 0 });
    const prose = parseOriginReviewFindingsJsonWithDiagnostic("結論です。");
    expect(prose.payload).toBeNull();
    expect(prose.rejectReason).toBe("not-json");
    expect(prose.bodyChars).toBe("結論です。".length);
    expect(parseOriginReviewFindingsJsonWithDiagnostic("{broken").rejectReason).toBe("not-json");
    const noConclusion = parseOriginReviewFindingsJsonWithDiagnostic(JSON.stringify({ findings: [] }));
    expect(noConclusion.payload).toBeNull();
    expect(noConclusion.rejectReason).toBe("schema");
    expect(noConclusion.rejectDetail).toBe("conclusion-missing");
    expect(parseOriginReviewFindingsJsonWithDiagnostic(JSON.stringify({ conclusion: "  ", findings: [] })).rejectDetail)
      .toBe("conclusion-empty");
    expect(parseOriginReviewFindingsJsonWithDiagnostic(JSON.stringify({ conclusion: 42, findings: [] })).rejectDetail)
      .toBe("conclusion-non-string");
    expect(parseOriginReviewFindingsJsonWithDiagnostic(`{broken ${"あ".repeat(400)}`).rejectDetail)
      .toBe("broken-json");
    expect(noConclusion.bodyChars).toBeGreaterThan(0);
    expect(parseOriginReviewFindingsJson("結論です。")).toBeNull();
  });

  it("plain-text fallback predicate: prose only, never broken/schema/refusal/empty (2027-01-01)", () => {
    const plain = [
      "2です。",
      "問題は見つかりませんでした。",
      "このコードは入力をそのまま連結しています。".repeat(20),
      "集合 {1, 2} が答えです。",
    ];
    for (const body of plain) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      )).toBe(true);
    }
    const rejecting = [
      "",
      "   ",
      "{broken",
      "[broken",
      '結果です {"conclusion": "x", "findings": [',
      'エラーが発生します {"conclusion": ',
      JSON.stringify({ findings: [] }),
      JSON.stringify({ conclusion: "  ", findings: [] }),
      "申し訳ありませんが対応できません。",
      "I cannot review this code.",
    ];
    for (const body of rejecting) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      )).toBe(false);
    }
    expect(isOriginReviewFindingsPlainTextFallback(null)).toBe(false);
    expect(isOriginReviewFindingsPlainTextFallback(undefined)).toBe(false);
    // Shape before wording: broken JSON containing refusal wording
    // is broken-json, not prose-refusal.
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      'エラーが発生します {"conclusion": ',
    ).rejectDetail).toBe("broken-json");
  });


  it("Claude re-inspection: normal review prose is not a 502, broken JSON is not a success (2027-01-01)", () => {
    const adoptable = [
      // Bracket-opening prose and key mentions are ordinary answers.
      "[結論] 文字列連結によるSQLインジェクションがあります。入力がそのまま埋め込まれます。",
      "{1, 2} が答えです。",
      "[1, 2, 3] が答えです。",
      'JSONの "conclusion": は結論を入れるキーです。findingsには指摘の一覧を入れます。',
      // Error/refusal wording inside a substantive review is content.
      "エラーが発生する条件は、入力に引用符が含まれる場合です。文字列連結のため条件式を書き換えられます。対策はプレースホルダ化であり、入力検証だけでは不十分です。",
      "申し訳ありませんが、結論から述べます。文字列連結によるSQLインジェクションがあります。攻撃文字列で条件を書き換えられるため、プレースホルダ化が必要です。入力検証は補助にすぎません。",
      // A non-findings JSON example embedded in prose is an answer.
      '例えば {"a": 1} のような入力でも、文字列連結のままでは条件を書き換えられます。プレースホルダ化が必要です。',
    ];
    for (const body of adoptable) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(true);
    }
    const rejecting = [
      // Broken JSON after a preamble must not become a plain success.
      '結果です {"severity": "high", "title": "文字列連結", "mechanism": ',
      '結果です {conclusion: "結論", findings: [',
      "[{\"severity\": \"high\", \"title\": \"x\"",
      // Refusal/error-only bodies still reject for failover.
      "申し訳ありませんが対応できません。",
      "エラーが発生しました。再試行してください。",
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`,
    ];
    for (const body of rejecting) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(false);
    }
    // Structured review mentioning error wording rescues as prose and
    // is labelled unstructured with the unexecuted disclosure.
    const structured = [
      "## 結論", "エラーが発生する条件は引用符を含む入力です。文字列連結によるSQLインジェクションがあります。",
      "## 理由", "- 攻撃例で全件が返ります。", "- パラメータ化が必要です。",
      "## 境界条件", "該当なしの場合は空の結果が返ります。通常の名前では従来どおり一致する行だけが返ります。攻撃文字列が値として扱われるため条件の書き換えは起きず、通常入力の結果も変わりません。入力検証は補助であり、パラメータ化の代わりにはなりません。複数文の実行が必要な攻撃は単文実行の前提では成立せず、攻撃例の前提条件を分けて述べる必要があります。同等性はプレースホルダの型変換を前提に保たれ、空文字や該当なしの場合も従来と同じ結果が返ることを机上で確認しました。",
    ].join("\n");
    const rescued = parseOriginReviewFindingsJsonWithDiagnostic(structured);
    expect(rescued.rescued).toBe("structured-prose");
    const renderedRescued = renderOriginReviewFindings(rescued.payload!);
    expect(renderedRescued).toContain("構造化された指摘形式では取得できなかったため");
    expect(renderedRescued).toContain("未実行の開示");
    // Unstructured disclosure: long prose and review-cue prose are
    // labelled; a short plain answer is unchanged.
    expect(renderOriginReviewFindingsPlainTextFallback("あ".repeat(400), "prose-unstructured"))
      .toContain("指摘の件数・重要度は集計できません");
    expect(renderOriginReviewFindingsPlainTextFallback("結論です。", "no-object"))
      .toContain("構造化された指摘形式では取得できなかったため");
    expect(renderOriginReviewFindingsPlainTextFallback("2です。", "no-object")).toBe("2です。");
  });

  it("Claude re-inspection: findings do not silently vanish (2027-01-01)", () => {
    // Findings as prose / single object / Japanese severity survive.
    const proseFinding = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。", findings: "文字列連結によるSQLインジェクション",
    }));
    expect(proseFinding?.findings).toHaveLength(1);
    expect(proseFinding?.findings[0].title).toContain("SQLインジェクション");
    const singleObject = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。",
      findings: { severity: "重大", title: "文字列連結", mechanism: "仕組み", fix: "対処" },
    }));
    expect(singleObject?.findings).toHaveLength(1);
    expect(singleObject?.findings[0].severity).toBe("critical");
    const japanese = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。",
      findings: [{ severity: "高", title: "文字列連結", mechanism: "仕組み", fix: "対処" }],
    }));
    expect(japanese?.findings[0].severity).toBe("high");
    // Unrenderable / over-cap findings are counted and disclosed;
    // "no findings" is never claimed when some were dropped.
    const dropped = parseOriginReviewFindingsJsonWithDiagnostic(JSON.stringify({
      conclusion: "結論です。",
      findings: [{}, 42, { severity: "high", title: "文字列連結", mechanism: "仕組み", fix: "対処" }],
    }));
    expect(dropped.payload?.droppedFindingsCount).toBe(2);
    const renderedDropped = renderOriginReviewFindings(dropped.payload!);
    expect(renderedDropped).toContain("指摘2件を表示できていません");
    const allDropped = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。", findings: [{}],
    }));
    const renderedAllDropped = renderOriginReviewFindings(allDropped!);
    expect(renderedAllDropped).not.toContain("対象範囲に指摘はありません");
    expect(renderedAllDropped).toContain("指摘1件を表示できていません");
    // Truncated JSON adopted by completion discloses incompleteness.
    const truncated = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"SQLインジェクションがあります。","findings":[{"severity":"critical","title":"文字列連結","mechanism":"入力がそのまま埋め込まれます","fix":"プレースホルダ化"');
    expect(truncated.payload?.incompleteResponse).toBe(true);
    expect(renderOriginReviewFindings(truncated.payload!))
      .toContain("後続の指摘が欠けている可能性があります");
  });

  it("major3: ordinary answers are not 502 and JSON fragments do not erase the body (2027-01-02)", () => {
    const ordinary = [
      '{"answer": 2}',
      '{"name": "太郎", "age": 30}',
      '{name: "太郎"} です。',
      "{ x | x > 0 } が答えの集合です。",
      "{userName} を名前に置き換えて使います。",
      "申し訳ありませんが、その店は昨年閉店しました。",
      "申し訳ありませんが、東京の今日の天気は晴れです。",
      "エラーが発生しました。原因は入力値の上限超過で、上限は100件です。",
      "I cannot help with that, but the capital of Japan is Tokyo.",
      '["りんご", "みかん"]',
      '[{"name":"太郎"},{"name":"花子"}]',
      // Broken fragment explained inside substantive prose.
      '設定例 {"conclusion": } は無効なJSONです。理由は値が欠けているためで、正しくは文字列を入れる必要があります。',
    ];
    for (const body of ordinary) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(true);
    }
    // Valid fragment inside substantive prose: whole body preserved
    // via plain-text fallback, fragment not adopted alone.
    const withFragment = [
      '結論は問題なしです。詳細として、入力検証は十分で、境界条件でも同等性が保たれ、追加の対処は不要だと確認しました。 {"conclusion":"問題なし","findings":[]}',
      '例えば次の形式です。{"conclusion":"例の結論","findings":[]} この形式で書くと、結論と指摘が分かれて読みやすくなります。',
    ];
    for (const body of withFragment) {
      const result = parseOriginReviewFindingsJsonWithDiagnostic(body);
      expect(result.payload, body).toBeNull();
      expect(isOriginReviewFindingsPlainTextFallback(result), body).toBe(true);
    }
    // Short preamble/postscript extraction still adopts.
    const embedded = parseOriginReviewFindingsJsonWithDiagnostic(
      `確認しました。\n${JSON.stringify(payload)}\n以上です。`);
    expect(embedded.payload?.conclusion).toBe(payload.conclusion);
    // Multiple payload objects merge; none is erased.
    const merged = parseOriginReviewFindingsJson(
      '[{"conclusion":"一つ目","findings":[]},{"conclusion":"二つ目","findings":[]}]');
    expect(merged?.conclusion).toContain("一つ目");
    expect(merged?.conclusion).toContain("二つ目");
    // Unknown top-level string fields are preserved and rendered.
    const noted = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。", findings: [],
      note: "重要な補足がここにあります。境界条件の説明です。",
    }));
    expect(renderOriginReviewFindings(noted!)).toContain("重要な補足がここにあります");
    // Over-cap truncation is disclosed, not silent.
    const long = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "あ".repeat(400), findings: [],
    }));
    expect(long?.truncatedFields).toBe(true);
    expect(renderOriginReviewFindings(long!)).toContain("省略して表示しています");
    // Refusal-only / broken / findings-schema still reject.
    for (const body of [
      "申し訳ありませんが対応できません。",
      "エラーが発生しました。再試行してください。",
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`,
      "I cannot review this code.",
      "{broken",
      '結果です {"severity": "high", "title": "文字列連結", "mechanism": ',
      JSON.stringify({ findings: [] }),
      JSON.stringify({ conclusion: "  ", findings: [] }),
    ]) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(false);
    }
  });

  it("major3 re-fix: no length gates, generic keys alone are data, refusal templates only, none-like empty, severity picked up (2027-01-02)", () => {
    // 文字数判定廃止: short and over-6,000-char structured prose
    // both rescue; a short factual remainder after an apology is
    // an answer, and short surrounding prose is not erased.
    const shortStructured = "## 結論\n危険です。\n## 理由\n- 連結しています。\n- 対処が必要です。";
    expect(parseOriginReviewFindingsJsonWithDiagnostic(shortStructured).rescued)
      .toBe("structured-prose");
    const longStructured = `## 結論\n危険です。\n## 理由\n${"説明です。".repeat(1300)}`;
    expect(parseOriginReviewFindingsJsonWithDiagnostic(longStructured).rescued)
      .toBe("structured-prose");
    for (const body of [
      "申し訳ありませんが、閉店しました。",
      "申し訳ありませんが、はい。",
      "エラーが発生しました。原因は上限です。",
      '重要です。 {"conclusion":"問題なし","findings":[]} 以上、確認済みです。',
      '例 {"conclusion": } は無効です。',
    ]) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(true);
    }
    // items等単独でfindings扱いしない: generic keys alone are the
    // ordinary answer (plain fallback), never rendered findings and
    // never a schema 502. Corroborated generic keys still adopt.
    for (const body of [
      JSON.stringify({ items: [{ name: "りんご" }, { name: "みかん" }] }),
      JSON.stringify({ items: ["りんご", "みかん"] }),
      JSON.stringify({ results: [{ name: "a" }] }),
      JSON.stringify({ checks: ["a", "b"] }),
      JSON.stringify({ result: "2です" }),
      JSON.stringify({ summary: "要約です" }),
      JSON.stringify({ name: "太郎", description: "営業です" }),
    ]) {
      const result = parseOriginReviewFindingsJsonWithDiagnostic(body);
      expect(result.payload, body).toBeNull();
      expect(isOriginReviewFindingsPlainTextFallback(result), body).toBe(true);
    }
    const corroborated = parseOriginReviewFindingsJson(JSON.stringify({
      summary: "要約です。",
      items: [{ severity: "high", title: "文字列連結", mechanism: "仕組み" }],
    }));
    expect(corroborated?.conclusion).toBe("要約です。");
    expect(corroborated?.findings[0]?.severity).toBe("high");
    // 拒否/エラー定型のみ却下: template-only bodies reject in every
    // wording; any factual remainder adopts.
    for (const body of [
      "申し訳ございませんが、そのリクエストにはお応えできません。",
      "恐れ入りますが、対応いたしかねます。",
      "エラーが発生しました。しばらくしてから再度お試しください。",
      "Sorry, I can't help with that.",
      "An error occurred. Please try again later.",
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`,
    ]) {
      expect(isOriginReviewFindingsPlainTextFallback(
        parseOriginReviewFindingsJsonWithDiagnostic(body),
      ), body).toBe(false);
    }
    // なし/None空配列: none-like findings are zero findings, never
    // a finding titled なし/None and never a dropped count.
    for (const findings of ["なし", "特になし", "None", ["なし"], ["指摘はありません"], null] as const) {
      const parsed = parseOriginReviewFindingsJson(JSON.stringify({
        conclusion: "問題ありません。", findings,
      }));
      expect(parsed?.findings, JSON.stringify(findings)).toEqual([]);
      expect(parsed?.droppedFindingsCount).toBeUndefined();
      expect(renderOriginReviewFindings(parsed!)).toContain("対象範囲に指摘はありません。");
    }
    expect(parseOriginReviewFindingsJson(
      '{conclusion:"問題ありません。",findings:None}')?.findings).toEqual([]);
    // severity拾う: alternate keys, P0, numeric level, embedded and
    // bracketed labels are picked up and rendered, not downgraded.
    const severities = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。",
      findings: [
        { 重要度: "重大", title: "a", mechanism: "m" },
        { priority: "P1", title: "b", mechanism: "m" },
        { level: 3, title: "c", mechanism: "m" },
        { severity: "high（重大）", title: "d", mechanism: "m" },
        "[critical] 文字列連結",
      ],
    }));
    expect(severities?.findings.map((f) => f.severity))
      .toEqual(["critical", "high", "medium", "critical", "critical"]);
    expect(renderOriginReviewFindings(severities!)).toContain("【重大】");
    const titled = parseOriginReviewFindingsJson(JSON.stringify({
      conclusion: "結論です。",
      findings: [{ title: "【重大】文字列連結", mechanism: "m" }],
    }));
    expect(titled?.findings[0]).toMatchObject({ severity: "critical", title: "文字列連結" });
  });

  it("renders self-report fence and zero findings", () => {
    const parsed = parseOriginReviewFindingsJson(JSON.stringify({
      ...payload,
      findings: [],
      improvedCode: "",
      verificationCheck: "",
      selfReport: {
        inputCount: 1, outputCount: 1, missingIds: [], addedIds: [],
        duplicateIds: [], zeroDetailInputCount: 1, zeroDetailAllRetained: true,
        inputIds: ["a"], outputIds: ["a"], outputValues: { a: 0 },
      },
    }));
    expect(parsed).not.toBeNull();
    const rendered = renderOriginReviewFindings(parsed!);
    expect(rendered).toContain("対象範囲に指摘はありません。");
    expect(rendered).toContain("```self-report");
    expect(rendered).toContain("zeroDetailAllRetained");
  });

  it("rescues embedded / repairable JSON and structured prose only", () => {
    const embedded = parseOriginReviewFindingsJsonWithDiagnostic(
      `確認しました。\n${JSON.stringify(payload)}\n以上です。`);
    expect(embedded.payload?.conclusion).toBe(payload.conclusion);
    expect(embedded.rescued).toBe("extracted-json");
    const trailing = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"結論です。","findings":[],}');
    expect(trailing.payload?.conclusion).toBe("結論です。");
    expect(trailing.rescued).toBe("repaired-json");
    const rawNewline = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"一行目\n二行目です。","findings":[]}');
    expect(rawNewline.payload?.conclusion).toContain("二行目");
    const proseBody = [
      "## 結論", "文字列連結によるSQLインジェクションがあります。入力値がそのままSQL文へ埋め込まれるため、攻撃文字列で条件を書き換えられます。",
      "## 理由", "- 攻撃例 `' OR '1'='1` で全件が返ります。", "- 入力検証だけでは不十分で、パラメータ化が必要です。",
      "## 改善コード", "```python", "conn.execute('SELECT * FROM t WHERE name = ?', (name,))", "```",
      "## 境界条件", "該当なしの場合は空の結果が返り、通常の名前では従来どおり一致する行だけが返ります。同等性はプレースホルダの型変換を前提に保たれます。攻撃文字列が値として扱われるため、条件の書き換えは起きず、通常入力の結果も変わりません。",
    ].join("\n");
    const prose = parseOriginReviewFindingsJsonWithDiagnostic(proseBody);
    expect(prose.rescued).toBe("structured-prose");
    expect(renderOriginReviewFindings(prose.payload!)).toContain("未実行の開示");
    // Unstructured / refusal / broken-JSON prose stays rejected.
    expect(parseOriginReviewFindingsJsonWithDiagnostic("あ".repeat(400)).payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`).payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      `{broken ${"あ".repeat(400)}`).payload).toBeNull();
  });

  it("adopts residual schema shapes deterministically (2026-12-27)", () => {
    // Alternate conclusion key.
    expect(parseOriginReviewFindingsJson(JSON.stringify({ summary: "要約です。", findings: [] }))?.conclusion)
      .toBe("要約です。");
    // Conclusion as string array / text object.
    expect(parseOriginReviewFindingsJson(JSON.stringify({ conclusion: ["一行目。", "二行目。"], findings: [] }))?.conclusion)
      .toContain("二行目");
    expect(parseOriginReviewFindingsJson(JSON.stringify({ conclusion: { text: "結論文です。" }, findings: [] }))?.conclusion)
      .toBe("結論文です。");
    // No conclusion: derived from the first finding's own title.
    const derived = parseOriginReviewFindingsJson(JSON.stringify({
      findings: [{ severity: "HIGH", title: "文字列連結", description: "仕組み", recommendation: "対処" }],
      improved_code: "conn.execute('SELECT 1')",
    }));
    expect(derived?.conclusion).toBe("主な指摘: 文字列連結");
    expect(derived?.findings[0]).toMatchObject({ severity: "high", mechanism: "仕組み", fix: "対処" });
    expect(derived?.improvedCode).toContain("SELECT 1");
    // One wrapper level.
    expect(parseOriginReviewFindingsJson(JSON.stringify({ payload: payload }))?.conclusion)
      .toBe(payload.conclusion);
    // Lone finding object.
    const lone = parseOriginReviewFindingsJson(JSON.stringify(
      { severity: "critical", title: "単独指摘", mechanism: "仕組み", fix: "対処" }));
    expect(lone?.findings).toHaveLength(1);
    expect(lone?.conclusion).toBe("主な指摘: 単独指摘");
    // Longest candidate wins even when small objects precede it.
    const preceded = parseOriginReviewFindingsJsonWithDiagnostic(
      `{"a":1} {"b":2} {"c":3} {"d":4} ${JSON.stringify(payload)}`);
    expect(preceded.payload?.conclusion).toBe(payload.conclusion);
    // Python literals / unquoted keys / single-quoted strings repair.
    const pythonish = parseOriginReviewFindingsJsonWithDiagnostic(
      "{conclusion: '結論です。', findings: [], selfReport: None, ok: True}");
    expect(pythonish.payload?.conclusion).toBe("結論です。");
    expect(pythonish.rescued).toBe("repaired-json");
    // Bullet-structured prose without review headings.
    const bullets = [
      "文字列連結によるSQLインジェクションがあります。入力値がそのままSQL文へ埋め込まれるため、攻撃文字列で条件を書き換えられます。",
      "- 攻撃例 `' OR '1'='1` で全件が返ります。",
      "- 入力検証だけでは不十分で、パラメータ化が必要です。",
      "- プレースホルダへ置き換えると値は値として扱われます。",
      "- 該当なしの場合は空の結果が返ります。",
      "- 通常の名前では従来どおり一致する行だけが返ります。",
      "入力検証は補助にはなりますが、パラメータ化の代わりにはなりません。パラメータ化は文の構造と値を分離する仕組みであり、エスケープとは異なります。攻撃文字列が値として渡される限り、条件式として解釈されることはありません。空文字や該当なしの場合も、従来と同じく空の結果が返ることを机上で確認しました。複数文の実行が必要な攻撃は、単文実行の前提では成立しません。",
    ].join("\n");
    expect(parseOriginReviewFindingsJsonWithDiagnostic(bullets).rescued).toBe("structured-prose");
    // Refusal prose still rejects, now with a sub-shape detail.
    const refusal = parseOriginReviewFindingsJsonWithDiagnostic(
      `申し訳ありませんが対応できません。${"あ".repeat(400)}`);
    expect(refusal.payload).toBeNull();
    expect(refusal.rejectDetail).toBe("prose-refusal");
  });

  it("adopts E-02 residual shapes deterministically (2026-12-27 round 2)", () => {
    // Truncated mid-object: no balanced span, completion closes it.
    const truncated = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"SQLインジェクションがあります。","findings":[{"severity":"critical","title":"文字列連結","mechanism":"入力がそのまま埋め込まれます","fix":"プレースホルダ化"');
    expect(truncated.payload?.conclusion).toContain("SQLインジェクション");
    expect(truncated.payload?.findings).toHaveLength(1);
    expect(truncated.rescued).toBe("completed-json");
    // Truncated inside a string value.
    const cutString = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"結論です。","findings":[],"improvedCode":"conn.execute(\'SELECT * FROM users WHERE name = ?\', (name,))');
    expect(cutString.payload?.conclusion).toBe("結論です。");
    // Comments and invalid escapes (SQL sample with \') repair.
    const commented = parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"結論です。", // 攻撃例\n"findings":[],"improvedCode":"x = \'\\\' OR \\\'1\\\'=\\\'1\'"}');
    expect(commented.payload?.conclusion).toBe("結論です。");
    // Top-level bare findings array, record and string forms.
    const bareArray = parseOriginReviewFindingsJson(JSON.stringify(
      [{ severity: "critical", title: "文字列連結", mechanism: "仕組み", fix: "対処" }]));
    expect(bareArray?.conclusion).toBe("主な指摘: 文字列連結");
    const stringFindings = parseOriginReviewFindingsJson(JSON.stringify(
      { vulnerabilities: ["文字列連結によるSQLインジェクション"] }));
    expect(stringFindings?.findings[0]?.title).toContain("SQLインジェクション");
    expect(stringFindings?.conclusion).toContain("主な指摘:");
    // Wider keys: verdict + findings record map + issue title key.
    const widened = parseOriginReviewFindingsJson(JSON.stringify({
      verdict: "脆弱性があります。",
      findings: { f1: { severity: "high", issue: "文字列連結", description: "仕組み" } },
    }));
    expect(widened?.conclusion).toBe("脆弱性があります。");
    expect(widened?.findings[0]?.title).toBe("文字列連結");
    // Untitled finding: conclusion derives from its mechanism text.
    const untitled = parseOriginReviewFindingsJson(JSON.stringify({
      findings: [{ severity: "high", mechanism: "入力値がSQL文へ直接連結されています" }],
    }));
    expect(untitled?.conclusion).toContain("直接連結");
    // Still rejected: truncated refusal / empty object / placeholder-free.
    expect(parseOriginReviewFindingsJsonWithDiagnostic("{}").payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"","findings":[]}').rejectDetail).toBe("conclusion-empty");
  });

  it("adopts last-failure broken-json shapes via loose repair (2026-12-27 round 3)", () => {
    // Unescaped double quotes inside string values (code sample).
    const unescaped = parseOriginReviewFindingsJson(
      '{"conclusion":"彼は"危険"と言った","findings":[],"improvedCode":"conn.execute("SELECT * FROM t WHERE name = ?", (name,))"}');
    expect(unescaped?.conclusion).toBe('彼は"危険"と言った');
    expect(unescaped?.improvedCode).toContain('"SELECT');
    // Smart quotes and fullwidth separators.
    expect(parseOriginReviewFindingsJson(
      '{“conclusion”：“危険です”，“findings”：[]}')?.conclusion).toBe("危険です");
    // Missing commas / colon, "=" and ";" separators.
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険です" "findings":[]}')?.conclusion).toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion" "危険です","findings":[]}')?.conclusion).toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion"="危険です";"findings"=[]}')?.conclusion).toBe("危険です");
    // NaN/undefined, malformed \u escape, raw control character.
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険です","findings":[],"selfReport":undefined,"score":NaN}')?.conclusion)
      .toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険\\u12です","findings":[]}')?.conclusion).toBe("危険u12です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険\u0001です","findings":[]}')?.conclusion).toBe("危険\u0001です");
    // Japanese unquoted key, unquoted value, backtick and
    // multi-line single-quoted strings, "#" comment.
    expect(parseOriginReviewFindingsJson(
      '{結論:"危険です",findings:[]}')?.conclusion).toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":危険です,"findings":[]}')?.conclusion).toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":`危険です`,"findings":[]}')?.conclusion).toBe("危険です");
    expect(parseOriginReviewFindingsJson(
      "{'conclusion':'危険\nです','findings':[]}")?.conclusion).toBe("危険\nです");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険です", # comment\n"findings":[]}')?.conclusion).toBe("危険です");
    // Mismatched closer and "..." placeholder.
    const mismatched = parseOriginReviewFindingsJson(
      '{"conclusion":"危険です","findings":[{"title":"a","mechanism":"m"]}');
    expect(mismatched?.findings[0]?.title).toBe("a");
    expect(parseOriginReviewFindingsJson(
      '{"conclusion":"危険です","findings":[...]}')?.conclusion).toBe("危険です");
    // Still rejected: loose repair never invents a conclusion.
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      '{"findings":[{"title":"a" "mechanism":"m"}]}').payload?.conclusion)
      .toBe("主な指摘: a");
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      '{"foo":"bar" "baz":"qux"}').payload).toBeNull();
    expect(parseOriginReviewFindingsJsonWithDiagnostic(
      '{"conclusion":"" "findings":[]}').payload).toBeNull();
  });
});
