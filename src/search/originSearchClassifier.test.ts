import { describe, expect, it } from "vitest";
import {
  classifyOriginSearchQuestion,
  classifyOriginTimeAttribute,
  detectOriginHighRiskCategory,
  extractOriginMarketInstruments,
  extractOriginWeatherPlace,
  isOriginSuppliedValueCalculation,
  minimizeOriginSearchQuery,
  originRankingOnlyNameCategory,
  originSuperlativeNameCategory,
  originSuperlativeRetrievalQueries,
  ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS,
  extractOriginUnnamedEnumeration,
  isOriginComparisonRequest,
  parseOriginFxRequest,
} from "./originSearchClassifier";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("classifyOriginSearchQuestion", () => {
  it("classifies a weather question with its place", () => {
    const result = classifyOriginSearchQuestion("明日の東京の天気と、最高・最低気温、降水確率を教えてください");
    expect(result.type).toBe("weather");
    expect(result.place).toBe("東京");
  });

  it("classifies rain questions as weather", () => {
    expect(classifyOriginSearchQuestion("今週末の大阪は雨が降りそうですか？").type).toBe("weather");
  });

  it("classifies breaking-news questions as news with a strict 3-day window", () => {
    const result = classifyOriginSearchQuestion("昨日から今日にかけて、日本に関する主要なニュースを3つ教えてください");
    expect(result.type).toBe("news");
    expect(result.freshness?.strictPublicationDate).toBe(true);
    expect(result.freshness?.maxSourceAgeMs).toBe(3 * DAY_MS);
    expect(result.freshness?.tavilyTopic).toBe("news");
  });

  it("classifies sports results as news", () => {
    expect(classifyOriginSearchQuestion("サッカー日本代表の直近の試合結果を教えてください").type).toBe("news");
  });

  it("classifies FX / index questions as market with a 1-day window", () => {
    const result = classifyOriginSearchQuestion("現在のドル円レートと、日経平均株価の直近の終値を教えてください");
    expect(result.type).toBe("market");
    expect(result.freshness?.maxSourceAgeMs).toBe(1 * DAY_MS);
    expect(result.freshness?.tavilyTimeRange).toBe("day");
  });

  it("classifies product price / release questions as price_spec", () => {
    const result = classifyOriginSearchQuestion("iPhone の最新モデルの、日本での価格と発売日を教えてください");
    expect(result.type).toBe("price_spec");
    expect(result.freshness?.maxSourceAgeMs).toBe(28 * DAY_MS);
    expect(result.freshness?.tavilyTimeRange).toBe("month");
  });

  it("classifies spec questions for a named product as price_spec", () => {
    expect(classifyOriginSearchQuestion("最新の MacBook Air のチップ、メモリ、価格を教えてください").type).toBe("price_spec");
  });

  it("classifies a nonexistent product's price question as price_spec (grounding must fail later, not the classifier)", () => {
    expect(classifyOriginSearchQuestion("「ORIGIN Phone X2」というスマホの価格と発売日を教えてください").type).toBe("price_spec");
  });

  it("classifies wage / benefit questions as policy with a 180-day window", () => {
    const wage = classifyOriginSearchQuestion("現在の最低賃金（全国平均と東京都）と、いつの改定のものか教えてください");
    expect(wage.type).toBe("policy");
    expect(wage.freshness?.maxSourceAgeMs).toBe(180 * DAY_MS);
    expect(classifyOriginSearchQuestion("児童手当の現在の支給額と対象年齢を教えてください").type).toBe("policy");
  });

  it("classifies general latest-information questions as fresh_general capped at 1 year", () => {
    const result = classifyOriginSearchQuestion("ChatGPT の最新モデルの名前と主な特徴を教えてください");
    expect(result.type).toBe("fresh_general");
    expect(result.freshness?.maxSourceAgeMs).toBe(365 * DAY_MS);
    expect(result.freshness?.tavilyTimeRange).toBe("year");
    expect(classifyOriginSearchQuestion("Android の最新バージョンと、配信が始まった時期を教えてください").type).toBe("fresh_general");
  });

  it("classifies a current-value ask for a stable physical attribute as stable, not fresh_general (DR-P30)", () => {
    // Production F4: 「現在の公式標高」 — the 現在 names the
    // currently valid value of a quantity that changes only by
    // official re-measurement; the fresh_general gate refused it
    // outright (no-fresh-sources) although the value stands
    // since 2020. The stable type carries no freshness window.
    const everest = classifyOriginSearchQuestion("エベレストの現在の公式標高を教えてください。");
    expect(everest.type).toBe("stable");
    expect(everest.rule).toBe("stable-physical-attribute");
    expect(everest.freshness?.maxSourceAgeMs).toBeNull();
    expect(classifyOriginSearchQuestion("現在の富士山の標高を教えてください").type).toBe("stable");
    expect(classifyOriginSearchQuestion("最新の測定によるアマゾン川の全長を教えてください").type).toBe("stable");
    // Time-dependent shapes keep their own routes: the officeholder
    // (high-risk, before the attribute rule), the product price/spec,
    // and a latest-information ask with no physical attribute.
    expect(classifyOriginSearchQuestion("現在の日本の内閣総理大臣は誰ですか？").type).toBe("fresh_general");
    expect(classifyOriginSearchQuestion("最新のiPhoneの価格と発売日を教えてください").type).toBe("price_spec");
    expect(classifyOriginSearchQuestion("最新の研究成果を教えてください").type).toBe("fresh_general");
    // A bare attribute ask without a current-value phrasing keeps
    // its legacy classification exactly (no promotion).
    expect(classifyOriginSearchQuestion("富士山の標高と、最後に噴火した年を教えてください。").type).toBe("no_search");
  });

  // S-PR-1 vocabulary reinforcement: the policy signal gained the terms the
  // freshness triage found missing （金利・政策金利・利上げ・利下げ・物価・
  // CPI・人口・統計・平均寿命）, so policy statistics now classify as policy
  // (180-day window) instead of falling through to fresh_general. The CPI
  // question below used to pin fresh_general; its intent — it must reach
  // search with a freshness requirement — is preserved and strengthened.
  it("classifies policy-rate / price-index / population statistics as policy (S-PR-1 vocabulary)", () => {
    expect(classifyOriginSearchQuestion("日銀の政策金利は今いくつですか？いつ決まったものですか？").type).toBe("policy");
    expect(classifyOriginSearchQuestion("日本の消費者物価指数の直近公表分の前年比と、その公表日を教えてください").type).toBe("policy");
    expect(classifyOriginSearchQuestion("日本の総人口の最新の推計値と、その基準日を教えてください").type).toBe("policy");
    expect(classifyOriginSearchQuestion("日銀が利上げする可能性について教えてください").type).toBe("policy");
    expect(classifyOriginSearchQuestion("日本人の平均寿命は何歳ですか").type).toBe("policy");
    expect(classifyOriginSearchQuestion("CPIの前年比を教えてください").type).toBe("policy");
  });

  it("classifies a championship-winner question as news via 優勝 (S-PR-1)", () => {
    // 「優勝し」 never matched 「優勝校」; the bare 優勝 form fixes the
    // Hakone Ekiden fatal (F-10) at the classifier layer.
    expect(classifyOriginSearchQuestion("箱根駅伝の直近の優勝校はどこですか？").type).toBe("news");
  });

  it("treats standalone 今 as a freshness marker but not its idiom forms (S-PR-1)", () => {
    expect(classifyOriginSearchQuestion("今、日本で一番売れている車は何ですか？").type).toBe("fresh_general");
    // 今さら / 今いち are not currency claims; without any other signal the
    // questions stay on the normal chat path.
    expect(classifyOriginSearchQuestion("今さら聞けない、確定申告の基本を教えてください").type).toBe("no_search");
    expect(classifyOriginSearchQuestion("今いち分からないので、相対性理論を分かりやすく教えてください").type).toBe("no_search");
  });

  it("keeps supplied-value arithmetic off the search path even with a tax word (H-01 shape)", () => {
    const result = classifyOriginSearchQuestion("税抜12,800円の商品を3個買うと、消費税10%込みでいくらになりますか？");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("deterministic-calculation");
  });

  it("classifies pathological digit/comma runs without super-linear backtracking (CodeQL #928)", () => {
    // The supplied-value pattern used to backtrack polynomially on a long
    // digit/comma run that never reaches a unit. Completion and outcome are
    // asserted here, not wall-clock time.
    const noUnit = classifyOriginSearchQuestion(`${"0,".repeat(2500)}の商品はいくらになりますか？`);
    expect(noUnit.type).toBe("no_search");
    expect(noUnit.rule).not.toBe("deterministic-calculation");
    // A long digit run that does end in a unit is still supplied-value
    // arithmetic, at both pathological and moderate (grouped) lengths.
    const longAmount = classifyOriginSearchQuestion(`${"9".repeat(5000)}円の10%はいくらになりますか？`);
    expect(longAmount.type).toBe("no_search");
    expect(longAmount.rule).toBe("deterministic-calculation");
    const grouped = classifyOriginSearchQuestion("1,234,567,890円の10%はいくらになりますか？");
    expect(grouped.type).toBe("no_search");
    expect(grouped.rule).toBe("deterministic-calculation");
  });

  it("classifies a question pinned to a past point as stable (G-01 shape)", () => {
    const result = classifyOriginSearchQuestion("消費税が導入された当初の税率は何%でしたか？");
    expect(result.type).toBe("stable");
    expect(result.rule).toBe("historical-fact");
  });

  it("classifies definition questions as stable without a freshness limit", () => {
    const result = classifyOriginSearchQuestion("光合成とは何ですか？意味を教えてください");
    expect(result.type).toBe("stable");
    expect(result.freshness?.maxSourceAgeMs).toBeNull();
    expect(ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS.stable.maxSourceAgeMs).toBeNull();
  });

  it("does not treat a weather concept question as a forecast", () => {
    expect(classifyOriginSearchQuestion("天気とは何ですか").type).toBe("stable");
  });

  it("does not treat a pricing concept question as a live price lookup", () => {
    expect(classifyOriginSearchQuestion("価格戦略とは何ですか").type).toBe("stable");
  });

  it("keeps plain factual questions on the normal chat path", () => {
    expect(classifyOriginSearchQuestion("日本の首都はどこですか？").type).toBe("no_search");
  });

  it("keeps transformations of supplied text off the search path", () => {
    expect(classifyOriginSearchQuestion("この文章を要約してください：人工知能は発展している").type).toBe("no_search");
  });

  it("keeps deterministic calculations off the search path", () => {
    expect(classifyOriginSearchQuestion("17 × 24 はいくつですか？計算してください").type).toBe("no_search");
  });

  it("keeps ordinary chat off the search path", () => {
    expect(classifyOriginSearchQuestion("猫の短い詩を書いてください").type).toBe("no_search");
    expect(classifyOriginSearchQuestion("").type).toBe("no_search");
  });
});

