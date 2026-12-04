import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ORIGIN_FREE_MODEL_CATALOG } from "../lib/orchestration/OriginFreeModelCatalog";
import { createOriginChatRouter, type OriginChatExecutor, type OriginResearchExecutor } from "./originChatRouter";
import type { OriginResearchResult, OriginResearchSource } from "./originResearchSource";

// DR-P37 wiring tests (non-streaming router): when the publication
// gate fully holds a direct answer for insufficient sources, the
// question is retried once through the grounded research route
// before the abstain text is delivered. The research answer is
// adopted only when it rests on verified sources AND passes the
// same gate; every other outcome keeps the hold text exactly. The
// gate itself is never loosened by the connection.

const verifiedEvidence = DEFAULT_ORIGIN_FREE_MODEL_CATALOG[0];
const verifiedCatalogTime = Date.parse(verifiedEvidence.verifiedAt) + 1;

const ENFORCE_ENV = {
  OPENROUTER_API_KEY: "<redacted>",
  ORIGIN_PUBLICATION_GATE_MODE: "enforce",
} as NodeJS.ProcessEnv;

// The C-06 shape from the 2026-12-03 production re-measurement: an
// institutional-fact question the classifier leaves on the direct
// path, whose answer asserts an unverified statute name and an
// enforcement date — a whole-answer gate hold.
const LICENSE_QUESTION = "国際運転免許証（国外運転免許証）の有効期間はどれくらいですか？";
const FABRICATED_LAW_ANSWER = "国外運転免許証法は2020年4月1日から施行されました。有効期間は発給日から1年間です。";

const LICENSE_SOURCES: OriginResearchSource[] = [
  {
    title: "国外運転免許証について - 警察庁",
    url: "https://www.npa.go.jp/policies/application/license_foreign/index.html",
    excerpt: "国外運転免許証の有効期間は、発給の日から起算して1年です。",
    sourceType: "web-search",
    domain: "npa.go.jp",
    rank: 1,
    evidenceLevel: "page-verified",
    retrievedAt: "2026-12-01T00:00:00.000Z",
    freshness: "recent",
  },
];

// A source whose excerpt carries firing claim shapes in two
// sentences: both are quoted on the grounded answer's source card,
// and the gate's sentence-level partial hold (which removes exactly
// one sentence) cannot rescue the text, so the retry gate holds
// this research answer as a whole.
const STALE_CAPACITY_QUESTION = "国会の衆議院と参議院の議員定数はそれぞれ何人ですか？";
const STALE_CAPACITY_ANSWER = "衆議院は465名、参議院は245名です。";
const CAPACITY_QUOTE_SOURCES: OriginResearchSource[] = [
  {
    title: "国会議員定数について",
    url: "https://example.com/diet-capacity",
    excerpt: "衆議院は465名、参議院は245名です。衆議院の議員定数は465名、参議院の議員定数は245名と定められています。",
    sourceType: "web-search",
    domain: "example.com",
    rank: 1,
    evidenceLevel: "page-verified",
    retrievedAt: "2026-12-01T00:00:00.000Z",
    freshness: "recent",
  },
];

function executorWith(text: string): OriginChatExecutor {
  return vi.fn(async () => ({
    text,
    transportRequestCount: 1,
    actualCostUsd: 0 as const,
    providerDataPolicy: { allowProviderFallbacks: false as const, dataCollection: "deny" as const, requireZeroDataRetention: true as const },
    routingEvidence: { requestedModel: verifiedEvidence.modelId, servedModel: verifiedEvidence.modelId, strategy: "adaptive-primary" as const, provider: "OpenRouter", attempt: 1 as const, fallbackUsed: false as const },
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, costUsd: 0 as const },
  })) as unknown as OriginChatExecutor;
}

function createApp(execute: OriginChatExecutor, research: OriginResearchExecutor, env: NodeJS.ProcessEnv = ENFORCE_ENV) {
  const app = express();
  app.use(express.json());
  app.use(createOriginChatRouter({
    env,
    execute,
    research,
    researchSynthesis: null,
    catalogNow: () => verifiedCatalogTime,
    createRequestId: () => "origin-gate-hold-retry-test",
  }));
  return app;
}

