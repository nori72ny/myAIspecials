import { describe, expect, it } from "vitest";
import {
  classifyOriginDomainTier,
  composeOriginFxText,
  composeOriginMarketText,
  composeOriginWeatherText,
  convertOriginFxAmount,
  decodeOriginPageHtml,
  extractOriginPageText,
  windowOriginExtractText,
  extractTavilyPages,
  fetchFrankfurterRate,
  fetchJmaAreaTable,
  fetchJmaWeather,
  fetchStooqMarketQuotes,
  jmaPlaceCore,
  jmaWeatherCodeLabelJa,
  parseFrankfurterRate,
  parseJmaAreaTable,
  resolveJmaArea,
  isSafeHttpsUrl,
  OriginSearchProviderError,
  parseGdeltSeenDate,
  parseStooqQuotesCsv,
  searchCandidatePassesRescueRelevance,
  searchGdeltHeadlines,
  searchTavilySources,
  searchWikipediaSources,
  searchWikipediaSourcesObserved,
  type OriginFxRate,
  type OriginMarketQuoteRequest,
  type OriginSearchFetch,
  type OriginWeatherForecast,
} from "./originSearchProviders";

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(payload),
  };
}

interface RecordedCall {
  url: string;
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal };
}

function routedFetch(routes: Array<{ match: string; respond: (call: RecordedCall) => unknown }>) {
  const calls: RecordedCall[] = [];
  const fetchImpl: OriginSearchFetch = async (url, init) => {
    const call: RecordedCall = { url, init };
    calls.push(call);
    for (const route of routes) {
      if (url.includes(route.match)) return jsonResponse(route.respond(call));
    }
    throw new Error(`unexpected URL: ${url}`);
  };
  return { fetchImpl, calls };
}

const NOW = Date.parse("2026-11-07T12:00:00.000Z");

