/**
 * Directions questions — deterministic Google Maps / Google Flights
 * links (location phase 1, owner-approved 2026-11-29).
 *
 * The owner approved the link pattern (no API key, nothing retained):
 * a directions question is answered with a Google Maps directions
 * link built from the current location (when the chat request
 * carries one) and the destination named in the question, and a
 * flight question with a Google Flights search link. The link is
 * the answer — ORIGIN does not compute or store routes, and the
 * coordinates inside a link are the rounded ones (3 decimal places)
 * the location module produced.
 *
 * The parser follows the deterministic-branch discipline of the
 * date / calculation modules: WHOLE-QUESTION strict. Only a question
 * that is nothing but a directions ask parses; a directions mention
 * inside a larger request (a comparison, a booking ask, a research
 * request) does not parse and keeps its existing route. No search,
 * no model.
 *
 * Answer shape (phase 1 design): a question that names a travel
 * mode gets that mode's link; a question that names none is offered
 * the per-mode links （車・電車・徒歩・自転車, each with its
 * travelmode), plus a Google Flights link whenever a flight origin
 * name is known (stated in the question, or the reverse-geocoded
 * current place). When the client's acquisition failure is on
 * record (Q13-01), the answer leads with the failure in plain
 * language and never claims a starting point the link does not
 * carry (Q13-02).
 */

import {
  originLocationFailureMessage,
  type OriginLocationFailureReason,
} from "./originLocation.js";

export type OriginTravelMode = "driving" | "transit" | "walking" | "bicycling" | "flight";

export interface OriginDirectionsQuestion {
  kind: "directions" | "flight";
  language: "ja" | "en";
  /** The destination as written in the question (a place name). */
  destination: string;
  /** An origin named in the question itself, when there is one. */
  origin: string | null;
  /**
   * True when the origin is the asker's current location — stated
   * (ここから / 現在地から) or implied (a bare "Xへの行き方").
   */
  originFromCurrentLocation: boolean;
  /** The travel mode named in the question, or null when unspecified. */
  travelMode: OriginTravelMode | null;
}

export interface OriginDirectionsLocation {
  latitude: number;
  longitude: number;
  /** Human place label (prefecture + municipality) for flight origins and notes. */
  placeName?: string | null;
}

const MAX_PLACE_CHARS = 30;

// Order matters: 自転車で and 電車で both contain 車で, so they are
// matched (and stripped) before the driving phrases, and the driving
// pattern itself refuses a 車で that is part of 電車.
const JA_MODE_PHRASES: ReadonlyArray<{ pattern: RegExp; mode: OriginTravelMode }> = [
  { pattern: /飛行機で|フライトで|空路で/, mode: "flight" },
  { pattern: /自転車で/, mode: "bicycling" },
  { pattern: /電車で|鉄道で|バスで|公共交通機関で/, mode: "transit" },
  { pattern: /歩いて|徒歩で|歩きで/, mode: "walking" },
  { pattern: /(?<!電)車で|自動車で|ドライブで|運転して/, mode: "driving" },
];

/** Intents that are NOT a plain directions ask (booking, price, comparison, recommendation). */
const JA_DISQUALIFYING = /比較|予約|値段|料金|いくら|おすすめ|ホテル|宿泊|ツアー/;

const JA_TRAILING_FILLER =
  /(?:を)?(?:教えて(?:ください)?|知りたい|見せて|ください|お願いします|調べて|行きたい(?:です)?|行きたくなった)$/;

function cleanPlace(raw: string): string | null {
  const place = raw.normalize("NFKC").trim();
  if (place.length === 0 || place.length > MAX_PLACE_CHARS) return null;
  if (/[、。，．？?！!]/.test(place)) return null;
  if (/行き方|行きかた|ルート|経路|道順|アクセス|どう/.test(place)) return null;
  if (place === "ここ" || place === "現在地" || place === "今いる場所") return null;
  return place;
}

