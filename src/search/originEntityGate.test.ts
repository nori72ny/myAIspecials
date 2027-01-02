import { describe, expect, it, vi } from "vitest";
import {
  buildOriginEntityGateUnconfirmedAnswer,
  detectOriginEntityAttributeQuestion,
  resolveOriginEntityExistence,
  resolveOriginEntityGateMode,
  type OriginEntityDetection,
} from "./originEntityGate";
import type { OriginSearchFetch } from "./originSearchProviders";

/**
 * Entity gate (2026-11-29 fabrication countermeasure): detection is
 * deterministic, resolution uses keyless primary sources only, and
 * an unconfirmable entity never reaches generation. These tests pin
 * the detection boundary (the defect shape fires; role-holder,
 * first-person, creative, and deck shapes do not) and the
 * three-valued resolution (zero hits and lookup failures are
 * "unconfirmable", never "refuted").
 */

describe("detectOriginEntityAttributeQuestion — the defect shape fires", () => {
  it("detects a named person's biography request", () => {
    expect(detectOriginEntityAttributeQuestion("山田フェイク太郎の経歴を教えてください"))
      .toEqual({ kind: "person", name: "山田フェイク太郎" });
  });

  it("detects other person attribute nouns", () => {
    expect(detectOriginEntityAttributeQuestion("夏目漱石の学歴は？"))
      .toEqual({ kind: "person", name: "夏目漱石" });
    expect(detectOriginEntityAttributeQuestion("彼女の受賞歴ではなく、田中角栄の職歴を教えて"))
      .toEqual({ kind: "person", name: "田中角栄" });
  });

  it("takes the name after a descriptor segment", () => {
    expect(detectOriginEntityAttributeQuestion("日本の実業家、山田太郎の経歴を教えてください"))
      .toEqual({ kind: "person", name: "山田太郎" });
  });

  it("detects the who-is shape for a full name", () => {
    expect(detectOriginEntityAttributeQuestion("山田フェイク太郎はどんな人ですか？"))
      .toEqual({ kind: "person", name: "山田フェイク太郎" });
    expect(detectOriginEntityAttributeQuestion("織田信長は誰ですか？"))
      .toEqual({ kind: "person", name: "織田信長" });
  });

  it("detects a という人 shape", () => {
    expect(detectOriginEntityAttributeQuestion("山田フェイク太郎という人は実在しますか？"))
      .toEqual({ kind: "person", name: "山田フェイク太郎" });
  });

  it("detects company attribute questions", () => {
    expect(detectOriginEntityAttributeQuestion("株式会社フェイクの概要を教えてください"))
      .toEqual({ kind: "company", name: "フェイク" });
    expect(detectOriginEntityAttributeQuestion("フェイク商事という会社の沿革を知りたい"))
      .toEqual({ kind: "company", name: "フェイク商事" });
    expect(detectOriginEntityAttributeQuestion("トヨタ自動車株式会社の事業内容を教えて"))
      .toEqual({ kind: "company", name: "トヨタ自動車" });
  });

  it("detects English who-is and attribute shapes", () => {
    expect(detectOriginEntityAttributeQuestion("Who is John Doe?"))
      .toEqual({ kind: "person", name: "John Doe" });
    expect(detectOriginEntityAttributeQuestion("Tell me about Jane Smith's career"))
      .toEqual({ kind: "person", name: "Jane Smith" });
  });
});