const researchReturning = (result: OriginResearchResult) =>
  vi.fn(async () => result) as unknown as OriginResearchExecutor & ReturnType<typeof vi.fn>;

describe("publication gate hold research retry (DR-P37, non-streaming router)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("adopts a sourced research answer that passes the same gate", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    const response = await request(createApp(executorWith(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(research).toHaveBeenCalledTimes(1);
    // The delivered body is the grounded research answer (its source
    // card names the police agency page), not the hold text and not
    // the fabricated statute.
    expect(response.body.content).toContain("警察庁");
    expect(response.body.content).not.toContain("推測で回答しません");
    expect(response.body.content).not.toContain("国外運転免許証法");
    // The routing metadata records the retry; the held landing is gone.
    expect(response.body.routing.publicationGateResearchRetry).toEqual({
      attempted: true,
      adopted: true,
      sourceCount: 1,
      outcome: "adopted",
    });
    expect(response.body.routing.publicationGateAction).toBeUndefined();
  });

  it("keeps the hold when the research attempt fails", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: false, sources: [], failure: { stage: "web-search", code: "NO_RESULTS" } });
    const response = await request(createApp(executorWith(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(research).toHaveBeenCalledTimes(1);
    expect(response.body.content).toContain("推測で回答しません");
    expect(response.body.routing.publicationGateResearchRetry).toEqual({
      attempted: true,
      adopted: false,
      sourceCount: 0,
      outcome: "research-failed",
      // §49 condition 4: a failed execution keeps the existing
      // research failure code, not the adjudication's list.
      failureCode: "NO_RESULTS",
    });
    expect(response.body.routing.publicationGateAction).toBe("held");
  });

  it("keeps the hold when research completes with no usable sources", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: [] });
    const response = await request(createApp(executorWith(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(response.body.content).toContain("推測で回答しません");
    expect(response.body.routing.publicationGateResearchRetry).toEqual({
      attempted: true,
      adopted: false,
      sourceCount: 0,
      outcome: "no-sources",
      // §49 condition 4: no candidates at all reached the
      // grounding, so this is SOURCE_NOT_FOUND (as opposed to
      // SOURCE_NOT_RELEVANT, where candidates were all screened out).
      failureCode: "SOURCE_NOT_FOUND",
    });
  });

  it("records SOURCE_NOT_RELEVANT when candidates existed but were all screened out", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({
      ok: true,
      sources: [],
      grounding: {
        questionType: "fresh_general",
        providersUsed: ["tavily"],
        freshnessVerified: false,
        verifiedFreshSourceCount: 0,
        unknownDateSourceCount: 0,
        droppedStaleSourceCount: 3,
        droppedUndatedSourceCount: 0,
        candidateStats: {
          totalCount: 3,
          domainCounts: { "example.com": 3 },
          tierCounts: { general: 3 },
          droppedByScreenCount: 0,
          droppedByFreshnessCount: 3,
        },
      },
    });
    const response = await request(createApp(executorWith(FABRICATED_LAW_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(response.body.content).toContain("推測で回答しません");
    expect(response.body.routing.publicationGateResearchRetry).toEqual({
      attempted: true,
      adopted: false,
      sourceCount: 0,
      outcome: "no-sources",
      failureCode: "SOURCE_NOT_RELEVANT",
    });
  });

  it("keeps the hold when the research answer itself fires the gate", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: CAPACITY_QUOTE_SOURCES });
    const response = await request(createApp(executorWith(STALE_CAPACITY_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: STALE_CAPACITY_QUESTION }] });

    expect(response.status).toBe(200);
    expect(response.body.content).toContain("推測で回答しません");
    // The firing research text never reaches the client either.
    expect(response.body.content).not.toContain("465名");
    expect(response.body.routing.publicationGateResearchRetry).toEqual({
      attempted: true,
      adopted: false,
      sourceCount: 1,
      outcome: "gate-held",
      // §49 condition 4: the single retry is spent and the retried
      // answer held again — RETRY_EXHAUSTED, with the gate's firing
      // kinds (the statutory-capacity claim) as the detail.
      failureCode: "RETRY_EXHAUSTED",
      gateFiringKinds: ["statutory-capacity"],
    });
  });

  it("DR-P65 (§85): adopts the deterministic direct answer when the kept sources jointly state the seats", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // The RM-7 production shape at the composition layer: the
    // gate held the direct answer, the retry adopted four
    // sources, and the delivered body was the enumeration floor
    // because the retry never tried the deterministic layers the
    // research branch itself uses. Two of the kept sources state
    // both seat counts, so the fact-slot layer establishes the
    // answer and the gate's multi-source backing lets it through.
    const sources: OriginResearchSource[] = [
      {
        title: "国会 (日本) - Wikipedia",
        url: "https://ja.m.wikipedia.org/wiki/%E5%9B%BD%E4%BC%9A_(%E6%97%A5%E6%9C%AC)",
        excerpt: "国会は衆議院と参議院の両院で構成される。衆議院議員の定数は465人、参議院議員の定数は248人である。",
        sourceType: "web-search",
        domain: "ja.m.wikipedia.org",
        rank: 1,
        evidenceLevel: "page-verified",
        retrievedAt: "2026-12-04T00:00:00.000Z",
        freshness: "recent",
      },
      {
        title: "衆議院議員の定数について",
        url: "https://www.shugiin.go.jp/example/seats",
        excerpt: "衆議院議員の定数は465人です。参議院議員の定数は248人です。",
        sourceType: "web-search",
        domain: "shugiin.go.jp",
        rank: 2,
        evidenceLevel: "page-verified",
        retrievedAt: "2026-12-04T00:00:00.000Z",
        freshness: "recent",
      },
      {
        title: "衆議院トップページ",
        url: "https://www.shugiin.go.jp/internet/index.nsf/html/index.htm",
        excerpt: "各種手続 請願・陳情書・意見書の手続 本会議、委員会等の傍聴案内",
        sourceType: "web-search",
        domain: "shugiin.go.jp",
        rank: 3,
        evidenceLevel: "page-verified",
        retrievedAt: "2026-12-04T00:00:00.000Z",
        freshness: "recent",
      },
    ];
    const research = researchReturning({ ok: true, sources });
    const response = await request(createApp(executorWith(STALE_CAPACITY_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: STALE_CAPACITY_QUESTION }] });

    expect(response.status).toBe(200);
    expect(response.body.routing.publicationGateResearchRetry).toMatchObject({
      attempted: true,
      adopted: true,
      sourceCount: 3,
      outcome: "adopted",
    });
    // The delivered body states the confirmed seat counts; it is
    // not the enumeration floor.
    expect(response.body.content).toContain("465人");
    expect(response.body.content).toContain("248人");
    expect(response.body.content).not.toContain("要約した回答を作成できなかったため");
  });

  it("does not retry in shadow mode (the gate never holds there)", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    const response = await request(createApp(executorWith(FABRICATED_LAW_ANSWER), research, {
      OPENROUTER_API_KEY: "<redacted>",
    } as NodeJS.ProcessEnv))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: LICENSE_QUESTION }] });

    expect(response.status).toBe(200);
    expect(research).not.toHaveBeenCalled();
    expect(response.body.content).toBe(FABRICATED_LAW_ANSWER);
    expect(response.body.routing.publicationGateResearchRetry).toBeUndefined();
  });

  it("does not retry when the partial hold already delivers a stripped answer", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    // One firing sentence (statutory capacity) among three benign
    // substantive ones: the sentence-level partial hold strips only
    // that sentence and delivers the rest, so no retry fires. (A
    // law-name hit would poison the whole answer by design and is
    // not partial-holdable — that is why this fixture uses the
    // capacity shape.)
    const partialAnswer = "国会には本会議と委員会があります。衆議院と参議院の二院で構成されています。法律案は両議院で審議されます。衆議院は465名、参議院は245名です。";
    const response = await request(createApp(executorWith(partialAnswer), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: "国会について教えてください。" }] });

    expect(response.status).toBe(200);
    expect(research).not.toHaveBeenCalled();
    // The firing sentence is stripped; the rest is delivered as-is.
    expect(response.body.content).toContain("国会には本会議と委員会があります");
    expect(response.body.content).not.toContain("245名");
    expect(response.body.routing.publicationGateResearchRetry).toBeUndefined();
  });

  it("does not retry an unmarked follow-up to a previous answer", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // Regression (full-suite failure 2026-12-03): the example pill
    // is a refinement of the previous answer, but it carries no
    // refinement marker, so the marker check alone let the retry
    // fire research for it — the P1 leak regression pins research
    // as never called for an unmarked refinement send. The retry
    // is gated on the conversation shape (last message the user's,
    // previous message an assistant answer), not only on the marker.
    const research = researchReturning({ ok: true, sources: LICENSE_SOURCES });
    const response = await request(createApp(executorWith(STALE_CAPACITY_ANSWER), research))
      .post("/api/chat")
      .send({
        messages: [
          { role: "user", content: "コーヒーを美味しく淹れるコツを3つ教えて" },
          { role: "assistant", content: "コツは3つあります。第一に水温、第二に粉の量、第三に抽出時間です。" },
          {
            role: "user",
            content:
              "直前の回答に、私の依頼に直接使える具体例を追加し、その例が結論や提案にどうつながるかまで示してください。仮定や例示は明示し、重要な条件を落とさず、架空の事例を実績として扱わないでください。",
          },
        ],
      });

    expect(response.status).toBe(200);
    expect(research).not.toHaveBeenCalled();
    expect(response.body.routing.publicationGateAction).toBe("held");
    expect(response.body.routing.publicationGateResearchRetry).toBeUndefined();
  });

  it("§70(b): a law-name candidate quoted verbatim from a retained excerpt is backed and the retry adopts", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // 議員立法 is not a statute and is unlisted, so the bare list
    // check would flag it; in the extractive floor it is a verbatim
    // quote from the retained source, which cannot be a fabrication.
    const sources: OriginResearchSource[] = [
      {
        title: "国会議員の定数について",
        url: "https://example.com/diet-seats",
        excerpt: "議員立法による見直しを経て、衆議院は465人、参議院は248人となりました。",
        sourceType: "web-search",
        domain: "example.com",
        rank: 1,
        evidenceLevel: "page-verified",
        retrievedAt: "2026-12-01T00:00:00.000Z",
        freshness: "recent",
      },
    ];
    const research = researchReturning({ ok: true, sources });
    const response = await request(createApp(executorWith(STALE_CAPACITY_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: STALE_CAPACITY_QUESTION }] });

    expect(response.status).toBe(200);
    // Adoption is the §70(b) assertion: before the backing, the
    // law-name candidate in the quoted excerpt held the retry
    // (the RM-7 production shape). The gate-level tests pin the
    // backing itself; here the connection must adopt. (The
    // delivered floor's quote sentence is separately subject to
    // the gate's sentence-level partial hold for its capacity
    // claim, so the candidate string itself is not asserted in the
    // delivered body.)
    expect(response.body.routing.publicationGateResearchRetry).toMatchObject({
      attempted: true,
      adopted: true,
    });
    expect(response.body.routing.publicationGateResearchRetry.failureCode).toBeUndefined();
  });

  it("§70(a): a candidate carried only by a source title still holds, and the record names it", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    // The fabricated name appears in the floor only through the
    // source card's title — not in any retained excerpt — so the
    // backing does not apply; the hold stands and, per §70(a), the
    // retry record now names the firing candidate.
    const sources: OriginResearchSource[] = [
      {
        title: "議員定数法の概要",
        url: "https://example.com/diet-seats-outline",
        excerpt:
          "国会議員の定数は、法律によって定められています。衆議院と参議院の両院で構成される国会は、国の最高機関です。我が国の立法府は、国会です。",
        sourceType: "web-search",
        domain: "example.com",
        rank: 1,
        evidenceLevel: "page-verified",
        retrievedAt: "2026-12-01T00:00:00.000Z",
        freshness: "recent",
      },
    ];
    const research = researchReturning({ ok: true, sources });
    const response = await request(createApp(executorWith(STALE_CAPACITY_ANSWER), research))
      .post("/api/chat")
      .send({ messages: [{ role: "user", content: STALE_CAPACITY_QUESTION }] });

    expect(response.status).toBe(200);
    const record = response.body.routing.publicationGateResearchRetry;
    expect(record).toMatchObject({ attempted: true, adopted: false, failureCode: "RETRY_EXHAUSTED" });
    expect(record.gateFiringKinds).toContain("law-name");
    expect(record.gateUnverifiedLawCandidates).toContain("議員定数法");
  });
});
