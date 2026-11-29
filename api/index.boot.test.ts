import request from "supertest";
import { describe, expect, it } from "vitest";
import app from "./index";

// DR-T01 (defect register, lane 9): the cold-boot test lives in its own
// file so the deferred initialization cost is paid here — and only here —
// instead of landing on whichever test happens to run first in a shared
// file. The default handler builds the whole application on the first
// request (dynamic import of the app and the MCP runtime), and that cost
// is real, measured work: ~4.75s solo on a fast runner (2026-11-24),
// ~6.3s+ solo on a shared 1.5-CPU box (2026-11-29), more under full-suite
// contention. It repeatedly crossed the 5s default test timeout and was
// mis-closed as a "flake" (2026-11-24 ×2, 11-26, 11-28).
//
// The 30s budget below is scoped to this single test and is based on
// those measurements (~4.7x the low-speed solo measurement, still a hard
// bound). The suite-wide default stays at 5s; no other test inherits
// this budget. Run solo with: npm run test:api-boot
// This file is part of the normal suite and of the parity suite
// (scripts/coding-production-parity.sh excludes only tests/e2e and
// tests/api), so the boot path stays covered in both.
describe("serverless ORIGIN cold boot", () => {
  it("exports a two-argument Vercel handler and serves health after deferred initialization", async () => {
    expect(app.length).toBe(2);

    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body.status).toBe("ok");
    expect(response.body.service).toBe("acos-2");
    expect(response.body.costUsd).toBe(0);
    expect(response.body).toMatchObject({ freeOnly: true, paidFallbackEnabled: false, secretDelivery: "server-only" });
  }, 30000);
});