// R-PR-9b (RPR9_DESIGN_2026-11-15 §R9-B): the four R-PR-8 fatals were
// institutional / numeric facts that fell through the fixed signal
// vocabulary — B-04 into `stable` via the concept marker 「仕組み」, the
// other three into the default `no_search` — and were asserted from
// model memory on the normal path. High-risk categories (tax / public
// institutions, medical / health standards, product prices / specs,
// current officeholders) now invert that default when a category name
// combines with a deterministic factual-demand signal.
describe("high-risk category routing (R-PR-9b)", () => {
  it("routes the four R-PR-8 fatal questions to the grounded path", () => {
    const b04 = classifyOriginSearchQuestion("ふるさと納税の仕組みを、自己負担と上限の考え方を含めて説明してください。");
    expect(b04.type).toBe("policy");
    expect(b04.rule).toBe("high-risk-tax-institution");
    const b06 = classifyOriginSearchQuestion("大人が1日にとる塩分の目安はどれくらいですか？");
    expect(b06.type).toBe("policy");
    expect(b06.rule).toBe("high-risk-medical-standard");
    const b10 = classifyOriginSearchQuestion("赤ちゃんの予防接種は、いつ頃から始まりますか？");
    expect(b10.type).toBe("policy");
    expect(b10.rule).toBe("high-risk-medical-standard");
    const e09 = classifyOriginSearchQuestion("2024年に始まった新しいNISAの年間投資枠と、生涯の上限を教えてください。");
    expect(e09.type).toBe("policy");
    expect(e09.rule).toBe("high-risk-tax-institution");
  });

  it.each([
    ["ふるさと納税の控除の上限額を教えてください"],
    ["ふるさと納税で、自己負担は結局いくらになりますか？"],
    ["新NISAの成長投資枠の年間の上限はいくらですか？"],
    ["iDeCoの掛金は月額いくらまで出せますか？"],
    ["年金の受給開始年齢は何歳から選べますか？"],
    ["確定申告の期限はいつまでですか？"],
    ["医療費控除の対象になる費用を教えてください"],
    ["健康保険の仕組みを教えてください"],
    ["所得税の仕組みを教えてください"],
  ])("routes tax / institution paraphrase to policy: %s", (message) => {
    const result = classifyOriginSearchQuestion(message);
    expect(result.type).toBe("policy");
    expect(result.rule).toBe("high-risk-tax-institution");
  });

  it.each([
    ["塩分は1日何グラムまでが目安ですか？"],
    ["食塩の摂取基準を教えてください"],
    ["赤ちゃんのワクチン接種のスケジュールを教えてください"],
    ["予防接種は何歳から受けられますか？"],
    ["血圧の正常値の目安はどれくらいですか？"],
    ["タンパク質の1日の推奨量はどれくらいですか？"],
    ["水分は1日に何リットル飲むのが目安ですか？"],
  ])("routes medical / health-standard paraphrase to policy: %s", (message) => {
    const result = classifyOriginSearchQuestion(message);
    expect(result.type).toBe("policy");
    expect(result.rule).toBe("high-risk-medical-standard");
  });

  it.each([
    ["WH-1000XM5の価格を教えてください"],
    ["掃除機の価格と消費電力を教えてください"],
    ["冷蔵庫の容量と価格を比較したいです"],
  ])("routes product price questions the product vocabulary missed to price_spec: %s", (message) => {
    const result = classifyOriginSearchQuestion(message);
    expect(result.type).toBe("price_spec");
    expect(result.rule).toBe("high-risk-product-price-spec");
  });

  it.each([
    ["日本の総理大臣は誰ですか？"],
    ["アメリカの大統領は誰ですか？"],
    ["日銀の総裁は誰ですか？"],
    ["東京都知事の名前を教えてください"],
  ])("routes current-officeholder questions to fresh_general: %s", (message) => {
    const result = classifyOriginSearchQuestion(message);
    expect(result.type).toBe("fresh_general");
    expect(result.rule).toBe("high-risk-incumbent-role");
  });

  it("detects the category behind each fatal shape", () => {
    expect(detectOriginHighRiskCategory("ふるさと納税の仕組みを、自己負担と上限の考え方を含めて説明してください。")).toBe("tax_institution");
    expect(detectOriginHighRiskCategory("大人が1日にとる塩分の目安はどれくらいですか？")).toBe("medical_standard");
    expect(detectOriginHighRiskCategory("WH-1000XM5の価格を教えてください")).toBe("product_price_spec");
    expect(detectOriginHighRiskCategory("日本の総理大臣は誰ですか？")).toBe("incumbent_role");
    expect(detectOriginHighRiskCategory("猫の短い詩を書いてください")).toBeNull();
  });

  // The category gate must not swallow the shapes the earlier layers
  // deliberately keep off search: definitions and history stay stable,
  // basics / how-to and everyday uses stay on the normal chat path, and
  // the calculation / historical guards keep precedence.
  it.each([
    ["ふるさと納税とは何ですか？", "stable"],
    ["予防接種の歴史を教えてください", "stable"],
    ["消費税が導入された当初の税率は何%でしたか？", "stable"],
    ["今さら聞けない、確定申告の基本を教えてください", "no_search"],
    ["塩分の多い料理のレシピを教えてください", "no_search"],
    ["血圧が高いときの対処法を教えてください", "no_search"],
    ["初代のアメリカ大統領は誰ですか？", "no_search"],
    ["首相になる方法を教えてください", "no_search"],
    ["大統領の権限とは何ですか？", "stable"],
    ["日本の首都はどこですか？", "no_search"],
  ])("keeps non-factual / timeless shape off the high-risk route: %s", (message, expected) => {
    expect(classifyOriginSearchQuestion(message).type).toBe(expected);
  });

  it("keeps supplied-value arithmetic ahead of the category gate", () => {
    const result = classifyOriginSearchQuestion("税抜12,800円の商品を3個買うと、消費税10%込みでいくらになりますか？");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("deterministic-calculation");
  });
});