describe("isSafeHttpsUrl", () => {
  it("accepts ordinary https URLs on named hosts", () => {
    expect(isSafeHttpsUrl("https://www3.nhk.or.jp/news/html/20261107/example.html")).toBe(true);
    expect(isSafeHttpsUrl("https://en.wikipedia.org/wiki/Fuji")).toBe(true);
  });

  it("rejects non-https schemes, credentials, and localhost", () => {
    expect(isSafeHttpsUrl("http://example.com/page")).toBe(false);
    expect(isSafeHttpsUrl("https://user:pass@example.com/page")).toBe(false);
    expect(isSafeHttpsUrl("https://localhost/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://printer.localhost/admin")).toBe(false);
  });

  it("rejects IP-literal hosts, including normalized integer/hex IPv4 spellings", () => {
    expect(isSafeHttpsUrl("https://127.0.0.1/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isSafeHttpsUrl("https://192.168.1.1/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://10.0.0.5/internal")).toBe(false);
    expect(isSafeHttpsUrl("https://[::1]/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://[fe80::1]/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://2130706433/admin")).toBe(false);
    expect(isSafeHttpsUrl("https://0x7f.1/admin")).toBe(false);
  });
});

describe("JMA weather route", () => {
  // Subset of the official area table (www.jma.go.jp/bosai/common/const/
  // area.json), structurally faithful: offices -> class10s -> class15s
  // -> class20s parent chains. The full table carries every prefecture.
  const AREA_TABLE_PAYLOAD = {
    offices: {
      "016000": { name: "石狩・空知・後志地方", enName: "Ishikari Sorachi Shiribeshi", officeName: "札幌管区気象台", parent: "010100", children: ["016010", "016020", "016030"] },
      "130000": { name: "東京都", enName: "Tokyo", officeName: "気象庁", parent: "010300", children: ["130010", "130020"] },
      "140000": { name: "神奈川県", enName: "Kanagawa", officeName: "横浜地方気象台", parent: "010300", children: ["140010", "140020"] },
      "270000": { name: "大阪府", enName: "Osaka", officeName: "大阪管区気象台", parent: "010600", children: ["270000"] },
      "471000": { name: "沖縄本島地方", enName: "Okinawa Main Island", officeName: "沖縄気象台", parent: "011100", children: ["471010", "471020"] },
    },
    class10s: {
      "016010": { name: "石狩地方", enName: "Ishikari Region", parent: "016000", children: ["016011"] },
      "016020": { name: "空知地方", enName: "Sorachi Region", parent: "016000", children: ["016021"] },
      "016030": { name: "後志地方", enName: "Shiribeshi Region", parent: "016000", children: ["016031"] },
      "130010": { name: "東京地方", enName: "Tokyo Region", parent: "130000", children: ["130011", "130012"] },
      "130020": { name: "伊豆諸島北部", enName: "Northern Izu Islands", parent: "130000", children: ["130021"] },
      "140010": { name: "東部", enName: "Eastern Region", parent: "140000", children: ["140011"] },
      "140020": { name: "西部", enName: "Western Region", parent: "140000", children: ["140021"] },
      "270000": { name: "大阪府", enName: "Osaka", parent: "270000", children: ["270001"] },
      "471010": { name: "本島中南部", enName: "Central and Southern Okinawa Island", parent: "471000", children: ["471011"] },
      "471020": { name: "本島北部", enName: "Northern Okinawa Island", parent: "471000", children: ["471021"] },
    },
    class15s: {
      "016011": { name: "札幌市周辺", parent: "016010", children: ["0160111"] },
      "130011": { name: "２３区西部", parent: "130010", children: ["1300111"] },
      "130012": { name: "２３区東部", parent: "130010", children: ["1300121"] },
      "140011": { name: "横浜・川崎", parent: "140010", children: ["1400111"] },
      "270001": { name: "大阪市周辺", parent: "270000", children: ["2700011"] },
      "471011": { name: "那覇市周辺", parent: "471010", children: ["4710111"] },
    },
    class20s: {
      "0160111": { name: "札幌市", parent: "016011" },
      "1300111": { name: "新宿区", parent: "130011" },
      "1300121": { name: "千代田区", parent: "130012" },
      "1400111": { name: "横浜市", parent: "140011" },
      "2700011": { name: "大阪市", parent: "270001" },
      "4710111": { name: "那覇市", parent: "471011" },
    },
  };

  // Trimmed from the live bosai payload for 東京都 (130000) published
  // 2026-11-27 17:00 JST (real shape, captured 2026-11-27).
  const TOKYO_FORECAST_PAYLOAD = [
    {
      publishingOffice: "気象庁",
      reportDatetime: "2026-11-27T17:00:00+09:00",
      timeSeries: [
        {
          timeDefines: ["2026-11-27T17:00:00+09:00", "2026-11-28T00:00:00+09:00", "2026-11-29T00:00:00+09:00"],
          areas: [
            { area: { name: "東京地方", code: "130010" }, weatherCodes: ["111", "313", "100"], weathers: ["晴れ　夜 くもり 所により 夜遅く 雨", "雨　昼前　から　くもり", "晴れ"], winds: ["南の風", "南の風", "西の風"], waves: ["０．５メートル", "０．５メートル", "１メートル"] },
            { area: { name: "伊豆諸島北部", code: "130020" }, weatherCodes: ["114", "203", "101"], weathers: ["晴れ　後　くもり　夜遅く　雨", "くもり　時々　雨", "晴れ　時々　くもり"], winds: ["南西の風", "南の風", "西の風"], waves: ["２メートル", "２メートル", "３メートル"] },
          ],
        },
        {
          timeDefines: ["2026-11-27T18:00:00+09:00", "2026-11-28T00:00:00+09:00", "2026-11-28T06:00:00+09:00", "2026-11-28T12:00:00+09:00", "2026-11-28T18:00:00+09:00"],
          areas: [
            { area: { name: "東京地方", code: "130010" }, pops: ["20", "90", "60", "20", "10"] },
            { area: { name: "伊豆諸島北部", code: "130020" }, pops: ["60", "100", "40", "50", "10"] },
          ],
        },
        {
          timeDefines: ["2026-11-28T00:00:00+09:00", "2026-11-28T09:00:00+09:00"],
          areas: [
            { area: { name: "東京", code: "44132" }, temps: ["10", "20"] },
            { area: { name: "大島", code: "44172" }, temps: ["15", "20"] },
          ],
        },
      ],
    },
    {
      publishingOffice: "気象庁",
      reportDatetime: "2026-11-27T17:00:00+09:00",
      timeSeries: [
        {
          timeDefines: ["2026-11-28T00:00:00+09:00", "2026-11-29T00:00:00+09:00", "2026-11-30T00:00:00+09:00"],
          areas: [
            { area: { name: "東京地方", code: "130010" }, weatherCodes: ["313", "100", "101"], pops: ["", "10", "20"], reliabilities: ["", "", "A"] },
          ],
        },
        {
          timeDefines: ["2026-11-28T00:00:00+09:00", "2026-11-29T00:00:00+09:00", "2026-11-30T00:00:00+09:00"],
          areas: [
            { area: { name: "東京", code: "44132" }, tempsMin: ["", "7", "5"], tempsMinUpper: ["", "8", "6"], tempsMinLower: ["", "5", "3"], tempsMax: ["", "16", "16"], tempsMaxUpper: ["", "18", "18"], tempsMaxLower: ["", "14", "15"] },
          ],
        },
      ],
    },
  ];

  const TOKYO_OVERVIEW_PAYLOAD = {
    publishingOffice: "気象庁",
    reportDatetime: "2026-11-27T16:38:00+09:00",
    targetArea: "東京都",
    headlineText: "",
    text: " 関東甲信地方は、高気圧に緩やかに覆われています。\n\n 東京地方は、晴れています。",
  };

  const NOW_JMA = Date.parse("2026-11-27T12:00:00.000Z");
  const areaTable = () => {
    const table = parseJmaAreaTable(AREA_TABLE_PAYLOAD);
    if (!table) throw new Error("fixture area table must parse");
    return table;
  };

  describe("parseJmaAreaTable / fetchJmaAreaTable", () => {
    it("parses the official area table shape", () => {
      const table = areaTable();
      expect(table.offices["130000"]?.name).toBe("東京都");
      expect(table.class10s["130010"]?.parent).toBe("130000");
      expect(table.class20s["1300111"]?.name).toBe("新宿区");
    });

    it("rejects payloads without offices/class10s", () => {
      expect(parseJmaAreaTable(null)).toBeNull();
      expect(parseJmaAreaTable({})).toBeNull();
      expect(parseJmaAreaTable({ offices: {}, class10s: {} })).toBeNull();
    });

    it("fetches and parses the area table from the official URL", async () => {
      const { fetchImpl, calls } = routedFetch([
        { match: "bosai/common/const/area.json", respond: () => AREA_TABLE_PAYLOAD },
      ]);
      const table = await fetchJmaAreaTable({ fetchImpl });
      expect(calls[0]?.url).toBe("https://www.jma.go.jp/bosai/common/const/area.json");
      expect(table.offices["270000"]?.name).toBe("大阪府");
    });
  });

  describe("jmaPlaceCore", () => {
    it("strips one administrative suffix or 地方 when a real base precedes it", () => {
      expect(jmaPlaceCore("東京都")).toBe("東京");
      expect(jmaPlaceCore("大阪府")).toBe("大阪");
      expect(jmaPlaceCore("京都府")).toBe("京都");
      expect(jmaPlaceCore("大阪市")).toBe("大阪");
      expect(jmaPlaceCore("東京地方")).toBe("東京");
    });

    it("keeps 京都 intact: its trailing 都 is part of the proper name", () => {
      expect(jmaPlaceCore("京都")).toBe("京都");
    });
  });

  describe("resolveJmaArea", () => {
    it("resolves prefecture names to their office and primary subdivision", () => {
      const table = areaTable();
      expect(resolveJmaArea(table, "東京")).toMatchObject({ officeCode: "130000", class10Code: "130010", class10Name: "東京地方" });
      expect(resolveJmaArea(table, "東京都")).toMatchObject({ officeCode: "130000", class10Code: "130010" });
      expect(resolveJmaArea(table, "大阪")).toMatchObject({ officeCode: "270000", class10Code: "270000" });
      expect(resolveJmaArea(table, "大阪市")).toMatchObject({ officeCode: "270000", class10Code: "270000" });
    });

    it("resolves city and ward names by walking the parent chain", () => {
      const table = areaTable();
      expect(resolveJmaArea(table, "札幌")).toMatchObject({ officeCode: "016000", class10Code: "016010", class10Name: "石狩地方" });
      expect(resolveJmaArea(table, "横浜")).toMatchObject({ officeCode: "140000", class10Code: "140010" });
      expect(resolveJmaArea(table, "新宿")).toMatchObject({ officeCode: "130000", class10Code: "130010" });
      expect(resolveJmaArea(table, "那覇")).toMatchObject({ officeCode: "471000", class10Code: "471010" });
    });

    it("resolves 沖縄 by unique prefix and 北海道 to the Sapporo office", () => {
      const table = areaTable();
      expect(resolveJmaArea(table, "沖縄")).toMatchObject({ officeCode: "471000", class10Code: "471010" });
      expect(resolveJmaArea(table, "北海道")).toMatchObject({ officeCode: "016000", class10Code: "016010" });
    });

    it("resolves subdivision names directly", () => {
      const table = areaTable();
      expect(resolveJmaArea(table, "石狩地方")).toMatchObject({ officeCode: "016000", class10Code: "016010" });
      expect(resolveJmaArea(table, "東京地方")).toMatchObject({ officeCode: "130000", class10Code: "130010" });
    });

    it("returns null for non-Japanese and unknown places instead of guessing", () => {
      const table = areaTable();
      expect(resolveJmaArea(table, "ロンドン")).toBeNull();
      expect(resolveJmaArea(table, "存在しない場所")).toBeNull();
      expect(resolveJmaArea(table, "")).toBeNull();
    });
  });

  describe("jmaWeatherCodeLabelJa", () => {
    it("labels the standard code patterns and refuses unknown codes", () => {
      expect(jmaWeatherCodeLabelJa(100)).toBe("晴れ");
      expect(jmaWeatherCodeLabelJa(101)).toBe("晴れ時々くもり");
      expect(jmaWeatherCodeLabelJa(111)).toBe("晴れ後くもり");
      expect(jmaWeatherCodeLabelJa(200)).toBe("くもり");
      expect(jmaWeatherCodeLabelJa(313)).toBe("雨後時々晴れ");
      expect(jmaWeatherCodeLabelJa(402)).toBe("雪一時晴れ");
      expect(jmaWeatherCodeLabelJa(999)).toBe("不明");
    });
  });

  describe("fetchJmaWeather", () => {
    const routes = [
      { match: "bosai/forecast/data/forecast/130000.json", respond: () => TOKYO_FORECAST_PAYLOAD },
      { match: "bosai/forecast/data/overview_forecast/130000.json", respond: () => TOKYO_OVERVIEW_PAYLOAD },
    ];

    it("parses the short-term and weekly elements into days", async () => {
      const { fetchImpl, calls } = routedFetch(routes);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      const forecast = await fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA });
      expect(calls.map((call) => call.url)).toEqual([
        "https://www.jma.go.jp/bosai/forecast/data/forecast/130000.json",
        "https://www.jma.go.jp/bosai/forecast/data/overview_forecast/130000.json",
      ]);
      expect(forecast.place).toBe("東京");
      expect(forecast.region).toBe("東京地方");
      expect(forecast.publishingOffice).toBe("気象庁");
      expect(forecast.reportDatetime).toBe("2026-11-27T17:00:00+09:00");
      expect(forecast.sourceUrl).toBe("https://www.jma.go.jp/bosai/forecast/");
      expect(forecast.days).toHaveLength(4);
      // Today: JMA's own weather text (whitespace-normalized), the one
      // 6-hour pop slot of the day, and no temperatures (the 17:00
      // release publishes temps for tomorrow onward — not invented).
      expect(forecast.days[0]).toMatchObject({
        date: "2026-11-27",
        weatherCode: 111,
        weatherLabel: "晴れ 夜 くもり 所により 夜遅く 雨",
        minC: null,
        maxC: null,
        precipitationProbabilityMaxPercent: 20,
      });
      // Tomorrow: short-term temps (00:00 define = low, 09:00 = high)
      // and the max of the day's 6-hour pops.
      expect(forecast.days[1]).toMatchObject({
        date: "2026-11-28",
        weatherCode: 313,
        weatherLabel: "雨 昼前 から くもり",
        minC: 10,
        maxC: 20,
        precipitationProbabilityMaxPercent: 90,
      });
      // Day after: weekly temps/pops take over.
      expect(forecast.days[2]).toMatchObject({
        date: "2026-11-29",
        weatherCode: 100,
        weatherLabel: "晴れ",
        minC: 7,
        maxC: 16,
        precipitationProbabilityMaxPercent: 10,
      });
      // Weekly-only day: the label comes from the weather code table.
      expect(forecast.days[3]).toMatchObject({
        date: "2026-11-30",
        weatherCode: 101,
        weatherLabel: "晴れ時々くもり",
        minC: 5,
        maxC: 16,
        precipitationProbabilityMaxPercent: 20,
      });
      expect(forecast.overviewText).toContain("東京地方は、晴れています。");
    });

    it("composes a deterministic answer text with JMA attribution", async () => {
      const { fetchImpl } = routedFetch(routes);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      const forecast = await fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA });
      const text = composeOriginWeatherText(forecast);
      expect(text).toContain("東京（東京地方）の天気");
      expect(text).toContain("発表: 気象庁 11/27 17:00発表");
      // §108 DR-P91: a day whose temperatures the data does not
      // carry shows both slots as 記載なし (previously the temps
      // part was dropped silently, which read as if no minimum
      // existed).
      expect(text).toContain("今日（11/27）: 晴れ 夜 くもり 所により 夜遅く 雨、最高 記載なし / 最低 記載なし、降水確率 最大20%");
      expect(text).toContain("明日（11/28）: 雨 昼前 から くもり、最高 20°C / 最低 10°C、降水確率 最大90%");
      expect(text).toContain("概況:");
      expect(text).toContain("出典: [気象庁](https://www.jma.go.jp/bosai/forecast/)");
      expect(text).not.toContain("Open-Meteo");
      // DR-W03: the source line must not carry a bare URL inside
      // parentheses — the display layer shortens a bare-URL link
      // label to the hostname, which made the line read as an
      // unfinished fragment in the rendered answer.
      const sourceLine = text.split("\n").find((line) => line.startsWith("出典:"));
      expect(sourceLine).toBeDefined();
      expect(sourceLine).not.toMatch(/（https?:\/\//);
      expect(sourceLine).toContain("の気象データ。取得日時:");
    });

    it("still serves the forecast when the overview fetch fails", async () => {
      const { fetchImpl } = routedFetch([
        routes[0] as (typeof routes)[number],
        { match: "overview_forecast", respond: () => { throw new Error("boom"); } },
      ]);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      const forecast = await fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA });
      expect(forecast.days).toHaveLength(4);
      expect(forecast.overviewText).toBeUndefined();
      expect(composeOriginWeatherText(forecast)).not.toContain("概況:");
    });

    it("fails with invalid-response on a malformed forecast payload", async () => {
      const { fetchImpl } = routedFetch([
        { match: "bosai/forecast/data/forecast/130000.json", respond: () => ({ unexpected: true }) },
        { match: "overview_forecast", respond: () => TOKYO_OVERVIEW_PAYLOAD },
      ]);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      await expect(fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA })).rejects.toMatchObject({
        name: "OriginSearchProviderError",
        providerId: "jma",
        code: "invalid-response",
      });
    });

    it("propagates an HTTP failure of the forecast fetch", async () => {
      const fetchImpl: OriginSearchFetch = async () => jsonResponse({ reason: "upstream boom" }, 500);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      await expect(fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA })).rejects.toMatchObject({
        name: "OriginSearchProviderError",
        providerId: "jma",
        code: "http",
        status: 500,
      });
    });

    // DR-W01 (register §38): the 05:00 report's temps series carries
    // a 00:00 slot for TODAY whose value is not the day's forecast
    // minimum (real 2026-12-03 05:00 Tokyo payload, trimmed:
    // defines [today 09:00, today 00:00, tomorrow 00:00, tomorrow
    // 09:00], temps ["19","19","8","16"] — the measured production
    // answer served the stale 19 as today's minimum). The stale
    // slot is dropped; tomorrow's future 00:00 minimum stands.
    const TOKYO_FORECAST_PAYLOAD_0500 = [
      {
        publishingOffice: "気象庁",
        reportDatetime: "2026-12-03T05:00:00+09:00",
        timeSeries: [
          {
            timeDefines: ["2026-12-03T05:00:00+09:00", "2026-12-04T00:00:00+09:00", "2026-12-05T00:00:00+09:00"],
            areas: [
              { area: { name: "東京地方", code: "130010" }, weatherCodes: ["101", "100", "100"], weathers: ["晴れ　時々　くもり", "晴れ", "晴れ"], winds: ["北の風", "北の風", "北の風"], waves: ["０．５メートル", "０．５メートル", "０．５メートル"] },
            ],
          },
          {
            timeDefines: ["2026-12-03T06:00:00+09:00", "2026-12-03T12:00:00+09:00", "2026-12-03T18:00:00+09:00", "2026-12-04T00:00:00+09:00"],
            areas: [
              { area: { name: "東京地方", code: "130010" }, pops: ["0", "0", "0", "0"] },
            ],
          },
          {
            timeDefines: ["2026-12-03T09:00:00+09:00", "2026-12-03T00:00:00+09:00", "2026-12-04T00:00:00+09:00", "2026-12-04T09:00:00+09:00"],
            areas: [
              { area: { name: "東京", code: "44132" }, temps: ["19", "19", "8", "16"] },
            ],
          },
        ],
      },
      {
        publishingOffice: "気象庁",
        reportDatetime: "2026-12-03T05:00:00+09:00",
        timeSeries: [
          {
            timeDefines: ["2026-12-04T00:00:00+09:00", "2026-12-05T00:00:00+09:00", "2026-12-06T00:00:00+09:00"],
            areas: [
              { area: { name: "東京地方", code: "130010" }, weatherCodes: ["100", "100", "101"], pops: ["0", "0", "10"], reliabilities: ["A", "A", ""] },
            ],
          },
          {
            timeDefines: ["2026-12-04T00:00:00+09:00", "2026-12-05T00:00:00+09:00", "2026-12-06T00:00:00+09:00"],
            areas: [
              { area: { name: "東京", code: "44132" }, tempsMin: ["", "7", "6"], tempsMinUpper: ["", "8", "7"], tempsMinLower: ["", "6", "5"], tempsMax: ["", "15", "14"], tempsMaxUpper: ["", "17", "16"], tempsMaxLower: ["", "13", "12"] },
            ],
          },
        ],
      },
    ];

    it("drops the 05:00 report's stale same-day 00:00 slot instead of serving it as today's minimum (DR-W01)", async () => {
      const { fetchImpl } = routedFetch([
        { match: "bosai/forecast/data/forecast/130000.json", respond: () => TOKYO_FORECAST_PAYLOAD_0500 },
        { match: "overview_forecast", respond: () => TOKYO_OVERVIEW_PAYLOAD },
      ]);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      const forecast = await fetchJmaWeather(area, { fetchImpl, nowMs: Date.parse("2026-12-03T00:00:00.000Z") });
      // Today: the day's high stands; the stale 19 is NOT the minimum
      // and the weekly element publishes no minimum for today either,
      // so no minimum is presented (never invented).
      expect(forecast.days[0]).toMatchObject({ date: "2026-12-03", maxC: 19, minC: null });
      // Tomorrow: the future 00:00 slot is the real minimum.
      expect(forecast.days[1]).toMatchObject({ date: "2026-12-04", maxC: 16, minC: 8 });
      const text = composeOriginWeatherText(forecast);
      expect(text).toContain("今日（12/3）");
      expect(text).not.toContain("最低 19°C");
    });

    it("never presents a minimum above the maximum: the impossible minimum is dropped (DR-W01 guard)", async () => {
      const brokenWeekly = structuredClone(TOKYO_FORECAST_PAYLOAD);
      const weeklyTemps = (brokenWeekly[1] as { timeSeries: Array<{ areas: Array<{ tempsMin?: string[]; tempsMax?: string[] }> }> }).timeSeries[1]?.areas[0];
      if (!weeklyTemps || !weeklyTemps.tempsMin || !weeklyTemps.tempsMax) throw new Error("fixture shape");
      // 2026-11-29 weekly pair inverted: min 16 over max 7.
      weeklyTemps.tempsMin[1] = "16";
      weeklyTemps.tempsMax[1] = "7";
      const { fetchImpl } = routedFetch([
        { match: "bosai/forecast/data/forecast/130000.json", respond: () => brokenWeekly },
        { match: "overview_forecast", respond: () => TOKYO_OVERVIEW_PAYLOAD },
      ]);
      const area = resolveJmaArea(areaTable(), "東京");
      if (!area) throw new Error("東京 must resolve");
      const forecast = await fetchJmaWeather(area, { fetchImpl, nowMs: NOW_JMA });
      expect(forecast.days[2]).toMatchObject({ date: "2026-11-29", maxC: 7, minC: null });
    });
  });

  // §108 DR-P91 (2026-12-07): the production answer printed
  // 発表 12/7 11:00 next to 取得日時 12/7 10:48 — a report time
  // after the retrieval time (JMA posts the next report's JSON
  // slightly early). The report time is displayed only when it is
  // a valid instant no later than the retrieval instant, and a
  // temperature the data does not carry is shown as 記載なし.
  describe("composeOriginWeatherText (§108 DR-P91)", () => {
    const baseForecast = (overrides: Partial<OriginWeatherForecast>): OriginWeatherForecast => ({
      place: "東京",
      region: "東京地方",
      publishingOffice: "気象庁",
      reportDatetime: "2026-12-07T05:00:00+09:00",
      days: [
        { date: "2026-12-07", weatherCode: 100, weatherLabel: "晴れ", maxC: 14, minC: null, precipitationProbabilityMaxPercent: 10 },
        { date: "2026-12-08", weatherCode: 100, weatherLabel: "晴れ", maxC: 0, minC: 0, precipitationProbabilityMaxPercent: 0 },
      ],
      retrievedAt: "2026-12-07T10:48:00+09:00",
      sourceUrl: "https://www.jma.go.jp/bosai/forecast/",
      ...overrides,
    });

    it("does not display a report time later than the retrieval time (the production shape)", () => {
      const text = composeOriginWeatherText(baseForecast({ reportDatetime: "2026-12-07T11:00:00+09:00" }));
      expect(text).not.toContain("発表");
      expect(text).not.toContain("11:00");
      // The forecast itself is kept, and the retrieval time is
      // never relabelled as the report time.
      expect(text).toContain("今日（12/7）: 晴れ");
      expect(text).toContain("取得日時: 12/7 10:48");
    });

    it("does not display an invalid report datetime", () => {
      const text = composeOriginWeatherText(baseForecast({ reportDatetime: "not-a-datetime" }));
      expect(text).not.toContain("発表");
      expect(text).toContain("今日（12/7）: 晴れ");
    });

    it("displays a report time no later than the retrieval time", () => {
      const text = composeOriginWeatherText(baseForecast({}));
      expect(text).toContain("発表: 気象庁 12/7 5:00発表");
    });

    it("shows a missing temperature as 記載なし and keeps 0°C as a real value", () => {
      const text = composeOriginWeatherText(baseForecast({}));
      expect(text).toContain("最高 14°C / 最低 記載なし");
      expect(text).toContain("最高 0°C / 最低 0°C");
      expect(text).not.toContain("最高 記載なし / 最低 0°C");
    });

    it("shows a missing maximum as 記載なし", () => {
      const text = composeOriginWeatherText(baseForecast({
        days: [
          { date: "2026-12-07", weatherCode: 100, weatherLabel: "晴れ", maxC: null, minC: 3, precipitationProbabilityMaxPercent: 10 },
        ],
      }));
      expect(text).toContain("最高 記載なし / 最低 3°C");
    });
  });
});

