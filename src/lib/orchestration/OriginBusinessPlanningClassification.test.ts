import { describe, expect, it, vi } from "vitest";
import {
  classifyOriginBusinessPlanning,
  detectOriginPlanningNearMiss,
  resolveOriginBusinessPlanning,
} from "./OriginBusinessPlanning.js";

// Corpus-driven classification tests (§107 classification
// expansion, Claude design 2026-12-07 §4-④): the four classes
// below fix the confusion matrix in CI. Personal-plan recall
// must be 100% (every case lands on outing-plan, at the
// expected strength), business requests must never leak into
// the personal kind, and information questions / chatter must
// stay null. Production near-misses found later are added to
// this corpus, per the design.

const PERSONAL_CONFIRMED: readonly string[] = [
  // The production re-check question itself: no personal
  // signal, carried by activity + intent + constraint figures.
  "日帰りドライブの計画を立ててください。目的地は片道80km程度で、合計100km以内に収めてください。準備の期限は2026年12月15日（1週間以内）です。",
  // The original Q3 production shape (personal signal).
  "週末に家族3人で東京発の日帰りドライブの企画を考えてください。",
  "家族でキャンプの計画を立てたい。予算は2万円以内でお願いします。",
  "友達と温泉旅行のプランを考えてください。予算は1人3万円までです。",
  "一人で登山の計画を立ててください。日帰りでお願いします。",
  "両親と日帰り旅行の行程を組んでください。出発は9時まで、帰宅は18時までにしてください。",
  "子連れでピクニックの計画をお願いします。移動は片道30分以内で。",
  "妻とドライブのコースを考えてください。走行距離は150km以内でお願いします。",
  "夫婦でハイキングの計画を立ててください。歩行距離は10kmまでです。",
  "親子で遠足のプランを考えてください。費用は5,000円以内に収めてください。",
  "家族旅行の旅程を作ってください。2泊3日で、予算は総額15万円以内です。",
  "子どもと日帰りでお出かけの計画を立ててください。帰宅は17時までです。",
  "母と温泉の計画を考えてください。移動時間は2時間以内でお願いします。",
  "父と釣りの計画を立ててください。出発は5時まで、費用は1万円以内です。",
  "家族でバーベキューの計画をお願いします。予算は8,000円以内です。",
  "彼女とドライブ旅行のプランを立ててください。ガソリン代は5,000円までです。",
  "家族で旅行の計画を立てたいです。",
  "友人とキャンプの計画を立ててください。テント泊で、費用は1人5,000円以内です。",
  "家族でスキーの計画を立ててください。レンタル代は1人8,000円までです。",
  "一人でドライブの計画を考えてください。走行は200km以内にしてください。",
  "子連れでキャンプのプランをお願いします。チェックインは15時までです。",
];

const PERSONAL_WEAK: readonly string[] = [
  "日帰りドライブの計画を立ててください。",
  "キャンプのプランを考えてください。",
  "温泉旅行の行程を考えてください。",
  "ドライブのコースを考えてください。",
  "お出かけのスケジュールを立ててください。",
  "ハイキングの計画をお願いします。",
  "ピクニックのプランを作ってください。",
  "日帰り旅行の企画をお願いします。",
  "サイクリングのコースを考えてください。",
];

// Business requests: never the personal kind. The first four
// classify as some business kind; the work-word cases may be
// null, but the business-word veto must keep them out of the
// personal branch even though they carry limits and dates.
const BUSINESS_KIND_EXPECTED: readonly string[] = [
  "新規事業の企画書を作ってください。",
  "来期の売上計画を立ててください。",
  "店舗の開業計画を考えてください。",
  "マーケティング計画を立ててください。予算は100万円です。",
];
const BUSINESS_NOT_PERSONAL: readonly string[] = [
  "訪問ルートを作ってください。移動は100km以内、期限は12月15日です。",
  "顧客への納品スケジュールを組んでください。",
  "出張の行程表を作ってください。",
  "現場巡回の計画を立ててください。移動は50km以内です。",
  // Activity + intent + constraint all hit, but the business
  // work word （訪問） vetoes the personal branch.
  "顧客訪問のついでにドライブの計画を立ててください。移動は100km以内です。",
];

const INFORMATION_QUESTIONS: readonly string[] = [
  "日帰りドライブで往復100kmは遠いですか？",
  "キャンプ場の予約方法を教えてください。",
  "温泉旅行の平均予算はいくらですか？",
  "ドライブと電車移動ではどちらが安いですか？",
  "家族旅行におすすめの温泉地はどこですか？",
  "ハイキングに必要な持ち物を教えてください。",
  "日帰りドライブの名所を教えてください。",
  "キャンプとは何ですか？",
];