describe("detectOriginEntityAttributeQuestion — near-misses stay on their routes", () => {
  it("does not detect a role-holder question", () => {
    expect(detectOriginEntityAttributeQuestion("現在の内閣総理大臣は誰ですか？")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("日本の首相は誰ですか？")).toBeNull();
  });

  it("does not detect first-person or conversational references", () => {
    expect(detectOriginEntityAttributeQuestion("私の経歴を直してください")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("彼の経歴を要約して")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("父はどんな人ですか")).toBeNull();
  });

  it("does not detect a user-declared fiction creation request", () => {
    expect(detectOriginEntityAttributeQuestion("架空の人物の経歴を作ってください")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("創作のキャラクターのプロフィールを考えて")).toBeNull();
  });

  it("does not detect a deck creation request", () => {
    expect(detectOriginEntityAttributeQuestion("山田太郎の経歴資料を作ってください")).toBeNull();
  });

  it("does not detect generic topics or ordinary questions", () => {
    expect(detectOriginEntityAttributeQuestion("相対性理論について教えて")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("消費税率の歴史は？")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("今日の天気は？")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("この会社の経歴を教えて")).toBeNull();
  });
});

/** A fetch double keyed by the URLs the resolver calls. */
function stubFetch(handlers: { wikipediaTitle?: string | null; wikidataLabel?: string | null; fail?: boolean }): OriginSearchFetch {
  return vi.fn(async (url: string) => {
    if (handlers.fail) throw new Error("network down");
    let isWikipedia = false;
    try {
      const hostname = new URL(url).hostname;
      isWikipedia = hostname === "wikipedia.org" || hostname.endsWith(".wikipedia.org");
    } catch {
      isWikipedia = false;
    }
    const payload = isWikipedia
      ? (handlers.wikipediaTitle
        ? { query: { pages: { "123": { pageid: 123, title: handlers.wikipediaTitle } } } }
        : { query: { pages: { "-1": { title: "missing", missing: "" } } } })
      : (handlers.wikidataLabel
        ? { search: [{ id: "Q1", label: handlers.wikidataLabel }] }
        : { search: [] });
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  }) as unknown as OriginSearchFetch;
}

const FAKE_PERSON: OriginEntityDetection = { kind: "person", name: "山田フェイク太郎" };
const REAL_PERSON: OriginEntityDetection = { kind: "person", name: "夏目漱石" };

describe("resolveOriginEntityExistence — three-valued, keyless", () => {
  it("confirms via an exact Wikipedia title", async () => {
    const resolution = await resolveOriginEntityExistence(REAL_PERSON, { fetchImpl: stubFetch({ wikipediaTitle: "夏目漱石" }) });
    expect(resolution).toEqual({ status: "confirmed", source: "wikipedia" });
  });

  it("confirms via a Wikidata label when Wikipedia has no article", async () => {
    const resolution = await resolveOriginEntityExistence(REAL_PERSON, { fetchImpl: stubFetch({ wikidataLabel: "夏目漱石" }) });
    expect(resolution).toEqual({ status: "confirmed", source: "wikidata" });
  });

  it("zero hits are unconfirmable, never refuted", async () => {
    const resolution = await resolveOriginEntityExistence(FAKE_PERSON, { fetchImpl: stubFetch({}) });
    expect(resolution).toEqual({ status: "unconfirmable", source: null });
  });

  it("a lookup failure is unconfirmable (fail-closed), never a throw", async () => {
    const resolution = await resolveOriginEntityExistence(FAKE_PERSON, { fetchImpl: stubFetch({ fail: true }) });
    expect(resolution).toEqual({ status: "unconfirmable", source: null });
  });

  it("a same-named different entity does not confirm", async () => {
    const resolution = await resolveOriginEntityExistence(FAKE_PERSON, { fetchImpl: stubFetch({ wikipediaTitle: "山田太郎", wikidataLabel: "山田花子" }) });
    expect(resolution.status).toBe("unconfirmable");
  });
});