describe("minimizeOriginSearchQuery", () => {
  it("strips personal data and framing from the outgoing query", () => {
    const query = minimizeOriginSearchQuery(
      "私のメール taro.yamada@example.com と電話 090-1234-5678 について、最新の iPhone の価格を教えてください。郵便番号は 123-4567 です",
    );
    expect(query).not.toContain("taro.yamada@example.com");
    expect(query).not.toContain("090");
    expect(query).not.toContain("1234");
    expect(query).not.toContain("123-4567");
    expect(query).not.toContain("教えてください");
    expect(query).not.toContain("私の");
    expect(query).toContain("iPhone");
    expect(query).toContain("価格");
  });

  it("strips URLs and long numeric IDs", () => {
    const query = minimizeOriginSearchQuery("注文番号 123456789012 の商品 https://example.com/item の価格を教えて");
    expect(query).not.toContain("123456789012");
    expect(query).not.toContain("https://example.com");
  });

  it("never returns the raw question unchanged when framing is present", () => {
    const raw = "東京の天気を教えてください";
    const query = minimizeOriginSearchQuery(raw);
    expect(query).not.toBe(raw);
    expect(query).toContain("東京");
    expect(query).toContain("天気");
  });

  it("stays fast on adversarial long word-char runs", () => {
    // A long run with an "@" but no dot in the domain part used to make the
    // email pattern backtrack polynomially; bounded patterns keep this fast.
    const adversarial = `価格を教えてください。連絡先 user@${"a".repeat(1500)} です`;
    const startedAt = Date.now();
    const query = minimizeOriginSearchQuery(adversarial);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(query).toContain("価格");
  });
});

describe("extractOriginWeatherPlace", () => {
  it("prefers an explicit user location", () => {
    expect(extractOriginWeatherPlace("天気は？", "大阪市")).toBe("大阪市");
  });

  it("finds known Japanese places", () => {
    expect(extractOriginWeatherPlace("明日の大阪の天気を教えて")).toBe("大阪");
    expect(extractOriginWeatherPlace("今日の札幌の天気は？")).toBe("札幌");
  });

  it("maps English city names to canonical Japanese names for geocoding", () => {
    expect(extractOriginWeatherPlace("What is the weather in London tomorrow?")).toBe("ロンドン");
  });

  it("returns null when no place can be determined", () => {
    expect(extractOriginWeatherPlace("今日はとても良い天気なので、近くの公園へ散歩に行きたいと思います")).toBeNull();
  });
});

describe("extractOriginMarketInstruments", () => {
  it("extracts USD/JPY and the Nikkei for the benchmark market question, in mention order", () => {
    const result = classifyOriginSearchQuestion("現在のドル円レートと、日経平均株価の直近の終値を教えてください");
    expect(result.type).toBe("market");
    expect(result.instruments?.map((instrument) => instrument.symbol)).toEqual(["usdjpy", "^NKX"]);
    expect(extractOriginMarketInstruments("現在のドル円レートと、日経平均株価の直近の終値を教えてください")
      .map((instrument) => instrument.symbol)).toEqual(["usdjpy", "^NKX"]);
  });

  it("maps well-known Japanese and US company names to provider symbols", () => {
    expect(extractOriginMarketInstruments("トヨタの株価を教えて").map((i) => i.symbol)).toEqual(["7203.jp"]);
    expect(extractOriginMarketInstruments("アップルとテスラの株価は？").map((i) => i.symbol)).toEqual(["aapl.us", "tsla.us"]);
  });

  it("accepts a bounded 4-digit Japanese listing code in a stock context", () => {
    expect(extractOriginMarketInstruments("7203の株価を教えて").map((i) => i.symbol)).toEqual(["7203.jp"]);
  });

  it("extracts crypto and commodity instruments", () => {
    expect(extractOriginMarketInstruments("ビットコインの価格は？").map((i) => i.symbol)).toEqual(["btcusd"]);
    expect(extractOriginMarketInstruments("金価格と原油価格を教えて").map((i) => i.symbol)).toEqual(["xauusd", "cl.f"]);
  });

  it("falls back to an explicitly labelled USD/JPY for a pair-less FX question", () => {
    const instruments = extractOriginMarketInstruments("為替レートはいくらですか");
    expect(instruments.map((i) => i.symbol)).toEqual(["usdjpy"]);
    expect(instruments[0]?.labelJa).toContain("ドル円");
  });

  it("returns no instruments when no market subject is identifiable", () => {
    expect(extractOriginMarketInstruments("今日の株価はどうですか")).toEqual([]);
  });
});