describe("searchGdeltHeadlines", () => {
  it("parses articles, converts seendate, drops unsafe URLs and duplicate domains", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.gdeltproject.org",
        respond: () => ({
          articles: [
            { url: "https://www3.nhk.or.jp/news/html/20261107/k1001.html", title: "主要ニュース1", domain: "nhk.or.jp", seendate: "20261107T103000Z" },
            { url: "https://www3.nhk.or.jp/news/html/20261107/k1002.html", title: "同じドメインの続報", domain: "nhk.or.jp", seendate: "20261107T113000Z" },
            { url: "http://insecure.example.com/story", title: "httpは除外", domain: "example.com", seendate: "20261107T113000Z" },
            { url: "https://www.asahi.com/articles/DA3S1.html", title: "主要ニュース2", domain: "asahi.com", seendate: "20261107T093000Z" },
          ],
        }),
      },
    ]);
    const sources = await searchGdeltHeadlines("日本 ニュース", { fetchImpl });
    expect(sources).toHaveLength(2);
    expect(sources[0]?.publishedAt).toBe("2026-11-07T10:30:00Z");
    expect(sources[0]?.authorityTier).toBe("major-news");
    expect(sources[0]?.excerpt).toBe("主要ニュース1");
    expect(sources.every((source) => source.url.startsWith("https://"))).toBe(true);
  });

  it("parses only the documented seendate shape", () => {
    expect(parseGdeltSeenDate("20261107T103000Z")).toBe("2026-11-07T10:30:00Z");
    expect(parseGdeltSeenDate("2026-11-07")).toBeUndefined();
    expect(parseGdeltSeenDate(undefined)).toBeUndefined();
  });
});

