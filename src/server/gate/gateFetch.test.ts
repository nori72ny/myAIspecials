import { describe, expect, it, vi } from "vitest";
import { createGateFetch, type GateObservation } from "./gateFetch";

const SHADOW_ENV = {
  ORIGIN_GATE_SHADOW_MODE: "shadow",
  ORIGIN_GATE_SHADOW_URL: "https://gate.example.workers.dev",
  ORIGIN_GATE_SHADOW_FREE_CONFIRMED: "true",
} as NodeJS.ProcessEnv;

const flush = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("gateFetch shadow wiring (default OFF, shadow only)", () => {
  it("OFF by default: returns the real fetch itself, no observation", async () => {
    const real = vi.fn(async () => new Response("ok"));
    const observe = vi.fn(async () => undefined);
    const gate = createGateFetch({}, { realFetch: real, observe, log: () => undefined });
    expect(gate.mode).toBe("off");
    expect(gate("image")).toBe(real);
    const base = vi.fn(async () => new Response("base"));
    expect(gate("mcp", base)).toBe(base);
    await gate("image")("https://ai-gateway.vercel.sh/v1/models");
    expect(observe).not.toHaveBeenCalled();
  });

  it.each(["enforce", "SHADOW", " shadow", "on", "true", ""])(
    "mode %j is OFF (strict match only, enforce never enables)",
    (mode) => {
      const gate = createGateFetch(
        { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_MODE: mode },
        { log: () => undefined },
      );
      expect(gate.mode).toBe("off");
    },
  );

  it("shadow without valid URL / free confirmation / with kill switch stays OFF", () => {
    for (const env of [
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_URL: undefined },
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_URL: "http://gate.example.workers.dev" },
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_URL: "https://gate.example.workers.dev/path?x=1" },
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_FREE_CONFIRMED: undefined },
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_KILL: "true" },
    ]) {
      expect(createGateFetch(env as NodeJS.ProcessEnv, { log: () => undefined }).mode).toBe("off");
    }
  });

  it("shadow ON: real request runs first and unchanged; metadata only is observed", async () => {
    const order: string[] = [];
    const real = vi.fn(async () => { order.push("real"); return new Response("real-body", { status: 201 }); });
    const seen: GateObservation[] = [];
    const observe = vi.fn(async (obs: GateObservation) => { order.push("observe"); seen.push(obs); });
    const gate = createGateFetch(SHADOW_ENV, { realFetch: real, observe, log: () => undefined });
    expect(gate.mode).toBe("shadow");
    const response = await gate("image")(
      "https://ai-gateway.vercel.sh/v1/credits?token=SECRETQUERY",
      { method: "POST", headers: { Authorization: "Bearer SECRETVALUE" }, body: "SECRET BODY" },
    );
    expect(response.status).toBe(201);
    expect(await response.text()).toBe("real-body");
    expect(real).toHaveBeenCalledTimes(1);
    await flush();
    expect(order).toEqual(["real", "observe"]);
    expect(seen).toHaveLength(1);
    const serialized = JSON.stringify(seen[0]);
    expect(serialized).not.toContain("SECRETQUERY");
    expect(serialized).not.toContain("SECRETVALUE");
    expect(serialized).not.toContain("SECRET BODY");
    expect(seen[0]).toMatchObject({
      classification: "image",
      method: "POST",
      origin: "https://ai-gateway.vercel.sh",
      path: "/v1/credits",
      headerNames: ["authorization"],
      bodyKind: "string",
      reasonCode: "shadow-observed",
      retention: "shadow-period+30d",
    });
    expect(seen[0].bodyDigest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("shadow ON: unregistered origin is recorded, never blocked", async () => {
    const real = vi.fn(async () => new Response("ok"));
    const seen: GateObservation[] = [];
    const gate = createGateFetch(SHADOW_ENV, {
      realFetch: real,
      observe: async (obs) => { seen.push(obs); },
      log: () => undefined,
    });
    const response = await gate("search")("https://unknown.example.com/search?q=private");
    expect(response.status).toBe(200);
    await flush();
    expect(seen[0].reasonCode).toBe("origin-unregistered");
    expect(JSON.stringify(seen[0])).not.toContain("private");
  });

  it("observation throw / reject / hang never affects the real result", async () => {
    const real = vi.fn(async () => new Response("ok"));
    for (const observe of [
      () => { throw new Error("boom"); },
      async () => { throw new Error("boom"); },
      () => new Promise<never>(() => undefined),
    ]) {
      const gate = createGateFetch(SHADOW_ENV, {
        realFetch: real,
        observe: observe as never,
        log: () => undefined,
        observationTimeoutMs: 20,
      });
      const response = await gate("ai-news")("https://example.com/feed");
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
    }
    await flush();
  });

  it("real request failure propagates exactly; observation still attempted", async () => {
    const failure = new Error("network down");
    const real = vi.fn(async () => { throw failure; });
    const observe = vi.fn(async () => undefined);
    const gate = createGateFetch(SHADOW_ENV, { realFetch: real, observe, log: () => undefined });
    await expect(gate("voice")("https://example.com/transcribe")).rejects.toBe(failure);
    await flush();
    expect(observe).toHaveBeenCalledTimes(1);
  });

  it("x-gate-shadow: off latches observation off for this process", async () => {
    const real = vi.fn(async () => new Response("ok"));
    const observe = vi.fn(async () => ({ shadowOff: true }));
    const gate = createGateFetch(SHADOW_ENV, { realFetch: real, observe, log: () => undefined });
    await gate("image")("https://ai-gateway.vercel.sh/v1/models");
    await flush();
    expect(gate.latchedOff).toBe(true);
    await gate("image")("https://ai-gateway.vercel.sh/v1/models");
    await flush();
    expect(observe).toHaveBeenCalledTimes(1);
    expect(real).toHaveBeenCalledTimes(2);
  });

  it("manual stop() latches observation off; real path continues", async () => {
    const real = vi.fn(async () => new Response("ok"));
    const observe = vi.fn(async () => undefined);
    const gate = createGateFetch(SHADOW_ENV, { realFetch: real, observe, log: () => undefined });
    gate.stop();
    const response = await gate("auth")("https://example.com/token");
    expect(response.status).toBe(200);
    await flush();
    expect(observe).not.toHaveBeenCalled();
  });

  it("logs carry only reason code and hash", async () => {
    const logs: Array<{ reasonCode: string; hash: string }> = [];
    const gate = createGateFetch(
      { ...SHADOW_ENV, ORIGIN_GATE_SHADOW_URL: "not a url" },
      { log: (entry) => logs.push(entry) },
    );
    expect(gate.mode).toBe("off");
    expect(logs).toHaveLength(1);
    expect(Object.keys(logs[0]).sort()).toEqual(["hash", "reasonCode"]);
    expect(logs[0].hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("token-like path segments are redacted", async () => {
    const seen: GateObservation[] = [];
    const gate = createGateFetch(SHADOW_ENV, {
      realFetch: async () => new Response("ok"),
      observe: async (obs) => { seen.push(obs); },
      log: () => undefined,
    });
    await gate("auth")("https://example.com/reset/abcdef0123456789abcdef01/confirm");
    await flush();
    expect(seen[0].path).toBe("/reset/:redacted/confirm");
    expect(JSON.stringify(seen[0])).not.toContain("abcdef0123456789");
  });
});