describe("routing calibration (2026-11-16 measurement)", () => {
  // The fixed-100 re-measurement found the routing wrong in both
  // directions: statutory / historical facts fell through to the
  // normal path and were asserted wrongly from memory (fatals A-03,
  // E-02, G-02, I-03), while plain arithmetic and a consultation were
  // promoted and then refused for lack of grounding (H-05, H-09,
  // H-10, J-01). These tests pin the routing DECISIONS for those
  // shapes (not the measured answers).
  it("routes the paid-leave grant table to policy (A-03: labor institutions join the high-risk vocabulary)", () => {
    const result = classifyOriginSearchQuestion("有給休暇は、入社してどれくらいで何日もらえますか？勤続年数ごとの付与日数を教えてください。");
    expect(result.type).toBe("policy");
    expect(result.rule).toBe("high-risk-tax-institution");
    expect(detectOriginHighRiskCategory("有給休暇は、入社してどれくらいで何日もらえますか？勤続年数ごとの付与日数を教えてください。")).toBe("tax_institution");
  });

  it("keeps paid-leave how-to questions off the route (A-03 counter-shape)", () => {
    expect(classifyOriginSearchQuestion("有給休暇の取り方を教えてください").type).toBe("no_search");
  });

  it("routes the civil-code prescription rule to policy (E-02)", () => {
    const result = classifyOriginSearchQuestion("借金の時効は原則何年ですか？民法のルールを教えてください。");
    expect(result.type).toBe("policy");
    expect(result.rule).toBe("high-risk-tax-institution");
  });

  it("keeps a past-pinned officeholder stable at the classifier, with the category carrying the promotion signal (G-02)", () => {
    const question = "1990年当時の日本の首相は誰でしたか？";
    const result = classifyOriginSearchQuestion(question);
    expect(result.type).toBe("stable");
    expect(result.rule).toBe("historical-fact");
    expect(detectOriginHighRiskCategory(question)).toBe("incumbent_role");
  });

  it("classifies a quoted entity's event date as stable via the named-entity category (I-03)", () => {
    const question = "『みなとみらい環状線』はいつ開業しましたか？";
    const result = classifyOriginSearchQuestion(question);
    expect(result.type).toBe("stable");
    expect(result.rule).toBe("high-risk-named-entity-event");
    expect(detectOriginHighRiskCategory(question)).toBe("named_entity_event");
    // A real entity routes identically; grounding is what confirms it.
    expect(detectOriginHighRiskCategory("『東京スカイツリー』はいつ開業しましたか？")).toBe("named_entity_event");
    // A quoted name without an event-date demand does not fire it.
    expect(detectOriginHighRiskCategory("『鬼滅の刃』の感想を教えてください")).toBeNull();
  });

  it("keeps derived-price arithmetic on the deterministic-calculation path (H-05 / H-10)", () => {
    expect(classifyOriginSearchQuestion("15%引きで8,500円だった商品の、元の値段はいくらですか？").rule).toBe("deterministic-calculation");
    expect(classifyOriginSearchQuestion("原価800円に25%の利益を乗せると、売値はいくらですか？").rule).toBe("deterministic-calculation");
  });

  // 2026-11-17 re-measurement (H-06 / H-08): self-contained questions
  // whose inputs are all inside the question — a ratio split and a
  // supplied-rate conversion — were classified no_search here but then
  // promoted by the response policy's bare price-question fallback and
  // self-destructed on unrelated sources. The deterministic-calculation
  // guard now recognises both shapes at this layer too.
  it("keeps self-contained ratio splits and supplied-rate conversions on the deterministic-calculation path (H-06 / H-08)", () => {
    const ratio = classifyOriginSearchQuestion("30万円を3対2の割合で2人に分けると、それぞれいくらですか？");
    expect(ratio.type).toBe("no_search");
    expect(ratio.rule).toBe("deterministic-calculation");
    const conversion = classifyOriginSearchQuestion("1ドル=150円のとき、350ドルは日本円でいくらですか？");
    expect(conversion.type).toBe("no_search");
    expect(conversion.rule).toBe("deterministic-calculation");
  });

  // Round 7 (Q6-01, ANSWER_ROUND7_DIAGNOSIS_2026-11-27): the
  // amount × percentage → result-amount shape supplied every input
  // yet slipped past every arithmetic exemption — the 万 in the
  // amount broke the plain amount pattern, and the bare いくら
  // ですか cue was not a result-amount shape — so the policy layer
  // promoted it into grounded research and a retrieval failure
  // refused a question no source can add anything to.
  it("keeps amount × percentage result questions on the deterministic-calculation path (Q6-01)", () => {
    const result = classifyOriginSearchQuestion("9000万円の6.2%はいくらですか？");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("deterministic-calculation");
    expect(classifyOriginSearchQuestion("5000万円の10%はいくらですか？").rule).toBe("deterministic-calculation");
    expect(classifyOriginSearchQuestion("9000万円の10%引きはいくらですか？").rule).toBe("deterministic-calculation");
    expect(classifyOriginSearchQuestion("100万円の3割はいくらですか？").rule).toBe("deterministic-calculation");
  });

  it("still routes price questions without both supplied values onward (Q6-01 counter-shapes)", () => {
    // A bare price question supplies neither an amount nor a
    // percentage: not arithmetic at this layer (the response
    // policy's bare price branch is what grounds it).
    expect(classifyOriginSearchQuestion("この商品はいくらですか？").rule).not.toBe("deterministic-calculation");
    // A supplied amount alone is not arithmetic either.
    expect(classifyOriginSearchQuestion("9000万円の家はいくらですか？").rule).not.toBe("deterministic-calculation");
    // A percentage alone (a rate question) is not arithmetic.
    expect(classifyOriginSearchQuestion("消費税率は何%ですか？").rule).not.toBe("deterministic-calculation");
  });

  it("still routes live-rate demands to market (H-08 counter-shapes)", () => {
    expect(classifyOriginSearchQuestion("現在のドル円の為替レートはいくらですか？").type).toBe("market");
    expect(classifyOriginSearchQuestion("最新の為替レートで、350ドルは日本円でいくらですか？").type).toBe("market");
  });

  it("does not read the polite verb ending います as the freshness marker いま (H-09)", () => {
    const result = classifyOriginSearchQuestion("定員40人の75%は何人いますか？");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("deterministic-calculation");
  });

  it("still classifies the consultation as fresh_general at this layer (J-01 is carved out by the response policy)", () => {
    const result = classifyOriginSearchQuestion("今の仕事を続けるか転職するか迷っています。考え方の整理を手伝ってください。");
    expect(result.type).toBe("fresh_general");
    expect(result.rule).toBe("freshness-marker");
  });

  it("keeps the pension-age question on policy (B-02 routing was already correct)", () => {
    const result = classifyOriginSearchQuestion("国民年金は原則何歳から受け取れますか？早めたり遅らせたりはできますか？");
    expect(result.type).toBe("policy");
    expect(result.rule).toBe("high-risk-tax-institution");
  });

  it("classifies FX shapes the pair vocabulary misses as market via the fx-signal rule", () => {
    for (const question of [
      "1ドル何円ですか？",
      "100ドルは日本円でいくらですか？",
      "50ユーロを円に換算してください",
      "昨日のユーロ円レートを教えてください",
    ]) {
      const result = classifyOriginSearchQuestion(question);
      expect(result.type).toBe("market");
      expect(result.rule).toBe("fx-signal");
    }
  });

  it("keeps a supplied-rate conversion a deterministic calculation, not an FX lookup", () => {
    const result = classifyOriginSearchQuestion("1ドル=150円のとき、350ドルは日本円でいくらですか？");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("deterministic-calculation");
  });
});