describe("searchWikipediaSources", () => {
  it("returns encyclopedia sources with revision timestamps and a policy User-Agent", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [{ key: "光合成", title: "光合成", excerpt: "<span>光合成</span>は植物が光エネルギーを使う反応。" }],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({
          html_url: "https://ja.wikipedia.org/wiki/光合成",
          latest: { timestamp: "2026-10-01T00:00:00Z" },
        }),
      },
    ]);
    const sources = await searchWikipediaSources("光合成 とは", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(sources[0]?.domain).toBe("ja.wikipedia.org");
    expect(sources[0]?.publishedAt).toBe("2026-10-01T00:00:00Z");
    expect(sources[0]?.excerpt).toContain("植物が光エネルギーを使う反応");
    expect(calls[0]?.init?.headers?.["User-Agent"]).toContain("ORIGIN-Personal");
  });

  it("keeps the canonical /wiki/ URL even when the bare metadata returns the REST html_url (DR-P27)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [{ key: "光合成", title: "光合成", excerpt: "光合成は植物が光エネルギーを使う反応。" }],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({
          // The live API's html_url is the REST representation URL.
          html_url: "https://ja.wikipedia.org/w/rest.php/v1/page/%E5%85%89%E5%90%88%E6%88%90/html",
          latest: { timestamp: "2026-10-01T00:00:00Z" },
        }),
      },
    ]);
    const sources = await searchWikipediaSources("光合成 とは", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(sources[0]?.url).toBe("https://ja.wikipedia.org/wiki/%E5%85%89%E5%90%88%E6%88%90");
    expect(sources[0]?.url).not.toContain("rest.php");
    // The revision timestamp from the same metadata is still used.
    expect(sources[0]?.publishedAt).toBe("2026-10-01T00:00:00Z");
  });

  it("decodes HTML entities in a single pass without double-decoding", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [{
            key: "Tom_and_Jerry",
            title: "Tom &amp; Jerry &#39;Best&#39; &quot;Show&quot;",
            excerpt: "A &amp; B &lt;x&gt; &amp;lt;",
          }],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({
          html_url: "https://en.wikipedia.org/wiki/Tom_and_Jerry",
          latest: { timestamp: "2026-10-01T00:00:00Z" },
        }),
      },
    ]);
    const sources = await searchWikipediaSources("Tom and Jerry", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(sources[0]?.title).toBe("Tom & Jerry 'Best' \"Show\"");
    // "&amp;lt;" is doubly-encoded text: it must decode once to the literal
    // string "&lt;", never collapse further into "<".
    expect(sources[0]?.excerpt).toBe("A & B <x> &lt;");
  });

  it("records the search rank as a descending provider score on the 0..1 scale", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "東京", title: "東京", excerpt: "東京は日本の首都である。" },
            { key: "東京都", title: "東京都", excerpt: "東京都は日本の都道府県の一つである。" },
            { key: "東京駅", title: "東京駅", excerpt: "東京駅は東京都にある鉄道駅である。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("東京", { fetchImpl });
    expect(sources.map((source) => source.title)).toEqual(["東京", "東京都", "東京駅"]);
    expect(sources[0]?.providerScore).toBe(1);
    expect(sources[1]?.providerScore).toBeCloseTo(2 / 3);
    expect(sources[2]?.providerScore).toBeCloseTo(1 / 3);
  });

  it("screens out a candidate whose title and excerpt miss the query topic, before fetching its metadata", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "富士山", title: "富士山", excerpt: "富士山は日本の活火山で、標高は3,775.51メートルである。" },
            { key: "ゆるキャン△", title: "ゆるキャン△", excerpt: "ゆるキャン△は、あfろによる日本の漫画作品。女子高生が野外活動でキャンプを楽しむ物語。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("富士山 標高", { fetchImpl });
    // The on-topic hit survives unchanged; the off-topic hit is dropped and
    // its bare-metadata endpoint is never requested.
    expect(sources.map((source) => source.title)).toEqual(["富士山"]);
    expect(sources[0]?.providerScore).toBe(1);
    const bareCalls = calls.filter((call) => call.url.includes("/w/rest.php/v1/page/"));
    expect(bareCalls).toHaveLength(1);
  });

  it("does not screen out the asked-about article when a generic word fuses with the attribute term (DR-P30)", async () => {
    // Production F4 shape: the query 「エベレストの現在の公式標高」
    // yields the run 公式標高 — 公式 is a generic word, 標高 the
    // topic word, but the run extractor cannot split them. Fused,
    // the term matched nothing in the article (its lead says 標高,
    // never 公式標高) and the screen dropped it 3/3. The generic
    // prefix is stripped at term extraction, so the terms are
    // エベレスト / 標高 and the article passes on its own words.
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "エベレスト", title: "エベレスト", excerpt: "エベレストはヒマラヤ山脈にある世界最高峰の山である。標高は8,848.86メートルと発表された。" },
            { key: "ゆるキャン△", title: "ゆるキャン△", excerpt: "ゆるキャン△は、あfろによる日本の漫画作品。女子高生が野外活動でキャンプを楽しむ物語。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("エベレストの現在の公式標高", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toEqual(["エベレスト"]);
    expect(outcome.screenedOutCount).toBe(1);
    // The search itself is issued with the split terms.
    expect(calls[0]?.url).toContain(encodeURIComponent("エベレスト 標高"));
  });

  it("keeps the answer article for a superlative name question whose category noun is a single kanji (DR-P81, §98)", async () => {
    // Production ecc2072a, daily patrol 2026-12-05: 「世界で一番
    // 深い湖の名前を教えてください。」 abstained, showing
    // unrelated sources （異世界食堂). The topic terms were
    // 世界 / 一番深 / 名前 — the run extractor drops the single
    // kanji 湖, and the fused qualifier run 一番深 never occurs
    // in natural text （最も深い is the phrasing), so the
    // retrieval query missed the word the answer's title is
    // built on and the screen dropped バイカル湖 on the title
    // branch. The §72 category noun is now a topic term (the
    // screen still keys on it), and the search itself is issued
    // as the two natural phrasings of the superlative — the
    // dual-query half of DR-P81 below.
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "バイカル湖", title: "バイカル湖", excerpt: "バイカル湖は、ロシアのシベリア南部にある湖で、世界で最も深い湖である。" },
            { key: "異世界食堂", title: "異世界食堂", excerpt: "異世界食堂は、異世界の人々が集う食堂を描いた作品。世界観が人気を集めた。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("世界で一番深い湖の名前を教えてください。", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toEqual(["バイカル湖"]);
    expect(outcome.screenedOutCount).toBe(1);
    const searchCalls = calls.filter((call) => call.url.includes("/w/rest.php/v1/search/page"));
    expect(searchCalls.map((call) => call.url)).toEqual([
      expect.stringContaining(encodeURIComponent("世界で一番深い湖")),
      expect.stringContaining(encodeURIComponent("世界 最も深い 湖")),
      expect.stringContaining(encodeURIComponent("世界 一番深い 湖")),
    ]);
  });

  it("keeps the answer article for the sibling river shape (DR-P81, §98)", async () => {
    // Same mechanism, different category: 「日本で一番長い川は
    // どこですか」 yields 日本 / 一番長, and the title 信濃川
    // carries neither — only the category noun 川 lets the
    // screen see it.
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "信濃川", title: "信濃川", excerpt: "信濃川は、日本で一番長い川である。全長は367キロメートル。" },
            { key: "川の流れのように", title: "川の流れのように", excerpt: "川の流れのように、は美空ひばりの楽曲である。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("日本で一番長い川はどこですか", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toEqual(["信濃川"]);
    expect(outcome.screenedOutCount).toBe(1);
  });

  it("merges the superlative phrasings so the answer enters from the phrasing that ranks it (DR-P81, §98)", async () => {
    // The real ranking (measured 2026-12-05) puts バイカル湖
    // third for 「世界 最も深い 湖」 and nowhere in the top ranks
    // for the other phrasings; the river is the mirror image, won
    // by its own unspaced phrase. No phrasing may be dropped: the
    // route issues all three and interleaves the rankings before
    // the screen.
    const { fetchImpl, calls } = routedFetch([
      {
        match: encodeURIComponent("世界で一番深い湖"),
        respond: () => ({
          pages: [
            { key: "チチカカ湖", title: "チチカカ湖", excerpt: "チチカカ湖は、ペルーとボリビアにまたがる湖である。" },
            { key: "世界一の一覧", title: "世界一の一覧", excerpt: "世界一の一覧は、世界で最も深い湖など、世界一の事物をまとめた一覧である。" },
            { key: "摩周湖", title: "摩周湖", excerpt: "摩周湖は、北海道にある湖である。" },
          ],
        }),
      },
      {
        match: encodeURIComponent("世界 一番深い 湖"),
        respond: () => ({
          pages: [
            { key: "チチカカ湖", title: "チチカカ湖", excerpt: "チチカカ湖は、ペルーとボリビアにまたがる湖である。" },
            { key: "ワシントン州", title: "ワシントン州", excerpt: "ワシントン州は、アメリカ合衆国の州である。" },
          ],
        }),
      },
      {
        match: encodeURIComponent("世界 最も深い 湖"),
        respond: () => ({
          pages: [
            { key: "湖沼", title: "湖沼", excerpt: "湖沼は、湖と沼の総称で、世界各地に分布する。" },
            { key: "五大湖", title: "五大湖", excerpt: "五大湖は、北アメリカ大陸にある5つの湖の総称である。" },
            { key: "バイカル湖", title: "バイカル湖", excerpt: "バイカル湖は、ロシアのシベリア南部にある湖で、世界で最も深い湖である。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("世界で一番深い湖の名前を教えてください。", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toContain("バイカル湖");
    const searchCalls = calls.filter((call) => call.url.includes("/w/rest.php/v1/search/page"));
    expect(searchCalls).toHaveLength(3);
  });

  it("reads the superlative phrasings deeper so a low-ranked answer article enters the pool (2026-12-10)", async () => {
    // Live measurement 2026-12-10: for 「日本で一番大きい湖は
    // どこですか」 the answer article 琵琶湖 ranks seventh to
    // eighth on the question's own phrasings — below the old
    // top-3 depth — so the pool held only generic overview
    // articles and the run abstained. The searches now read to
    // depth 8; the screen downstream is unchanged.
    const generic = (n: number) => ({
      key: `汎用${n}`,
      title: `汎用${n}`,
      excerpt: `汎用${n}は湖に関する一般的な記事である。湖の分類を説明する。`,
    });
    const { fetchImpl, calls } = routedFetch([
      {
        match: encodeURIComponent("日本で一番大きい湖"),
        respond: () => ({
          pages: [
            generic(1), generic(2), generic(3), generic(4), generic(5), generic(6),
            { key: "琵琶湖", title: "琵琶湖", excerpt: "琵琶湖は、滋賀県にある日本最大の面積と貯水量を持つ湖である。" },
            generic(8),
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({ pages: [generic(1)] }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("日本で一番大きい湖はどこですか", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toContain("琵琶湖");
    const searchCalls = calls.filter((call) => call.url.includes("/w/rest.php/v1/search/page"));
    expect(searchCalls).toHaveLength(3);
    for (const call of searchCalls) expect(call.url).toContain("limit=8");
  });

  // DR-P17 round 3 (2026-11-30): the REST search excerpt is a
  // ~160-char snippet window — too thin to carry the values a data /
  // comparison question asks for, and the Tavily-only extract stage
  // cannot widen it when Tavily is exhausted. The route now widens
  // thin excerpts itself with one batched keyless extracts call.
  it("widens a thin search snippet from the article extract (keyless enrichment)", async () => {
    const lead = "大阪市は、大阪府の府庁所在地および政令指定都市である。人口は約275万人で、面積は225.31平方キロメートルである。";
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [{ key: "大阪市", title: "大阪市", excerpt: "大阪市は大阪府の府庁所在地である。人口の多い都市。" }],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({
          html_url: "https://ja.wikipedia.org/wiki/大阪市",
          latest: { timestamp: "2026-10-01T00:00:00Z" },
        }),
      },
      {
        match: "/w/api.php",
        respond: () => ({ query: { pages: [{ title: "大阪市", extract: lead.repeat(12) }] } }),
      },
    ]);
    const sources = await searchWikipediaSources("大阪市 人口", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(sources[0]?.excerpt).toContain("面積は225.31平方キロメートル");
    expect(sources[0]?.excerpt.length).toBeGreaterThan(600);
    expect(sources[0]?.evidenceLevel).toBe("extracted");
    expect(calls.some((call) => call.url.includes("/w/api.php"))).toBe(true);
  });

  it("keeps the search snippet when the extracts call fails", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [{ key: "大阪市", title: "大阪市", excerpt: "大阪市は大阪府の府庁所在地である。人口の多い都市。" }],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
      // No /w/api.php route: routedFetch throws, enrichment must absorb it.
    ]);
    const sources = await searchWikipediaSources("大阪市 人口", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(sources[0]?.excerpt).toContain("府庁所在地である");
    expect(sources[0]?.evidenceLevel).toBe("snippet");
  });

  it("does not call the extracts API when the snippet is already thick", async () => {
    const thick = "光合成は植物が光エネルギーを使う反応である。".repeat(40);
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({ pages: [{ key: "光合成", title: "光合成", excerpt: thick }] }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("光合成 とは", { fetchImpl });
    expect(sources).toHaveLength(1);
    expect(calls.some((call) => call.url.includes("/w/api.php"))).toBe(false);
    expect(sources[0]?.evidenceLevel).toBe("snippet");
  });

  it("reports the screen drop with domain / tier tallies in the observed variant (案1)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "富士山", title: "富士山", excerpt: "富士山は日本の活火山で、標高は3,775.51メートルである。" },
            { key: "ゆるキャン△", title: "ゆるキャン△", excerpt: "ゆるキャン△は、あfろによる日本の漫画作品。女子高生が野外活動でキャンプを楽しむ物語。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const outcome = await searchWikipediaSourcesObserved("富士山 標高", { fetchImpl });
    expect(outcome.sources.map((source) => source.title)).toEqual(["富士山"]);
    expect(outcome.screenedOutCount).toBe(1);
    expect(outcome.screenedOutDomainCounts).toEqual({ "ja.wikipedia.org": 1 });
    expect(outcome.screenedOutTierCounts).toEqual({ official: 0, "major-news": 0, specialist: 1, general: 0 });
  });

  it("returns no sources when every candidate misses the query topic", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            { key: "鬼滅の刃", title: "鬼滅の刃", excerpt: "鬼滅の刃は、吾峠呼世晴による日本の漫画作品である。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("都道府県 面積", { fetchImpl });
    expect(sources).toEqual([]);
    expect(calls.filter((call) => call.url.includes("/w/rest.php/v1/page/"))).toHaveLength(0);
  });

  it("searches with the topic terms only and keeps the on-topic article for a goal-shaped query", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          // The live API's actual top 3 for the shaped query
          // "富士山 標高" (captured 2026-11-11, excerpts trimmed).
          pages: [
            { key: "富士山", title: "富士山", excerpt: "富士山北麓の一部地域（現在の山梨県富士吉田市など）では、富士山の標高2600 m付近に現れる農鳥（のうとり）の出現する時期によって、農作物の豊作・凶作を判断する言い伝えがある。" },
            { key: "富士山有料道路", title: "富士山有料道路", excerpt: "山梨県南都留郡富士河口湖町船津から、富士山の北斜面を登って富士山五合目（吉田口五合目）までの、延長約29.5キロメートル、標高差約1200メートルの山岳ドライブウェイである。" },
            { key: "山", title: "山", excerpt: "日本国内では、最高峰は富士山（標高3,776m）である。対してもっとも低い山は仙台市の日和山（標高3m）であるが、山の定義によりとらえ方はさまざまである。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("富士山の標高について簡単に調べて、2〜3行でまとめてください", { fetchImpl });
    // The request carries the topic terms only, not the goal sentence.
    const searchCall = calls.find((call) => call.url.includes("/w/rest.php/v1/search/page"));
    expect(searchCall).toBeDefined();
    expect(new URL(searchCall!.url).searchParams.get("q")).toBe("富士山 標高");
    // "山" matches both topic terms in its excerpt but neither in its
    // title, so it is screened out; the on-topic hits survive in rank
    // order and only they consume metadata fetches.
    expect(sources.map((source) => source.title)).toEqual(["富士山", "富士山有料道路"]);
    expect(sources[0]?.providerScore).toBe(1);
    expect(calls.filter((call) => call.url.includes("/w/rest.php/v1/page/"))).toHaveLength(2);
  });

  it("screens out the production hit whose lead merely mentions the topic terms (a different mountain)", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            // Production regression fixture (2026-11-11): the verbatim
            // live-API excerpt for 御嶽山. It contains both topic terms
            // (富士山 and 標高), so the excerpt-count screen alone let
            // it become the run's only source for the goal "富士山の
            // 標高について調べて" — but the article is about a
            // different mountain and its title matches neither term.
            { key: "御嶽山", title: "御嶽山", excerpt: "御嶽山（おんたけさん）は、長野県木曽郡木曽町・王滝村と岐阜県下呂市・高山市にまたがり、東日本火山帯の西端に位置する複合成層火山。大きな裾野を広げる独立峰である。標高3,067 mで日本国内の火山としては富士山に次いで2番目に高い（日本国内の山としては14番目に標高が高い）。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("富士山の標高について簡単に調べて、2〜3行でまとめてください", { fetchImpl });
    expect(sources).toEqual([]);
    expect(calls.filter((call) => call.url.includes("/w/rest.php/v1/page/"))).toHaveLength(0);
  });

  it("screens out the production hit whose snippet quotes the topic words from its reference list", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          pages: [
            // Production regression fixture (2026-11-11): the verbatim
            // live-API snippet for 鬼滅の刃 on the autumn-leaves goal.
            // The snippet is drawn from the article's reference list and
            // quotes a cited title containing 紅葉 and 見頃 (two of the
            // three topic terms), so the excerpt-count screen alone let
            // it through; the article itself is about a manga and its
            // title matches no topic term.
            { key: "鬼滅の刃", title: "鬼滅の刃", excerpt: "「竈門炭治郎の故郷か? 鬼滅の刃の聖地が熊本にもあった! 鬼舞辻無惨のアジトか? 熊本に竈門と鬼の住処を見つけた!!」くまきゅー、2020年5月19日。2021年9月23日閲覧。 「今話題「竈門神社」の紅葉が見頃!」薩摩川内観光物産ガイド こころ、2020年10月20日。2021年9月23日閲覧。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("京都の紅葉の見頃について簡単に調べて、3〜5行でまとめてください", { fetchImpl });
    const searchCall = calls.find((call) => call.url.includes("/w/rest.php/v1/search/page"));
    expect(searchCall).toBeDefined();
    expect(new URL(searchCall!.url).searchParams.get("q")).toBe("京都 紅葉 見頃");
    expect(sources).toEqual([]);
    expect(calls.filter((call) => call.url.includes("/w/rest.php/v1/page/"))).toHaveLength(0);
  });

  it("keeps only the on-topic hit from the shaped autumn-leaves search", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "/w/rest.php/v1/search/page",
        respond: () => ({
          // The live API's actual top 3 for the shaped query
          // "京都 紅葉 見頃" (captured 2026-11-11, excerpts trimmed).
          pages: [
            { key: "紅葉", title: "紅葉", excerpt: "日本における紅葉は、8月下旬から北海道の大雪山を手始めに始まり、徐々に南下する。紅葉の見頃の推移を桜前線と対比して紅葉前線（こうようぜんせん）と呼ぶ。紅葉が始まってから完了するまでは約1か月かかる。見頃は開始後20 - 25日程度である。" },
            { key: "花見", title: "花見", excerpt: "現在でも、日本料理店などが趣向を凝らした花見弁当の注文に応じている。北海道では、桜の見頃は本州より遅く4月下旬から5月中旬頃であり、花見の際にジンギスカンを食べる習慣がある。" },
            { key: "京成バラ園", title: "京成バラ園", excerpt: "園内にある散策の森や、池の周りの自然風庭園には様々な草花が咲いている。特にゴールデンウィーク頃に咲く「ハンカチの木」は日本でもまだ珍しく、見頃を迎える。" },
          ],
        }),
      },
      {
        match: "/w/rest.php/v1/page/",
        respond: () => ({ latest: { timestamp: "2026-10-01T00:00:00Z" } }),
      },
    ]);
    const sources = await searchWikipediaSources("京都の紅葉の見頃について簡単に調べて、3〜5行でまとめてください", { fetchImpl });
    expect(sources.map((source) => source.title)).toEqual(["紅葉"]);
    expect(sources[0]?.providerScore).toBe(1);
  });
});

describe("classifyOriginDomainTier", () => {
  it("treats wikipedia.org / wikidata.org hosts and subdomains as specialist", () => {
    expect(classifyOriginDomainTier("wikipedia.org")).toBe("specialist");
    expect(classifyOriginDomainTier("wikidata.org")).toBe("specialist");
    expect(classifyOriginDomainTier("ja.wikipedia.org")).toBe("specialist");
    expect(classifyOriginDomainTier("www.wikidata.org")).toBe("specialist");
    expect(classifyOriginDomainTier("en.m.wikipedia.org")).toBe("specialist");
  });

  it("does not match lookalike hosts that merely end with the domain string", () => {
    expect(classifyOriginDomainTier("evilwikipedia.org")).toBe("general");
    expect(classifyOriginDomainTier("notwikidata.org")).toBe("general");
    expect(classifyOriginDomainTier("wikipedia.org.example.com")).toBe("general");
  });

  it("falls through to general for empty or unparseable input", () => {
    expect(classifyOriginDomainTier("")).toBe("general");
    expect(classifyOriginDomainTier("::not-a-domain::")).toBe("general");
  });

  it("keeps vendor bare hosts and product surfaces official (I-2)", () => {
    expect(classifyOriginDomainTier("google.com")).toBe("official");
    expect(classifyOriginDomainTier("www.google.com")).toBe("official");
    expect(classifyOriginDomainTier("store.google.com")).toBe("official");
    expect(classifyOriginDomainTier("support.google.com")).toBe("official");
    expect(classifyOriginDomainTier("apple.com")).toBe("official");
    expect(classifyOriginDomainTier("support.apple.com")).toBe("official");
    expect(classifyOriginDomainTier("shop.samsung.com")).toBe("official");
    expect(classifyOriginDomainTier("help.openai.com")).toBe("official");
    expect(classifyOriginDomainTier("support.mozilla.org")).toBe("official");
  });

  it("does not let developer / cloud / docs subdomains inherit the vendor's official tier (I-2)", () => {
    // Production fixture (2026-11-15): both hosts below carried the top
    // tier into a price packet whose question they did not answer.
    expect(classifyOriginDomainTier("developers.google.com")).toBe("general");
    expect(classifyOriginDomainTier("cloud.google.com")).toBe("general");
    expect(classifyOriginDomainTier("developer.apple.com")).toBe("general");
    expect(classifyOriginDomainTier("docs.microsoft.com")).toBe("general");
    expect(classifyOriginDomainTier("learn.microsoft.com")).toBe("general");
    expect(classifyOriginDomainTier("store.google.com.evil.com")).toBe("general");
  });

  it("keeps public-sector suffixes official without matching lookalikes", () => {
    expect(classifyOriginDomainTier("go.jp")).toBe("official");
    expect(classifyOriginDomainTier("kantei.go.jp")).toBe("official");
    expect(classifyOriginDomainTier("city.example.lg.jp")).toBe("official");
    expect(classifyOriginDomainTier("fakego.jp")).toBe("general");
    expect(classifyOriginDomainTier("go.jp.evil.com")).toBe("general");
  });

  it("treats public institutions and listed companies' own domains as official (§45(c))", () => {
    // Production evidence: boj.or.jp was "general" in PV-2 (the
    // Bank of Japan's own policy statements) and global.toyota
    // was "general" in PV-1 (Toyota's own IR pages), so neither
    // received the official tier's fallback, rescue, or sub-rank.
    expect(classifyOriginDomainTier("boj.or.jp")).toBe("official");
    expect(classifyOriginDomainTier("www.boj.or.jp")).toBe("official");
    expect(classifyOriginDomainTier("global.toyota")).toBe("official");
    expect(classifyOriginDomainTier("www.global.toyota")).toBe("official");
    // Bare domain only: an unrelated subdomain does not inherit it.
    expect(classifyOriginDomainTier("mopo.boj.or.jp")).toBe("general");
    expect(classifyOriginDomainTier("notboj.or.jp")).toBe("general");
  });
});

describe("searchTavilySources", () => {
  it("keeps the pension service's own page for the RM-3 question shape (DR-P64, §84)", async () => {
    // Production 76b731b0, RM-3 x10: the screen dropped all 13
    // candidates, including nenkin.go.jp's own page, and the
    // rescue bar dropped it too, so the run abstained 10/10 with
    // the on-topic official page in hand. Two fusions caused it:
    // 原則何歳 (the qualifier 原則 fused with 何歳, so natural
    // text stating 何歳 matched nothing) and the head noun 年金
    // never standing as a term (the official page is titled
    // 老齢基礎年金…, which contains 年金 but not 国民年金).
    // The fix repairs the two fusions where they belong: 原則
    // joins the generic prefixes (so 何歳 is a primary term and
    // the freee page passes the screen on its own terms), and
    // the rescue bar's text match may be completed by the
    // head-noun suffix once a primary term has matched (so the
    // official page, whose text names 国民年金 and whose title
    // carries 年金, is rescuable). Headline-pool slice
    // (2027-01-02): the official page now also passes the screen
    // itself — an official-tier candidate whose body names the
    // compound indicator （国民年金） no longer needs a title
    // hit, because ESRI's generically titled 「結果の概要」 was
    // screen-dropped in production while a value-less index
    // page took the domain slot and the rescue never fired.
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "老齢基礎年金の受給要件・支給開始時期・年金額｜日本年金機構",
              url: "https://www.nenkin.go.jp/service/jukyu/rourei/example.html",
              content: "老齢基礎年金は、国民年金の被保険者期間が10年以上ある方が、原則として65歳から受け取ることができます。受給開始時期は60歳から75歳まで選べます。",
              score: 0.9,
            },
            {
              title: "国民年金の支払いはいつまで？厚生年金の支払い期間についても解説",
              url: "https://freee.co.jp/kb/example",
              content: "国民年金の保険料の支払いは60歳までです。受給は原則65歳からで、何歳から受け取るかで受給額が変わります。",
              score: 0.8,
            },
            {
              title: "国民民主党 (日本 2020)",
              url: "https://example.com/party",
              content: "国民民主党は日本の政党である。代表は玉木雄一郎。",
              score: 0.7,
            },
          ],
        }),
      },
    ]);
    const question = "国民年金は原則何歳から受け取れ 早めたり遅らせたりはでき";
    const outcome = await searchTavilySources(question, {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "year",
    });
    expect(outcome.sources.map((source) => source.domain)).toEqual(["nenkin.go.jp", "freee.co.jp"]);
    expect(outcome.screenedOutCount).toBe(1);
    // The rescue bar is where the official page is recovered:
    // its text matches the primary 国民年金 and the suffix 年金
    // completes the two-term match.
    expect(searchCandidatePassesRescueRelevance(
      "老齢基礎年金の受給要件・支給開始時期・年金額｜日本年金機構",
      "老齢基礎年金は、国民年金の被保険者期間が10年以上ある方が、原則として65歳から受け取ることができます。受給開始時期は60歳から75歳まで選べます。",
      question,
    )).toBe(true);
    // The party page matches no primary term and no suffix: the
    // bar still rejects it.
    expect(searchCandidatePassesRescueRelevance(
      "国民民主党 (日本 2020)",
      "国民民主党は日本の政党である。代表は玉木雄一郎。",
      question,
    )).toBe(false);
    // The §73(b) production shape stays rejected: the
    // traditional-Chinese pages share the suffix 年金 but no
    // primary term (國 does not fold to 国), and a suffix may
    // never start a match.
    expect(searchCandidatePassesRescueRelevance(
      "國民年金的領取年齡與制度說明",
      "台灣的國民年金制度說明，包括領取年齡、保險費率與給付項目等完整資訊。",
      question,
    )).toBe(false);
  });

  it("keeps the answer article for a superlative name question on the Tavily screen (DR-P81, §98)", async () => {
    // Same topic-term mechanism as the Wikipedia route: the
    // Tavily screen uses the same predicate, so without the
    // category noun the Baikal page is screened out here too.
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "バイカル湖 - Wikipedia",
              url: "https://ja.wikipedia.org/wiki/バイカル湖",
              content: "バイカル湖は、ロシアのシベリア南部にある湖で、世界で最も深い湖である。",
              score: 0.9,
            },
            {
              title: "異世界食堂 - Wikipedia",
              url: "https://ja.wikipedia.org/wiki/異世界食堂",
              content: "異世界食堂は、異世界の人々が集う食堂を描いた作品。世界観が人気を集めた。",
              score: 0.8,
            },
          ],
        }),
      },
    ]);
    const outcome = await searchTavilySources("世界で一番深い湖の名前を教えてください。", {
      fetchImpl,
      apiKey: "synthetic-test-key",
      topic: "general",
      timeRange: "year",
    });
    expect(outcome.sources.map((source) => source.title)).toEqual(["バイカル湖 - Wikipedia"]);
    expect(outcome.screenedOutCount).toBe(1);
  });

  it("does not let a suffix inside a matched primary term complete the rescue bar twice (DR-P73, §93)", () => {
    // PR #1689 review: the excerpt names 国民年金 once and
    // nothing else of the query — the primary match (1) plus
    // its own trailing 年金 counted as the suffix match (2),
    // clearing the two-term bar on a single concept.
    expect(searchCandidatePassesRescueRelevance(
      "手続きの案内",
      "国民年金について説明します。",
      "国民年金の受給要件を教えてください",
    )).toBe(false);
    // A suffix occurrence OUTSIDE the primary still completes
    // the bar (the head noun standing on its own).
    expect(searchCandidatePassesRescueRelevance(
      "手続きの案内",
      "国民年金について説明します。年金の手続きは窓口で受け付けています。",
      "国民年金の受給要件を教えてください",
    )).toBe(true);
  });

  it("keeps the index series page for the RM-6 question shape (DR-P64, §84)", async () => {
    // Production 76b731b0, RM-6 x10: the screen dropped all
    // 9-10 candidates — 過去最高値 fused the qualifier 過去 with
    // 最高値, so pages stating 最高値 matched nothing. With 過去
    // stripped as the qualifier it is, the series page passes on
    // the primary terms alone (title hit 日経平均株価, text
    // match 最高値); the single-stock page names neither primary
    // term in its title and still drops.
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "日経平均株価：時系列・推移 - Yahoo!ファイナンス",
              url: "https://finance.yahoo.co.jp/quote/%5EN225/history",
              content: "日経平均株価の時系列データ。最高値は2026年に記録した水準で、株価の推移を確認できます。",
              score: 0.9,
            },
            {
              title: "【住友商事】[8053] 過去10年間の株価推移 | 日経電子版",
              url: "https://www.nikkei.com/markets/kaigai/example",
              content: "住友商事の株価推移を掲載。年初来の値動きと出来高の推移です。",
              score: 0.8,
            },
          ],
        }),
      },
    ]);
    const outcome = await searchTavilySources("日経平均株価の過去最高値はいくら", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "news",
      timeRange: "month",
    });
    expect(outcome.sources.map((source) => source.domain)).toEqual(["finance.yahoo.co.jp"]);
    expect(outcome.screenedOutCount).toBe(1);
  });

  it("sends a basic search with topic/time_range and the key only in the Authorization header", async () => {
    const { fetchImpl, calls } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            {
              title: "iPhone 17 - Apple",
              url: "https://www.apple.com/jp/iphone-17/",
              content: "iPhone 17の価格は128,800円から。",
              score: 0.91,
              published_date: "2026-10-15T00:00:00.000Z",
            },
            { title: "http result", url: "http://example.com/x", content: "dropped", score: 0.5 },
          ],
        }),
      },
    ]);
    const outcome = await searchTavilySources("iPhone 最新 価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.creditsUsed).toBe(1);
    expect(outcome.sources).toHaveLength(1);
    expect(outcome.sources[0]?.authorityTier).toBe("official");
    expect(outcome.sources[0]?.publishedAt).toBe("2026-10-15T00:00:00.000Z");
    const call = calls[0];
    expect(call?.url).toBe("https://api.tavily.com/search");
    expect(call?.url).not.toContain("tvly-test-key");
    expect(call?.init?.headers?.Authorization).toBe("Bearer tvly-test-key");
    const body = JSON.parse(call?.init?.body ?? "{}") as Record<string, unknown>;
    expect(body.search_depth).toBe("basic");
    expect(body.topic).toBe("general");
    expect(body.time_range).toBe("month");
    expect(body.include_answer).toBe(false);
  });

  it("requests 10 results by default (I-3) and honors an explicit override", async () => {
    const fixture = {
      results: [
        {
          title: "iPhone 17 - Apple",
          url: "https://www.apple.com/jp/iphone-17/",
          content: "iPhone 17の価格は128,800円から。",
          score: 0.91,
        },
      ],
    };
    const { fetchImpl, calls } = routedFetch([
      { match: "api.tavily.com/search", respond: () => fixture },
    ]);
    await searchTavilySources("iPhone 最新 価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    const defaultBody = JSON.parse(calls[0]?.init?.body ?? "{}") as Record<string, unknown>;
    expect(defaultBody.max_results).toBe(10);
    await searchTavilySources("iPhone 最新 価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
      maxResults: 3,
    });
    const overrideBody = JSON.parse(calls[1]?.init?.body ?? "{}") as Record<string, unknown>;
    expect(overrideBody.max_results).toBe(3);
  });

  // Production fixture (2026-11-15, recon §1): for the price question
  // "Google Pixel 10の価格を教えてください" the packet contained only
  // these two vendor pages — a structured-data doc and a botnet article —
  // and no price information at all.
  const PIXEL_OFF_TOPIC_RESULTS = [
    {
      title: "構造化データのマークアップについて | Google 検索セントラル",
      url: "https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data",
      content: "構造化データを追加すると、検索結果にリッチリザルトを表示できます。schema.org の語彙でページの意味を Google に伝え、検索エンジンが内容を理解しやすくします。",
      score: 0.82,
    },
    {
      title: "Google Cloud が XCPE ボットネットの拡散を観測",
      url: "https://cloud.google.com/blog/topics/threat-intelligence/xcpe-botnet",
      content: "感染した端末を踏み台にする大規模なボットネットの活動を観測しました。クラウドの監視体制と防御策について解説します。",
      score: 0.77,
    },
  ];
  const PIXEL_ON_TOPIC_RESULTS = [
    {
      title: "Google Pixel 10 - Google ストア",
      url: "https://store.google.com/jp/product/pixel_10",
      content: "Google Pixel 10 の価格は124,800円から。公式ストアで購入できます。",
      score: 0.93,
      published_date: "2026-11-01T00:00:00.000Z",
    },
    {
      title: "Google Pixel 10 の価格・スペック比較",
      url: "https://kakaku.com/item/google-pixel-10/",
      content: "Google Pixel 10 の最安価格とスペックを掲載。価格推移も確認できます。",
      score: 0.88,
      published_date: "2026-11-03T00:00:00.000Z",
    },
  ];

  it("screens out the measured off-topic vendor pages for a price query (I-1)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({ results: [...PIXEL_OFF_TOPIC_RESULTS, ...PIXEL_ON_TOPIC_RESULTS] }),
      },
    ]);
    const outcome = await searchTavilySources("Google Pixel 10の価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.sources).toHaveLength(2);
    expect(outcome.sources[0]?.domain).toBe("store.google.com");
    expect(outcome.sources[0]?.authorityTier).toBe("official");
    expect(outcome.sources[1]?.domain).toBe("kakaku.com");
    expect(outcome.screenedOutCount).toBe(2);
    expect(outcome.creditsUsed).toBe(1);
  });

  it("tallies the screened-out candidates by domain and tier (案1)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({ results: [...PIXEL_OFF_TOPIC_RESULTS, ...PIXEL_ON_TOPIC_RESULTS] }),
      },
    ]);
    const outcome = await searchTavilySources("Google Pixel 10の価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.screenedOutCount).toBe(2);
    expect(outcome.screenedOutDomainCounts).toEqual({ "developers.google.com": 1, "cloud.google.com": 1 });
    expect(outcome.screenedOutTierCounts).toEqual({ official: 0, "major-news": 0, specialist: 0, general: 2 });
  });

  it("returns zero sources and counts every drop when all candidates are off-topic (I-1)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({ results: PIXEL_OFF_TOPIC_RESULTS }),
      },
    ]);
    const outcome = await searchTavilySources("Google Pixel 10の価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.sources).toEqual([]);
    expect(outcome.screenedOutCount).toBe(2);
  });

  it("retains the top trusted-tier screened-out candidates as the DR-P33 rescue set, skipping general-tier drops", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            { title: "Example Domain", url: "https://example.com/offtopic", content: "English text with no overlap with the query terms.", score: 0.95 },
            { title: "iPhone 17 Pro - Apple", url: "https://www.apple.com/jp/iphone-17-pro/", content: "iPhone 17 Pro の新しいデザインと性能を紹介します。", score: 0.9 },
            { title: "半導体市況の見通し", url: "https://www.nikkei.com/article/example-chips", content: "半導体市況の見通しについて解説します。", score: 0.85 },
          ],
        }),
      },
    ]);
    const outcome = await searchTavilySources("Google Pixel 10の価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.sources).toEqual([]);
    expect(outcome.screenedOutCount).toBe(3);
    expect(outcome.rescuedCandidates).toHaveLength(2);
    expect(outcome.rescuedCandidates[0]?.domain).toBe("apple.com");
    expect(outcome.rescuedCandidates[1]?.domain).toBe("nikkei.com");
  });

  it("retains no rescue set from general-tier drops — the I-1 junk stays dropped outright (DR-P33)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({ results: [...PIXEL_OFF_TOPIC_RESULTS, ...PIXEL_ON_TOPIC_RESULTS] }),
      },
    ]);
    const outcome = await searchTavilySources("Google Pixel 10の価格", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: "month",
    });
    expect(outcome.sources).toHaveLength(2);
    expect(outcome.rescuedCandidates).toEqual([]);
  });

  it("does not screen when no topic term can be extracted from the query (I-1)", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/search",
        respond: () => ({
          results: [
            { title: "無関係なページ", url: "https://example.com/x", content: "トピック語を含まない抜粋。", score: 0.5 },
          ],
        }),
      },
    ]);
    const outcome = await searchTavilySources("あの その", {
      fetchImpl,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: null,
    });
    expect(outcome.sources).toHaveLength(1);
    expect(outcome.screenedOutCount).toBe(0);
  });
});