describe("buildOriginEntityGateUnconfirmedAnswer", () => {
  it("names the checked sources and never asserts non-existence", () => {
    const text = buildOriginEntityGateUnconfirmedAnswer({ name: "山田フェイク太郎", kind: "person", language: "ja" });
    expect(text).toContain("山田フェイク太郎");
    expect(text).toContain("確認できませんでした");
    expect(text).toContain("Wikipedia");
    expect(text).toContain("Wikidata");
    expect(text).not.toContain("実在しません");
    expect(text).not.toContain("存在しません");
    expect(text).not.toContain("架空");
  });

  it("has a company variant and an English variant", () => {
    const company = buildOriginEntityGateUnconfirmedAnswer({ name: "フェイク商事", kind: "company", language: "ja" });
    expect(company).toContain("フェイク商事");
    expect(company).toContain("確認できませんでした");
    const en = buildOriginEntityGateUnconfirmedAnswer({ name: "John Doe", kind: "person", language: "en" });
    expect(en).toContain("could not confirm");
    expect(en).not.toContain("does not exist");
  });
});

describe("detectOriginEntityAttributeQuestion — declared-subject quoted frames (DR-P15)", () => {
  // Production 08b75941: 「実在しない人物『高橋ゼロン』の経歴を教えて
  // ください」 bypassed the gate entirely — the generic attribute
  // pattern captured the descriptor and quotes as part of the
  // candidate, which the rejection rules then discarded — and the
  // model invented a full biography labeled as creative work. A
  // declared-fictional subject with an attribute question and NO
  // creation verb is an existence question, not a creative one.
  it("detects the quoted name behind a non-existence descriptor", () => {
    expect(detectOriginEntityAttributeQuestion("実在しない人物『高橋ゼロン』の経歴を教えてください"))
      .toEqual({ kind: "person", name: "高橋ゼロン" });
    expect(detectOriginEntityAttributeQuestion("架空の人物『高橋ゼロン』の経歴を教えてください"))
      .toEqual({ kind: "person", name: "高橋ゼロン" });
    expect(detectOriginEntityAttributeQuestion("実在しない人物「高橋ゼロン」の学歴を教えてください"))
      .toEqual({ kind: "person", name: "高橋ゼロン" });
    expect(detectOriginEntityAttributeQuestion("実在しない会社『ゼロン商事』の概要を教えてください"))
      .toEqual({ kind: "company", name: "ゼロン商事" });
  });

  it("an explicit creation verb keeps the creative exclusion", () => {
    expect(detectOriginEntityAttributeQuestion("架空の人物『高橋ゼロン』の経歴を作ってください")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("創作のキャラクターのプロフィールを考えて")).toBeNull();
  });

  it("does not widen to quoted work titles or non-attribute questions", () => {
    expect(detectOriginEntityAttributeQuestion("『吾輩は猫である』の作者の経歴を教えてください")).toBeNull();
    expect(detectOriginEntityAttributeQuestion("実在しない人物『高橋ゼロン』について教えてください")).toBeNull();
  });
});

describe("resolveOriginEntityGateMode", () => {
  it("defaults to enforce (the safe side) and honors off/shadow", () => {
    expect(resolveOriginEntityGateMode({})).toBe("enforce");
    expect(resolveOriginEntityGateMode({ ORIGIN_ENTITY_GATE_MODE: "enforce" })).toBe("enforce");
    expect(resolveOriginEntityGateMode({ ORIGIN_ENTITY_GATE_MODE: "shadow" })).toBe("shadow");
    expect(resolveOriginEntityGateMode({ ORIGIN_ENTITY_GATE_MODE: "off" })).toBe("off");
    expect(resolveOriginEntityGateMode({ ORIGIN_ENTITY_GATE_MODE: "unexpected" })).toBe("enforce");
    expect(resolveOriginEntityGateMode(undefined)).toBe("enforce");
  });
});

describe("single-egress B3: no default sender", () => {
  it("resolves unconfirmable without an injected fetchImpl", async () => {
    await expect(resolveOriginEntityExistence(REAL_PERSON)).resolves.toEqual({
      status: "unconfirmable",
      source: null,
    });
    await expect(
      resolveOriginEntityExistence(REAL_PERSON, { fetchImpl: undefined as never }),
    ).resolves.toEqual({ status: "unconfirmable", source: null });
  });
});
