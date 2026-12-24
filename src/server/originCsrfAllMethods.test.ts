import { describe, expect, it, vi } from "vitest";
import { requireSafeOriginCsrfAllMethods } from "./originSecurity";

function run(
  env: NodeJS.ProcessEnv,
  method: string,
  headers: Record<string, string> = {},
) {
  const lower = new Map(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  const req = {
    method,
    get: (name: string) => lower.get(name.toLowerCase()),
  } as never;
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    setHeader: vi.fn(),
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  const next = vi.fn();
  requireSafeOriginCsrfAllMethods(env)(req, res as never, next);
  return { next, res };
}

const OFF: NodeJS.ProcessEnv = {};
const ON: NodeJS.ProcessEnv = {
  ORIGIN_CSRF_ALL_METHODS: "1",
  APP_URL: "https://origin-personal.vercel.app",
};
const HOST = { host: "origin-personal.vercel.app" };

describe("requireSafeOriginCsrfAllMethods OFF (既定)", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "%s 越境Originでも通過し既存挙動と一致する",
    (method) => {
      const { next, res } = run(OFF, method, {
        ...HOST,
        origin: "https://evil.example",
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(res.statusCode).toBe(0);
    },
  );

  it("Origin欠落＋cross-siteでも通過する", () => {
    const { next } = run(OFF, "DELETE", {
      ...HOST,
      "sec-fetch-site": "cross-site",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("未知のフラグ値はOFFとして扱う", () => {
    const { next } = run({ ORIGIN_CSRF_ALL_METHODS: "yes" }, "DELETE", {
      ...HOST,
      origin: "https://evil.example",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe("requireSafeOriginCsrfAllMethods ON 拒否", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])(
    "%s 越境Originは403",
    (method) => {
      const { next, res } = run(ON, method, {
        ...HOST,
        origin: "https://evil.example",
      });
      expect(next).not.toHaveBeenCalled();
      expect(res.statusCode).toBe(403);
      expect((res.body as { code: string }).code).toBe(
        "CROSS_ORIGIN_REQUEST_BLOCKED",
      );
    },
  );

  it.each([
    ["不正Origin", "not a url"],
    ["null Origin", "null"],
    ["部分文字列偽装", "https://origin-personal.vercel.app.evil.example"],
    ["http同Host非localhost", "http://origin-personal.vercel.app"],
  ])("%s は403", (_label, origin) => {
    const { next, res } = run(ON, "DELETE", { ...HOST, origin });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it("Origin欠落＋Sec-Fetch-Site cross-siteは403", () => {
    const { next, res } = run(ON, "DELETE", {
      ...HOST,
      "sec-fetch-site": "cross-site",
    });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
});

describe("requireSafeOriginCsrfAllMethods ON 通過", () => {
  it.each(["GET", "HEAD", "OPTIONS"])("%s 越境Originでも通過する", (method) => {
    const { next } = run(ON, method, {
      ...HOST,
      origin: "https://evil.example",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("DELETE 同Origin（https＋Host完全一致）は通過する", () => {
    const { next } = run(ON, "DELETE", {
      ...HOST,
      origin: "https://origin-personal.vercel.app",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("APP_URL完全一致はHostが違っても通過する", () => {
    const { next } = run(ON, "PUT", {
      host: "preview.example",
      origin: "https://origin-personal.vercel.app",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("Origin欠落単独は通過する（非ブラウザ経路）", () => {
    const { next } = run(ON, "DELETE", { ...HOST });
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("http localhost同Hostは通過する", () => {
    const { next } = run(ON, "DELETE", {
      host: "localhost:5173",
      origin: "http://localhost:5173",
    });
    expect(next).toHaveBeenCalledTimes(1);
  });
});