describe("extractTavilyPages", () => {
  it("maps extracted text and charges 1 credit per 5 successful URLs", async () => {
    const { fetchImpl } = routedFetch([
      {
        match: "api.tavily.com/extract",
        respond: () => ({
          results: [
            { url: "https://www.apple.com/jp/iphone-17/", raw_content: "iPhone 17 価格 128,800円" },
            { url: "https://www.itmedia.co.jp/news/1.html", raw_content: "発売日は2026年9月19日" },
          ],
          failed_results: [{ url: "https://example.com/fail", error: "timeout" }],
        }),
      },
    ]);
    const outcome = await extractTavilyPages(
      ["https://www.apple.com/jp/iphone-17/", "https://www.itmedia.co.jp/news/1.html"],
      { fetchImpl, apiKey: "tvly-test-key" },
    );
    expect(outcome.pages.size).toBe(2);
    expect(outcome.pages.get("https://www.apple.com/jp/iphone-17/")).toContain("128,800円");
    expect(outcome.failedUrls).toEqual(["https://example.com/fail"]);
    expect(outcome.creditsUsed).toBe(1);
  });
});

describe("extractOriginPageText", () => {
  it("removes boilerplate blocks whole and keeps the main text, entities decoded", () => {
    const html = "<html><head><title>公表ページ</title><script>var secret = 1;</script>"
      + "<style>.x { color: red; }</style></head><body>"
      + "<header><nav>ホーム サイトマップ</nav></header>"
      + "<main><p>完全失業率（季節調整値）は2.4％でした。</p><p>詳細は &quot;結果の概要&quot; を参照。</p></main>"
      + "<footer>総務省統計局</footer></body></html>";
    const text = extractOriginPageText(html);
    expect(text).toContain("完全失業率（季節調整値）は2.4％でした。");
    expect(text).toContain("詳細は \"結果の概要\" を参照。");
    expect(text).not.toContain("サイトマップ");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("color");
  });

  it("caps the text at the extract route's 2,000 characters and collapses whitespace", () => {
    const html = `<main><p>${"本文テキストです。\n".repeat(400)}</p></main>`;
    const text = extractOriginPageText(html);
    expect(text.length).toBeLessThanOrEqual(2000); // windowed at sentence boundaries
    expect(text).not.toContain("\n");
  });

  it("windows a long page to its value sentences instead of the table of contents (agent 4Q Skytree)", () => {
    const toc = "コンテンツにスキップ Wikipedia 検索 目次 1 概要 + 1.1 計画の基本的情報 + 1.2 高さ + 1.3 デザイン + 2 電波塔としての役割 + 3 展望台 + 4 歴史 + 5 脚注 + 6 外部リンク。";
    const filler = "この塔は多くの人に親しまれています。".repeat(80);
    const value = "東京スカイツリーの高さは634mで、自立式電波塔としては世界一の高さです。";
    const text = windowOriginExtractText(`${toc}${filler}${value}${filler}`);
    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text).toContain("634m");
    expect(text).not.toContain("コンテンツにスキップ");
  });

  it("returns an empty string for a page with no readable text", () => {
    expect(extractOriginPageText("<html><body><script>onlyCode();</script></body></html>")).toBe("");
    expect(extractOriginPageText("")).toBe("");
  });
});