function parseJapaneseDirections(message: string): OriginDirectionsQuestion | null {
  let text = message.normalize("NFKC").trim();
  if (text.length === 0 || text.length > 80) return null;
  if (JA_DISQUALIFYING.test(text)) return null;
  // Whole-question strict: a mid-text sentence/clause boundary means
  // the directions ask is part of a larger request.
  const strippedEnd = text.replace(/[。．？?！!\s]+$/, "");
  if (/[、。，．]/.test(strippedEnd)) return null;
  text = strippedEnd;
  // A trailing question particle after a how-to ending
  // （…どうやって行くの / 行くか) is part of the ask's shape, not of
  // the destination.
  text = text.replace(/(行く|行けば|いい)(?:の|か|ね|な)$/, "$1");
  // Trailing request filler （教えてください etc.) is not part of the ask.
  for (let i = 0; i < 3; i += 1) {
    const next = text.replace(JA_TRAILING_FILLER, "").trim();
    if (next === text) break;
    text = next;
  }
  if (!text) return null;

  let travelMode: OriginTravelMode | null = null;
  for (const { pattern, mode } of JA_MODE_PHRASES) {
    if (pattern.test(text)) {
      travelMode = mode;
      text = text.replace(pattern, "").trim();
      break;
    }
  }
  const flightMention = /飛行機|フライト/.test(text);
  if (flightMention && travelMode === null) travelMode = "flight";

  const currentOrigin = "(?:ここ|現在地|今いる場所)";
  const intent = "(?:行き方|行きかた|ルート|経路|道順|アクセス)";
  const howTo = "(?:どうやって行く|どうやって行けばいい|どう行けばいい|どうやって行けば|どう行けば)";

  const build = (
    destinationRaw: string,
    originRaw: string | null,
    originFromCurrentLocation: boolean,
  ): OriginDirectionsQuestion | null => {
    const destination = cleanPlace(destinationRaw);
    if (!destination) return null;
    let origin: string | null = null;
    if (originRaw !== null) {
      origin = cleanPlace(originRaw);
      if (!origin || origin === destination) return null;
    }
    const kind = travelMode === "flight" ? "flight" : "directions";
    return { kind, language: "ja", destination, origin, originFromCurrentLocation, travelMode };
  };

  let match: RegExpMatchArray | null;
  // ここからXへ/まで — current location stated.
  if ((match = text.match(new RegExp(`^${currentOrigin}から(.+?)(?:へ|まで|に)(?:の)?${intent}$`)))) {
    return build(match[1], null, true);
  }
  if ((match = text.match(new RegExp(`^${currentOrigin}から(.+?)(?:まで|に)${howTo}$`)))) {
    return build(match[1], null, true);
  }
  // AからBへ/まで — a stated origin.
  if ((match = text.match(new RegExp(`^(.+?)から(.+?)(?:へ|まで|に)(?:の)?${intent}$`)))) {
    return build(match[2], match[1], false);
  }
  if ((match = text.match(/^(.+?)から(.+?)(?:へ|まで)(?:の)?(?:飛行機|フライト)$/))) {
    const question = build(match[2], match[1], false);
    return question ? { ...question, kind: "flight", travelMode: "flight" } : null;
  }
  // Bへ/まで — origin implied to be the current location.
  if ((match = text.match(new RegExp(`^(.+?)(?:へ|まで|に)(?:の)?${intent}$`)))) {
    return build(match[1], null, true);
  }
  if ((match = text.match(new RegExp(`^(.+?)(?:まで|に)${howTo}$`)))) {
    return build(match[1], null, true);
  }
  if ((match = text.match(/^(.+?)(?:へ|まで)(?:の)?(?:飛行機|フライト)$/))) {
    const question = build(match[1], null, true);
    return question ? { ...question, kind: "flight", travelMode: "flight" } : null;
  }
  // A named travel mode with the intent left implicit
  // （長野駅まで車で — the mode phrase was stripped above, and the
  // trailing 行きたい was filler): still a whole-question ask. The
  // stated-origin form is tried first, so 東京から福岡まで飛行機で
  // keeps its origin instead of swallowing it into the destination.
  if (travelMode !== null && (match = text.match(/^(.+?)から(.+?)(?:へ|まで|に)$/))) {
    return build(match[2], match[1], false);
  }
  if (travelMode !== null && (match = text.match(/^(.+?)(?:へ|まで|に)$/))) {
    return build(match[1], null, true);
  }
  return null;
}

const EN_MODE_WORDS: Record<string, OriginTravelMode> = {
  car: "driving",
  train: "transit",
  foot: "walking",
  walking: "walking",
  bike: "bicycling",
  bicycle: "bicycling",
  plane: "flight",
  flight: "flight",
};

