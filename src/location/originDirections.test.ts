import { describe, expect, it } from "vitest";
import {
  buildGoogleFlightsUrl,
  buildGoogleMapsDirectionsUrl,
  buildOriginDirectionsAnswer,
  buildOriginLocationAwareResearchQuery,
  isOriginCurrentLocationDependent,
  parseOriginDirectionsQuestion,
} from "./originDirections";

const TOKYO = { latitude: 35.681, longitude: 139.767, placeName: "東京都千代田区" };

describe("parseOriginDirectionsQuestion — Japanese directions asks", () => {
  it("parses ここからXへの行き方 with a driving mode", () => {
    expect(parseOriginDirectionsQuestion("ここから長野駅まで車での行き方を教えて")).toEqual({
      kind: "directions", language: "ja", destination: "長野駅", origin: null,
      originFromCurrentLocation: true, travelMode: "driving",
    });
  });

  it("parses 現在地からXまでのルート (transit implied by 電車で）", () => {
    expect(parseOriginDirectionsQuestion("現在地から東京駅まで電車でルートを教えてください")).toEqual({
      kind: "directions", language: "ja", destination: "東京駅", origin: null,
      originFromCurrentLocation: true, travelMode: "transit",
    });
  });

  it("parses a bare Xへの行き方 with the current location implied", () => {
    expect(parseOriginDirectionsQuestion("羽田空港への行き方")).toEqual({
      kind: "directions", language: "ja", destination: "羽田空港", origin: null,
      originFromCurrentLocation: true, travelMode: null,
    });
  });

  it("parses Xまでどうやって行く？", () => {
    expect(parseOriginDirectionsQuestion("長野駅までどうやって行くの？")).toEqual({
      kind: "directions", language: "ja", destination: "長野駅", origin: null,
      originFromCurrentLocation: true, travelMode: null,
    });
  });

  it("parses a stated origin AからBへの行き方", () => {
    expect(parseOriginDirectionsQuestion("東京駅から長野駅への行き方を教えて")).toEqual({
      kind: "directions", language: "ja", destination: "長野駅", origin: "東京駅",
      originFromCurrentLocation: false, travelMode: null,
    });
  });

  it("parses 歩いて (walking) and 自転車で (bicycling)", () => {
    expect(parseOriginDirectionsQuestion("ここから皇居まで歩いての行き方")?.travelMode).toBe("walking");
    expect(parseOriginDirectionsQuestion("自転車で浅草寺への行き方")?.travelMode).toBe("bicycling");
  });

  it("parses Xまで車で (mode named, intent implicit)", () => {
    expect(parseOriginDirectionsQuestion("長野駅まで車で行きたい")).toEqual({
      kind: "directions", language: "ja", destination: "長野駅", origin: null,
      originFromCurrentLocation: true, travelMode: "driving",
    });
  });

  it("parses flight asks with stated and unstated origins", () => {
    expect(parseOriginDirectionsQuestion("東京から福岡まで飛行機で行きたい")).toEqual({
      kind: "flight", language: "ja", destination: "福岡", origin: "東京",
      originFromCurrentLocation: false, travelMode: "flight",
    });
    expect(parseOriginDirectionsQuestion("福岡への飛行機を教えて")).toEqual({
      kind: "flight", language: "ja", destination: "福岡", origin: null,
      originFromCurrentLocation: true, travelMode: "flight",
    });
  });
});

describe("parseOriginDirectionsQuestion — near-misses keep their routes (null)", () => {
  it.each([
    "長野駅周辺のホテルを教えて", // lodging, not directions
    "東京から福岡への飛行機を予約して", // booking
    "車で行く場合と電車で行く場合を比較して", // comparison / multi-clause
    "明日の天気を教えて",
    "長野駅はどこにありますか",
    "東京駅への行き方と、近くのホテルも教えて", // larger request (clause boundary)
    "成功への道順を哲学的に論じて", // metaphor with trailing verbs — no whole-question match
    "福岡に行きたい", // desire without a directions ask
    "近くのコンビニを教えて", // nearby search, not directions
  ])("does not parse: %s", (question) => {
    expect(parseOriginDirectionsQuestion(question)).toBeNull();
  });

  it("does not parse an empty or non-string input", () => {
    expect(parseOriginDirectionsQuestion("")).toBeNull();
    expect(parseOriginDirectionsQuestion("   ")).toBeNull();
  });
});