/* ------------------------------------------------------------------ */
/* Declared-charset decoding (2026-11-27): the Labour Force Survey    */
/* monthly page is served as Shift_JIS with no HTTP charset, so a     */
/* UTF-8 read garbled its value sentence into replacement characters  */
/* and the direct-GET candidate arrived empty. The fixtures below     */
/* are real encoded bytes (base64), not strings: a string fixture     */
/* can never reproduce the defect. Each decodes to a page whose body  */
/* states 完全失業率（季節調整値）は2.4％です。                          */
/* ------------------------------------------------------------------ */

function fixtureBytes(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

// <html><head><meta charset="Shift_JIS"></head><body><p>完全失業率（季節調整値）は2.4％です。</p></body></html> in Shift_JIS.
const SHIFT_JIS_META_PAGE_B64 =
  "PGh0bWw+PGhlYWQ+PG1ldGEgY2hhcnNldD0iU2hpZnRfSklTIj48L2hlYWQ+PGJvZHk+PHA+iq6RU464i8aXpoFpi0eQ35KykK6SbIFqgs0yLjSBk4LFgreBQjwvcD48L2JvZHk+PC9odG1sPg==";
// The same page shape with no meta declaration at all, in Shift_JIS.
const SHIFT_JIS_NO_META_PAGE_B64 =
  "PGh0bWw+PGhlYWQ+PHRpdGxlPpOdjHaLxzwvdGl0bGU+PC9oZWFkPjxib2R5PjxwPoqukVOOuIvGl6aBaYtHkN+SspCukmyBaoLNMi40gZOCxYK3gUI8L3A+PC9ib2R5PjwvaHRtbD4=";
// The same page with <meta charset="EUC-JP">, in EUC-JP.
const EUC_JP_META_PAGE_B64 =
  "PGh0bWw+PGhlYWQ+PG1ldGEgY2hhcnNldD0iRVVDLUpQIj48L2hlYWQ+PGJvZHk+PHA+tLDBtLy6tsjOqKHKtajA4cS0wLDDzaHLpM8yLjSh86THpLmhozwvcD48L2JvZHk+PC9odG1sPg==";
// The same page with the http-equiv declaration form, in EUC-JP.
const EUC_JP_HTTP_EQUIV_PAGE_B64 =
  "PGh0bWw+PGhlYWQ+PG1ldGEgaHR0cC1lcXVpdj0iQ29udGVudC1UeXBlIiBjb250ZW50PSJ0ZXh0L2h0bWw7IGNoYXJzZXQ9RVVDLUpQIj48L2hlYWQ+PGJvZHk+PHA+tLDBtLy6tsjOqKHKtajA4cS0wLDDzaHLpM8yLjSh86THpLmhozwvcD48L2JvZHk+PC9odG1sPg==";

describe("decodeOriginPageHtml", () => {
  it("decodes a Shift_JIS page by its meta declaration (the stat.go.jp shape: no HTTP charset)", () => {
    const html = decodeOriginPageHtml(fixtureBytes(SHIFT_JIS_META_PAGE_B64), "text/html");
    expect(html).toContain("完全失業率（季節調整値）は2.4％です。");
    expect(html).not.toContain("�");
    // The pre-fix read (UTF-8 over the same bytes) loses the
    // sentence entirely — the defect this measure closes.
    expect(new TextDecoder("utf-8").decode(fixtureBytes(SHIFT_JIS_META_PAGE_B64)))
      .not.toContain("完全失業率");
  });

  it("decodes a Shift_JIS page by its HTTP Content-Type charset when no meta exists", () => {
    const html = decodeOriginPageHtml(
      fixtureBytes(SHIFT_JIS_NO_META_PAGE_B64),
      "text/html; charset=Shift_JIS",
    );
    expect(html).toContain("完全失業率（季節調整値）は2.4％です。");
    expect(html).not.toContain("�");
  });

  it("decodes EUC-JP pages by meta declaration, in both declaration forms", () => {
    for (const base64 of [EUC_JP_META_PAGE_B64, EUC_JP_HTTP_EQUIV_PAGE_B64]) {
      const html = decodeOriginPageHtml(fixtureBytes(base64), "text/html");
      expect(html).toContain("完全失業率（季節調整値）は2.4％です。");
      expect(html).not.toContain("�");
    }
  });

  it("the HTTP charset outranks the meta declaration", () => {
    // UTF-8 bytes whose meta (wrongly, for this fixture) claims
    // Shift_JIS: the header wins, so the text survives intact.
    const utf8Bytes = new TextEncoder().encode(
      '<html><head><meta charset="Shift_JIS"></head><body><p>完全失業率（季節調整値）は2.4％です。</p></body></html>',
    );
    const html = decodeOriginPageHtml(utf8Bytes, "text/html; charset=UTF-8");
    expect(html).toContain("完全失業率（季節調整値）は2.4％です。");
    expect(html).not.toContain("�");
  });

  it("a page that declares nothing decodes as UTF-8, exactly as before", () => {
    const utf8Bytes = new TextEncoder().encode(
      "<html><head><title>統計局</title></head><body><p>完全失業率（季節調整値）は2.4％です。</p></body></html>",
    );
    for (const contentType of ["text/html", null, undefined]) {
      const html = decodeOriginPageHtml(utf8Bytes, contentType);
      expect(html).toContain("完全失業率（季節調整値）は2.4％です。");
      expect(html).not.toContain("�");
    }
  });
});

describe("timeout handling", () => {
  it("aborts a hanging provider call at the configured timeout", async () => {
    const hangingFetch: OriginSearchFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("The operation was aborted")));
      });
    const error = await searchTavilySources("query", {
      fetchImpl: hangingFetch,
      apiKey: "tvly-test-key",
      topic: "general",
      timeRange: null,
      timeoutMs: 20,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OriginSearchProviderError);
    expect((error as OriginSearchProviderError).code).toBe("timeout");
  });
});