function parseEnglishDirections(message: string): OriginDirectionsQuestion | null {
  const trimmedMessage = message.trim();
  let textEnd = trimmedMessage.length;
  while (textEnd > 0) {
    const last = trimmedMessage[textEnd - 1];
    if (last !== "?" && last !== "." && last !== "!") break;
    textEnd -= 1;
  }
  const text = trimmedMessage.slice(0, textEnd);
  if (text.length === 0 || text.length > 120) return null;
  let match = text.match(
    /^(?:directions|how to get|how do i get) from (.+?) to (.+?)(?: by (car|train|foot|walking|bike|bicycle|plane|flight))?$/i,
  );
  if (match) {
    const origin = cleanPlace(match[1]);
    const destination = cleanPlace(match[2]);
    if (!origin || !destination) return null;
    const travelMode = match[3] ? EN_MODE_WORDS[match[3].toLowerCase()] ?? null : null;
    return {
      kind: travelMode === "flight" ? "flight" : "directions",
      language: "en",
      destination,
      origin,
      originFromCurrentLocation: false,
      travelMode,
    };
  }
  match = text.match(
    /^(?:directions to|how to get to|how do i get to) (.+?)(?: by (car|train|foot|walking|bike|bicycle|plane|flight))?$/i,
  );
  if (match) {
    const destination = cleanPlace(match[1]);
    if (!destination) return null;
    const travelMode = match[2] ? EN_MODE_WORDS[match[2].toLowerCase()] ?? null : null;
    return {
      kind: travelMode === "flight" ? "flight" : "directions",
      language: "en",
      destination,
      origin: null,
      originFromCurrentLocation: true,
      travelMode,
    };
  }
  return null;
}

/**
 * Parses a whole-question directions / flight ask. Returns null for
 * anything else — including questions that merely contain a place or
 * a travel word — so existing routes are untouched.
 */
export function parseOriginDirectionsQuestion(message: string): OriginDirectionsQuestion | null {
  if (typeof message !== "string") return null;
  return parseJapaneseDirections(message) ?? parseEnglishDirections(message);
}

/** Whether a parsed question needs the current location as its origin. */
export function originDirectionsNeedsCurrentLocation(
  question: OriginDirectionsQuestion | null,
): boolean {
  return question !== null && question.origin === null;
}

/**
 * Builds the Google Maps directions URL (link pattern — no API key).
 * The origin is omitted when unknown; Google Maps then starts from
 * the device's own current location.
 */
