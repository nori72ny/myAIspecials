import "dotenv/config";

import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Express } from "express";

type OriginAppLoader = () => Promise<Express>;

let originAppPromise: Promise<Express> | undefined;

async function loadOriginApp(): Promise<Express> {
  originAppPromise ??= Promise.all([
    import("../src/server/createOriginApp.js"),
    import("../src/mcp/mcpProductionRuntime.js"),
    import("../src/server/gate/gateFetch.js"),
  ]).then(([{ createOriginApp }, { createMcpProductionRuntimeFromEnv, createMcpProductionSessionRouterFromEnv }, { createGateFetch }]) => {
    // Gate shadow wiring: one instance at the composition root, default OFF.
    const gateFetch = createGateFetch(process.env);
    const mcp = createMcpProductionRuntimeFromEnv(process.env, gateFetch);
    return createOriginApp(process.env, {
      mcp,
      mcpAgent: mcp?.agentRouter,
      mcpSession: createMcpProductionSessionRouterFromEnv(process.env, gateFetch),
      gateFetch,
    });
  });
  return originAppPromise;
}

export function createVercelHandler(loadApp: OriginAppLoader = loadOriginApp) {
  return async function originVercelHandler(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const app = await loadApp();
      app(request, response);
    } catch (error) {
      const diagnostic = error && typeof error === "object"
        ? {
            name: "name" in error && typeof error.name === "string"
              ? error.name.slice(0, 80)
              : "Error",
            code: "code" in error && typeof error.code === "string"
              ? error.code.slice(0, 80)
              : "ORIGIN_FUNCTION_INIT_FAILED",
          }
        : { name: "Error", code: "ORIGIN_FUNCTION_INIT_FAILED" };

      // Deliberately exclude the exception message, stack, environment, request
      // headers, and body. Vercel logs receive only a bounded error class/code.
      console.error("ORIGIN_FUNCTION_INIT_FAILED", diagnostic);

      if (!response.headersSent) {
        response.statusCode = 500;
        response.setHeader("Content-Type", "application/json; charset=utf-8");
        response.end(JSON.stringify({
          code: "ORIGIN_FUNCTION_INIT_FAILED",
          message: "ORIGIN APIの初期化に失敗しました。",
          retryable: false,
          requestId: `origin-${randomUUID()}`,
        }));
      }
    }
  };
}

export default createVercelHandler();