describe("parseOriginDirectionsQuestion — English shapes", () => {
  it("parses directions to X by train", () => {
    expect(parseOriginDirectionsQuestion("Directions to Nagano Station by train")).toEqual({
      kind: "directions", language: "en", destination: "Nagano Station", origin: null,
      originFromCurrentLocation: true, travelMode: "transit",
    });
  });

  it("parses how do I get from A to B", () => {
    expect(parseOriginDirectionsQuestion("How do I get from Tokyo Station to Nagano Station?")).toEqual({
      kind: "directions", language: "en", destination: "Nagano Station", origin: "Tokyo Station",
      originFromCurrentLocation: false, travelMode: null,
    });
  });
});

describe("link builders", () => {
  it("builds the Google Maps directions URL in the approved shape", () => {
    const url = buildGoogleMapsDirectionsUrl({ origin: "35.681,139.767", destination: "長野駅", travelMode: "driving" });
    expect(url.startsWith("https://www.google.com/maps/dir/?api=1&origin=35.681%2C139.767&destination=")).toBe(true);
    expect(url).toContain("travelmode=driving");
  });

  it("omits the origin when unknown (the device location is used by Maps)", () => {
    const url = buildGoogleMapsDirectionsUrl({ origin: null, destination: "長野駅" });
    expect(url).not.toContain("origin=");
    expect(url).not.toContain("travelmode=");
  });

  it("builds the Google Flights search URL", () => {
    const url = buildGoogleFlightsUrl({ origin: "東京", destination: "福岡" });
    expect(url.startsWith("https://www.google.com/travel/flights?q=")).toBe(true);
    expect(decodeURIComponent(url.split("q=")[1].replace(/\+/g, " "))).toBe("東京 から 福岡");
  });
});