/* ------------------------------------------------------------------ */
/* Stooq market quotes                                                 */
/* ------------------------------------------------------------------ */

const STOOQ_REQUESTS: OriginMarketQuoteRequest[] = [
  { symbol: "usdjpy", labelJa: "ドル円（USD/JPY）", unit: "円" },
  { symbol: "^NKX", labelJa: "日経平均株価", unit: "円" },
];

const STOOQ_CSV = [
  "Symbol,Date,Time,Open,High,Low,Close,Volume",
  "USDJPY,2026-11-06,22:59:55,157.80,158.10,157.55,157.94,0",
  "^NKX,2026-11-06,15:30:00,58077.90,58200.00,57300.00,57434.77,0",
  "",
].join("\n");

function textResponse(body: string, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => body };
}

describe("parseStooqQuotesCsv", () => {
  it("parses the documented CSV shape and preserves request order", () => {
    const quotes = parseStooqQuotesCsv(STOOQ_CSV, STOOQ_REQUESTS);
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toMatchObject({ symbol: "usdjpy", date: "2026-11-06", time: "22:59:55", close: 157.94 });
    expect(quotes[1]).toMatchObject({ symbol: "^NKX", close: 57434.77 });
  });

  it("rejects an HTML response (key demand / proof-of-work / limit page)", () => {
    expect(parseStooqQuotesCsv("<html><body>Access denied</body></html>", STOOQ_REQUESTS)).toEqual([]);
  });

  it("rejects a CSV whose header does not match the documented shape", () => {
    expect(parseStooqQuotesCsv("foo,bar\n1,2", STOOQ_REQUESTS)).toEqual([]);
  });

  it("drops rows with N/A or non-numeric prices instead of guessing", () => {
    const csv = [
      "Symbol,Date,Time,Open,High,Low,Close,Volume",
      "USDJPY,2026-11-06,22:59:55,N/A,N/A,N/A,N/A,N/A",
      "^NKX,2026-11-06,15:30:00,58077.90,58200.00,57300.00,57434.77,0",
    ].join("\n");
    const quotes = parseStooqQuotesCsv(csv, STOOQ_REQUESTS);
    expect(quotes.map((quote) => quote.symbol)).toEqual(["^NKX"]);
  });

  it("drops rows with malformed date/time stamps", () => {
    const csv = [
      "Symbol,Date,Time,Open,High,Low,Close,Volume",
      "USDJPY,06/11/2026,10pm,157.80,158.10,157.55,157.94,0",
    ].join("\n");
    expect(parseStooqQuotesCsv(csv, STOOQ_REQUESTS)).toEqual([]);
  });
});