const CHATTER: readonly string[] = [
  "今日はいい天気ですね。",
  "先週100km走りました。楽しかったです。",
  "昨日、家族でドライブに行きました。",
  "おはようございます。",
  "温泉に入りたいなあ。",
  "明日は雨らしいですね。",
];

describe("personal-plan corpus (two-stage entry)", () => {
  it("classifies every confirmed paraphrase as a confirmed outing plan", () => {
    for (const text of PERSONAL_CONFIRMED) {
      const result = classifyOriginBusinessPlanning(text);
      expect(result?.kind, text).toBe("outing-plan");
      expect(result?.personalStrength, text).toBe("confirmed");
    }
  });

  it("classifies every weak paraphrase as a weak outing plan", () => {
    for (const text of PERSONAL_WEAK) {
      const result = classifyOriginBusinessPlanning(text);
      expect(result?.kind, text).toBe("outing-plan");
      expect(result?.personalStrength, text).toBe("weak");
    }
  });

  it("resolve carries the strength onto the profile", () => {
    expect(resolveOriginBusinessPlanning(PERSONAL_CONFIRMED[0])?.personalStrength).toBe("confirmed");
    expect(resolveOriginBusinessPlanning(PERSONAL_WEAK[0])?.personalStrength).toBe("weak");
  });
});

describe("business corpus (no leak into the personal kind)", () => {
  it("keeps business-kind requests on business kinds", () => {
    for (const text of BUSINESS_KIND_EXPECTED) {
      const result = classifyOriginBusinessPlanning(text);
      expect(result, text).not.toBeNull();
      expect(result?.kind, text).not.toBe("outing-plan");
    }
  });

  it("keeps business-word work requests out of the personal kind", () => {
    for (const text of BUSINESS_NOT_PERSONAL) {
      expect(classifyOriginBusinessPlanning(text)?.kind, text).not.toBe("outing-plan");
    }
  });
});

describe("information questions and chatter stay null", () => {
  it("classifies no information question as a plan", () => {
    for (const text of INFORMATION_QUESTIONS) {
      expect(classifyOriginBusinessPlanning(text), text).toBeNull();
    }
  });

  it("classifies no chatter as a plan (past reports are not plans)", () => {
    for (const text of CHATTER) {
      expect(classifyOriginBusinessPlanning(text), text).toBeNull();
    }
  });
});

describe("near-miss detection (partial hits with a null kind)", () => {
  it("flags the casual family-drive shape (personal + activity, no intent)", () => {
    expect(detectOriginPlanningNearMiss("家族で日帰りドライブに行きたいです。合計100km以内に収めたいです。")).toBe(true);
    expect(detectOriginPlanningNearMiss("昨日、家族でドライブに行きました。")).toBe(true);
  });

  it("does not flag classified requests, single-group hits, or plain chatter", () => {
    expect(detectOriginPlanningNearMiss(PERSONAL_CONFIRMED[0])).toBe(false);
    expect(detectOriginPlanningNearMiss("日帰りドライブで往復100kmは遠いですか？")).toBe(false);
    expect(detectOriginPlanningNearMiss("先週100km走りました。楽しかったです。")).toBe(false);
    expect(detectOriginPlanningNearMiss("今日はいい天気ですね。")).toBe(false);
  });
});

describe("partial-hit structured log", () => {
  it("logs a hashed partial-hit line for a near-miss null, and stays silent otherwise", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const nearMiss = "家族で日帰りドライブに行きたいです。合計100km以内に収めたいです。";
      expect(resolveOriginBusinessPlanning(nearMiss)).toBeNull();
      const lines = spy.mock.calls.filter((call) => String(call[0]).includes("classification partial-hit"));
      expect(lines).toHaveLength(1);
      const fields = lines[0][1] as Record<string, unknown>;
      expect(fields.personal).toBe(true);
      expect(fields.activity).toBe(true);
      expect(fields.intent).toBe(false);
      expect(fields.constraint).toBe(true);
      expect(typeof fields.questionHash).toBe("string");
      expect(String(fields.questionHash)).toMatch(/^[0-9a-f]{8}$/);
      expect(JSON.stringify(fields)).not.toContain("ドライブ");
      spy.mockClear();
      expect(resolveOriginBusinessPlanning("今日はいい天気ですね。")).toBeNull();
      expect(
        spy.mock.calls.filter((call) => String(call[0]).includes("classification partial-hit")),
      ).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });
});