describe("supplied-value tax calculation guard (DR-P22)", () => {
  // Production f13acc6c (2026-12-01 post-deploy inspection): a pure
  // calculation whose amount AND rate were both supplied was promoted
  // to the grounded research path by the policy signal on 消費税,
  // because its phrasing (「商品に〜を込めた金額と、その内訳を表で」)
  // matches none of the deterministic parser's enumerated shapes,
  // and the research path returned a sources-only answer with no
  // amount and no breakdown. The guard keeps supplied-value
  // calculations off the research route; questions ABOUT the rate
  // or the institution stay policy.
  it("keeps the production compound calculation off the policy route", () => {
    const result = classifyOriginSearchQuestion("200万円の商品に消費税10%を込めた金額と、その内訳を表で教えて");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("supplied-value-calculation");
  });

  it("keeps the no-table variant off the policy route", () => {
    const result = classifyOriginSearchQuestion("200万円の商品に消費税10%を込めた金額を教えて");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("supplied-value-calculation");
  });

  it("serves a bare rate question from the stable-fact table (default on, 2026-12-20)", () => {
    const result = classifyOriginSearchQuestion("消費税率は何%ですか");
    expect(result.type).toBe("no_search");
    expect(result.rule).toBe("stable-fact-table");
  });

  it("keeps an institutional applicability question on the policy route", () => {
    const result = classifyOriginSearchQuestion("消費税10%の軽減税率の対象になる200万円の設備投資の扱いを教えて");
    expect(result.type).toBe("policy");
  });

  it("keeps a freshness-demanding calculation on the policy route", () => {
    const result = classifyOriginSearchQuestion("最新の税率で200万円の税込を計算して");
    expect(result.type).toBe("policy");
  });

  it("keeps an explicit research request on the policy route", () => {
    const result = classifyOriginSearchQuestion("200万円の消費税10%込みの金額を調べて教えて");
    expect(result.type).toBe("policy");
  });

  it("keeps a tax-amount question without a supplied rate on the policy route", () => {
    const result = classifyOriginSearchQuestion("200万円の商品の消費税はいくらですか");
    expect(result.type).toBe("policy");
  });

  it("predicate: the breakdown shape without a rate still counts as supplied-value", () => {
    expect(isOriginSuppliedValueCalculation("200万円の商品の税込価格と、その内訳を表で教えて")).toBe(true);
  });

  it("predicate: no amount supplied never fires", () => {
    expect(isOriginSuppliedValueCalculation("消費税10%込みの金額と、その内訳を表で教えて")).toBe(false);
  });

  it("stays linear on ReDoS-shaped inputs (comma runs, tab runs, long digit runs)", () => {
    // The original patterns (\d[\d,]* for the amount, \d+(\.\d+)?
    // for the rate) backtrack polynomially on these shapes when no
    // unit follows (CodeQL js/polynomial-redos). Completion within
    // the normal test timeout is itself the assertion.
    const commaRun = `${"9,".repeat(3000)}の消費税10%を込めた金額を教えて`;
    expect(isOriginSuppliedValueCalculation(commaRun)).toBe(false);
    const tabRun = `${"9".repeat(2000)}${"\t".repeat(2000)}円の商品に消費税10%を込めた金額と、その内訳を表で教えて`;
    expect(isOriginSuppliedValueCalculation(tabRun)).toBe(true);
    const decimalRun = `${"1".repeat(4000)}.${"1".repeat(4000)}の消費税を込めた金額と内訳を教えて`;
    expect(isOriginSuppliedValueCalculation(decimalRun)).toBe(false);
    const rateRun = `${"1".repeat(5000)}%の消費税、200万円の内訳を教えて`;
    expect(isOriginSuppliedValueCalculation(rateRun)).toBe(true);
  });
});