describe("buildOriginDirectionsAnswer", () => {
  it("answers a directions ask from the current location with a Maps link", () => {
    const question = parseOriginDirectionsQuestion("ここから長野駅まで車での行き方を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).toContain("現在地から長野駅への行き方です（車）");
    expect(answer).toContain("https://www.google.com/maps/dir/?api=1&origin=35.681%2C139.767");
    expect(answer).toContain("travelmode=driving");
  });

  it("answers without any location context with an origin-less Maps link and a note", () => {
    const question = parseOriginDirectionsQuestion("羽田空港への行き方")!;
    const answer = buildOriginDirectionsAnswer(question, null)!;
    expect(answer).toContain("端末の現在地が使われます");
    expect(answer).not.toContain("origin=");
  });

  it("answers a flight ask with a Flights link using the location place name as origin", () => {
    const question = parseOriginDirectionsQuestion("福岡への飛行機を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).toContain("東京都千代田区から福岡への飛行機の検索です");
    expect(answer).toContain("https://www.google.com/travel/flights?q=");
  });

  it("returns null for a flight ask with no origin anywhere (the route is kept)", () => {
    const question = parseOriginDirectionsQuestion("福岡への飛行機を教えて")!;
    expect(buildOriginDirectionsAnswer(question, null)).toBeNull();
    expect(buildOriginDirectionsAnswer(question, { latitude: 35.681, longitude: 139.767 })).toBeNull();
  });

  it("uses a stated origin over the current location", () => {
    const question = parseOriginDirectionsQuestion("東京駅から長野駅への行き方を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).toContain("東京駅から長野駅への行き方です");
    expect(answer).toContain("origin=%E6%9D%B1%E4%BA%AC%E9%A7%85");
  });
});

describe("buildOriginDirectionsAnswer — per-mode links (Q13-02)", () => {
  it("offers every travel mode with a label when the question names none, from the current location", () => {
    const question = parseOriginDirectionsQuestion("ここから東京駅への行き方")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).toContain("現在地から東京駅への行き方です");
    expect(answer).toContain("車：https://www.google.com/maps/dir/?api=1&origin=35.681%2C139.767");
    expect(answer).toContain("travelmode=driving");
    expect(answer).toContain("電車：https://www.google.com/maps/dir/");
    expect(answer).toContain("travelmode=transit");
    expect(answer).toContain("徒歩：https://www.google.com/maps/dir/");
    expect(answer).toContain("travelmode=walking");
    expect(answer).toContain("自転車：https://www.google.com/maps/dir/");
    expect(answer).toContain("travelmode=bicycling");
  });

  it("adds a Flights link when the current place name is known", () => {
    const question = parseOriginDirectionsQuestion("ここから東京駅への行き方")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).toContain("飛行機（Google フライト）：https://www.google.com/travel/flights?q=");
  });

  it("adds a Flights link from a stated origin, and uses it in every mode link", () => {
    const question = parseOriginDirectionsQuestion("東京駅から長野駅への行き方を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, null)!;
    expect(answer).toContain("車：https://www.google.com/maps/dir/?api=1&origin=%E6%9D%B1%E4%BA%AC%E9%A7%85");
    expect(answer).toContain("飛行機（Google フライト）：https://www.google.com/travel/flights?q=");
    expect(decodeURIComponent(answer.split("travel/flights?q=")[1].split("\n")[0].replace(/\+/g, " "))).toContain("東京駅 から 長野駅");
  });

  it("offers the per-mode links without an origin when there is no location and no failure", () => {
    const question = parseOriginDirectionsQuestion("羽田空港への行き方")!;
    const answer = buildOriginDirectionsAnswer(question, null)!;
    expect(answer).toContain("端末の現在地が使われます");
    expect(answer).toContain("車：https://www.google.com/maps/dir/");
    expect(answer).toContain("自転車：https://www.google.com/maps/dir/");
    expect(answer).not.toContain("origin=");
    expect(answer).not.toContain("travel/flights");
  });

  it("keeps the single link when the question names a mode", () => {
    const question = parseOriginDirectionsQuestion("ここから長野駅まで車での行き方を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO)!;
    expect(answer).not.toContain("電車：");
    expect(answer).not.toContain("travelmode=transit");
  });
});

describe("buildOriginDirectionsAnswer — acquisition failure on record (Q13-01)", () => {
  it("leads with the failure and drops the device-location claim for a directions ask", () => {
    const question = parseOriginDirectionsQuestion("ここから東京駅への行き方")!;
    const answer = buildOriginDirectionsAnswer(question, null, "denied")!;
    expect(answer).toContain("位置情報の許可がないため、現在地は使えませんでした。");
    expect(answer).toContain("リンクには出発地が含まれていないため、開いた先で出発地を指定してください");
    expect(answer).not.toContain("端末の現在地が使われます");
    expect(answer).toContain("travelmode=driving");
    expect(answer).not.toContain("origin=");
  });

  it("answers a flight ask with the failure and the missing departure place", () => {
    const question = parseOriginDirectionsQuestion("福岡への飛行機を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, null, "timeout")!;
    expect(answer).toContain("現在地の取得に時間がかかったため、今回は使いませんでした。");
    expect(answer).toContain("飛行機の検索には出発地の地名が必要です");
  });

  it("still returns null for a flight ask with no origin and no failure", () => {
    const question = parseOriginDirectionsQuestion("福岡への飛行機を教えて")!;
    expect(buildOriginDirectionsAnswer(question, null, null)).toBeNull();
    expect(buildOriginDirectionsAnswer(question, null, undefined)).toBeNull();
  });

  it("ignores the failure when an origin is in hand", () => {
    const question = parseOriginDirectionsQuestion("ここから長野駅まで車での行き方を教えて")!;
    const answer = buildOriginDirectionsAnswer(question, TOKYO, "denied")!;
    expect(answer).toContain("現在地から長野駅への行き方です（車）");
    expect(answer).not.toContain("位置情報の許可がないため");
  });
});

describe("location-dependent detection and research queries", () => {
  it("detects questions that presume the current location", () => {
    expect(isOriginCurrentLocationDependent("近くのコンビニを教えて")).toBe(true);
    expect(isOriginCurrentLocationDependent("この辺の天気は？")).toBe(true);
    expect(isOriginCurrentLocationDependent("最寄り駅はどこですか")).toBe(true);
    expect(isOriginCurrentLocationDependent("長野市のコンビニを教えて")).toBe(false);
    expect(isOriginCurrentLocationDependent("明日の天気を教えて")).toBe(false);
  });

  it("appends the place name to a location-dependent research query only", () => {
    expect(buildOriginLocationAwareResearchQuery("近くのコンビニを教えて", { placeName: "長野県長野市" }))
      .toBe("近くのコンビニを教えて（現在地：長野県長野市）");
    expect(buildOriginLocationAwareResearchQuery("長野市の天気を教えて", { placeName: "東京都千代田区" }))
      .toBe("長野市の天気を教えて");
    expect(buildOriginLocationAwareResearchQuery("近くのコンビニを教えて", null))
      .toBe("近くのコンビニを教えて");
    expect(buildOriginLocationAwareResearchQuery("近くのコンビニを教えて", { placeName: null }))
      .toBe("近くのコンビニを教えて");
  });
});