export function buildGoogleMapsDirectionsUrl(input: {
  origin?: string | null;
  destination: string;
  travelMode?: OriginTravelMode | null;
}): string {
  const params = new URLSearchParams();
  params.set("api", "1");
  if (input.origin) params.set("origin", input.origin);
  params.set("destination", input.destination);
  if (input.travelMode && input.travelMode !== "flight") {
    params.set("travelmode", input.travelMode);
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}

/** Builds the Google Flights search URL (link pattern — no API key). */
export function buildGoogleFlightsUrl(input: { origin: string; destination: string }): string {
  const query = `${input.origin} から ${input.destination}`.replace(/ /g, "+");
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(query).replace(/%2B/g, "+")}`;
}

const MODE_LABEL_JA: Record<Exclude<OriginTravelMode, "flight">, string> = {
  driving: "車",
  transit: "電車",
  walking: "徒歩",
  bicycling: "自転車",
};

/**
 * Builds the deterministic answer text for a parsed question, using
 * the request's location context when present. A mode the question
 * names yields that mode's single link; no named mode yields the
 * per-mode links, plus a Flights link when a flight origin name is
 * known (Q13-02). Returns null when the question cannot be answered
 * as a link (a flight with no origin anywhere and no acquisition
 * failure on record) — the caller then keeps the existing route.
 * With a failure on record, a flight ask answers with the failure
 * and the missing piece instead of keeping a route that could only
 * guess, and a directions answer leads with the failure and says
 * plainly that its links carry no starting point (Q13-01).
 */
export function buildOriginDirectionsAnswer(
  question: OriginDirectionsQuestion,
  location: OriginDirectionsLocation | null,
  failure?: OriginLocationFailureReason | null,
): string | null {
  if (question.kind === "flight") {
    const origin = question.origin ?? location?.placeName ?? null;
    if (!origin) {
      if (!failure) return null;
      const message = originLocationFailureMessage(failure, question.language);
      return question.language === "en"
        ? `${message}\nA flight search needs a departure place name. Please ask again with the place you are leaving from.`
        : `${message}\n飛行機の検索には出発地の地名が必要です。出発地を入れて、もう一度聞いてください。`;
    }
    const url = buildGoogleFlightsUrl({ origin, destination: question.destination });
    return question.language === "en"
      ? `Here is a flight search from ${origin} to ${question.destination} on Google Flights:\n${url}\nFares and availability change, so please check the link before booking.`
      : `${origin}から${question.destination}への飛行機の検索です。Google フライトで確認できます。\n${url}\n料金や空席は変わるため、予約前にリンク先でご確認ください。`;
  }
  const originParam = question.origin
    ?? (location ? `${location.latitude},${location.longitude}` : null);
  const flightOrigin = question.origin ?? location?.placeName ?? null;
  const specifiedMode = question.travelMode && question.travelMode !== "flight"
    ? question.travelMode
    : null;
  const modeUrl = (mode: Exclude<OriginTravelMode, "flight">): string => buildGoogleMapsDirectionsUrl({
    origin: originParam,
    destination: question.destination,
    travelMode: mode,
  });
  const linkLines = (labels: Record<Exclude<OriginTravelMode, "flight">, string>, flightLabel: string): string[] => specifiedMode
    ? [modeUrl(specifiedMode)]
    : [
        `${labels.driving}${modeUrl("driving")}`,
        `${labels.transit}${modeUrl("transit")}`,
        `${labels.walking}${modeUrl("walking")}`,
        `${labels.bicycling}${modeUrl("bicycling")}`,
        ...(flightOrigin ? [`${flightLabel}${buildGoogleFlightsUrl({ origin: flightOrigin, destination: question.destination })}`] : []),
      ];
  // The failure is stated only when there is no origin to put in
  // the link; with an origin (stated or acquired) it changes
  // nothing about the answer.
  const failureLine = failure && !originParam
    ? originLocationFailureMessage(failure, question.language)
    : null;
  if (question.language === "en") {
    const modePart = specifiedMode ? ` by ${specifiedMode}` : "";
    const header = originParam
      ? `Here are directions to ${question.destination}${modePart} on Google Maps:`
      : `Here are directions to ${question.destination}${modePart} on Google Maps (${failureLine ? "the link has no starting point, so please set it after opening" : "the starting point will be your device's current location"}):`;
    return [
      ...(failureLine ? [failureLine] : []),
      header,
      ...linkLines({ driving: "By car: ", transit: "By train: ", walking: "On foot: ", bicycling: "By bicycle: " }, "Flights (Google Flights): "),
      "Traffic and timetables change, so please check the link before you set out.",
    ].join("\n");
  }
  const modePart = specifiedMode ? `（${MODE_LABEL_JA[specifiedMode]}）` : "";
  const originLabel = question.origin ?? (location ? "現在地" : null);
  const header = originLabel
    ? `${originLabel}から${question.destination}への行き方です${modePart}。Google マップで経路を確認できます。`
    : `${question.destination}への行き方です${modePart}。Google マップで経路を確認できます（${failureLine ? "リンクには出発地が含まれていないため、開いた先で出発地を指定してください" : "出発地には端末の現在地が使われます"}）。`;
  return [
    ...(failureLine ? [failureLine] : []),
    header,
    ...linkLines({ driving: "車：", transit: "電車：", walking: "徒歩：", bicycling: "自転車：" }, "飛行機（Google フライト）："),
    "交通状況やダイヤは変わるため、出発前にリンク先でご確認ください。",
  ].join("\n");
}

/**
 * Whether the message presumes the asker's current location without
 * naming a place （近くの…, この辺…, 現在地…, ここから…). Used by the
 * chat bridge (should this send acquire a location?) and by the
 * router (should the research query carry the place name?).
 */
export function isOriginCurrentLocationDependent(message: string): boolean {
  if (typeof message !== "string") return false;
  return /近くの|近くに|近くで|この辺|最寄り|現在地|今いる場所|ここから/.test(message)
    || /\bnear me\b|\bnear here\b|\bnearby\b/i.test(message);
}

/**
 * The grounded-research query for a location-dependent question:
 * the question plus the resolved place name, so local results can
 * be found. Without a place name the query is the question itself,
 * byte-identical to the pre-location behaviour. Only the place name
 * (never raw coordinates) is added.
 */
export function buildOriginLocationAwareResearchQuery(
  message: string,
  location: { placeName?: string | null } | null,
): string {
  const query = message.trim();
  if (!location?.placeName) return query;
  if (!isOriginCurrentLocationDependent(query)) return query;
  return `${query}（現在地：${location.placeName}）`;
}