describe("fetchStooqMarketQuotes", () => {
  it("requests only the fixed symbols and returns parsed quotes", async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl: OriginSearchFetch = async (url, init) => {
      calls.push({ url, init });
      return textResponse(STOOQ_CSV);
    };
    const quotes = await fetchStooqMarketQuotes(STOOQ_REQUESTS, { fetchImpl });
    expect(quotes).toHaveLength(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("https://stooq.com/q/l/?s=usdjpy,%5ENKX");
    expect(calls[0]?.url).toContain("f=sd2t2ohlcv");
  });

  it("fails closed (invalid-response) when the endpoint returns an HTML page", async () => {
    const fetchImpl: OriginSearchFetch = async () => textResponse("<html>Please enter your API key</html>");
    const error = await fetchStooqMarketQuotes(STOOQ_REQUESTS, { fetchImpl }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OriginSearchProviderError);
    expect((error as OriginSearchProviderError).code).toBe("invalid-response");
    expect((error as OriginSearchProviderError).providerId).toBe("stooq");
  });

  it("propagates HTTP failures as http errors", async () => {
    const fetchImpl: OriginSearchFetch = async () => textResponse("nope", 503);
    const error = await fetchStooqMarketQuotes(STOOQ_REQUESTS, { fetchImpl }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OriginSearchProviderError);
    expect((error as OriginSearchProviderError).code).toBe("http");
    expect((error as OriginSearchProviderError).status).toBe(503);
  });
});

describe("composeOriginMarketText", () => {
  it("includes values, quote timestamps, the delay note and the source", () => {
    const quotes = parseStooqQuotesCsv(STOOQ_CSV, STOOQ_REQUESTS);
    const text = composeOriginMarketText(quotes, "2026-11-08T03:00:00.000Z");
    expect(text).toContain("ドル円（USD/JPY）: 157.94円");
    expect(text).toContain("日経平均株価: 57,434.77円");
    expect(text).toContain("2026-11-06 15:30:00 時点の値");
    expect(text).toContain("遅延");
    expect(text).toContain("出典: [Stooq](https://stooq.com/)");
  });
});

/* ------------------------------------------------------------------ */
/* Frankfurter (FX reference rates)                                    */
/* ------------------------------------------------------------------ */

const FRANKFURTER_USD_JPY = {
  amount: 1,
  base: "USD",
  date: "2026-11-27",
  rates: { JPY: 156.78 },
};

describe("parseFrankfurterRate", () => {
  it("accepts the documented shape and returns the reported date and rate", () => {
    expect(parseFrankfurterRate(FRANKFURTER_USD_JPY, "USD", "JPY")).toEqual({
      date: "2026-11-27",
      rate: 156.78,
    });
  });

  it("rejects a response whose base is not the requested one", () => {
    const error = (() => {
      try {
        parseFrankfurterRate({ ...FRANKFURTER_USD_JPY, base: "EUR" }, "USD", "JPY");
        return null;
      } catch (caught) {
        return caught;
      }
    })();
    expect(error).toBeInstanceOf(OriginSearchProviderError);
    expect((error as OriginSearchProviderError).code).toBe("invalid-response");
    expect((error as OriginSearchProviderError).providerId).toBe("frankfurter");
  });

  it("rejects missing, non-numeric, zero and negative rates", () => {
    for (const rates of [{}, { JPY: "156.78" }, { JPY: 0 }, { JPY: -1 }, { EUR: 0.9 }]) {
      expect(() => parseFrankfurterRate({ ...FRANKFURTER_USD_JPY, rates }, "USD", "JPY"))
        .toThrow(OriginSearchProviderError);
    }
  });

  it("rejects a malformed date and non-object payloads", () => {
    expect(() => parseFrankfurterRate({ ...FRANKFURTER_USD_JPY, date: "27/11/2026" }, "USD", "JPY"))
      .toThrow(OriginSearchProviderError);
    expect(() => parseFrankfurterRate(null, "USD", "JPY")).toThrow(OriginSearchProviderError);
    expect(() => parseFrankfurterRate("<html>error</html>", "USD", "JPY")).toThrow(OriginSearchProviderError);
  });
});

describe("fetchFrankfurterRate", () => {
  it("requests only the currency codes (latest) and returns the parsed rate", async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl: OriginSearchFetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(FRANKFURTER_USD_JPY);
    };
    const rate = await fetchFrankfurterRate(
      { base: "USD", quote: "JPY" },
      { fetchImpl, nowMs: Date.parse("2026-11-28T03:00:00.000Z") },
    );
    expect(rate).toEqual({
      base: "USD",
      quote: "JPY",
      rate: 156.78,
      date: "2026-11-27",
      retrievedAt: "2026-11-28T03:00:00.000Z",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY");
  });

  it("uses the dated path when a specific date is requested", async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl: OriginSearchFetch = async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({ amount: 1, base: "EUR", date: "2024-01-05", rates: { JPY: 160.25 } });
    };
    const rate = await fetchFrankfurterRate({ base: "EUR", quote: "JPY", date: "2024-01-05" }, { fetchImpl });
    expect(rate.rate).toBe(160.25);
    expect(rate.date).toBe("2024-01-05");
    expect(calls[0]?.url).toBe("https://api.frankfurter.dev/v1/2024-01-05?base=EUR&symbols=JPY");
  });

  it("propagates HTTP failures as http errors", async () => {
    const fetchImpl: OriginSearchFetch = async () => jsonResponse({ error: "not found" }, 404);
    const error = await fetchFrankfurterRate({ base: "USD", quote: "JPY" }, { fetchImpl })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(OriginSearchProviderError);
    expect((error as OriginSearchProviderError).code).toBe("http");
    expect((error as OriginSearchProviderError).status).toBe(404);
  });
});

describe("convertOriginFxAmount", () => {
  it("multiplies the amount by the unit rate", () => {
    expect(convertOriginFxAmount(100, 156.78)).toBeCloseTo(15_678);
    expect(convertOriginFxAmount(1, 0.0064)).toBeCloseTo(0.0064);
    expect(convertOriginFxAmount(0, 156.78)).toBe(0);
  });
});

describe("composeOriginFxText", () => {
  const rate: OriginFxRate = {
    base: "USD",
    quote: "JPY",
    rate: 156.78,
    date: "2026-11-27",
    retrievedAt: "2026-11-28T03:00:00.000Z",
  };

  it("states the rate, its date, the reference-rate note and the source", () => {
    const text = composeOriginFxText(rate, { amount: null });
    expect(text).toContain("ドル円（USD/JPY）: 1ドル = 156.78円（2026年11月27日のレート）");
    expect(text).toContain("欧州中央銀行（ECB）などの公式な参考レート");
    expect(text).toContain("実勢レート");
    expect(text).toContain("出典: [Frankfurter](https://frankfurter.dev/)");
    expect(text).not.toContain("= 15,678");
  });

  it("adds the converted amount line when an amount was asked", () => {
    const text = composeOriginFxText(rate, { amount: 100 });
    expect(text).toContain("100ドル = 15,678円（2026年11月27日のレートで換算）");
  });

  it("keeps small rates precise instead of rounding them to zero", () => {
    const text = composeOriginFxText(
      { base: "JPY", quote: "USD", rate: 0.006378, date: "2026-11-27", retrievedAt: "2026-11-28T03:00:00.000Z" },
      { amount: null },
    );
    expect(text).toContain("円ドル（JPY/USD）: 1円 = 0.006378ドル");
  });
});

describe("single-egress B3: no default sender", () => {
  it("fails closed with fetch-not-injected when fetchImpl is not injected", async () => {
    await expect(searchGdeltHeadlines("test query", {})).rejects.toMatchObject({
      name: "OriginSearchProviderError",
      code: "fetch-not-injected",
    });
    await expect(
      searchGdeltHeadlines("test query", { fetchImpl: undefined as never }),
    ).rejects.toBeInstanceOf(OriginSearchProviderError);
  });
});