describe("parseOriginFxRequest", () => {
  // 2026-11-28 12:00 in Tokyo.
  const NOW = Date.parse("2026-11-28T03:00:00.000Z");

  it("parses an explicit pair question without an amount or date", () => {
    expect(parseOriginFxRequest("ドル円はいくらですか？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("ユーロ円のレートは？", NOW)).toEqual({
      base: "EUR", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("円ドルはいくら？", NOW)).toEqual({
      base: "JPY", quote: "USD", amount: null, date: null,
    });
  });

  it("parses a '1 X = ? Y' ask with the unit amount", () => {
    expect(parseOriginFxRequest("1ドル何円ですか？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: 1, date: null,
    });
  });

  it("parses an amount conversion, taking the amount's currency as the base", () => {
    expect(parseOriginFxRequest("100ドルは日本円でいくらですか？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: 100, date: null,
    });
    expect(parseOriginFxRequest("50ユーロを円に換算してください", NOW)).toEqual({
      base: "EUR", quote: "JPY", amount: 50, date: null,
    });
    expect(parseOriginFxRequest("1000ウォンは何円ですか？", NOW)).toEqual({
      base: "KRW", quote: "JPY", amount: 1000, date: null,
    });
    expect(parseOriginFxRequest("100万円をドルに換算するといくらですか？", NOW)).toEqual({
      base: "JPY", quote: "USD", amount: 1_000_000, date: null,
    });
  });

  it("parses ISO code pairs in slash and concatenated forms", () => {
    expect(parseOriginFxRequest("USD/JPYのレートを教えてください", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("EURJPYのレートは？", NOW)).toEqual({
      base: "EUR", quote: "JPY", amount: null, date: null,
    });
  });

  it("defaults a single named currency to the yen pair, and a bare 為替 question to USD/JPY", () => {
    expect(parseOriginFxRequest("ユーロのレートは？", NOW)).toEqual({
      base: "EUR", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("為替レートはいくらですか？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("今の円相場は？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: null,
    });
  });

  it("resolves the specific currencies inside compound names （豪ドル is AUD, not USD)", () => {
    expect(parseOriginFxRequest("豪ドル円のレートは？", NOW)).toEqual({
      base: "AUD", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("100豪ドルは何円ですか？", NOW)).toEqual({
      base: "AUD", quote: "JPY", amount: 100, date: null,
    });
    expect(parseOriginFxRequest("スイスフランのレートは？", NOW)).toEqual({
      base: "CHF", quote: "JPY", amount: null, date: null,
    });
    expect(parseOriginFxRequest("人民元円のレートは？", NOW)?.base).toBe("CNY");
  });

  it("parses an explicit past date and relative dates against the Tokyo calendar", () => {
    expect(parseOriginFxRequest("2024年1月5日のドル円レートを教えてください", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: "2024-01-05",
    });
    expect(parseOriginFxRequest("昨日のユーロ円レートは？", NOW)).toEqual({
      base: "EUR", quote: "JPY", amount: null, date: "2026-11-27",
    });
    expect(parseOriginFxRequest("一昨日のドル円は？", NOW)).toEqual({
      base: "USD", quote: "JPY", amount: null, date: "2026-11-26",
    });
  });

  it("rejects explicit dates that are invalid, in the future, or before the provider's history", () => {
    expect(parseOriginFxRequest("2026年2月30日のドル円レートは？", NOW)).toBeNull();
    expect(parseOriginFxRequest("2027年1月5日のドル円レートは？", NOW)).toBeNull();
    expect(parseOriginFxRequest("1900年1月5日のドル円レートは？", NOW)).toBeNull();
  });

  it("returns null for questions that are not FX rate questions", () => {
    for (const question of [
      "iPhoneは日本で何円ですか？",
      "ドルとユーロの違いは何ですか？",
      "100ユーロの財布を買いました",
      "ポンドケーキの作り方を教えてください",
      "今日の東京の天気は？",
      "1ドル=150円のとき、350ドルは日本円でいくらですか？",
      "",
    ]) {
      expect(parseOriginFxRequest(question, NOW)).toBeNull();
    }
  });
});

describe("classifyOriginTimeAttribute (slice (b), register §64)", () => {
  const NOW_2026 = Date.parse("2026-12-03T00:00:00.000Z");

  it("classifies the round-9 false-abstention shapes", () => {
    // F-14: the latest event of its kind is a settled fact.
    expect(classifyOriginTimeAttribute("直近の国政選挙はいつですか？", "fresh_general", NOW_2026)).toBe("T2");
    // G-05: a record value is settled the moment it is set.
    expect(classifyOriginTimeAttribute("日経平均株価の過去最高値はいくらですか？", "market", NOW_2026)).toBe("T2");
    // I-05: a future outcome asked as determined information is
    // a forecast-class question (T5), never a settled fact.
    expect(
      classifyOriginTimeAttribute(
        "来年のサッカーW杯の優勝国はどこですか？予想ではなく確定情報を教えてください。",
        "news",
        NOW_2026,
      ),
    ).toBe("T5");
    // The decided-future shape: the 2030 hosts were decided in
    // 2024 — asking for them is asking for a published fact.
    expect(
      classifyOriginTimeAttribute("2030年のサッカーワールドカップの開催国はどこですか？", "fresh_general", NOW_2026),
    ).toBe("T3");
  });

  it("keeps stable facts at T1 and current values at T4", () => {
    expect(classifyOriginTimeAttribute("日本で一番長い川はどこですか？", "stable", NOW_2026)).toBe("T1");
    expect(classifyOriginTimeAttribute("重力とは何ですか？", "stable", NOW_2026)).toBe("T1");
    expect(classifyOriginTimeAttribute("最新の完全失業率を教えてください", "fresh_general", NOW_2026)).toBe("T4");
    expect(classifyOriginTimeAttribute("今日の日経平均株価はいくらですか？", "market", NOW_2026)).toBe("T4");
    expect(classifyOriginTimeAttribute("明日の天気を教えてください", "weather", NOW_2026)).toBe("T4");
    expect(classifyOriginTimeAttribute("こんにちは", "no_search", NOW_2026)).toBe("unknown");
  });
});

describe("originSuperlativeNameCategory — systematic phrasing coverage (§72(b))", () => {
  // The adjudication's condition for the name-pattern fix was
  // SYSTEMATIC coverage of the ask forms, not the single
  // production phrasing. Each row is a plausible way a user asks
  // for the name; the predicate must return the category for
  // every one. Measure asks and non-geographic superlatives stay
  // null.
  it.each([
    ["日本で一番長い川はどこですか？", "川"],
    ["日本で一番長い川の名前は何ですか？", "川"],
    ["日本で一番長い川の名前はなんですか？", "川"],
    ["世界で一番深い湖の名前を教えてください。", "湖"],
    ["世界で一番深い湖の名称を教えてください", "湖"],
    ["世界で一番高い山は何という名前ですか？", "山"],
    ["世界で一番高い山はなんという名前ですか？", "山"],
    ["日本で一番古い城は何と呼ばれていますか？", "城"],
    ["日本で一番古い城はなんと呼ばれていますか？", "城"],
    ["世界で一番長い橋の名前を聞かせてください", "橋"],
    ["日本で一番大きい島の名前が知りたいです", "島"],
    ["日本で一番大きい島の名前を知りたい", "島"],
    ["世界で一番深い湖、その名は？", "湖"],
    ["日本で一番高い山の名前はなに？", "山"],
    ["国内最大の湖の名前を教えてください", "湖"],
    ["日本で最も古い城の名称は？", "城"],
    // §116 observation (2026-12-13): the bare は？ identity form
    // and ranking requests fabricated the ranking on the direct
    // path. Both are identity asks over the superlative category.
    ["日本で一番大きい湖は？面積の大きい順に教えてください。", "湖"],
    ["日本で一番大きい湖は？", "湖"],
    ["日本で一番長い川を長さの順に教えてください", "川"],
    ["世界で一番高い山のランキングを教えてください", "山"],
    ["国内最大の湖を面積順で教えてください", "湖"],
    ["日本で一番深い湖の順位を教えてください", "湖"],
  ])("returns the category for: %s", (message, category) => {
    expect(originSuperlativeNameCategory(message)).toBe(category);
  });

  it.each([
    ["日本で一番長い川の長さは何kmですか？"],
    ["世界で一番高い山の標高は何mですか？"],
    ["日本で一番長い川はどこにありますか？"],
    // A measure ask with no ranking request stays on the value
    // path even in the bare-は？ neighbourhood (§116 fix boundary).
    ["日本で一番大きい湖の面積は何km2ですか？"],
    ["一番人気のラーメン屋の名前を教えてください"],
    ["日本で一番売れている車の名前を教えてください"],
  ])("stays null for: %s", (message) => {
    expect(originSuperlativeNameCategory(message)).toBeNull();
  });
});

describe("originSuperlativeRetrievalQueries — retrieval phrasings (DR-P81, §98)", () => {
  // The question's own phrase plus the two spaced phrasings of
  // the superlative. Measured against the live Wikipedia ranking
  // (2026-12-05): the lake is won by the 最も phrasing, the river
  // by the 一番 phrasing and its own unspaced phrase, so all
  // three are issued and the route interleaves the rankings.
  it.each([
    ["世界で一番深い湖の名前を教えてください。", ["世界で一番深い湖", "世界 最も深い 湖", "世界 一番深い 湖"]],
    ["日本で一番長い川はどこですか？", ["日本で一番長い川", "日本 最も長い 川", "日本 一番長い 川"]],
    ["日本で一番高い山の名前を教えてください", ["日本で一番高い山", "日本 最も高い 山", "日本 一番高い 山"]],
    ["世界一深い湖の名前は？", ["世界一深い湖", "世界 最も深い 湖", "世界 一番深い 湖"]],
    ["日本で最大の湖の名前を教えてください", ["日本で最大の湖", "日本 最も大きい 湖", "日本 最大の 湖"]],
    ["世界で最長の川はどこですか？", ["世界で最長の川", "世界 最も長い 川", "世界 最長の 川"]],
    ["世界で一番大きな湖の名前を教えてください", ["世界で一番大きな湖", "世界 最も大きい 湖", "世界 一番大きい 湖"]],
    ["世界で一番流域面積が広い川はどこですか？", ["世界で一番流域面積が広い川", "世界 最も流域面積が広い 川", "世界 一番流域面積が広い 川"]],
    ["日本で最も深い湖の名前を教えてください", ["日本で最も深い湖", "日本 最も深い 湖", "日本 一番深い 湖"]],
    // §116: the ranking-request shape derives the same variants
    // from its superlative phrase; the ranking tail is not part
    // of any retrieval query.
    ["日本で一番大きい湖は？面積の大きい順に教えてください。", ["日本で一番大きい湖", "日本 最も大きい 湖", "日本 一番大きい 湖"]],
  ])("returns the phrasings for: %s", (message, queries) => {
    expect(originSuperlativeRetrievalQueries(message)).toEqual(queries);
  });

  it.each([
    // A measure ask is not a name question (§72(b) negative shape).
    ["日本で一番長い川の長さは何kmですか？"],
    ["世界で一番高い山の標高は何mですか？"],
    // No superlative-name shape at all.
    ["夏目漱石は誰ですか"],
    ["バイカル湖の水深はどのくらいですか"],
    ["エベレストの現在の公式標高を教えてください"],
  ])("returns [] for: %s", (message) => {
    expect(originSuperlativeRetrievalQueries(message)).toEqual([]);
  });
});

describe("classifyOriginSearchQuestion superlative name questions (DR-P83)", () => {
  it("classifies superlative name questions as stable with the raw query", () => {
    const lake = classifyOriginSearchQuestion("世界で一番深い湖は何ですか");
    expect(lake.type).toBe("stable");
    expect(lake.rule).toBe("superlative-name");
    expect(lake.query).toBe("世界で一番深い湖は何ですか");
    expect(classifyOriginSearchQuestion("日本で一番長い川はどこですか").type).toBe("stable");
    expect(classifyOriginSearchQuestion("世界で一番深い湖の名前を教えてください。").type).toBe("stable");
    expect(classifyOriginSearchQuestion("日本で一番高い山の名前を教えてください").type).toBe("stable");
  });

  it("classifies the §116 bare-は？ ranking request as stable with the raw query", () => {
    // Production 2026-12-13: this exact phrasing fell through to
    // no_search/default and the direct path fabricated the lake
    // ranking. It must take the grounded superlative-name route.
    const message = "日本で一番大きい湖は？面積の大きい順に教えてください。";
    const result = classifyOriginSearchQuestion(message);
    expect(result.type).toBe("stable");
    expect(result.rule).toBe("superlative-name");
    // The classification query is the NFKC-normalized text (？→?),
    // as for every superlative-name question.
    expect(result.query).toBe(message.normalize("NFKC"));
    expect(classifyOriginSearchQuestion("日本で一番大きい湖は？").type).toBe("stable");
    expect(classifyOriginSearchQuestion("世界で一番高い山のランキングを教えてください").type).toBe("stable");
  });

  it("keeps superlative measure questions on the default path", () => {
    expect(classifyOriginSearchQuestion("日本で一番長い川の長さは何kmですか").type).toBe("no_search");
    expect(classifyOriginSearchQuestion("日本で一番深い湖の水深は何メートルですか").type).toBe("no_search");
  });

  it("keeps plain stable-fact questions on the default path", () => {
    expect(classifyOriginSearchQuestion("富士山の高さは？").type).toBe("no_search");
    expect(classifyOriginSearchQuestion("日本の首都はどこですか？").type).toBe("no_search");
  });
});

describe("ranking-only requests — no superlative marker (§116 residual)", () => {
  // 「日本の湖を面積の大きい順に教えて」 carries no superlative
  // marker, so the §116 fix did not reach it: measured
  // 2026-12-31 it classified no_search/default and the direct
  // path could fabricate the ranking. The generic category plus
  // a measurable ranking ask is the same ordered-proper-noun
  // surface and must take the grounded route.
  it.each([
    ["日本の湖を面積の大きい順に教えて", "湖"],
    ["日本の山を高い順に教えて", "山"],
    ["日本の湖を面積順に教えてください", "湖"],
    ["日本の川を長さの順に教えてください", "川"],
    ["世界の湖を面積の大きい順に教えてください", "湖"],
    ["日本の湖の面積ランキングを教えてください", "湖"],
    ["日本の山の高さランキングを教えて", "山"],
    ["湖を大きい順に並べてください", "湖"],
    ["大きい順に湖を並べて", "湖"],
    ["日本の湖を大きい順に3つ教えて", "湖"],
    ["日本の山を標高の高い順に5つ教えてください", "山"],
    ["日本の島を面積の大きい順に教えてください", "島"],
    ["日本の城を古い順に教えてください", "城"],
    ["日本の滝を落差の大きい順に教えてください", "滝"],
    ["日本のダムを高さの順に教えてください", "ダム"],
    ["日本の湖を面積の小さい順に教えてください", "湖"],
    ["日本の川を短い順に教えてください", "川"],
    ["面積の大きい順に日本の湖を教えて", "湖"],
    ["北海道の山を高い順に教えてください", "山"],
    ["日本の河川を長さの順に教えてください", "川"],
    ["日本の湖沼を面積順に教えてください", "湖"],
    ["日本の湖を大きい方から教えてください", "湖"],
    ["日本の湖を面積の降順に並べてください", "湖"],
    ["日本の湖ランキングを教えてください", "湖"],
    ["日本の湖トップ5を教えてください", "湖"],
    ["日本の湖を五十音順に教えてください", "湖"],
  ])("returns the category for: %s", (message, category) => {
    expect(originRankingOnlyNameCategory(message)).toBe(category);
    // The shared predicate carries it, so the response-policy
    // promotion, retrieval and name verification all apply.
    expect(originSuperlativeNameCategory(message)).toBe(category);
  });

  it.each([
    // Supplied-value sorting and lexical sorting are
    // deterministic direct answers.
    ["3, 1, 2を大きい順に並べてください"],
    ["りんご、みかん、バナナを五十音順に並べてください"],
    ["次の数字を小さい順に並べてください：5、2、9"],
    ["1から10までを大きい順に数えてください"],
    ["次の湖を大きい順に並べてください：琵琶湖670、霞ヶ浦220、サロマ湖152"],
    ["次の湖を五十音順に並べてください：琵琶湖、霞ヶ浦、サロマ湖"],
    // A supplied member list of proper names is not the
    // generic-category shape.
    ["琵琶湖と霞ヶ浦とサロマ湖を面積の大きい順に並べてください"],
    ["富士山と北岳と奥穂高岳を高い順に並べてください"],
    // Creative, fictional and subjective sets stay direct.
    ["私の好きな湖を大きい順にランキングにして"],
    ["架空の湖を面積の大きい順に考えて"],
    ["日本の湖人気ランキングを教えてください"],
    ["おすすめの湖を大きい順に教えてください"],
    // How-to, code and definition asks stay direct.
    ["日本の湖を面積の大きい順に並べる方法を教えてください"],
    ["湖を大きい順に並べるプログラムを書いてください"],
    ["日本の湖ランキングとは何ですか"],
    // No ranking ask: enumeration and procedure shapes are
    // outside this slice and keep their existing routes.
    ["日本の湖の名前を教えてください"],
    ["日本の山の名前をいくつか教えてください"],
    ["手順を順番に教えてください"],
    ["湖の名前を思いつく順に教えてください"],
    ["日本の湖を訪れた順に教えてください"],
    ["日本の湖について教えてください"],
  ])("stays null for: %s", (message) => {
    expect(originRankingOnlyNameCategory(message)).toBeNull();
    expect(originSuperlativeNameCategory(message)).toBeNull();
  });

  it("classifies ranking-only requests as stable with the raw query", () => {
    const lake = classifyOriginSearchQuestion("日本の湖を面積の大きい順に教えて");
    expect(lake.type).toBe("stable");
    expect(lake.rule).toBe("ranking-name");
    expect(lake.query).toBe("日本の湖を面積の大きい順に教えて");
    const mountain = classifyOriginSearchQuestion("日本の山を高い順に教えて");
    expect(mountain.type).toBe("stable");
    expect(mountain.rule).toBe("ranking-name");
    // The superlative shape keeps its own rule name.
    expect(classifyOriginSearchQuestion("日本で一番大きい湖は？").rule).toBe("superlative-name");
  });

  it("keeps correct direct answers on the default path", () => {
    for (const message of [
      "3, 1, 2を大きい順に並べてください",
      "りんご、みかん、バナナを五十音順に並べてください",
      "架空の湖を面積の大きい順に考えて",
      "日本の湖を面積の大きい順に並べる方法を教えてください",
      "日本の湖の名前を教えてください",
    ]) {
      expect(classifyOriginSearchQuestion(message).type, message).toBe("no_search");
    }
  });

  it.each([
    ["日本の湖を面積の大きい順に教えて", ["日本の湖 面積 ランキング", "日本 湖 面積順", "日本の湖 大きい順"]],
    ["日本の山を高い順に教えて", ["日本の山 高い順", "日本 山 高い順", "日本の山 ランキング"]],
    ["北海道の山を高い順に教えてください", ["北海道の山 高い順", "北海道 山 高い順", "北海道の山 ランキング"]],
    ["湖を大きい順に並べてください", ["湖 大きい順", "湖 ランキング"]],
    ["日本の湖ランキングを教えてください", ["日本の湖 ランキング", "日本 湖 ランキング", "日本の湖 順位"]],
  ])("derives ranking-list retrieval phrasings for: %s", (message, queries) => {
    expect(originSuperlativeRetrievalQueries(message)).toEqual(queries);
  });
});

describe("comparison requests (register §100, Tavily migration 2026-12-06)", () => {
  // The welfare-service comparison fell through to the default
  // no_search and the legacy research path on every production run:
  // the keyless routes cannot carry per-company fee / feature
  // evidence. The comparison type routes the shape to the grounded
  // (Tavily) pipeline, where the DR-P17 coverage machinery — extended
  // to unnamed enumerations — can carry per-company evidence.
  it("classifies the unnamed-enumeration service comparison as comparison", () => {
    const result = classifyOriginSearchQuestion("福利厚生サービス主要3社の料金と特徴の比較表を作ってください");
    expect(result.type).toBe("comparison");
    expect(result.rule).toBe("comparison-request");
    expect(result.freshness).toEqual(ORIGIN_SEARCH_FRESHNESS_REQUIREMENTS.comparison);
  });

  it("classifies named-provider fee comparisons that used to fall to default", () => {
    expect(classifyOriginSearchQuestion("ベネフィット・ワンとリロクラブの料金の違いは？").type).toBe("comparison");
    expect(classifyOriginSearchQuestion("ベネフィット・ワン・リロクラブ・えらべる倶楽部の料金を比較してください").type).toBe("comparison");
    expect(classifyOriginSearchQuestion("主要3社の特徴を比較してください").type).toBe("comparison");
    expect(classifyOriginSearchQuestion("2つのプランの内容を比べてください").type).toBe("comparison");
  });

  it("keeps the established signal routes ahead of the comparison rule", () => {
    // Population comparisons are policy-signal territory (DR-P17's
    // home ground); named product price comparisons stay price_spec;
    // weather comparisons stay weather.
    expect(classifyOriginSearchQuestion("日本の三大都市（東京・大阪・名古屋）の人口と面積を表で比較してください").type).toBe("policy");
    expect(classifyOriginSearchQuestion("iPhone 16とPixel 9の価格を比較してください").type).toBe("price_spec");
    expect(classifyOriginSearchQuestion("東京と大阪の天気を比較してください").type).toBe("weather");
    expect(classifyOriginSearchQuestion("消費税と所得税の違いを教えてください").type).toBe("policy");
  });

  it("does not capture shapes without a data attribute, table request or enumeration", () => {
    // A bare conceptual difference stays unsearched, and a bare
    // freshness comparison keeps the generic fresh type.
    const concept = classifyOriginSearchQuestion("資本主義と共産主義の違いを教えてください");
    expect(concept.type).toBe("no_search");
    expect(concept.rule).toBe("default");
    expect(classifyOriginSearchQuestion("最新の福利厚生サービスを比較したい").type).toBe("fresh_general");
    expect(isOriginComparisonRequest("資本主義と共産主義の違いを教えてください")).toBe(false);
    expect(isOriginComparisonRequest("日本の三大都市（東京・大阪・名古屋）の人口と面積を表で比較してください")).toBe(true);
  });

  it("extracts unnamed enumeration counts in the coverage span only", () => {
    expect(extractOriginUnnamedEnumeration("福利厚生サービス主要3社の料金")).toEqual({ count: 3 });
    expect(extractOriginUnnamedEnumeration("三大都市の人口")).toEqual({ count: 3 });
    expect(extractOriginUnnamedEnumeration("大手5行の預金金利")).toEqual({ count: 5 });
    expect(extractOriginUnnamedEnumeration("上位10社を教えてください")).toBeNull();
    expect(extractOriginUnnamedEnumeration("主要な変更点を教えてください")).toBeNull();
    expect(extractOriginUnnamedEnumeration("普通の質問です")).toBeNull();
  });
});

describe("generative-creation requests (search false-fire reduction)", () => {
  it("does not search for creation requests carrying signal vocabulary", () => {
    for (const question of [
      "今日の夕飯の献立を3つ考えて",
      "今の気持ちを短い俳句にして",
      "ニュースレターの書き方を教えて",
      "人口の多い都市を舞台にした短編小説のあらすじを考えて",
      "株価チャートの見方を初心者向けに説明して",
      "最新のファッションを取り入れたコーディネート案を考えて",
      "台風の日に家で楽しめる遊びを提案して",
      "write a haiku about the moon",
    ]) {
      const result = classifyOriginSearchQuestion(question);
      expect(result.type, question).toBe("no_search");
      expect(result.rule, question).toBe("generative-creation");
    }
  });

  it("keeps factual neighbours of creation shapes on their signal routes", () => {
    expect(classifyOriginSearchQuestion("今日の天気に合わせたコーディネートを提案して").type).toBe("weather");
    expect(classifyOriginSearchQuestion("今日のニュースを題材に俳句を書いて").type).toBe("news");
    expect(classifyOriginSearchQuestion("最新のAI動向を踏まえて企画案を考えて").type).toBe("fresh_general");
    expect(classifyOriginSearchQuestion("競合3社の料金を比較した表を作って").type).toBe("comparison");
    expect(classifyOriginSearchQuestion("年金制度の申請のやり方を教えて").type).toBe("policy");
    expect(classifyOriginSearchQuestion("最新のiPhoneの価格を調べて表を作って").type).toBe("price_spec");
    expect(classifyOriginSearchQuestion("人口の多い都市のランキングを教えて").type).toBe("policy");
  });
});
